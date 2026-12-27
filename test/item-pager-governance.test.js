// The item pager on governance (#302, part A): referenda, public proposals, council and Technical Committee motions. The order,
// the place a list comes back to, the holds that keep a page still while something is being signed, and the real page.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import * as P from '../lib/item-pager.js';
import * as C from '../lib/close-control.js';
import * as A from '../lib/gov-actions.js';
import { createItemPager } from '../lib/item-pager-view.js';
import { demPendingStage, STAGE_CLEARS } from '../lib/democracy-patch.js';
import { renderGovDetailSummary, renderNotFound, createGovDetailPage } from '../lib/gov-detail-view.js';
import { runPage, ACCOUNT, INDEX_HTML } from './helpers/head-page.js';
import { declsAt } from './helpers/phone-width.js';
import { readRepo, bodyOf } from './helpers/source.js';
import { questionWorld } from './helpers/sign-question-world.js';

const need = (o, name) => { assert.equal(typeof o[name], 'function', `${name} is missing`); return o[name]; };
const SCRIPT = readRepo('script.js', import.meta.url);
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const defer = () => { const d = {}; d.promise = new Promise((y, n) => { d.resolve = y; d.reject = n; }); return d; };
const GOV = {
    referenda: { kind: 'referendum', at: 'democracy/referendum', title: 'Referendum #13', all: 'All referenda', back: '/democracy' },
    proposals: { kind: 'proposal', at: 'democracy/proposal', title: 'Public proposal #13', all: 'All proposals', back: '/democracy' },
    motions: { kind: 'motion', at: 'council/motion', title: 'Council motion #13', all: 'All motions', back: '/council' },
    'tc-motions': { kind: 'tc-motion', at: 'council/tc-motion', title: 'Technical Committee motion #13', all: 'All motions', back: '/council' }
};
const rows = (...n) => n.map(index => ({ index }));
const snap = (list, over = {}) => { const s = P.takeSnapshot({ list, path: `${GOV[list].at}/13`, rows: rows(20, 13, 4), state: {}, ...over }); assert.ok(s, `no list for ${list}`); return s; };
const steps = (m) => [m.prev.href || m.prev.reason, m.position, m.next.href || m.next.reason];

describe('the order', () => {
    test('each list has its own path; Next is the row below, Previous the row above', () => {
        for (const [list, g] of Object.entries(GOV)) {
            const m = P.pagerModel({ snapshot: snap(list), kind: g.kind, id: '13' });
            assert.deepEqual(steps(m), [`/${g.at}/20`, '2 of 3', `/${g.at}/4`]);
            assert.deepEqual([m.title, m.said, m.back.href], [g.title, `${g.title}, 2 of 3`, g.back]);
            assert.match(m.next.name, /^Next (referendum|proposal|motion), #4$/);
        }
    });
    test('a row without an index is skipped; a Discuss link is the same item; another list or an external proposal is not', () => {
        assert.deepEqual(snap('motions', { rows: rows(20, null, undefined, '', 13, 'x', -1, 0) }).ids, ['20', '13', '0']);
        assert.equal(P.pagerModel({ snapshot: snap('referenda', { path: 'democracy/referendum/13#discussion' }), kind: 'referendum', id: '13' }).position, '2 of 3');
        for (const path of ['council/tc-motion/13', 'democracy/referendum/13', 'democracy/external/0x' + 'a'.repeat(64), 'council/motion/99']) assert.equal(P.takeSnapshot({ list: 'motions', path, rows: rows(13), state: {} }), null, path);
        assert.equal(P.pagerModel({ snapshot: snap('motions'), kind: 'tc-motion', id: '13' }).position, '', 'the two motion lists never mix');
    });
    test('by a direct link: the numbers either side from 0, and an end only when the latest is known', () => {
        for (const g of Object.values(GOV)) {
            const m = P.pagerModel({ kind: g.kind, id: '13', head: null });
            assert.deepEqual([...steps(m), m.back.text, m.back.href], [`/${g.at}/12`, '', `/${g.at}/14`, g.all, g.back]);
        }
        const of = (id, head) => steps(P.pagerModel({ kind: 'referendum', id, head }));
        assert.deepEqual(of('1', null), ['/democracy/referendum/0', '', '/democracy/referendum/2']);
        assert.deepEqual(of('0', null), ['First referendum', '', '/democracy/referendum/1']);
        assert.deepEqual(of('0', 0), ['First referendum', '', 'Newest referendum']);
        assert.equal(of('13', 13)[2], 'Newest referendum');
        assert.equal(of('13', 14)[2], '/democracy/referendum/14');
    });
    test('a motion opened by its hash has a place once its index is known', () => {
        const hash = '0x' + 'a'.repeat(64);
        assert.equal(P.pagerModel({ kind: 'motion', id: hash }), null);
        assert.equal(P.pagerModel({ snapshot: snap('motions'), kind: 'motion', id: hash, number: 13 }).position, '2 of 3');
        assert.equal(P.pagerModel({ kind: 'motion', id: hash, number: 0 }).next.href, '/council/motion/1');
    });
    test('the latest index is known from a recent read only', () => {
        const f = need(P, 'latestIndex'), now = 1e12;
        assert.equal(f({ readAt: now - 1000, referendumCount: 14 }, 'referendumCount', now), 13);
        for (const d of [null, {}, { referendumCount: 14 }, { readAt: now - 3600e3, referendumCount: 14 }, { readAt: now, referendumCount: 0 }, { readAt: now, referendumCount: 'x' }]) assert.equal(f(d, 'referendumCount', now), null, JSON.stringify(d));
    });
});

describe('the place a list comes back to', () => {
    const place = (list, s) => need(P, 'placeOf')(list, s);
    test('known values come back as they were', () => {
        const t = { sortKey: 'turnout', sortDir: 'asc', colFilters: { status: 'NotPassed' }, globalSearch: '1', page: 2, shown: 50 };
        assert.deepEqual(place('referenda', { pill: 'NotPassed', ...t }), { pill: 'NotPassed', table: t });
        assert.deepEqual(place('motions', { filter: 'open_voting', callFilter: 'treasury.spend' }), { filter: 'open_voting', callFilter: 'treasury.spend' });
    });
    test('anything else is dropped', () => {
        assert.deepEqual(place('referenda', { pill: 'constructor', sortKey: '__proto__', sortDir: 'asc' }), {});
        assert.deepEqual(place('proposals', { pill: 'Passed', sortKey: 'index', sortDir: 'up' }), {});
        const t = place('proposals', { pill: 'seconds', sortKey: null, sortDir: 'asc', colFilters: { proposerName: 'A', nope: 'x', deposit: 7 }, globalSearch: {}, page: -3 }).table;
        assert.deepEqual([t.colFilters, t.globalSearch, t.page], [{ proposerName: 'A' }, '', 1]);
        assert.deepEqual(place('motions', { filter: '<b>', callFilter: '"><i>' }), {});
        for (const bad of [null, 7, undefined, []]) assert.deepEqual(place('tc-motions', bad), {});
    });
});

// ── holds: from the click until the transaction is in a block or given up ──
describe('what holds the page while something is being signed', () => {
    const held = () => C.anyDialogHeld();
    const holds = () => need(A, 'createGovHolds')(C.holdDialog);
    test('from the click, over the wait, to the tracker, until it is in a block', async () => {
        const h = holds(), d = defer(), stage = h.follow('ref:1');
        h.begin('ref:1', () => d.promise);
        assert.equal(held(), true, 'from the click');
        stage('signing'); d.resolve(); await flush();
        assert.equal(held(), true, 'the wallet is open');
        stage('broadcast'); assert.equal(held(), true);
        stage('inBlock'); assert.equal(held(), false);
        stage('resent'); stage('broadcast'); assert.equal(held(), true, 'its block was replaced: on its way again');
        stage('stalled'); assert.equal(held(), false);
    });
    test('every other end lets go, also when the wallet never answers and the call never returns', async () => {
        for (const end of ['failed', 'cancelled', 'waiting', 'processed', 'unverified', 'unconfirmed', 'finalized']) {
            const h = holds(), stage = h.follow('prop:1');
            h.begin('prop:1', () => new Promise(() => {}));
            stage('signing'); stage(end);
            assert.equal(held(), false, end);
        }
    });
    test('refused, declined, thrown or rejected before the wallet: let go', async () => {
        for (const run of [() => undefined, async () => {}, () => Promise.reject(new Error('x'))]) {
            const h = holds(); const r = h.begin('k', run); if (r) r.catch(() => {});
            await flush();
            assert.equal(held(), false);
        }
        assert.throws(() => holds().begin('k', () => { throw new Error('x'); }));
        assert.equal(held(), false);
    });
    test('the end of one does not let go of another', () => {
        const h = holds(), a = h.follow('ref:1'), b = h.follow('ref:2');
        a('signing'); b('signing'); a('failed');
        assert.equal(held(), true);
        b('failed'); assert.equal(held(), false);
    });
    test('a late stage of an earlier transaction on the same item does not let go of the next click', async () => {
        const h = holds(), first = h.follow('prop:5'), d = defer();
        h.begin('prop:5', async () => {}); await flush();
        for (const s of ['signing', 'broadcast', 'inBlock']) first(s);
        assert.equal(held(), false);
        h.begin('prop:5', () => d.promise);
        first('finalized');
        assert.equal(held(), true, 'the second attempt is still being prepared');
        d.resolve(); await flush();
        assert.equal(held(), false);
    });
    test('a read that never answers is given up, so nothing is signed and nothing stays held', async () => {
        const view = { getData: () => null, refresh: () => new Promise(() => {}) };
        const r = await Promise.race([A.refreshCollectiveForSubmit(view, 5), new Promise(r => setTimeout(r, 300, 'late'))]);
        assert.equal(r, false);
        let data = { motions: [] };   // another read brought new data meanwhile: this one is still refused
        const other = { getData: () => data, refresh: () => { data = { motions: [1] }; return new Promise(() => {}); } };
        assert.equal(await A.refreshCollectiveForSubmit(other, 5), false);
    });
    test('the motion cards let go at the same stages as the Democracy rows', () => {
        assert.match(bodyOf(readRepo('script.js', import.meta.url), 'motionStage'), /if \(STAGE_CLEARS\.has\(stage\)\) motionPending\.delete\(key\);/);
        for (const s of ['cancelled', 'stalled', 'unconfirmed', 'waiting', 'resent', 'confirmed', 'processed', 'unverified']) assert.ok(STAGE_CLEARS.has(s), s);
    });
    test('a button waits for the wallet only until its transaction landed; one that is lost is not busy', () => {
        const d = { kind: 'referendum', index: 1, status: 'Ongoing' };
        const html = (stage) => { const map = new Map(); demPendingStage(map, 'ref:1', 'aye', stage); return A.renderGovActions(A.govActionModel(d, { account: 'x', pending: map.get('ref:1') || null }), { esc: String }); };
        for (const s of ['signing', 'broadcast']) assert.match(html(s), /aria-busy="true"(?! data-busy-read)/, s);
        for (const s of ['inBlock', 'finalized']) assert.match(html(s), /aria-busy="true" data-busy-read/, s);
        for (const s of ['processed', 'unverified', 'confirmed', 'waiting']) assert.doesNotMatch(html(s), /aria-busy/, s);
    });
});

describe('the vote dialog goes with its page', () => {
    const page = () => {
        const doc = new Window({ url: 'https://explorer.test/', settings: { disableJavaScriptEvaluation: true } }).document;
        doc.body.innerHTML = '<div class="modal" id="referendum-vote-modal" style="display: flex"><span id="referendum-vote-modal-idx">#5</span><button id="go"></button></div>';
        const m = doc.getElementById('referendum-vote-modal');
        return { doc, m, busy: (on) => (on ? doc.getElementById('go').setAttribute('aria-busy', 'true') : doc.getElementById('go').removeAttribute('aria-busy')), shown: () => m.style.display === 'flex' };
    };
    test('it closes when nothing is being signed', () => { const w = page(); C.leavePageDialogs(w.doc); assert.equal(w.shown(), false); });
    test('it stays while it signs, and goes as soon as that is over', async () => {
        const w = page(), hold = C.holdDialog(w.m);
        C.leavePageDialogs(w.doc); await flush();
        assert.equal(w.shown(), true, 'the click is still waited for');
        w.busy(true); hold.end(); await flush();
        assert.equal(w.shown(), true, 'the tracker has it');
        w.busy(false); await flush();
        assert.equal(w.shown(), false, 'its old number would stay over another referendum');
    });
    test('opened again for another referendum meanwhile: that one stays', async () => {
        const w = page(); w.busy(true); C.leavePageDialogs(w.doc);
        w.doc.getElementById('referendum-vote-modal-idx').textContent = '#7';
        w.busy(false); await flush();
        assert.equal(w.shown(), true);
    });
});

// ── the head of the item page, with the real pager ──
const h = { esc: String, num: String, pdex: String, shortAddr: String };
const REF = (i, over = {}) => ({ kind: 'referendum', id: i, index: i, title: `Referendum #${i}: x.y`, status: 'Ongoing', tally: { known: true, ayes: 1, nays: 1, turnout: 1 }, endBlock: 900, currentBlock: 100, threshold: 'SimpleMajority', timeline: [], thread: null, ...over });
function headWorld() {
    const win = new Window({ url: 'https://explorer.test/democracy', settings: { disableJavaScriptEvaluation: true } }), doc = win.document;
    doc.body.innerHTML = '<div class="page-section"><div id="dem-referenda-table"><a href="/democracy/referendum/12" data-gov-row-link="true">#12</a></div></div><div class="page-section"><div id="box"></div><button id="other"></button></div>';
    const w = { win, doc, gen: 0, went: [], frames: [], said: [] };
    win.requestAnimationFrame = (f) => { w.frames.push(f); return 1; };
    w.frame = () => { w.frames.splice(0).forEach(f => f()); const p = w.q('.ui-pager-live'); if (p && p.textContent && !w.seen.has(p)) { w.seen.add(p); w.said.push(p.textContent); } };
    w.seen = new Set(); w.q = (s) => doc.querySelector(s);
    w.draw = (id) => { w.q('#box').innerHTML = `<div data-gd-summary>${renderGovDetailSummary(REF(id), h)}</div><section><div class="list-header"><h2>Discussion</h2></div></section>`; w.pager.mount(w.q('#box'), 'referendum', String(id)); };
    const navigate = (to, o = {}) => {
        w.gen++; w.went.push(to);
        const st = o.replace ? win.history.state : { scrollKey: 'k' }; if (o.pager) st.pager = o.pager;
        win.history[o.replace ? 'replaceState' : 'pushState'](st, '', '/' + to);
        if (/referendum\/\d/.test(to)) w.draw(Number(to.split('/').pop()));
    };
    w.pager = createItemPager({ doc, win, generation: () => w.gen, depth: () => 1, navigate, confirmFn: async () => false,
        tables: { referenda: () => ({ getOrder: () => rows(12, 11, 10), getPlace: () => ({ pill: 'Passed' }) }) } });
    w.press = async (s) => { assert.ok(w.q(s), 'no ' + s); w.q(s).dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); await flush(); };
    return w;
}
describe('the head', () => {
    test('the click marks the entry of the list and keeps its scroll key; the place is read back from that entry only', async () => {
        const w = headWorld(); w.win.history.replaceState({ scrollKey: 'mine' }, '');
        let marked = null; const real = w.win.history.replaceState.bind(w.win.history);
        w.win.history.replaceState = (s, ...r) => { marked = s; real(s, ...r); };
        await w.press('#dem-referenda-table a');
        assert.equal(marked && marked.scrollKey, 'mine');
        assert.equal(need(w.pager, 'takePlace')(['referenda', 'proposals']), null, 'the item is no list');
        const back = () => { w.win.history.replaceState(marked, ''); w.win.dispatchEvent(new w.win.Event('popstate')); w.gen++; };
        back();
        assert.deepEqual(w.pager.takePlace(['referenda', 'proposals']), { list: 'referenda', state: { pill: 'Passed' } });
        assert.equal(w.pager.takePlace(['motions']), null);
        w.gen++;
        assert.equal(w.pager.takePlace(['referenda']), null, 'asked for again by a link: it starts as always');
        back();
        assert.equal(w.pager.takePlace(['referenda']), null, 'back from another page than an item');
        assert.equal(w.win.history.state.scrollKey, 'mine');
    });
    test('redraws keep the focus on the pressed step, say the item once, and keep a note', async () => {
        const w = headWorld(); await w.press('#dem-referenda-table a'); await w.press('[data-pager-step="next"]');
        w.frame(); for (let i = 0; i < 3; i++) { w.draw(11); w.frame(); }
        assert.deepEqual(w.said, ['Referendum #11, 2 of 3']);
        assert.equal(w.doc.activeElement.getAttribute('data-pager-step'), 'next');
        assert.deepEqual([w.doc.querySelectorAll('.ui-pager').length, w.doc.querySelectorAll('#box h1').length, w.doc.querySelectorAll('.close-control').length], [1, 1, 1]);
        const hold = C.holdDialog({}); await w.press('[data-pager-step="next"]'); w.draw(11);
        assert.equal(w.q('.ui-pager-live').textContent, 'Finish signing first');
        assert.equal(w.went.length, 2);
        hold.end(); await flush();
        assert.ok(w.q('[data-pager-step="next"]').getAttribute('href'), 'free again without a press');
    });
    test('a hold that starts on another page turns the steps off at once', async () => {
        const w = headWorld(); await w.press('#dem-referenda-table a');
        const hold = C.holdDialog({}); await flush();
        assert.equal(w.q('[data-pager-step="next"]').getAttribute('aria-disabled'), 'true');
        hold.end();
    });
    test('its own row in the head, clear of the X, 44 by 44 on a phone; one h1 on the not found card', () => {
        for (const w of [1280, 768, 375, 320]) assert.equal(declsAt('.gd-head .ui-pager', w).flex, '1 0 100%', String(w));
        assert.equal(declsAt('.ui-pager .ui-action', 320)['min-width'], '44px');
        const nf = renderNotFound({ kind: 'referendum', id: 9 }, 'gone', h);
        assert.match(nf, /class="list-header gd-head"/);
        assert.equal(nf.match(/<h1/g).length, 1); assert.equal(nf.match(/data-close-detail/g).length, 1);
    });
});

// ── the real page ──
const row = (refIndex, over = {}) => ({ refIndex, status: refIndex % 2 ? 'Passed' : 'NotPassed', ayes: refIndex, nays: 1, turnout: 100 - refIndex, endBlock: 5, tallyKnown: 1, ...over });
const REFS = Array.from({ length: 24 }, (_, i) => row(i));
const motion = (index, status = 'executed') => ({ motionIndex: index, hash: '0x' + String(index).padStart(64, '0'), section: 'system', method: 'remark', status, threshold: 2, ayes: 2, nays: 0, resolvedBlock: 9 });
const open = (index) => ({ index, hash: '0x' + String(index).padStart(64, '0'), section: 'system', method: 'remark', threshold: 2, ayes: [], nays: [], end: 900, args: [] });
const council = (over = {}) => ({ members: [{ address: ACCOUNT, name: 'Me' }], runnersUp: [], candidates: [], motions: [open(9)], motionHistory: [motion(7), motion(null), motion(5, 'disapproved'), motion(2)], desiredMembers: 3, termDuration: 100, blocksRemaining: 50, pallet: 'elections', collectivePallet: 'council', currentBlock: 100, ...over });
const MOTION = (i, over = {}) => ({ kind: 'motion', collective: 'council', id: open(i).hash, hash: open(i).hash, index: i, title: `Council motion #${i}: x.y`, status: 'proposed', ayes: 0, nays: 0, threshold: 2, seats: 3, ayeVoters: [], nayVoters: [], members: [{ address: ACCOUNT, name: 'Me' }], endBlock: 900, currentBlock: 100, timeline: [], thread: null, ...over });
const PROP = (i) => ({ kind: 'proposal', id: i, index: i, title: `Public Proposal #${i}`, status: 'Queued', seconds: 1, deposit: 10, proposer: { address: ACCOUNT }, currentBlock: 100, timeline: [], thread: null });
const each = (path, list, make) => Object.fromEntries([...list].sort((a, b) => b - a).map(i => [`/api/${path}/${i}`, make(i)]));
const demApi = (over = {}) => ({ ...over, ...each('democracy/referendum', REFS.map(r => r.refIndex).filter(i => !over[`/api/democracy/referendum/${i}`]), REF), ...each('democracy/proposal', [3, 2, 1], PROP),
    '/api/democracy/': { __status: 404, error: 'Nothing here' }, '/api/democracy': { referenda: REFS, publicProposals: [1, 2, 3].map(index => ({ index, proposer: ACCOUNT, proposerName: 'P' + index, deposit: 10 * index, seconds: 4 - index })), referendumCount: 24, publicPropCount: 4, status: 'Synced', currentBlock: 100, launchPeriod: 50 } });
const councilApi = (over = {}) => ({ ...over, ...each('council/motion', [9, 7, 5, 2].filter(i => !over[`/api/council/motion/${i}`]), MOTION), ...each('council/tc-motion', [7, 5], i => MOTION(i, { collective: 'technicalCommittee', title: `Technical Committee motion #${i}` })),
    '/api/council': council(), '/api/technical-committee': council({ motions: [], motionHistory: [motion(7), motion(5)], proposalCount: 8 }) });
const BOX = '#governance-details-content', step = (k) => ({ click: `${BOX} [data-pager-step="${k}"]` }), next = step('next'), LEN = { js: 'history.length' };
const SEEN = { js: `[document.querySelector('${BOX} h1')?.textContent.trim(), document.querySelector('${BOX} .ui-pager-pos')?.textContent ?? null, location.pathname, document.querySelectorAll('${BOX} h1').length]` };
const HREFS = { js: `Array.from(document.querySelectorAll('${BOX} .ui-pager a'), a => a.getAttribute('href'))` };
const LIVE = { js: `document.querySelector('${BOX} .ui-pager-live')?.textContent ?? null` };
const DEM = { js: `[document.querySelector('[data-demtab][aria-selected="true"]')?.getAttribute('data-demtab'), document.querySelector('#democracy-content .reward-filter-btn.active')?.textContent.replace(/ \\(.*/, ''), document.querySelector('#democracy-content input[type="search"], #democracy-content .table-search input')?.value ?? null, Array.from(document.querySelectorAll('#democracy-content tbody a.gov-item-link'), a => a.textContent).join(' ')]` };
const page = async (s) => { const r = await runPage(s); assert.deepEqual(r.errors, []); r.dumps = r.dumps.filter(d => d !== '~'); return r; };
const seed = { pdex_wallet_address: ACCOUNT, pdex_wallet_source: 'polkadot-js' };
const link = (to) => ({ js: `(() => { const a = document.createElement('a'); a.href = '${to}'; document.querySelector('.app-container').append(a); a.click(); a.remove(); return '~'; })()` });

// The page helper leaves document.body empty; the confirm dialog is added to it.
const body = { js: `(Object.defineProperty(document, 'body', { value: document.querySelector('.app-container').parentElement, configurable: true }), '~')` };

describe('on the real page: democracy', () => {
    const passed = [{ click: '[data-demtab="referenda"]' }, { click: '[data-demreffilter="Passed"]' }, { click: '#dem-referenda-table th[data-col="turnout"] button' }];
    test('the pill and the sort give the order; ten moves and one Back are the list as it was, scroll too', async () => {
        const r = await page({ path: 'democracy', api: demApi(), scrollLog: true, steps: [...passed, DEM, { setScroll: 640 }, { click: '#dem-referenda-table tbody a.gov-item-link', nth: 1 }, SEEN, LEN, next, SEEN, ...Array(8).fill(next), SEEN, LEN, { active: true }, { back: true }, DEM, { js: 'window.scrollY' }, { js: 'location.pathname' }] });
        const [list, a, len, b, last, len2, , after, y, path] = r.dumps;
        assert.deepEqual(list.slice(0, 2), ['referenda', 'Passed']);
        assert.equal(list[3], '#23 #21 #19 #17 #15 #13 #11 #9 #7 #5 #3 #1');
        assert.deepEqual([a, b, last].map(x => x.slice(1)), [['2 of 12', '/democracy/referendum/21', 1], ['3 of 12', '/democracy/referendum/19', 1], ['11 of 12', '/democracy/referendum/3', 1]]);
        assert.deepEqual([len2, after, y, path], [len, list, 640, '/democracy']);
    });
    test('proposals by the most seconds; the link back after a reload opens the same tab and pill; a normal visit starts at Overview', async () => {
        const one = await page({ path: 'democracy', api: demApi(), steps: [{ click: '[data-demtab="proposals"]' }, { click: '[data-demproposalsort="seconds"]' }, DEM, { click: '#dem-proposals-table tbody a[href$="/2#discussion"]' }, SEEN, { js: `[sessionStorage.getItem('pdex-pager-v1'), history.state]` },
            { back: true }, DEM, link('/blocks'), link('/democracy'), DEM, link('/blocks'), { back: true }, DEM] });
        const [list, at, [stored, state], back, normal, elsewhere] = one.dumps;
        assert.equal(list[3], '#1 #2 #3');
        assert.deepEqual(at.slice(1), ['2 of 3', '/democracy/proposal/2', 1]);
        assert.deepEqual([back, normal[0], elsewhere[0]], [list, 'overview', 'overview']);
        const two = await page({ path: 'democracy/proposal/2', api: demApi(), session: { 'pdex-pager-v1': stored }, state, steps: [SEEN, { click: `${BOX} .ui-pager-back` }, DEM] });
        assert.deepEqual([two.dumps[0][1], two.dumps[1]], ['2 of 3', list]);
    });
    test('by a direct link: the numbers either side, not found keeps the pager, 0 is the first; an external proposal has none', async () => {
        const r = await page({ path: 'democracy/referendum/1', api: demApi({ '/api/democracy/referendum/99': { __status: 404, error: 'gone' } }), steps: [HREFS, step('prev'), HREFS, LIVE, link('/democracy/referendum/99'), SEEN, HREFS, { click: `${BOX} .ui-pager-back` }, DEM] });
        assert.deepEqual(r.dumps[0], ['/democracy', '/democracy/referendum/0', '/democracy/referendum/2']);
        assert.deepEqual(r.dumps[1], ['/democracy', null, '/democracy/referendum/1']);
        assert.equal(r.dumps[2], 'Referendum #0. First referendum');
        assert.deepEqual(r.dumps[3], ['This referendum was not found', null, '/democracy/referendum/99', 1]);
        assert.deepEqual(r.dumps[4], ['/democracy', '/democracy/referendum/98', '/democracy/referendum/100']);
        assert.equal(r.dumps[5][0], 'referenda', 'All referenda opens the referenda');
        const id = '0x' + 'a'.repeat(64);
        const e = await page({ path: 'democracy/external/' + id, api: { ['/api/democracy/external/' + id]: { kind: 'external', id, title: 'External', status: 'Queued', timeline: [], thread: null }, ...demApi() }, steps: [HREFS, SEEN] });
        assert.deepEqual([e.dumps[0], e.dumps[1][0]], [[], 'External']);
    });
    test('title and steps are there while it loads; an answer or a failure for A after B is drawn changes nothing', async () => {
        for (const late of [{ ...REF(12), __after: 400 }, { __status: 404, error: 'overdue', __after: 400 }, { __status: 500, error: 'overdue', __after: 400 }]) {
            const r = await page({ path: 'democracy/referendum/12', api: demApi({ '/api/democracy/referendum/12': late }), steps: [SEEN, HREFS, next, { js: '1', wait: 600 }, SEEN, { js: `[document.title, document.querySelector('${BOX}').textContent]` }] });
            assert.deepEqual(r.dumps[0], ['Referendum #12', null, '/democracy/referendum/12', 1]);
            assert.equal(r.dumps[1].length, 3);
            assert.deepEqual(r.dumps[3], ['Referendum #13: x.y', null, '/democracy/referendum/13', 1]);
            assert.match(r.dumps[4][0], /#13/); assert.doesNotMatch(r.dumps[4].join(' '), /#12|overdue/);
        }
    });
    const VOTE = { js: `[document.getElementById('referendum-vote-modal').style.display, document.getElementById('referendum-vote-modal-idx').textContent]` };
    test('the vote dialog with its old number is never over another referendum; a typed amount is asked about', async () => {
        const amount = { type: '#referendum-vote-amount', value: '5', input: true };
        const r = await page({ path: 'democracy/referendum/12', seed, api: demApi(), steps: [body, link('/democracy/referendum/14'), { click: '[data-gd-act="aye"]' }, VOTE, { back: true }, VOTE, SEEN,
            { click: '[data-gd-act="nay"]' }, amount, next, SEEN, VOTE, { click: '[data-confirm="cancel"]' }, SEEN, { js: `document.getElementById('referendum-vote-amount').value` }, next, { click: '[data-confirm="confirm"]' }, SEEN, VOTE] });
        const [opened, back, at, asked, stays, kept, value, moved, closed] = r.dumps;
        assert.deepEqual([opened, back[0], at[2]], [['flex', '#14'], 'none', '/democracy/referendum/12']);
        assert.deepEqual([asked[2], stays, kept[2], value], ['/democracy/referendum/12', ['flex', '#12'], '/democracy/referendum/12', '5']);
        assert.deepEqual([moved[2], closed[0]], ['/democracy/referendum/13', 'none']);
    });
    test('refused before the wallet is asked: the page is free and the reason stays in the dialog until the next page', async () => {
        const r = await page({ path: 'democracy/referendum/12', seed, api: demApi(), steps: [{ click: '[data-gd-act="aye"]' }, { type: '#referendum-vote-amount', value: '5' }, { click: '#submit-referendum-vote-btn' }, { js: `document.getElementById('referendum-vote-error').textContent` }, LIVE, next, SEEN] });
        assert.match(r.dumps[0], /not ready/);
        assert.deepEqual([r.dumps[1], r.dumps[2][2]], ['', '/democracy/referendum/13']);
    });
    test('text in the discussion: Next asks, and declining keeps the page and the text', async () => {
        const id = 'referendum-12', thread = { id, kind: 'referendum', title: 'T', status: 'open', postCount: 0, links: null };
        const api = { ['/api/discussions/' + id]: { thread, posts: [], earlier: [] }, ...demApi({ '/api/democracy/referendum/12': REF(12, { thread, threadId: id }) }) };
        const text = { js: `[location.pathname, document.getElementById('discuss-post-input')?.value ?? null]` };
        const r = await page({ path: 'democracy/referendum/12', seed, api, steps: [body, { type: '#discuss-post-input', value: 'my words', input: true }, next, text, { click: '[data-confirm="cancel"]' }, text, next, { click: '[data-confirm="confirm"]' }, text] });
        assert.deepEqual(r.dumps, [['/democracy/referendum/12', 'my words'], ['/democracy/referendum/12', 'my words'], ['/democracy/referendum/13', null]]);
    });
});

describe('on the real page: council', () => {
    const TAB = { js: `[document.querySelector('.council-page .account-tab.active').getAttribute('data-tab'), document.querySelector('#council-motions-content .reward-filter-btn.active')?.textContent, document.querySelector('#tc-motions-content .reward-filter-btn.active')?.textContent]` };
    test('open cards, then the resolved rows, after the filter; back is the same tab and filter, also after a reload', async () => {
        const first = await page({ path: 'council', api: councilApi(), steps: [{ click: '[data-tab="council-motions"]' }, { click: '#council-motions-content .gov-item-link' }, SEEN, next, SEEN, next, next, SEEN, { back: true }, TAB,
            { click: '#council-motions-content [data-motionfilter="res_executed"]' }, TAB, { click: '#council-motions-content .gov-item-link' }, next, SEEN, { js: `[sessionStorage.getItem('pdex-pager-v1'), history.state]` }] });
        const [a, b, c, back, filtered, d, [stored, state]] = first.dumps;
        assert.deepEqual([a, b, c].map(x => x.slice(1, 3)), [['1 of 4', '/council/motion/9'], ['2 of 4', '/council/motion/7'], ['4 of 4', '/council/motion/2']]);
        assert.equal(back[0], 'council-motions');
        assert.deepEqual(d.slice(1, 3), ['2 of 2', '/council/motion/2']);
        const again = await page({ path: 'council/motion/2', api: councilApi(), session: { 'pdex-pager-v1': stored }, state, steps: [SEEN, { click: `${BOX} .ui-pager-back` }, { js: '1', wait: 150 }, TAB] });
        assert.deepEqual([again.dumps[0][1], again.dumps[2].slice(0, 2)], ['2 of 2', filtered.slice(0, 2)]);
    });
    test('the Technical Committee is its own list; a motion by its hash gets its neighbours once the index is known', async () => {
        const r = await page({ path: 'council', api: councilApi(), steps: [{ click: '[data-tab="council-tc"]' }, { click: '#tc-motions-content .gov-item-link' }, next, SEEN, { back: true }, TAB] });
        assert.deepEqual([r.dumps[0].slice(1, 3), r.dumps[1][0]], [['2 of 2', '/council/tc-motion/5'], 'council-tc']);
        const x = await page({ path: 'council/motion/' + open(7).hash, api: { ['/api/council/motion/' + open(7).hash]: MOTION(7), ...councilApi() }, steps: [HREFS] });
        assert.deepEqual(x.dumps[0], ['/council', '/council/motion/6', '/council/motion/8']);
    });
    test('Aye: no move from the click, while the seat is read; when that read fails the page is free, and nothing was asked', async () => {
        const api = { '/api/council?fresh=1': { __status: 500, error: 'no', __after: 300 }, ...councilApi() };
        const r = await page({ path: 'council/motion/9', seed, api, steps: [{ click: '[data-gd-act="aye"]' }, next, SEEN, LIVE, { js: '1', wait: 400 }, next, SEEN] });
        assert.deepEqual([r.dumps[0][2], r.dumps[1], r.dumps[3][2]], ['/council/motion/9', 'Finish signing first', '/council/motion/10']);
    });
    test('the page was left while the seat was read: the vote is not asked for over another motion', async () => {
        const api = { '/api/council?fresh=1': { ...council(), __after: 300 }, ...councilApi() };
        // Every question ever put on the page, also one that is gone again.
        const asked = { js: `(window.confirm = globalThis.confirm = (m) => { (window.__asked ||= []).push(m); return false; }, new MutationObserver((l) => { for (const m of l) for (const n of m.addedNodes) if (n.querySelector?.('[role="alertdialog"]')) (window.__asked ||= []).push(n.textContent); }).observe(document.body, { childList: true }), 1)` };
        const r = await page({ path: 'council/motion/7', seed, api, steps: [body, link('/council/motion/9'), asked, { click: '[data-gd-act="aye"]' }, { back: true }, { js: '1', wait: 500 }, { js: 'window.__asked || []' }, SEEN] });
        assert.deepEqual([r.dumps.at(-2), r.dumps.at(-1)[2]], [[], '/council/motion/7']);
    });
});

// The real functions and the real wiring of script.js; only submitSignedTx (the chain and the wallet) is a fake that is told what to report.
function signWorld() {
    const doc = new Window({ url: 'https://explorer.test/democracy', settings: { disableJavaScriptEvaluation: true } }).document;
    doc.body.innerHTML = INDEX_HTML.slice(INDEX_HTML.indexOf('<div id="referendum-vote-modal"'), INDEX_HTML.indexOf('</button>', INDEX_HTML.indexOf('id="submit-referendum-vote-btn"'))) + '</button></div></div><div id="list"><button class="democracy-second-btn" data-prop-index="3" data-seconds="1"></button><button class="motion-aye-btn" data-hash="0xab" data-index="4"></button><button class="motion-close-btn" data-hash="0xab" data-index="4"></button></div>';
    const w = { doc, sent: [], asked: [], question: questionWorld({ doc }), page: createGovDetailPage({ root: () => null }) };
    const scope = { document: doc, getStoredWallet: () => ACCOUNT, labelConvictions() {}, lockPeriodDays: () => 28, globalApi: {}, isPositiveNumberInput: (x) => Number(x) > 0, pdexToPlanck: String, fanStage: A.fanStage, showTxNotice: (m) => w.asked.push(m), ...w.question.names, walletSession: { revision: () => 'r1' }, stakingFormatPDEX: String,
        democracyView: { stage: () => () => {}, data: () => null }, govDetailPage: w.page, buildSecondTx: () => {}, buildWalletConnectPrompt: () => '', submitSignedTx: (o) => { const d = defer(); w.sent.push({ ...o, end: d.resolve }); return d.promise; },
        councilMotionVote: (...a) => { const d = defer(); w.sent.push({ a, end: d.resolve }); return d.promise; }, councilMotionClose: (...a) => { const d = defer(); w.sent.push({ a, end: d.resolve }); return d.promise; } };
    const iife = SCRIPT.slice(SCRIPT.indexOf('(function wireReferendumVoteModal()'), SCRIPT.indexOf('// Second a public proposal: the Public Proposals tab'));
    const code = `let pendingReferendumVote = null;\n${bodyOf(SCRIPT, 'openReferendumVoteModal')}\n${bodyOf(SCRIPT, 'closeReferendumVoteModal')}\nasync ${bodyOf(SCRIPT, 'submitReferendumVote')}\nasync ${bodyOf(SCRIPT, 'secondPublicProposal')}\n${bodyOf(SCRIPT, 'wireMotionActionButtons')}\n${iife}\nreturn { open: openReferendumVoteModal, wire: wireMotionActionButtons };`;
    Object.assign(w, new Function(...Object.keys(scope), code)(...Object.values(scope)));
    w.modal = doc.getElementById('referendum-vote-modal'); w.button = doc.getElementById('submit-referendum-vote-btn');
    w.vote = (i) => { w.open(i, 'aye'); doc.getElementById('referendum-vote-amount').value = '5'; w.button.click(); return w.sent.at(-1); };
    return w;
}
describe('the clicks of the list pages and of the vote dialog', () => {
    test('Second, Aye and Close in a list, and Sign in the dialog, hold from the click until the end of the attempt', async () => {
        const w = signWorld(), click = (s) => () => { w.doc.querySelector(s).click(); return w.sent.at(-1); };
        w.wire(w.doc.getElementById('list'), { key: 'council' });
        for (const go of [click('.democracy-second-btn'), click('.motion-aye-btn'), click('.motion-close-btn'), () => w.vote(5)]) {
            const n = w.sent.length;
            let sent = go();
            if (w.question.box()) {   // Second asks first: nothing is signed yet, so the page is free until the answer
                assert.deepEqual([w.sent.length, C.anyDialogHeld()], [n, false]);
                w.question.yes(); await flush();
                sent = w.sent.at(-1);
            }
            assert.equal(w.sent.length, n + 1);
            assert.equal(C.anyDialogHeld(), true);
            sent.end(); await flush();
            assert.equal(C.anyDialogHeld(), false);
        }
        // The last one is the hold of the click, which a question lets go of while it is open.
        for (const x of w.sent.slice(1, 3)) assert.equal(typeof x.a.pop().take, 'function');
        assert.deepEqual(w.sent.slice(1, 3).map(x => x.a), [['0xab', '4', true, 'council'], ['0xab', '4', 'council']]);
        assert.deepEqual(w.question.asked, [], 'the browser was asked');
    });
    test('left while the wallet is asked: the dialog stays, and goes when the wallet is silent, though the call never returns', async () => {
        const w = signWorld(), sent = w.vote(5);
        C.leavePageDialogs(w.doc); await flush();
        assert.equal(w.modal.style.display, 'flex');
        w.button.setAttribute('aria-busy', 'true'); sent.onStage('signing'); await flush();
        assert.equal(w.modal.style.display, 'flex');
        w.button.removeAttribute('aria-busy'); sent.onStage('waiting'); await flush();
        assert.deepEqual([w.modal.style.display, C.anyDialogHeld()], ['none', false]);
    });
    test('the end of a vote on one referendum closes and writes nothing in the dialog of the next', () => {
        const w = signWorld(), sent = w.vote(5);
        w.open(7, 'nay');
        sent.onError('Cancelled'); sent.onSuccess();
        assert.deepEqual([w.modal.style.display, w.doc.getElementById('referendum-vote-modal-idx').textContent, w.doc.getElementById('referendum-vote-error').textContent], ['flex', '#7', '']);
        sent.end();
    });
});

describe('the words', () => {
    test('the saved data table names the governance lists', () => {
        const line = INDEX_HTML.split('\n').find(l => l.includes('<td class="legal-cell"><code>pdex-pager-v1</code>'));
        for (const w of ['blocks', 'transactions', 'validators', 'referenda', 'proposals', 'motions']) assert.ok(line.includes(w), w);
        assert.doesNotMatch(line, /[\u2013\u2014]/);
    });
    test('script.js stays under its limit', () => assert.ok(readRepo('script.js', import.meta.url).split('\n').length <= 14330));
});
