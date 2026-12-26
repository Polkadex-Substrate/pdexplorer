// The item pager on the lists whose pages are read from the chain (#304): preimages and bounties. The order, the pages kept
// in memory (lib/chain-pages.js), the real views with the real pager on a chain in memory, and the real page.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { stringToHex } from '@polkadot/util';
import { blake2AsHex } from '@polkadot/util-crypto';
import { chainFixture, reviewWorld, addr } from './helpers/call-review-world.js';
import * as P from '../lib/item-pager.js';
import { createItemPager } from '../lib/item-pager-view.js';
import { wireCloseControls, anyDialogHeld } from '../lib/close-control.js';
import { mountPreimages } from '../lib/preimage-directory-view.js';
import { mountBounties } from '../lib/bounty-view.js';
import { runPage, INDEX_HTML, STYLES_CSS } from './helpers/head-page.js';
import { readRepo } from './helpers/source.js';

const { createChainPages } = await import('../lib/chain-pages.js').catch(() => ({}));
const chainPages = (deps) => { assert.ok(createChainPages, 'lib/chain-pages.js is missing'); return createChainPages(deps); };
const KEY = 'pdex-pager-v1', unit = 1000000000000n;
const hash = (n) => '0x' + n.toString(16).padStart(8, '0').repeat(8);
const some = (x) => ({ isSome: true, isNone: false, unwrap: () => x }), none = { isSome: false, isNone: true };
const later = setTimeout;   // the real clock, also while a test turns its own
const quiet = (ms = 15) => new Promise(r => later(r, ms));
async function until(what, name) { for (let i = 0; i < 2000 && !what(); i++) await quiet(1); assert.ok(what(), name); }
function gate() { const g = {}; g.promise = new Promise((y, n) => { g.yes = y; g.no = n; }); g.promise.catch(() => {}); return g; }
const snap = (list, path, rows, state = {}) => { assert.ok(P.LISTS[list], `no list ${list}`); return P.takeSnapshot({ list, path, rows, state }); };
const model = (s, id, over = {}) => P.pagerModel({ snapshot: s, kind: s.kind, id, ...over });
const steps = (m) => [m.prev.href || m.prev.reason, m.position, m.next.href || m.next.reason];

describe('the order', () => {
    const rows = [1, 2, 3].map(n => ({ hash: hash(n) }));
    test('a preimage is a hash of 64 in lower case, a bounty a plain number; neither has natural neighbours', () => {
        const bad = [hash(1).toUpperCase(), hash(1) + '0', '0x12', 'x', hash(1) + '&a=1', '../wallet'];
        assert.deepEqual(P.idsOf('preimages', [...rows, ...bad.slice(1).map(h => ({ hash: h }))]), rows.map(r => r.hash));
        assert.deepEqual(P.idsOf('bounties', [{ id: 7 }, { id: 0 }, { id: '07' }, { id: -1 }, { id: '7&new=1' }, { id: 7 }]), ['7', '0']);
        assert.deepEqual([P.itemPath('preimage', hash(1)), P.itemPath('bounty', '7')], ['preimages?hash=' + hash(1), 'bounties?id=7']);
        for (const [kind, id] of [['preimage', hash(1)], ['bounty', '7']]) assert.equal(P.pagerModel({ kind, id, number: 7, head: 20 }), null, kind);
    });
    test('names, the link back, and "load more" at the end of what was read', () => {
        const s = snap('preimages', 'preimages?hash=' + hash(2), rows, { kept: 'k', page: 1 }), m = model(s, hash(2));
        assert.deepEqual(steps(m), ['/preimages?hash=' + hash(1), '2 of 3', '/preimages?hash=' + hash(3)]);
        assert.deepEqual([m.back.href, m.back.text, m.prev.name], ['/preimages', 'Preimages', 'Previous preimage, 0x00000001…']);
        assert.deepEqual([model(s, hash(3)).next.more, model(s, hash(3)).next.name], [true, 'Next preimage, load more']);
        s.ended = true;
        assert.equal(model(s, hash(3)).next.reason, 'Last in list');
        const b = snap('bounties', 'bounties?id=9', [{ id: 9 }, { id: 4 }]);
        assert.deepEqual([model(b, '9').next.name, model(b, '9').title, model(b, '9').back.href], ['Next bounty, #4', 'Bounty #9', '/bounties']);
        assert.equal(snap('bounties', 'preimages?hash=' + hash(1), [{ id: 9 }]), null, 'a link to something else brings no list');
    });
    test('the transaction lists keep their words', () => {
        const s = snap('transactions', `tx/9/${hash(1)}`, [{ block: 9, txHash: hash(1) }]);
        assert.equal(model(s, `9/${hash(1)}`).next.name, 'Next transaction, load older');
    });
    test('they are written like any public list, with the page they were left at', () => {
        const m = new Map(), b = { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); }, removeItem: k => m.delete(k) };
        const s = snap('preimages', 'preimages?hash=' + hash(2), rows, { kept: 'k', page: 2 });
        P.createPagerStore({ storage: () => b }).save(s, 1);
        const again = P.createPagerStore({ storage: () => b }).get(s.id);
        assert.deepEqual([again.ids, P.placeOf('preimages', again.state)], [s.ids, { kept: 'k', page: 2 }]);
        assert.deepEqual(P.placeOf('bounties', { kept: 4, page: 2 }), {});
        assert.equal(P.placeOf('bounties', { kept: 'k', page: -1 }).page, 1);
    });
});

describe('the pages that were read', () => {
    const reader = (pages, calls = []) => Object.assign(async (cursor) => { calls.push(cursor); const i = cursor ?? 0; return { rows: pages[i].map(id => ({ id })), next: i + 1 < pages.length ? i + 1 : null }; }, { calls });
    test('the list and the pager share one read, one cursor and one end', async () => {
        const c = chainPages(), read = reader([[1], [2], [3]]), e = c.open('bounties', { read });
        await e.more();
        const state = c.table('bounties').getPlace();
        const [a, b] = await Promise.all([e.more(), c.older(state, 'bounties', ['1'])]);
        assert.deepEqual([read.calls, a.rows, b.added, b.ended], [[null, 1], [{ id: 2 }], [{ id: 2 }], false]);
        const last = await c.older(state, 'bounties', ['1', '2']);
        assert.deepEqual([last.reason, last.ended, (await c.older(state, 'bounties', ['1', '2', '3'])).reason, read.calls.length], ['added', true, 'end', 3]);
        assert.deepEqual(c.table('bounties', state).getOrder().map(r => r.id), [1, 2, 3]);
    });
    test('pages the list read further come first, without a new read', async () => {
        const c = chainPages(), read = reader([[1], [2], [3]]), e = c.open('bounties', { read });
        await e.more(); const state = c.table('bounties').getPlace(); await e.more();
        const r = await c.older(state, 'bounties', ['1']);
        assert.deepEqual([P.idsOf('bounties', r.added), read.calls.length], [['1', '2'], 2]);
    });
    test('a failed read leaves the cursor; another list, another state or a list that is gone gives nothing', async () => {
        const c = chainPages(); let fail = true;
        const good = reader([[1], [2]]), e = c.open('bounties', { read: async (x) => { if (x && fail) throw new Error('no'); return good(x); } });
        await e.more();
        const state = c.table('bounties').getPlace();
        assert.equal((await c.older(state, 'bounties', ['1'])).reason, 'failed');
        fail = false;
        assert.equal((await c.older(state, 'bounties', ['1'])).reason, 'added');
        for (const [list, s] of [['preimages', state], ['bounties', { kept: 'other', page: 1 }], ['bounties', {}]]) {
            assert.equal(c.table(list, s), null); assert.equal((await c.older(s, list, ['1'])).reason, 'failed');
        }
    });
    test('a read that never settles ends after 30 seconds for all who wait; the next one starts over, and the late answer adds nothing', async (t) => {
        const c = chainPages(), asked = [], read = (cursor) => { const g = gate(); asked.push([cursor, g]); return g.promise; }, e = c.open('bounties', { read });
        const first = e.more(); asked[0][1].yes({ rows: [{ id: 1 }], next: 1 }); await first;
        t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
        const ended = [], button = e.more().then(() => ended.push('added'), () => ended.push('failed')), next = c.older(c.table('bounties').getPlace(), 'bounties', ['1']);
        t.mock.timers.tick(29000); await quiet();
        assert.deepEqual([ended, asked.length], [[], 2]);
        t.mock.timers.tick(1000); await quiet();
        assert.deepEqual(ended, ['failed'], 'the button waits no longer');
        assert.equal((await next).reason, 'failed');
        const again = e.more();
        assert.deepEqual(asked.map(a => a[0]), [null, 1, 1], 'the same page is asked for again');
        asked[1][1].yes({ rows: [{ id: 2 }], next: 2 }); await quiet();
        assert.deepEqual([e.pages.length, e.cursor()], [1, 1], 'an answer after the limit is ignored');
        asked[2][1].yes({ rows: [{ id: 2 }], next: 2 });
        assert.deepEqual((await again).rows, [{ id: 2 }]);
        await button; await quiet();
        assert.deepEqual([e.rows().map(r => r.id), e.cursor()], [[1, 2], 2]);
    });
    test('the last six lists are kept, the one that was opened last the longest', async () => {
        let place = null;
        const c = chainPages({ takePlace: () => place }), read = reader([[1]]), states = [];
        const visit = async (q) => { await c.open('bounties', { read, state: { q } }).more(); states.push(c.table('bounties').getPlace()); };
        for (let i = 0; i < 6; i++) await visit(i);
        const there = () => states.map(s => !!c.table('bounties', s));
        assert.deepEqual(there(), Array(6).fill(true));
        place = { list: 'bounties', state: states[0] };
        assert.equal(c.open('bounties', { read, state: { q: 0 } }).pages.length, 1, 'back to the oldest one');
        place = null;
        await visit(6);
        assert.deepEqual(there(), [true, false, true, true, true, true, true]);
        assert.equal((await c.older(states[1], 'bounties', ['1'])).reason, 'failed');
    });
    test('a return gets the pages of the very list that was left; every other visit starts afresh', async () => {
        let place = null;
        const c = chainPages({ takePlace: () => place }), read = reader([[1], [2]]), of = { account: 'A', pool: true };
        const e = c.open('bounties', { read, state: of });
        await e.more(); e.page = 0;
        const state = c.table('bounties').getPlace();
        assert.deepEqual({ ...state, kept: 0 }, { account: 'A', pool: true, kept: 0, page: 1 });
        place = { list: 'bounties', state };
        assert.equal(c.open('bounties', { read, state: { ...of } }).pages.length, 1);
        assert.equal(c.open('bounties', { read, state: { ...of, account: 'B' } }).pages.length, 0, 'never the pages of another account');
        assert.equal(c.open('bounties', { read, state: of, fresh: true }).pages.length, 0, 'Retry');
        place = null;
        assert.equal(c.open('bounties', { read, state: of }).pages.length, 0);
    });
});

// ── the real views, the real pager, a chain in memory ──
let chain;
before(async () => { chain = await chainFixture(); });
after(async () => { await chain.disconnect(); });
const ROOT = { preimages: 'preimage-directory', bounties: 'bounty-directory' };

// current / legacy: the preimages (numbers, or hashes) in each storage; bounties: their numbers. after: { path, state, session }, as after a reload.
async function world({ current = [], legacy = [], bounties = [], after: left = null, confirmFn = () => true, signer = async () => null } = {}) {
    const w = reviewWorld(chain), { api } = w, win = new Window({ url: 'https://explorer.test/' + (left ? left.path : 'home'), width: 1280 }), doc = win.document;
    doc.body.innerHTML = Object.values(ROOT).map(id => `<section class="page-section"><div id="${id}"></div></section>`).join('');
    const x = { ...w, win, doc, gen: 0, depth: 0, reads: [], page: '', slow: null, fail: false, asked: [], sent: null, resets: [], late: new Map() };
    const text = (n) => (typeof n === 'string' ? n : hash(n));
    const paged = (name, keys, value) => async ({ pageSize, startKey }) => {
        x.reads.push([name, startKey || null]);
        if (x.slow) await x.slow.promise;
        if (x.fail) throw new Error('The node did not answer.');
        return keys.slice(startKey ? keys.findIndex(k => 'k' + k === startKey) + 1 : 0).slice(0, pageSize).map(k => [{ args: [k], toHex: () => 'k' + k }, value(k)]);
    };
    const status = () => some({ isRequested: true, isUnrequested: false, asRequested: { count: 1, maybeLen: null, maybeTicket: null, len: null, deposit: null } });
    const storage = (name, keys) => Object.assign(async (h) => { if (x.late.has(h)) await x.late.get(h).promise; return keys.includes(h) ? status() : none; }, { entriesPaged: paged(name, keys, status) });
    api.query.preimage = { requestStatusFor: storage('current', current.map(text)), statusFor: storage('legacy', legacy.map(text)), preimageFor: async () => none };
    const bounty = () => some(api.registry.createType('Lookup' + chain.query.bounties.bounties.meta.type.asMap.value, { proposer: addr(6), bond: unit, value: 100n * unit, curatorDeposit: 0, fee: 0, status: 'Proposed' }));
    api.query.bounties = { bounties: Object.assign(async (id) => { if (x.late.has(Number(id))) await x.late.get(Number(id)).promise; return bounties.includes(Number(id)) ? bounty() : none; }, { entriesPaged: paged('bounties', bounties, bounty) }),
        bountyDescriptions: async (id) => some(api.registry.createType('Bytes', stringToHex(Number(id) === 5 ? hash(1) : 'Words of ' + id))) };
    api.query.childBounties = { parentChildBounties: async () => 0 };
    api.query.system.number = async () => 100;
    api.query.council = { members: async () => [w.pair.address, addr(1), addr(2)], proposals: async () => [] };
    api.query.scheduler = { agenda: async () => [some({ call: { isLookup: true, asLookup: { hash: hash(2), len: 4 } } })] };
    api.rpc.chain.getFinalizedHead = async () => '0x' + 'ab'.repeat(32);
    api.at = async () => ({ runtimeVersion: api.runtimeVersion, query: api.query, registry: api.registry });
    if (left) { win.sessionStorage.setItem(KEY, left.session || '[]'); win.history.replaceState(left.state, ''); }
    let pager;
    const lists = chainPages({ takePlace: (l) => pager.takePlace(l), mount: (...a) => pager.mount(...a) });
    x.route = async () => {
        x.gen++;
        x.resets.splice(0).forEach(f => f());
        x.page = win.location.pathname.slice(1);
        const mount = { preimages: mountPreimages, bounties: mountBounties }[x.page];
        if (!mount) return;
        x.root = doc.getElementById(ROOT[x.page]);
        mount(x.root, { search: win.location.search, getContext: w.context, getSigner: signer, watch: f => x.resets.push(f), send: (o) => { x.sent = { ...gate(), o }; return x.sent.promise; }, lists });
        await quiet();
    };
    const navigate = (path, { replace = false, pager: id = null } = {}) => {
        const state = replace ? win.history.state : {};
        if (id) state.pager = id;
        win.history[replace ? 'replaceState' : 'pushState'](state, '', '/' + path);
        if (!replace) x.depth++;
        return x.route();
    };
    pager = createItemPager({ doc, win, generation: () => x.gen, depth: () => x.depth, navigate, confirmFn: (m) => { x.asked.push(m); return confirmFn(); }, older: lists.older,
        tables: { preimages: s => lists.table('preimages', s), bounties: s => lists.table('bounties', s) } });
    win.addEventListener('popstate', () => { x.depth = Math.max(0, x.depth - 1); x.route(); });
    wireCloseControls(doc, { getDepth: () => x.depth, setDepth() {}, back() {}, navigate, confirmFn: () => true });
    Object.assign(x, {
        navigate, q: s => x.root.querySelector(s), all: s => Array.from(x.root.querySelectorAll(s)),
        click: async (s, n = 0) => { const el = typeof s === 'string' ? x.all(s)[n] : s; assert.ok(el, `nothing to press: ${s}`); el.click(); await quiet(); },
        open: (path) => x.click(`a[href="/${path}"]`), step: (k) => x.click(`[data-pager-step="${k}"]`),
        at: () => win.location.pathname + win.location.search, note: () => x.q('.ui-pager-live')?.textContent ?? null, pos: () => x.q('.ui-pager-pos')?.textContent ?? null,
        rows: () => x.all('article a').map(a => a.getAttribute('href')), go: async (n) => { win.history.go(n); await quiet(30); },
        type: (s, v) => { const el = x.q(s); el.value = v; el.dispatchEvent(new win.Event('input', { bubbles: true })); },
        close: async () => { await quiet(); w.drop?.(); await win.happyDOM.close(); assert.equal(anyDialogHeld(), false); }
    });
    await x.route();
    return x;
}
const range = (from, n) => Array.from({ length: n }, (_, i) => from + i);
const pre = (n) => 'preimages?hash=' + hash(n), bou = (n) => 'bounties?id=' + n;
const with_ = (name, opts, run) => test(name, async () => { const x = await world(opts); try { await run(x); } finally { await x.close(); } });

describe('preimages, opened from the list', () => {
    const LONG = { current: range(1, 26), legacy: [40, 41] };
    with_('the order is every page read; the steps replace the entry; one Back is the same page of the list, without a read', LONG, async (x) => {
        await x.navigate('preimages'); await x.click('[data-next]');
        assert.equal(x.rows()[0], '/' + pre(13));
        const len = x.win.history.length, reads = x.reads.length;
        await x.open(pre(13));
        assert.deepEqual([x.pos(), x.q('.ui-pager-back').getAttribute('href'), x.all('h1').length], ['13 of 24', '/preimages', 1]);
        assert.equal(x.q('a[href="/preimages"].ui-action:not(.ui-pager-back)').closest('[hidden]') !== null, true, 'All preimages gives way to the link back');
        await x.step('prev');
        assert.deepEqual([x.at(), x.pos(), x.q('h3.preimage-hash').textContent], ['/' + pre(12), '12 of 24', hash(12)]);
        assert.equal(x.doc.activeElement.getAttribute('data-pager-step'), 'prev');
        await x.step('next'); await x.step('next');
        assert.deepEqual([x.at(), x.win.history.length, x.reads.length], ['/' + pre(14), len + 1, reads]);
        await x.go(-1);
        assert.deepEqual([x.at(), x.rows()[0], x.rows().length, x.reads.length], ['/preimages', '/' + pre(13), 12, reads]);
        await x.click('[data-previous]');
        assert.equal(x.rows()[0], '/' + pre(1));
    });
    with_('past the last row it reads on, then the older records, and ends', LONG, async (x) => {
        await x.navigate('preimages'); await x.click('[data-next]'); await x.open(pre(24));
        x.slow = gate();
        await x.step('next');
        assert.deepEqual([x.note(), x.at()], ['Loading more preimages…', '/' + pre(24)]);
        await x.step('next');
        x.slow.yes(); x.slow = null; await quiet();
        assert.deepEqual([x.at(), x.pos(), x.reads.length], ['/' + pre(25), '25 of 26', 3]);
        await x.step('next'); await x.step('next');
        assert.deepEqual([x.at(), x.pos(), x.reads.at(-1)], ['/' + pre(40), '27 of 28', ['legacy', null]]);
        await x.step('next'); await x.step('next');
        assert.deepEqual([x.at(), x.note(), x.reads.length], ['/' + pre(41), 'Last in list', 4]);
        await x.go(-1);
        assert.equal(x.rows()[0], '/' + pre(13), 'the page it was left at');
        await x.click('[data-next]');
        assert.deepEqual([x.rows(), x.reads.length], [[25, 26].map(n => '/' + pre(n)), 4], 'read by the pager already');
    });
    with_('a page that fails says so and is asked for again; no older transactions in the words', { current: range(1, 14) }, async (x) => {
        await x.navigate('preimages'); await x.open(pre(12));
        x.fail = true; await x.step('next');
        assert.deepEqual([x.note(), x.at()], ['Could not load more preimages. Press Next to try again.', '/' + pre(12)]);
        x.fail = false; await x.step('next');
        assert.equal(x.at(), '/' + pre(13));
    });
    with_('the list went on alone: Forward to the item takes its pages in order', LONG, async (x) => {
        await x.navigate('preimages'); await x.open(pre(12)); await x.go(-1);
        await x.click('[data-next]'); const reads = x.reads.length;
        await x.go(1);
        assert.deepEqual([x.at(), x.pos()], ['/' + pre(12), '12 of 12']);
        await x.step('next');
        assert.deepEqual([x.at(), x.pos(), x.reads.length], ['/' + pre(13), '13 of 24', reads]);
    });
    test('after a reload the steps are there, the end leads back to the list, and the list opens at its first page', async () => {
        const a = await world(LONG);
        await a.navigate('preimages'); await a.open(pre(11));
        const left = { path: pre(11), state: { ...a.win.history.state }, session: a.win.sessionStorage.getItem(KEY) };
        await a.close();
        const x = await world({ ...LONG, after: left });
        try {
            assert.equal(x.pos(), '11 of 12');
            await x.step('next'); await x.step('next');
            assert.deepEqual([x.at(), x.note(), x.reads], ['/' + pre(12), P.CUT, []]);
            await x.click('.ui-pager-back');
            assert.deepEqual([x.at(), x.rows().length, x.pos()], ['/preimages', 12, null]);
        } finally { await x.close(); }
    });
    with_('a direct link, Find and the schedule bring no pager; All preimages stays', LONG, async (x) => {
        await x.navigate(pre(3));
        assert.deepEqual([x.pos(), x.q('.ui-pager'), x.q('a[href="/preimages"].ui-action').closest('[hidden]')], [null, null, null]);
        await x.navigate('preimages');
        x.q('[data-block]').value = '9'; await x.click('[data-agenda]');
        const link = x.q('[data-schedule] a'); link.addEventListener('click', e => e.preventDefault());
        await x.click(link);
        assert.equal(x.win.history.state.pager, undefined);
        assert.equal(x.at(), '/preimages');
    });
    with_('the hash in capitals is the same item, and a visit that is no return reads afresh', LONG, async (x) => {
        await x.navigate('preimages'); await x.open(pre(2));
        await x.navigate('preimages?hash=0x' + hash(2).slice(2).toUpperCase(), { replace: true });
        assert.equal(x.pos(), '2 of 12');
        const reads = x.reads.length;
        await x.navigate('preimages');
        assert.equal(x.reads.length, reads + 1);
    });
    with_('while it loads, when it fails and when there is no record there is one pager; a late answer draws nothing', LONG, async (x) => {
        await x.navigate('preimages');
        x.late.set(hash(2), gate()); x.late.set(hash(3), gate());
        await x.open(pre(1)); await x.step('next');
        assert.deepEqual([x.pos(), x.q('[data-message]').textContent], ['2 of 12', 'Loading…']);
        const old = x.q('[data-list]');
        await x.step('next'); x.late.get(hash(3)).no(new Error('The node did not answer.')); await quiet();
        assert.deepEqual([x.pos(), /did not answer/.test(x.root.textContent), x.all('.ui-pager').length], ['3 of 12', true, 1]);
        x.late.get(hash(2)).yes(); await quiet();
        assert.deepEqual([old.isConnected, x.root.textContent.includes(hash(2))], [false, false]);
        x.api.query.preimage.requestStatusFor = async () => none;
        await x.step('next');
        assert.deepEqual([x.pos(), /No record\./.test(x.root.textContent)], ['4 of 12', true]);
    });
    test('typed text is asked about and kept when declined; the fields that only look something up are not', async () => {
        let yes = false;
        const x = await world({ ...LONG, confirmFn: () => yes });
        try {
            await x.navigate('preimages'); await x.open(pre(2));
            x.type('[name=hash]', hash(9)); x.type('[data-block]', '12');
            await x.step('next');
            assert.deepEqual([x.asked.length, x.at()], [0, '/' + pre(3)]);
            x.type('[data-bytes]', '0x00');
            await x.step('next');
            assert.deepEqual([x.asked.length, x.at(), x.q('[data-bytes]').value], [1, '/' + pre(3), '0x00']);
            yes = true; await x.step('next');
            assert.equal(x.at(), '/' + pre(4));
        } finally { await x.close(); }
    });
    test('no step while a preimage is being signed; it works again afterwards', async () => {
        const own = blake2AsHex(reviewWorld(chain).callHex), x = await world({ current: [1, own, 3] });
        try {
            await x.navigate('preimages'); await x.open('preimages?hash=' + own);
            x.q('[data-bytes]').value = x.callHex;
            await x.click('[data-note]'); await until(() => x.q('[data-confirm]'), 'the review: ' + x.q('[data-message]').textContent);
            x.q('[data-confirm]').click(); await until(() => x.sent, 'handed to the signer'); await quiet();
            assert.equal(x.q('[data-pager-step="next"]').hasAttribute('href'), false);
            await x.step('next');
            assert.deepEqual([x.note(), x.at()], ['Finish signing first', '/preimages?hash=' + own]);
            assert.ok(x.q('[data-confirm]'), 'what is being signed stays');
            x.sent.yes(); await quiet();
            assert.equal(x.note() === 'Finish signing first', false);
            await x.step('next');
            assert.equal(x.at(), '/' + pre(3));
        } finally { await x.close(); }
    });
});

describe('bounties, opened from the list', () => {
    const MANY = { bounties: range(1, 23) };
    with_('Show more and Next read the same pages; one Back shows all of them at once', MANY, async (x) => {
        await x.navigate('bounties'); await x.click('[data-bounty-more]');
        assert.equal(x.rows().length, 20);
        await x.open(bou(20));
        assert.deepEqual([x.pos(), x.q('.ui-pager-back').getAttribute('href'), x.all('h1').length], ['20 of 20', '/bounties', 1]);
        assert.ok(x.q('[data-bounty-nav]').hidden, 'All bounties gives way to the link back');
        x.slow = gate(); await x.step('next');
        assert.equal(x.note(), 'Loading more bounties…');
        x.slow.yes(); x.slow = null; await quiet();
        assert.deepEqual([x.at(), x.pos(), /Words of 21/.test(x.root.textContent)], ['/' + bou(21), '21 of 23', true]);
        const reads = x.reads.length;
        await x.go(-1);
        assert.deepEqual([x.rows(), x.reads.length, x.q('[data-bounty-more]'), x.q('[data-bounty-status]').textContent], [range(1, 23).map(n => '/' + bou(n)), reads, null, '']);
    });
    with_('Show more that fails keeps the rows and can be pressed again', MANY, async (x) => {
        await x.navigate('bounties');
        x.fail = true; await x.click('[data-bounty-more]');
        assert.deepEqual([x.rows().length, x.q('[data-bounty-status]').textContent, x.q('[data-bounty-more]').disabled], [10, 'Could not load more. Try again.', false]);
        x.fail = false; await x.click('[data-bounty-more]');
        assert.equal(x.rows().length, 20);
    });
    for (const [name, press, word] of [
        ['Show more', (x) => x.click('[data-bounty-more]'), (x) => [x.q('[data-bounty-status]').textContent === 'Could not load more. Try again.', x.q('[data-bounty-more]').disabled]],
        ['Next', async (x) => { await x.open(bou(10)); await x.step('next'); }, (x) => [x.note() === 'Could not load more bounties. Press Next to try again.', false]]
    ]) test(`${name} recovers from an answer that never comes, after 30 seconds`, async (t) => {
        const x = await world(MANY);
        try {
            await x.navigate('bounties');
            t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
            x.slow = gate(); const stuck = x.slow; await press(x);
            t.mock.timers.tick(29000); await quiet();
            assert.equal(word(x)[0], false);
            t.mock.timers.tick(1000); await quiet();
            assert.deepEqual(word(x), [true, false]);
            x.slow = null; stuck.yes(); await quiet();
            if (name === 'Next') { await x.step('next'); assert.equal(x.at(), '/' + bou(11)); await x.go(-1); } else await x.click('[data-bounty-more]');
            assert.deepEqual(x.rows(), range(1, 20).map(n => '/' + bou(n)));
        } finally { t.mock.timers.reset(); await x.close(); }
    });
    with_('a direct link has no neighbours; its preimage link and the form for a new one bring none', { bounties: [4, 5, 6], current: [1, 2] }, async (x) => {
        await x.navigate(bou(5));
        assert.deepEqual([x.q('.ui-pager'), x.q('[data-bounty-nav]').hidden], [null, false]);
        await x.navigate('bounties'); await x.open(bou(5));
        const link = x.q('a[href="/' + pre(1) + '"]'); link.addEventListener('click', e => e.preventDefault());
        const before = x.win.history.state.pager;
        await x.click(link);
        assert.deepEqual([x.at(), x.win.history.state.pager], ['/' + bou(5), before]);
        await x.navigate('bounties?new=1');
        assert.equal(x.q('.ui-pager'), null);
    });
    with_('one that is gone keeps its pager; a late answer for the one before draws nothing', MANY, async (x) => {
        await x.navigate('bounties'); x.late.set(2, gate());
        await x.open(bou(2)); await x.step('next');
        x.late.get(2).yes(); await quiet();
        assert.deepEqual([x.pos(), /Words of 3/.test(x.root.textContent), /Words of 2/.test(x.root.textContent)], ['3 of 10', true, false]);
        x.api.query.bounties.bounties = async () => none;
        await x.step('next');
        assert.deepEqual([x.pos(), /Bounty not found/.test(x.root.textContent)], ['4 of 10', true]);
    });
    test('no step while a bounty is being signed; it works again afterwards', async () => {
        const wallet = gate(), x = await world({ ...MANY, signer: () => wallet.promise });
        try {
            await x.navigate('bounties'); await x.open(bou(3));
            await until(() => x.q('[data-bounty-action] option[value="approve"]'), 'the actions are read');
            x.q('[data-bounty-action]').value = 'approve'; x.q('[data-bounty-action]').dispatchEvent(new x.win.Event('change', { bubbles: true }));
            await x.click('[data-bounty-review]');
            await x.step('next');
            assert.deepEqual([x.note(), x.at()], ['Finish signing first', '/' + bou(3)]);
            wallet.no(new Error('No wallet here.')); await quiet();
            assert.match(x.root.textContent, /No wallet here/);
            await x.step('next');
            assert.equal(x.at(), '/' + bou(4));
        } finally { await x.close(); }
    });
});

describe('on the real page', () => {
    const stored = (list, kind, ids) => JSON.stringify([{ id: 'left', list, kind, ids, total: ids.length, offset: 0, state: { kept: 'gone', page: 1 } }]);
    const next = { click: '.page-section:not([style*="none"]) [data-pager-step="next"]' };
    const look = (root) => ({ js: `[location.pathname + location.search, document.querySelector('#${root} .ui-pager-pos')?.textContent ?? null, document.querySelectorAll('#${root} h1').length, document.querySelectorAll('#${root} .ui-pager').length,
        document.querySelector('#${root} .ui-page-head-actions')?.hidden ?? null, document.querySelector('#${root} .ui-pager-live')?.textContent ?? null, history.length]` });
    for (const [list, kind, ids, path] of [['preimages', 'preimage', [hash(1), hash(2)], pre], ['bounties', 'bounty', ['1', '2'], bou]]) test(`${list}: a step mounts the page again with only another query, the end leads to the list, and so does the link back`, async () => {
        const root = ROOT[list], r = await runPage({ path: path(1), state: { pager: 'left' }, session: { [KEY]: stored(list, kind, ids) }, steps: [look(root), next, look(root), next, look(root), { click: '.ui-pager-back' }, look(root)] });
        assert.deepEqual(r.errors, []);
        const [a, b, c, d] = r.dumps, len = a[6];
        assert.deepEqual([a.slice(0, 5), b.slice(0, 5), b[6]], [['/' + path(1), '1 of 2', 1, 1, true], ['/' + path(2), '2 of 2', 1, 1, true], len]);
        assert.deepEqual([c[0], c[5]], ['/' + path(2), P.CUT]);
        assert.deepEqual([d[0], d[1], d[3]], ['/' + list, null, 0]);
    });
    test('script.js gives both pages the same kept lists, and the pager their rows', () => {
        const s = readRepo('script.js', import.meta.url);
        assert.equal(s.match(/createChainPages\(/g)?.length, 1);
        for (const l of ['preimages', 'bounties']) assert.match(s, new RegExp(`${l}: \\((\\w+)\\) => chainPages\\.table\\('${l}', \\1\\)`));
        assert.ok(s.split('\n').length < 14330);
    });
});

describe('the words and the look', () => {
    test('the saved data page names the two lists', () => {
        const row = INDEX_HTML.split('\n').find(l => l.includes('<td class="legal-cell"><code>pdex-pager-v1</code>'));
        assert.match(row, /preimages, bounties/);
        assert.doesNotMatch(row, /[\u2013\u2014]/);
    });
    test('a page head with a pager is a row that wraps, and what is hidden in it stays hidden', () => {
        assert.match(STYLES_CSS, /\.ui-page-head\.has-pager \{[^}]*display: flex/);
        assert.match(STYLES_CSS, /\.ui-page-head-actions\[hidden\] \{ display: none; \}/);
    });
});
