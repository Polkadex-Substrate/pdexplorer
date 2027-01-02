// The account page (/account/<address>) as markup, from what lib/account-page-model.js says. No request and no clock here:
// script.js reads the answer, hands it over and wires the page (wireAccountPage once, followBalance after each account).
//
// Every state starts with the link back (pageBackHtml), then the page head, then one card per subject. Every text of the model
// is plain text, also a name somebody else chose: each one is escaped here, and the name stands below the title, never in it.

import { escapeHtml as esc } from './html-escape.js';
import { icon, chipHtml, linePanelHtml, panelHtml, pageHeadHtml, copyBtnHtml, stateHtml, loadFailedHtml, tabsHtml } from './ui-parts.js';
import { pageBackHtml } from './close-control.js';
import { copyHeld } from './tx-page-view.js';
import { balanceFollower } from './account-page-model.js';

export const ACCOUNT_INVALID_SEO = { title: 'Address not valid - Polkadex Explorer', description: 'There is no Polkadex account at this address.', noindex: true };
const UNREAD = 'Some figures could not be read from the chain. Reload the page to try again.';
const WORDS = { false: ['Show exact figures', 'Short figures shown'], true: ['Show short figures', 'Exact figures shown'] };   // by what is shown

// ── parts ──

const info = (text) => linePanelHtml('is-info', 'bx-info-circle', esc(text));
const card = (inner) => `<div class="list-container glass">${inner}</div>`;
const section = (id, title, inner) => `<section class="ui-section" aria-labelledby="${id}"><h2 class="ui-section-title" id="${id}">${esc(title)}</h2>${inner}</section>`;
const page = (depth, head, body) => pageBackHtml({ parent: 'holders', text: 'Top holders', depth }) + head + body + '<p class="sr-only" role="status" data-acct-said></p>';
const addressHtml = (address, star = '') => (address ? `<span class="tx-copyline acct-addr" data-copy="${esc(address)}"><span class="address-cell">${esc(address)}</span>${copyBtnHtml('Copy address')}${star}</span>` : '');
const headHtml = (title, who = '', chips = '') => pageHeadHtml({ title, esc, titleExtra: chips, meta: who ? [who] : [] });

// A figure may break after a comma and before its unit, nowhere else.
const amountHtml = (f, exact) => (f ? `${esc(exact ? f.exact : f.short).replace(/,/g, ',<wbr>')} <span class="unit">${esc(f.unit)}</span>` : 'Not known');
const titleOf = (f) => (f ? f.exactText : '');
const tileHtml = (t, exact) => `<div class="staking-summary-card" data-acct-tile="${t.id}"><div class="label"><span class="ui-tile is-sm is-${t.colour}" aria-hidden="true">${icon(t.icon)}</span><span>${esc(t.label)}</span></div>`
    + `<div class="value" title="${esc(titleOf(t.figure))}">${amountHtml(t.figure, exact)}</div><p class="ui-caption acct-tile-note">${esc(t.sentence)}</p></div>`;
const linesHtml = (b) => (b.known ? '' : linePanelHtml('is-warn', 'bx-error', esc(UNREAD))) + [b.note, b.empty].filter(Boolean).map(info).join('');
const rowHtml = (r, exact) => `<tr><th scope="row">${esc(r.label)}</th><td>` + (r.value !== undefined ? `<span class="tx-figure">${esc(r.value)}</span>`
    : `<span class="tx-figure" data-acct-free title="${esc(titleOf(r.figure))}">${amountHtml(r.figure, exact)}</span>`) + ` <span class="ui-caption tx-note">${esc(r.sentence)}</span></td></tr>`;

const chipsHtml = (m) => m.chips.map(c => chipHtml('is-neutral', c.icon, c.text, esc)).join('');
const linksHtml = (m) => m.links.map(l => `<a href="${esc(l.href)}" class="item-link acct-link">${esc(l.text)}${icon('bx-right-arrow-alt')}</a>`).join('');
const nameHtml = (n) => (n.state === 'none' || n.state === 'unread' ? `<span class="tx-line">${esc(n.text)}</span>` : `<bdi class="tx-name acct-name">${esc(n.text)}</bdi>`) + (n.note ? `<span class="tx-line">${esc(n.note)}</span>` : '');

// The top label of the account, which applyAddressLabel (lib/server-refresh.js) writes in here; hidden until there is one.
const labelHtml = (address) => `<span class="address-with-label acct-label" data-address="${esc(address)}"> <span>Label, not checked. See Labels below.</span></span>`;

// ── the states ──

// Without an address: as index.html holds it, for the time before the scripts know it.
export function accountLoadingHtml({ address, depth }) {
    return page(depth, headHtml('Account', addressHtml(address)), card(stateHtml('loading', 'Loading account…', { roomy: true, esc })));
}

// star: the watchlist button. The breakdown, the nominations, the two tables and the labels are drawn into their places later.
export function accountPageHtml(m, { star = '', depth }) {
    const b = m.balance, a = m.activity, parts = [['transactions', a.transfers], ['events', a.events]];
    const who = nameHtml(m.name) + labelHtml(m.address) + addressHtml(m.address, star) + `<span class="acct-links" data-acct-links>${linksHtml(m)}</span>`;
    const activity = tabsHtml(parts.map(([key, p]) => ({ key, label: esc(p.label) })), 'transactions', 'data-account-tab', { label: 'Account activity', extra: 'account-tab-btn', ids: 'acct' })
        + parts.map(([key, p], i) => `<div id="acct-panel-${key}" role="tabpanel" aria-labelledby="acct-tab-${key}"${i ? ' hidden' : ''}>${p.note && p.count !== 0 ? `<p class="ui-caption acct-reading">${esc(p.note)}</p>` : ''}`
            + `<div id="${i ? 'account-ev-table' : 'account-tx-table'}"></div></div>`).join('');
    return page(depth, headHtml('Account', who, `<span class="acct-chips" data-acct-chips>${chipsHtml(m)}</span>`), (m.corrected ? info(m.corrected.text) : '')
        + card(section('acct-bal', 'Balance', '<div data-acct-behind></div><div data-acct-balance>'
            + `<div class="staking-summary-grid ui-tiles acct-tiles" data-tiles="${b.tiles.length}">${b.tiles.map(t => tileHtml(t, false)).join('')}</div><div data-acct-lines>${linesHtml(b)}</div></div>`
            + `<button type="button" class="validate-text-btn acct-exact" data-acct-exact aria-pressed="false">${WORDS.false[0]}</button>`)
            + '<div id="account-locks-slot"></div>')
        + '<div id="account-nominations-slot"></div>'
        + card(section('acct-act', 'Activity', activity))
        + card(section('acct-more', 'More about this account', `<div class="ui-kv-wrap"><table class="ui-kv tx-kv"><tbody>${m.more.map(r => rowHtml(r, false)).join('')}</tbody></table></div>`)
            + '<section class="ui-section" aria-label="Labels"><div id="account-label-editor"></div></section>'));
}

// The address as it stands in the link cannot be one of Polkadex.
export function accountInvalidHtml({ asked, depth }) {
    const typed = String(asked ?? '');
    return page(depth, headHtml('Address not valid'), card(panelHtml('is-warn', 'bx-error', `<p class="address-cell acct-typed">${esc(typed)}</p>`
        + '<p>It may be missing a character or have a typing mistake. Compare it with where you got it, or paste it again.</p>'
        + (/^0x[0-9a-f]{40}$/i.test(typed) ? '<p>It looks like an Ethereum address. The explorer shows Polkadex accounts only.</p>' : '')
        + '<p>No account was looked up.</p>', { title: 'This is not a Polkadex address', esc })
        + `<div class="tx-actions acct-actions"><button type="button" class="validate-secondary" data-acct-search>${icon('bx-search')}Search again</button></div>`));
}

// The node of the explorer is starting: the page reads again by itself (script.js), so there is nothing to press.
export function accountStartingHtml({ address, depth }) {
    return page(depth, headHtml('Account', addressHtml(address)), card(`<div role="status">${panelHtml('is-warn', 'bx-loader-alt bx-spin',
        '<p>This page loads by itself as soon as the node answers.</p><p>This says nothing about the account itself. Its PDEX is not affected.</p>', { title: 'Connecting to the Polkadex node', esc })}</div>`));
}

// unread: the chain gave no answer for this account. Any other failure: an empty place for renderApiError.
export function accountFailedHtml({ address, depth, unread }) {
    return page(depth, headHtml('Account', addressHtml(address)), unread ? loadFailedHtml({ title: 'Couldn\'t read this account', esc, retryId: 'account-retry',
        detail: 'The balance could not be read from the chain. This says nothing about the account itself. Its PDEX is not affected.' }) : card('<div data-acct-error></div>'));
}

// ── what changes on the page ──

// Keeps the tiles, the lines under them and the Free balance row equal to the breakdown: the result is its opts.onModel. The
// parts are taken now, so nothing is ever written into a later page.
export function followBalance(box, answer) {
    const at = (name) => box.querySelector(`[data-acct-${name}]`), grid = box.querySelector('.acct-tiles'), follow = balanceFollower(answer);
    const lines = at('lines'), free = at('free'), btn = at('exact'), said = at('said'), rest = [box.querySelector('#account-locks-slot'), free && free.closest('.ui-section')];
    let model = follow(null), exact = false;
    const put = (el, figure, moved) => {
        const html = amountHtml(figure, exact);
        el.setAttribute('title', titleOf(figure));
        if (el.innerHTML === html) return;
        el.innerHTML = html;
        el.classList.remove('is-value-changed');
        if (moved) { void el.offsetWidth; el.classList.add('is-value-changed'); }   // the neutral wash, as the breakdown has for its rows
    };
    const draw = (moved) => {
        const cells = Array.from(grid.querySelectorAll('[data-acct-tile]')), same = cells.map(c => c.getAttribute('data-acct-tile')).join() === model.tiles.map(t => t.id).join();
        grid.classList.toggle('is-exact', exact);
        if (same) model.tiles.forEach((t, i) => put(cells[i].querySelector('.value'), t.figure, moved));
        else { grid.innerHTML = model.tiles.map(t => tileHtml(t, exact)).join(''); grid.setAttribute('data-tiles', String(model.tiles.length)); }
        const html = linesHtml(model);
        if (lines.innerHTML !== html) lines.innerHTML = html;
        if (free) put(free, model.free.figure, false);
        btn.hidden = !!model.empty || !model.tiles.some(t => t.figure);
        for (const el of rest) if (el) el.hidden = !!model.empty;
    };
    draw(false);
    btn.addEventListener('click', () => {
        exact = !exact;
        draw(false);
        btn.setAttribute('aria-pressed', String(exact));
        [btn.textContent, said.textContent] = WORDS[exact];
    });
    return (locks) => { model = follow(locks); draw(true); };
}

// The chips and the links of the head, when a later answer says more about the account.
export function drawAccountRoles(box, m) {
    for (const [name, html] of [['chips', chipsHtml(m)], ['links', linksHtml(m)]]) {
        const el = box.querySelector(`[data-acct-${name}]`);
        if (el && el.innerHTML !== html) el.innerHTML = html;
    }
}

export function showAccountTab(box, key) {
    for (const tab of box.querySelectorAll('[data-account-tab]')) {
        const on = tab.getAttribute('data-account-tab') === key;
        tab.classList.toggle('active', on);
        tab.setAttribute('aria-selected', String(on));
        tab.tabIndex = on ? 0 : -1;
        box.querySelector(`#${tab.getAttribute('aria-controls')}`).hidden = !on;
    }
}

// The clicks and keys of the page, once. openTab(key): shows a tab; search(): to a search field; write(text): the clipboard.
export function wireAccountPage(box, { write, openTab, search, wait }) {
    box.addEventListener('click', (e) => {
        const tab = e.target.closest('[data-account-tab]');
        if (tab) openTab(tab.getAttribute('data-account-tab'));
        else if (e.target.closest('[data-acct-search]')) search();
        else copyHeld(e, box.querySelector('[data-acct-said]'), { write, wait });
    });
    box.addEventListener('keydown', (e) => {
        const tabs = e.target.closest('[data-account-tab]') ? Array.from(box.querySelectorAll('[data-account-tab]')) : [], n = tabs.length, i = tabs.indexOf(e.target);
        const to = n ? { ArrowRight: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key] : undefined;
        if (to === undefined) return;
        e.preventDefault();
        openTab(tabs[to].getAttribute('data-account-tab'));
        tabs[to].focus();
    });
}
