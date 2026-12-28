// Which action drew the figures on the page, one entry per action (lib/stake-refresh.js: the balance and stake cards;
// lib/balance-locks-view.js: the Balance breakdown). Each action's block draws its figures over what was there. When that
// block is replaced its entry is taken out, wherever it is, and the entry drawn over it then goes back to what the taken
// one was drawn over: after any replaced blocks, in any order, the page shows the newest action still in its block, or
// what it showed before the first of them, and never a replaced block's figures.
//
//   entry { run, block, mark, prev, before }, oldest first
//     mark    what this action's block put on the page (compared by identity)
//     prev    what was in that place before it: the mark of the entry under it, something else's, or null
//     before  the page's figures before it, for a caller that keeps them apart from the mark; null once a later read of
//             the chain is on the page, so nothing older goes over that read
// An entry counts only while the page leads to it (from what is there now, prev by prev). Once something newer took over
// it does not, so it can never come back, and the next draw drops it.

export const KEEP = 20;   // actions in blocks that can still be replaced; the oldest settled long before

// The entries that count, from what is in place now.
export function linked(log, now) {
    const out = [];
    let at = now;
    for (let i = log.length - 1; i >= 0 && at; i--) if (log[i].mark === at) { out.unshift(log[i]); at = log[i].prev; }
    return out;
}
// The log with one more action drawn on top.
export const drawnOver = (log, entry) => [...linked(log, entry.prev), entry].slice(-KEEP);
// An action read late, at a block older than what is drawn: its place under the first newer one, or null when something
// that is no action's (a server copy, a plain read) already has its block. blockOf(mark) is the block a mark was read at.
export function placeUnder(log, block, blockOf) {
    const above = log.find(e => blockOf(e.mark) > block);
    if (!above) return null;
    const under = above.prev && blockOf(above.prev);
    return under != null && under > block ? null : above;
}
// Entry e's block is gone: whatever was drawn over it goes back to what e was drawn over.
export function unlink(e, over, beforeOf = () => e.before) {
    for (const x of over) {
        if (!x || x === e || x.prev !== e.mark) continue;
        x.prev = e.prev;
        if (x.before && e.before) x.before = beforeOf(x);
    }
}
