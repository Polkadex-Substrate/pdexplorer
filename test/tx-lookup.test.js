// lib/tx-lookup.js: every transaction by its hash. The table and the filling over a real database file, then the real
// handler of /api/extrinsic-by-hash over a chain the test makes.
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { DatabaseSync } from 'node:sqlite';
import * as db from '../db.js';
import { RPC_NOT_READY, API_SECTIONS } from '../lib/api-reference.js';
import { readRepo, bodyOf } from './helpers/source.js';

const { createTxLookup, txKey, TX_LOOKUP_STATE, indexIsWhole } = await import('../lib/tx-lookup.js').then(m => m, () => ({ createTxLookup: () => ({ start() {}, step() {}, hints: () => [], covered: () => null }), txKey: () => 0 }));   // new here
const SERVER = readRepo('server.js', import.meta.url);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdex-txlookup-'));
let raw;
before(() => { db.initDb(dir, true); raw = new DatabaseSync(path.join(dir, 'explorer.db')); });
after(() => { raw.close(); fs.rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { db.stopTxBlocks?.(); raw.exec(`DELETE FROM blocks; DELETE FROM events; DELETE FROM kv WHERE key = 'sync:${TX_LOOKUP_STATE}'; DROP TABLE IF EXISTS tx_blocks;`); });

const hex = (s) => '0x' + s.padStart(64, '0'), blockHash = (n) => hex('b' + n.toString(16)), stamp = (n) => hex('5' + n.toString(16)), H = (n, i = 1) => hex((n * 100 + i).toString(16).padStart(12, '0').padEnd(64, 'e'));
// One block: the time stamp, then `txs` transactions, each with two events.
function put(n, txs = [], { count, fork = '' } = {}) {
    const bh = fork || blockHash(n), ev = (i, x, hash, method) => ({ hash: `${bh}-${i}`, txHash: hash, blockHash: bh, block: n, eventIndex: i, extrinsicIndex: x, section: 'system', method, data: [], signerAddress: x ? 'A' : 'System', timestamp: n, status: 'success' });
    if (!fork) db.insertBlocks([{ number: n, hash: bh, authorAddress: 'A', authorName: null, extrinsicsCount: count === undefined ? 1 + txs.length : count, eventsCount: 1 + 2 * txs.length, timestamp: n }]);
    db.insertEvents([ev(0, 0, stamp(n), 'ExtrinsicSuccess'), ...txs.flatMap((h, k) => [ev(1 + 2 * k, k + 1, h, 'NewAccount'), ev(2 + 2 * k, k + 1, h, 'ExtrinsicSuccess')]), { ...ev(99, null, '', 'Initialised') }]);
}
const table = () => raw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'tx_blocks'").get().n === 1;
const rows = () => raw.prepare('SELECT block FROM tx_blocks ORDER BY block').all().map(r => r.block);
const make = (o = {}) => createTxLookup({ db, on: true, chunk: 10, ready: () => true, log: { log() {}, warn() {} }, ...o });
const fill = (l, max = 200) => { let n = 0; while (n < max && l.step()) n++; return n; };

describe('switched off', () => {
    test('nothing of the database changes, and there is no answer from it', () => {
        put(5, [H(5)]);
        const l = make({ on: false }); l.start();
        assert.equal(fill(l), 0);
        put(6, [H(6)]);
        assert.equal(table(), false, 'no table is made');
        assert.deepEqual(l.hints(H(5)), []);
        assert.equal(l.covered(), null);
        assert.deepEqual(db.getSyncState(TX_LOOKUP_STATE), {});
    });
    test('the explorer starts with it off: only TX_LOOKUP=1 switches it on', () => {
        assert.match(SERVER, /createTxLookup\(\{ db, on: process\.env\.TX_LOOKUP === '1'/);
        assert.match(readRepo('.env.example', import.meta.url), /^# TX_LOOKUP=0\b/m);
        assert.doesNotMatch(readRepo('db.js', import.meta.url).split('export function')[0], /CREATE TABLE IF NOT EXISTS tx_blocks/, 'not part of the tables made at every start');
    });
});

describe('the filling', () => {
    test('older blocks, newest first, in steps: each transaction once, and not the time stamps', () => {
        for (let n = 1; n <= 45; n++) put(n, n % 7 === 0 ? [H(n), H(n, 2)] : []);
        const l = make(); l.start();
        assert.deepEqual(rows(), []);
        l.step();
        assert.deepEqual(rows(), [42, 42], 'blocks 36 to 45');
        assert.deepEqual(l.covered(), { from: 36, to: 45, complete: false });
        fill(l);
        assert.deepEqual(rows(), [7, 7, 14, 14, 21, 21, 28, 28, 35, 35, 42, 42]);
        assert.deepEqual(l.covered(), { from: 1, to: 45, complete: true });
        for (const n of [7, 14, 42]) for (const i of [1, 2]) assert.deepEqual(l.hints(H(n, i)), [n]);
        assert.deepEqual(l.hints(stamp(7)), []);
        assert.equal(l.step(), false, 'nothing left to do, and nothing is written');
    });
    test('new blocks come in with their events, and a later start goes on where it was', () => {
        for (let n = 1; n <= 30; n++) put(n, [H(n)]);
        const l = make(); l.start(); l.step();
        put(31, [H(31)]);
        assert.deepEqual(l.hints(H(31)), [31], 'before any step');
        const later = make(); later.start(); fill(later);
        assert.equal(rows().length, 31);
        assert.deepEqual(later.covered(), { from: 1, to: 31, complete: true });
    });
    test('switched off for a while: the blocks of that time are filled in, and until then not called covered', () => {
        for (let n = 1; n <= 12; n++) put(n, [H(n)]);
        const l = make(); l.start(); fill(l);
        db.stopTxBlocks();
        for (let n = 13; n <= 40; n++) put(n, [H(n)]);
        assert.deepEqual(l.hints(H(20)), []);
        const again = make(); again.start(); again.step();
        assert.deepEqual(again.covered(), { from: 1, to: 22, complete: true });
        fill(again);
        assert.equal(rows().length, 40);
        assert.deepEqual(again.hints(H(20)), [20]);
    });
    test('the table was dropped by hand: it starts over, and never calls an empty table complete', () => {
        for (let n = 1; n <= 12; n++) put(n, [H(n)]);
        const l = make(); l.start(); fill(l);
        db.stopTxBlocks(); raw.exec('DROP TABLE tx_blocks');
        assert.deepEqual(make().hints(H(5)), [], 'a reader without the table');
        const again = make(); again.start();
        assert.equal(again.covered(), null);
        fill(again);
        assert.equal(rows().length, 12);
    });
    test('a block whose number of transactions is not known is looked at; older blocks that come later too', () => {
        for (let n = 20; n <= 30; n++) put(n, [H(n)], { count: null });
        const l = make(); l.start(); fill(l);
        assert.equal(rows().length, 11);
        db.stopTxBlocks(); for (let n = 1; n < 20; n++) put(n, [H(n)]);
        const again = make(); again.start();
        assert.equal(again.covered().complete, false);
        fill(again);
        assert.equal(rows().length, 30);
        assert.deepEqual(again.covered(), { from: 1, to: 30, complete: true });
    });
    test('a block that was missing comes in while it is off: switched on again it starts over, so nothing is left out', () => {
        for (let n = 1; n <= 40; n++) if (n !== 20) put(n, [H(n)]);
        const first = make(); first.start(); fill(first);
        assert.equal(first.covered().complete, true);
        db.stopTxBlocks();
        make({ on: false }).start();
        put(20, [H(20)]); put(41, [H(41)]);
        const l = make(); l.start();
        assert.equal(l.covered(), null);
        fill(l);
        assert.deepEqual([l.covered(), l.hints(H(20)), l.hints(H(41))], [{ from: 1, to: 41, complete: true }, [20], [41]]);
        assert.match(SERVER, /\n {4}txLookup\.start\(\);/, 'also called when it is off');
    });
    test('the table is dropped while the explorer runs: every block still keeps its events', () => {
        for (let n = 1; n <= 5; n++) put(n, [H(n)]);
        const l = make(); l.start(); fill(l);
        raw.exec('DROP TABLE tx_blocks');
        put(6, [H(6), H(6, 2)]); put(7, [H(7)]);
        assert.deepEqual(raw.prepare('SELECT block, COUNT(*) AS n FROM events WHERE block > 5 GROUP BY block ORDER BY block').all().map(r => [r.block, r.n]), [[6, 6], [7, 4]]);
        assert.deepEqual([l.covered(), l.hints(H(6))], [null, []]);
    });
    test('the start fails: the explorer goes on, the next step starts it, and what was filled before is not trusted', () => {
        for (let n = 1; n <= 10; n++) put(n, [H(n)]);
        const first = make(); first.start(); fill(first);
        db.stopTxBlocks(); raw.exec('DROP TABLE tx_blocks');
        let busy = true;
        const l = make({ db: { ...db, setSyncState: (...a) => { if (busy) throw new Error('database is locked'); return db.setSyncState(...a); } } });
        assert.doesNotThrow(() => l.start());
        assert.equal(l.covered(), null, 'no empty table beside an old state');
        busy = false; fill(l);
        assert.deepEqual([l.covered(), rows().length], [{ from: 1, to: 10, complete: true }, 10]);
    });
    test('complete only while the index itself misses no block', () => {
        for (let n = 1; n <= 9; n++) put(n, [H(n)]);
        let whole = false;
        const l = make({ whole: () => whole }); l.start(); fill(l);
        assert.deepEqual(l.covered(), { from: 1, to: 9, complete: false });
        whole = true;
        assert.deepEqual(l.covered(), { from: 1, to: 9, complete: true });
const now = (over) => indexIsWhole({ status: 'Synced', decodeFailures: db.countDecodeFailures(), ...over });
        assert.equal(now(), true, 'the shape the indexer stores');
        for (const over of [{ status: 'Repairing' }, { status: 'Degraded' }, { decodeFailures: { extrinsicDecode: 1, blockDecodeRecovered: 0 } }, { decodeFailures: { extrinsicDecode: 0, blockDecodeRecovered: 1 } }, { decodeFailures: undefined }]) assert.equal(now(over), false, JSON.stringify(over));
        assert.equal(indexIsWhole(undefined), false);
        assert.match(SERVER, /whole: \(\) => indexIsWhole\(db\.getSyncState\('chain_index'\)\)/);
    });
    test('it waits while the indexer is behind, and stops after five faults in a row', () => {
        for (let n = 1; n <= 30; n++) put(n, [H(n)]);
        const wait = make({ ready: () => false }); wait.start();
        assert.equal(wait.step(), true, 'there is work, later');
        assert.deepEqual(rows(), []);
        let asked = 0; const said = [];
        const broken = make({ db: { ...db, fillTxBlocks: () => { asked++; throw new Error('disk'); } }, log: { log() {}, warn: (...a) => said.push(a.join(' ')) } });
        broken.start(); for (let i = 0; i < 20; i++) broken.step();
        assert.equal(asked, 5);
        assert.match(said.at(-1), /stopped/);
    });
    test('slow steps get smaller, quick ones grow again, between 100 and the size given', () => {
        for (const n of [1, 9000]) put(n);
        const sizes = []; let now = 0, took = 300;
        const l = make({ chunk: 800, clock: () => now, db: { ...db, fillTxBlocks: (from, to) => { sizes.push(to - from + 1); now += took; return 0; } } });
        l.start(); for (let i = 0; i < 5; i++) l.step();
        assert.deepEqual(sizes, [800, 400, 200, 100, 100]);
        took = 1; for (let i = 0; i < 4; i++) l.step();
        assert.deepEqual(sizes.slice(5), [100, 200, 400, 800]);
    });
});

describe('the answer of the table', () => {
    test('two transactions that share the part that is kept: each finds its own block', () => {
        const a = '0x' + 'ab12cd34ef56' + '1'.repeat(52), b = '0x' + 'ab12cd34ef56' + '2'.repeat(52);
        assert.equal(txKey(a), txKey(b));
        assert.ok(Number.isSafeInteger(txKey('0x' + 'f'.repeat(64))));
        put(3, [a]); put(8, [b]);
        const l = make(); l.start(); fill(l);
        assert.deepEqual([l.hints(a), l.hints(b), l.hints('0x' + 'ab12cd34ef56' + '3'.repeat(52))], [[3], [8], []]);
    });
    test('one transaction in two blocks: the newest first; a block that was replaced and cleaned is not named', () => {
        put(3, [H(1)]); put(8, [H(1)]); put(9, [H(9)], { fork: hex('f9') });
        const l = make(); l.start(); fill(l);
        assert.deepEqual(l.hints(H(1)), [8, 3]);
        put(10, [H(10)]); assert.deepEqual(l.hints(H(10)), [10]);
        raw.exec('DELETE FROM events WHERE block = 10');
        assert.deepEqual(l.hints(H(10)), []);
    });
    test('the work is small: the filling reads events only where a block has more than its time stamp, by their block', () => {
        make().start();
        const plan = raw.prepare('EXPLAIN QUERY PLAN ' + db.TX_FILL_SQL).all(1, 2).map(r => r.detail).join('; ');
        assert.match(plan, /SEARCH b USING INTEGER PRIMARY KEY \(rowid>\? AND rowid<\?\); SEARCH e USING INDEX idx_events_block \(block=\?\)/);
        assert.match(db.TX_FILL_SQL, /extrinsics_count IS NOT 1/, 'a number that is not known is stored as 0');
    });
});

describe('the search by hash', () => {
    const HEAD = 9000, slice = (p) => { const s = SERVER.indexOf(`app.get('${p}'`); return SERVER.slice(s, SERVER.indexOf('\n});', s) + 4); };
    // at: where the chain holds the transaction. hints: what the table says. unread: blocks the node does not give.
    async function serve(t, { at = null, hints = [], unread = [], covered = { from: 1, to: HEAD, complete: true }, fault = false }) {
        const app = express(), reads = [], logs = [];
        const names = { app, chainScans: { lookup: () => () => {} }, requireRpc: () => true, RPC_NOT_READY, console: { error: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')) }, serverError: (res, e) => res.status(500).json({ error: String(e) }),
            globalApi: { rpc: { chain: { getHeader: async () => ({ number: { toNumber: () => HEAD } }) } } }, txLookup: { hints: () => { if (fault) throw new Error('locked'); return hints; }, covered: () => covered },
            getBlockHashCached: async (n) => { reads.push(n); return n; }, getBlockCached: async (n) => (unread.includes(n) ? null : { block: { header: { number: { toNumber: () => n } }, extrinsics: [{ hash: { toHex: () => stamp(n) } }, ...(n === at ? [{ hash: { toHex: () => H(1) } }] : [])] } }) };
        new Function(...Object.keys(names), [bodyOf(SERVER, 'normalizeExtrinsicHash'), 'async ' + bodyOf(SERVER, 'findExtrinsicInBlock'), slice('/api/extrinsic-by-hash/:txHash')].join('\n'))(...Object.values(names));
        const server = await new Promise(ok => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
        t.after(() => new Promise(ok => { server.close(ok); server.closeAllConnections(); }));
        const r = await fetch(`http://127.0.0.1:${server.address().port}/api/extrinsic-by-hash/${H(1)}`);
        return { status: r.status, body: await r.json(), cache: r.headers.get('cache-control'), retry: r.headers.get('retry-after'), reads, logs };
    }
    test('an old transaction: found with one read, and only because the node has it there', async (t) => {
        const r = await serve(t, { at: 12, hints: [12] });
        assert.deepEqual([r.status, r.body, r.reads], [200, { found: true, block: 12, txHash: H(1), scanned: 1 }, [12]]);
    });
    test('the node does not have it in that block: the next one is tried, then the newest blocks are read as before', async (t) => {
        assert.deepEqual((await serve(t, { at: 12, hints: [20, 12] })).body, { found: true, block: 12, txHash: H(1), scanned: 2 });
        const none = await serve(t, { hints: [20] });
        assert.deepEqual(none.body, { found: false, txHash: H(1), scanned: 200, unread: 0, fromBlock: HEAD, toBlock: 8801, indexed: { from: 1, to: HEAD, complete: true } });
        assert.deepEqual((await serve(t, { at: 8900, hints: [] })).body.block, 8900, 'a block the table does not have yet');
    });
    test('the node does not give that block: no answer, never "found" and never "not there"', async (t) => {
        const r = await serve(t, { at: 12, hints: [12], unread: [12] });
        assert.deepEqual([r.status, r.body, r.cache, r.retry, r.reads], [503, { error: RPC_NOT_READY.error, code: RPC_NOT_READY.code }, 'no-store', '5', [12]]);
    });
    test('the table cannot be read: the search of the newest blocks goes on, and no hash is in the log', async (t) => {
        const r = await serve(t, { at: 8999, fault: true });
        assert.deepEqual([r.body.found, r.body.block], [true, 8999]);
        assert.equal(r.logs.length, 1);
        assert.ok(!r.logs[0].includes(H(1)));
        assert.equal('indexed' in (await serve(t, { fault: true })).body, false, 'a miss does not say that the table was searched');
    });
    test('blocks between the table and the newest ones that were read: not complete', async (t) => {
        const complete = async (to) => (await serve(t, { covered: { from: 1, to, complete: true } })).body.indexed.complete;
        assert.deepEqual([await complete(8799), await complete(8800), await complete(HEAD)], [false, true, true]);
        assert.equal((await serve(t, { covered: { from: 1, to: HEAD, complete: true }, unread: [HEAD] })).body.indexed.complete, false);
    });
    test('switched off: the answer has the fields it had', async (t) => {
        assert.deepEqual((await serve(t, { covered: null })).body, { found: false, txHash: H(1), scanned: 200, unread: 0, fromBlock: HEAD, toBlock: 8801 });
    });
    test('the API page names the new field', () => {
        const route = API_SECTIONS.flatMap(s => s.routes || []).find(r => r.path === '/api/extrinsic-by-hash/:txHash');
        assert.match(route.summary, /\bindexed\b/);
    });
});
