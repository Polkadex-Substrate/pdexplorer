// #198 Payouts health: how quickly a validator's rewards get paid out, and how many completed eras are still unpaid.
// Spec: cto-team/design/payouts-197-199-spec.md section 4.
//
// Import-free on purpose: script.js, server.js and the tests all read it, and the words are written once here so the
// Validators table, the validator page and API consumers say the same thing (4.6).
//
// Source and cost (4.1). Everything is precomputed on the indexer, never per request:
//   - payout facts are the stored staking.PayoutStarted events (era, validator, page, block) and the era ends are
//     the stored staking.EraPaid events (eraIndex, block), both read by the events block index in (applied, bound],
//     at most MAX_BLOCKS_PER_CYCLE blocks per cycle, into two small tables (payout_lag, era_bounds) that are pruned
//     to the last PRUNE_ERAS eras;
//   - unpaid eras per validator come from the unpaid rewards index (unpaid_rewards), counted in full only when its
//     watermark moved or every UNPAID_RECOUNT_MS, and its backfill is complete; in between, the validators paid in the
//     blocks a cycle read are recounted alone once the unpaid index has applied their payout (the targeted recount);
//   - the result is one kv row (HEALTH_KEY); a request reads that row and nothing else.
//
// Definitions (4.2). Window: eras activeEra - 30 .. activeEra - 1. The era a block belongs to is 1 plus the highest
// era whose EraPaid block is at or below it (EraPaid is emitted in the first block of the next era, so a payout in
// that block is one era late, and 1 is the earliest lag). Lag of a paid era: paid_era - era. l: the median lag over
// the window's paid eras (upper middle for an even count), null under MIN_PAID_ERAS. u: distinct completed eras
// with an unpaid row for the validator. o: the oldest of them. x (expires in): o + 85 - currentEra.

export const UNPAID_SHOW = 2;
export const UNPAID_BEHIND = 3;
export const EXPIRING_ERAS = 7;
export const LAG_PROMPT = 1;
export const LAG_SLOW = 8;
export const MIN_PAID_ERAS = 3;
export const WINDOW_ERAS = 30;
export const FRESH_MS = 2 * 60 * 60 * 1000;
export const HISTORY_DEPTH = 84;
export const MAX_BLOCKS_PER_CYCLE = 5000;
export const FIRST_RUN_ERAS = 32;
export const PRUNE_ERAS = 31;
export const BLOCKS_PER_ERA_FALLBACK = 7200;
// The unpaid recount (a GROUP BY scan over unpaid_rewards) and the heartbeat write of the kv rows run at most this often
// when nothing they depend on changed. Constants, not env vars.
export const UNPAID_RECOUNT_MS = 10 * 60 * 1000;
export const HEARTBEAT_MS = 10 * 60 * 1000;
// Payouts freshness: every cadence and cap of the targeted recount and of the validator page's live Payouts row, here
// in one place, so each can be tuned from production measurements with a one-line change. script.js hands the page
// cadences to lib/validator-payout.js (import-free); the tests read these names, never the numbers.
//   PAYOUT_RECOUNT_MAX_PER_CYCLE: validators whose unpaid eras a health cycle recounts after their payout (each at most
//     85 index seeks); the rest wait in the watermark for the next cycle.
//   VALIDATOR_PAYOUT_REFRESH_MS: the open validator page re-reads its unpaid route this often while the tab is visible
//     (the route allows 30 a minute per IP).
//   VALIDATOR_PAYOUT_HEALTH_REFRESH_MS: and the page's #198 payouts field this often (or when the unpaid answer changed).
//   VALIDATOR_PAYOUT_BACKOFF_MAX_MS: the longest wait after a 429 or an error (Retry-After is always respected).
export const PAYOUT_RECOUNT_MAX_PER_CYCLE = 64;
export const VALIDATOR_PAYOUT_REFRESH_MS = 30 * 1000;
export const VALIDATOR_PAYOUT_HEALTH_REFRESH_MS = 10 * 60 * 1000;
export const VALIDATOR_PAYOUT_BACKOFF_MAX_MS = 5 * 60 * 1000;
export const HEALTH_KEY = 'payout_health';
export const HEALTH_WATERMARK_KEY = 'payout_health:watermark';
// The 'payouts-behind' alert (4.7): the thresholds a follow may choose, and the one selected first.
export const PAYOUTS_BEHIND_ERAS = Object.freeze([3, 7, 14, 28]);
export const PAYOUTS_BEHIND_DEFAULT = 7;

export const PAYOUTS_LABEL = 'Payouts';
export const PAYOUTS_HELP_LINK = '/help/claiming-rewards';
export const PAYOUTS_HEADER_TITLE = 'How quickly this validator\'s rewards get paid out. Rewards are not paid automatically: someone has to send a payout for each era, and rewards unpaid for 84 eras are lost. Based on the last 30 eras. A payout sent by anyone counts.';
export const PAYOUT_FILTER_OPTIONS = Object.freeze([
    { value: 'prompt', label: 'Pays within 1 era' },
    { value: 'later', label: 'Pays later' },
    { value: 'unpaid', label: 'Eras unpaid' },
    { value: 'none', label: 'No data yet' }
]);

const num = (v) => {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    const n = Number(String(typeof v === 'object' && typeof v.toString === 'function' ? v.toString() : v).replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
};
const eras = (n) => (n === 1 ? '1 era' : `${n} eras`);

// ---------------------------------------------------------------- 4.2 definitions

export function lagEras(era, paidEra) {
    const e = num(era), p = num(paidEra);
    if (e == null || p == null) return null;
    // 1 is the earliest possible lag; anything lower is not a real payout lag and must not reach the median.
    return p - e >= 1 ? p - e : null;
}

// The middle value; for an even count the upper of the two middle values. Null for an empty list.
export function medianUpper(values) {
    const list = (values || []).map(num).filter(v => v != null).sort((a, b) => a - b);
    return list.length ? list[Math.floor(list.length / 2)] : null;
}

// bounds: [{ era, endBlock }] (any order). Null when no era is known to have ended at or below the block.
export function eraOfBlock(block, bounds) {
    const b = num(block);
    if (b == null) return null;
    let best = null;
    for (const r of bounds || []) {
        const end = num(r && r.endBlock), era = num(r && r.era);
        if (end != null && era != null && end <= b && (best == null || era > best)) best = era;
    }
    return best == null ? null : best + 1;
}

// A stored staking.EraPaid (events.data, toHuman: { eraIndex: '1,234', validatorPayout, remainder }, or an array).
export function parseEraPaid(data) {
    if (!data || typeof data !== 'object') return null;
    const era = num(Array.isArray(data) ? data[0] : data.eraIndex);
    return era == null ? null : { era };
}

// babe.epochDuration x staking.sessionsPerEra, BLOCKS_PER_ERA_FALLBACK when either is unreadable.
export function blocksPerEraOf(consts) {
    const epoch = num(consts && consts.babe && consts.babe.epochDuration);
    const sessions = num(consts && consts.staking && consts.staking.sessionsPerEra);
    return epoch && sessions && epoch > 0 && sessions > 0 ? epoch * sessions : BLOCKS_PER_ERA_FALLBACK;
}

// ---------------------------------------------------------------- the kv row

/**
 * lagRows: [{ validator, era, paidEra }] (paidEra null when unknown); unpaid: [{ validator, u, o }].
 * Returns { updatedAt, activeEra, currentEra, windowEras, backfillComplete, validators: { address: { l, p, u, o } } }.
 */
export function buildHealthRow({ lagRows = [], unpaid = [], activeEra, currentEra, backfillComplete = false, now = Date.now() }) {
    const a = num(activeEra);
    const from = a == null ? null : a - WINDOW_ERAS, to = a == null ? null : a - 1;
    const lags = new Map();
    for (const r of lagRows || []) {
        const era = num(r && r.era);
        if (era == null || from == null || era < from || era > to) continue;
        const lag = lagEras(era, r.paidEra);
        if (lag == null) continue;
        if (!lags.has(r.validator)) lags.set(r.validator, []);
        lags.get(r.validator).push(lag);
    }
    const validators = {};
    for (const [v, list] of lags) validators[v] = { l: list.length >= MIN_PAID_ERAS ? medianUpper(list) : null, p: list.length, u: 0, o: null };
    for (const r of unpaid || []) {
        const u = num(r && r.u);
        if (!r || !r.validator || !u) continue;
        const cur = validators[r.validator] || { l: null, p: 0, u: 0, o: null };
        validators[r.validator] = { ...cur, u, o: num(r.o) };
    }
    return { updatedAt: now, activeEra: a, currentEra: num(currentEra), windowEras: WINDOW_ERAS, backfillComplete: !!backfillComplete, validators };
}

export function isHealthFresh(row, now = Date.now()) {
    if (!row || row.backfillComplete !== true) return false;
    const at = num(row.updatedAt);
    return at != null && now - at <= FRESH_MS;
}

export function payoutsHealthMeta(row, now = Date.now()) {
    return { windowEras: WINDOW_ERAS, activeEra: row ? num(row.activeEra) : null, updatedAt: row ? num(row.updatedAt) : null, fresh: isHealthFresh(row, now) };
}

// ---------------------------------------------------------------- 4.3 states and words

const TONE_CLASS = { positive: 'is-positive', neutral: 'is-neutral', wait: 'is-wait', error: 'is-error' };
const STATE_ICON = { prompt: 'bx-check', steady: 'bx-calendar', slow: 'bx-time-five', behind: 'bx-time-five', expiring: 'bx-error-circle' };
const NONE_TITLE = 'Not enough paid eras in the last 30 to say. A new validator shows this for its first eras.';
const usually = (l) => (l <= LAG_PROMPT ? 'Usually pays within 1 era' : `Usually pays in about ${l} eras`);
const unpaidTitle = (u, o, x) => `${u} completed eras have rewards that are not paid out yet. The oldest is era ${o} and is lost in ${eras(x)}. Anyone can pay them out.`;
const lagTitle = (l, p) => (l <= LAG_PROMPT
    ? `Over the last 30 eras its rewards were usually paid in the era after they were earned. ${p} paid eras counted.`
    : `Over the last 30 eras its rewards were usually paid about ${l} eras after they were earned. ${p} paid eras counted.`);

/**
 * The API object for one validator (4.6). entry: { l, p, u, o } from the kv row, or null. First match wins (4.3).
 */
export function payoutsView(entry, { currentEra = null, fresh = false } = {}) {
    const known = !!fresh && !!entry;
    const l = known ? num(entry.l) : null;
    const p = known ? num(entry.p) : null;
    const u = known ? (num(entry.u) || 0) : null;
    const o = known ? num(entry.o) : null;
    const cur = num(currentEra);
    const x = known && o != null && cur != null ? o + HISTORY_DEPTH + 1 - cur : null;
    const out = (state, tone, label, detail, title) => ({
        state, medianLagEras: l, paidEras: p, unpaidEras: u, oldestUnpaidEra: o, expiresInEras: x, tone, label, detail, title
    });
    const none = () => out('none', 'quiet', 'No data yet', null, NONE_TITLE);
    if (!known) return none();
    const twoUnpaid = u === UNPAID_SHOW ? '2 eras unpaid' : null;
    if (u >= UNPAID_SHOW && x != null && x <= EXPIRING_ERAS) return out('expiring', 'error', `${u} eras unpaid`, `Oldest expires in ${eras(x)}`, unpaidTitle(u, o, x));
    if (u >= UNPAID_BEHIND) return out('behind', 'wait', `${u} eras unpaid`, l == null ? null : usually(l), unpaidTitle(u, o, x));
    if (l == null) return none();
    if (l <= LAG_PROMPT) return out('prompt', 'positive', 'Pays within 1 era', twoUnpaid, lagTitle(l, p));
    if (l < LAG_SLOW) return out('steady', 'neutral', `Pays in about ${l} eras`, twoUnpaid, lagTitle(l, p));
    return out('slow', 'wait', `Pays in about ${l} eras`, twoUnpaid, lagTitle(l, p));
}

const entryOf = (row, address) => (row && row.validators && Object.prototype.hasOwnProperty.call(row.validators, address) ? row.validators[address] : null);

// One validator (the validator page route).
export function payoutsForAddress(row, address, now = Date.now()) {
    return payoutsView(entryOf(row, address), { currentEra: row ? row.currentEra : null, fresh: isHealthFresh(row, now) });
}

// The list route: every validator gains `payouts`, the payload gains `payoutsHealth`.
export function withPayoutHealth(validators, row, { now = Date.now() } = {}) {
    const fresh = isHealthFresh(row, now);
    const currentEra = row ? row.currentEra : null;
    return {
        validators: (validators || []).map(v => ({ ...v, payouts: payoutsView(entryOf(row, v && v.address), { currentEra, fresh }) })),
        payoutsHealth: payoutsHealthMeta(row, now)
    };
}

// The fields the 'payouts-behind' alert reads (4.7): null when the row is not fresh; a validator with no entry in a
// fresh row has no unpaid era.
export function payoutObservation(row, address, now = Date.now()) {
    if (!isHealthFresh(row, now)) return { unpaidEras: null, oldestUnpaidEra: null, expiresInEras: null };
    const v = payoutsForAddress(row, address, now);
    return { unpaidEras: v.unpaidEras == null ? 0 : v.unpaidEras, oldestUnpaidEra: v.oldestUnpaidEra, expiresInEras: v.expiresInEras };
}

// 4.5: the sentence on the validator page.
export function payoutPageSentence(p) {
    const s = p && p.state;
    if (s === 'prompt') return 'Rewards are usually paid in the era after they are earned.';
    if (s === 'steady' || s === 'slow') return `Rewards are usually paid about ${p.medianLagEras} eras after they are earned.`;
    if (s === 'behind') return `${p.unpaidEras} completed eras are not paid out yet. The oldest is era ${p.oldestUnpaidEra}.`;
    if (s === 'expiring') return `${p.unpaidEras} completed eras are not paid out yet. The oldest, era ${p.oldestUnpaidEra}, is lost in ${eras(p.expiresInEras)}.`;
    return 'Not enough paid eras yet to say how quickly this validator\'s rewards are paid.';
}

// ---------------------------------------------------------------- markup (classes only, no inline style)

const NO_DATA = { state: 'none', tone: 'quiet', label: 'No data yet', detail: null, title: NONE_TITLE };
function chip(p, esc) {
    const v = p && p.state && p.state !== 'none' ? p : NO_DATA;
    if (v.state === 'none') return `<span class="ui-quiet" title="${esc(v.title)}">${esc(v.label)}</span>`;
    return `<span class="ui-chip ${TONE_CLASS[v.tone] || 'is-neutral'}" title="${esc(v.title)}"><i class="bx ${STATE_ICON[v.state]}" aria-hidden="true"></i>${esc(v.label)}</span>`;
}

// The table cell: one chip, and the optional quiet second line (hidden at 640 px and below by .payouts-detail).
export function payoutCellHtml(p, esc) {
    const detail = p && p.state && p.state !== 'none' && p.detail ? `<div class="ui-caption payouts-detail">${esc(p.detail)}</div>` : '';
    return chip(p, esc) + detail;
}

// The validator page line. Since cto-team/design/payouts-row-compact-spec.md the page has one compact Payouts row,
// drawn by lib/validator-payout.js from this field (data.payouts) and the unpaid route, so the count is said once.
// This line draws nothing on its own; the call stays where the page has always had it.
export function payoutLineHtml() {
    return '';
}

// ---------------------------------------------------------------- 4.4 sort and filter

const RANK = { prompt: 0, steady: 1, slow: 2, behind: 3, expiring: 4 };
// Best first for dir 'asc' (the first click). No data yet sorts last in both directions (makeTable `directional`).
export function comparePayouts(a, b, dir = 'asc') {
    const pa = a && a.payouts, pb = b && b.payouts;
    const ra = pa && pa.state in RANK ? RANK[pa.state] : null;
    const rb = pb && pb.state in RANK ? RANK[pb.state] : null;
    const tie = () => String((a && a.address) || '').localeCompare(String((b && b.address) || ''));
    if (ra == null || rb == null) {
        if (ra != null) return -1;
        if (rb != null) return 1;
        return tie();
    }
    const sign = dir === 'desc' ? -1 : 1;
    if (ra !== rb) return sign * (ra - rb);
    const n = (v, d) => (v == null ? d : v);
    let c;
    if (ra <= RANK.slow) c = (n(pa.medianLagEras, 0) - n(pb.medianLagEras, 0)) || (n(pa.unpaidEras, 0) - n(pb.unpaidEras, 0));
    else c = (n(pa.unpaidEras, 0) - n(pb.unpaidEras, 0)) || (n(pb.expiresInEras, 0) - n(pa.expiresInEras, 0));
    return c ? sign * c : tie();
}

export function payoutFilterTag(row) {
    const s = row && row.payouts && row.payouts.state;
    if (s === 'prompt') return 'prompt';
    if (s === 'steady' || s === 'slow') return 'later';
    if (s === 'behind' || s === 'expiring') return 'unpaid';
    return 'none';
}

// ---------------------------------------------------------------- the indexer cycle

const toNum = (v) => (v == null ? null : num(v));
async function readEras(api) {
    const q = api && api.query && api.query.staking;
    if (!q || !q.activeEra) return null;
    const a = await q.activeEra();
    if (!a || !a.isSome) return null;
    const activeEra = toNum(a.unwrap().index);
    let currentEra = activeEra;
    if (q.currentEra) {
        const c = await q.currentEra();
        if (c && c.isSome) currentEra = toNum(c.unwrap());
    }
    return activeEra == null ? null : { activeEra, currentEra: currentEra == null ? activeEra : currentEra };
}

/**
 * One cycle, on the indexer only, right after the unpaid index cycle. `store` is db.js. evidenceBound is the chain
 * index's hole-free mark (the bound the unpaid index uses). The first run starts FIRST_RUN_ERAS eras of blocks below
 * the bound; each cycle reads at most maxBlocks blocks, oldest first. Unpaid counts are read in full only when the
 * unpaid index watermark moved (or every UNPAID_RECOUNT_MS) and its backfill is complete; otherwise the last counts are
 * carried, and the validators paid in the blocks read are recounted alone once the unpaid index applied their payout
 * (at most recountMax a cycle; the rest wait in the watermark's recountPending).
 */
export async function runPayoutHealthCycle({ api, store, evidenceBound = null, normalize = null, maxBlocks = MAX_BLOCKS_PER_CYCLE, recountMax = PAYOUT_RECOUNT_MAX_PER_CYCLE, now = () => Date.now(), log = console }) {
    const out = { skipped: null, applied: null, counted: false, recounted: 0 };
    const e = await readEras(api);
    if (!e) { out.skipped = 'no era'; return out; }
    const wm = store.getPayoutHealthWatermark() || {};
    const bound = evidenceBound == null || !Number.isFinite(Number(evidenceBound)) ? null : Number(evidenceBound);
    let applied = wm.appliedBlock == null || !Number.isFinite(Number(wm.appliedBlock)) ? null : Number(wm.appliedBlock);
    if (bound !== null && applied === null) {
        applied = Math.max(0, bound - FIRST_RUN_ERAS * blocksPerEraOf(api && api.consts));
        log.log(`[payout-health] first run: payouts and era ends are read from block ${applied + 1}`);
    }
    let paidBy = null;
    if (bound !== null && bound > applied) {
        const to = Math.min(bound, applied + Math.max(1, maxBlocks));
        const r = store.applyPayoutHealthEvents(applied, to, { normalize });
        if (r && r.unreadable) log.warn(`[payout-health] blocks ${applied + 1}..${to}: ${r.unreadable} unreadable event(s) skipped`);
        paidBy = r && r.paidBy;
        applied = to;
    }
    out.applied = applied;
    // Caught up means within one cycle bound of the evidence bound. It is recomputed every cycle: after an outage the
    // precompute can fall behind, and the row is then not fresh (backfillComplete false) until it catches up again.
    // With no bound this cycle nothing is known, so the last answer stands.
    const cycleBound = Math.max(1, maxBlocks);
    const caughtUp = bound !== null && applied !== null ? bound - applied <= cycleBound : !!wm.caughtUp;
    store.prunePayoutHealth(e.activeEra - PRUNE_ERAS);

    const t = now();
    const uw = store.getUnpaidWatermark() || {};
    // The unpaid index's appliedBlock moves every cycle and is not part of the signature.
    const sig = JSON.stringify([uw.indexedEra ?? null, uw.targetEra ?? null, uw.windowStart ?? null]);
    const prev = store.getPayoutHealth();
    let unpaid = [];
    let unpaidSig = wm.unpaidSig == null ? null : wm.unpaidSig;
    let countedAt = wm.countedAt == null ? null : wm.countedAt;
    const recountDue = countedAt == null || !(t - countedAt < UNPAID_RECOUNT_MS);
    // The validators paid in the blocks read so far whose recount is still owed (carried in the watermark) and the ones
    // this cycle read, each with its highest payout block. One is ready once the unpaid index applied that block.
    const pending = {};
    for (const src of [wm.recountPending, paidBy]) {
        for (const [v, b] of Object.entries(src && typeof src === 'object' ? src : {})) {
            const n = num(b);
            if (n != null && !(pending[v] >= n)) pending[v] = n;
        }
    }
    const uwApplied = num(uw.appliedBlock);
    const isReady = (b) => uwApplied != null && b <= uwApplied;
    if (uw.backfillComplete === true && (sig !== unpaidSig || !prev || recountDue)) {
        unpaid = store.countUnpaidByValidator();
        unpaidSig = sig;
        countedAt = t;
        out.counted = true;
        for (const [v, b] of Object.entries(pending)) if (isReady(b)) delete pending[v];   // the full count covers them
    } else if (prev && prev.validators) {
        for (const [validator, v] of Object.entries(prev.validators)) if (v && v.u) unpaid.push({ validator, u: v.u, o: v.o });
        // The targeted recount: at most recountMax validators, oldest payout first, over the unpaid index's window
        // (bounded equality seeks, db.countValidatorUnpaid); the others stay pending for the next cycle.
        const from = num(uw.windowStart), to = num(uw.targetEra);
        if (uw.backfillComplete === true && from != null && to != null && typeof store.countValidatorUnpaid === 'function') {
            const ready = Object.entries(pending).filter(([, b]) => isReady(b))
                .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
                .slice(0, Math.max(0, Math.floor(Number(recountMax) || 0)));
            if (ready.length) {
                const byValidator = new Map(unpaid.map(r => [r.validator, r]));
                for (const [v] of ready) {
                    const c = store.countValidatorUnpaid(v, from, to) || {};
                    if (num(c.u)) byValidator.set(v, { validator: v, u: num(c.u), o: num(c.o) });
                    else byValidator.delete(v);
                    delete pending[v];
                }
                unpaid = Array.from(byValidator.values());
                out.recounted = ready.length;
            }
        }
    }
    const lagRows = store.getPayoutLagRows(e.activeEra - WINDOW_ERAS, e.activeEra - 1);
    const row = buildHealthRow({ lagRows, unpaid, activeEra: e.activeEra, currentEra: e.currentEra, backfillComplete: caughtUp && unpaidSig != null, now: t });
    // Write only when the content changed or as a heartbeat, so updatedAt stays a real freshness signal (isHealthFresh).
    const prevUpdatedAt = prev && Number.isFinite(Number(prev.updatedAt)) ? Number(prev.updatedAt) : null;
    const heartbeat = prevUpdatedAt == null || !(t - prevUpdatedAt < HEARTBEAT_MS);
    const changed = !prev || stable({ ...row, updatedAt: null }) !== stable({ ...prev, updatedAt: null });
    if (changed || heartbeat) store.setPayoutHealth(row);
    // applyPayoutHealthEvents persists appliedBlock itself; this only covers a first run with nothing to apply.
    const next = { caughtUp, unpaidSig, countedAt, recountPending: pending, ...(wm.appliedBlock == null && applied != null ? { appliedBlock: applied } : {}) };
    if (heartbeat || Object.keys(next).some(k => stable(wm[k] ?? null) !== stable(next[k]))) store.setPayoutHealthWatermark(next);
    return out;
}

// JSON with sorted keys, so two rows with the same content compare equal.
function stable(v) {
    if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
    if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
    return JSON.stringify(v === undefined ? null : v);
}
