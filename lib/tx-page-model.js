// What the transaction page says about one transaction, worked out from the one
// answer of /api/extrinsic/:block/:txHash. Pure: no page, no network, no clock.
//
// The rules (docs/UX-RULES.md, "Money and signing"):
//   - what moved, from whom and to whom comes from the transfer EVENTS; the call
//     only says what was requested, and the label says which one is shown;
//   - a result the events do not prove is never a success: it is "Result not known";
//   - one result for the reader: an inner call that failed counts, although the
//     chain marks the transaction itself a success;
//   - a call whose events do not fit what is known here gets the general form.
// Amounts are BigInt all the way, never a Number.
//
// Every text is plain text, also names and symbols somebody else chose: the page
// must escape what it writes into markup.

import { decodeDispatchError, feeText, formatPlanck } from './tx-status.js';
import { assetIdOf } from './call-tree.js';

const SITE = 'Polkadex Explorer';
const COLLECTIVE = /^(council|technicalCommittee|councilCollective|generalCouncil)$/;

const CHIPS = {
    succeeded: { text: 'Succeeded', tone: 'green', icon: 'check' },
    failed: { text: 'Failed', tone: 'red', icon: 'x' },
    partly: { text: 'Partly done', tone: 'amber', icon: 'warning' },
    callFailed: { text: 'Call failed', tone: 'red', icon: 'x' },
    approved: { text: 'Approval recorded', tone: 'neutral', icon: 'clock' },
    unknown: { text: 'Result not known', tone: 'neutral', icon: 'info' }
};
const ACTION_CHIPS = {
    ran: { text: 'Ran', tone: 'green', icon: 'check' }, failed: { text: 'Failed', tone: 'red', icon: 'x' },
    partly: CHIPS.partly, approved: CHIPS.approved,
    notRun: { text: 'Did not run', tone: 'neutral', icon: 'x' }, unknown: { text: 'Not known', tone: 'neutral', icon: 'info' }
};
const FINAL = { state: 'final', chip: { text: 'Final', tone: 'neutral', icon: 'lock' }, line: null };
const NOT_FINAL = { state: 'notFinal', chip: { text: 'Not final yet', tone: 'amber', icon: 'clock' },
    line: 'A block is usually final within a minute. Until then it can still be replaced. Reload the page to check.' };

// Calls with a short name and one plain sentence. A name can count the call's list.
const many = (one, more) => (n) => (n === 1 ? one : n > 1 ? more.replace('%', String(n)) : null);
const KNOWN = {
    'staking.nominate': ['Nominate validators', 'Chooses the validators this stake backs.', 'targets', many('Nominate 1 validator', 'Nominate % validators')],
    'staking.bond': ['Stake PDEX', 'Locks PDEX for staking.'],
    'staking.bondExtra': ['Add to a stake', 'Locks more PDEX for staking.'],
    'staking.unbond': ['Unstake PDEX', 'Starts the waiting time after which staked PDEX can be unlocked.'],
    'staking.rebond': ['Stake again', 'Stakes PDEX that was waiting to unlock.'],
    'staking.withdrawUnbonded': ['Unlock unstaked PDEX', 'Unlocks PDEX whose waiting time has ended.'],
    'staking.chill': ['Stop nominating or validating', 'Takes the account out of the next validator elections.'],
    'staking.validate': ['Offer to validate', 'Puts the account forward as a validator, with its commission.'],
    'staking.payoutStakers': ['Pay out staking rewards', 'Pays the rewards of one validator and its nominators for one era.'],
    'staking.payoutStakersByPage': ['Pay out staking rewards', 'Pays the rewards of one validator and part of its nominators for one era.'],
    'staking.setPayee': ['Choose where rewards go', 'Sets the account that staking rewards are paid to.'],
    'session.setKeys': ['Set session keys', 'Sets the keys a validator node signs with.'],
    'proxy.addProxy': ['Add a proxy', 'Lets another account act for this one.'],
    'proxy.removeProxy': ['Remove a proxy', 'Ends the right of another account to act for this one.'],
    'multisig.cancelAsMulti': ['Cancel a multisig call', 'Withdraws a call that was waiting for approvals.'],
    'identity.setIdentity': ['Set an identity', 'Writes a name and contact details for the account on the chain.'],
    'identity.clearIdentity': ['Clear an identity', 'Removes the name and contact details of the account.'],
    'council.propose': ['Table a council motion', 'Puts a call before the council for a vote.'],
    'council.vote': ['Vote on a council motion', 'Records the vote of one council member.'],
    'council.close': ['Close a council motion', 'Ends the vote. If the motion passed, its call runs.'],
    'democracy.vote': ['Vote in a referendum', 'Records a vote and locks the PDEX behind it.'],
    'democracy.removeVote': ['Remove a referendum vote', 'Takes back a vote.'],
    'democracy.delegate': ['Delegate votes', 'Lets another account vote with the weight of this one.'],
    'democracy.undelegate': ['Stop delegating votes', 'Takes the voting weight back.'],
    'system.remark': ['Remark', 'Writes a note on the chain. It changes nothing else.'],
    'system.remarkWithEvent': ['Remark', 'Writes a note on the chain. It changes nothing else.'],
    'timestamp.set': ['Set the time of the block', 'The block producer records the time. Every block has this.']
};

// Transfers: where the account paid from (null: the account the call acts for), the
// recipient and the amount stand. all: the call names no amount.
const TRANSFERS = {
    'balances.transfer': { to: 'dest', amount: 'value' },
    'balances.transferAllowDeath': { to: 'dest', amount: 'value' },
    'balances.transferKeepAlive': { to: 'dest', amount: 'value' },
    'balances.forceTransfer': { from: 'source', to: 'dest', amount: 'value' },
    'balances.transferAll': { to: 'dest', all: true },
    'assets.transfer': { to: 'target', amount: 'amount', asset: true },
    'assets.transferKeepAlive': { to: 'target', amount: 'amount', asset: true },
    'assets.forceTransfer': { from: 'source', to: 'dest', amount: 'amount', asset: true },
    'assets.transferApproved': { from: 'owner', to: 'destination', amount: 'amount', asset: true },
    'assets.transferAll': { to: 'dest', all: true, asset: true }
};

// --- Reading the trees (lib/call-tree.js) -------------------------------------

const keyOf = (t) => (t ? `${t.section}.${t.method}` : '');
const isEv = (t, section, ...methods) => !!t && t.section === section && methods.includes(t.method);
const argsOf = (t) => (t && Array.isArray(t.args) ? t.args : []);
const arg = (t, name) => { const a = argsOf(t).find(x => x && x.name === name); return a ? a.node : null; };
// A field of an event. Old runtimes give no names (arg0, arg1...): then by its place.
const field = (t, name, at) => arg(t, name) || (argsOf(t).every((a, i) => a && a.name === `arg${i}`) && argsOf(t)[at] ? argsOf(t)[at].node : null);
const addressOf = (n) => (!n ? null : n.k === 'acct' ? String(n.v) : n.k === 'enum' && n.e === 'Id' ? addressOf(n.v) : null);
const numberOf = (n) => (n && n.k === 'num' && /^\d+$/.test(String(n.v)) ? String(n.v) : null);
const callOf = (n) => (n && n.k === 'call' && n.v && n.v.section ? n.v : null);

const transferEvent = (t) => {
    const asset = isEv(t, 'assets', 'Transferred');
    if (!asset && !isEv(t, 'balances', 'Transfer')) return null;
    const o = asset ? 1 : 0;
    const from = addressOf(field(t, 'from', o)), to = addressOf(field(t, 'to', o + 1)), raw = numberOf(field(t, 'amount', o + 2));
    const id = asset ? numberOf(field(t, 'assetId', 0)) : null;
    return from && to && raw !== null && (!asset || id !== null) ? { asset: id, from, to, raw } : null;
};
// The outcome of an inner call, from an event that carries one: null, 'ok' or 'err'.
const innerResult = (t) => {
    for (const { node } of argsOf(t)) if (node && node.k === 'enum' && (node.e === 'Ok' || node.e === 'Err')) return node.e === 'Ok' ? 'ok' : 'err';
    return null;
};
const isFailure = (t) => isEv(t, 'utility', 'BatchInterrupted', 'ItemFailed') || innerResult(t) === 'err';
const isBatchMark = (t) => isEv(t, 'utility', 'ItemCompleted', 'ItemFailed', 'BatchInterrupted');
const isProxyMark = (t) => isEv(t, 'proxy', 'ProxyExecuted');
const isMultisigRun = (t) => isEv(t, 'multisig', 'MultisigExecuted');
const isMultisigMark = (t) => isMultisigRun(t) || isEv(t, 'multisig', 'NewMultisig', 'MultisigApproval');
const isMark = (t) => isBatchMark(t) || isProxyMark(t) || isMultisigMark(t) || isEv(t, 'utility', 'BatchCompleted', 'BatchCompletedWithErrors');

// What kind of call this is, with the calls inside it.
function shapeOf(call) {
    const key = keyOf(call);
    if (TRANSFERS[key]) return { kind: 'transfer', call, spec: TRANSFERS[key] };
    if (/^utility\.(batch|batchAll|forceBatch)$/.test(key)) {
        const list = arg(call, 'calls');
        if (!list || list.k !== 'vec' || !Array.isArray(list.v)) return { kind: 'other', call };
        return { kind: 'batch', call, calls: list.v.map(callOf), n: Number(list.n) || list.v.length };
    }
    if (key === 'proxy.proxy' || key === 'proxy.proxyAnnounced') return { kind: 'proxy', call, inner: callOf(arg(call, 'call')), origin: addressOf(arg(call, 'real')) };
    if (/^multisig\.(asMulti|approveAsMulti|asMultiThreshold1)$/.test(key)) return { kind: 'multisig', call, inner: callOf(arg(call, 'call')), origin: null, one: key.endsWith('1') };
    return { kind: 'other', call };
}

// --- What each call did -------------------------------------------------------
// A node: { kind, call, state, origin, error, request, payment, moves, inner, items, n }
//   state   ran | failed | partly | approved | notRun | unknown
//   error   the place in eventTrees of the event that says why

function requestOf(shape, origin) {
    if (shape.kind !== 'transfer') return null;
    const { spec, call } = shape;
    return { asset: spec.asset ? assetIdOf(argsOf(call)) : null, isAsset: !!spec.asset, all: !!spec.all,
        from: spec.from ? addressOf(arg(call, spec.from)) : origin, to: addressOf(arg(call, spec.to)), raw: spec.all ? null : numberOf(arg(call, spec.amount)) };
}

// A call with one state for all of it, without reading its events.
function still(call, state, origin, error = null) {
    const s = shapeOf(call);
    const node = { kind: s.kind, call, state, origin, error, request: requestOf(s, origin), payment: null, moves: [] };
    if (s.kind === 'batch') Object.assign(node, { n: s.n, items: Array.from({ length: s.n }, (_, i) => still(s.calls[i] || null, state === 'failed' ? 'notRun' : state, origin)) });
    if (s.kind === 'proxy' || s.kind === 'multisig') node.inner = still(s.inner, state, s.origin);
    return node;
}

class Mismatch extends Error {}
const batchState = (items) => {
    const has = (s) => items.some(x => x.state === s);
    if (has('unknown')) return 'unknown';
    if (!has('failed') && !has('partly') && !has('notRun')) return 'ran';
    return has('ran') || has('partly') || has('approved') ? 'partly' : 'failed';
};

// Walks the events of a transaction that the chain marked a success, in the order the
// chain wrote them: every batch item ends with ItemCompleted or ItemFailed, a stopped
// batch with BatchInterrupted, a proxied call with ProxyExecuted, a multisig call with
// MultisigExecuted. What failed left no other event. Events in another order are a Mismatch.
function reader(events, end, feeEvents) {
    const next = (pos, stop) => { let i = pos; while (i < end && !stop(events[i])) i++; return i; };
    const never = () => false;

    function findPayment(request, lo, hi, used) {
        const found = [];
        for (let i = lo; i < hi; i++) {
            const t = transferEvent(events[i]);
            if (!t || (used && used.has(i)) || (t.asset !== null) !== request.isAsset || (request.isAsset && t.asset !== request.asset)) continue;
            if (request.from && t.from !== request.from) continue;
            if (request.to ? t.to !== request.to : t.raw !== request.raw) continue;
            found.push({ ...t, at: i, score: (t.raw === request.raw ? 2 : 0) + (feeEvents.has(i) ? 0 : 1) });
        }
        return found.sort((a, b) => b.score - a.score || a.at - b.at)[0] || null;
    }

    function single(shape, lo, hi, origin, used) {
        const node = { kind: shape.kind, call: shape.call, state: 'ran', origin, error: null, request: requestOf(shape, origin), payment: null, moves: [] };
        if (shape.kind === 'transfer') {
            const r = node.request;
            node.payment = findPayment(r, lo, hi, used);
            if (node.payment) node.moves = [node.payment];
            // The chain writes no transfer event for an account that pays itself, nor for an amount of 0.
            else if (r.raw === '0' || (r.from && r.from === r.to)) node.still = r.raw === '0' ? 'zero' : 'self';
            else node.state = 'unknown';
            return node;
        }
        for (let i = lo; i < hi; i++) {
            if (isFailure(events[i]) && node.error === null) { node.state = 'failed'; node.error = i; }
            const t = transferEvent(events[i]);
            if (t && !feeEvents.has(i)) node.moves.push({ ...t, at: i });
        }
        return node;
    }

    function batch(shape, pos, origin) {
        const items = [];
        const mark = { kind: 'batch', call: shape.call, origin, error: null, request: null, payment: null, moves: [], n: shape.n, items };
        const done = (at) => {
            if (items.length < shape.n) return at;
            if (!isEv(events[at], 'utility', 'BatchCompleted', 'BatchCompletedWithErrors')) throw new Mismatch();
            return at + 1;
        };
        const stopAt = (k, at) => {
            if (numberOf(field(events[at], 'index', 0)) !== String(k)) throw new Mismatch();
            items.push(still(shape.calls[k] || null, 'failed', origin, at));
            mark.stoppedAt = k;
            while (items.length < shape.n) items.push(still(shape.calls[items.length] || null, 'notRun', origin));
            return at + 1;
        };
        const counted = events.slice(pos, end).some(t => isEv(t, 'utility', 'ItemCompleted', 'ItemFailed'));
        if (!counted) {
            // No item says when it ended: an old runtime, or the first item stopped the batch.
            const at = next(pos, t => isEv(t, 'utility', 'BatchInterrupted', 'BatchCompleted'));
            if (at >= end) throw new Mismatch();
            const stopped = isEv(events[at], 'utility', 'BatchInterrupted');
            const ran = stopped ? Number(numberOf(field(events[at], 'index', 0))) : shape.n;
            if (!(ran <= shape.n)) throw new Mismatch();
            const used = new Set();
            for (let k = 0; k < ran; k++) {
                const s = shapeOf(shape.calls[k] || null);
                if (s.kind === 'transfer') { const node = single(s, pos, at, origin, used); if (node.payment) used.add(node.payment.at); items.push(node); }
                else items.push(still(shape.calls[k] || null, s.kind === 'other' ? 'ran' : 'unknown', origin));
            }
            // Which other action moved the rest is not known, only that the batch did.
            for (let i = pos; i < at; i++) { const t = transferEvent(events[i]); if (t && !used.has(i) && !feeEvents.has(i)) mark.moves.push({ ...t, at: i }); }
            const to = stopped ? stopAt(ran, at) : at + 1;
            mark.state = batchState(items);
            return { node: mark, pos: to };
        }
        let at = pos;
        for (let k = 0; k < shape.n && mark.stoppedAt === undefined; k++) {
            const call = shape.calls[k] || null, s = shapeOf(call);
            if (s.kind !== 'transfer' && s.kind !== 'other') {
                try {
                    const r = run(call, at, origin, isBatchMark);
                    if (!isEv(events[r.pos], 'utility', 'ItemCompleted')) throw new Mismatch();
                    items.push(r.node); at = r.pos + 1;
                    continue;
                } catch (e) { if (!(e instanceof Mismatch)) throw e; }
                const m = next(at, isBatchMark);
                if (isEv(events[m], 'utility', 'ItemFailed') && m < end) { items.push(still(call, 'failed', origin, m)); at = m + 1; }
                else if (isEv(events[m], 'utility', 'BatchInterrupted') && m < end) at = stopAt(k, m);
                else throw new Mismatch();
                continue;
            }
            const m = next(at, isBatchMark);
            if (m >= end) throw new Mismatch();
            if (isEv(events[m], 'utility', 'BatchInterrupted')) { at = stopAt(k, m); continue; }
            items.push(isEv(events[m], 'utility', 'ItemFailed') ? still(call, 'failed', origin, m) : single(s, at, m, origin));
            at = m + 1;
        }
        const to = mark.stoppedAt === undefined ? done(at) : at;
        mark.state = batchState(items);
        return { node: mark, pos: to };
    }

    // A call run for another account, ended by one event that carries its result.
    function wrapped(shape, pos, isEnd) {
        const mark = next(pos, isEnd);
        const origin = shape.kind === 'multisig' && mark < end ? addressOf(field(events[mark], 'multisig', 2)) : shape.origin;
        const node = { kind: shape.kind, call: shape.call, origin: null, error: null, request: null, payment: null, moves: [] };
        const ended = (inner, at) => ({ node: { ...node, state: inner.state, inner, error: inner.error }, pos: at + 1 });
        const failedAt = (at) => ended(still(shape.inner, 'failed', origin, at), at);
        let r = null;
        try { r = run(shape.inner, pos, origin, isEnd); } catch (e) { if (!(e instanceof Mismatch)) throw e; }
        const at = r && r.pos < end && isEnd(events[r.pos]) ? r.pos : null;
        if (at !== null && innerResult(events[at]) === 'ok') return ended(r.node, at);
        const bad = at !== null ? at : mark;
        if (bad < end && innerResult(events[bad]) === 'err') return failedAt(bad);
        throw new Mismatch();
    }

    function run(call, pos, origin, stop = never) {
        const s = shapeOf(call);
        if (s.kind === 'batch') return batch(s, pos, origin);
        if (s.kind === 'proxy') return wrapped(s, pos, isProxyMark);
        if (s.kind === 'multisig') {
            const mark = next(pos, isMultisigMark);
            if (mark < end && !isMultisigRun(events[mark])) {
                const at = addressOf(field(events[mark], 'multisig', events[mark].method === 'NewMultisig' ? 1 : 2));
                return { node: { ...still(call, 'approved', origin), origin: at, inner: still(s.inner, 'approved', at) }, pos: mark + 1 };
            }
            if (mark < end) return wrapped(s, pos, isMultisigRun);
            if (!s.one) throw new Mismatch();
            const r = run(s.inner, pos, null, stop);
            return { node: { ...still(call, r.node.state, origin), inner: r.node, error: r.node.error }, pos: r.pos };
        }
        const hi = next(pos, stop);
        return { node: single(s, pos, hi, origin), pos: hi };
    }
    return { run, next };
}

// The network fee as the chain reported it: { who, raw, tip, asset, at } or null.
function feeOf(events) {
    let fee = null;
    events.forEach((t, at) => {
        const other = /^asset(Conversion)?TxPayment$/.test(t.section) && t.method === 'AssetTxFeePaid';
        if (!other && !isEv(t, 'transactionPayment', 'TransactionFeePaid')) return;
        if (!other && fee && fee.other) return;
        const raw = numberOf(field(t, 'actualFee', 1));
        if (raw !== null) fee = { who: addressOf(field(t, 'who', 0)), raw, tip: numberOf(field(t, 'tip', 2)) || '0', other, asset: other ? assetIdOf(argsOf(t)) : null, at };
    });
    return fee;
}

// The transfers that only carried the fee to the treasury or the block author: the last
// movements before the fee event which together are exactly the fee. deposits: the same
// for deposits, which need not add up (a part of the fee can be burned).
function feeMovements(events, fee) {
    const transfers = new Set(), deposits = new Set();
    if (!fee || fee.other) return { transfers, deposits };
    const seen = [];
    let sum = 0n;
    const total = BigInt(fee.raw);
    for (let i = fee.at - 1; i >= 0 && total > 0n; i--) {
        const t = events[i], move = transferEvent(t);
        if (isEv(t, 'treasury', 'Deposit') || isEv(t, 'balances', 'Endowed', 'Issued', 'Rescinded', 'BurnedDebt', 'MintedCredit') || isEv(t, 'system', 'NewAccount')) continue;
        const deposit = isEv(t, 'balances', 'Deposit') ? numberOf(field(t, 'amount', 1)) : null;
        if (deposit === null && !(move && move.asset === null && move.from === fee.who)) break;
        sum += BigInt(deposit !== null ? deposit : move.raw);
        if (sum > total) break;
        if (deposit !== null) deposits.add(i); else seen.push(i);
        if (sum === total) { seen.forEach(x => transfers.add(x)); break; }
    }
    return { transfers, deposits };
}

// Did PDEX change hands in another way than a transfer (rewards, a slash, a payment out of a reserve)?
function otherChanges(events, fee, settled) {
    let taken = null;
    const rest = events.filter((t, i) => {
        if (settled.deposits.has(i)) return false;
        if (taken === null && fee && isEv(t, 'balances', 'Withdraw') && addressOf(field(t, 'who', 0)) === fee.who) { taken = numberOf(field(t, 'amount', 1)) || '0'; return false; }
        // What was taken too much at the start comes back at the end.
        if (taken !== null && isEv(t, 'balances', 'Deposit') && addressOf(field(t, 'who', 0)) === fee.who
            && BigInt(numberOf(field(t, 'amount', 1)) || '0') === BigInt(taken) - BigInt(fee.raw)) return false;
        return isEv(t, 'balances', 'Deposit', 'Withdraw', 'Minted', 'Burned', 'BurnedHeld', 'Slashed', 'DustLost', 'BalanceSet', 'ReserveRepatriated', 'TransferOnHold', 'TransferAndHold')
            || isEv(t, 'staking', 'Reward', 'Rewarded', 'Slash', 'Slashed');
    });
    return rest.length > 0;
}

// --- Words --------------------------------------------------------------------

const group = (s) => String(s).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
// Names and symbols are chosen by their owners: without the marks that turn the reading
// direction, they cannot move or hide the address or the asset number written after them.
export const oneDirection = (s) => String(s).replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
const words = (s) => String(s).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const cutMiddle = (s, head, tail) => { const t = String(s || ''); return t.length > head + tail + 1 ? `${t.slice(0, head)}…${t.slice(-tail)}` : t; };
const joined = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);
// [0, 1, 4] as "Actions 1, 2 and 5"; a long run as "Actions 1 to 9".
function actionsText(ks) {
    const runs = [];
    for (const k of ks) { const r = runs[runs.length - 1]; if (r && r[1] === k - 1) r[1] = k; else runs.push([k, k]); }
    const parts = runs.flatMap(([a, b]) => (b - a > 2 ? [`${a + 1} to ${b + 1}`] : Array.from({ length: b - a + 1 }, (_, i) => String(a + i + 1))));
    return `Action${ks.length === 1 ? '' : 's'} ${joined(parts)}`;
}
const actions = (n) => `${group(n)} ${n === 1 ? 'action' : 'actions'}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function utcText(ms) {
    const d = ms === null || ms === undefined ? null : new Date(ms);
    if (!d || Number.isNaN(d.getTime())) return '';
    const two = (n) => String(n).padStart(2, '0');
    return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`;
}

// What the chain calls a failure that the answer does not name.
function unnamedReason(event) {
    let found = null;
    const visit = (n) => {
        if (!n || found) return;
        if (n.k === 'enum' && n.e === 'Module' && n.v && n.v.k === 'struct') {
            const v = n.v.v || {}, err = v.error && v.error.v !== undefined ? v.error.v : 'unknown';
            found = { name: null, text: `The chain rejected this transaction (module ${v.index ? v.index.v : 'unknown'}, error ${err}).` };
        } else if (n.k === 'enum' && /^(Token|Arithmetic|Transactional)$/.test(n.e) && n.v && n.v.k === 'enum') found = { name: `${n.e.toLowerCase()}.${n.v.e}` };
        else if (n.k === 'enum' && (n.e === 'Err' || n.e === 'Ok')) visit(n.v);
        else if (n.k === 'enum' && !n.v && /^[A-Za-z]+$/.test(n.e)) found = { name: `system.${n.e}` };
    };
    for (const a of argsOf(event)) if (/^(error|dispatchError|result|arg\d)$/.test(a.name)) visit(a.node);
    return found;
}

export function txModel(answer) {
    const a = answer && typeof answer === 'object' ? answer : {};
    const known = Array.isArray(a.eventTrees);
    const events = known ? a.eventTrees.map(t => (t && t.section ? t : { section: '', method: '', args: [] })) : [];
    const call = a.call && a.call.section ? a.call : null;
    const unsigned = a.from === 'System';      // the word of the server for a transaction without a signer
    const signer = a.from && !unsigned ? String(a.from) : null;
    const assets = Object.assign({}, call && call.assets, ...events.map(t => t.assets));
    const names = a.names && typeof a.names === 'object' ? a.names : {};

    // -- values
    // Another asset always with its number: its symbol can be any word, also PDEX.
    const amountOf = (raw, asset = null, isAsset = false) => {
        const meta = isAsset ? (asset !== null && Object.hasOwn(assets, asset) ? assets[asset] : null) : { symbol: 'PDEX', decimals: 12 };
        const ok = meta && Number.isInteger(meta.decimals) && meta.decimals >= 0 && meta.decimals <= 60;
        const symbol = ok ? oneDirection(meta.symbol) : null;
        const text = ok ? `${formatPlanck(raw, meta.decimals, meta.decimals)} ${symbol}` : `${group(raw)} ${String(raw) === '1' ? 'unit' : 'units'}`;
        return { raw: String(raw), decimals: ok ? meta.decimals : null, symbol, asset, text: !isAsset ? text : `${text} (${asset !== null ? `asset ${asset}` : 'another asset'})` };
    };
    const payAmount = (p) => amountOf(p.raw, p.asset, p.asset !== null);
    const askAmount = (r) => (r && r.raw !== null ? amountOf(r.raw, r.asset, r.isAsset) : null);
    const addressValue = (x) => ({ address: x, name: Object.hasOwn(names, x) && typeof names[x] === 'string' ? names[x] : null, short: cutMiddle(x, 6, 5) });
    const row = (id, label, kind, value, note = null, copy = null) => ({ id, label, kind, value, note, copy });
    const accountRow = (id, label, x, copy, note = null) => row(id, label, 'address', addressValue(x), note, { text: x, label: copy });
    const reasonOf = (at) => {
        if (at === null || at === undefined || !events[at]) return null;
        const e = (Array.isArray(a.errors) ? a.errors : []).find(x => x && x.at === at && typeof x.error === 'string' && x.error.includes('.')) || null;
        const raw = e ? { name: e.error, docs: e.docs } : unnamedReason(events[at]);
        if (!raw) return { name: null, text: 'The chain gave no reason.' };
        if (!raw.name) return raw;
        const dot = raw.name.indexOf('.');
        // The words of lib/tx-status.js for this error, its own fallbacks included.
        const d = decodeDispatchError({ isModule: true, asModule: null }, { findMetaError: () => ({ section: raw.name.slice(0, dot), name: raw.name.slice(dot + 1), docs: [raw.docs || ''] }) });
        return { name: d.key, text: d.text };
    };

    // -- what happened
    const failedEvent = events.findIndex(t => isEv(t, 'system', 'ExtrinsicFailed'));
    const successEvent = events.findIndex(t => isEv(t, 'system', 'ExtrinsicSuccess'));
    const fee = feeOf(events), settled = feeMovements(events, fee);
    let node, outer = false, mismatch = false;
    if (failedEvent !== -1 || a.status === 'failed') { outer = true; node = still(call, 'failed', signer, failedEvent === -1 ? null : failedEvent); }
    else if (successEvent === -1) node = still(call, 'unknown', signer);
    else {
        try {
            const read = reader(events, successEvent, settled.transfers), r = read.run(call, 0, signer);
            if (r.node.kind !== 'other' && read.next(r.pos, isMark) < successEvent) throw new Mismatch();
            node = r.node;
        } catch (e) {
            if (!(e instanceof Mismatch)) throw e;
            mismatch = true;
            node = still(call, 'unknown', signer);
        }
    }
    const through = [], core = innermost(node, through);
    const movesOf = (n) => [...n.moves, ...(n.items || []).flatMap(movesOf), ...(n.inner ? movesOf(n.inner) : [])];
    const moves = movesOf(node);
    const result = outer ? 'failed' : node.state === 'ran' ? 'succeeded' : node.state === 'partly' ? 'partly' : node.state === 'approved' ? 'approved'
        : node.state === 'unknown' ? 'unknown' : node.kind === 'batch' ? 'failed' : 'callFailed';
    const bad = result === 'failed' || result === 'callFailed';
    const isTransfer = core.kind === 'transfer';
    const listed = (items) => items.map((x, k) => [x, k]);
    const ranOf = (items) => listed(items).filter(([x]) => x.state === 'ran' || x.state === 'approved').map(([, k]) => k);
    const brokenOf = (items) => listed(items).filter(([x]) => x.state === 'failed' || x.state === 'partly').map(([, k]) => k);

    // -- titles
    function approvalTitle(n) { return n.call ? `Multisig approval: ${plainTitle(n)}` : 'Multisig approval'; }
    function plainTitle(n, short = false) {
        if (!n || !n.call) return 'Transaction';
        if (n.kind === 'transfer') {
            if (n.request.all) return 'Transfer of the whole balance';
            const x = n.payment ? payAmount(n.payment) : askAmount(n.request);
            return x ? `Transfer of ${x.text}` : n.request.isAsset ? 'Transfer of an asset' : 'Transfer of PDEX';
        }
        if (n.kind === 'batch') {
            const t = `Batch of ${actions(n.n)}`;
            if (short || outer) return t;
            if (n.stoppedAt !== undefined && n.state === 'partly') return `${t}, stopped at action ${n.stoppedAt + 1}`;
            const f = brokenOf(n.items || []).length;
            return n.state === 'partly' && f ? `${t}, ${f} failed` : t;
        }
        if (n.kind === 'proxy' || n.kind === 'multisig') {
            if (n.state === 'approved') return approvalTitle(innermost(n));
            return `${n.inner.call ? plainTitle(n.inner) : 'A call'}, ${n.kind === 'proxy' ? 'through a proxy' : 'by a multisig'}`;
        }
        const k = KNOWN[COLLECTIVE.test(n.call.section) ? `council.${n.call.method}` : keyOf(n.call)];
        if (!k) return `${capital(words(n.call.section))}: ${words(n.call.method)}`;
        const list = k[2] ? arg(n.call, k[2]) : null;
        const name = (list && Array.isArray(list.v) && k[3](Number(list.n) || list.v.length)) || k[0];
        return n.call.section === 'technicalCommittee' ? name.replace('council', 'technical committee') : name;
    }
    const via = through.map(x => (x === 'proxy' ? 'through a proxy' : 'by a multisig'));
    const title = result === 'approved' ? approvalTitle(core)
        : [`${core.call || !call ? plainTitle(core) : 'A call'}${bad ? ' failed' : ''}`, ...via].join(', ') + (result === 'unknown' ? ', result not known' : '');

    // -- the panel
    const reason = reasonOf(node.error);
    const feeSentence = feeText(events.map(t => ({ event: { section: t.section, method: t.method, data: [0, 1, 2].map(i => (argsOf(t)[i] ? numberOf(argsOf(t)[i].node) : null)) } })));
    const notSent = !isTransfer ? '' : core.request.all ? 'The balance was not sent.' : askAmount(core.request) ? `The ${askAmount(core.request).text} ${core.request.isAsset && askAmount(core.request).symbol === null && core.request.raw !== '1' ? 'were' : 'was'} not sent.` : 'Nothing was sent.';
    const panelOf = (tone, panelTitle, sentences, why) => ({ tone, title: panelTitle, sentences: sentences.filter(Boolean), chainError: why && why.name ? why.name : null });
    let panel = null;
    if (result === 'failed' && outer) panel = panelOf('red', `Failed. ${notSent || 'Nothing changed.'}`, [reason && reason.text, feeSentence], reason);
    else if (result === 'unknown') {
        panel = panelOf('neutral', 'The result is not known.', [
            mismatch ? 'The chain included this transaction, but its events do not say clearly what each part of it did.'
                : successEvent !== -1 ? 'The chain included this transaction, but it recorded no transfer that matches it.'
                    : 'The events of this transaction are not at hand, so the explorer cannot say whether it succeeded.',
            events.some(isFailure) && 'At least one part of it failed.', 'Check the account before you send again.', feeSentence], null);
    } else if (result === 'approved') {
        panel = panelOf('blue', 'This is an approval. The call has not run.', ['The multisig needs more approvals before the call can run.'], null);
    } else if (core.kind === 'batch' && brokenOf(core.items).length) {
        const items = core.items, ran = ranOf(items), broken = brokenOf(items), first = items[broken[0]];
        const why = reasonOf(first && first.error !== null ? first.error : deepError(first)) || reason || { name: null, text: '' };
        const tone = core.state === 'partly' ? 'amber' : 'red';
        panel = panelOf(tone, `${ran.length} of ${actions(core.n)} ran. ${actionsText(broken)} failed.`, [
            core.stoppedAt !== undefined ? `Action ${core.stoppedAt + 1} in this transaction failed, so the actions after it did not run: ${why.text}`
                : `${broken.length} of ${core.n} actions in this transaction failed: ${why.text}`,
            ran.length ? `${actionsText(ran)} ran and ${ran.length === 1 ? 'stays' : 'stay'} in effect.` : core.stoppedAt === 0 && 'None of it took effect.', feeSentence], why);
    } else if (bad) {
        const proxied = node.kind === 'proxy', proposed = node.kind === 'multisig' || (core.call && COLLECTIVE.test(core.call.section));
        // What failed as a whole left nothing behind. A batch inside it can have left something.
        const whole = innerResult(events[node.error]) === 'err' && !moves.length && !events.some(t => isEv(t, 'utility', 'ItemCompleted'));
        panel = panelOf('red', `The call failed.${notSent ? ` ${notSent}` : ''}`, [
            proxied ? `The transaction went through, but the call the proxy made failed: ${reason.text}${whole ? ' Nothing changed.' : ''}`
                : `${proposed ? 'The proposed call' : 'A call inside this transaction'} failed: ${reason.text}`,
            !proxied && whole && 'Nothing it would have done took effect.', feeSentence], reason);
    }

    // -- the summary
    const rows = [];
    const signed = () => (signer ? accountRow('signedBy', 'Signed by', signer, 'Copy signer address') : row('signedBy', 'Signed by', 'text', unsigned ? 'No one. The chain added this transaction itself.' : 'Not known.'));
    const paid = core.payment, want = core.request;
    const from = paid ? paid.from : isTransfer ? want.from : null;
    const payer = fee && fee.who ? fee.who : signer;
    const sender = isTransfer && from && payer === from ? 'sender' : 'signer';
    const nothing = result === 'approved' ? 'Not sent yet.' : result === 'unknown' ? 'Whether it was sent is not known.'
        : core.still === 'self' ? 'Nothing moved: the account sent this to itself.' : core.still === 'zero' ? 'Nothing moved: the amount is 0.' : 'Not sent.';
    const pdexMoves = moves.filter(m => m.asset === null);
    let pdexRow = null;
    if (isTransfer) {
        if (paid) {
            const note = want.all ? 'The call requested the whole transferable balance.' : want.raw !== null && want.raw !== paid.raw ? `The call requested ${askAmount(want).text}.`
                : paid.from === paid.to ? 'The account sent this to itself.' : null;
            rows.push(row('amount', 'Amount moved', 'amount', payAmount(paid), note));
        } else if (want.all) rows.push(row('amount', 'Amount requested', 'text', 'The whole transferable balance', nothing));
        else if (askAmount(want)) rows.push(row('amount', 'Amount requested', 'amount', askAmount(want), nothing));
        if (from) rows.push(accountRow('from', 'From', from, 'Copy sender address'));
        const to = paid ? paid.to : want.to;
        if (to) rows.push(accountRow('to', 'To', to, 'Copy recipient address', bad ? 'Received nothing from this transaction.' : null));
        if (from !== signer || !from) rows.push(signed());
    } else if (known) {
        const sum = pdexMoves.length ? amountOf(pdexMoves.reduce((s, m) => s + BigInt(m.raw), 0n)) : null;
        const batch = core.kind === 'batch';
        const movers = batch && !core.moves.length ? listed(core.items).filter(([x]) => movesOf(x).some(m => m.asset === null)).map(([, k]) => k) : [];
        if (sum) pdexRow = row('pdexMoved', batch ? 'PDEX moved in total' : 'PDEX moved', 'amount', sum, movers.length ? `${actionsText(movers)}.` : null);
        else if (result === 'unknown') pdexRow = null;
        else if (otherChanges(events, fee, settled)) pdexRow = row('pdexMoved', 'PDEX moved', 'text', 'No transfer between accounts.', 'The events list other changes of balances.');
        else pdexRow = row('pdexMoved', 'PDEX moved', 'text', fee && !fee.other ? 'None, apart from the fee.' : 'None.');
    }
    if (!isTransfer) {
        const k = core.call ? KNOWN[COLLECTIVE.test(core.call.section) ? `council.${core.call.method}` : keyOf(core.call)] : null;
        // A batch tells its total first, right under its actions.
        if (core.kind === 'batch') { if (pdexRow) rows.push(pdexRow); }
        else rows.push(row('action', 'Action', 'action', { title: core.call ? plainTitle(core, true) : call ? 'A call that is known here only by its hash' : 'Not at hand', sentence: k ? k[1] : null }));
        const sources = [...new Set(moves.map(m => m.from))];
        if (core.kind === 'batch' && sources.length === 1) rows.push(accountRow('from', 'From', sources[0], 'Copy sender address'));
        else if (core.origin && core.origin !== signer) rows.push(accountRow('from', 'For the account', core.origin, 'Copy account address'));
        if (!(core.kind === 'batch' && sources.length === 1 && sources[0] === signer)) rows.push(signed());
        if (pdexRow && core.kind !== 'batch') rows.push(pdexRow);
        const others = new Map();
        for (const m of moves) if (m.asset !== null) others.set(m.asset, (others.get(m.asset) || 0n) + BigInt(m.raw));
        for (const [id, raw] of others) rows.push(row(`assetMoved-${id}`, 'Asset moved', 'amount', amountOf(raw, id, true)));
    }
    const feeAmount = fee ? amountOf(fee.raw, fee.asset, fee.other) : null;
    if (unsigned) rows.push(row('fee', 'Network fee', 'text', 'None. This transaction has no signer.'));
    else if (!fee) rows.push(row('fee', 'Network fee', 'text', known ? 'Not reported by the chain for this transaction.' : 'Not known. The events of this transaction are not at hand.'));
    else {
        const who = bad ? `Charged to the ${sender} although the ${isTransfer ? 'transfer' : result === 'callFailed' ? 'call' : 'transaction'} failed.` : `Paid by the ${sender}.`;
        const tip = BigInt(fee.tip) > 0n ? `Includes a tip of ${amountOf(fee.tip, fee.asset, fee.other).text}.` : '';
        rows.push(row('fee', 'Network fee', 'amount', feeAmount, [BigInt(fee.raw) === 0n ? 'This transaction cost no network fee.' : who, tip].filter(Boolean).join(' ')));
    }
    if (paid && paid.asset === null && fee && !fee.other && paid.from === signer && paid.from === fee.who && paid.from !== paid.to) {
        rows.push(row('total', 'Sender paid in total', 'amount', amountOf(BigInt(paid.raw) + BigInt(fee.raw)), 'Amount moved plus network fee.'));
    }
    const hash = String(a.hash || '');
    rows.push(row('hash', 'Hash', 'hash', { full: hash, short: cutMiddle(hash, 10, 8) }, null, { text: hash, label: 'Copy transaction hash' }));

    // -- the actions of a batch
    const batch = core.kind !== 'batch' ? null : {
        total: core.n,
        rows: core.items.map((x, k) => {
            const c = innermost(x), p = c.payment, r = c.request, at = x.error !== null && x.error !== undefined ? x.error : deepError(x);
            const to = p ? p.to : r ? r.to : null, source = p ? p.from : r ? r.from : null;
            const why = x.state === 'failed' || x.state === 'partly' ? reasonOf(at) : null;
            return { id: `action-${k + 1}`, n: k + 1, label: `Action ${k + 1}`, kind: 'action', state: x.state, chip: ACTION_CHIPS[x.state],
                value: { title: x.call ? plainTitle(x, true) : 'This action is not listed here. The raw data has it.', amount: p ? payAmount(p) : askAmount(r),
                    from: source && source !== signer ? addressValue(source) : null, to: to ? addressValue(to) : null },
                note: !r || p ? null : x.state === 'approved' ? 'Not sent yet.' : x.state === 'unknown' ? 'Whether it was sent is not known.'
                    : c.still === 'self' ? 'Nothing moved: the account sent this to itself.' : c.still === 'zero' ? 'Nothing moved: the amount is 0.' : 'Not sent.',
                reason: why ? why.text : null, chainError: why ? why.name : null };
        })
    };

    // -- technical details
    const block = Number.isSafeInteger(a.block) ? a.block : null;
    const nonce = a.extrinsic && a.extrinsic.nonce !== undefined && a.extrinsic.nonce !== null && signer ? String(a.extrinsic.nonce) : null;
    const technical = [
        row('hash', 'Full hash', 'hash', { full: hash, short: hash }, null, { text: hash, label: 'Copy transaction hash' }),
        call && row('call', 'Call', 'text', keyOf(call)),
        block !== null && row('block', 'Block', 'block', { number: block, text: group(block) }),
        signed(),
        nonce !== null && row('nonce', 'Nonce', 'text', nonce),
        fee && BigInt(fee.tip) > 0n && row('tip', 'Tip', 'amount', amountOf(fee.tip, fee.asset, fee.other))
    ].filter(Boolean);

    // -- texts for search engines and link previews
    const when = utcText(a.time), chip = CHIPS[result];
    const place = `${block !== null ? ` in block ${group(block)}` : ''}${when ? ` on ${when}` : ''}`;
    const lead = result === 'succeeded' && isTransfer && paid ? `${payAmount(paid).text} sent from ${cutMiddle(paid.from, 6, 5)} to ${cutMiddle(paid.to, 6, 5)}${place}.`
        : `${title}${signer ? `, signed by ${cutMiddle(signer, 6, 5)},` : ''}${place}.`;
    const seo = { title: `${title} - ${SITE}`, description: [lead, feeAmount ? `Network fee ${feeAmount.text}.` : '', `${chip.text}.`].filter(Boolean).join(' ') };

    const wrong = Number.isSafeInteger(a.correctedFrom) && block !== null && a.correctedFrom !== block;
    return {
        title, result, chip,
        finality: a.finalized === true ? FINAL : a.finalized === false ? NOT_FINAL : null,
        meta: { time: a.time === undefined ? null : a.time, block, blockText: block !== null ? `Block ${group(block)}` : null },
        correction: wrong ? `The link pointed at block #${group(a.correctedFrom)}. The transaction is in block #${group(block)}; the address was corrected.` : null,
        panel, rows, batch,
        showCall: !!call && !(isTransfer && node.kind === 'transfer'),
        technical, eventCount: known ? events.length : null, seo
    };
}

// The call inside proxies and multisigs; through: what it went through, the nearest first.
function innermost(n, through = []) {
    let c = n;
    while ((c.kind === 'proxy' || c.kind === 'multisig') && c.inner) { through.unshift(c.kind); c = c.inner; }
    return c;
}

// The event that explains a part that failed deeper down.
function deepError(n) {
    if (!n) return null;
    for (const x of [n.inner, ...(n.items || [])]) {
        if (!x || (x.state !== 'failed' && x.state !== 'partly')) continue;
        const at = x.error !== null && x.error !== undefined ? x.error : deepError(x);
        if (at !== null) return at;
    }
    return n.error !== undefined ? n.error : null;
}
