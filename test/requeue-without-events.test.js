// tools/requeue-scan-range.mjs --without-events: find the blocks the chain index stored with no events and no failure
// row, and queue them in steps. A block always has at least one event, so a stored count of 0 is a hole.

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import * as db from '../db.js';
import * as queue from '../lib/scan-queue.js';

const dirs = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const hash = (n) => '0x' + n.toString(16).padStart(64, '0');
// Blocks 100..119. Holes: 103, 105, 107 and 111 (its count is NULL). 109 says 0 but has a stored event.
function world() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdex-noev-'));
    dirs.push(dir);
    db.initDb(dir, false, { awaitMigrator: false });
    const holes = new Set([103, 105, 107, 111]);
    for (let n = 100; n < 120; n++) {
        db.insertBlocks([{ number: n, hash: hash(n), extrinsicsCount: 1, eventsCount: holes.has(n) || n === 109 ? 0 : 1, timestamp: 1 }]);
        if (!holes.has(n)) db.insertEvents([{ hash: `${hash(n)}-0`, blockHash: hash(n), block: n, eventIndex: 0, section: 'system', method: 'ExtrinsicSuccess', data: [], timestamp: 1, status: 'success' }]);
    }
    const h = new DatabaseSync(path.join(dir, 'explorer.db'));
    h.exec('UPDATE blocks SET events_count = NULL WHERE number = 111');
    return { dir, h, queued: (ix = 'chain_index') => h.prepare('SELECT block FROM scan_failures WHERE indexer = ? ORDER BY block').all(ix).map(r => r.block) };
}
const run = (dir, ...args) => spawnSync(process.execPath, ['--experimental-sqlite', '--no-warnings', new URL('../tools/requeue-scan-range.mjs', import.meta.url).pathname, '--data-dir', dir, ...args], { encoding: 'utf8' });
const RANGE = ['--indexer', 'chain_index', '--from', '100', '--to', '119', '--without-events'];

describe('--without-events', () => {
    test('--dry-run counts the holes and writes nothing', () => {
        const w = world(), r = run(w.dir, ...RANGE, '--dry-run');
        assert.equal(r.status, 0, r.stderr);
        assert.match(r.stdout, /4 block\(s\) without events/);
        assert.deepEqual(w.queued(), []);
    });
    test('queues exactly the holes at attempts 0, and leaves a block that has events alone', () => {
        const w = world(), r = run(w.dir, ...RANGE);
        assert.equal(r.status, 0, r.stderr);
        assert.deepEqual(w.queued(), [103, 105, 107, 111]);
        assert.deepEqual(db.getScanFailures('chain_index', 10, 10).map(f => f.attempts), [0, 0, 0, 0]);
    });
    test('--limit goes in steps: each run takes the next ones, not the ones already queued', () => {
        const w = world();
        assert.match(run(w.dir, ...RANGE, '--limit', '3').stdout, /3 new.*1 left/s);
        assert.deepEqual(w.queued(), [103, 105, 107]);
        run(w.dir, ...RANGE, '--limit', '3');
        assert.deepEqual(w.queued(), [103, 105, 107, 111]);
        assert.match(run(w.dir, ...RANGE, '--limit', '3').stdout, /0 new/);
    });
    test('without --limit one run still stops at a safe number', () => {
        assert.ok(queue.EVENTLESS_DEFAULT_LIMIT > 0 && queue.EVENTLESS_DEFAULT_LIMIT <= 200);
    });
    test('names the other scanners the same heights must be queued for, ready to paste', () => {
        const w = world(), out = run(w.dir, ...RANGE, '--limit', '2').stdout;
        for (const ix of ['governance', 'staking_rewards']) assert.match(out, new RegExp(`--indexer ${ix} --blocks 103,105\\b`));
        assert.deepEqual(w.queued('governance'), [], 'only printed, never queued on its own');
    });
    test('refuses other indexers, --blocks, a missing range and a bad limit', () => {
        const w = world();
        for (const args of [['--indexer', 'governance', '--from', '100', '--to', '119', '--without-events'], ['--indexer', 'chain_index', '--blocks', '103', '--without-events'],
            ['--indexer', 'chain_index', '--from', '100', '--without-events'], [...RANGE, '--limit', '0'], [...RANGE, '--limit', 'x'], [...RANGE, '--limit'],
            ['--indexer', 'chain_index', '--from', '100', '--to', '119', '--limit', '3']]) {
            const r = run(w.dir, ...args);
            assert.equal(r.status, 1, `accepted: ${args.join(' ')}`);
        }
        assert.deepEqual([...w.queued(), ...w.queued('governance')], []);
    });
    test('the search is a primary key range on blocks, and an index lookup per block for the rest', () => {
        const w = world();
        assert.ok(queue.EVENTLESS_BLOCKS_SQL, 'no query');
        const plan = w.h.prepare('EXPLAIN QUERY PLAN ' + queue.EVENTLESS_BLOCKS_SQL).all(100, 119).map(r => r.detail).join(' | ');
        assert.match(plan, /SEARCH blocks USING INTEGER PRIMARY KEY \(rowid>\? AND rowid<\?\)/);
        assert.doesNotMatch(plan, /\bSCAN (blocks|events|e|f|scan_failures)\b|TEMP B-TREE/);
    });
});
