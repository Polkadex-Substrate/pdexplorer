// The item pager on the lists of one account (#303, part B): the transfers of an account page and Recent transactions of
// My Account. The order, what is never written, the older rows with one way to read them, a return to the list as it was
// left, and a wallet that is switched or disconnected.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { encodeAddress } from '@polkadot/util-crypto';
import * as P from '../lib/item-pager.js';
import * as T from '../lib/account-transfers.js';
import { mountWalletRecentTx } from '../lib/wallet-recent-tx.js';
import { createItemPager } from '../lib/item-pager-view.js';
import { runPage, ACCOUNT, accountApi, INDEX_HTML } from './helpers/head-page.js';
import { readRepo, bodyOf } from './helpers/source.js';

const need = (o, name) => { assert.notEqual(o[name], undefined, `${name} is missing`); return o[name]; };
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const defer = () => { const d = {}; d.promise = new Promise((y, n) => { d.resolve = y; d.reject = n; }); return d; };
const hash = (n) => '0x' + n.toString(16).padStart(8, '0').repeat(8);
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const addr = (n) => 'es' + B58[n % 58] + 'q'.repeat(45);
const OTHER = addr(3);
// As the server sends them: `hash` is the id of the row, txHash that of the transaction.
const row = (n, over = {}) => ({ hash: `${hash(90000 + n)}-1`, txHash: hash(n + 1), extrinsicIndex: 1, eventIndex: 1, eventDerived: 1, block: 5000 - n, method: 'balances.Transfer', from: ACCOUNT, to: OTHER, amount: `${n + 1}.0000 PDEX`, numericAmount: n + 1, timestamp: 1e12 - n * 1000, status: n % 2 ? 'failed' : 'success', ...over });
const rows = (from, count) => Array.from({ length: count }, (_, i) => row(from + i));
const own = row(1, { txHash: null, extrinsicIndex: null });   // made by the chain itself: it links to its block
const txPath = (n) => `/tx/${5000 - n}/${hash(n + 1)}`, id = (n) => `${5000 - n}/${hash(n + 1)}`;
const snap = (list, n, list_, state = {}) => { assert.ok(P.LISTS[list], `no list ${list}`); return P.takeSnapshot({ list, path: txPath(n).slice(1), rows: list_, state: { address: ACCOUNT, ...state } }); };
const model = (s, n, over = {}) => P.pagerModel({ snapshot: s, kind: 'tx', id: id(n), ...over });
const LISTS = ['account-transfers', 'wallet-recent'];

describe('the order', () => {
    test('the rows with a transaction, each once; one that links to its block is none; the last one asks for older', () => {
        for (const list of LISTS) {
            const s = snap(list, 2, [row(0), own, row(2), row(2, { hash: 'again' }), row(3)]), m = model(s, 2);
            assert.deepEqual([m.prev.href, m.position, m.next.href], [txPath(0), '2 of 3', txPath(3)], list);
            assert.deepEqual([model(s, 3).next.more, model(s, 3).next.reason], [true, undefined]);
            for (const path of ['block/4999', 'account/' + OTHER]) assert.equal(P.takeSnapshot({ list, path, rows: [row(0), own], state: {} }), null);
        }
    });
    test('the link back is the page of that account', () => {
        const a = model(snap('account-transfers', 0, rows(0, 2)), 0), w = model(snap('wallet-recent', 0, rows(0, 2), { own: true }), 0), seen = model(snap('wallet-recent', 0, rows(0, 2), { own: false }), 0);
        assert.deepEqual([a.back.href, a.back.name, a.label], ['/account/' + ACCOUNT, 'Back to Account', 'Transfers list']);
        assert.deepEqual([w.back.href, w.back.name, w.label], [`/wallet/${ACCOUNT}?tab=activity`, 'Back to My Account', 'Recent transactions']);
        assert.deepEqual([seen.back.href, seen.back.text], [w.back.href, 'Account'], 'the account of someone else');
    });
});

describe('what is kept', () => {
    const box = () => { const m = new Map(); return { m, getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => m.delete(k) }; };
    test('in memory only; drop takes one list away and leaves the others', () => {
        const b = box(), s = P.createPagerStore({ storage: () => b }), [a, w] = LISTS.map(l => snap(l, 0, rows(0, 2)));
        const open = P.takeSnapshot({ list: 'blocks', path: 'block/9', rows: [{ number: 9, hash: hash(9) }], state: {} });
        for (const x of [open, a, w]) s.save(x, 0);
        const raw = b.m.get('pdex-pager-v1');
        assert.ok(!raw.includes(ACCOUNT) && !raw.includes(hash(1)));
        need(s, 'drop').call(s, 'wallet-recent');
        assert.deepEqual([s.get(w.id), s.get(a.id), s.get(open.id)], [null, a, open]);
        assert.equal(b.m.get('pdex-pager-v1'), raw);
    });
    test('transfers: a fresh first page is joined with the rows kept for that address, and with nothing across a gap', () => {
        const kept = need(T, 'createKeptTransfers')();
        const a = kept.open(ACCOUNT, rows(1, 3), 'c1');
        a.rows = rows(1, 6); a.next = 'c2';   // older ones were loaded
        const again = kept.open(ACCOUNT, rows(0, 3), 'c0');
        assert.deepEqual([again.rows.map(r => r.block), again.next], [rows(0, 7).map(r => r.block), 'c2']);
        assert.deepEqual([kept.open(OTHER, rows(3, 2), 'x').rows.length, kept.open(OTHER, [], null).rows.length], [2, 0], 'another address has its own');
        const gap = kept.open(ACCOUNT, rows(-20, 3), 'c9');
        assert.deepEqual([gap.rows.map(r => r.block), gap.next], [rows(-20, 3).map(r => r.block), 'c9']);
    });
    test('transfers: the table and the read belong to one address; only the last few are kept', async () => {
        const kept = need(T, 'createKeptTransfers')(), asked = [];
        const visit = (a) => Object.assign(kept.open(a, rows(0, 2), 'c'), { table: { getOrder: () => [a], getPlace: () => ({ page: 2 }) }, bar: { load: async (o) => { asked.push([a, o]); return { reason: 'end' }; } } });
        visit(ACCOUNT); visit(OTHER);
        assert.deepEqual(kept.table().getPlace(), { page: 2, address: OTHER });
        assert.deepEqual(kept.table({ address: ACCOUNT }).getOrder(), [ACCOUNT]);
        await kept.older({ address: ACCOUNT });
        assert.deepEqual(asked, [[ACCOUNT, { away: true }]]);
        for (const n of [10, 11, 12, 13]) visit(addr(n));
        assert.equal(kept.table({ address: ACCOUNT }), null);
        assert.equal((await kept.older({ address: ACCOUNT })).reason, 'failed');
        assert.equal(asked.length, 1);
        Object.assign(kept.open(addr(14), rows(0, 2), null), { table: {}, bar: undefined });   // everything is there: no bar
        assert.equal((await kept.older({ address: addr(14) })).reason, 'end');
    });
});

// The bar under the table, in a small page.
function bar({ answers, isCurrent = () => true } = {}) {
    const win = new Window({ url: 'https://explorer.test/', settings: { disableJavaScriptEvaluation: true } }), doc = win.document, w = { urls: [], kept: null };
    doc.body.innerHTML = '<div id="tab"></div>';
    w.tab = doc.getElementById('tab');
    w.table = { rows: rows(0, 2), setData(r) { this.rows = r; }, getInfo() { return { matched: this.rows.length, filtersActive: true }; }, setHooks() {} };
    w.bar = T.mountAccountLoadOlder(w.tab, { address: ACCOUNT, list: 'transactions', noun: 'transfers', table: w.table, rows: rows(0, 2), next: '4999:7', total: 9, isCurrent,
        onAppend: (all, next) => { w.kept = [all.length, next]; }, fetchJson: async (url) => { w.urls.push(url); const a = answers.shift(); if (a instanceof Error) throw a; return a; } });
    return w;
}
const URL_AT = (cursor) => `/api/account/${ACCOUNT}/history?list=transactions&before=${encodeURIComponent(cursor)}`;

describe('one way to read older transfers', () => {
    test('away from the page the bar still reads: the same request, the next cursor, the rows kept', async () => {
        let here = true;
        const w = bar({ isCurrent: () => here, answers: [{ rows: rows(2, 2), next: '4997:3' }, { rows: rows(4, 1), next: null }] });
        here = false; w.tab.remove();
        assert.deepEqual((({ reason, added, ended }) => [reason, added.length, ended])(await w.bar.load({ away: true })), ['added', 2, false]);
        assert.deepEqual((({ reason, ended }) => [reason, ended])(await w.bar.load({ away: true })), ['added', true]);
        assert.deepEqual([w.urls, w.kept], [[URL_AT('4999:7'), URL_AT('4997:3')], [5, null]]);
        assert.equal((await w.bar.load({ away: true })).reason, 'end');
    });
    test('a page or a search the reader left before it came is dropped and holds nothing', async () => {
        for (const press of ['.js-older-btn', '.js-older-search']) {
            let here = true; const d = defer();
            const w = bar({ isCurrent: () => here, answers: [d.promise, { rows: rows(2, 2), next: null }] });
            w.tab.querySelector(press).click(); here = false;
            assert.equal((await w.bar.load({ away: true })).reason, 'busy', press);
            d.resolve({ rows: rows(2, 2), next: '4997:3' }); await flush();
            assert.equal(w.kept, null);
            assert.equal((await w.bar.load({ away: true })).reason, 'added', press);
            assert.deepEqual(w.urls, [URL_AT('4999:7'), URL_AT('4999:7')]);
        }
    });
    test('too many requests says when; another failure is one, and the next press tries again', async () => {
        const w = bar({ answers: [Object.assign(new Error('slow'), { status: 429, retryAfter: '7' }), new Error('no'), { rows: rows(2, 1), next: null }] });
        assert.deepEqual(await w.bar.load({ away: true }), { reason: 'limited', seconds: 7 });
        assert.deepEqual(await w.bar.load({ away: true }), { reason: 'failed' });
        assert.equal((await w.bar.load({ away: true })).reason, 'added');
    });
});

// The view alone: a list of one account, whose table and read can be taken away.
async function view({ list = 'wallet-recent', older, table }) {
    const win = new Window({ url: 'https://explorer.test/x', settings: { disableJavaScriptEvaluation: true } }), doc = win.document, w = { win, doc, went: [], n: 0, gen: 0, shown: rows(0, 2) };
    doc.body.innerHTML = `<div class="page-section"><div id="${P.LISTS[list] ? P.LISTS[list].box : 'none'}"><a href="${txPath(1)}">x</a></div></div><div class="page-section"><div id="item"></div></div>`;
    const place = () => ({ sortKey: 'timestamp', sortDir: 'desc', address: ACCOUNT });
    w.table = { getOrder: (l) => (l || w.shown).slice(), getPlace: place };
    w.pager = createItemPager({ doc, win, generation: () => w.gen, depth: () => 1, confirmFn: () => {}, older: (...a) => { w.n++; w.args = a; return older(); }, tables: { [list]: table ? () => table(w) : () => w.table },
        navigate: (to, o = {}) => { w.gen++; w.went.push(to); win.history[o.replace ? 'replaceState' : 'pushState'](o.replace ? win.history.state : { pager: o.pager }, '', '/' + to); doc.getElementById('item').innerHTML = ''; w.pager.mount(doc.getElementById('item'), 'tx', to.slice(3)); } });
    w.press = async (s) => { const el = doc.querySelector(s); assert.ok(el, 'no ' + s); el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); await flush(); };
    w.next = () => w.press('[data-pager-step="next"]');
    w.live = () => doc.querySelector('.ui-pager-live')?.textContent;
    await w.press(`a[href="${txPath(1)}"]`);
    return w;
}

describe('the last row', () => {
    test('older ones are asked for with the list and its place, and the pager goes on', async () => {
        const w = await view({ older: async () => ({ reason: 'added', added: rows(2, 2) }) });
        await w.next();
        assert.deepEqual([w.went[1], w.args[0].address, w.args[1]], [txPath(2).slice(1), ACCOUNT, 'wallet-recent']);
    });
    test('rows that no longer reach the item, or a table that is gone, are not read on: they would not belong below it', async () => {
        for (const change of [(w) => { w.shown = rows(-30, 10); }, (w) => { w.table = null; }]) {
            const w = await view({ older: async () => ({ reason: 'added', added: rows(-20, 10) }) });
            change(w); await w.next();
            assert.deepEqual([w.n, w.went.length, w.live()], [0, 1, P.CUT]);
        }
    });
    test('the last page held no transaction of the list: that is the end', async () => {
        const w = await view({ older: async () => ({ reason: 'added', added: [own], ended: true }) });
        await w.next();
        assert.equal(w.live(), 'Last in list');
    });
    test('forgotten: the pager is gone at once, also when older rows arrive afterwards', async () => {
        const d = defer(), w = await view({ older: () => d.promise });
        await w.next();
        need(w.pager, 'forget').call(w.pager, 'wallet-recent');
        assert.equal(w.doc.querySelector('.ui-pager'), null);
        d.resolve({ reason: 'added', added: rows(2, 2) }); await flush();
        w.pager.mount(w.doc.getElementById('item'), 'tx', id(1));
        assert.deepEqual([w.doc.querySelector('.ui-pager'), w.went.length], [null, 1]);
    });
});

describe('My Account: the table, its place and its read', () => {
    const mount = (store, over = {}, opts = {}) => {
        const doc = new Window({ url: 'https://explorer.test/', settings: { disableJavaScriptEvaluation: true } }).document;
        doc.body.innerHTML = '<div><div id="t"></div></div>';
        const seen = { urls: [] };
        mountWalletRecentTx({ container: doc.getElementById('t'), store, live: true, data: { address: ACCOUNT, recentTransactions: rows(0, 3), recentTransactionsNext: '4998:3', recentTransactionsTotal: 9, ...over },
            fetchJson: async (u) => { seen.urls.push(u); return { rows: rows(3, 2), next: null }; }, isCurrent: opts.isCurrent || (() => true), ...(opts.live === false ? { live: false } : {}),
            buildTable: (r, place) => { seen.place = place; return { getOrder: (l = r) => l, getPlace: () => ({ sortKey: 'timestamp' }), setData() {}, getInfo: () => ({ matched: 0 }), setHooks() {} }; } });
        return seen;
    };
    const newStore = () => ({ address: null, rows: [], next: null });
    test('the read is that of the bar, for the address on screen only', async () => {
        const store = newStore(), seen = mount(store);
        assert.equal(need(store, 'table').address, ACCOUNT);
        assert.equal((await store.older()).reason, 'added');
        assert.deepEqual([seen.urls, store.rows.length], [[URL_AT('4998:3') + '&limit=50'], 5]);
        mount(store, { address: OTHER }, { live: false });
        assert.equal(store.table.address, OTHER);
        assert.equal((await store.older()).reason, 'failed', 'a copy from the cache has no cursor');
        assert.equal(seen.urls.length, 1);
        mount(store, { address: OTHER, recentTransactionsNext: null });
        assert.equal((await store.older()).reason, 'end');
    });
    test('a wallet that changed: nothing more is read into the list', async () => {
        const store = newStore(); let here = true;
        mount(store, {}, { isCurrent: () => here });
        need(store, 'older'); here = false;
        assert.equal((await store.older()).reason, 'stale');
        assert.equal(store.rows.length, 3);
    });
    test('the place it was left in is used once, and only for its own address', () => {
        const store = newStore(), place = { address: ACCOUNT, sortKey: 'amount' };
        store.place = place;
        assert.equal(mount(store, { address: OTHER }).place, null);
        store.place = place;
        assert.equal(mount(store).place, place);
        assert.equal(mount(store).place, null);
    });
});

// ── the real page ──
const page = async (s) => { const r = await runPage(s); assert.deepEqual(r.errors, []); return { ...r, dumps: r.dumps.filter(d => d !== '~') }; };
const TX = 'tx-details-container', ACC = 'account-details-container';
const SEEN = (box = TX) => ({ js: `[document.querySelector('#${box} .ui-pager-pos')?.textContent ?? null, location.pathname]` });
const BACK = (box = TX) => ({ js: `document.querySelector('#${box} :is(.ui-page-back, .ui-pager-back)')?.getAttribute('href') ?? null` });
const LIVE = { js: `document.querySelector('#${TX} .ui-pager-live')?.textContent ?? null` };
const next = { click: '.page-section:not([style*="none"]) [data-pager-step="next"]' }, LEN = { js: 'history.length' };
const KEYS = { js: `[sessionStorage.getItem('pdex-pager-v1'), JSON.stringify(history.state)]` };
const pick = (box, col, value) => ({ js: `(() => { const s = document.querySelector('#${box} [data-col="${col}"].table-col-filter'); s.value = '${value}'; s.dispatchEvent(new window.Event('change', { bubbles: true })); return '~'; })()` });
const go = (to) => ({ js: `(() => { const a = document.createElement('a'); a.href = '${to}'; document.querySelector('.app-container').append(a); a.click(); a.remove(); return '~'; })()` });
// The filter by its marked option: happy-dom reads the value of a select drawn as markup one option off.
const PLACE = (box, col) => ({ js: `[document.querySelector('#${box} [data-col="${col}"].table-col-filter option[selected]')?.value ?? '', Array.from(document.querySelectorAll('#${box} tbody a[href^="/tx/"]'), a => a.getAttribute('href')), location.pathname + location.search]` });
const link = (box, i) => ({ click: `#${box} tbody a[href^="/tx/"]`, nth: i });
const txs = Object.fromEntries(rows(0, 140).map(r => [`/api/extrinsic/${r.block}/${r.txHash}`, { hash: r.txHash, block: r.block, time: 1e12, event: 'x', from: ACCOUNT, to: OTHER, status: 'success', events: [] }]));
const account = (address, list, cursor = '4000:1', total = 200) => ({ ...accountApi()['/api/account/'], account: address, transactions: list, index: { next: { transactions: cursor }, totals: { transactions: total, events: 0 } } });
const TABLE = 'account-tx-table', WTABLE = 'wallet-recent-tx-table';
const older = (r) => r.fetched.filter(u => u.includes('/history?'));

describe('My Account: how long the table on screen is good for older rows (script.js)', () => {
    const SCRIPT = readRepo('script.js', import.meta.url);
    const world = () => {
        const doc = new Window({ url: 'https://explorer.test/', settings: { disableJavaScriptEvaluation: true } }).document;
        doc.body.innerHTML = '<div><div id="wallet-recent-tx-table"></div></div>';
        const urls = [], data = { address: ACCOUNT, recentTransactions: rows(0, 3), recentTransactionsNext: '4998:3', recentTransactionsTotal: 9 };
        const env = { document: doc, mountWalletRecentTx, fetchApiJson: async (u) => { urls.push(u); return { rows: rows(3, 2), next: null }; }, isSameAddress: (a, b) => a === b, getStoredWallet: () => ACCOUNT, isWalletRoute: () => true,
            readRouteFromLocation: () => 'wallet/' + ACCOUNT, makeTable: ({ rows: r }) => ({ getOrder: (l = r) => l, getPlace: () => ({}), setData() {}, getInfo: () => ({ matched: 0 }), setHooks() {} }) };
        const names = ['invalidateWalletFetch', 'walletRecentTable', 'mountWalletTxTable', 'refreshWalletDashboardFor'];
        // The quiet read draws the table with the rows it got, as lib/wallet-sections.js does when they changed.
        const w = new Function(...Object.keys(env), 'data', `let walletFetchGen = 0; const walletRecentStore = { address: null, rows: [], next: null }, walletSections = { refresh: async () => mountWalletTxTable(data, true) };
            ${names.map(n => bodyOf(SCRIPT, n)).join('\n')}
            return { store: walletRecentStore, ${names.join(', ')} };`)(...Object.values(env), data);
        w.mountWalletTxTable(data, true);
        return { ...w, urls };
    };
    test('a quiet refresh leaves it good, while it is read and after it is drawn', async () => {
        const w = world(), quiet = w.refreshWalletDashboardFor(ACCOUNT, true);
        assert.ok(w.walletRecentTable({ address: ACCOUNT }));
        await quiet;
        assert.ok(w.walletRecentTable({ address: ACCOUNT }));
        assert.equal((await w.store.older()).reason, 'added');
        assert.equal(w.urls.length, 1);
    });
    test('once another read of a dashboard began it is gone for a list opened from it, and still there for a click on it', () => {
        const w = world(); w.invalidateWalletFetch();
        assert.equal(w.walletRecentTable({ address: ACCOUNT }), null);
        assert.equal(w.walletRecentTable().getOrder().length, 3);
    });
});

describe('on the real page: the transfers of an account', () => {
    const accApi = (hist, first = rows(0, 120)) => ({ [`/api/account/${ACCOUNT}/history`]: hist, ['/api/account/' + ACCOUNT]: account(ACCOUNT, first), ['/api/account/' + OTHER]: account(OTHER, []), ...txs });
    test('filtered: Next is the row below, and past the last the older ones; Back is the table as it was, with them; nothing is written', async () => {
        const api = accApi({ __seq: [{ __status: 500, error: 'no answer' }, { rows: rows(120, 6), next: null }] });
        const r = await page({ path: 'account/' + ACCOUNT, api, steps: [pick(TABLE, 'status', 'failed'), { click: `#${TABLE} .table-showmore-btn` }, PLACE(TABLE, 'status'), link(TABLE, 58), SEEN(), BACK(), LEN, next, SEEN(), next, LIVE, SEEN(), { ...next, wait: 150 }, SEEN(), LEN, KEYS, { back: true }, { js: '1', wait: 60 }, PLACE(TABLE, 'status'), SEEN(ACC)] });
        const [left, a, href, len, last, failed, still, more, len2, [stored, state], , back, acc] = r.dumps;
        assert.deepEqual([left[0], left[1].length, left[1][0]], ['failed', 60, txPath(1)]);
        assert.deepEqual([a, href, last], [['59 of 60', txPath(117)], '/account/' + ACCOUNT, ['60 of 60', txPath(119)]]);
        assert.match(failed, /^Could not load older transactions/);
        assert.deepEqual([still, more, len2], [last, ['61 of 63', txPath(121)], len]);
        assert.deepEqual(older(r), [URL_AT('4000:1'), URL_AT('4000:1')]);
        assert.equal(stored, null);
        assert.ok(!state.includes(ACCOUNT) && !state.includes(hash(1)));
        assert.deepEqual([back[0], back[1].slice(0, 60), back[1].length > 60, back[2]], ['failed', left[1], true, left[2]]);
        assert.deepEqual(acc[0], null, 'a direct link to an account has no pager');
    });
    test('any other visit starts afresh; a block of the list opens without a pager', async () => {
        const r = await page({ path: 'account/' + ACCOUNT, api: { ...accApi({}, [row(0), own, row(2)]), '/api/block/4999': { hash: hash(1), date: 1e12, block: { header: { number: '4999' } } } }, steps: [pick(TABLE, 'status', 'success'), link(TABLE, 0), SEEN(), go('/account/' + ACCOUNT), PLACE(TABLE, 'status'), { click: `#${TABLE} a[href="/block/4999"]` }, { js: 'history.state && history.state.pager || null' }] });
        assert.deepEqual([r.dumps[0][0], r.dumps[1][0], r.dumps[2]], ['1 of 2', '', null]);
    });
    test('opened from Holders: Back twice is Holders, with the pager of the account intact between', async () => {
        const holders = [ACCOUNT, OTHER].map((address, i) => ({ rank: i + 1, address, name: ['Ann', 'Bob'][i], balance: 9, share: 1 }));
        const r = await page({ path: 'holders', api: { ...accApi({}, rows(0, 2)), '/api/holders': { holders, status: 'Synced' } }, steps: [{ click: `#holders-table tbody a[href="/account/${ACCOUNT}"]` }, SEEN(ACC), link(TABLE, 0), next, SEEN(), { back: true }, SEEN(ACC), BACK(ACC), { back: true }, { js: 'location.pathname' }] });
        assert.deepEqual(r.dumps, [['1 of 2', '/account/' + ACCOUNT], ['2 of 2', txPath(1)], ['1 of 2', '/account/' + ACCOUNT], '/holders', '/holders']);
    });
    test('the account it was opened from was stepped past: the link back still opens that account, not the one in its place', async () => {
        const holders = [ACCOUNT, OTHER].map((address, i) => ({ rank: i + 1, address, name: ['Ann', 'Bob'][i], balance: 9, share: 1 }));
        // happy-dom drops the entries ahead on a replace, a browser keeps them: the Forward is an entry with the same state.
        const keep = { js: `(window.__ahead = [history.state, location.pathname], '~')` }, forward = { js: `(history.pushState(window.__ahead[0], '', window.__ahead[1]), window.dispatchEvent(new window.Event('popstate')), '~')` };
        const r = await page({ path: 'help', api: { ...accApi({}, rows(0, 2)), '/api/holders': { holders, status: 'Synced' } }, steps: [go('/about'), go('/holders'), { click: `#holders-table tbody a[href="/account/${ACCOUNT}"]` }, link(TABLE, 0), keep, { back: true }, next, SEEN(ACC), forward, SEEN(), { click: '.page-section:not([style*="none"]) :is(.ui-page-back, .ui-pager-back)' }, { js: 'location.pathname' }] });
        assert.deepEqual(r.dumps, [['2 of 2', '/account/' + OTHER], ['1 of 2', txPath(0)], '/account/' + ACCOUNT]);
    });
    test('Next to another account, then Forward and Back: its table never opens with the filter of the first', async () => {
        const holders = [ACCOUNT, OTHER].map((address, i) => ({ rank: i + 1, address, name: ['Ann', 'Bob'][i], balance: 9, share: 1 }));
        // As above: the Forward is an entry with the same state.
        const keep = { js: `(window.__ahead = [history.state, location.pathname], '~')` }, forward = { js: `(history.pushState(window.__ahead[0], '', window.__ahead[1]), window.dispatchEvent(new window.Event('popstate')), '~')` };
        const theirs = rows(10, 3), api = { ...accApi({}, rows(0, 6)), ['/api/account/' + OTHER]: account(OTHER, theirs), '/api/holders': { holders, status: 'Synced' } };
        const prev = { click: '.page-section:not([style*="none"]) [data-pager-step="prev"]' }, wait = { js: `'~'`, wait: 60 };
        const r = await page({ path: 'holders', api, steps: [{ click: `#holders-table tbody a[href="/account/${ACCOUNT}"]` }, pick(TABLE, 'status', 'failed'), PLACE(TABLE, 'status'), link(TABLE, 0), keep, { back: true }, wait, PLACE(TABLE, 'status'),
            next, SEEN(ACC), PLACE(TABLE, 'status'), forward, SEEN(), { back: true }, wait, SEEN(ACC), PLACE(TABLE, 'status'),
            pick(TABLE, 'status', 'success'), link(TABLE, 0), keep, { back: true }, wait, PLACE(TABLE, 'status'), prev, SEEN(ACC), forward, { back: true }, wait, PLACE(TABLE, 'status')] });
        const all = ['', theirs.map((_, i) => txPath(10 + i)), '/account/' + OTHER];
        const [left, back, b, first, tx, again, second, own2, a, last] = r.dumps;
        assert.deepEqual([left[0], back], ['failed', left], 'its own list comes back as it was left');
        assert.ok(left[1].length > 0 && left[1].length < 6);
        assert.deepEqual([b, first], [['2 of 2', '/account/' + OTHER], all]);
        assert.deepEqual([tx[1], again], [left[1][0], ['2 of 2', '/account/' + OTHER]]);
        assert.deepEqual(second, all, 'the table of the other account has no filter of the first');
        assert.equal(own2[0], 'success');
        assert.deepEqual([a[1], last], ['/account/' + ACCOUNT, ['', rows(0, 6).map((_, i) => txPath(i)), '/account/' + ACCOUNT]], 'nor the first that of the other');
    });
    test('another account was opened meanwhile: older ones are still read for the account of the list', async () => {
        const r = await page({ path: 'account/' + ACCOUNT, api: accApi({ rows: rows(2, 1), next: null }, rows(0, 2)), steps: [link(TABLE, 1), go('/account/' + OTHER), { back: true }, SEEN(), { ...next, wait: 150 }, SEEN(), next, LIVE] });
        assert.deepEqual([r.dumps[0], r.dumps[1], r.dumps[2]], [['2 of 2', txPath(1)], ['3 of 3', txPath(2)], 'Last in list']);
        assert.deepEqual(older(r), [URL_AT('4000:1')]);
    });
    test('after a reload there is no pager', async () => {
        const r = await page({ path: txPath(0).slice(1), api: accApi({}), state: { pager: 'abc' }, steps: [BACK(), { js: `document.querySelector('#${TX} .ui-pager')` }] });
        assert.deepEqual(r.dumps, ['/transactions', null]);   // the page's own link back, no list
    });
});

describe('on the real page: Recent transactions of My Account', () => {
    const seed = { pdex_wallet_address: ACCOUNT, pdex_wallet_source: 'polkadot-js' };
    const payload = (address, list, cursor = '4997:1') => ({ address, identity: 'Test', balance: { total: '0', free: '0' }, staking: {}, rewards: {}, network: {}, recentTransactions: list, recentTransactionsNext: cursor, recentTransactionsTotal: 40 });
    const api = (hist = { rows: rows(4, 2), next: null }) => ({ [`/api/account/${ACCOUNT}/history`]: hist, ['/api/wallet/' + ACCOUNT]: payload(ACCOUNT, [row(0), own, row(2), row(3)]), ['/api/wallet/' + OTHER]: payload(OTHER, []), ...txs });
    const HOME = `wallet/${ACCOUNT}?tab=activity`, gone = { pdex_wallet_address: null, pdex_wallet_source: null, pdex_wallet_last_used: null, pdex_wallet_last_source: null };
    test('the rows link to their transactions; Next, older ones, and Back to the tab, the filter and the rows; nothing is written', async () => {
        const r = await page({ path: HOME, seed, api: api(), steps: [pick(WTABLE, 'direction', 'Sent'), PLACE(WTABLE, 'direction'), link(WTABLE, 1), SEEN(), BACK(), LEN, next, { ...next, wait: 150 }, SEEN(), LEN, KEYS, { back: true }, { js: '1', wait: 100 }, PLACE(WTABLE, 'direction')] });
        const [left, a, href, len, more, len2, [stored, state], , back] = r.dumps;
        assert.deepEqual(left, ['Sent', [0, 2, 3].map(txPath), '/' + HOME]);
        assert.deepEqual([a, href, more, len2], [['2 of 3', txPath(2)], '/' + HOME, ['4 of 5', txPath(4)], len]);
        assert.deepEqual(older(r), [URL_AT('4997:1') + '&limit=50']);
        assert.equal(stored, null);
        assert.ok(!state.includes(ACCOUNT));
        assert.deepEqual(back, ['Sent', [0, 2, 3, 4, 5].map(txPath), '/' + HOME]);
    });
    test('Disconnect, or another wallet, in this or another tab: the pager of the old list is gone, and nothing is read for it', async () => {
        const next1 = { js: `(document.querySelector('#${TX} [data-pager-step="next"]')?.click(), '~')` };
        for (const change of [{ storage: { ...gone, pdex_wallet_disconnected: '1' } }, { storage: { pdex_wallet_address: OTHER } }]) {
            const r = await page({ path: HOME, seed, api: api(), steps: [link(WTABLE, 2), BACK(), change, BACK(), SEEN(), next1, SEEN()] });
            assert.deepEqual(r.dumps, ['/' + HOME, '/transactions', [null, txPath(3)], [null, txPath(3)]]);
            assert.deepEqual(older(r), []);
        }
    });
    test('another dashboard was opened meanwhile, and its answer is late, fails, is drawn, or it is no address: nothing is asked for that would be dropped', async () => {
        const B = encodeAddress(new Uint8Array(32).fill(8), 88), said = 'Go back to the list for more', at = ['3 of 3', txPath(3)], seen = {}, wanted = {};
        for (const [name, to, answer] of [['late', B, { ...payload(B, []), __after: 5000 }], ['failed', B, { __status: 500, error: 'no answer' }], ['drawn', B, payload(B, [row(9)])], ['no address', 'nobody', {}]]) {
            const r = await page({ path: HOME, seed, api: { ...api(), ['/api/wallet/' + to]: answer }, steps: [link(WTABLE, 2), SEEN(), { ...go('/wallet/' + to), wait: 100 }, { js: 'location.pathname' }, { back: true }, SEEN(), next, LIVE, { ...next, wait: 100 }, LIVE, SEEN()] });
            seen[name] = [r.dumps, older(r).length];
            wanted[name] = [[at, '/wallet/' + to, at, said, said, at], 0];
        }
        assert.deepEqual(seen, wanted);
    });
    test('Next past the last row still reads older ones after the dashboard was read again', async () => {
        const r = await page({ path: HOME, seed, api: api(), steps: [link(WTABLE, 0), { back: true }, { js: `'~'`, wait: 100 }, link(WTABLE, 2), { ...next, wait: 150 }, SEEN()] });
        assert.deepEqual([r.dumps.at(-1), older(r)], [['4 of 5', txPath(4)], [URL_AT('4997:1') + '&limit=50']]);
    });
    test('the wallet changes while older ones load: they move nothing', async () => {
        const r = await page({ path: HOME, seed, api: api({ rows: rows(4, 2), next: null, __after: 250 }), steps: [link(WTABLE, 2), next, { storage: { pdex_wallet_address: OTHER } }, { js: '1', wait: 350 }, SEEN(), BACK()] });
        assert.deepEqual(r.dumps.slice(1), [[null, txPath(3)], '/transactions']);
    });
});

describe('the words', () => {
    test('the saved data page says that the lists of an account are never written', () => {
        const cell = INDEX_HTML.split('\n').find(l => l.includes('<td class="legal-cell"><code>pdex-pager-v1</code>'));
        assert.match(cell, /watchlist[^<]*transfers[^<]*account[^<]*never/i);
        const p = INDEX_HTML.split('\n').find(l => l.includes('We do not use <code>sessionStorage</code> for wallet state'));
        assert.match(p, /watchlist and [^<]*transfers[^<]*account/i);
        for (const l of [cell, p]) assert.doesNotMatch(l, /[\u2013\u2014]/);
    });
});
