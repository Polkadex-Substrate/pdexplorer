import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import * as db from '../db.js';
import { bodyOf } from './helpers/source.js';

const source = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const DAY = 86400000, NOW = Date.UTC(2026, 11, 22, 12);
const dirs = [];
beforeEach(() => {
    const dir = mkdtempSync(join(tmpdir(), 'price-api-')); dirs.push(dir);
    db.initDb(dir, false, { awaitMigrator: false });
});
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

// Run the actual handlers and provider rollup against SQLite, without starting the indexer.
function request(path, query = {}) {
    const routes = new Map();
    const ctx = vm.createContext({ db, PRICE_PROVIDERS: ['coingecko', 'cmc'],
        isPriceProviderConfigured: p => p === 'coingecko', priceProviderLabel: p => p,
        Date: class extends Date { static now() { return NOW; } },
        app: { get: (path, handler) => routes.set(path, handler) },
        cacheMedium: res => { res.cache = 'medium'; }, cacheLong: res => { res.cache = 'long'; },
        serverError: (_res, error) => { throw error; }
    });
    const start = source.indexOf("app.get('/api/price-latest'");
    const end = source.indexOf('// --- WALLET DASHBOARD ENDPOINT', start);
    assert.ok(start >= 0 && end > start);
    vm.runInContext(bodyOf(source, 'buildProviderRollup') + '\n' + source.slice(start, end), ctx);
    const res = { code: 200, cache: null, status(code) { this.code = code; return this; },
        json(value) { this.body = JSON.parse(JSON.stringify(value)); return this; } };
    routes.get(path)({ query, path }, res);
    return res;
}
const point = (timestamp, price, source = 'coingecko') => db.insertPrice({ timestamp, price, source, marketCap: 42, volume24h: 9, pctChange24h: 2 });

test('no market rows means HTTP 200 with price:null and empty provider quotes', () => {
    assert.equal(db.getLatestPrice(), null);
    const r = request('/api/price-latest');
    assert.equal(r.code, 200); assert.equal(r.cache, 'medium');
    assert.equal(r.body.price, null); assert.equal(r.body.lastSync, 0);
    assert.equal(r.body.status, 'Initializing'); assert.equal(r.body.configured, true);
    for (const quote of Object.values(r.body.bySource)) { assert.equal(quote.latest, null); assert.equal(quote.count, 0); }
    const history = request('/api/price-history', { days: '365', interval: 'day' });
    assert.deepEqual(history.body.history, []); assert.equal(history.body.latest, null);
});

test('a stored null-valued quote remains a quote, not a fabricated zero or missing row', () => {
    point(NOW - 1000, null);
    const r = request('/api/price-latest');
    assert.equal(r.body.price.timestamp, NOW - 1000); assert.equal(r.body.price.price, null);
});

test('daily sampling preserves the final merged quote in each UTC day, its fields and gaps', () => {
    const midnight = Date.UTC(2026, 11, 21);
    point(midnight - 2 * DAY, 1);
    point(midnight - 600000, 2);
    point(midnight - 590000, 99, 'ascendex'); // lower-ranked quote from the same poll
    point(midnight + 600000, 3);
    point(midnight + 1200000, 4);
    const raw = db.getPriceHistory(0);
    assert.deepEqual(raw.map(p => p.price), [1, 2, 3, 4]);
    const daily = db.getPriceHistory(0, 'day');
    assert.deepEqual(daily, [raw[0], raw[1], raw[3]]);
    assert.deepEqual(db.getPriceHistory(midnight + 900000, 'day'), [raw[3]]);
});

test('history is raw by default, while interval=day opts into a smaller response', () => {
    point(NOW - 600000, 1); point(NOW - 120000, 2);
    const raw = request('/api/price-history', { days: '365' });
    const daily = request('/api/price-history', { days: '365', interval: 'day' });
    assert.equal(raw.cache, 'long'); assert.equal(daily.cache, 'long');
    assert.equal(raw.body.history.length, 2); assert.equal(raw.body.interval, 'raw');
    assert.equal(daily.body.history.length, 1); assert.equal(daily.body.interval, 'day');
    assert.deepEqual(daily.body.history[0], raw.body.history[1]);
    assert.deepEqual(daily.body.latest, raw.body.latest);
    assert.deepEqual(daily.body.bySource, raw.body.bySource);
    assert.deepEqual(request('/api/price-history', { interval: 'raw', days: '365' }).body, raw.body);
});

test('unsupported or repeated interval values are rejected before caching', () => {
    for (const interval of ['hour', '', ['day', 'raw'], { day: true }]) {
        const r = request('/api/price-history', { interval });
        assert.equal(r.code, 400); assert.equal(r.cache, null);
        assert.deepEqual(r.body, { error: 'interval must be raw or day' });
    }
});
