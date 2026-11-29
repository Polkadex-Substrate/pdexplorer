// "Add to my validators" on a validator's page (spec cto-team/plans/2026-11-27-nominate-more-and-my-stashes.md, 2.5; CEO decision
// Q2 of 27 Nov). One control in the /validator/<address> header, after the watchlist star. It never signs: it hands a one-shot
// wallet intent ({ kind: 'validators', add }, lib/wallet-intent.js) to My Account, where the stake card opens with the validator
// put in (lib/stake-card-view.js add). Seven viewer states:
//   no-wallet  "Stake with this validator", a link to the connect chooser that comes back here
//   no-stake   "Stake with this validator": the card with the automatic picks plus this validator
//   add        "Add to my validators": the editor with it in Added
//   full       "Add to my validators": the editor says the list is full (nothing is dropped)
//   in-list    the "One of your validators" chip and "Add or change validators" (the editor, nothing added)
//   blocked    no button: the neutral "Not taking new nominators" chip and "This validator does not accept new stake."
//              (in-list on a stopped validator adds the same chip and "Your nomination stays and keeps earning.")
//   none       nothing (the viewer is this validator, or validates (rule V6, unknown counts as validating), or the facts
//              could not be read, or the page is read-only)
// Tested in test/validator-add-intent.test.js.

import { STAKE_COPY, readStashValidating } from './stake-plan.js';
import { readNominationsQuota } from './stake-choice-sync.js';
import { icon, chipHtml } from './ui-parts.js';
import { NOT_TAKING_CHIP, NOT_TAKING_COPY } from './nomination-status.js';

export const ADD_STATES = Object.freeze(['no-wallet', 'no-stake', 'add', 'full', 'in-list', 'blocked', 'none']);

// account: { status, address }. facts: readValidatorAddFacts, or null when it failed.
export function validatorAddState({ account, validator, facts, same = (a, b) => a === b, readOnly = false } = {}) {
    if (readOnly) return 'none';
    const viewer = account && account.status === 'connected' && account.address ? String(account.address) : null;
    if (!viewer) return facts && facts.blocked ? 'blocked' : facts ? 'no-wallet' : 'none';
    if (same(viewer, validator) || !facts || facts.validates !== false) return 'none';
    const list = Array.isArray(facts.nominating) ? facts.nominating : [];
    if (list.some(a => same(a, validator))) return 'in-list';
    if (facts.blocked) return 'blocked';
    if (!facts.bonded || !list.length) return 'no-stake';
    return Number(facts.quota) > 0 && list.length >= Number(facts.quota) ? 'full' : 'add';
}

// blocked: the validator stopped taking new nominators (shown beside in-list too; spec 2026-11-28 section 4).
const notTaking = (esc) => chipHtml(NOT_TAKING_CHIP.cls, NOT_TAKING_CHIP.icon, NOT_TAKING_CHIP.word, esc, NOT_TAKING_COPY['BN-04']);
export function validatorAddHtml(state, { esc, returnTo = '/', blocked = false } = {}) {
    const plus = icon('bx-plus-circle');
    if (state === 'no-wallet') return `<a class="ui-action" href="/wallet?returnTo=${esc(encodeURIComponent(returnTo))}" data-spa-link="true" data-validator-add="connect">${plus}${esc(STAKE_COPY['NM-41'])}</a>`;
    if (state === 'no-stake') return `<button type="button" class="ui-action" data-validator-add="stake">${plus}${esc(STAKE_COPY['NM-41'])}</button>`;
    if (state === 'add' || state === 'full') return `<button type="button" class="ui-action" data-validator-add="add">${plus}${esc(STAKE_COPY['NM-40'])}</button>`;
    if (state === 'in-list') return chipHtml('is-positive', 'bx-check', STAKE_COPY['NM-42'], esc) + ` <button type="button" class="validate-text-btn" data-validator-add="edit">${esc(STAKE_COPY['NM-01'])}</button>`
        + (blocked ? ` ${notTaking(esc)} <span class="ui-caption">${esc(NOT_TAKING_COPY['BN-09'])}</span>` : '');
    if (state === 'blocked') return notTaking(esc) + ` <span class="ui-caption">${esc(STAKE_COPY['NM-45'])}</span>`;
    return '';
}

const current = new WeakMap();
// d: { validator, account(), read(viewer | null, validator) => facts, go(intent), same, esc, returnTo, readOnly() }
export async function mountValidatorAdd(el, d) {
    if (!el) return;
    const token = {};
    current.set(el, token);
    const same = typeof d.same === 'function' ? d.same : (a, b) => a === b;
    const account = (typeof d.account === 'function' ? d.account() : d.account) || { status: 'none', address: '' };
    const viewer = account.status === 'connected' && account.address ? String(account.address) : null;
    let facts = null;
    try { facts = await d.read(viewer, d.validator); } catch (e) { facts = null; }
    if (current.get(el) !== token) return;
    const state = validatorAddState({ account, validator: d.validator, facts, same, readOnly: typeof d.readOnly === 'function' && d.readOnly() });
    el.innerHTML = validatorAddHtml(state, { esc: d.esc, returnTo: d.returnTo || '/', blocked: !!(facts && facts.blocked) });
    el.onclick = (e) => {
        const b = e.target && e.target.closest ? e.target.closest('button[data-validator-add]') : null;
        if (!b || current.get(el) !== token) return;
        const kind = b.getAttribute('data-validator-add');
        if (kind === 'add' || kind === 'stake') d.go({ kind: 'validators', add: String(d.validator) });
        else if (kind === 'edit') d.go({ kind: 'validators' });
    };
}

// The chain facts for the control: the validator's blocked flag; for a connected viewer, whether it is bonded, its validators,
// whether it validates (null when unknown) and the nominations quota. Read-only.
export async function readValidatorAddFacts(api, viewer, validator) {
    const q = api.query.staking;
    const prefs = await q.validators(String(validator));
    const b = prefs && prefs.blocked;
    const blocked = !!(b && (b.isTrue === true || b === true || (typeof b.valueOf === 'function' && b.valueOf() === true)));
    if (!viewer) return { blocked, bonded: false, nominating: [], validates: null, quota: null };
    const [bonded, noms, validates, quota] = await Promise.all([q.bonded(String(viewer)), q.nominators(String(viewer)), readStashValidating(api, viewer), readNominationsQuota(api, { warn: () => {} })]);
    const n = noms && noms.isSome ? noms.unwrap() : null;
    return { blocked, bonded: !!(bonded && bonded.isSome), nominating: n && n.targets ? Array.from(n.targets, String) : [], validates, quota: Number(quota) > 0 ? Number(quota) : null };
}
