// The chain-wide transfer list: the /transactions table and the home page's Recent Transactions.

import { escapeHtml } from './html-escape.js';

// 64 hex characters in either case, with an optional 0x prefix (the server's normalizer canonicalises before
// storing). An event id ('event-0x...-2'), an empty string or a hand-edited URL is not one.
export function looksLikeTxHash(s) {
    return typeof s === 'string' && /^(0x)?[0-9a-f]{64}$/i.test(s.trim());
}

// The hash of the extrinsic a transfer happened in, or ''. An indexed row's own `hash` is its row id, so its
// extrinsic comes in txHash; a live row (not indexed yet) is keyed by the extrinsic hash itself.
export function transferTxHash(row) {
    if (looksLikeTxHash(row.txHash)) return row.txHash;
    return !row.eventDerived && looksLikeTxHash(row.hash) ? row.hash : '';
}

// The hash, shortened, linked to its transaction; without one (a transfer made by the chain itself) the block.
export function transferHashLink(row, cls = 'item-link') {
    const hash = transferTxHash(row), block = encodeURIComponent(row.block);
    return hash
        ? `<a href="/tx/${block}/${encodeURIComponent(hash)}" class="${cls}" title="${escapeHtml(hash)}">${escapeHtml(hash.substring(0, 10))}…</a>`
        : `<a href="/block/${block}" class="${cls} ui-quiet">Block event</a>`;
}

// 'Latest 1,000 of 82,268'; '82,268 transfers' when every row is shown; '1,000 transfers' when the total is unknown.
export function transferCountText(shown, total) {
    const known = Number.isFinite(total) && total >= 0;
    const n = (v) => v.toLocaleString('en-US');
    if (known && shown < total) return `Latest ${n(shown)} of ${n(total)}`;
    const all = known ? total : shown;
    return `${n(all)} transfer${all === 1 ? '' : 's'}`;
}
