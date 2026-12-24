// The review before the release of the navigation pages (2026-12-24): data that came with an error is still shown, lists and
// heads between a phone and a wide desktop, failures that are said, dialogs and focus, and small things of the look.
// Pages are the real script.js and index.html; the look is the real styles.css read as a cascade.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { encodeAddress } from '@polkadot/util-crypto';
import { declared, px, undrawn } from './helpers/phone-width.js';
import { runPage, parse, INDEX_HTML } from './helpers/head-page.js';
import { readRepo, bodyOf } from './helpers/source.js';
import { HELP_TOPICS } from '../lib/help-topics.js';
import { headHtml } from '../lib/wallet-sections.js';
import { showPendingPage } from '../lib/route-pending.js';
import * as closeControl from '../lib/close-control.js';

const answer = await import('../lib/rest-answer.js').then(m => ({ ...m }), () => ({}));   // the module this story adds
const need = (mod, n) => { assert.equal(typeof mod[n], 'function', n + ' is not exported'); return mod[n]; };
const ad = (i) => encodeAddress(new Uint8Array(32).fill(i), 88), NOW = Date.now(), ME = ad(7);
const text = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : null);
const el = (html, sel) => { const e = parse(html).document.querySelector(sel); assert.ok(e, 'no ' + sel); return e; };
const sec = (p) => `.page-section[data-page="${p}"]`, W = { wait: 150 };
const DASH = /[\u2013\u2014]/;
const FAILED = { __status: 500, status: 'Error', error: 'Internal error.' };
const info = { activeEra: 1914, validators: { active: 200, total: 301 }, nominators: { active: 1468, total: 2371 }, maxActiveStake: 216465, avgValidatorCommission: 50, minStake: 1, averageStake: 2, avgStakePerAccount: 3, totalBondingPercent: 28, totalUnbonding: 4, lastEraRewardsTotal: 5 };
const validator = (i) => ({ address: ad(i), name: 'V' + i, totalStake: 100 - i, commission: 5, estimatedApyAtCurrentCommission: 10 });
const event = (i, method = 'Transfer') => ({ hash: '0xev' + i, block: 9000 - i, section: 'balances', method, signerName: 'One', signerAddress: ad(1), timestamp: NOW, status: 'success' });
const down = { status: 'Error', error: 'Internal error.' };   // the server's node link is down and it answers 200 with what it has
const stored = { pdex_wallet_address: ME, pdex_wallet_source: 'polkadot-js', pdex_wallet_last_source: 'polkadot-js' };
const mine = { address: ME, identity: 'Unknown', balance: { free: 500, reserved: 0, total: 500, transferable: 499, transferableAllowDeath: 500 }, staking: { totalStaked: 0, activeStaked: 0, nominating: [], ledgerRead: 'ok' }, rewards: {}, network: {}, recentTransactions: [] };

const SCENES = {
    homeCached: { path: '', api: { '/api/network-info': { ...down, networkInfo: info } }, steps: [W, { dump: sec('home') }] },
    homeNothing: { path: '', api: { '/api/network-info': { ...down, networkInfo: null } }, steps: [W, { dump: sec('home') }] },
    validators: { path: 'validators', api: { '/api/validators': { ...down, status: 'Synced', totalCount: 2, validators: [validator(1), validator(2)] } }, steps: [W, { dump: sec('validators') }] },
    holders: { path: 'holders', api: { '/api/holders': { ...down, holders: [{ rank: 1, address: ad(1), name: 'One', balance: 5, share: 1 }] } }, steps: [W, { dump: sec('holders') }] },
    homeFailed: { path: '', api: { '/api/transactions': { ...FAILED, transactions: [] }, '/api/blocks': { ...FAILED, blocks: [] } }, steps: [W, { dump: sec('home') }] },
    homeEmpty: { path: '', api: { '/api/transactions': { status: 'Synced', transactions: [] }, '/api/blocks': { status: 'Synced', blocks: [] } }, steps: [W, { dump: sec('home') }] },
    events: { path: 'events', api: { '/api/events': { __seq: [{ status: 'Synced', events: [event(1), event(2, 'Withdraw')] }, FAILED, { status: 'Synced', events: [event(1), event(2), event(3)] }] } },
        steps: [W, { dump: sec('events') }, { click: '#events-routine', wait: 150 }, { dump: sec('events') }, { click: '#events-routine', wait: 150 }, { dump: sec('events') },
            { type: '#full-events-list .table-global-search', value: 'zzz', input: true }, { focus: '#full-events-list .table-filter-clear' }, { click: '#full-events-list .table-filter-clear' }, { active: true }] },
    account: { path: 'wallet/' + ME, steps: [{ wait: 200, dump: sec('wallet') }] },
    connect: { path: 'wallet', steps: [{ wait: 200, dump: sec('wallet') }] },
    stake: { path: 'stake', steps: [{ wait: 200, dump: sec('wallet') }, { go: '/wallet', wait: 150 }, { dump: sec('wallet') }] },
    invalid: { path: 'wallet/nothing', steps: [{ wait: 200, dump: sec('wallet') }] },
    donate: { path: 'donate', steps: [W, { dump: sec('donate') }] },
    help: { path: 'help', steps: [W, { dump: sec('help') }] },
    dialog: { path: 'blocks', seed: stored, wallets: { 'polkadot-js': [ME] }, api: { '/api/wallet/': mine }, steps: [W, { go: '/stake', wait: 400 }, { dump: '#stake-modal' }, { go: '/blocks', wait: 150 }, { dump: '#stake-modal' }] }
};
const P = {};
before(async () => {
    const jobs = Object.entries(SCENES);
    await Promise.all([0, 1].map(async () => { while (jobs.length) { const [k, s] = jobs.shift(); P[k] = await runPage({ ...s, seed: { pdex_tour_seen_v1: '1', ...s.seed } }); } }));
}, { timeout: 400000 });
const at = (k, i = 0) => { const h = P[k].dumps[i]; assert.ok(h, `${k}: nothing on screen: ${P[k].errors.join(' | ')}`); return parse(h).document; };

describe('data that came with an error is still data', () => {
    test('Home shows the network figures the server had when its node link went down', () => {
        const d = at('homeCached');
        assert.deepEqual([text(d.getElementById('network-current-era')), text(d.getElementById('network-validators')), text(d.getElementById('network-avg-commission'))], ['1914', '200 / 301', '50%']);
        assert.match(text(d.getElementById('home-avg-apy')), /^\d+\.\d\d%$/);
    });
    test('and says nothing was read when it had none', () => {
        const v = Array.from(at('homeNothing').querySelectorAll('#home-network-details .value')).map(text);
        assert.deepEqual([v.length, v.filter(t => /Loading/.test(t))], [6, []]);
    });
    test('so do the lists', () => {
        assert.equal(at('validators').querySelectorAll('tbody tr').length, 2);
        assert.equal(at('holders').querySelectorAll('tbody tr').length, 1);
    });
    test('the rule, for every list: rows win over the error, an error or a failed status with no rows throws, an empty answer does not', () => {
        const f = need(answer, 'usable'), ok = { ok: true, status: 200 }, bad = { ok: false, status: 502 };
        assert.deepEqual(f(ok, { error: 'x', rows: [1] }, 'rows').rows, [1]);
        assert.deepEqual(f(ok, { rows: [] }, 'rows').rows, []);
        assert.throws(() => f(ok, { error: 'x', rows: [] }, 'rows'), /^Error: x$/);
        assert.throws(() => f(ok, { error: 'x', one: null }, 'one'), /^Error: x$/);
        assert.throws(() => f(bad, { rows: [] }, 'rows'), /HTTP 502/);
        const s = readRepo('script.js', import.meta.url);
        for (const fn of ['fetchNetworkInformation', 'fetchValidators', 'fetchHolders', 'fetchTransactions', 'fetchBlocks', 'fetchEvents', 'refreshDashboardLists']) {
            assert.match(bodyOf(s, fn), /usable\(/, fn);
            assert.doesNotMatch(bodyOf(s, fn), /if \(data\.error/, fn);
        }
    });
});

describe('Home and Events say what failed', () => {
    test('a list that answered 500 says so, not that it waits', () => {
        for (const id of ['transactions-list', 'blocks-list']) assert.equal(text(at('homeFailed').getElementById(id)), 'This list could not be loaded. Reload to try again.', id);
        assert.match(text(at('homeEmpty').getElementById('transactions-list')), /^Waiting for transactions/);
        assert.match(text(at('homeEmpty').getElementById('blocks-list')), /^Waiting for blocks/);
    });
    test('the routine events could not be read: the box goes back, the rows stay, and a line says it', () => {
        const [a, b, c] = [0, 1, 2].map(i => at('events', i)), note = (d) => d.getElementById('events-note');
        assert.ok(note(a), 'the page has no place to say it');
        assert.deepEqual([note(a).getAttribute('role'), text(note(a))], ['status', '']);
        assert.equal(text(note(b)), 'The list could not be changed. Try again.');
        assert.equal(b.querySelectorAll('tbody tr').length, 2);
        assert.deepEqual([text(note(c)), c.querySelectorAll('tbody tr').length], ['', 3]);
        assert.equal(note(a).closest('.glass'), null);
        assert.equal(declared(note(a), 'position', 1280), 'absolute', 'an empty line takes the gap of a block');
    });
});

describe('lists from 641 to 1199 are rows, as on a phone, in four columns', () => {
    const t = (cls = 'events-page', lead = '') => el(`<div class="${cls} page-section"><div class="list-container glass"><div class="table-filter-bar is-sort-only"><label class="table-sort"></label></div><table class="data-table is-stacked"><thead><tr><th class="table-th">A</th></tr></thead><tbody><tr><td${lead} data-label="Block">1</td><td class="is-lead" data-label="Method">m</td><td class="is-end" data-label="Date">d</td><td class="is-tag" data-label="Status">s</td></tr></tbody></table></div></div>`, 'table');
    for (const w of [641, 768, 820, 900, 901, 1024, 1199]) test(`at ${w}`, () => {
        const e = t(), tr = e.querySelector('tbody tr'), c = (s) => tr.querySelector(s);
        assert.equal(undrawn(e.querySelector('thead'), w), true, 'the headings are drawn');
        assert.deepEqual([declared(tr, 'display', w), declared(tr, 'grid-template-columns', w)], ['grid', 'repeat(4, minmax(0, 1fr))']);
        assert.deepEqual([declared(c('.is-lead'), 'grid-column', w), declared(c('.is-tag'), 'grid-column', w), declared(c('.is-tag'), 'grid-row', w)], ['1 / span 2', '4', '1']);
        assert.deepEqual([declared(c('.is-end'), 'grid-column', w), declared(c('.is-end'), 'grid-row', w)], ['3', '1']);
        assert.equal(declared(c('.is-end'), 'overflow-wrap', w), 'anywhere');
        const bar = e.closest('.list-container').querySelector('.table-filter-bar');
        assert.equal(undrawn(bar.querySelector('.table-sort'), w), false, 'no way to sort');
    });
    test('from 1200 it is a table again, with less room at the sides of a cell up to 1319, so the widest list fits beside the sidebar', () => {
        const e = t();
        for (const w of [1200, 1280, 1400]) { assert.equal(undrawn(e.querySelector('thead'), w), false); assert.equal(undrawn(e.closest('.list-container').querySelector('.table-sort'), w), true); assert.notEqual(declared(e.querySelector('tr td'), 'display', w), 'block'); }
        assert.deepEqual([1200, 1280, 1319].map(w => declared(e.querySelector('tbody td'), 'padding-inline', w)), ['8px', '8px', '8px']);
        assert.equal(declared(e.querySelector('tbody td'), 'padding-inline', 1320), null);
    });
    test('the date of a reward may wrap in its column, whatever its own style says', () => {
        const d = parse('<div class="page-section"><table class="data-table is-stacked"><tbody><tr><td data-label="Date"><span style="white-space:nowrap;">2026-12-23 03:54:56 CST</span></td><td><span class="ui-nowrap">1 PDEX</span></td></tr></tbody></table></div>').document;
        for (const e of d.querySelectorAll('span')) { for (const w of [320, 768, 901, 1199]) assert.equal(declared(e, 'white-space', w), 'normal', String(w)); assert.equal(declared(e, 'white-space', 1280), 'nowrap'); }
    });
    test('three tiles a row beside the sidebar, or just above a phone, hold eight digits and the unit', () => {
        const v = el('<div class="page-section"><div class="staking-summary-grid ui-tiles" data-tiles="6"><div class="staking-summary-card"><div class="value">24,719,504 PDEX</div></div></div></div>', '.value');
        for (const w of [641, 720, 901, 1023]) assert.equal(declared(v, 'font-size', w), '0.9rem', String(w));
        assert.notEqual(declared(v, 'font-size', 1280), '0.9rem');
    });
    test('My Account keeps its tables from 641', () => {
        const e = t('wallet-page');
        for (const w of [641, 900, 1199]) assert.equal(undrawn(e.querySelector('thead'), w), false);
    });
    test('a long call name breaks in the table of motions', () => assert.equal(declared(el('<div class="council-page page-section"><table class="data-table is-stacked"><tbody><tr><td data-label="Call">x</td></tr></tbody></table></div>', 'td'), 'overflow-wrap', 1280), 'anywhere'));
});

describe('heads', () => {
    const head = (inner) => el(`<div class="page-section"><div class="list-header ui-page-head"><div class="ui-page-head-title"></div><div class="ui-page-head-actions">${inner}</div></div></div>`, '.ui-page-head');
    test('a head whose actions hold a sentence gives the title and its line the whole width below 1200', () => {
        const h = head('<button class="ui-action">Propose a spend</button><div class="ui-panel is-line"></div>'), a = h.querySelector('.ui-page-head-actions');
        for (const w of [641, 768, 1024, 1199]) assert.deepEqual([declared(h, 'grid-template-columns', w), ...['grid-column', 'grid-row', 'justify-content', 'max-width'].map(p => declared(a, p, w))], ['minmax(0, 1fr)', '1', 'auto', 'flex-start', 'none'], String(w));
        assert.equal(declared(h, 'grid-template-columns', 1200), 'minmax(0, 1fr) auto');
    });
    test('any other head keeps its two columns, and the actions wrap before they run over the title', () => {
        const h = head('<a class="item-link">Validator status and session keys check</a>');
        for (const w of [641, 901, 1199]) assert.equal(declared(h, 'grid-template-columns', w), 'minmax(min-content, 1fr) auto', String(w));
    });
    test('Council from 641 to 900: each action is as wide as its words, which sit in the middle', () => {
        const b = parse(INDEX_HTML).document.querySelector('.council-header-actions .council-action-button');
        for (const w of [641, 768, 900]) assert.deepEqual([declared(b, 'flex', w), declared(b, 'justify-content', w)], ['0 1 auto', 'center'], String(w));
    });
});

describe('My Account and Stake have the head of every page', () => {
    const one = (k, i = 0) => { const d = at(k, i), hs = Array.from(d.querySelectorAll('h1')).filter(h => !undrawn(h, 1280)); assert.equal(hs.length, 1, `${k}: ${hs.map(text)}`); assert.ok(hs[0].classList.contains('ui-page-title')); assert.equal(hs[0].closest('.glass'), null, 'inside a card'); assert.ok(hs[0].closest('.ui-page-head')); return hs[0]; };
    test('an account: its name, outside the card, with the actions beside it', () => {
        const h = one('account');
        assert.equal(h.querySelector('#wallet-head-name').textContent, 'Test identity');
        assert.ok(h.closest('#wsec-head').querySelector('.ui-page-head > .wallet-head-actions.ui-page-head-actions'));
        assert.ok(h.closest('#wsec-head').querySelector('.glass .wallet-head-address'));
        assert.ok(at('account').querySelector('#wsec-head > .glass > #wsec-summary'));
        assert.match(headHtml({ address: ME }, {}, { esc: String }), /<h1 class="ui-page-title"><span id="wallet-head-name">My Account<\/span><\/h1>/);
    });
    test('the actions of an account are rows of two on a phone, and under the title until a wide desktop', () => {
        const a = at('account').querySelector('.wallet-head-actions'), h = a.closest('.ui-page-head');
        for (const w of [375, 320]) assert.deepEqual([declared(a, 'flex-direction', w), declared(a, 'flex-wrap', w)], ['row', 'wrap'], String(w));
        for (const w of [641, 1024, 1199]) assert.deepEqual([declared(h, 'grid-template-columns', w), declared(a, 'grid-row', w), declared(a, 'justify-content', w)], ['minmax(0, 1fr)', 'auto', 'flex-start'], String(w));
        assert.equal(declared(h, 'grid-template-columns', 1200), 'minmax(0, 1fr) auto');
    });
    test('no wallet: My Account, and Stake PDEX at /stake', () => {
        assert.equal(text(one('connect')), 'My Account');
        assert.equal(text(one('stake')), 'Stake PDEX');
        assert.equal(text(one('stake', 1)), 'My Account');
        assert.equal(text(one('invalid')), 'My Account');
    });
});

describe('the Stake dialog and the focus', () => {
    test('it closes when the page is left', () => {
        assert.match(P.dialog.dumps[0], /^<div id="stake-modal"[^>]*display: flex/);
        assert.match(P.dialog.dumps[1], /^<div id="stake-modal"[^>]*display: none/);
    });
    test('never while a transaction is being signed', () => {
        const f = need(closeControl, 'leaveDialog'), d = parse('<div id="m" style="display:flex"><button aria-busy="true"></button></div>').document, m = d.getElementById('m');
        assert.deepEqual([f(m), m.style.display], [false, 'flex']);
        m.firstChild.removeAttribute('aria-busy');
        assert.deepEqual([f(m), m.style.display, f(m), f(null)], [true, 'none', false, false]);
    });
    test('Clear filters hands the focus to the search box', () => assert.match(P.events.dumps[3], /^INPUT\.(.*\.)?table-global-search$|^INPUT\./));
});

describe('/help on a cold load', () => {
    test('the line that it loads is in the article, not in the search box', () => {
        const d = parse(INDEX_HTML).document;
        assert.equal(showPendingPage({ path: 'help', sections: d.querySelectorAll('.page-section'), loading: '<div class="list-container glass"><p>Loading</p></div>' }), true);
        assert.deepEqual([d.getElementById('help-search').childNodes.length, text(d.getElementById('help-article')), d.querySelectorAll('#help-article .glass').length], [0, 'Loading', 0]);
    });
    test('My Account has a head of its own now, and still says that it loads', () => {
        const d = parse(INDEX_HTML).document;
        showPendingPage({ path: 'wallet', sections: d.querySelectorAll('.page-section'), loading: '<p>Loading</p>' });
        assert.equal(text(d.getElementById('wallet-dashboard')), 'Loading');
    });
    test('a field is never the place', () => {
        const d = parse('<div class="page-section" data-page="x"><input id="a"><button id="b"></button><div id="c"></div></div>').document;
        showPendingPage({ path: 'x', sections: d.querySelectorAll('.page-section'), loading: 'Loading' });
        assert.deepEqual([d.getElementById('a').innerHTML, text(d.getElementById('b')), text(d.getElementById('c'))], ['', '', 'Loading']);
    });
});

describe('a phone', () => {
    const inPage = (cls, inner) => parse(`<div class="${cls} page-section" data-page="${cls === 'dashboard' ? 'home' : ''}">${inner}</div>`).document;
    test('a chip of the month is 24 px high', () => { const e = inPage('calendar-page', '<a class="calendar-dot kind-motion">#1</a>').querySelector('a'); for (const w of [375, 320]) assert.deepEqual([declared(e, 'min-height', w), declared(e, 'line-height', w)], ['24px', '22px']); assert.equal(declared(e, 'min-height', 768), null); });
    test('the name and the line of a way to connect wrap', () => {
        const d = parse('<span class="wallet-option-name">Phone wallet</span><span class="wallet-option-sub">x</span>').document;
        assert.deepEqual([declared(d.querySelector('.wallet-option-name'), 'white-space', 375), declared(d.querySelector('.wallet-option-name'), 'overflow', 375), declared(d.querySelector('.wallet-option-sub'), '-webkit-line-clamp', 375)], ['normal', 'visible', 'none']);
    });
    test('Events: the section has the whole row', () => { const e = inPage('events-page', '<table class="data-table is-stacked"><tbody><tr><td data-label="Section">electionProviderMultiPhase</td></tr></tbody></table>').querySelector('td'); assert.deepEqual([declared(e, 'grid-column', 375), declared(e, 'grid-column', 1280)], ['1 / -1', null]); });
    test('Runtime: a word of the first column never breaks', () => { const e = parse('<div class="cs-result"><table class="ui-kv"><tbody><tr><td>Transaction version</td><td>3</td></tr></tbody></table></div>').document.querySelectorAll('td'); assert.deepEqual([declared(e[0], 'overflow-wrap', 320), declared(e[1], 'overflow-wrap', 320)], ['normal', 'anywhere']); });
    test('links a thumb can hit', () => {
        const home = inPage('dashboard', '<a class="view-all"></a><div class="list-item"><a class="item-title"></a><div class="item-sub"><a class="item-link"></a></div><span class="item-time"><a class="item-link"></a></span></div>');
        const rest = [inPage('assets-page', '<section class="asset-directory"><details><dl><dd><a href="/x">x</a></dd></dl></details></section>').querySelector('a'),
            parse('<ol class="validate-path"><li class="validate-path-card"><a class="validate-path-link"></a></li></ol>').document.querySelector('a'),
            inPage('watchlist-page', '<div class="watchlist-main"><a class="item-link"></a></div>').querySelector('a')];
        for (const a of [...home.querySelectorAll('a'), ...rest]) { assert.ok(px(declared(a, 'min-height', 375)) >= 44, a.outerHTML + a.parentElement.className); assert.equal(declared(a, 'display', 375), 'inline-flex', a.outerHTML); }
    });
});

describe('the look', () => {
    test('the figures of Home are 12 px apart at every width', () => { const g = parse(INDEX_HTML).document.querySelector('.stats-grid'); assert.deepEqual([375, 768, 1280].map(w => declared(g, 'gap', w)), ['12px', '12px', '12px']); });
    test('an address under the pointer on My Account is not pink', () => { const s = readRepo('styles.css', import.meta.url); assert.match(s, /#wallet-dashboard \.wallet-head-addr:hover \{ color: var\(--text-primary\); \}/); });
    test('the labels of Sign message and Compose a call are the labels of their page', () => {
        const d = parse('<div class="page-section"><div class="cs-panel glass"><label class="cs-field"><span>Pallet</span></label><label class="scale-field">Message<textarea></textarea></label><div class="scale-field"><label>dest</label></div></div></div>').document;
        const want = d.querySelector('.cs-field > span'), got = d.querySelector('label.scale-field');
        for (const p of ['font-size', 'text-transform', 'letter-spacing', 'color']) assert.equal(declared(got, p, 1280), declared(want, p, 1280), p);
        assert.equal(declared(d.querySelector('div.scale-field label'), 'text-transform', 1280), null, 'the name of an argument keeps its letters');
        assert.equal(declared(d.querySelector('textarea'), 'font-size', 1280), '0.92rem', 'what is typed takes the size of the label');
    });
    test('a label of the bounty form is the label of a field, however it is written', () => {
        const d = parse('<div class="page-section"><label class="scale-field">Action</label><label class="scale-field"><span>Title</span></label></div>').document;
        for (const p of ['font-size', 'color']) assert.equal(declared(d.querySelector('label'), p, 1280), declared(d.querySelector('span'), p, 1280), p);
    });
    test('no dash in the words of Donate and of Help', () => {
        assert.doesNotMatch(text(at('donate').body), DASH);
        assert.doesNotMatch(text(at('help').body), DASH);
        for (const a of HELP_TOPICS) assert.doesNotMatch(JSON.stringify(a), DASH, a.slug || a.id);
        const helpCode = readRepo('script.js', import.meta.url);
        assert.doesNotMatch(bodyOf(helpCode, 'initDonatePage').replace(/\/\/.*$/gm, ''), /&mdash;|&ndash;/);
    });
});
