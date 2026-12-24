// #196: an unpaid row on the Staking Rewards table shows when its era ended, and an Unpaid badge of its own.
//
// Before: an unpaid row read a dash in the Date column (it has no payout block, so no `timestamp`), sorted as the
// oldest row by date, and wore `.reward-badge.unclaimed`, the badge governance reuses for Closed, Not Passed,
// Disapproved, Rejected, vetoed and Sent.
//
// What must hold:
//   - the indexer keeps a small table era_ends(era, block, timestamp): every staking.EraPaid the chain index stores
//     is recorded on the same path (db.insertEvents), and a bounded background walk fills the eras stored before
//     this change from the events table, by block range on idx_events_block, newest first, a chunk per tick, and
//     stops once it holds the oldest era the unpaid list can show or reaches its block floor;
//   - /api/staking-rewards adds `eraEnd` (ms or null) to every unpaid row from era_ends, a read only; `timestamp`
//     stays null on unpaid rows and claimed rows are untouched;
//   - the Date cell of an unpaid row reads the era's end with an "era ended" caption (or "Time not known yet"),
//     never a dash; date sorting interleaves unpaid rows by their era end; Block is a quiet dash that says why;
//     Status is `.reward-badge.unpaid` (amber), and `.reward-badge.unclaimed` is left as governance uses it;
//   - the tax CSV still holds no unpaid row, the JSON export keeps timestamp null, unclaimable rewards stay a caption.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { Window } from 'happy-dom';
import { encodeAddress, decodeAddress } from '@polkadot/util-crypto';
import * as db from '../db.js';
import { summarizeRewards } from '../lib/reward-dedup.js';
import { escapeHtml } from '../lib/html-escape.js';
import * as chartUpdate from '../lib/chart-update.js';
import { REFRESH_UI } from '../lib/refresh-ui.js';
import { createLatest } from '../lib/wallet-aware.js';
import * as payoutSplit from '../lib/payout-split.js';
import { HELP_TOPICS } from '../lib/help-topics.js';
import { parseRules, rootProps } from './helpers/css-rules.js';
import { readRepo, bodyOf } from './helpers/source.js';
const validatorEarnings = await import('../lib/validator-earnings.js').then(m => ({ ...m }), () => ({}));   // the earnings rule the lifted card calls

const SERVER = readRepo('server.js', import.meta.url);
const SCRIPT = readRepo('script.js', import.meta.url);
const CSS = readRepo('styles.css', import.meta.url);
const at88 = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
const ME = at88(1), VAL = at88(2), VAL2 = at88(3);
const PDEX = 10n ** 12n;
const DAY = 86_400_000;

// The page module this story adds (import-free, like every lib/*.js the page uses). Missing: the UI tests fail on
// what they read, not on the import.
let dateLib = {};
before(async () => { dateLib = await import('../lib/reward-date.js').catch(() => ({})); });

const dirs = [];
let H = null;
before(() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdx-era-ends-'));
    dirs.push(dir);
    H = db.initDb(dir, true, { awaitMigrator: false });
});
after(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } } });

const hasTable = (name) => !!H.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
const eraEndRows = () => (hasTable('era_ends') ? H.prepare('SELECT era, block, timestamp FROM era_ends ORDER BY era').all().map(r => ({ ...r })) : []);
function clearEraEnds() {
    for (const t of ['era_ends', 'events']) { try { H.prepare(`DELETE FROM ${t}`).run(); } catch { /* absent before #196 */ } }
    H.prepare("DELETE FROM kv WHERE key LIKE '%era_ends%'").run();
}
const eraPaid = (block, era, ts, hashTag = 'a') => ({
    hash: `0x${hashTag}${block}-1`, txHash: '', blockHash: `0x${hashTag}${block}`, block, eventIndex: 1, extrinsicIndex: null,
    section: 'staking', method: 'EraPaid', data: { eraIndex: era.toLocaleString('en-US'), validatorPayout: '1,000,000', remainder: '0' },
    signerAddress: 'System', signerName: 'System', timestamp: ts, status: 'success'
});
// An event stored before this change: written straight into events, so the forward path never saw it.
const RAW_EVENT = 'INSERT INTO events(hash, block_hash, block, event_index, section, method, data, signer_address, timestamp, status) VALUES(?,?,?,?,?,?,?,?,?,?)';
function storeOld(block, section, method, data, ts) {
    H.prepare(RAW_EVENT).run(`0xold${block}-${section}.${method}`, `0xold${block}`, block, 0, section, method, JSON.stringify(data), 'System', ts, 'success');
}

describe('era_ends, forward: the indexer records every staking.EraPaid it stores', () => {
    before(clearEraEnds);

    test('db.insertEvents records an EraPaid (toHuman object or array data) in era_ends with its block and time', () => {
        assert.ok(hasTable('era_ends'), 'initDb created no era_ends table');
        db.insertEvents([
            eraPaid(5000, 1234, 1_700_000_000_000),
            { ...eraPaid(5001, 0, 0), hash: '0xa5001-0', method: 'Rewarded', data: { stash: ME, amount: '5' } },
            { ...eraPaid(5002, 0, 0), hash: '0xa5002-0', section: 'balances', method: 'Deposit', data: { who: ME, amount: '1' } },
            { ...eraPaid(19_400, 0, 1_700_100_000_000), data: ['1,235', '1,000', '0'] }
        ]);
        assert.deepEqual(eraEndRows(), [
            { era: 1234, block: 5000, timestamp: 1_700_000_000_000 },
            { era: 1235, block: 19_400, timestamp: 1_700_100_000_000 }
        ]);
    });

    test('the canonical block replaces a fork\'s row for the same era (a reorg rescan goes through insertEvents)', () => {
        db.insertEvents([eraPaid(5000, 1234, 1_700_000_006_000, 'b')]);
        assert.deepEqual(eraEndRows().find(r => r.era === 1234), { era: 1234, block: 5000, timestamp: 1_700_000_006_000 });
    });

    test('db.getEraEnds reads the given eras in one statement: known eras map to ms, unknown ones are absent', () => {
        assert.equal(typeof db.getEraEnds, 'function', 'db.getEraEnds is missing');
        const m = db.getEraEnds([1234, 1235, 999, 1234]);
        assert.ok(m instanceof Map);
        assert.equal(m.get(1234), 1_700_000_006_000);
        assert.equal(m.get(1235), 1_700_100_000_000);
        assert.equal(m.has(999), false);
        assert.equal(db.getEraEnds([]).size, 0);
    });
});

describe('era_ends, backfill: a bounded walk down the events table for the eras stored before this change', () => {
    // Blocks 1000..1999 hold one ordinary event each; era 100 + k ended at block 1050 + 100k (k = 0..9).
    function seed() {
        clearEraEnds();
        for (let b = 1000; b <= 1999; b++) storeOld(b, 'system', 'ExtrinsicSuccess', { dispatchInfo: {} }, b * 6000);
        for (let k = 0; k < 10; k++) storeOld(1050 + 100 * k, 'staking', 'EraPaid', { eraIndex: String(100 + k), validatorPayout: '1', remainder: '0' }, (1050 + 100 * k) * 6000);
    }
    const run = (opts, max = 100) => {
        assert.equal(typeof db.backfillEraEnds, 'function', 'db.backfillEraEnds is missing');
        const ticks = [];
        for (let i = 0; i < max; i++) {
            const st = db.backfillEraEnds(opts);
            ticks.push(st);
            if (st && st.complete) break;
        }
        return ticks;
    };

    test('newest first, at most `chunk` blocks per tick, and it stops once it holds the oldest era the list can show', () => {
        seed();
        const ticks = run({ oldestEra: 104, chunk: 100, spanBlocks: 1_000_000 });
        const last = ticks[ticks.length - 1];
        assert.equal(last.complete, true, 'the walk never finished');
        assert.equal(last.reason, 'oldest');
        for (const t of ticks) assert.ok(t.scanned && t.scanned.to - t.scanned.from + 1 <= 100, `a tick scanned ${JSON.stringify(t.scanned)}`);
        assert.deepEqual(ticks.map(t => t.scanned.to), [1999, 1899, 1799, 1699, 1599, 1499], 'not a descending walk from the newest stored block');
        assert.deepEqual(eraEndRows().map(r => r.era), [104, 105, 106, 107, 108, 109], 'it read past the oldest era it needed, or missed one');
        assert.deepEqual(eraEndRows().find(r => r.era === 104), { era: 104, block: 1450, timestamp: 1450 * 6000 });
        const again = db.backfillEraEnds({ oldestEra: 104, chunk: 100, spanBlocks: 1_000_000 });
        assert.equal(again.complete, true);
        assert.equal(again.scanned, null, 'a finished walk scanned again');
    });

    test('it stops at its block floor when the oldest era is not stored (spanBlocks below the newest block, or the oldest event)', () => {
        seed();
        const ticks = run({ oldestEra: 50, chunk: 100, spanBlocks: 300 });
        const last = ticks[ticks.length - 1];
        assert.equal(last.complete, true);
        assert.equal(last.reason, 'floor');
        assert.equal(ticks.length, 3, 'a span of 300 blocks is three chunks of 100');
        assert.equal(last.scanned.from, 1700);
        assert.deepEqual(eraEndRows().map(r => r.era), [107, 108, 109]);
        seed();
        const all = run({ oldestEra: 50, chunk: 400, spanBlocks: 1_000_000 });
        assert.equal(all[all.length - 1].reason, 'floor');
        assert.equal(all[all.length - 1].scanned.from, 1000, 'the floor is the oldest stored event');
        assert.deepEqual(eraEndRows().map(r => r.era), [100, 101, 102, 103, 104, 105, 106, 107, 108, 109]);
    });

    test('a row the forward path wrote is never overwritten by the walk; nothing to do before the window is known', () => {
        seed();
        assert.equal(typeof db.backfillEraEnds, 'function', 'db.backfillEraEnds is missing');
        db.insertEvents([eraPaid(1950, 109, 42)]);
        const idle = db.backfillEraEnds({ oldestEra: null, chunk: 100, spanBlocks: 1_000_000 });
        assert.equal(idle.complete, false, 'it finished without knowing which eras the list can show');
        assert.equal(idle.scanned, null);
        run({ oldestEra: 108, chunk: 100, spanBlocks: 1_000_000 });
        assert.equal(eraEndRows().find(r => r.era === 109).timestamp, 42);
    });

    test('the walk reads by block range on idx_events_block (no section/method scan of the events table)', () => {
        assert.equal(typeof db.ERA_ENDS_BACKFILL_SQL, 'string', 'db.ERA_ENDS_BACKFILL_SQL is missing');
        assert.match(db.ERA_ENDS_BACKFILL_SQL, /INDEXED BY idx_events_block/);
        const plan = H.prepare('EXPLAIN QUERY PLAN ' + db.ERA_ENDS_BACKFILL_SQL).all(1, 2).map(r => r.detail).join(' | ');
        assert.match(plan, /idx_events_block \(block>\? AND block<\?\)|idx_events_block/, plan);
        assert.doesNotMatch(plan, /SCAN events(?! USING)/, plan);
    });
});

describe('era_ends on the indexer: forward on insertEvents, backfill on its own timer, never at boot', () => {
    test('syncEraEnds walks only once the unpaid index knows its window, and its timer stops when the walk is done', () => {
        let body = '';
        try { body = bodyOf(SERVER, 'syncEraEnds'); } catch { /* missing */ }
        assert.ok(body, 'server.js has no syncEraEnds');
        const calls = [];
        const fake = { wm: null, getUnpaidWatermark: () => fake.wm, backfillEraEnds: (o) => { calls.push(o); return { complete: o.oldestEra === 427, scanned: null }; } };
        const ctx = { db: fake, console: { log() {}, warn() {} }, ERA_ENDS_CHUNK: 2000, ERA_ENDS_SPAN_BLOCKS: 1_300_000 };
        vm.createContext(ctx);
        vm.runInContext(body + '\nglobalThis.__tick = syncEraEnds;', ctx);
        assert.equal(ctx.__tick(), false);
        assert.deepEqual(calls, [], 'it walked before the unpaid index had a window');
        fake.wm = { windowStart: 427 };
        assert.equal(ctx.__tick(), true);
        assert.equal(calls[0].oldestEra, 427);
        assert.equal(calls[0].chunk, 2000);
        const loops = bodyOf(SERVER, 'startIndexerLoops');
        assert.match(loops, /const eraEndsTimer = setInterval\(\(\) => \{ if \(syncEraEnds\(\)\) clearInterval\(eraEndsTimer\); \}, ERA_ENDS_INTERVAL_MS\);/);
        assert.doesNotMatch(bodyOf(readRepo('db.js', import.meta.url), 'initDb'), /backfillEraEnds/, 'initDb walks the events table at boot');
    });
});

// The real /api/staking-rewards handler, lifted from server.js, over the temp database.
function routeSource(p) {
    const start = SERVER.indexOf(`app.get('${p}'`);
    assert.ok(start !== -1, 'route not found');
    let i = SERVER.indexOf('=> {', start) + 3, depth = 0;
    for (; i < SERVER.length; i++) { if (SERVER[i] === '{') depth++; else if (SERVER[i] === '}' && --depth === 0) break; }
    return SERVER.slice(start, SERVER.indexOf(';', i) + 1);
}
const fakeRes = () => { const r = { headers: {}, statusCode: 200, body: undefined, set(k, v) { r.headers[k.toLowerCase()] = v; return r; }, status(c) { r.statusCode = c; return r; }, json(b) { r.body = JSON.parse(JSON.stringify(b)); return r; } }; return r; };
async function stakingRewards(address) {
    const handlers = {};
    const optLine = (start) => { const i = SERVER.indexOf(start); return i === -1 ? '' : SERVER.slice(i, SERVER.indexOf('\n', i)); };
    const optBody = (name) => { try { return bodyOf(SERVER, name); } catch { return ''; } };
    const ctx = {
        console: { warn() {}, log() {}, error() {} }, Number, String, Array, Set, Map, Math, Date, JSON, Promise, Object, Error, BigInt,
        app: { get: (p, fn) => { handlers[p] = fn; } }, globalApi: { query: {} }, db, summarizeRewards,
        isValidAddress: (a) => { try { decodeAddress(a); return true; } catch { return false; } }, normalizeAddress: (a) => a,
        getIdentity: async () => 'Unknown', balanceToPDEX: (v) => Number(String(v)) / 1e12, UNCLAIMED_TTL: 1e9, computingUnclaimed: new Set(), recomputeUnclaimed() {},
        freshnessHead: async () => 1, freshnessNow: () => ({}), isFreshRequest: () => false, computeRealizedApr: () => null,
        serverError: (res, err) => res.status(500).json({ error: String(err && err.message) }),
        setTimeout, clearTimeout, process: { env: {} }
    };
    vm.createContext(ctx);
    vm.runInContext([bodyOf(SERVER, 'withTimeout'), optLine('const BONDED_TTL_MS'), optBody('validatorsNotBonded'), optLine('const ROLE_RETRY_MS'), optBody('roleRead'), optBody('validatorIntent'), 'async ' + (optBody('stakingRole') || 'function stakingRole() {}'), routeSource('/api/staking-rewards/:address')].join('\n'), ctx);
    const res = fakeRes();
    await handlers['/api/staking-rewards/:address']({ params: { address }, query: {}, path: 'x' }, res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    return res.body;
}

describe('/api/staking-rewards/:address adds eraEnd to unpaid rows (a read of era_ends)', () => {
    const END_510 = 1_765_000_000_000;
    before(() => {
        clearEraEnds();
        db.replaceUnpaidEra(510, [{ address: ME, era: 510, validator: VAL, page: 0, amount: 2n * PDEX, role: 'nominator' }], { validators: 2 });
        db.replaceUnpaidEra(509, [{ address: ME, era: 509, validator: VAL2, page: 0, amount: PDEX, role: 'nominator' }], { validators: 2 });
        db.setUnpaidWatermark({ indexedEra: 510, targetEra: 510, windowStart: 427, appliedBlock: 100, backfillComplete: true, everComplete: true, updatedAt: Date.now() });
        db.insertStakingRewards([{ id: 'r196', stash: ME, era: 500, amount: 3, validator: VAL, block: 90, blockHash: '0x90', eventIndex: 1, timestamp: 1_764_000_000_000 }]);
        db.insertEvents([eraPaid(95, 510, END_510)]);
    });

    test('a known era carries its end in ms, an unknown one null; timestamp stays null on every unpaid row', async () => {
        const r = await stakingRewards(ME);
        const by = Object.fromEntries(r.unclaimed.map(u => [u.era, u]));
        assert.ok(by[510] && by[509], JSON.stringify(r.unclaimed));
        assert.equal(by[510].eraEnd, END_510);
        assert.ok('eraEnd' in by[509], 'an unknown era has no eraEnd field (it must be null)');
        assert.equal(by[509].eraEnd, null);
        for (const u of r.unclaimed) assert.equal(u.timestamp, null, 'the era end went into timestamp (the tax CSV keeps rows by timestamp)');
    });

    test('claimed rows are untouched: same fields as before, no eraEnd', async () => {
        const r = await stakingRewards(ME);
        assert.equal(r.claimed.length, 1);
        assert.deepEqual(Object.keys(r.claimed[0]).sort(), ['amount', 'block', 'blockHash', 'era', 'eventIndex', 'status', 'timestamp', 'validator', 'validatorName']);
        assert.equal(r.claimed[0].timestamp, 1_764_000_000_000);
    });

    test('the route only reads era_ends: one getEraEnds lookup, no backfill or insert on the request path', () => {
        const src = routeSource('/api/staking-rewards/:address');
        assert.equal((src.match(/db\.getEraEnds\(/g) || []).length, 1, 'not one era_ends lookup for the set of eras');
        assert.doesNotMatch(src, /backfillEraEnds|insertEvents|era_ends/);
    });
});

// renderStakingRewards from script.js, with the table builder captured so each column's format and sort run as
// makeTable runs them (ascending comparator; descending is its exact reverse).
function page() {
    const win = new Window({ url: 'https://explorer.test/staking-rewards', settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
    const doc = win.document;
    doc.body.innerHTML = '<div id="staking-rewards-results"></div>';
    win.HTMLCanvasElement.prototype.getContext = function () { return { canvas: this }; };
    win.matchMedia = (q) => ({ matches: false, media: q });
    class FakeChart { constructor(ctx, cfg) { this.canvas = ctx.canvas; this.config = cfg; this.data = cfg.data; this.options = cfg.options; } update() {} destroy() {} }
    const cap = { table: null, blob: null };
    const ctx = {
        console, Promise, Object, JSON, Array, Map, Set, String, Number, Math, Date, encodeURIComponent, parseInt,
        window: win, document: doc, Chart: FakeChart, ...chartUpdate, REFRESH_UI, ...validatorEarnings, isSameAddress: (a, b) => a === b, ...payoutSplit, ...dateLib,
        stakingFormatPDEX: (v) => Number(v || 0).toFixed(4), stakingFormatNumber: (n) => String(n), stakingShortAddress: (x) => String(x).slice(0, 6), stakingEscapeHtml: escapeHtml, stateLine: () => '', tileAmount: globalThis.tileAmount,
        createLatest, setTimeout: () => 0, formatLocalDateTime: (ts) => `T${ts}`, downloadStakingRewardsCSV() {}, downloadStakingRewardsJSON() {}, downloadStakingRewardsTaxCSV() {},
        makeTable: (o) => { cap.table = o; o.container.innerHTML = ''; },
        downloadStakingBlob: (name, text) => { cap.blob = text; }, stakingCsvCell: (v) => String(v),
        alert: () => {}, prompt: () => '2025', fetch: async () => ({ json: async () => ({ history: [] }) })
    };
    vm.createContext(ctx);
    vm.runInContext([
        'let stakingRewardsData = null;', 'let stakingRewardsChart = null;', "let stakingRewardFilter = 'all';",
        bodyOf(SCRIPT, 'getFilteredRewards'), bodyOf(SCRIPT, 'renderStakingAprCard'), bodyOf(SCRIPT, 'renderStakingRewards'), bodyOf(SCRIPT, 'renderStakingRewardsChart'),
        bodyOf(SCRIPT, 'downloadStakingRewardsJSON'), 'async ' + bodyOf(SCRIPT, 'downloadStakingRewardsTaxCSV'),
        'globalThis.__render = (d) => { stakingRewardsData = d; renderStakingRewards(d); };',
        'globalThis.__json = () => downloadStakingRewardsJSON();', 'globalThis.__tax = () => downloadStakingRewardsTaxCSV();'
    ].join('\n'), ctx);
    const col = (key) => { const c = cap.table && cap.table.columns.find(x => x.key === key); assert.ok(c, `no ${key} column`); return c; };
    const cell = (key, row) => { const el = doc.createElement('td'); el.innerHTML = col(key).format(row); return el; };
    const sorted = (key, dir) => {
        const c = col(key);
        const out = cap.table.rows.slice().sort(c.directional ? (a, b) => c.sort(a, b, dir) : c.sort);
        if (dir === 'desc' && !c.directional) out.reverse();
        return out;
    };
    return { ctx, doc, cap, col, cell, sorted, results: doc.getElementById('staking-rewards-results') };
}

const T0 = Date.UTC(2025, 5, 1);
const claimedRows = [
    { era: 480, amount: 2, validator: VAL, block: 4000, blockHash: '0xb4000', eventIndex: 1, timestamp: T0 + 1 * DAY, status: 'claimed', validatorName: null },
    { era: 482, amount: 1, validator: VAL, block: 4100, blockHash: '0xb4100', eventIndex: 1, timestamp: T0 + 3 * DAY, status: 'claimed', validatorName: null }
];
const unpaidRow = (era, eraEnd) => ({ era, amount: 1.5, validator: VAL2, block: null, blockHash: null, eventIndex: null, timestamp: null, status: 'unclaimed', validatorName: null, eraEnd });
const unpaidRows = [unpaidRow(481, T0 + 2 * DAY), unpaidRow(483, null), unpaidRow(484, null), unpaidRow(485, T0 + 4 * DAY)];
const body = (over = {}) => ({
    address: ME, identity: 'Unknown', claimed: claimedRows, unclaimed: unpaidRows, apr: null, unclaimedFresh: true,
    summary: { claimedTotal: 3, claimedCount: 2, unclaimedTotal: 6, unclaimedCount: 4, totalAmount: 9, eraCount: 6 }, index: { backfillComplete: true }, ...over
});
const NO_DASH = /[\u2014\u2013-]/;

describe('the Staking Rewards table: Date, Block and Status of an unpaid row', () => {
    test('an unpaid row with eraEnd: the era end in the nowrap span claimed rows use, then the "era ended" caption, titled', () => {
        const p = page();
        p.ctx.__render(body());
        const td = p.cell('timestamp', unpaidRow(481, T0 + 2 * DAY));
        const wrap = td.firstElementChild;
        assert.ok(wrap, td.innerHTML);
        assert.equal(wrap.getAttribute('title'), 'Not paid out yet. This is when era 481 ended.');
        const [line1, line2] = wrap.children;
        assert.ok(line1 && line2, td.innerHTML);
        assert.equal(line1.outerHTML, `<span style="white-space:nowrap;">T${T0 + 2 * DAY}</span>`);
        assert.equal(line2.outerHTML, '<div class="ui-caption">era ended</div>');
        assert.doesNotMatch(td.textContent, NO_DASH, `an unpaid Date cell reads ${td.textContent}`);
    });

    test('an unpaid row whose era end is not known yet: "Time not known yet", the same caption, titled', () => {
        const p = page();
        p.ctx.__render(body());
        const td = p.cell('timestamp', unpaidRow(483, null));
        const wrap = td.firstElementChild;
        assert.equal(wrap && wrap.getAttribute('title'), 'Not paid out yet. The time era 483 ended is still being loaded.');
        assert.equal(wrap.children[0].outerHTML, '<span class="ui-quiet">Time not known yet</span>');
        assert.equal(wrap.children[1].outerHTML, '<div class="ui-caption">era ended</div>');
        assert.doesNotMatch(td.textContent, NO_DASH);
        for (const r of [unpaidRow(483, undefined), { ...unpaidRow(483, null), eraEnd: 0 }]) assert.doesNotMatch(p.cell('timestamp', r).textContent, NO_DASH);
    });

    test('a claimed row\'s Date cell is byte for byte what it was, with no caption', () => {
        const p = page();
        p.ctx.__render(body());
        assert.equal(p.col('timestamp').format(claimedRows[0]), `<span style="white-space:nowrap;">T${T0 + DAY}</span>`);
        assert.equal(p.col('timestamp').format({ ...claimedRows[0], timestamp: null }), '<span class="ui-quiet">-</span>');   // amended 2026-12-24 (nav pages spec, section 0): a hyphen
    });

    test('sorting by Date: claimed by payout time, unpaid by era end, interleaved; rows with no time at the newest end, era descending', () => {
        const p = page();
        p.ctx.__render(body());
        const desc = p.sorted('timestamp', 'desc').map(r => `${r.status === 'claimed' ? 'c' : 'u'}${r.era}`);
        assert.deepEqual(desc, ['u484', 'u483', 'u485', 'c482', 'u481', 'c480']);
        const asc = p.sorted('timestamp', 'asc').map(r => `${r.status === 'claimed' ? 'c' : 'u'}${r.era}`);
        assert.deepEqual(asc, desc.slice().reverse(), 'ascending is not the exact reverse');
    });

    test('Block: an unpaid row shows the quiet dash and says why; a claimed row links its block as before', () => {
        const p = page();
        p.ctx.__render(body());
        assert.equal(p.col('block').format(unpaidRow(481, T0)), '<span class="ui-quiet" title="No payout block yet" aria-label="No payout block yet">-</span>');   // amended 2026-12-24 (nav pages spec, section 0): a hyphen
        assert.equal(p.col('block').format(claimedRows[0]), '<a href="/block/4000" class="item-link">4000</a>');
    });

    test('Status: an unpaid row wears its own badge, `.reward-badge.unpaid`; claimed is unchanged', () => {
        const p = page();
        p.ctx.__render(body());
        assert.equal(p.col('status').format(unpaidRow(481, T0)), '<span class="reward-badge unpaid">Unpaid</span>');
        assert.equal(p.col('status').format(claimedRows[0]), '<span class="reward-badge claimed">Claimed</span>');
        assert.doesNotMatch(bodyOf(SCRIPT, 'renderStakingRewards'), /reward-badge unclaimed/);
    });

    test('the filter pill still reads Unpaid on data-filter="unclaimed"; unclaimable rewards are a caption, never a row', () => {
        const p = page();
        const gone = [{ era: 470, amount: 4, validator: VAL, status: 'unclaimable', reason: 'validator-not-bonded' }];
        p.ctx.__render(body({ unclaimable: gone, summary: { ...body().summary, unclaimableCount: 1, unclaimableTotal: 4 } }));
        const pill = p.results.querySelector('.reward-filter-btn[data-filter="unclaimed"]');
        assert.equal(pill && pill.textContent, 'Unpaid');
        assert.ok(p.results.querySelector('#staking-rewards-unclaimable'), 'the unclaimable caption is gone');
        assert.equal(p.cap.table.rows.length, 6);
        assert.ok(!p.cap.table.rows.some(r => r.era === 470), 'an unclaimable reward became a table row');
    });

    test('exports: the JSON keeps timestamp null on unpaid rows; the tax CSV holds no unpaid row', async () => {
        const p = page();
        p.ctx.__render(body());
        p.ctx.__json();
        const json = JSON.parse(p.cap.blob);
        assert.ok(json.unclaimed.every(u => u.timestamp === null));
        p.cap.blob = null;
        await p.ctx.__tax();
        const lines = p.cap.blob.split(/\r?\n/).filter(l => /^\d+,/.test(l));
        assert.deepEqual(lines.map(l => l.split(',')[0]).sort(), ['480', '482']);
    });
});

describe('styles: the amber Unpaid badge, governance badges untouched', () => {
    const rules = parseRules(CSS);
    const { props } = rootProps(CSS);
    const ruleFor = (sel) => rules.find(r => !r.media && r.selectors.includes(sel));
    const resolve = (v) => { const m = /^var\((--[a-z0-9-]+)\)$/.exec(v || ''); return m ? props[m[1]] : v; };
    const rgb = (hex) => { const h = hex.replace('#', ''); return `rgb(${parseInt(h.slice(0, 2), 16)}, ${parseInt(h.slice(2, 4), 16)}, ${parseInt(h.slice(4, 6), 16)})`; };

    test('.reward-badge.unpaid next to .reward-badge.claimed: background rgba(255, 165, 0, 0.12), colour rgb(255, 165, 0)', () => {
        const unpaid = ruleFor('.reward-badge.unpaid');
        assert.ok(unpaid, 'styles.css has no .reward-badge.unpaid rule');
        assert.deepEqual(unpaid.decls, { background: 'var(--accent-amber-tint)', color: 'var(--accent-amber)' });
        assert.equal(resolve(unpaid.decls.background), 'rgba(255, 165, 0, 0.12)');
        assert.equal(rgb(resolve(unpaid.decls.color)), 'rgb(255, 165, 0)');
        const claimed = ruleFor('.reward-badge.claimed');
        assert.ok(Math.abs(unpaid.line - claimed.line) <= 12, `the unpaid badge rule (line ${unpaid.line}) is not next to the claimed one (line ${claimed.line})`);
    });

    test('.reward-badge.unclaimed and the governance badges that reuse it are neutral, for an ordinary end; the caption keeps #9CA3AF', () => {
        assert.deepEqual(ruleFor('.reward-badge.unclaimed').decls, { background: 'rgba(255, 255, 255, 0.08)', color: 'var(--text-primary)' });
        // Amended 2026-12-24 (nav pages WP3): a closed discussion is a neutral chip now (test/nav-gov-pages.test.js), so it left this list.
        for (const s of ['reward-badge unclaimed">Not Passed</span>', 'reward-badge unclaimed">Disapproved</span>',
            'reward-badge unclaimed">Rejected</span>', 'reward-badge unclaimed label-badge">vetoed</span>', "row.direction === 'Sent' ? 'unclaimed' : 'claimed'"]) {
            assert.ok(SCRIPT.includes(s), `a governance badge changed: ${s}`);
        }
        assert.equal(resolve(ruleFor('.ui-caption').decls.color), '#9CA3AF');
    });
});

describe('help: the Staking Rewards page explains the Date of an unpaid row', () => {
    test('the help says an unpaid row shows when its era ended', () => {
        const topic = HELP_TOPICS.find(t => t.slug === 'staking-rewards-page');
        assert.ok(topic);
        assert.match(topic.body, /era ended/);
        assert.match(topic.body, /not paid out yet/i);
    });
});
