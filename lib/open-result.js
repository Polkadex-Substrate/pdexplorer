// One memory of the transactions this page handed to the network and whose result nobody knows yet. It keeps a second one
// from going out by mistake while the first can still go through. No import, no page. Tested in test/open-result.test.js.
//
// What an entry keeps from the signed bytes: the account nonce (nonce), the hash, and block, its last block: a transaction
// with a mortal era can be included only in blocks below era.death(birth), and only while the nonce of the account is its
// own. So three reads of the final chain (readFinal) say what became of it:
//   used    the final nonce is past its own: this one or another with its nonce is final, it can never be added later
//   gone    not past it, and the last block is final: it is in no final block and never will be, so no fee was charged
//   open    neither, or the reads failed or were late (checked: false): it can still go through
//   landed  used, and the search by hash found it: it is in a block. Not that it succeeded. Transfers only.
// An entry with a last block ends by that height, never by the clock: when the chain stands still no clock is safe. An entry
// without one (an immortal era, a multisig, a height or bytes that could not be read) ends UNKNOWN_MS after it was made.
// The memory is of this page: a reload loses it, and no text says that there is no earlier transaction.

export const OR_COPY = Object.freeze({
    'OR-10': 'An earlier {action} of {amount} PDEX, sent at {time}, has no known result yet. It can still go through.',
    'OR-11': 'Nothing was signed now.',
    'OR-12': 'It can go through until block {block}, about {minutes} from now. Press the button again then and this page checks the chain.',
    'OR-13': 'The check did not get an answer from the chain. Try again in a moment.',
    'OR-14': 'An earlier {action} of {amount} PDEX is no longer waiting. The amounts here were read from the chain again. Check them before you sign.',
    'OR-14b': 'An earlier {action} of {amount} PDEX is no longer waiting, but the amounts here could not be read again. Reload the page before you sign.',
    'OR-15': 'Your {action} of {amount} PDEX, sent at {time}, did not go through and can no longer go through. No fee was charged for it.',
    // A node said that it failed, and another node may still have it: true beside the status card that says so.
    'OR-16': 'The node of this page took your {action} of {amount} PDEX, sent at {time}, and reported that it failed. Another node can still add it to a block.',
    'OR-17': 'An earlier {action} of {amount} PDEX is no longer waiting. Look at the seconds of this proposal before you second it again.',
    'OR-20': 'You sent {amount} PDEX to {to} at {time} and the result is not known yet. To avoid paying twice, the same transfer cannot be sent again while it can still go through.',
    'OR-21': 'The node of this page took your transfer of {amount} PDEX to {to}, sent at {time}, and reported that it failed. Another node can still add it to a block.',
    'OR-21b': 'To avoid paying twice, the same transfer cannot be sent again while it can still go through.',
    'OR-22': 'Your transfer of {amount} PDEX to {to}, sent at {time}, is in block {block}.',
    'OR-23': 'Your transfer of {amount} PDEX to {to}, sent at {time}, is no longer waiting. This page did not find it in the newest blocks. Look at it before you send again.',
    'OR-24': 'Open the earlier transfer',
    'OR-30': 'Send this one as well?',
    'OR-31': 'An earlier transfer of {amount} PDEX to {to}, sent at {time}, has no known result yet. It can still go through. If you continue, both can be paid.',
    'OR-31b': 'If you continue, both can be paid.',
    'OR-32': 'Go back',
    'OR-33': 'Send this one as well',
    'OR-34': 'Send the same transfer again?',
    'OR-34b': 'Send it again',
    'OR-40': 'Your approval for {action} of {amount} PDEX is recorded. Nothing has moved yet. It runs when enough signers approve.',
    'OR-60': 'Another {action} from this account was handed to the network a moment ago. This one was not sent.'
});

// A text with every {gap} filled; a missing value is an error, never a gap on the page.
export function openCopy(id, params = {}) {
    const t = OR_COPY[id];
    if (t == null) throw new Error(`No open result text ${id}.`);
    return t.replace(/\{(\w+)\}/g, (m, k) => {
        if (params[k] == null || params[k] === '') throw new Error(`The open result text ${id} needs ${k}.`);
        return String(params[k]);
    });
}

export const LIMIT_MS = 8000;            // all reads of one check together
export const UNKNOWN_MS = 30 * 60_000;   // only for an entry without a last block

// Stages after which nobody knows yet whether it went through (lib/tx-status.js), also when the connection was lost.
export const RESULT_UNKNOWN = new Set(['waiting', 'unconfirmed', 'processed', 'unverified', 'stalled', 'resent']);
export const RUNNING = new Set(['signing', 'broadcast']);
// Ends the tracker calls failed that do not prove it: a pool of one node gave it up (Dropped, Invalid, Usurped), its block was
// not final in time, or the answer to the hand over was "known already", "banned for now" or not readable. Another node can
// have the same bytes, so only the last block or the nonce ends these. Not here: a failure in a block (a known result), and
// bytes the node refused at its door (pool.Payment, pool.BadProof, pool.Validation), which it never passed on.
const NOT_PROVEN = new Set(['pool.Dropped', 'pool.Invalid', 'pool.Usurped', 'pool.FinalityTimeout', 'pool.Nonce', 'error', 'unknown']);
export const isLost = (stage, key) => RESULT_UNKNOWN.has(stage) || /^net\./.test(key || '') || NOT_PROVEN.has(key);
// The card says failed while the entry stays: its words are then OR-16 and OR-21.
export const saidFailed = (stage, key) => stage === 'failed' && NOT_PROVEN.has(key);

// The newest block of the page, for height(): null when it is older than HEAD_MS (a sleeping tab, a lost link), because the
// last block of a transaction read from an old height would come too early.
export const HEAD_MS = 60_000;
export function createPageHead({ now = Date.now } = {}) {
    let n = null, at = 0;
    return { seen(number) { n = number; at = now(); }, height: () => (n != null && now() - at < HEAD_MS ? n : null) };
}

const whole = (v) => { const n = /^\d+$/.test(String(v)) ? Number(String(v)) : NaN; return Number.isSafeInteger(n) ? n : null; };
const or = (make, other) => { try { return make(); } catch (e) { return other; } };

// The block from which on it can no longer be included. height: the newest block the page has. It may lag a little behind
// the block the transaction was signed on; then the era of the height is the one before, which would end too early. A height
// in the second half of an era can mean that, or a signature that took long, so there the end of the next era is taken.
function lastBlock(era, height) {
    const h = whole(height);
    if (!h || !era || era.isMortalEra !== true) return null;
    const m = era.asMortalEra, period = whole(m.period), phase = whole(m.phase);
    if (!period || phase == null || h < phase) return null;
    const birth = whole(m.birth(h)), death = whole(m.death(h));
    if (birth == null || birth > h || death !== birth + period || death <= h) return null;
    return (h - birth) * 2 < period ? death : death + period;
}

// { nonce, hash, block } of the signed extrinsic as it is sent, also when the wallet gave the whole transaction back.
function facts(signed, height) {
    if (!signed || signed.isSigned === false) return { nonce: null, hash: null, block: null };
    const nonce = or(() => whole(signed.nonce), null);
    const text = or(() => String(signed.hash && typeof signed.hash.toHex === 'function' ? signed.hash.toHex() : signed.hash), '');
    const hash = /^0x[0-9a-f]{64}$/i.test(text) ? text : null;
    return { nonce, hash, block: nonce == null || !hash ? null : or(() => lastBlock(signed.era, height), null) };
}

// The entries of one group: { address, what, kind, at, nonce, hash, block }; one of Stake again has action, amount and
// words() in place of what. kind: 'sent', 'proposal' (a multisig approval that
// is recorded) or 'review' (a multisig signature nobody knows the result of). Stake again puts its own entries in here too.
export function createOpenList({ now = Date.now, height = () => null } = {}) {
    let all = [];
    const drop = (x) => { all = all.filter(y => y !== x); };
    return {
        entries() { all = all.filter(x => x.block != null || now() - x.at < UNKNOWN_MS); return all.slice(); },
        put(x) { if (!x.ended && !all.includes(x)) { x.at = now(); all.push(x); } },
        sign(x, signed) { Object.assign(x, facts(signed, or(height, null))); },
        drop,
        end(x) { x.ended = true; drop(x); }   // answered: a late word of the tracker does not bring it back
    };
}

// What the final chain says about an account: never the best head, a reorg could undo that answer.
export async function readFinal(api, address) {
    const hash = await api.rpc.chain.getFinalizedHead();
    const [header, account] = await Promise.all([api.rpc.chain.getHeader(hash), api.at(hash).then(at => at.query.system.account(address))]);
    return { height: whole(header.number), nonce: whole(account.nonce) };
}

// A typed PDEX amount as lib/wallet-safety.js pdexToPlanck takes it for the call: decimals after the 12th are cut off.
function planckOf(what) {
    if (what.planck != null) return or(() => BigInt(what.planck), null);
    const m = /^(\d*)(?:\.(\d*))?$/.exec(String(what.amount).trim());
    return m && (m[1] || m[2]) ? BigInt(m[1] || '0') * 10n ** 12n + BigInt((m[2] || '').padEnd(12, '0').slice(0, 12)) : null;
}

const two = (n) => String(n).padStart(2, '0');
const clock = (at) => { const d = new Date(at); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
const grouped = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const short = (a) => (String(a).length > 12 ? `${String(a).slice(0, 6)}...${String(a).slice(-4)}` : String(a));
const gaps = (x) => { const w = x.what || { action: x.action, amount: x.amount }; return { ...w, time: clock(x.at), to: w.to && short(w.to) }; };

// The words for an entry of the ledger or of a multisig, without what the chain said. Used by Stake again too.
export const openWords = (x) => openCopy(x.kind === 'proposal' ? 'OR-40' : x.failed ? 'OR-16' : 'OR-10', gaps(x));

const LATE = {};

// same(a, b): one account in two address formats is the same. height(): the newest block number of the page, or null when it
// has none. read(address): { height, nonce } of the final chain, as readFinal gives it. lookup(hash): { found, block } of the
// server's search. Groups: 'send', 'ledger' and 'second:<index>'.
export function createOpenResults({ same = (a, b) => a === b, now = Date.now, height = () => null, read, lookup = async () => null, blockMs = 12_000 } = {}) {
    const lists = new Map();
    const list = (group) => { if (!lists.has(group)) lists.set(group, createOpenList({ now, height })); return lists.get(group); };
    // The same payment: the same account and the same planck. An amount that cannot be read counts as the same one.
    const samePayment = (a, b) => { const p = planckOf(a), q = planckOf(b); return same(a.to, b.to) && (p == null || q == null || p === q); };

    // May what be handed over while x is there? over: the entries the person was asked about and answered. An open entry of
    // the ledger, and the same payment while it is open, cannot be answered away.
    function holds(x, group, what, over) {
        if (group !== 'send') return true;
        if (samePayment(x.what, what)) return !(x.proven && over.includes(x));
        return !x.proven && !over.includes(x);
    }

    // One attempt to send. wrap() gives the callbacks for submitSignedTx; what the caller gave runs inside them as before.
    function attempt({ group, address, what, over = [] }) {
        if (!group || !address || !what || !what.action || !what.amount || (group === 'send' && !what.to)) throw new Error('An attempt needs a group, an account, an action, an amount and, for a transfer, the recipient.');
        const mine = list(group), answered = [].concat(over || []);
        const x = { address, what: { ...what }, kind: 'sent', at: 0, nonce: null, hash: null, block: null };
        let was = false, closed = false;
        // It goes to the network now. No await between looking and putting: the second of two attempts always finds the first.
        function handed(signed) {
            if (closed) throw Object.assign(new Error('This request has ended. Nothing was sent.'), { preflight: true });
            const others = mine.entries().filter(y => y !== x && same(y.address, address)), other = others.find(y => holds(y, group, x.what, answered));
            if (other) throw Object.assign(new Error(openCopy('OR-60', gaps(other))), { preflight: true });
            for (const y of others) if (y.proven && answered.includes(y)) mine.end(y);
            mine.sign(x, signed);
            was = true;
            mine.put(x);
        }
        // As Stake again does it (lib/restake.js): before the hand over nothing stays behind; after it only a known result ends it.
        function stage(name, key) {
            if (!was) { if (!RUNNING.has(name)) closed = true; return; }
            if (name === 'broadcast' || isLost(name, key)) { x.failed = saidFailed(name, key); mine.put(x); }
            else if (!RUNNING.has(name)) mine.drop(x);
        }
        return { entry: x, wrap: ({ beforeBroadcast, onStage, onMultisigEnd } = {}) => ({
            async beforeBroadcast(signed) { if (beforeBroadcast) await beforeBroadcast(signed); handed(signed); },
            onStage(name, model) { stage(name, model && model.key); if (onStage) return onStage(name, model); },
            // A recorded approval can still run. Closed with a text: a signature was sent and nobody knows what it did.
            onMultisigEnd(outcome, info) {
                const kind = outcome === 'approved' ? 'proposal' : outcome === 'closed' && info && info.text ? 'review' : null;
                if (kind) mine.put({ ...x, kind });
                if (onMultisigEnd) return onMultisigEnd(outcome, info);
            }
        }) };
    }

    // What became of the entries of an account: [{ entry, state, checked, block, left, press }]. block: the last block, or the
    // block it landed in; left: the blocks until the last one. press, for what is about to be signed: 'refuse', 'ask' or null.
    // gone, and used outside of Send, end the entry: they are reported once.
    async function state(address, group, what = null) {
        const mine = list(group), asked = mine.entries().filter(x => same(x.address, address));
        if (!asked.length) return [];
        let timer;
        const late = new Promise(resolve => { timer = setTimeout(() => resolve(LATE), LIMIT_MS); });
        const inTime = (make) => Promise.race([Promise.resolve().then(make).catch(() => LATE), late]);
        try {
            const chain = asked.some(x => x.nonce != null) ? await inTime(() => read(address)) : null;
            const ok = !!chain && chain !== LATE && whole(chain.height) != null && whole(chain.nonce) != null;
            const results = await Promise.all(asked.map(async (x) => {
                const send = group === 'send', r = { entry: x, state: 'open', checked: x.nonce == null || ok, block: x.block, left: null, press: null };
                if (x.landed != null) return { ...r, state: 'landed', checked: true, block: x.landed };
                if (x.proven) r.state = 'used';
                else if (ok && x.nonce != null) {
                    const past = x.block != null && chain.height >= x.block;
                    if (chain.nonce > x.nonce) r.state = 'used';
                    // A transfer can empty its account; the account is then removed and its nonce starts at 0 again. So a
                    // final nonce of 0 does not prove that the transfer did not go through, only that it no longer can.
                    else if (past) r.state = send && chain.nonce === 0 ? 'used' : 'gone';
                }
                if (r.state === 'open' && x.block != null) { const from = ok ? chain.height : whole(or(height, null)); r.left = from == null ? null : Math.max(x.block - from, 0); }
                if (r.state === 'used' && send && x.hash) {
                    const hit = await inTime(() => lookup(x.hash));
                    if (hit && hit !== LATE && hit.found === true && whole(hit.block) != null) { r.state = 'landed'; r.block = whole(hit.block); }
                }
                return r;
            }));
            const still = mine.entries();
            return results.filter(r => still.includes(r.entry)).map(r => {
                const x = r.entry, again = group !== 'send' || !what ? null : samePayment(x.what, what);
                if (r.state === 'gone' || (r.state === 'used' && group !== 'send')) mine.end(x);
                else if (r.state !== 'open') { x.proven = true; if (r.state === 'landed') x.landed = r.block; }
                if (r.state === 'open') r.press = group !== 'send' ? 'refuse' : again == null ? null : again ? 'refuse' : 'ask';
                else if (x.proven && again) r.press = 'ask';
                return r;
            });
        } finally { clearTimeout(timer); }
    }

    // The note for an entry and what state() said about it; pressed: true adds that nothing was signed. fresh: false when the
    // amounts of the page could not be read again.
    function text(x, { state: name = 'open', checked = true, block = null, left = null, pressed = false, fresh = true } = {}) {
        if (name === 'gone') return openCopy('OR-15', gaps(x));
        if (name === 'used' && !gaps(x).to) {
            const said = openCopy(gaps(x).action === 'Second' ? 'OR-17' : fresh ? 'OR-14' : 'OR-14b', gaps(x));
            return pressed ? `${said} ${openCopy('OR-11')}` : said;
        }
        if (name === 'landed') return openCopy('OR-22', { ...gaps(x), block: grouped(block) });
        if (name === 'used') return openCopy('OR-23', gaps(x));
        const pay = x.kind === 'sent' && x.what && x.what.to;
        const lines = x.words ? [x.words()] : !pay ? [openWords(x)] : x.failed ? [openCopy('OR-21', gaps(x)), openCopy('OR-21b')] : [openCopy('OR-20', gaps(x))];
        if (x.what && x.block != null && left != null) {
            const n = Math.max(1, Math.ceil(left * blockMs / 60_000));
            lines.push(openCopy('OR-12', { block: grouped(x.block), minutes: `${n} ${n === 1 ? 'minute' : 'minutes'}` }));
        }
        if (!checked) lines.push(openCopy('OR-13'));
        if (pressed) lines.push(openCopy('OR-11'));
        return lines.join(' ');
    }

    // The question before another transfer goes out, for a result of state() whose press is 'ask'.
    function question(x, result = {}) {
        const open = !result.state || result.state === 'open';
        return { title: openCopy(open ? 'OR-30' : 'OR-34'), body: !open ? text(x, result) : x.kind === 'sent' && x.failed ? `${openCopy('OR-21', gaps(x))} ${openCopy('OR-31b')}` : openCopy('OR-31', gaps(x)), back: openCopy('OR-32'), go: openCopy(open ? 'OR-33' : 'OR-34b') };
    }

    return { attempt, state, list, text, question };
}
