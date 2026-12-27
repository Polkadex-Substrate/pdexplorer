// Load older on the Transactions page: the shared bar (lib/account-load-older.js) over GET /api/transactions/older.
// Each page is a scan of the chain, so there is no Search all, and a page asks for a bounded number of blocks.
//
// The cursor is "<beforeBlock>" or, when a page stopped inside a block, "<beforeBlock>:<resumeBlock>:<resumeCount>"
// (nextBeforeBlock and resumeInBlock of the answer). It moves only when a page has landed, so an error or a 429 asks
// for the same page again. The first page starts AT the oldest block shown, not below it: the list is cut at a number
// of rows, which can fall inside a block. The rows it repeats are dropped by their ids.

import { mountAccountLoadOlder } from './account-load-older.js';
import { txIdentity } from './merge-rows.js';

const START = 'start';
// A block answered BLOCK_UNREAD this many times is passed over, by name.
export const UNREAD_TRIES = 3;
// Transfers are sparse: this is a scan of seconds, where the server's own window can outlast the proxy's patience.
export const OLDER_PAGE_BLOCKS = 5000;

export function firstCursor(rows, oldestScanned) {
    const blocks = rows.map(r => Number(r.block)).filter(Number.isFinite);
    if (blocks.length) return String(blocks.reduce((a, b) => Math.min(a, b)) + 1);
    return Number(oldestScanned) > 0 ? String(oldestScanned) : '';
}

// Where the page after `data` starts; null at the start of the chain.
export function nextCursor(data) {
    if (data.endOfChain) return null;
    const before = data.nextBeforeBlock, resume = data.resumeInBlock;
    if (!Number.isInteger(before) || before < 0) throw new Error('The answer has no cursor.');
    if (resume) return `${before}:${resume.block}:${resume.count}`;
    return before === 0 ? null : String(before);
}

export function olderUrl(cursor) {
    const [before, block, count] = cursor.split(':');
    const query = new URLSearchParams({ limit: '100', maxBlocks: String(OLDER_PAGE_BLOCKS) });
    if (before) query.set('beforeBlock', before);
    if (block) { query.set('resumeBlock', block); query.set('resumeCount', count); }
    return `/api/transactions/older?${query}`;
}

// The page's rows that are not shown yet. An indexed row is known by its id: two equal transfers in one block are two
// rows. A live row is keyed by its extrinsic instead, so against those it is the transfer itself that is compared.
export function addOlder(rows, page) {
    const ids = new Set(rows.map(r => r.hash));
    const live = new Set(rows.filter(r => !r.eventDerived).map(txIdentity).filter(Boolean));
    return rows.concat(page.filter(r => !ids.has(r.hash) && !live.has(txIdentity(r))));
}

/**
 * @param host      the element the bar is added to, under the table
 * @param table     the makeTable instance
 * @param rows, total, oldestScanned   what is shown, how many there are (null: not known), the lowest block indexed
 * @param toRows    (rows of an answer) => table rows
 * @param onStart   before the first request; onRows(rows, added) after a page was added
 * Returns { load, update({ rows, total }) }, load for the item pager and update for the list's own refresh, or null when no bar was added.
 */
export function mountTransactionsOlder({ host, table, rows, total, oldestScanned, toRows, fetchJson, onStart = () => {}, onRows = () => {} }) {
    const indexed = (list) => list.filter(r => !r.unconfirmed).length;
    if (total != null && indexed(rows) >= total) return null;
    let shown = rows, known = total;
    const unread = new Map();   // block -> how often the node answered for it and it could not be read
    const fetchPage = async (cursor) => {
        if (cursor === START) onStart();
        let at = cursor === START ? firstCursor(shown, oldestScanned) : cursor, scannedBlocks = 0;
        // A page of rows that are all shown already is passed over.
        for (;;) {
            let data;
            try { data = await fetchJson(olderUrl(at)); }
            catch (e) {
                // Only BLOCK_UNREAD says something about the block. BLOCK_NO_ANSWER (a slow or unavailable node) and every
                // other error show Retry, and neither add to the count nor reset it.
                if (e.code !== 'BLOCK_UNREAD' || !Number.isInteger(e.block)) throw e;
                unread.set(e.block, (unread.get(e.block) || 0) + 1);
                if (unread.get(e.block) < UNREAD_TRIES) throw e;
                return { rows: [], next: e.block > 0 ? String(e.block) : null, scannedBlocks, skipped: e.block };
            }
            const page = toRows(data.transactions), next = nextCursor(data);
            scannedBlocks += Number(data.scannedBlocks) || 0;
            const after = addOlder(shown, page);
            if (known != null && indexed(after) >= known) return { rows: page, next: null, scannedBlocks };
            if (!page.length || !next || next === at || after.length > shown.length) return { rows: page, next, scannedBlocks };
            at = next;
        }
    };
    const bar = mountAccountLoadOlder(host, { list: 'transactions', noun: 'transfers', table, rows, next: START, total, fetchPage, searchAll: false, scan: true,
        merge: addOlder, errorMessage: () => 'Could not load older transfers.', onAppend: (list) => { const added = list.slice(shown.length); shown = list; onRows(list, added); } });
    if (!bar) return null;   // rows not in the index yet can fill a very small total
    return {
        load: bar.load,
        update({ rows: list, total: count }) {
            shown = list;
            known = count;
            bar.update({ rows: list, total: count, ended: count != null && indexed(list) >= count });
        }
    };
}
