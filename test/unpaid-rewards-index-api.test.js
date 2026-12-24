// Story #179: /api/staking-rewards/:address and /api/wallet/:address serve unpaid rewards from the index
// (unpaid_rewards, written by the indexer; docs/unpaid-rewards-index.md), with no chain recalculation on request.
//
// The handlers are the real ones, lifted from server.js (as test/unpaid-rewards-computing.test.js lifts them) and
// run over a temp database. The chain is fake and counts every staking read; computeStashUnclaimed (the on-demand
// computation) is counted too.
//
// What must hold:
//   - once the index has completed its first backfill, the list comes from the table only: no on-demand run, no
//     era storage read, and the old per-address cache is not served;
//   - rows are summed per (era, validator) in planck, so unclaimed / unpaidEntries keep their shape;
//   - unclaimedIndexedEra and unclaimedIndex report the watermark; a lagging index is "May be behind"
//     (unclaimedFresh false, not computing, rewards.unpaid pending), never recalculated on request;
//   - the response's chain mark never runs past the block the index has applied payouts up to;
//   - a claimed row the index already applied does not hide a validator's remaining page;
//   - before the first complete backfill the on-demand path is a fallback for the eras the index has not reached;
//   - #192: an entry whose validator is not bonded now (Staking.Bonded, read at request time, cached a minute) is
//     not claimable: it is left out of unclaimed / unpaidEntries and their totals and listed apart;
//   - #192 follow-up: that read is bounded (about 3 s). A read that never answers does not hold the page: the route
//     answers, the entry stays claimable (as for a failed read), and nothing is kept for that validator.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { encodeAddress, decodeAddress } from '@polkadot/util-crypto';
import * as db from '../db.js';
import { summarizeRewards, buildClaimedIndex, claimedRewardKey } from '../lib/reward-dedup.js';
import { mergeUnclaimed } from '../lib/unclaimed-rewards.js';
import { balanceBreakdown, accountBalances } from '../lib/balance-locks.js';
import { walletRecentFields } from '../lib/wallet-recent-tx.js';
import { buildFreshness, lowestTailFrom } from '../lib/freshness.js';
import { isFreshRequest } from '../lib/gov-refresh.js';
import { readRepo, bodyOf } from './helpers/source.js';
import { ME, OTHER, V1, V2, V3 } from './helpers/payout-events.js';

const SERVER = readRepo('server.js', import.meta.url);
const at88 = (a) => encodeAddress(decodeAddress(a), 88);
const num = (n) => ({ toNumber: () => Number(n), toString: () => String(n), toBigInt: () => BigInt(n) });
const opt = (v) => (v == null ? { isSome: false, isNone: true } : { isSome: true, isNone: false, unwrap: () => v });
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };
const MIN = 60_000;
const PDEX = 10n ** 12n;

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
const optBody = (name) => { try { return bodyOf(SERVER, name); } catch { return ''; } };
const optLine = (start) => { const i = SERVER.indexOf(start); return i === -1 ? '' : SERVER.slice(i, SERVER.indexOf('\n', i)); };
const fakeRes = () => { const r = { headers: {}, statusCode: 200, body: undefined, set(k, v) { r.headers[k.toLowerCase()] = v; return r; }, status(c) { r.statusCode = c; return r; }, json(b) { r.body = JSON.parse(JSON.stringify(b)); return r; } }; return r; };

const realNow = Date.now;
let clock = realNow.call(Date);
const dirs = [];
let H = null;
before(() => {
    Date.now = () => clock;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdx-unpaid-index-api-'));
    dirs.push(dir);
    H = db.initDb(dir, true, { awaitMigrator: false });
    db.setSyncState('chain_index', { initialized: true, headSeen: 990, latestScannedBlock: 990, status: 'Synced' });
    db.setSyncState('staking_rewards', { initialized: true, headSeen: 990, latestScannedBlock: 990, backfillComplete: true, status: 'Synced' });
    db.setSyncState('transactions', { latestScannedBlock: 990, status: 'Synced' });
});
after(() => { Date.now = realNow; for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } } });

// The real handlers and the real recompute over the temp database. Every staking read of the fake chain is
// recorded by name; `eraReads` are the ones a reward recalculation needs.
// Staking.Bonded: the validators V1 to V3 are bonded unless listed in `unbonded` (a validator that stopped staking);
// any other account is not. `bond.reads` records each read's account; `bond.fail` makes the reads fail; `bond.stall`
// makes a validator's read never answer (a stalled RPC). The account's own read, which the routes make for its
// stake and which the bond check does not, still answers.
const VALIDATORS = new Set([V1, V2, V3].map(at88));
function world({ unbonded = [], validates = null, session = [], nominates = null } = {}) {
    const computeCalls = [];
    const reads = [];
    const bond = { unbonded: new Set(unbonded), reads: [], fail: false, stall: false };
    const staking = new Proxy({
        bonded: async (who) => {
            const a = String(who);
            bond.reads.push(a);
            if (bond.fail) throw new Error('rpc down');
            if (bond.stall && VALIDATORS.has(a)) return new Promise(() => {});
            return opt(VALIDATORS.has(a) && !bond.unbonded.has(a) ? a : null);
        },
        nominators: async (who) => opt(String(who) === nominates ? { targets: [at88(V2)] } : null), ...(validates === null ? {} : { validators: { size: async (who) => num(String(who) === validates ? 5 : 0) } }), ledger: async () => opt(null),
        activeEra: async () => opt({ index: num(511) })
    }, { get: (t, k) => { if (typeof k !== 'string') return t[k]; reads.push(k); return t[k] || (async () => null); } });
    const chain = {
        rpc: { chain: { getHeader: async () => ({ number: num(1000) }) } },
        query: {
            system: { account: async () => ({ data: { free: num(5n * 10n ** 12n), reserved: num(0), frozen: num(0) } }) },
            staking,
            session: { validators: async () => session },
            proxy: { proxies: async () => [[], num(0)] },
            multisig: { multisigs: { entries: async () => [] } }
        },
        consts: { balances: { existentialDeposit: num(10n ** 12n) }, staking: { historyDepth: num(84) }, babe: {} }
    };
    const handlers = {};
    const ctx = {
        console: { warn() {}, log() {}, error() {} }, Number, String, Array, Set, Map, Math, Date, JSON, Promise, Object, Error, BigInt,
        app: { get: (p, fn) => { handlers[p] = fn; } },
        globalApi: chain, db, summarizeRewards, balanceBreakdown, accountBalances, walletRecentFields, buildFreshness, lowestTailFrom, isFreshRequest,
        buildClaimedIndex, claimedRewardKey, mergeUnclaimed, unclaimedEraIndexCache: new Map(),
        computeStashUnclaimed: async (api, stash, eras) => { computeCalls.push({ stash, eras: [...eras] }); return { rows: [], emptyEras: [] }; },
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
        routeSource('/api/wallet/:address'), routeSource('/api/staking-rewards/:address')].join('\n'), ctx);
    const call = async (p, params) => { const res = fakeRes(); await handlers[p]({ params, query: {}, path: p }, res); assert.equal(res.statusCode, 200, JSON.stringify(res.body)); return res.body; };
    const eraReads = () => reads.filter(k => /^eras|^claimedRewards$/.test(k));
    return { ctx, chain, computeCalls, reads, eraReads, bond, rewards: (who) => call('/api/staking-rewards/:address', { address: who }), wallet: (who) => call('/api/wallet/:address', { address: who }) };
}

function resetIndex() {
    // A table this story adds may not exist on an older db.js: then there is nothing to clear.
    for (const t of ['unpaid_rewards', 'unpaid_rewards_eras', 'staking_rewards', 'staking_rewards_unclaimed']) { try { H.prepare(`DELETE FROM ${t}`).run(); } catch { /* absent */ } }
    H.prepare("DELETE FROM kv WHERE key LIKE 'unpaid_index:%' OR key LIKE 'unclaimed_%'").run();
}
// The index as the indexer leaves it after a complete backfill of eras 427..510, payouts applied up to block 985.
function completeIndex(extra = {}) {
    for (let e = 505; e <= 510; e++) db.replaceUnpaidEra(e, [], { validators: 2 });
    db.setUnpaidWatermark({ indexedEra: 510, targetEra: 510, windowStart: 427, appliedBlock: 985, backfillComplete: true, everComplete: true, updatedAt: clock, ...extra });
}
const row = (address, era, validator, page, amount, role = 'nominator') => ({ address, era, validator, page, amount, role });

describe('whether the account validates or nominates now, for the rate on /staking-rewards', () => {
    before(resetIndex);
    const S = at88(V1), N = at88(ME);
    test('the same facts as /api/wallet, and a validator waiting for a seat counts', async () => {
        const w = world({ validates: S, session: [at88(V2)], nominates: N });
        assert.deepEqual((await w.rewards(S)).staking, { isValidator: true, isNominator: false });
        assert.deepEqual((await w.rewards(at88(V2))).staking, { isValidator: true, isNominator: false });
        assert.deepEqual((await w.rewards(N)).staking, { isValidator: false, isNominator: true });
        assert.equal((await w.wallet(N)).staking.isNominator, true);
        for (const [who, want] of [[S, true], [at88(V2), true], [N, false]]) assert.equal((await w.wallet(who)).staking.isValidator, want, '/api/wallet says otherwise');
    });
    // The page asks again every 6 s while the unpaid list is computed (script.js): answered from the last read for a minute.
    const counted = (over = {}) => {
        const w = world({ validates: S, session: [at88(V2)], nominates: N, ...over }), n = { size: 0, session: 0, nominators: 0 }, q = w.chain.query;
        const size = q.staking.validators.size, validators = q.session.validators, nominators = q.staking.nominators;
        q.staking.validators.size = (a) => { n.size++; return size(a); };
        q.session.validators = () => { n.session++; return validators(); };
        q.staking.nominators = (a) => { n.nominators++; return nominators(a); };
        return { w, n };
    };
    test('a page that polls adds no reads, and the session is one read for every account', async () => {
        const { w, n } = counted();
        await Promise.all([w.rewards(N), w.rewards(N), w.rewards(S)]);
        assert.deepEqual(n, { size: 2, session: 1, nominators: 2 }, 'requests at the same moment do not share a read');
        for (let i = 0; i < 9; i++) await w.rewards(N);
        assert.deepEqual(n, { size: 2, session: 1, nominators: 2 });
        w.ctx.Date = { now: () => Date.now() + 61_000 };
        assert.deepEqual((await w.rewards(N)).staking, { isValidator: false, isNominator: true });
        assert.deepEqual(n, { size: 3, session: 2, nominators: 3 }, 'a minute later the facts are read again');
    });
    for (const which of ['size', 'session', 'nominators'])
        test(`a ${which} read that never answers: the list is served in bounded time, with null, and the next poll does not wait`, async () => {
            const w = world({ validates: S, session: [at88(V2)], nominates: N }), q = w.chain.query, never = () => new Promise(() => {});
            if (which === 'size') q.staking.validators.size = never; else if (which === 'session') q.session.validators = never; else q.staking.nominators = never;
            const waits = [];
            w.ctx.setTimeout = (f, ms) => { waits.push(ms); return setTimeout(f, 5); };   // the bound itself, not three seconds of it
            const answer = () => Promise.race([w.rewards(N), new Promise((r, no) => setTimeout(() => no(new Error('the list waits on the read')), 1000))]);
            const r = await answer();
            assert.deepEqual(r.staking, { isValidator: null, isNominator: null });
            assert.ok(Array.isArray(r.unclaimed));
            assert.ok(waits.includes(3000), 'not bounded by BONDED_READ_TIMEOUT_MS');
            waits.length = 0;
            assert.deepEqual((await answer()).staking, { isValidator: null, isNominator: null });
            assert.ok(!waits.includes(3000), 'the next poll waits on the stalled node again');
        });
    test('a read that fails claims nothing, and the rest of the answer stands', async () => {
        const r = await world().rewards(N);
        assert.deepEqual(r.staking, { isValidator: null, isNominator: null });
        assert.ok(Array.isArray(r.claimed));
    });
});

describe('index mode: the list comes from the table only', () => {
    before(resetIndex);

    test('staking-rewards and wallet serve the indexed rows, summed per (era, validator), with no chain recalculation', async () => {
        const S = at88(V1), N = at88(ME);
        completeIndex();
        db.replaceUnpaidEra(510, [row(S, 510, S, 0, 2n * PDEX, 'validator'), row(S, 510, S, 1, PDEX / 4n, 'validator'), row(N, 510, S, 0, 3n * PDEX)], { validators: 2 });
        db.replaceUnpaidEra(509, [row(N, 509, at88(V2), 0, 1_500_000_000_000n)], { validators: 2 });
        // An old per-address cache row (the on-demand path) must not be served any more.
        db.replaceUnclaimed(N, [{ era: 508, validator: at88(V3), amount: 99 }]);
        const w = world();
        const r = await w.rewards(N);
        await flush();
        assert.deepEqual(r.unclaimed.map(u => [u.era, u.validator, u.amount]), [[510, S, 3], [509, at88(V2), 1.5]]);
        assert.equal(r.summary.unclaimedTotal, 4.5);
        assert.equal(r.unclaimedFresh, true);
        assert.equal(r.unclaimedComputing, false);
        assert.equal(r.unclaimedStaleReason, null);
        assert.equal(r.unclaimedIndexedEra, 510);
        assert.equal(r.unclaimedIndex.appliedBlock, 985);
        assert.deepEqual(r.freshness.pending, []);
        const v = await w.rewards(S);
        assert.deepEqual(v.unclaimed.map(u => [u.era, u.validator, u.amount]), [[510, S, 2.25]], 'a validator\'s pages are one entry, summed in planck');
        const wl = await w.wallet(N);
        await flush();
        assert.equal(wl.rewards.unpaidTotal, 4.5);
        assert.equal(wl.rewards.unpaidCount, 2);
        assert.deepEqual(wl.rewards.unpaidEntries.map(e => `${e.era}:${e.validator}`), [`510:${S}`, `509:${at88(V2)}`]);
        assert.equal(wl.rewards.unclaimedFresh, true);
        assert.equal(wl.rewards.unclaimedComputing, false);
        assert.equal(wl.rewards.unclaimedIndexedEra, 510);
        assert.deepEqual(w.computeCalls, [], 'the on-demand computation ran on request');
        assert.deepEqual(w.eraReads(), [], `era storage was read on request: ${w.eraReads().join(', ')}`);
    });

    // #188 (amended wording): legacyEras stays a count, now of the eras listed from legacy (clipped) exposure as page 0.
    test('the index status counts the eras of the window listed from legacy (clipped) exposure', async () => {
        db.setUnpaidWatermark({ legacyEras: [427, 428] });
        const w = world();
        const r = await w.rewards(at88(ME));
        assert.equal(r.unclaimedIndex.legacyEras, 2, 'staking-rewards does not count the legacy eras');
        const wl = await w.wallet(at88(ME));
        await flush();
        assert.equal(wl.rewards.unclaimedIndex.legacyEras, 2, 'wallet does not count the legacy eras');
        db.setUnpaidWatermark({ legacyEras: [] });
    });

    test('an address the index owes nothing reads a real zero, fresh', async () => {
        const w = world();
        const r = await w.rewards(at88(OTHER));
        assert.deepEqual(r.unclaimed, []);
        assert.equal(r.summary.unclaimedTotal, 0);
        assert.equal(r.unclaimedFresh, true);
        assert.deepEqual(w.computeCalls, []);
    });

    test('the response\'s chain mark does not run past the block the index has applied payouts up to', async () => {
        const w = world();
        const r = await w.wallet(at88(ME));
        assert.ok(r.freshness.indexed.chain <= 985, `chain mark ${r.freshness.indexed.chain} is past the applied block 985`);
        const s = await w.rewards(at88(ME));
        assert.ok(s.freshness.indexed.chain <= 985);
    });

    test('a claimed row the index already applied does not hide a validator\'s remaining page; a newer one does', async () => {
        const S = at88(V1), N = at88(ME);
        db.insertStakingRewards([
            { id: 'r-old', stash: S, amount: 2, era: 510, validator: S, block: 980, blockHash: '0xb980', eventIndex: 1, timestamp: 1 },
            { id: 'r-new', stash: N, amount: 1.5, era: 509, validator: at88(V2), block: 988, blockHash: '0xb988', eventIndex: 1, timestamp: 2 }
        ]);
        const w = world();
        const v = await w.rewards(S);
        assert.deepEqual(v.unclaimed.map(u => [u.era, u.amount]), [[510, 2.25]], 'page 0 paid at block 980 (applied) hid page 1, still owed');
        const n = await w.rewards(N);
        assert.deepEqual(n.unclaimed.map(u => u.era), [510], 'a payout at block 988 (after the applied block 985) did not hide its pair');
    });
});

describe('a lagging index is "May be behind", never recalculated on request', () => {
    before(resetIndex);

    test('the last cycle is old: not fresh, not computing, reason behind, pending; no on-demand run', async () => {
        const N = at88(ME);
        completeIndex({ updatedAt: clock - 30 * MIN });
        db.replaceUnpaidEra(510, [row(N, 510, at88(V1), 0, 3n * PDEX)], { validators: 2 });
        const w = world();
        const r = await w.rewards(N);
        await flush();
        assert.equal(r.unclaimedFresh, false);
        assert.equal(r.unclaimedComputing, false);
        assert.equal(r.unclaimedStaleReason, 'behind');
        assert.deepEqual(r.freshness.pending, ['rewards.unpaid']);
        assert.deepEqual(r.unclaimed.map(u => u.era), [510], 'the indexed rows are still served');
        const wl = await w.wallet(N);
        await flush();
        assert.equal(wl.rewards.unclaimedFresh, false);
        assert.equal(wl.rewards.unclaimedComputing, false);
        assert.equal(wl.rewards.unclaimedStaleReason, 'behind');
        assert.deepEqual(w.computeCalls, []);
        assert.deepEqual(w.eraReads(), []);
    });

    test('an ended era not indexed yet: behind', async () => {
        completeIndex({ targetEra: 511, backfillComplete: false });
        const w = world();
        const r = await w.rewards(at88(ME));
        await flush();
        assert.equal(r.unclaimedFresh, false);
        assert.equal(r.unclaimedStaleReason, 'behind');
        assert.equal(r.unclaimedIndexedEra, 510);
        assert.deepEqual(w.computeCalls, [], 'after the first complete backfill a lagging index is never recalculated on request');
    });
});

describe('before the first complete backfill: the on-demand path is a fallback for the eras the index has not reached', () => {
    before(resetIndex);

    test('indexed eras from the table, the others from the on-demand cache; the recompute reads only the eras not indexed', async () => {
        const N = at88(ME);
        db.replaceUnpaidEra(509, [], { validators: 2 });
        db.replaceUnpaidEra(510, [row(N, 510, at88(V1), 0, 3n * PDEX)], { validators: 2 });
        db.setUnpaidWatermark({ indexedEra: null, targetEra: 510, windowStart: 427, appliedBlock: 985, backfillComplete: false, everComplete: false, updatedAt: clock });
        // The on-demand cache: era 505 (not indexed) is served from it, its stale copy of era 510 is not.
        db.replaceUnclaimed(N, [{ era: 505, validator: at88(V2), amount: 7 }, { era: 510, validator: at88(V1), amount: 99 }]);
        db.setKv('unclaimed_at:' + N, clock - 21 * MIN);
        const w = world();
        const r = await w.rewards(N);
        await flush();
        assert.deepEqual(r.unclaimed.map(u => [u.era, u.amount]), [[510, 3], [505, 7]]);
        assert.equal(r.unclaimedFresh, false);
        assert.equal(w.computeCalls.length, 1, 'the fallback did not run for the eras the index has not reached');
        const eras = w.computeCalls[0].eras;
        assert.ok(!eras.includes(509) && !eras.includes(510), 'the fallback re-read eras the index already holds');
        assert.ok(eras.includes(505) && eras.includes(427));
    });
});

// #192: pallet-staking pays a reward only while the validator's stash is bonded; a validator that stopped staking makes
// every payout of its eras fail with NotStash, and only the fee is charged. Its entries are not claimable.
describe('#192: rewards from a validator that stopped staking are not claimable', () => {
    before(resetIndex);
    const N = at88(ME), A = at88(V1), B = at88(V2);
    // Owed by A in era 510 and by B in eras 510 and 509; B stopped staking.
    function seed() {
        completeIndex();
        db.replaceUnpaidEra(510, [row(N, 510, A, 0, 3n * PDEX), row(N, 510, B, 0, 2n * PDEX)], { validators: 2 });
        db.replaceUnpaidEra(509, [row(N, 509, B, 0, PDEX)], { validators: 2 });
    }
    const keys = (list) => (list || []).map(u => `${u.era}:${u.validator}`);
    const ALL = [`510:${A}`, `510:${B}`, `509:${B}`].sort();

    test('staking-rewards: out of unclaimed and its totals, listed under unclaimable with the reason', async () => {
        seed();
        const w = world({ unbonded: [B] });
        const r = await w.rewards(N);
        assert.deepEqual(keys(r.unclaimed), [`510:${A}`]);
        assert.equal(r.summary.unclaimedTotal, 3);
        assert.equal(r.summary.unclaimedCount, 1);
        assert.ok(Array.isArray(r.unclaimable), 'no unclaimable list');
        assert.deepEqual(r.unclaimable.map(u => [u.era, u.validator, u.amount, u.reason]), [[510, B, 2, 'validator-not-bonded'], [509, B, 1, 'validator-not-bonded']]);
        assert.equal(r.summary.unclaimableCount, 2);
        assert.equal(r.summary.unclaimableTotal, 3);
    });

    test('wallet: unpaidEntries (what Pay out signs) holds only claimable entries; the rest is counted apart', async () => {
        seed();
        const w = world({ unbonded: [B] });
        const wl = await w.wallet(N);
        await flush();
        assert.deepEqual(keys(wl.rewards.unpaidEntries), [`510:${A}`], 'a payout the chain will refuse is offered for signing');
        assert.equal(wl.rewards.unpaidCount, 1);
        assert.equal(wl.rewards.unpaidTotal, 3);
        assert.deepEqual(keys(wl.rewards.unclaimable), [`510:${B}`, `509:${B}`]);
        assert.equal(wl.rewards.unclaimableCount, 2);
        assert.equal(wl.rewards.unclaimableTotal, 3);
    });

    test('checked at read time: not read again inside a minute, and a validator that bonds again is claimable again after it', async () => {
        seed();
        const w = world({ unbonded: [B] });
        assert.deepEqual(keys((await w.rewards(N)).unclaimed), [`510:${A}`]);
        w.bond.unbonded.delete(B);   // B bonds again
        clock += 30_000;
        assert.deepEqual(keys((await w.rewards(N)).unclaimed), [`510:${A}`], 'the bond state was not cached');
        assert.equal(w.bond.reads.filter(a => a === B).length, 1, 'the bond state was read again inside the cache window');
        clock += 31_000;
        const later = await w.rewards(N);
        assert.deepEqual(keys(later.unclaimed).sort(), ALL, 'a validator that bonded again stayed unclaimable');
        assert.deepEqual(later.unclaimable, []);
    });

    test('a failed read hides nothing (the entry stays claimable) and is not cached', async () => {
        seed();
        const w = world({ unbonded: [B] });
        w.bond.fail = true;
        const r = await w.rewards(N);
        assert.deepEqual(keys(r.unclaimed).sort(), ALL);
        assert.deepEqual(r.unclaimable, []);
        w.bond.fail = false;
        assert.deepEqual(keys((await w.rewards(N)).unclaimed), [`510:${A}`], 'the failed read was cached');
    });

    // Follow-up: a stalled RPC. Both routes wait on the bond check, so a Staking.Bonded read that never answers would
    // hold the page up to the provider's own timeout (60 s). The read is bounded at about 3 s; one that takes longer
    // is a failed read: the entry stays claimable and nothing is kept, so the next request reads it again. Measured in
    // real time (the test clock fakes Date.now only); the guard is 4.5 s.
    const LATE = Symbol('no answer');
    const within = (p, ms) => { let t; return Promise.race([p, new Promise(r => { t = setTimeout(() => r(LATE), ms); })]).finally(() => clearTimeout(t)); };
    async function answered(call) {
        const t0 = performance.now();
        const body = await within(call(), 4500);
        const ms = Math.round(performance.now() - t0);
        assert.notEqual(body, LATE, 'no answer in 4.5 s: the route waits on a Staking.Bonded read that never answers');
        assert.ok(ms >= 2500, `answered after ${ms} ms: the bound is about 3 s, so a read is not given up on before then`);
        return body;
    }

    test('a bond read that never answers: staking-rewards answers within the bound, lists the entries, and keeps nothing', { timeout: 30_000 }, async () => {
        seed();
        const w = world({ unbonded: [B] });
        w.bond.stall = true;
        const r = await answered(() => w.rewards(N));
        assert.deepEqual(keys(r.unclaimed).sort(), ALL, 'an entry whose bond could not be read was hidden');
        assert.deepEqual(r.unclaimable, []);
        assert.equal(r.summary.unclaimableCount, 0);
        w.bond.stall = false;
        const next = await w.rewards(N);
        assert.equal(w.bond.reads.filter(a => a === B).length, 2, 'the read that never answered was kept: B was not read again');
        assert.deepEqual(keys(next.unclaimed), [`510:${A}`]);
        assert.equal(next.summary.unclaimableCount, 2);
    });

    test('a bond read that never answers: the wallet answers within the bound and Pay out still lists the entries', { timeout: 30_000 }, async () => {
        seed();
        const w = world({ unbonded: [B] });
        w.bond.stall = true;
        const wl = await answered(() => w.wallet(N));
        await flush();
        assert.deepEqual(keys(wl.rewards.unpaidEntries).sort(), ALL, 'an entry whose bond could not be read was hidden from Pay out');
        assert.equal(wl.rewards.unpaidCount, 3);
        assert.deepEqual(wl.rewards.unclaimable, []);
        assert.equal(wl.rewards.unclaimableCount, 0);
    });
});
