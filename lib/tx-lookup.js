// Every transaction by its hash. The events table knows the hash of each transaction, but not in an order that can be
// searched, and an index on it would hold the write lock for minutes. So a small table of its own, tx_blocks (db.js),
// keeps one short row per transaction: a part of the hash, and the block.
//
//   new blocks     written with their events (insertEvents in db.js)
//   older blocks   filled here in small steps, newest first; where it is stands in sync_state
//   left out       the time stamp every block carries, the first extrinsic of a block
//
// Off unless TX_LOOKUP=1. Off means: no table is made, nothing is written, nothing is read.
// To take it away again: TX_LOOKUP=0 and a restart, then DROP TABLE tx_blocks. Switched on again it starts over.
//
// A row is a hint, never an answer: a block can be replaced. Who uses it asks the node for that block first.

export const TX_LOOKUP_STATE = 'tx_lookup';
const MIN_CHUNK = 100, SLOW_MS = 200, QUICK_MS = 50, MAX_FAULTS = 5;

// The first 12 digits of a hash as a number: 48 bits, which a Number holds exactly. Two hashes can share them, so a row is
// compared with the whole hash before it is given out (getTxBlocks in db.js).
export const txKey = (hash) => parseInt(String(hash).slice(2, 14), 16);

// db: the functions of db.js. ready(): the indexer is not behind. whole(): the index has every block and every transaction in
// them. chunk: the most blocks of one step.
export function createTxLookup({ db, on, chunk = 5000, ready = () => true, whole = () => true, clock = () => performance.now(), log = console }) {
    let size = chunk, faults = 0, stopped = false;

    // Only the process that writes the index calls this.
    function start() {
        if (!on) return;
        if (db.startTxBlocks()) db.setSyncState(TX_LOOKUP_STATE, {});   // a new table: what was filled before is gone
    }

    // top: filled up to here. cursor: the next older block to fill. null when there is nothing to do.
    function next() {
        const span = db.getEventBlockSpan(), st = db.getSyncState(TX_LOOKUP_STATE);
        if (span.hi == null) return null;
        const { top, cursor } = Number.isInteger(st.top) ? st : { top: span.hi, cursor: span.hi };
        if (span.hi > top) { const to = Math.min(span.hi, top + size); return { from: top + 1, to, state: { top: to, cursor } }; }
        if (cursor < span.lo) return null;
        const from = Math.max(span.lo, cursor - size + 1);
        return { from, to: cursor, state: { top, cursor: from - 1 } };
    }

    // One step. Returns false when nothing is left to do for now.
    function step() {
        if (!on || stopped) return false;
        try {
            const work = next();
            if (!work) return false;
            if (!ready()) return true;
            const began = clock();
            db.fillTxBlocks(work.from, work.to);
            db.setSyncState(TX_LOOKUP_STATE, work.state);
            const took = clock() - began;
            size = took > SLOW_MS ? Math.max(MIN_CHUNK, Math.floor(size / 2)) : took < QUICK_MS ? Math.min(chunk, size * 2) : size;
            faults = 0;
            if (work.from === 1) log.log(`[tx-lookup] filled down to the first block, up to ${work.state.top}`);
            return true;
        } catch (err) {
            faults++;
            stopped = faults >= MAX_FAULTS;
            log.warn(`[tx-lookup] a step failed${stopped ? ` ${MAX_FAULTS} times in a row, stopped until the next start` : ''}:`, err && err.message ? err.message : err);
            return !stopped;
        }
    }

    // The blocks that may hold the transaction, newest first. hash: 0x and 64 digits in lower case.
    const hints = (hash) => (on ? db.getTxBlocks(hash) : []);

    // The blocks whose transactions the table has, or null. complete: from the first block of the chain on, and none is missing.
    function covered() {
        if (!on || !db.hasTxBlocks()) return null;
        const { top, cursor } = db.getSyncState(TX_LOOKUP_STATE);
        return Number.isInteger(top) && cursor < top ? { from: cursor + 1, to: top, complete: cursor < 1 && whole() } : null;
    }
    return { start, step, hints, covered };
}
