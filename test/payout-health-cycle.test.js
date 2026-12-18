// #198 Payouts health: the indexer precompute and the request path. Spec: cto-team/design/payouts-197-199-spec.md
// 4.1 (source, tables, cycle, unpaid counts, one kv row), 4.6 (API), acceptance 4.8.2 and 4.8.3.
//
//   db.js                  payout_lag, era_bounds, the watermark and the kv row; reads by the events block index
//   lib/payout-health.js   runPayoutHealthCycle (indexer only)
//   server.js              the cycle after the unpaid index cycle, the reorg hooks, the two routes read the kv row
//
// Validators here are plain labels (V1, V2): the parser takes any string when no normaliser is passed.

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as db from '../db.js';
import {
    runPayoutHealthCycle, withPayoutHealth, isHealthFresh, MAX_BLOCKS_PER_CYCLE, FIRST_RUN_ERAS, PRUNE_ERAS, HEALTH_KEY, blocksPerEraOf
} from '../lib/payout-health.js';
import { readRepo, stripComments, bodyOf, assertOrder } from './helpers/source.js';

const SERVER = stripComments(readRepo('server.js', import.meta.url));
const dirs = [];
after(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* best effort */ } } });
function fresh() {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pdex-payout-health-'));
    dirs.push(d);
    db.initDb(d, true, { awaitMigrator: false });
    return d;
}

const fmt = (n) => Number(n).toLocaleString('en-US');
let seq = 0;
const ev = (block, method, data, idx = 0) => ({
    hash: `0xev${block}-${idx}-${seq++}`, block, eventIndex: idx, blockHash: `0xb${block}`, timestamp: block * 6000,
    section: 'staking', method, data
});
const eraPaid = (block, era) => ev(block, 'EraPaid', { eraIndex: fmt(era), validatorPayout: '1,000', remainder: '10' }, 0);
const payout = (block, era, validator, page = 0, idx = 5) => ev(block, 'PayoutStarted', { eraIndex: fmt(era), validatorStash: validator, page: String(page), next: null }, idx);
const other = (block) => ({ ...ev(block, 'Rewarded', { stash: 'V1', dest: 'Staked', amount: '5' }, 7) });
const lagOf = (validator, era) => db.getPayoutLagRows(0, 1e9).find(r => r.validator === validator && r.era === era) || null;

describe('applyPayoutHealthEvents: PayoutStarted and EraPaid give the paid era', () => {
    test('the era of the payout block, the EraPaid block itself included, and several pages keep the last block', () => {
        fresh();
        db.insertEvents([
            eraPaid(1000, 100), eraPaid(2000, 101), eraPaid(3000, 102),
            payout(1500, 100, 'V1'),                // era 101 -> lag 1
            payout(2000, 100, 'V2', 0, 9),          // in the EraPaid block of 101: era 102
            payout(2500, 101, 'V1', 0),             // era 102, page 0
            payout(3200, 101, 'V1', 1),             // era 103, page 1: the era is paid when its last page is
            payout(2600, 101, 'V3', 1), payout(2550, 101, 'V3', 0),   // pages out of order: the higher block wins
            other(1500)
        ]);
        const r = db.applyPayoutHealthEvents(0, 4000);
        assert.equal(r.payouts, 6);
        assert.equal(r.eraEnds, 3);
        assert.deepEqual(lagOf('V1', 100), { validator: 'V1', era: 100, paidBlock: 1500, paidEra: 101 });
        assert.deepEqual(lagOf('V2', 100), { validator: 'V2', era: 100, paidBlock: 2000, paidEra: 102 });
        assert.deepEqual(lagOf('V1', 101), { validator: 'V1', era: 101, paidBlock: 3200, paidEra: 103 });
        assert.deepEqual(lagOf('V3', 101), { validator: 'V3', era: 101, paidBlock: 2600, paidEra: 102 });
        assert.deepEqual(db.getEraBounds(), [{ era: 100, endBlock: 1000 }, { era: 101, endBlock: 2000 }, { era: 102, endBlock: 3000 }]);
        assert.equal(db.getPayoutHealthWatermark().appliedBlock, 4000, 'the watermark moves with the rows');
    });
    test('a payout before any known era end has an unknown paid era', () => {
        fresh();
        db.insertEvents([payout(500, 99, 'V1'), eraPaid(1000, 100)]);
        db.applyPayoutHealthEvents(0, 2000);
        assert.equal(lagOf('V1', 99).paidEra, null);
    });
    test('only the range (from, to] is read', () => {
        fresh();
        db.insertEvents([eraPaid(1000, 100), payout(1100, 100, 'V1'), payout(1300, 100, 'V2')]);
        db.applyPayoutHealthEvents(1000, 1200);
        assert.ok(lagOf('V1', 100));
        assert.equal(lagOf('V2', 100), null);
        assert.equal(lagOf('V1', 100).paidEra, null, 'the EraPaid at 1000 is outside (1000, 1200]');
    });
    test('a second pass over the same range changes nothing', () => {
        fresh();
        db.insertEvents([eraPaid(1000, 100), eraPaid(2000, 101), payout(1500, 100, 'V1'), payout(2500, 100, 'V1', 1), payout(2100, 101, 'V2')]);
        db.applyPayoutHealthEvents(0, 3000);
        const before = JSON.stringify([db.getPayoutLagRows(0, 1e9), db.getEraBounds()]);
        db.setPayoutHealthWatermark({ appliedBlock: 0 });
        db.applyPayoutHealthEvents(0, 3000);
        assert.equal(JSON.stringify([db.getPayoutLagRows(0, 1e9), db.getEraBounds()]), before);
    });
    test('the evidence read uses the events block index only, bounded by block', () => {
        assert.match(db.PAYOUT_HEALTH_EVENTS_SQL, /INDEXED BY idx_events_block/);
        assert.match(db.PAYOUT_HEALTH_EVENTS_SQL, /block > \? AND block <= \?/);
        assert.match(db.PAYOUT_HEALTH_EVENTS_SQL, /section = 'staking'/);
        assert.match(db.PAYOUT_HEALTH_EVENTS_SQL, /method IN \('PayoutStarted', ?'EraPaid'\)/);
        const dir = fresh();
        const raw = new DatabaseSync(path.join(dir, 'explorer.db'), { readOnly: true });
        try {
            const plan = raw.prepare(`EXPLAIN QUERY PLAN ${db.PAYOUT_HEALTH_EVENTS_SQL}`).all(1, 2).map(r => r.detail).join(' | ');
            assert.match(plan, /idx_events_block/);
            assert.ok(!/SCAN events(?! USING)/.test(plan), plan);
        } finally { raw.close(); }
    });
});

describe('tables, pruning and the reorg repair', () => {
    test('the two tables are created by initDb', () => {
        const dir = fresh();
        const raw = new DatabaseSync(path.join(dir, 'explorer.db'), { readOnly: true });
        try {
            const cols = (t) => raw.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
            assert.deepEqual(cols('payout_lag'), ['validator', 'era', 'paid_block', 'paid_era']);
            assert.deepEqual(cols('era_bounds'), ['era', 'end_block']);
            assert.match(raw.prepare("SELECT sql FROM sqlite_master WHERE name = 'payout_lag'").get().sql, /WITHOUT ROWID/);
        } finally { raw.close(); }
    });
    test('pruning drops both tables below the era', () => {
        fresh();
        db.insertEvents([eraPaid(1000, 100), eraPaid(2000, 101), eraPaid(3000, 102), payout(1500, 100, 'V1'), payout(2500, 101, 'V1'), payout(3500, 102, 'V1')]);
        db.applyPayoutHealthEvents(0, 4000);
        db.prunePayoutHealth(101);
        assert.deepEqual(db.getPayoutLagRows(0, 1e9).map(r => r.era), [101, 102]);
        assert.deepEqual(db.getEraBounds().map(r => r.era), [101, 102]);
    });
    test('a reorg at height h removes the rows at and above h and rewinds the watermark to h - 1', () => {
        fresh();
        db.insertEvents([eraPaid(1000, 100), eraPaid(2000, 101), payout(1500, 100, 'V1'), payout(2000, 100, 'V2', 0, 9), payout(2500, 101, 'V1')]);
        db.applyPayoutHealthEvents(0, 3000);
        db.notePayoutHealthReorg(2000);
        assert.deepEqual(db.getPayoutLagRows(0, 1e9).map(r => `${r.validator}:${r.era}`), ['V1:100']);
        assert.deepEqual(db.getEraBounds().map(r => r.era), [100]);
        assert.equal(db.getPayoutHealthWatermark().appliedBlock, 1999);
        // The rescan applies the canonical block again from the watermark: the same result as before.
        db.applyPayoutHealthEvents(1999, 3000);
        assert.deepEqual(db.getPayoutLagRows(0, 1e9).map(r => `${r.validator}:${r.era}:${r.paidEra}`), ['V1:100:101', 'V1:101:102', 'V2:100:102']);
    });
    test('a reorg above the watermark leaves it where it is', () => {
        fresh();
        db.setPayoutHealthWatermark({ appliedBlock: 500 });
        db.notePayoutHealthReorg(900);
        assert.equal(db.getPayoutHealthWatermark().appliedBlock, 500);
    });
});

describe('unpaid counts per validator', () => {
    test('distinct eras and the oldest, nominator rows included', () => {
        fresh();
        db.replaceUnpaidEra(1290, [{ address: 'V1', era: 1290, validator: 'V1', page: 0, amount: 5n, role: 'validator' }, { address: 'N1', era: 1290, validator: 'V1', page: 0, amount: 5n, role: 'nominator' }]);
        db.replaceUnpaidEra(1292, [{ address: 'N2', era: 1292, validator: 'V1', page: 1, amount: 5n, role: 'nominator' }, { address: 'N2', era: 1292, validator: 'V2', page: 0, amount: 5n, role: 'nominator' }]);
        const by = Object.fromEntries(db.countUnpaidByValidator().map(r => [r.validator, r]));
        assert.deepEqual(by.V1, { validator: 'V1', u: 2, o: 1290 });
        assert.deepEqual(by.V2, { validator: 'V2', u: 1, o: 1292 });
    });
});

// A chain stub: the two era values and the constants the first run reads.
function api({ activeEra = 1295, currentEra = activeEra, epochDuration = 10, sessionsPerEra = 10 } = {}) {
    return {
        query: { staking: {
            activeEra: async () => ({ isSome: true, unwrap: () => ({ index: { toString: () => String(activeEra) } }) }),
            currentEra: async () => ({ isSome: true, unwrap: () => ({ toString: () => String(currentEra) }) })
        } },
        consts: { babe: { epochDuration: { toString: () => String(epochDuration) } }, staking: { sessionsPerEra: { toString: () => String(sessionsPerEra) } } }
    };
}
const quiet = { log() {}, warn() {} };
// Era e ends at block 1800 + (e - 1262) * 100: 1263 at 1900 ... 1294 at 5000 (blocks per era 100).
const END = (e) => 1800 + (e - 1262) * 100;
function seedChain() {
    const list = [];
    for (let e = 1263; e <= 1294; e++) list.push(eraPaid(END(e), e));
    for (let e = 1264; e <= 1293; e++) {
        list.push(payout(END(e) + 10, e, 'V1'));                         // paid in the next era: lag 1
        if (e + 2 <= 1294) list.push(payout(END(e + 2) + 5, e, 'V2'));  // lag 3
    }
    list.push(payout(END(1262) + 50, 1260, 'V1'));                        // an old era, pruned
    db.insertEvents(list);
}

describe('runPayoutHealthCycle', () => {
    test('constants', () => {
        assert.equal(MAX_BLOCKS_PER_CYCLE, 5000);
        assert.equal(FIRST_RUN_ERAS, 32);
        assert.equal(PRUNE_ERAS, 31);
        assert.equal(HEALTH_KEY, 'payout_health');
        assert.equal(blocksPerEraOf({ babe: { epochDuration: 2400 }, staking: { sessionsPerEra: 6 } }), 14400);
        assert.equal(blocksPerEraOf({}), 7200, 'unreadable: 7200');
    });

    test('the first run starts 32 eras of blocks below the bound, then at most maxBlocks per cycle, oldest first', async () => {
        fresh();
        seedChain();
        const a = api();
        await runPayoutHealthCycle({ api: a, store: db, evidenceBound: 5000, maxBlocks: 1000, log: quiet });
        assert.equal(db.getPayoutHealthWatermark().appliedBlock, 2800, 'started at 5000 - 32 x 100 = 1800, then 1000 blocks');
        await runPayoutHealthCycle({ api: a, store: db, evidenceBound: 5000, maxBlocks: 1000, log: quiet });
        assert.equal(db.getPayoutHealthWatermark().appliedBlock, 3800);
        await runPayoutHealthCycle({ api: a, store: db, evidenceBound: 5000, maxBlocks: 1000, log: quiet });
        await runPayoutHealthCycle({ api: a, store: db, evidenceBound: 5000, maxBlocks: 1000, log: quiet });
        assert.equal(db.getPayoutHealthWatermark().appliedBlock, 5000, 'never past the bound');
    });

    test('the kv row: median lags from the window, unpaid counts, pruning below activeEra - 31', async () => {
        fresh();
        seedChain();
        db.replaceUnpaidEra(1291, [{ address: 'N1', era: 1291, validator: 'V3', page: 0, amount: 5n, role: 'nominator' }]);
        db.replaceUnpaidEra(1293, [{ address: 'N1', era: 1293, validator: 'V3', page: 0, amount: 5n, role: 'nominator' }]);
        db.replaceUnpaidEra(1294, [{ address: 'N1', era: 1294, validator: 'V3', page: 0, amount: 5n, role: 'nominator' }, { address: 'V1', era: 1294, validator: 'V1', page: 0, amount: 5n, role: 'validator' }]);
        db.setUnpaidWatermark({ appliedBlock: 5000, indexedEra: 1294, targetEra: 1294, windowStart: 1211, backfillComplete: true, everComplete: true });
        await runPayoutHealthCycle({ api: api(), store: db, evidenceBound: 5000, now: () => 1234, log: quiet });
        const row = db.getPayoutHealth();
        assert.equal(row.updatedAt, 1234);
        assert.equal(row.activeEra, 1295);
        assert.equal(row.currentEra, 1295);
        assert.equal(row.windowEras, 30);
        assert.equal(row.backfillComplete, true);
        assert.deepEqual(row.validators.V1, { l: 1, p: 29, u: 1, o: 1294 }, 'eras 1265..1293 in the window');
        assert.deepEqual(row.validators.V2, { l: 3, p: 27, u: 0, o: null }, 'eras 1265..1291 (era 1292 is paid at block 5005, past the bound)');
        assert.deepEqual(row.validators.V3, { l: null, p: 0, u: 3, o: 1291 });
        assert.ok(db.getPayoutLagRows(0, 1e9).every(r => r.era >= 1264), 'pruned below 1295 - 31');
        assert.ok(db.getEraBounds().every(r => r.era >= 1264));
        assert.deepEqual(db.getKv(HEALTH_KEY), row, 'one kv row');
    });

    test('unpaid counts only when the unpaid index watermark changed, and only when its backfill is complete', async () => {
        fresh();
        seedChain();
        db.replaceUnpaidEra(1290, [{ address: 'N1', era: 1290, validator: 'V3', page: 0, amount: 5n, role: 'nominator' }]);
        let calls = 0;
        const store = { ...db, countUnpaidByValidator: () => { calls++; return db.countUnpaidByValidator(); } };
        const run = () => runPayoutHealthCycle({ api: api(), store, evidenceBound: 5000, log: quiet });
        db.setUnpaidWatermark({ appliedBlock: 4000, indexedEra: 1280, targetEra: 1294, windowStart: 1211, backfillComplete: false });
        await run();
        assert.equal(calls, 0, 'backfill not complete: no count');
        assert.equal(db.getPayoutHealth().backfillComplete, false, 'no counts yet: not complete');
        db.setUnpaidWatermark({ appliedBlock: 5000, indexedEra: 1294, backfillComplete: true, everComplete: true });
        await run();
        assert.equal(calls, 1);
        assert.equal(db.getPayoutHealth().backfillComplete, true);
        assert.equal(db.getPayoutHealth().validators.V3.u, 1);
        await run();
        assert.equal(calls, 1, 'same watermark: the counts are carried');
        assert.equal(db.getPayoutHealth().validators.V3.u, 1);
        db.setUnpaidWatermark({ appliedBlock: 5001 });
        await run();
        assert.equal(calls, 1, 'the unpaid index applied block moves every cycle and is not part of the signature');
        db.setUnpaidWatermark({ indexedEra: 1295 });
        await run();
        assert.equal(calls, 2, 'indexedEra changed: counted again');
        db.setUnpaidWatermark({ targetEra: 1295 });
        await run();
        assert.equal(calls, 3, 'targetEra changed: counted again');
        db.setUnpaidWatermark({ windowStart: 1212 });
        await run();
        assert.equal(calls, 4, 'windowStart changed: counted again');
    });

    test('otherwise the unpaid counts are redone at most once every 10 minutes', async () => {
        fresh();
        seedChain();
        db.replaceUnpaidEra(1290, [{ address: 'N1', era: 1290, validator: 'V3', page: 0, amount: 5n, role: 'nominator' }]);
        db.setUnpaidWatermark({ appliedBlock: 5000, indexedEra: 1294, targetEra: 1294, windowStart: 1211, backfillComplete: true, everComplete: true });
        let calls = 0;
        const store = { ...db, countUnpaidByValidator: () => { calls++; return db.countUnpaidByValidator(); } };
        const T0 = 1_000_000_000;
        const run = (t) => runPayoutHealthCycle({ api: api(), store, evidenceBound: 5000, now: () => t, log: quiet });
        await run(T0);
        assert.equal(calls, 1);
        await run(T0 + 30_000);
        await run(T0 + 5 * 60_000);
        assert.equal(calls, 1, 'under 10 minutes: carried');
        await run(T0 + 10 * 60_000);
        assert.equal(calls, 2, 'after 10 minutes: counted again');
        await run(T0 + 10 * 60_000 + 30_000);
        assert.equal(calls, 2);
    });

    test('the kv row and the watermark row are written only on a change, or as a heartbeat every 10 minutes', async () => {
        fresh();
        seedChain();
        db.setUnpaidWatermark({ appliedBlock: 5000, indexedEra: 1294, targetEra: 1294, windowStart: 1211, backfillComplete: true, everComplete: true });
        const writes = { row: 0, wm: 0 };
        const store = {
            ...db,
            setPayoutHealth: (r) => { writes.row++; return db.setPayoutHealth(r); },
            setPayoutHealthWatermark: (f) => { writes.wm++; return db.setPayoutHealthWatermark(f); }
        };
        const T0 = 1_000_000_000;
        const run = (t, chain) => runPayoutHealthCycle({ api: api(chain), store, evidenceBound: 5000, now: () => t, log: quiet });
        await run(T0);
        assert.deepEqual(writes, { row: 1, wm: 1 }, 'first cycle writes both');
        await run(T0 + 30_000);
        await run(T0 + 60_000);
        assert.deepEqual(writes, { row: 1, wm: 1 }, 'nothing changed: nothing written');
        assert.equal(db.getPayoutHealth().updatedAt, T0);
                await run(T0 + 10 * 60_000);
        assert.equal(writes.row, 2, 'heartbeat');
        assert.equal(db.getPayoutHealth().updatedAt, T0 + 10 * 60_000, 'updatedAt moves with the heartbeat');
        await run(T0 + 10 * 60_000 + 30_000);
        assert.equal(writes.row, 2);
        await run(T0 + 10 * 60_000 + 60_000, { activeEra: 1296 });
        assert.equal(writes.row, 3, 'content changed: written at once');
        assert.equal(db.getPayoutHealth().activeEra, 1296);
        assert.equal(db.getPayoutHealth().updatedAt, T0 + 10 * 60_000 + 60_000);
    });

    test('freshness still works when writes are skipped: the row stays fresh for 2 hours through the heartbeat, and goes stale when the cycle stops', async () => {
        fresh();
        seedChain();
        db.setUnpaidWatermark({ appliedBlock: 5000, indexedEra: 1294, targetEra: 1294, windowStart: 1211, backfillComplete: true, everComplete: true });
        const T0 = 1_000_000_000;
        for (let t = T0; t <= T0 + 3 * 60 * 60_000; t += 30_000) await runPayoutHealthCycle({ api: api(), store: db, evidenceBound: 5000, now: () => t, log: quiet });
        const end = T0 + 3 * 60 * 60_000;
        assert.equal(isHealthFresh(db.getPayoutHealth(), end), true);
        assert.ok(end - db.getPayoutHealth().updatedAt <= 10 * 60_000, 'updatedAt is at most one heartbeat old');
        assert.equal(isHealthFresh(db.getPayoutHealth(), end + 2 * 60 * 60_000 + 11 * 60_000), false);
    });

    test('caught up is not sticky: falling behind by more than one cycle bound makes the row not fresh until it catches up', async () => {
        fresh();
        seedChain();
        db.setUnpaidWatermark({ appliedBlock: 5000, indexedEra: 1294, targetEra: 1294, windowStart: 1211, backfillComplete: true, everComplete: true });
        const run = (bound) => runPayoutHealthCycle({ api: api(), store: db, evidenceBound: bound, maxBlocks: 1000, log: quiet });
        for (let i = 0; i < 5; i++) await run(5000);
        assert.equal(db.getPayoutHealthWatermark().appliedBlock, 5000);
        assert.equal(db.getPayoutHealth().backfillComplete, true);
        await run(9000);
        assert.equal(db.getPayoutHealthWatermark().appliedBlock, 6000);
        assert.equal(db.getPayoutHealthWatermark().caughtUp, false, '3000 blocks behind after the cycle');
        assert.equal(db.getPayoutHealth().backfillComplete, false, 'not fresh');
        await run(9000);
        assert.equal(db.getPayoutHealth().backfillComplete, false);
        await run(9000);
        await run(9000);
        assert.equal(db.getPayoutHealthWatermark().appliedBlock, 9000);
        assert.equal(db.getPayoutHealth().backfillComplete, true, 'caught up again');
    });

    test('no bound yet: nothing is applied and nothing is complete', async () => {
        fresh();
        seedChain();
        db.setUnpaidWatermark({ appliedBlock: 5000, indexedEra: 1294, targetEra: 1294, windowStart: 1211, backfillComplete: true, everComplete: true });
        await runPayoutHealthCycle({ api: api(), store: db, evidenceBound: null, log: quiet });
        assert.equal((db.getPayoutHealthWatermark() || {}).appliedBlock ?? null, null);
        assert.equal(db.getPayoutHealth().backfillComplete, false);
    });
});

describe('4.8.3 the request reads the kv row only', () => {
    test('with the health row present, the data path of /api/validators prepares no statement on events, staking_rewards or unpaid_rewards', async () => {
        fresh();
        seedChain();
        db.setUnpaidWatermark({ appliedBlock: 5000, indexedEra: 1294, targetEra: 1294, windowStart: 1211, backfillComplete: true, everComplete: true });
        await runPayoutHealthCycle({ api: api(), store: db, evidenceBound: 5000, log: quiet });
        db.replaceValidators([{ address: 'V1', name: 'one', totalStake: 1, commission: 5 }, { address: 'V2', name: 'two', totalStake: 1, commission: 5 }], { totalCount: 2, lastSync: Date.now(), status: 'Synced' });
        const seen = [];
        const orig = DatabaseSync.prototype.prepare;
        DatabaseSync.prototype.prepare = function (sql) { seen.push(String(sql)); return orig.call(this, sql); };
        let out;
        try {
            const payload = db.getValidators();
            db.getCommissionHistoryByValidator();
            db.getKv('network_info');
            out = withPayoutHealth(payload.validators, db.getPayoutHealth(), { now: Date.now() });
        } finally {
            DatabaseSync.prototype.prepare = orig;
        }
        assert.ok(seen.length > 0, 'the spy saw the statements');
        for (const sql of seen) assert.ok(!/\b(events|staking_rewards|unpaid_rewards|payout_lag|era_bounds)\b/.test(sql), sql);
        assert.equal(out.validators.find(v => v.address === 'V1').payouts.state, 'prompt');
        assert.equal(out.validators.find(v => v.address === 'V2').payouts.state, 'steady');
        assert.equal(out.payoutsHealth.fresh, true);
    });

    test('a stale row: state none for every validator and fresh false', async () => {
        fresh();
        seedChain();
        db.setUnpaidWatermark({ appliedBlock: 5000, indexedEra: 1294, targetEra: 1294, windowStart: 1211, backfillComplete: true, everComplete: true });
        await runPayoutHealthCycle({ api: api(), store: db, evidenceBound: 5000, now: () => 1000, log: quiet });
        const out = withPayoutHealth([{ address: 'V1' }, { address: 'V2' }], db.getPayoutHealth(), { now: 1000 + 2 * 60 * 60 * 1000 + 1 });
        assert.deepEqual(out.validators.map(v => v.payouts.state), ['none', 'none']);
        assert.equal(out.payoutsHealth.fresh, false);
    });

    test('server.js: the routes read the kv row through lib/payout-health.js, best effort', () => {
        const list = SERVER.slice(SERVER.indexOf("app.get('/api/validators'"), SERVER.indexOf("app.get('/api/staking/validator-choice'"));
        assert.match(list, /withPayoutHealth\(\s*payload\.validators,\s*db\.getPayoutHealth\(\)/);
        assert.match(list, /payload\.payoutsHealth\s*=/);
        assert.ok(!/countUnpaidByValidator|getPayoutLagRows|applyPayoutHealthEvents|runPayoutHealthCycle/.test(list), 'nothing is computed per request');
        const one = SERVER.slice(SERVER.indexOf("app.get('/api/validator/:address'"), SERVER.indexOf('function computeValidatorScorecard'));
        assert.match(one, /payoutsForAddress\(\s*db\.getPayoutHealth\(\),\s*address/);
        assert.ok(!/countUnpaidByValidator|getPayoutLagRows/.test(one));
        // Each enrichment in its own try, like the commission one: a failure drops the field, never the list.
        assert.match(list, /try\s*\{[^}]*withPayoutHealth[\s\S]*?\}\s*catch/);
    });

    test('server.js: the cycle runs on the indexer right after the unpaid index cycle, at the same hole-free bound', () => {
        const fn = bodyOf(SERVER, 'runUnpaidIndex');
        assertOrder(assert, fn, 'runUnpaidIndexCycle(', 'runPayoutHealthCycle(', 'the health cycle follows the unpaid index cycle');
        assert.match(fn, /runPayoutHealthCycle\(\{[^}]*evidenceBound/);
        const reorg = bodyOf(SERVER, 'repairReorgedBlock');
        assert.match(reorg, /db\.notePayoutHealthReorg\(n\)/);
        const obs = bodyOf(SERVER, 'readValidatorObservation');
        assert.match(obs, /payoutObservation\(\s*db\.getPayoutHealth\(\),\s*stash/);
    });
});
