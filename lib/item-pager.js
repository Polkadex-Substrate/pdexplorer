// Previous and Next on a page opened from a list (#301): which item is next, what a click in a list keeps, and what of it
// is stored. Pure: no DOM. lib/item-pager-view.js draws it and decides when a page may be left.
//
// A click in a list keeps a snapshot: { id, list, kind, ids, total, offset, state, names, alias, ended }. ids is the order
// of the list at that moment, over all its pages; a refresh never changes it. This tab holds every id; sessionStorage
// holds at most 500 of them, around the item on screen.
// Tested in test/item-pager.test.js.

import { transferTxHash, looksLikeTxHash } from './tx-list.js';

export const PAGER_KEY = 'pdex-pager-v1';
export const CUT = 'Go back to the list for more';
const KEEP = 3, MAX_IDS = 500, MAX_BYTES = 150 * 1024, BLOCK_STEP = 50;

const KINDS = {
    block: { noun: 'block', all: 'All blocks', route: 'blocks', ok: (id) => /^\d{1,12}$/.test(id), show: (id) => Number(id).toLocaleString('en-US'), title: (s) => `Block ${s}` },
    tx: { noun: 'transaction', ok: (id) => /^\d{1,12}\//.test(id) && looksLikeTxHash(id.split('/')[1]) && id.split('/').length === 2, show: (id) => `${id.split('/')[1].slice(0, 10)}…`, title: (s, id) => `Tx: ${id.split('/')[1]}` },
    validator: { noun: 'validator', ok: (id) => /^[1-9A-HJ-NP-Za-km-z]{40,60}$/.test(id), show: (id) => `${id.slice(0, 8)}…${id.slice(-6)}`, title: (s) => `Validator ${s}` }
};
// box: the element the list is drawn in. alias: the same item under another address.
export const LISTS = {
    blocks: { kind: 'block', text: 'Blocks', box: 'full-blocks-table', idOf: (r) => String(r.number), alias: (r) => r.hash },
    transactions: { kind: 'tx', text: 'Transactions', box: 'full-transactions-table', idOf: (r) => `${r.block}/${transferTxHash(r)}`, older: true },
    validators: { kind: 'validator', text: 'Validators', box: 'validators-table', idOf: (r) => String(r.address), nameOf: (r) => (r.name && r.name !== 'Unknown' ? String(r.name) : '') }
};
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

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
    const def = LISTS[list], prefix = def.kind + '/';
    if (!String(path).startsWith(prefix)) return null;
    let at = String(path).slice(prefix.length).split(/[?#]/)[0], alias;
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
const byNumber = (s) => s.list === 'blocks' && s.state.sortKey === 'number' && s.state.sortDir === 'desc'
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
 * hash; head: the newest block known (0: not known); blocked: why no step may be taken now.
 */
export function pagerModel({ snapshot = null, kind, id, number, head = 0, blocked = '' }) {
    const k = KINDS[kind], word = k.noun, i = snapshot && snapshot.kind === kind ? indexIn(snapshot, id) : -1;
    const step = (way, to, reason, more) => {
        const Way = way === 'prev' ? 'Previous' : 'Next';
        const who = to ? (i >= 0 && snapshot.names && has(snapshot.names, to) ? snapshot.names[to] : k.show(to)) : more ? 'load older' : 'none';
        const why = blocked || (to || more ? '' : reason);
        return { id: to, more: more || undefined, href: why ? undefined : to ? `/${kind}/${to}` : '/' + snapshot.list, reason: why || undefined, name: `${Way} ${word}, ${who}${why ? '. ' + why : ''}` };
    };
    if (i >= 0) {
        const s = snapshot, def = LISTS[s.list], atEnd = s.offset + s.ids.length >= s.total, here = s.ids[i];
        const next = s.ids[i + 1] || (atEnd && byNumber(s) ? numbersFrom(Number(here) - 1)[0] : ''), more = !next && atEnd && !!def.older && !s.ended;
        const position = `${(s.offset + i + 1).toLocaleString('en-US')} of ${s.total.toLocaleString('en-US')}`;
        const show = s.names && has(s.names, here) ? s.names[here] : k.show(here);
        return {
            label: `${def.text} list`, back: { href: '/' + s.list, text: def.text, name: `Back to ${def.text}` }, index: i, position,
            title: k.title(show, here), said: `${word[0].toUpperCase()}${word.slice(1)} ${show}, ${position}`,
            prev: step('prev', s.ids[i - 1], s.offset > 0 ? CUT : 'First in list'), next: step('next', next, atEnd ? 'Last in list' : CUT, more)
        };
    }
    const n = kind !== 'block' ? NaN : k.ok(String(id)) ? Number(id) : Number(number);
    if (!Number.isInteger(n)) return null;
    return {
        label: k.all, back: { href: '/' + k.route, text: k.all, name: k.all }, position: '', title: k.title(k.show(n)), said: `Block ${k.show(n)}`,
        prev: step('prev', n > 1 ? String(n - 1) : '', 'First block'), next: step('next', head && n >= head ? '' : String(n + 1), 'Newest block')
    };
}

// ── what is stored ──

// At most 500 ids around the item at index `at`.
function cut(s, at) {
    if (s.ids.length <= MAX_IDS) return s;
    const from = Math.max(0, Math.min(at - MAX_IDS / 2, s.ids.length - MAX_IDS)), ids = s.ids.slice(from, from + MAX_IDS);
    return { ...s, ids, offset: s.offset + from, names: s.names && Object.fromEntries(ids.filter((x) => has(s.names, x)).map((x) => [x, s.names[x]])) };
}

const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const text = (x) => typeof x === 'string';
const count = (x) => x === undefined || (Number.isInteger(x) && x > 0);
// Read back from storage: only what this file could have written. An id becomes part of an address.
function valid(s) {
    if (!isObject(s) || !text(s.id) || !s.id || !text(s.list) || !has(LISTS, s.list) || s.kind !== LISTS[s.list].kind) return false;
    if (!Array.isArray(s.ids) || !s.ids.length || s.ids.length > MAX_IDS || !s.ids.every((x) => text(x) && KINDS[s.kind].ok(x))) return false;
    if (!Number.isInteger(s.offset) || s.offset < 0 || !Number.isInteger(s.total) || s.total < s.offset + s.ids.length) return false;
    if (s.alias !== undefined && !(Array.isArray(s.alias) && s.alias.length === 2 && s.alias.every(text))) return false;
    return isObject(s.state) && count(s.state.page) && count(s.state.shown) && (s.names === undefined || (isObject(s.names) && Object.values(s.names).every(text)));
}

const bytes = (str) => new TextEncoder().encode(str).length;

// storage: () => sessionStorage. The last three snapshots, 150 KB in all; what cannot be written stays in memory.
export function createPagerStore({ storage }) {
    const kept = new Map();   // id -> { snapshot, at }, oldest first
    try {
        const read = JSON.parse(storage().getItem(PAGER_KEY) || '[]');
        if (Array.isArray(read)) for (const s of read.filter(valid).slice(-KEEP)) kept.set(s.id, { snapshot: s, at: 0 });
    } catch (e) { /* blocked or garbled: no list */ }
    return {
        get: (id) => (kept.has(id) ? kept.get(id).snapshot : null),
        // at: the index of the item on screen.
        save(snapshot, at) {
            kept.set(snapshot.id, { snapshot, at });
            while (kept.size > KEEP) kept.delete(kept.keys().next().value);
            let list = [...kept.values()].map((e) => cut(e.snapshot, e.at)), json = JSON.stringify(list);
            while (list.length && bytes(json) > MAX_BYTES) { list = list.slice(1); json = JSON.stringify(list); }
            try { if (list.length) storage().setItem(PAGER_KEY, json); else storage().removeItem(PAGER_KEY); } catch (e) { /* full or blocked: this tab's memory has it */ }
        }
    };
}
