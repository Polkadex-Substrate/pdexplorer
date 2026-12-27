// Claimed-vs-unclaimed reconciliation for staking rewards.
//
// Audit F-002. `/api/staking-rewards/:address` returns two lists from two
// different sources of truth:
//
//   claimed   - rows the indexer scraped from `staking.Rewarded` events
//   unclaimed - lib/unclaimed-rewards.js output (chain state), CACHED with a TTL
//
// Neither list is wrong on its own, but the overlap was never reconciled at
// read time. Two independent defects produced double counting:
//
//  1. STALE CACHE. The only dedup lived inside recomputeUnclaimed(), which by
//     definition does not run while the cache is fresh. Claim a payout and the
//     era appears under `claimed` immediately (the indexer sees the event
//     within a tick) while the cached `unclaimed` set still lists it for up to
//     UNCLAIMED_TTL. `summary.totalAmount` added both.
//
//  2. UNATTRIBUTED CLAIMS. A `utility.batch` paying several validators used to
//     store validator = null, so the claimed key `"1234|"` could never match
//     the unclaimed key `"1234|<validator>"`. See lib/reward-attribution.js
//     for the indexer-side fix; rows written before it exists still carry null,
//     hence `unattributedEras` below.
//
// Reconciliation direction: the chain wins on "is this still owed" for an
// attributed pair, and the claimed row wins on any exact match. This module is
// pure so the arithmetic is unit-testable without a database or an RPC node.

export function claimedRewardKey(era, validator) {
    return `${Number(era)}|${validator ? String(validator) : ''}`;
}

// Index the claimed rows once, so filtering N unclaimed rows stays O(N).
export function buildClaimedIndex(claimedRows) {
    const exact = new Set();
    const unattributedEras = new Set();
    for (const row of (claimedRows || [])) {
        if (!row || row.era == null) continue;
        const era = Number(row.era);
        if (!Number.isFinite(era)) continue;
        if (row.validator) exact.add(claimedRewardKey(era, row.validator));
        // A claimed payout whose validator we could not determine. We cannot
        // match it against a specific unclaimed pair, so it suppresses the
        // whole era rather than double-counting it. This loses a genuinely
        // unpaid sibling validator in the same era — strictly better than
        // reporting money as both received and owed, and only reachable for
        // rows indexed before the attribution fix landed.
        else unattributedEras.add(era);
    }
    return { exact, unattributedEras };
}

// Drop unclaimed entries that the claimed rows already account for.
export function filterUnclaimed(unclaimedRows, index) {
    const idx = index || { exact: new Set(), unattributedEras: new Set() };
    const kept = [];
    const suppressed = [];
    for (const row of (unclaimedRows || [])) {
        if (!row) continue;
        const era = row.era == null ? null : Number(row.era);
        if (era != null && Number.isFinite(era) &&
            (idx.unattributedEras.has(era) || idx.exact.has(claimedRewardKey(era, row.validator)))) {
            suppressed.push(row);
            continue;
        }
        kept.push(row);
    }
    return { kept, suppressed };
}

// The blocks the claimed rows are from: distinct, newest first. A page adds a payout it saw in a block until the served
// total has that block (#280), for 10 minutes at most: about 50 blocks, so newer ones never push it out of 64.
export const CLAIMED_BLOCKS_MAX = 64;
export function claimedBlocks(claimedRows) {
    const blocks = new Set();
    for (const row of (claimedRows || [])) {
        const block = Number(row && row.block);
        if (Number.isSafeInteger(block) && block > 0) blocks.add(block);
    }
    return [...blocks].sort((a, b) => b - a).slice(0, CLAIMED_BLOCKS_MAX);
}

const sumAmounts = rows => (rows || []).reduce((total, r) => total + (Number(r && r.amount) || 0), 0);

// The summary block the API returns. Computed from the RECONCILED unclaimed
// list, which is the whole point of the finding: totalAmount must never be
// claimed + unclaimed over an overlapping era.
// `filterBy` (optional): the claimed rows that may hide an unclaimed pair, when not all of them may. The unpaid
// rewards index (story #179) has already applied every payout up to its applied block, and a validator paid on one
// page can still be owed another, so only a claimed row after that block may hide a pair the index lists.
// `notBonded` (optional, #192): the validator stashes with no Staking.Bonded entry now. The chain pays a reward only
// while its validator is bonded (anything else fails with NotStash), so their entries are not claimable: they leave
// `unclaimed` and every figure, and come back apart as `unclaimable` so a page can say why.
export function summarizeRewards(claimedRows, unclaimedRows, { filterBy = null, notBonded = null } = {}) {
    const claimed = claimedRows || [];
    const index = buildClaimedIndex(filterBy || claimed);
    const { kept: owed, suppressed } = filterUnclaimed(unclaimedRows, index);
    const gone = (r) => !!(notBonded && r.validator && notBonded.has(String(r.validator)));
    const kept = owed.filter(r => !gone(r));
    const unclaimable = owed.filter(gone).map(r => ({ ...r, status: 'unclaimable', reason: 'validator-not-bonded' }));

    const claimedTotal = sumAmounts(claimed);
    const unclaimedTotal = sumAmounts(kept);

    const eras = new Set();
    for (const row of [...claimed, ...kept]) {
        if (row && row.era != null) eras.add(Number(row.era));
    }

    return {
        unclaimed: kept,
        unclaimable,
        suppressed,
        claimedBlocks: claimedBlocks(claimed),   // of the rows claimedTotal counts
        summary: {
            claimedTotal,
            claimedCount: claimed.length,
            unclaimedTotal,
            unclaimedCount: kept.length,
            totalAmount: claimedTotal + unclaimedTotal,
            eraCount: eras.size,
            // Non-zero means the cached unclaimed set was behind the index —
            // visible in the payload rather than silently corrected.
            reconciledCount: suppressed.length,
            unclaimableCount: unclaimable.length,
            unclaimableTotal: sumAmounts(unclaimable)
        }
    };
}
