// The item pager on Holders, Events, Discussions, the two lists of Home and the Watchlist (#303, part A): the order, what is
// written, the thread page (late answers, quiet re-reads, posting), the labels of an account page, and the real page.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import * as P from '../lib/item-pager.js';
import * as links from '../lib/discussion-links.js';
import * as edit from '../lib/discussion-edit.js';
import * as lifecycle from '../lib/discussion-lifecycle.js';
import * as composer from '../lib/discussion-composer.js';
import * as auth from '../lib/discussion-auth.js';
import { createItemPager } from '../lib/item-pager-view.js';
import { closeControlHtml } from '../lib/close-control.js';
import { itemPathForThread } from '../lib/gov-detail.js';
import { escapeHtml } from '../lib/html-escape.js';
import { runPage, ACCOUNT, accountApi, INDEX_HTML } from './helpers/head-page.js';
import { readRepo, bodyOf } from './helpers/source.js';

const need = (o, name) => { assert.notEqual(o[name], undefined, `${name} is missing`); return o[name]; };
const SCRIPT = readRepo('script.js', import.meta.url);
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const defer = () => { const d = {}; d.promise = new Promise((y, n) => { d.resolve = y; d.reject = n; }); return d; };
const hash = (n) => '0x' + n.toString(16).padStart(8, '0').repeat(8);
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const addr = (n) => 'es' + B58[n % 58] + 'q'.repeat(45);
const snap = (list, path, rows, state = {}) => { assert.ok(P.LISTS[list], `no list ${list}`); return P.takeSnapshot({ list, path, rows, state }); };
const model = (snapshot, id, over = {}) => P.pagerModel({ snapshot, kind: snapshot.kind, id, ...over });
const steps = (m) => [m.prev.href || m.prev.reason, m.position, m.next.href || m.next.reason];
const HOLDERS = Array.from({ length: 4 }, (_, i) => ({ rank: i + 1, address: addr(i), name: ['Ann', 'Unknown', '', 'Dan'][i], balance: 100 - i, share: 1 }));
const event = (n, over = {}) => ({ block: 900 - n, txHash: hash(n + 1), hash: `event-${n}`, section: 'balances', method: 'Transfer', signerAddress: addr(1), signerName: 'Ann', timestamp: 1e12 - n, status: 'success', ...over });
const THREADS = [
    { id: 'referendum-5', kind: 'referendum', title: 'Raise the cap', status: 'open', postCount: 3 },
    { id: 'proposal-9', kind: 'proposal', title: 'treasury.spendLocal', status: 'open', postCount: 1 },
    { id: 'motion-' + hash(7), kind: 'motion', title: '', status: 'closed', postCount: 2, closedReason: 'Executed' },
    { id: 'external-' + hash(8), kind: 'external', title: 'An external one', status: 'closed', postCount: 0 }
];

describe('the new kinds', () => {
    test('an account and a thread have no natural neighbours', () => {
        assert.equal(P.itemPath('account', addr(1)), 'account/' + addr(1));
        assert.equal(P.itemPath('thread', 'referendum-5'), 'discussions/referendum-5');
        assert.equal(P.pagerModel({ kind: 'account', id: addr(1) }), null);
        assert.equal(P.pagerModel({ kind: 'thread', id: 'referendum-5' }), null);
        assert.equal(P.pagerModel({ kind: 'thread', id: 'referendum-5', number: 5, head: 9 }), null);
    });
    test('a thread is only what the server names: a number, or a hash of 64', () => {
        const bad = ['referendum-05', 'referendum--1', 'referendum-', 'referendum-5/x', 'motion-0xabc', 'motion-5', 'tc-motion-5', 'x-5', '../wallet', 'referendum-5?a=1', 'referendum-5#a', 'external-' + hash(8) + '0', 'REFERENDUM-5', 'javascript:1', 'referendum-5\n'];
        assert.deepEqual(P.idsOf('discussions', [...THREADS, ...bad.map(id => ({ id }))]), THREADS.map(t => t.id));
    });
});

describe('the order', () => {
    test('holders: by name, or shortened without one', () => {
        const s = snap('holders', 'account/' + addr(1), HOLDERS), m = model(s, addr(1));
        assert.deepEqual(steps(m), ['/account/' + addr(0), '2 of 4', '/account/' + addr(2)]);
        assert.deepEqual([m.back.href, m.back.text, m.prev.name], ['/holders', 'Holders', 'Previous account, Ann']);
        assert.match(m.next.name, /^Next account, es\w+…\w+$/);
        assert.equal(model(s, addr(3)).next.reason, 'Last in list');
    });
    test('events: the transaction is the item; one without is skipped, a repeated one is one; the other links of a row are plain', () => {
        const rows = [event(0), event(1, { txHash: null }), event(2, { txHash: 'event-0x1-2' }), event(3), event(0, { method: 'Deposit' }), event(4)];
        const s = snap('events', `tx/897/${hash(4)}`, rows);
        assert.deepEqual(steps(model(s, `897/${hash(4)}`)), [`/tx/900/${hash(1)}`, '2 of 3', `/tx/896/${hash(5)}`]);
        assert.equal(model(s, `896/${hash(5)}`).next.reason, 'Last in list');
        for (const path of ['block/897', 'account/' + addr(1)]) assert.equal(snap('events', path, rows), null, path);
    });
    test('discussions: named by the title on screen', () => {
        const s = snap('discussions', 'discussions/referendum-5', THREADS), m = model(s, 'referendum-5');
        assert.deepEqual([m.position, m.back.href, m.back.text, m.title], ['1 of 4', '/discussions', 'Discussions', 'Raise the cap']);
        assert.equal(m.next.name, 'Next discussion, Treasury: spend local');
        assert.equal(model(s, 'proposal-9').title, 'Treasury: spend local');
        assert.equal(snap('discussions', 'discussions', THREADS), null);
    });
    test('Home: back to the first page; the last block goes on by number, the last transaction is the last; a hash is the same block', () => {
        const blocks = [100, 99, 98].map(n => ({ number: n, hash: hash(n) })), order = { sortKey: 'number', sortDir: 'desc' };
        const b = snap('home-blocks', 'block/' + hash(98), blocks, order), m = model(b, hash(98));
        assert.deepEqual([steps(m), m.back.href, m.back.text, m.back.name], [['/block/99', '3 of 3', '/block/97'], '/', 'Home', 'Back to Home']);
        const txs = [{ block: 9, txHash: hash(1) }, { block: 8, hash: '8-1', eventDerived: true }, { block: 7, hash: hash(2) }];
        const t = snap('home-transactions', `tx/7/${hash(2)}`, txs);
        assert.deepEqual([steps(model(t, `7/${hash(2)}`)), model(t, `7/${hash(2)}`).back.href], [[`/tx/9/${hash(1)}`, '2 of 2', 'Last in list'], '/']);
        assert.equal(snap('home-transactions', 'block/8', txs), null);
    });
    test('the watchlist: each group is a list of its own, named by its labels', () => {
        const accounts = [{ id: addr(1), label: 'Savings' }, { id: addr(2), label: addr(2) }, { id: 'not an address', label: 'x' }];
        const m = model(snap('watch-accounts', 'account/' + addr(1), accounts), addr(1));
        assert.deepEqual([m.position, m.back.href, m.back.text, m.title], ['1 of 2', '/watchlist', 'Watchlist', 'Account Savings']);
        assert.match(m.next.name, /^Next account, es\w+…\w+$/, 'an address as its own label is shortened');
        assert.equal(model(snap('watch-validators', 'validator/' + addr(1), accounts), addr(1)).next.href, '/validator/' + addr(2));
        const b = snap('watch-blocks', 'block/7', [{ id: '9', label: '9' }, { id: '7', label: 'Block 7' }]);
        assert.deepEqual(steps(model(b, '7')), ['/block/9', '2 of 2', 'Last in list'], 'not by number');
    });
    test('the address of a list may depend on what it was left with', () => {
        P.LISTS.probe = { kind: 'account', text: 'Probe', route: (state) => 'account/' + state.address, idOf: (r) => r, memory: true };
        try { assert.equal(model(snap('probe', 'account/' + addr(1), [addr(1)], { address: addr(5) }), addr(1)).back.href, '/account/' + addr(5)); }
        finally { delete P.LISTS.probe; }
    });
    test('discussions come back to their place, and only to what the list knows', () => {
        const t = { sortKey: 'postCount', sortDir: 'desc', colFilters: { title: 'cap', kind: 'motion', status: 'open' }, globalSearch: 'a', page: 2, shown: 100 };
        assert.deepEqual(P.placeOf('discussions', t), { table: t });
        assert.deepEqual(P.placeOf('discussions', { ...t, colFilters: { kind: '"><i>', status: 'x', nope: 'y' } }).table.colFilters, {});
        assert.deepEqual(P.placeOf('discussions', { ...t, sortKey: '__proto__' }), {});
    });
});

describe('what is written', () => {
    const KEY = 'pdex-pager-v1';
    const box = () => { const m = new Map(); return { m, getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => m.delete(k) }; };
    const watch = (n) => snap('watch-accounts', 'account/' + addr(n), [{ id: addr(n), label: 'Private name' }]);
    test('the watchlist stays in memory; the public lists beside it are still written, and are not pushed out by it', () => {
        const b = box(), s = P.createPagerStore({ storage: () => b }), open = snap('holders', 'account/' + addr(1), HOLDERS), mine = [watch(20), watch(21), watch(22), watch(23)];
        s.save(open, 0);
        mine.forEach(x => s.save(x, 0));
        const raw = b.m.get(KEY);
        assert.doesNotMatch(raw, /Private name|watch/);
        for (const n of [20, 21, 22, 23]) assert.ok(!raw.includes(addr(n)));
        const again = P.createPagerStore({ storage: () => b });
        assert.deepEqual(again.get(open.id).ids, open.ids);
        assert.equal(again.get(mine[3].id), null, 'gone with a reload');
        assert.equal(s.get(mine[3].id), mine[3]);
        assert.equal(s.get(mine[0].id), null, 'the last three');
        assert.equal(s.get(open.id), open);
    });
    test('alone it writes no key; put into the storage by hand it is not read', () => {
        const b = box(), s = P.createPagerStore({ storage: () => b }), x = watch(1);
        s.save(x, 0);
        assert.equal(b.m.has(KEY), false);
        b.m.set(KEY, JSON.stringify([x]));
        assert.equal(P.createPagerStore({ storage: () => b }).get(x.id), null);
    });
});

// ── the real thread functions of script.js, in one pane, with the real pager ──
function threadWorld() {
    const win = new Window({ url: 'https://explorer.test/discussions', settings: { disableJavaScriptEvaluation: true } }), doc = win.document;
    doc.body.innerHTML = '<div class="page-section"><div id="discussions-content"><div id="discussions-threads-table"><a href="/discussions/referendum-5">x</a></div></div></div><div class="page-section"><div id="block"></div></div><div id="board"></div>';
    const w = { win, doc, gen: 1, root: doc.getElementById('discussions-content'), board: doc.getElementById('board'), told: [], calls: [], went: [] };
    globalThis.document = doc;   // lib/discussion-edit.js makes its form with it, as in a browser
    const panes = need(links, 'threadPanes');
    w.fetch = (url) => { const d = defer(); w.calls.push({ url: String(url), ...d, answer: async (id, posts = [], over = {}) => { d.resolve({ ok: true, status: 200, json: async () => ({ thread: { ...THREADS.find(t => t.id === id), ...over }, posts, earlier: [] }) }); await flush(); } }); return d.promise; };
    w.pager = createItemPager({ doc, win, generation: () => w.gen, depth: () => 1, confirmFn: () => true, tables: { discussions: () => ({ getOrder: () => THREADS, getPlace: () => ({}) }) },
        navigate: (to, o = {}) => { w.gen++; w.went.push(to); const st = o.replace ? win.history.state : {}; if (o.pager) st.pager = o.pager; win.history[o.replace ? 'replaceState' : 'pushState'](st, '', '/' + to); if (to.startsWith('discussions/')) w.fns.fetchDiscussionThread(to.slice(12)); } });
    panes.wire({ generation: () => w.gen, mount: w.pager.mount });
    const env = { ...edit, ...links, ...lifecycle, ...composer, ...auth, canEditPost: edit.canEdit, itemPathForThread, closeControlHtml, document: doc, navigator: {}, fetch: w.fetch, console,
        window: { location: { search: '', hash: '', pathname: '/', origin: 'https://explorer.test' } }, getStoredWallet: () => ACCOUNT, getDiscussSession: () => ({ address: ACCOUNT, token: 't' }), isSameAddress: (a, b) => a === b,
        stakingEscapeHtml: escapeHtml, stakingShortAddress: String, formatLocalDateTime: String, helpIcon: () => '',
        discussSend: (send) => send({ token: 't' }), serverRefresh: { threadShown() {}, thread: (...a) => w.told.push(a) } };
    const code = ['fetchDiscussionThread', 'renderThread', 'submitDiscussionPost'].map(n => (n === 'renderThread' ? '' : 'async ') + bodyOf(SCRIPT, n)).join('\n');
    w.fns = new Function(...Object.keys(env), code + '\nreturn { fetchDiscussionThread, renderThread, submitDiscussionPost };')(...Object.values(env));
    w.q = (s) => w.root.querySelector(s);
    w.title = () => (w.q('h1') || { textContent: '' }).textContent.replace(/\s+/g, ' ').trim();
    w.pos = () => (w.q('.ui-pager-pos') || { textContent: null }).textContent;
    w.click = async (el) => { el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); await flush(); };
    w.step = (k) => w.click(w.q(`[data-pager-step="${k}"]`));
    w.open = async () => { await w.click(w.q('a')); await w.calls.at(-1).answer('referendum-5'); };
    return w;
}
const off = (w) => Array.from(w.root.querySelectorAll('[data-pager-step]'), a => a.getAttribute('aria-disabled'));

describe('a thread page', () => {
    test('Previous and Next are there while it loads, when it is drawn, when it failed and after a quiet re-read; once', async () => {
        const w = threadWorld(); await w.open();
        assert.deepEqual([w.pos(), w.doc.querySelectorAll('.ui-pager').length], ['1 of 4', 1]);
        await w.step('next');
        assert.deepEqual([w.title(), w.pos(), w.q('.ui-state').textContent], ['Treasury: spend local', '2 of 4', 'Loading discussion…']);
        assert.ok(w.q('.list-container .ui-pager'), 'in the card, as when it is drawn');
        w.calls.at(-1).reject(new Error('gone')); await flush();
        assert.equal(w.pos(), '2 of 4'); assert.match(w.root.textContent, /Could not load this/);
        await w.step('prev'); await w.calls.at(-1).answer('referendum-5');
        const quiet = w.fns.fetchDiscussionThread('referendum-5', false, w.root, { quiet: true });
        await w.calls.at(-1).answer('referendum-5', [], { title: 'Raise it more' }); await quiet;
        assert.match(w.title(), /^Raise it more/); assert.deepEqual([w.pos(), w.doc.querySelectorAll('.ui-pager').length], ['1 of 4', 1]);
    });
    test('a late answer, or a late failure, for A after B is on screen draws nothing', async () => {
        for (const late of [(c) => c.answer('referendum-5'), async (c) => { c.reject(new Error('overdue')); await flush(); }]) {
            const w = threadWorld(); await w.click(w.q('a'));
            const a = w.calls.at(-1);
            await w.step('next'); await w.calls.at(-1).answer('proposal-9');
            await late(a);
            assert.match(w.title(), /^Treasury: spend local/); assert.doesNotMatch(w.root.textContent, /overdue|Raise the cap/); assert.equal(w.pos(), '2 of 4');
        }
    });
    test('a quiet re-read of A, asked for while B loads or after the page was left, draws nothing and takes no pager away', async () => {
        const w = threadWorld(); await w.open(); await w.step('next');
        const b = w.calls.at(-1), n = w.calls.length;
        const quiet = w.fns.fetchDiscussionThread('referendum-5', false, w.root, { quiet: true });
        await b.answer('proposal-9'); if (w.calls.length > n) await w.calls.at(-1).answer('referendum-5'); await quiet;
        assert.match(w.title(), /^Treasury/);
        w.gen++; w.pager.mount(w.doc.getElementById('block'), 'block', '7');
        const m = w.calls.length, again = w.fns.fetchDiscussionThread('proposal-9', false, w.root, { quiet: true });
        if (w.calls.length > m) await w.calls.at(-1).answer('proposal-9'); await again;
        await w.click(w.doc.querySelector('#block [data-pager-step="next"]'));
        assert.equal(w.went.at(-1), 'block/8', 'the pager of the page on screen still works');
    });
    test('embedded in a governance page it has no pager, and its quiet refresh still draws', async () => {
        const w = threadWorld(), o = { embedded: true };
        const first = w.fns.fetchDiscussionThread('referendum-5', false, w.board, o); await w.calls.at(-1).answer('referendum-5'); await first;
        const seen = []; const again = w.fns.fetchDiscussionThread('referendum-5', false, w.board, { ...o, quiet: true, onRendered: (t, posts) => seen.push(posts.length) });
        await w.calls.at(-1).answer('referendum-5', [{ id: 1, author: ACCOUNT, content: 'hi', createdAt: 1 }]); await again;
        assert.deepEqual([seen, w.board.querySelectorAll('.ui-pager, .has-pager').length, w.board.querySelectorAll('.discussion-post').length], [[1], 0, 1]);
    });
    test('a post being signed or sent holds the steps; a failed one lets go', async () => {
        const w = threadWorld(); await w.open();
        w.q('#discuss-post-input').value = 'words';
        await w.click(w.q('#discuss-post-btn'));
        assert.deepEqual(off(w), ['true', 'true']);
        const went = w.went.length; await w.step('next');
        assert.deepEqual([w.went.length, w.q('.ui-pager-live').textContent], [went, 'Finish signing first']);
        w.calls.at(-1).reject(new Error('no')); await flush();
        assert.deepEqual(off(w), ['true', null], 'only the first in the list is off');
        await w.click(w.q('#discuss-post-btn')); await w.calls.at(-1).answer('referendum-5', [{ id: 1, author: ACCOUNT, content: 'words', createdAt: 1 }]);
        assert.deepEqual([off(w), w.root.querySelectorAll('.discussion-post').length], [['true', null], 1]);
    });
    test('an edit being saved holds them too', async () => {
        const w = threadWorld(); await w.click(w.q('a')); await w.calls.at(-1).answer('referendum-5', [{ id: 1, author: ACCOUNT, content: 'old', createdAt: 1 }]);
        await w.click(w.q('[data-edit-post]'));
        w.q('.discussion-edit-form textarea').value = 'new';
        await w.click(w.q('.discussion-edit-save'));
        assert.deepEqual(off(w), ['true', 'true']);
        w.calls.at(-1).reject(new Error('no')); await flush();
        assert.deepEqual(off(w), ['true', null]);
    });
    test('a post or an edit answered after the reader left draws nothing over the next thread; the other tabs still hear of it', async () => {
        const w = threadWorld(); await w.open();
        w.q('#discuss-post-input').value = 'words'; await w.click(w.q('#discuss-post-btn'));
        const sent = w.calls.at(-1);
        w.gen++; const b = w.fns.fetchDiscussionThread('proposal-9'); await w.calls.at(-1).answer('proposal-9', [{ id: 4, author: ACCOUNT, content: 'mine', createdAt: 1 }]); await b;
        await sent.answer('referendum-5');
        assert.match(w.title(), /^Treasury/); assert.deepEqual(w.told, [['referendum-5']]);
        await w.click(w.q('[data-edit-post]')); w.q('.discussion-edit-form textarea').value = 'new'; await w.click(w.q('.discussion-edit-save'));
        const saved = w.calls.at(-1);
        w.gen++; const c = w.fns.fetchDiscussionThread('referendum-5'); await w.calls.at(-1).answer('referendum-5'); await c;
        await saved.answer('proposal-9');
        assert.match(w.title(), /^Raise the cap/); assert.deepEqual(w.told[1], ['proposal-9']);
    });
});

describe('what only reads holds nothing', () => {
    test('the bar that loads older rows, and the locks while they load', async () => {
        const doc = new Window({ settings: { disableJavaScriptEvaluation: true } }).document, tab = doc.createElement('div'); doc.body.append(tab);
        const { mountAccountLoadOlder } = await import('../lib/account-load-older.js');
        mountAccountLoadOlder(tab, { address: 'x', list: 'transactions', table: {}, rows: [1], next: 'c', total: 5, fetchJson: () => new Promise(() => {}) });
        for (const s of ['.js-older-btn', '.js-older-search']) assert.ok(tab.querySelector(s).hasAttribute('data-busy-read'), s);
        assert.match(readRepo('lib/balance-locks-view.js', import.meta.url), /aria-busy="true" data-busy-read>\$\{H2\}/);
    });
    test('steps that were off come back when the busy button is drawn away', async () => {
        const w = threadWorld(); await w.open();
        const extra = w.doc.createElement('div'); extra.innerHTML = '<button aria-busy="false"></button>'; w.root.append(extra);
        extra.firstChild.setAttribute('aria-busy', 'true'); await flush();
        assert.deepEqual(off(w), ['true', 'true']);
        extra.innerHTML = ''; await flush();
        assert.deepEqual(off(w), ['true', null]);
    });
});

// ── the real page ──
const page = async (s) => { const r = await runPage(s); assert.deepEqual(r.errors, []); return r; };
const SEEN = (box) => ({ js: `[document.querySelector('#${box} h1')?.textContent.replace(/\\s+/g, ' ').trim(), document.querySelector('#${box} .ui-pager-pos')?.textContent ?? null, location.pathname, document.title]` });
const HREFS = (box) => ({ js: `Array.from(document.querySelectorAll('#${box} .ui-page-back[data-pager-back], #${box} .ui-pager a[href]'), a => a.getAttribute('href'))` });
const step = (k, wait) => ({ click: `.page-section:not([style*="none"]) [data-pager-step="${k}"]`, ...(wait ? { wait } : {}) }), next = step('next'), LEN = { js: 'history.length' };
const KEYS = { js: `sessionStorage.getItem('pdex-pager-v1')` };
const ACC = 'account-details-container', TX = 'tx-details-container', BLOCK = 'block-details-container', DISC = 'discussions-content';
const seed = { pdex_wallet_address: ACCOUNT, pdex_wallet_source: 'polkadot-js' };
// The page under test has two bodies (index.html's own, and the window's): the confirm dialog goes to the one on screen.
const body = { js: `(Object.defineProperty(document, 'body', { value: document.querySelector('.app-container').parentElement, configurable: true }), '~')` };
const account = (h, over = {}) => ({ ...accountApi()['/api/account/'], account: h.address, display: h.name || 'Unknown', ...over });
const holderApi = (over = {}) => ({ ...over, ...Object.fromEntries(HOLDERS.filter(h => !over['/api/account/' + h.address]).map(h => ['/api/account/' + h.address, account(h)])), '/api/holders': { holders: HOLDERS, status: 'Synced' } });
const holderLink = (i) => ({ click: '#holders-table tbody a[href^="/account/"]', nth: i * 2 });
const txAnswer = (block, h) => ({ hash: h, block, time: 1e12, event: 'x', from: ACCOUNT, to: ACCOUNT, status: 'success', events: [] });
const threadApi = (over = {}) => ({ ...over, ...Object.fromEntries(THREADS.filter(t => !over['/api/discussions/' + t.id]).map(t => ['/api/discussions/' + t.id, { thread: t, posts: [], earlier: [] }])), '/api/discussions': { threads: THREADS } });
const threadLink = (i) => ({ click: '#discussions-threads-table tbody a', nth: i });

describe('on the real page: holders', () => {
    const ROWS = { js: `Array.from(document.querySelectorAll('#holders-table tbody tr td:first-child'), e => e.textContent.trim())` };
    test('sorted the other way: Next is the row below; back is the table as it was; the account loads, fails and is drawn with its pager', async () => {
        const sort = { click: '#holders-table th[data-col="rank"] button' }, api = holderApi({ ['/api/account/' + addr(1)]: { __status: 500, error: 'no answer' }, ['/api/account/' + addr(0)]: { ...account(HOLDERS[0]), __after: 200 } });
        const r = await page({ path: 'holders', api, steps: [sort, ROWS, holderLink(1), SEEN(ACC), LEN, next, SEEN(ACC), next, SEEN(ACC), { js: '1', wait: 250 }, SEEN(ACC), LEN, HREFS(ACC), { back: true }, ROWS] });
        const [rows, a, len, failed, loading, , drawn, len2, hrefs, back] = r.dumps;
        assert.deepEqual(rows, ['#4', '#3', '#2', '#1']);
        assert.deepEqual([a, failed, loading, drawn].map(x => x.slice(1, 3)), [['2 of 4', '/account/' + addr(2)], ['3 of 4', '/account/' + addr(1)], ['4 of 4', '/account/' + addr(0)], ['4 of 4', '/account/' + addr(0)]]);
        assert.deepEqual([loading[0], drawn[0]], ['Account', 'Account']);   // amended 2027-01-01: the title of the page in every state
        assert.deepEqual([len2, hrefs, back], [len, ['/holders', '/account/' + addr(1)], rows]);
    });
    test('a late account draws nothing over the next one and leaves its title', async () => {
        const r = await page({ path: 'holders', api: holderApi({ ['/api/account/' + addr(0)]: { ...account(HOLDERS[0]), __after: 250 } }), steps: [holderLink(0), next, next, next, { js: '1', wait: 400 }, SEEN(ACC), { js: `document.querySelector('#${ACC}').textContent` }] });
        assert.equal(r.dumps[1][2], '/account/' + addr(3)); assert.ok(r.dumps[1][3].includes(`${addr(3).slice(0, 6)}…${addr(3).slice(-5)}`), r.dumps[1][3]);   // amended 2027-01-01: a title has the address, never the name
        assert.ok(!r.dumps[2].includes(addr(0)));
    });
    test('locks that still load hold nothing; a label that is being saved does; a typed one is asked about', async () => {
        const expiresAt = Date.now() + 864e5, session = { ...seed, pdex_discuss_session: JSON.stringify({ v: 3, token: 't', address: ACCOUNT, expiresAt }) };
        const api = holderApi({ '/locks': { __hang: true }, '/api/labels/': { __seq: [{ labels: [] }, { labels: [] }, { __status: 500, error: 'no', __after: 250 }, { labels: [] }] } });
        const at = { js: `[location.pathname, document.querySelector('#${ACC} .ui-pager-live')?.textContent]` }, type = { type: '#account-label-input', value: 'A name', input: true };
        const r = await page({ path: 'holders', seed: session, api, steps: [body, holderLink(0), { js: `document.querySelector('.balance-locks')?.getAttribute('aria-busy')` }, type, { click: '#account-label-save' }, next, at, { js: '1', wait: 350 }, next, { js: `!!document.querySelector('[data-confirm="cancel"]')` }, { click: '[data-confirm="cancel"]' }, at, next, { click: '[data-confirm="confirm"]' }, at] });
        const [busy, held, , asked, kept, went] = r.dumps.filter(d => d !== '~');
        assert.equal(busy, 'true');
        assert.deepEqual(held, ['/account/' + addr(0), 'Finish signing first']);
        assert.equal(asked, true);
        assert.deepEqual([kept[0], went[0]], ['/account/' + addr(0), '/account/' + addr(1)]);
    });
});

describe('on the real page: events', () => {
    test('filtered: the transactions in order, each once; after a reload the link back opens the list with its filter and the routine events', async () => {
        const list = [event(0), event(0, { method: 'Deposit' }), event(1, { txHash: null }), event(2, { section: 'staking' }), event(3)];
        const api = { '/api/events': { events: list, status: 'Synced' }, ...Object.fromEntries(list.filter(e => e.txHash).map(e => [`/api/extrinsic/${e.block}/${e.txHash}`, txAnswer(e.block, e.txHash)])) };
        const open = (i) => ({ click: '#full-events-list tbody a[href^="/tx/"]', nth: i });
        const LIST = { js: `[document.querySelector('#full-events-list [data-col="section"].table-col-filter')?.value, document.querySelectorAll('#full-events-list tbody tr').length, document.getElementById('events-routine').checked, location.pathname]` };
        const pick = { js: `(() => { const s = document.querySelector('#full-events-list [data-col="section"].table-col-filter'); s.value = 'balances'; s.dispatchEvent(new window.Event('change', { bubbles: true })); return '~'; })()` };
        const one = await page({ path: 'events', api, steps: [open(0), SEEN(TX), next, SEEN(TX), { back: true }, { click: '#events-routine' }, pick, LIST, open(0), next, SEEN(TX), { js: `[sessionStorage.getItem('pdex-pager-v1'), history.state]` },
            { back: true }, LIST, { click: '#full-events-list tbody a[href^="/account/"]' }, HREFS(ACC)] });
        const [a, b, left, c, [stored, state], back, plain] = one.dumps.filter(d => d !== '~');
        assert.deepEqual([a, b, c].map(x => x.slice(1, 3)), [['1 of 3', `/tx/900/${hash(1)}`], ['2 of 3', `/tx/898/${hash(3)}`], ['2 of 2', `/tx/897/${hash(4)}`]]);
        assert.deepEqual([left, back, plain], [['balances', 4, true, '/events'], left, []]);
        const two = await page({ path: `tx/897/${hash(4)}`, api, session: { 'pdex-pager-v1': stored }, state, steps: [SEEN(TX), { click: `#${TX} .ui-page-back` }, LIST] });
        assert.deepEqual([two.dumps[0][1], two.dumps[1]], ['2 of 2', left]);
    });
});

describe('on the real page: discussions', () => {
    const PLACE = { js: `[document.querySelector('#discussions-threads-table .table-global-search')?.value, Array.from(document.querySelectorAll('#discussions-threads-table tbody a'), a => a.textContent), location.pathname]` };
    test('searched and sorted: Next is the row below; Back, and the link back after a reload, are the same list; any other visit starts afresh', async () => {
        const go = (to) => ({ js: `(() => { const a = document.createElement('a'); a.href = '${to}'; document.querySelector('.app-container').append(a); a.click(); a.remove(); return '~'; })()` });
        const how = [{ click: '#discussions-threads-table th[data-col="title"] button' }, { type: '#discussions-threads-table .table-global-search', value: 'a', input: true }];
        const r = await page({ path: 'discussions', api: threadApi(), steps: [...how, PLACE, threadLink(0), SEEN(DISC), HREFS(DISC), LEN, next, SEEN(DISC), LEN, { js: `[sessionStorage.getItem('pdex-pager-v1'), history.state]` }, { back: true }, PLACE, go('/help'), go('/discussions'), PLACE] });
        const [left, a, hrefs, len, b, len2, [stored, state], back, fresh] = r.dumps.filter(d => d !== '~');
        const n = left[1].length;
        assert.ok(n >= 2, 'the search leaves some');
        assert.deepEqual([a.slice(1, 3), b.slice(1, 3)], [[`1 of ${n}`, '/discussions/' + THREADS.find(t => links.threadTitleText(t) === left[1][0]).id], [`2 of ${n}`, '/discussions/' + THREADS.find(t => links.threadTitleText(t) === left[1][1]).id]]);
        assert.deepEqual([hrefs[0], len2, back, fresh[0]], ['/discussions', len, left, '']);
        const two = await page({ path: b[2].slice(1), api: threadApi(), session: { 'pdex-pager-v1': stored }, state, steps: [SEEN(DISC), { click: '.ui-pager-back' }, PLACE] });
        assert.deepEqual([two.dumps[0][1], two.dumps[1]], [`2 of ${n}`, left]);
    });
    test('the list answers late, after a thread was opened: the thread stays', async () => {
        const go = { js: `(() => { const a = document.createElement('a'); a.href = '/discussions/proposal-9'; document.querySelector('.app-container').append(a); a.click(); a.remove(); return '~'; })()` };
        for (const late of [{ threads: THREADS, __after: 250 }, { __status: 500, error: 'overdue', __after: 250 }]) {
            const r = await page({ path: 'discussions', api: { ...threadApi(), '/api/discussions': late }, steps: [go, { js: '1', wait: 400 }, SEEN(DISC), HREFS(DISC)] });
            assert.match(r.dumps.at(-2)[0], /^Treasury: spend local/); assert.deepEqual(r.dumps.at(-1), [], 'a direct link has no pager');
        }
    });
    test('a typed post is asked about; declining keeps it', async () => {
        const text = { js: `[location.pathname, document.getElementById('discuss-post-input')?.value ?? null]` };
        const r = await page({ path: 'discussions', seed, api: threadApi(), steps: [body, threadLink(0), { type: '#discuss-post-input', value: 'my words', input: true }, next, { click: '[data-confirm="cancel"]' }, text, next, { click: '[data-confirm="confirm"]' }, text] });
        assert.deepEqual(r.dumps.filter(d => d !== '~'), [['/discussions/referendum-5', 'my words'], ['/discussions/proposal-9', '']]);
    });
});

describe('on the real page: Home', () => {
    const blocks = [903, 902, 901].map(n => ({ number: n, hash: hash(n), timestamp: 1e12, extrinsicsCount: 1, eventsCount: 1 }));
    const txs = [0, 1].map(n => ({ hash: `${800 - n}-1`, txHash: hash(n + 1), eventDerived: true, block: 800 - n, method: 'balances.transfer', from: ACCOUNT, to: ACCOUNT, amount: '1.00 PDEX', timestamp: 1e12 - n, status: 'success' }));
    const api = { ...Object.fromEntries([904, 903, 902, 901, 900].map(n => ['/api/block/' + n, { hash: hash(n), date: 1e12, block: { header: { number: String(n) } } }])), ['/api/block/' + hash(903)]: { hash: hash(903), date: 1e12, block: { header: { number: '903' } } },
        ...Object.fromEntries(txs.map(t => [`/api/extrinsic/${t.block}/${t.txHash}`, txAnswer(t.block, t.txHash)])), '/api/blocks': { blocks, status: 'Synced' }, '/api/transactions': { transactions: txs, status: 'Synced', totalCount: 2 } };
    test('blocks as shown, a hash is the same block, and past the last by number; one Back is Home', async () => {
        const r = await page({ path: '', api, steps: [{ click: '#blocks-list a.item-link' }, SEEN(BLOCK), HREFS(BLOCK), LEN, next, next, SEEN(BLOCK), next, SEEN(BLOCK), LEN, { back: true }, { js: 'location.pathname' }] });
        const [a, hrefs, len, last, past, len2, at] = r.dumps;
        assert.deepEqual([a[1], hrefs], ['1 of 3', ['/', '/block/902']]);
        assert.deepEqual([last, past].map(x => x.slice(1, 3)), [['3 of 3', '/block/901'], ['4 of 53', '/block/900']]);
        assert.deepEqual([len2, at], [len, '/']);
    });
    test('transactions end; the account and block links of a row bring no list; the link back after a reload is Home', async () => {
        const r = await page({ path: '', api: { ...api, ...accountApi() }, steps: [{ click: '#transactions-list a.item-title' }, next, SEEN(TX), HREFS(TX), { js: `[sessionStorage.getItem('pdex-pager-v1'), history.state]` }, { back: true }, { click: '#transactions-list a[href^="/account/"]' }, HREFS(ACC)] });
        assert.deepEqual([r.dumps[0].slice(1, 3), r.dumps[1], r.dumps[3]], [['2 of 2', `/tx/799/${hash(2)}`], ['/', `/tx/800/${hash(1)}`], []]);
        const [stored, state] = r.dumps[2];
        const two = await page({ path: `tx/799/${hash(2)}`, api, session: { 'pdex-pager-v1': stored }, state, steps: [SEEN(TX), { click: `#${TX} .ui-page-back` }, { js: 'location.pathname' }] });
        assert.deepEqual([two.dumps[0][1], two.dumps[1], two.page], ['2 of 2', '/', 'home']);
    });
});

describe('on the real page: the watchlist', () => {
    const watched = Object.fromEntries([['address', addr(1), 'Savings', 3], ['address', addr(2), addr(2), 2], ['validator', addr(3), 'Val', 1], ['block', '903', 'Block 903', 4], ['referendum', '4', 'Ref 4', 5]].map(([kind, id, label, addedAt]) => [`${kind}:${id}`, { kind, id, label, addedAt }]));
    const go = (href) => ({ click: `#watchlist-content a[href="${href}"]` });
    test('a group in the order shown, by its label; nothing of it is written, and after a reload there is no pager', async () => {
        const api = { ...holderApi(), '/api/block/903': { hash: hash(903), date: 1e12, block: { header: { number: '903' } } } };
        const r = await page({ path: 'watchlist', seed: { pdex_watchlist_v1: JSON.stringify(watched) }, api, steps: [go('/account/' + addr(1)), SEEN(ACC), { js: `document.querySelector('#${ACC} [data-pager-step="next"]')?.getAttribute('aria-label')` }, next, SEEN(ACC), HREFS(ACC), KEYS, { js: 'history.state' },
            { back: true }, { js: 'location.pathname' }, go('/block/903'), SEEN(BLOCK), { back: true }, go('/democracy'), { js: `history.state && history.state.pager || 'none'` }] });
        const [a, name, b, hrefs, stored, state, back, block, gov] = r.dumps;
        assert.deepEqual([a[1], b.slice(1, 3), hrefs], ['1 of 2', ['2 of 2', '/account/' + addr(2)], ['/watchlist', '/account/' + addr(1)]]);
        assert.match(name, /^Next account, es/);
        assert.deepEqual([stored, back, block[1], gov], [null, '/watchlist', '1 of 1', 'none']);
        assert.equal(typeof state.pager, 'string');
        assert.doesNotMatch(JSON.stringify(state), /es\w{40}|Savings/);
        const two = await page({ path: 'account/' + addr(2), api, state, steps: [HREFS(ACC)] });
        assert.deepEqual(two.dumps[0], []);
    });
});

describe('a governance item opened from its list, with its discussion on the page', () => {
    test('the pager is that of the item, while the thread loads, once it is drawn, and when it fails: one, with its names, its position and its next item', async () => {
        const BOX = 'governance-details-content', refs = [8, 5, 3];
        const item = (i) => ({ kind: 'referendum', id: i, index: i, title: `Referendum #${i}: x.y`, status: 'Ongoing', tally: { known: true, ayes: 1, nays: 1, turnout: 1 }, endBlock: 900, currentBlock: 100, timeline: [], thread: { id: 'referendum-' + i, posts: 0, links: [] } });
        const thread = (i) => ({ thread: { ...THREADS[0], id: 'referendum-' + i, refIndex: i }, posts: [{ id: 1, author: ACCOUNT, content: 'words on ' + i, createdAt: 1e12 }], earlier: [] });
        const api = { ...Object.fromEntries(refs.flatMap(i => [[`/api/democracy/referendum/${i}`, item(i)], [`/api/discussions/referendum-${i}`, { 8: { ...thread(8), __after: 5000 }, 5: thread(5), 3: { __status: 500, error: 'no answer' } }[i]]])),
            '/api/democracy': { referenda: refs.map(refIndex => ({ refIndex, status: 'Ongoing', ayes: 1, nays: 1, turnout: 1, endBlock: 900, tallyKnown: 1 })), publicProposals: [], referendumCount: 9, publicPropCount: 0, status: 'Synced', currentBlock: 100, launchPeriod: 50 } };
        const look = { js: `[document.querySelector('#${BOX} [data-gd-thread] .discussion-post')?.textContent.match(/words on \\d/)?.[0] ?? null, document.querySelectorAll('.page-section:not([style*="none"]) .ui-pager').length, document.querySelectorAll('#${BOX} [data-gd-thread] .ui-pager').length,
            Array.from(document.querySelectorAll('#${BOX} .ui-pager [data-pager-step]'), a => a.getAttribute('aria-label')), document.querySelector('#${BOX} .ui-pager-pos')?.textContent ?? null, location.pathname, history.length]` };
        const r = await page({ path: 'democracy', api, steps: [{ click: '[data-demtab="referenda"]' }, { click: '#dem-referenda-table tbody a.gov-item-link', nth: 0, wait: 100 }, look, step('next', 150), look, HREFS(BOX), step('next', 150), look, { js: `/Could not load this/.test(document.querySelector('#${BOX} [data-gd-thread]')?.textContent)` }, step('prev', 150), look] });
        const [loading, drawn, hrefs, failed, words, back] = r.dumps, len = loading[6];
        assert.deepEqual(loading.slice(0, 3).concat(loading.slice(4)), [null, 1, 0, '1 of 3', '/democracy/referendum/8', len]);
        assert.deepEqual(drawn, ['words on 5', 1, 0, ['Previous referendum, #8', 'Next referendum, #3'], '2 of 3', '/democracy/referendum/5', len], 'a step takes the place of the item it left');
        assert.deepEqual(hrefs, ['/democracy', '/democracy/referendum/8', '/democracy/referendum/3']);
        assert.deepEqual([failed.slice(0, 3).concat(failed.slice(4)), words], [[null, 1, 0, '3 of 3', '/democracy/referendum/3', len], true]);
        assert.deepEqual(back, drawn, 'and the steps work under a thread that could not be read');
    });
});

describe('by a direct link', () => {
    test('an account and a thread have no pager, and nothing is written', async () => {
        const a = await page({ path: 'account/' + addr(0), api: holderApi(), steps: [SEEN(ACC), HREFS(ACC), KEYS] });
        const t = await page({ path: 'discussions/referendum-5', api: threadApi(), steps: [SEEN(DISC), HREFS(DISC), KEYS] });
        assert.deepEqual([a.dumps[0][0], a.dumps[1], a.dumps[2]], ['Account', [], null]);
        assert.match(t.dumps[0][0], /^Raise the cap/); assert.deepEqual(t.dumps.slice(1), [[], null]);
    });
});

describe('the words', () => {
    test('the saved data page names the new lists, and says what is never written', () => {
        const row = INDEX_HTML.split('\n').find(l => l.includes('<td class="legal-cell"><code>pdex-pager-v1</code>'));
        for (const w of ['holders', 'events', 'discussions', 'Home']) assert.ok(row.includes(w), w);
        assert.match(row, /watchlist[^<]*never|never[^<]*watchlist/i);
        const p = INDEX_HTML.split('\n').find(l => l.includes('We do not use <code>sessionStorage</code> for wallet state'));
        assert.match(p, /watchlist/i);
        for (const l of [row, p]) assert.doesNotMatch(l, /[\u2013\u2014]/);
    });
});
