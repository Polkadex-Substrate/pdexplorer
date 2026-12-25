// The item pager in the treasury proposal dialog (#302, part B): the order of the table at the click, the numbers either side
// by a link, the address, how the dialog is left, and the holds. A move stays in the dialog: it changes the entry, never the page.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import * as P from '../lib/item-pager.js';
import * as C from '../lib/close-control.js';
import { pagerHtml } from '../lib/ui-parts.js';
import { createItemPager } from '../lib/item-pager-view.js';
import { runPage, parse, treasuryApi, ACCOUNT } from './helpers/head-page.js';
import { declsAt } from './helpers/phone-width.js';

const need = (o, name) => { assert.equal(typeof o[name], 'function', `${name} is missing`); return o[name]; };
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const ids = (...n) => n.map(id => ({ id, value: id * 10 }));
const reasons = (m) => [m.prev.href || m.prev.reason, m.position, m.next.href || m.next.reason];

describe('the order and the markup', () => {
    test('from a table: the rows either side at an address with a query, the place, and the words', () => {
        const s = P.takeSnapshot({ list: 'treasury', path: 'treasury?proposal=13', rows: ids(20, 13, 4), state: {} });
        assert.ok(s, 'no order for the treasury');
        const m = P.pagerModel({ snapshot: s, kind: 'treasury', id: '13' });
        assert.deepEqual(reasons(m), ['/treasury?proposal=20', '2 of 3', '/treasury?proposal=4']);
        assert.deepEqual([m.said, m.next.name, m.prev.name], ['Treasury proposal #13, 2 of 3', 'Next proposal, #4', 'Previous proposal, #20']);
        assert.deepEqual(reasons(P.pagerModel({ snapshot: s, kind: 'treasury', id: '20' })), ['First in list', '1 of 3', '/treasury?proposal=13']);
        assert.deepEqual(reasons(P.pagerModel({ snapshot: s, kind: 'treasury', id: '4' })), ['/treasury?proposal=13', '3 of 3', 'Last in list']);
    });
    test('by a link: the next number that is there, lower and higher, and the ends', () => {
        const of = (id) => reasons(P.pagerModel({ kind: 'treasury', id, near: ['1', '5', '9'] }));
        assert.deepEqual(of('5'), ['/treasury?proposal=1', '', '/treasury?proposal=9']);
        assert.deepEqual(of('1'), ['First proposal', '', '/treasury?proposal=5']);
        assert.deepEqual(of('9'), ['/treasury?proposal=5', '', 'Newest proposal']);
    });
    test('an order of the treasury in the storage of the tab is not ours', () => {
        const s = P.takeSnapshot({ list: 'treasury', path: 'treasury?proposal=13', rows: ids(20, 13), state: { page: 1, shown: 0 } });
        const store = P.createPagerStore({ storage: () => ({ getItem: () => JSON.stringify([s]), setItem() {} }) });
        assert.equal(store.get(s.id), null);
    });
    test('the link back can be left out; the rest of the markup is the same', () => {
        const m = P.pagerModel({ kind: 'block', id: '5' }), d = parse(pagerHtml({ ...m, back: null })).document, nav = d.querySelector('nav');
        assert.deepEqual(Array.from(nav.children, e => e.getAttribute('data-pager-step')), ['prev', 'next']);
        assert.ok(parse(pagerHtml(m)).document.querySelector('.ui-pager-back'));
    });
    test('clear of the X and in one row at every width; 44 by 44 on a phone', () => {
        for (const w of [1280, 768, 375, 320]) {
            const d = declsAt('.ui-modal-card .ui-pager', w);
            assert.ok(parseInt(d['margin-right'] || (d.margin || '').split(' ')[1], 10) >= 40, `the X at ${w}`);
        }
        for (const w of [640, 375, 320]) assert.deepEqual([declsAt('.ui-pager .ui-action', w)['min-width'], declsAt('.ui-action', w)['min-height']], ['44px', '44px']);
        assert.equal(declsAt('.gov-detail-row', 320)['flex-wrap'], 'wrap', 'a long amount goes under its label: no sideways scroll');
    });
    test('the dialog goes with its page on every navigation', () => {
        const d = parse('<div id="governance-detail-modal" class="modal"></div>').document, m = d.querySelector('.modal');
        m.style.display = 'flex'; C.leavePageDialogs(d);
        assert.equal(m.style.display, 'none');
    });
});

// ── the dialog with the real pager, on a page of its own ──
function world({ order = ids(20, 13, 4), all = ids(4, 13, 20, 30), id = 13, link = false, state = { scrollKey: 'k' } } = {}) {
    const win = new Window({ url: 'https://explorer.test/treasury' + (link ? '?proposal=' + id : ''), settings: { disableJavaScriptEvaluation: true } }), doc = win.document;
    doc.body.innerHTML = '<div class="page-section"><div id="treasury-content"><textarea></textarea><button id="busy"></button></div></div><div class="page-section"><div id="item"></div></div>'
        + '<div id="governance-detail-modal" class="modal"><div class="ui-modal-card"><button id="x"></button><div id="content"></div></div></div>';
    win.history.replaceState(state, '');
    const w = { win, doc, gen: 1, all, asked: [], frames: [], shown: [], went: [], q: (s) => doc.querySelector(s) };
    win.requestAnimationFrame = (f) => { w.frames.push(f); return 1; };
    w.frame = () => w.frames.splice(0).forEach(f => f());
    w.modal = w.q('#governance-detail-modal'); w.box = w.q('#content');
    w.pager = createItemPager({ doc, win, generation: () => w.gen, depth: () => 1, tables: {}, navigate: (to) => { w.went.push(to); w.gen++; w.pager.mount(w.q('#item'), 'block', to.split('/')[1]); },
        confirmFn: (m) => new Promise(r => { w.asked.push(m); w.answer = r; }) });
    w.open = (over = {}) => {
        w.modal.style.display = 'flex';
        need(w.pager, 'openDialog')({ modal: w.modal, box: w.box, page: w.q('#treasury-content'), id, rows: () => w.all, show: (r) => { w.shown.push(r); w.box.innerHTML = `<h2>#${r.id}</h2><b>${r.value}</b><i></i>`; },
            ...(link ? {} : { order, tab: 'history', place: { globalSearch: 'a' } }), ...over });
    };
    w.click = (el, o = {}) => el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...o }));
    w.step = (k) => w.click(w.box.querySelector(`[data-pager-step="${k}"]`));
    w.at = (k) => { const s = w.box.querySelector(`[data-pager-step="${k}"]`); return s.getAttribute('href') || s.getAttribute('title'); };
    w.seen = () => [w.q('#content h2').textContent, w.q('#content b').textContent, w.q('#content .ui-pager-pos')?.textContent ?? null, win.location.pathname + win.location.search];
    w.live = () => w.q('#content .ui-pager-live').textContent;
    return w;
}
describe('a move in the dialog', () => {
    test('the pager is the first row; the entry is replaced and keeps its state; the text, the scroll and the focus follow', () => {
        const w = world(); w.open(); w.frame();
        assert.equal(w.box.firstElementChild.className, 'ui-pager');
        assert.equal(w.box.querySelector('.ui-pager-back'), null);
        assert.equal(w.live(), '', 'nothing is said for a click on a row');
        const n = w.win.history.length; w.modal.scrollTop = 70; w.q('.ui-modal-card').scrollTop = 90;
        w.step('next');
        assert.deepEqual(w.seen(), ['#4', '40', '3 of 3', '/treasury?proposal=4']);
        assert.deepEqual([w.win.history.length, w.win.history.state.scrollKey, w.modal.scrollTop, w.q('.ui-modal-card').scrollTop], [n, 'k', 0, 0]);
        assert.equal(w.doc.activeElement.getAttribute('data-pager-step'), 'prev', 'at the end the other step');
        w.frame(); assert.equal(w.live(), 'Treasury proposal #4, 3 of 3. Last in list');
        w.step('prev');
        assert.equal(w.doc.activeElement.getAttribute('data-pager-step'), 'prev');
        w.frame(); assert.equal(w.live(), 'Treasury proposal #13, 2 of 3');
        w.step('next'); w.step('next');
        assert.deepEqual([w.seen()[0], w.live(), w.box.querySelector('[data-pager-step="next"]').getAttribute('aria-disabled')], ['#4', 'Last in list', 'true']);
        assert.equal(w.win.sessionStorage.getItem('pdex-pager-v1'), null);
        assert.equal(w.went.length, 0);
    });
    test('a refresh changes no neighbour; the newest answer is shown, and a row that is gone is shown as it was at the click', () => {
        const w = world(); w.open();
        w.all = [{ id: 99, value: 1 }, { id: 13, value: 130 }, { id: 20, value: 7 }];
        w.step('next'); assert.deepEqual(w.seen(), ['#4', '40', '3 of 3', '/treasury?proposal=4']);
        w.step('prev'); w.step('prev'); assert.deepEqual(w.seen().slice(0, 3), ['#20', '7', '1 of 3']);
        w.all = null; w.step('next'); assert.equal(w.seen()[0], '#13');
    });
    test('by a link: numbers that are there; a proposal that came later is next, one that went does no harm', async () => {
        const w = world({ link: true }); w.open();
        assert.deepEqual([w.at('prev'), w.seen()[2], w.at('next')], ['/treasury?proposal=4', null, '/treasury?proposal=20']);
        w.all = ids(4, 13); w.step('next'); assert.equal(w.seen()[0], '#20');
        w.step('next'); assert.equal(w.at('next'), 'Newest proposal');
        w.all = ids(4, 13, 20, 30, 31); w.q('#treasury-content').append(w.doc.createElement('p')); await flush();
        assert.equal(w.at('next'), '/treasury?proposal=31');
    });
    test('a modified click is the browser\'s', () => {
        const w = world(); w.open();
        for (const o of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }]) {
            let left; w.win.addEventListener('click', (e) => { left = !e.defaultPrevented; e.preventDefault(); }, { once: true });
            w.click(w.box.querySelector('[data-pager-step="next"]'), o);
            assert.deepEqual([left, w.seen()[0]], [true, '#13'], JSON.stringify(o));
        }
    });
    test('closed, or its page left: a step that is pressed late does nothing', () => {
        for (const leave of [(w) => { w.pager.closeDialog(true); }, (w) => { w.gen++; }]) {
            const w = world(); w.open(); leave(w);
            const n = w.shown.length, link = w.box.querySelector('[data-pager-step="next"]');
            w.win.addEventListener('click', (e) => e.preventDefault(), { once: true });
            w.click(link);
            assert.deepEqual([w.shown.length, w.win.location.search], [n, '']);
        }
    });
});

describe('signing and typed text', () => {
    test('a hold, a busy button on the page, in a dialog, or in the closed multisig review: no move, and free again without a press', async () => {
        const hold = {}, busy = (el) => [() => el().setAttribute('aria-busy', 'true'), () => el().removeAttribute('aria-busy')];
        const w = world(); w.open();
        w.doc.body.insertAdjacentHTML('beforeend', '<div id="multisig-review-modal" class="modal"><button></button></div>');
        const ways = [[() => { hold.h = C.holdDialog({}); }, () => hold.h.end()], busy(() => w.q('#busy')), busy(() => w.box.querySelector('i')), busy(() => w.q('#multisig-review-modal button'))];
        for (const [on, off] of ways) {
            on(); w.step('next');
            assert.deepEqual([w.seen()[0], w.live(), w.at('next')], ['#13', 'Finish signing first', 'Finish signing first']);
            off(); await flush();
            assert.deepEqual([w.live(), w.at('next')], ['', '/treasury?proposal=4']);
        }
        w.q('#busy').setAttribute('aria-busy', 'true'); await flush();
        assert.equal(w.at('prev'), 'Finish signing first', 'without a press');
        w.q('#busy').remove(); await flush();
        assert.equal(w.at('prev'), '/treasury?proposal=20', 'a redraw of the page took the busy button away');
    });
    test('text typed in the page behind it is not asked about and stays marked', () => {
        const w = world(); w.open();
        const t = w.q('textarea'); t.value = 'my words'; t.dataset.draft = '1';
        w.step('next');
        assert.deepEqual([w.asked, w.seen()[0], C.isDirty(t.parentElement), t.value], [[], '#4', true, 'my words']);
    });
    test('text typed in the dialog is asked about; no keeps it, yes moves once, and an answer after the dialog closed does nothing', async () => {
        const w = world(); w.open();
        const type = () => { w.box.insertAdjacentHTML('beforeend', '<textarea></textarea>'); const t = w.box.querySelector('textarea'); t.value = 'x'; t.dataset.draft = '1'; };
        type(); w.step('next'); w.step('next');
        assert.deepEqual([w.asked, w.seen()[0]], [[C.DISCARD_MESSAGE], '#13']);
        w.answer(false); await flush(); assert.ok(w.box.querySelector('textarea'));
        w.step('next'); w.answer(true); await flush(); assert.equal(w.seen()[0], '#4');
        type(); w.step('prev'); w.modal.style.display = 'none'; w.pager.closeDialog(true); w.answer(true); await flush();
        assert.deepEqual([w.q('#content h2').textContent, w.win.location.search], ['#4', '']);
    });
    test('signing began while the question was open: the yes does not move', async () => {
        const w = world(); w.open();
        w.box.insertAdjacentHTML('beforeend', '<textarea data-draft="1"></textarea>'); w.box.querySelector('textarea').value = 'x';
        w.step('next'); const h = C.holdDialog({}); w.answer(true); await flush();
        assert.equal(w.seen()[0], '#13'); h.end();
    });
});

describe('leaving and coming back', () => {
    test('closing puts the address of the list back on the same entry; a dialog that never moved changes nothing', () => {
        const w = world(); w.open(); w.step('next'); w.pager.closeDialog(true);
        assert.deepEqual([w.win.location.pathname + w.win.location.search, w.win.history.state], ['/treasury', { scrollKey: 'k' }]);
        const l = world({ link: true }); l.open(); l.step('next'); l.pager.closeDialog(false);
        assert.deepEqual([l.win.location.search, l.win.history.state], ['?proposal=20', { scrollKey: 'k' }], 'by a link the history goes back by itself');
    });
    test('Back on the entry of a table\'s dialog: its order and place; a reload, or a link\'s dialog, is a link', () => {
        const w = world(); w.open(); w.step('next');
        assert.equal(w.pager.dialogFrom(), null, 'a reload: the first page of the tab');
        w.gen = 3; const from = w.pager.dialogFrom();
        assert.deepEqual([from.tab, from.place], ['history', { globalSearch: 'a' }]);
        w.open({ id: 4, order: undefined, from });
        assert.equal(w.seen()[2], '3 of 3');
        assert.deepEqual([w.pager.dialogPlace('history'), w.pager.dialogPlace('approved')], [{ globalSearch: 'a' }, undefined]);
        w.pager.closeDialog(true); assert.equal(w.pager.dialogPlace('history'), undefined);
        const l = world({ link: true }); l.open(); l.step('next'); l.gen = 3;
        assert.equal(l.pager.dialogFrom(), null);
    });
    test('the pager of an item page works before, beside and after it', async () => {
        const w = world(); w.pager.mount(w.q('#item'), 'block', '50');
        const next = () => w.q('#item [data-pager-step="next"]');
        w.open(); w.step('next');
        w.win.addEventListener('click', (e) => e.preventDefault(), { once: true });
        w.click(next()); await flush();
        assert.deepEqual([w.went, w.seen()[0]], [['block/51'], '#4']);
        w.pager.closeDialog(true); w.modal.style.display = 'none';
        next().focus(); w.click(next()); await flush();
        assert.deepEqual([w.went, w.doc.activeElement === next()], [['block/51', 'block/52'], true]);
    });
});

// ── the real page ──
const prop = (id, status) => ({ id, status, value: id * 10, bond: id, proposer: ACCOUNT, proposerName: 'P', beneficiary: ACCOUNT, beneficiaryName: 'B' + (id % 2), proposedBlock: 1000 + id });
const PROPS = [prop(50, 'proposed'), prop(48, 'proposed'), prop(47, 'approved'), prop(13, 'awarded'), prop(12, 'rejected'), prop(9, 'awarded'), prop(5, 'rejected'), prop(3, 'awarded'), prop(1, 'awarded')];
const api = { ...treasuryApi({ allProposals: PROPS }), '/api/block/1009': { number: 1009, hash: '0x' + 'a'.repeat(64), extrinsics: [], events: [] } };
const page = async (path, steps, over = {}) => { const r = await runPage({ path, api, steps, ...over }); assert.deepEqual(r.errors, []); return r.dumps; };
const BOX = '#governance-detail-content', step = (k) => ({ click: `${BOX} [data-pager-step="${k}"]` }), next = step('next');
const tab = (k) => ({ click: `[data-treastab="${k}"]` }), row = (t, id) => ({ click: `#treasury-${t}-table [data-id="${id}"]` }), X = { click: '#close-governance-detail-modal' };
const SEEN = { js: `[document.getElementById('governance-detail-modal').style.display, document.querySelector('${BOX} h2')?.textContent.trim(), document.querySelector('${BOX}')?.textContent.replace(/,/g, '').match(/Requested\\s*(\\d+)/)?.[1], document.querySelector('${BOX} .ui-pager-pos')?.textContent ?? null, location.pathname + location.search]` };
const HREFS = { js: `Array.from(document.querySelectorAll('${BOX} [data-pager-step]'), a => a.getAttribute('href') || a.getAttribute('title'))` };
const LIST = { js: `[document.querySelector('[data-treastab][aria-selected="true"]').getAttribute('data-treastab'), Array.from(document.querySelectorAll('#treasury-content .gov-proposal-link'), b => b.textContent).join(' '), document.querySelector('#treasury-content input[type="search"], #treasury-content input')?.value ?? null]` };
const PLACE = { js: '[location.pathname + location.search, history.length, document.title]' };
const on = (id, pos, url) => ['flex', `Treasury Proposal #${id}`, String(id * 10), pos, url === undefined ? `/treasury?proposal=${id}` : url];

describe('on the real page', () => {
    const history = [tab('history'), { type: '#treasury-history-table input', value: 'B1', input: true }, { js: '1', wait: 350 }, { click: '#treasury-history-table th[data-col="value"] button' }];
    test('the order of the searched and sorted table; quick moves show their own amounts; the X is the table as it was', async () => {
        const quick = { js: `(() => { const out = []; for (const k of ['next', 'next', 'next', 'prev', 'next', 'prev', 'prev']) { document.querySelector('${BOX} [data-pager-step="' + k + '"]').click(); const t = document.querySelector('${BOX}').textContent; out.push([t.match(/#(\\d+)/)[1] * 10, +t.match(/Requested\\s*(\\d+)/)[1]]); } return out; })()` };
        const d = await page('treasury', [...history, LIST, PLACE, row('history', 5), SEEN, { js: `[document.querySelector('${BOX}').firstElementChild.tagName, document.querySelector('${BOX} .ui-pager-back')]` }, quick, SEEN, PLACE, { js: `[history.state?.scrollKey ?? null, sessionStorage.getItem('pdex-pager-v1')]` }, X, LIST, PLACE, SEEN]);
        const list = d[1], order = list[1].replace(/#/g, '').split(' ').map(Number), i = order.indexOf(5);
        assert.deepEqual([list[0], [...order].sort((a, b) => a - b)], ['history', [1, 3, 5, 9, 13]]);
        assert.notDeepEqual(order, [13, 9, 5, 3, 1], 'sorted in another way than it opens');
        assert.deepEqual([d[3], d[4]], [on(5, `${i + 1} of 5`, '/treasury'), ['NAV', null]]);
        for (const [id, amount] of d[5]) assert.equal(id, amount);
        assert.equal(d[6][4], `/treasury?proposal=${d[6][2] / 10}`);
        assert.deepEqual([d[7][1], d[7][2], d[8][1]], [d[2][1], d[2][2], null]);
        assert.deepEqual([d[9], d[10], d[11][0]], [list, d[2], 'none']);
    });
    test('Open and Approved are their own lists; the ends say why', async () => {
        const d = await page('treasury', [tab('proposals'), row('proposals', 50), SEEN, HREFS, next, SEEN, HREFS, X, tab('approved'), row('approved', 47), SEEN, HREFS]);
        assert.deepEqual(d, [on(50, '1 of 2', '/treasury'), ['First in list', '/treasury?proposal=48'], on(48, '2 of 2'), ['/treasury?proposal=50', 'Last in list'], on(47, '1 of 1', '/treasury'), ['First in list', 'Last in list']]);
    });
    test('by a link: numbers that are there, no position; Escape after a move goes back, as the X does', async () => {
        const d = await page('', [{ js: `(() => { const a = document.createElement('a'); a.href = '/treasury?proposal=12'; document.querySelector('.app-container').append(a); a.click(); a.remove(); return 1; })()`, wait: 150 }, SEEN, HREFS, next, SEEN, HREFS,
            { js: `document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), 1`, wait: 150 }, SEEN]);
        assert.deepEqual([d[1], d[2], d[3], d[4]], [on(12, null), ['/treasury?proposal=9', '/treasury?proposal=13'], on(13, null), ['/treasury?proposal=12', '/treasury?proposal=47']]);
        assert.deepEqual([d[6][0], d[6][4]], ['none', '/']);
        const ends = await page('treasury?proposal=1', [HREFS]), top = await page('treasury?proposal=50', [HREFS]);
        assert.deepEqual([ends[0], top[0]], [['First proposal', '/treasury?proposal=3'], ['/treasury?proposal=48', 'Newest proposal']]);
    });
    test('a block from the dialog and Back: the same proposal in the same order, and the X leads to the table as it was, not out', async () => {
        const d = await page('treasury', [...history, LIST, row('history', 5), step('prev'), SEEN, PLACE, { click: `${BOX} a[href^="/block/"]`, wait: 150 }, SEEN, { back: true, wait: 200 }, SEEN, X, LIST, PLACE, SEEN]);
        assert.deepEqual([d[4][0], d[4][4].startsWith('/block/')], ['none', true]);
        assert.deepEqual(d[5], d[2]);
        assert.deepEqual([d[6], d[7][0], d[8][0]], [d[1], '/treasury', 'none']);
    });
    test('a reload at that address is a link', async () => {
        const first = await page('treasury', [tab('history'), row('history', 5), next, { js: 'history.state' }]);
        const d = await page('treasury?proposal=3', [SEEN, HREFS], { state: first[0] });
        assert.deepEqual(d, [on(3, null), ['/treasury?proposal=1', '/treasury?proposal=5']]);
    });
    test('the browser\'s Back closes it with its page', async () => {
        const d = await page('', [{ click: 'a[href="/treasury"]', wait: 150 }, tab('history'), row('history', 5), next, { back: true, wait: 150 }, SEEN]);
        assert.deepEqual([d[0][0], d[0][4]], ['none', '/']);
    });
});
