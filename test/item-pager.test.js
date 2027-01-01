// The item pager (#301): Previous and Next on a page opened from a list. The pure part (lib/item-pager.js), the part that
// decides whether a page may be left (lib/item-pager-view.js, with the real lib/close-control.js), and the real page.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import * as UI from '../lib/ui-parts.js';
import { holdDialog, isDirty, DISCARD_MESSAGE } from '../lib/close-control.js';
import { runPage, parse, accountApi, ACCOUNT } from './helpers/head-page.js';
import { declsAt } from './helpers/phone-width.js';
import { tableWorld } from './helpers/table-world.js';
import { readRepo } from './helpers/source.js';

const load = (p) => import(p).catch((e) => { if (e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; });
const P = await load('../lib/item-pager.js');
const V = await load('../lib/item-pager-view.js');
const need = (o, name) => { assert.equal(typeof o[name], 'function', `${name} is missing`); return o[name]; };
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };

const hash = (n) => '0x' + n.toString(16).padStart(8, '0').repeat(8);
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const addr = (n) => 'es' + B58[Math.floor(n / 58)] + B58[n % 58] + 'q'.repeat(44);
const blockRows = (top, n) => Array.from({ length: n }, (_, i) => ({ number: top - i, hash: hash(top - i), timestamp: 1e12 - i * 12000, extrinsicsCount: 2, eventsCount: 3, authorName: 'A' }));
const txRow = (n, over = {}) => ({ hash: `${5000 - n}-${n}`, txHash: hash(n + 1), eventDerived: true, block: 5000 - n, method: 'balances.transfer', from: ACCOUNT, to: ACCOUNT, amount: `${n + 1}.00 PDEX`, numericAmount: n + 1, timestamp: 1e12 - n * 12000, status: 'success', ...over });
const DESC = { sortKey: 'number', sortDir: 'desc', colFilters: {}, globalSearch: '' };
const snap = (over = {}) => need(P, 'takeSnapshot')({ list: 'blocks', path: 'block/98', rows: blockRows(100, 5), state: DESC, ...over });
const txSnap = (n, at = 0, over = {}) => need(P, 'takeSnapshot')({ list: 'transactions', path: `tx/${5000 - at}/${hash(at + 1)}`, rows: Array.from({ length: n }, (_, i) => txRow(i)), state: {}, ...over });
const model = (o) => need(P, 'pagerModel')(o);

describe('what a click in a list keeps', () => {
    test('the rows as they stand, in order, with the state of the list', () => {
        const s = snap();
        assert.deepEqual([s.list, s.kind, s.ids, s.total, s.offset], ['blocks', 'block', ['100', '99', '98', '97', '96'], 5, 0]);
        assert.deepEqual(s.state, DESC);
        assert.ok(typeof s.id === 'string' && s.id);
        assert.notEqual(snap().id, s.id);
    });
    test('the hash of a block opens the same block', () => assert.equal(model({ snapshot: snap({ path: 'block/' + hash(98) }), kind: 'block', id: hash(98) }).position, '3 of 5'));
    test('a transaction that fills several rows is there once, a row without one is skipped', () => {
        const rows = [txRow(0), txRow(0, { hash: 'again' }), txRow(1, { txHash: null }), txRow(2)];
        const s = need(P, 'takeSnapshot')({ list: 'transactions', path: `tx/5000/${hash(1)}`, rows, state: {} });
        assert.deepEqual([s.ids, s.total], [[`5000/${hash(1)}`, `4998/${hash(3)}`], 2]);
    });
    test('a link to another kind of item keeps nothing', () => {
        for (const path of ['block/5000', 'account/' + ACCOUNT, 'transactions', '', 'tx/5000/nonsense']) assert.equal(txSnap(3, 0, { path }), null, path);
    });
});

describe('the neighbours', () => {
    const of = (m) => [m.prev.href || m.prev.reason, m.position, m.next.href || m.next.reason];
    test('Next is the row below, Previous the row above, and the names say which', () => {
        const m = model({ snapshot: snap({ rows: blockRows(13737777, 5), path: 'block/13737775' }), kind: 'block', id: '13737775' });
        assert.deepEqual(of(m), ['/block/13737776', '3 of 5', '/block/13737774']);
        assert.deepEqual([m.prev.name, m.next.name], ['Previous block, 13,737,776', 'Next block, 13,737,774']);
        assert.deepEqual([m.back.href, m.back.text, m.back.name, m.label], ['/blocks', 'Blocks', 'Back to Blocks', 'Blocks list']);
    });
    test('the ends: disabled with the reason', () => {
        const s = snap({ state: { ...DESC, sortDir: 'asc' }, rows: blockRows(100, 2).reverse(), path: 'block/99' });
        assert.deepEqual(of(model({ snapshot: s, kind: 'block', id: '99' })), ['First in list', '1 of 2', '/block/100']);
        const last = model({ snapshot: s, kind: 'block', id: '100' });
        assert.deepEqual([last.next.reason, last.next.name], ['Last in list', 'Next block, none. Last in list']);
    });
    test('blocks newest first carry on by number down to block 1; a filter or a search ends the list', () => {
        const at = (rows, state, id) => model({ snapshot: snap({ rows, state, path: 'block/' + id }), kind: 'block', id: String(id) }).next;
        assert.equal(at(blockRows(100, 5), DESC, 96).href, '/block/95');
        assert.equal(at(blockRows(3, 3), DESC, 1).reason, 'Last in list');
        assert.equal(at(blockRows(100, 5), { ...DESC, globalSearch: 'x' }, 96).reason, 'Last in list');
        assert.equal(at(blockRows(100, 5), { ...DESC, colFilters: { authorName: 'x' } }, 96).reason, 'Last in list');
        assert.equal(at(blockRows(100, 5), { ...DESC, colFilters: { authorName: '' } }, 96).href, '/block/95');
    });
    test('the last transaction asks for older ones, until there are none', () => {
        const s = txSnap(2, 1);
        const id = `4999/${hash(2)}`;
        const m = model({ snapshot: s, kind: 'tx', id });
        assert.deepEqual([m.next.more, m.next.reason], [true, undefined]);
        s.ended = true;
        assert.equal(model({ snapshot: s, kind: 'tx', id }).next.reason, 'Last in list');
    });
    test('a block by its link: the numbers either side, no position, all blocks', () => {
        const m = model({ kind: 'block', id: '100', head: 500 });
        assert.deepEqual([...of(m), m.back.text], ['/block/99', '', '/block/101', 'All blocks']);
        assert.equal(model({ kind: 'block', id: '1', head: 500 }).prev.reason, 'First block');
        assert.equal(model({ kind: 'block', id: '500', head: 500 }).next.reason, 'Newest block');
        assert.equal(model({ kind: 'block', id: '500', head: 0 }).next.href, '/block/501');
    });
    test('a transaction, a validator or a block hash alone has none, and an old list is never used', () => {
        assert.equal(model({ kind: 'tx', id: `5000/${hash(1)}` }), null);
        assert.equal(model({ kind: 'validator', id: addr(1) }), null);
        assert.equal(model({ kind: 'block', id: hash(1) }), null);
        assert.equal(model({ snapshot: txSnap(3), kind: 'tx', id: `7/${hash(99)}` }), null);
        assert.equal(model({ snapshot: snap(), kind: 'block', id: '7000' }).position, '');
    });
    test('a validator is named, or shortened when it has no name', () => {
        const rows = [{ address: addr(1), name: 'A <b>' }, { address: addr(2), name: 'Unknown' }, { address: addr(3) }];
        const s = need(P, 'takeSnapshot')({ list: 'validators', path: 'validator/' + addr(2), rows, state: {} });
        const m = model({ snapshot: s, kind: 'validator', id: addr(2) });
        assert.equal(m.prev.name, 'Previous validator, A <b>');
        assert.match(m.next.name, /^Next validator, es1.*…/);
    });
});

describe('what is stored', () => {
    const KEY = 'pdex-pager-v1';
    const box = (init = {}) => { const m = new Map(Object.entries(init)); return { m, getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => m.delete(k) }; };
    const store = (b) => need(P, 'createPagerStore')({ storage: () => b });
    test('the last three, read back after a reload', () => {
        const b = box(), s = store(b), all = [snap(), snap(), snap(), snap()];
        all.forEach(x => s.save(x, 0));
        assert.deepEqual([...b.m.keys()], [KEY]);
        const again = store(b);
        assert.equal(again.get(all[0].id), null);
        for (const x of all.slice(1)) assert.deepEqual(again.get(x.id).ids, x.ids);
    });
    test('at most 500 rows around the item on screen; the position holds; the cut is not called the end', () => {
        const b = box(), s = store(b), big = txSnap(1200, 600);
        s.save(big, 600);
        const back = store(b).get(big.id);
        assert.equal(back.ids.length, 500);
        const at = (i) => model({ snapshot: back, kind: 'tx', id: `${5000 - i}/${hash(i + 1)}` });
        assert.equal(at(600).position, '601 of 1,200');
        assert.match(at(back.offset).prev.reason, /Go back to the list for more/);
        assert.match(at(back.offset + 499).next.reason, /Go back to the list for more/);
        assert.equal(model({ snapshot: s.get(big.id), kind: 'tx', id: `${5000 - 900}/${hash(901)}` }).position, '901 of 1,200', 'this tab still has every row');
    });
    test('150 KB at most: the oldest go first, and a list that is too big alone is not written', () => {
        const b = box(), s = store(b);
        const wide = () => need(P, 'takeSnapshot')({ list: 'validators', path: 'validator/' + addr(0), rows: Array.from({ length: 500 }, (_, i) => ({ address: addr(i), name: '界'.repeat(40) })), state: {} });
        const all = [wide(), wide(), wide()];
        all.forEach(x => s.save(x, 0));
        assert.ok(Buffer.byteLength(b.m.get(KEY)) <= 150 * 1024, String(Buffer.byteLength(b.m.get(KEY))));
        assert.ok(store(b).get(all[2].id));
        assert.ok(s.get(all[0].id), 'memory still has it');
        const huge = snap({ state: { ...DESC, globalSearch: 'x'.repeat(160 * 1024) } });
        s.save(huge, 0);
        assert.ok(s.get(huge.id));
        assert.equal(store(b).get(huge.id), null);
        assert.ok(Buffer.byteLength(b.m.get(KEY) || '') <= 150 * 1024);
    });
    test('a write or a read that throws falls back to memory', () => {
        const s = store({ getItem() { throw new Error('blocked'); }, setItem() { throw new Error('full'); }, removeItem() { throw new Error('blocked'); } });
        const x = snap();
        s.save(x, 0);
        assert.equal(s.get(x.id).id, x.id);
        const t = need(P, 'createPagerStore')({ storage: () => { throw new Error('no storage'); } });
        t.save(x, 0);
        assert.equal(t.get(x.id).id, x.id);
    });
    test('garbled or foreign data is no list', () => {
        const good = JSON.parse(JSON.stringify(snap()));
        assert.ok(store(box({ [KEY]: JSON.stringify([{ ...good, id: 'a' }]) })).get('a'), 'the good one is read');
        for (const bad of [{ ids: ['javascript:1'] }, { list: 'constructor' }, { offset: -1 }, { total: 1 }, { state: { ...DESC, page: 2.5 } }, { state: { ...DESC, page: 1, shown: -50 } }])
            assert.equal(store(box({ [KEY]: JSON.stringify([{ ...good, id: 'a', ...bad }]) })).get('a'), null, JSON.stringify(bad));
        for (const raw of ['{', 'null', '7', '[null]', '[{"id":"a"}]']) assert.equal(store(box({ [KEY]: raw })).get('a'), null, raw);
        assert.equal(store(box()).get({}), null);
    });
});

describe('the markup and the look', () => {
    const html = (m) => need(UI, 'pagerHtml')(m);
    test('three steps in a nav, a position, and a status line; text is escaped', () => {
        const w = parse(html(model({ snapshot: snap(), kind: 'block', id: '98' }))), d = w.document, nav = d.querySelector('nav.ui-pager');
        assert.equal(nav.getAttribute('aria-label'), 'Blocks list');
        assert.deepEqual(Array.from(nav.querySelectorAll('a'), a => [a.getAttribute('href'), a.getAttribute('rel'), a.textContent.trim()]), [['/blocks', null, 'Blocks'], ['/block/99', 'prev', 'Previous'], ['/block/97', 'next', 'Next']]);
        assert.equal(nav.querySelector('.ui-pager-pos').textContent, '3 of 5');
        assert.equal(d.querySelector('p.ui-pager-live').getAttribute('role'), 'status');
        const bad = parse(html({ label: '"><i id=x>', back: { href: '/a"b', text: '<u>', name: 'n' }, prev: { reason: '<s>', name: '<s>' }, next: { href: '/z', name: '"<b>' }, position: '' }));
        assert.equal(bad.document.querySelectorAll('u, s, b, #x').length, 0);
        assert.equal(bad.document.querySelector('.ui-pager-pos'), null);
    });
    test('a disabled step has no link, can be reached and says why', () => {
        const a = parse(html(model({ kind: 'block', id: '1' }))).document.querySelector('[data-pager-step="prev"]');
        assert.deepEqual(['href', 'aria-disabled', 'role', 'tabindex', 'title', 'aria-label'].map(k => a.getAttribute(k)), [null, 'true', 'link', '0', 'First block', 'Previous block, none. First block']);
    });
    test('on a phone: 44 by 44, icons only; no pink and no inline style', () => {
        for (const w of [375, 320]) {
            assert.equal(declsAt('.ui-pager .ui-action', w)['min-width'], '44px');
            assert.equal(declsAt('.ui-pager .ui-action > span', w).display, 'none');
        }
        assert.equal(declsAt('.ui-action', 320)['min-height'], '44px');
        assert.doesNotMatch(html(model({ kind: 'block', id: '5' })), /style=/);
        const css = readRepo('styles.css', import.meta.url);
        assert.doesNotMatch((css.match(/^[^\n]*\.ui-pager[^\n]*$/gm) || ['--brand-primary']).join('\n'), /--brand-primary|#e6007a/i);
    });
});

describe('the list gives its order and its place', () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({ n: i }));
    const cfg = { rows, columns: [{ key: 'n', label: 'N', sort: (a, b) => a.n - b.n, searchable: true }], defaultSort: { key: 'n', dir: 'desc' }, pagination: { pageSize: 50, showMoreMax: 100 } };
    test('every page, sorted and filtered; a page and a filter survive a rebuild', () => {
        const w = tableWorld(), t = w.table(cfg);
        need(t, 'getOrder');
        assert.deepEqual([t.getOrder().length, t.getOrder()[0].n], [300, 299]);
        assert.deepEqual(t.getOrder([{ n: 3 }, { n: 9 }]).map(r => r.n), [9, 3]);
        w.q('.table-pagebtn[data-page="3"]').click();
        const place = t.getPlace();
        assert.deepEqual([place.page, place.sortKey, place.sortDir], [3, 'n', 'desc']);
        const again = tableWorld(), u = again.table({ ...cfg, state: place });
        assert.equal(u.getPlace().page, 3);
        assert.equal(again.col(0)[0], '199');
        const found = tableWorld().table({ ...cfg, state: { ...place, page: 1, globalSearch: '29' } });
        assert.deepEqual(found.getOrder().map(r => r.n), [299, 298, 297, 296, 295, 294, 293, 292, 291, 290, 229, 129, 29]);
        assert.equal(found.getPlace().globalSearch, '29');
    });
    test('the rows shown with Show more survive too', () => {
        const w = tableWorld(), few = { ...cfg, rows: rows.slice(0, 90) }, t = w.table(few);
        need(t, 'getPlace');
        w.q('.table-showmore-btn').click();
        const again = tableWorld(); again.table({ ...few, state: t.getPlace() });
        assert.equal(again.qa('tbody tr').length, 90);
    });
});

// The view on a small page: a list, an item page, a dialog. navigate() is recorded and draws what script.js would.
function world({ list = 'transactions', n = 3, older, depth = 1 } = {}) {
    const win = new Window({ url: 'https://explorer.test/' + list, settings: { disableJavaScriptEvaluation: true } }), doc = win.document;
    const ids = { transactions: 'full-transactions-table', blocks: 'full-blocks-table', validators: 'validators-table' };
    doc.body.innerHTML = `<div class="page-section"><div id="${ids[list]}"></div></div><div class="page-section"><div id="item"></div><textarea></textarea><button id="busy"></button></div><div class="modal" id="m"><button id="sign"></button></div>`;
    const w = { win, doc, went: [], asked: [], gen: 0, back: 0, rows: list === 'blocks' ? blockRows(100, n) : Array.from({ length: n }, (_, i) => txRow(i)) };
    win.history.back = () => { w.back++; };
    w.q = (s) => doc.querySelector(s);
    const kind = list === 'blocks' ? 'block' : 'tx';
    const navigate = (to, o = {}) => {
        w.gen++; w.went.push([to, !!o.replace]);
        const st = o.replace ? win.history.state : { scrollKey: 'k' + w.gen };
        if (o.pager) st.pager = o.pager;
        win.history[o.replace ? 'replaceState' : 'pushState'](st, '', '/' + to);
        if (to === list) return;
        w.q('#item').innerHTML = '<p>Fetching</p>';
        w.pager.mount(w.q('#item'), kind, to.replace(/^(block|tx)\//, ''));
    };
    w.pager = need(V, 'createItemPager')({ doc, win, generation: () => w.gen, depth: () => depth, navigate, head: () => 100, older,
        confirmFn: (m) => { w.asked.push(m); return new Promise(r => { w.reply = r; }); },
        tables: { [list]: () => ({ getOrder: (l) => (l || w.rows).slice(), getPlace: () => ({ ...DESC, page: 2, ...w.place }) }) } });
    w.press = async (s, o = {}) => { const el = w.q(s); assert.ok(el, 'no ' + s); const e = new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...o }); el.dispatchEvent(e); await flush(); return e; };
    w.open = async (i, o) => { const r = w.rows[i]; w.q('#' + ids[list]).innerHTML = `<a href="/${kind === 'block' ? 'block/' + r.number : `tx/${r.block}/${r.txHash}`}"><i></i></a><a class="other" href="/account/x">x</a>`; return w.press('#' + ids[list] + ' a i', o); };
    w.live = () => w.q('.ui-pager-live').textContent;
    w.pos = () => (w.q('.ui-pager-pos') || {}).textContent;
    w.step = (k) => w.press(`[data-pager-step="${k}"]`);
    return w;
}

describe('a click in a list and a move', () => {
    test('the row opens with its list; a refresh after the click changes no neighbour; a move replaces the entry and keeps the list', async () => {
        const w = world();
        await w.open(0);
        assert.deepEqual(w.went, [[`tx/5000/${hash(1)}`, false]]);
        const id = w.win.history.state.pager, len = w.win.history.length;
        w.rows.unshift(txRow(-1, { txHash: hash(77), block: 6000 }));
        await w.step('next');
        assert.deepEqual(w.went[1], [`tx/4999/${hash(2)}`, true]);
        assert.deepEqual([w.pos(), w.win.history.state.pager, w.win.history.length], ['2 of 3', id, len]);
        await w.step('prev');
        assert.equal(w.pos(), '1 of 3');
        assert.equal(w.q('[data-pager-step="prev"]').getAttribute('aria-disabled'), 'true');
    });
    test('a new tab, a right button or a link to something else is left alone', async () => {
        const w = world();
        for (const o of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }]) assert.equal((await w.open(0, o)).defaultPrevented, false);
        assert.equal((await w.press('.other')).defaultPrevented, false);
        await w.open(0);
        assert.equal((await w.press('[data-pager-step="next"]', { metaKey: true })).defaultPrevented, false);
        assert.equal(w.went.length, 1);
    });
    test('the head and the pager are drawn before the answer, and the focus is on the pressed step after it', async () => {
        const w = world();
        await w.open(0); await w.step('next');
        assert.match(w.q('#item .list-header h1').textContent, /^Tx: 0x/);
        assert.ok(w.q('#item .list-header .ui-pager ~ .close-control'));
        assert.equal(w.doc.activeElement.getAttribute('data-pager-step'), 'next');
        w.q('#item').innerHTML = '<div class="list-header"><h1>B</h1><a class="close-control" data-close-detail="transactions"></a></div>';
        w.pager.mount(w.q('#item'), 'tx', `4999/${hash(2)}`);
        assert.equal(w.doc.activeElement.getAttribute('data-pager-step'), 'next');
        assert.equal(w.doc.querySelectorAll('.ui-pager').length, 1);
    });
    test('Enter on a disabled step says why; at the end the focus goes to the other step', async () => {
        const w = world({ n: 2 });
        await w.open(1); await w.step('prev');
        assert.equal(w.doc.activeElement.getAttribute('data-pager-step'), 'next');
        w.q('[data-pager-step="prev"]').dispatchEvent(new w.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await flush();
        assert.deepEqual([w.live(), w.went.length], ['First in list', 2]);
    });
    test('the link back: the browser goes back when this tab opened the item, else the list opens in its place', async () => {
        const w = world(); await w.open(0); await w.press('.ui-pager-back');
        assert.deepEqual([w.back, w.went.length], [1, 1]);
        const r = world({ depth: 0 }); await r.open(0); await r.press('.ui-pager-back');
        assert.deepEqual([r.back, r.went[1]], [0, ['transactions', false]]);
        assert.equal(r.pager.takeState('transactions').page, 2);
        assert.equal(r.pager.takeState('transactions'), undefined, 'once');
    });
});

describe('no move while something is being signed', () => {
    const blocked = (w) => {
        assert.equal(w.went.length, 1, 'it moved');
        assert.equal(w.live(), 'Finish signing first');
        for (const k of ['prev', 'next']) assert.deepEqual([w.q(`[data-pager-step="${k}"]`).getAttribute('aria-disabled'), w.q(`[data-pager-step="${k}"]`).getAttribute('href')], ['true', null]);
    };
    test('a busy submit on the page; free again, the same press moves', async () => {
        const w = world(); await w.open(1);
        w.q('#busy').setAttribute('aria-busy', 'true');
        await w.step('next'); blocked(w);
        w.q('#busy').setAttribute('aria-busy', 'false');
        await flush();
        assert.ok(w.q('[data-pager-step="next"]').getAttribute('href'));
        await w.step('next');
        assert.equal(w.went.length, 2);
    });
    test('the steps are off as soon as the button is busy, before a press', async () => {
        const w = world(); await w.open(1);
        w.q('#busy').setAttribute('aria-busy', 'true'); await flush();
        assert.equal(w.q('[data-pager-step="next"]').getAttribute('aria-disabled'), 'true');
    });
    test('a busy submit in an open dialog, and a dialog held for the wallet, also when it was closed', async () => {
        const w = world(); await w.open(1);
        w.q('#m').style.display = 'flex'; w.q('#sign').setAttribute('aria-busy', 'true');
        await w.step('next'); blocked(w);
        const h = world(); await h.open(1);
        const hold = holdDialog(h.q('#m'));
        try { await h.step('next'); blocked(h); } finally { hold.end(); }
        await h.step('next');
        assert.equal(h.went.length, 2);
    });
    test('a busy button elsewhere does not redraw steps that are off for another reason', async () => {
        const w = world({ list: 'blocks', n: 1 });
        w.place = { sortDir: 'asc' }; await w.open(0);
        const bar = w.q('.ui-pager');
        assert.ok(!w.q('[data-pager-step][href]'));
        w.q('#full-blocks-table').setAttribute('aria-busy', 'true'); await flush();
        assert.ok(w.q('.ui-pager') === bar, 'it was drawn again');
    });
    test('the search for a moved transaction only reads', () => assert.match(readRepo('lib/tx-page-view.js', import.meta.url), /id="tx-recover-btn"[^>]* data-busy-read/));
    test('a button that only reads does not stop a move', async () => {
        const w = world(); await w.open(1);
        w.q('#busy').setAttribute('data-busy-read', ''); w.q('#busy').setAttribute('aria-busy', 'true');
        await w.step('next');
        assert.equal(w.went.length, 2);
    });
});

describe('typed text', () => {
    const typed = async (o) => { const w = world(o); await w.open(1); const t = w.q('textarea'); t.value = 'my words'; t.dataset.draft = '1'; w.t = t; return w; };
    test('Next asks with the shared words; declining keeps the page and the text', async () => {
        const w = await typed(); await w.step('next');
        assert.deepEqual([w.asked, w.went.length], [[DISCARD_MESSAGE], 1]);
        w.reply(false); await flush();
        assert.deepEqual([w.went.length, w.t.value, isDirty(w.t.parentElement)], [1, 'my words', true]);
    });
    test('text typed in an open dialog is asked about too', async () => {
        const w = world(); await w.open(1);
        w.q('#m').insertAdjacentHTML('beforeend', '<textarea id="in"></textarea>'); w.q('#m').style.display = 'flex';
        w.q('#in').value = 'my words'; w.q('#in').dataset.draft = '1';
        await w.step('next');
        assert.deepEqual([w.asked, w.went.length], [[DISCARD_MESSAGE], 1]);
        w.reply(false); await flush();
        assert.deepEqual([w.went.length, w.q('#in').value], [1, 'my words']);
    });
    test('accepting moves once, also after two presses', async () => {
        const w = await typed(); await w.step('next'); await w.step('next');
        assert.equal(w.asked.length, 1);
        w.reply(true); await flush();
        assert.deepEqual([w.went.length, w.pos()], [2, '3 of 3']);
    });
    test('signing that started, or a page that was left, during the question: no move', async () => {
        const w = await typed(); await w.step('next');
        w.q('#busy').setAttribute('aria-busy', 'true'); w.reply(true); await flush();
        assert.equal(w.went.length, 1);
        const l = await typed(); await l.step('next');
        l.gen++; l.reply(true); await flush();
        assert.equal(l.went.length, 1);
    });
    test('the link back asks too', async () => {
        const w = await typed(); await w.press('.ui-pager-back');
        assert.deepEqual([w.asked.length, w.back], [1, 0]);
        w.reply(true); await flush();
        assert.equal(w.back, 1);
    });
});

describe('older transactions', () => {
    const later = () => { let go; const p = new Promise(r => { go = r; }); return { p, go }; };
    test('the last row loads older ones, adds them and moves; a second press while it loads asks once', async () => {
        const d = later(); let n = 0;
        const w = world({ older: () => { n++; return d.p; } });
        await w.open(2); await w.step('next'); await w.step('next');
        assert.deepEqual([n, w.went.length, w.live()], [1, 1, 'Loading older transactions…']);
        d.go({ reason: 'added', added: [txRow(1), txRow(3), txRow(4)] }); await flush();
        assert.deepEqual([w.went.length, w.pos()], [2, '4 of 5']);
    });
    test('failed, limited or nothing new: it says so, stays, and the next press tries again; the end is the end', async () => {
        const answers = [{ reason: 'failed' }, { reason: 'limited', seconds: 7 }, { reason: 'added', added: [] }, { reason: 'end' }];
        const w = world({ older: async () => answers.shift() });
        await w.open(2);
        for (const said of [/^Could not load older transactions\. Press Next to try again\.$/, /^Too many requests\. Try again in 7 seconds\.$/, /Press Next to look further\.$/, /^Last in list$/]) {
            await w.step('next');
            assert.match(w.live(), said);
            assert.equal(w.went.length, 1);
        }
        assert.equal(w.q('[data-pager-step="next"]').getAttribute('aria-disabled'), 'true');
    });
    test('a throw is a failure; a page left meanwhile, or signing that started, is not moved', async () => {
        const t = world({ older: async () => { throw new Error('x'); } }); await t.open(2); await t.step('next');
        assert.match(t.live(), /^Could not load/);
        for (const upset of [(w) => { w.gen++; }, (w) => w.q('#busy').setAttribute('aria-busy', 'true')]) {
            const d = later(), w = world({ older: () => d.p });
            await w.open(2); await w.step('next'); upset(w);
            d.go({ reason: 'added', added: [txRow(3)] }); await flush();
            assert.equal(w.went.length, 1);
        }
    });
    test('older ones that arrive after a step to another item move nothing', async () => {
        const d = later(), w = world({ older: () => d.p });
        await w.open(2); await w.step('next'); await w.step('prev');
        d.go({ reason: 'added', added: [txRow(3)] }); await flush();
        assert.deepEqual([w.went.length, w.pos()], [2, '2 of 3']);
    });
    test('older ones that arrive when the reader is back on the last row: the page says so no longer, and shows them', async () => {
        const d = later(), w = world({ older: () => d.p });
        await w.open(2); await w.step('next'); await w.step('prev'); await w.step('next'); await w.step('next');
        assert.equal(w.live(), 'Loading older transactions…');
        const went = w.went.length;
        d.go({ reason: 'added', added: [txRow(3)] }); await flush();
        assert.deepEqual([w.went.length, w.pos(), w.live()], [went, '3 of 4', '']);
        await w.step('next');
        assert.equal(w.pos(), '4 of 4');
    });
    test('typed text is asked about when the older ones are there, not before: a failed load leaves it marked', async () => {
        const answers = [{ reason: 'failed' }, { reason: 'added', added: [txRow(3)] }], w = world({ older: async () => answers.shift() });
        await w.open(2);
        const t = w.q('textarea'); t.value = 'my words'; t.dataset.draft = '1';
        await w.step('next');
        assert.deepEqual([w.asked.length, isDirty(t.parentElement)], [0, true]);
        assert.match(w.live(), /^Could not load/);
        await w.step('next');
        assert.deepEqual([w.asked, w.went.length], [[DISCARD_MESSAGE], 1]);
        w.reply(false); await flush();
        assert.deepEqual([w.went.length, isDirty(t.parentElement), w.pos()], [1, true, '3 of 4']);
    });
    test('a list that was filtered or sorted in another way since the click adds nothing to this order', async () => {
        for (const place of [{ globalSearch: 'x' }, { sortDir: 'asc' }, { colFilters: { method: 'x' } }]) {
            let n = 0;
            const w = world({ older: async () => { n++; return { reason: 'added', added: [txRow(3)] }; } });
            await w.open(2); w.place = place; await w.step('next');
            assert.deepEqual([n, w.went.length, w.live()], [0, 1, 'Go back to the list for more']);
            w.place = { page: 1, colFilters: { method: '' } }; await w.step('next');
            assert.deepEqual([n, w.went.length], [1, 2]);
        }
    });
    test('blocks past the end of the list carry on by number', async () => {
        const w = world({ list: 'blocks', n: 2 });
        await w.open(1); await w.step('next'); await w.step('next');
        assert.deepEqual(w.went.slice(1).map(x => x[0]), ['block/98', 'block/97']);
    });
});

// ── the real page ──
const blockApi = (rows, over = {}) => ({ '/api/blocks': { blocks: rows, status: 'Synced' }, ...over, ...Object.fromEntries(rows.filter(r => !over['/api/block/' + r.number]).map(r => ['/api/block/' + r.number, { hash: r.hash, date: 1e12, block: { header: { number: r.number.toLocaleString('en-US') } } }])) });
const txAnswer = (r) => ({ hash: r.txHash, block: r.block, time: 1e12, event: 'balances.transfer', from: r.from, to: r.to, status: 'success', events: [] });
const txUrl = (r) => `/api/extrinsic/${r.block}/${r.txHash}`;
const txApi = (rows, over = {}) => ({ ...over, '/api/transactions': { transactions: rows, status: 'Synced', latestScannedBlock: 5000, oldestScannedBlock: 4000, scannedBlocks: 1000, totalCount: 50, backfillComplete: true }, ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => txRow(i)).filter(r => !over[txUrl(r)]).map(r => [txUrl(r), txAnswer(r)])) });
const validators = Array.from({ length: 3 }, (_, i) => ({ address: addr(i + 1), name: 'Val ' + (i + 1), totalStake: 900 - i, ownStake: 1, commission: 5, nominators: 1 }));
const valAnswer = (v) => ({ address: v.address, controller: v.address, identity: v.name, history: [], triggers: [], scorecard: null, payouts: null });
const valApi = (over = {}) => ({ ...over, ...Object.fromEntries(validators.filter(v => !over['/api/validator/' + v.address]).map(v => ['/api/validator/' + v.address, valAnswer(v)])), '/api/validators': { validators, status: 'Synced' } });
const SEEN = (box) => ({ js: `[document.querySelector('#${box} h1')?.textContent.replace(/\\s+/g, ' ').trim(), document.title, document.querySelector('#${box} .ui-pager-pos')?.textContent, location.pathname]` });
const next = { click: '.page-section:not([style*="none"]) [data-pager-step="next"]' }, LEN = { js: 'history.length' };
const BLOCK = 'block-details-container', TX = 'tx-details-container', VAL = 'validator-details-container';
const row = (table, kind, i) => ({ click: `#${table} tbody a[href^="/${kind}/"]`, nth: i });
const blockRow = (i) => ({ click: '#full-blocks-table tbody td:first-child a', nth: i }), txRowAt = (i) => row('full-transactions-table', 'tx', i), valRow = (i) => row('validators-table', 'validator', i);
const page = async (s) => { const r = await runPage(s); assert.deepEqual(r.errors, []); return r; };

describe('on the real page', () => {
    test('blocks sorted oldest first: row 3 is 3 of 60, Next is row 4, 51 follows 50; ten moves and one Back are the list as it was', async () => {
        const sort = { click: '#full-blocks-table th[data-col="number"] button' };
        const order = { js: `[...Array.from(document.querySelectorAll('#full-blocks-table tbody tr td:first-child'), e => e.textContent.trim()).slice(0, 3), document.querySelectorAll('#full-blocks-table tbody tr').length]` };
        const r = await page({ path: 'blocks', api: blockApi(blockRows(9060, 60)), scrollLog: true, steps: [sort, sort, { click: '#full-blocks-table .table-showmore-btn' }, order, { setScroll: 700 }, blockRow(2), SEEN(BLOCK), LEN, next, SEEN(BLOCK),
            ...Array(9).fill(next), LEN, SEEN(BLOCK), { js: `document.activeElement.getAttribute('data-pager-step')` }, { back: true }, order, { js: 'window.scrollY' }, blockRow(49), next, SEEN(BLOCK)] });
        const [before, first, len, second, len2, tenth, focus, after, y, past] = r.dumps;
        assert.deepEqual(before, ['9001', '9002', '9003', 60]);
        assert.deepEqual(first.slice(2), ['3 of 60', '/block/9003']);
        assert.deepEqual([second[0], second[2], second[3]], ['Block 9,004', '4 of 60', '/block/9004']);
        assert.match(second[1], /9,?004/);
        assert.deepEqual([len2, tenth[3], focus], [len, '/block/9013', 'next']);
        assert.deepEqual([after, y], [before, 700]);
        assert.deepEqual(past.slice(2), ['51 of 60', '/block/9051']);
    });
    // Opened by plain links, as before the pager: the guard is not the pager's.
    const lateCase = async (what, path, box, from, api) => {
        const go = (to) => ({ js: `(() => { const a = document.createElement('a'); a.href = '${to}'; document.querySelector('.app-container').append(a); a.click(); a.remove(); })()` });
        const r = await page({ path: 'help', api, steps: [go(from), go(path), { js: '1', wait: 500 }, { js: `[document.querySelector('#${box}').textContent.replace(/\\s+/g, ' '), document.title]` }] });
        return r.dumps.at(-1);
    };
    test('a late answer, or a late failure, for one block draws nothing over the next, and leaves the title', async () => {
        const slow = { hash: hash(9001), date: 1e12, block: { header: { number: '9,001' } }, __after: 250 };
        for (const late of [slow, { __status: 500, error: 'overdue', __after: 250 }]) {
            const [body, title] = await lateCase('block', '/block/9002', BLOCK, '/block/9001', blockApi(blockRows(9003, 3), { '/api/block/9001': late }));
            assert.match(body, /9,002/); assert.doesNotMatch(body, /9,001|overdue/); assert.match(title, /9,002/);
        }
    });
    test('the same for a transaction', async () => {
        const [a, b] = [txRow(0), txRow(1)];
        for (const late of [{ ...txAnswer(a), __after: 250 }, { __status: 500, error: 'overdue', __after: 250 }, { __status: 404, error: 'Extrinsic not found in block', __after: 250 }]) {
            const [body, title] = await lateCase('tx', `/tx/${b.block}/${b.txHash}`, TX, `/tx/${a.block}/${a.txHash}`, txApi([a, b], { [txUrl(a)]: late }));
            assert.match(body, new RegExp(b.txHash)); assert.doesNotMatch(body, new RegExp(a.txHash + '|overdue|Not in block')); assert.match(title, / - Polkadex Explorer$/); assert.doesNotMatch(title, new RegExp(a.txHash.slice(0, 12) + '|not found|^Transaction 0x'));
        }
    });
    test('the same for a validator, and for an account', async () => {
        const [a, b] = validators;
        for (const late of [{ ...valAnswer(a), __after: 250 }, { __status: 500, error: 'overdue', __after: 250 }]) {
            const [body, title] = await lateCase('validator', '/validator/' + b.address, VAL, '/validator/' + a.address, valApi({ ['/api/validator/' + a.address]: late }));
            assert.match(body, /Val 2/); assert.doesNotMatch(body, /Val 1|overdue/); assert.match(title, /Val 2/);
        }
        const acc = accountApi()['/api/account/'];
        for (const late of [{ ...acc, display: 'Overdue one', __after: 250 }, { __status: 500, error: 'overdue', __after: 250 }]) {
            const [body, title] = await lateCase('account', '/block/9002', 'account-details-container', '/account/' + ACCOUNT, { ...blockApi(blockRows(9003, 3)), '/api/account/': late });
            assert.match(title, /9,002/); assert.doesNotMatch(body, /overdue/i);
        }
    });
    test('the last transaction: Next asks for older ones; a failure stays and a second press loads and moves; then the end', async () => {
        const rows = [txRow(0), txRow(1)], older = { __seq: [{ __status: 500, error: 'no' }, { transactions: [txRow(2)], endOfChain: true, scannedBlocks: 5 }] };
        const live = { js: `document.querySelector('#${TX} .ui-pager-live').textContent` };
        const r = await page({ path: 'transactions', api: txApi(rows, { '/api/transactions/older': older }), steps: [txRowAt(1), SEEN(TX), next, live, SEEN(TX), { ...next, wait: 200 }, SEEN(TX), next, live, { back: true }, { js: `document.querySelectorAll('#full-transactions-table tbody tr').length` }] });
        const [at, failed, stay, moved, end, listed] = r.dumps;
        assert.equal(at[2], '2 of 2');
        assert.match(failed, /^Could not load older transactions/);
        assert.equal(stay[3], at[3]);
        assert.deepEqual(moved.slice(2), ['3 of 3', `/tx/4998/${hash(3)}`]);
        assert.deepEqual([end, listed], ['Last in list', 3]);
    });
    test('a block link in a row of transactions, and a plain link to an item, bring no list', async () => {
        const r = await page({ path: 'transactions', api: { ...txApi([txRow(0), txRow(1)]), '/api/block/5000': { hash: hash(5000), date: 1e12, block: { header: { number: '5,000' } } } }, steps: [row('full-transactions-table', 'block', 0), SEEN(BLOCK), { js: `history.state && history.state.pager || 'none'` }] });
        assert.deepEqual([r.dumps[0][2] ?? null, r.dumps[0][3], r.dumps[1]], [null, '/block/5000', 'none']);
    });
    test('validators end at both ends', async () => {
        const off = { js: `Array.from(document.querySelectorAll('#${VAL} [data-pager-step]'), a => a.getAttribute('aria-disabled') + ' ' + a.getAttribute('aria-label'))` };
        const r = await page({ path: 'validators', api: valApi(), steps: [valRow(0), off, next, next, off, SEEN(VAL)] });
        assert.deepEqual(r.dumps[0], ['true Previous validator, none. First in list', 'null Next validator, Val 2']);
        assert.deepEqual(r.dumps[1], ['null Previous validator, Val 2', 'true Next validator, none. Last in list']);
        assert.equal(r.dumps[2][2], '3 of 3');
    });
    test('by a direct link: a block has the numbers either side, a transaction and a validator have no pager', async () => {
        const hrefs = (box) => ({ js: `Array.from(document.querySelectorAll('#${box} .ui-pager a'), a => a.getAttribute('href'))` });
        const b = await page({ path: 'block/9002', api: blockApi(blockRows(9003, 3)), steps: [hrefs(BLOCK), SEEN(BLOCK)] });
        assert.deepEqual([b.dumps[0], b.dumps[1][2] ?? null], [['/blocks', '/block/9001', '/block/9003'], null]);
        const t = txRow(0), x = await page({ path: `tx/${t.block}/${t.txHash}`, api: txApi([t]), steps: [hrefs(TX)] });
        const v = await page({ path: 'validator/' + validators[0].address, api: valApi(), steps: [hrefs(VAL)] });
        assert.deepEqual([x.dumps[0], v.dumps[0]], [[], []]);
    });
    test('a reload keeps the list and the position; only its own key is written, and an account page writes none', async () => {
        const KEYS = { js: `Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i)).filter(k => k !== 'pdex-scroll-v1')` };
        const api = blockApi(blockRows(9060, 60));
        const one = await page({ path: 'blocks', api, steps: [blockRow(4), KEYS, { js: `[sessionStorage.getItem('pdex-pager-v1'), history.state]` }] });
        assert.deepEqual(one.dumps[0], ['pdex-pager-v1']);
        const [stored, state] = one.dumps[1];
        const two = await page({ path: 'block/9056', api, session: { 'pdex-pager-v1': stored }, state, steps: [SEEN(BLOCK), next, SEEN(BLOCK), { click: '.ui-pager-back' }, { js: 'location.pathname' }] });
        assert.deepEqual(two.dumps.map(d => (Array.isArray(d) ? d.slice(2) : d)), [['5 of 60', '/block/9056'], ['6 of 60', '/block/9055'], '/blocks']);
        const acc = await page({ path: 'account/' + ACCOUNT, api: accountApi(), steps: [KEYS] });
        assert.deepEqual(acc.dumps[0], []);
    });
});

describe('the saved data page', () => {
    const html = readRepo('index.html', import.meta.url);
    test('the key is in the table and in the Sessions paragraph', () => {
        const d = parse(html.slice(html.indexOf('<body'), html.lastIndexOf('</body>'))).document;
        assert.ok(Array.from(d.querySelectorAll('td code')).some(c => c.textContent === 'pdex-pager-v1'), 'no row');
        const p = Array.from(d.querySelectorAll('p')).find(x => /^We do not use sessionStorage/.test(x.textContent.trim()));
        assert.match(p.textContent, /pdex-pager-v1/);
    });
    test('Reset takes it too, and nothing that Reset keeps', async () => {
        const { isResetKey } = await import('../lib/saved-data-reset.js');
        assert.equal(typeof isResetKey, 'function', 'isResetKey is missing');
        assert.deepEqual(['pdex_wallet', 'pdex-pager-v1', 'pdex-scroll-v1', 'pdex.call.v1', 'pdexplorer:js:v1', null].map(isResetKey), [true, true, false, false, false, false]);
        assert.match(readRepo('script.js', import.meta.url), /if \(isResetKey\(k\)\) keys\.push\(k\);/);
    });
    test('script.js stays under its limit', () => assert.ok(readRepo('script.js', import.meta.url).split('\n').length <= 14330));
});
