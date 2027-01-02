// lib/account-page-view.js: the account page as markup, from the real model (lib/account-page-model.js) over answers worked out
// by the server's own functions, with the real Balance breakdown (lib/balance-locks-view.js) under the tiles.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Window } from 'happy-dom';
import { describeAccountLocks, balanceBreakdown } from '../lib/balance-locks.js';
import { mountBalanceLocks, renderBalanceLocks } from '../lib/balance-locks-view.js';
import { renderNominationStatus } from '../lib/nomination-status-view.js';
import { transferColumns } from '../lib/account-transfers.js';
import { accountModel } from '../lib/account-page-model.js';
import { bodyRowsHtml } from '../lib/table-parts.js';
import { chipHtml } from '../lib/ui-parts.js';
import { escapeHtml } from '../lib/html-escape.js';
import { applyAddressLabel } from '../lib/server-refresh.js';
import { readRepo } from './helpers/source.js';

const view = await import('../lib/account-page-view.js').then((m) => ({ ...m }), () => ({}));   // new here
const transfers = await import('../lib/account-transfers.js');

const PDEX = 10n ** 12n, ED = PDEX;
const ME = 'esnQNTcBRUgSGhdGCqbF2Ym2vSvyCgJ4QJbhpG3wDcoTUmyr8', OTHER = 'esoEt6uZ9vs23yW8aqTACLf1tViGpSLZKnhPXt5Nq7vQwHGew';
const REAL = [279758461234567n, 17357052891234567n, 15000n * PDEX];
const json = (x) => JSON.parse(JSON.stringify(x));
const raw = (free, reserved = 0n, frozen = 0n) => ({ free: String(free), reserved: String(reserved), frozen: String(frozen), ed: String(ED) });
const balanceOf = (...a) => { const b = balanceBreakdown(raw(...a)); return Object.fromEntries(['total', 'free', 'reserved', 'locked', 'transferable'].map(k => [k, String(b[k])])); };
const locksOf = (...a) => json({ address: ME, ...describeAccountLocks(raw(...a)), freshness: { v: 1, chainHead: 41 } });
const index = (over = {}) => ({ truncated: false, rowLimit: 200, backfillComplete: true, next: {}, totals: { transactions: 3, events: 1234 }, ...over });
const answer = (over = {}) => ({ account: ME, display: 'Unknown', nameSource: 'none', rank: '221', balance: balanceOf(...REAL), isValidator: false, isNominator: false, transactions: [], events: [], index: index(), ...over });
const text = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : null);
const boxOf = (html) => { const d = new Window({ settings: { disableJavaScriptEvaluation: true } }).document; d.body.innerHTML = '<div id="box"></div>'; const b = d.getElementById('box'); b.innerHTML = html; return b; };
const STAR = '<button type="button" class="watchlist-star"></button>';
const draw = (over = {}, opts = {}, depth = 0) => boxOf(view.accountPageHtml(accountModel(answer(over), opts), { star: STAR, depth }));
const page = (over = {}, opts = {}) => { const a = answer(over), box = boxOf(view.accountPageHtml(accountModel(a, opts), { star: STAR, depth: 0 })); return { box, follow: view.followBalance(box, a) }; };
const tiles = (b) => Array.from(b.querySelectorAll('[data-acct-tile]')).map(t => [text(t.querySelector('.label')), text(t.querySelector('.value')), text(t.querySelector('.acct-tile-note'))]);
const figures = (b) => tiles(b).map(t => t[1]);
const press = (b, sel) => b.querySelector(sel).click();
const EXACT = '[data-acct-exact]';

describe('the link back, in every state', () => {
    const states = {
        loading: (depth) => view.accountLoadingHtml({ address: ME, depth }),
        found: (depth) => view.accountPageHtml(accountModel(answer()), { star: STAR, depth }),
        empty: (depth) => view.accountPageHtml(accountModel(answer({ balance: balanceOf(0n) })), { star: STAR, depth }),
        'not valid': (depth) => view.accountInvalidHtml({ asked: ME.slice(1), depth }),
        'read failed': (depth) => view.accountFailedHtml({ address: ME, depth, unread: true }),
        'node connecting, too many requests': (depth) => view.accountFailedHtml({ address: ME, depth, unread: false })
    };
    for (const [name, html] of Object.entries(states)) test(`${name}: first on the page, above the one title, no X, no inline style`, () => {
        for (const [depth, word] of [[2, 'Back'], [0, 'Top holders']]) {
            const b = boxOf(html(depth)), links = b.querySelectorAll('.ui-page-back');
            assert.equal(links.length, 1);
            assert.equal(b.firstElementChild, links[0]);
            assert.equal(text(links[0]), word);
            assert.deepEqual([links[0].getAttribute('href'), links[0].getAttribute('data-close-detail')], ['/holders', 'holders']);
            assert.equal(b.querySelectorAll('h1').length, 1);
            assert.equal(b.querySelector('.close-control'), null);
            assert.equal(b.querySelectorAll('[style]').length, 0);
            assert.ok(b.querySelector('[data-acct-said][role="status"]'));
        }
    });
    test('the page as it is served has it too, before any script has run', () => {
        const served = /id="account-details-container">([\s\S]*?)\n {12}<\/div>/.exec(readRepo('index.html', import.meta.url))[1].replace(/<\/div>\s*$/, '').trim();
        assert.equal(served, view.accountLoadingHtml({ depth: 0 }));
    });
});

describe('the head', () => {
    test('"Account" is the title; the name stands below it with where it comes from; the whole address with Copy and the star', () => {
        const b = draw({ display: 'Nordlicht Staking', nameSource: 'chain' });
        assert.equal(text(b.querySelector('h1')), 'Account');
        assert.equal(text(b.querySelector('.ui-page-head bdi')), 'Nordlicht Staking');
        assert.match(text(b.querySelector('.ui-page-head')), /Name chosen by the owner\. Not checked\./);
        const line = b.querySelector('.ui-page-head [data-copy]');
        assert.equal(line.getAttribute('data-copy'), ME);
        assert.equal(text(line.querySelector('.address-cell')), ME);
        assert.equal(line.querySelector('.js-copy-address').getAttribute('aria-label'), 'Copy address');
        assert.ok(b.querySelector('.ui-page-head .watchlist-star'));
    });
    test('no name: "No name set"; a name that could not be read is not the same', () => {
        assert.match(text(draw().querySelector('.ui-page-head')), /No name set/);
        assert.match(text(draw({ nameSource: undefined }).querySelector('.ui-page-head')), /Name not known/);
        assert.doesNotMatch(text(draw().querySelector('.ui-page-head')), /Unknown/);
    });
    test('a name with markup, and one that turns the reading direction, is plain text in a bdi of its own', () => {
        const b = draw({ display: '<img src=x onerror=alert(1)>\u202Eevil "&\'', nameSource: 'chain' });
        assert.equal(b.querySelectorAll('img').length, 0);
        assert.match(text(b.querySelector('bdi')), /^<img src=x onerror=alert\(1\)>evil/);
        assert.doesNotMatch(b.innerHTML, /\u202E/);
    });
    test('chips and links only for what is proven; they follow a later answer', () => {
        const b = draw({ isNominator: undefined }), chips = () => Array.from(b.querySelectorAll('.ui-page-head .ui-chip'), text), links = () => Array.from(b.querySelectorAll('[data-acct-links] a'), (a) => [text(a), a.getAttribute('href')]);
        assert.deepEqual([chips(), links()], [[], []]);
        view.drawAccountRoles(b, accountModel(answer({ isNominator: undefined }), { staking: { nominating: true, address: ME } }));
        assert.deepEqual(chips(), ['Nominator']);
        view.drawAccountRoles(b, accountModel(answer({ isValidator: true }), { viewer: ME }));
        assert.deepEqual(chips(), ['Validator', 'Your account']);
        assert.deepEqual(links(), [['Validator page', `/validator/${ME}`], ['Open My Account', '/wallet']]);
    });
    test('a label of the account has a place of its own below the name, which says that it is not checked', () => {
        const b = draw(), place = b.querySelector('.ui-page-head .address-with-label');
        applyAddressLabel(b.ownerDocument, ME, { label: '<b>Exchange</b>', isSelf: false });
        assert.equal(text(place), '<b>Exchange</b> Label, not checked. See Labels below.');
        assert.ok(b.querySelector('h1').compareDocumentPosition(place) & 4 && !b.querySelector('h1').contains(place));
        assert.match(readRepo('styles.css', import.meta.url), /\.acct-label:not\(:has\(\.addr-label\)\) \{ display: none; \}/);
    });
    test('the link was put right: a blue line says so', () => {
        const b = draw({}, { asked: '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty' });
        assert.match(text(b.querySelector('.ui-panel.is-info')), /^The link used the format of another network\. On Polkadex this account is written es/);
    });
});

describe('the order of the page', () => {
    test('balance, where the rest is, nominations, activity, more, labels: one h1, then h2 only', () => {
        const b = draw(), ids = ['acct-bal', 'account-locks-slot', 'account-nominations-slot', 'acct-act', 'acct-more', 'account-label-editor'].map(i => b.querySelector('#' + i));
        for (const [i, el] of ids.entries()) { assert.ok(el, String(i)); if (i) assert.ok(ids[i - 1].compareDocumentPosition(el) & 4, `${el.id} is out of order`); }
        assert.deepEqual(Array.from(b.querySelectorAll('h1, h2, h3, h4'), (h) => `${h.tagName} ${text(h)}`), ['H1 Account', 'H2 Balance', 'H2 Activity', 'H2 More about this account']);
        assert.ok(b.querySelector('#acct-bal').closest('.list-container').contains(b.querySelector('#account-locks-slot')), 'the breakdown is in the card of the balance');
    });
    test('free balance and rank: a list with row headers', () => {
        const rows = (b) => Array.from(b.querySelectorAll('table.tx-kv tr'), (r) => [text(r.querySelector('th[scope="row"]')), text(r.querySelector('td'))]);
        assert.deepEqual(rows(draw()), [['Free balance', '279.7584 PDEX Total minus reserved or held. Transferable is the part of it that can be sent now.'], ['Rank by balance', '221 Among the 500 largest accounts, by total balance.']]);
        assert.deepEqual(rows(draw({ rank: null }))[1], ['Rank by balance', 'Not in the list Not among the 500 largest accounts.']);
    });
});

describe('the balance tiles', () => {
    test('Total first, each with its sentence on the page, one colour each on the small icon only, white figures', () => {
        const { box } = page();
        assert.deepEqual(tiles(box), [['Total', '17,636.8113 PDEX', 'Everything this account holds.'], ['Transferable', '278.7584 PDEX', 'Can be sent now without closing the account.'],
            ['Locked', '15,000 PDEX', 'Cannot be sent until its lock ends, for example a vote or vesting.'], ['Reserved or held', '17,357.0528 PDEX', 'Set aside for staking and deposits. Comes back when what it pays for ends.']]);
        const grid = box.querySelector('.ui-tiles');
        assert.equal(grid.getAttribute('data-tiles'), '4');
        assert.deepEqual(Array.from(grid.querySelectorAll('.label > .ui-tile.is-sm'), (i) => [i.className.match(/is-(violet|green|amber|blue)/)[1], i.getAttribute('aria-hidden'), i.querySelector('.bx').className]),
            [['violet', 'true', 'bx bx-wallet'], ['green', 'true', 'bx bx-transfer'], ['amber', 'true', 'bx bx-lock-alt'], ['blue', 'true', 'bx bx-archive-in']]);
        for (const v of grid.querySelectorAll('.value')) assert.equal(v.className, 'value', 'a figure has a colour');
        assert.equal(grid.querySelector('.value').getAttribute('title'), '17,636.811352469134 PDEX');
        assert.match(text(box), /these figures do not add up to the total\./);
    });
    test('a figure may break after a comma only, and is never cut', () => {
        const v = page({ balance: balanceOf(1234567890123400000000n) }).box.querySelector('.value');
        assert.match(v.innerHTML, /^1,<wbr>234,<wbr>567,<wbr>890\.1234 <span class="unit">PDEX<\/span>$/);
        const css = readRepo('styles.css', import.meta.url);
        assert.match(css, /\.acct-tiles \.value \{[^}]*white-space: normal;[^}]*overflow: visible;/);
        assert.match(css, /@media \(min-width: 641px\) \{[^}]*\.acct-tiles\.is-exact \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
        assert.match(css, /\.acct-tile-note \{[^}]*font-size: 0\.82rem/);
    });
    test('"Show exact figures": all decimals in the tiles and the Free row, the focus stays, said once; back again', () => {
        const { box } = page(), btn = box.querySelector(EXACT), free = () => text(box.querySelector('[data-acct-free]'));
        assert.deepEqual([text(btn), btn.getAttribute('aria-pressed'), free()], ['Show exact figures', 'false', '279.7584 PDEX']);
        btn.focus(); btn.click();
        assert.deepEqual(figures(box), ['17,636.811352469134 PDEX', '278.758461234567 PDEX', '15,000 PDEX', '17,357.052891234567 PDEX']);
        assert.deepEqual([text(btn), btn.getAttribute('aria-pressed'), free()], ['Show short figures', 'true', '279.758461234567 PDEX']);
        assert.equal(box.ownerDocument.activeElement, btn);
        assert.ok(box.querySelector('.ui-tiles').classList.contains('is-exact'));
        assert.equal(text(box.querySelector('[data-acct-said]')), 'Exact figures shown');
        btn.click();
        assert.deepEqual([figures(box)[0], text(btn), btn.getAttribute('aria-pressed'), text(box.querySelector('[data-acct-said]'))], ['17,636.8113 PDEX', 'Show exact figures', 'false', 'Short figures shown']);
        assert.equal(box.querySelector('.ui-tiles').classList.contains('is-exact'), false);
    });
    test('a later model: the same tiles, new figures; the exact choice stays; null gives the page\'s own answer back', () => {
        const { box, follow } = page(), cells = () => Array.from(box.querySelectorAll('.ui-tiles .value')), before = cells();
        press(box, EXACT);
        follow(locksOf(100n * PDEX + 1n, 5n * PDEX, 7n * PDEX));
        assert.deepEqual(figures(box).map(f => f.replace(' PDEX', '')), ['105.000000000001', '98.000000000001', '7', '5']);
        assert.deepEqual(cells(), before, 'a tile was replaced');
        assert.equal(text(box.querySelector('[data-acct-free]')), '100.000000000001 PDEX');
        follow(null);
        assert.equal(figures(box)[0], '17,636.811352469134 PDEX');
        follow(locksOf(100n * PDEX, 0n, 7n * PDEX));
        assert.doesNotMatch(text(box.querySelector('[data-acct-balance]')), /do not add up/);
    });
    test('it writes only into the page it was made for', () => {
        const { box, follow } = page(), old = box.querySelector('.ui-tiles');
        box.innerHTML = view.accountPageHtml(accountModel(answer({ balance: balanceOf(3n * PDEX) })), { star: '', depth: 0 });
        follow(locksOf(9n * PDEX));
        assert.equal(text(old.querySelector('.value')), '9 PDEX');
        assert.equal(figures(box)[0], '3 PDEX');
    });
    test('empty: Total only, and what the explorer knows; the other parts are hidden and come with the first PDEX', () => {
        const { box, follow } = page({ balance: balanceOf(0n), index: index({ totals: { transactions: 0, events: 0 } }) });
        assert.deepEqual(figures(box), ['0 PDEX']);
        assert.match(text(box.querySelector('[data-acct-balance] .ui-panel.is-info')), /^This address is valid\. It holds no PDEX now, and the explorer has no transfers or events for it\.$/);
        const hidden = () => [box.querySelector('#account-locks-slot').hidden, box.querySelector('#acct-more').closest('section').hidden, box.querySelector(EXACT).hidden];
        assert.deepEqual(hidden(), [true, true, true]);
        follow(locksOf(2n * PDEX));
        assert.deepEqual([figures(box).length, hidden()], [4, [false, false, false]]);
    });
    test('not read: "Not known", never 0, and the way on', () => {
        const { box, follow } = page({ balance: undefined });
        assert.deepEqual(figures(box), ['Not known', 'Not known', 'Not known', 'Not known']);
        assert.equal(box.querySelector(EXACT).hidden, true);
        assert.match(text(box.querySelector('[data-acct-balance] .ui-panel.is-warn')), /could not be read/);
        follow(locksOf(2n * PDEX));
        assert.deepEqual([figures(box)[0], box.querySelector(EXACT).hidden, box.querySelector('[data-acct-balance] .ui-panel.is-warn')], ['2 PDEX', false, null]);
    });
});

describe('the other states', () => {
    test('loading: the address of the link with Copy, and nothing that looks like a result', () => {
        const b = boxOf(view.accountLoadingHtml({ address: ME, depth: 0 }));
        assert.equal(text(b.querySelector('[data-copy] .address-cell')), ME);
        assert.equal(text(b.querySelector('.ui-state[role="status"]')), 'Loading account…');
        assert.equal(b.querySelectorAll('.ui-chip, .ui-tiles').length, 0);
    });
    test('not valid: what was typed as text, what to check, that nothing was looked up, Search again', () => {
        const b = boxOf(view.accountInvalidHtml({ asked: '<b>x</b>', depth: 0 }));
        assert.equal(text(b.querySelector('h1')), 'Address not valid');
        assert.equal(text(b.querySelector('.ui-panel.is-warn .ui-panel-title')), 'This is not a Polkadex address');
        assert.equal(b.querySelector('b'), null);
        assert.match(text(b.querySelector('.ui-panel')), /<b>x<\/b> ?It may be missing a character or have a typing mistake\. Compare it with where you got it, or paste it again\. ?No account was looked up\./);
        assert.equal(text(b.querySelector('button[data-acct-search]')), 'Search again');
        assert.doesNotMatch(text(b), /Ethereum/);
        assert.match(text(boxOf(view.accountInvalidHtml({ asked: '0x' + 'aB'.repeat(20), depth: 0 }))), /It looks like an Ethereum address\. The explorer shows Polkadex accounts only\./);
    });
    test('read failed: it says nothing about the account, and offers to try again', () => {
        const b = boxOf(view.accountFailedHtml({ address: ME, depth: 0, unread: true }));
        assert.equal(text(b.querySelector('.ui-panel-title')), 'Couldn\'t read this account');
        assert.match(text(b), /The balance could not be read from the chain\. This says nothing about the account itself\. Its PDEX is not affected\./);
        assert.equal(text(b.querySelector('#account-retry')), 'Try again');
    });
});

describe('the breakdown inside the card (figures: false)', () => {
    const actions = (who) => ({ connected: () => who, isSame: (x, y) => x === y, api: () => null, submit: async () => {} });
    const mounted = async (opts) => {
        const d = new Window({ settings: { disableJavaScriptEvaluation: true } }).document; d.body.innerHTML = '<div id="behind"></div><div id="slot"></div>';
        const slot = d.getElementById('slot'), behind = d.getElementById('behind');
        await mountBalanceLocks(slot, ME, { page: 'account', figures: false, behind, fetchJson: async () => locksOf(...REAL), ...opts });
        return { d, slot, behind };
    };
    test('heading "Where the rest is", no tiles of its own, not a card in a card; the existential deposit note after the rows', async () => {
        const { slot } = await mounted(), s = slot.querySelector('section.balance-locks');
        assert.match(text(s.querySelector('h2')), /^Where the rest is/);
        assert.equal(s.querySelectorAll('.staking-summary-grid, .staking-summary-card').length, 0);
        assert.equal(s.classList.contains('list-container'), false);
        assert.ok(s.querySelectorAll('li.lock-row').length > 0);
        assert.ok(s.querySelector('.lock-groups').compareDocumentPosition(s.querySelector('[data-lock-note="W2"]')) & 4);
    });
    test('"Nothing here needs you right now." stands on the own account only', async () => {
        assert.doesNotMatch(text((await mounted()).slot), /needs you/);
        assert.match(text((await mounted({ actions: actions(ME) })).slot), /Nothing here needs you right now\./);
        assert.doesNotMatch(text((await mounted({ actions: actions(OTHER) })).slot), /needs you/);
    });
    test('failed: "The PDEX", or "Your PDEX" on the own account', async () => {
        const fetchJson = async () => { throw new Error('no answer'); };
        assert.match(text((await mounted({ fetchJson })).slot), /^Where the rest is ?The balance breakdown could not be loaded\. The PDEX is not affected\. ?Try again$/);
        assert.match(text((await mounted({ fetchJson, actions: actions(ME) })).slot), /Your PDEX is not affected\./);
    });
    test('old figures: the amber line stands at the place of the page, above the tiles, and its button reads again', async () => {
        let ok = true;
        const opts = { fetchJson: async () => { if (!ok) throw new Error('no answer'); return locksOf(...REAL); } };
        const { d, slot, behind } = await mounted(opts);
        ok = false;
        await mountBalanceLocks(slot, ME, { page: 'account', figures: false, behind, ...opts });
        assert.match(text(behind), /^This section could not be refreshed\. It may be behind the chain\. ?Reload this section$/);
        assert.equal(slot.querySelector('.lock-behind'), null);
        ok = true;
        behind.querySelector('button').focus();
        behind.querySelector('button').click();
        await new Promise(r => setTimeout(r, 20));
        assert.equal(text(behind), '');
        assert.equal(d.activeElement, slot.querySelector('#balance-locks-h'), 'the focus is lost with the button');
    });
    test('My Account: the option changes nothing there, the notes stand before the rows, and its three figures keep their order', () => {
        for (const o of [{}, { canSign: true, connected: ME }, { connected: OTHER }]) {
            const html = renderBalanceLocks(locksOf(...REAL), { helpIcon: () => '', page: 'wallet', now: 0, ...o });
            assert.equal(renderBalanceLocks(locksOf(...REAL), { helpIcon: () => '', page: 'wallet', now: 0, figures: true, ...o }), html);
            assert.match(html, /^<section class="list-container glass balance-locks" aria-labelledby="balance-locks-h"><div class="list-header"><h2 id="balance-locks-h" tabindex="-1">Balance breakdown <\/h2><\/div><div class="staking-summary-grid ui-tiles acct-tiles" data-tiles="3"><div class="staking-summary-card"/);
            assert.ok(html.indexOf('data-lock-note="W2"') < html.indexOf('class="lock-groups"'));
            assert.match(html, /Nothing here needs you right now\./);
            assert.deepEqual(Array.from(html.matchAll(/data-lock-figure="(\w+)"/g), (m) => m[1]), ['transferable', 'locked', 'reserved']);
        }
    });
    // Everything but the tiles and the line under them, as the panel drew it before the tiles of both pages became one.
    test('My Account: under the tiles it is byte for byte what it was', async () => {
        const at = (who) => ({ helpIcon: (slug, tip) => `<i data-help="${slug}">${tip}</i>`, page: 'wallet', now: 1e12, unstake: true, isSame: (x, y) => x === y, ...(who ? { connected: who, canSign: who === ME } : {}) });
        const rest = (html) => html.replace(/<div class="staking-summary-grid[\s\S]*?(?=<p class="ui-panel|<p class="lock-summary|<div class="lock-actions-msg)/, '').replace(/<p class="ui-panel is-info is-line lock-note" data-lock-note="W5">.*?<\/p>/, '');
        const seen = [];
        for (const a of [REAL, [0n, 0n, 0n], [5n * PDEX, 0n, 0n], [5n * PDEX, 3n * PDEX, 9n * PDEX]]) for (const who of [null, ME, OTHER]) seen.push(renderBalanceLocks(locksOf(...a), at(who)));
        for (const fetchJson of [async () => locksOf(...REAL), async () => { throw new Error('no answer'); }]) {
            const d = new Window({ settings: { disableJavaScriptEvaluation: true } }).document; d.body.innerHTML = '<div id="slot"></div>';
            const slot = d.getElementById('slot'), done = mountBalanceLocks(slot, ME, { page: 'wallet', fetchJson, actions: actions(ME), now: () => 1e12 });
            seen.push(slot.innerHTML); await done; seen.push(slot.innerHTML);
        }
        assert.equal(createHash('sha256').update(seen.map(rest).join('\n')).digest('hex'), 'b307494382dfc88cceca923e08698396a55a63872a56d93d1017466a3018cd2f');
    });
});

describe('the balance tiles of My Account', () => {
    const wallet = (...a) => boxOf(renderBalanceLocks(locksOf(...a), { helpIcon: (slug) => `<a class="help-icon" href="/help/${slug}"></a>`, page: 'wallet', now: 0 }));
    const cells = (b) => Array.from(b.querySelectorAll('.staking-summary-card')), IDS = ['transferable', 'locked', 'reserved'];
    test('each is the tile of the account page: the same icon, colour, name, sentence and figure', () => {
        const here = cells(wallet(...REAL)), there = IDS.map(id => page().box.querySelector(`[data-acct-tile="${id}"]`));
        assert.equal(here.length, 3);
        here.forEach((c, i) => {
            for (const part of ['.label', '.acct-tile-note']) assert.equal(c.querySelector(part).outerHTML, there[i].querySelector(part).outerHTML, IDS[i]);
            assert.equal(c.querySelector('.value').innerHTML, there[i].querySelector('.value').innerHTML, IDS[i]);
            assert.equal(c.querySelector('.value').getAttribute('title'), there[i].querySelector('.value').getAttribute('title'), IDS[i]);
        });
        assert.deepEqual(here.map(c => c.querySelector('.ui-tile').className), ['ui-tile is-sm is-green', 'ui-tile is-sm is-amber', 'ui-tile is-sm is-blue']);
        assert.equal(text(here[2].querySelector('.label')), 'Reserved or held');
        assert.equal(text(here[2].querySelector('.acct-tile-note')), 'Set aside for staking and deposits. Comes back when what it pays for ends.');
    });
    test('the sentence is on the page, so no tile has a question mark; the heading keeps its own', () => {
        const b = wallet(...REAL);
        assert.equal(b.querySelectorAll('.staking-summary-card .help-icon').length, 0);
        assert.equal(b.querySelectorAll('h2 .help-icon').length, 1);
    });
    test('an amount above 0 is never shown as 0, and a big one can wrap at a comma', () => {
        assert.equal(text(cells(wallet(5n * PDEX, 99n))[2].querySelector('.value')), 'less than 0.0001 PDEX');
        assert.equal(text(cells(wallet(5n * PDEX, 0n))[2].querySelector('.value')), '0 PDEX');
        assert.match(cells(wallet(1234567890n * PDEX))[0].querySelector('.value').innerHTML, /^1,<wbr>234,<wbr>567,<wbr>889 <span class="unit">PDEX<\/span>$/);
    });
    test('a figure that was not read is "Not known", never 0', () => {
        const m = locksOf(...REAL); delete m.balance.locked;
        assert.equal(text(cells(boxOf(renderBalanceLocks(m, { page: 'wallet' })))[1].querySelector('.value')), 'Not known');
    });
    test('locked and reserved can cover the same PDEX: said only when both are above 0', () => {
        const line = (...a) => text(wallet(...a).querySelector('[data-lock-note="W5"]'));
        assert.equal(line(...REAL), 'Locked and reserved can cover the same PDEX, so these figures do not add up to the total.');
        assert.equal(line(5n * PDEX, 3n * PDEX, 0n), null);
        assert.equal(line(5n * PDEX, 0n, 3n * PDEX), null);
        const ids = Array.from(wallet(5n * PDEX, 3n * PDEX, 90n * PDEX).querySelectorAll('.lock-note'), (n) => n.getAttribute('data-lock-note'));
        assert.deepEqual(ids.slice(0, 2), ['W1', 'W5'], 'the warning about the fee stands first');
    });
    test('a later read writes the figure, its exact value and its unit into the same tile', async () => {
        const d = new Window({ settings: { disableJavaScriptEvaluation: true } }).document; d.body.innerHTML = '<div id="slot"></div>';
        const slot = d.getElementById('slot'); let now = REAL;
        const opts = { page: 'wallet', fetchJson: async () => locksOf(...now) };
        await mountBalanceLocks(slot, ME, opts);
        const before = cells(slot), washed = () => cells(slot).map(c => c.querySelector('.value').classList.contains('is-value-changed'));
        await mountBalanceLocks(slot, ME, opts);
        assert.deepEqual(washed(), [false, false, false], 'the same figures again: nothing is marked as changed');
        now = [1279758461234567n, 17357052891234567n, 15000n * PDEX];
        await mountBalanceLocks(slot, ME, opts);
        assert.deepEqual(cells(slot), before, 'the same tiles');
        assert.deepEqual(washed(), [true, false, false], 'only the figure that changed');
        const v = before[0].querySelector('.value');
        assert.equal(v.innerHTML, '1,<wbr>278.7584 <span class="unit">PDEX</span>');
        assert.equal(v.getAttribute('title'), '1,278.758461234567 PDEX');
    });
});

describe('the validators it nominates', () => {
    const model = { nominating: true, targets: [{ address: OTHER, name: 'Alpha', label: 'Active' }], banners: [] };
    test('the heading is the caller\'s; My Account gives none and keeps "Your validators"', () => {
        const head = (o) => text(boxOf(renderNominationStatus(model, o)).querySelector('h2'));
        assert.equal(head({ title: 'Validators this account nominates' }), 'Validators this account nominates');
        assert.equal(head({}), 'Your validators');
        assert.ok(renderNominationStatus(model, {}).includes('<div class="nom-head"><h2>Your validators </h2></div>'));
    });
});

describe('activity', () => {
    const DEPS = { same: (a, b) => a === b, short: (a) => a.slice(0, 6), link: (a) => `<a href="/account/${a}" class="item-link" title="${a}">${a.slice(0, 6)}</a>`, timeAgo: () => '2 h ago', statusBadge: (s) => chipHtml('is-positive', 'bx-check', s, escapeHtml) };
    const row = (over = {}) => ({ block: 7, extrinsicIndex: 2, txHash: '0xabc', from: OTHER, to: ME, amount: '1,250 PDEX', timestamp: Date.UTC(2026, 0, 2, 3, 4, 5), status: 'success', ...over });
    const cells = (r) => Array.from(boxOf(`<table><tbody>${bodyRowsHtml({ columns: transferColumns(ME, DEPS), rows: [r] })}</tbody></table>`).querySelectorAll('td'), (td) => [td.className, td.getAttribute('data-label'), text(td)]);
    test('tabs name their panels; only the chosen one is in the Tab order and shown', () => {
        const b = draw(), tab = (k) => b.querySelector(`[data-account-tab="${k}"]`), panel = (k) => b.querySelector(`#${tab(k).getAttribute('aria-controls')}`);
        assert.deepEqual([text(tab('transactions')), text(tab('events'))], ['Transfers (3)', 'Events (1,234)']);
        const state = () => ['transactions', 'events'].map(k => [tab(k).getAttribute('aria-selected'), tab(k).tabIndex, panel(k).hidden, tab(k).classList.contains('active')]);
        assert.deepEqual(state(), [['true', 0, false, true], ['false', -1, true, false]]);
        for (const k of ['transactions', 'events']) { assert.equal(panel(k).getAttribute('role'), 'tabpanel'); assert.equal(panel(k).getAttribute('aria-labelledby'), tab(k).id); }
        view.showAccountTab(b, 'events');
        assert.deepEqual(state(), [['false', -1, true, false], ['true', 0, false, true]]);
    });
    test('arrow keys, Home and End move between the tabs and take the focus along; copy and search are wired', async () => {
        const b = draw(), seen = [], wrote = [];
        view.wireAccountPage(b, { write: async (t) => { wrote.push(t); }, openTab: (k) => { seen.push(k); view.showAccountTab(b, k); }, search: () => seen.push('search'), wait: () => {} });
        const win = b.ownerDocument.defaultView, key = (k) => b.ownerDocument.activeElement.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })), on = () => b.ownerDocument.activeElement.getAttribute('data-account-tab');
        b.querySelector('[data-account-tab="transactions"]').focus();
        for (const [k, want] of [['ArrowRight', 'events'], ['ArrowRight', 'transactions'], ['ArrowLeft', 'events'], ['Home', 'transactions'], ['End', 'events']]) { key(k); assert.equal(on(), want, k); }
        b.querySelector('[data-account-tab="transactions"]').click();
        assert.equal(seen.at(-1), 'transactions');
        b.querySelector('.js-copy-address').click();
        await new Promise(r => setTimeout(r, 0));
        assert.deepEqual([wrote, text(b.querySelector('[data-acct-said]'))], [[ME], 'Copied']);
    });
    test('a transfer: the direction in words leads to it, the amount, the other account, the time, the result', () => {
        assert.deepEqual(cells(row()), [['is-lead', 'Direction', 'Received Extrinsic #7-2'], ['is-end', 'Value', '1,250 PDEX'], ['', 'Other account', OTHER.slice(0, 6)], ['', 'Time', '2 h ago'], ['is-tag', 'Result', 'success']]);
        assert.equal(cells(row({ from: ME, to: OTHER }))[0][2], 'Sent Extrinsic #7-2');
        assert.deepEqual([cells(row({ from: ME }))[0][2], cells(row({ from: ME }))[2][2]], ['To itself Extrinsic #7-2', 'This account']);
        const b = boxOf(`<table><tbody>${bodyRowsHtml({ columns: transferColumns(ME, DEPS), rows: [row()] })}</tbody></table>`);
        assert.deepEqual(Array.from(b.querySelectorAll('a'), (a) => a.getAttribute('href')), ['/tx/7/0xabc', `/account/${OTHER}`]);
        assert.equal(b.querySelector('td[data-label="Time"] span').getAttribute('title'), '2026-01-02 03:04:05 (UTC)');
    });
    test('an amount of another asset carries its number, whatever its symbol says; PDEX has none', () => {
        const cell = (r) => boxOf(transferColumns(ME, DEPS).find(c => c.key === 'amount').format(r)), value = (r) => text(cell(r));
        assert.equal(value(row({ amount: '5 USDT', assetId: '7' })), '5 USDT (asset 7)');
        assert.equal(value(row({ amount: '5 PDEX', assetId: 7 })), '5 PDEX (asset 7)');
        assert.equal(value(row({ amount: '5 USDT' })), '5 USDT (another asset)');
        assert.equal(value(row()), '1,250 PDEX');
        assert.equal(cell(row({ amount: '5 <b>X</b>', assetId: '<i>' })).querySelectorAll('b, i').length, 0);
        assert.equal(transferColumns(ME, DEPS).find(c => c.key === 'amount').search(row({ amount: '5 USDT', assetId: '7' })), '5 USDT (asset 7)');
    });
    test('an event: section and method first, the event cut with the whole in its title, one time', () => {
        assert.equal(typeof transfers.eventColumns, 'function');
        const hash = '0x' + 'ab'.repeat(32) + '-4', cols = transfers.eventColumns([{ section: 'staking', method: 'Bonded' }], { timeAgo: () => '1 day ago', time: () => 'a date' });
        assert.deepEqual(cols.map(c => [c.label, c.cell]), [['Section', 'is-lead'], ['Method', 'is-end'], ['Event', undefined], ['Time', undefined]]);
        const b = boxOf(`<table><tbody>${bodyRowsHtml({ columns: cols, rows: [{ hash, section: 'staking', method: '<b>Bonded</b>', timestamp: 1 }] })}</tbody></table>`);
        assert.equal(b.querySelector('b'), null);
        const code = b.querySelector('[data-label="Event"] code');
        assert.deepEqual([text(code), code.getAttribute('title')], [`${hash.slice(0, 10)}…${hash.slice(-8)}`, hash]);
        assert.deepEqual([text(b.querySelector('[data-label="Time"]')), b.querySelector('[data-label="Time"] span').getAttribute('title')], ['1 day ago', 'a date']);
    });
    test('while older blocks are read the page says that rows may be missing', () => {
        const reading = { index: index({ backfillComplete: false }), transactions: [row()] };
        assert.match(text(draw(reading).querySelector('#acct-panel-transactions')), /^The explorer is still reading older blocks\. Older transfers may be missing\./);
        assert.equal(text(draw().querySelector('#acct-panel-transactions')), '');
    });
});
test('no long dashes in the new texts', () => {
    for (const f of ['lib/account-page-view.js', 'lib/account-transfers.js']) assert.doesNotMatch(readRepo(f, import.meta.url), /[\u2013\u2014]/, f);
});
