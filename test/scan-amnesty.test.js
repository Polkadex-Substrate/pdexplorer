// The scan-failure amnesty (transactions page fixes, section 3): abandoned blocks get their retries back once per
// SCAN_AMNESTY_MS, counted from the last sweep and not from the last deploy. The scheduler is run here on a fake clock;
// what a revived row does to the watermarks and to the retry queue is read from a real database.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as db from '../db.js';
import { contiguousWatermark } from '../lib/watermark.js';
import { buildFreshness } from '../lib/freshness.js';
import { readRepo, stripComments, bodyOf } from './helpers/source.js';

const CAP = 10, HOUR = 3600_000, PERIOD = 6 * HOUR, SOON = 60_000, T0 = 1_790_000_000_000;
const server = stripComments(readRepo('server.js', import.meta.url));
const dirs = [];
after(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* best effort */ } } });
function freshDb() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdex-amnesty-'));
    dirs.push(dir);
    db.initDb(dir, true, { awaitMigrator: false });
    return dir;
}

let lib = null;
before(async () => { lib = await import('../lib/scan-amnesty.js').catch(() => null); });
const need = () => { assert.ok(lib, 'no persisted schedule: the sweep period still starts again on every deploy'); return lib; };

// One database (state.last) that outlives processes; boot() is a process, stop() its end at a deploy.
function world(last = null) {
    const w = { now: T0, last, sweeps: [], ready: true, failSweep: false, timer: null };
    w.boot = () => {
        need().startScanAmnesty({ read: () => w.last, write: (v) => { w.last = v; }, ready: () => w.ready,
            sweep: () => { if (w.failSweep) throw new Error('database is locked'); w.sweeps.push(w.now - T0); },
            periodMs: PERIOD, soonMs: SOON, now: () => w.now, log: { warn() {} },
            setTimer: (f, ms) => { assert.ok(ms >= 0 && ms <= 2 ** 31 - 1, `delay ${ms}`); w.timer = { f, at: w.now + ms }; } });
    };
    w.stop = () => { w.timer = null; };
    w.run = (ms) => {
        const end = w.now + ms;
        let n = 0;
        while (w.timer && w.timer.at <= end) { assert.ok(++n < 5000, 'the timer spins'); const t = w.timer; w.timer = null; w.now = t.at; t.f(); }
        w.now = end;
    };
    return w;
}

describe('the sweep follows the last sweep, not the last deploy', () => {
    test('never ran: about a minute after start, then every period', () => {
        const w = world(); w.boot(); w.run(2 * PERIOD + 2 * SOON);
        assert.deepEqual(w.sweeps, [SOON, SOON + PERIOD, SOON + 2 * PERIOD]);
    });
    test('a deploy inside the period neither postpones the sweep nor adds one', () => {
        const w = world(); w.boot(); w.run(SOON);
        for (let i = 0; i < 11; i++) { w.run(HOUR); w.stop(); w.boot(); }
        assert.deepEqual(w.sweeps, [SOON, SOON + PERIOD]);
    });
    test('overdue at start: about a minute after start', () => {
        const w = world(T0 - 3 * PERIOD); w.boot(); w.run(HOUR);
        assert.deepEqual(w.sweeps, [SOON]);
    });
    test('the node is not ready: the sweep waits and nothing is recorded', () => {
        const w = world(); w.ready = false; w.boot(); w.run(5 * SOON);
        assert.deepEqual(w.sweeps, []);
        assert.equal(w.last, null);
        w.ready = true; w.run(SOON);
        assert.deepEqual(w.sweeps, [6 * SOON]);
    });
    test('a sweep that fails is tried again soon, not a period later', () => {
        const w = world(); w.failSweep = true; w.boot(); w.run(2 * SOON);
        assert.equal(w.last, null);
        w.failSweep = false; w.run(SOON);
        assert.deepEqual(w.sweeps, [3 * SOON]);
    });
    test('a stored time in the future or an unreadable one counts as never ran', () => {
        for (const bad of [T0 + 365 * 24 * HOUR, 'x', NaN, 0]) {
            const w = world(bad); w.boot(); w.run(HOUR);
            assert.deepEqual(w.sweeps, [SOON], String(bad));
        }
    });
});

describe('the server wiring', () => {
    test('the indexer starts it, on the kv store, with an unrefed timer and a named batch', () => {
        const loops = bodyOf(server, 'startIndexerLoops');
        const at = loops.indexOf('startScanAmnesty({');
        assert.notEqual(at, -1, 'the indexer never starts the sweep');
        const call = loops.slice(at, loops.indexOf('});', at));
        assert.match(call, /db\.getKv\(SCAN_AMNESTY_KEY\)/);
        assert.match(call, /db\.setKv\(SCAN_AMNESTY_KEY,/);
        assert.match(call, /isRpcReady/);
        assert.match(call, /\.unref\(\)/);
        // 25, not 100: see "a larger batch keeps a fresh hole open for longer" below.
        assert.match(server, /const SCAN_AMNESTY_BATCH = 25;/);
    });
});

describe('what a revived row does to the marks', () => {
    const HEAD = 1_000_000;
    const abandon = (block) => { for (let i = 0; i < CAP; i++) db.recordScanFailure('chain_index', block, 'undecodable'); };
    const marks = () => ({
        contiguous: contiguousWatermark({ headSeen: HEAD, lowestOutstandingFailure: db.getLowestScanFailure('chain_index'), floor: 1 }),
        indexed: buildFreshness({ syncState: () => ({ headSeen: HEAD }), lowestHole: db.getLowestScanFailureFrom }).indexed.chain
    });
    const age = (dir) => { const h = new DatabaseSync(path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.db')))); h.exec('UPDATE scan_failures SET last_at = last_at - 90000000'); h.close(); };

    test('reviving changes neither mark: a row is a hole whatever its attempts', () => {
        const dir = freshDb();
        abandon(500); abandon(HEAD - 100);
        age(dir);
        const before = marks();
        assert.deepEqual(before, { contiguous: 499, indexed: HEAD - 101 });
        assert.equal(db.requeueExhaustedScanFailures(CAP, PERIOD, 25), 2);
        assert.deepEqual(marks(), before);
        db.clearScanFailure('chain_index', HEAD - 100);
        assert.deepEqual(marks(), { contiguous: 499, indexed: HEAD }, 'an old hole below the window does not hold indexed.chain');
    });

    test('a larger batch keeps a fresh hole open for longer: revived rows go first in the retry queue', () => {
        // The queue is oldest last_at first, 20 a tick, and a revived row keeps its old last_at. A block that fails now
        // holds indexed.chain at its height minus 1 until its own retry, which comes after every revived row.
        const ticksUntilRetried = (batch) => {
            const dir = freshDb();
            for (let b = 1; b <= 120; b++) abandon(b);
            age(dir);
            db.requeueExhaustedScanFailures(CAP, PERIOD, batch);
            db.recordScanFailure('chain_index', HEAD - 5, 'fetch failed');
            assert.equal(marks().indexed, HEAD - 6);
            for (let tick = 1; ; tick++) {
                const rows = db.getScanFailures('chain_index', 20, CAP);
                if (rows.some(r => r.block === HEAD - 5)) return tick;
                for (const r of rows) db.clearScanFailure('chain_index', r.block);
            }
        };
        assert.equal(ticksUntilRetried(25), 2);
        assert.equal(ticksUntilRetried(100), 6);
    });
});
