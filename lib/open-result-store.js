// The stored copy of the transactions with no known result (lib/open-result.js), so that a reload or a second tab knows them
// too. No import, no page; script.js gives it the storage of the browser. Tested in test/open-result-store.test.js.
//
// One list under one key: the newest MAX entries of the call groups (the transactions of the forms) and the newest MAX of the
// others, each on their own, so that neither pushes the other out. Plain values only: what each one is, never a signature or
// the bytes of a call. An entry lives KEEP_MS from the time it was sent, whatever else it says; older ones, and ones from the future, are
// skipped and taken out at the next look. Only the entries of the connected chain are given out. While that chain is not known
// nothing is given out, stored or cleaned; the entries of another chain stay until their time is over.
// What is read is not trusted: clean() checks every field and copies only the known ones, and one bad entry is skipped alone.
// A storage that is missing, refused, full or damaged is no error: then the memory of the page works without a copy.
// Every write reads the list first and changes only its own entry. Two tabs that write in the same millisecond can lose one of
// the two writes; that is accepted. No timer: the storage is read when somebody asks for the entries.

export const STORE_KEY = 'pdex_open_results';
export const KEEP_MS = 30 * 60_000;
const AHEAD_MS = 60_000, MAX = 20;   // AHEAD_MS: a clock that was set back a little

const like = (rx) => (v) => typeof v === 'string' && rx.test(v);
const HASH = like(/^0x[0-9a-f]{64}$/i), ADDRESS = like(/^[1-9A-HJ-NP-Za-km-z]{40,60}$/), ID = like(/^[\w-]{8,64}$/);
const AMOUNT = like(/^(?:\d{1,30}(?:\.\d{0,30})?|\.\d{1,30})$/), PLANCK = like(/^\d{1,30}$/);
const COUNT = (v) => Number.isSafeInteger(v) && v >= 0;
const KINDS = ['sent', 'proposal', 'review'], LEDGER = ['Stake', 'Unstake', 'Stake again'];

// A typed amount as AMOUNT takes it, the same planck: every form lib/wallet-safety.js pdexToPlanck takes and a balance can pay.
// Without the plus sign and the leading zeros; decimals after the 12th are cut off by the call too.
const plain = (v) => String(v).trim().replace(/^\+/, '').replace(/^0+(?=\d)/, '').replace(/(\.\d{30})\d+$/, '$1');

const CALL = like(/^call:0x[0-9a-f]{64}$/);
// The newest MAX of the call groups and the newest MAX of the others, in the order of the list.
function newestOf(list) {
    const top = (rows) => [...rows].sort((a, b) => b.at - a.at).slice(0, MAX);
    const keep = new Set([...top(list.filter(e => CALL(e.group))), ...top(list.filter(e => !CALL(e.group)))]);
    return list.filter(e => keep.has(e));
}
// What was sent, as its group needs it: a transfer with an amount and a recipient, a stake with or without a known amount, a second.
// Of a transaction of a form only the hash of the call is kept, in the name of its group.
function cleanWhat(group, what) {
    if (!what || typeof what !== 'object') return null;
    const { action, amount, to, n, planck } = what;
    if ((amount != null && !AMOUNT(amount)) || (planck != null && !PLANCK(planck))) return null;
    const fits = group === 'send' ? action === 'Transfer' && amount != null && ADDRESS(to) && n == null
        : group === 'ledger' ? LEDGER.includes(action) && to == null && n == null
        : CALL(group) ? action === 'Call' && [amount, to, n, planck].every(v => v == null)
        : action === 'Second' && COUNT(n) && group === 'second:' + n && to == null && amount == null && planck == null;
    return fits ? { action, ...(amount == null ? {} : { amount }), ...(to == null ? {} : { to }), ...(n == null ? {} : { n }), ...(planck == null ? {} : { planck }) } : null;
}
// The entry with exactly its known fields, or null. A last block without a number and a hash was never read from signed bytes.
function clean(e) {
    if (!e || typeof e !== 'object' || e.v !== 1) return null;
    const { id, genesis, group, address, kind, at, nonce = null, hash = null, block = null, after = null } = e, what = cleanWhat(group, e.what);
    if (!what || !ID(id) || !HASH(genesis) || !ADDRESS(address) || !KINDS.includes(kind) || !COUNT(at)) return null;
    if (![nonce, block, after].every(v => v === null || COUNT(v)) || (hash !== null && !HASH(hash)) || (block !== null && (nonce === null || hash === null))) return null;
    return { v: 1, id, genesis, group, address, what, kind, at, nonce, hash, block, after };
}

// storage: a storage of the browser, or a function that gives it. genesis(): the hash of the connected chain, or null while it is not
// known.
export function createOpenStore({ storage = null, now = Date.now, genesis = () => null } = {}) {
    let made = 0;
    const area = () => (typeof storage === 'function' ? storage() : storage);
    const chain = () => { try { const g = genesis(); return HASH(g) ? g : null; } catch (e) { return null; } };
    const live = (at) => now() - at < KEEP_MS && at - now() <= AHEAD_MS;

    // { list, stale }: the good entries of every chain; stale: the storage holds more than that. null: it cannot be read.
    function load() {
        let raw;
        try { raw = area().getItem(STORE_KEY); } catch (e) { return null; }
        if (raw == null) return { list: [], stale: false };
        let all = null;
        try { all = JSON.parse(raw); } catch (e) { /* damaged */ }
        const seen = new Set(), list = (Array.isArray(all) ? all : []).map(clean).filter(e => e && live(e.at) && !seen.has(e.id) && seen.add(e.id));
        const kept = newestOf(list);
        return { list: kept, stale: !Array.isArray(all) || kept.length !== all.length };
    }
    function save(list) {
        try { if (list.length) area().setItem(STORE_KEY, JSON.stringify(list)); else area().removeItem(STORE_KEY); return true; } catch (e) { return false; }
    }
    // The good entries of every chain; what is over or damaged is taken out. null while the chain is not known.
    function look() {
        const here = chain(), got = here && load();
        if (!got) return null;
        if (got.stale) save(got.list);
        return { here, list: got.list };
    }

    return {
        chain,
        // { genesis, rows } of a group on the connected chain, or null when that cannot be said now.
        read(group) { const got = look(); return got && { genesis: got.here, rows: got.list.filter(e => e.genesis === got.here && e.group === group) }; },
        // Stores an entry of the memory: its id, or null when there is no copy.
        put(group, { address, what, kind, at, nonce, hash, block, after }) {
            const got = look(), id = `${now().toString(36)}-${(++made).toString(36)}-${Math.random().toString(36).slice(2, 12).padEnd(6, '0')}`;
            const w = { ...what, ...(what.amount == null ? {} : { amount: plain(what.amount) }), ...(what.planck == null ? {} : { planck: String(what.planck) }) };
            const e = got && clean({ v: 1, id, genesis: got.here, group, address, what: w, kind, at, nonce, hash, block, after });
            if (!e || !live(at)) return null;
            return save(newestOf([...got.list, e]).sort((a, b) => a.at - b.at)) ? id : null;
        },
        // The memory ended it: also when the chain is not known at this moment, for its id is its own.
        remove(id) { const got = load(); if (got && got.list.some(e => e.id === id)) save(got.list.filter(e => e.id !== id)); },
        prune() { look(); }
    };
}
