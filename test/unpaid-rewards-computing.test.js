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
function world({ compute, api = true } = {}) {
    const calls = [];
    const chain = {
        rpc: { chain: { getHeader: async () => ({ number: num(1000) }) } },
        query: {
            system: { account: async () => ({ data: { free: num(5n * 10n ** 12n), reserved: num(0), frozen: num(0) } }) },
            staking: { bonded: async () => opt(null), nominators: async () => opt(null), ledger: async () => opt(null),
                activeEra: async () => opt({ index: num(510) }), erasValidatorReward: async () => null },
            session: { validators: async () => [] },
            proxy: { proxies: async () => [[], num(0)] },
            multisig: { multisigs: { entries: async () => [] } }
        },
        consts: { balances: { existentialDeposit: num(10n ** 12n) }, staking: { historyDepth: num(84) }, babe: {} }
    };
    const handlers = {};
    const ctx = {
        console: { warn() {}, log() {}, error() {} }, Number, String, Array, Set, Map, Math, Date, JSON, Promise, Object, Error,
        app: { get: (p, fn) => { handlers[p] = fn; } },
        globalApi: api ? chain : null, db, summarizeRewards, balanceBreakdown, accountBalances, walletRecentFields, buildFreshness, lowestTailFrom, isFreshRequest,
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
        'async ' + bodyOf(SERVER, 'recomputeUnclaimed'),
        routeSource('/api/wallet/:address'), routeSource('/api/staking-rewards/:address'), routeSource('/api/staking-rewards-status')].join('\n'), ctx);
    const call = async (p, params) => { const res = fakeRes(); await handlers[p]({ params, query: {}, path: p }, res); assert.equal(res.statusCode, 200, JSON.stringify(res.body)); return res.body; };
    const rewards = (who) => call('/api/staking-rewards/:address', { address: who });
    const wallet = (who) => call('/api/wallet/:address', { address: who });
    return { calls, rewards, wallet, call };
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
