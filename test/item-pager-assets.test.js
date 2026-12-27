// The item pager on the asset lists (#304): assets and LP tokens, with and without an account. The order, the real view
// with the real pager on a chain in memory, and the real page. The shared parts are in test/item-pager-chain-lists.test.js.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { Subject } from 'rxjs';
import { encodeAddress } from '@polkadot/util-crypto';
import { chainFixture, reviewWorld, addr, event } from './helpers/call-review-world.js';
import * as P from '../lib/item-pager.js';
import { createItemPager } from '../lib/item-pager-view.js';
import { createChainPages } from '../lib/chain-pages.js';
import { wireCloseControls, anyDialogHeld } from '../lib/close-control.js';
import { mountAssetDirectory } from '../lib/asset-directory-view.js';
import { runPage, INDEX_HTML } from './helpers/head-page.js';
import { readRepo } from './helpers/source.js';

const KEY = 'pdex-pager-v1', A = addr(9), B = addr(8), A42 = encodeAddress(A, 42), BIG = '340282366920938463463374607431768211455';
const some = (x) => ({ isSome: true, isNone: false, unwrap: () => x }), none = { isSome: false, isNone: true };
const quiet = (ms = 15) => new Promise(r => setTimeout(r, ms));
async function until(what, name) { for (let i = 0; i < 2000 && !what(); i++) await quiet(1); assert.ok(what(), name); }
function gate() { const g = {}; g.promise = new Promise((y, n) => { g.yes = y; g.no = n; }); g.promise.catch(() => {}); return g; }
const range = (from, n) => Array.from({ length: n }, (_, i) => String(from + i));
const row = (id, o = {}) => ({ pallet: 'assets', id: String(id), symbol: null, name: null, ...o });
const snap = (list, path, rows, state = {}) => { assert.ok(P.LISTS[list], `no list ${list}`); return P.takeSnapshot({ list, path, rows, state }); };
const model = (s, id) => P.pagerModel({ snapshot: s, kind: 'asset', id });

describe('the order', () => {
    test('an item is its kind, account and number, written in one way; nothing else becomes an address', () => {
        assert.ok(P.LISTS.assets && P.LISTS['account-assets'], 'the two lists');
        const pool = { pallet: 'poolAssets' };
        assert.deepEqual(P.idsOf('assets', [row(7), row(0), row(BIG), row('07'), row(-1), row('7&q=x'), row(7), row('1'.repeat(40))]), ['id=7', 'id=0', 'id=' + BIG]);
        assert.deepEqual(P.idsOf('assets', [row(7, pool)]), ['pool=1&id=7']);
        assert.deepEqual(P.idsOf('account-assets', [row(7, { address: A }), row(7, { ...pool, address: A }), row(7, { address: 'x y' })]), [`account=${A}&id=7`, `pool=1&account=${A}&id=7`]);
        for (const id of ['id=7', 'pool=1&id=7', `pool=1&account=${A}&id=7`]) {
            assert.equal(P.itemPath('asset', id), 'assets?' + id);
            assert.equal(P.idInPath('asset', 'assets?' + id), id);
            assert.equal(P.pagerModel({ kind: 'asset', id, number: 7, head: 20 }), null, 'no natural neighbours');
        }
    });
    test('names as the card shows them, the number without one, and a link back to the very list', () => {
        const rows = [row(7, { symbol: 'ABC', name: 'Alpha' }), row(9, { name: 'Beta' }), row(BIG)];
        const s = snap('assets', 'assets?id=9', rows, { pool: false, q: 'a&b=1', kept: 'k', page: 1 }), m = model(s, 'id=9');
        assert.deepEqual([m.prev.href, m.position, m.next.href], ['/assets?id=7', '2 of 3', '/assets?id=' + BIG]);
        assert.deepEqual([m.prev.name, m.next.name, m.said], ['Previous asset, ABC', 'Next asset, #340282…1455', 'Asset Beta, 2 of 3']);
        assert.deepEqual([m.back.text, m.back.href, m.label], ['Assets', '/assets?q=a%26b%3D1', 'Assets list']);
        assert.equal(model(s, 'id=' + BIG).next.name, 'Next asset, load more');
        const pool = snap('assets', 'assets?pool=1&id=7', [row(7, { pallet: 'poolAssets', symbol: 'ABC' })], { pool: true, q: '' });
        assert.deepEqual([model(pool, 'pool=1&id=7').said, model(pool, 'pool=1&id=7').back.text, model(pool, 'pool=1&id=7').back.href], ['Asset LP token ABC, 1 of 1', 'LP tokens', '/assets?pool=1']);
        const of = snap('account-assets', `assets?account=${A}&id=7`, [row(7, { address: A })], { pool: false, account: A, q: 'x' });
        assert.equal(model(of, `account=${A}&id=7`).back.href, `/assets?account=${A}&q=x`);
    });
    test('a link to another kind, another account or another page brings no list', () => {
        const rows = [row(7, { address: A })], state = { pool: false, account: A, q: '' };
        for (const path of ['assets?id=7', `assets?pool=1&account=${A}&id=7`, `assets?account=${B}&id=7`, 'account/' + A, 'assets', 'bounties?id=7']) assert.equal(snap('account-assets', path, rows, state), null, path);
        assert.equal(model(snap('account-assets', `assets?account=${A}&id=7`, rows, state), 'id=7'), null, 'and its order is for no other page');
    });
    test('the list of an account is never written, the public ones are, with what was searched', () => {
        const m = new Map(), b = { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); }, removeItem: k => m.delete(k) };
        const store = P.createPagerStore({ storage: () => b });
        const of = snap('account-assets', `assets?account=${A}&id=7`, [row(7, { address: A })], { pool: false, account: A, q: '' });
        store.save(of, 0);
        assert.equal([...m.values()].join('').includes(A), false);
        assert.ok(store.get(of.id));
        const s = snap('assets', 'assets?pool=1&id=7', [row(7, { pallet: 'poolAssets' })], { pool: true, q: 'abc', kept: 'k', page: 2 });
        store.save(s, 0);
        const again = P.createPagerStore({ storage: () => b });
        assert.equal(again.get(of.id), null);
        assert.deepEqual([model(again.get(s.id), 'pool=1&id=7').back.href, P.placeOf('assets', again.get(s.id).state).page], ['/assets?pool=1&q=abc', 2]);
    });
});

// ── the real view, the real pager, a chain in memory ──
let chain;
before(async () => { chain = await chainFixture(); });
after(async () => { await chain.disconnect(); });

// assets / pool: the ids in chain order. symbol(id): of its metadata. left: { path, state, session }, as after a reload.
async function world({ assets = [], pool = [], symbol = (id) => 'T' + id, left = null, confirmFn = () => true, signer = async () => null } = {}) {
    const w = reviewWorld(chain), { api } = w, me = w.pair.address, win = new Window({ url: 'https://explorer.test/' + (left ? left.path : 'home'), width: 1280 }), doc = win.document;
    doc.body.innerHTML = '<section class="page-section"><div id="asset-directory"></div></section>';
    const x = { ...w, win, doc, root: doc.getElementById('asset-directory'), gen: 0, depth: 0, reads: [], heads: 0, slow: null, fail: false, offline: '', asked: [], resets: [], late: new Map() };
    const details = { owner: me, issuer: me, admin: me, freezer: me, status: 'Live', isSufficient: false, supply: '900719925474099300', minBalance: '10', deposit: '1', accounts: 2, approvals: 0 };
    const pallet = (name, ids) => {
        const asset = Object.assign(async (id) => { if (x.late.has(String(id))) await x.late.get(String(id)).promise; return ids.includes(String(id)) ? some(details) : none; }, { entriesPaged: async ({ pageSize, startKey }) => {
            x.reads.push([name, startKey || null, x.at_]);
            if (x.slow) await x.slow.promise;
            if (x.fail) throw new Error('The node did not answer.');
            return ids.slice(startKey ? ids.findIndex(k => 'k' + k === startKey) + 1 : 0).slice(0, pageSize).map(k => [{ args: [k], toHex: () => 'k' + k }, some(details)]);
        } });
        const metadata = Object.assign(async (id) => ({ deposit: '1', name: '', symbol: new TextEncoder().encode(symbol(String(id))), decimals: 2, isFrozen: false }), { size: async () => 1 });
        return { asset, metadata, nextAssetId: async () => none, account: async () => some({ balance: '1234000', status: 'Liquid', reason: { isConsumer: true } }), approvals: async () => none };
    };
    api.query.assets = pallet('assets', assets); api.query.poolAssets = pallet('poolAssets', pool);
    const system = api.query.system.account;
    api.query.system.account = async (a) => ({ ...await system(a), providers: 1 });
    api.rpc.chain.getFinalizedHead = async () => '0x' + String(++x.heads).padStart(64, '0');
    api.at = async (block) => { x.at_ = Number(BigInt(String(block)) % 1000n); return { runtimeVersion: api.runtimeVersion, query: api.query, registry: api.registry }; };
    if (left) { win.sessionStorage.setItem(KEY, left.session || '[]'); win.history.replaceState(left.state, ''); }
    let pager;
    const lists = createChainPages({ takePlace: (l) => pager.takePlace(l), mount: (...a) => pager.mount(...a) });
    x.route = async () => {
        x.gen++;
        x.resets.splice(0).forEach(f => f());
        if (win.location.pathname !== '/assets') return;
        mountAssetDirectory(x.root, { search: win.location.search, getApi: async () => api, navigate, error: () => x.offline || null, lists,
            signing: { getContext: w.context, multisigs: () => [], watch: f => x.resets.push(f), getSigner: signer } });
        await quiet();
    };
    function navigate(path, { replace = false, pager: id = null } = {}) {
        const state = replace ? win.history.state : {};
        if (id) state.pager = id;
        win.history[replace ? 'replaceState' : 'pushState'](state, '', '/' + path.replace(/^\//, ''));
        if (!replace) x.depth++;
        return x.route();
    }
    pager = createItemPager({ doc, win, generation: () => x.gen, depth: () => x.depth, navigate, confirmFn: (m) => { x.asked.push(m); return confirmFn(); }, older: lists.older,
        tables: { assets: s => lists.table('assets', s), 'account-assets': s => lists.table('account-assets', s) } });
    win.addEventListener('popstate', () => { x.depth = Math.max(0, x.depth - 1); x.route(); });
    wireCloseControls(doc, { getDepth: () => x.depth, setDepth() {}, back() {}, navigate, confirmFn: () => true });
    Object.assign(x, {
        navigate, q: s => x.root.querySelector(s), all: s => Array.from(x.root.querySelectorAll(s)),
        click: async (s) => { const el = typeof s === 'string' ? x.q(s) : s; assert.ok(el, `nothing to press: ${s}`); el.click(); await quiet(); },
        open: (path) => x.click(`a[href="/${path}"]`), step: (k) => x.click(`[data-pager-step="${k}"]`),
        at: () => win.location.pathname + win.location.search, note: () => x.q('.ui-pager-live')?.textContent ?? null, pos: () => x.q('.ui-pager-pos')?.textContent ?? null,
        status: () => x.q('.asset-directory > [role="status"]').textContent, notice: () => x.q('.asset-directory > [role="status"]').textContent, ids: () => x.all('.asset-id').map(e => e.title), go: async (n) => { win.history.go(n); await quiet(30); },
        type: (s, v) => { const el = x.q(s); assert.ok(el, s); el.value = v; el.dispatchEvent(new win.Event('input', { bubbles: true })); },
        stored: () => JSON.stringify(Object.entries(win.sessionStorage)) + (win.sessionStorage.getItem(KEY) || '') + JSON.stringify(win.history.state),
        close: async () => { await quiet(); w.drop?.(); await win.happyDOM.close(); assert.equal(anyDialogHeld(), false); }
    });
    await x.route();
    return x;
}
const ass = (id, { pool, account } = {}) => `assets?${pool ? 'pool=1&' : ''}${account ? `account=${account}&` : ''}id=${id}`;
const with_ = (name, opts, run) => test(name, async () => { const x = await world(opts); try { await run(x); } finally { await x.close(); } });
const LONG = { assets: range(1, 26), pool: range(1, 14) };

describe('assets, opened from the list', () => {
    with_('the order is every page read; one Back is the same page of the list, drawn without a read', LONG, async (x) => {
        await x.navigate('assets'); await x.click('[data-next]');
        assert.deepEqual([x.ids()[0], x.status()], ['13', 'Page 2, finalized']);
        const len = x.win.history.length, reads = x.reads.length;
        await x.open(ass(13));
        assert.deepEqual([x.at(), x.pos(), x.q('.ui-pager-back')?.getAttribute('href'), x.all('h1').length], ['/' + ass(13), '13 of 24', '/assets', 1]);
        assert.ok(x.all('a').find(a => a.textContent === 'All assets').closest('[hidden]'), 'All assets gives way to the link back');
        await x.step('prev');
        assert.deepEqual([x.at(), x.pos(), x.ids()], ['/' + ass(12), '12 of 24', ['12']]);
        await x.step('next'); await x.step('next');
        assert.deepEqual([x.at(), x.win.history.length, x.reads.length], ['/' + ass(14), len + 1, reads]);
        await x.go(-1);
        assert.deepEqual([x.at(), x.ids(), x.status(), x.reads.length], ['/assets', range(13, 12), 'Page 2, finalized', reads]);
        await x.click('[data-previous]');
        assert.deepEqual([x.ids()[0], x.reads.length], ['1', reads]);
    });
    with_('past the last row it reads on, all of one finalized block, and ends', LONG, async (x) => {
        await x.navigate('assets'); await x.open(ass(12));
        x.slow = gate(); await x.step('next');
        assert.deepEqual([x.note(), x.at()], ['Loading more assets…', '/' + ass(12)]);
        await x.step('next'); x.slow.yes(); x.slow = null; await quiet();
        assert.deepEqual([x.at(), x.pos(), x.reads.map(r => r[2])], ['/' + ass(13), '13 of 24', [1, 1]]);
        await x.navigate(ass(24), { replace: true }); await x.step('next'); await x.step('next'); await x.step('next');
        assert.deepEqual([x.at(), x.note(), x.reads.length, x.heads > 1], ['/' + ass(26), 'Last in list', 3, true]);
        await x.go(-1); await x.click('[data-next]'); await x.click('[data-next]');
        assert.deepEqual([x.ids(), x.reads.length, x.q('[data-next]')], [['25', '26'], 3, null], 'the button takes what the pager read');
    });
    with_('a page that fails is asked for again, in the words of this list; offline too', LONG, async (x) => {
        await x.navigate('assets'); await x.open(ass(12));
        x.fail = true; await x.step('next');
        assert.deepEqual([x.note(), x.at()], ['Could not load more assets. Press Next to try again.', '/' + ass(12)]);
        x.fail = false; x.offline = 'Offline'; await x.step('next');
        assert.match(x.note(), /^Could not load more assets/);
        x.offline = ''; await x.step('next');
        assert.equal(x.at(), '/' + ass(13));
    });
    with_('Retry on the list starts afresh on a new finalized block, with no row twice', LONG, async (x) => {
        await x.navigate('assets'); await x.open(ass(2)); await x.go(-1);
        x.fail = true; await x.click('[data-next]');
        assert.deepEqual([x.ids(), x.status()], [[], 'Could not load assets.']);
        x.fail = false; await x.click('[data-retry]');
        assert.deepEqual([x.ids(), x.status(), x.reads.at(-1)[1]], [range(1, 12), 'Page 1, finalized', null]);
        assert.ok(x.reads.at(-1)[2] > x.reads[0][2], 'a newer block');
        await x.click('[data-next]'); await x.open(ass(13));
        assert.deepEqual([x.pos(), new Set(x.reads.slice(-2).map(r => r[2])).size], ['13 of 24', 1]);
    });
    with_('LP tokens stay LP tokens: the steps, the page read further and the link back', LONG, async (x) => {
        await x.navigate('assets?pool=1'); await x.open(ass(12, { pool: true }));
        assert.deepEqual([x.q('.ui-pager-back')?.getAttribute('href'), x.q('.ui-pager-back')?.textContent.includes('LP tokens')], ['/assets?pool=1', true]);
        await x.step('next');
        assert.deepEqual([x.at(), new Set(x.reads.map(r => r[0]))], ['/' + ass(13, { pool: true }), new Set(['poolAssets'])]);
        assert.match(x.q('summary strong').textContent, /^LP token/);
        await x.navigate(ass(13), { replace: true });
        assert.equal(x.pos(), null, 'the asset of the same number is another item');
    });
    test('after a reload the steps are there and the end leads back to the same list, from its first page', async () => {
        const a = await world(LONG);
        await a.navigate('assets?pool=1&q=T1'); await a.click('[data-next]'); await a.open(ass(14, { pool: true }));
        assert.equal(a.pos(), '6 of 6');
        const left = { path: ass(14, { pool: true }), state: { ...a.win.history.state }, session: a.win.sessionStorage.getItem(KEY) };
        await a.close();
        const x = await world({ ...LONG, left });
        try {
            assert.equal(x.pos(), '6 of 6');
            await x.step('next');
            assert.ok(['Last in list', P.CUT].includes(x.note())); assert.deepEqual(x.reads, []);
            await x.click('.ui-pager-back');
            assert.deepEqual([x.at(), x.ids(), x.q('.ui-pager')], ['/assets?pool=1&q=T1', ['1', '10', '11', '12'], null]);
        } finally { await x.close(); }
    });
    with_('a direct link has no pager and keeps All assets; Asset link on the page of an asset brings none either', LONG, async (x) => {
        await x.navigate(ass(3));
        const all = x.all('a').find(a => a.textContent === 'All assets');
        assert.deepEqual([x.q('.ui-pager'), all.closest('[hidden]'), all.getAttribute('href')], [null, null, '/assets']);
        const link = x.all('a').find(a => a.textContent === 'Asset link');
        link.addEventListener('click', e => e.preventDefault(), { once: true });
        await x.click(link);
        assert.equal(x.win.history.state.pager, undefined);
        await x.navigate('assets'); await x.open(ass(4));
        const before = x.win.history.state.pager, own = x.all('a').find(a => a.textContent === 'Asset link');
        assert.ok(before);
        let plain = null;
        x.doc.addEventListener('click', e => { plain = !e.defaultPrevented; e.preventDefault(); }, { once: true });
        await x.click(own);
        assert.deepEqual([plain, x.win.history.state.pager], [true, before]);
    });
    with_('owner and issuer in a card are plain links', LONG, async (x) => {
        await x.navigate('assets');
        let plain = null;
        x.doc.addEventListener('click', e => { plain = !e.defaultPrevented; e.preventDefault(); }, { once: true });
        await x.click('#assets-list a[href^="/account/"]');
        assert.deepEqual([plain, x.at(), x.win.history.state.pagerList], [true, '/assets', undefined]);
    });
    with_('a number with zeros is the same asset; one that is no number has no pager and says so', LONG, async (x) => {
        await x.navigate('assets'); await x.open(ass(7));
        await x.navigate('assets?id=007', { replace: true });
        assert.deepEqual([x.pos(), x.ids()], ['7 of 12', ['7']]);
        await x.step('next');
        assert.equal(x.at(), '/' + ass(8));
        for (const bad of ['%207', '', '7x', '-7']) {
            await x.navigate('assets?id=' + bad, { replace: true });
            assert.deepEqual([x.q('.ui-pager'), x.status()], [null, 'Invalid asset ID.'], bad);
        }
    });
    with_('one pager while it loads, when it fails and when it is gone; a late answer draws nothing', LONG, async (x) => {
        await x.navigate('assets'); x.late.set('2', gate()); x.late.set('3', gate());
        await x.open(ass(1)); await x.step('next');
        assert.deepEqual([x.pos(), x.status()], ['2 of 12', 'Loading assets…']);
        const old = x.q('.asset-directory');
        await x.step('next'); x.late.get('3').no(new Error('The node did not answer.')); await quiet();
        assert.deepEqual([x.pos(), x.status(), x.all('.ui-pager').length], ['3 of 12', 'Could not load assets.', 1]);
        x.late.get('2').yes(); await quiet();
        assert.deepEqual([old.isConnected, old.querySelectorAll('.asset-id').length, x.ids()], [false, 0, []]);
        x.late.clear(); await x.click('[data-retry]');
        assert.deepEqual([x.ids(), x.pos(), x.all('.ui-pager').length], [['3'], '3 of 12', 1]);
        x.api.query.assets.asset = Object.assign(async () => none, { entriesPaged: x.api.query.assets.asset.entriesPaged });
        await x.step('next');
        assert.deepEqual([x.pos(), x.status()], ['4 of 12', 'Asset not found.']);
    });
});

describe('a search', () => {
    const FEW = { assets: range(1, 130), symbol: (id) => (['2', '5', '14', '100'].includes(id) ? 'GOLD' + id : 'T' + id) };
    with_('only the rows that match are in the order; Next reads on with the same search, at most four pages at a press', FEW, async (x) => {
        await x.navigate('assets?q=gold');
        assert.deepEqual([x.ids(), x.reads.length], [['2', '5'], 1]);
        await x.open(ass(5));
        assert.deepEqual([x.pos(), x.q('.ui-pager-back')?.getAttribute('href')], ['2 of 2', '/assets?q=gold']);
        await x.step('next');
        assert.deepEqual([x.at(), x.pos(), x.reads.length], ['/' + ass(14), '3 of 3', 2]);
        await x.step('next');
        assert.deepEqual([x.note(), x.reads.length, x.at()], ['No match in the next assets yet. Press Next to look further.', 6, '/' + ass(14)]);
        await x.step('next');
        assert.deepEqual([x.at(), x.pos(), x.reads.length], ['/' + ass(100), '4 of 4', 9]);
        await x.go(-1);
        assert.deepEqual([x.at(), x.ids(), x.reads.length], ['/assets?q=gold', ['2', '5'], 9]);
    });
    with_('nothing in the first pages, more on the chain: the list says so and goes on', { ...FEW, symbol: (id) => (id === '60' ? 'GOLD' : 'T') }, async (x) => {
        await x.navigate('assets?q=gold');
        assert.deepEqual([x.ids(), x.status(), x.reads.length], [[], 'No matches on this page.', 4]);
        await x.click('[data-next]');
        assert.deepEqual([x.ids(), x.reads.length], [['60'], 5]);
        await x.open(ass(60));
        assert.equal(x.pos(), '1 of 1');
    });
    with_('another search never gets the pages of this one', LONG, async (x) => {
        await x.navigate('assets?q=T1'); await x.open(ass(1));
        x.type('[name="q"]', 'T2'); x.q('form').dispatchEvent(new x.win.Event('submit', { cancelable: true, bubbles: true })); await quiet();
        assert.deepEqual([x.at(), x.ids(), x.q('.ui-pager')], ['/assets?q=T2', ['2'], null]);
    });
});

describe('the list of an account', () => {
    with_('its steps keep the account; nothing of it reaches the storage or the state of an entry', LONG, async (x) => {
        await x.navigate('assets?account=' + A); await x.open(ass(12, { account: A }));
        assert.deepEqual([x.pos(), x.q('.ui-pager-back')?.getAttribute('href')], ['12 of 12', '/assets?account=' + A]);
        assert.equal(x.stored().includes(A), false);
        await x.step('next');
        assert.deepEqual([x.at(), x.pos(), x.stored().includes(A)], ['/' + ass(13, { account: A }), '13 of 24', false]);
        assert.match(x.root.textContent, /Balance12340/);
        const reads = x.reads.length;
        await x.go(-1);
        assert.deepEqual([x.at(), x.ids(), x.reads.length], ['/assets?account=' + A, range(1, 12), reads]);
        await x.navigate(ass(3), { replace: true });
        assert.equal(x.q('.ui-pager'), null);
    });
    with_('an address in another format is the same account, in the list and on the page', LONG, async (x) => {
        assert.notEqual(A42, A);
        await x.navigate('assets?account=' + A42);
        const href = x.q('#account-assets-list a[href*="id=2"]')?.getAttribute('href');
        assert.equal(href, '/' + ass(2, { account: A }));
        const reads = x.reads.length;
        await x.open(ass(2, { account: A }));
        await x.navigate(ass(3, { account: A42 }), { replace: true });
        assert.equal(x.pos(), '3 of 12');
        await x.step('next');
        assert.equal(x.at(), '/' + ass(4, { account: A }));
        await x.go(-1);
        assert.deepEqual([x.at(), x.ids().length, x.reads.length], ['/assets?account=' + A42, 12, reads]);
    });
    with_('LP tokens of an account with a search: all three stay', LONG, async (x) => {
        await x.navigate(`assets?pool=1&account=${A}&q=T1`); await x.open(ass(12, { pool: true, account: A }));
        await x.step('next');
        assert.equal(x.at(), '/' + ass(13, { pool: true, account: A }));
        await x.click('.ui-pager-back');
        assert.deepEqual([x.at(), x.ids()], [`/assets?pool=1&account=${A}&q=T1`, ['1', '10', '11', '12']]);
    });
    with_('another account reads its own list; after a reload there is no pager', LONG, async (x) => {
        await x.navigate('assets?account=' + A); await x.open(ass(1, { account: A }));
        await x.navigate(ass(1, { account: B }), { replace: true });
        assert.equal(x.q('.ui-pager'), null);
        const reads = x.reads.length;
        await x.navigate('assets?account=' + B);
        assert.equal(x.reads.length, reads + 1);
        const state = { pager: 'gone' }, y = await world({ ...LONG, left: { path: ass(2, { account: A }), state, session: x.win.sessionStorage.getItem(KEY) } });
        try { assert.deepEqual([y.q('.ui-pager'), y.ids()], [null, ['2']]); } finally { await y.close(); }
    });
});

describe('typed text and signing', () => {
    test('the search fields never ask; text in a form of the asset does, and stays when declined', async () => {
        let yes = false;
        const x = await world({ ...LONG, confirmFn: () => yes });
        try {
            await x.navigate('assets'); await x.open(ass(2));
            x.type('form [name="q"]', 'gold'); x.type('form [name="account"]', A);
            await x.step('next');
            assert.deepEqual([x.asked.length, x.at()], [0, '/' + ass(3)]);
            x.type('[name="recipient"]', A);
            await x.step('next');
            assert.deepEqual([x.asked.length, x.at(), x.q('[name="recipient"]').value], [1, '/' + ass(3), A]);
            yes = true; await x.step('next');
            assert.deepEqual([x.at(), x.q('[name="recipient"]').value], ['/' + ass(4), '']);
        } finally { await x.close(); }
    });
    test('no step while an asset is being signed; it works again afterwards', async () => {
        const wallet = gate(), x = await world({ ...LONG, signer: () => wallet.promise });
        try {
            await x.navigate('assets'); await x.open(ass(2));
            x.q('[data-asset-actions]').open = true;
            x.q('[name="recipient"]').value = addr(4); x.q('[data-asset-actions] [name="amount"]').value = '1.5';
            await x.click('[data-asset-review]');
            assert.equal(x.q('[data-pager-step="next"]')?.hasAttribute('href'), false);
            await x.step('next');
            assert.deepEqual([x.note(), x.at()], ['Finish signing first', '/' + ass(2)]);
            wallet.no(new Error('No wallet here.')); await until(() => /No wallet here/.test(x.root.textContent), 'the panel says why'); await quiet();
            assert.notEqual(x.note(), 'Finish signing first');
            await x.step('next');
            assert.equal(x.at(), '/' + ass(3));
        } finally { await x.close(); }
    });
});

describe('after a call was signed on the page of an asset', () => {
    // The real panel, review and submission; the wallet declines when x.decline is set, and the test gives each status.
    const signing_ = (name, run) => test(name, async () => {
        const statuses = new Subject(), exts = [];
        let x;
        x = await world({ ...LONG, signer: async () => ({ signPayload: async (p) => {
            if (x.decline) throw new Error('Cancelled');
            return { id: 1, signature: x.api.registry.createType('ExtrinsicPayload', p, { version: p.version }).sign(x.pair).signature };
        } }) });
        x.api.rpc.author.submitAndWatchExtrinsic = (ext) => { exts.push(ext); return statuses; };
        x.api.derive.tx.events = () => new (class extends Subject { subscribe(...a) { const s = super.subscribe(...a); this.next({ block: { extrinsics: exts }, events: [
            { phase: { isApplyExtrinsic: true, asApplyExtrinsic: { eq: (n) => n === 0 } }, ...event('system', 'ExtrinsicSuccess', [{}]) }] }); this.complete(); return s; } })();
        x.status = async (v) => { statuses.next(x.api.registry.createType('ExtrinsicStatus', v)); await quiet(); };
        x.inBlock = () => x.status({ InBlock: '0x' + '22'.repeat(32) });
        x.finalized = () => x.status({ Finalized: '0x' + '22'.repeat(32) });
        x.sign = async () => {
            x.q('[data-asset-actions]').open = true;
            x.q('[name="recipient"]').value = addr(4); x.q('[data-asset-actions] [name="amount"]').value = '1.5';
            x.q('[data-asset-review]').click();
            await until(() => x.q('.call-review'), 'the review opens: ' + x.root.textContent.slice(-300));
            x.q('.call-review').querySelectorAll('input[type="checkbox"]').forEach((c) => c.click()); x.q('[data-review-confirm]').click();
            await until(() => (x.decline ? !anyDialogHeld() : statuses.observed), 'the wallet answered: ' + x.root.textContent.slice(-300));
            await quiet();
        };
        try { await run(x); } finally { if (exts.length) await x.finalized(); await x.close(); }
    });
    signing_('Back reads the list afresh from its first page, with its account and search, after each stage of the call', async (x) => {
        const list = `assets?account=${A}&q=T1`, first = ['1', '10', '11', '12'];
        await x.navigate(list); await x.click('[data-next]'); await x.open(ass(14, { account: A }));
        await x.sign(); await x.status('Ready');
        let reads = x.reads.length;
        // Back on the list; was it read afresh?
        const back = async (name, afresh) => {
            await x.go(-1);
            assert.deepEqual([x.at(), x.ids(), x.notice(), x.reads.length], ['/' + list, first, 'Page 1, finalized', reads + (afresh ? 1 : 0)], name);
            if (afresh) assert.equal(x.reads.at(-1)[1], null, name + ': from the first page');
            reads = x.reads.length;
        };
        await back('sent', true);
        await x.open(ass(10, { account: A })); await back('nothing new', false);
        await x.open(ass(10, { account: A })); await x.inBlock(); await back('in a block', true);
        await x.finalized(); await x.open(ass(10, { account: A })); await back('finalized while the list was on screen', true);
        await x.open(ass(10, { account: A })); await back('all told', false);
    });
    signing_('Back after the wallet declined is the list as it was left', async (x) => {
        x.decline = true;
        await x.navigate('assets'); await x.click('[data-next]'); await x.open(ass(14));
        await x.sign();
        const reads = x.reads.length;
        await x.go(-1);
        assert.deepEqual([x.ids(), x.notice(), x.reads.length], [range(13, 12), 'Page 2, finalized', reads]);
    });
    signing_('Next past the end goes on in the pages of the list that was left, all of one block; then Back reads afresh', async (x) => {
        await x.navigate('assets'); await x.open(ass(12));
        await x.sign(); await x.status('Ready'); await x.inBlock();
        await x.step('next');
        assert.deepEqual([x.at(), x.pos(), x.reads.map(r => r[1])], ['/' + ass(13), '13 of 24', [null, 'k12']]);
        assert.equal(x.reads[1][2], x.reads[0][2], 'the same block');
        await x.go(-1);
        assert.deepEqual([x.ids(), x.reads.length, x.reads.at(-1)[1], x.reads.at(-1)[2] > x.reads[0][2]], [range(1, 12), 3, null, true]);
    });
});

describe('on the real page', () => {
    const next = { click: '.page-section:not([style*="none"]) [data-pager-step="next"]' };
    const look = { js: `[location.pathname + location.search, document.querySelector('#asset-directory .ui-pager-pos')?.textContent ?? null, document.querySelectorAll('#asset-directory h1').length, document.querySelectorAll('#asset-directory .ui-pager').length,
        document.querySelector('#asset-directory [data-all-link]')?.hidden ?? null, document.querySelector('#asset-directory .ui-pager-live')?.textContent ?? null, history.length]` };
    test('a step mounts the page again with only another query; the end leads to the list, and so does the link back', async () => {
        const ids = ['pool=1&id=1', 'pool=1&id=2'], session = JSON.stringify([{ id: 'left', list: 'assets', kind: 'asset', ids, total: 2, offset: 0, state: { pool: true, q: 'a', kept: 'gone', page: 1 } }]);
        const r = await runPage({ path: 'assets?pool=1&id=1', state: { pager: 'left' }, session: { [KEY]: session }, steps: [look, next, look, next, look, { click: '.ui-pager-back' }, look] });
        assert.deepEqual(r.errors, []);
        const [a, b, c, d] = r.dumps;
        assert.deepEqual([a.slice(0, 5), b.slice(0, 5), b[6]], [['/assets?pool=1&id=1', '1 of 2', 1, 1, true], ['/assets?pool=1&id=2', '2 of 2', 1, 1, true], a[6]]);
        assert.deepEqual([c[0], c[5]], ['/assets?pool=1&id=2', P.CUT]);
        assert.deepEqual([d[0], d[1], d[3]], ['/assets?pool=1&q=a', null, 0]);
    });
    test('script.js gives the page the shared kept lists, and the pager their rows', () => {
        const s = readRepo('script.js', import.meta.url);
        assert.match(s, /mountAssetDirectory\([\s\S]{0,1200}?lists: chainPages/);
        assert.match(s, /\bassets: \((\w+)\) => chainPages\.table\('assets', \1\)/);
        assert.match(s, /'account-assets': \((\w+)\) => chainPages\.table\('account-assets', \1\)/);
        assert.ok(s.split('\n').length < 14330);
    });
    test('the saved data page names the list, and says that of an account is not written', () => {
        const row = INDEX_HTML.split('\n').find(l => l.includes('<td class="legal-cell"><code>pdex-pager-v1</code>'));
        assert.match(row, /preimages, bounties, assets/);
        assert.match(row, /the assets and transfers of an account, .* never written here/);
        assert.match(INDEX_HTML, /The order of your watchlist and of the assets and transfers of an account, yours included, stays in the memory/);
        assert.doesNotMatch(row, /[\u2013\u2014]/);
    });
});
