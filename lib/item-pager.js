// Previous and Next on a page opened from a list (#301): which item is next, what a click in a list keeps, and what of it
// is stored. Pure: no DOM. lib/item-pager-view.js draws it and decides when a page may be left.
//
// A click in a list keeps a snapshot: { id, list, kind, ids, total, offset, state, names, alias, ended }. ids is the order
// of the list at that moment, over all its pages; a refresh never changes it. This tab holds every id; sessionStorage
// holds at most 500 of them, around the item on screen.
// Tested in test/item-pager.test.js, test/item-pager-governance.test.js, test/item-pager-treasury.test.js,
// test/item-pager-lists.test.js, test/item-pager-account.test.js, test/item-pager-chain-lists.test.js and
// test/item-pager-assets.test.js.

import { transferTxHash, looksLikeTxHash } from './tx-list.js';
import { threadTitleText } from './discussion-links.js';
import { THREAD_KINDS } from './discussion-lifecycle.js';

export const PAGER_KEY = 'pdex-pager-v1';
export const CUT = 'Go back to the list for more';
// How long a count read from the server is trusted to say which referendum, proposal or motion is the newest.
const COUNT_FRESH_MS = 60000;
const KEEP = 3, MAX_IDS = 500, MAX_BYTES = 150 * 1024, BLOCK_STEP = 50;

// low: the first number of a kind that is counted; it has natural neighbours. at: its path, when that is not the kind.
// query: the item is named in the query of that path, not in the path. '': its id is that query.
// home: the list a direct link goes back to.
const index = (at, noun, name, all, home) => ({ noun, at, all, home, low: 0, route: at.split('/')[0], ok: (id) => /^(0|[1-9]\d{0,9})$/.test(id), show: (id) => `#${Number(id)}`, title: (s) => `${name} ${s}`, said: (s) => `${name} ${s}` });
const isAddress = (id) => /^[1-9A-HJ-NP-Za-km-z]{40,60}$/.test(id), shortAddress = (id) => `${id.slice(0, 8)}…${id.slice(-6)}`;
// The query of an asset page, or of an asset list: always in this order, so one item has one address.
export function assetQuery({ pool, account, id, q }) {
    const params = new URLSearchParams();
    if (pool) params.set('pool', '1');
    if (account) params.set('account', account);
    if (id != null) params.set('id', id);
    else if (q) params.set('q', q);
    return String(params);
}
const assetNumber = (id) => id.slice(id.lastIndexOf('=') + 1);
const KINDS = {
    referendum: index('democracy/referendum', 'referendum', 'Referendum', 'All referenda', 'referenda'),
    proposal: index('democracy/proposal', 'proposal', 'Public proposal', 'All proposals', 'proposals'),
    motion: index('council/motion', 'motion', 'Council motion', 'All motions', 'motions'),
    'tc-motion': index('council/tc-motion', 'motion', 'Technical Committee motion', 'All motions', 'tc-motions'),
    treasury: { ...index('treasury', 'proposal', 'Treasury proposal', 'Treasury proposals'), query: 'proposal' },
    block: { noun: 'block', all: 'All blocks', low: 1, route: 'blocks', ok: (id) => /^\d{1,12}$/.test(id), show: (id) => Number(id).toLocaleString('en-US'), title: (s) => `Block ${s}` },
    tx: { noun: 'transaction', ok: (id) => /^\d{1,12}\//.test(id) && looksLikeTxHash(id.split('/')[1]) && id.split('/').length === 2, show: (id) => `${id.split('/')[1].slice(0, 10)}…`, title: (s, id) => `Tx: ${id.split('/')[1]}` },
    validator: { noun: 'validator', ok: isAddress, show: shortAddress, title: (s) => `Validator ${s}` },
    account: { noun: 'account', ok: isAddress, show: shortAddress, title: (s) => `Account ${s}` },
    // Named in the query of their page. Their numbers have gaps and a hash has no order: no natural neighbours.
    preimage: { noun: 'preimage', at: 'preimages', query: 'hash', ok: (id) => /^0x[0-9a-f]{64}$/.test(id), show: (id) => `${id.slice(0, 10)}…`, title: (s) => `Preimage ${s}` },
    bounty: { noun: 'bounty', at: 'bounties', query: 'id', ok: (id) => /^(0|[1-9]\d{0,9})$/.test(id), show: (id) => `#${id}`, title: (s) => `Bounty ${s}` },
    // A number alone names no asset: its id is the query of its page, with the kind (pool) and the account it was opened for.
    asset: { noun: 'asset', at: 'assets', query: '', ok: (id) => /^(pool=1&)?(account=[1-9A-HJ-NP-Za-km-z]{40,60}&)?id=(0|[1-9]\d{0,38})$/.test(id),
        show: (id) => { const n = assetNumber(id); return `#${n.length > 12 ? `${n.slice(0, 6)}…${n.slice(-4)}` : n}`; }, title: (s) => `Asset ${s}` },
    // The ids the server gives its threads (govThreadId in lib/gov-detail.js).
    thread: { noun: 'discussion', at: 'discussions', ok: (id) => /^((proposal|referendum)-(0|[1-9]\d{0,9})|(motion|external)-0x[0-9a-f]{64})$/.test(id), show: (id) => (id.length > 24 ? `${id.slice(0, id.indexOf('-') + 11)}…` : id), title: (s) => s }
};
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const text = (x) => typeof x === 'string';
const oneOf = (...values) => (v) => typeof v === 'string' && values.includes(v);
// What a tab with a table comes back with: its pill, and the state of the table (makeTable). Only what the tab knows.
const tablePlace = (pills, columns, filters) => (s) => {
    const out = oneOf(...pills)(s.pill) ? { pill: s.pill } : {};
    if ((s.sortKey !== null && !oneOf(...columns)(s.sortKey)) || !oneOf('asc', 'desc')(s.sortDir)) return out;
    const colFilters = Object.fromEntries(Object.entries(isObject(s.colFilters) ? s.colFilters : {}).filter(([k, v]) => has(filters, k) && filters[k](v)));
    const page = Number.isInteger(s.page) && s.page > 0 ? s.page : 1, shown = Number.isInteger(s.shown) && s.shown > 0 ? s.shown : 0;
    return { ...out, table: { sortKey: s.sortKey, sortDir: s.sortDir, colFilters, globalSearch: text(s.globalSearch) ? s.globalSearch : '', page, shown } };
};
const REF_STATUS = ['Ongoing', 'Passed', 'NotPassed', 'Cancelled'];
const MOTION_STATUS = ['all', 'open_voting', 'open_approved', 'open_rejected', 'open_expired', 'res_executed', 'res_approved', 'res_disapproved', 'res_closed'];
const motionsPlace = (s) => ({ ...(oneOf(...MOTION_STATUS)(s.filter) ? { filter: s.filter } : {}), ...(text(s.callFilter) && /^(all|unknown|\w{1,64}\.\w{1,64})$/.test(s.callFilter) ? { callFilter: s.callFilter } : {}) });
const byIndex = (r) => String(r.index);
// A list of one account: its state holds the address, and only the rows that link to a transaction are items. In memory only.
const ofAccount = { kind: 'tx', older: true, memory: true, place: (s) => s };
// A list whose pages are read from the chain (lib/chain-pages.js, which keeps them). noun: its rows, in the words of the pager.
const fromChain = (noun) => ({ noun, older: true, place: (s) => (text(s.kept) ? { kept: s.kept, page: Number.isInteger(s.page) && s.page > 0 ? s.page : 1 } : {}) });
// Assets or LP tokens. account: whose balances are in the rows; a list of its own, as it is tied to an address.
const assetList = (account) => ({ ...fromChain('assets'), kind: 'asset', memory: account, text: (s) => (s.pool ? 'LP tokens' : 'Assets'), box: account ? 'account-assets-list' : 'assets-list',
    route: (s) => { const query = assetQuery({ pool: s.pool, account: account && s.account, q: s.q }); return 'assets' + (query && '?' + query); },
    idOf: (r) => assetQuery({ pool: r.pallet === 'poolAssets', account: r.address, id: r.id }),
    nameOf: (r) => { const known = r.symbol || r.name || ''; return known && r.pallet === 'poolAssets' ? 'LP token ' + known : known; } });
// The rows of the watchlist are { id, label }: one list per group, never in the storage.
const watched = (kind, box, label) => ({ kind, text: 'Watchlist', label, route: 'watchlist', box, idOf: (r) => String(r.id), nameOf: (r) => (r.label && r.label !== r.id ? String(r.label) : ''), memory: true });
// box: the element the list is drawn in. alias: the same item under another address. route: the page the list is on, when
// that is not its name ('' is Home), or a function of the state it was left with, as text can be. label: what the pager is called, when that is
// not "TEXT list". memory: a list tied to a person, or one in a dialog: its order is never in the storage. place: the list starts afresh on a visit, so a return from an item puts it back (placeOf).
export const LISTS = {
    referenda: { kind: 'referendum', text: 'Referenda', route: 'democracy', box: 'dem-referenda-table', idOf: byIndex, place: tablePlace(['all', ...REF_STATUS], ['refIndex', 'status', 'ayes', 'turnout', 'endBlock'], { status: oneOf('', ...REF_STATUS) }) },
    proposals: { kind: 'proposal', text: 'Proposals', route: 'democracy', box: 'dem-proposals-table', idOf: byIndex, place: tablePlace(['index', 'seconds', 'deposit'], ['index', 'proposerName', 'deposit', 'seconds'], { proposerName: (v) => text(v) }) },
    motions: { kind: 'motion', text: 'Motions', route: 'council', box: 'council-motions-content', idOf: byIndex, place: motionsPlace },
    'tc-motions': { kind: 'tc-motion', text: 'Motions', route: 'council', box: 'tc-motions-content', idOf: byIndex, place: motionsPlace },
    treasury: { kind: 'treasury', text: 'Treasury proposals', idOf: (r) => String(r.id), memory: true },
    blocks: { kind: 'block', text: 'Blocks', box: 'full-blocks-table', idOf: (r) => String(r.number), alias: (r) => r.hash },
    transactions: { kind: 'tx', text: 'Transactions', box: 'full-transactions-table', idOf: (r) => `${r.block}/${transferTxHash(r)}`, older: true },
    validators: { kind: 'validator', text: 'Validators', box: 'validators-table', idOf: (r) => String(r.address), nameOf: (r) => (r.name && r.name !== 'Unknown' ? String(r.name) : '') },
    holders: { kind: 'account', text: 'Holders', box: 'holders-table', idOf: (r) => String(r.address), nameOf: (r) => (r.name && r.name !== 'Unknown' ? String(r.name) : '') },
    events: { kind: 'tx', text: 'Events', box: 'full-events-list', idOf: (r) => (looksLikeTxHash(r.txHash) ? `${r.block}/${r.txHash}` : '') },
    discussions: { kind: 'thread', text: 'Discussions', box: 'discussions-threads-table', idOf: (r) => String(r.id), nameOf: threadTitleText,
        place: tablePlace([], ['title', 'kind', 'status', 'postCount', 'closedReason'], { title: text, kind: oneOf('', ...THREAD_KINDS), status: oneOf('', 'open', 'closed') }) },
    preimages: { ...fromChain('preimages'), kind: 'preimage', text: 'Preimages', box: 'preimages-list', idOf: (r) => String(r.hash) },
    bounties: { ...fromChain('bounties'), kind: 'bounty', text: 'Bounties', box: 'bounties-list', idOf: (r) => String(r.id) },
    assets: assetList(false),
    'account-assets': assetList(true),
    'home-blocks': { kind: 'block', text: 'Home', label: 'Recent blocks', route: '', box: 'blocks-list', idOf: (r) => String(r.number), alias: (r) => r.hash },
    'home-transactions': { kind: 'tx', text: 'Home', label: 'Recent transactions', route: '', box: 'transactions-list', idOf: (r) => `${r.block}/${transferTxHash(r)}` },
    'watch-validators': watched('validator', 'watchlist-validator', 'Watched validators'),
    'watch-accounts': watched('account', 'watchlist-address', 'Watched accounts'),
    'watch-blocks': watched('block', 'watchlist-block', 'Watched blocks'),
    'account-transfers': { ...ofAccount, text: 'Account', label: 'Transfers list', route: (s) => `account/${s.address}`, box: 'account-tx-table',
        idOf: (r) => (r.extrinsicIndex != null && looksLikeTxHash(r.txHash) ? `${r.block}/${r.txHash}` : '') },
    'wallet-recent': { ...ofAccount, text: (s) => (s.own ? 'My Account' : 'Account'), label: 'Recent transactions', route: (s) => `wallet/${s.address}?tab=activity`, box: 'wallet-recent-tx-table',
        idOf: (r) => `${r.block}/${transferTxHash(r)}` }
};
// A list that is drawn without a table: its rows as they are on screen, and the order they stand in.
export const drawnRows = (rows = [], place = {}) => ({ getOrder: (list = rows) => list.slice(), getPlace: () => ({ ...place }) });
const ofState = (x, state) => (typeof x === 'function' ? x(state) : x);
const listRoute = ({ list, state }) => { const { route = list } = LISTS[list]; return ofState(route, state); };
export const homeOf = (kind) => KINDS[kind].home;

// The path of an item, and the item a path of that kind names.
export function itemPath(kind, id) {
    const { at = kind, query } = KINDS[kind];
    return `${at}${query === undefined ? '/' : query ? `?${query}=` : '?'}${id}`;
}
export const idInPath = (kind, path) => String(path).slice(itemPath(kind, '').length).split(/[?#]/)[0];

// The state a list was left with, for a return to it: what may come from storage is checked against what the list knows.
export const placeOf = (list, state) => (isObject(state) && LISTS[list].place ? LISTS[list].place(state) : {});

// The newest index by a count the server sent ({ readAt, [field] }), or null when it is not known or read too long ago.
export function latestIndex(data, field, now = Date.now()) {
    const n = data && data[field];
    return Number.isInteger(n) && n > 0 && now - data.readAt < COUNT_FRESH_MS ? n - 1 : null;
}

let seq = 0;
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + (seq++).toString(36);

// The unique items of rows, in order.
export function idsOf(list, rows) {
    const { idOf, kind } = LISTS[list];
    return [...new Set(rows.map(idOf))].filter(KINDS[kind].ok);
}

// The click on `path` ("block/98") in a list whose rows, over all its pages, are `rows`. Null when the link is not one of
// the list's own items, such as the block link in a row of transactions.
export function takeSnapshot({ list, path, rows, state }) {
    const def = LISTS[list];
    if (!String(path).startsWith(itemPath(def.kind, ''))) return null;
    let at = idInPath(def.kind, path), alias;
    const ids = idsOf(list, rows);
    if (def.alias && !ids.includes(at)) {
        const row = rows.find((r) => def.alias(r) === at);
        if (row) { alias = [at, def.idOf(row)]; at = alias[1]; }
    }
    if (!ids.includes(at)) return null;
    const names = def.nameOf ? Object.fromEntries(rows.map((r) => [def.idOf(r), def.nameOf(r)]).filter((e) => e[1])) : undefined;
    return { id: newId(), list, kind: def.kind, ids, total: ids.length, offset: 0, state, names, alias };
}

// Where an item is in ids; -1 when the list does not hold it. A transaction found in a neighbouring block keeps its place.
export function indexIn(snapshot, id) {
    const at = snapshot.alias && snapshot.alias[0] === id ? snapshot.alias[1] : id;
    const i = snapshot.ids.indexOf(at);
    if (i >= 0 || snapshot.kind !== 'tx') return i;
    const hash = '/' + String(at).split('/')[1];
    return snapshot.ids.findIndex((x) => x.endsWith(hash));
}

// Blocks newest first, with no filter: the row below the last is the number below it.
const byNumber = (s) => s.kind === 'block' && s.state.sortKey === 'number' && s.state.sortDir === 'desc'
    && !String(s.state.globalSearch || '').trim() && !Object.values(s.state.colFilters || {}).some(Boolean);

// Is the list still sorted and filtered as it was at the click? Only then may its older rows join the order.
const view = (s) => JSON.stringify([s.sortKey || null, s.sortKey ? s.sortDir || 'asc' : null, String(s.globalSearch || ''), Object.entries(s.colFilters || {}).filter((e) => e[1]).sort()]);
export const sameView = (a, b) => view(a) === view(b);

// The numbers from id on: what a step past the last block of the list adds.
export const numbersFrom = (id) => Array.from({ length: BLOCK_STEP }, (_, j) => Number(id) - j).filter((n) => n >= 1).map(String);

// Adds the next ids below the end.
export function extend(snapshot, ids) {
    const known = new Set(snapshot.ids), fresh = ids.filter((x) => !known.has(x));
    snapshot.ids.push(...fresh);
    snapshot.total += fresh.length;
    return fresh.length;
}

/**
 * What the pager says for one item, or null when it has none.
 * snapshot: the list it was opened from, if any; id: as in the address; number: a block's number when the address has its
 * hash, or a motion's index; near: every id there is, in order, for a kind whose numbers have gaps; head: the newest one known (null, or 0 for a block: not known); blocked: why no step may be taken now.
 */
export function pagerModel({ snapshot = null, kind, id, number, near = null, head = null, blocked = '' }) {
    const k = KINDS[kind], word = k.noun;
    if (k.at && !k.ok(String(id)) && Number.isInteger(number)) id = String(number);
    const i = snapshot && snapshot.kind === kind ? indexIn(snapshot, id) : -1;
    const step = (way, to, reason, more) => {
        const Way = way === 'prev' ? 'Previous' : 'Next';
        const who = to ? (i >= 0 && snapshot.names && has(snapshot.names, to) ? snapshot.names[to] : k.show(to)) : more ? (LISTS[snapshot.list].noun ? 'load more' : 'load older') : 'none';
        const why = blocked || (to || more ? '' : reason);
        return { id: to, more: more || undefined, href: why ? undefined : to ? '/' + itemPath(kind, to) : '/' + listRoute(snapshot), reason: why || undefined, name: `${Way} ${word}, ${who}${why ? '. ' + why : ''}` };
    };
    if (i >= 0) {
        const s = snapshot, def = LISTS[s.list], atEnd = s.offset + s.ids.length >= s.total, here = s.ids[i];
        const next = s.ids[i + 1] || (atEnd && byNumber(s) ? numbersFrom(Number(here) - 1)[0] : ''), more = !next && atEnd && !!def.older && !s.ended;
        const position = `${(s.offset + i + 1).toLocaleString('en-US')} of ${s.total.toLocaleString('en-US')}`;
        const show = s.names && has(s.names, here) ? s.names[here] : k.show(here), text = ofState(def.text, s.state);
        return {
            label: def.label || `${text} list`, back: { href: '/' + listRoute(s), text, name: `Back to ${text}` }, index: i, position,
            title: k.title(show, here), said: `${k.said ? k.said(show) : `${word[0].toUpperCase()}${word.slice(1)} ${show}`}, ${position}`,
            prev: step('prev', s.ids[i - 1], s.offset > 0 ? CUT : 'First in list'), next: step('next', next, atEnd ? 'Last in list' : CUT, more)
        };
    }
    const n = k.low === undefined ? NaN : k.ok(String(id)) ? Number(id) : Number(number);
    if (!Number.isInteger(n)) return null;
    const newest = Number.isInteger(head) && head >= k.low && n >= head, j = near ? near.indexOf(String(id)) : -1;
    const [lower, higher] = near ? [near[j - 1], j < 0 ? '' : near[j + 1]] : [n > k.low ? String(n - 1) : '', newest ? '' : String(n + 1)];
    return {
        label: k.all, back: { href: '/' + k.route, text: k.all, name: k.all }, position: '', title: k.title(k.show(n)), said: k.title(k.show(n)),
        prev: step('prev', lower, `First ${word}`), next: step('next', higher, `Newest ${word}`)
    };
}

// ── what is stored ──

// At most 500 ids around the item at index `at`.
function cut(s, at) {
    if (s.ids.length <= MAX_IDS) return s;
    const from = Math.max(0, Math.min(at - MAX_IDS / 2, s.ids.length - MAX_IDS)), ids = s.ids.slice(from, from + MAX_IDS);
    return { ...s, ids, offset: s.offset + from, names: s.names && Object.fromEntries(ids.filter((x) => has(s.names, x)).map((x) => [x, s.names[x]])) };
}

const count = (x) => x === undefined || (Number.isInteger(x) && x > 0);
// Read back from storage: only what this file could have written. An id becomes part of an address.
function valid(s) {
    if (!isObject(s) || !text(s.id) || !s.id || !text(s.list) || !has(LISTS, s.list) || LISTS[s.list].memory || s.kind !== LISTS[s.list].kind) return false;
    if (!Array.isArray(s.ids) || !s.ids.length || s.ids.length > MAX_IDS || !s.ids.every((x) => text(x) && KINDS[s.kind].ok(x))) return false;
    if (!Number.isInteger(s.offset) || s.offset < 0 || !Number.isInteger(s.total) || s.total < s.offset + s.ids.length) return false;
    if (s.alias !== undefined && !(Array.isArray(s.alias) && s.alias.length === 2 && s.alias.every(text))) return false;
    return isObject(s.state) && count(s.state.page) && (s.state.shown === 0 || count(s.state.shown)) && (s.names === undefined || (isObject(s.names) && Object.values(s.names).every(text)));
}

const bytes = (str) => new TextEncoder().encode(str).length;

// storage: () => sessionStorage. The last three snapshots, 150 KB in all; what cannot be written stays in memory. The lists
// that are memory only (LISTS[..].memory) are counted apart, so they never push a written one out.
export function createPagerStore({ storage }) {
    const kept = new Map();   // id -> { snapshot, at }, oldest first
    const isPrivate = (e) => !!LISTS[e.snapshot.list].memory;
    try {
        const read = JSON.parse(storage().getItem(PAGER_KEY) || '[]');
        if (Array.isArray(read)) for (const s of read.filter(valid).slice(-KEEP)) kept.set(s.id, { snapshot: s, at: 0 });
    } catch (e) { /* blocked or garbled: no list */ }
    return {
        get: (id) => (kept.has(id) ? kept.get(id).snapshot : null),
        // Takes away what was kept of a list that is in memory only.
        drop(list) { for (const e of [...kept.values()]) if (e.snapshot.list === list && isPrivate(e)) kept.delete(e.snapshot.id); },
        // at: the index of the item on screen.
        save(snapshot, at) {
            kept.set(snapshot.id, { snapshot, at });
            for (const side of [true, false]) [...kept.values()].filter((e) => isPrivate(e) === side).slice(0, -KEEP).forEach((e) => kept.delete(e.snapshot.id));
            let list = [...kept.values()].filter((e) => !isPrivate(e)).map((e) => cut(e.snapshot, e.at)), json = JSON.stringify(list);
            while (list.length && bytes(json) > MAX_BYTES) { list = list.slice(1); json = JSON.stringify(list); }
            try { if (list.length) storage().setItem(PAGER_KEY, json); else storage().removeItem(PAGER_KEY); } catch (e) { /* full or blocked: this tab's memory has it */ }
        }
    };
}
