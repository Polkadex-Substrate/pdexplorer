// GET /api/events?routine=0 (nav pages spec 2026-12-24, WP2, "Events"): system.ExtrinsicSuccess is left out in SQL, so the
// answer is the newest 500 of the rest. Without the parameter the API is what it was. And the plurals of the alert emails.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import * as db from '../db.js';
import { plural } from '../lib/relative-time.js';
import { API_SECTIONS } from '../lib/api-reference.js';
import { readRepo, bodyOf } from './helpers/source.js';

const SERVER = readRepo('server.js', import.meta.url);
let dir;
before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdex-ev-'));
    db.initDb(dir, false, { awaitMigrator: false });
    // 600 blocks, each with the routine result of its inherent; one transfer in blocks 1 to 520; two odd rows.
    db.insertEvents(Array.from({ length: 600 }, (_, i) => i + 1).flatMap(n => [
        { hash: `s${n}`, block: n, eventIndex: 0, section: 'system', method: 'ExtrinsicSuccess', timestamp: n },
        ...(n <= 520 ? [{ hash: `t${n}`, block: n, eventIndex: 1, section: 'balances', method: 'Transfer', timestamp: n }] : [])
    ]).concat([{ hash: 'f', block: 700, eventIndex: 0, section: 'system', method: 'ExtrinsicFailed' }, { hash: 'odd', block: 699, eventIndex: 0 }, { hash: 'u', block: 698, eventIndex: 0, section: 'utility', method: 'ExtrinsicSuccess' }]));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

function get(query) {
    let handler;
    const at = SERVER.indexOf("\napp.get('/api/events'"), ctx = vm.createContext({ app: { get: (_, f) => { handler = f; } }, db, console, Date, Map, coverageOf: () => null });
    vm.runInContext(bodyOf(SERVER, 'cacheShort') + newestEvents() + SERVER.slice(at, SERVER.indexOf('\n});', at) + 4), ctx);
    const res = { headers: {}, set(k, v) { this.headers[k] = v; return this; }, status() { return this; }, json(b) { this.body = b; } };
    handler({ query }, res);
    return res;
}
// The store of the newest answers beside the handler (absent before the bound was added).
const newestEvents = () => { const i = SERVER.indexOf('\nconst newestEvents = '); return i < 0 ? '' : SERVER.slice(i, SERVER.indexOf('\n})();', i) + 6); };
const names = (r) => r.body.events.map(e => e.hash);

describe('GET /api/events', () => {
    test('?routine=0: no ExtrinsicSuccess of system, and still the newest 500, filtered before the limit', () => {
        const r = get({ routine: '0' });
        assert.equal(r.body.events.filter(e => e.section === 'system' && e.method === 'ExtrinsicSuccess').length, 0);
        assert.equal(r.body.events.length, 500);
        assert.deepEqual(names(r).slice(0, 5), ['f', 'odd', 'u', 't520', 't519']);
    });
    test('without the parameter, and with any other value, nothing is left out', () => {
        const all = names(get({}));
        assert.equal(all.length, 500);
        assert.deepEqual(all.slice(0, 5), ['f', 'odd', 'u', 's600', 's599']);
        for (const routine of ['1', '', 'false', ['0', '0']]) assert.deepEqual(names(get({ routine })), all, String(routine));
        assert.deepEqual(db.getRecentEvents(3).map(e => e.hash), ['f', 'odd', 'u']);
    });
    test('both answers have the same shared-cache lifetime, and nothing drops the query string from a cache key', () => {
        assert.deepEqual(get({}).headers, get({ routine: '0' }).headers);
        assert.ok(!/proxy_cache_key/.test(readRepo('nginx.conf', import.meta.url)));
    });
    test('?routine=0 looks at the newest EVENT_SCAN_ROWS rows and no further, on the index of the block, and answers with what it found', () => {
        assert.ok(Number.isInteger(db.EVENT_SCAN_ROWS) && db.EVENT_SCAN_ROWS <= 50000, 'no bound');
        assert.deepEqual(db.getRecentEvents(500, { routine: false, scanRows: 5 }).map(e => e.hash), ['f', 'odd', 'u'], 'rows 4 and 5 are routine, and it went on');
        assert.deepEqual(db.getRecentEvents(2, { routine: false, scanRows: 5 }).map(e => e.hash), ['f', 'odd']);
        assert.match(db.RECENT_EVENTS_SQL, /INDEXED BY idx_events_block/);
        const raw = new DatabaseSync(path.join(dir, fs.readdirSync(dir).find(f => /\.(db|sqlite)$/.test(f))), { readOnly: true });
        const plan = raw.prepare('EXPLAIN QUERY PLAN ' + db.RECENT_EVENTS_SQL).all(db.EVENT_SCAN_ROWS, 500).map(r => r.detail).join(' | ');
        raw.close();
        assert.match(plan, /CO-ROUTINE/, plan);
        assert.doesNotMatch(plan, /MATERIALIZE/, plan);
        assert.ok(!/USE TEMP B-TREE FOR ORDER BY/.test(plan), 'it sorts the whole window: ' + plan);
    });
    test('the bound is part of what the API says', () => {
        const r = API_SECTIONS.flatMap(s => s.routes).find(x => x.path === '/api/events');
        assert.ok(db.EVENT_SCAN_ROWS, 'no bound');
        assert.ok(r.summary.includes('newest ' + db.EVENT_SCAN_ROWS.toLocaleString('en-US') + ' events'), r.summary);
    });
    test('the store of answers knows two questions only: an unknown parameter reads the database no more often', () => {
        let reads = [];
        const counting = { getSyncState: () => ({}), getRecentEvents: (n, o) => { reads.push(o.routine); return [{ hash: 'x' }]; } };
        let handler;
        const at = SERVER.indexOf("\napp.get('/api/events'"), ctx = vm.createContext({ app: { get: (_, f) => { handler = f; } }, db: counting, console, Date, Map, coverageOf: () => null });
        vm.runInContext(bodyOf(SERVER, 'cacheShort') + newestEvents() + SERVER.slice(at, SERVER.indexOf('\n});', at) + 4), ctx);
        const ask = (query) => { const res = { set() { return this; }, status() { return this; }, json(b) { this.body = b; } }; handler({ query }, res); return res.body.events.length; };
        for (const q of [{ routine: '0' }, { routine: '0', x: '1' }, { routine: '0', x: '2', y: 'z' }, {}, { x: '3' }, { routine: '7' }]) assert.equal(ask(q), 1);
        assert.deepEqual(reads, [false, true]);
    });
    test('asOf is when the events were read: the same with the same rows for 10 s, a new one after, and one per question', () => {
        let now = 1000000, reads = 0, handler;
        const counting = { getSyncState: () => ({}), getRecentEvents: () => [{ hash: 'r' + ++reads }] };
        const at = SERVER.indexOf("\napp.get('/api/events'"), ctx = vm.createContext({ app: { get: (_, f) => { handler = f; } }, db: counting, console, Date: { now: () => now }, Map, coverageOf: () => null });
        vm.runInContext(bodyOf(SERVER, 'cacheShort') + newestEvents() + SERVER.slice(at, SERVER.indexOf('\n});', at) + 4), ctx);
        const ask = (query = {}) => { const res = { set() { return this; }, status() { return this; }, json(b) { this.body = b; } }; handler({ query }, res); return [res.body.asOf, res.body.events[0].hash]; };
        assert.deepEqual(ask(), [1000000, 'r1']);
        now += 4000;
        assert.deepEqual(ask({ routine: '0' }), [1004000, 'r2']);
        now += 5999;
        assert.deepEqual(ask(), [1000000, 'r1']);
        now += 1;
        assert.deepEqual(ask(), [1010000, 'r3']);
        assert.deepEqual(ask({ routine: '0' }), [1004000, 'r2']);
    });
    test('it is documented for people and for agents', () => {
        const r = API_SECTIONS.flatMap(s => s.routes).find(x => x.path === '/api/events');
        for (const s of [r.summary, readRepo('README.md', import.meta.url), readRepo('public/llms.txt', import.meta.url)]) {
            assert.match(s, /routine=0/);
            assert.match(s, /asOf`? is when the events were read/);
        }
    });
});

describe('alert emails count in words that fit', () => {
    async function mails(fn, arg, extra = {}) {
        const out = [];
        const ctx = vm.createContext({ console, Math, Number, String, Date, Object, Array, Map, Set, plural, unsubscribeUrlFor: () => 'u', emailSiteOrigin: () => 'https://x', emailLayout: (o) => ({ html: `${o.title} ${o.intro}` }),
            dispatchToSubscribers: async (o) => { out.push([o.eventKind, o.makeEmail({ subscriber: {} })]); }, dispatchWatermarked: async () => {}, dispatchResolvedReferenda: async () => {}, dispatchNewTreasuryProposals: async () => {}, dispatchNewCouncilMotions: async () => {}, ...extra });
        await vm.runInContext(`(async ${bodyOf(SERVER, fn)})`, ctx)(arg);
        return out;
    }
    test('1 minute, 5 minutes', async () => {
        for (const [n, words] of [[1, '1 minute'], [5, '5 minutes']]) {
            const [[, m]] = await mails('dispatchChainStalledEmail', { staleSince: 1, lastBlock: 5, minutesStale: n });
            assert.equal(m.subject, `[Polkadex] Chain head stalled for ${words}`);
            assert.ok(m.html.includes(`for ${words}. The last block`), m.html);
        }
    });
    test('the closing reminder', () => assert.match(bodyOf(SERVER, 'dispatchGovernanceEmails'), /closes in ~\$\{plural\(hoursLeft, 'hour'\)\}`/));
});
