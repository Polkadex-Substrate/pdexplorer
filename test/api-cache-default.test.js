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
import { CACHE_TIERS, renderCacheTiers, cacheNoteText } from '../lib/api-reference.js';
import { isFreshRequest } from '../lib/gov-refresh.js';
import { registerProxiedStashesRoute } from '../lib/proxied-stashes.js';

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
            getExtrinsicStatus: () => 'Success', getExtrinsicAmountSummary: () => ({ to: null, amount: 0 }), callToTree: () => null, eventToTree: () => null, assetMetaFor: async () => null,
            db: {}, answerExtras: () => ({})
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
        // "Not final yet" is over within seconds: no cache may keep it.
        const caching = async (extras) => (await callRoute('/api/extrinsic/:block/:txHash', at, { ...deps, answerExtras: () => extras })).headers['cache-control'];
        assert.equal(await caching({ finalized: false }), 'no-store');
        assert.equal(await caching({ finalized: true }), SHORT);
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

// ── the table against the handlers: every registered /api route ──
//
// What a handler asks for is read from its source (registration and the helpers that answer for it): cacheShort,
// cacheMedium, cacheLong, a Cache-Control it sets itself, and a no-store on an answer that is not an error. That set
// must be exactly what CACHE_TIERS says for the route: its tier, plus what the tier's notes name. A route in no tier
// is documented as no-store. A route or a call that cannot be read fails, unless named in NOT_JUDGED with a reason.

const NOT_JUDGED = {};   // 'get /api/x': 'why the source cannot say'
const headerOf = (name) => bodyOf(SERVER, name).match(/res\.set\('Cache-Control', '([^']+)'\)/)[1];
const SETTERS = { cacheShort: headerOf('cacheShort'), cacheMedium: headerOf('cacheMedium'), cacheLong: headerOf('cacheLong') };
const sourceOf = (f) => stripComments(f === 'server.js' ? SERVER : fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));

// Helpers that answer for a route: their source is read with the handler.
const ANSWERS = ['sendWalletTitles', 'runConsoleRuntimeApi', 'handle'];
// Helpers that get `res` to refuse a request or to report a failure. None may send a public header (checked below).
const REFUSALS = ['serverError', 'requireRpc', 'ready', 'devApiGate', 'diagGate', 'gate', 'gateAddressParams', 'gateAccountAddress', 'authRateGate'];
// noStore and refuse send no-store; the scan limits refuse with no-store; the last four answer the alert pages, which are
// never cached. The files behind them are checked below for anything public.
const OTHER_RES_CALLS = ['noStore', 'refuse', 'chainScans.older', 'chainScans.lookup', 'html', 'invalidConfirm', 'expiredConfirm', 'invalidUnsub'];

// From a line to the end of the statement that starts there: the same line, or the first `...);` at the same indent.
function statementAt(code, from) {
    const lineEnd = code.indexOf('\n', from);
    const first = code.slice(from, lineEnd);
    const count = (c) => first.split(c).length - 1;
    if (/\);\s*(\/\/.*)?$/.test(first) && count('(') === count(')')) return first;
    const indent = first.match(/^[ \t]*/)[0];
    const close = new RegExp(`\\n${indent}\\}[^\\n]*\\);`, 'g');
    close.lastIndex = lineEnd;
    const m = close.exec(code);
    assert.ok(m, `no end found for ${first.trim()}`);
    return code.slice(from, m.index + m[0].length);
}

function handlerSources() {
    const out = [];
    for (const f of ['server.js', ...libFiles.map(n => `lib/${n}`)]) {
        const code = sourceOf(f);
        const registered = routesOf(f, code);
        const lines = [...code.matchAll(/^[ \t]*app\.(?:get|post|put|patch|delete|all|options|head)\(/gm)];
        assert.equal(lines.length, registered.length, `${f}: a route is not registered at the start of a line`);
        registered.forEach((r, i) => {
            if (!/^\/api\//i.test(r.path)) return;
            let text = statementAt(code, lines[i].index);
            for (const helper of ANSWERS) {
                if (!new RegExp(`\\b${helper}\\(`).test(text)) continue;
                if (helper === 'handle') {
                    const at = code.indexOf('const handle = ');
                    assert.ok(at !== -1, `${f}: handle not found`);
                    text += code.slice(at, code.indexOf('\n    };', at));
                } else text += bodyOf(code, helper);
            }
            out.push({ ...r, key: `${r.verb} ${r.path}`, text });
        });
    }
    return out;
}

const ERROR_ANSWER = /status\(\s*[45]\d\d|status\(a\.status|serverError\(/;
// The set of Cache-Control values a handler asks for on an answer that is not an error.
function asksOf({ key, text }) {
    const asks = new Set();
    for (const m of text.matchAll(/(?<![\w.])([A-Za-z_]\w*(?:\.\w+)?)\((?=res\b|req, res\b)/g)) {
        const name = m[1].replace(/^(deps|d)\./, '');
        if (['async', 'if', 'function', 'handle'].includes(name)) continue;
        assert.ok(SETTERS[name] || [...ANSWERS, ...REFUSALS, ...OTHER_RES_CALLS].includes(name), `${key}: cannot tell what ${name}(res) sends`);
    }
    assert.ok(!/res\.(setHeader|writeHead|header|append)\(|res\.set\(\s*\{/.test(text), `${key}: sets headers in a way this cannot read`);
    for (const m of text.matchAll(/\b(cacheShort|cacheMedium|cacheLong)\(res\)/g)) asks.add(SETTERS[m[1]]);
    const lines = text.split('\n');
    lines.forEach((line, i) => {
        const near = `${line}\n${lines[i + 1] || ''}`;
        for (const m of line.matchAll(/res\.set\(\s*['"]Cache-Control['"]\s*,\s*([^)]+)\)|\bnoStore\(res\)/g)) {
            let value = 'no-store';
            if (m[1] !== undefined) {
                const arg = m[1].trim();
                const literal = arg.match(/^'([^']*)'$/);
                const constant = literal ? null : libFiles.map(f => fs.readFileSync(new URL(f, LIB), 'utf8').match(new RegExp(`const ${arg.replace(/\W/g, '')} = '([^']+)'`))).find(Boolean);
                assert.ok(literal || constant, `${key}: cannot read the header ${arg}`);
                value = (literal || constant)[1];
            }
            if (value !== 'no-store' || !ERROR_ANSWER.test(near)) asks.add(value);
        }
    });
    return asks;
}

const covers = (entry, route) => {
    const [, verb, path] = entry.match(/^(?:([A-Z]+) )?(\S+)$/);
    const pathHit = path.endsWith('/*') ? route.path.startsWith(path.slice(0, -1)) : route.path === path;
    return pathHit && (!verb || verb.toLowerCase() === route.verb);
};
const tierHeader = (name) => (name === 'no-store' ? 'no-store' : CACHE_TIERS.find(t => t.name === name).header);
// What the table says about one route: { tier, entry, notes, headers }. In a public tier an entry without a method is a GET.
function documented(tiers, route) {
    const hits = tiers.flatMap(t => t.routes
        .filter(e => covers(t.header === 'no-store' || e.includes(' ') ? e : `GET ${e}`, route))
        .map(entry => ({ tier: t, entry })));
    assert.ok(hits.length <= 1, `${route.key} is in the table ${hits.length} times`);
    if (!hits.length) return { notes: [], headers: ['no-store'] };
    const { tier, entry } = hits[0];
    const notes = (tier.notes || []).filter(n => n.routes.includes(entry));
    return { tier, entry, notes, headers: [...new Set([tier.header, ...notes.map(n => tierHeader(n.sends))])] };
}

// Every route whose table entry does not match its handler, as one line each.
function mismatches(tiers) {
    const out = [];
    for (const route of handlerSources()) {
        if (NOT_JUDGED[route.key]) continue;
        const asked = asksOf(route);
        const says = documented(tiers, route);
        const publics = [...asked].filter(v => v !== 'no-store');
        // A route that never asks for caching is no-store (the middleware), whether it says so itself or not.
        const sends = publics.length ? [...asked] : ['no-store'];
        if (sends.sort().join(' | ') !== [...says.headers].sort().join(' | ')) out.push(`${route.key}: sends ${sends.join(' | ')}; documented ${says.headers.join(' | ')}`);
    }
    return out;
}

describe('the cache table says what every handler sends', () => {
    test('every registered /api route has the tier and the notes its handler asks for', () => {
        assert.deepEqual(mismatches(CACHE_TIERS), []);
    });
    test('a route dropped from the table, or put in another tier, is named', () => {
        const without = (route) => CACHE_TIERS.map(t => ({ ...t, routes: t.routes.filter(r => r !== route) }));
        assert.match(mismatches(without('/api/holders')).join('\n'), /^get \/api\/holders: /);
        const moved = without('/api/holders').map(t => (t.name === 'Long' ? { ...t, routes: [...t.routes, '/api/holders'] } : t));
        assert.match(mismatches(moved).join('\n'), /^get \/api\/holders: /);
    });
    test('conditions are named for what they depend on', () => {
        for (const route of handlerSources()) {
            const { notes } = documented(CACHE_TIERS, route);
            if (/isFresh\w*\(|query\.fresh\b/.test(route.text)) {
                assert.ok(notes.some(n => n.sends === 'no-store' && n.when.includes('?fresh=1')), `${route.key}: no ?fresh=1 note`);
            }
            if (/if \(at\) cacheLong/.test(route.text)) assert.ok(notes.some(n => n.sends === 'Long' && n.when.includes('?at=')), `${route.key}: no ?at= note`);
        }
    });
    test('every entry and every note of the table belongs to a registered route', () => {
        const routes = handlerSources();
        for (const t of CACHE_TIERS) {
            for (const e of t.routes) assert.ok(routes.some(r => covers(e, r)), `${t.name}: ${e} matches no route`);
            for (const n of t.notes || []) for (const r of n.routes) assert.ok(t.routes.includes(r), `${t.name}: a note names ${r}, not in the tier`);
        }
    });
    test('operator routes are not on the page, and are never public', () => {
        assert.ok(!renderCacheTiers().includes('/api/diag'));
        const diag = handlerSources().filter(r => r.path.startsWith('/api/diag/'));
        assert.ok(diag.length >= 4);
        for (const r of diag) assert.deepEqual([...asksOf(r)].filter(v => v !== 'no-store'), [], r.key);
    });
    test('the helpers that refuse a request send nothing public', () => {
        for (const name of REFUSALS) {
            if (!SERVER.includes(`function ${name}(`)) continue;
            assert.ok(!/cache(Short|Medium|Long)\(|public,/.test(bodyOf(stripComments(SERVER), name)), name);
        }
        for (const f of ['lib/scan-limits.js', 'lib/validator-alerts-api.js']) assert.ok(!/cache(Short|Medium|Long)\(|public,/.test(sourceOf(f)), f);
    });
    test('a route left out of the judgement is registered and has a reason', () => {
        const keys = handlerSources().map(r => r.key);
        for (const [key, why] of Object.entries(NOT_JUDGED)) assert.ok(keys.includes(key) && why, key);
    });
    test('README.md and llms.txt list the same routes and notes', () => {
        const readme = readRepo('README.md', import.meta.url);
        const llms = readRepo('public/llms.txt', import.meta.url).replace(/\s+/g, ' ');
        const tables = [...readme.matchAll(/^\| Tier \| (?:Used by|Headers) \|.*\n\|.*\n((?:\|.*\n)+)/gm)].map(m => m[1].trim().split('\n'));
        assert.equal(tables.length, 2);
        const publics = CACHE_TIERS.filter(t => t.header !== 'no-store');
        for (const rows of tables) {
            assert.equal(rows.length, publics.length);
            publics.forEach((t, i) => {
                const cell = rows[i].split('|').find(c => c.includes('`/api/'));
                assert.deepEqual([...cell.matchAll(/`([^`]+)`/g)].map(m => m[1]), t.routes, `${t.name} row`);
                assert.ok(rows[i].includes(t.header.replace('public, ', '')), `${t.name} header`);
            });
        }
        for (const n of CACHE_TIERS.flatMap(t => t.notes || [])) {
            assert.equal(readme.split(`- ${cacheNoteText(n)}.`).length - 1, 2, cacheNoteText(n));
            assert.ok(llms.includes(cacheNoteText(n, (x) => x)), cacheNoteText(n));
        }
        for (const t of publics) assert.ok(llms.includes(`${t.header}: ${t.routes.join(', ')}`), `llms.txt ${t.name}`);
    });
});

// ── conditional headers: the real handlers ──

describe('conditional tiers: the real handlers answer as the table says', () => {
    const tier = (name) => tierHeader(name);
    async function run(p, { params = {}, query = {}, helpers = [], ...over } = {}) {
        let handler;
        const ctx = {
            app: { get: (_, fn) => { handler = fn; } }, console: { warn() {}, error() {}, log() {} }, requireRpc: () => true, devApiGate: () => true,
            serverError: (res) => { res.status(500).json({ error: 'x' }); }, isFreshRequest, ...over
        };
        vm.createContext(ctx);
        vm.runInContext(`${['cacheShort', 'cacheMedium', 'cacheLong', ...helpers].map(n => bodyOf(SERVER, n)).join('\n')}\n${routeSource(p)}`, ctx);
        const res = fakeRes();
        await handler({ params, query, path: p, headers: {} }, res);
        assert.equal(res.statusCode, 200, `${p}: ${JSON.stringify(res.body)}`);
        return res.headers['cache-control'];
    }
    const num = { toNumber: () => 1, toString: () => 'x' };
    const chain = {
        consts: { s: { c: 1 } }, runtimeVersion: { specName: 'a', implName: 'b', specVersion: num, implVersion: num },
        rpc: { state: { getRuntimeVersion: async () => ({ specName: 'a', implName: 'b', specVersion: num, implVersion: num }) } }
    };
    chain.at = async () => chain;
    const at = { globalApi: chain, resolveAtBlock: async (a) => (a ? { hash: '0x', block: 1 } : null), withTimeout: (p) => p, DEV_API_TIMEOUT_MS: 1, serialiseCodec: () => ({}) };

    test('?at= on constants and runtime', async () => {
        for (const [p, params] of [['/api/consts/:pallet/:item', { pallet: 's', item: 'c' }], ['/api/runtime', {}]]) {
            assert.equal(await run(p, { ...at, params }), tier('Medium'), p);
            assert.equal(await run(p, { ...at, params, query: { at: '1' } }), tier('Long'), p);
        }
    });
    test('?at= on storage: a value is Long, a ?entries=1 listing stays Short', async () => {
        const p = '/api/state/:pallet/:item', params = { pallet: 's', item: 'm' };
        const entry = async () => 1;
        entry.entriesPaged = async () => [];
        const api = { query: { s: { m: entry } } };
        api.at = async () => api;
        const read = (query, keyCount) => run(p, {
            ...at, globalApi: api, params, query, describeStorageEntry: () => ({ keyCount, keyTypes: [] }), withRpcBudget: (_, fn) => fn(), DEV_API_MAX_ENTRIES: 100
        });
        assert.equal(await read({}, 0), tier('Short'));
        assert.equal(await read({ at: '1' }, 0), tier('Long'));
        assert.equal(await read({ entries: '1' }, 1), tier('Short'));
        assert.equal(await read({ at: '1', entries: '1' }, 1), tier('Short'));
    });
    // The other conditions of the lib routes run in telemetry, validator-status and balance-locks (test/*.test.js).
    test('proxied stashes: a failed read is not cached, a missing index is', async () => {
        const ask = async (got) => {
            let handler;
            registerProxiedStashesRoute({ get: (_, fn) => { handler = fn; } }, {
                api: () => ({}), ready: () => true, gate: () => ({ address: 'A' }), events: async () => ({ rows: [], ...got }),
                cacheShort: (res) => res.set('Cache-Control', SHORT), serverError: (res, err) => { throw err; }
            });
            const res = fakeRes();
            await handler({ query: {}, params: {} }, res);
            assert.equal(res.statusCode, 200);
            return res.headers['cache-control'];
        };
        assert.equal(await ask({}), SHORT);
        assert.equal(await ask({ limited: true }), SHORT);
        assert.equal(await ask({ partial: true }), 'no-store');
    });
    test('?fresh=1 on the council', async () => {
        const deps = { db: { getKv: () => ({}), getCouncilMotions: () => [] }, governanceHistoryMeta: () => ({}), govFreshness: () => ({}) };
        assert.equal(await run('/api/council', deps), tier('Short'));
        assert.equal(await run('/api/council', { ...deps, query: { fresh: '1' } }), 'no-store');
    });
    test('labels, signed out and in', async () => {
        const deps = {
            params: { address: 'A' }, isValidAddress: () => true, normalizeAddress: (a) => a, REPORT_HIDE_THRESHOLD: 1,
            db: { getLabelsForAddress: () => [], getTopLabel: () => null }
        };
        assert.equal(await run('/api/labels/:address', { ...deps, getAuthAddress: () => null }), tier('Medium'));
        assert.equal(await run('/api/labels/:address', { ...deps, getAuthAddress: () => 'me' }), 'no-store');
    });
    test('analytics, ready and not ready', async () => {
        const series = (cached) => ({ ANALYTICS_TS_RANGES: [30], hasSeriesData: (s) => !!(s && s.length), db: { getKv: () => cached, getDailyAnalytics: () => [], getSyncState: () => ({}) } });
        assert.equal(await run('/api/analytics/timeseries', series({ series: [1] })), tier('Medium'));
        assert.equal(await run('/api/analytics/timeseries', series(null)), tier('Short'));
        const counts = (computedAt) => ({ db: { getKv: (k) => (k === 'analytics_counts' ? { computedAt } : {}) } });
        assert.equal(await run('/api/analytics/snapshot', counts(1)), tier('Medium'));
        assert.equal(await run('/api/analytics/snapshot', counts(0)), 'no-store');
    });
    test('network info, read and failed', async () => {
        const deps = { db: { getKv: () => null }, CHAIN_HEAD_STALE_MS: 1 };
        assert.equal(await run('/api/network-info', { ...deps, getNetworkInfo: async () => ({}) }), tier('Medium'));
        assert.equal(await run('/api/network-info', { ...deps, getNetworkInfo: async () => { throw new Error('rpc'); } }), 'no-store');
    });
    test('the stake picker while it is being built', async () => {
        assert.equal(await run('/api/staking/validator-choice', { db: { getKv: () => null } }), 'no-store');
    });
});
