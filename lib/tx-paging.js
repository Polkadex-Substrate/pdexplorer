// Where does the next page of "Load Older" start?
//
// Audit F-078/F-079. This arithmetic lived inline in scanFinancialTransactions
// and was wrong twice in a row, both times in ways a reviewer had to catch by
// reading rather than by running anything:
//
//   v1 — the cursor was the oldest height in the fetched BATCH, regardless of
//        where `limit` cut the results. If the limit filled mid-batch, every
//        remaining transfer in that batch's older blocks was skipped: the next
//        page started below them and those rows were permanently unreachable.
//
//   v2 — "re-serve the truncated height" via `truncatedAt + 1`. If the limit
//        filled inside the FIRST block scanned, the returned cursor equalled
//        the caller's own `beforeBlock`. The page repeated forever and its
//        leftovers were still unreachable — i.e. the exact case F-078's close
//        test names, reintroduced by its own fix.
//
// The lesson both times: a block can hold more transfers than one page, so a
// height-only cursor CANNOT express "resume in the middle of block N". The
// cursor needs a second coordinate. That is what this module models, in
// isolation, so the invariants can be asserted directly:
//
//   PROGRESS   — consecutive pages must strictly advance (no repeat, no stall)
//   COMPLETE   — every transfer is returned exactly once across all pages
//
// `plan` is pure bookkeeping over already-fetched rows; the caller does the IO.

import { isRpcUnavailableError } from './rpc-errors.js';

// Decide what to emit from one descending batch, and where the next page
// resumes.
//
//   blocks   — [{ blockNumber, transactions: [...] }], any order
//   limit    — max rows for this page
//   skip     — { block, count } the caller already received from that height,
//              or null on the first page
//
// Returns { emitted, nextBeforeBlock, resumeInBlock, exhausted }.
//   resumeInBlock is non-null when a height was only partly returned; the
//   caller echoes it back and we continue at that offset.
export function planTxPage({ blocks, limit, skip = null } = {}) {
    const rows = Array.isArray(blocks) ? blocks.slice() : [];
    rows.sort((a, b) => b.blockNumber - a.blockNumber);   // newest first

    const cap = Math.max(0, Number(limit) || 0);
    const skipBlock = skip && Number.isFinite(Number(skip.block)) ? Number(skip.block) : -1;
    const skipCount = skip && Number.isFinite(Number(skip.count)) ? Number(skip.count) : 0;

    const emitted = [];
    let lastFullyDrained = null;   // height whose rows were ALL returned
    let resumeInBlock = null;

    for (const b of rows) {
        const txs = Array.isArray(b.transactions) ? b.transactions : [];
        const startAt = (b.blockNumber === skipBlock) ? skipCount : 0;

        let k = startAt;
        while (k < txs.length && emitted.length < cap) {
            emitted.push(txs[k]);
            k++;
        }

        if (k < txs.length) {
            // Leftovers remain HERE. Resume at this height, at this offset —
            // the only way to advance inside a block bigger than a page.
            resumeInBlock = { block: b.blockNumber, count: k };
            break;
        }

        lastFullyDrained = b.blockNumber;
        if (emitted.length >= cap) break;
    }

    // Where the next request should start scanning.
    //
    // When we stopped mid-block there is NO correct single-coordinate answer,
    // which is worth stating plainly because a mutation test caught this being
    // untestable-by-accident: a resume-AWARE caller uses resumeInBlock and
    // never reads this field, so its value is invisible to them. A
    // resume-UNAWARE caller — one following only `nextBeforeBlock`, which is
    // what /developers documents — gets either an infinite loop (re-scanning
    // the same height forever) or silent data loss (scanning past the
    // leftovers). We choose the recoverable failure, duplicates over loss, and
    // set `resumeRequired` so such a caller can DETECT the situation instead
    // of quietly getting one of the two wrong answers.
    const nextBeforeBlock = resumeInBlock
        ? resumeInBlock.block + 1
        : (lastFullyDrained !== null ? lastFullyDrained : null);

    return {
        emitted,
        nextBeforeBlock,
        resumeInBlock,
        // True when nextBeforeBlock alone is NOT a sufficient cursor: the
        // caller must echo resumeInBlock or it will re-read this height.
        resumeRequired: resumeInBlock !== null,
        // Nothing left in the rows we were given.
        exhausted: resumeInBlock === null && emitted.length < cap
    };
}

// One batch of a reader's scan: read(n) -> { blockNumber, transactions, ok } for each height, all at once, for at most
// `ms`. A height that has not answered by then counts as unread and `transient` (nothing is known about the block);
// its late answer is dropped.
export async function readBlocksWithin(numbers, read, ms) {
    const unanswered = (blockNumber, transient) => ({ blockNumber, transactions: [], ok: false, transient });
    const results = numbers.map(n => unanswered(n, true));
    const all = Promise.all(numbers.map(async (n, i) => {
        try { results[i] = await read(n); } catch (e) { results[i] = unanswered(n, isRpcUnavailableError(e)); }
    }));
    let timer;
    await Promise.race([all, new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, ms)); })]);
    clearTimeout(timer);
    return results.slice();
}

// The blocks above the first unread one (newest first), and its height; null when all were read. What was read below
// it is left for the next page: a cursor is one height and cannot say "all but this block". `transient`: that block
// got no answer, so it is not known to be unreadable.
export function cutAtUnread(blocks) {
    const at = blocks.findIndex(b => !b.ok);
    return at === -1 ? { blocks, unread: null } : { blocks: blocks.slice(0, at), unread: blocks[at].blockNumber, transient: !!blocks[at].transient };
}

// Keyset cursor for the per-address lists: "<block>:<rowId>" of the last row served.

// Drop the rowid the cursor is built from before rows leave the server.
export function withoutRowId(rows) {
    return rows.map(({ rowId, ...row }) => row);
}

// One db page as { rows, next }; next is null once a page comes back short.
export function cursorPage(rows, limit) {
    const last = rows.length >= limit ? rows[rows.length - 1] : null;
    return { rows: withoutRowId(rows), next: last ? `${last.block}:${last.rowId}` : null };
}

// "<block>:<rowId>" back to { block, rowId }; null for anything else.
export function parseCursor(value) {
    const m = typeof value === 'string' ? /^(\d+):(\d+)$/.exec(value) : null;
    const cursor = m && { block: Number(m[1]), rowId: Number(m[2]) };
    return cursor && Number.isSafeInteger(cursor.block) && Number.isSafeInteger(cursor.rowId) ? cursor : null;
}
