// Live bug (5 Dec 2026, build 0695963): /api/staking-rewards/<address> answered unclaimedComputing: true,
// unclaimedFresh: false and freshness.pending ['rewards.unpaid'] for hours, for every address, and the wallet's
// Unpaid Rewards tile said "Updating" for ever. The flag was `!unclaimedFresh`: it said "computing" whenever the
// cache stamp was old, whether or not anything was running, and a recompute that threw, hung, found no node, or
// lost the race with the forward pass never stamped the cache, so the flag could never clear. A recompute that
// hung also never left the per-process in-flight Set, so that stash was never retried in that worker.
//
// What must hold:
//   - unclaimedComputing is true only while a recompute is actually running, and never past a hard bound;
//   - a recompute that throws, hangs (is abandoned) or cannot run releases its state and is retried with
//     backoff, not on every read and not never;
//   - a stale but present list is served with unclaimedFresh false and a reason the page can show briefly;
//   - a fresh result clears all of it;
//   - the wallet tile leaves "Updating" for "May be behind" once nothing runs, or after the poll bound;
//   - the rewards indexer's permanent failures make an address Degraded only when they can matter to it.
//
// Second review (5 Dec 2026), each proved here:
//   A. a failed height stored with no events (events_count 0) is not "held in full": it may hide a payout;
//   B. a list never computed does not read as zero: the staking-rewards page and the stash row stay in their
//      existing computing/checking state while the list is not fresh;
//   C. an older recompute that ends after a newer one wrote the list writes nothing (and leaves the stamp alone);
//   D. a recompute that cannot even start (the database busy) is logged in one short line with its code;
//   E. a run the forward pass superseded does not grow the backoff.
//
// The handlers and the recompute are the real ones, lifted from server.js and run over a temp database; only
// the chain is fake. The clock is Date.now, moved by the test.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { Window } from 'happy-dom';
import { encodeAddress, decodeAddress } from '@polkadot/util-crypto';
import * as db from '../db.js';
import { summarizeRewards, buildClaimedIndex, claimedRewardKey } from '../lib/reward-dedup.js';
import { mergeUnclaimed } from '../lib/unclaimed-rewards.js';
import { balanceBreakdown, accountBalances } from '../lib/balance-locks.js';
import { walletRecentFields } from '../lib/wallet-recent-tx.js';
import { buildFreshness, lowestTailFrom, pollDeadlineMs } from '../lib/freshness.js';
import { isFreshRequest } from '../lib/gov-refresh.js';
import { createPayoutRefresh, PAYOUT_DOMAIN } from '../lib/payout-refresh.js';
import { STRINGS } from '../lib/refresh-ui.js';
import { escapeHtml } from '../lib/html-escape.js';
import { readRepo, bodyOf } from './helpers/source.js';
import { ME, OTHER, V1, V2, V3 } from './helpers/payout-events.js';
import { DatabaseSync } from 'node:sqlite';
import { settleJob, claimJob, backoffFor } from '../lib/unclaimed-jobs.js';
import { rewardsFrom, stashRowModel, STASH_COPY } from '../lib/stashes.js';
import * as chartUpdate from '../lib/chart-update.js';
import { REFRESH_UI } from '../lib/refresh-ui.js';
import { createLatest } from '../lib/wallet-aware.js';
const validatorEarnings = await import('../lib/validator-earnings.js').then(m => ({ ...m }), () => ({}));   // the earnings rule the lifted card calls

const SERVER = readRepo('server.js', import.meta.url);
const at88 = (a) => encodeAddress(decodeAddress(a), 88);
const num = (n) => ({ toNumber: () => Number(n), toString: () => String(n), toBigInt: () => BigInt(n) });
const opt = (v) => (v == null ? { isSome: false, isNone: true } : { isSome: true, isNone: false, unwrap: () => v });
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };
const MIN = 60_000;
// The longest a recompute may be reported as running: the page's own wait for an indexed domain (lib/freshness.js).
const BOUND = pollDeadlineMs(PAYOUT_DOMAIN, null);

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
// A helper the routes may call (absent on an older server.js: then nothing is lifted for it).
const optBody = (name) => { try { return bodyOf(SERVER, name); } catch { return ''; } };
// An address no other test here uses.
const fresh = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
const optLine = (start) => { const i = SERVER.indexOf(start); return i === -1 ? '' : SERVER.slice(i, SERVER.indexOf('\n', i)); };
const fakeRes = () => { const r = { headers: {}, statusCode: 200, body: undefined, set(k, v) { r.headers[k.toLowerCase()] = v; return r; }, status(c) { r.statusCode = c; return r; }, json(b) { r.body = JSON.parse(JSON.stringify(b)); return r; } }; return r; };

// The clock every part reads (the route's TTL, db.js's stamps).
const realNow = Date.now;
let clock = realNow.call(Date);
const dirs = [];
let H = null;
before(() => {
    Date.now = () => clock;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdx-unpaid-computing-'));
    dirs.push(dir);
    H = db.initDb(dir, true, { awaitMigrator: false });
    db.setSyncState('chain_index', { initialized: true, headSeen: 990, latestScannedBlock: 990, status: 'Synced' });
    db.setSyncState('staking_rewards', { initialized: true, headSeen: 990, latestScannedBlock: 990, backfillComplete: true, status: 'Synced' });
    db.setSyncState('transactions', { latestScannedBlock: 990, status: 'Synced' });
});
after(() => { Date.now = realNow; for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } } });

// One world: the real handlers and the real recompute over the temp database. `compute` is the chain read
// (lib/unclaimed-rewards.js computeStashUnclaimed); each call is counted.
// `dbApi`: the db module, or a stand-in for it (a test that makes one call fail). `warns`: every console.warn line.
function world({ compute, api = true, dbApi = db } = {}) {
    const calls = [];
    const warns = [];
    const chain = {
        rpc: { chain: { getHeader: async () => ({ number: num(1000) }) } },
        query: {
            system: { account: async () => ({ data: { free: num(5n * 10n ** 12n), reserved: num(0), frozen: num(0) } }) },
            // #192: the validators V1 to V3 are bonded (a payout is claimable only then); any other account is not.
            staking: { bonded: async (who) => opt([V1, V2, V3].map(at88).includes(String(who)) ? String(who) : null), nominators: async () => opt(null), ledger: async () => opt(null),
                activeEra: async () => opt({ index: num(510) }), erasValidatorReward: async () => null },
            session: { validators: async () => [] },
            proxy: { proxies: async () => [[], num(0)] },
            multisig: { multisigs: { entries: async () => [] } }
        },
        consts: { balances: { existentialDeposit: num(10n ** 12n) }, staking: { historyDepth: num(84) }, babe: {} }
    };
    const handlers = {};
    const ctx = {
        console: { warn: (...a) => { warns.push(a.map(String).join(' ')); }, log() {}, error() {} }, Number, String, Array, Set, Map, Math, Date, JSON, Promise, Object, Error,
        app: { get: (p, fn) => { handlers[p] = fn; } },
        globalApi: api ? chain : null, db: dbApi, summarizeRewards, balanceBreakdown, accountBalances, walletRecentFields, buildFreshness, lowestTailFrom, isFreshRequest,
        buildClaimedIndex, claimedRewardKey, mergeUnclaimed, unclaimedEraIndexCache: new Map(),
        computeStashUnclaimed: async (...a) => { calls.push(a[1]); return compute(calls.length, ...a); },
        isValidAddress: (a) => { try { decodeAddress(a); return true; } catch { return false; } },
        normalizeAddress: (a) => at88(a), requireRpc: () => true, isRpcReady: () => true,
        getIdentity: async () => 'Unknown', balanceToPDEX: (v) => Number(String(v)) / 1e12,
        UNCLAIMED_TTL: 20 * MIN, computingUnclaimed: new Set(),
        getNetworkInfo: async () => null, getMinNominatorBondCached: async () => 1,
        serverError: (res, err) => { res.status(500).json({ error: String(err && err.message) }); },
        computeRealizedApr: () => null, CHAIN_INDEX_INTERVAL_MS: 12_000, STAKING_REWARDS_INTERVAL_MS: 60_000, THIRTY_SECONDS: 30_000,
        setTimeout, clearTimeout, process: { env: {} }, DEV_API_TIMEOUT_MS: 30_000, readHeadSeen: (s) => Number(s && (s.headSeen || s.latestScannedBlock)) || 0,
        cacheMedium: () => {}
    };
    vm.createContext(ctx);
    vm.runInContext([optLine('const FRESHNESS_HEAD_TIMEOUT_MS'), optLine('const FRESHNESS_HEAD_MEMO_MS'), optLine('const freshnessHeadMemo'), bodyOf(SERVER, 'withTimeout'),
        bodyOf(SERVER, 'lowestHoleFrom'), 'async ' + bodyOf(SERVER, 'freshnessHead'), 'async ' + bodyOf(SERVER, 'routeFreshness'), bodyOf(SERVER, 'freshnessNow'),
        'async ' + bodyOf(SERVER, 'recomputeUnclaimed'), optBody('unclaimedStartFailed'), optLine('const BONDED_TTL_MS'), optBody('validatorsNotBonded'), optLine('const ROLE_RETRY_MS'), optBody('roleRead'), optBody('validatorIntent'), 'async ' + (optBody('stakingRole') || 'function stakingRole() {}'),
        routeSource('/api/wallet/:address'), routeSource('/api/staking-rewards/:address'), routeSource('/api/staking-rewards-status')].join('\n'), ctx);
    const call = async (p, params) => { const res = fakeRes(); await handlers[p]({ params, query: {}, path: p }, res); assert.equal(res.statusCode, 200, JSON.stringify(res.body)); return res.body; };
    const rewards = (who) => call('/api/staking-rewards/:address', { address: who });
    const wallet = (who) => call('/api/wallet/:address', { address: who });
    return { calls, warns, rewards, wallet, call };
}
const OWED = [{ era: 501, validator: at88(V1), amount: 4n * 10n ** 12n }];
// A stash whose list was computed once (rows present) and whose stamp is old: the live state.
function staleList(stash) {
    db.replaceUnclaimed(stash, [{ era: 500, validator: at88(V2), amount: 30.2221 }]);
    db.setKv('unclaimed_at:' + stash, clock - 21 * MIN);
}

describe('the unpaid list: computing means a recompute is running, never "the stamp is old"', () => {
    test('a recompute that throws releases its state: computing false, the stale list served with a reason, no retry on every read, a retry after the backoff', async () => {
        const S = at88(V3);
        staleList(S);
        let failing = true;
        const w = world({ compute: async () => { if (failing) throw new Error('exposure read: 1006 abnormal closure'); return { rows: OWED, emptyEras: [] }; } });
        await w.rewards(S);   // the read that starts the recompute
        await flush();        // ... which throws
        assert.equal(w.calls.length, 1);
        clock += 1000;
        const r = await w.rewards(S);
        assert.equal(r.unclaimedComputing, false, 'still "computing" after the recompute threw: the tile spins for ever');
        assert.equal(r.unclaimedFresh, false);
        assert.equal(r.unclaimedStaleReason, 'failed', 'a stale list carries the reason the page shows ("may be behind")');
        assert.equal(r.unclaimed.length, 1, 'the stale list is still served');
        assert.equal(r.summary.unclaimedTotal, 30.2221);
        assert.deepEqual(r.freshness.pending, ['rewards.unpaid'], 'the list is behind and says so');
        assert.equal(r.status, 'Synced');
        await flush();
        assert.equal(w.calls.length, 1, 'a failed recompute was retried at once on the next read (no backoff)');
        const wl = await w.wallet(S);
        assert.equal(wl.rewards.unclaimedFresh, false);
        assert.equal(wl.rewards.unclaimedComputing, false, '/api/wallet carries the same flag for the tile');
        assert.equal(wl.rewards.unclaimedStaleReason, 'failed');
        await flush();
        assert.equal(w.calls.length, 1);
        // past the backoff: retried, and this time it works
        failing = false;
        clock += 15 * MIN;
        await w.rewards(S);
        await flush();
        assert.equal(w.calls.length, 2, 'never retried after the backoff');
        const done = await w.rewards(S);
        assert.equal(done.unclaimedFresh, true);
        assert.equal(done.unclaimedComputing, false);
        assert.equal(done.unclaimedStaleReason, null);
        assert.deepEqual(done.freshness.pending, []);
        assert.deepEqual(done.unclaimed.map(u => `${u.era}:${u.validator}`), [`501:${at88(V1)}`]);
    });

    test('a recompute that hangs is reported as running only inside the bound, then abandoned, released and retried', async () => {
        const S = at88(V2);
        staleList(S);
        const w = world({ compute: async (n) => (n === 1 ? new Promise(() => {}) : { rows: OWED, emptyEras: [] }) });
        const first = await w.rewards(S);
        assert.equal(first.unclaimedComputing, true, 'a recompute was started by this read and is running');
        clock += MIN;
        const mid = await w.rewards(S);
        assert.equal(mid.unclaimedComputing, true);
        await flush();
        assert.equal(w.calls.length, 1, 'a second recompute started while the first was still inside its bound');
        clock += BOUND;   // well past the hard bound and its first backoff step
        await w.rewards(S);
        await flush();
        assert.equal(w.calls.length, 2, 'the hung recompute was never released: the stash is never retried');
        assert.equal(first.unclaimedStaleReason, 'computing');
        const done = await w.rewards(S);
        assert.equal(done.unclaimedFresh, true);
        assert.equal(done.unclaimedComputing, false);
        assert.deepEqual(done.freshness.pending, []);
    });

    test('nothing running (no node connection): computing is false, the reason says why, the list is still served', async () => {
        const S = at88(ME);
        staleList(S);
        const w = world({ api: false, compute: async () => { throw new Error('not reached'); } });
        const r = await w.rewards(S);
        await flush();
        const again = await w.rewards(S);
        assert.equal(again.unclaimedComputing, false, 'reported as computing with no node to compute from');
        assert.equal(again.unclaimedFresh, false);
        assert.equal(again.unclaimedStaleReason, 'unavailable');
        assert.equal(again.unclaimed.length, 1);
        assert.equal(w.calls.length, 0);
        assert.equal(r.unclaimed.length, 1);
    });

    test('a fresh result: fresh true, computing false, nothing pending (regression guard)', async () => {
        const S = at88(OTHER);
        db.setKv('unclaimed_at:' + S, clock);
        const w = world({ compute: async () => { throw new Error('not reached'); } });
        const r = await w.rewards(S);
        assert.equal(r.unclaimedFresh, true);
        assert.equal(r.unclaimedComputing, false);
        assert.deepEqual(r.freshness.pending, []);
        assert.equal(w.calls.length, 0);
    });
});

describe('permanent rewards-scan failures pin an address to Degraded only when they can matter to it', () => {
    // Block 5000 is one of the rewards indexer's permanent failures. The chain index holds it in full (its
    // block row and all of its events), and it pays nobody: it cannot hide a payout of anyone's.
    const B_CLEAN = 5000, B_PAYS_ME = 5001;
    const blockRow = (n, events) => {
        H.prepare('INSERT OR REPLACE INTO blocks(number, hash, events_count) VALUES(?,?,?)').run(n, '0xb' + n, events.length);
        events.forEach(([section, method, data], i) => H.prepare('INSERT OR REPLACE INTO events(hash, block_hash, block, event_index, section, method, data) VALUES(?,?,?,?,?,?,?)')
            .run(`0xe${n}-${i}`, '0xb' + n, n, i, section, method, JSON.stringify(data)));
    };
    const permanent = (n) => { for (let i = 0; i < 10; i++) db.recordScanFailure('staking_rewards', n, 'events could not be decoded at this height (F-006)'); };
    const degraded = (count) => db.setSyncState('staking_rewards', { initialized: true, headSeen: 990, latestScannedBlock: B_CLEAN - 1, backfillComplete: true,
        status: 'Degraded', retryableFailures: 0, permanentFailures: count, detail: `${count} blocks abandoned after repeated failures` });
    after(() => {
        H.prepare("DELETE FROM scan_failures WHERE indexer = 'staking_rewards'").run();
        db.setSyncState('staking_rewards', { initialized: true, headSeen: 990, latestScannedBlock: 990, backfillComplete: true, status: 'Synced' });
    });

    test('a failed block the chain index holds in full, paying nobody: the address is not Degraded; the status route names the block', async () => {
        blockRow(B_CLEAN, [['system', 'ExtrinsicSuccess', [{ weight: 1 }]]]);
        permanent(B_CLEAN);
        degraded(1);
        const S = at88(V1);
        db.setKv('unclaimed_at:' + S, clock);
        const w = world({ compute: async () => ({ rows: [], emptyEras: [] }) });
        const r = await w.rewards(S);
        assert.equal(r.status, 'Synced', 'a permanent failure that cannot touch this address pinned it to Degraded');
        assert.equal(r.index.permanentFailures, 1);
        assert.equal(r.index.permanentFailuresAffectAddress, false);
        const s = await w.call('/api/staking-rewards-status', {});
        assert.equal(s.status, 'Degraded', 'the indexer itself stays honest');
        assert.deepEqual(s.permanentFailureBlocks, [B_CLEAN], 'an operator cannot see which blocks were abandoned');
    });

    test('a failed block that paid this stash, or one the chain index does not hold: Degraded for that stash only', async () => {
        blockRow(B_PAYS_ME, [['staking', 'Rewarded', [at88(ME), { Staked: null }, '1000000000000']]]);
        permanent(B_PAYS_ME);
        degraded(2);
        db.setKv('unclaimed_at:' + at88(ME), clock);
        db.setKv('unclaimed_at:' + at88(V1), clock);
        const w = world({ compute: async () => ({ rows: [], emptyEras: [] }) });
        const mine = await w.rewards(at88(ME));
        assert.equal(mine.status, 'Degraded');
        assert.equal(mine.index.permanentFailuresAffectAddress, true);
        const other = await w.rewards(at88(V1));
        assert.equal(other.status, 'Synced');
        permanent(7777);   // a height the chain index never stored: unknown, so it may matter to anyone
        degraded(3);
        const unknown = await w.rewards(at88(V1));
        assert.equal(unknown.status, 'Degraded');
        assert.equal(unknown.index.permanentFailuresAffectAddress, true);
    });

    test('A: a failed block stored with no events at all (events_count 0) is not held in full: Degraded for every stash', async () => {
        const B_EMPTY = 5002;
        H.prepare("DELETE FROM scan_failures WHERE indexer = 'staking_rewards'").run();
        blockRow(B_EMPTY, []);   // the block row, events_count 0, and no event rows: its events were never stored
        permanent(B_EMPTY);
        degraded(1);
        const at = db.rewardStashesAtBlock(B_EMPTY);
        assert.equal(at.indexed, false, 'a block with no stored events counts as fully indexed: it can hide a missing reward');
        db.setKv('unclaimed_at:' + at88(V1), clock);
        const w = world({ compute: async () => ({ rows: [], emptyEras: [] }) });
        const r = await w.rewards(at88(V1));
        assert.equal(r.status, 'Degraded', 'the address read as complete over a block whose events were never stored');
        assert.equal(r.index.permanentFailuresAffectAddress, true);
    });
});

describe('the wallet tile leaves "Updating"', () => {
    const fmt = { pdex: (v) => Number(v || 0).toFixed(4), number: (n) => String(n), short: (a) => String(a).slice(0, 6) + '...', esc: escapeHtml };
    const none = { removed: [], held: [], expired: [], lagging: [], late: [], reorg: null };
    function tile(rewards, { setTimer = undefined } = {}) {
        const window = new Window();
        const doc = window.document;
        const state = { wallet: { address: at88(ME), rewards: { claimedTotal: 1, unpaidTotal: 30.2221, unpaidCount: 1, unpaidEntries: [{ era: 500, validator: at88(V2), amount: 30.2221 }], ...rewards } } };
        const t = { now: 5_000_000 };
        const pr = createPayoutRefresh({ doc, known: { apply: () => none }, post: { subscribe: () => () => {}, arm() {} }, data: () => state.wallet, same: (a, b) => a === b, fmt,
            now: () => t.now, ...(setTimer ? { setTimer } : {}) });
        doc.body.innerHTML = `<div class="staking-summary-grid">${pr.tileHtml(state.wallet)}</div>`;
        const mark = () => { const c = doc.querySelector('#wallet-unpaid-label .ui-chip'); return c ? c.textContent.trim() : null; };
        return { pr, state, t, mark, doc };
    }

    test('stale and nothing running: "May be behind" at once, never the spinner', () => {
        const p = tile({ unclaimedFresh: false, unclaimedComputing: false, unclaimedStaleReason: 'failed' });
        assert.equal(p.mark(), STRINGS.S14, 'a list no recompute is working on is shown as Updating');
        p.pr.paint({ reason: 'render' });
        assert.equal(p.mark(), STRINGS.S14);
    });

    test('running: "Updating" inside the bound, "May be behind" after it, repainted by one timer at the bound', () => {
        const timers = [];
        const p = tile({ unclaimedFresh: false, unclaimedComputing: true, unclaimedStaleReason: 'computing' }, { setTimer: (f, ms) => { timers.push({ f, ms }); return timers.length; } });
        p.pr.paint({ reason: 'render' });
        assert.equal(p.mark(), STRINGS.S1);
        p.t.now += BOUND - 1;
        p.pr.paint({ reason: 'resume' });
        assert.equal(p.mark(), STRINGS.S1);
        assert.equal(timers.length, 1, 'no single repaint at the bound: "Updating" stays until something else repaints');
        assert.ok(timers[0].ms <= BOUND && timers[0].ms > 0);
        p.t.now += 2;
        timers[0].f();
        assert.equal(p.mark(), STRINGS.S14, '"Updating" never times out');
    });

    test('fresh: no mark; an older server (no unclaimedComputing field) still shows the bare Updating, bounded', () => {
        const fresh = tile({ unclaimedFresh: true });
        assert.equal(fresh.mark(), null);
        const old = tile({ unclaimedFresh: false });
        assert.equal(old.mark(), STRINGS.S1);
        old.t.now += BOUND + 1;
        old.pr.paint({ reason: 'resume' });
        assert.equal(old.mark(), STRINGS.S14);
    });
});

describe('B: a list never computed does not read as zero', () => {
    // The real staking-rewards page (renderStakingRewards, lifted from script.js as test/staking-rewards-chart.test.js
    // lifts it) over happy-dom, fed the real route's body.
    const SCRIPT = readRepo('script.js', import.meta.url);
    const line = (start) => { const i = SCRIPT.indexOf(start); assert.ok(i >= 0, 'not in script.js: ' + start); return SCRIPT.slice(i, SCRIPT.indexOf('\n', i)); };
    function page() {
        const win = new Window({ url: 'https://explorer.test/staking-rewards', settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
        const doc = win.document;
        doc.body.innerHTML = '<div id="staking-rewards-results"></div>';
        win.HTMLCanvasElement.prototype.getContext = function () { return { canvas: this }; };
        win.matchMedia = (q) => ({ matches: false, media: q });
        class FakeChart { constructor(ctx, cfg) { this.canvas = ctx.canvas; this.config = cfg; this.data = cfg.data; this.options = cfg.options; } update() {} destroy() {} }
        const ctx = {
            console, Promise, Object, JSON, Array, Map, Set, String, Number, Math, Date, encodeURIComponent,
            window: win, document: doc, Chart: FakeChart, ...chartUpdate, REFRESH_UI, ...validatorEarnings, isSameAddress: (a, b) => a === b,
            stakingFormatPDEX: (v) => Number(v || 0).toFixed(4), stakingFormatNumber: (n) => String(n), stakingShortAddress: (x) => String(x).slice(0, 6), stakingEscapeHtml: escapeHtml, stateLine: globalThis.stateLine, icon: globalThis.icon, tileAmount: globalThis.tileAmount,
            createLatest, setTimeout: () => 0, formatLocalDateTime: () => 'now', downloadStakingRewardsCSV() {}, downloadStakingRewardsJSON() {}, downloadStakingRewardsTaxCSV() {},
            makeTable: (o) => { o.container.innerHTML = '<table><tr><td>' + o.rows.length + '</td></tr></table>'; }
        };
        vm.createContext(ctx);
        vm.runInContext([
            line('let stakingRewardsData = null;'), line('let stakingRewardsChart = null;'), line("let stakingRewardFilter = 'all';"),
            bodyOf(SCRIPT, 'getFilteredRewards'), bodyOf(SCRIPT, 'renderStakingAprCard'), bodyOf(SCRIPT, 'renderStakingRewards'), bodyOf(SCRIPT, 'renderStakingRewardsChart'),
            'globalThis.__render = (d) => { stakingRewardsData = d; renderStakingRewards(d); };'
        ].join('\n'), ctx);
        const results = doc.getElementById('staking-rewards-results');
        return { render: ctx.__render, title: () => (results.querySelector('h3') || { textContent: '' }).textContent.trim(), text: () => results.textContent };
    }
    // An inactive stash row (lib/stashes.js stashRowModel), its Unclaimed fact from the real body.
    const PDEX = 10n ** 12n;
    const rowFor = (stash, body) => ({ stash, account: stash, name: 'Gamma', source: 'talisman', via: 'own', multisig: false, failed: false, controller: stash, kind: 'inactive',
        chain: { bonded: String(500n * PDEX), unlocking: '0', validatorEntry: false, commission: 0, blocked: false, nominatorEntry: false, targets: [], payee: { kind: 'staked', account: '' },
            payeeRead: true, nextKeys: null, inSession: false },
        status: null, statusFailed: false, nominator: { nominating: false, targets: [], banners: [], earning: null }, rewards: rewardsFrom(body) });
    const unclaimedFact = (stash, body) => stashRowModel(rowFor(stash, body), { active: stash, isSame: (a, b) => a === b,
        limits: { minValidatorBond: String(100n * PDEX), minCommission: 0, historyDepth: 84, currentEra: 500, eraSeconds: 86_400, maxNominations: 16 } }).facts.find(f => f.id === 'rewards');

    // A stash nobody has computed: no rows, no stamp. Its first recompute fails, so nothing is running either.
    async function neverComputed(n) {
        const S = fresh(n);
        const w = world({ compute: async () => { throw new Error('exposure read: 1006 abnormal closure'); } });
        await w.rewards(S);
        await flush();
        clock += 1000;
        const body = await w.rewards(S);
        assert.equal(body.unclaimedFresh, false);
        assert.equal(body.unclaimedComputing, false, 'precondition: nothing is running');
        assert.equal(body.unclaimedStaleReason, 'failed');
        assert.equal(body.unclaimed.length, 0);
        assert.equal(body.claimed.length, 0);
        assert.equal(body.index.backfillComplete, true, 'precondition: the history is complete, so only the unpaid list is unknown');
        return { S, body };
    }

    // Amended 2026-12-24 (nav pages spec, section 0): the titles are in sentence case.
    test('the staking-rewards page: "Computing rewards", never "No staking rewards", while the list was never computed', async () => {
        const { body } = await neverComputed(41);
        const p = page();
        p.render(body);
        assert.notEqual(p.title(), 'No staking rewards', 'a list nobody has computed reads as "no rewards"');
        assert.equal(p.title(), 'Computing rewards');
        assert.match(p.text(), /Unpaid rewards are still being computed/);
        // a fresh, empty list is a real zero (regression guard)
        p.render({ ...body, unclaimedFresh: true, unclaimedComputing: false, unclaimedStaleReason: null });
        assert.equal(p.title(), 'No staking rewards');
    });

    test('the staking-rewards page with history: the background note stays while the unpaid list is not fresh', async () => {
        const { body } = await neverComputed(42);
        const p = page();
        const claimed = [{ era: 480, amount: 2, validator: at88(V1), block: 4000, timestamp: 1_700_000_000_000 }];
        p.render({ ...body, claimed, apr: { bondedAmount: 5, apr30d: 4.5 } });
        assert.match(p.text(), /Unpaid rewards are being computed in the background/, 'a list nobody has computed shows no sign it is unknown');
        p.render({ ...body, claimed, apr: { bondedAmount: 5, apr30d: 4.6 }, unclaimedFresh: true, unclaimedComputing: false, unclaimedStaleReason: null });
        assert.doesNotMatch(p.text(), /Unpaid rewards are being computed/);
    });

    test('the stash row: "Checking", never a total of 0, while the list was never computed', async () => {
        const { S, body } = await neverComputed(43);
        assert.deepEqual(rewardsFrom(body), { state: 'checking' }, 'a list nobody has computed is returned as ok with total 0');
        assert.equal(unclaimedFact(S, body).value, STASH_COPY['MS-08g']);
        // a fresh, empty list is a real "None" (regression guard)
        assert.equal(unclaimedFact(S, { ...body, unclaimedFresh: true, unclaimedStaleReason: null }).value, STASH_COPY['MS-08f']);
    });
});

describe('C: an older recompute that ends last never overwrites a newer one', () => {
    const OLD = [{ era: 499, validator: at88(V3), amount: 7n * 10n ** 12n }];
    const keys = (r) => r.unclaimed.map(u => `${u.era}:${u.validator}`);

    test('two overlapping runs, the older finishing last: the newer list stays, still fresh', async () => {
        const S = fresh(51);
        staleList(S);
        let finishOld = null;
        const w = world({ compute: async (n) => (n === 1 ? new Promise((res) => { finishOld = () => res({ rows: OLD, emptyEras: [] }); }) : { rows: OWED, emptyEras: [] }) });
        await w.rewards(S);           // run 1 starts and hangs
        clock += BOUND;               // past its bound and the first backoff: abandoned
        await w.rewards(S);           // run 2 starts ...
        await flush();                // ... and writes
        assert.equal(w.calls.length, 2);
        clock += 1000;
        const mid = await w.rewards(S);
        assert.equal(mid.unclaimedFresh, true);
        assert.deepEqual(keys(mid), [`501:${at88(V1)}`]);
        clock += 1000;
        finishOld();                  // run 1 ends last, with its older view of the chain
        await flush();
        const end = await w.rewards(S);
        assert.deepEqual(keys(end), [`501:${at88(V1)}`], 'the older run overwrote the newer list');
        assert.equal(end.unclaimedFresh, true, 'the stamp of the newer list was zeroed');
        assert.equal(w.calls.length, 2);
    });

    test('the write itself: a stamp newer than the run\'s start is left alone and nothing is written', () => {
        const S = fresh(52);
        const startedAt = clock;
        const gen = db.beginUnclaimedRecompute(S);
        clock += 5000;
        db.replaceUnclaimed(S, [{ era: 501, validator: at88(V1), amount: 4 }]);   // a newer run's list, stamped now
        const stamp = db.getUnclaimedComputedAt(S);
        clock += 5000;
        const out = db.replaceUnclaimedIfUnchanged(S, [{ era: 499, validator: at88(V3), amount: 7 }], gen, startedAt);
        assert.equal(out.written, false, 'an older run wrote over a list stamped after it started');
        assert.equal(db.getUnclaimedComputedAt(S), stamp, 'the newer stamp was changed');
        assert.deepEqual(db.getUnclaimed(S).map(r => r.era), [501]);
    });
});

describe('D: a recompute that cannot start is logged, not swallowed', () => {
    // The real error node:sqlite raises when another connection holds the write lock (SQLITE_BUSY, errcode 5).
    function busyError() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdx-unpaid-busy-'));
        dirs.push(dir);
        const f = path.join(dir, 'busy.db');
        const a = new DatabaseSync(f);
        a.exec('CREATE TABLE t(x)');
        const b = new DatabaseSync(f, { timeout: 0 });
        a.exec('BEGIN IMMEDIATE');
        let err = null;
        try { b.exec('BEGIN IMMEDIATE'); } catch (e) { err = e; }
        a.exec('ROLLBACK'); a.close(); b.close();
        assert.ok(err, 'precondition: the second connection was refused the lock');
        return err;
    }

    test('both routes: one short line with the error code when the lease cannot be claimed', async () => {
        const err = busyError();
        const S = fresh(61);
        staleList(S);
        const dbApi = { ...db, claimUnclaimedJob: () => { throw err; } };
        const w = world({ dbApi, compute: async () => ({ rows: OWED, emptyEras: [] }) });
        await w.rewards(S);
        await flush();
        const fromRewards = w.warns.filter(l => l.includes('SQLITE_BUSY'));
        assert.equal(fromRewards.length, 1, 'the failure to start was swallowed: ' + JSON.stringify(w.warns));
        assert.ok(fromRewards[0].includes(S), 'the line names the stash');
        assert.ok(!fromRewards[0].includes('\n') && fromRewards[0].length <= 200, 'one short line: ' + fromRewards[0]);
        await w.wallet(S);
        await flush();
        assert.equal(w.warns.filter(l => l.includes('SQLITE_BUSY')).length, 2, '/api/wallet swallowed it');
        assert.equal(w.calls.length, 0);
    });
});

describe('E: a superseded run does not grow the backoff', () => {
    test('settled superseded again and again: the failure count and the wait stay where they were', () => {
        let row = null, t = 1_000_000;
        for (let i = 0; i < 4; i++) {
            const c = claimJob(row, t, 'tok' + i);
            assert.ok(c, 'claimable after the wait');
            row = settleJob(c.row, 'tok' + i, 'superseded', t + 10);
            assert.equal(row.reason, 'superseded');
            assert.equal(row.failures, 0, 'a superseded run counted as a failure');
            assert.equal(row.retryAt - (t + 10), backoffFor(1), 'the wait after a superseded run grew');
            t = row.retryAt;
        }
        // after real failures, a superseded run keeps their count and their wait, no more
        const failed = settleJob({ token: 'f', running: true, startedAt: 0, failures: 2 }, 'f', 'failed', 100);
        assert.equal(failed.failures, 3);
        const sup = settleJob({ ...failed, token: 'g', running: true }, 'g', 'superseded', 200);
        assert.equal(sup.failures, 3, 'a superseded run added to the failures in a row');
        assert.equal(sup.retryAt, 200 + backoffFor(3));
    });

    test('through the route: a run the forward pass superseded is retried after the first step, not a growing one', async () => {
        const S = fresh(71);
        staleList(S);
        // every run loses the race: the forward pass bumps the stash's counter while it reads the chain
        const w = world({ compute: async () => { db.noteRewardedPairs({ reorged: [S] }); return { rows: OWED, emptyEras: [] }; } });
        for (let i = 1; i <= 3; i++) {
            await w.rewards(S);
            await flush();
            assert.equal(w.calls.length, i, 'not retried after the first backoff step: a superseded run grew the backoff');
            const r = await w.rewards(S);
            assert.equal(r.unclaimedStaleReason, 'superseded');
            assert.equal(r.unclaimedComputing, false);
            clock += backoffFor(1) + 1;   // the first step only: a growing backoff would still be waiting
        }
    });
});
