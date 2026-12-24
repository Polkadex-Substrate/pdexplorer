// What a real browser showed on the navigation pages (2026-12-24): rows, heads, tables and states that were wrong at 1280,
// 375 or 320, and small fixes to words and colours. Pages are the real script.js and index.html; the look is the real
// styles.css read as a cascade. Pixels were measured in Chromium; these tests keep the rules that give them.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { encodeAddress } from '@polkadot/util-crypto';
import { RULES, declared, declsAt, undrawn } from './helpers/phone-width.js';
import { runPage, parse, accountApi, councilApi, treasuryApi, democracyApi, ACCOUNT, INDEX_HTML } from './helpers/head-page.js';
import { readRepo } from './helpers/source.js';
import { renderLifecycleLinks } from '../lib/discussion-lifecycle.js';
import { renderEarlierDiscussion } from '../lib/discussion-edit.js';
import { escapeHtml } from '../lib/html-escape.js';

const pending = await import('../lib/route-pending.js').then(m => ({ ...m }), () => ({}));   // the module this story adds
const need = (n) => { assert.equal(typeof pending[n], 'function', `lib/route-pending.js does not export ${n}`); return pending[n]; };
const ad = (i) => encodeAddress(new Uint8Array(32).fill(i), 88), NOW = Date.now(), H = (c) => '0x' + c.repeat(32);
const text = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : null);
const el = (html, sel) => { const e = parse(html).document.querySelector(sel); assert.ok(e, 'no ' + sel); return e; };
const page = (inner, cls = '') => `<div class="${cls} page-section"><div class="list-container glass"><div class="ui-page-body">${inner}</div></div></div>`;
const LONG = 'The Community Validators Cooperative of Northern Europe / Node 0017', RAW = 'democracy.externalProposeMajority';
const BUSY = { __status: 500, error: 'Service is busy.' }, HANG = { __hang: true };
const sec = (p) => `.page-section[data-page="${p}"]`, W = { wait: 150 };
const member = (i, name) => ({ address: ad(i), name, stake: 109188.62 });
const motion = (i, status) => ({ hash: H('a' + i), motionIndex: i, proposer: ad(9), proposerName: i ? 'Unknown' : 'VIVEK', section: 'democracy', method: 'externalProposeMajority', threshold: 4, status, ayes: 4, nays: 0, resolvedBlock: 90, resolvedAt: NOW });
const council = () => { const a = councilApi(); Object.assign(a['/api/council'], { members: [member(1, LONG)], runnersUp: [member(2, 'Two')], candidates: [member(3, 'Three')], motionHistory: [motion(0, 'executed'), motion(1, 'disapproved')], history: { backfillComplete: true, status: 'Synced' } }); return a; };
const treasury = () => treasuryApi({ allProposals: [{ id: 86, proposer: ad(1), proposerName: 'Unknown', beneficiary: ad(2), beneficiaryName: LONG, value: 2186793, bond: 109339.65, status: 'proposed' }] });
const thread = (id, status, title) => ({ id, kind: 'motion', refKey: id, title, status, createdAt: NOW, postCount: 1, earlierPostCount: 0 });
const event = (i, name) => ({ hash: '0xev' + i, txHash: '0x' + 'ab'.repeat(32), block: 9000 - i, section: 'staking', method: 'Rewarded', signerName: name, signerAddress: ad(5), timestamp: NOW - 5000, status: 'success' });
const cal = (o) => ({ id: 'ref-1', kind: 'referendum', title: 'Referendum #1', startTime: NOW, endTime: NOW, isActive: false, link: '/democracy/referendum/1', ...o });
const block = { hash: H('ab'), date: NOW, block: { header: { number: '9,000' }, extrinsics: [] } };

const SCENES = {
    council: { path: 'council', api: council(), steps: [{ wait: 250 }, { dump: sec('council') }] },
    treasury: { path: 'treasury', api: treasury(), steps: [W, { click: '[data-treastab="proposals"]' }, { dump: sec('treasury') }] },
    treasuryBusy: { path: 'treasury', api: { '/api/treasury': BUSY }, steps: [W, { dump: sec('treasury') }] },
    treasuryLoading: { path: 'treasury', api: { '/api/treasury': HANG }, steps: [W, { dump: sec('treasury') }] },
    democracy: { path: 'democracy', api: democracyApi(), steps: [W, { dump: sec('democracy') }] },
    democracyBusy: { path: 'democracy', api: { '/api/democracy': BUSY }, steps: [W, { dump: sec('democracy') }] },
    democracyLoading: { path: 'democracy', api: { '/api/democracy': HANG }, steps: [W, { dump: sec('democracy') }] },
    discussions: { path: 'discussions', api: { '/api/discussions': { threads: [thread('a', 'closed', 'One'), thread('b', 'open', 'Two'), thread('c', 'closed', 'Three'), thread('d', 'open', 'Four')] } }, steps: [W, { dump: sec('discussions') }] },
    discussionsBusy: { path: 'discussions', api: { '/api/discussions': BUSY }, steps: [W, { dump: sec('discussions') }] },
    discussionsLoading: { path: 'discussions', api: { '/api/discussions': HANG }, steps: [W, { dump: sec('discussions') }] },
    thread: { path: 'discussions/b', api: { '/api/discussions/b': { thread: { ...thread('b', 'open', RAW), links: { earlier: [thread('a', 'closed', RAW)], later: [] } }, posts: [], earlier: [] } }, steps: [W, { dump: sec('discussions') }] },
    calendar: { path: 'calendar', api: { '/api/governance/calendar': { events: [cal({ status: 'NotPassed' })] } }, steps: [W, { click: '[data-cal-view="list"]' }, { dump: sec('calendar') }] },
    calendarBusy: { path: 'calendar', api: { '/api/governance/calendar': BUSY }, steps: [W, { dump: sec('calendar') }] },
    events: { path: 'events', api: { '/api/events': { status: 'Synced', events: [event(1, 'Unknown'), event(2, LONG)] } }, steps: [W, { dump: sec('events') }] },
    eventsBusy: { path: 'events', api: { '/api/events': BUSY }, steps: [W, { dump: sec('events') }] },
    homeBusy: { path: '', api: { '/api/network-info': BUSY }, steps: [W, { dump: sec('home') }] },
    account: { path: 'account/' + ACCOUNT, api: accountApi(), steps: [{ wait: 250 }, { dump: sec('account-details') }] },
    block: { path: 'block/9000', api: { '/api/block/': block }, steps: [W, { dump: sec('block-details') }] }
};
const P = {};
before(async () => {
    const jobs = Object.entries(SCENES);
    await Promise.all([0, 1].map(async () => { while (jobs.length) { const [k, s] = jobs.shift(); P[k] = await runPage({ seed: { pdex_tour_seen_v1: '1' }, ...s }); } }));
}, { timeout: 400000 });
const at = (k) => { const h = P[k].dumps.at(-1); assert.ok(h, `${k}: nothing on screen: ${P[k].errors.join(' | ')}`); return parse(h).document.querySelector('.page-section'); };

describe('rows on a phone', () => {
    const row = (cls) => el(`<div class="${cls} page-section"><table class="data-table is-stacked"><tbody><tr><td class="is-lead" data-label="Proposal">#86</td><td data-label="Beneficiary">${LONG}</td></tr></tbody></table></div>`, 'tr');
    test('a long second cell takes at most 55 percent, so the first is never one letter wide (Treasury, Open)', () => {
        for (const w of [375, 320]) assert.equal(declared(row('treasury-page'), 'grid-template-columns', w), 'minmax(0, 1fr) fit-content(55%)');
    });
    test('an asset is one line: its name, its number and its state', () => {
        const s = el('<div class="page-section"><section class="asset-directory"><details><summary>USDC<span class="asset-id">0</span></summary></details></section></div>', '.asset-id');
        for (const w of [768, 375]) assert.equal(declared(s, 'display', w), 'inline-block', String(w));
    });
    test('My Account keeps its rows', () => assert.equal(declared(row('wallet-page'), 'grid-template-columns', 375), 'minmax(0, 1fr) auto'));
    test('the council lists and the resolved motions are rows with labelled cells', () => {
        const root = at('council');
        for (const id of ['council-members-list', 'council-runnersup-list', 'council-candidates-list']) {
            const tb = root.querySelector('#' + id), cells = Array.from(tb.querySelectorAll('tr:first-child td'));
            assert.ok(tb.closest('table').classList.contains('is-stacked'), id);
            assert.ok(cells[0].classList.contains('is-lead'));
            assert.deepEqual([cells[1].dataset.label, cells[1].hasAttribute('style')], ['Backing stake', false]);
        }
        const rows = root.querySelectorAll('#council-motions-content table.is-stacked tbody tr');
        assert.equal(rows.length, 2);
        assert.deepEqual(Array.from(rows[0].children).map(c => [c.dataset.label, text(c)]), [['Motion', '#0'], ['Call', RAW], ['Proposer', 'VIVEK'], ['Threshold', '4'], ['Ayes / Nays', '4 / 0'], ['Resolved block', '90'], ['Outcome', 'Executed']]);
        assert.ok(rows[0].children[0].classList.contains('is-lead') && rows[0].children[6].classList.contains('is-tag'));
    });
    test('an id that opens a proposal is a 44 px target', () => {
        const b = el(page('<table class="data-table is-stacked"><tbody><tr><td class="is-lead"><button type="button" class="gov-proposal-link">#8</button><a class="gov-item-link">#9</a></td></tr></tbody></table>'), 'tr');
        for (const e of b.querySelectorAll('button, a')) assert.deepEqual([declared(e, 'min-width', 375), declared(e, 'min-height', 375)], ['44px', '44px']);
    });
});

describe('Council on a phone', () => {
    const d = parse(INDEX_HTML).document, head = d.querySelector('.council-page-header'), actions = head.querySelector('.council-header-actions');
    for (const w of [375, 320]) test(`at ${w}: three actions in one row of 44 px, and only that row is pinned`, () => {
        assert.equal(declared(head, 'display', w), 'contents', 'the title is pinned with the actions');
        assert.deepEqual(['position', 'top', 'display', 'grid-template-columns'].map(p => declared(actions, p, w)), ['sticky', '72px', 'grid', 'repeat(3, minmax(0, 1fr))']);
        for (const b of actions.children) assert.equal(declared(b, 'min-height', w), '44px');
    });
    test('from 641 to 900 the title is where every page has it', () => {
        assert.deepEqual([declared(head, 'margin', 800), declared(head, 'padding', 800)], ['-12px 0', '12px 0']);
        const box = (p) => ['padding', 'gap'].map(k => declared(d.querySelector(`.page-section[data-page="${p}"]`), k, 800));
        assert.deepEqual(box('council'), box('holders'));
    });
});

test('a text link in the head of a page starts at the left on a phone, as the title does; a button keeps its words in the middle', () => {
    const h = el('<div class="page-section"><div class="list-header ui-page-head"><div class="ui-page-head-actions"><a class="item-link">Run a validator</a><button type="button" class="validate-text-btn">Clear all</button><button type="button" class="ui-action">Propose</button></div></div></div>', '.ui-page-head-actions');
    assert.deepEqual(Array.from(h.children).map(c => declared(c, 'justify-content', 375)), ['flex-start', 'flex-start', 'center']);
});

describe('the top bar on a phone', () => {
    const d = parse(INDEX_HTML).document;
    test('its controls are 44 px and have no gap written in the page', () => {
        assert.equal(declared(d.querySelector('.mobile-toggle'), 'min-height', 375), '44px');
        assert.equal(declared(d.querySelector('#connect-wallet-btn'), 'min-height', 375), '44px');
        assert.equal(d.querySelector('.header-actions').hasAttribute('style'), false);
        assert.deepEqual([declared(d.querySelector('.header-actions'), 'gap', 1280), declared(d.querySelector('.header-actions'), 'gap', 375)], ['12px', '8px']);
    });
    test('with a wallet connected it still fits: Disconnect is in the menu, and at 320 the state dot and the short address go', () => {
        const off = d.querySelector('#disconnect-wallet-btn');
        off.style.display = 'inline-flex';   // as script.js shows it
        assert.equal(declared(off, 'display', 375), 'none');
        assert.equal(declared(off, 'display', 1280), 'inline-flex');
        assert.ok(d.querySelector('#wallet-menu [data-wallet-action="disconnect"]'));
        for (const s of ['.network-status', '.connect-wallet-sub']) assert.equal(undrawn(d.querySelector(s), 320), true, s);
        assert.equal(undrawn(d.querySelector('.network-status'), 375), false);
    });
    test('from 601 to 900 the logo is the mark alone: its words broke into two lines', () => assert.equal(undrawn(d.querySelector('.mobile-top-bar .logo span'), 768), true));
    test('the links of the footer are 44 px, an icon apart from its words', () => {
        for (const s of ['.footer-groups a', '.footer-legal a']) assert.equal(declared(d.querySelector(s), 'min-height', 375), '44px', s);
        assert.equal(declared(d.querySelector('#footer-replay-tour'), 'gap', 375), '6px');
    });
});

describe('one look for a disclosure, the tool panels too', () => {
    for (const cls of ['preimage-page', 'voting-editor', 'dec-human', 'dec-callhex']) test(cls, () => {
        const s = el(page(`<details class="${cls}"><summary>More</summary></details>`), 'summary');
        for (const w of [1280, 375]) assert.deepEqual([declared(s, 'min-height', w), declared(s, 'font-size', w), declared(s, 'font-weight', w)], ['44px', '0.9rem', '600'], String(w));
    });
    test('the first line of a card has no rule above it', () => {
        assert.equal(declared(el(page('<div data-voting-editor><details class="voting-editor"></details></div>'), 'details'), 'border-top', 1280), '0');
        assert.equal(declared(el('<div class="page-section"><div class="cs-panel glass"><details class="preimage-page"></details></div></div>', 'details'), 'border-top', 1280), '0');
        assert.equal(declared(el('<div class="watchlist-page page-section"><div class="list-container glass"><div class="watchlist-group ui-ruled-top"></div></div></div>', '.watchlist-group'), 'border-top', 1280), '0');
    });
});

describe('colours and sizes', () => {
    test('a link is not green, and an ordinary end is not pink', () => {
        for (const s of ['.gov-proposal-link', '.gov-item-link']) assert.equal(declsAt(s, 1280).color, 'var(--text-primary)', s);
        assert.equal(declsAt('.reward-badge.unclaimed', 1280).background, 'rgba(255, 255, 255, 0.08)');
        assert.equal(declsAt('.dir-pill.out', 1280)['--pill'], undefined, 'OUT is pink text at 3.9:1');
    });
    test('no text under 12 px but the letters under a countdown, which is hidden from a screen reader', () => {
        const small = RULES.filter(r => { const m = /^([\d.]+)(rem|px)$/.exec(r.decls['font-size'] || ''); return m && Number(m[1]) * (m[2] === 'rem' ? 16 : 1) < 12; }).map(r => r.selectors.join(', '));
        assert.deepEqual(small.filter(s => !/\.cd-lab$/.test(s)), []);
    });
    test('a day outside the month is quiet by its colour, not by fading the whole cell', () => {
        assert.equal(declsAt('.calendar-cell.out-of-month', 1280).opacity, undefined);
        assert.equal(declsAt('.calendar-cell.out-of-month .calendar-cell-date', 1280).color, 'var(--text-secondary)');
    });
    test('five tiles hold a treasury of eight digits on one line', () => {
        const v = el('<div class="page-section"><div class="staking-summary-grid ui-tiles" data-tiles="5"><div class="staking-summary-card"><div class="value">2,619,065 PDEX</div></div></div></div>', '.value');
        assert.deepEqual([declared(v, 'font-size', 1280), declared(v, 'white-space', 1280)], ['1rem', 'nowrap']);
    });
    test('figures sit on the bottom line only where no tile of the row has a note under it', () => {
        const c = (n) => el(`<div class="page-section"><div class="staking-summary-grid ui-tiles" data-tiles="${n}"><div class="staking-summary-card"><div class="value">1</div></div></div></div>`, '.staking-summary-card');
        assert.equal(declared(c(5), 'justify-content', 1280), 'space-between');
        assert.equal(declared(c(6), 'justify-content', 1280), null, 'the reward tiles: one has a note, so the figures of its row were on two lines');
    });
    test('the rules of parts that are gone are gone', () => {
        const DEAD = /\.(price-page-close|price-page-header|price-page-title|network-info-bar|info-item|network-detail-item|network-details-grid|watchlist-empty|calendar-header|developers-hero|developers-tagline|rt-h2)(?![\w-])|^header\.ui-page-head/;
        assert.deepEqual(RULES.flatMap(r => r.selectors).filter(s => DEAD.test(s)), []);
        const used = [INDEX_HTML, readRepo('script.js', import.meta.url)].join('\n');
        assert.doesNotMatch(used, /class="[^"]*\b(price-page-close|network-info-bar|info-item|network-detail-item|developers-hero|rt-h2|calendar-header)\b/);
    });
});

describe('words', () => {
    const links = { earlier: [{ id: 'motion-1', kind: 'motion', title: RAW, status: 'closed' }], later: [{ id: 'referendum-4', kind: 'referendum', title: 'Referendum #4: utility.batchAll', status: 'open' }] };
    test('the links to earlier threads read as words; the raw call name is in the title', () => {
        const [a, b] = parse(renderLifecycleLinks(links, escapeHtml)).document.querySelectorAll('a');
        assert.deepEqual([text(a), a.getAttribute('title')], ['Democracy: external propose majority', RAW]);
        assert.deepEqual([text(b), b.hasAttribute('title')], ['Referendum #4: utility.batchAll', false]);
        assert.equal(text(at('thread').querySelector('.discussion-lifecycle a')), 'Democracy: external propose majority');
    });
    test('so does the line above the posts of an earlier thread', () => {
        const s = el(renderEarlierDiscussion([{ thread: links.earlier[0], posts: [{ id: 1, author: ad(1), content: 'x', createdAt: NOW }] }], { esc: escapeHtml, shortAddr: (a) => a, fmtDate: () => '' }), 'summary');
        assert.match(text(s), /^Earlier discussion on Democracy: external propose majority \(1 post, read-only, closed\)$/);
        assert.equal(s.getAttribute('title'), RAW);
    });
    test('the calendar says Not passed', () => assert.equal(text(at('calendar').querySelector('tbody .calendar-status')), 'Not passed'));
    test('no dash in the account facts', () => assert.doesNotMatch(text(at('account').querySelector('.data-table, table')), /[\u2013\u2014]/));
});

describe('lists', () => {
    test('Discussions opens with the open threads, each part in the order the server sends', () => {
        assert.deepEqual(Array.from(at('discussions').querySelectorAll('tbody a.item-link')).map(text), ['Two', 'Four', 'One', 'Three']);
        assert.ok(Array.from(at('discussions').querySelectorAll('.table-sort-select option')).some(o => text(o) === 'Status, open first' && o.hasAttribute('selected')));
    });
    test('Events: a signer with no name is the short address, whole in the title; the hash stays on one line', () => {
        const rows = at('events').querySelectorAll('tbody tr');
        const a = rows[0].querySelector('td[data-label="Signer"] a');
        assert.deepEqual([text(a), a.getAttribute('title'), a.classList.contains('ui-nowrap')], [ad(5).slice(0, 8) + '\u2026' + ad(5).slice(-6), ad(5), true]);
        assert.equal(text(rows[1].querySelector('td[data-label="Signer"] a')), LONG);
        assert.equal(text(rows[0].querySelector('a.ui-nowrap[href^="/tx/"]')), 'tx: 0xabababab\u2026');
    });
    test('Treasury: an amount never leaves its unit on another line', () => {
        const c = at('treasury').querySelectorAll('tbody td');
        assert.equal(text(c[3].querySelector('.ui-nowrap')), '109,339.6500 PDEX');
        assert.equal(text(c[4].querySelector('.ui-nowrap')), '2,186,793.0000 PDEX');
        const d = parse('<div class="page-section"><table class="data-table is-stacked"><tbody><tr><td data-label="Deposit">1</td><td><span class="staking-amount">1</span></td></tr></tbody></table></div>').document;
        for (const s of ['td', '.staking-amount']) assert.equal(declared(d.querySelector(s), 'white-space', 1280), 'nowrap', s);
    });
});

describe('one h1, and the head in every state', () => {
    for (const [k, title] of [['treasuryBusy', 'Treasury'], ['treasuryLoading', 'Treasury'], ['democracyBusy', 'Democracy'], ['democracyLoading', 'Democracy'], ['discussionsBusy', 'Discussions'], ['discussionsLoading', 'Discussions']])
        test(`${k}: the title stays`, () => { const hs = at(k).querySelectorAll('h1.ui-page-title'); assert.equal(hs.length, 1); assert.equal(text(hs[0]), title); assert.equal(hs[0].closest('.glass'), null); });
    for (const [k, start] of [['account', 'Account details'], ['block', 'Block 9,000'], ['thread', 'Democracy: external propose majority']])
        test(`${k}: its title is the h1`, () => { const hs = at(k).querySelectorAll('h1'); assert.equal(hs.length, 1); assert.ok(text(hs[0]).startsWith(start), text(hs[0])); });
    test('one help link in the head of Democracy and of the calendar, beside the title', () => {
        for (const k of ['democracy', 'calendar']) { const h = at(k).querySelector('.ui-page-head'); assert.equal(h.querySelectorAll('.help-inline-icon').length, 1, k); assert.ok(h.querySelector('.ui-page-head-title .help-inline-icon'), k); }
    });
});

describe('a failed read is said, not shown as an empty list', () => {
    test('calendar', () => assert.match(text(at('calendarBusy').querySelector('#calendar-body')), /Couldn't load governance events: Service is busy\./));
    test('events: the status is read before the rows', () => {
        assert.match(text(at('eventsBusy')), /This list could not be loaded/);
        const s = readRepo('script.js', import.meta.url), f = s.slice(s.indexOf('async function fetchEvents('));
        assert.ok(f.indexOf('usable(response') > 0 && f.indexOf('usable(response') < f.indexOf('data.events.length'));   // the status is judged in lib/rest-answer.js
    });
    test('home: the network figures stop loading', () => {
        const v = Array.from(at('homeBusy').querySelectorAll('#home-network-details .value')).map(text);
        assert.equal(v.length, 6);
        assert.deepEqual(v.filter(t => /Loading/.test(t)), []);
    });
    test('transactions: no table of nothing before the first answer', () => {
        assert.match(readRepo('script.js', import.meta.url), /function renderFullTransactions\(\) \{[^}]*if \(!rows\.length && !txFetched\) return;/);
    });
});

describe('a cold load shows its own page while the node answers (lib/route-pending.js)', () => {
    test('the page of a path', () => {
        const f = need('pendingPageOf');
        assert.deepEqual(['', 'holders', 'account/x', 'validator/x', 'block/1', 'tx/1/0x', 'extrinsic/1/0x', 'stake', 'discussions/a', 'democracy', 'democracy/referendum/4', 'council/motion/0x', 'calendar?x=1', 'staking-rewards/x'].map(f),
            ['home', 'holders', 'account-details', 'validator-details', 'block-details', 'tx-details', 'tx-details', 'wallet', 'discussions', 'democracy', 'governance-details', 'governance-details', 'calendar', 'staking-rewards']);
    });
    const world = (path) => {
        const d = parse('<a class="nav-item active" data-target="home"></a><a class="nav-item" data-target="treasury"></a><div class="page-section" data-page="home">Overview</div><div class="page-section" data-page="treasury" style="display:none"><div id="treasury-content"></div></div><div class="page-section" data-page="holders" style="display:none"><h1>Top holders</h1><div id="x"></div></div>').document;
        const r = need('showPendingPage')({ path, sections: d.querySelectorAll('.page-section'), navItems: d.querySelectorAll('.nav-item'), loading: '<p>Loading</p>' });
        return { d, r, shown: Array.from(d.querySelectorAll('.page-section')).filter(s => s.style.display !== 'none').map(s => s.dataset.page) };
    };
    test('an empty page says that it loads, one with a head of its own is left as it is', () => {
        const a = world('treasury');
        assert.deepEqual([a.r, a.shown, text(a.d.getElementById('treasury-content')), text(a.d.querySelector('.nav-item.active'))], [true, ['treasury'], 'Loading', '']);
        assert.equal(a.d.querySelector('.nav-item.active').dataset.target, 'treasury');
        const b = world('holders');
        assert.deepEqual([b.shown, text(b.d.getElementById('x'))], [['holders'], '']);
    });
    test('Home and an address it does not know change nothing', () => {
        for (const p of ['home', 'nothing-here']) assert.deepEqual([world(p).r, world(p).shown], [false, ['home']], p);
    });
    test('the page asks for it before it waits for the node', () => {
        const s = readRepo('script.js', import.meta.url), init = s.slice(s.indexOf('async function init()'));
        assert.ok(init.indexOf('showPendingPage(') > 0 && init.indexOf('showPendingPage(') < init.indexOf('new WsProvider('));
    });
});

describe('the API reference fits a phone', () => {
    const css = () => { const s = readRepo('server.js', import.meta.url), i = s.indexOf('const DEVELOPERS_HTML'); return /<style>([\s\S]*?)<\/style>/.exec(s.slice(i))[1]; };
    test('in the app a table is blocks, not columns wider than the page', () => {
        const d = parse('<div class="page-section"><section class="developers-section"><table class="developers-table"><thead><tr><th>Tier</th></tr></thead><tbody><tr><td>Short</td></tr></tbody></table></section></div>').document;
        for (const s of ['table', 'tr', 'td']) assert.equal(declared(d.querySelector('tbody ' + s) || d.querySelector(s), 'display', 375), 'block', s);
        assert.equal(undrawn(d.querySelector('thead'), 375), true);
    });
    test('the static document does the same, wraps its code, and styles the lists it really has', () => {
        assert.match(css(), /@media \(max-width:640px\)\{[\s\S]*table,tbody,tr,td\{display:block\}/);
        const [wide, narrow] = css().split('@media (max-width:640px)');
        assert.match(narrow, /main,code\{overflow-wrap:anywhere\}/);
        assert.doesNotMatch(wide, /overflow-wrap:anywhere/, 'on a wide page it lets a column shrink to two letters');
        assert.match(css(), /ul\.developers-endpoints\{list-style:none/);
        assert.doesNotMatch(css(), /ul\.endpoints/);
    });
});
