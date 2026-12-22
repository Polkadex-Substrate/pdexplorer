// The events of one block as the chain index stored them, for a scanner whose own read of the chain failed. Used only
// when the copy is provably whole; anything doubtful is null, and the scanner fails as before. Pure, no database.

import { buildTxRowFromEventRow } from './tx-from-event.js';

const parse = (json) => { try { return JSON.parse(json); } catch { return null; } };
// A stored number has its digits grouped ("1,234"); a codec prints them plain.
const plain = (v) => (typeof v === 'string' && /^\d{1,3}(,\d{3})+$/.test(v) ? v.replace(/,/g, '') : v);

// A stored row in the shape of a decoded EventRecord, as far as the scanners read one.
function toRecord(row) {
    const human = parse(row.data);
    if (human === null || typeof human !== 'object') return null;
    const data = (Array.isArray(human) ? human : Object.values(human)).map(plain);
    data.names = Array.isArray(human) ? null : Object.keys(human);
    const i = row.extrinsicIndex;
    return { phase: { isApplyExtrinsic: i !== null, asApplyExtrinsic: { toNumber: () => Number(i) } }, event: { section: row.section, method: row.method, data } };
}

// copy: db.getStoredBlockEvents(). Returns { timestamp, rows, records } or null. Whole means: the block row carries the
// canonical hash and a time, the chain index has no open failure for the height, events_count is at least 1 (a block
// always has one event, so 0 says they were lost), and exactly the rows 0..count-1 of that hash are stored.
export function completeStoredEvents(copy, canonicalHash) {
    const b = copy && copy.block;
    if (!b || copy.failed || !canonicalHash || b.hash !== canonicalHash) return null;
    if (!(Number(b.timestamp) > 0) || !(b.eventsCount > 0) || copy.rows.length !== b.eventsCount) return null;
    if (!copy.rows.every((r, i) => r.eventIndex === i && r.blockHash === canonicalHash)) return null;
    const records = copy.rows.map(toRecord);
    return records.includes(null) ? null : { timestamp: b.timestamp, rows: copy.rows, records };
}

// Runtimes before metadata v14 stored a balance rounded ("15.4379 mPDEX"). A row is never written from one: rows are
// inserted once and not replaced, so the rounded amount would stay.
const exactAmount = ({ event: e }) => /^\d+$/.test(String(e.data[e.data.length - 1]));

// The balances.Transfer rows of a whole copy, or null when one of them cannot be read or has a rounded amount.
export function storedTransfers(copy, normalize) {
    if (!copy.records.every(r => r.event.section !== 'balances' || r.event.method !== 'Transfer' || exactAmount(r))) return null;
    const rows = copy.rows.filter(r => r.section === 'balances' && r.method === 'Transfer')
        .map(r => buildTxRowFromEventRow({ ...r, timestamp: copy.timestamp }, normalize));
    return rows.includes(null) ? null : rows;
}

// Whether every payout amount of a whole copy is exact.
export function storedRewardsExact(copy) {
    return copy.records.every(r => r.event.section !== 'staking' || !/^Reward(ed)?$/.test(r.event.method) || exactAmount(r));
}
