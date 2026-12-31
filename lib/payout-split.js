// Pay out in parts that fit the block (live bug, 5 Dec 2026: "1010: Invalid Transaction: Transaction would exhaust
// the block limits"). Every staking.payoutStakers call is weighed by the runtime at the page maximum
// (maxExposurePageSize nominators), whatever the page really holds, so a utility.forceBatch of many unpaid eras
// is over the chain's max extrinsic weight and the pool refuses it before anything is paid.
//
// The rule here:
//   * the limits are the chain's own: system.blockWeights.perClass.normal.maxExtrinsic (or, when the runtime sets
//     none, maxBlock times the normal share minus the base extrinsic) and system.blockLength.max.normal, each kept
//     to PAYOUT_SAFETY (75%) so a fee multiplier or a weight that grows between query and inclusion still fits;
//   * a part is the largest prefix of the unpaid list, OLDEST ERA FIRST (the oldest expire first after
//     HISTORY_DEPTH), whose batch the chain itself weighs (paymentInfo / TransactionPaymentApi.query_info) under
//     those limits; when the batch cannot be weighed, a conservative count derived from one call's weight
//     (PAYOUT_FALLBACK_SHARE of the max), and when nothing can be weighed, from PAYOUT_WORST_CALL; never "all";
//   * one call alone over the limit is refused in plain words (it should not happen with paged payouts);
//   * before each part the claimed pages are read FRESH from the chain and a paid (era, validator) is not built;
//   * one signature per part: part 2 is planned only once part 1 is in a block, and then offered, not signed;
//   * a reward is paid only while its validator's stash is bonded (#192): the review leaves out the entries of a
//     validator that stopped staking and says how many, and the part's validators are read again just before signing.
//
// Import-free: every chain value arrives as an argument (codecs or plain values), so the tests drive it with the
// real mainnet 394 constants and plain mocks.

export const PAYOUT_SAFETY = Object.freeze({ num: 3n, den: 4n });
export const PAYOUT_FALLBACK_SHARE = Object.freeze({ num: 1n, den: 2n });
// Used only when the chain answers no weight query at all: above what 394 reports for one payoutStakers page.
export const PAYOUT_WORST_CALL = Object.freeze({ refTime: 200_000_000_000n, proofSize: 2_000_000n });
// A signed extrinsic is longer than the call: address, signature and extensions.
const SIGNED_OVERHEAD = 256n;
const MAX_TRIES = 8;

export const PAYOUT_SPLIT_TEXT = Object.freeze({
    blockFull: 'This payout is too large for one block, so nothing was paid. Open Pay out again: it will be split into smaller parts.',
    tooLarge: 'One of these payouts is too large for a block on its own, so it cannot be signed here. Nothing was sent.',
    readFailed: 'Could not check which rewards are already paid. Nothing was sent. Try again in a moment.',
    bondedReadFailed: 'Could not check that these rewards can still be paid. Nothing was sent. Try again in a moment.',
    // The same two when the chain never answered: the connection itself may be dead, and only a reload replaces it.
    readLate: 'Could not check which rewards are already paid. Nothing was sent. Try again; if it happens again, reload the page.',
    bondedReadLate: 'Could not check that these rewards can still be paid. Nothing was sent. Try again; if it happens again, reload the page.',
    finished: 'Every listed reward is paid out.'
});

// The same failures once a part of this run is in a block: "Nothing was sent" would be untrue.
export const payoutCheckFailedLaterText = (paid, timedOut) => `The earlier ${paid === 1 ? 'part was' : 'parts were'} paid, but the next one could not be checked. `
    + (timedOut ? 'Try again; if it happens again, reload the page.' : 'Try again in a moment.');

const big = (v) => {
    if (v == null) return null;
    if (typeof v === 'bigint') return v;
    if (typeof v === 'number') return BigInt(Math.floor(v));
    try { return BigInt(String(v.toString())); } catch (e) { return null; }
};
// An Option codec, a plain null, or the value itself.
const opt = (v) => {
    if (v == null) return null;
    if (typeof v === 'object' && 'isSome' in v && typeof v.unwrap === 'function') return v.isSome ? v.unwrap() : null;
    if (typeof v === 'object' && v.isNone === true) return null;
    return v;
};
// A weight: { refTime, proofSize } (V2, codec or plain) or a bare number (V1, ref time only).
export function weightOf(w) {
    if (w == null) return null;
    if (typeof w === 'object' && (w.refTime != null || w.proofSize != null)) return { refTime: big(w.refTime) ?? 0n, proofSize: big(w.proofSize) ?? 0n };
    const r = big(w);
    return r == null ? null : { refTime: r, proofSize: 0n };
}
const share = (v, s) => v * s.num / s.den;

// The chain's limits for one normal extrinsic, and the budget a payout part is held to.
export function payoutLimits(consts) {
    const sys = (consts && consts.system) || {};
    const bw = sys.blockWeights;
    const normal = bw && bw.perClass && bw.perClass.normal;
    if (!normal) throw new Error('The chain did not give its block weight limits.');
    let max = weightOf(opt(normal.maxExtrinsic));
    if (!max) {
        const total = weightOf(opt(normal.maxTotal)) || weightOf(bw.maxBlock);
        const base = weightOf(normal.baseExtrinsic) || { refTime: 0n, proofSize: 0n };
        if (!total) throw new Error('The chain did not give its block weight limits.');
        max = { refTime: total.refTime - base.refTime, proofSize: total.proofSize - base.proofSize };
    }
    const lenMax = sys.blockLength && sys.blockLength.max;
    const maxLength = big(lenMax && (lenMax.normal != null ? lenMax.normal : lenMax));
    if (maxLength == null) throw new Error('The chain did not give its block length limit.');
    return {
        maxExtrinsic: max, maxLength,
        budget: { refTime: share(max.refTime, PAYOUT_SAFETY), proofSize: share(max.proofSize, PAYOUT_SAFETY), length: share(maxLength, PAYOUT_SAFETY) },
        fallback: { refTime: share(max.refTime, PAYOUT_FALLBACK_SHARE), proofSize: share(max.proofSize, PAYOUT_FALLBACK_SHARE), length: share(maxLength, PAYOUT_FALLBACK_SHARE) }
    };
}

const lengthOf = (tx) => (big(tx && tx.encodedLength) ?? 0n) + SIGNED_OVERHEAD;
const fits = (w, len, b) => w.refTime <= b.refTime && w.proofSize <= b.proofSize && len <= b.length;
// How many calls of weight `w` and length `len` fit in `b` (0 when one does not).
function countIn(b, w, len) {
    let n = len > 0n ? b.length / len : 1n << 32n;
    if (w.refTime > 0n) n = n < b.refTime / w.refTime ? n : b.refTime / w.refTime;
    if (w.proofSize > 0n) n = n < b.proofSize / w.proofSize ? n : b.proofSize / w.proofSize;
    return Number(n > 1n << 32n ? 1n << 32n : n);
}

// Stable, oldest era first.
export function oldestFirst(entries) {
    return (entries || []).map((e, i) => [e, i]).sort((a, b) => (Number(a[0].era) - Number(b[0].era)) || (a[1] - b[1])).map(x => x[0]);
}

/**
 * The next part: the largest prefix of `entries` (oldest first) whose batch fits the budget.
 *   limits  payoutLimits(api.consts)
 *   build   (list) => tx, the explorer's own builder (batchTx of buildPayoutCall); one entry is the bare call
 *   weigh   async (tx) => weight, the chain's answer (tx.paymentInfo(signer)).weight
 *   max     an optional ceiling on the count
 * Returns { part, mode: 'measured' | 'fallback', weight, refused }.
 */
export async function planPayoutPart({ entries, limits, build, weigh, max = Infinity }) {
    const list = oldestFirst(entries);
    if (!list.length) return { part: [], mode: 'measured', weight: null, refused: null };
    const ask = async (n) => { try { return weightOf(await weigh(build(list.slice(0, n)))); } catch (e) { return null; } };
    const cap = Math.max(1, Math.min(list.length, Number.isFinite(max) ? max : list.length));
    const one = await ask(1);
    const oneLen = lengthOf(build(list.slice(0, 1)));
    const fallback = (w) => {
        const n = Math.min(cap, countIn(limits.fallback, w, oneLen));
        return n < 1 ? { part: [], mode: 'fallback', weight: null, refused: PAYOUT_SPLIT_TEXT.tooLarge }
            : { part: list.slice(0, n), mode: 'fallback', weight: null, refused: null };
    };
    if (!one) return fallback({ refTime: PAYOUT_WORST_CALL.refTime, proofSize: PAYOUT_WORST_CALL.proofSize });
    if (!fits(one, oneLen, limits.budget)) return { part: [], mode: 'measured', weight: one, refused: PAYOUT_SPLIT_TEXT.tooLarge };
    let n = Math.max(1, Math.min(cap, countIn(limits.budget, one, oneLen)));
    for (let i = 0; i < MAX_TRIES; i++) {
        if (n === 1) return { part: list.slice(0, 1), mode: 'measured', weight: one, refused: null };
        const w = await ask(n);
        if (!w) return fallback(one);
        if (fits(w, lengthOf(build(list.slice(0, n))), limits.budget)) return { part: list.slice(0, n), mode: 'measured', weight: w, refused: null };
        // Over: scale down by what the chain reported, at least one fewer.
        const scaled = w.refTime > 0n ? Number(BigInt(n) * limits.budget.refTime / w.refTime) : n - 1;
        n = Math.max(1, Math.min(n - 1, scaled));
    }
    return fallback(one);
}

const toNum = (v) => { const n = Number(v != null && typeof v.toString === 'function' ? v.toString() : v); return Number.isFinite(n) ? n : null; };
const numList = (v) => {
    if (!v) return [];
    const arr = Array.isArray(v) ? v : typeof v.toArray === 'function' ? v.toArray() : Array.from(v);
    return arr.map(toNum).filter(n => n != null);
};

// What the chain says now about one (era, validator): the claimed pages, the page count of a paged era, and
// whether the validator ledger lists the era as paid in full (eras before paging, and runtime 373). Read
// failures are thrown: the caller does not build a part on a guess.
export async function readPayoutClaim(api, era, validator) {
    const q = (api && api.query && api.query.staking) || {};
    const pages = q.claimedRewards ? numList(await q.claimedRewards(era, validator)) : [];
    let pageCount = null;
    if (q.erasStakersOverview) {
        const ov = opt(await q.erasStakersOverview(era, validator));
        if (ov && ov.pageCount != null) pageCount = toNum(ov.pageCount);
    }
    let legacy = false;
    if (pageCount == null && q.ledger) {
        let controller = validator;
        if (q.bonded) { const c = opt(await q.bonded(validator)); if (c) controller = c.toString(); }
        const ledger = opt(await q.ledger(controller));
        legacy = !!ledger && numList(ledger.legacyClaimedRewards || ledger.claimedRewards).includes(Number(era));
    }
    return { pages, pageCount, legacy };
}

// Paid already: in full before paging, the entry's own page, or (no page named: payoutStakers pays the next
// unclaimed page) every page of the era.
export function payoutClaimed(claim, entry) {
    if (!claim) return false;
    if (claim.legacy) return true;
    if (entry && entry.page != null) return claim.pages.includes(Number(entry.page));
    return claim.pageCount != null && claim.pages.length >= claim.pageCount;
}

const CLAIM_READS_AT_ONCE = 8;
// Order-preserving map with at most `limit` calls in flight; the first failure rejects the whole.
async function mapLimited(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out;
}

// The entries still unpaid on chain now, oldest first. Eras older than currentEra - historyDepth are dropped:
// the chain no longer pays them, so they leave the list (and are not read).
export async function unpaidNow(api, entries) {
    let list = oldestFirst(entries);
    const q = (api && api.query && api.query.staking) || {};
    const depth = api && api.consts && api.consts.staking ? toNum(api.consts.staking.historyDepth) : null;
    if (depth != null && q.currentEra) {
        const cur = opt(await q.currentEra());
        const now = cur ? toNum(cur) : null;
        if (now != null) list = list.filter(e => Number(e.era) >= now - depth);
    }
    const claims = await mapLimited(list, CLAIM_READS_AT_ONCE, (e) => readPayoutClaim(api, e.era, e.validator));
    return list.filter((e, i) => !payoutClaimed(claims[i], e));
}

// #192: the chain pays a reward only while its validator's stash is bonded (Staking.Bonded); for a validator that
// stopped staking payoutStakers fails with NotStash and only the fee is charged. Splits `entries` into the ones whose
// validator is bonded now (read fresh, once per validator) and the ones whose validator is not. A failed read is
// thrown: nothing is signed on a guess. A chain without the query keeps every entry.
export async function payoutBonded(api, entries) {
    const list = Array.from(entries || []);
    const q = (api && api.query && api.query.staking) || {};
    if (!q.bonded) return { kept: list, gone: [] };
    const stashes = Array.from(new Set(list.map(e => String(e.validator))));
    const bonded = await mapLimited(stashes, CLAIM_READS_AT_ONCE, async (v) => opt(await q.bonded(v)) != null);
    const out = new Set(stashes.filter((v, i) => !bonded[i]));
    return { kept: list.filter(e => !out.has(String(e.validator))), gone: list.filter(e => out.has(String(e.validator))) };
}
export const NOT_BONDED_HELP = '/help/claiming-rewards#validator-stopped';
// "2 rewards can't be paid because their validator stopped staking."
export const payoutNotBondedText = (n) => (n === 1 ? '1 reward can\'t be paid because its validator stopped staking.'
    : `${n} rewards can't be paid because their validator stopped staking.`);
// The same line as a link to the help paragraph (the Unpaid Rewards tile, the Staking Rewards page).
export const notBondedLinkHtml = (n, esc) => `<a href="${NOT_BONDED_HELP}" class="item-link">${esc(payoutNotBondedText(n))}</a>`;

// "Pay out part 1 of 3"
export const payoutPartTitle = (v) => `Pay out part ${v.index} of ${v.total}`;
const plural = (n, one, many) => (n === 1 ? one : many);
// "This signature pays out 14 entries: eras 400 to 413."
export function payoutPartLine(part) {
    const eras = Array.from(new Set((part || []).map(e => Number(e.era)))).sort((a, b) => a - b);
    const run = eras.length > 1 && eras[eras.length - 1] - eras[0] === eras.length - 1;
    const which = eras.length === 1 ? `era ${eras[0]}` : run ? `eras ${eras[0]} to ${eras[eras.length - 1]}` : `eras ${eras.join(', ')}`;
    return `This signature pays out ${part.length} ${plural(part.length, 'entry', 'entries')}: ${which}.`;
}
// The part was sent but never seen in a block (a silent wallet, an unreadable result): not a failure, not a success.
export const payoutUnconfirmedText = (v) => `Part ${v.index} of ${v.total} was not confirmed in a block. Check your recent transactions, then open Pay out again.`;
// "Part 2 of 5 did not go through: Rejected in wallet. ..." (exported: the modal shows it at once, in onError).
export const payoutStoppedText = (v, reason) => `Part ${v.index} of ${v.total} did not go through: ${String(reason || 'it failed').replace(/\.$/, '')}. ` +
    'Parts already paid stay paid. Open Pay out again to continue with what is still unpaid.';

// The pool's 1010 "would exhaust the block limits", in plain words; anything else as written.
export function payoutErrorText(text) {
    return /exhaust(s)? the block limits/i.test(String(text || '')) ? PAYOUT_SPLIT_TEXT.blockFull : text;
}

// Why signing a part ended, from its error: unconfirmed (sent, not seen in a block), plain (its own whole sentence).
export const payoutStopText = (view, e) => (e && e.unconfirmed ? payoutUnconfirmedText(view) : e && e.plain ? e.message : payoutStoppedText(view, payoutErrorText(e && e.message ? e.message : e)));

/**
 * One signature per part, in order.
 *   recompute  async () => entries still unpaid (a fresh chain read, unpaidNow)
 *   plan       async (entries) => planPayoutPart(...)
 *   bonded     async (entries) => { kept, gone }: the entries whose validator is bonded now (payoutBonded), asked
 *              before a part is planned and again just before it is signed (#192); by default every entry is kept
 *   within     (promise) => promise: the time limit of one check (all its reads together), rejecting with timedOut: true
 *              when it passes; by default none. A check past its limit stops the sequence with nothing signed, and what
 *              the chain says later is dropped
 *   sign       (part, view) => Promise: resolves when the part is in a block, rejects when it failed (plain: true,
 *              the message is shown as written)
 *   render     (view) => void; view = { phase, index, total, part, paid, message, gone }
 *              phase: 'checking' | 'review' | 'signing' | 'finished' | 'stopped' | 'refused'
 *              gone: the entries left out because their validator stopped staking
 */
export function createPayoutSequence({ recompute, plan, sign, render, bonded = async (list) => ({ kept: list, gone: [] }), within = (p) => p }) {
    const idle = () => ({ phase: 'idle', index: 0, total: 0, part: null, paid: 0, message: '', gone: [] });
    let view = idle();
    const show = (v) => { view = { ...view, ...v }; render(view); return view; };
    const failText = (failed, late) => (e) => {
        const timedOut = !!(e && e.timedOut);
        return view.paid > 0 ? payoutCheckFailedLaterText(view.paid, timedOut) : PAYOUT_SPLIT_TEXT[timedOut ? late : failed];
    };
    const readText = failText('readFailed', 'readLate'), bondedText = failText('bondedReadFailed', 'bondedReadLate');
    async function prepare() {
        show({ phase: 'checking', part: null, message: '', gone: [], neutral: false });
        let words = readText;   // which read a failure or the time limit stopped
        // Reads only, and returns what to show: a check past its limit paints nothing.
        const check = async () => {
            const unpaid = await recompute();
            words = bondedText;
            const { kept: left, gone } = await bonded(unpaid);
            words = readText;
            if (!left.length && gone.length && !view.paid) return { phase: 'refused', gone, message: payoutNotBondedText(gone.length) };
            // After a paid part, what is left may all be from validators that stopped staking: the sequence ends, and says
            // how many cannot be paid rather than that every listed reward is paid out.
            if (!left.length) return { phase: 'finished', gone, message: gone.length ? payoutNotBondedText(gone.length) : view.paid ? PAYOUT_SPLIT_TEXT.finished : '' };
            const p = await plan(left);
            if (!p.part.length) return { phase: 'refused', message: p.refused || PAYOUT_SPLIT_TEXT.tooLarge };
            const index = view.paid + 1;
            const total = view.paid + 1 + Math.ceil((left.length - p.part.length) / p.part.length);
            return { phase: 'review', index, total, part: p.part, mode: p.mode, gone };
        };
        let next;
        try { next = await within(check()); } catch (e) { next = { phase: 'stopped', message: words(e) }; }
        return show(next);
    }
    return {
        view: () => view,
        start: async () => { view = idle(); return prepare(); },
        // Signs the part on review (or the part of it the modal still lists); resolves once the next part is offered
        // (or the sequence ended). The part's validators are read again first: one that stopped staking is left out,
        // and with none left nothing is signed (#192).
        async confirm(part = view.part) {
            if (view.phase !== 'review') return view;
            show({ phase: 'signing', part });
            let kept, gone;
            try { ({ kept, gone } = await within(bonded(part))); } catch (e) { return show({ phase: 'stopped', message: bondedText(e) }); }
            if (!kept.length) return show({ phase: 'stopped', gone: view.gone.concat(gone), message: `${payoutNotBondedText(gone.length)} Nothing was sent.` });
            if (gone.length) show({ part: kept, gone: view.gone.concat(gone) });
            try { await sign(kept, view); } catch (e) {
                return show({ phase: 'stopped', message: payoutStopText(view, e), ...(e && e.neutral && { neutral: true }) });   // neutral: no failure (a no in the wallet, or it can still go through)
            }
            show({ paid: view.paid + 1 });
            return prepare();
        }
    };
}
