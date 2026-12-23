// What a scanner does when system.events of a block cannot be read from the chain: use the stored copy when it is
// complete, retry for free when the node was away, and otherwise record the real reason. The real functions of
// server.js with the real database; only the chain is fake.

import { test, describe, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { encodeAddress, decodeAddress } from '@polkadot/util-crypto';
import * as db from '../db.js';
import * as rpcErrors from '../lib/rpc-errors.js';
import { buildTxRowFromEventRow, eventTxId } from '../lib/tx-from-event.js';
import { attributeBatchRewards, isBatchDelimiter, isAttributableBatch } from '../lib/reward-attribution.js';
import { bodyOf, readRepo } from './helpers/source.js';

const stored = await import('../lib/stored-events.js').catch(() => ({}));
const SERVER = readRepo('server.js', import.meta.url);
const opt = (name) => { try { return bodyOf(SERVER, name); } catch { return ''; } };
const at88 = (b) => encodeAddress(new Uint8Array(32).fill(b), 88);
const [ALICE, BOB, VAL] = [at88(1), at88(2), at88(3)];
const N = 984718, HASH = '0x' + 'a1'.repeat(32), MOTION = '0x' + 'b2'.repeat(32);
const hex = (h) => ({ toHex: () => h, toString: () => h });
const CAP = 10;

const DECODE = "Unable to decode storage system.events:: createType(Lookup26):: Vec<EventRecord>:: Decoded input doesn't match input, received 0x0c00000000000000b0116209 (64 bytes), created 0x0c00000000000000b0116209 (67 bytes)";
const DECODE_WITH_WORDS = "createType(Lookup26):: Enum(socket hang up):: Unable to decode, rpc not ready, websocket is not connected";
const AWAY = 'disconnected from wss://user:secret@node.internal:9944: 1006:: Abnormal Closure';

const dirs = [];
beforeEach(() => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pdex-fb-')); dirs.push(d); db.initDb(d, false, { awaitMigrator: false }); });
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const ev = (i, section, method, data, extrinsicIndex = 1, over = {}) => ({ hash: `${HASH}-${i}`, txHash: '0xt', blockHash: HASH, block: N, eventIndex: i, extrinsicIndex, section, method, data,
    signerAddress: 'System', signerName: 'System', timestamp: 1_650_000_000_000, status: 'success', ...over });
const OK_INFO = { weight: '1', class: 'Normal', paysFee: 'Yes' };
const store = (events, { hash = HASH, count = events.length, timestamp = 1_650_000_000_000 } = {}) => {
    db.insertBlocks([{ number: N, hash, authorAddress: VAL, authorName: 'v', extrinsicsCount: 2, eventsCount: count, timestamp }]);
    db.insertEvents(events);
};

function world({ error = DECODE, strict = true, payout = null, proposal = undefined, proposalError = 'No response received from RPC endpoint in 60s', events = null } = {}) {
    const boom = () => { throw new Error(error); };
    const read = async () => { if (proposal === undefined) throw new Error(proposalError); return proposal; };
    const logs = [];
    const say = (...a) => logs.push(a.join(' '));
    const ctx = {
        console: { log: say, warn: say, error: say }, Number, String, Array, Set, Map, Math, Date, JSON, Promise, Object, Error, BigInt, RegExp,
        db, ...rpcErrors, ...stored, buildTxRowFromEventRow, eventTxId, attributeBatchRewards, isBatchDelimiter, isAttributableBatch,
        encodeAddress, decodeAddress, chainSS58: 88, EVENTS_STRICT: strict, BLOCKS_FETCH_CONCURRENCY: 4, SKIP_RECORD_MAX: 2000, SCAN_MAX_ATTEMPTS: CAP, TREASURY_ACCOUNT: at88(9), ACCOUNT_LINK_RULES: [],
        eventsAtCache: { get: () => undefined, set() {} }, isRpcReady: () => true,
        blockHashCache: { evict() {} }, noteReorgedRewards() {},
        getBlockHashCached: async () => hex(HASH), getBlockTimestampAt: async () => null, getBlockTimestamp: () => 1,
        getBlockCached: async () => ({ block: { extrinsics: [{ method: {} }, { method: payout }] } }),
        warnNoHistoricalEvents() {}, noteIdentityEvents() {}, noteRewardEvents() {}, noteUnnamed() {}, attachAccounts() {}, govCallsOf: () => [],
        getIdentityForStore: async () => ({ known: true, name: 'n' }), getBlockTolerant: async () => null,
        globalApi: { at: async () => ({ query: { system: { events: async () => events || boom() } } }), derive: { chain: { getHeader: async () => ({ author: VAL }) } },
            rpc: { chain: { getBlock: async () => ({ block: { header: { hash: hex(HASH) }, extrinsics: [] } }) } },
            query: { treasury: { proposals: { at: read } }, council: { proposalOf: { at: read } } } }
    };
    vm.createContext(ctx);
    vm.runInContext([ctx.shortErrorMessage ? '' : bodyOf(SERVER, 'shortErrorMessage'), 'async ' + bodyOf(SERVER, 'getEventsAtBlock'), opt('storedEventsFor'), opt('eventsReason'),
        bodyOf(SERVER, 'normalizeAddress'), bodyOf(SERVER, 'formatPDEX'), bodyOf(SERVER, 'balanceToPDEX'), bodyOf(SERVER, 'buildFinancialTransactionFromEvent'), bodyOf(SERVER, 'deferTransientScan'),
        bodyOf(SERVER, 'govEventFields'), bodyOf(SERVER, 'govNum'), bodyOf(SERVER, 'govStr'),
        bodyOf(SERVER, 'parseRewardedEvent'), bodyOf(SERVER, 'findPayoutInfo'), bodyOf(SERVER, 'extractPayoutInfo'),
        'async ' + bodyOf(SERVER, 'scanBlockForTransactions'), 'async ' + bodyOf(SERVER, 'scanBlockForGovernance'), 'async ' + bodyOf(SERVER, 'scanBlockForRewards'),
        'async ' + bodyOf(SERVER, 'scanSingleBlock'), 'async ' + bodyOf(SERVER, 'scanChainRange'), bodyOf(SERVER, 'deferTransientChainHeights'), bodyOf(SERVER, 'recordChainScanFailures'), bodyOf(SERVER, 'deriveTransactionsFromLocalEvents'),
        'async ' + bodyOf(SERVER, 'repairReorgedBlock'),
        'globalThis.__s = { repair: repairReorgedBlock, transactions: scanBlockForTransactions, governance: (n) => scanBlockForGovernance(n, ["council"]), staking_rewards: scanBlockForRewards, chain: scanChainRange, record: recordChainScanFailures, derive: deriveTransactionsFromLocalEvents, getEventsAtBlock };'
    ].join('\n'), ctx);
    const plain = (f) => async (...a) => JSON.parse(JSON.stringify(await f(...a)));
    return { logs, raw: ctx.__s, transactions: plain(ctx.__s.transactions), governance: plain(ctx.__s.governance), staking_rewards: plain(ctx.__s.staking_rewards) };
}
const row = (indexer) => db.getScanFailures(indexer, 10, 1000).find(r => r.block === N);
const SCANNERS = ['transactions', 'governance', 'staking_rewards'];
const TRANSFER_BLOCK = () => [ev(0, 'system', 'ExtrinsicSuccess', [OK_INFO], 0), ev(1, 'balances', 'Transfer', [ALICE, BOB, '1,500,000,000,000,000']), ev(2, 'system', 'ExtrinsicSuccess', [OK_INFO])];

describe('a complete stored copy replaces the read that failed', () => {
    test('transactions: the transfer row is the one the chain index derives, same id', async () => {
        store(TRANSFER_BLOCK());
        const r = await world().transactions(N);
        assert.equal(r.ok, true);
        assert.equal(r.transactions.length, 1);
        const t = r.transactions[0];
        assert.deepEqual([t.hash, t.from, t.to, t.numericAmount, t.block, t.blockHash, t.eventIndex, t.timestamp, t.method], [`event-${HASH}-1`, ALICE, BOB, 1500, N, HASH, 1, 1_650_000_000_000, 'balances.Transfer']);
        assert.equal(row('transactions'), undefined, 'a failure was recorded for a block that was read');
    });
    test('a block with nothing of interest is a clean scan for all three', async () => {
        store([ev(0, 'system', 'ExtrinsicSuccess', [OK_INFO], 0)]);
        for (const s of SCANNERS) assert.equal((await world()[s](N)).ok, true, s);
    });
    test('transactions: one rounded stored amount refuses the copy, because the row written from it would stay for ever', async () => {
        for (const data of [[ALICE, BOB, '1.2346 kPDEX'], { from: ALICE, to: BOB, amount: '1.2346 kPDEX' }]) {
            store([...TRANSFER_BLOCK().slice(0, 2), ev(2, 'balances', 'Transfer', data)]);
            const r = await world().transactions(N);
            assert.deepEqual([r.ok, r.transactions], [false, []]);
            assert.match(row('transactions').lastError, /F-006.*Decoded input doesn't match input/);
            db.initDb(dirs[dirs.push(fs.mkdtempSync(path.join(os.tmpdir(), 'pdex-fb-'))) - 1], false, { awaitMigrator: false });
        }
    });
    test('a transfer whose stored data cannot be read is not dropped: the block keeps failing', async () => {
        store([ev(0, 'balances', 'Transfer', [ALICE, BOB, 'unreadable'])]);
        assert.equal((await world().transactions(N)).ok, false);
        assert.match(row('transactions').lastError, /F-006/);
    });
    test('governance: resolving events, named and positional, with grouped numbers', async () => {
        store([ev(0, 'council', 'Closed', [MOTION, '7', '0']), ev(1, 'council', 'Executed', { proposalHash: MOTION, result: 'Ok' }), ev(2, 'treasury', 'Awarded', { proposalIndex: '1,234', award: '5', account: BOB })]);
        const r = await world().governance(N);
        assert.equal(r.ok, true);
        assert.deepEqual(r.motions.map(m => [m.kind, m.hash, m.block, m.eventIndex, m.at, m.ayes ?? null, m.nays ?? null]),
            [['closed', MOTION, N, 0, 1_650_000_000_000, 7, 0], ['executed', MOTION, N, 1, 1_650_000_000_000, null, null]]);
        assert.deepEqual(r.treasury, [{ id: 1234, status: 'awarded', resolvedBlock: N, resolvedAt: 1_650_000_000_000 }]);
    });
    test('governance: a proposal needs its details from the chain; the node being away defers it, and stores no half row', async () => {
        store([ev(0, 'council', 'Proposed', [ALICE, '12', MOTION, '4'])]);
        const r = await world().governance(N);
        assert.deepEqual([r.ok, r.transient, r.motions], [false, true, []]);
        assert.equal(row('governance').attempts, 0);
    });
    test('governance: details the chain cannot give are a counted failure that keeps both reasons', async () => {
        store([ev(0, 'council', 'Proposed', [ALICE, '12', MOTION, '4'])]);
        const r = await world({ proposalError: 'createType(Call):: no such call' }).governance(N);
        assert.deepEqual([r.ok, r.transient ?? false, r.motions], [false, false, []]);
        assert.equal(row('governance').attempts, 1);
        assert.match(row('governance').lastError, /F-006.*Decoded input doesn't match input.*stored copy.*no such call/);
    });
    test('governance: with the details the proposal is complete', async () => {
        store([ev(0, 'council', 'Proposed', [ALICE, '12', MOTION, '4'])]);
        const r = await world({ proposal: { isSome: true, unwrap: () => ({ section: 'treasury', method: 'approveProposal' }) } }).governance(N);
        assert.equal(r.ok, true);
        assert.deepEqual([r.motions[0].motionIndex, r.motions[0].hash, r.motions[0].proposer, r.motions[0].threshold, r.motions[0].method], [12, MOTION, ALICE, 4, 'approveProposal']);
    });
    const PAYOUT = { section: 'staking', method: 'payoutStakers', args: [VAL, 501] };
    test('staking rewards: exact stored amounts are used, with era and validator from the block', async () => {
        store([ev(0, 'staking', 'Rewarded', { stash: ALICE, amount: '15,437,900,000,001' })]);
        const r = await world({ payout: PAYOUT }).staking_rewards(N);
        assert.equal(r.ok, true);
        assert.deepEqual([r.rewards[0].stash, r.rewards[0].amount, r.rewards[0].era, r.rewards[0].validator, r.rewards[0].eventIndex], [ALICE, 15.437900000001, 501, VAL, 0]);
    });
    test('staking rewards: a rounded stored amount is not a payout figure, so the block keeps failing', async () => {
        store([ev(0, 'staking', 'Reward', [ALICE, '15.4379 mPDEX'])]);
        assert.equal((await world({ payout: PAYOUT }).staking_rewards(N)).ok, false);
        assert.match(row('staking_rewards').lastError, /F-006.*Decoded input doesn't match input/);
    });
});

describe('an incomplete stored copy is never used', () => {
    const other = '0x' + 'ff'.repeat(32);
    const cases = {
        'no block row': () => db.insertEvents(TRANSFER_BLOCK()),
        'another hash than the canonical one': () => store(TRANSFER_BLOCK(), { hash: other }),
        'events_count 0 (the 19 production blocks)': () => store([], { count: 0 }),
        'fewer rows than events_count': () => store(TRANSFER_BLOCK(), { count: 4 }),
        'more rows than events_count': () => store(TRANSFER_BLOCK(), { count: 2 }),
        'a row of a discarded fork among them': () => store([...TRANSFER_BLOCK().slice(0, 2), ev(2, 'system', 'ExtrinsicSuccess', [OK_INFO], 1, { blockHash: other, hash: `${other}-2` })]),
        'an index missing and one doubled': () => store([...TRANSFER_BLOCK().slice(0, 2), ev(1, 'system', 'ExtrinsicSuccess', [OK_INFO], 1, { hash: `${HASH}-x` })]),
        'an open chain_index failure for the height': () => { store(TRANSFER_BLOCK()); db.recordScanFailure('chain_index', N, 'events pending'); },
        'no stored timestamp': () => store(TRANSFER_BLOCK(), { timestamp: null }),
        'event data that did not store': () => store([...TRANSFER_BLOCK().slice(0, 2), ev(2, 'council', 'Closed', null)])
    };
    for (const [name, seed] of Object.entries(cases)) {
        test(name, async () => {
            seed();
            for (const s of SCANNERS) {
                assert.equal((await world()[s](N)).ok, false, `${s} used it`);
                assert.equal(row(s).attempts, 1);
                assert.match(row(s).lastError, /F-006.*Decoded input doesn't match input/, `${s} does not say why`);
            }
        });
    }
});

describe('the recorded reason', () => {
    test('keeps the F-006 marker, says what failed and holds no byte dump', async () => {
        for (const s of SCANNERS) {
            await world()[s](N);
            assert.match(row(s).lastError, /^events could not be decoded at this height \(F-006\): .*Decoded input doesn't match input.*64 bytes.*67 bytes/);
            assert.doesNotMatch(row(s).lastError, /0x[0-9a-f]{8}/);
        }
    });
    test('a decode error whose text holds transport words still counts, and gets no amnesty', async () => {
        for (const s of SCANNERS) {
            for (let i = 0; i < CAP; i++) assert.notEqual((await world({ error: DECODE_WITH_WORDS })[s](N)).transient, true, s);
            assert.equal(row(s).attempts, CAP);
            assert.match(row(s).lastError, /F-006.*createType\(Lookup26\)/);
        }
        assert.equal(db.requeueTransientScanFailures(CAP), 0, 'the start-up rescue takes a bad block for an outage, for ever');
    });
    for (const [what, error] of [['a dropped connection', AWAY], ['a timeout', 'No response received from RPC endpoint in 60s'], ['no link', 'WebSocket is not connected']]) {
        test(`${what} is deferred, not counted, for every scanner, also with EVENTS_STRICT=0`, async () => {
            for (const strict of [true, false]) for (const s of SCANNERS) {
                const r = await world({ error, strict })[s](N);
                assert.deepEqual([r.ok, r.transient], [false, true], `${s}, strict ${strict}`);
                assert.equal(row(s).attempts, 0);
                assert.doesNotMatch(row(s).lastError, /wss?:|secret|node\.internal|9944/);
            }
        });
    }
    test('EVENTS_STRICT=0 still accepts a block a pruned node cannot decode', async () => {
        for (const s of SCANNERS) assert.equal((await world({ strict: false })[s](N)).ok, true);
    });
    test('an api that is gone is the node being away', async () => {
        let seen = null;
        const src = bodyOf(SERVER, 'getEventsAtBlock');
        const ctx = vm.createContext({ globalApi: null, eventsAtCache: { get() {}, set() {} }, Error });
        vm.runInContext('async ' + src + '; globalThis.g = getEventsAtBlock;', ctx);
        assert.equal(await ctx.g(HASH, (e) => { seen = e; }), null);
        assert.ok(seen, 'the error is still dropped');
        assert.equal(rpcErrors.isRpcUnavailableError(seen), true);
    });
});

describe('a scan for a reader', () => {
    test('records nothing, whatever went wrong, and leaves a queued block as it was', async () => {
        for (const queued of [false, true]) {
            if (queued) db.recordScanFailure('transactions', N, 'a real reason');
            const was = row('transactions');
            for (const error of [DECODE, AWAY, 'No response received from RPC endpoint in 60s']) {
                assert.equal((await world({ error }).transactions(N, { record: false })).ok, false);
                assert.deepEqual(row('transactions'), was, error.slice(0, 40));
            }
        }
        await world({ error: DECODE }).transactions(N);
        assert.equal(row('transactions').attempts, 2, 'the indexer still counts');
    });
    test('every write of the block scan is behind the flag', () => {
        const writes = bodyOf(SERVER, 'scanBlockForTransactions').split('\n').filter(l => /db\.recordScanFailure|deferTransientScan/.test(l));
        assert.equal(writes.length, 4);
        for (const l of writes) assert.match(l, /if \(record\)/);
    });
});

describe('the chain index', () => {
    test('an undecodable block is stored, and its failure row says why', async () => {
        const w = world(), r = await w.raw.chain(N, N, 1);
        assert.equal(r.blocks.length, 1);
        w.raw.record(r, 'forward pass');
        assert.equal(row('chain_index').attempts, 1);
        assert.match(row('chain_index').lastError, /^forward pass: events could not be decoded \(F-006\).*Decoded input doesn't match input/);
    });
    test('the node going away while the events are read stores no empty block and counts no attempt', async () => {
        for (const strict of [true, false]) {
            const w = world({ error: AWAY, strict }), r = await w.raw.chain(N, N, 1);
            assert.equal(r.blocks.length, 0, 'the block was stored without its events');
            w.raw.record(r, 'forward pass');
            assert.equal(row('chain_index').attempts, 0);
        }
    });
});

describe('transfer rows of a block the chain index has just repaired', () => {
    // As a runtime before metadata v14 decodes: the codec holds the exact amount, its toHuman() rounds it.
    const record = (section, method, args, human) => ({ phase: { isApplyExtrinsic: false }, event: { section, method, data: Object.assign(args.map(a => ({ toString: () => a })), { toHuman: () => human }) } });
    test('carry the exact amounts of the decoded events, not the rounded stored ones', async () => {
        const w = world({ events: [
            record('balances', 'Transfer', [ALICE, BOB, '1234567800000000'], [ALICE, BOB, '1.2346 kPDEX']),
            record('treasury', 'Awarded', ['7', '15437912345678', BOB], ['7', '15.4379 PDEX', BOB])
        ] });
        const one = await w.raw.chain(N, N, 1);
        assert.deepEqual([one.events.length, one.incompleteNumbers.length], [2, 0]);
        db.insertBlocks(one.blocks); db.insertEvents(one.events);
        assert.equal(w.raw.derive(N, N, one.events), 2);
        const rows = db.getTransactionsByAddress(BOB, 10).sort((a, b) => a.eventIndex - b.eventIndex);
        assert.deepEqual(rows.map(t => [t.method, t.numericAmount, t.amount]), [['balances.Transfer', 1234.5678, '1,234.5678 PDEX'], ['treasury.Awarded', 15.437912345678, '15.4379 PDEX']]);
    });
    test('reorg repair also preserves the newly decoded amount when replacing a fork', async () => {
        const orphan = '0x' + 'dd'.repeat(32);
        store([ev(0, 'balances', 'Transfer', [ALICE, BOB, '2,000,000,000,000'], 1, { blockHash: orphan, hash: `${orphan}-0` })], { hash: orphan });
        const w = world({ events: [record('balances', 'Transfer', [ALICE, BOB, '1234567800000000'], [ALICE, BOB, '1.2346 kPDEX'])] });
        await w.raw.repair(N, HASH, orphan);
        const rows = db.getTransactionsByAddress(BOB, 10);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].blockHash, HASH);
        assert.equal(rows[0].numericAmount, 1234.5678, 'the canonical transfer kept its rounded display amount');
    });
    test('both repair passes hand the decoded events over', () => {
        const pass = bodyOf(SERVER, 'syncChainIndex');
        assert.match(pass, /deriveTransactionsFromLocalEvents\(chunkStart, chunkEnd, fill\.events\)/);
        assert.match(pass, /deriveTransactionsFromLocalEvents\(n, n, one\.events\)/);
    });
});

describe('a block whose read always times out does not hold the head of the retry queue', () => {
    const TIMEOUT = 'No response received from RPC endpoint in 60s';
    const sql = (q, ...a) => { const h = new DatabaseSync(path.join(dirs.at(-1), 'explorer.db')); try { return h.prepare(q).all(...a); } finally { h.close(); } };
    const age = (indexer, block, at) => sql('UPDATE scan_failures SET last_at = ? WHERE indexer = ? AND block = ?', at, indexer, block);
    const rescan = async (indexer) => {
        const w = world({ error: TIMEOUT });
        if (indexer !== 'chain_index') return w[indexer](N);
        w.raw.record(await w.raw.chain(N, N, 1), 'failure-queue retry');
    };
    for (const indexer of [...SCANNERS, 'chain_index']) {
        test(`${indexer}: deferred again, it goes behind the others, with its count and its reason kept`, async () => {
            db.recordScanFailure(indexer, N, 'a real reason');
            db.queueScanFailureIfAbsent(indexer, 5, 'waiting');
            age(indexer, N, 1000); age(indexer, 5, 2000);
            assert.equal(db.getScanFailures(indexer, 1, CAP)[0].block, N, 'fixture');
            await rescan(indexer);
            assert.equal(db.getScanFailures(indexer, 1, CAP)[0].block, 5, 'the timed out block is still first');
            assert.deepEqual([row(indexer).attempts, row(indexer).lastError], [1, 'a real reason']);
        });
        test(`${indexer}: a retired row keeps its time, so the amnesty selects it when it would have`, async () => {
            for (let i = 0; i < CAP; i++) db.recordScanFailure(indexer, N, 'a real reason');
            age(indexer, N, 1000);
            await rescan(indexer);
            assert.deepEqual([row(indexer).attempts, row(indexer).lastAt], [CAP, 1000]);
            assert.equal(db.requeueExhaustedScanFailures(CAP, 3600_000, 25), 1);
        });
    }
    test('queueing by the skip tail, which attempts nothing, moves no row', () => {
        db.recordScanFailure('governance', N, 'a real reason');
        age('governance', N, 1000);
        db.queueScanFailureIfAbsent('governance', N, 'skip tail');
        assert.equal(row('governance').lastAt, 1000);
    });
});

describe('/api/state on such a block', () => {
    test('the reason is in the server log, without the endpoint; the public answer stays the same', () => {
        const logged = [];
        const short = rpcErrors.shortErrorMessage || (() => '');
        const ctx = vm.createContext({ console: { error: (...a) => logged.push(a.join(' ')) }, String, shortErrorMessage: short });
        vm.runInContext(bodyOf(SERVER, 'archiveHint') + '; globalThis.g = archiveHint;', ctx);
        const a = ctx.g(new Error(DECODE), { block: N });
        assert.equal(a.status, 500);
        assert.deepEqual(JSON.parse(JSON.stringify(a.body)), { error: 'Internal error while reading chain state. If this persists, please report it with the time and the URL.', code: 'INTERNAL' });
        assert.match(logged.join('\n'), new RegExp(`${N}.*Decoded input doesn't match input`));
        ctx.g(new Error(AWAY), null);
        assert.doesNotMatch(logged.join('\n'), /secret|node\.internal/);
    });
});
