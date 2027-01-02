// The account page's Transfers table and the "Load older" bar under both of its tables.
//
// Moved out of script.js so script.js stays under its line ceiling
// (test/help-topics.test.js) and so these run in node without lifting source text.
// The address helpers they need (isSameAddress, shortAddressLink,
// statusBadge) stay in script.js and are passed in with timeAgo (lib/relative-time.js), so there is one copy of each.

import { escapeHtml } from './html-escape.js';
import { icon } from './ui-parts.js';
import { AWARD_METHOD } from './tx-from-event.js';
import { mergeRecent } from './wallet-recent-tx.js';

// "YYYY-MM-DD HH:mm:ss (UTC)", or a dash when the time is unknown.
export function formatUtcDateTime(ts) {
    const d = new Date(Number(ts));
    return ts && Number.isFinite(d.getTime()) ? `${d.toISOString().slice(0, 19).replace('T', ' ')} (UTC)` : '-';
}

// What a transfer moved. Whoever makes an asset chooses its symbol, so the symbol alone can read as PDEX: an amount of anything
// but the chain's own PDEX carries the number of its asset.
export function transferAmount(row) {
    const amount = String(row.amount ?? ''), id = row.assetId ?? null;
    return id !== null ? `${amount} (asset ${id})` : /^[\d,.]+ (?!PDEX$)\S/.test(amount) ? `${amount} (another asset)` : amount;
}

// Value cell for "1,341.7476 PDEX": integer part plain, ".fraction" and the unit quiet; other text as is.
export function transferValueCell(amount) {
    const m = /^([\d,]+)(\.\d+)?\s*(.*)$/.exec(String(amount ?? ''));
    if (!m) return escapeHtml(amount);
    return `${escapeHtml(m[1])}<span class="ui-quiet">${escapeHtml(m[2] || '')}</span> <span class="ui-quiet">${escapeHtml(m[3])}</span>`;
}

// Where a transfer stands: Extrinsic #block-index, to the transaction when the transfer has one, else to its block:
// a treasury payout by its proposal ("Treasury proposal #12"), any other by Event #block-index.
export function transferIndex(row) {
    if (row.extrinsicIndex != null && row.txHash) return { text: `Extrinsic #${row.block}-${row.extrinsicIndex}`, href: `/tx/${row.block}/${row.txHash}` };
    return { text: row.method === AWARD_METHOD ? row.value : `Event #${row.block}-${row.eventIndex}`, href: `/block/${row.block}` };
}

// Which way a transfer went for the viewed account: 'in', 'out', 'self' (both sides) or ''.
// `same(a, b)` compares two addresses whatever their SS58 prefix.
export function transferDirection(row, account, same) {
    const out = same(row.from, account), into = same(row.to, account);
    return out && into ? 'self' : out ? 'out' : into ? 'in' : '';
}

// The direction in words, as the link of the row, with the place of the transfer under it.
const DIRECTION = { in: ['Received', 'bx-down-arrow-alt'], out: ['Sent', 'bx-up-arrow-alt'], self: ['To itself', 'bx-refresh'], '': ['Transfer', 'bx-transfer'] };
export function transferLeadCell(row, direction) {
    const [word, glyph] = DIRECTION[direction], { text, href } = transferIndex(row);
    return `<a href="${escapeHtml(href)}" class="item-link acct-lead">${icon(glyph)}<span>${word} <span class="ui-caption">${escapeHtml(text)}</span></span></a>`;
}

// The makeTable columns of the Transfers tab: Direction, Value, Other account, Time, Result. On a phone each row is stacked.
// deps: { same, link, timeAgo, statusBadge }.
export function transferColumns(account, { same, link, timeAgo, statusBadge }) {
    const dir = row => transferDirection(row, account, same);
    return [
        { key: 'direction', label: 'Direction', cell: 'is-lead', searchable: true, search: row => `${DIRECTION[dir(row)][0]} ${transferIndex(row).text} ${row.block}`,
          filter: { type: 'select', all: 'All directions', options: [{ value: 'in', label: 'Received' }, { value: 'out', label: 'Sent' }, { value: 'self', label: 'To itself' }], derive: dir }, format: row => transferLeadCell(row, dir(row)) },
        { key: 'amount', label: 'Value', cell: 'is-end', searchable: true, search: transferAmount, sort: (a, b) => (a.numericAmount || 0) - (b.numericAmount || 0), format: row => transferValueCell(transferAmount(row)) },
        { key: 'other', label: 'Other account', searchable: true, search: row => `${row.from} ${row.to}`,
          format: row => ({ in: () => link(row.from), out: () => link(row.to), self: () => 'This account', '': () => `${link(row.from)} to ${link(row.to)}` })[dir(row)]() },
        { key: 'timestamp', label: 'Time', sort: (a, b) => (a.timestamp || 0) - (b.timestamp || 0),
          format: row => `<span title="${escapeHtml(formatUtcDateTime(row.timestamp))}">${escapeHtml(row.timestamp ? timeAgo(row.timestamp) : '-')}</span>` },
        { key: 'status', label: 'Result', cell: 'is-tag', filter: { type: 'select', all: 'All results', options: ['success', 'failed', 'unknown'] }, format: row => statusBadge(row.status) }
    ];
}

// The columns of the Events tab: Section, Method, Event, Time. time(ms): the reader's own date and time.
export function eventColumns(rows, { timeAgo, time }) {
    const words = key => Array.from(new Set(rows.map(e => e[key]).filter(Boolean))).sort();
    const column = (key, label, cell) => ({ key, label, cell, searchable: true, sort: (a, b) => String(a[key] || '').localeCompare(String(b[key] || '')), filter: { type: 'select', all: `All ${label.toLowerCase()}s`, options: words(key) }, format: row => escapeHtml(row[key] || '') });
    return [
        column('section', 'Section', 'is-lead'), column('method', 'Method', 'is-end'),
        { key: 'hash', label: 'Event', searchable: true, format: row => { const h = String(row.hash || ''); return `<code class="address-cell" title="${escapeHtml(h)}">${escapeHtml(h.length > 19 ? `${h.slice(0, 10)}…${h.slice(-8)}` : h)}</code>`; } },
        { key: 'timestamp', label: 'Time', sort: (a, b) => (a.timestamp || 0) - (b.timestamp || 0),
          format: row => (row.timestamp ? `<span title="${escapeHtml(time(row.timestamp))}">${escapeHtml(timeAgo(row.timestamp))}</span>` : '-') }
    ];
}

// The transfers of the accounts opened last, in the memory of the page only, for a return from one of them and for the item
// pager (lib/item-pager-view.js). An entry is { address, rows, next, table, bar }: the page fills in table and bar, and
// its rows and cursor grow with each page the bar loads. Every read is bound to the address of its entry.
const KEEP_ACCOUNTS = 3;
export function createKeptTransfers() {
    const kept = new Map();   // address -> entry, oldest first
    let shown = null;
    const of = state => (state ? kept.get(state.address) : shown);
    return {
        // The page of an account was read again: its first page, then the rows kept below it, unless there may be a gap.
        open(address, fresh, next) {
            const was = kept.get(address), joined = was ? mergeRecent(fresh, was.rows) : { rows: fresh, reset: true };
            shown = { address, rows: joined.rows, next: (joined.reset ? next : was.next) || null, table: null, bar: null };
            kept.delete(address);
            kept.set(address, shown);
            if (kept.size > KEEP_ACCOUNTS) kept.delete(kept.keys().next().value);
            return shown;
        },
        // For the pager: the table on screen, or with the state of a snapshot the one of that account (null when it is gone).
        table(state) {
            const e = of(state);
            return e && e.table ? { getOrder: list => e.table.getOrder(list), getPlace: () => ({ ...e.table.getPlace(), address: e.address }) } : null;
        },
        older: async state => {
            const e = kept.get(state.address);
            return !e || !e.table ? { reason: 'failed' } : e.bar ? e.bar.load({ away: true }) : { reason: 'end' };
        }
    };
}

export { mountAccountLoadOlder } from './account-load-older.js';
