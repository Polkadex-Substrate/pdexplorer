// What the account page says about one account, worked out from the answer of
// /api/account/:address and, for later figures, from the Balance breakdown under it
// (/api/account/:address/locks). Pure: no page, no network, no clock.
//
// The rules (docs/UX-RULES.md, "Money and signing"):
//   - a figure is cut, never rounded up, so the page never shows more than there is;
//     above 0 is never shown as 0, and the exact figure stands beside the short one;
//   - what was not read is not known: no figure, no chip, no count, never a 0 or "none";
//   - a name says where it comes from and is never the title: anybody can choose one.
// Amounts are BigInt or planck strings all the way, never a Number.
//
// Every text is plain text, also a name somebody else chose: the page must escape what
// it writes into markup.

import { formatPlanck } from './tx-status.js';
import { oneDirection } from './tx-page-model.js';

const SITE = 'Polkadex Explorer';
const UNIT = 'PDEX';
const SMALLEST_SHOWN = 10n ** 8n;   // 0.0001 PDEX
const RANKED = 500;                 // the server keeps the 500 largest accounts

// --- Figures ------------------------------------------------------------------

export const planckOf = (v) => (typeof v === 'string' && /^\d+$/.test(v) ? v : null);

// planck: a planck string, or null for what was not read.
export function balanceFigure(planck) {
    if (planck === null) return null;
    const n = BigInt(planck), exact = formatPlanck(planck, 12, 12);
    const short = n > 0n && n < SMALLEST_SHOWN ? 'less than 0.0001' : formatPlanck(planck);
    return { planck, short, exact, unit: UNIT, text: `${short} ${UNIT}`, exactText: `${exact} ${UNIT}` };
}

// The colours are an exception for the balance tiles, on the small icon only.
export const BALANCE_TILES = [
    { id: 'total', label: 'Total', sentence: 'Everything this account holds.', icon: 'bx-wallet', colour: 'violet' },
    { id: 'transferable', label: 'Transferable', sentence: 'Can be sent now without closing the account.', icon: 'bx-transfer', colour: 'green' },
    { id: 'locked', label: 'Locked', sentence: 'Cannot be sent until its lock ends, for example a vote or vesting.', icon: 'bx-lock-alt', colour: 'amber' },
    { id: 'reserved', label: 'Reserved or held', sentence: 'Set aside for staking and deposits. Comes back when what it pays for ends.', icon: 'bx-archive-in', colour: 'blue' }
];
const FREE = { id: 'free', label: 'Free balance', sentence: 'Total minus reserved or held. Transferable is the part of it that can be sent now.' };
const KEYS = [...BALANCE_TILES.map(t => t.id), FREE.id];
export const OVERLAP = 'Locked and reserved can cover the same PDEX, so these figures do not add up to the total.';
const EMPTY = 'This address is valid. It holds no PDEX now.';
const NEVER_SEEN = 'This address is valid. It holds no PDEX now, and the explorer has no transfers or events for it.';

// amounts: { total, transferable, locked, reserved, free }, each a planck string or null.
function balanceModel(amounts, emptyText) {
    const above = (k) => amounts[k] !== null && BigInt(amounts[k]) > 0n;
    const empty = ['total', 'locked', 'reserved'].every(k => amounts[k] !== null && !above(k));
    return {
        known: BALANCE_TILES.every(t => amounts[t.id] !== null),
        tiles: BALANCE_TILES.filter(t => !empty || t.id === 'total').map(t => ({ ...t, figure: balanceFigure(amounts[t.id]) })),
        note: above('locked') && above('reserved') ? OVERLAP : null,
        empty: empty ? emptyText : null,
        free: { ...FREE, figure: balanceFigure(amounts.free) }
    };
}

// The balance part of one page, kept equal to the breakdown under it. Call it with each model that
// opts.onModel of lib/balance-locks-view.js gives; the panel orders actions, replaced blocks and late
// answers. null is the page's own answer, and a missing or malformed amount leaves its figure as it is shown.
export function balanceFollower(answer) {
    const a = answer && typeof answer === 'object' ? answer : {};
    const read = (balance) => Object.fromEntries(KEYS.map(k => [k, planckOf(balance && balance[k])]));
    const own = read(a.balance), { transfers, events } = activityModel(a);
    const unseen = own.total === '0' && transfers.count === 0 && events.count === 0;
    let now = own, moved = false;
    return (locks) => {
        if (locks) {
            const next = read(locks.balance);
            now = Object.fromEntries(KEYS.map(k => [k, next[k] === null ? now[k] : next[k]]));
        } else now = own;
        // Once it held something, the counts of the page's own answer are too old to say that nothing ever moved.
        moved = !!locks && (moved || now.total !== '0');
        return balanceModel(now, unseen && !moved ? NEVER_SEEN : EMPTY);
    };
}

// --- The head -----------------------------------------------------------------

// On one line, and without the marks that turn the reading direction.
const oneLine = (s) => oneDirection(s).replace(/\s+/g, ' ').trim();
function nameModel(a) {
    const text = a.display && a.display !== 'Unknown' ? oneLine(a.display) : null;
    if (text === null) return a.nameSource === 'none' ? { state: 'none', text: 'No name set', note: null } : { state: 'unread', text: 'Name not known', note: 'It could not be read from the chain.' };
    const shown = /[\p{L}\p{N}\p{P}\p{S}]/u.test(text) ? text : 'Name without visible characters';
    if (a.nameSource === 'explorer') return { state: 'explorer', text: shown, note: 'Name given by the explorer. The account has set none.' };
    return a.nameJudgement === 'confirmed' ? { state: 'confirmed', text: shown, note: 'Name confirmed by a registrar.' }
        : { state: 'chosen', text: shown, note: 'Name chosen by the owner. Not checked.' };
}

const chip = (id, text, icon) => ({ id, text, icon, tone: 'neutral' });

// The server answers about the Polkadex form of whatever address the link held.
function correction(asked, address) {
    const from = String(asked === undefined || asked === null ? '' : asked).trim();
    if (!from || !address || from === address) return null;
    const written = `On Polkadex this account is written ${address}; the link was corrected.`;
    return { from, to: address, text: /^0x/i.test(from) ? `The link used the public key of the account. ${written}`
        : `The link used the format of another network. ${written} This page shows the Polkadex account only.` };
}

// --- Under the balance --------------------------------------------------------

const totalsOf = (a) => (a.index && a.index.totals) || null;

function rankModel(a) {
    const totals = totalsOf(a), rank = String(a.rank);
    const inList = /^[1-9]\d*$/.test(rank) && Number(rank) <= RANKED;
    // No rank and no counts: the store could not be read. That is not "outside the list".
    if (a.rank === undefined || (!inList && totals && totals.transactions === null && totals.events === null)) return null;
    return { id: 'rank', label: 'Rank by balance', value: inList ? rank : 'Not in the list',
        sentence: inList ? `Among the ${RANKED} largest accounts, by total balance.` : `Not among the ${RANKED} largest accounts.` };
}

function activityModel(a) {
    const index = a.index || null, totals = totalsOf(a), next = (index && index.next) || {};
    const rows = (list) => (Array.isArray(a[list]) ? a[list] : []);
    const full = ['transactions', 'events'].some(l => next[l] || (index && rows(l).length >= index.rowLimit));
    const reading = index ? index.backfillComplete === false || (index.truncated === true && !full) : a.status === 'Syncing';
    const part = (list, noun) => {
        const total = totals ? totals[list] : undefined;
        // Without the indexed count: the rows in the answer, when they are all there are. None is not a count of 0.
        const count = Number.isSafeInteger(total) && total >= 0 ? total : rows(list).length && !next[list] ? rows(list).length : null;
        const name = noun.charAt(0).toUpperCase() + noun.slice(1);
        const note = reading ? `The explorer is still reading older blocks. Older ${noun} may be missing.` : null;
        return { count, label: count === null ? name : `${name} (${String(count).replace(/\B(?=(\d{3})+(?!\d))/g, ',')})`, note,
            empty: totals && total === null ? `The ${noun} could not be read. Reload the page to try again.` : note || `No ${noun} found for this account.` };
    };
    return { reading, transfers: part('transactions', 'transfers'), events: part('events', 'events') };
}

// Never the name and never a figure: the owner chose the one, and the other is old the next day.
// noindex while the page loads, and when the account is not valid or could not be read.
export function accountSeo(address, { noindex = false } = {}) {
    const s = String(address || ''), short = s.length > 12 ? `${s.slice(0, 6)}…${s.slice(-5)}` : s;
    return { title: `${short ? `Account ${short}` : 'Account'} - ${SITE}`, description: `Polkadex account ${s}: balance, what is locked or reserved, transfers and events.`,
        canonicalPath: `/account/${s}`, noindex: noindex || !s };
}

// answer: of /api/account/:address.
//   locks    a model of the breakdown, when there is one already (later ones: balanceFollower)
//   staking  the answer of /api/account/:address/staking-status, when there is one: who nominates, if the answer does not say
//   viewer   the connected account; isSame(a, b) compares two addresses whatever their network form
//   asked    the address as it stood in the link
export function accountModel(answer, { locks = null, staking = null, viewer = null, asked = null, isSame = (x, y) => x === y } = {}) {
    const a = answer && typeof answer === 'object' ? answer : {};
    const address = String(a.account || '');
    const own = !!(viewer && address && isSame(viewer, address));
    const validator = a.isValidator === true;
    const nominator = typeof a.isNominator === 'boolean' ? a.isNominator : !!(staking && staking.nominating === true && staking.address === address);
    const balance = balanceFollower(a)(locks), rank = rankModel(a);
    return {
        title: 'Account', address, copy: { text: address, label: 'Copy address' }, name: nameModel(a),
        chips: [validator && chip('validator', 'Validator', 'bx-check-shield'), nominator && chip('nominator', 'Nominator', 'bx-coin'), own && chip('own', 'Your account', 'bx-user-circle')].filter(Boolean),
        links: [validator && { id: 'validator', text: 'Validator page', href: `/validator/${address}` }, own && { id: 'wallet', text: 'Open My Account', href: '/wallet' }].filter(Boolean),
        own, corrected: correction(asked, address), balance,
        more: [balance.free, rank].filter(Boolean),
        activity: activityModel(a), seo: accountSeo(address)
    };
}
