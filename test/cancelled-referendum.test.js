// A cancelled referendum leaves chain storage: referendumInfoOf answers None below referendumCount. The
// democracy sync closed its discussion thread and left the stored row Ongoing, so on 2026-12-22 the home
// banner said "New Referendum #40, Voting is open" for a referendum that no longer existed.
//
// The sync pass, the email dispatchers, the two routes and the page functions are the real ones, lifted from
// server.js and script.js over a real temp database. Only the chain, the mail transport and the DOM are fake.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { Window } from 'happy-dom';
import * as db from '../db.js';
import * as govStatus from '../lib/gov-status.js';
import * as emailEvents from '../lib/email-events.js';
import * as threads from '../lib/discussion-threads.js';
import * as lifecycle from '../lib/discussion-lifecycle.js';
import { buildFreshness, kvMark } from '../lib/freshness.js';
import { readHeadSeen } from '../lib/watermark.js';
import { escapeHtml } from '../lib/html-escape.js';
import { govSyncsForEvents } from '../lib/gov-refresh.js';
import { referendumTimeline } from '../lib/gov-detail.js';
import { createGovDetailPage, renderGovDetailSummary } from '../lib/gov-detail-view.js';
import { readRepo, bodyOf } from './helpers/source.js';

const SERVER = readRepo('server.js', import.meta.url);
const SCRIPT = readRepo('script.js', import.meta.url);
const HEAD = 13_900_000;
const END = HEAD + 50_000;              // the planned end, still about a week away
const noop = () => {};
const num = (n) => ({ toNumber: () => Number(n), toString: () => String(n) });
const list = (a) => Object.assign(a.slice(), { toJSON: () => a.slice() });
const FINAL_HASH = '0xf1na1';
const NONE = { isNone: true, isSome: false };
const ongoing = (end, ayes = 7, nays = 2) => ({ isNone: false, isSome: true, unwrap: () => ({ isOngoing: true, isFinished: false,
    asOngoing: { end: num(end), tally: { ayes, nays, turnout: ayes + nays }, proposal: null, threshold: { toString: () => 'SimpleMajority' } } }) });

function routeSource(p) {
    const start = SERVER.indexOf(`app.get('${p}'`);
    assert.ok(start !== -1, `route ${p} not found`);
    let i = SERVER.indexOf('=> {', start) + 3, depth = 0;
    for (; i < SERVER.length; i++) {
        if (SERVER[i] === '{') depth++;
        else if (SERVER[i] === '}' && --depth === 0) break;
    }
    return SERVER.slice(start, SERVER.indexOf(';', i) + 1);
}

const EMAIL_FNS = ['emailSiteOrigin', 'canMintEmailUrls', 'emailDispatchBlocked', 'emailLayout', 'unsubscribeUrlFor', 'emailWatermark', 'setEmailWatermark'];
const EMAIL_ASYNC = ['dispatchToSubscribers', 'dispatchWatermarked', 'dispatchResolvedReferenda', 'dispatchNewTreasuryProposals', 'dispatchNewCouncilMotions', 'dispatchGovernanceEmails'];

// One explorer over one fresh database. chain = { count, head, info: { index: option, or an Error the read throws } }.
// chain.finalized overrides any of those three for the state at the finalized head (default: the same state), or is an
// Error every read of the finalized head throws.
function explorer(t, chain) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdex-cancelref-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    db.initDb(dir, true, { awaitMigrator: false });
    const reads = [], finalReads = [], mails = [], errors = [], handlers = {};
    const at = (v) => async () => v();
    const answer = (v) => { if (v instanceof Error) throw v; return v || NONE; };
    const finalized = () => { const f = chain.finalized; if (f instanceof Error) throw f; return { ...chain, ...f }; };
    const ctx = {
        console: { log: noop, warn: noop, error: (...a) => errors.push(a.join(' ')) },
        setTimeout, clearTimeout, process: { env: { SITE_URL: 'https://explorer.test' } },
        ...govStatus, ...emailEvents, ...threads, ...lifecycle, db, buildFreshness, kvMark, readHeadSeen,
        app: { get: (p, fn) => { handlers[p] = fn; } }, cacheShort: noop, cacheLong: noop, isFreshRequest: () => true,
        isRpcReady: () => true, freshnessHead: async () => chain.head, balanceToPDEX: (v) => Number(v), getIdentity: async () => 'Unknown',
        blake2AsHex: () => null, describeProposalCall: async () => null, getBlockHashCached: async () => { throw new Error('pruned'); },
        linkMotionThreadsFromDemocracy: noop, fallbackMotionItems: async () => [], backfillMotionProposalHashes: async () => {},
        logSyncError: (label, err) => errors.push(`${label}: ${err && err.stack}`),
        htmlEscape: escapeHtml, sendEmail: async (m) => { mails.push(m); return { providerId: 'x' }; },
        EMAIL_EVENT_MAX_AGE_MS: 1e9, EMAIL_EVENT_BATCH_MAX: 10,
        globalApi: {
            rpc: { chain: { getHeader: async () => ({ number: num(chain.head) }), getFinalizedHead: async () => { finalized(); return FINAL_HASH; } } },
            at: async (hash) => {
                assert.equal(hash, FINAL_HASH);
                const state = finalized();   // one state behind every read at this hash
                return { query: { system: { number: async () => num(state.head) }, democracy: {
                    referendumCount: async () => num(state.count), referendumInfoOf: async (i) => { finalReads.push(i); return answer(state.info[i]); } } } };
            },
            consts: { democracy: { launchPeriod: num(50) } },
            query: { system: { number: at(() => num(chain.head)) }, balances: { totalIssuance: at(() => 1000) },
                democracy: {
                    referendumCount: at(() => num(chain.count)), publicPropCount: at(() => num(0)), publicProps: at(() => list([])),
                    nextExternal: at(() => NONE), lowestUnbaked: at(() => num(chain.count)),
                    referendumInfoOf: async (i) => { reads.push(i); return answer(chain.info[i]); }
                } }
        }
    };
    vm.createContext(ctx);
    vm.runInContext(['let isSyncingDemocracy = false; let emailOriginWarned = false;', "const THREAD_HW_KEY = 'discussion:reconcile-block';",
        bodyOf(SERVER, 'reconcileGovThreads'), bodyOf(SERVER, 'threadHighWater'), bodyOf(SERVER, 'withReferendumThreads'), bodyOf(SERVER, 'governanceHistoryMeta'), bodyOf(SERVER, 'govFreshness'),
        ...EMAIL_FNS.map(f => bodyOf(SERVER, f)), ...EMAIL_ASYNC.map(f => 'async ' + bodyOf(SERVER, f)),
        'async ' + bodyOf(SERVER, 'syncDemocracyPass'),
        // The pass starts the emails without waiting for them; the test waits.
        'globalThis.sending = null; { const real = dispatchGovernanceEmails; dispatchGovernanceEmails = (a) => (globalThis.sending = real(a)); }',
        routeSource('/api/democracy'), routeSource('/api/governance/latest'), routeSource('/api/governance/calendar')].join('\n'), ctx);
    return {
        chain, reads, finalReads, mails,
        row: (i) => { const r = db.getDemocracyReferendum(i); return r ? { ...r } : null; },
        async sync() {
            reads.length = finalReads.length = 0;
            await ctx.syncDemocracyPass();
            await ctx.sending;
            assert.deepEqual(errors, []);
            assert.equal(db.getSyncState('democracy').status, 'Synced');
        },
        async get(p) {
            let body, code = 200;
            const res = { set: () => res, status: (c) => { code = c; return res; }, json: (b) => { body = JSON.parse(JSON.stringify(b)); return res; } };
            await handlers[p]({ query: {}, params: {}, path: p }, res);
            assert.equal(code, 200, errors.join('; '));
            return body;
        }
    };
}

const STUCK = { refIndex: 2, status: 'Ongoing', endBlock: END, ayes: 1200, nays: 30, turnout: 900, tallyKnown: 1, proposal: '0xabc', threshold: 'SimpleMajority' };
// The state production was in: #2 stored open and gone from the chain, its thread closed by an earlier pass.
function stuck(t, over = {}) {
    const w = explorer(t, { count: 3, head: HEAD, info: {}, ...over });
    for (const i of [0, 1]) db.upsertDemocracyReferendum({ refIndex: i, status: 'Passed', endBlock: 1000 + i, ayes: 5, nays: 1, turnout: 6, tallyKnown: 1 });
    db.upsertDemocracyReferendum(STUCK);
    db.createThreadIfMissing({ id: 'referendum-2', kind: 'referendum', refKey: '2', title: 'Referendum #2' });
    db.closeThread('referendum-2', threads.REFERENDUM_CLOSE_REASON.cancelled);
    return w;
}
function subscribe(name, governance) {
    db.createEmailSubscriberIfMissing({ email: `${name}@example.test`, confirmationToken: 'c-' + name, unsubscribeToken: 'u-' + name, eventPrefs: { governance } });
    db.confirmEmailSubscriber('c-' + name);
}

describe('the democracy sync stores a cancellation', () => {
    test('a stuck open row is repaired by the next trusted sync, everything else kept', async (t) => {
        const w = stuck(t);
        await w.sync();
        assert.deepEqual(w.row(2), { ...STUCK, status: 'Cancelled' });
        assert.equal(w.row(0).status, 'Passed');
        const d = await w.get('/api/democracy');
        assert.equal(d.referenda.find(r => r.refIndex === 2).status, 'Cancelled');
        assert.equal(d.activeReferenda, 0);
    });
    test('it is not read again, and no later answer flips it back', async (t) => {
        const w = stuck(t);
        await w.sync();
        w.chain.info[2] = ongoing(END);
        await w.sync();
        assert.equal(w.row(2).status, 'Cancelled');
        assert.deepEqual(w.reads, []);
    });
    test('a row whose tally was never known is not read forever either', async (t) => {
        const w = stuck(t);
        db.upsertDemocracyReferendum({ ...STUCK, ayes: null, nays: null, turnout: null, tallyKnown: 0 });
        await w.sync();
        assert.equal(w.row(2).status, 'Cancelled');
        await w.sync();
        assert.deepEqual(w.reads, []);
    });
    test('with its thread still open, a lagging node that still has it open cannot revive a cancelled row', async (t) => {
        const w = stuck(t);
        await w.sync();
        db.reopenThread('referendum-2');
        w.chain.head = HEAD - 500;
        w.chain.info[2] = ongoing(END);
        await w.sync();
        assert.deepEqual(w.reads, [2], 'fixture: the open thread makes the pass read it');
        assert.equal(w.row(2).status, 'Cancelled');
        assert.equal(db.getKv('democracy_meta').activeReferenda, 0);
        w.chain.head = HEAD + 10;
        w.chain.info = {};
        await w.sync();
        assert.equal(db.getThread('referendum-2').status, 'closed');
    });
    test('a node behind the last trusted read cancels nothing; the next trusted read does', async (t) => {
        const w = stuck(t, { head: HEAD - 1 });
        db.setKv('discussion:reconcile-block', { referendum: HEAD });
        await w.sync();
        assert.deepEqual(w.row(2), STUCK);
        w.chain.head = HEAD;
        await w.sync();
        assert.equal(w.row(2).status, 'Cancelled');
    });
    test('guard: a decided row that left storage keeps its result', async (t) => {
        const w = stuck(t);
        db.upsertDemocracyReferendum({ ...STUCK, status: 'NotPassed', tallyKnown: 0 });
        await w.sync();
        assert.equal(w.row(2).status, 'NotPassed');
    });
    test('an index with no stored row is listed as Cancelled with every unknown left empty, and no email', async (t) => {
        const w = stuck(t, { count: 4 });
        db.setKv('email:seen:gov.ref-result', { ids: [0, 1, 2] });
        subscribe('all', { referendumResult: true, newReferendum: true });
        await w.sync();
        assert.deepEqual(w.row(3), { refIndex: 3, status: 'Cancelled', endBlock: null, ayes: null, nays: null, turnout: null, tallyKnown: 0, proposal: null, threshold: null });
        assert.deepEqual(w.mails.filter(m => m.subject.includes('#3')), []);
        await w.sync();
        assert.deepEqual(w.reads, []);
    });
    test('guard: a democracy.Cancelled event starts the sync at once', () => {
        assert.ok(govSyncsForEvents([{ section: 'democracy', method: 'Cancelled' }]).includes('democracy'));
    });
});

// Each referendumInfoOf is its own read: a reconnect to a lagging node, or a reorg, between two of them can answer None
// for a live vote. Cancelled is final and is mailed, so it needs the finalized chain to say the same.
describe('Cancelled is written only when the finalized chain confirms it', () => {
    const mailed = (w) => { db.setKv('email:seen:gov.ref-result', { ids: [0, 1] }); subscribe('result', { referendumResult: true }); return w; };
    const live = async (w) => {
        assert.deepEqual(w.row(2), STUCK);
        assert.deepEqual(w.mails, []);
        assert.equal((await w.get('/api/governance/latest')).latestReferendum?.refIndex, 2, 'the vote is still shown as open');
    };
    const repaired = async (w) => {
        await w.sync();
        assert.equal(w.row(2).status, 'Cancelled');
        assert.equal(db.getKv('democracy_meta').activeReferenda, 0);
        assert.equal(w.mails.length, 1);
    };
    test('None then Ongoing: one wrong answer leaves the vote, its thread and the subscribers alone', async (t) => {
        const w = mailed(stuck(t, { finalized: { info: { 2: ongoing(END) } } }));
        db.reopenThread('referendum-2');
        await w.sync();
        assert.deepEqual([w.reads, w.finalReads], [[2], [2]]);
        await live(w);
        assert.equal(db.getThread('referendum-2').status, 'open');
        w.chain.info[2] = ongoing(END, 1300, 40);
        await w.sync();
        assert.deepEqual([w.row(2).status, w.row(2).ayes, w.mails.length], ['Ongoing', 1300, 0]);
        assert.deepEqual(w.finalReads, [], 'nothing to confirm');
    });
    test('the finalized head cannot be read: nothing is written, the next sync tries again', async (t) => {
        const w = mailed(stuck(t, { finalized: new Error('disconnected') }));
        await w.sync();
        await live(w);
        w.chain.finalized = null;
        await repaired(w);
    });
    test('the finalized referendum read fails: nothing is written, the next sync tries again', async (t) => {
        const w = mailed(stuck(t, { finalized: { info: { 2: new Error('timeout') } } }));
        await w.sync();
        await live(w);
        w.chain.finalized = null;
        await repaired(w);
    });
    test('a finalized head below the high-water block confirms nothing; at that block it does', async (t) => {
        const w = mailed(stuck(t, { finalized: { head: HEAD - 1 } }));
        db.setKv('discussion:reconcile-block', { external: HEAD });
        await w.sync();
        await live(w);
        w.chain.head = HEAD + 3;
        w.chain.finalized = { head: HEAD };
        await repaired(w);
    });
    test('a finalized state that does not count the referendum yet confirms nothing', async (t) => {
        const w = mailed(stuck(t, { finalized: { count: 2 } }));
        await w.sync();
        await live(w);
    });
    test('an index never stored gets no row either until it is confirmed', async (t) => {
        const w = stuck(t, { count: 4, finalized: { info: { 3: ongoing(END) } } });
        await w.sync();
        assert.equal(w.row(3), null);
        assert.equal(w.row(2).status, 'Cancelled', 'each index is confirmed on its own');
        w.chain.finalized = null;
        await w.sync();
        assert.equal(w.row(3).status, 'Cancelled');
    });
    test('guard: row 40 of production repairs itself in one sync', async (t) => {
        const w = explorer(t, { count: 41, head: HEAD, info: {}, finalized: { head: HEAD - 3 } });
        for (let i = 0; i < 40; i++) db.upsertDemocracyReferendum({ refIndex: i, status: 'Passed', endBlock: 1000 + i, ayes: 5, nays: 1, turnout: 6, tallyKnown: 1 });
        db.upsertDemocracyReferendum({ ...STUCK, refIndex: 40 });
        db.setKv('discussion:reconcile-block', { referendum: HEAD - 300 });
        await w.sync();
        assert.deepEqual(w.row(40), { ...STUCK, refIndex: 40, status: 'Cancelled' });
        assert.deepEqual([w.reads, w.finalReads], [[40], [40]]);
        assert.equal((await w.get('/api/governance/latest')).latestReferendum, null);
    });
});

describe('the active count when a referendum could not be read', () => {
    test('the only open vote stays counted and on the banner', async (t) => {
        const w = stuck(t, { info: { 2: new Error('timeout') } });
        await w.sync();
        assert.equal(db.getKv('democracy_meta').activeReferenda, 1);
        assert.equal((await w.get('/api/governance/latest')).latestReferendum?.refIndex, 2);
    });
    test('one read and one unread open vote are two', async (t) => {
        const w = stuck(t, { count: 4, info: { 2: new Error('timeout'), 3: ongoing(END) } });
        await w.sync();
        assert.equal(db.getKv('democracy_meta').activeReferenda, 2);
    });
    test('guard: a failed read of a decided referendum adds nothing', async (t) => {
        const w = stuck(t, { info: { 2: new Error('timeout') } });
        db.upsertDemocracyReferendum({ ...STUCK, status: 'Passed', tallyKnown: 0 });
        await w.sync();
        assert.equal(db.getKv('democracy_meta').activeReferenda, 0);
    });
});

describe('emails for a cancelled referendum', () => {
    test('one email, to confirmed subscribers of referendum results only, with true wording', async (t) => {
        const w = stuck(t, { head: END - 7200 });       // 24 h before the planned end: the closing reminder window
        db.setKv('email:seen:gov.ref-result', { ids: [0, 1] });
        subscribe('result', { referendumResult: true });
        subscribe('others', { newReferendum: true, closingReminder: true, newProposal: true });
        await w.sync();
        await w.sync();
        assert.deepEqual(w.mails.map(m => m.to), ['result@example.test']);
        const m = w.mails[0];
        assert.equal(m.subject, '[Polkadex] Referendum #2 was cancelled');
        assert.ok(m.text.startsWith('Referendum #2 was cancelled\n\n'
            + 'Referendum #2 was cancelled on chain before it was decided, so it has no result. It can no longer be voted on.\n\n'
            + 'Last recorded tally before the cancellation: 1,200 aye / 30 nay.\n\n'
            + 'View the referendum: https://explorer.test/democracy/referendum/2\n'), m.text);
        assert.doesNotMatch(m.text + m.html, /pass|fail|reject|Final tally|See the result/i);
    });
    test('guard: a decided referendum keeps its wording', async (t) => {
        const w = stuck(t);
        db.setKv('email:seen:gov.ref-result', { ids: [0, 2] });
        subscribe('result', { referendumResult: true });
        await w.sync();
        assert.equal(w.mails.length, 1);
        assert.ok(w.mails[0].text.includes('Voting on referendum #1 has closed. It passed.\n\nFinal tally: 5 aye / 1 nay.\n\nSee the result: '));
    });
});

describe('/api/governance/latest does not present a closed referendum as open', () => {
    const latest = async (w, meta) => { db.setKv('democracy_meta', { currentBlock: HEAD, activeReferenda: 1, publicProposals: [], ...meta }); return (await w.get('/api/governance/latest')).latestReferendum; };
    test('guard: an open referendum is presented', async (t) => {
        assert.deepEqual(await latest(stuck(t), {}), { refIndex: 2, status: 'Ongoing', endBlock: END, proposal: '0xabc', isActive: true });
    });
    test('none when the sync counted no active referendum', async (t) => {
        assert.equal(await latest(stuck(t), { activeReferenda: 0 }), null);
    });
    test('none from its end block on, by the sync\'s block or by the newer head of the block index', async (t) => {
        const w = stuck(t);
        assert.equal((await latest(w, { currentBlock: END - 1 })).refIndex, 2);
        assert.equal(await latest(w, { currentBlock: END }), null);
        db.setSyncState('chain_index', { headSeen: END });
        assert.equal(await latest(w, { currentBlock: HEAD }), null);
    });
    test('an ended row does not hide an older referendum that is still open', async (t) => {
        const w = stuck(t);
        db.upsertDemocracyReferendum({ ...STUCK, refIndex: 1 });
        db.upsertDemocracyReferendum({ ...STUCK, endBlock: HEAD - 5 });
        assert.equal((await latest(w, {})).refIndex, 1);
    });
});

describe('calendar', () => {
    test('a cancelled referendum is not active and has no end date', async (t) => {
        const w = stuck(t);
        await w.sync();
        const c = await w.get('/api/governance/calendar');
        const e = c.events.find(x => x.id === 'ref-2');
        assert.deepEqual([e.status, e.isActive, e.endBlock, e.endTime], ['Cancelled', false, null, null]);
        assert.equal(c.activeCount, 0);
        assert.equal(c.events.find(x => x.id === 'ref-0').endBlock, 1000, 'a decided one keeps its end');
    });
});

describe('democracy page', () => {
    const run = (names, extra = {}) => {
        const ctx = { democracyReferendaFilter: 'all', stakingFormatNumber: (v) => Number(v || 0).toLocaleString('en-US'), stateLine: (k, s) => s, GOV_ROW_CLASS: '', ...extra };
        vm.createContext(ctx);
        vm.runInContext(names.map(n => bodyOf(SCRIPT, n)).join('\n'), ctx);
        return ctx;
    };
    test('the status badge says Cancelled, not Not Passed', () => {
        const badge = run(['democracyStatusBadge']).democracyStatusBadge('Cancelled');
        assert.match(badge, />Cancelled</);
        assert.doesNotMatch(badge, /Not Passed/);
    });
    test('Cancelled has its filter pill with a count and its column filter; an unknown end block is a dash, not 0', () => {
        let table = null;
        const c = run(['democracyStatusBadge', 'renderDemocracyReferenda', 'mountDemocracyReferendaTable'], { document: { getElementById: () => ({}) }, makeTable: (o) => { table = o; } });
        assert.match(c.renderDemocracyReferenda({ referenda: [STUCK, { ...STUCK, status: 'Cancelled' }] }), /data-demreffilter="Cancelled">Cancelled \(1\)</);
        c.mountDemocracyReferendaTable([STUCK]);
        assert.ok(Array.from(table.columns.find(x => x.key === 'status').filter.options).includes('Cancelled'));
        const end = table.columns.find(x => x.key === 'endBlock').format;
        assert.equal(end({ endBlock: 1000 }), '1,000');
        assert.doesNotMatch(String(end({ endBlock: null })), /0/);
    });
});

describe('referendum page', () => {
    const h = { esc: escapeHtml, num: String, pdex: String, shortAddr: String, fmtDate: String, helpIcon: () => '', connectPrompt: () => '' };
    const body = (over) => ({ kind: 'referendum', id: '2', index: 2, title: 'Referendum #2', status: 'Ongoing', endBlock: END, threshold: 'SimpleMajority', thresholdLabel: 'simple majority',
        tally: { ayes: 7, nays: 2, turnout: 9, known: true }, electorate: 1000, currentBlock: HEAD, blockMs: 12000, now: 1, timeline: [], threadId: 'referendum-2', thread: null, sources: { chain: true }, ...over });
    test('the planned end of a cancelled referendum is not an event still to come', () => {
        const steps = referendumTimeline({ status: 'Cancelled', end: END, currentBlock: HEAD });
        const end = steps.find(s => s.key === 'end');
        assert.deepEqual([end.label, end.state], ['Voting was due to end', 'unknown']);
        assert.equal(steps.find(s => s.key === 'outcome').label, 'Cancelled');
        const html = renderGovDetailSummary(body({ status: 'Cancelled', timeline: steps }), h);
        assert.match(html, /Was due to end at block/);
        assert.doesNotMatch(html, /Ends at block|Time remaining/);
    });
    test('open page: the referendum leaving storage asks the server at once, and the vote buttons close', async () => {
        const els = {};
        const el = () => { const e = { innerHTML: '', querySelector: (s) => (els[s] = els[s] || el()), querySelectorAll: () => [], addEventListener: noop, removeEventListener: noop, contains: () => false, setAttribute: noop, getAttribute: () => null }; return e; };
        const root = el(), timeouts = [];
        let deliver = null, current = body();
        const api = { query: { democracy: { referendumInfoOf: (i, cb) => { deliver = cb; return Promise.resolve(noop); } } } };
        const page = createGovDetailPage({ root: () => root, h, visible: () => true, getApi: () => api, toAddress: (a) => a, account: () => null,
            fetchFn: async () => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(current)) }),
            timers: { setInterval: () => 1, clearInterval: noop, setTimeout: (fn, ms) => timeouts.push({ fn, ms }), clearTimeout: noop },
            location: () => ({ search: '', hash: '' }), env: {}, scrollTo: noop });
        const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r)); };
        page.open('democracy/referendum/2');
        await flush();
        current = body({ status: 'Cancelled' });
        deliver(NONE);
        const refetch = timeouts.find(x => x.ms === 8000);
        assert.ok(refetch, 'nothing was scheduled: the form stayed up until the 30 s poll');
        refetch.fn();
        await flush();
        assert.equal(page.current().status, 'Cancelled');
        assert.match(els['[data-gd-summary]'].innerHTML, /Voting has closed: this referendum is cancelled\./);
        page.stop();
    });
});

describe('home banner on an open page (guard)', () => {
    test('the next poll removes the banner once the server names no open referendum', async () => {
        const window = new Window({ url: 'https://explorer.test/' });
        try {
            window.document.body.innerHTML = '<div id="governance-notice-zone"></div>';
            let latest = { latestReferendum: { refIndex: 40, isActive: true }, latestProposal: null };
            const ctx = { document: window.document, localStorage: window.localStorage, fetch: async () => ({ ok: true, json: async () => latest }), governanceLastFetch: { latestReferendum: null, latestProposal: null }, showGovernanceToast: noop };
            vm.createContext(ctx);
            vm.runInContext(['getLsNumber', 'renderGovernanceBanner', 'removeGovernanceBanner'].map(n => bodyOf(SCRIPT, n)).join('\n') + '\nasync ' + bodyOf(SCRIPT, 'pollGovernanceLatest'), ctx);
            await ctx.pollGovernanceLatest();
            assert.match(window.document.body.textContent, /New Referendum #40\s+Voting is open/);
            latest = { latestReferendum: null, latestProposal: null };
            await ctx.pollGovernanceLatest();
            assert.equal(window.document.getElementById('gov-banner-referendum'), null);
        } finally { await window.happyDOM.close(); }
    });
});
