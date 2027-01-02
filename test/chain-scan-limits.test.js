// The two routes that read many blocks through the node for one request: GET /api/transactions/older and
// GET /api/extrinsic-by-hash/:txHash. The handlers are lifted out of server.js and served by a real express app.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createKeyCheckLimiter } from '../lib/validator-status-api.js';
import { readRepo, bodyOf } from './helpers/source.js';

const SERVER = readRepo('server.js', import.meta.url);
const limits = await import('../lib/scan-limits.js').catch(() => ({}));
const HASH = '0x' + 'ab'.repeat(32);
const BUSY = 'Too many requests. Wait a minute, then try again.', BUSY_NOW = 'Too many requests. Wait a few seconds, then try again.';
const slice = (p) => { const s = SERVER.indexOf(`app.get('${p}'`); assert.ok(s !== -1, p); return SERVER.slice(s, SERVER.indexOf('\n});', s) + 4); };

// One server, closed when the test ends. `block(n)` answers a block read; `scan(options)` answers the older scan.
async function serve(t, { workers = 1, rpc = () => true, block = async () => null, scan = async () => ({ transactions: [], nextBeforeBlock: 5, scannedBlocks: 10 }) } = {}) {
    const app = express(), scans = [], blocks = [];
    let heads = 0;
    const names = {
        app, chainScans: limits.createScanLimits && limits.createScanLimits({ limiter: createKeyCheckLimiter, workers: () => workers, clientIp: (req) => req.get('x-test-ip') || 'a' }),
        txLookup: { hints: () => [], covered: () => null },
        requireRpc: (res) => { if (rpc()) return true; res.status(503).json({ code: 'RPC_NOT_READY' }); return false; },
        readPositiveInteger: (v, d) => (Number.parseInt(v, 10) > 0 ? Number.parseInt(v, 10) : d), TX_OLDER_SCAN_BLOCKS: 20000, TX_OLDER_SCAN_MS: 1000, TX_OLDER_HEAD_MS: 1000, withTimeout: (p) => p, db: { withEventExtrinsic: (r) => r },
        globalApi: { rpc: { chain: { getHeader: async () => { heads++; return { number: { toNumber: () => 9000 } }; } } } },
        scanFinancialTransactions: async (o) => { scans.push(o); return scan(o); },
        findExtrinsicInBlock: async (n) => { blocks.push(Number(n)); return block(Number(n)); },
        serverError: (res, e) => res.status(500).json({ error: String(e && e.message) }), console: { error() {} }
    };
    new Function(...Object.keys(names), [bodyOf(SERVER, 'normalizeExtrinsicHash'), slice('/api/extrinsic/:block/:txHash'), slice('/api/transactions/older'), slice('/api/extrinsic-by-hash/:txHash')].join('\n'))(...Object.values(names));
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = async (p, { ip = 'a', signal } = {}) => {
        const r = await fetch(base + p, { headers: { 'x-test-ip': ip }, signal });
        return { status: r.status, body: await r.json(), retryAfter: r.headers.get('retry-after'), cache: r.headers.get('cache-control') };
    };
    return { get, scans, blocks, heads: () => heads };
}
const OLDER = '/api/transactions/older?beforeBlock=100', LOOKUP = '/api/extrinsic-by-hash/' + HASH + '?recent=8';
const refused = (r) => assert.deepEqual([r.status, r.body, r.retryAfter, r.cache], [429, { error: BUSY, code: 'RATE_LIMITED' }, '60', 'no-store']);
const until = async (ok) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise(r => setTimeout(r, 5)); assert.ok(ok(), 'timed out'); };

describe('each route has its own allowance a minute per IP', () => {
    for (const [name, url] of [['older transfers', OLDER], ['hash lookup', LOOKUP]]) {
        test(`${name}: 60, then 429 as JSON with Retry-After and no-store; another IP is not affected`, async (t) => {
            const w = await serve(t);
            for (let i = 0; i < 60; i++) assert.equal((await w.get(url)).status, 200);
            const reads = w.heads();
            refused(await w.get(url));
            assert.equal(w.heads(), reads, 'a refused request reads nothing from the node');
            assert.equal((await w.get(url, { ip: 'b' })).status, 200);
        });
        test(`${name}: divided across the workers`, async (t) => {
            const w = await serve(t, { workers: 30 });
            assert.deepEqual([(await w.get(url)).status, (await w.get(url)).status, (await w.get(url)).status], [200, 200, 429]);
        });
    }
    test('one route does not spend the other one\'s allowance', async (t) => {
        const w = await serve(t, { workers: 60 });
        assert.deepEqual([(await w.get(OLDER)).status, (await w.get(LOOKUP)).status, (await w.get(OLDER)).status], [200, 200, 429]);
    });
    test('server.js passes the real client address and worker count; the allowances are constants, not settings', () => {
        assert.match(SERVER, /const chainScans = createScanLimits\(\{ limiter: createKeyCheckLimiter, workers: \(\) => WORKERS, clientIp \}\);/);
        assert.doesNotMatch(SERVER + readRepo('lib/scan-limits.js', import.meta.url), /TX_OLDER_PER_MIN|TX_HASH_LOOKUP_PER_MIN/);
        assert.equal(limits.SCANS_PER_MIN, 60);
    });
});

describe('what is refused before it costs anything', () => {
    test('a bad hash is 400 INVALID_HASH with the node down, and spends nothing', async (t) => {
        let up = false;
        const w = await serve(t, { workers: 60, rpc: () => up });
        for (let i = 0; i < 3; i++) {
            const r = await w.get('/api/extrinsic-by-hash/abc');
            assert.deepEqual([r.status, r.body], [400, { error: 'Not a transaction hash.', code: 'INVALID_HASH', txHash: 'abc', hint: 'invalid-format' }]);
        }
        assert.equal((await w.get(LOOKUP)).status, 503);
        up = true;
        assert.equal((await w.get(LOOKUP)).status, 200, 'the bad hashes and the 503 spent the one lookup');
    });
    test('the block and hash route answers a bad hash the same way', async (t) => {
        const w = await serve(t, { rpc: () => false });
        const r = await w.get('/api/extrinsic/12/abc');
        assert.deepEqual([r.status, r.body.error, r.body.code], [400, 'Not a transaction hash.', 'INVALID_HASH']);
    });
    test('a bad cursor is 400 and block 0 is the end, neither spending the allowance nor needing the node', async (t) => {
        let up = false;
        const w = await serve(t, { workers: 60, rpc: () => up });
        assert.equal((await w.get('/api/transactions/older?beforeBlock=-4')).status, 400);
        const end = await w.get('/api/transactions/older?beforeBlock=0');
        assert.deepEqual([end.status, end.body.endOfChain], [200, true]);
        up = true;
        assert.equal((await w.get(OLDER)).status, 200);
    });
});

describe('how much one client can have running', () => {
    test('three scans at once per IP, shared by both routes; one more is 429 with a short Retry-After and spends nothing', async (t) => {
        let go;
        const gate = new Promise(r => { go = r; });
        const w = await serve(t, { workers: 15, scan: async () => { await gate; return { transactions: [], nextBeforeBlock: 5, scannedBlocks: 1 }; }, block: async () => { await gate; return null; } });
        const running = [w.get(OLDER), w.get(OLDER), w.get(LOOKUP)];
        try {
            await until(() => w.scans.length === 2 && w.blocks.length === 8);
            const r = await Promise.race([w.get(OLDER), new Promise((_, no) => setTimeout(() => no(new Error('a fourth scan was started')), 500))]);
            assert.deepEqual([r.status, r.body, r.retryAfter, r.cache], [429, { error: BUSY_NOW, code: 'RATE_LIMITED' }, '5', 'no-store']);
        } finally { go(); }
        for (const r of await Promise.all(running)) assert.equal(r.status, 200);
        assert.deepEqual([(await w.get(OLDER)).status, (await w.get(OLDER)).status, (await w.get(OLDER)).status], [200, 200, 429], 'two ran before: two are left of four');
    });
    test('a scan that fails gives its place back', async (t) => {
        const w = await serve(t, { scan: async () => { throw new Error('node'); } });
        for (let i = 0; i < 5; i++) assert.equal((await w.get(OLDER)).status, 500);
    });
    test('a lookup stops reading blocks when the client has gone', async (t) => {
        const w = await serve(t, { block: () => new Promise(r => setTimeout(() => r(null), 10)) });
        const c = new AbortController();
        const gone = w.get(`/api/extrinsic-by-hash/${HASH}?recent=2000`, { signal: c.signal }).catch(() => 'gone');
        await until(() => w.blocks.length >= 16);
        c.abort();
        assert.equal(await gone, 'gone');
        await new Promise(r => setTimeout(r, 60));
        const n = w.blocks.length;
        await new Promise(r => setTimeout(r, 60));
        assert.equal(w.blocks.length, n, 'still scanning');
        assert.ok(n < 400, `${n} blocks read`);
    });
    test('the older scan is told when the client has gone, and reads no more blocks than the configured window', async (t) => {
        let o = null;
        const w = await serve(t, { scan: async (x) => { o = x; assert.equal(typeof x.cancelled, 'function'); assert.equal(x.cancelled(), false); return { transactions: [], nextBeforeBlock: 5, scannedBlocks: 1 }; } });
        assert.equal((await w.get(OLDER + '&maxBlocks=100000')).status, 200);
        assert.equal(o.maxBlocks, 20000);
        assert.equal((await w.get(OLDER + '&maxBlocks=300')).status, 200);
        assert.equal(o.maxBlocks, 300);
    });
    test('scanFinancialTransactions stops between batches when cancelled', async () => {
        let batches = 0;
        const scan = new Function('scanBlockForTransactions', 'planTxPage', 'TX_SCAN_BATCH_SIZE', 'TX_CACHE_LIMIT', 'TX_INITIAL_SCAN_BLOCKS',
            'return async ' + bodyOf(SERVER, 'scanFinancialTransactions'))(async (n) => { if (n % 10 === 0) batches++; return { blockNumber: n, transactions: [] }; }, () => ({ emitted: [], nextBeforeBlock: null, resumeInBlock: null }), 10, 100, 1000);
        await scan({ startBlock: 200, maxBlocks: 200, cancelled: () => batches >= 3 });
        assert.equal(batches, 3);
    });
});

test('a scan for the indexer keeps recording what it could not read', async () => {
    const asked = [];
    const scan = new Function('scanBlockForTransactions', 'planTxPage', 'TX_SCAN_BATCH_SIZE', 'TX_CACHE_LIMIT', 'TX_INITIAL_SCAN_BLOCKS',
        'return async ' + bodyOf(SERVER, 'scanFinancialTransactions'))(async (n, o = {}) => { asked.push(o.record !== false); return { blockNumber: n, transactions: [], ok: false }; }, () => ({ emitted: [], nextBeforeBlock: null, resumeInBlock: null }), 10, 100, 1000);
    assert.equal((await scan({ startBlock: 30, maxBlocks: 20 })).scannedBlocks, 20, 'an unread block does not stop the indexer');
    assert.deepEqual(asked, Array(20).fill(true));
});

test('the API reference, README and llms.txt give the limit and the codes, and name no setting for it', async () => {
    const { API_SECTIONS } = await import('../lib/api-reference.js');
    const flat = JSON.stringify(API_SECTIONS);
    for (const [name, src] of [['api-reference', flat], ['README.md', readRepo('README.md', import.meta.url)], ['llms.txt', readRepo('public/llms.txt', import.meta.url)]]) {
        for (const key of ['INVALID_HASH', 'BLOCK_UNREAD', 'BLOCK_NO_ANSWER']) assert.ok(src.includes(key), `${name}: no ${key}`);
        assert.equal((src.replace(/\s+/g, ' ').match(/60 a minute per IP/g) || []).length >= 2, true, `${name}: no allowance`);
        assert.doesNotMatch(src, /TX_OLDER_PER_MIN|TX_HASH_LOOKUP_PER_MIN/, name);
    }
});
