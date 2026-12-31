// Load older under the Transactions table: the shared bar (lib/account-load-older.js) over GET /api/transactions/older.
// The page is the real index.html and script.js (test/helpers/full-page.js). The paging walk runs the real route and
// the real scan, lifted out of server.js, over a made-up chain, with the page's own mount on the other end.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { encodeAddress } from '@polkadot/util-crypto';
import * as paging from '../lib/tx-paging.js';
import * as rpcErrors from '../lib/rpc-errors.js';
import { mergeRows, txRank, txIdentity } from '../lib/merge-rows.js';
import { readRepo, bodyOf } from './helpers/source.js';
import { runPage } from './helpers/head-page.js';

const lib = await import('../lib/transactions-older.js').catch(() => ({}));
const A = encodeAddress(new Uint8Array(32).fill(31), 88), B = encodeAddress(new Uint8Array(32).fill(32), 88);
const C = encodeAddress(new Uint8Array(32).fill(33), 88);
const NOW = 1790000000000;
const row = (block, i = 1, over = {}) => ({ hash: `event-0x${block}-${i}`, from: A, to: B, block, method: 'balances.Transfer', amount: `${i}.5 PDEX`, numericAmount: i + 0.5,
    value: '-', status: 'success', timestamp: NOW + block * 12000, eventIndex: i, blockHash: '0x' + block, eventDerived: true, ...over });
const span = (from, n, over) => Array.from({ length: n }, (_, k) => row(from - k, 1, over));
const PAGE = '.page-section[data-page="transactions"]', BAR = `${PAGE} .js-older-bar`, BTN = `${BAR} .js-older-btn`, TABLE = '#full-transactions-table';
const docOf = (html) => { const w = new Window(); w.document.body.innerHTML = html || ''; return w.document; };
const text = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : null);
const list = (rows, over = {}) => ({ status: 'Synced', backfillComplete: true, totalCount: 82268, transactions: rows, ...over });
const older = (rows, nextBeforeBlock, over = {}) => ({ transactions: rows, nextBeforeBlock, resumeInBlock: null, scannedBlocks: 5000, ...over });
const api = (o, l) => ({ '/api/transactions/older': o, '/api/transactions': l });
const REFUSED = { __status: 503, error: 'Block 95 could not be read.', code: 'BLOCK_UNREAD', block: 95 };
const NO_ANSWER = { __status: 503, error: 'The node did not answer for block 95 in time.', code: 'BLOCK_NO_ANSWER', block: 95 };
// The bar as a person meets it.
const bar = (html) => {
    const d = docOf(html), b = d.querySelector('.js-older-btn');
    const shown = (e) => !!e && !/display:\s*none/.test(e.getAttribute('style') || '');
    return { count: text(d.querySelector('.js-older-count')), status: text(d.querySelector('.js-older-status')), alert: text(d.querySelector('.js-older-error')),
        button: shown(b) ? text(b) : null, disabled: !!b && b.hasAttribute('disabled'), busy: b ? b.getAttribute('aria-busy') : null,
        done: shown(d.querySelector('.js-older-done')) ? text(d.querySelector('.js-older-done')) : null, searchAll: /Search all/.test(d.body.textContent) };
};
const olderUrls = (p) => p.fetched.filter(u => u.includes('/older')).map(u => Object.fromEntries(new URL(u, 'http://x').searchParams));

describe('the page', () => {
    const P = {};
    before(async () => {
        const scenes = {
            // 1,000 rows down to block 9001. The first page repeats the row of that block; the second holds nothing.
            full: { api: api({ __seq: [older([row(9001), ...span(9000, 37)], 8964), older([], 3964), older([row(3000)], 3000)] }, list(span(10000, 1000))), scrollLog: true,
                steps: [{ dump: BAR }, { click: `${TABLE} .table-pagebtn[data-page="3"]` }, { focus: BTN }, { click: BTN }, { dump: BAR }, { dump: TABLE }, { active: true },
                    { type: `${TABLE} .table-col-filter[data-col="to"]`, value: 'nobody', input: true }, { dump: TABLE }, { click: BTN }, { dump: BAR },
                    { click: BTN }, { dump: BAR }, { dump: TABLE }] },
            matched: { api: api(older([row(90, 1, { to: C }), row(89, 1, { to: C }), row(88, 1, { to: C }), row(87)], 87), list(span(100, 5))),
                steps: [{ type: `${TABLE} .table-col-filter[data-col="to"]`, value: C, input: true }, { dump: TABLE }, { click: BTN }, { dump: BAR }, { dump: TABLE }] },
            empty: { api: api(older([], 0), list([], { backfillComplete: false, totalCount: 0, oldestScannedBlock: 700 })), steps: [{ dump: BAR }, { click: BTN }, { dump: BAR }] },
            nothingOlder: { api: api(older([], 0), list(span(100, 5), { totalCount: 5 })), steps: [{ dump: BAR }] },
            busy: { api: api({ __hang: true }, list(span(100, 5))), steps: [{ click: BTN }, { dump: BAR }, { click: BTN }] },
            failed: { api: api({ __seq: [{ __status: 500, error: 'Internal error.' }, older([row(90)], 90)] }, list(span(100, 5))),
                steps: [{ focus: BTN }, { click: BTN }, { dump: BAR }, { active: true }, { click: BTN }, { dump: BAR }] },
            limited: { api: api({ __seq: [{ __status: 429, error: 'x', __headers: { 'Retry-After': '2' } }, older([row(90)], 90)] }, list(span(100, 5))),
                steps: [{ focus: BTN }, { click: BTN }, { dump: BAR }, { click: BTN }, { wait: 1200 }, { dump: BAR }, { wait: 1000 }, { dump: BAR }, { active: true }, { click: BTN }, { dump: BAR }] },
            limitedHtml: { api: api({ __status: 429, __html: '<html><body>Too Many Requests</body></html>' }, list(span(100, 5))), steps: [{ click: BTN }, { dump: BAR }] },
            limitedLong: { api: api({ __status: 429, error: 'x', __headers: { 'Retry-After': '86400' } }, list(span(100, 5))), steps: [{ click: BTN }, { dump: BAR }] },
            end: { api: api(older([row(2)], 0, { endOfChain: true }), list(span(100, 5))), steps: [{ focus: BTN }, { click: BTN }, { dump: BAR }, { active: true }, { dump: TABLE }] },
            // Block 95 is refused three times; then the reader goes on below it.
            refused: { api: api({ __seq: [REFUSED, REFUSED, REFUSED, older([row(90)], 90), older([], 0, { endOfChain: true })] }, list(span(100, 5))), steps: [{ focus: BTN }, { click: BTN }, { dump: BAR }, { click: BTN }, { dump: BAR },
                { click: BTN }, { dump: BAR }, { click: BTN }, { dump: BAR }, { click: BTN }, { dump: BAR }] },
            // A slow node, five times: nothing is counted or skipped.
            noAnswer: { api: api({ __seq: [NO_ANSWER, NO_ANSWER, NO_ANSWER, NO_ANSWER, NO_ANSWER, older([row(95), row(90)], 90)] }, list(span(100, 5))),
                steps: [...Array(5).fill([{ click: BTN }, { dump: BAR }]).flat(), { click: BTN }, { dump: BAR }, { dump: TABLE }] },
            // Two refusals, two slow answers, the third refusal.
            mixed: { api: api({ __seq: [REFUSED, NO_ANSWER, REFUSED, NO_ANSWER, NO_ANSWER, REFUSED] }, list(span(100, 5))),
                steps: Array(6).fill([{ click: BTN }, { dump: BAR }]).flat() },
            // The list is read again every 12 s: the page's rows stay and the next cursor is the one after them.
            refresh: { api: api({ __seq: [older([row(90), row(89)], 89), older([row(80)], 80)] }, { __seq: [list(span(100, 5)), list(span(102, 5), { totalCount: 82270 })] }),
                steps: [{ click: BTN }, { wait: 12600 }, { dump: BAR }, { dump: TABLE }, { click: BTN }, { dump: BAR }, { dump: TABLE }] }
        };
        const queue = Object.entries(scenes);
        await Promise.all([0, 1, 2].map(async () => { while (queue.length) { const [k, s] = queue.shift(); P[k] = await runPage({ path: 'transactions', ...s }); } }));
    }, { timeout: 300000 });
    const at = (k, i) => bar(P[k].dumps[i]);
    const blocks = (html) => Array.from(docOf(html).querySelectorAll('tbody tr')).map(tr => { const a = Array.from(tr.querySelectorAll('a')).find(x => /^\d+$/.test(x.textContent)); return a ? Number(a.textContent) : text(tr); });

    test('1,000 rows of 82,268: the bar is there, with no Search all', () => {
        assert.deepEqual(P.full.errors, []);
        assert.deepEqual(at('full', 0), { count: 'Showing 1,000 of 82,268 transfers', status: '', alert: '', button: 'Load older', disabled: false, busy: 'false', done: null, searchAll: false });
    });
    test('a page says what it added; the row it repeats is not added again; the page number and the focus stay and nothing scrolls', () => {
        assert.equal(at('full', 1).status, 'Loaded 37 older transfers (1,037 of 82,268)');
        assert.equal(at('full', 1).count, 'Showing 1,037 of 82,268 transfers');
        assert.equal(text(docOf(P.full.dumps[2]).querySelector('.table-pagebtn.active')), '3');
        assert.match(text(docOf(P.full.dumps[2]).querySelector('.table-summary')), /^Showing 101 to 150 of 1,037 /);
        assert.equal(P.full.dumps[3], 'BUTTON.js-older-btn');
        assert.deepEqual(P.full.steps[3].scrollCalls, []);
    });
    test('the first request reads the oldest block shown again (the list can cut a block in half); the next ones follow the cursor', () => {
        assert.deepEqual(olderUrls(P.full).map(q => q.beforeBlock), ['9002', '8964', '3964']);
    });
    test('a filter that matches nothing says how far it looked and what to do', () => {
        assert.deepEqual(blocks(P.full.dumps[4]), ['No matching transfers in the 1,037 loaded; Load older to search further']);
        assert.equal(at('full', 6).status, 'Loaded 1 older transfer (1,038 of 82,268); none match your filters');
        assert.deepEqual(blocks(P.full.dumps[7]), ['No matching transfers in the 1,038 loaded; Load older to search further'], 'the filter stays set');
    });
    test('no transfers in the blocks read: how many blocks, and that there is more', () => {
        assert.equal(at('full', 5).status, 'No transfers in the next 5,000 blocks. Load older to keep looking.');
        assert.equal(at('full', 5).button, 'Load older');
    });
    test('with a filter set, the matches are counted', () => {
        assert.equal(at('matched', 1).status, 'Loaded 4 older transfers (9 of 82,268); 3 match your filters');
        assert.deepEqual(blocks(P.matched.dumps[2]), [90, 89, 88]);
    });
    test('no rows yet: the bar is still there while older blocks remain, and starts where the index stopped', () => {
        assert.deepEqual([at('empty', 0).count, at('empty', 0).button], ['Showing 0', 'Load older']);
        assert.equal(olderUrls(P.empty)[0].beforeBlock, '700');
        assert.deepEqual([at('empty', 1).button, at('empty', 1).done], [null, 'All transfers loaded']);
    });
    test('a live row fills up a very small total: no bar, and no error', () => {
        const d = docOf('<div></div>'), live = { hash: '0xlive', from: A, to: C, block: 101, amount: '9 PDEX', unconfirmed: true };
        assert.equal(lib.mountTransactionsOlder({ host: d.body.firstChild, table: { setData() {} }, rows: [live, row(100)], total: 2, toRows: (r) => r, fetchJson: async () => ({}) }), null);
        assert.equal(d.querySelector('.js-older-bar'), null);
    });
    test('every transfer is shown already: no bar', () => assert.equal(P.nothingOlder.dumps[0], null));
    test('loading: disabled, busy, Loading...; a second click asks for nothing', () => {
        const b = at('busy', 0);
        assert.deepEqual([b.button, b.disabled, b.busy], ['Loading...', true, 'true']);
        assert.equal(olderUrls(P.busy).length, 1);
    });
    test('an error: one alert, Retry, the same request again, and the alert goes', () => {
        const b = at('failed', 0);
        assert.deepEqual([b.alert, b.button, b.disabled, b.count], ['Could not load older transfers.', 'Retry', false, 'Showing 5 of 82,268 transfers']);
        assert.equal(P.failed.dumps[1], 'BUTTON.js-older-btn');
        const urls = olderUrls(P.failed);
        assert.equal(urls.length, 2);
        assert.deepEqual(urls[1], urls[0]);
        assert.deepEqual([at('failed', 2).alert, at('failed', 2).status], ['', 'Loaded 1 older transfer (6 of 82,268)']);
    });
    test('429: a status line, not the alert; the button waits for Retry-After, then says Retry with the focus on it', () => {
        const b = at('limited', 0);
        assert.deepEqual([b.status, b.alert, b.disabled, b.busy], ['Too many requests. Try again in 2 seconds.', '', true, 'false']);
        assert.equal(at('limited', 1).disabled, true, 'still waiting');
        assert.deepEqual([at('limited', 2).disabled, at('limited', 2).button, at('limited', 2).status], [false, 'Retry', '']);
        assert.equal(P.limited.dumps[3], 'BUTTON.js-older-btn');
        const urls = olderUrls(P.limited);
        assert.equal(urls.length, 2, 'a click while it waits asks for nothing');
        assert.deepEqual(urls[1], urls[0]);
        assert.equal(at('limited', 4).status, 'Loaded 1 older transfer (6 of 82,268)');
    });
    test('429 with no usable header waits 30 seconds, and never more than 120', () => {
        assert.equal(at('limitedHtml', 0).status, 'Too many requests. Try again in 30 seconds.');
        assert.equal(at('limitedHtml', 0).disabled, true);
        assert.equal(at('limitedLong', 0).status, 'Too many requests. Try again in 120 seconds.');
    });
    test('the end: no button, the line takes the focus', () => {
        assert.deepEqual([at('end', 0).button, at('end', 0).done], [null, 'All 82,268 transfers loaded']);
        assert.equal(P.end.dumps[1], 'SPAN.ui-caption');
        assert.ok(blocks(P.end.dumps[2]).includes(2), 'the last page is shown');
    });
    test('a block the node keeps refusing: Retry twice, then it is passed over and the page says so, up to the end', () => {
        for (const i of [0, 1]) assert.deepEqual([at('refused', i).alert, at('refused', i).button, at('refused', i).status], ['Could not load older transfers.', 'Retry', '']);
        assert.deepEqual([at('refused', 2).alert, at('refused', 2).button, at('refused', 2).status], ['', 'Load older', 'Block #95 could not be read. Skipped.']);
        assert.equal(at('refused', 3).status, 'Loaded 1 older transfer (6 of 82,268)');
        assert.deepEqual([at('refused', 4).button, at('refused', 4).done], [null, 'No older transfers. 1 block could not be read.']);
        assert.deepEqual(olderUrls(P.refused).map(q => q.beforeBlock), ['97', '97', '97', '95', '90']);
    });
    test('a node that does not answer, more than three times: Retry each time, the same cursor, nothing skipped, then the rows', () => {
        for (let i = 0; i < 5; i++) assert.deepEqual([at('noAnswer', i).alert, at('noAnswer', i).button, at('noAnswer', i).status], ['Could not load older transfers.', 'Retry', '']);
        assert.deepEqual(olderUrls(P.noAnswer).map(q => q.beforeBlock), Array(6).fill('97'));
        assert.equal(at('noAnswer', 5).status, 'Loaded 2 older transfers (7 of 82,268)');
        assert.ok([95, 90].every(n => blocks(P.noAnswer.dumps[6]).includes(n)));
    });
    test('refused and unanswered mixed: only the refusals count', () => {
        for (let i = 0; i < 5; i++) assert.deepEqual([at('mixed', i).button, at('mixed', i).status], ['Retry', ''], String(i));
        assert.equal(at('mixed', 5).status, 'Block #95 could not be read. Skipped.');
        assert.deepEqual(olderUrls(P.mixed).map(q => q.beforeBlock), Array(6).fill('97'));
    });
    test('the 12 s refresh keeps the loaded rows and the cursor', () => {
        const kept = [102, 101, 100, 99, 98, 97, 96, 90, 89];
        assert.ok(P.refresh.fetched.filter(u => /\/api\/transactions$/.test(u)).length >= 2, 'fixture: the list was read again');
        assert.deepEqual(blocks(P.refresh.dumps[1]), kept);
        assert.equal(at('refresh', 0).count, 'Showing 9 of 82,270 transfers');
        assert.deepEqual(olderUrls(P.refresh).map(q => q.beforeBlock), ['97', '89']);
        assert.deepEqual(blocks(P.refresh.dumps[3]), [...kept, 80]);
        assert.equal(at('refresh', 2).status, 'Loaded 1 older transfer (10 of 82,270)');
    });
});

// ── the whole walk: the bar, the route and the scan ──
const SERVER = readRepo('server.js', import.meta.url);

// The route's handler with the real scan over `chain`: Map(height -> rows). `fault(n)` says how this read of a block
// ends: 'refused' (the node said no), 'away' (the node was unavailable), 'hangs' (no answer ever comes), else it is read.
const SCAN_MS = 20;
function route(chain, head, { fault = () => null, scanBlock = null, header = async () => ({ number: { toNumber: () => head } }), clock = Date } = {}) {
    const start = SERVER.indexOf("app.get('/api/transactions/older'"), end = SERVER.indexOf('\n});', start) + 4;
    let handler = null;
    const names = {
        ...paging, Date: clock,
        app: { get: (_, f) => { handler = f; } }, TX_SCAN_BATCH_SIZE: 25, TX_CACHE_LIMIT: 500, TX_INITIAL_SCAN_BLOCKS: 20000, TX_OLDER_SCAN_BLOCKS: 20000, TX_OLDER_SCAN_MS: SCAN_MS, TX_OLDER_HEAD_MS: SCAN_MS,
        requireRpc: () => true, chainScans: { older: () => () => {} }, readPositiveInteger: (v, d) => (Number(v) > 0 ? Number(v) : d), db: { withEventExtrinsic: (r) => r },
        globalApi: { rpc: { chain: { getHeader: header } } }, DEV_API_TIMEOUT_MS: 20000,
        scanBlockForTransactions: scanBlock || (async (n, { record = true } = {}) => {
            assert.equal(record, false, 'a page for a reader writes to the failure queue');
            const f = fault(n);
            if (f === 'hangs') await new Promise(() => {});
            // Amended 2026-12-27 (#281): `transient` follows the kind of fault; it used to follow the block number.
            return f ? { blockNumber: n, transactions: [], ok: false, transient: f === 'away' } : { blockNumber: n, transactions: chain.get(n) || [], ok: true };
        }),
        serverError: (res, e) => { if (e && e.code === 'ERR_ASSERTION') wrong.push(e); return res.status(500).json({ error: 'Internal error.' }); }
    };
    const wrong = [];
    new Function(...Object.keys(names), [bodyOf(SERVER, 'withTimeout'), 'async ' + bodyOf(SERVER, 'scanFinancialTransactions'), SERVER.slice(start, end)].join('\n'))(...Object.values(names));
    return async (url) => {
        let code = 200, body = null;
        const res = { status(c) { code = c; return res; }, set: () => res, json(b) { body = JSON.parse(JSON.stringify(b)); return res; } };
        await handler({ query: Object.fromEntries(new URL(url, 'http://x').searchParams), path: '/api/transactions/older' }, res);
        if (wrong.length) throw wrong[0];
        if (code !== 200) throw Object.assign(new Error(body.error), { status: code, code: body.code, block: body.block });
        return body;
    };
}
const soon = (p, ms = 3000) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error('no answer')), ms); })]).finally(() => clearTimeout(t)); };

describe('what a page answers when blocks cannot be read', () => {
    const chain = new Map([[100, [row(100)]], [95, [row(95)]], [90, [row(90)]], [40, [row(40)]]]);
    const ask = (read, q) => soon(read('/api/transactions/older?' + q));
    test('it ends above the first block it could not read, and the next page starts at that block', async () => {
        // Amended 2026-12-27 (#281): a hang or an unavailable node is BLOCK_NO_ANSWER, not BLOCK_UNREAD.
        for (const [kind, code] of [['refused', 'BLOCK_UNREAD'], ['hangs', 'BLOCK_NO_ANSWER'], ['away', 'BLOCK_NO_ANSWER']]) {
            const read = route(chain, 200, { fault: (n) => (n === 92 || n === 85 ? kind : null) });
            const a = await ask(read, 'beforeBlock=101');
            assert.deepEqual([a.transactions.map(r => r.block), a.nextBeforeBlock, a.scannedBlocks, a.resumeInBlock], [[100, 95], 93, 8, null], kind);
            await assert.rejects(ask(read, 'beforeBlock=93'), (e) => e.status === 503 && e.code === code && e.block === 92, kind);
            assert.deepEqual((await ask(read, 'beforeBlock=92')).transactions.map(r => r.block), [90], 'going on below it');
        }
    });
    test('the time runs out between batches: the cursor is after the last block read', async () => {
        // A clock of its own: on a busy machine the real one ran out a batch early.
        let time = 1000;
        const read = route(chain, 200, { clock: { now: () => time }, fault: (n) => { if (n === 60) time += SCAN_MS + 5; return null; } });
        const a = await ask(read, 'beforeBlock=101');
        assert.deepEqual([a.transactions.map(r => r.block), a.nextBeforeBlock, a.scannedBlocks], [[100, 95, 90], 51, 50]);
        assert.deepEqual((await ask(read, 'beforeBlock=51')).transactions.map(r => r.block), [40]);
    });
    test('a head that never comes ends the request too, blaming no block', async () => {
        await assert.rejects(ask(route(chain, 200, { header: () => new Promise(() => {}) }), 'beforeBlock=101'), (e) => e.status === 500 && !e.code);
    });
    test('the head and the scan together stay within 30 s, half of what the proxy waits', () => {
        const ms = ['TX_OLDER_HEAD_MS', 'TX_OLDER_SCAN_MS'].map(k => { const m = new RegExp(`const ${k} = ([\\d_]+);`).exec(SERVER); assert.ok(m, `no ${k}`); return Number(m[1].replace(/_/g, '')); });
        assert.ok(ms[0] + ms[1] <= 30000, String(ms));
    });
});

const ZERO = `0x${'0'.repeat(64)}`;

// The route over the real scan of one block, and a node that fails in one of these ways at block 95.
function node(state, ledger = []) {
    const AWAY = () => { throw new Error('WebSocket is not connected'); };
    const hang = () => new Promise(() => {});
    const fail = (message) => () => { throw Object.assign(new Error(message), /^-/.test(message) ? { code: parseInt(message, 10) } : {}); };
    const BUSY = fail('-32009: Server is busy, try again later'), GONE = fail('State already discarded');
    const events = { hangs: hang, away: AWAY, refused: fail('Unable to decode storage system.events'), busy: BUSY, limit: fail('[429]: Too Many Requests'), discarded: GONE }[state] || (async () => []);
    const stamp = { 'no time': AWAY, 'bad time': GONE, 'busy time': BUSY }[state] || (async () => NOW);
    const hashes = { 'no hash': AWAY, 'busy hash': BUSY, 'zero hash': () => ZERO, 'missing hash': () => null };
    const at = async (hash) => {
        if (hash !== '0x95') throw new Error('Unable to retrieve header and parent from supplied hash');
        return { query: { system: { events } } };
    };
    // `cached`: the events come from the cache and the api is gone by the time the timestamp is read.
    const names = {
        ...rpcErrors, globalApi: state === 'no api' || state === 'cached' ? null : { at, query: { timestamp: { now: { at: stamp } } } },
        eventsAtCache: { get: () => (state === 'cached' ? [] : undefined), set() {} }, getBlockHashCached: async () => (hashes[state] ? hashes[state]() : '0x95'), storedEventsFor: () => null, eventsReason: () => '',
        EVENTS_STRICT: true, db: { recordScanFailure: (...a) => ledger.push(a) }, deferTransientScan: (...a) => ledger.push(['deferred', ...a.slice(0, 2)]), console: { warn() {} }
    };
    return new Function(...Object.keys(names), ['getBlockTimestampAt', 'getEventsAtBlock', 'scanBlockForTransactions'].map(n => 'async ' + bodyOf(SERVER, n)).join('\n') + '\nreturn scanBlockForTransactions;')(...Object.values(names));
}

describe('which code the route answers', () => {
    const CODES = { hangs: 'BLOCK_NO_ANSWER', away: 'BLOCK_NO_ANSWER', 'no hash': 'BLOCK_NO_ANSWER', 'no time': 'BLOCK_NO_ANSWER', 'no api': 'BLOCK_NO_ANSWER', refused: 'BLOCK_UNREAD', 'bad time': 'BLOCK_UNREAD',
        busy: 'BLOCK_NO_ANSWER', limit: 'BLOCK_NO_ANSWER', 'busy time': 'BLOCK_NO_ANSWER', 'busy hash': 'BLOCK_NO_ANSWER', 'zero hash': 'BLOCK_NO_ANSWER', 'missing hash': 'BLOCK_NO_ANSWER', cached: 'BLOCK_NO_ANSWER', discarded: 'BLOCK_UNREAD' };
    for (const [state, code] of Object.entries(CODES)) {
        test(`${state}: ${code}`, async () => {
            const ledger = [];
            const read = route(new Map(), 200, { scanBlock: node(state, ledger) });
            await assert.rejects(soon(read('/api/transactions/older?beforeBlock=96')), (e) => e.status === 503 && e.code === code && e.block === 95);
            assert.deepEqual(ledger, [], 'a reader writes nothing to the failure queue');
        });
    }
    test('the indexer records a timestamp it could not read as before, whatever the reason', async () => {
        for (const state of ['no time', 'bad time', 'no api']) {
            const ledger = [];
            // With no api the events fail first, as a node that is away.
            assert.equal((await node(state, ledger)(95)).ok, false);
            assert.deepEqual(ledger, [state === 'no api' ? ['deferred', 'transactions', 95] : ['transactions', 95, 'block timestamp unavailable at this height (F-114)']], state);
        }
    });
});

describe('the indexer with a node in trouble, and a batch read that throws', () => {
    test('a busy node or a zero hash is recorded as before', async () => {
        const events = 'events could not be decoded at this height (F-006)';
        const rows = {
            busy: events, limit: events, 'zero hash': events, discarded: events,
            'busy time': 'block timestamp unavailable at this height (F-114)', cached: 'block timestamp unavailable at this height (F-114)',
            'busy hash': '-32009: Server is busy, try again later'
        };
        for (const [state, text] of Object.entries(rows)) {
            const ledger = [];
            assert.equal((await node(state, ledger)(95)).ok, false, state);
            assert.deepEqual(ledger, [['transactions', 95, text]], state);
        }
    });
    test('readBlocksWithin: a thrown error says whether it was the node', async () => {
        const busy = Object.assign(new Error('-32603: Internal error'), { code: -32603 });
        for (const [error, transient] of [[new Error('WebSocket is not connected'), true], [busy, true], [new Error('State already discarded'), false], [new Error('boom'), false]]) {
            assert.deepEqual(await paging.readBlocksWithin([95], async () => { throw error; }, 1000), [{ blockNumber: 95, transactions: [], ok: false, transient }], error.message);
        }
    });
});

describe('the cursor neither skips nor repeats a transfer', () => {
    const HEAD = 400;
    // Quiet stretches, single rows, twins (same parties and amount in one block) and one block of 230 transfers.
    const chain = () => {
        const m = new Map();
        for (let n = 3; n <= HEAD; n += 7) m.set(n, [row(n, 1), row(n, 2)]);
        m.set(200, Array.from({ length: 230 }, (_, i) => row(200, i)));
        m.set(395, [row(395, 1), row(395, 2, { amount: '1.5 PDEX' }), row(395, 3, { amount: '1.5 PDEX' })]);
        m.set(398, [row(398, 1), row(398, 2), row(398, 3)]);
        m.set(0, [row(0, 1)]);
        return m;
    };
    // Amended 2026-12-27 (#281): only a refused block can be in `never`; one that gets no answer is never passed over.
    // `never`: the blocks every read refuses. Their rows, and only theirs, are missing at the end, each named once.
    async function walk(t, { m = chain(), listed = 5, failOnce = false, fault, never = new Set(), midway = () => false } = {}) {
        assert.equal(typeof lib.mountTransactionsOlder, 'function', 'the page has no mount for the transactions list');
        const win = new Window({ url: 'http://localhost/' });
        t.after(() => win.happyDOM.close());
        const host = win.document.createElement('div');
        win.document.body.appendChild(host);
        const all = [...m.keys()].sort((a, b) => b - a).flatMap(n => m.get(n));
        const read = route(m, HEAD, { fault });
        const snapshot = all.slice(0, listed);
        let rows = snapshot.slice(), calls = 0, bar;
        const table = { setData() {}, setHooks() {} };
        const refresh = () => { rows = mergeRows({ local: rows, snapshot, keyOf: r => r.hash, rankOf: txRank, identityOf: txIdentity }); bar.update({ rows, total: null }); };
        bar = lib.mountTransactionsOlder({ host, table, rows, total: null, toRows: (r) => r, onRows: (r) => { rows = r; },
            fetchJson: async (url) => { calls++; if (failOnce && calls % 2) throw Object.assign(new Error('x'), { status: 500 }); return read(url); } });
        const button = host.querySelector('.js-older-btn'), named = [];
        for (let i = 0; i < 400 && button.style.display !== 'none'; i++) {
            button.click();
            if (midway()) refresh();
            for (let k = 0; k < 600 && button.getAttribute('aria-busy') === 'true'; k++) await new Promise(r => setTimeout(r, 2));
            assert.equal(button.getAttribute('aria-busy'), 'false', 'the page never answered');
            const said = /Block #([\d,]+) could not be read\. Skipped\./.exec(host.querySelector('.js-older-status').textContent);
            if (said) named.push(Number(said[1].replace(/,/g, '')));
            refresh();
        }
        assert.equal(button.style.display, 'none', 'the walk reached the end');
        const kept = new Set(snapshot.map(r => r.hash));
        assert.deepEqual(rows.map(r => r.hash).sort(), all.filter(r => kept.has(r.hash) || !never.has(r.block)).map(r => r.hash).sort());
        const lowest = snapshot[snapshot.length - 1].block;
        assert.deepEqual(named, [...never].filter(n => n <= lowest).sort((a, b) => b - a), 'each block passed over is named once');
        const done = host.querySelector('.js-older-done').textContent;
        assert.equal(done, named.length ? `No older transfers. ${named.length} block${named.length === 1 ? '' : 's'} could not be read.` : 'All transfers loaded');
    }
    test('from the list down to block 0, with a refresh after every page (the list cuts block 395 after its first twin)', (t) => walk(t));
    test('the same when every other request fails', (t) => walk(t, { failOnce: true }));
    test('a block the node could not read is asked for again, not passed over', (t) => {
        const seen = new Set();
        return walk(t, { fault: (n) => (n % 50 === 3 && !seen.has(n) && !!seen.add(n) ? 'refused' : null) });
    });
    test('blocks refused for ever, block 0 and neighbours among them, are passed over by name', (t) => {
        const never = new Set([395, 200, 101, 100, 0]);
        return walk(t, { never, fault: (n) => (never.has(n) ? 'refused' : null) });
    });
    for (let seed = 1; seed <= 12; seed++) {
        // Amended 2026-12-27 (#281): a hang or an unavailable node ends after a few tries, more than a refusal needs to
        // be passed over, and its rows arrive; only refused blocks are dead.
        test(`a random chain with refused, slow and dead blocks, and refreshes midway (seed ${seed})`, (t) => {
            let x = seed * 2654435761 >>> 0;
            const rnd = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
            const m = new Map(), left = new Map(), never = new Set(), kind = new Map();
            for (let n = HEAD; n >= 0; n--) {
                const c = rnd();
                if (c < 0.3) m.set(n, Array.from({ length: c < 0.01 ? 100 + Math.floor(rnd() * 150) : 1 + Math.floor(rnd() * 4) }, (_, i) => row(n, i, rnd() < 0.3 ? { amount: '1.5 PDEX' } : {})));
                const f = rnd();
                const pick = f < 0.06 ? rnd() : 0;   // drawn for every faulty block, so each seed keeps the chain it had
                if (f < 0.02) { never.add(n); kind.set(n, 'refused'); }
                else if (f < 0.06) {
                    kind.set(n, ['hangs', 'away', 'refused'][Math.floor(pick * 3)]);
                    left.set(n, 1 + Math.floor(rnd() * (kind.get(n) === 'refused' ? 2 : 5)));   // then it is read
                }
            }
            // A block is read once in the page that stops at or above it and again in the next, so its faults are spent page by page.
            const fault = (n) => { if (never.has(n)) return kind.get(n); const k = left.get(n) || 0; if (!k) return null; left.set(n, k - 1); return kind.get(n); };
            return walk(t, { m, listed: 1 + Math.floor(rnd() * 8), never, fault, midway: () => rnd() < 0.5 });
        });
    }
});

test('rows paged in are never trimmed: the shared cap lifts once paging starts', () => {
    const script = readRepo('script.js', import.meta.url);
    assert.equal((script.match(/cap: TX_ROW_CAP \+ olderTxRoom/g) || []).length, 2);
    // Amended 2026-12-24 (nav pages spec, competing blocks): live rows go in through lib/merge-rows.js, under the same cap.
    assert.match(script, /addLiveTxs\(transactions, live, TX_ROW_CAP \+ olderTxRoom\)/);
});
