// When each era ended (#196): the block and time of its staking.EraPaid, kept in era_ends by the indexer
// (db.js insertEvents records it as events are stored; db.js backfillEraEnds walks older stored events once).
// The Staking Rewards table shows an unpaid row's era end as its date. Import-free.

const toNum = (v) => {
    if (v == null || typeof v === 'object') return null;
    const n = Number(String(v).replace(/,/g, ''));
    return Number.isInteger(n) && n >= 0 ? n : null;
};

// The era of a stored staking.EraPaid (events.data, toHuman: { eraIndex: '1,234', validatorPayout, remainder }, or
// an array [era, validatorPayout, remainder]); null when unreadable.
export function parseEraPaid(data) {
    if (typeof data === 'string') { try { data = JSON.parse(data); } catch (_) { return null; } }
    if (!data || typeof data !== 'object') return null;
    if (Array.isArray(data)) return toNum(data[0]);
    return toNum(data.eraIndex != null ? data.eraIndex : data.era_index);
}

export const isEraPaid = (e) => !!e && e.section === 'staking' && e.method === 'EraPaid';
