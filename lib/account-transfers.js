// The account page's Transfers table and the "Load older" bar under both of its tables.
//
// Moved out of script.js so script.js stays under its line ceiling
// (test/help-topics.test.js) and so these run in node without lifting source text.
// The address helpers they need (isSameAddress, stakingShortAddress, shortAddressLink,
// statusBadge) stay in script.js and are passed in with timeAgo (lib/relative-time.js), so there is one copy of each.

import { escapeHtml } from './html-escape.js';
import { AWARD_METHOD } from './tx-from-event.js';
import { mergeRecent } from './wallet-recent-tx.js';

// "YYYY-MM-DD HH:mm:ss (UTC)", or a dash when the time is unknown.
export function formatUtcDateTime(ts) {
    const d = new Date(Number(ts));
    return ts && Number.isFinite(d.getTime()) ? `${d.toISOString().slice(0, 19).replace('T', ' ')} (UTC)` : '-';
}

// Value cell for "1,341.7476 PDEX": integer part plain, ".fraction" and the unit quiet; other text as is.
export function transferValueCell(amount) {
    const m = /^([\d,]+)(\.\d+)?\s*(.*)$/.exec(String(amount ?? ''));
    if (!m) return escapeHtml(amount);
    return `${escapeHtml(m[1])}<span class="ui-quiet">${escapeHtml(m[2] || '')}</span> <span class="ui-quiet">${escapeHtml(m[3])}</span>`;
}

// Index cell: Extrinsic #block-index to the transaction when the transfer has one, else to its block:
// a treasury payout by its proposal ("Treasury proposal #12"), any other by Event #block-index.
export function transferIndexCell(row) {
    const ext = row.extrinsicIndex != null && row.txHash;
    const inBlock = row.method === AWARD_METHOD ? row.value : `Event #${row.block}-${row.eventIndex}`;
    const [label, href] = ext ? [`Extrinsic #${row.block}-${row.extrinsicIndex}`, `/tx/${row.block}/${row.txHash}`] : [inBlock, `/block/${row.block}`];
    return `<a href="${escapeHtml(href)}" class="item-link">${escapeHtml(label)}</a>`;
}

// Which way a transfer went for the viewed account: 'in', 'out', 'self' (both sides) or ''.
// `same(a, b)` compares two addresses whatever their SS58 prefix.
export function transferDirection(row, account, same) {
    const out = same(row.from, account), into = same(row.to, account);
    return out && into ? 'self' : out ? 'out' : into ? 'in' : '';
}

// From / To cell: the viewed account as plain text, any other address as a link.
export function transferParty(addr, account, { same, short, link }) {
    return same(addr, account) ? `<span class="mono" title="${escapeHtml(addr)}">${escapeHtml(short(addr))}</span>` : link(addr);
}

// The makeTable columns of the Transfers tab: Index, Block, From, IN / OUT, To, Value, Time, Result.
// deps: { same, short, link, timeAgo, statusBadge }.
export function transferColumns(account, deps) {
    const { same, timeAgo, statusBadge } = deps;
    const dir = row => transferDirection(row, account, same);
    return [
        { key: 'index', label: 'Index', cell: 'is-lead', format: transferIndexCell },
        { key: 'block', label: 'Block', searchable: true, sort: (a, b) => (a.block || 0) - (b.block || 0), format: row => `<a href="/block/${escapeHtml(row.block)}" class="item-link">${escapeHtml(row.block)}</a>` },
        { key: 'from', label: 'From', searchable: true, format: row => transferParty(row.from, account, deps) },
        { key: 'direction', label: ' ', cell: 'is-tag', filter: { type: 'select', options: ['in', 'out', 'self'], derive: dir },
          format: row => { const d = dir(row); return d && `<span class="dir-pill ${d}">${d.toUpperCase()}</span>`; } },
        { key: 'to', label: 'To', searchable: true, format: row => transferParty(row.to, account, deps) },
        { key: 'amount', label: 'Value', searchable: true, sort: (a, b) => (a.numericAmount || 0) - (b.numericAmount || 0), format: row => transferValueCell(row.amount) },
        { key: 'timestamp', label: 'Time', sort: (a, b) => (a.timestamp || 0) - (b.timestamp || 0),
          format: row => `<span title="${escapeHtml(timeAgo(row.timestamp))}">${escapeHtml(formatUtcDateTime(row.timestamp))}</span>` },
        { key: 'status', label: 'Result', filter: { type: 'select', options: ['success', 'failed', 'unknown'] }, format: row => statusBadge(row.status, '', { icon: true }) }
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
