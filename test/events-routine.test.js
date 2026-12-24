// GET /api/events?routine=0 (nav pages spec 2026-12-24, WP2, "Events"): system.ExtrinsicSuccess is left out in SQL, so the
// answer is the newest 500 of the rest. Without the parameter the API is what it was. And the plurals of the alert emails.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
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
    const at = SERVER.indexOf("\napp.get('/api/events'"), ctx = vm.createContext({ app: { get: (_, f) => { handler = f; } }, db, console, coverageOf: () => null });
    vm.runInContext(bodyOf(SERVER, 'cacheShort') + SERVER.slice(at, SERVER.indexOf('\n});', at) + 4), ctx);
    const res = { headers: {}, set(k, v) { this.headers[k] = v; return this; }, status() { return this; }, json(b) { this.body = b; } };
    handler({ query }, res);
    return res;
}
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
    test('it is documented for people and for agents', () => {
        const r = API_SECTIONS.flatMap(s => s.routes).find(x => x.path === '/api/events');
        for (const s of [r.summary, readRepo('README.md', import.meta.url), readRepo('public/llms.txt', import.meta.url)]) assert.match(s, /routine=0/);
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
