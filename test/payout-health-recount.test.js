// #198 follow-up: a targeted recount of the Validators table's Payouts column after a payout.
//
// Before: the unpaid eras per validator (a GROUP BY over unpaid_rewards) were counted again only when the unpaid
// index's indexedEra, targetEra or windowStart changed, or every UNPAID_RECOUNT_MS, so the column could stay stale for
// that long after a payout while the validator page (the unpaid route) was right within about a minute.
// Now: each health cycle recounts just the validators that had a staking.PayoutStarted in the blocks the cycle read
// AND whose payout the unpaid index has already applied (its appliedBlock at or past the event's block), with bounded
// equality seeks on idx_unpaid_rewards_evp (era = ? AND validator = ?) over the window's eras (at most 85), at most
// PAYOUT_RECOUNT_MAX_PER_CYCLE validators a cycle; the others are carried in the watermark (recountPending) to the next
// cycle. The kv row is written only when it changed. The 10 minute full recount stays as the backstop.
//
// Every cadence and cap is read from lib/payout-health.js, never written here as a number.

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as db from '../db.js';
import * as PH from '../lib/payout-health.js';

const { runPayoutHealthCycle, UNPAID_RECOUNT_MS, HEARTBEAT_MS } = PH;
const MAX = PH.PAYOUT_RECOUNT_MAX_PER_CYCLE;

const dirs = [];
after(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* best effort */ } } });
function fresh() {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pdex-payout-recount-'));
    dirs.push(d);
    db.initDb(d, true, { awaitMigrator: false });
    return d;
}

const fmt = (n) => Number(n).toLocaleString('en-US');
let seq = 0;
const ev = (block, method, data, idx = 0) => ({
    hash: `0xrc${block}-${idx}-${seq++}`, block, eventIndex: idx, blockHash: `0xb${block}`, timestamp: block * 6000,
    section: 'staking', method, data
});
const eraPaid = (block, era) => ev(block, 'EraPaid', { eraIndex: fmt(era), validatorPayout: '1,000', remainder: '10' }, 0);
const payout = (block, era, validator, page = 0, idx = 5) => ev(block, 'PayoutStarted', { eraIndex: fmt(era), validatorStash: validator, page: String(page), next: null }, idx);

function api({ activeEra = 1295, currentEra = activeEra } = {}) {
    return {
        query: { staking: {
            activeEra: async () => ({ isSome: true, unwrap: () => ({ index: { toString: () => String(activeEra) } }) }),
            currentEra: async () => ({ isSome: true, unwrap: () => ({ toString: () => String(currentEra) }) })
        } },
        consts: { babe: { epochDuration: { toString: () => '10' } }, staking: { sessionsPerEra: { toString: () => '10' } } }
    };
}
const quiet = { log() {}, warn() {} };
const END = (e) => 1800 + (e - 1262) * 100;   // era e ends at this block (1294 at 5000)
const unpaidRow = (validator, era, address = 'N1', page = 0) => ({ address, era, validator, page, amount: 5n, role: 'nominator' });
const T0 = 1_000_000_000;

// Era ends for the window, unpaid rows for V3 in eras 1290, 1291 and 1292, the unpaid index complete and applied up to
// 5000, and a first cycle (a full count) at T0.
async function world({ store = db } = {}) {
    fresh();
    const list = [];
    for (let e = 1263; e <= 1294; e++) list.push(eraPaid(END(e), e));
    db.insertEvents(list);
    for (const e of [1290, 1291, 1292]) db.replaceUnpaidEra(e, [unpaidRow('V3', e)]);
    db.setUnpaidWatermark({ appliedBlock: 5000, indexedEra: 1294, targetEra: 1294, windowStart: 1211, backfillComplete: true, everComplete: true });
    await runPayoutHealthCycle({ api: api(), store, evidenceBound: 5000, now: () => T0, log: quiet });
    return store;
}
// The unpaid index cycle of the same tick: it applies the payout evidence up to `to` (rows go, appliedBlock moves).
const unpaidIndexApplies = (from, to) => db.applyUnpaidEvidence(from, to);
const run = (store, bound, t) => runPayoutHealthCycle({ api: api(), store, evidenceBound: bound, now: () => t, log: quiet });
const v3 = () => db.getPayoutHealth().validators.V3 || null;
const pendingOf = () => Object.keys((db.getPayoutHealthWatermark() || {}).recountPending || {}).sort();
function spied() {
    const calls = { full: 0, targeted: [], rowWrites: 0 };
    const store = {
        ...db,
        countUnpaidByValidator: () => { calls.full++; return db.countUnpaidByValidator(); },
        countValidatorUnpaid: (...a) => { calls.targeted.push(a[0]); return db.countValidatorUnpaid(...a); },
        setPayoutHealth: (r) => { calls.rowWrites++; return db.setPayoutHealth(r); }
    };
    return { store, calls };
}

describe('the constants live in lib/payout-health.js', () => {
    test('PAYOUT_RECOUNT_MAX_PER_CYCLE is a positive whole number; the full recount backstop stays', () => {
        assert.ok(Number.isInteger(MAX) && MAX > 0, 'lib/payout-health.js does not export PAYOUT_RECOUNT_MAX_PER_CYCLE');
        assert.ok(Number.isFinite(UNPAID_RECOUNT_MS) && UNPAID_RECOUNT_MS > 0);
    });
});

describe('db.countValidatorUnpaid: bounded equality seeks on idx_unpaid_rewards_evp', () => {
    test('the statement is an equality seek on (era, validator), answered from the index alone', () => {
        assert.equal(typeof db.VALIDATOR_UNPAID_ERA_SQL, 'string', 'db.js does not export VALIDATOR_UNPAID_ERA_SQL');
        assert.match(db.VALIDATOR_UNPAID_ERA_SQL, /FROM unpaid_rewards WHERE era = \? AND validator = \?/);
        assert.ok(!/GROUP BY|era\s*[<>]|BETWEEN/i.test(db.VALIDATOR_UNPAID_ERA_SQL), 'never a range over era or a scan');
        const dir = fresh();
        const raw = new DatabaseSync(path.join(dir, 'explorer.db'), { readOnly: true });
        try {
            const plan = raw.prepare(`EXPLAIN QUERY PLAN ${db.VALIDATOR_UNPAID_ERA_SQL}`).all(1290, 'V3').map(r => r.detail).join(' | ');
            assert.match(plan, /SEARCH unpaid_rewards USING COVERING INDEX idx_unpaid_rewards_evp \(era=\? AND validator=\?\)/, plan);
            assert.ok(!/SCAN/.test(plan), plan);
        } finally { raw.close(); }
    });
    test('distinct eras and the oldest, over the window only, one seek per era and at most 85', () => {
        fresh();
        db.replaceUnpaidEra(1290, [unpaidRow('V3', 1290), unpaidRow('V3', 1290, 'N2', 1), unpaidRow('V4', 1290)]);
        db.replaceUnpaidEra(1292, [unpaidRow('V3', 1292)]);
        db.replaceUnpaidEra(1100, [unpaidRow('V3', 1100)]);   // outside the window below
        assert.equal(typeof db.countValidatorUnpaid, 'function', 'db.js does not export countValidatorUnpaid()');
        const seen = [];
        let runs = 0;
        const orig = DatabaseSync.prototype.prepare;
        DatabaseSync.prototype.prepare = function (sql) {
            const stmt = orig.call(this, sql);
            seen.push(String(sql));
            if (sql !== db.VALIDATOR_UNPAID_ERA_SQL) return stmt;
            return new Proxy(stmt, { get(t, p) { const v = t[p]; if (p === 'get' || p === 'all') return (...a) => { runs++; return v.apply(t, a); }; return typeof v === 'function' ? v.bind(t) : v; } });
        };
        let r;
        try { r = db.countValidatorUnpaid('V3', 1000, 1294); } finally { DatabaseSync.prototype.prepare = orig; }
        assert.deepEqual(r, { u: 2, o: 1290 }, 'the window is the last 85 eras of [from, to]: era 1100 is outside');
        assert.ok(runs > 0 && runs <= 85, `${runs} seeks`);
        for (const sql of seen.filter(s => /unpaid_rewards/.test(s))) assert.equal(sql, db.VALIDATOR_UNPAID_ERA_SQL, 'every statement on unpaid_rewards is the equality seek');
        assert.deepEqual(db.countValidatorUnpaid('V9', 1211, 1294), { u: 0, o: null });
        assert.deepEqual(db.countValidatorUnpaid('V3', 1295, 1294), { u: 0, o: null }, 'an empty window reads nothing');
    });
});

describe('applyPayoutHealthEvents says which validators were paid in the range', () => {
    test('paidBy: each validator with a PayoutStarted in (from, to] and its highest block', () => {
        fresh();
        db.insertEvents([eraPaid(1000, 100), payout(1100, 100, 'V1'), payout(1150, 100, 'V1', 1), payout(1200, 100, 'V2'), payout(1300, 100, 'V5')]);
        const r = db.applyPayoutHealthEvents(1000, 1250);
        assert.deepEqual(r.paidBy, { V1: 1150, V2: 1200 });
    });
});

describe('runPayoutHealthCycle: the targeted recount', () => {
    test('a payout the unpaid index has applied shows in the column on the next cycle, not 10 minutes later, without the full count', async () => {
        const { store, calls } = spied();
        await world({ store });
        assert.equal(calls.full, 1, 'the first cycle counts everything');
        assert.deepEqual(v3(), { l: null, p: 0, u: 3, o: 1290 });
        db.insertEvents([payout(5050, 1290, 'V3')]);
        unpaidIndexApplies(5000, 5100);
        const t = T0 + 30_000;
        assert.ok(t - T0 < UNPAID_RECOUNT_MS, 'within the full recount interval');
        await run(store, 5100, t);
        assert.equal(calls.full, 1, 'no full count');
        assert.deepEqual(calls.targeted, ['V3'], 'only the paid validator is recounted');
        assert.deepEqual(v3(), { l: null, p: 1, u: 2, o: 1291 }, 'the column has the payout');
        assert.deepEqual(pendingOf(), []);
    });

    test('the unpaid index has not applied the payout yet: the validator is carried in the watermark and recounted next cycle', async () => {
        const { store, calls } = spied();
        await world({ store });
        db.insertEvents([payout(5150, 1291, 'V3')]);
        // The health precompute reads up to 5200 while the unpaid index is still at 5000: its rows are still there.
        await run(store, 5200, T0 + 30_000);
        assert.deepEqual(calls.targeted, [], 'not recounted before the unpaid index applied the payout');
        assert.deepEqual(pendingOf(), ['V3'], 'carried forward');
        assert.equal(v3().u, 3);
        unpaidIndexApplies(5000, 5200);
        await run(store, 5200, T0 + 60_000);
        assert.deepEqual(calls.targeted, ['V3'], 'recounted from the carried set');
        assert.deepEqual(v3(), { l: null, p: 1, u: 2, o: 1290 });
        assert.deepEqual(pendingOf(), [], 'done: no longer carried');
        assert.equal(calls.full, 1, 'still no full count');
    });

    test('at most PAYOUT_RECOUNT_MAX_PER_CYCLE validators a cycle; the rest are carried to the next cycle', async () => {
        assert.ok(Number.isInteger(MAX) && MAX > 0, 'lib/payout-health.js does not export PAYOUT_RECOUNT_MAX_PER_CYCLE');
        const { store, calls } = spied();
        await world({ store });
        const n = MAX + 3;
        const names = Array.from({ length: n }, (_, i) => `W${String(i).padStart(3, '0')}`);
        db.replaceUnpaidEra(1293, names.map(v => unpaidRow(v, 1293)));
        db.replaceUnpaidEra(1294, names.map(v => unpaidRow(v, 1294)));
        // A full count so every W validator starts with 2 unpaid eras.
        db.setUnpaidWatermark({ indexedEra: 1294, targetEra: 1294, windowStart: 1212 });
        await run(store, 5000, T0 + 1000);
        assert.equal(calls.full, 2);
        assert.equal(db.getPayoutHealth().validators.W000.u, 2);
        db.insertEvents(names.map((v, i) => payout(5001 + i, 1293, v)));
        unpaidIndexApplies(5000, 5000 + n + 10);
        calls.targeted.length = 0;
        await run(store, 5000 + n + 10, T0 + 2000);
        assert.equal(calls.targeted.length, MAX, 'the cap');
        assert.equal(pendingOf().length, n - MAX, 'the rest are carried');
        assert.deepEqual(calls.targeted, names.slice(0, MAX), 'oldest payout first');
        await run(store, 5000 + n + 10, T0 + 3000);
        assert.equal(calls.targeted.length, n, 'the carried ones follow next cycle');
        assert.deepEqual(pendingOf(), []);
        assert.ok(names.every(v => db.getPayoutHealth().validators[v].u === 1 && db.getPayoutHealth().validators[v].o === 1294));
        assert.equal(calls.full, 2, 'no full count');
    });

    test('the kv row is written only when the recount changed it', async () => {
        const { store, calls } = spied();
        await world({ store });
        const before = calls.rowWrites;
        // A payout of a validator with no unpaid rows (it paid an era the index never listed): recounted, nothing changes.
        db.insertEvents([payout(5050, 1293, 'V7')]);
        unpaidIndexApplies(5000, 5100);
        const t = T0 + 30_000;
        assert.ok(t - T0 < HEARTBEAT_MS);
        await run(store, 5100, t);
        assert.deepEqual(calls.targeted, ['V7']);
        // The payout_lag row of V7 gives it a paid era (p), so the row changes once; a second payout of V7 in the same era
        // changes nothing.
        const afterFirst = calls.rowWrites;
        assert.ok(afterFirst <= before + 1);
        db.insertEvents([payout(5150, 1293, 'V7', 1)]);
        unpaidIndexApplies(5100, 5200);
        await run(store, 5200, t + 30_000);
        assert.deepEqual(calls.targeted, ['V7', 'V7']);
        assert.equal(calls.rowWrites, afterFirst, 'nothing changed: the kv row was not written');
    });

    test('a cycle that does the full count drops the applied ones from the carried set; the unpaid backfill not complete keeps them', async () => {
        const { store, calls } = spied();
        await world({ store });
        db.insertEvents([payout(5150, 1291, 'V3')]);
        db.setUnpaidWatermark({ backfillComplete: false });
        unpaidIndexApplies(5000, 5200);
        await run(store, 5200, T0 + 30_000);
        assert.deepEqual(calls.targeted, [], 'no recount while the unpaid backfill is not complete');
        assert.deepEqual(pendingOf(), ['V3'], 'kept');
        db.setUnpaidWatermark({ backfillComplete: true, indexedEra: 1295 });
        await run(store, 5200, T0 + 60_000);
        assert.equal(calls.full, 2, 'the watermark moved: a full count');
        assert.deepEqual(calls.targeted, [], 'the full count covers it: no seek');
        assert.deepEqual(pendingOf(), []);
        assert.deepEqual(v3(), { l: null, p: 1, u: 2, o: 1290 });
    });

    test('the 10 minute full recount stays as the backstop', async () => {
        const { store, calls } = spied();
        await world({ store });
        await run(store, 5000, T0 + UNPAID_RECOUNT_MS);
        assert.equal(calls.full, 2);
    });

    test('the carried set survives in the watermark between cycles and is not rewritten when it did not change', async () => {
        await world();
        db.insertEvents([payout(5150, 1291, 'V3')]);
        let wmWrites = 0;
        const store = { ...db, setPayoutHealthWatermark: (f) => { wmWrites++; return db.setPayoutHealthWatermark(f); } };
        await run(store, 5200, T0 + 30_000);
        assert.deepEqual(pendingOf(), ['V3']);
        const w = wmWrites;
        await run(store, 5200, T0 + 60_000);
        assert.deepEqual(pendingOf(), ['V3'], 'still waiting for the unpaid index');
        assert.equal(wmWrites, w, 'the same carried set is not written again');
    });
});
