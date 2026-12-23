// Load older under the Transactions table: the shared bar (lib/account-load-older.js) over GET /api/transactions/older.
// The page is the real index.html and script.js (test/helpers/full-page.js). The paging walk runs the real route and
// the real scan, lifted out of server.js, over a made-up chain, with the page's own mount on the other end.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { encodeAddress } from '@polkadot/util-crypto';
import { planTxPage } from '../lib/tx-paging.js';
import { mergeRows, txRank, txIdentity } from '../lib/merge-rows.js';
import { readRepo, bodyOf } from './helpers/source.js';
import { runPage } from './helpers/head-page.js';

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
        assert.match(text(docOf(P.full.dumps[2]).querySelector('.table-summary')), /^Showing 101.150 of 1,037 /);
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
const lib = await import('../lib/transactions-older.js').catch(() => ({}));

// The route's handler with the real scan over `chain`: Map(height -> rows). `flaky(n)` true: that block's read fails.
function route(chain, head, { flaky = () => false } = {}) {
    const start = SERVER.indexOf("app.get('/api/transactions/older'"), end = SERVER.indexOf('\n});', start) + 4;
    let handler = null;
    const names = {
        app: { get: (_, f) => { handler = f; } }, planTxPage, TX_SCAN_BATCH_SIZE: 25, TX_CACHE_LIMIT: 500, TX_INITIAL_SCAN_BLOCKS: 20000, TX_OLDER_SCAN_BLOCKS: 20000,
        requireRpc: () => true, chainScans: { older: () => () => {} }, readPositiveInteger: (v, d) => (Number(v) > 0 ? Number(v) : d), db: { withEventExtrinsic: (r) => r },
        globalApi: { rpc: { chain: { getHeader: async () => ({ number: { toNumber: () => head } }) } } },
        scanBlockForTransactions: async (n) => (flaky(n) ? { blockNumber: n, transactions: [], ok: false, transient: true } : { blockNumber: n, transactions: chain.get(n) || [], ok: true }),
        serverError: (res, e) => res.status(500).json({ error: 'Internal error.' })
    };
    new Function(...Object.keys(names), 'async ' + bodyOf(SERVER, 'scanFinancialTransactions') + '\n' + SERVER.slice(start, end))(...Object.values(names));
    return async (url) => {
        let code = 200, body = null;
        const res = { status(c) { code = c; return res; }, set: () => res, json(b) { body = JSON.parse(JSON.stringify(b)); return res; } };
        await handler({ query: Object.fromEntries(new URL(url, 'http://x').searchParams), path: '/api/transactions/older' }, res);
        if (code !== 200) throw Object.assign(new Error(body.error), { status: code });
        return body;
    };
}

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
    async function walk(t, { failOnce = false, flaky } = {}) {
        assert.equal(typeof lib.mountTransactionsOlder, 'function', 'the page has no mount for the transactions list');
        const win = new Window({ url: 'http://localhost/' });
        t.after(() => win.happyDOM.close());
        const host = win.document.createElement('div');
        win.document.body.appendChild(host);
        const m = chain(), all = [...m.keys()].sort((a, b) => b - a).flatMap(n => m.get(n));
        const read = route(m, HEAD, { flaky });
        // The list holds the newest 5 rows: it cuts block 395 after its first twin.
        const snapshot = all.slice(0, 5);
        assert.equal(snapshot[4].hash, row(395, 2).hash);
        let rows = snapshot.slice(), calls = 0, bar;
        const table = { setData() {}, setHooks() {} };
        const refresh = () => { rows = mergeRows({ local: rows, snapshot, keyOf: r => r.hash, rankOf: txRank, identityOf: txIdentity }); bar.update({ rows, total: null }); };
        bar = lib.mountTransactionsOlder({ host, table, rows, total: null, toRows: (r) => r, onRows: (r) => { rows = r; },
            fetchJson: async (url) => { calls++; if (failOnce && calls % 2) throw Object.assign(new Error('x'), { status: 500 }); return read(url); } });
        const button = host.querySelector('.js-older-btn');
        for (let i = 0; i < 60 && button.style.display !== 'none'; i++) {
            button.click();
            await new Promise(r => setTimeout(r, 5));
            refresh();
        }
        assert.equal(button.style.display, 'none', 'the walk reached the end');
        assert.deepEqual(rows.map(r => r.hash).sort(), all.map(r => r.hash).sort());
    }
    test('from the list down to block 0, with a refresh after every page', (t) => walk(t));
    test('the same when every other request fails', (t) => walk(t, { failOnce: true }));
    test('a block the node could not read is asked for again, not passed over', (t) => {
        const seen = new Set();
        return walk(t, { flaky: (n) => n % 50 === 3 && !seen.has(n) && !!seen.add(n) });
    });
});

test('rows paged in are never trimmed: the shared cap lifts once paging starts', () => {
    const script = readRepo('script.js', import.meta.url);
    assert.equal((script.match(/cap: TX_ROW_CAP \+ olderTxRoom/g) || []).length, 2);
    assert.match(script, /transactions\.length > TX_ROW_CAP \+ olderTxRoom/);
});
