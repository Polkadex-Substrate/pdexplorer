// The unpaid rewards index (story #179, docs/unpaid-rewards-index.md).
//
// The math is pallet-staking's do_payout_stakers_by_page, per (era, validator, page), in planck:
//   validatorTotal  = perbill(points[v], totalPoints) * eraReward
//   commissionTotal = commission[v] * validatorTotal
//   leftover        = validatorTotal - commissionTotal
//   validator share = perbill(own(page), total) * leftover + perbill(pageStake(page), total) * commissionTotal
//   nominator share = perbill(value, total) * leftover
// where perbill(a, b) is Perbill::from_rational (rounds down, saturates at one) and `p * x` is Perbill * Balance
// (nearest, ties down). The validator's own stake is on page 0 only (paged); a legacy clipped exposure is one page
// whose stake is total + own, which saturates to the whole commission. lib/unclaimed-rewards.js (the on-demand
// path) calls pagePayouts too, so both give the same numbers.
//
// An era with only legacy (clipped) exposure on a paged runtime (the eras elected before 392) is listed as one page,
// page 0, from ErasStakersClipped (#188): pallet-staking 45.1.0 (runtime 394) pays it, EraInfo::get_page_count being
// 1 for an era with no ErasStakersOverview and get_paged_exposure returning the clipped exposure for page 0. It is
// paid when ClaimedRewards(era, validator) holds page 0 (paid by the paged runtime) or the validator ledger's
// legacyClaimedRewards holds the era (paid by the old runtime). legacyOnlyEra only counts such eras (legacyEras).
// A runtime without paged exposure (373) pays its legacy eras the same way.
//
// runUnpaidIndexCycle is the indexer's cycle: drop eras past the history depth, apply payout evidence since the
// watermark (PayoutStarted rows the chain index stored), index the eras of the window that have no marker yet, and
// write the watermark. `store` is db.js. The only import is lib/era-exposure.js (itself import-free).

import { readEraExposureIndex, isZeroBalance } from './era-exposure.js';

export const PERBILL_ONE = 1_000_000_000n;

function big(v) {
    if (v == null) return 0n;
    if (typeof v === 'bigint') return v;
    if (v && typeof v.unwrap === 'function' && !('isSome' in v)) v = v.unwrap();
    try { return BigInt(v.toString()); } catch (_) { return 0n; }
}
const toNum = (v) => {
    if (v == null) return null;
    const n = Number(String(typeof v.toString === 'function' ? v.toString() : v).replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
};

// Perbill::from_rational(a, b): rounds down; one when a > b or b is zero.
export function perbillFromRational(a, b) {
    const p = big(a), q = big(b);
    if (q === 0n || p > q) return PERBILL_ONE;
    return p * PERBILL_ONE / q;
}

// Perbill * Balance: nearest, a tie rounds down.
export function perbillMul(parts, x) {
    const n = big(x) * big(parts);
    const q = n / PERBILL_ONE, r = n % PERBILL_ONE;
    return 2n * r > PERBILL_ONE ? q + 1n : q;
}

// The pages the pallet pays for one exposure (lib/era-exposure.js readEraExposureIndex shape): a legacy exposure is
// page 0; a paged one has pageCount pages, one when it has none but own stake; a page with no stored entry is
// empty (ErasStakersPaged unwrap_or_default).
export function exposurePages(exp) {
    if (!exp) return [];
    const stored = Array.isArray(exp.pages) ? exp.pages : [];
    if (exp.source === 'legacy') {
        const pg = stored[0] || { pageTotal: exp.total, others: [] };
        return [{ page: 0, pageTotal: big(pg.pageTotal), others: pg.others || [] }];
    }
    let count = Number(exp.pageCount) || 0;
    for (const pg of stored) count = Math.max(count, Number(pg.page) + 1);
    if (count === 0 && big(exp.own) > 0n) count = 1;
    const byPage = new Map(stored.map(pg => [Number(pg.page), pg]));
    const out = [];
    for (let p = 0; p < count; p++) {
        const pg = byPage.get(p);
        out.push({ page: p, pageTotal: pg ? big(pg.pageTotal) : 0n, others: (pg && pg.others) || [] });
    }
    return out;
}

/**
 * What every page of one validator's exposure pays, in planck.
 * Returns [{ page, validator: bigint, nominators: [{ who, amount: bigint }] }].
 */
export function pagePayouts({ eraReward, totalPoints, validatorPoints, commission, exposure }) {
    const pages = exposurePages(exposure);
    const reward = big(eraReward), tp = big(totalPoints), vp = big(validatorPoints);
    const total = big(exposure && exposure.total);
    if (reward === 0n || tp === 0n || vp === 0n || total === 0n) return pages.map(pg => ({ page: pg.page, validator: 0n, nominators: [] }));
    const validatorTotal = perbillMul(perbillFromRational(vp, tp), reward);
    const commissionTotal = perbillMul(big(commission), validatorTotal);
    const leftover = validatorTotal > commissionTotal ? validatorTotal - commissionTotal : 0n;
    const own = big(exposure.own);
    const legacy = exposure.source === 'legacy';
    return pages.map(pg => {
        const ownHere = legacy || pg.page === 0 ? own : 0n;
        const stake = legacy ? total + own : pg.pageTotal + ownHere;
        const validator = perbillMul(perbillFromRational(ownHere, total), leftover) + perbillMul(perbillFromRational(stake, total), commissionTotal);
        const nominators = pg.others.map(o => ({ who: o.who, amount: perbillMul(perbillFromRational(big(o.value), total), leftover) }));
        return { page: pg.page, validator, nominators };
    });
}

/**
 * Every (address, era, validator, page) one era still owes. index: readEraExposureIndex; points:
 * { total, individual: Map|object }; commissionOf(v) -> Perbill parts; isPageClaimed(v, page, source).
 * A validator with zero points and a share of zero planck are not rows (the pallet pays nothing for them).
 */
export function eraUnpaidRows({ era, index, eraReward, points, commissionOf, isPageClaimed }) {
    const rows = [];
    if (!index) return rows;
    const ind = (points && points.individual) || new Map();
    const pointsOf = (v) => big(ind instanceof Map ? ind.get(v) : ind[v]);
    for (const [validator, exp] of index) {
        const vp = pointsOf(validator);
        if (vp === 0n) continue;
        const pages = pagePayouts({ eraReward, totalPoints: points && points.total, validatorPoints: vp, commission: commissionOf(validator), exposure: exp });
        for (const pg of pages) {
            if (isPageClaimed(validator, pg.page, exp.source)) continue;
            if (pg.validator > 0n) rows.push({ address: validator, era, validator, page: pg.page, amount: pg.validator, role: 'validator' });
            for (const n of pg.nominators) if (n.amount > 0n) rows.push({ address: n.who, era, validator, page: pg.page, amount: n.amount, role: 'nominator' });
        }
    }
    return rows;
}

/**
 * True when `index` (readEraExposureIndex) holds only legacy (clipped) exposures and the runtime has paged exposure
 * (Staking.ErasStakersOverview): an era elected before 392. It is listed as page 0 like any legacy era (#188); this
 * only reports it (the watermark's legacyEras, computeStashUnclaimed's legacyEras).
 */
export function legacyOnlyEra(api, index) {
    const q = (api && api.query && api.query.staking) || {};
    if (!q.erasStakersOverview || !index || !index.size) return false;
    for (const exp of index.values()) if (!exp || exp.source !== 'legacy') return false;
    return true;
}

/**
 * Stored rows of one address summed per (era, validator), in planck: the shape the API serves
 * ([{ era, validator, amountPlanck }], newest era first).
 */
export function aggregateUnpaid(rows) {
    const by = new Map();
    for (const r of rows || []) {
        if (!r) continue;
        const k = `${Number(r.era)}|${r.validator}`;
        const cur = by.get(k) || { era: Number(r.era), validator: r.validator, sum: 0n };
        cur.sum += big(r.amountPlanck != null ? r.amountPlanck : r.amount);
        by.set(k, cur);
    }
    return [...by.values()]
        .filter(r => r.sum > 0n)
        .sort((a, b) => b.era - a.era || (a.validator < b.validator ? -1 : a.validator > b.validator ? 1 : 0))
        .map(r => ({ era: r.era, validator: r.validator, amountPlanck: r.sum.toString() }));
}

/**
 * A stored staking.PayoutStarted (events.data, toHuman: { eraIndex: '1,234', validatorStash, page, next }, or an
 * array [era, validator, page?]). No page (a runtime before paged payouts) is the single page 0.
 * Returns { era, validator, page } or null.
 */
export function parsePayoutStarted(data, normalize = null) {
    if (!data || typeof data !== 'object') return null;
    const arr = Array.isArray(data);
    const era = toNum(arr ? data[0] : data.eraIndex);
    const who = arr ? data[1] : (data.validatorStash != null ? data.validatorStash : data.validator_stash);
    const rawPage = arr ? data[2] : data.page;
    const page = rawPage == null ? 0 : toNum(rawPage);
    if (era == null || page == null || who == null || typeof who === 'object') return null;
    let validator = String(who);
    if (normalize) { try { validator = normalize(validator); } catch (_) { return null; } }
    return { era, validator, page };
}

function eraList(v) {
    if (!v) return [];
    const arr = Array.isArray(v) ? v : (typeof v.toArray === 'function' ? v.toArray() : Array.from(v));
    return arr.map(toNum).filter(n => n != null);
}
// Eras a validator's ledger records as paid in full (392+: legacyClaimedRewards, frozen; 373: claimedRewards).
function ledgerEras(ledger) {
    if (!ledger) return [];
    if (ledger.isSome !== undefined) {
        if (!ledger.isSome) return [];
        ledger = ledger.unwrap();
    }
    return eraList(ledger.legacyClaimedRewards || ledger.claimedRewards);
}
const keyArg = (key, i) => { const a = key && key.args; return a && a[i] != null ? a[i] : null; };

/**
 * One era read from the chain and turned into rows. Reads, in this order: ErasValidatorReward (None: the era has
 * not ended, status 'not-ready'), the exposure (lib/era-exposure.js, three entries scans; nothing: 'empty'; only
 * legacy exposure on a paged runtime: listed as page 0, `legacy: true`),
 * ErasRewardPoints, ErasValidatorPrefs and ClaimedRewards for the era (entries scans), and the ledger only for a
 * validator whose exposure is legacy (on 392+ legacyClaimedRewards is frozen, so `ledgerCache` keeps it across
 * cycles; on 373 the ledger is the live claimed list and is read every time).
 */
export async function readEraUnpaid(api, era, { normalize = null, ledgerCache = null } = {}) {
    const q = (api && api.query && api.query.staking) || {};
    const norm = (a) => {
        const s = a == null ? '' : a.toString();
        if (!normalize) return s;
        try { return normalize(s); } catch (_) { return s; }
    };
    const rewardOpt = q.erasValidatorReward ? await q.erasValidatorReward(era) : null;
    if (!rewardOpt || (rewardOpt.isSome !== undefined && !rewardOpt.isSome)) return { status: 'not-ready' };
    const eraReward = rewardOpt.isSome !== undefined ? rewardOpt.unwrap() : rewardOpt;
    const index = await readEraExposureIndex(api, era, normalize);
    if (!index.size) return { status: 'empty' };
    const legacy = legacyOnlyEra(api, index);
    if (isZeroBalance(eraReward)) return { status: 'ok', rows: [], validators: index.size, legacy };

    const pts = q.erasRewardPoints ? await q.erasRewardPoints(era) : null;
    const individual = new Map();
    if (pts && pts.individual) {
        const ind = pts.individual;
        if (typeof ind.entries === 'function') for (const [k, v] of ind.entries()) individual.set(norm(k), v);
        else for (const k of Object.keys(ind)) individual.set(norm(k), ind[k]);
    }

    const commission = new Map();
    if (q.erasValidatorPrefs && typeof q.erasValidatorPrefs.entries === 'function') {
        for (const [key, prefs] of await q.erasValidatorPrefs.entries(era)) {
            const v = norm(keyArg(key, 1));
            if (index.has(v)) commission.set(v, prefs && prefs.commission != null ? prefs.commission : 0);
        }
    } else if (q.erasValidatorPrefs) {
        for (const v of index.keys()) { const prefs = await q.erasValidatorPrefs(era, v); commission.set(v, prefs && prefs.commission != null ? prefs.commission : 0); }
    }

    const claimed = new Map();
    if (q.claimedRewards && typeof q.claimedRewards.entries === 'function') {
        for (const [key, pages] of await q.claimedRewards.entries(era)) claimed.set(norm(keyArg(key, 1)), new Set(eraList(pages)));
    } else if (q.claimedRewards) {
        for (const v of index.keys()) claimed.set(v, new Set(eraList(await q.claimedRewards(era, v))));
    }

    const live = !q.claimedRewards;   // 373: the ledger is the claimed list itself
    const paidInFull = new Map();
    for (const [v, exp] of index) {
        if (!live && exp.source !== 'legacy') continue;
        let eras = (!live && ledgerCache) ? ledgerCache.get(v) : undefined;
        if (!eras) {
            let list = [];
            try {
                let controller = v;
                if (q.bonded) { const c = await q.bonded(v); if (c && c.isSome) controller = c.unwrap().toString(); }
                if (q.ledger) list = ledgerEras(await q.ledger(controller));
            } catch (_) { list = []; }
            eras = new Set(list);
            if (!live && ledgerCache) ledgerCache.set(v, eras);
        }
        paidInFull.set(v, eras.has(era));
    }

    const rows = eraUnpaidRows({
        era, index, eraReward,
        points: { total: pts ? pts.total : 0, individual },
        commissionOf: (v) => commission.get(v) || 0,
        isPageClaimed: (v, page) => !!paidInFull.get(v) || !!(claimed.get(v) && claimed.get(v).has(page))
    });
    return { status: 'ok', rows, validators: index.size, legacy };
}

// Counts the staking storage reads of one era read, for the operator's log line.
function counted(api) {
    const n = { reads: 0 };
    const staking = api && api.query && api.query.staking;
    if (!staking) return { api, n };
    const wrapped = new Proxy(staking, {
        get(t, k) {
            const fn = t[k];
            if (typeof fn !== 'function') return fn;
            const w = (...a) => { n.reads++; return fn(...a); };
            if (typeof fn.entries === 'function') w.entries = (...a) => { n.reads++; return fn.entries(...a); };
            return w;
        }
    });
    return { api: { query: { staking: wrapped }, consts: api.consts }, n };
}

/**
 * One indexer cycle. Reads activeEra and currentEra (two values) every time; reads era storage only for eras of
 * the window `currentEra - HistoryDepth .. activeEra - 1` that have no marker yet (the whole window once, on the
 * first run; one era when an era has ended). Payout evidence comes from `store` (the chain index's stored events),
 * in (appliedBlock, evidenceBound], at most maxEvidenceBlocks per cycle. The first cycle starts appliedBlock at
 * evidenceBound; nothing is indexed before the evidence watermark exists (otherwise a payout between the state read
 * and the first watermark would never be applied). An era with only legacy exposure is listed as page 0 and counted
 * in the watermark (legacyEras). Before #188 such an era got its marker and no rows: the first cycle after #188
 * clears the markers of the eras the watermark counts in legacyEras, so they are read again, and records
 * legacyRelisted in the watermark so this happens once. isCurrent() false means the cycle was abandoned at its
 * timeout and a newer one may run: it then writes no era rows and no watermark.
 */
export async function runUnpaidIndexCycle({ api, store, normalize = null, evidenceBound = null, maxEras = 4, maxEvidenceBlocks = 20_000,
    ledgerCache = new Map(), log = console, now = () => Date.now(), isCurrent = () => true }) {
    const out = { window: null, indexed: [], dropped: [], legacy: [], evidence: { from: null, to: null, pages: 0, removed: 0 }, notReady: null, watermark: null, abandoned: false };
    const q = api && api.query && api.query.staking;
    if (!q || !q.activeEra) return out;
    const activeOpt = await q.activeEra();
    if (!activeOpt || !activeOpt.isSome) return out;
    const activeEra = toNum(activeOpt.unwrap().index);
    let currentEra = activeEra;
    if (q.currentEra) {
        const c = await q.currentEra();
        if (c && c.isSome) currentEra = toNum(c.unwrap());
        else if (c != null && c.isSome === undefined && toNum(c) != null) currentEra = toNum(c);
    }
    const hdRaw = api.consts && api.consts.staking && api.consts.staking.historyDepth;
    const depth = toNum(hdRaw) || 84;
    const windowStart = Math.max(currentEra - depth, 0);
    const targetEra = activeEra - 1;
    out.window = { start: windowStart, end: targetEra };
    const prev = store.getUnpaidWatermark() || {};

    // #188: the eras the #179 code skipped as legacy (marker, no rows) are read again, once.
    if (!prev.legacyRelisted) {
        const skipped = (Array.isArray(prev.legacyEras) ? prev.legacyEras : []).map(Number).filter(e => Number.isFinite(e) && e >= windowStart);
        const n = skipped.length ? store.unmarkUnpaidEras(skipped) : 0;
        store.setUnpaidWatermark({ legacyRelisted: true });
        prev.legacyRelisted = true;
        if (n) log.log(`[unpaid-index] era ${skipped.join(', ')} had only legacy exposure and was skipped by an earlier version: read again as page 0`);
    }

    // Eras past the history depth can no longer be paid out.
    const dropped = store.dropUnpaidErasBefore(windowStart);
    if (dropped && dropped.eras && dropped.eras.length) {
        out.dropped = dropped.eras;
        log.log(`[unpaid-index] era ${dropped.eras.join(', ')} left the history depth: ${dropped.rows} row(s) dropped`);
    }

    // Payout evidence since the last applied block.
    const bound = evidenceBound == null || !Number.isFinite(Number(evidenceBound)) ? null : Number(evidenceBound);
    let applied = prev.appliedBlock == null || !Number.isFinite(Number(prev.appliedBlock)) ? null : Number(prev.appliedBlock);
    if (bound !== null && applied === null) {
        store.setUnpaidWatermark({ appliedBlock: bound });
        applied = bound;
        out.evidence = { from: bound, to: bound, pages: 0, removed: 0 };
        log.log(`[unpaid-index] first run: payouts are applied from block ${bound + 1}; eras ${windowStart}..${targetEra} are read up to ${maxEras} per cycle`);
    } else if (bound !== null && bound > applied) {
        const to = Math.min(bound, applied + Math.max(1, maxEvidenceBlocks));
        const ev = store.applyUnpaidEvidence(applied, to, { normalize });
        out.evidence = { from: applied + 1, to, pages: ev.pages, removed: ev.removed };
        if (ev.pages || ev.unreadable) log.log(`[unpaid-index] blocks ${applied + 1}..${to}: ${ev.pages} payout page(s) applied, ${ev.removed} row(s) removed${ev.unreadable ? `, ${ev.unreadable} unreadable event(s) skipped` : ''}`);
        applied = to;
    }

    // Eras of the window without a marker, oldest first.
    const have = new Set(store.getUnpaidIndexedEras());
    const todo = [];
    for (let e = windowStart; e <= targetEra; e++) if (!have.has(e)) todo.push(e);
    if (todo.length && applied === null) log.warn('[unpaid-index] the chain index has no hole-free mark yet; eras are read once it has');
    else if (todo.length) {
        for (const era of todo.slice(0, Math.max(1, maxEras))) {
            const t0 = now();
            const c = counted(api);
            const r = await readEraUnpaid(c.api, era, { normalize, ledgerCache });
            if (!isCurrent()) {
                out.abandoned = true;
                log.warn(`[unpaid-index] era ${era} read by a cycle abandoned at its timeout; not written`);
                return out;
            }
            if (r.status !== 'ok') {
                out.notReady = era;
                log.warn(`[unpaid-index] era ${era} not ready (${r.status === 'not-ready' ? 'no ErasValidatorReward yet' : 'exposure read empty'}); retrying next cycle`);
                break;
            }
            store.replaceUnpaidEra(era, r.rows, { validators: r.validators, atBlock: applied });
            have.add(era);
            out.indexed.push(era);
            const left = todo.filter(e => !have.has(e)).length;
            if (r.legacy) out.legacy.push(era);
            log.log(`[unpaid-index] era ${era} indexed${r.legacy ? ' (legacy clipped exposure, page 0)' : ''}: ${r.rows.length} unpaid row(s), ${r.validators} validator(s), ${c.n.reads} chain read(s), ${now() - t0} ms${left ? `; ${left} era(s) left` : ''}`);
        }
    }

    let indexedEra = null;
    for (let e = windowStart; e <= targetEra && have.has(e); e++) indexedEra = e;
    const complete = targetEra < windowStart || indexedEra === targetEra;
    if (!isCurrent()) { out.abandoned = true; return out; }
    // The eras of the window listed from legacy (clipped) exposure as page 0 (the index status counts them).
    const legacyEras = [...new Set([...(Array.isArray(prev.legacyEras) ? prev.legacyEras : []), ...out.legacy])]
        .map(Number).filter(e => e >= windowStart && have.has(e)).sort((a, b) => a - b);
    store.setUnpaidWatermark({ indexedEra, targetEra, windowStart, backfillComplete: complete, everComplete: !!(prev.everComplete || complete), legacyEras, updatedAt: now() });
    if (complete && !prev.everComplete) log.log(`[unpaid-index] backfill complete: eras ${windowStart}..${targetEra} indexed; from now on a cycle reads only an era that ended and the blocks since block ${applied}`);
    out.watermark = store.getUnpaidWatermark();
    return out;
}
