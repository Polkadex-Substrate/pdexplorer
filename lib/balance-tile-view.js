// One balance tile as markup, for the account page (lib/account-page-view.js) and the Balance breakdown of My Account
// (lib/balance-locks-view.js): the same icon, colour, name, sentence and figure on both. What a tile says comes from
// BALANCE_TILES and balanceFigure in lib/account-page-model.js.

import { escapeHtml as esc } from './html-escape.js';
import { icon } from './ui-parts.js';

// A figure wraps at a comma only, and is never cut. null: it was not read.
export const amountHtml = (f, exact = false) => (f ? `${esc(exact ? f.exact : f.short).replace(/,/g, ',<wbr>')} <span class="unit">${esc(f.unit)}</span>` : 'Not known');
export const titleOf = (f) => (f ? f.exactText : '');

// t: { icon, colour, label, sentence, figure }. card and value: more attributes for the tile and its figure.
export const balanceTileHtml = (t, { exact = false, card = '', value = '' } = {}) => `<div class="staking-summary-card"${card}><div class="label"><span class="ui-tile is-sm is-${t.colour}" aria-hidden="true">${icon(t.icon)}</span><span>${esc(t.label)}</span></div>`
    + `<div class="value"${value} title="${esc(titleOf(t.figure))}">${amountHtml(t.figure, exact)}</div><p class="ui-caption acct-tile-note">${esc(t.sentence)}</p></div>`;
