// The Transactions page (transactions page fixes, sections 1 and 2): how many transfers are shown out of how many, and
// each transfer's real transaction hash. The routes are lifted out of server.js and run on a real database; the page is
// the real index.html and script.js (test/helpers/full-page.js).

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Window } from 'happy-dom';
import { encodeAddress } from '@polkadot/util-crypto';
import * as db from '../db.js';
import { readRepo, stripComments } from './helpers/source.js';
import { runPage } from './helpers/head-page.js';

const A = encodeAddress(new Uint8Array(32).fill(31), 88), B = encodeAddress(new Uint8Array(32).fill(32), 88);
const NOW = 1790000000000;
const h32 = (n) => '0x' + n.toString(16).padStart(2, '0').repeat(32);
const BATCH = h32(0xb7), LIVE = h32(0xe1);
const row = (block, i, over = {}) => ({ hash: `event-${h32(block)}-${i}`, from: A, to: B, block, method: 'balances.Transfer', amount: `${i}.5 PDEX`,
    numericAmount: i + 0.5, value: '-', status: 'success', timestamp: NOW + block * 12000, eventIndex: i, blockHash: h32(block), eventDerived: true, ...over });

let dir;
before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdex-txpage-'));
    db.initDb(dir, true, { awaitMigrator: false });
    // Block 7: two transfers of one batch. Block 8: a transfer made by the chain. Block 9: its event is not stored.
    db.insertTransactions([row(7, 2), row(7, 3), row(8, 1), row(9, 4),
        row(8, 5, { method: 'treasury.Awarded', value: 'Treasury proposal #1' }), row(9, 6, { method: 'treasury.Awarded', value: 'Treasury proposal #2' })]);
    db.insertEvents([
        { hash: `${h32(7)}-2`, block: 7, eventIndex: 2, extrinsicIndex: 1, txHash: BATCH, blockHash: h32(7), section: 'balances', method: 'Transfer' },
        { hash: `${h32(7)}-3`, block: 7, eventIndex: 3, extrinsicIndex: 1, txHash: BATCH, blockHash: h32(7), section: 'balances', method: 'Transfer' },
        { hash: `${h32(8)}-1`, block: 8, eventIndex: 1, extrinsicIndex: null, txHash: '', blockHash: h32(8), section: 'balances', method: 'Transfer' }
    ]);
});
after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

const SERVER = stripComments(readRepo('server.js', import.meta.url));
// The handler of one GET route, run with the names it uses.
async function callRoute(route, names, query = {}) {
    const start = SERVER.indexOf(`app.get('${route}'`), end = SERVER.indexOf('\n});', start) + 4;
    assert.ok(start !== -1 && end > start, `${route} not found`);
    let handler = null, body = null;
    new Function('app', ...Object.keys(names), SERVER.slice(start, end))({ get: (_, f) => { handler = f; } }, ...Object.values(names));
    const res = { status() { return this; }, set() {}, json(b) { body = b; } };
    await handler({ query, path: route }, res);
    return body;
}
const KEYS = ['amount', 'block', 'blockHash', 'eventDerived', 'eventIndex', 'extrinsicIndex', 'from', 'hash', 'method', 'numericAmount', 'status', 'timestamp', 'to', 'txHash', 'value'];

describe('GET /api/transactions', () => {
    const get = () => callRoute('/api/transactions', { db, cacheShort() {} });
    test('each row carries the txHash and extrinsicIndex of its event; hash stays the row id and a batch stays separate rows', async () => {
        const { transactions } = await get();
        assert.deepEqual(transactions.map(t => [t.hash, t.txHash || null, t.extrinsicIndex]), [
            [`event-${h32(9)}-4`, null, null], [`event-${h32(8)}-1`, null, null], [`event-${h32(7)}-2`, BATCH, 1], [`event-${h32(7)}-3`, BATCH, 1]]);
        assert.deepEqual(Object.keys(transactions[0]).sort(), KEYS);
    });
    test('totalCount counts the kind of rows the list holds: treasury payouts are left out', async () => {
        assert.equal(db.countTransactions(), 6, 'the counter still counts every row');
        assert.equal((await get()).totalCount, 4);
    });
    test('the list walks the block index and reads one event per row by its primary key', () => {
        assert.equal(typeof db.RECENT_TRANSACTIONS_SQL, 'string', 'the statement is not exported for its plan');
        const h = new DatabaseSync(path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.db'))));
        const plan = h.prepare(`EXPLAIN QUERY PLAN ${db.RECENT_TRANSACTIONS_SQL}`).all(1000).map(r => r.detail);
        h.close();
        assert.ok(plan.some(d => /transactions USING INDEX idx_tx_block/.test(d)), plan.join(' | '));
        assert.ok(plan.some(d => /SEARCH e USING INDEX sqlite_autoindex_events_1 \(hash=\?\)/.test(d)), plan.join(' | '));
        assert.ok(!plan.some(d => /SCAN (e|events)\b/.test(d)), plan.join(' | '));
    });
    test('the treasury count is one cached scan, not one per request', async () => {
        const total = (await get()).totalCount;
        db.insertTransactions([row(10, 1, { method: 'treasury.Awarded' })]);
        assert.equal((await get()).totalCount, total + 1, 'scanned again on the next request');
    });
});

test('GET /api/transactions/older: rows read from the chain get the same two fields from the stored events', async () => {
    const body = await callRoute('/api/transactions/older', { db, chainScans: { older: () => () => {} }, requireRpc: () => true, readPositiveInteger: (v, d) => Number(v) || d, TX_OLDER_SCAN_BLOCKS: 100, TX_OLDER_SCAN_MS: 1000, TX_OLDER_HEAD_MS: 1000, withTimeout: (p) => p,
        globalApi: { rpc: { chain: { getHeader: async () => ({ number: { toNumber: () => 50 } }) } } }, serverError: (res, e) => { throw e; },
        scanFinancialTransactions: async () => ({ transactions: [row(8, 1), row(7, 3)], nextBeforeBlock: 7, scannedBlocks: 2 }) }, { before: '9' });
    assert.deepEqual(body.transactions.map(t => [t.hash, t.txHash || null, t.extrinsicIndex]), [[`event-${h32(8)}-1`, null, null], [`event-${h32(7)}-3`, BATCH, 1]]);
});

const OLD = h32(0x55), XSS = '"><img src=x>';
const LIST = [row(100, 1, { txHash: BATCH, extrinsicIndex: 1 }), row(100, 2, { txHash: BATCH, extrinsicIndex: 1 }), row(99, 1, { txHash: '', extrinsicIndex: null }),
    { ...row(98, 1), hash: LIVE, eventDerived: undefined }, row(97, 1, { txHash: XSS })];
const api = (extra) => ({ '/api/transactions/older': { transactions: [row(90, 1, { txHash: OLD }), row(89, 1)], nextBeforeBlock: 89, scannedBlocks: 8 },
    '/api/transactions': { status: 'Synced', backfillComplete: true, transactions: LIST, ...extra } });
const PAGE = '.page-section[data-page="transactions"]', HEAD = `${PAGE} .list-header`, TABLE = '#full-transactions-table';
const docOf = (html) => { const w = new Window(); w.document.body.innerHTML = html || ''; return w.document; };
const text = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : null);
const link = (a) => (a ? [a.getAttribute('href'), text(a), a.getAttribute('title')] : null);
const short = (h) => h.slice(0, 10) + '…';

describe('the page', () => {
    const P = {};
    before(async () => {
        P.list = await runPage({ path: 'transactions', api: api({ totalCount: 82268 }), steps: [{ dump: HEAD }, { dump: TABLE },
            { type: `${PAGE} .table-global-search`, value: BATCH, input: true }, { dump: TABLE }, { dump: HEAD }, { type: `${PAGE} .table-global-search`, value: '', input: true },
            { click: `${PAGE} .js-older-btn` }, { wait: 60 }, { dump: HEAD }, { dump: TABLE }] });
        P.all = await runPage({ path: 'transactions', api: api({ totalCount: 5 }), steps: [{ dump: HEAD }] });
        P.one = await runPage({ path: 'transactions', api: api({ totalCount: 1, transactions: LIST.slice(0, 1) }), steps: [{ dump: HEAD }] });
        P.none = await runPage({ path: 'transactions', api: api({}), steps: [{ dump: HEAD }] });
        P.home = await runPage({ path: '', api: api({ totalCount: 82268 }), steps: [{ wait: 100 }, { dump: '#transactions-list' }] });
    }, { timeout: 300000 });
    const count = (k, i = 0) => text(docOf(P[k].dumps[i]).querySelector('.tx-count'));
    const hashes = (i) => Array.from(docOf(P.list.dumps[i]).querySelectorAll('tbody tr')).map(tr => link(tr.querySelector('td a')));

    test('Latest N of M, all of them, one, and no total', () => {
        assert.equal(count('list'), 'Latest 5 of 82,268');
        assert.equal(count('all'), '5 transfers');
        assert.equal(count('one'), '1 transfer');
        assert.equal(count('none'), '5 transfers');
    });
    test('the count ignores the search and grows with Load older', () => {
        assert.equal(count('list', 3), 'Latest 5 of 82,268');
        assert.equal(count('list', 4), 'Latest 7 of 82,268');
    });
    test('Txn Hash: the real hash links to the transaction; a transfer without one says Block event and links to the block', () => {
        assert.deepEqual(hashes(1), [[`/tx/100/${BATCH}`, short(BATCH), BATCH], [`/tx/100/${BATCH}`, short(BATCH), BATCH], ['/block/99', 'Block event', null],
            [`/tx/98/${LIVE}`, short(LIVE), LIVE], ['/block/97', 'Block event', null]]);
        assert.ok(Array.from(docOf(P.list.dumps[1]).querySelectorAll('a.ui-quiet')).every(a => text(a) === 'Block event'));
        assert.equal(docOf(P.list.dumps[1]).querySelectorAll('a.ui-quiet').length, 2);
        assert.equal(docOf(P.list.dumps[1]).querySelectorAll('img').length, 0);
    });
    test('the search matches the real hash', () => assert.deepEqual(hashes(2).map(x => x && x[0]), [`/tx/100/${BATCH}`, `/tx/100/${BATCH}`]));
    test('older rows follow the same rule', () => assert.deepEqual(hashes(5).slice(-2).map(x => x && x.slice(0, 2)), [[`/tx/90/${OLD}`, short(OLD)], ['/block/89', 'Block event']]));
    test('the home page list follows the same rule', () => {
        const got = Array.from(docOf(P.home.dumps[0]).querySelectorAll('.item-title')).map(link);
        assert.deepEqual(got.slice(0, 3), [[`/tx/100/${BATCH}`, short(BATCH), BATCH], [`/tx/100/${BATCH}`, short(BATCH), BATCH], ['/block/99', 'Block event', null]]);
    });
});
