// #206 GET /api/validator/:address/unpaid-payouts (cto-team/design/206-validator-payout-spec.md section 2 and 4).
//
// The route is lib/validator-payout-api.js over the real db.js on a temp database (unpaid_rewards written through the
// indexer's own db.replaceUnpaidEra). What must hold:
//   - the answer: eras, pages, entries oldest era first then page, the planck sum, expiresInEras (5.1);
//   - the cost: every statement on unpaid_rewards is an equality seek `era = ? AND validator = ?` on
//     idx_unpaid_rewards_evp (asserted on the query plan too), at most 85 page statements, events and staking_rewards
//     untouched, a 30 s memo, 20,000 rows and 512 entries as bounds (5.2);
//   - the guards: 400 before any query, 30 a minute per IP then 429 with Retry-After, bonded false and null, fresh and
//     reason from the watermark as /api/staking-rewards reports them, no write route (5.3).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import * as db from '../db.js';
import { isHealthFresh } from '../lib/payout-health.js';
import { createKeyCheckLimiter } from '../lib/validator-status-api.js';
import { allRoutes, basePath } from '../lib/api-reference.js';
import { readRepo, bodyOf, stripComments } from './helpers/source.js';
import { V1, V2, V3, ME, OTHER } from './helpers/payout-events.js';

const load = async (p) => { try { return await import(p); } catch (e) { if (e && e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; } };
const API = await load('../lib/validator-payout-api.js');
const need = (name) => { assert.equal(typeof API[name], 'function', `lib/validator-payout-api.js does not export ${name}()`); return API[name]; };
const SERVER = readRepo('server.js', import.meta.url);
const PDEX = 10n ** 12n;
const ROUTE = '/api/validator/:address/unpaid-payouts';
const V4 = '5GNJqTPyNqANBkUVMN1LPPrxXnFouWXoe2wNSmmEoLctxiZY';
const V5 = '5HpG9w8EBLe5XCrbczpwq5TSXvedjrBGCwqxK1iQ7qUsSWFc';

const realNow = Date.now;
let clock = realNow.call(Date);
let dir = null;
let rowsWritten = new Map();   // era -> rows, written once per era (replaceUnpaidEra replaces the era)
const row = (address, validator, page, pdex, role = 'nominator') => ({ address, validator, page, amount: (BigInt(Math.round(pdex * 10000)) * PDEX / 10000n).toString(), role });
const addRows = (era, rows) => { rowsWritten.set(era, (rowsWritten.get(era) || []).concat(rows)); };
const watermark = (over = {}) => ({ windowStart: 1211, targetEra: 1294, indexedEra: 1294, appliedBlock: 5000, backfillComplete: true, everComplete: true, updatedAt: clock, ...over });

before(() => {
    Date.now = () => clock;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdx-206-route-'));
    db.initDb(dir, true, { awaitMigrator: false });
    // V1: eras 1291 (pages 0 and 1), 1292 and 1294; 1293 belongs to V2 only.
    addRows(1291, [row(ME, V1, 0, 100.5), row(OTHER, V1, 0, 20), row(V1, V1, 0, 5, 'validator'), row(ME, V1, 1, 7.25), row(OTHER, V2, 0, 3)]);
    addRows(1292, [row(ME, V1, 0, 11), row(V1, V1, 0, 1.0001, 'validator')]);
    addRows(1293, [row(ME, V2, 0, 9)]);
    addRows(1294, [row(OTHER, V1, 0, 2.5), row(ME, V2, 0, 1)]);
    // V3: one era with 20,001 stakers (over the row bound).
    addRows(1293, Array.from({ length: 20_001 }, (_, i) => row('n' + i, V3, Math.floor(i / 512), 0.001)));
    // V4: every era of the window, 7 pages each (588 entries, over the 512 bound).
    for (let e = 1211; e <= 1294; e++) addRows(e, Array.from({ length: 7 }, (_, p) => row('m' + e + '_' + p, V4, p, 0.5)));
    for (const [era, rows] of rowsWritten) db.replaceUnpaidEra(era, rows);
    db.setUnpaidWatermark(watermark());
});
after(() => { Date.now = realNow; try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } });

// Every statement the request prepares and runs.
function spy() {
    const prepared = [], ran = [];
    const prep = DatabaseSync.prototype.prepare;
    const fns = ['all', 'get', 'run', 'iterate'].map(m => [m, StatementSync.prototype[m]]);
    DatabaseSync.prototype.prepare = function (sql) { prepared.push(String(sql)); return prep.call(this, sql); };
    for (const [m, f] of fns) StatementSync.prototype[m] = function (...a) { ran.push(String(this.sourceSQL)); return f.apply(this, a); };
    return { prepared, ran, stop() { DatabaseSync.prototype.prepare = prep; for (const [m, f] of fns) StatementSync.prototype[m] = f; } };
}
const onUnpaid = (sql) => /\bunpaid_rewards\b(?!_)/.test(sql);
const isPages = (sql) => onUnpaid(sql) && /GROUP BY page/i.test(sql);

const fakeRes = () => { const r = { headers: {}, statusCode: 200, body: undefined, set(k, v) { r.headers[k.toLowerCase()] = String(v); return r; }, status(c) { r.statusCode = c; return r; }, json(b) { r.body = JSON.parse(JSON.stringify(b)); return r; } }; return r; };
const isAddr = (a) => /^[1-9A-HJ-NP-Za-km-z]{46,48}$/.test(String(a || ''));

// The route as server.js wires it, on a fake router. `bonded` answers per validator; `reads` counts the reader.
function world({ bonded = async () => true, healthRow = null } = {}) {
    const routes = [];
    const app = new Proxy({}, { get: (_t, m) => (p, ...h) => { routes.push({ method: String(m).toUpperCase(), path: p, handler: h[h.length - 1] }); } });
    const reader = need('createValidatorUnpaidReader')({ db: { ...db, getPayoutHealth: () => healthRow }, healthFresh: isHealthFresh, now: () => clock });
    const reads = [];
    need('registerValidatorUnpaidRoute')(app, { parseAddress: (raw) => (isAddr(raw) ? raw : null), read: (a) => { reads.push(a); return reader.read(a); }, bonded,
        limiter: createKeyCheckLimiter, workers: 1, clientIp: (req) => req.ip, serverError: (res, e) => res.status(500).json({ error: String(e && e.message) }) });
    const r = routes.find(x => x.path === ROUTE);
    const get = async (address, ip = '203.0.113.' + Math.floor(Math.random() * 250)) => { const res = fakeRes(); await r.handler({ params: { address }, query: {}, ip, headers: {} }, res); return res; };
    return { routes, get, reads, reader };
}

describe('the answer (spec 2.2, 5.1)', () => {
    test('3 eras, 4 pages, oldest era first then page, the planck sum, expiresInEras as #198', async () => {
        const w = world({ healthRow: { updatedAt: clock, backfillComplete: true, activeEra: 1295, currentEra: 1295, validators: { [V1]: { l: 1, p: 3, u: 3, o: 1291 } } } });
        const res = await w.get(V1);
        assert.equal(res.statusCode, 200);
        const b = res.body;
        assert.equal(b.validator, V1);
        assert.equal(b.eras, 3);
        assert.equal(b.pages, 4);
        assert.deepEqual(b.entries.map(e => [e.era, e.page]), [[1291, 0], [1291, 1], [1292, 0], [1294, 0]]);
        assert.deepEqual(b.entries.map(e => e.stakers), [3, 1, 2, 1]);
        const planck = 100_5000n + 20_0000n + 5_0000n + 7_2500n + 11_0000n + 1_0001n + 2_5000n;
        assert.equal(b.totalPlanck, (planck * PDEX / 10000n).toString());
        assert.equal(b.total, Number(planck) / 10000);
        assert.equal(b.entries[0].amount, 125.5);
        assert.equal(b.oldestEra, 1291);
        assert.equal(b.expiresInEras, 1291 + 85 - 1295);
        assert.equal(b.activeEra, 1295);
        assert.equal(b.indexedEra, 1294);
        assert.equal(b.truncated, false);
        assert.equal(b.bonded, true);
        assert.equal(b.fresh, true);
        assert.equal(b.reason, null);
        assert.equal(res.headers['cache-control'], 'public, max-age=15');
    });
    test('an address that is not a validator: the empty shape, 200', async () => {
        const res = await world().get(OTHER);
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.eras, 0);
        assert.equal(res.body.pages, 0);
        assert.deepEqual(res.body.entries, []);
        assert.equal(res.body.oldestEra, null);
        assert.equal(res.body.expiresInEras, null);
        assert.equal(res.body.truncated, false);
    });
});

describe('the cost (spec 2.3, 4.2, 5.2)', () => {
    test('every statement on unpaid_rewards is era = ? AND validator = ?; at most 85 page statements; events and staking_rewards untouched', async () => {
        clock += 60_000;
        const w = world();
        const s = spy();
        let res;
        try { res = await w.get(V2); } finally { s.stop(); }
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.eras, 3);
        const unpaid = s.prepared.filter(onUnpaid);
        assert.ok(unpaid.length > 0, 'the route did not read unpaid_rewards');
        for (const sql of unpaid) {
            assert.match(sql, /\bera = \? AND validator = \?/, `not an equality seek: ${sql}`);
            assert.doesNotMatch(sql, /era\s*(>=|<=|<|>|BETWEEN|IN)/i, `a range over era: ${sql}`);
        }
        const pageRuns = s.ran.filter(isPages).length;
        assert.ok(pageRuns > 0 && pageRuns <= 85, `${pageRuns} page statements ran`);
        assert.equal(pageRuns, 1294 - 1211 + 1, 'one page statement per era of the window');
        assert.deepEqual(s.prepared.filter(q => /\bevents\b|\bstaking_rewards\b/.test(q)), [], 'events or staking_rewards was read');
        assert.deepEqual(s.ran.filter(q => /^\s*(INSERT|UPDATE|DELETE|REPLACE)/i.test(q)), [], 'the route wrote');
    });
    test('a second request within 30 s prepares nothing on unpaid_rewards; after 30 s it reads again', async () => {
        const w = world();
        await w.get(V1);
        let s = spy();
        try { await w.get(V1); } finally { s.stop(); }
        assert.deepEqual(s.prepared.filter(onUnpaid), [], 'the memo did not hold');
        clock += 31_000;
        s = spy();
        try { await w.get(V1); } finally { s.stop(); }
        assert.ok(s.prepared.filter(onUnpaid).length > 0, 'the memo outlived 30 s');
    });
    test('a new watermark (appliedBlock) is a new answer within the 30 s', async () => {
        const w = world();
        await w.get(V1);
        db.setUnpaidWatermark({ appliedBlock: 5001 });
        const s = spy();
        try { await w.get(V1); } finally { s.stop(); db.setUnpaidWatermark({ appliedBlock: 5000 }); }
        assert.ok(s.prepared.filter(onUnpaid).length > 0, 'the memo is not keyed by the watermark');
    });
    test('the #198 row: fresh with no unpaid era for the validator runs no page statement; with o it starts there', async () => {
        clock += 60_000;
        const healthRow = { updatedAt: clock, backfillComplete: true, activeEra: 1295, currentEra: 1295, validators: { [V1]: { l: 1, p: 3, u: 3, o: 1291 }, [V2]: { l: 1, p: 3, u: 0, o: null } } };
        const w = world({ healthRow });
        let s = spy();
        let res;
        try { res = await w.get(V5); } finally { s.stop(); }
        assert.equal(s.ran.filter(isPages).length, 0, 'eras were read for a validator the fresh row says has none unpaid');
        assert.equal(res.body.pages, 0);
        s = spy();
        try { res = await w.get(V1); } finally { s.stop(); }
        assert.equal(s.ran.filter(isPages).length, 1294 - 1291 + 1, 'the read did not start at the row\'s oldest unpaid era');
        assert.equal(res.body.pages, 4);
        const stale = world({ healthRow: { ...healthRow, updatedAt: clock - 3 * 60 * 60 * 1000 } });
        clock += 60_000;
        s = spy();
        try { await stale.get(V1); } finally { s.stop(); }
        assert.equal(s.ran.filter(isPages).length, 84, 'a stale row was trusted');
    });
    test('over 20,000 rows: total and amounts are null, the counts stay', async () => {
        const res = await world().get(V3);
        assert.equal(res.body.eras, 1);
        assert.equal(res.body.pages, Math.ceil(20_001 / 512));
        assert.equal(res.body.entries.reduce((s, e) => s + e.stakers, 0), 20_001);
        assert.equal(res.body.total, null);
        assert.equal(res.body.totalPlanck, null);
        assert.ok(res.body.entries.every(e => e.amount === null));
    });
    test('over 512 entries: truncated, cut at an era boundary (no era half listed), oldest first, the counts are the whole', async () => {
        const res = await world().get(V4);
        assert.equal(res.body.truncated, true);
        // 512 / 7 pages an era: 73 whole eras (511 pages); era 1284 would be cut after 1 of its 7 pages, so it is left out.
        assert.equal(res.body.entries.length, 511, 'the cut fell inside an era');
        assert.deepEqual(res.body.entries.slice(0, 8).map(e => [e.era, e.page]), [[1211, 0], [1211, 1], [1211, 2], [1211, 3], [1211, 4], [1211, 5], [1211, 6], [1212, 0]]);
        const per = new Map();
        for (const e of res.body.entries) per.set(e.era, (per.get(e.era) || 0) + 1);
        assert.deepEqual(Array.from(per.values()).filter(n => n !== 7), [], 'an era is listed with only some of its pages');
        assert.equal(Math.max(...per.keys()), 1283);
        assert.equal(res.body.eras, 84);
        assert.equal(res.body.pages, 588);
        assert.equal(res.body.oldestEra, 1211);
    });
    test('the query plan: an equality seek on idx_unpaid_rewards_evp, the page counts from the index alone', () => {
        assert.equal(typeof db.VALIDATOR_UNPAID_PAGES_SQL, 'string', 'db.VALIDATOR_UNPAID_PAGES_SQL is not exported');
        assert.equal(db.VALIDATOR_UNPAID_PAGES_SQL, 'SELECT page, COUNT(*) AS stakers FROM unpaid_rewards WHERE era = ? AND validator = ? GROUP BY page');
        const h = new DatabaseSync(path.join(dir, 'explorer.db'));
        try {
            const plan = (sql) => h.prepare('EXPLAIN QUERY PLAN ' + sql).all(...Array((sql.match(/\?/g) || []).length).fill(1)).map(r => r.detail).join(' | ');
            assert.match(plan(db.VALIDATOR_UNPAID_PAGES_SQL), /SEARCH unpaid_rewards USING COVERING INDEX idx_unpaid_rewards_evp \(era=\? AND validator=\?\)/);
            assert.equal(typeof db.VALIDATOR_UNPAID_AMOUNTS_SQL, 'string', 'db.VALIDATOR_UNPAID_AMOUNTS_SQL is not exported');
            assert.match(plan(db.VALIDATOR_UNPAID_AMOUNTS_SQL), /SEARCH unpaid_rewards USING (COVERING )?INDEX idx_unpaid_rewards_evp \(era=\? AND validator=\? AND page=\?\)/);
        } finally { h.close(); }
    });
    test('db.getValidatorUnpaidPages runs once per era and never more than 85', () => {
        assert.equal(typeof db.getValidatorUnpaidPages, 'function', 'db.getValidatorUnpaidPages is missing');
        const s = spy();
        let r;
        try { r = db.getValidatorUnpaidPages(V1, 1000, 1294); } finally { s.stop(); }
        assert.equal(s.ran.filter(isPages).length, 85, 'a window wider than the history depth was read in full');
        assert.equal(r.pages, 4);
    });
});

describe('the guards (spec 2.2, 4.2, 5.3)', () => {
    test('an invalid address is 400 before any query', async () => {
        const w = world();
        const s = spy();
        let res;
        try { res = await w.get('not-an-address'); } finally { s.stop(); }
        assert.equal(res.statusCode, 400);
        assert.deepEqual(s.prepared.filter(onUnpaid), []);
        assert.deepEqual(w.reads, []);
    });
    test('30 requests a minute per IP: the 31st is 429 with Retry-After', async () => {
        const w = world();
        for (let i = 0; i < 30; i++) assert.equal((await w.get(V1, '198.51.100.7')).statusCode, 200, `request ${i + 1}`);
        const res = await w.get(V1, '198.51.100.7');
        assert.equal(res.statusCode, 429);
        assert.ok(Number(res.headers['retry-after']) > 0, 'no Retry-After');
        assert.equal((await w.get(V1, '198.51.100.8')).statusCode, 200, 'another IP is limited too');
        assert.equal(API.VALIDATOR_UNPAID_PER_MIN, 30);
    });
    test('bonded: false for a validator that stopped staking, null when the read failed', async () => {
        assert.equal((await world({ bonded: async () => false }).get(V1)).body.bonded, false);
        assert.equal((await world({ bonded: async () => null }).get(V1)).body.bonded, null);
        assert.equal((await world({ bonded: async () => { throw new Error('rpc down'); } }).get(V1)).body.bonded, null);
    });
    test('fresh and reason come from the unpaid index watermark (indexing, behind), per request', async () => {
        const w = world();
        try {
            db.setUnpaidWatermark({ backfillComplete: false, everComplete: false });
            let b = (await w.get(V1)).body;
            assert.deepEqual([b.fresh, b.reason], [false, 'indexing']);
            db.setUnpaidWatermark({ backfillComplete: true, everComplete: true, updatedAt: clock - 60 * 60 * 1000 });
            b = (await w.get(V1)).body;
            assert.deepEqual([b.fresh, b.reason], [false, 'behind']);
            assert.equal(b.pages, 4, 'a lagging index still lists its pages');
        } finally { db.setUnpaidWatermark(watermark()); }
        const b = (await w.get(V1)).body;
        assert.deepEqual([b.fresh, b.reason], [true, null]);
    });
    test('no watermark yet: indexing, empty, no read of unpaid_rewards', async () => {
        const saved = db.getUnpaidWatermark();
        db.setKv(db.UNPAID_WATERMARK_KEY, null);
        const s = spy();
        let b;
        try { b = (await world().get(V2)).body; } finally { s.stop(); db.setKv(db.UNPAID_WATERMARK_KEY, saved); }
        assert.deepEqual([b.fresh, b.reason, b.pages], [false, 'indexing', 0]);
        assert.deepEqual(s.prepared.filter(onUnpaid), []);
    });
    test('the router gains one GET and no POST, PUT, PATCH or DELETE', () => {
        const w = world();
        assert.deepEqual(w.routes.map(r => `${r.method} ${r.path}`), ['GET ' + ROUTE]);
    });
});

describe('server.js wiring (spec 2.2, 4.1, 4.2)', () => {
    const code = stripComments(SERVER);
    test('registered before /api/validator/:address, with the shared limiter factory and the existing db reads', () => {
        const reg = code.indexOf('registerValidatorUnpaidRoute(app');
        assert.ok(reg > -1, 'server.js does not register the route');
        assert.ok(reg < code.indexOf("app.get('/api/validator/:address'"), 'registered after /api/validator/:address');
        const call = code.slice(reg, code.indexOf('});', reg));
        assert.match(call, /limiter:\s*createKeyCheckLimiter/);
        assert.match(call, /workers:\s*(\(\) => )?WORKERS\b/);
        assert.match(call, /bonded:\s*validatorBonded/);
        assert.match(code, /createValidatorUnpaidReader\(\{\s*db,/);
        assert.doesNotMatch(call, /process\.env/, 'the limit is a constant, not an env var');
    });
    test('no write route was added', () => {
        assert.equal((code.match(/app\.(post|put|delete|patch)\(/g) || []).length, 15);
    });
    test('the route is in the API reference', () => {
        assert.ok(allRoutes().some(r => r.method === 'GET' && basePath(r.path) === ROUTE), 'not in lib/api-reference.js');
    });
    test('validatorBonded: the one-minute Staking.Bonded cache of #192; true, false, and null when the read failed', async () => {
        let fn = '';
        try { fn = bodyOf(SERVER, 'validatorBonded'); } catch { fn = ''; }
        assert.ok(fn, 'server.js has no validatorBonded');
        const line = SERVER.slice(SERVER.indexOf('const BONDED_TTL_MS'), SERVER.indexOf('\n', SERVER.indexOf('const BONDED_TTL_MS')));
        const reads = [];
        const ctx = vm.createContext({ Promise, Map, Date, Set, Array, String, setTimeout, clearTimeout, process: { env: {} }, console,
            globalApi: { query: { staking: { bonded: async (s) => { reads.push(s); if (s === V3) throw new Error('rpc down'); return s === V2 ? { isSome: false } : { isSome: true }; } } } } });
        vm.runInContext(['const DEV_API_TIMEOUT_MS = 20000;', line, bodyOf(SERVER, 'withTimeout'), bodyOf(SERVER, 'validatorsNotBonded'), fn, 'globalThis.__b = validatorBonded;'].join('\n'), ctx);
        assert.equal(await ctx.__b(V1), true);
        assert.equal(await ctx.__b(V2), false);
        assert.equal(await ctx.__b(V3), null);
        await ctx.__b(V1);
        assert.equal(reads.filter(r => r === V1).length, 1, 'not cached a minute');
        await ctx.__b(V3);
        assert.equal(reads.filter(r => r === V3).length, 2, 'a failed read was kept');
    });
});
