// No /api response may leave without a Cache-Control header.
//
// Measured on production 2026-12-22: GET /api/staking-rewards/:address sent no Cache-Control, so the CDN kept it
// under its own default (HIT, age 574 to 596 s) and a paid reward stayed listed as unpaid. A route that says nothing
// is now no-store by default, in the response middleware of server.js; caching is something a handler asks for.
//
// The middleware here is the real one: server.js from `const app = express()` to the first thing after it, run over
// a local express app. Only the handlers behind it are probes.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import { Readable } from 'node:stream';
import express from 'express';
import cors from 'cors';
import { readRepo, bodyOf, stripComments } from './helpers/source.js';
import { CACHE_TIERS, renderCacheTiers } from '../lib/api-reference.js';

const SERVER = readRepo('server.js', import.meta.url);
const SHORT = 'public, max-age=5, s-maxage=10, stale-while-revalidate=30';
const LIB = new URL('../lib/', import.meta.url);

// The real stack: every app.use of server.js up to the form parser, in its real order.
function realApp() {
    const from = SERVER.indexOf('const app = express();');
    const to = SERVER.indexOf('const formBody = express.urlencoded');
    assert.ok(from !== -1 && to > from, 'the app setup block of server.js moved: point this test at it again');
    const make = new Function('express', 'cors', 'process', 'readPositiveInteger', `${SERVER.slice(from, to)}\nreturn app;`);
    return make(express, cors, { env: {} }, (v, d) => (Number.parseInt(v, 10) > 0 ? Number.parseInt(v, 10) : d));
}
const listen = (app) => new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
// http.request and not fetch: fetch adds Cache-Control: no-cache to a conditional request, which rules out a 304.
function ask(server, path, { method = 'GET', headers = {}, body } = {}) {
    return new Promise((ok, fail) => {
        const req = http.request({ host: '127.0.0.1', port: server.address().port, path, method, headers, agent: false }, (res) => {
            let text = '';
            res.on('data', (c) => { text += c; });
            res.on('end', () => ok({ status: res.statusCode, cache: res.headers['cache-control'], headers: res.headers, text }));
        });
        req.on('error', fail);
        req.end(body);
    });
}

describe('the response middleware: an /api answer without Cache-Control is no-store', () => {
    let server;
    before(async () => {
        const app = realApp();
        app.get('/api/t/json', (req, res) => res.json({ a: 1 }));
        app.get('/api/t/send', (req, res) => res.send('text'));
        app.get('/api/t/end', (req, res) => { res.end('raw'); });
        app.get('/api/t/stream', (req, res) => { res.write('one'); res.write('two'); res.end(); });
        app.get('/api/t/pipe', (req, res) => { Readable.from(['one', 'two']).pipe(res); });
        app.get('/api/t/flush', (req, res) => { res.flushHeaders(); res.end('x'); });
        app.get('/api/t/head', (req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('x'); });
        app.get('/api/t/head-explicit', (req, res) => { res.writeHead(200, { 'Cache-Control': SHORT }); res.end('x'); });
        app.get('/api/t/missing', (req, res) => res.status(404).json({ error: 'no' }));
        app.get('/api/t/throws', () => { throw new Error('boom'); });
        app.get('/api/t/short', (req, res) => { res.set('Cache-Control', SHORT); res.json({ a: 1 }); });
        app.get('/api/t/private', (req, res) => { res.set('Cache-Control', 'private, no-cache'); res.json({ a: 1 }); });
        app.get('/api/t/short-503', (req, res) => { res.set('Cache-Control', SHORT); res.status(503).json({ a: 1 }); });
        app.get('/api/t/short-big', (req, res) => { res.set('Cache-Control', SHORT); res.json({ a: 'x'.repeat(600 * 1024) }); });
        app.post('/api/t/post', (req, res) => res.json({ ok: true }));
        for (const p of ['/', '/robots.txt', '/apiary', '/validator/api/x']) app.get(p, (req, res) => res.send('page'));
        app.use((err, req, res, next) => { if (res.headersSent) return next(err); res.status(err.status || 500).end('error'); });
        server = await listen(app);
    });
    after(() => server && server.close());

    for (const p of ['json', 'send', 'end', 'stream', 'pipe', 'flush', 'head', 'missing', 'throws']) {
        test(`${p}: no-store`, async () => { assert.equal((await ask(server, `/api/t/${p}`)).cache, 'no-store'); });
    }
    test('HEAD, POST, an unknown /api path and another letter case (routes match any case) too', async () => {
        assert.equal((await ask(server, '/api/t/json', { method: 'HEAD' })).cache, 'no-store');
        assert.equal((await ask(server, '/api/t/post', { method: 'POST' })).cache, 'no-store');
        assert.equal((await ask(server, '/api/nothing-here')).cache, 'no-store');
        const upper = await ask(server, '/API/t/json?x=1');
        assert.equal(upper.status, 200);
        assert.equal(upper.cache, 'no-store');
    });
    test('a request refused before the routes (foreign origin, broken JSON body) too', async () => {
        const origin = await ask(server, '/api/t/json', { headers: { Origin: 'https://elsewhere.example' } });
        assert.equal(origin.status, 500);
        assert.equal(origin.cache, 'no-store');
        const bad = await ask(server, '/api/t/post', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
        assert.equal(bad.status, 400);
        assert.equal(bad.cache, 'no-store');
    });
    test('a 304 of a route without a header is no-store, so a copy kept from before is dropped', async () => {
        const first = await ask(server, '/api/t/json');
        const again = await ask(server, '/api/t/json', { headers: { 'If-None-Match': first.headers.etag } });
        assert.equal(again.status, 304);
        assert.equal(again.cache, 'no-store');
    });
    test('an explicit header is kept as sent: on 200, on 304, through writeHead, and when it is not public', async () => {
        const first = await ask(server, '/api/t/short');
        assert.equal(first.cache, SHORT);
        const again = await ask(server, '/api/t/short', { headers: { 'If-None-Match': first.headers.etag } });
        assert.equal(again.status, 304);
        assert.equal(again.cache, SHORT);
        assert.equal((await ask(server, '/api/t/head-explicit')).cache, SHORT);
        assert.equal((await ask(server, '/api/t/private')).cache, 'private, no-cache');
    });
    test('the two older rules stand: public on a 503 and on an oversized body become no-store', async () => {
        assert.equal((await ask(server, '/api/t/short-503')).cache, 'no-store');
        const big = await ask(server, '/api/t/short-big');
        assert.equal(big.cache, 'no-store');
        assert.ok(big.headers['x-response-size-warning']);
    });
    test('routes outside /api are left alone', async () => {
        for (const p of ['/', '/robots.txt', '/apiary', '/validator/api/x']) {
            const r = await ask(server, p);
            assert.equal(r.status, 200, p);
            assert.equal(r.cache, undefined, p);
        }
    });
});

// ── the guard: every registered route ──

// Every app.<verb>(path, ...) of a source file; a path given by a constant is looked up in the same file. A
// registration this cannot read throws, so a new style of registering a route cannot slip past the guard.
function routesOf(name, source) {
    const code = stripComments(source);
    const out = [];
    for (const m of code.matchAll(/\bapp\.(get|post|put|patch|delete|all|route|options|head)\(\s*([^,)]+)/g)) {
        const arg = m[2].trim();
        const lit = arg.match(/^(['"`])([^'"`$]+)\1$/);
        const constant = lit ? null : code.match(new RegExp(`const ${arg.replace(/[^\w]/g, '')} = '([^']+)'`));
        assert.ok(m[1] !== 'route' && (lit || constant), `${name}: cannot read the route in ${m[0]}; teach routesOf about it`);
        out.push({ name, verb: m[1], path: lit ? lit[2] : constant[1] });
    }
    assert.ok(!/express\.Router\(|\bRouter\(\)/.test(code), `${name} uses a Router: teach routesOf about it`);
    return out;
}
const libFiles = fs.readdirSync(LIB).filter(f => f.endsWith('.js'));
const allRegistered = () => [
    ...routesOf('server.js', SERVER),
    ...libFiles.flatMap(f => routesOf(`lib/${f}`, fs.readFileSync(new URL(f, LIB), 'utf8')))
];
// Each route answers 200 with nothing said about caching; returns the ones that reach the client that way.
async function silentRoutes(app, routes) {
    for (const r of routes) app[r.verb](r.path, (req, res) => res.json({ route: r.path }));
    const server = await listen(app);
    try {
        const silent = [];
        for (const r of routes) {
            const a = await ask(server, r.path.replace(/:\w+/g, '1'), { method: r.verb === 'all' ? 'GET' : r.verb.toUpperCase() });
            assert.equal(a.status, 200, `${r.verb} ${r.path}`);
            if (!a.cache) silent.push(`${r.verb} ${r.path} (${r.name})`);
        }
        return silent;
    } finally { server.close(); }
}

describe('guard: no /api route can answer 200 without a Cache-Control', () => {
    test('the route list is read from server.js and from the lib modules', () => {
        const paths = allRegistered().map(r => r.path);
        assert.ok(paths.filter(p => p.startsWith('/api/')).length > 70, `only ${paths.length} routes read`);
        for (const p of ['/api/staking-rewards/:address', '/api/validator/:address', '/api/diag/schema', '/api/validator/:address/unpaid-payouts',
            '/api/validator/statuses', '/api/telemetry/node', '/api/treasury/spends', '/api/account/:address/locks', '/api/validator-alerts/status',
            '/api/council/motion/:id', '/api/proxied-stashes/:address']) assert.ok(paths.includes(p), `${p} was not read`);
    });
    test('every registered /api route gets a header when its handler sets none', async () => {
        assert.deepEqual(await silentRoutes(realApp(), allRegistered().filter(r => /^\/api\//i.test(r.path))), []);
    });
    test('the guard bites: without the middleware it names every route', async () => {
        const routes = allRegistered().filter(r => /^\/api\//i.test(r.path));
        assert.equal((await silentRoutes(express(), routes)).length, routes.length);
    });
    test('the middleware is the first thing on the one app, and nothing takes the header off again', () => {
        const code = stripComments(SERVER);
        assert.equal(code.match(/= express\(\)/g).length, 1);
        const wrap = code.indexOf('res.writeHead = function');
        assert.ok(wrap !== -1);
        assert.equal((code.slice(0, wrap).match(/\bapp\.(use|get|post|put|patch|delete|all|route)\(/g) || []).length, 1,
            'something is registered before the response middleware, so its answers skip the default');
        for (const [name, src] of [['server.js', SERVER], ...libFiles.map(f => [f, fs.readFileSync(new URL(f, LIB), 'utf8')])]) {
            assert.ok(!/removeHeader\(\s*['"]cache-control/i.test(stripComments(src)), `${name} removes Cache-Control`);
        }
    });
});

// ── the explicit tiers: the real handlers over a fake chain ──

function routeSource(p) {
    const start = SERVER.indexOf(`\napp.get('${p}'`) + 1;   // at a line start: a comment shows one of these too
    assert.ok(start > 0, `route ${p} not found`);
    let i = SERVER.indexOf('=> {', start) + 3, depth = 0;
    for (; i < SERVER.length; i++) {
        if (SERVER[i] === '{') depth++;
        else if (SERVER[i] === '}' && --depth === 0) break;
    }
    return SERVER.slice(start, SERVER.indexOf(';', i) + 1);
}
const fakeRes = () => { const r = { headers: {}, statusCode: 200, set(k, v) { r.headers[k.toLowerCase()] = v; return r; }, status(c) { r.statusCode = c; return r; }, json(b) { r.body = b; return r; } }; return r; };
async function callRoute(p, params, over = {}) {
    let handler;
    const ctx = {
        app: { get: (_, fn) => { handler = fn; } }, console: { warn() {}, error() {}, log() {} }, requireRpc: () => true,
        serverError: (res) => { res.status(500).json({ error: 'x' }); }, ...over
    };
    vm.createContext(ctx);
    vm.runInContext(`${bodyOf(SERVER, 'cacheShort')}\n${routeSource(p)}`, ctx);
    const res = fakeRes();
    await handler({ params, query: {}, path: p }, res);
    return res;
}
const none = { isSome: false };
const block = { block: { header: { hash: { toHex: () => '0xaa' } }, extrinsics: [] }, toHuman: () => ({ block: {} }) };
const HASH = '0x' + 'ab'.repeat(32);

describe('explicit tiers: Short on success only', () => {
    test('/api/validator/:address', async () => {
        const deps = {
            gateAddressParams: () => ({ address: 'A' }), getIdentity: async () => 'V', globalApi: { query: { staking: { bonded: async () => none } } },
            db: { getValidatorHistory: () => [{ era: 1 }], getValidatorTriggers: () => [], getPayoutHealth: () => null }, VALIDATOR_HISTORY_ERAS: 1,
            computeValidatorScorecard: () => null, nominatorApyInputs: () => ({}), nominatorApySummaries: () => [], withPerEraNominatorApy: (h) => h, payoutsForAddress: () => null
        };
        const ok = await callRoute('/api/validator/:address', { address: 'A' }, deps);
        assert.equal(ok.statusCode, 200);
        assert.equal(ok.headers['cache-control'], SHORT);
        const failed = await callRoute('/api/validator/:address', { address: 'A' }, { ...deps, getIdentity: async () => { throw new Error('rpc'); } });
        assert.equal(failed.statusCode, 500);
        assert.equal(failed.headers['cache-control'], undefined, 'the tier was set before the work');
    });
    test('/api/block/:id: a found block; a block not there yet is not cached', async () => {
        const deps = { getBlockHashCached: async () => '0xaa', getBlockCached: async () => block, getBlockTimestamp: () => 1 };
        assert.equal((await callRoute('/api/block/:id', { id: '5' }, deps)).headers['cache-control'], SHORT);
        const missing = await callRoute('/api/block/:id', { id: '5' }, { ...deps, getBlockCached: async () => null });
        assert.equal(missing.statusCode, 404);
        assert.equal(missing.headers['cache-control'], undefined);
    });
    test('/api/extrinsic/:block/:txHash: a found extrinsic; not found and pruned state are not cached', async () => {
        const hit = { extIndex: 0, signedBlock: block, blockHash: '0xaa', blockNumber: 5,
            targetExt: { method: { section: 's', method: 'm' }, isSigned: false, toHuman: () => ({}) } };
        const deps = {
            normalizeExtrinsicHash: (h) => h, findExtrinsicInBlock: async () => hit, getEventsAtBlock: async () => [], getBlockTimestamp: () => 1,
            getExtrinsicStatus: () => 'Success', getExtrinsicAmountSummary: () => ({ to: null, amount: 0 }), callToTree: () => null, eventToTree: () => null, assetMetaFor: async () => null
        };
        const at = { block: '5', txHash: HASH };
        const ok = await callRoute('/api/extrinsic/:block/:txHash', at, deps);
        assert.equal(ok.statusCode, 200, JSON.stringify(ok.body));
        assert.equal(ok.headers['cache-control'], SHORT);
        for (const [code, over] of [[404, { findExtrinsicInBlock: async () => null }], [503, { getEventsAtBlock: async () => null }]]) {
            const r = await callRoute('/api/extrinsic/:block/:txHash', at, { ...deps, ...over });
            assert.equal(r.statusCode, code);
            assert.equal(r.headers['cache-control'], undefined);
        }
    });
});

describe('the documented tiers say the same', () => {
    const tierOf = (r) => CACHE_TIERS.find(t => t.routes.includes(r))?.name;
    test('/developers table', () => {
        for (const r of ['/api/validator/:address', '/api/block/:id', '/api/extrinsic/:block/:txHash']) assert.equal(tierOf(r), 'Short', r);
        for (const r of ['/api/staking-rewards/:address', '/api/search/:query', '/api/extrinsic-by-hash/:txHash', '/api/transactions/older']) assert.equal(tierOf(r), 'No shared cache', r);
        assert.equal(CACHE_TIERS.find(t => t.name === 'No shared cache').header, 'no-store');
        assert.ok(!/no header at all/.test(renderCacheTiers()));
    });
    test('README and llms.txt no longer describe routes that send no header', () => {
        for (const f of ['README.md', 'public/llms.txt']) assert.ok(!/sends? no `?Cache-Control`? (header )?at all|sends? no header/i.test(readRepo(f, import.meta.url)), f);
    });
});
