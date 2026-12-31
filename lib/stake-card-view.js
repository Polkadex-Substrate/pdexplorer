// The Stake PDEX card's simple view (WP2 of design 2026-11-22-stake-card-simple-and-advanced.md,
// sections 2, 3, 4.2, 6, 7 and 8; CEO decisions of 2026-11-23).
//
// One state, two views. The amount is the field as typed (never rewritten here: rule M4), the
// selection is the page's one selection (script.js stakeSelected, read and written through
// `selection`), and `origin` says where it came from: 'auto' (the rule), 'manual' (the user, in
// Advanced), 'current' (on chain, untouched) or 'proposal' (a replacement the user asked to see).
// Advanced (WP3) edits the same state: the picker, the rewards destination and the review, drawn by
// lib/stake-advanced-view.js. Its rewards choice reaches the plan only in Advanced (planOptions below).
//
// Everything the view says about what will be signed comes from stakeFormPlan (lib/stake-plan.js),
// the same function submitStakeTx signs from (rule M6). The simple view never adds nominate over an
// existing set unless the user pressed "See a replacement" and the difference is on screen, and it
// never plans setPayee (M8): its payee is always 'current'. Advanced plans setPayee only when the user
// changed the destination there, over a setting that was read, to a valid address (M7, M9).
//
// The automatic choice is lib/stake-pick.js (eight by the rule, never relaxed: M1). The return shown
// is the realized 28-era figure or "No history yet" / "No estimate" (M10); this file does not read
// the commission-only estimate.

import { icon, linePanelHtml } from './ui-parts.js';
import { createStakeFee, estimateFee, stakeFeeHtml, copyFundAddress, cannotStakeHtml } from './stake-fee.js';
import { slashDeferEras, stakeHowModel, stakeHowHtml } from './stake-how-view.js';
import { stakeCopy, STAKE_COPY, returnFigure, planckToPdexText, planckToPdexGrouped, groupPdexText, pdexNumberToPlanck, transferablePlanckOf, stakeMaxPlanck, STAKE_FEE_RESERVE_PLANCK,
    stakeFormPlan, loadStakeView, saveStakeView, PLANCK_PER_PDEX, signerRoles, planProblemMessage, buildStakeTx, readStashValidating, nominationDiff, nominateLines } from './stake-plan.js';
import { pickValidators, proposeReplacement, reviewNominations, returnEstimate, pickMeta, sameKey, PICK_COUNT, PICK_WINDOW } from './stake-pick.js';
import { builtCalls, callsHtml, rewardsHtml, payeeMessageHtml, selectionModel, selectionRowsHtml, selectionExtraHtml, signHtml, notesHtml,
    REASON_ID, editorListHtml, removedHtml, notEarningHtml, editorRuleHtml } from './stake-advanced-view.js';
import { isPolkadexPrefixedAddress } from './wallet-safety.js';
import { PAYOUT_CHECK_MS, CHECK_LATE_TEXT, ACCOUNT_CHANGED_TEXT, withinTime } from './sign-wait.js';
import { restakeCopy, readRestake, restakeChanged, restakeLimit, restakeNominate, restakeFailure, isLost, createUnknownResults, unknownText, unknownPlace } from './restake.js';

const t = (id, p) => stakeCopy(id, p);
// The spec's own words outside the SC table: the "What you will sign" disclosure (section 5.2) and
// the chip for a validator whose stakers fill more than one payout page (section 5.2, title SC-95).
// Stages of a transaction still in flight; any other stage ends the tracking (lib/tx-submit.js).
const IN_FLIGHT = new Set(['signing', 'broadcast', 'resent', 'inBlock']);
const CALL_DETAILS = 'Call details';
const MANY_PAGES = 'Many payout pages';

const pct1 = (x) => Number(x).toFixed(1);
const num = (x) => String(+Number(x).toFixed(2));
// planck x percent, down to the 0.01 PDEX (an estimate never rounds up).
function share(planck, percent) {
    const bp = BigInt(Math.round(Number(percent) * 100));
    const v = (BigInt(planck) * bp) / 10000n;
    return v - (v % (PLANCK_PER_PDEX / 100n));
}
function findRow(byAddress, a, same) {
    if (!byAddress) return null;
    const hit = byAddress.get(String(a));
    if (hit) return hit;
    for (const [k, v] of byAddress) if (same(k, a)) return v;
    return null;
}
const realized = (v) => {
    const p = v && v.perf && v.perf[PICK_WINDOW];
    return p && p.status === 'ok' && Number.isFinite(p.apr) && p.apr > 0 ? p.apr : null;
};

// A replacement built from the keep list of "Change validators" (section 4.2): the healthy ones of
// the list stay, the rule fills the rest, and every current validator not kept is Removed.
function keepProposal(current, keep, validators, meta, opts) {
    const base = pickValidators(validators, meta, { ...opts, keep: [] });
    const byAddress = new Map(validators.map(v => [String(v.address), v]));
    const review = reviewNominations(current, byAddress, { median: base.median, activeEra: meta.activeEra, same: opts.same });
    const pick = pickValidators(validators, meta, { ...opts, count: Math.max(PICK_COUNT, keep.length), keep });
    const kept = pick.picks.filter(p => p.kept).map(p => p.address);
    const added = pick.picks.filter(p => !p.kept).map(p => p.address);
    const removed = review.rows.filter(r => !kept.some(k => opts.same(k, r.address))).map(r => ({ address: r.address, reason: r.state === 'ok' ? null : r.state }));
    return { offer: true, status: pick.status, kept, removed, added, targets: kept.concat(added) };
}

// The view model: every word and every state of the simple view, from one snapshot of the card.
//   s.data      the /api/wallet payload       s.typed    the amount as typed
//   s.targets   the selection, [{ address, name }]       s.origin   see the header
//   s.snap      { state: 'loading'|'ok'|'failed', validators, meta }
//   s.pick      pickValidators of the snapshot, s.offer the replacement on offer, s.proposal the one shown
//   s.payee     undefined (not read yet), 'failed', or { kind, account }
//   s.defer     eras until a penalty is applied, or null (lib/stake-how-view.js)
// On screen: ret, facts, block, panels. m.how holds the explanations, null when the stake cannot be judged or made.
//   s.again     stake again with validators (issue 338): { note }, else null. Its amount and refusal are in s.planOpts.again
export function stakeSimpleModel(s) {
    const { data, same = sameKey, fmt = {} } = s;
    const duration = fmt.duration || (() => '');
    const short = fmt.short || ((a) => a);
    const targets = s.targets || [];
    const form = stakeFormPlan(data, { typed: s.typed, targets: targets.map(r => r.address), maxTargets: s.maxTargets, same, connected: s.connected, feeFloorPlanck: s.feeFloorPlanck || 0n, ...(s.planOpts || {}) });
    const m = { form, amount: {}, facts: [], how: null, foot: false, ret: null, block: null, panels: [], review: null, primary: { show: true, enabled: false, label: t(s.again ? 'RS-50' : 'SC-50'), reason: null } };
    const st = (data && data.staking) || {};
    const transferable = transferablePlanckOf(data && data.balance);
    const maxPlanck = stakeMaxPlanck({ transferablePlanck: transferable, feeReservePlanck: STAKE_FEE_RESERVE_PLANCK });
    const maxText = planckToPdexText(maxPlanck);
    m.amount = { labelId: 'SC-03', hint: t('SC-04', { max: groupPdexText(maxText) }), maxTitle: t('SC-05', { reserve: planckToPdexText(STAKE_FEE_RESERVE_PLANCK) }), maxText, optional: null, note: null, msg: null, disabled: false };
    if (form.kind === 'account') {
        const id = form.message === STAKE_COPY['SC-110'] ? 'SC-110' : form.message === STAKE_COPY['SC-109b'] ? 'SC-109b' : 'SC-109';
        m.primary.reason = { id, text: form.message };
        return m;
    }
    // An account that is only a controller: the chain keeps the validators under the stash, not here, so
    // SC-140 would be false and nominate would replace a set the card never read (M2, M8). Every call is
    // refused with the existing message for this case; `blocked` refuses the press too.
    if (signerRoles(st, data.address, same).stashDiffers) {
        m.primary.reason = { id: null, text: planProblemMessage({ problems: ['not-stash'] }) };
        m.primary.blocked = true;
        return m;
    }
    const hasBond = form.hasBond;
    const current = (st.nominating || []).map(v => ({ address: v.address, name: v.name }));
    const mode = !hasBond ? 'first' : current.length ? 'existing' : 'empty';
    const origin = s.origin || (mode === 'existing' ? 'current' : 'auto');
    const check = form.check;
    const plan = form.message ? null : form.plan;
    m.mode = mode;
    if (s.view === 'advanced') m.amount.hint = null;   // Advanced states the figure itself (fidelity review S2)
    // A staker's amount is optional: left empty, the stake stays as it is and only the validators change (SC-03c, SC-04b).
    m.amount.labelId = mode === 'first' ? 'SC-03' : 'SC-03c';
    // Simple says the second part under How it works, and the label says "optional" (WP1b).
    m.amount.optional = mode === 'first' || s.view !== 'advanced' ? null : t('SC-04b');
    if (s.maxPressed && String(s.typed).trim() === maxText) m.amount.note = t('SC-05', { reserve: planckToPdexText(STAKE_FEE_RESERVE_PLANCK) });

    // State 9: a first stake is out of reach (the smallest stake, the 1 PDEX that stays, a fee).
    const minPlanck = pdexNumberToPlanck(data.network && data.network.minStake, 'ceil');
    const fee = BigInt(s.feeFloorPlanck || 0n);
    if (mode === 'first' && minPlanck > 0n && transferable < minPlanck + fee) {
        m.amount.disabled = true;
        m.amount.hint = null;   // no "You can stake up to" above "To stake you need at least" (fidelity review S1)
        m.primary.show = false;
        m.panels.push({ kind: 'cannot', text: t('SC-115', { need: planckToPdexGrouped(minPlanck + PLANCK_PER_PDEX + fee),
            have: planckToPdexGrouped(pdexNumberToPlanck(data.balance && data.balance.free, 'floor')) }), address: data.address });
        return m;
    }

    const valid = check && (check.code === 'ok' || check.code === 'low-reserve');
    if (check && String(s.typed).trim() !== '') {
        if (check.code === 'invalid') m.amount.msg = { role: 'error', id: 'SC-100', text: t('SC-100') };
        else if (check.code === 'over') {
            // The figure is said once: in the offer, or in the hint (SC-04) when there is nothing left to offer.
            m.amount.msg = { role: 'error', id: 'SC-101', text: t('SC-101'), offer: maxPlanck > 0n ? t('SC-102', { max: groupPdexText(maxText) }) : null };
            if (maxPlanck > 0n) m.amount.hint = null;
        }
        else if (check.code === 'below-min') m.amount.msg = { role: 'error', id: 'SC-105', text: t('SC-105', { min: planckToPdexGrouped(minPlanck) }) };
        else if (check.code === 'low-reserve') m.amount.msg = { role: 'warn', id: 'SC-104', text: t('SC-104', { left: planckToPdexGrouped(check.leftPlanck) }) };
    }

    // What a person must know before signing stays on the card: the waiting time (a first stake) and the risk. What is
    // locked, when it earns and where rewards go are explanations, under How it works (built below).
    const stakes = !valid ? null : (mode === 'first' ? { id: 'SC-11', text: t('SC-11', { amount: planckToPdexGrouped(check.planck) }) }
        : { id: 'SC-11b', text: t('SC-11b', { amount: planckToPdexGrouped(check.planck), staked: planckToPdexGrouped(pdexNumberToPlanck(st.totalStaked, 'floor')) }) });
    const net = data.network || {};
    const waiting = net.unbondingMs > 0 ? { id: 'SC-13', icon: 'bx-time-five', text: t('SC-13', { unbonding: duration(net.unbondingMs) }) } : null;
    if (mode === 'first' && waiting) m.facts.push(waiting);
    m.facts.push({ id: 'SC-15', icon: 'bx-error', warn: true, text: t('SC-15') });
    const reward = rewardsLine(mode, s.payee, st, data.address, same, short);
    // Rewards paid to no account (SC-14d) is a problem, not an explanation: it stays on the card.
    if (reward && reward.warn) m.panels.push({ kind: 'rewards', id: reward.id, text: reward.text });
    // A rewards change made in Advanced is kept but signed only from there (fidelity review M4): said before signing here.
    if (s.rewardsPending && s.view !== 'advanced') m.panels.push({ kind: 'pending', id: 'SC-14f', text: t('SC-14f') });

    // The validators block (3.1 row 5) and, with a list, the past return (row 4).
    const snap = s.snap || { state: 'loading' };
    const full = snap.state === 'ok' && snap.meta && snap.meta.full === true;
    const byAddress = full ? new Map(snap.validators.map(v => [String(v.address), v])) : null;
    if (mode === 'empty' && !s.again) m.panels.push({ kind: 'warn', id: 'SC-140', text: t('SC-140') });
    if (snap.state === 'loading') m.block = { state: 'loading', text: t('SC-111') };
    else if (snap.state === 'failed') m.block = { state: 'failed', id: 'SC-112', text: t('SC-112') };
    else if (!full) m.block = { state: 'no-data', id: 'SC-114', text: t('SC-114') };
    else if (!targets.length) m.block = { state: 'none', id: 'SC-38', text: t('SC-38') };
    else {
        const health = mode === 'existing' && origin === 'current'
            ? new Map(reviewNominations(current.map(c => c.address), byAddress, { median: s.pick && s.pick.median, activeEra: snap.meta.activeEra, same }).rows.map(r => [r.address, r.state]))
            : new Map();
        const row = (r) => rowModel(r, findRow(byAddress, r.address, same), health.get(r.address), short);
        const n = targets.length;
        const one = (id) => (n === 1 ? `${id}s` : id);   // finding F3: "1 validator", not "1 validators"
        const summary = origin === 'auto' ? { id: one('SC-30'), text: t(one('SC-30'), { n }) }
            : origin === 'manual' ? { id: one('SC-30b'), text: t(one('SC-30b'), { n }) }
                : origin === 'proposal' && s.proposal ? { id: 'SC-30d', text: t('SC-30d', { k: s.proposal.kept.length, r: s.proposal.removed.length, a: s.proposal.added.length }) }
                    : { id: one('SC-30c'), text: t(one('SC-30c'), { n }) };
        m.block = { state: 'list', summary, rows: targets.map(row), rule: origin === 'auto' || origin === 'proposal',
            era: snap.meta.activeEra ? t('SC-36', { n: Number(snap.meta.activeEra) - 1 }) : null,
            short: origin === 'auto' && s.pick && s.pick.status === 'short' ? t('SC-37', { k: n }) : null };
        const est = returnEstimate(targets.map(r => r.address), byAddress, PICK_WINDOW, same);
        if (est.none) m.ret = { none: est.none === 'no-history' ? { id: 'SC-24a', text: t('SC-24a') } : { id: 'SC-24b', text: t('SC-24b') } };
        else {
            // State 7: validators with no reward history are not in the range, and SC-91 says so.
            const noHistory = targets.filter(r => { const v = findRow(byAddress, r.address, same); return !v || realized(v) == null; }).length;
            m.ret = { value: returnFigure(est),
                basis: t('SC-22', { n: est.counted }), missing: noHistory ? t('SC-91', { k: noHistory }) : null,
                pdex: valid ? t('SC-23', { amount: planckToPdexGrouped(check.planck), a: planckToPdexGrouped(share(check.planck, est.low)), b: planckToPdexGrouped(share(check.planck, est.high)) }) : null };
        }
        if (mode === 'existing' && origin === 'current' && s.offer && s.offer.offer) {
            const k = s.offer.removed.length;
            m.panels.push({ kind: 'unhealthy', id: k === 1 ? 'SC-160s' : 'SC-160', text: k === 1 ? t('SC-160s', { n: current.length }) : t('SC-160', { k, n: current.length }) });
        }
        if (origin === 'proposal' && s.proposal) {
            const named = (a) => findRow(byAddress, a, same) || { address: a };
            m.proposal = {
                kept: s.proposal.kept.map(a => rowModel({ address: a }, named(a), null, short)),
                removed: s.proposal.removed.map(r => rowModel({ address: r.address, name: (current.find(c => same(c.address, r.address)) || {}).name }, findRow(byAddress, r.address, same), r.reason || 'gone', short)),
                added: s.proposal.added.map(a => rowModel({ address: a }, named(a), null, short))
            };
        }
    }
    m.how = stakeHowModel({ staked: mode !== 'first', stakes, eraText: net.eraDurationMs > 0 ? duration(net.eraDurationMs) : '', waiting, reward: reward && !reward.warn ? reward : null,
        ret: m.ret && !m.ret.none ? m.ret : null, era: m.block.era, rule: m.block.rule, reserve: planckToPdexText(STAKE_FEE_RESERVE_PLANCK), defer: s.defer });
    // SC-39 for a changed pick; SC-39b when the account itself changed (fidelity review ruling b).
    if (s.changed) { const id = s.changed === 'SC-39b' ? 'SC-39b' : 'SC-39'; m.panels.push({ kind: 'changed', id, text: t(id) }); }

    // The review: the plan's lines and calls, only for a plan that can be signed. In the simple view it is
    // drawn inside the validators block, so without the list (loading, failed, not built yet) it is not on
    // screen: then only adding PDEX alone may be signed, and anything else waits for the list (SC-122; M2,
    // M8). In Advanced the Selected box is the list on screen, and the fallback picker works as today (row 13).
    // The validators line comes from the plan's diff (design 2026-11-27, section 2.4): keep, remove, add in words, and that the
    // whole list is sent. The calls are the plan's, unchanged.
    const planLines = plan && plan.diff ? plan.lines.flatMap(l => (l.id === 'SC-80c' || l.id === 'SC-80d' ? nominateLines(plan.diff) : [l])) : plan ? plan.lines : [];
    if (plan && plan.calls.length) m.review = { lines: planLines.map(l => t(l.id, (l.id === 'SC-80a' || l.id === 'SC-80b' || l.id === 'RS-34') && l.params ? { ...l.params, amount: groupPdexText(l.params.amount) } : l.params)), calls: plan.calls, wrapper: plan.calls.length > 1 ? 'utility.batchAll' : null };
    if (m.review) m.review.extra = stakesMoreLine(plan.calls, net, duration);
    const addOnly = plan && plan.calls.length === 1 && plan.calls[0].kind === 'bondExtra';
    const unseen = !!(s.view !== 'advanced' && m.review && m.block && m.block.state !== 'list' && !addOnly);

    // The primary (3.1 row 7) and the reason under it when it is inactive (SC-55, SC-122).
    const p = m.primary;
    p.label = t(s.again ? 'RS-50' : plan && plan.primary ? plan.primary : (origin === 'proposal' || mode === 'empty' || s.editor) ? 'SC-51' : 'SC-50');
    p.enabled = !!(m.review && !form.message && !unseen);
    const refusal = s.again && s.planOpts.again.refusal;
    p.blocked = unseen || !!refusal;
    const noPick = !targets.length && (mode === 'first' || mode === 'empty');
    if (refusal) p.reason = { id: null, text: refusal };
    else if (p.enabled && s.again && s.again.note) p.reason = { id: null, text: s.again.note };
    else if (unseen) p.reason = { id: 'SC-122', text: t('SC-122') };
    else if (p.enabled || m.amount.msg && m.amount.msg.role === 'error') p.reason = null;
    else if (noPick && snap.state !== 'loading') p.reason = { id: 'SC-122', text: t('SC-122') };
    else if (noPick) p.reason = null;
    else if (check && check.code === 'empty' && mode === 'first') p.reason = { id: 'SC-55a', text: t('SC-55a') };   // a staker's amount is optional
    else if (form.kind === 'plan' && form.message !== STAKE_COPY['SC-55b']) p.reason = { id: null, text: form.message };
    else p.reason = s.editor ? { id: 'NM-14', text: t('NM-14') } : { id: 'SC-55b', text: t('SC-55b') };   // the editor: NM-14
    // Some validators are not earning and there is nothing to sign: the replacement is the one main action, in the foot, in
    // place of the sign button. With something to sign it is a secondary in the panel. A refusal keeps its reason instead.
    const refused = !!(p.reason && p.reason.id !== 'SC-55b');
    m.foot = s.view !== 'advanced' && !m.review && !refused && m.panels.some(x => x.kind === 'unhealthy');
    if (m.foot) p.show = false;
    return m;
}

function rewardsLine(mode, payee, st, address, same, short) {
    if (mode === 'first') return { id: 'SC-14', text: t('SC-14') };
    if (payee === undefined) return null;
    // Rewards to the controller whose address the payload does not give: where they go is not known (WP3 review).
    if (payee === 'failed' || !payee || (payee.kind === 'controller' && st.controller == null)) return { id: 'SC-14e', text: t('SC-14e') };
    const to = payee.kind === 'account' ? payee.account : payee.kind === 'controller' ? st.controller : null;
    if (payee.kind === 'staked') return { id: 'SC-14', text: t('SC-14') };
    if (payee.kind === 'stash' || (to && same(to, address))) return { id: 'SC-14b', text: t('SC-14b') };
    if (to) return { id: 'SC-14c', text: t('SC-14c', { short: short(to) }) };
    return { id: 'SC-14d', warn: true, text: t('SC-14d') };
}

// What you will sign, for a staker's plan that adds PDEX (bondExtra): it stakes that amount from the free balance, "also"
// when the plan does more, then the chain's unstaking time when it is known (the figure of SC-13). null for every other
// plan: a first stake is a bond, and a staker who leaves the amount empty signs no bondExtra.
function stakesMoreLine(calls, net, duration) {
    const add = calls.find(c => c.kind === 'bondExtra');
    if (!add) return null;
    const id = calls.length > 1 ? 'SC-81' : 'SC-81b';
    const parts = [{ id, text: t(id, { amount: planckToPdexGrouped(add.args.value) }) }];
    if (net.unbondingMs > 0) parts.push({ id: 'SC-82', text: t('SC-82', { unbonding: duration(net.unbondingMs) }) });
    return parts;
}

// One validator row: SC-33, or the same line with "No history yet" (SC-78b) for a validator with no
// 28-era return; the reason it is not earning (SC-164) and the payout pages chip (SC-95).
function rowModel(r, v, reason, short) {
    const label = (r.name && r.name !== 'Unknown' ? r.name : v && v.name && v.name !== 'Unknown' ? v.name : short(r.address));
    const apr = realized(v);
    const commission = v && v.commission != null && Number.isFinite(Number(v.commission)) ? num(v.commission) : null;
    let text;
    if (apr != null && commission != null) text = t('SC-33', { name: label, return: pct1(apr), commission });
    else {
        const parts = [label, apr != null ? `${pct1(apr)}% a year` : STAKE_COPY['SC-78b']];
        if (commission != null) parts.push(STAKE_COPY['SC-33'].split(', ').pop().replace('{commission}', commission));
        text = parts.join(', ');
    }
    const reasonId = reason && reason !== 'ok' ? REASON_ID[reason] || null : null;
    return { address: r.address, text, reasonId, pages: !!(v && Number(v.exposurePages) > 1) };
}

// ── markup ──
function rowHtml(r, esc) {
    return `<li data-addr="${esc(r.address)}"><span class="stake-row-text">${esc(r.text)}</span>`
        + (r.reasonId ? ` <span class="ui-chip is-wait" data-sc="${r.reasonId}">${icon('bx-error')}${esc(STAKE_COPY[r.reasonId])}</span>` : '')
        + (r.pages ? ` <span class="ui-chip is-wait" title="${esc(STAKE_COPY['SC-95'])}">${icon('bx-layer')}${esc(MANY_PAGES)}</span>` : '') + '</li>';
}
// Call details: the calls of the transaction buildStakeTx built, decoded (lib/stake-advanced-view.js
// builtCalls), never the plan described again. With no live api there is no list, only the plan lines.
function reviewHtml(rv, esc, open, built) {
    if (!rv) return '';
    return `<details class="validate-disclosure stake-call-details"${open ? ' open' : ''}><summary>${esc(CALL_DETAILS)}</summary>`
        + `<ul class="stake-plan-lines">${rv.lines.map(l => `<li>${icon('bx-check')}${esc(l)}</li>`).join('')}</ul>`
        + callsHtml(built, esc) + '</details>';
}
const sc = (id, text, esc, tag = 'span', cls = '') => `<${tag}${cls ? ` class="${cls}"` : ''} data-sc="${id}">${esc(text)}</${tag}>`;
const retryHtml = (esc) => `<button type="button" class="validate-secondary" data-stake-action="retry" data-sc="SC-113">${icon('bx-refresh')}${esc(t('SC-113'))}</button>`;
// The one way to change validators, under the validators row and outside every disclosure: a staker's list opens in the
// validators editor (design 2026-11-27, 2.1), anyone else goes to the search in Advanced.
const doorHtml = (staker, esc) => `<button type="button" class="validate-secondary" data-stake-action="${staker ? 'edit' : 'choose'}" data-sc="SC-35">${icon('bx-edit-alt')}${esc(t('SC-35'))}</button>`;

export function stakeSimpleHtml(m, esc, { open = false, callsOpen = false, howOpen = false, built = null } = {}) {
    const out = [];
    const warnPanel = (p) => `<div class="ui-panel is-warn">${icon('bx-error')}<div class="ui-panel-body">${sc(p.id, p.text, esc, 'p')}</div></div>`;
    // Not earning comes first, directly under the amount; its button is here only when the foot has the sign button.
    const bad = m.panels.find(p => p.kind === 'unhealthy');
    if (bad) out.push(`<div class="ui-panel is-warn stake-unhealthy">${icon('bx-error')}<div class="ui-panel-body">${sc(bad.id, bad.text, esc, 'p', 'ui-panel-title')}`
        + (m.foot ? '' : `<button type="button" class="validate-secondary" data-stake-action="replace" data-sc="SC-161a">${esc(t('SC-161a'))}</button>`) + '</div></div>');
    for (const p of m.panels) {
        if (p.kind === 'cannot') out.push(cannotStakeHtml(p, esc));
        if (p.kind === 'warn' || p.kind === 'rewards') out.push(warnPanel(p));
        if (p.kind === 'pending') out.push(linePanelHtml('is-info', 'bx-info-circle', sc(p.id, p.text, esc)));
        if (p.kind === 'changed') out.push(`<p class="ui-panel is-info is-line" role="status" data-sc="${p.id}">${icon('bx-info-circle')}<span class="ui-panel-body">${esc(p.text)}</span></p>`);
    }
    if (m.ret) {
        const v = m.ret.none ? sc(m.ret.none.id, m.ret.none.text, esc, 'span', 'stake-return-none') : sc(m.ret.value.id, m.ret.value.text, esc, 'strong', 'stake-return-value');
        out.push(`<section class="stake-return"><div class="stake-return-head">${sc('SC-20', t('SC-20'), esc, 'span', 'stake-return-label')}${v}</div>`
            + (m.ret.none ? '' : sc('SC-22b', t('SC-22b'), esc, 'p', 'stake-return-basis')) + (m.ret.missing ? sc('SC-91', m.ret.missing, esc, 'p', 'stake-return-basis') : '') + '</section>');
    }
    if (m.facts.length) out.push(`<div class="stake-facts">${m.facts.map(l => (l.warn ? linePanelHtml('is-warn', l.icon, sc(l.id, l.text, esc)) : `<p class="stake-fact">${icon(l.icon)}${sc(l.id, l.text, esc)}</p>`)).join('')}</div>`);
    const b = m.block;
    if (b) {
        if (b.state === 'loading') out.push(`<p class="stake-block-status" data-sc="SC-111">${esc(b.text)}</p>`);
        else if (b.state === 'failed' || b.state === 'no-data') out.push(`<div class="ui-panel is-warn">${icon('bx-error')}<div class="ui-panel-body">${sc(b.id, b.text, esc, 'p')}${retryHtml(esc)}</div></div>`);
        else if (b.state === 'none') out.push(`<div class="stake-block-status">${sc('SC-38', b.text, esc, 'p')}</div>`);
        else {
            out.push(`<details class="stake-validators"${open ? ' open' : ''}><summary><span class="ui-tile is-violet is-sm" aria-hidden="true">${icon('bx-group')}</span>`
                + `<span class="stake-validators-sum">${sc(b.summary.id, b.summary.text, esc, 'span', 'stake-validators-title')}</span>`
                + `<i class="bx bx-chevron-down stake-chevron" aria-hidden="true"></i></summary><div class="stake-validators-body">`
                + `<ol class="stake-pick-list">${b.rows.map(r => rowHtml(r, esc)).join('')}</ol>` + reviewHtml(m.review, esc, callsOpen, built) + '</div></details>');
            if (b.short) out.push(linePanelHtml('is-info', 'bx-info-circle', sc('SC-37', b.short, esc)));
        }
    }
    if (m.proposal) {
        const group = (key, head, rows) => `<div class="stake-proposal-group" data-group="${key}">${head}<ul class="stake-proposal-list">${rows.map(r => rowHtml(r, esc)).join('')}</ul></div>`;
        out.push(`<section class="stake-proposal" aria-label="${esc(m.block.summary.text)}">`
            + group('kept', `<span class="ui-chip is-positive" data-sc="SC-163a">${icon('bx-check')}${esc(t('SC-163a'))}</span>`, m.proposal.kept)
            + group('removed', `<span class="stake-proposal-label" data-sc="SC-163b">${esc(t('SC-163b'))}</span>`, m.proposal.removed)
            + group('added', `<span class="ui-chip is-step" data-sc="SC-163c">${icon('bx-plus')}${esc(t('SC-163c'))}</span>`, m.proposal.added)
            + `<button type="button" class="validate-secondary" data-stake-action="keep" data-sc="SC-161b">${esc(t('SC-161b'))}</button></section>`);
    }
    const staker = m.mode === 'existing';
    const door = b && (staker || b.state === 'none' || b.state === 'list') ? doorHtml(staker, esc) : '';
    if (door || m.how) out.push(`<div class="stake-more">${door}${stakeHowHtml(m.how, esc, howOpen)}</div>`);
    return out.join('');
}

// The card: state, events and painting, over the modal markup in index.html.
//   root       #stake-modal                    selection  { get: () => rows, set: (rows) }
//   fillMax    the page's Max (script.js fillStakeMax)    reload  loads the validator list again
//   onView     (view, focusSearch) after a switch, and after the card changed the selection (the list
//              follows it)                                quota   () => the nominations quota
//   api        () => the live api: Call details are decoded from what buildStakeTx builds on it
//   isAddress  the rewards account check (SS58 88, lib/wallet-safety.js)
//   revision   the wallet session's number, unknown() the results nobody knows (lib/restake.js), and
//              backToAmount({ address, planck, ready }): stake again (issue 338)
export function createStakeCard({ root, storage = null, esc, short = (a) => a, duration = () => '', same = sameKey, connected = () => null,
    feeFloorPlanck = 0n, quota = () => null, selection, revision = () => null, backToAmount = () => {}, onLook = () => {}, checkMs = PAYOUT_CHECK_MS, fillMax = null, reload = () => {}, onView = () => {}, api = () => null,
    isAddress = (a) => isPolkadexPrefixedAddress(a, 88), multisig = () => false, copyText = null, estimate = (node, t) => estimateFee(node, t.build(node), t.address), feeDelayMs = undefined, unknown = ((mine) => () => mine)(createUnknownResults({ same })) }) {
    const doc = root.ownerDocument;
    const $ = (id) => doc.getElementById(id);
    // payeeKind: the rewards radio the user chose in Advanced (null: untouched). auto: the addresses the rule
    // put in the selection (SC-74b while they are the whole of it). confirm: SC-40 is open.
    const s = { token: 0, data: null, origin: null, keep: null, snap: { state: 'loading' }, pick: null, offer: null, proposal: null, payee: undefined,
        maxPressed: false, changed: false, view: 'simple', model: null, busy: false, press: 0, payeeKind: null, rewardsKey: null, auto: new Set(), confirm: false,
        again: null, tracked: null, shown: null, validating: undefined, intent: null, dropped: [], status: null };
    const input = () => $('stake-amount-input');
    const TITLE = $('stake-title-text') ? $('stake-title-text').textContent : '';
    const editing = () => s.intent === 'validators';
    // The selection in the order the call sends it (rule V1): the kept ones in on-chain order, then the added ones in the
    // order they were added. Used when a removed validator is put back.
    const orderedRows = (list) => {
        const cur = current();
        const has = (rs, a) => rs.some(r => same(r.address, a));
        return cur.filter(c => has(list, c.address)).map(c => list.find(r => same(r.address, c.address))).concat(list.filter(r => !has(cur, r.address)));
    };
    const rows = (addrs, list) => addrs.map(a => { const v = (list || []).find(x => same(x.address, a)); return { address: a, name: v ? v.name : null }; });
    const current = () => ((s.data && s.data.staking && s.data.staking.nominating) || []).map(v => ({ address: v.address, name: v.name }));
    const startOrigin = (data, keep) => {
        const st = (data && data.staking) || {};
        return Number(st.totalStaked) > 0 && (st.nominating || []).length ? (keep ? 'manual' : 'current') : 'auto';
    };
    // What the plan and the card's figures are drawn from: the account, whether it is bonded and how much,
    // what it can spend, its validators, its controller and the smallest stake. Where rewards go is read
    // apart (s.payee) and the simple view never signs it.
    const planInputs = (d) => {
        const st = (d && d.staking) || {};
        return JSON.stringify([d && d.address, st.ledgerRead || null, String(st.totalStaked), String(st.activeStaked), String(st.activeStakedPlanck),
            transferablePlanckOf(d && d.balance).toString(), (st.nominating || []).map(v => String(v.address)).sort(),
            st.controller === undefined ? '-' : st.controller, String(d && d.network && d.network.minStake)]);
    };

    // A press in progress (section 4.2): the card is held still until the wallet has the transaction, so
    // what is signed is what is on screen. The amount, Max, the view switch and the primary are inactive,
    // both views inert, and the body aria-busy; the card's own actions are ignored meanwhile.
    function hold(on) {
        s.busy = on;
        const body = root.querySelector('.stake-modal-body');
        if (body) { if (on) body.setAttribute('aria-busy', 'true'); else body.removeAttribute('aria-busy'); }
        for (const el of root.querySelectorAll('#stake-simple, .stake-advanced, #stake-rewards, #stake-sign, #stake-adv-notes, #stake-foot-action')) { if (on) el.setAttribute('inert', ''); else el.removeAttribute('inert'); }
    }
    // The calls a press would sign, as text (planck as decimal strings), or null when it signs nothing.
    const planKey = (f) => (f && !f.message && f.plan ? JSON.stringify(f.plan.calls, (k, v) => (typeof v === 'bigint' ? v.toString() : v)) : null);

    // The network fee line in the foot (lib/stake-fee.js): asked on the transaction submitStakeTx builds for the plan on
    // screen. Nothing here signs, and the button does not wait for it.
    const isOpen = () => root.style.display !== 'none';
    function feeTarget(m = model()) {
        if (!s.data || !isOpen() || !m.primary.show || !m.primary.enabled) return null;
        const plan = m.form.plan, address = s.data.address;
        return { key: `${planInputs(s.data)}|${planKey(m.form)}`, address, build: (node) => buildStakeTx(node, plan, { stash: address }) };
    }
    function paintFee(state) {
        const el = $('stake-fee');
        if (!el) return;
        const html = stakeFeeHtml(state, esc);
        el.hidden = !html;
        if (el.innerHTML !== html) el.innerHTML = html;
    }
    const fee = createStakeFee({ target: () => (s.data ? feeTarget() : null), api, estimate, paint: paintFee, multisig, delayMs: feeDelayMs });

    // Where rewards go now, as the radio group shows it (5.2): a first stake starts on "Add to my stake"
    // (decision Q3); an existing staker's setting is shown as read, and a setting that was not read (or is
    // still being read) is never offered for change.
    function rewardsState() {
        const d = s.data;
        const st = (d && d.staking) || {};
        if (!d) return { enabled: false, current: null, account: '' };
        if (!(Number(st.totalStaked) > 0)) return { enabled: true, current: 'staked', account: '' };
        if (s.payee === undefined) return { enabled: false, current: null, account: '' };
        const p = s.payee;
        if (!p || p === 'failed' || (p.kind === 'controller' && st.controller == null)) return { enabled: false, failed: true, current: null, account: '' };
        if (p.kind === 'staked' || p.kind === 'stash') return { enabled: true, current: p.kind, account: '' };
        const to = p.kind === 'account' ? p.account : p.kind === 'controller' ? st.controller : null;
        if (to && same(to, d.address)) return { enabled: true, current: 'stash', account: '' };
        if (to) return { enabled: true, current: 'account', account: String(to) };
        return { enabled: true, current: null, account: '' };
    }
    const accountValue = () => { const el = $('stake-payee-account'); return el ? el.value : ''; };
    // What the plan is given about rewards, for the view and for submitStakeTx alike (one source, M6): the
    // setting read from the chain, the address check, and the destination: 'current' (leave it) unless the
    // user changed it in Advanced over a setting that was read. Going back to the current setting is no
    // change (M7). The simple view never passes one (M8).
    // view: the view to plan for (the simple view asks what Advanced would sign, for SC-14f).
    function planOptions(view = s.view) {
        const known = !!(s.payee && s.payee !== 'failed');
        const base = { currentPayee: known ? s.payee : null, isAddress, validating: s.validating };
        if (s.again) return { ...base, payee: 'current', validating: s.validating === undefined && s.again.read ? s.again.read.validating : s.validating, again: { planck: s.again.planck, refusal: againRefusal() } };
        if (view !== 'advanced' || !s.payeeKind || !s.data) return { ...base, payee: 'current' };
        const r = rewardsState();
        if (!r.enabled) return { ...base, payee: 'current' };
        if (s.payeeKind === 'account') {
            const a = accountValue().trim();
            if (r.current === 'account' && a && same(a, r.account)) return { ...base, payee: 'current' };
            return { ...base, payee: { kind: 'account', account: a } };
        }
        if (s.payeeKind === r.current) return { ...base, payee: 'current' };
        return { ...base, payee: { kind: s.payeeKind } };
    }
    // Stake again with validators (issue 338). The amount was chosen in the dialog of lib/restake-view.js and is not changed
    // here: again = { address, planck, read } as the dialog had them, stale (why it can no longer be signed in this opening),
    // note (a check that can be tried again) and spent (it was sent, and nobody knows the result).
    // Why the carried amount cannot be signed, or null. The minimum counts what is staked after it.
    function againRefusal() {
        const a = s.again, r = a.read;
        if (a.stale) return a.stale;
        if (multisig()) return restakeCopy('RS-56c');   // its last approval can come days later, over validators it chose meanwhile
        const lost = unknown().info(a.address, r, a.own && a.own.entry);
        if (lost) return unknownText(lost);
        if (!r || !(a.planck > 0n) || !same(a.address, s.data.address) || a.planck > restakeLimit(r, true)) return STAKE_COPY['SC-109b'];
        if (r.controllerDiffers || r.controllerOnly) return planProblemMessage({ problems: ['not-controller'] });
        if (s.validating === true || r.validating) return restakeCopy('RS-93');
        if (r.targets.length || current().length) return restakeCopy('RS-92c');
        const min = restakeNominate(r, a.planck, restakeLimit(r, usesReady(a)));
        return min.ok ? null : min.text || STAKE_COPY['SC-109b'];
    }
    const usesReady = (a) => !!a.read && a.planck > restakeLimit(a.read, false);
    // The chain read again inside the hold and compared with what the dialog showed. True when it may be signed.
    async function againSame(node, session, mine) {
        const a = s.again;
        let read = null, late = false;
        try { read = await withinTime(readRestake(node, a.address), checkMs); } catch (e) { late = true; }
        if (!mine()) return false;
        if (!same(connected(), a.address) || revision() !== session) { a.note = ACCOUNT_CHANGED_TEXT; return false; }
        if (late || api() !== node || (s.tracked && s.tracked.block != null && read && read.block < s.tracked.block)) { a.note = CHECK_LATE_TEXT; return false; }
        const changed = restakeChanged(a.read, read);
        if (changed) { a.stale = restakeCopy(changed === 'RS-93' ? changed : `${changed}c`); return false; }   // the way on is back to the amount
        a.read = read;
        s.validating = read.validating;
        return againRefusal() == null && read.validating === false;
    }
    function paintAgain() {
        const el = $('stake-again');
        if (!el) return;
        const a = s.again;
        el.hidden = !a;
        const lost = a && !a.stale && !multisig() ? unknown().info(a.address, a.read, a.own && a.own.entry) : null, to = lost && unknownPlace(lost);
        const html = !a ? '' : (a.stale || !(a.planck > 0n) ? '' : linePanelHtml('is-info', 'bx-info-circle', sc('RS-33', t('RS-33', { amount: planckToPdexGrouped(a.planck) }), esc)))
            + `<button type="button" class="validate-text-btn" data-stake-action="again-back" data-sc="RS-55" aria-describedby="stake-primary-reason">${esc(t('RS-55'))}</button>`
            + (to ? ` <button type="button" class="validate-text-btn" data-stake-action="again-look" data-look="${to.which}" data-sc="RS-97">${esc(to.text)}</button>` : '');
        if (el.innerHTML !== html) el.innerHTML = html;
        el.querySelectorAll('button').forEach((b) => { b.disabled = s.busy; });
    }
    function model() {
        return stakeSimpleModel({ again: s.again, data: s.data, typed: s.again ? '' : input() ? input().value : '', targets: selection.get(), origin: s.origin, snap: s.snap, pick: s.pick,
            offer: s.offer, proposal: s.proposal, payee: s.payee, connected: connected(), same, maxTargets: quota(), feeFloorPlanck, maxPressed: s.maxPressed,
            changed: s.changed, view: s.view, editor: s.intent === 'validators', fmt: { duration, short }, planOpts: planOptions(), defer: slashDeferEras(api),
            rewardsPending: s.view !== 'advanced' && planOptions('advanced').payee !== 'current' });
    }
    // The transaction the press would build, decoded (Call details), or null.
    function built(m) {
        const plan = m && m.review && m.form && !m.form.message ? m.form.plan : null;
        const live = plan && api();
        if (!live) return null;
        try { return builtCalls(buildStakeTx(live, plan, { stash: s.data.address })); } catch (e) { return null; }
    }
    // The selection is exactly the rule's choice: chosen by it, and nothing added, removed or replaced since.
    function automatic() {
        const sel = selection.get();
        return s.origin === 'auto' && sel.length === s.auto.size && sel.every(r => s.auto.has(r.address));
    }
    function renderAdvanced(m, b) {
        const st = (s.data && s.data.staking) || {};
        const set = (id, text) => { const el = $(id); if (el) el.textContent = text; };
        set('stake-current', st.ledgerRead === 'failed' ? STAKE_COPY['SC-109c'] : `${planckToPdexGrouped(pdexNumberToPlanck(st.totalStaked, 'floor'))} PDEX`);
        set('stake-minimum', `${planckToPdexGrouped(pdexNumberToPlanck(s.data.network && s.data.network.minStake, 'ceil'))} PDEX`);
        set('stake-max-figure', `${groupPdexText(m.amount.maxText)} PDEX`);
        // Rewards: built when the setting read changes, then only synced, so the field keeps focus and text.
        const rw = $('stake-rewards');
        const r = rewardsState();
        if (rw) {
            const key = JSON.stringify(r);
            if (key !== s.rewardsKey) { s.rewardsKey = key; rw.innerHTML = rewardsHtml(r, esc); }
            const kind = r.enabled ? (s.payeeKind || r.current) : null;
            for (const el of rw.querySelectorAll('input[name="stake-payee"]')) el.checked = !!kind && el.value === kind;
            const box = rw.querySelector('.stake-payee-account');
            if (box) box.hidden = kind !== 'account';
            if (s.focusRewards && r.enabled) { s.focusRewards = false; const f = rw.querySelector('input[name="stake-payee"]:checked') || rw.querySelector('input[name="stake-payee"]'); if (f && f.focus) f.focus({ preventScroll: false }); }
            const field = $('stake-payee-account');
            const v = accountValue();
            const bad = kind === 'account' && v.trim() !== '' && !isAddress(v.trim());
            if (field) { if (bad) field.setAttribute('aria-invalid', 'true'); else field.removeAttribute('aria-invalid'); }
            const msg = $('stake-payee-msg');
            if (msg) msg.innerHTML = kind === 'account' ? payeeMessageHtml(v, { valid: !bad, esc, short }) : '';
        }
        // Your selection: rows, past return, warnings, "Use the automatic choice".
        const snap = s.snap;
        const full = snap.state === 'ok' && snap.meta && snap.meta.full === true;
        const byAddress = snap.state === 'ok' ? new Map((snap.validators || []).map(v => [String(v.address), v])) : null;
        const median = s.pick ? s.pick.median : null;
        const auto = s.pick && s.pick.picks.length ? s.pick.picks.map(x => x.address) : null;
        const sm = selectionModel({ targets: selection.get(), byAddress, full, median, same, short, automatic: automatic(), quota: quota(), auto, confirm: s.confirm });
        if (!sm.auto) s.confirm = false;
        const advanced = s.view === 'advanced';
        // The validators editor (design 2026-11-27, 2.2): "Your validators" against the chain quota, one list in on-chain
        // order until the first change, then Kept and Added, and Removed apart with Put back. Health from the snapshot
        // only when it is full (nothing is called unhealthy without the facts).
        const editor = editing();
        const cur = current();
        const sel = selection.get();
        const diff = nominationDiff(cur.map(c => c.address), sel.map(r => r.address), same);
        const changed = diff.removed.length + diff.added.length > 0;
        const health = full && byAddress ? new Map(reviewNominations(sel.map(r => r.address).concat(diff.removed), byAddress, { median, activeEra: snap.meta.activeEra, same }).rows.map(r => [r.address, r.state])) : new Map();
        const rowOf = (r) => {
            const v = byAddress ? findRow(byAddress, r.address, same) : null;
            return { address: r.address, name: r.name && r.name !== 'Unknown' ? r.name : v && v.name && v.name !== 'Unknown' ? v.name : short(r.address), v, state: health.get(String(r.address)) || null };
        };
        const q = Number(quota());
        const head = $('stake-selected-count');
        if (head) {
            head.textContent = editor ? t('NM-04', { n: sel.length, max: q > 0 ? q : '' }) : sm.head;
            head.setAttribute('data-sc', editor ? 'NM-04' : sm.headId);
        }
        const cap = $('stake-capacity');
        if (cap) {
            const left = q - sel.length;
            cap.hidden = !(editor && q > 0);
            cap.innerHTML = cap.hidden ? '' : left > 0 ? sc(left === 1 ? 'NM-05s' : 'NM-05', left === 1 ? t('NM-05s') : t('NM-05', { m: left }), esc)
                : linePanelHtml('is-info', 'bx-info-circle', sc('SC-108', t('SC-108', { max: q }), esc));
        }
        const clear = $('stake-clear-btn');
        if (clear) clear.hidden = editor;
        const list = $('stake-selected-list');
        const isIn = (lst) => (r) => lst.some(a => same(a, r.address));
        if (list) list.innerHTML = editor ? editorListHtml({ rows: sel.map(rowOf), changed, keptRows: sel.filter(isIn(diff.kept)).map(rowOf), addedRows: sel.filter(isIn(diff.added)).map(rowOf) }, esc)
            : selectionRowsHtml(sm, esc, { full, median });
        // Removed: always in the editor; in plain Advanced when a banner's keep list dropped some (finding F2: never silently).
        const removedEl = $('stake-removed');
        if (removedEl) {
            const show = editor || (advanced && s.dropped.length > 0);
            const gone = show ? diff.removed.map(a => rowOf({ address: a, name: (cur.find(c => same(c.address, a)) || {}).name })) : [];
            removedEl.innerHTML = removedHtml(gone, esc, { banner: diff.removed.some(a => s.dropped.some(d => same(d, a))) });
        }
        const status = $('stake-editor-status');
        if (status) {
            const text = (editor || s.statusAdd) && s.status ? s.status : '';
            // A line panel, amber for a validator not added (NM-44, NM-48, NM-49), info for the rest; redrawn only when it changes.
            const warn = !!text && s.statusTone === 'warn';
            const key = text ? `${warn ? 'w' : 'i'}:${text}` : '';
            if ((status.getAttribute('data-key') || '') !== key) {
                status.innerHTML = text ? linePanelHtml(warn ? 'is-warn' : 'is-info', warn ? 'bx-error' : 'bx-info-circle', esc(text)) : '';
                if (key) status.setAttribute('data-key', key); else status.removeAttribute('data-key');
            }
            if (text && s.statusId) status.setAttribute('data-sc', s.statusId); else status.removeAttribute('data-sc');
        }
        const foot = $('stake-foot-summary');
        if (foot) { foot.hidden = !(editor && changed); foot.textContent = foot.hidden ? '' : t('NM-19', { k: diff.kept.length, r: diff.removed.length, a: diff.added.length }); }
        const extra = $('stake-selection-extra');
        if (extra) {
            // In the editor each row carries its own reason, so the list-wide SC-90 and SC-92 are not repeated; the not
            // earning panel counts the kept ones (Q1: offered, never done for the user), then the rule and the timing.
            const unhealthy = sel.filter(isIn(diff.kept)).filter(r => { const h = health.get(String(r.address)); return h && h !== 'ok'; }).length;
            extra.innerHTML = !advanced ? '' : editor
                ? selectionExtraHtml({ ...sm, auto: null, warnings: sm.warnings.filter(w => w.id !== 'SC-90' && w.id !== 'SC-92') }, esc) + notEarningHtml(unhealthy, cur.length, esc) + editorRuleHtml(esc)
                : selectionExtraHtml(sm, esc);
        }
        const opt = $('stake-optional');
        if (editor && opt && input() && input().value.trim() !== '') opt.open = true;
        const notes = $('stake-adv-notes');
        if (notes) notes.innerHTML = advanced ? notesHtml(m.panels, esc) : '';
        const sign = $('stake-sign');
        if (sign) {
            const cd = sign.querySelector('details.stake-call-details');
            const p = planOptions().payee;
            const caution = !!(p && p.kind === 'account' && isAddress(p.account) && !same(p.account, s.data.address));
            const read = sign.contains(doc.activeElement) && doc.activeElement.getAttribute('data-sc') === 'SC-64';   // where SC-57 put the focus
            sign.innerHTML = advanced ? signHtml({ lines: m.review ? m.review.lines : [], extra: m.review ? m.review.extra : null, built: b, caution }, esc, { callsOpen: !!(cd && cd.open) }) : '';
            const link = $('stake-review-link');
            const left = !sign.innerHTML && link && doc.activeElement === link;
            if (link) link.hidden = !sign.innerHTML;
            if ((read || left) && isOpen()) { const h = sign.querySelector('[data-sc="SC-64"]') || $('stake-title'); if (h) h.focus({ preventScroll: true }); }
        }
    }
    // SC-57: to "What you will sign" and its heading. It only moves the page: nothing is signed, closed or changed.
    function goToReview() {
        const sign = $('stake-sign'), h = sign && sign.querySelector('[data-sc="SC-64"]');
        if (!h) return;
        const win = doc.defaultView;
        const still = !!(win && win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches);
        if (sign.scrollIntoView) sign.scrollIntoView({ block: 'start', behavior: still ? 'auto' : 'smooth' });
        h.focus({ preventScroll: true });
    }
    function render() {
        if (!s.data) return;
        const m = model();
        s.model = m;
        // What the review on screen (Call details, What you will sign) says will be signed: press() signs nothing else.
        s.shown = m.review ? planKey(m.form) : null;
        // State 20: opened again while the last staking action is tracked (SC-141 above the amount; nothing held).
        const line = $('stake-tracked');
        if (line) line.innerHTML = s.tracked && s.tracked.block != null ? linePanelHtml('is-info', 'bx-info-circle', sc('SC-141', t('SC-141', { n: s.tracked.block }), esc)) : '';
        paintAgain();
        const label = $('stake-amount-label');
        if (label) { label.textContent = t(m.amount.labelId); label.setAttribute('data-sc', m.amount.labelId); }
        // The amount's hints: SC-04b for a staker (Advanced; Simple says it under How it works), then the figure (SC-04, Simple
        // only). The field is described by the ones that are there, and by its message.
        for (const [id, text] of [['stake-amount-optional', m.amount.optional], ['stake-amount-hint', m.amount.hint]]) {
            const el = $(id);
            if (el) { el.textContent = text || ''; el.hidden = !text; }
        }
        if (input()) input().setAttribute('aria-describedby', [m.amount.optional && 'stake-amount-optional', m.amount.hint && 'stake-amount-hint', 'stake-amount-msg'].filter(Boolean).join(' '));
        const max = $('stake-max-btn');
        if (max) { max.title = m.amount.maxTitle; max.disabled = m.amount.disabled || s.busy; }
        for (const b of switchParts()) b.disabled = s.busy;
        const note = $('stake-max-note');
        if (note) { note.hidden = !m.amount.note; note.textContent = m.amount.note || ''; }
        const i = input();
        if (i) { i.disabled = m.amount.disabled || s.busy; if (m.amount.msg && m.amount.msg.role === 'error') i.setAttribute('aria-invalid', 'true'); else i.removeAttribute('aria-invalid'); }
        const msg = $('stake-amount-msg');
        if (msg) {
            const a = m.amount.msg;
            msg.innerHTML = !a ? '' : a.role === 'warn' ? linePanelHtml('is-warn', 'bx-error', `<span data-sc="${a.id}">${esc(a.text)}</span>`)
                : `<p class="validate-msg is-error">${icon('bx-error-circle')}<span data-sc="${a.id}">${esc(a.text)}</span>`
                    + (a.offer ? ` <button type="button" class="validate-text-btn" data-stake-action="use-max" data-sc="SC-102">${esc(a.offer)}</button>` : '') + '</p>';
        }
        const b = built(m);
        const simple = $('stake-simple');
        if (simple) {
            const d = simple.querySelector('details.stake-validators');
            const cd = simple.querySelector('details.stake-call-details');
            const hw = simple.querySelector('details.stake-how');
            simple.innerHTML = stakeSimpleHtml(m, esc, { open: s.forceOpen || !!(d && d.open), callsOpen: !!(cd && cd.open), howOpen: !!(hw && hw.open), built: b });
            s.forceOpen = false;
        }
        renderAdvanced(m, b);
        // The search field (2.7): usable while the list loads, disabled when it failed.
        const field = $('stake-validator-search');
        if (field) field.disabled = s.snap.state === 'failed';
        const btn = $('submit-stake-tx-btn');
        if (btn && btn.getAttribute('aria-busy') !== 'true') {
            // The one gradient primary of the card, set while it is open: the page behind it counts no
            // primary from a closed modal (lib/ui-parts.js PAGE_PRIMARY_SELECTOR).
            btn.classList.toggle('validate-primary', root.style.display !== 'none');
            btn.textContent = m.primary.label;
            btn.disabled = !m.primary.enabled || s.busy;
            btn.hidden = !m.primary.show;
        }
        paintFootAction(m, btn);
        const why = $('stake-primary-reason');
        if (why) {
            const r = s.busy || (btn && btn.getAttribute('aria-busy') === 'true') ? null : m.primary.show ? m.primary.reason : null;
            why.hidden = !r;
            why.textContent = r ? r.text : '';
            if (r && r.id) why.setAttribute('data-sc', r.id); else why.removeAttribute('data-sc');
            // S12: a validating stash cannot add bond here (NM-21); one link to Bond more on its own validator page.
            let fix = $('stake-primary-fix');
            const wantFix = !!(r && (r.id === 'NM-21' || r.text === STAKE_COPY['NM-21']));
            if (wantFix && !fix && why.parentElement) { fix = doc.createElement('p'); fix.id = 'stake-primary-fix'; fix.className = 'stake-primary-fix'; why.insertAdjacentElement('afterend', fix); }
            if (fix) { fix.hidden = !wantFix; fix.innerHTML = wantFix ? `<a class="item-link" href="/validate?manage=bondExtra" data-spa-link="true" data-sc="NM-21l">${esc(t('NM-21l'))}</a>` : ''; }
        }
        fee.refresh();
    }
    // "See a replacement" in the foot (m.foot), in place of the sign button and as the one gradient primary; never beside
    // it, so not while the sign button is busy with a press. It signs nothing (data-stake-action="replace"). When it goes
    // while it has focus, focus moves to the title, so a keyboard stays in the card.
    function paintFootAction(m, sign) {
        const el = $('stake-foot-action');
        if (!el) return;
        const show = m.foot && !(sign && sign.getAttribute('aria-busy') === 'true');
        const focused = doc.activeElement === el;
        const foot = el.closest('.stake-foot');
        if (foot) foot.classList.toggle('is-empty', !m.primary.show && !m.foot);   // too little PDEX: nothing to press
        el.hidden = !show;
        el.disabled = s.busy;
        el.classList.toggle('validate-primary', show && isOpen());
        if (focused && !show && isOpen()) { const h = $('stake-title'); if (h) h.focus({ preventScroll: true }); }
    }
    const switchParts = () => ['stake-view-simple', 'stake-view-switch'].map($).filter(Boolean);
    // The amount and rewards blocks sit in the editor's closed "optional" block (NM-17), and back in their place otherwise.
    function placeOptional(editor) {
        const opt = $('stake-optional'), row = root.querySelector('.stake-row'), rw = $('stake-rewards'), simple = $('stake-simple');
        if (!opt || !row || !rw || !simple) return;
        if (editor && row.parentElement !== opt) { opt.open = false; opt.appendChild(row); opt.appendChild(rw); }
        if (!editor && row.parentElement === opt) { simple.parentElement.insertBefore(row, simple); simple.parentElement.insertBefore(rw, simple.nextSibling); }
    }
    function applyView() {
        const editor = editing();
        // data-stake-plain: only outside the editor (the switch, SC-02); data-stake-intent: only in it (NM-03, NM-17, NM-19).
        const hide = (el) => (editor ? el.hasAttribute('data-stake-plain') : el.hasAttribute('data-stake-intent'));
        for (const el of root.querySelectorAll('[data-stake-view]')) el.hidden = el.getAttribute('data-stake-view') !== s.view || hide(el);
        for (const el of root.querySelectorAll('[data-stake-plain]:not([data-stake-view]), [data-stake-intent]:not([data-stake-view])')) el.hidden = hide(el);
        const tt = $('stake-title-text');
        if (tt) tt.textContent = editor ? t('NM-02') : s.again ? restakeCopy('RS-01') : TITLE;
        placeOptional(editor);
        // Staking again: the amount is chosen already, and the transaction is exactly rebond and nominate.
        const row = root.querySelector('.stake-row'), rw = $('stake-rewards');
        if (row) row.hidden = !!s.again;
        if (rw && s.again) rw.hidden = true;
        const body = root.querySelector('.stake-modal-body');
        if (body) { body.classList.toggle('is-simple', s.view === 'simple'); body.classList.toggle('is-advanced', s.view === 'advanced'); body.classList.toggle('is-editor', editor); }
        for (const b of switchParts()) {
            const on = (b.id === 'stake-view-switch') === (s.view === 'advanced');
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
            b.classList.toggle('is-on', on);
        }
    }
    function setView(view, focusSearch = false) {
        s.view = view === 'advanced' ? 'advanced' : 'simple';
        saveStakeView(storage, s.view);
        applyView();
        render();
        onView(s.view, focusSearch);
    }
    // The editor's status after an add (2.2): NM-43, then the room left (NM-05, NM-05s) or the limit (SC-108).
    function addedStatus(a) {
        const v = s.snap && s.snap.validators ? s.snap.validators.find(x => same(x.address, a)) : null;
        const name = v && v.name && v.name !== 'Unknown' ? v.name : short(a);
        const q = Number(quota());
        const left = q - selection.get().length;
        const room = !(q > 0) ? '' : left > 1 ? t('NM-05', { m: left }) : left === 1 ? t('NM-05s') : t('SC-108', { max: q });
        return [t('NM-43', { name }), room].filter(Boolean).join(' ');
    }
    // S12 C (design 2026-11-27, 2.5): a validator put in from its own page, once the list is here. Staking: the editor adds it
    // (NM-43), or says it is there already (NM-46) or that the list is full (NM-44, nothing dropped). No stake, or a stake with no
    // validators (decision Q2): the rule's picks plus this one (NM-47); when the picks fill the quota, the pick with the lowest past
    // return gives way (NM-47b), the only place a pick is replaced. A list that failed keeps it for "Try again" (NM-48). A validator
    // that does not accept new stake is never put in (V7). The selection is what the plan signs, through the same planStakeCalls.
    const setStatus = (text, id, tone = null) => Object.assign(s, { status: text, statusId: id, statusTone: tone, statusAdd: true });
    // The list is full (NM-44): the validator's address goes into the search field so the list shows it first, with its reason (FS5).
    const pinInList = (address) => { const f = $('stake-validator-search'); if (f) f.value = address; onView(s.view, false); };
    function applyAdd() {
        const a = s.add;
        if (!a || s.snap.state === 'loading') return;
        const v = s.snap.state === 'ok' ? (s.snap.validators || []).find(x => same(x.address, a)) : null;
        const name = v && v.name && v.name !== 'Unknown' ? v.name : short(a);
        if (s.snap.state === 'failed') return setStatus(t('NM-48', { name }), 'NM-48', 'warn');
        s.add = null;
        if (!v) return setStatus(t('NM-49', { name }), 'NM-49', 'warn');
        if (v.blocked) return;
        const sel = selection.get(), q = Number(quota());
        const row = { address: v.address, name: v.name };
        const take = (next, text, id) => { selection.set(next); Object.assign(s, { origin: 'manual', proposal: null, confirm: false }); setStatus(text, id); onView(s.view, false); };
        if (editing()) {
            if (current().some(c => same(c.address, a))) return setStatus(t('NM-46', { name }), 'NM-46');
            if (q > 0 && sel.length >= q) { setStatus(t('NM-44', { name }), 'NM-44', 'warn'); return pinInList(a); }
            selection.set(sel.concat([row]));
            return take(selection.get(), addedStatus(v.address), 'NM-43');
        }
        if (sel.some(r => same(r.address, a))) return;
        if (!(q > 0 && sel.length >= q)) return take(sel.concat([row]), t('NM-47', { name }), 'NM-47');
        const ruled = (s.pick ? s.pick.picks : []).filter(p => s.auto.has(p.address) && sel.some(r => same(r.address, p.address)));
        const out = ruled.reduce((low, p) => (low == null || Number(p.apr) <= Number(low.apr) ? p : low), null);
        if (!out) { setStatus(t('NM-44', { name }), 'NM-44', 'warn'); return pinInList(a); }
        s.auto.delete(out.address);
        take(sel.filter(r => !same(r.address, out.address)).concat([row]), t('NM-47b', { name, other: out.name && out.name !== 'Unknown' ? out.name : short(out.address) }), 'NM-47b');
    }
    // The rule's choice for a first stake, or the replacement on offer (or asked for with a keep list).
    function choose() {
        const snap = s.snap;
        s.pick = null; s.offer = null;
        if (snap.state !== 'ok' || !snap.meta || snap.meta.full !== true) return;
        if (signerRoles(s.data.staking, s.data.address, same).stashDiffers) return;
        const meta = pickMeta(snap.meta);
        const opts = { quota: quota(), same };
        const cur = current();
        if (!cur.length || !(s.data.staking && Number(s.data.staking.totalStaked) > 0)) {
            s.pick = pickValidators(snap.validators, meta, opts);
            if (s.origin === 'auto') { s.auto = new Set(s.pick.picks.map(p => p.address)); selection.set(rows(s.pick.picks.map(p => p.address), snap.validators)); }
            return;
        }
        s.pick = pickValidators(snap.validators, meta, opts);
        s.offer = proposeReplacement(cur.map(c => c.address), snap.validators, meta, opts);
        // A keep list (section 4.2): Simple opens on the proposal built from it; Advanced keeps the list
        // selected as it was given, as today.
        if (s.keep && s.view === 'advanced') s.keep = null;
        else if (s.keep) {
            s.proposal = keepProposal(cur.map(c => c.address), s.keep, snap.validators, meta, opts);
            s.origin = 'proposal';
            s.keep = null;
            s.auto = new Set(s.proposal.added);
            selection.set(rows(s.proposal.targets, snap.validators.concat(cur)));
        } else if (s.origin === 'proposal') {
            s.proposal = s.offer.offer ? s.offer : null;
            if (s.proposal) { s.auto = new Set(s.proposal.added); selection.set(rows(s.proposal.targets, snap.validators.concat(cur))); }
            else { s.origin = 'current'; s.auto = new Set(); selection.set(cur); }
        }
    }

    root.addEventListener('click', (e) => {
        if (e.target && e.target.closest && e.target.closest('#stake-primary-fix a')) { root.style.display = 'none'; return; }   // the page underneath is where it goes
        const el = e.target && e.target.closest ? e.target.closest('[data-stake-action], #stake-view-simple, #stake-view-switch, #stake-max-btn') : null;
        if (!el || !s.data) return;
        if (el.getAttribute('data-stake-action') === 'review') return goToReview();   // reading is allowed while a signature is open
        if (s.busy) return;
        if (el.id === 'stake-view-simple' || el.id === 'stake-view-switch') {
            const to = el.id === 'stake-view-simple' ? 'simple' : 'advanced';
            if (to === s.view) return;   // the pressed part does nothing
            s.intent = null;
            return setView(to);
        }
        if (el.id === 'stake-max-btn') {
            if (fillMax) fillMax(); else if (input()) input().value = s.model ? s.model.amount.maxText : '';
            s.maxPressed = true;
            return render();
        }
        const a = el.getAttribute('data-stake-action');
        if (a === 'use-max') { if (input() && s.model) input().value = s.model.amount.maxText; s.maxPressed = true; return render(); }
        if (a === 'again-look') { root.style.display = 'none'; onLook(el.getAttribute('data-look')); return; }
        if (a === 'again-back' && s.again) {
            const { address, planck } = s.again, ready = usesReady(s.again);
            root.style.display = 'none';
            return backToAmount({ address, planck: planck > 0n ? planck : null, ready });
        }
        if (a === 'choose') return setView('advanced', true);
        if (a === 'retry') return reload();
        if (a === 'copy-address') return copyFundAddress(el, copyText);
        // Remove one, or Remove all (SC-75): an edit of the user's own, so the selection becomes "chosen by you".
        if (a === 'remove' || a === 'remove-all') {
            const row = el.closest('[data-addr]');
            const at = row ? row.getAttribute('data-addr') : null;
            if (a === 'remove' && !at) return;
            selection.set(a === 'remove-all' ? [] : selection.get().filter(r => !same(r.address, at)));
            s.origin = 'manual'; s.proposal = null; s.confirm = false; s.status = null;
            render();
            return onView(s.view, false);
        }
        // Put back (NM-09b): a removed validator returns to its on-chain place (V1).
        if (a === 'put-back') {
            const row = el.closest('[data-addr]');
            const at = row ? row.getAttribute('data-addr') : null;
            if (!at || selection.get().some(r => same(r.address, at))) return;
            const back = current().find(c => same(c.address, at)) || { address: at, name: null };
            selection.set(orderedRows(selection.get().concat([back])));
            s.origin = 'manual'; s.proposal = null; s.confirm = false; s.status = null;
            render();
            return onView(s.view, false);
        }
        // "Remove the ones not earning" (NM-15, Q1): the one press that removes them; the same health the rows show.
        if (a === 'drop-unhealthy') {
            const snap = s.snap;
            if (!(snap.state === 'ok' && snap.meta && snap.meta.full === true)) return;
            const byA = new Map((snap.validators || []).map(v => [String(v.address), v]));
            const bad = reviewNominations(current().map(c => c.address), byA, { median: s.pick ? s.pick.median : null, activeEra: snap.meta.activeEra, same }).rows.filter(r => r.state !== 'ok').map(r => r.address);
            selection.set(selection.get().filter(r => !bad.some(b => same(b, r.address))));
            s.origin = 'manual'; s.proposal = null; s.confirm = false; s.status = null;
            render();
            return onView(s.view, false);
        }
        // E3: "Add or change validators" from Simple opens the editor in place on the on-chain list; the amount stays (M4)
        // and the remembered view is not written.
        if (a === 'edit') {
            Object.assign(s, { intent: 'validators', dropped: [], origin: 'current', proposal: null, auto: new Set(), confirm: false, status: null, view: 'advanced' });
            selection.set(current());
            applyView();
            render();
            onView(s.view, false);
            const h = $('stake-title');
            if (h && h.focus) h.focus({ preventScroll: true });
            return;
        }
        // "Use the automatic choice" (SC-43): a selection of the user's own is replaced only after SC-40.
        if (a === 'auto' && s.pick && s.pick.picks.length) {
            if (selection.get().length && s.origin !== 'auto') {
                s.confirm = true;
                render();
                const k = root.querySelector('[data-stake-action="auto-keep"]');
                if (k) k.focus();
                return;
            }
            return useAutomatic();
        }
        if (a === 'auto-replace' && s.pick && s.pick.picks.length) return useAutomatic();
        if (a === 'auto-keep') {
            s.confirm = false;
            render();
            const b = root.querySelector('[data-stake-action="auto"]');
            if (b) b.focus();
            return;
        }
        if (a === 'replace' && s.offer && s.offer.offer) {
            s.origin = 'proposal';
            s.proposal = s.offer;
            s.auto = new Set(s.offer.added);
            selection.set(rows(s.offer.targets, (s.snap.validators || []).concat(current())));
            render();
            const k = root.querySelector('[data-stake-action="keep"]');
            if (k) k.focus();
            return;
        }
        if (a === 'keep') {
            s.origin = 'current'; s.proposal = null; s.auto = new Set();
            selection.set(current());
            render();
            const f = $('stake-foot-action');
            if (f && !f.hidden) f.focus();
        }
    });
    function useAutomatic() {
        const picks = s.pick.picks.map(p => p.address);
        selection.set(rows(picks, s.snap.validators));
        s.origin = 'auto'; s.proposal = null; s.confirm = false; s.auto = new Set(picks);
        render();
        onView(s.view, false);
    }
    const amount = input();
    if (amount) amount.addEventListener('input', () => render());
    // The rewards group (5.2): a radio, or the address field. Ignored while the setting is not offered (not
    // read, or still being read) and while a press is in progress.
    root.addEventListener('change', (e) => {
        const el = e.target;
        if (!el || el.name !== 'stake-payee' || !s.data) return;
        if (!s.busy && rewardsState().enabled) s.payeeKind = el.value;
        render();
    });
    root.addEventListener('input', (e) => {
        if (!e.target || e.target.id !== 'stake-payee-account' || !s.data || s.busy) return;
        if (rewardsState().enabled) s.payeeKind = 'account';
        render();
    });
    // Every way the page closes the card (close button, backdrop, Escape, a transaction handed over) hides
    // #stake-modal; the gradient primary goes with it.
    const Observer = doc.defaultView && doc.defaultView.MutationObserver;
    if (Observer) new Observer(() => { if (isOpen()) return; for (const id of ['submit-stake-tx-btn', 'stake-foot-action']) { const b = $(id); if (b) b.classList.remove('validate-primary'); } fee.stop(); })
        .observe(root, { attributes: true, attributeFilter: ['style'] });

    // The account changed under the card (the refresh after an action, or a change made elsewhere): draw
    // it again on the new data, keeping the amount (M4) and the user's own selection, and say so (SC-39).
    // Rule V6 (design 2026-11-27, finding F1): whether the stash validates, read fresh from the chain for an account
    // with a stake (one with none cannot be in Staking.Validators, so a first stake makes no read). Undefined until
    // the read answers; true, false, or null for a failed read, into the plan through planOptions.
    function readValidating() {
        const token = s.token, d = s.data;
        s.validating = undefined;
        if (!d || !(Number(d.staking && d.staking.totalStaked) > 0)) return;
        readStashValidating(api(), d.address).then((v) => {
            if (token !== s.token || !s.data || !same(s.data.address, d.address)) return;
            s.validating = v;
            render();
        });
    }
    function take(data) {
        const other = !same(data.address, s.data.address);
        s.data = data;
        readValidating();
        if (other) { s.payeeKind = null; s.payee = undefined; s.rewardsKey = null; s.dropped = []; s.status = null; }
        if (other || s.origin !== 'manual') {
            s.origin = startOrigin(data, null);
            s.proposal = null;
            s.auto = new Set();
            selection.set(s.origin === 'current' ? current() : []);
        }
        choose();
    }
    function adopt(data) {
        take(data);
        s.changed = 'SC-39b';
        s.forceOpen = true;
        render();
    }
    // The press signs only the plan the review shows (WP3 review, hardening): a plan built now that differs from the
    // one on screen (an edit that did not redraw the card) signs nothing; the card is drawn again with SC-39.
    function unseenPlan(planOf) {
        if (typeof planOf !== 'function' || planKey(planOf(s.data)) === s.shown) return false;
        s.changed = 'SC-39b';
        s.forceOpen = true;
        render();
        return true;
    }

    // What submitStakeTx needs on top when it stakes again: the wallet it was checked for, and that a result nobody knows
    // closes the card, so it is never sent twice (as lib/restake-view.js results).
    function againResults(release, again, session, mine) {
        let sent = false;
        const base = release.stage;
        const sending = again.own = unknown().begin(again.address, again.read, again.planck);
        const over = () => { again.spent = true; again.own = null; if (mine()) root.style.display = 'none'; };
        Object.assign(release, {
            wallet: again.address, revision: session, handed(signed) { sending.handed(signed); },   // the last step before it is sent
            stage(stage, m) { if (stage === 'broadcast') sent = true; sending.stage(stage, m && m.key); base(stage); if (sending.sent() && isLost(stage)) over(); },
            error(m, end) {
                if (sending.sent() && isLost(null, end && end.key)) { over(); return null; }   // it may still have gone through; the status card says so
                return end && end.stage === 'cancelled' ? m : restakeFailure({ ...end, text: m }, { sent });
            }
        });
    }

    return {
        // intent 'validators': the validators editor (design 2026-11-27, 2.2), in the Advanced layout whatever the remembered
        // view is, without writing it. keep: a banner's list; the validators it leaves out are shown in Removed (F2).
        // again: { planck, address, read } from the Stake again dialog; every other opening clears it.
        open({ data, keep = null, tracked = null, intent = null, add = null, again = null }) {
            s.token++;
            fee.stop();
            root.querySelectorAll('details.stake-filter-more').forEach(d => { d.open = false; });   // the filters start shut each time
            s.data = data;
            s.tracked = tracked;
            s.again = again ? { address: again.address, planck: typeof again.planck === 'bigint' ? again.planck : 0n, read: again.read || null, stale: null, note: null, spent: false } : null;
            s.validating = undefined;
            s.origin = startOrigin(data, keep);
            s.keep = keep && keep.length ? keep.slice() : null;
            // The editor is for a list there is: a stake with no validators (state 8) or none at all opens the plain card. intent
            // 'rewards' (My stashes, W6): the Advanced layout for this opening only, focus on the rewards choice once it is offered.
            s.intent = intent === 'validators' && current().length ? 'validators' : null;
            s.focusRewards = intent === 'rewards';
            Object.assign(s, { add: add ? String(add) : null, statusAdd: false, statusId: null, statusTone: null });   // S12 C: put in once the list is here
            s.dropped = s.keep ? current().map(c => c.address).filter(a => !s.keep.some(k => same(k, a))) : [];
            Object.assign(s, { snap: { state: 'loading' }, pick: null, offer: null, proposal: null, payee: undefined, maxPressed: false, changed: false,
                payeeKind: null, rewardsKey: null, auto: new Set(), confirm: false, status: null });
            hold(false);
            s.view = s.intent || s.focusRewards || s.add ? 'advanced' : loadStakeView(storage);
            applyView();
            readValidating();
            const rewardsFirst = s.focusRewards;
            render();
            const h = $('stake-title');
            if (h && h.focus && !(rewardsFirst && !s.focusRewards)) h.focus({ preventScroll: true });   // the rewards choice already took focus
            return s.token;
        },
        token: () => s.token,
        setSnapshot(result, token = s.token) {
            if (token !== s.token || !s.data) return;
            s.snap = result instanceof Error ? { state: 'failed' } : result ? { state: 'ok', validators: result.validators || [], meta: result.meta || {} } : { state: 'loading' };
            choose();
            applyAdd();
            render();
        },
        setPayee(payee, token = s.token) {
            if (token !== s.token) return;
            s.payee = payee;
            render();
        },
        // address: the validator just added from the list; in the editor a status line names it with the room left.
        markManual(address = null) {
            if (!s.data) return;
            s.origin = 'manual';
            s.proposal = null;
            s.confirm = false;
            Object.assign(s, { status: editing() && address ? addedStatus(address) : null, statusId: editing() && address ? 'NM-43' : null, statusTone: null });
            render();
        },
        // The rewards choice and the setting read, for submitStakeTx's plan (the same as the view's).
        planOptions,
        // For the list rows: the automatic choice's median ("Low return").
        marks: () => ({ median: s.pick ? s.pick.median : null }),
        // At the press (section 4.2), with the card held still from here (hold above): the rule's picks still
        // active and open to new stake in the newest snapshot, or nothing is sent, the choice is redone, the
        // disclosure opens and SC-39 says why. A newest list that fails to load or is not built yet passes
        // this check: section 4.2 re-runs the gates on the newest loaded snapshot, and the one drawn from
        // passed them at open. After the wait, nothing is signed when the card was closed (or closed and
        // opened again), or when the plan on screen (replan) is no longer the one built before it (before):
        // then SC-39 asks for a new look and the amount and selection stay as they are (M4).
        // Returns false to sign nothing, or the release to call once the wallet has the transaction.
        // Each read has PAYOUT_CHECK_MS: an unknown stash, or a list that failed. A press that was stopped (letGo, issue #293) is
        // over: its late answers change nothing.
        async recheck(load, before = null, replan = null) {
            if (!s.data) return () => {};
            const token = s.token, press = ++s.press, mine = () => token === s.token && press === s.press;
            const again = s.again, node = api(), session = revision();
            if (again) again.note = null;
            hold(true);
            render();
            let handed = false;
            try {
                // Rule V6 at the press: a plan holding nominate from a stake is signed only when a fresh read says
                // the stash does not validate. True (it became a validator after the card opened) or unknown (the
                // read failed) signs nothing; the plan then carries the refusal (NM-21 or SC-109b) under the primary.
                const form = before || (replan ? replan() : null);
                if (form && form.hasBond && form.plan && form.plan.calls.some(c => c.kind === 'nominate')) {
                    const v = await withinTime(readStashValidating(api(), s.data.address), PAYOUT_CHECK_MS).catch(() => null);
                    if (!mine()) return false;
                    if (v !== false) { s.validating = v; return false; }
                }
                let ok = true;
                if (s.origin === 'auto' || s.origin === 'proposal') {
                    let next = null;
                    try { next = await withinTime(load(), PAYOUT_CHECK_MS); } catch (e) { next = null; }
                    if (!mine()) return false;
                    if (next && next.meta && next.meta.full === true) {
                        const fresh = new Map((next.validators || []).map(v => [String(v.address), v]));
                        const bad = selection.get().filter(r => { const v = findRow(fresh, r.address, same); return !v || !v.active || v.blocked; });
                        const fromRule = s.origin === 'auto' ? bad : bad.filter(r => s.proposal && s.proposal.added.some(a => same(a, r.address)));
                        if (fromRule.length) {
                            s.snap = { state: 'ok', validators: next.validators, meta: next.meta };
                            choose();
                            ok = false;
                        }
                    }
                }
                if (ok && again && !(await againSame(node, session, mine))) {
                    if (!mine()) return false;
                    hold(false); render();
                    const back = again.stale && isOpen() ? root.querySelector('[data-stake-action="again-back"]') : null;
                    if (back) back.focus();
                    return false;
                }
                const closed = root.style.display === 'none';
                let why = 'SC-39';   // a pick changed
                if (ok && !closed && replan && planKey(replan()) !== planKey(before)) { ok = false; why = 'SC-39b'; }   // the plan on screen changed
                if (!ok) { s.changed = why; s.forceOpen = true; }
                if (!ok || closed) { hold(false); render(); return false; }
                // The release runs once, from whichever comes first: the wallet step ends (the caller's finally),
                // or the tracking ends (release.stage, from onStage: the signing cap with a silent wallet, or any
                // stage that is not still in flight). A wallet that never answers must not hold the card forever.
                let released = false;
                const release = () => { if (released) return; released = true; if (mine() && s.busy) { hold(false); render(); } };
                release.stage = (stage) => { if (!IN_FLIGHT.has(stage)) release(); };
                if (again) againResults(release, again, session, mine);
                handed = true;
                return release;
            } finally {
                if (!handed && mine()) { hold(false); render(); }
            }
        },
        // The signing attempt of the press was stopped (lib/close-control.js): the card is free at once.
        letGo() { s.press++; if (s.busy) hold(false); if (s.data) render(); },
        // At the press (sections 4.2, 9): the plan is the card's own, from the data it was drawn from. When
        // the account's newest data differs in anything the plan reads, the card is drawn again on it and
        // nothing is signed (SC-39), as when a pick changed. A plan with no review on screen, or from an
        // account that is only a controller, is refused with the reason under the primary.
        // Returns { data } to plan and sign from, or { stop, message } to sign nothing.
        press(now, planOf = null) {
            if (!s.data) return { data: now };
            if (!now) return { stop: true, message: STAKE_COPY['SC-109'] };
            if (planInputs(now) !== planInputs(s.data)) { adopt(now); return { stop: true, message: null }; }
            const m = model();
            if (s.again && (s.again.spent || m.primary.blocked || !isOpen())) { render(); return { stop: true, message: null }; }   // the reason is under the button
            if (m.primary.blocked) return { stop: true, message: m.primary.reason.text };
            if (unseenPlan(planOf)) return { stop: true, message: null };
            return { data: s.data };
        },
        // State 20: My Account was updated in place after a staking action (lib/stake-refresh.js). An open card for
        // that account is drawn on the new figures (amount kept, M4; a hand selection kept) with SC-141 while the
        // action is tracked, and nothing is held. Ignored while a press is in progress: the press checks the data.
        refreshed(data, tracked = null) {
            if (!s.data || !data || root.style.display === 'none' || !same(data.address, s.data.address)) return;
            s.tracked = tracked;
            if (!s.busy && planInputs(data) !== planInputs(s.data)) take(data);
            render();
        },
        data: () => s.data,
        render,
        // The node connection or the wallet's account changed: the fee is asked again, or hidden (script.js).
        renewFee() { if (s.data && isOpen()) fee.renew(); },
        view: () => s.view,
        model: () => s.model
    };
}
