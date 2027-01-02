// GET /api/extrinsic-by-hash/:txHash tells what it could not read (server.js). The handler and findExtrinsicInBlock are the
// real ones, over a chain the test makes, served by a real express app; then the memory of open transactions and the search
// page on top of the real answers.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createOpenResults } from '../lib/open-result.js';
import { scanState, checkedText } from '../lib/search-page.js';
import { RPC_NOT_READY, API_SECTIONS } from '../lib/api-reference.js';
import { readRepo, bodyOf } from './helpers/source.js';
import { ApiPromise } from '@polkadot/api';
import { mockProvider } from './helpers/mock-provider.js';
import { loadFixture } from './helpers/extrinsic-builders.js';

const SERVER = readRepo('server.js', import.meta.url);
const HASH = '0x' + 'ab'.repeat(32), OTHER = '0x' + 'cd'.repeat(32), HEAD = 1030;
const slice = (p) => { const s = SERVER.indexOf(`app.get('${p}'`); assert.ok(s !== -1, p); return SERVER.slice(s, SERVER.indexOf('\n});', s) + 4); };
const lift = (name) => (SERVER.includes(`async function ${name}(`) ? 'async ' : '') + bodyOf(SERVER, name);

// at: the block that holds the transaction. unread: (n) => how a block fails: 'hash', 'block' or 'empty', or nothing.
async function serve(t, { at = null, unread = () => null } = {}) {
    const app = express(), reads = [], logs = [];
    const names = {
        app, chainScans: { lookup: () => () => {} }, txLookup: { hints: () => [], covered: () => null }, requireRpc: () => true, RPC_NOT_READY, console: { error: (...a) => logs.push(a.join(' ')) },
        serverError: (res, e) => res.status(500).json({ error: String(e && e.message) }),
        globalApi: { rpc: { chain: { getHeader: async () => ({ number: { toNumber: () => HEAD } }) } } },
        getBlockHashCached: async (n) => { reads.push(n); if (unread(n) === 'hash') throw new Error('no answer'); return n; },
        getBlockCached: async (n) => { if (unread(n) === 'block') throw new Error('no answer'); return unread(n) === 'empty' ? null : { block: { header: { number: { toNumber: () => n } }, extrinsics: [{ hash: { toHex: () => OTHER } }, ...(n === at ? [{ hash: { toHex: () => HASH } }] : [])] } }; }
    };
    new Function(...Object.keys(names), [bodyOf(SERVER, 'normalizeExtrinsicHash'), lift('findExtrinsicInBlock'), slice('/api/extrinsic/:block/:txHash'), slice('/api/extrinsic-by-hash/:txHash')].join('\n'))(...Object.values(names));
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
    const get = async (p) => { const r = await fetch(`http://127.0.0.1:${server.address().port}${p}`); return { status: r.status, body: await r.json(), retry: r.headers.get('retry-after'), cache: r.headers.get('cache-control') }; };
    return { get, reads, logs, find: (recent = 200) => get(`/api/extrinsic-by-hash/${HASH}?recent=${recent}`) };
}

// A node that answers nothing for a block, through the real api, so the hash of zeros and the empty block are the ones it
// makes of that; the two caches of server.js on top are the real ones. lost: (n) => 'hash' (above its head), 'body' (no
// longer kept) or 'other' (another block comes back), or nothing. have: what it holds can change.
let api;
before(async () => {
    const { metadata, genesisHash } = loadFixture('metadata-mainnet-394.json');
    api = await ApiPromise.create({ provider: mockProvider({ metadataHex: metadata, specVersion: 394, extra: { chain_getBlockHash: ([n] = []) => (Number(n) ? null : genesisHash), chain_getBlock: () => null } }).provider, noInitWarn: true });
});
after(() => api.disconnect());
async function serveNode(t, { at = null, lost = () => null, head = HEAD } = {}) {
    const app = express(), c = { lost, blocks: 0, kept: new Map() }, number = (n) => ({ toNumber: () => n });
    const block = (n) => ({ block: { header: { number: number(n) }, extrinsics: [{ hash: { toHex: () => OTHER } }, ...(n === at ? [{ hash: { toHex: () => HASH }, method: {}, toHuman: () => ({}) }] : [])] } });
    const chain = { getHeader: async () => ({ number: number(head) }),
        getBlockHash: async (n) => (c.lost(n) === 'hash' ? api.rpc.chain.getBlockHash(n) : api.registry.createType('BlockHash', '0x' + (n + 1).toString(16).padStart(64, '0'))),
        getBlock: async (hash) => { c.blocks++; const n = Number(hash.toString()) - 1, how = n < 0 || n > head ? 'body' : c.lost(n); return how === 'body' ? api.rpc.chain.getBlock(hash) : how === 'bare' ? api.registry.createType('SignedBlock', { block: { header: { number: n } } }) : block(how === 'other' ? n - 1 : n); } };
    const names = { app, chainScans: { lookup: () => () => {} }, txLookup: { hints: () => [], covered: () => null }, requireRpc: () => true, isRpcReady: () => true, RPC_NOT_READY, console: { error() {} }, serverError: (res, e) => res.status(500).json({ error: String(e && e.message) }), globalApi: { rpc: { chain } },
        blockHashCache: new Map(), blockCache: c.kept, getEventsAtBlock: async () => null };
    new Function(...Object.keys(names), [bodyOf(SERVER, 'normalizeExtrinsicHash'), lift('getBlockHashCached'), lift('getBlockCached'), lift('findExtrinsicInBlock'), slice('/api/extrinsic/:block/:txHash'), slice('/api/extrinsic-by-hash/:txHash')].join('\n'))(...Object.values(names));
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
    const get = async (p) => { const r = await fetch(`http://127.0.0.1:${server.address().port}${p}`); return { status: r.status, body: await r.json() }; };
    return { c, get, find: (recent = 200) => get(`/api/extrinsic-by-hash/${HASH}?recent=${recent}`) };
}
const only = (how, ...blocks) => (n) => (blocks.includes(n) ? how : null);

describe('the answer', () => {
    test('a miss: every block was read', async (t) => {
        const w = await serve(t); assert.deepEqual((await w.find()).body, { found: false, txHash: HASH, scanned: 200, unread: 0, fromBlock: HEAD, toBlock: 831 });
    });
    for (const how of ['hash', 'block', 'empty']) test(`one block could not be read (${how}): toBlock stops above it, the rest is still looked at, and nothing is read twice`, async (t) => {
        const w = await serve(t, { unread: only(how, 1000) }), r = await w.find();
        assert.deepEqual(r.body, { found: false, txHash: HASH, scanned: 199, unread: 1, fromBlock: HEAD, toBlock: 1001 });
        assert.deepEqual([w.reads.length, new Set(w.reads).size, Math.min(...w.reads), w.logs.length], [200, 200, 831, 0]);
    });
    test('two of them in one batch: the higher one counts for toBlock; the lowest block of the window', async (t) => {
        assert.deepEqual([(await (await serve(t, { unread: only('hash', 1026, 1028) })).find()).body].map(b => [b.scanned, b.unread, b.toBlock]), [[198, 2, 1029]]);
        assert.deepEqual([(await (await serve(t, { unread: only('hash', 831) })).find()).body].map(b => [b.scanned, b.unread, b.toBlock]), [[199, 1, 832]]);
    });
    test('the newest block itself: no toBlock', async (t) => {
        const { body } = await (await serve(t, { unread: only('block', HEAD) })).find(); assert.deepEqual([body.found, body.scanned, body.unread, body.toBlock], [false, 199, 1, null]);
    });
    test('a hit is a hit, also below a block that could not be read, and its answer has the same fields as before', async (t) => {
        assert.deepEqual((await (await serve(t, { at: 1012 })).find()).body, { found: true, block: 1012, txHash: HASH, scanned: 24 });
        assert.deepEqual((await (await serve(t, { at: 1012, unread: only('hash', 1020, 1013) })).find()).body, { found: true, block: 1012, txHash: HASH, scanned: 22 });
    });
    test('no block could be read: 503 as for a node that does not answer, never "not found"; no hash in the log', async (t) => {
        for (const how of ['hash', 'block', 'empty']) {
            const w = await serve(t, { unread: () => how }), r = await w.find(8);
            assert.deepEqual([r.status, r.body, r.retry, r.cache], [503, { error: RPC_NOT_READY.error, code: RPC_NOT_READY.code }, '5', 'no-store']);
            assert.ok(!w.logs.join('\n').includes(HASH)); assert.equal(w.reads.length, 8, 'no retry');
        }
    });
    test('the page of a transaction answers as before for a block that could not be read', async (t) => {
        const r = await (await serve(t, { unread: () => 'hash' })).get(`/api/extrinsic/1000/${HASH}`);
        assert.deepEqual([r.status, r.body.searchedBlocks], [404, ['1000', '999', '1001', '998', '1002']]);
    });
    test('the API page names the field', () => {
        const route = API_SECTIONS.flatMap(s => s.routes || []).find(r => r.path === '/api/extrinsic-by-hash/:txHash');
        assert.match(route.summary, /\bunread\b/); assert.match(route.summary, /\btoBlock\b/); assert.match(route.summary, /503/);
    });
});

describe('a node that does not have the block', () => {
    const LOST = ['hash', 'body', 'other', 'bare'];
    test('what the api makes of no answer: a hash of zeros and an empty block, not nothing', async () => {
        const hash = await api.rpc.chain.getBlockHash(5), empty = await api.rpc.chain.getBlock('0x' + '12'.repeat(32));
        assert.deepEqual([hash.toHex(), !!empty, empty.block.extrinsics.length, empty.block.header.number.toNumber()], ['0x' + '00'.repeat(32), true, 0, 0]);
    });
    for (const how of LOST) test(`${how}: not read, so toBlock stops above it and it is counted`, async (t) => {
        const w = await serveNode(t, { lost: only(how, 1000) }); assert.deepEqual((await w.find()).body, { found: false, txHash: HASH, scanned: 199, unread: 1, fromBlock: HEAD, toBlock: 1001 });
        assert.equal(w.c.blocks, how === 'hash' ? 199 : 200, 'a hash of zeros is not asked for');
        assert.deepEqual((await (await serveNode(t, { lost: only(how, HEAD) })).find()).body, { found: false, txHash: HASH, scanned: 199, unread: 1, fromBlock: HEAD, toBlock: null }, 'the head itself');
        assert.equal((await (await serveNode(t, { lost: () => how })).find(8)).status, 503, 'none of them');
        assert.equal((await (await serveNode(t, { at: 995, lost: only(how, 1000) })).find()).body.block, 995, 'a hit below it is a hit');
    });
    test('a node that keeps every block: a miss down to the first block of the chain, which holds no transaction', async (t) => {
        assert.deepEqual((await (await serveNode(t)).find()).body, { found: false, txHash: HASH, scanned: 200, unread: 0, fromBlock: HEAD, toBlock: 831 });
        assert.deepEqual((await (await serveNode(t, { head: 30, lost: only('bare', 0) })).find()).body, { found: false, txHash: HASH, scanned: 31, unread: 0, fromBlock: 30, toBlock: 0 });
    });
    test('an empty answer is not kept: once the node has the block it is read', async (t) => {
        const w = await serveNode(t, { at: 1000, lost: only('body', 1000) }); assert.equal((await w.find()).body.unread, 1);
        const asked = w.c.blocks; w.c.lost = () => null; assert.deepEqual([(await w.find()).body.block, w.c.blocks], [1000, asked + 1], 'only that one was asked for again');
    });
    test('the page of a transaction answers as before: by number, above the head, for a block no longer kept, and by block hash', async (t) => {
        const page = async (w, block) => { const r = await w.get(`/api/extrinsic/${block}/${HASH}`); return [r.status, r.body.searchedBlocks]; }, hash = (n) => '0x' + (n + 1).toString(16).padStart(64, '0');
        const w = await serveNode(t, { at: 1000, lost: (n) => (n > HEAD ? 'hash' : n < 900 ? 'body' : null) });
        assert.deepEqual(await page(w, 5000), [404, ['5000', '4999', '5001', '4998', '5002']], 'above the head');
        assert.deepEqual(await page(w, 800), [404, ['800', '799', '801', '798', '802']], 'no longer kept');
        for (const n of [700, 950, 5000]) assert.deepEqual(await page(w, hash(n)), [404, [hash(n)]], 'by hash, not there: ' + n);
        assert.deepEqual(await page(w, '0x' + '00'.repeat(32)), [404, ['0x' + '00'.repeat(32)]]);
        // Found (the events of the fake block are not there, so the answer stops at 503): by number, one block off, and by block hash.
        for (const block of [1000, 999, 1002, hash(1000)]) assert.equal((await page(w, block))[0], 503, String(block));
    });
});

// A transfer signed at block 1,000 with number 7: it can be in blocks 992 to 1,023 only. Those are final, and 7 is not used.
const num = (n) => ({ toString: () => String(n) });
const signed = { isSigned: true, nonce: num(7), hash: HASH, era: { isMortalEra: true, asMortalEra: { period: num(32), phase: num(0), birth: () => num(992), death: () => num(1024) } } };
describe('an open transfer, over the real answer', () => {
    async function ask(t, chain, from = serve) {
        const w = await from(t, chain), what = { action: 'Transfer', amount: '25', to: 'X' };
        const open = createOpenResults({ height: () => 1000, read: async () => ({ height: 1028, nonce: 7 }), lookup: async () => { const r = await w.get(`/api/extrinsic-by-hash/${HASH}`); if (r.status !== 200) throw new Error('HTTP ' + r.status); return r.body; } });
        await open.attempt({ group: 'send', address: 'A', what }).wrap({}).beforeBroadcast(signed);
        const [r] = await open.state('A', 'send', what); return [r.state, r.press, open.text(r.entry, r)];
    }
    test('every possible block was read: it did not go through', async (t) => {
        for (const unread of [() => null, only('hash', 991), only('block', 900)]) { const [state, press, text] = await ask(t, { unread }); assert.deepEqual([state, press], ['gone', null]); assert.match(text, /did not go through and can no longer go through\. No fee was charged/); }
    });
    test('one of them, or one above, could not be read: over, look at your account; never "did not go through"', async (t) => {
        for (const n of [992, 1010, 1023, 1029, HEAD]) { const [state, press, text] = await ask(t, { unread: only('hash', n) }); assert.deepEqual([state, press], ['used', 'ask'], String(n)); assert.match(text, /Check your account before you send again/); assert.doesNotMatch(text, /did not go through/); }
    });
    test('a block the node does not have: never "did not go through", through the real api and the real caches', async (t) => {
        assert.deepEqual((await ask(t, {}, serveNode)).slice(0, 2), ['gone', null], 'every block read: it did not go through');
        for (const how of ['hash', 'body', 'other', 'bare']) for (const n of [992, 1010, HEAD]) {
            const [state, press, text] = await ask(t, { lost: only(how, n) }, serveNode);
            assert.deepEqual([state, press], ['used', 'ask'], `${how} ${n}`); assert.doesNotMatch(text, /did not go through/);
        }
    });
    test('no answer at all: the same; found below an unread block: in that block', async (t) => {
        const [state, , text] = await ask(t, { unread: () => 'hash' }); assert.equal(state, 'used'); assert.match(text, /got no answer/);
        const hit = await ask(t, { at: 1004, unread: only('hash', 1010) }); assert.equal(hit[0], 'landed'); assert.match(hit[2], /is in block 1,004/);
    });
});

describe('the words of the search page', () => {
    test('from the real answer: how many blocks were read', async (t) => {
        const say = async (unread) => { const r = await (await serve(t, { unread })).find(), s = scanState(r.status, r.body); return [s.is, checkedText(0, s.scanned, s.unread)]; };
        assert.deepEqual(await say(() => null), ['none', 'Checked: block hashes, the transfers loaded here and the newest 200 blocks. An older transaction opens from its block or from the sender\'s account page.']);
        assert.deepEqual(await say(only('hash', 1000)), ['none', 'Checked: block hashes, the transfers loaded here and 199 of the newest 200 blocks. 1 block could not be read, so the transaction can be in it. Try again in a minute. An older transaction opens from its block or from the sender\'s account page.']);
        assert.match((await say(only('hash', 1000, 1001)))[1], /198 of the newest 200 blocks\. 2 blocks could not be read, so the transaction can be in one of them\. Try again in a minute\./);
        assert.equal((await say(() => 'hash'))[0], 'failed');
    });
    test('with the table of all transactions: no such transaction only when it is complete and every block was read', () => {
        const say = (indexed, unread = 0) => { const s = scanState(200, { found: false, scanned: 200 - unread, unread, indexed }); return checkedText(0, s.scanned, s.unread, s.indexed); };
        assert.equal(say({ from: 1, to: 13803248, complete: true }), 'No transaction with this hash from block 1 to 13,803,248. Check that you copied the right hash. A transaction sent in the last minute may not be in a block yet. Check the account before you send again.');
        const filling = say({ from: 9000000, to: 13803248, complete: false });
        assert.equal(filling, 'Checked: block hashes, the transfers loaded here and the newest 200 blocks. The explorer is still adding older transactions to the search. Try again later, or open it from its block or from the sender\'s account page.');
        assert.equal(say({ from: 1, to: 13803248, complete: false }), 'Checked: block hashes, the transfers loaded here and the newest 200 blocks. Some older blocks are missing in the search, so the transaction can be in one of them. Open it from its block or from the sender\'s account page.');
        const part = say({ from: 1, to: 13803248, complete: true }, 2);
        assert.match(part, /198 of the newest 200 blocks\. 2 blocks could not be read, so the transaction can be in one of them\. Try again in a minute\.$/);
        assert.doesNotMatch(part, /No transaction/);
        for (const odd of [undefined, null, {}, { from: 1, complete: true }, { from: '1', to: 'x', complete: true }]) assert.match(say(odd), /An older transaction opens from its block/);
    });
});
