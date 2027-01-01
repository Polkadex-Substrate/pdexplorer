// The extra fields of /api/extrinsic/:block/:txHash, all from what the server
// already holds: the stored chain marks, the decoded events, the identity cache.
// Nothing here asks the node, and nothing is waited for. What is not at hand is
// left out of the answer, and the page then says nothing about it.
//
//   finalized  true   the block is at or below the height the indexer compared with
//                     the finalized chain, and the stored hash of it is this block's
//              false  the block is above the finalized height, read a moment ago
//   errors     [{ at, event, error, docs }], one entry per event that says that the
//              transaction or a call inside it failed, in the order of the events:
//                at     its place in eventTrees
//                event  "system.ExtrinsicFailed", "utility.BatchInterrupted", ...
//                error  "balances.InsufficientBalance", "token.FundsUnavailable", ...
//                docs   the first sentence of the error's own documentation, if any
//              left out when nothing failed; an error the metadata does not name has no entry
//   names      { address: on-chain name }, only for addresses in this answer

import { decodeDispatchError, sanitize } from './tx-status.js';

export const FINALIZED_KEY = 'chain:finalized';     // { value: height, updatedAt: ms }, written by each sweep of the indexer
export const VERIFIED_KEY = 'reorg:verified';       // { value: height }, every stored hash up to it is the finalized chain's
export const FINALIZED_FRESH_MS = 30 * 1000;        // an older height cannot say that a block is not final yet
export const NAMES_MAX = 100;

const height = (kv) => (kv && Number.isSafeInteger(kv.value) ? kv.value : null);

export function finalityOf({ block, blockHash, finalized, verified, storedHash, now }) {
    if (!Number.isSafeInteger(block)) return undefined;
    const sure = height(verified), head = height(finalized);
    // A block a link names by its hash can be one that was replaced: only the stored hash tells.
    if (sure !== null && block <= sure) return storedHash && String(storedHash) === String(blockHash) ? true : undefined;
    const age = head === null ? NaN : now - Number(finalized.updatedAt);
    return block > head && age >= 0 && age <= FINALIZED_FRESH_MS ? false : undefined;
}

const FAILURES = new Set(['system.ExtrinsicFailed', 'utility.BatchInterrupted', 'utility.ItemFailed']);
const firstSentence = (docs) => {
    const t = sanitize((docs || []).map(String).join(' ')).replace(/\s+/g, ' ').trim();
    return ((t.match(/^.*?[.!?](?=\s|$)/) || [t])[0]).slice(0, 200);
};

// The dispatch error an event carries: a failure of its own, or the Err of the result
// of an inner call (ProxyExecuted, MultisigExecuted, Executed, MemberExecuted, DispatchedAs).
function errorIn(event, key) {
    const data = Array.from(event.data || []);
    if (FAILURES.has(key)) return data.find(d => d && typeof d.isModule === 'boolean') || null;
    const result = data.find(d => d && d.isErr === true);
    return result && result.asErr && typeof result.asErr.isModule === 'boolean' ? result.asErr : null;
}

// events: the decoded events, in the order of eventTrees.
export function errorsOf(events) {
    const out = [];
    events.forEach((event, at) => {
        try {
            const key = `${event.section}.${event.method}`, e = errorIn(event, key);
            if (!e) return;
            // The registry the event was decoded with: that of the runtime of its block.
            const error = decodeDispatchError(e, e.registry).key;
            if (error === 'module.Unknown') return;
            const docs = e.isModule ? firstSentence(e.registry.findMetaError(e.asModule).docs) : '';
            out.push({ at, event: key, error, ...(docs ? { docs } : {}) });
        } catch (_) { /* not named: the page shows the numbers of the error */ }
    });
    return out.length ? out : undefined;
}

// The addresses in the trees, each once, in the order they appear.
export function addressesIn(trees, max = NAMES_MAX) {
    const found = new Set();
    const visit = (n) => {
        if (!n || found.size >= max) return;
        if (n.k === 'acct') found.add(n.v);
        else if (n.k === 'call') (n.v && n.v.args || []).forEach(a => visit(a.node));
        else if (n.k === 'vec' || n.k === 'tuple') n.v.forEach(visit);
        else if (n.k === 'struct') Object.values(n.v).forEach(visit);
        else if (n.k === 'enum') visit(n.v);
    };
    for (const t of trees) if (t) visit({ k: 'call', v: t });
    return Array.from(found);
}

// cached(address): the entry of lib/identity-cache.js, or undefined. Only a name read from the chain counts.
export function namesOf(addresses, cached) {
    const out = {};
    for (const a of addresses.slice(0, NAMES_MAX)) {
        const e = cached(a);
        if (e && (e.status === 'found' || e.status === 'stale') && e.value) out[a] = String(e.value);
    }
    return Object.keys(out).length ? out : undefined;
}

// All of it. Each part stands alone: one that throws is left out.
export function answerExtras({ block, blockHash, from, call, eventTrees, events }, { kv, hashAt, cached, now = Date.now }) {
    const part = (read) => { try { return read(); } catch (_) { return undefined; } };
    const extras = {
        finalized: part(() => finalityOf({ block, blockHash, finalized: kv(FINALIZED_KEY), verified: kv(VERIFIED_KEY), storedHash: hashAt(block), now: now() })),
        errors: part(() => errorsOf(events)),
        names: part(() => namesOf([...new Set([...(from ? [from] : []), ...addressesIn([call, ...eventTrees])])], cached))
    };
    return Object.fromEntries(Object.entries(extras).filter(([, v]) => v !== undefined));
}
