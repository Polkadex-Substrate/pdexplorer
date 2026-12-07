// Unpaid (unclaimed) staking rewards for one stash, computed from chain state.
//
// WHY THIS FILE EXISTS
//
// recomputeUnclaimed used api.derive.staking.stakerRewards from
// @polkadot/api-derive 17.0.2. Its exposure source, _eraExposure, reads ONLY
// erasStakersPaged whenever the runtime has that item. On spec 392 every era
// elected before the upgrade (still claimable inside HistoryDepth) lives in
// the legacy stores, so the derive saw no exposure for those eras and the
// stash's unpaid pre-392 rewards silently dropped out of the explorer's
// "unclaimed" list. Chain payouts were never affected; the display was.
//
// The rule here is the one lib/era-exposure.js applies everywhere else:
// paged (overview + pages) first, legacy for an era with no paged data.
// #179 review: on a paged runtime an era with only legacy (clipped) exposure
// is not listed (lib/unpaid-index.js legacyOnlyEra), as in the unpaid rewards
// index: the pallet may no longer pay it. On 373 legacy eras are still listed.
// Claimed state per (era, validator):
//   392: staking.claimedRewards(era, validator) lists the paid pages, and the
//        validator ledger's legacyClaimedRewards lists eras paid in full
//        before the upgrade
//   373: the validator ledger's claimedRewards lists eras paid in full
//
// The imports are lib/era-exposure.js and lib/unpaid-index.js (the per-page
// payout math, story #179), neither of which imports anything else here, so
// the tests can drive this with real codecs built from the fixture metadata or
// with plain mocks.

import { readEraExposureIndex, isZeroBalance } from './era-exposure.js';
import { pagePayouts, legacyOnlyEra, legacyEraMessage } from './unpaid-index.js';

// Eras already logged as legacy-only, per logger, so each is said once (bounded: cleared past 1024 eras).
const legacyLogged = new WeakMap();
function noteLegacyEra(log, era) {
    if (!log || typeof log.warn !== 'function') return;
    let seen = legacyLogged.get(log);
    if (!seen) { seen = new Set(); legacyLogged.set(log, seen); }
    if (seen.has(era)) return;
    if (seen.size >= 1024) seen.clear();
    seen.add(era);
    log.warn(`Unclaimed rewards: ${legacyEraMessage(era)}`);
}

function big(v) {
    if (v == null) return 0n;
    if (typeof v === 'bigint') return v;
    if (v && typeof v.unwrap === 'function' && !('isSome' in v)) v = v.unwrap();
    try { return BigInt(v.toString()); } catch (_) { return 0n; }
}

function toNum(v) {
    if (v == null) return null;
    const n = Number(typeof v.toString === 'function' ? v.toString() : v);
    return Number.isFinite(n) ? n : null;
}

function eraList(v) {
    if (!v) return [];
    const arr = Array.isArray(v) ? v : (typeof v.toArray === 'function' ? v.toArray() : Array.from(v));
    return arr.map(toNum).filter(n => n != null);
}

// Eras the ledger records as fully paid. 392 renamed the field to
// legacyClaimedRewards (it is no longer written); 373 calls it claimedRewards.
export function ledgerClaimedEras(ledger) {
    if (!ledger) return [];
    if (ledger.isSome !== undefined) {
        if (!ledger.isSome) return [];
        ledger = ledger.unwrap();
    }
    return eraList(ledger.legacyClaimedRewards || ledger.claimedRewards);
}

/**
 * The pure part: what `stash` is owed in one era from the exposure index of
 * that era, the era's reward data and the claimed pages per validator.
 *
 *   index        Map from readEraExposureIndex
 *   eraReward    raw total validator payout for the era (bigint-able)
 *   points       { total, individual: Map|object validator -> points }
 *   commissionOf validator -> Perbill parts (bigint-able, 0..1e9)
 *   isPageClaimed (validator, page, source) -> boolean
 *
 * Returns [{ validator, amount (raw bigint) }], one per validator still owing
 * the stash something: the sum of its unpaid pages. The per-page amounts are
 * lib/unpaid-index.js pagePayouts, pallet-staking's do_payout_stakers_by_page
 * with its Perbill rounding (story #179): the unpaid rewards index uses the same
 * function, so this on-demand path and the index give the same numbers.
 */
export function stashEraPayouts(index, stash, { eraReward, points, commissionOf, isPageClaimed }) {
    const out = [];
    const reward = big(eraReward);
    const totalPoints = big(points && points.total);
    if (reward === 0n || totalPoints === 0n || !index) return out;
    const individual = (points && points.individual) || {};
    const pointsOf = (v) => big(individual instanceof Map ? individual.get(v) : individual[v]);

    for (const [validator, exp] of index) {
        if (big(exp.total) === 0n) continue;
        const valPoints = pointsOf(validator);
        if (valPoints === 0n) continue;
        const isSelf = validator === stash;
        const pages = pagePayouts({ eraReward: reward, totalPoints, validatorPoints: valPoints, commission: commissionOf(validator), exposure: exp });
        let amount = 0n;
        for (const pg of pages) {
            const share = isSelf ? pg.validator : ((pg.nominators.find(n => n.who === stash) || {}).amount || 0n);
            if (share > 0n && !isPageClaimed(validator, pg.page, exp.source)) amount += share;
        }
        if (amount > 0n) out.push({ validator, amount });
    }
    return out;
}

function pointsFromCodec(p) {
    if (!p) return { total: 0n, individual: new Map() };
    const individual = new Map();
    const ind = p.individual;
    if (ind && typeof ind.entries === 'function') {
        for (const [k, v] of ind.entries()) individual.set(k.toString(), v);
    } else if (ind && typeof ind === 'object') {
        for (const k of Object.keys(ind)) individual.set(k, ind[k]);
    }
    return { total: p.total, individual };
}

/**
 * Unpaid rewards for `stash` over `eras` (oldest to newest, completed eras).
 *
 * opts:
 *   normalize    address canonicaliser applied to every account read
 *   indexCache   Map era -> exposure index; completed eras are immutable, so
 *                one index serves every stash (the derive cached the same way)
 *   log          where an era skipped for having only legacy exposure is
 *                said, once per era (default none)
 *
 * Returns { rows: [{ era, validator, amount (raw bigint) }], emptyEras: [],
 * legacyEras: [] }. legacyEras are eras with only legacy exposure on a paged
 * runtime: nothing is listed for them.
 * emptyEras are eras whose exposure read came back with no validators at all,
 * which no elected era can have: the read failed, the caller must not treat
 * the era as "nothing owed".
 */
export async function computeStashUnclaimed(api, stash, eras, { normalize = null, indexCache = null, log = null } = {}) {
    const q = (api && api.query && api.query.staking) || {};
    const rows = [];
    const emptyEras = [];
    const legacyEras = [];
    const ledgerEras = new Map();
    const norm = (a) => {
        const s = a == null ? '' : a.toString();
        if (!normalize) return s;
        try { return normalize(s); } catch (_) { return s; }
    };
    const me = norm(stash);

    async function claimedErasOf(validator) {
        if (ledgerEras.has(validator)) return ledgerEras.get(validator);
        let eras = [];
        try {
            let controller = validator;
            if (q.bonded) {
                const c = await q.bonded(validator);
                if (c && c.isSome) controller = c.unwrap().toString();
            }
            if (q.ledger) eras = ledgerClaimedEras(await q.ledger(controller));
        } catch (_) { eras = []; }
        const set = new Set(eras);
        ledgerEras.set(validator, set);
        return set;
    }

    for (const era of eras) {
        let index = indexCache ? indexCache.get(era) : null;
        if (!index) {
            index = await readEraExposureIndex(api, era, normalize);
            if (indexCache && index.size) indexCache.set(era, index);
        }
        if (!index.size) { emptyEras.push(era); continue; }
        if (legacyOnlyEra(api, index)) { legacyEras.push(era); noteLegacyEra(log, era); continue; }

        // Only the validators the stash appears in matter; skip the era
        // without further reads when there are none.
        const mine = new Map();
        for (const [v, exp] of index) {
            if (v === me || exp.pages.some(pg => pg.others.some(o => o.who === me))) mine.set(v, exp);
        }
        if (!mine.size) continue;

        const rewardOpt = q.erasValidatorReward ? await q.erasValidatorReward(era) : null;
        if (!rewardOpt || (rewardOpt.isSome !== undefined && !rewardOpt.isSome)) continue;
        const eraReward = rewardOpt.isSome !== undefined ? rewardOpt.unwrap() : rewardOpt;
        if (isZeroBalance(eraReward)) continue;
        const points = pointsFromCodec(q.erasRewardPoints ? await q.erasRewardPoints(era) : null);
        // Points are keyed by the chain's own address format.
        const pointsNorm = new Map();
        for (const [k, v] of points.individual) pointsNorm.set(norm(k), v);

        const commission = new Map();
        const claimedPages = new Map();
        const legacyPaid = new Map();
        for (const v of mine.keys()) {
            const prefs = q.erasValidatorPrefs ? await q.erasValidatorPrefs(era, v) : null;
            commission.set(v, prefs && prefs.commission != null ? prefs.commission : 0);
            claimedPages.set(v, q.claimedRewards ? new Set(eraList(await q.claimedRewards(era, v))) : new Set());
            legacyPaid.set(v, (await claimedErasOf(v)).has(era));
        }

        const owed = stashEraPayouts(mine, me, {
            eraReward,
            points: { total: points.total, individual: pointsNorm },
            commissionOf: (v) => commission.get(v),
            isPageClaimed: (v, page) => legacyPaid.get(v) || claimedPages.get(v).has(page)
        });
        for (const o of owed) rows.push({ era, validator: o.validator, amount: o.amount });
    }
    return { rows, emptyEras, legacyEras };
}

/**
 * The cache write rule. `existing` are the stored unclaimed rows, `computed`
 * the fresh result. An era whose read came back empty keeps whatever was
 * stored for it; when EVERY era read empty the caller must not write at all
 * (returns null), so one broken read cannot wipe a stash's unpaid list.
 */
export function mergeUnclaimed(existing, computed, emptyEras, erasScanned) {
    const empty = new Set(emptyEras || []);
    if (erasScanned > 0 && empty.size >= erasScanned) return null;
    const kept = (existing || []).filter(r => empty.has(Number(r.era)));
    return kept.concat(computed || []);
}
