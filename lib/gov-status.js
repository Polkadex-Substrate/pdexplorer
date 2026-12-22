// Governance status vocabulary, shared by every consumer.
//
// Audit F-003: the democracy indexer writes polkadot-js enum names
// ('Ongoing', 'Passed', 'NotPassed') while the notification banner, the
// calendar's active set, and the email dispatcher each compared against
// lowercase 'ongoing' / 'started'. The result: no referendum ever counted as
// open in those three places, so voters were never told a referendum had
// opened or was about to close — silently, for every referendum.
//
// The lesson is not "fix the casing" but "stop having four independent
// spellings of the same concept". One predicate, imported everywhere, so the
// indexer's output and the consumers' comparison cannot drift again.

export function isOpenGovStatus(status) {
    const s = String(status == null ? '' : status).toLowerCase();
    return s === 'ongoing' || s === 'started';
}

// The newest referendum that can still be voted on, or null (home banner).
// A stored open status can be stale, so two more facts have to agree:
//   activeReferenda  the democracy sync's own count; 0 means none is open.
//                    Missing (no sync yet) does not rule anything out.
//   headBlock        the chain decides a referendum at its end block, so it is
//                    open only while the head is below it.
export function latestOpenReferendum(referenda, { activeReferenda, headBlock } = {}) {
    if (activeReferenda === 0) return null;
    const head = Number(headBlock) || 0;
    let top = null;
    for (const r of referenda || []) {
        if (!r || !isOpenGovStatus(r.status)) continue;
        if (r.endBlock && head >= Number(r.endBlock)) continue;
        if (!top || Number(r.refIndex) > Number(top.refIndex)) top = r;
    }
    return top;
}
