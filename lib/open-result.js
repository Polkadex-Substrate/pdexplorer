// One memory of the transactions this page handed to the network and whose result nobody knows yet. It keeps a second one
// from going out by mistake while the first can still go through. No import, no page. Tested in test/open-result.test.js.
//
// What an entry keeps from the signed bytes: the account nonce (nonce), the hash, and block, its last block: a transaction
// with a mortal era can be included only in blocks below era.death(birth), and only while the nonce of the account is its
// own. So three reads of the final chain (readFinal) say what became of it:
//   used    the final nonce is past its own (sure: this one or another with its nonce is final), or its last block is final and
//           the nonce proves nothing. It can never be added later, and whether it was is not known
//   gone    its last block is final and the final nonce is still its own, and above 0: it is in no block and never will be, so no
//           fee was charged. An account that was emptied and filled again starts at 0 again, so a nonce of 0 or a lower one is
//           no proof. A transfer can empty its account, so there the search by hash must also have looked at every block it
//           could be in, and not have found it
//   open    neither, or the reads failed or were late (checked: false): it can still go through
//   landed  a transfer the search by hash found: it is in a block. Not that it succeeded.
// An entry with a last block ends by that height, never by the clock: when the chain stands still no clock is safe. One with a
// nonce and no last block (an immortal era, no block height) ends when its final nonce has passed. An entry of which nothing
// could be read, and a multisig, ends UNKNOWN_MS after it was made. A used one of the ledger stays, and refuses, until the page
// has read the amounts again (finish); a used or landed transfer is asked about for UNKNOWN_MS after it was proven.
// With a store (lib/open-result-store.js) every entry also has a copy in the browser, written in the same step and removed with
// the entry, so a reload or another tab finds it for 30 minutes after it was sent. What a page has once read it keeps as its own,
// also when the copy goes. It has no tracker, so the final chain ends it, or, without a last block, UNKNOWN_MS after it was sent.
// Without a store the memory is of this page alone. No text says that there is no earlier transaction.
// A group per call, `call:<hash of the outer call>`, is for the forms (lib/reviewed-call-submit.js): there only the same bytes
// from the same account count, so nothing is asked. It is looked for by hash like a transfer. Once it is known to be in a block
// or over, that is told at one press, and finish() ends it.

// {thing}: what it was and how much, "unstake of 50 PDEX", "transfer of 25 PDEX to X", "second of proposal 4" (gaps()).
export const OR_COPY = Object.freeze({
    'OR-10': 'An earlier {thing}, sent at {time}, has no known result yet. It can still go through.',
    'OR-10b': 'You seconded proposal {n} at {time} and the result is not known yet. It can still go through.',
    'OR-11': 'Nothing was signed now.',
    'OR-12': 'This can take until block {block}, about {minutes} at most. Press the button again to check.',
    'OR-12a': 'This can take until block {block}, about {minutes} at most.',
    'OR-12b': 'This page could not read when this ends, so it waits until the chain shows the result. From 30 minutes after it was sent, a reload of the page ends the wait, not the transaction: look at it first.',
    'OR-12c': 'This can take until block {block}, about {minutes} at most. This page keeps checking.',
    'OR-13': 'The check did not get an answer from the chain. Try again in a moment.',
    'OR-14': 'An earlier {thing} is settled: it went through, or another transaction took its place. The amounts here were read from the chain again. Check them before you sign.',
    'OR-14b': 'An earlier {thing} is settled, but the amounts here are old and could not be read again. Reload the page. Nothing can be signed until then.',
    // Past its last block, but the nonce does not say that another one took its place: it may just have ended.
    'OR-14c': 'An earlier {thing} is over: it went through, or it can no longer go through. The amounts here were read from the chain again. Check them before you sign.',
    'OR-15': 'Your {thing}, sent at {time}, did not go through and can no longer go through. No fee was charged for it.',
    // A node reported a problem, and another node may still have it: the words of the status card, "Not confirmed", for every end that leads here.
    'OR-16': 'Your {thing}, sent at {time}, was not confirmed. One node reported a problem with it. Other nodes may still hold it, so it can still go through.',
    'OR-17': 'Your earlier second of this proposal is settled. Check whether your account is already in its list of seconds before you second it again.',
    'OR-20': 'You sent {amount} PDEX to {to} at {time} and the result is not known yet. To avoid paying twice, it cannot be sent again yet.',
    'OR-21': 'Your transfer of {amount} PDEX to {to}, sent at {time}, was not confirmed. One node reported a problem with it. Other nodes may still hold it, so it can still go through.',
    'OR-21b': 'To avoid paying twice, it cannot be sent again yet.',
    'OR-22': 'Your transfer of {amount} PDEX to {to}, sent at {time}, is in block {block}. Its page shows whether it succeeded.',
    'OR-23': 'Your transfer of {amount} PDEX to {to}, sent at {time}, is settled: it went through, or another transaction took its place. This page did not find it in the newest blocks. Check your account before you send again.',
    'OR-23b': 'Your transfer of {amount} PDEX to {to}, sent at {time}, is over: it went through, or it can no longer go through. This page did not find it in the newest blocks. Check your account before you send again.',
    'OR-23c': 'Your transfer of {amount} PDEX to {to}, sent at {time}, is over: it went through, or it can no longer go through. The search for it got no answer. Check your account before you send again.',
    'OR-24': 'Open the earlier transfer',
    'OR-30': 'Send this one as well?',
    'OR-31': 'An earlier transfer of {amount} PDEX to {to}, sent at {time}, has no known result yet. It can still go through. If you continue, both can be paid.',
    'OR-31b': 'If you continue, both can be paid.',
    'OR-32': 'Go back',
    'OR-33': 'Send this one as well',
    'OR-34': 'Send the same transfer again?',
    'OR-34b': 'Send it a second time',
    'OR-40': 'Your approval for the {thing} is recorded. Nothing has moved yet. It runs when enough signers approve.',
    'OR-60': 'Another {noun} from this account was handed to the network a moment ago. This one was not sent. Your signature was not used.',
    // The forms: the same transaction, byte for byte. OR-11 and OR-73 follow OR-71 and OR-72.
    'OR-70': 'You already sent exactly this at {time} and the result is not known yet. It can still go through, so it is not sent a second time.',
    'OR-71': 'You already sent exactly this at {time}. It is in block {block}. Its page shows whether it succeeded.',
    'OR-72': 'You already sent exactly this at {time}. It is over: it went through, or it can no longer go through. Look at your account first.',
    'OR-73': 'Press the button again to send another one.'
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
// The tracker ended it as failed while the entry stays: its words are then OR-16 and OR-21.
export const saidFailed = (stage, key) => stage === 'failed' && NOT_PROVEN.has(key);

// The newest block of the page, for height(): null when it is older than HEAD_MS (a sleeping tab, a lost link), because the
// last block of a transaction read from an old height would come too early.
export const HEAD_MS = 60_000;
export const HEAD_OLD_MS = 24_000;   // two block times: old(), its last block then gets one period more
export function createPageHead({ now = Date.now } = {}) {
    let n = null, at = 0;
    return { seen(number) { n = number; at = now(); }, height: () => (n != null && now() - at < HEAD_MS ? n : null), old: () => n == null || now() - at > HEAD_OLD_MS };
}

const whole = (v) => { const n = /^\d+$/.test(String(v)) ? Number(String(v)) : NaN; return Number.isSafeInteger(n) ? n : null; };
const or = (make, other) => { try { return make(); } catch (e) { return other; } };

// The block from which on it can no longer be included, never too early. A transaction is born at a block the network had while
// it was signed: after from, the height of the page when the attempt began, less what a page or a final block lags; and not
// after at, the height at the hand over, plus LAG. The latest such block with the phase of the era is taken, or the next one
// when that is older than the attempt. more: at is old. Then, and for a period under 32, one period is added.
export const LAG = 8;
function lastBlock(era, from, at, more) {
    const h = whole(at), first = whole(from) || h;
    if (!h || !era || era.isMortalEra !== true) return null;
    const m = era.asMortalEra, period = whole(m.period), phase = whole(m.phase);
    if (!period || phase == null || h < phase || whole(m.death(h)) !== whole(m.birth(h)) + period) return null;
    let birth = h + LAG - ((h + LAG - phase) % period);
    if (birth <= first - period / 2) birth += period;
    return birth + period * (more || period < 32 ? 2 : 1);
}

// { nonce, hash, block, after } of the signed extrinsic as it is sent, also when the wallet gave the whole transaction back.
// after: the first block it can be in.
function facts(signed, from, height, old) {
    const after = whole(height) ? Math.max(whole(height) - LAG, 0) : null;
    if (!signed || signed.isSigned === false) return { nonce: null, hash: null, block: null, after };
    const nonce = or(() => whole(signed.nonce), null);
    const text = or(() => String(signed.hash && typeof signed.hash.toHex === 'function' ? signed.hash.toHex() : signed.hash), '');
    const hash = /^0x[0-9a-f]{64}$/i.test(text) ? text : null;
    return { nonce, hash, block: nonce == null || !hash ? null : or(() => lastBlock(signed.era, from, height, old), null), after };
}

// The entries of one group: { address, what, kind, at, nonce, hash, block }; one of Stake again has action, amount and
// words() in place of what. kind: 'sent', 'proposal' (a multisig approval that
// is recorded) or 'review' (a multisig signature nobody knows the result of). Stake again puts its own entries in here too.
// final: the final chain is read for them (createOpenResults), so a nonce is enough to end one. old(): height() is behind.
// store, group: where the copies are (lib/open-result-store.js), or no store.
export function createOpenList({ now = Date.now, height = () => null, old = () => false, final = false, store = null, group = '' } = {}) {
    let all = [];
    const copies = new Map(), over = new Set();   // id of a copy -> its entry; the ids this page has ended
    const chains = new WeakMap(), taken = new WeakSet();   // entry -> the chain it was sent on; the entries read from the store
    const here = () => (store ? store.chain() : null);
    function drop(x) {
        all = all.filter(y => y !== x);
        for (const [id, y] of copies) if (y === x) { copies.delete(id); over.add(id); store.remove(id); }
    }
    // What another page stored comes in and stays. That a copy is gone proves nothing (Reset, cleared site data, the limit).
    function sync() {
        const seen = store && store.read(group);
        if (!seen) return;
        for (const { id, address, what, kind, at, nonce, hash, block, after } of seen.rows) {
            if (copies.has(id) || over.has(id)) continue;
            const x = { address, what: what.action === 'Stake again' && what.amount ? { ...what, amount: figure(what.amount) } : what, kind, at, nonce, hash, block, after };
            // Its page put it back, out of its block again: the same transaction under a new id counts once.
            const known = hash && all.find(y => taken.has(y) && JSON.stringify([y.hash, y.address, y.at, y.what]) === JSON.stringify([hash, address, at, x.what]));
            copies.set(id, known || x);
            if (known) continue;
            all.push(x); taken.add(x); chains.set(x, seen.genesis);
        }
    }
    function copy(x) {
        const what = x.what || { action: x.action, amount: x.amount == null ? null : String(x.amount).replace(/,/g, '') };
        const id = store && store.put(group, { ...x, what });
        if (id) copies.set(id, x);
    }
    // It has a nonce and no last block: no time and no block can be named for its end.
    const endless = (x) => final && x.kind === 'sent' && x.nonce != null && x.block == null;
    const lives = (x) => (x.until != null ? now() < x.until : x.proven || x.block != null || (endless(x) && !taken.has(x)) || now() - x.at < UNKNOWN_MS);
    // An entry of another chain does not count here, and the final chain here says nothing about it.
    const counts = (x) => { const its = chains.get(x), at = its && here(); return !at || at === its; };
    return {
        entries() { sync(); for (const x of all) if (!lives(x)) drop(x); return all.filter(counts); },
        // The time it was sent stays, also when it comes back out of a block.
        put(x) { if (!x.ended && !all.includes(x)) { if (!x.at) x.at = now(); if (here() && !chains.has(x)) chains.set(x, here()); all.push(x); copy(x); } },
        start(x) { x.from = or(height, null); },   // the attempt begins: nothing is signed yet
        sign(x, signed) { Object.assign(x, facts(signed, x.from, or(height, null), or(old, true))); },
        endless, drop,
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
    const m = /^\+?(\d*)(?:\.(\d*))?$/.exec(String(what.amount).trim());
    return m && (m[1] || m[2]) ? BigInt(m[1] || '0') * 10n ** 12n + BigInt((m[2] || '').padEnd(12, '0').slice(0, 12)) : null;
}

const two = (n) => String(n).padStart(2, '0');
const clock = (at) => { const d = new Date(at); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
const grouped = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const figure = (t) => String(t).replace(/^\+/, '').replace(/^\d+/, grouped);   // the grouping of lib/wallet-safety.js planckToPdexGrouped
const short = (a) => (String(a).length > 12 ? `${String(a).slice(0, 6)}...${String(a).slice(-4)}` : String(a));
const NOUN = { Transfer: 'transfer', Stake: 'stake', Unstake: 'unstake', Second: 'second', Call: 'copy of this transaction' };   // Stake again is the name of a button
function gaps(x) {
    const w = x.what || { action: x.action, amount: x.amount }, noun = NOUN[w.action] || w.action, to = w.to && short(w.to);
    const amount = w.amount == null ? w.amount : figure(w.amount);   // for the eye only: what is kept and compared stays as it was typed
    const thing = w.n != null ? `${noun} of proposal ${w.n}` : w.amount == null ? noun : `${noun} of ${amount} PDEX${to ? ` to ${to}` : ''}`;
    return { ...w, amount, noun, thing, time: clock(x.at), to };
}

// The words for an entry of the ledger or of a multisig, without what the chain said. Used by Stake again too.
export const openWords = (x) => (x.proven ? openCopy('OR-14b', gaps(x))
    : openCopy(x.kind === 'proposal' ? 'OR-40' : x.failed ? 'OR-16' : gaps(x).n != null ? 'OR-10b' : 'OR-10', gaps(x)) + (x.endless ? ` ${openCopy('OR-12b')}` : ''));

// The group of a transaction of a form. { action: 'Call' } is all that is kept of what it was.
const CALL_GROUP = /^call:0x[0-9a-f]{64}$/;

const LATE = {};

// same(a, b): one account in two address formats is the same. height(): the newest block number of the page, or null when it
// has none. old(): that height is older than two block times. read(address): { height, nonce } of the final chain, as readFinal gives it.
// store: the copies in the browser (lib/open-result-store.js), or null. lookup(hash): the server's search, { found: true, block } or { found: false, fromBlock, toBlock }, the newest and the oldest block it looked at. Groups: 'send', 'ledger', 'second:<index>' and 'call:<hash>'.
export function createOpenResults({ same = (a, b) => a === b, now = Date.now, height = () => null, old = () => false, read, lookup = async () => null, blockMs = 12_000, store = null } = {}) {
    const lists = new Map();
    const list = (group) => { if (!lists.has(group)) lists.set(group, createOpenList({ now, height, old, final: true, store, group })); return lists.get(group); };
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
        if (!group || !address || !what || !what.action || (CALL_GROUP.test(group) ? what.action !== 'Call' : !what.amount && what.n == null) || (group === 'send' && !what.to)) throw new Error('An attempt needs a group, an account, an action, an amount or a proposal and, for a transfer, the recipient.');
        const mine = list(group), answered = [].concat(over || []);
        const x = { address, what: { ...what }, kind: 'sent', at: 0, nonce: null, hash: null, block: null };
        mine.start(x);
        let was = false, closed = false;
        // It goes to the network now. No await between looking and putting: the second of two attempts always finds the first.
        function handed(signed) {
            if (closed) throw Object.assign(new Error('This request has ended. Nothing was sent.'), { preflight: true });
            const others = mine.entries().filter(y => y !== x && same(y.address, address)), other = others.find(y => holds(y, group, x.what, answered));
            if (other) throw Object.assign(new Error(other.proven && group === 'ledger' ? openWords(other) : openCopy('OR-60', gaps(other))), { preflight: true, held: true });   // held: two at once, for the look of a form's line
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
    // gone, and used of a proposal, end the entry: they are reported once. What is proven is not read from the chain again.
    async function state(address, group, what = null) {
        const call = CALL_GROUP.test(group), byHash = group === 'send' || call;   // looked for by its hash
        const mine = list(group), asked = mine.entries().filter(x => same(x.address, address));
        if (!asked.length) return [];
        let timer;
        const late = new Promise(resolve => { timer = setTimeout(() => resolve(LATE), LIMIT_MS); });
        const inTime = (make) => Promise.race([Promise.resolve().then(make).catch(() => LATE), late]);
        try {
            const chain = asked.some(x => x.nonce != null && !x.proven) ? await inTime(() => read(address)) : null;
            const ok = !!chain && chain !== LATE && whole(chain.height) != null && whole(chain.nonce) != null;
            const results = await Promise.all(asked.map(async (x) => {
                const r = { entry: x, state: 'open', checked: !!x.proven || x.nonce == null || ok, block: x.block, left: null, press: null, sure: !!x.sure, searched: !!x.searched };
                if (x.landed != null) return { ...r, state: 'landed', checked: true, block: x.landed };
                if (x.proven) r.state = 'used';
                else if (ok && x.nonce != null) {
                    r.sure = chain.nonce > x.nonce;
                    if (r.sure) r.state = 'used';
                    else if (x.block != null && chain.height >= x.block) r.state = chain.nonce === x.nonce && x.nonce > 0 ? 'gone' : 'used';
                }
                if (r.state === 'open' && x.block != null) { const from = ok ? chain.height : whole(or(height, null)); r.left = from == null ? null : Math.max(x.block - from, 0); }
                if (byHash && r.state !== 'open' && !(x.proven && what && !samePayment(x.what, what))) {
                    const hit = x.hash ? await inTime(() => lookup(x.hash)) : null, answer = hit && hit !== LATE ? hit : {};
                    if (answer.found === true && whole(answer.block) != null) { r.state = 'landed'; r.block = whole(answer.block); }
                    if (answer.found === false) r.searched = true;
                    const everywhere = answer.found === false && x.after != null && x.block != null && whole(answer.toBlock) != null && whole(answer.toBlock) <= x.after && whole(answer.fromBlock) >= x.block - 1;
                    if (r.state === 'gone' && !everywhere) r.state = 'used';
                }
                return r;
            }));
            const still = mine.entries();
            return results.filter(r => still.includes(r.entry)).map(r => {
                const x = r.entry, again = group !== 'send' || !what ? null : samePayment(x.what, what);
                if (r.state === 'gone' || (r.state === 'used' && !byHash && group !== 'ledger')) mine.end(x);
                else if (r.state !== 'open') {
                    if (!x.proven && byHash) x.until = now() + UNKNOWN_MS;
                    Object.assign(x, { proven: true, sure: r.sure, searched: r.searched });
                    if (r.state === 'landed') x.landed = r.block;
                }
                if (r.state === 'used' && group === 'ledger') r.press = 'refuse';
                else if (r.state === 'open') r.press = group !== 'send' ? 'refuse' : again == null ? null : again ? 'refuse' : 'ask';
                else if (x.proven && again) r.press = 'ask';
                else if (x.proven && call) r.press = 'refuse';
                return r;
            });
        } finally { clearTimeout(timer); }
    }

    // The amounts of the page were read from the chain again: the used ones of the ledger in these results of state() are over.
    // Of a call group: the person was told.
    function finish(rows, group = 'ledger') { for (const { entry: x } of rows) if (x.proven && list(group).entries().includes(x)) list(group).end(x); }

    // The note for an entry and what state() said about it; pressed: true adds that nothing was signed. fresh: false when the
    // amounts of the page could not be read again. keeps: true for a note that checks by itself (lib/open-result-view.js).
    function text(x, { state: name = 'open', checked = true, block = null, left = null, pressed = false, fresh = true, sure = false, searched = false, keeps = false } = {}) {
        const w = gaps(x);
        const call = !!x.what && x.what.action === 'Call';
        if (call && (name === 'landed' || name === 'used')) return `${openCopy(name === 'landed' ? 'OR-71' : 'OR-72', { ...w, block: grouped(block) })} ${openCopy('OR-11')} ${openCopy('OR-73')}`;
        if (name === 'gone') return openCopy('OR-15', w);
        if (name === 'landed') return openCopy('OR-22', { ...w, block: grouped(block) });
        if (name === 'used' && w.to) return openCopy(!searched ? 'OR-23c' : sure ? 'OR-23' : 'OR-23b', w);
        if (name === 'used') {
            const second = w.n != null, said = openCopy(second ? 'OR-17' : !fresh ? 'OR-14b' : sure ? 'OR-14' : 'OR-14c', w);
            return pressed && (second || fresh) ? `${said} ${openCopy('OR-11')}` : said;
        }
        const pay = x.kind === 'sent' && x.what && x.what.to, endless = list(pay ? 'send' : 'ledger').endless(x);
        const lines = call ? [openCopy('OR-70', w)] : x.words && !endless ? [x.words()] : !pay ? [openWords(x)] : x.failed ? [openCopy('OR-21', w), openCopy('OR-21b')] : [openCopy('OR-20', w)];
        if (endless) lines.push(openCopy('OR-12b'));
        if (x.what && x.block != null && left != null) {
            const n = Math.max(1, Math.ceil(left * blockMs / 60_000));
            lines.push(openCopy(!checked ? 'OR-12a' : keeps ? 'OR-12c' : 'OR-12', { block: grouped(x.block), minutes: `${n} ${n === 1 ? 'minute' : 'minutes'}` }));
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

    return { attempt, state, finish, list, text, question };
}
