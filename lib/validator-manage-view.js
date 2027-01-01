// The manage panel on /validate (Sprint 4, money path, behind
// FEATURE_FLAGS.validate through the page itself). Design 5.2 and 5.4: under
// the status of a stash the connected wallet can sign for, the actions for its
// state; each opens one small form, then a review, then the result. Rules in
// lib/validator-manage.js, chain reads in lib/validator-manage-chain.js.
//
// - One view at a time: the menu (secondary buttons; one primary only when the
//   node is offline: Check my node), or a form (primary Review), or the
//   review (primary Sign and submit; Stop validating signs from a secondary),
//   Stop or Accept new nominations has no form: the press reads the chain again
//   and goes straight to its one confirm step (spec 2026-11-28),
//   or the result (no primary). Cancel and Back return focus to the button that opened it.
//   The forms sit inline under the status rather than in an overlay; a wallet
//   change remounts the page (script.js), which closes them.
// - Signing goes through script.js submitSignedTx (d.submit), unchanged: the
//   fee preflight, the wallet-session revision taken when the review is shown,
//   buildTx that reads the limits, the stash state, the pauses, the keys and
//   the fee again, success from the events (expectEvents) and a verify for a
//   quiet subscription. After inclusion the panel reads the chain once more
//   and says "confirmed" only when the chain shows the change.
// - Who signs: the stash for bond more and keys, the ledger controller (the
//   stash for every new account) for the rest. A legacy controller's actions
//   are shown disabled with the account to connect.
// - Sprint 5 (lib/validator-delegate.js): a connected proxy of the stash gets
//   the actions its proxy type allows on this runtime, sent as
//   proxy.proxy(stash, type, call) and paid by the proxy; the rest are shown
//   disabled with the reason (a Staking proxy cannot rotate keys; a proxy with
//   an announcement delay is explained, never used). A multisig stash (the
//   connected wallet is one of the explorer's multisig wallets) signs through
//   the existing multisig review (submitSignedTx hands it over; the signer
//   pays); the panel lists its pending validator changes with who approved.
// - Unbond and withdraw are not built twice: a link to the existing Unstake
//   modal (/unstake), which reads the validator rule at signing.
// - Never a seed, never purge_keys. Inputs carry data-input-kind for the paste
//   and clear actions; amounts are the strict kind.
// - Colour roles (spec 2026-11-21 section 5.3, visual only): a violet tile on
//   the title, a grid of secondary buttons each led by a violet icon (Stop
//   validating neutral, never red: out of the grid, last and alone under a
//   divider as a text button, and a secondary on its confirm step, CEO
//   approval 2026-11-25, C-1), reasons, the proxy intro and timing as blue
//   lines, cautions amber, the disabled note and alerts red, pending multisig
//   changes amber with a Pending chip, the confirmed result a green panel. Words,
//   fields, actions and guards are frozen (test/wp3-freeze.test.js).
// - Bond more and Rebond add up when they are sent twice: the press first asks the memory of Send, Stake and Unstake
//   (d.openPress, lib/open-result-view.js) and hands the attempt to submitSignedTx as once. No other action asks.
// Tested in test/validator-manage-view.test.js and test/manage-no-second.test.js.

import * as M from './validator-manage.js';
import { readManageState, readManageLimits, estimateManageFee, buildCheckedManageTx, verifyManage, readManageApplied } from './validator-manage-chain.js';
import { readKeyOwners } from './validator-status-chain.js';
import { classifyKeyOwners, keyCheckSummary, layoutMismatchText } from './session-keys.js';
import { keysForSetup, parsePercent, parsePdexAmount, planckToInput } from './validator-setup.js';
import { perbillToPercent } from './validator-status.js';
import { formatPlanck } from './call-args-format.js';
import { enhanceInputActions } from './input-actions.js';
import { proxyAction, proxyTypesOf, proxyTypesProblem, proxyIntro, buildProxyCall, pendingOpText, describeValidatorCall, NOT_RECHECKED, MULTISIG_CHANGE_WARNING, MULTISIG_FEE_NOTE, PROXY_FEE_NOTE } from './validator-delegate.js';
import { buildCheckedProxyTx, readPendingValidatorOps } from './validator-delegate-chain.js';
import { multisigClosedText } from './multisig-end-text.js';
import { icon, chipHtml, panelHtml, linePanelHtml, resultWord } from './ui-parts.js';
import { unbondingSchedule } from './lock-actions.js';
import { chunkListHtml } from './countdown-text.js';
import { addTxResult, clearTxLine, createSignWait, showTxLineError } from './sign-wait.js';

const TITLES = { commission: 'Change commission', nominations: M.NOMINATIONS_TEXT['BN-01'], keys: 'Rotate session keys', bondExtra: 'Bond more', payee: 'Change where rewards go', chill: 'Stop validating', rebond: 'Rebond' };
const RESULT_TEXT = { free: 'Not registered', own: 'This stash', other: 'Another account' };
// The leading icon of each action button (spec 5.3); Stop validating is a pause, neutral.
// Stop new nominations is a block, Accept new nominations an open lock (actionIcon).
const ACTION_ICON = { commission: 'bx-purchase-tag', nominations: 'bx-block', keys: 'bx-key', bondExtra: 'bx-plus-circle', payee: 'bx-wallet', chill: 'bx-pause-circle', rebond: 'bx-revision' };
const IN_SET = new Set(['active', 'elected-next', 'active-leaving', 'disabled']);
// What these two are in the memory of transactions with no known result: the words of the dialogs of the wallet page.
const ADDS_UP = { bondExtra: 'Stake', rebond: 'Stake again' };
const big = (x) => { try { return x == null || x === '' ? 0n : BigInt(String(x)); } catch (e) { return 0n; } };
const pdex = (v) => formatPlanck(big(v)) ?? '0';
const current = new WeakMap();
const actionIcon = (kind, blocked) => (kind === 'nominations' && blocked ? 'bx-lock-open-alt' : ACTION_ICON[kind]);

function waitApi(d) {
    const limit = d.apiWaitMs == null ? 15000 : d.apiWaitMs;
    return new Promise((resolve) => {
        const start = Date.now();
        const look = () => {
            const api = typeof d.getApi === 'function' ? d.getApi() : null;
            if (api) return resolve(api);
            if (Date.now() - start >= limit) return resolve(null);
            setTimeout(look, 25);
        };
        look();
    });
}

// d: as lib/validator-setup-view.js (script.js validateSetupDeps). o: { stash, model }
// where model is the status page's model (headline state, rows, era, session).
// S12 (My stashes, design 2026-11-27 4.6): start, the form to open first, as its menu button would (only when that button is
// there and not disabled); prefill, Bond more's amount in planck for that first opening (a default the user can change).
export async function mountValidatorManage(el, d, { stash, model = {}, refresh = null, start = null, prefill = null } = {}) {
    if (!el) return;
    const token = {};
    current.set(el, token);
    const live = () => current.get(el) === token;
    const esc = d.esc;
    const isSame = typeof d.isSame === 'function' ? d.isSame : (a, b) => a === b;
    const shortAddr = typeof d.shortAddr === 'function' ? d.shortAddr : (a) => a;
    const account = d.account || {};
    if (account.status !== 'connected' || !account.address) { el.innerHTML = ''; return; }
    const me = String(account.address);
    el.innerHTML = '<section class="validate-manage" aria-labelledby="validate-manage-title"></section>';
    const box = el.firstChild;
    const head = `<h3 class="validate-manage-title" id="validate-manage-title"><span class="ui-tile is-violet is-sm" aria-hidden="true">${icon('bx-slider-alt')}</span>Manage this validator</h3>`;
    const frame = (inner) => { box.innerHTML = head + inner; enhanceInputActions(box); };
    const q = (sel) => box.querySelector(sel);
    const msgP = (id, text, extra = '') => `<p id="${id}" class="validate-msg" aria-live="polite"${extra}>${esc(text || '')}</p>`;
    // Roles (spec 5.3): guidance and timing are blue lines, cautions amber, a key's result a chip with its icon.
    const infoLine = (body, cls = 'validate-setup-note', attrs = '') => linePanelHtml(`is-info ${cls}`, 'bx-info-circle', body, attrs);
    const warnNote = (text) => panelHtml('is-warn validate-setup-note', 'bx-error', esc(text), { tag: 'p' });

    const w = { api: null, state: null, limits: null, params: null, t: {}, kind: null, trigger: null, input: {}, msg: {}, needsConfirm: false,
        keyCheck: null, fee: null, review: null, after: null, block: null, role: null, typesProblem: null, ms: null, pending: null,
        // pendingRead: the pending changes were read. pendingMsg: how a review opened from their list closed ({ hash, kind, text, others }).
        // approvals: the newest press of Review and approve on each change, approving: the newest of all. reads: which load is the newest, and how it was asked for.
        // stale: the pending list may have moved while a form was open.
        pendingRead: false, pendingMsg: null, approvals: new Map(), approving: null, reads: 0, how: {}, stale: false };

    function errorView() {
        frame(panelHtml('is-warn validate-setup-note', 'bx-error', 'The explorer cannot reach the chain right now. Your validator is not affected.', { tag: 'p' })
            + pendingMsgHtml(false)
            + '<button type="button" class="validate-secondary" data-manage-action="retry">Retry</button>');
    }

    // how: { again, focus }. again: for the menu only, no form is opened, whatever the panel was first opened on.
    // focus(): the control that gets the focus once the menu is drawn (settleFocus).
    // An older load that answers after a newer one draws nothing.
    async function load(how = {}) {
        const read = ++w.reads, wanted = () => live() && read === w.reads;
        const failed = () => { errorView(); settleFocus(how); };
        Object.assign(w, { how, stale: false, kind: null, pendingRead: false });
        frame('<p class="validate-msg">Reading the chain</p>' + pendingMsgHtml(false, false));
        const api = await waitApi(d);
        if (!wanted()) return;
        if (!api) return failed();
        w.api = api;
        try {
            const [state, limits, params] = await Promise.all([
                readManageState(api, stash), readManageLimits(api),
                Promise.resolve().then(() => d.fetchJson('/api/validator/params')).catch(() => null)
            ]);
            if (!wanted()) return;
            Object.assign(w, { state, limits, params, t: M.timeFacts(model, params) });
        } catch (e) {
            if (wanted()) failed();
            return;
        }
        const role = M.roleOf(w.state, me, { isSame });
        if (!role.role) { el.innerHTML = ''; return; }
        w.role = role;
        w.typesProblem = role.role === 'proxy' ? proxyTypesProblem(proxyTypesOf(api)) : null;
        w.ms = role.role === 'stash' && typeof d.findMultisig === 'function' ? d.findMultisig(me) : null;
        w.pending = null;
        if (w.ms) {
            let pending = null;
            try { pending = await readPendingValidatorOps(api, w.ms, { recover: d.recoverCall || undefined, saved: d.savedCall || undefined, isSame }); } catch (e) { pending = null; }
            if (!wanted()) return;
            w.pending = pending;
            w.pendingRead = !!pending;
            relabelPending();
        }
        menu(false);
        settleFocus(how);
        const first = start && !how.again ? q(`[data-manage-action="${start}"]`) : null;
        if (first && !first.disabled && first.closest('.validate-manage-actions, .validate-manage-stop')) await open(start, prefill);
    }

    // After a re-read the button that had focus is a new node. Focus goes on only when it fell to the page: never from a
    // place the person moved to, and never behind an open dialog.
    function settleFocus({ focus = null }) {
        if (!focus) return;
        const doc = box.ownerDocument, on = doc.activeElement;
        const dialogs = Array.from(doc.querySelectorAll('.modal'));
        const open = (m) => !!m.style.display && m.style.display !== 'none';
        if (dialogs.some(open) || (on && on !== doc.body && on.isConnected !== false && !dialogs.some(m => m.contains(on)))) return;
        const to = focus() || q('[data-manage-action]:not([disabled])');
        if (to && typeof to.focus === 'function') to.focus();
    }
    // The button of the menu the person is on now, as it will be after a re-read; null when they are on none.
    function sameButton() {
        const on = box.ownerDocument.activeElement;
        const at = on && box.contains(on) && on.getAttribute('data-manage-action'), hash = at && on.getAttribute('data-hash');
        if (hash) return focusApproval(hash, w.pending ? w.pending.ops.map(o => o.hash) : []);
        return at ? () => q(`[data-manage-action="${at}"]`) : null;
    }
    // The same Review and approve, else the next change's, else the previous one's, else the heading of the list.
    const approveButton = (hash) => Array.from(box.querySelectorAll('[data-manage-action="ms-approve"]')).find(b => b.getAttribute('data-hash') === hash) || null;
    const focusApproval = (hash, order) => () => {
        const i = order.indexOf(hash);
        for (const h of [hash, ...order.slice(i + 1), ...order.slice(0, Math.max(0, i)).reverse()]) { const b = approveButton(h); if (b) return b; }
        return q('#validate-manage-pending-title');
    };

    // A pending staking.validate that keeps the stash's commission and flips the flag is labelled as the nominations
    // change it is (lib/validator-delegate.js describeValidatorCall with the current prefs).
    function relabelPending() {
        if (!w.pending || !w.state) return;
        for (const op of w.pending.ops) {
            try {
                const label = describeValidatorCall(w.api.registry.createType('Call', op.callHex), { validating: w.state.validating, prefs: w.state.prefs });
                if (label) op.label = label;
            } catch (e) { /* keep the label read with the ops */ }
        }
    }

    // ── the menu ──
    const blockedNow = () => !!(w.state && w.state.prefs && w.state.prefs.blocked);
    function summaryLine() {
        const s = w.state, parts = [`Bonded: ${pdex(s.active)} PDEX.`];
        if (s.prefs) parts.push(`Commission: ${perbillToPercent(s.prefs.commission)}${s.prefs.blocked ? M.NOMINATIONS_TEXT['BN-07'] : ''}.`);
        parts.push(`Rewards: ${M.payeeLabel(s.payee, shortAddr)}.`);
        const unl = M.unlockingTotal(s);
        if (unl > 0n) parts.push(`Unbonding: ${pdex(unl)} PDEX.`);
        return parts.join(' ');
    }
    // The unbonding chunks as countdowns (spec 2026-11-29 section 5): one plain <p> after the summary, a line per chunk
    // still unbonding and the total when the dates differ. No era start is read here (lib/validator-manage-chain.js is
    // hash-frozen), so the coarse basis: whole eras from now, days only, "within about a day" in the last era. Display
    // only: the actions stay what the chain read says (Rebond, Unbond or withdraw).
    const now = () => (typeof d.now === 'function' ? d.now() : Date.now());
    function unbondingHtml() {
        const s = w.state, eraMs = (Number(w.t && w.t.eraSeconds) || 0) * 1000;
        if (!s || !Array.isArray(s.unlocking) || !s.unlocking.length || !(eraMs > 0) || s.currentEra == null) return '';
        const t = now();
        const sched = unbondingSchedule({ chunks: s.unlocking, currentEra: s.currentEra, activeEra: null, activeEraStart: null, eraMs, now: t });
        if (!sched.pending.length) return '';
        return `<p class="validate-setup-note validate-unbonding">${chunkListHtml(sched.pending, { now: t, fig: pdex, eraMs, aria: ' aria-live="off"' })}</p>`;
    }
    function menu(refocus) {
        if (!live()) return;
        w.kind = null; w.review = null; w.after = null;
        const offline = (model.rows || []).some(r => r && r.id === 'online' && r.word === 'Offline');
        // The menu follows the chain as read now, not the status fetched at mount.
        const mstate = M.liveMenuState(model.state, w.state.validating);
        const m = M.manageMenu(mstate, { unlocking: M.unlockingTotal(w.state) > 0n, offline, blocked: blockedNow() });
        if (!m.actions.length) {
            if (mstate === 'disabled') return frame(panelHtml('is-error validate-setup-note', 'bx-error-circle', 'This validator is disabled for the rest of this era after an offence. The Offences row above says what was reported. Changes can wait until the era ends.', { tag: 'p' }));
            el.innerHTML = '';
            return;
        }
        const reasons = [];
        const idFor = (text) => { let i = reasons.indexOf(text); if (i < 0) { reasons.push(text); i = reasons.length - 1; } return `validate-manage-why-${i}`; };
        const attrs = (a) => {
            const why = M.signerProblem(a.kind, w.state, me, { isSame, typesProblem: w.typesProblem });
            return `data-manage-action="${a.kind}"${why ? ` disabled aria-describedby="${idFor(why)}"` : ''}`;
        };
        // The routine actions are the grid; Stop validating leaves it and comes last, alone, under a divider (C-1).
        const buttons = m.actions.filter(a => a.kind !== 'chill')
            .map(a => `<li><button type="button" class="validate-secondary" ${attrs(a)}>${icon(actionIcon(a.kind, blockedNow()) || 'bx-cog')}${esc(a.label)}</button></li>`).join('');
        const stop = m.actions.filter(a => a.kind === 'chill')
            .map(a => `<p class="validate-manage-stop"><button type="button" class="validate-text-btn" ${attrs(a)}>${icon(ACTION_ICON[a.kind])}${esc(a.label)}</button></p>`).join('');
        const proxyTypes = w.role.role === 'proxy' ? [...new Set(w.state.proxies.filter(p => isSame(p.delegate, me)).map(p => p.type))].join(' and ') : '';
        frame((m.primary ? `<p class="validate-cta"><a href="${esc(m.primary.href)}" class="validate-primary" data-spa-link="true">${esc(m.primary.label)}</a></p>` : '')
            + (proxyTypes ? infoLine(esc(proxyIntro(proxyTypes))) : '')
            + `<p class="validate-setup-note">${esc(summaryLine())}</p>`
            + unbondingHtml()
            + `<ul class="validate-manage-actions">${buttons}</ul>`
            + stop
            + reasons.map((r, i) => infoLine(esc(r), 'validate-msg', ` id="validate-manage-why-${i}"`)).join('')
            + `<p class="validate-manage-links">${m.links.map(l => `<a href="${esc(l.href)}" class="item-link" data-spa-link="true">${esc(l.label)}</a>`).join(' ')}`
            + ' <a href="/wallet?tab=security" class="item-link" data-spa-link="true">Identity and proxies</a>'
            + (w.role.role === 'stash' && !w.ms ? ' <a href="/wallet?tab=security&amp;proxy=Staking" class="item-link" data-spa-link="true">Add a staking proxy</a>' : '') + '</p>'
            + pendingHtml());
        paintKept();
        if (refocus && w.trigger) { const b = q(`[data-manage-action="${w.trigger}"]`); if (b && typeof b.focus === 'function') b.focus(); }
        if (typeof d.touch === 'function') d.touch();
    }

    // How a review opened from the list closed (design 2026-12-28, section 2). T: the review's own words, amber. F: the
    // call ran and failed, red. P: closed with nothing recorded, neutral. listed: the words for a change that may still
    // be pending; "no longer pending" is only said after a read that shows it.
    function pendingMsgHtml(gone, announce = true) {
        const m = w.pendingMsg;
        if (!m) return '';
        const attrs = (role) => ` id="validate-manage-pending-msg"${announce ? ` role="${role}"` : ''}`;
        if (m.kind === 'T') return linePanelHtml('is-warn validate-setup-note', 'bx-error', esc((gone ? 'The change you reviewed is no longer pending. ' : '') + m.text), attrs('status'));
        const failed = m.kind === 'F';
        const body = esc(multisigClosedText({ ranFailed: failed }, !gone ? 'Review it again when you are ready.' : failed ? 'The change is no longer pending. Start it again if you still want it.' : 'The change is no longer pending.'));
        return failed ? linePanelHtml('is-error validate-setup-note', 'bx-error-circle', body, attrs('alert')) : infoLine(body, 'validate-setup-note', attrs('status'));
    }

    // A multisig stash's open validator changes (Multisig.Multisigs), with who approved.
    function pendingHtml() {
        const p = w.pending, m = w.pendingMsg;
        const listed = !!(m && p && p.ops.some(op => op.hash === m.hash));
        // A change whose call can no longer be read is one of the others: then nothing is said about it.
        const apart = m && !listed ? pendingMsgHtml(w.pendingRead && !(p.others > m.others)) : '';
        if (!w.ms || !p || (!p.ops.length && !p.others)) return apart;
        const rows = p.ops.map(op => `<li><span class="validate-review-text">${esc(op.label)}</span> ${chipHtml('is-wait', 'bx-time-five', 'Pending', esc)}`
            + `<p class="validate-msg">${esc(pendingOpText(op, shortAddr) + ` Started at block #${Number(op.since).toLocaleString('en-US')}.`)}</p>`
            + (op.rechecked ? '' : linePanelHtml('is-warn validate-setup-note', 'bx-error', esc(NOT_RECHECKED)))
            + (listed && op.hash === m.hash ? pendingMsgHtml(false) : '')
            + `<button type="button" class="validate-secondary" data-manage-action="ms-approve" data-hash="${esc(op.hash)}">Review and approve</button></li>`).join('');
        return `<section class="validate-manage-pending" aria-labelledby="validate-manage-pending-title"><h4 class="validate-headline" id="validate-manage-pending-title" tabindex="-1"><span class="ui-tile is-amber is-sm" aria-hidden="true">${icon('bx-time-five')}</span>Pending validator changes</h4>`
            + apart
            + (p.ops.length ? `${warnNote(MULTISIG_CHANGE_WARNING)}<ul class="validate-manage-actions validate-manage-ops">${rows}</ul>` : '')
            + (p.others ? `<p class="validate-setup-note">${p.others} other pending ${p.others === 1 ? 'transaction' : 'transactions'} for this multisig. <a href="/wallet?tab=multisig" class="item-link" data-spa-link="true">Open the wallet page</a> to review ${p.others === 1 ? 'it' : 'them'}.</p>` : '')
            + '</section>';
    }

    // ── a panel: one form, review or result ──
    function panel(title, inner) {
        frame(`<section class="validate-manage-panel" aria-labelledby="validate-manage-panel-title">`
            + `<h4 class="validate-headline" id="validate-manage-panel-title" tabindex="-1">${esc(title)}</h4>${inner}</section>`);
        paintKept();
    }
    // What an earlier signing attempt still has to say, on a line of its own above the form's own message (design
    // 2026-12-28, section 3): w.msg.kept = { warnings, approved, went }. warnings: { by, text }, the review's own text (not
    // confirmed, ran in part) and the attempt that gave it; the newest one shows, and it goes when that attempt succeeds.
    // approved, went: an approval that was recorded, or a change that went through, after a newer attempt or another form
    // took over. It stays until the next Sign, Back, or another form.
    const EARLIER_APPROVAL = 'An earlier approval was recorded. Check pending validator changes before you sign again.';
    const EARLIER_CHANGE = 'An earlier change went through. Check your validator before you sign again.';
    function paintKept() {
        const k = w.msg.kept, old = q('#validate-manage-kept');
        if (old) old.remove();
        const at = k && (q('#validate-manage-sign-msg') || q('#validate-manage-msg') || q('.validate-manage-panel .validate-setup-actions') ||
            (!w.kind && k.warnings?.length && q('.validate-manage-actions')));
        if (!at) return;
        const last = (k.warnings || []).at(-1), warning = last ? last.text : '';
        const text = [warning, w.kind && k.approved ? EARLIER_APPROVAL : '', w.kind && k.went ? EARLIER_CHANGE : ''].filter(Boolean).join(' ');
        if (text) at.insertAdjacentHTML('beforebegin', linePanelHtml(`${warning ? 'is-warn' : 'is-info'} validate-setup-note`, warning ? 'bx-error' : 'bx-info-circle', esc(text), ' id="validate-manage-kept" role="status"'));
    }
    const keep = (part) => { w.msg.kept = { ...w.msg.kept, ...part }; paintKept(); };
    const warningsBut = (attempt) => ((w.msg.kept && w.msg.kept.warnings) || []).filter(x => x.by !== attempt);
    // A new message of the form; the kept line stays.
    const setMsg = (m = {}) => { w.msg = { ...m, kept: w.msg.kept }; };
    // end: the model of the status card, or true for a note (lib/sign-wait.js). Kept with the text for the next paint.
    const paintSignMsg = () => { const p = q('#validate-manage-sign-msg'); if (w.msg.sign) showTxLineError(p, w.msg.sign, w.msg.signEnd, 'error'); else clearTxLine(p); addTxResult(p, ...(w.msg.signLinks || [])); };
    const setSignMsg = (text, end, links = []) => { w.msg.sign = text; w.msg.signEnd = end; w.msg.signLinks = links; paintSignMsg(); };
    const focusPanel = () => { const h = q('#validate-manage-panel-title'); if (h && typeof h.focus === 'function') h.focus(); };
    const cancel = '<button type="button" class="validate-text-btn" data-manage-action="cancel">Cancel</button>';
    const reviewBtn = (label = 'Review') => `<button type="button" class="validate-primary" data-manage-action="review">${esc(label)}</button>`;
    const invalid = () => (w.msg.field ? ' aria-invalid="true"' : '');

    function commissionForm() {
        const s = w.state, p = s.prefs || { commission: 0, blocked: false };
        const min = w.limits.minCommission == null ? 'Minimum: unknown.' : `Minimum: ${perbillToPercent(w.limits.minCommission)}.`;
        const median = w.params && w.params.medianCommission != null ? ` Median of active validators: ${perbillToPercent(w.params.medianCommission)}.` : '';
        return `<p class="validate-setup-note">Current commission: ${esc(perbillToPercent(p.commission))}.${p.blocked ? ' ' + esc(M.NOMINATIONS_TEXT['BN-08']) : ''}</p>`
            + '<label for="validate-manage-commission" class="validate-label">New commission (%)</label>'
            + `<input id="validate-manage-commission" type="text" inputmode="decimal" class="mono" data-input-kind="amount" data-amount-strict autocomplete="off" aria-describedby="validate-manage-msg validate-manage-limits validate-manage-warn" value="${esc(w.input.text || '')}"${invalid()}>`
            + `<p id="validate-manage-limits" class="validate-msg">${esc(min + median)}</p>`
            + `<p class="validate-setup-note">${esc(M.NOMINATIONS_TEXT['BN-50'])}</p>`
            + (w.needsConfirm ? `<p class="validate-ack"><input type="checkbox" id="validate-manage-confirm100"${w.input.confirm100 ? ' checked' : ''}> <label for="validate-manage-confirm100">${esc(M.CONFIRM_100)}</label></p>` : '')
            + msgP('validate-manage-msg', w.msg.text)
            + (w.msg.bondLink ? '<p><button type="button" class="validate-text-btn" data-manage-action="goto-bond">Bond more</button></p>' : '')
            + `<p id="validate-manage-warn" class="validate-msg">${esc(w.msg.warn || '')}</p>`
            + `<div class="validate-setup-actions">${cancel}${reviewBtn()}</div>`;
    }

    function keysTable(r) {
        const rows = r.rows.map((k, i) => `<tr><td>${i + 1}</td><th scope="row">${esc(k.name)}</th><td class="mono">${esc(k.preview)}</td>`
            + `<td>${resultWord(k.result, esc(RESULT_TEXT[k.result] || k.result))}`
            + (k.result === 'other' ? ` <span class="mono">${esc(k.owner)}</span>` : '') + '</td></tr>').join('');
        return `<div class="validate-alert" role="alert">${icon('bx-error-circle')}${esc(r.summary)}</div>`
            + '<div class="balance-locks-table-wrap"><table class="data-table validate-keys-table"><caption class="validate-caption">Each key and who it is registered to</caption><thead><tr>'
            + '<th scope="col" class="table-th">#</th><th scope="col" class="table-th">Key</th><th scope="col" class="table-th">First and last 8</th><th scope="col" class="table-th">Result</th>'
            + `</tr></thead><tbody>${rows}</tbody></table></div>`;
    }
    function keysForm() {
        const lay = w.limits.layout;
        if (!lay || !lay.ok) {
            return panelHtml('is-warn validate-mismatch', 'bx-error', `${esc(layoutMismatchText(w.limits.specVersion))} Key registration is switched off here; existing keys are not affected.`, { tag: 'p', attrs: ' role="status"' })
                + `<div class="validate-setup-actions">${cancel}</div>`;
        }
        return '<p class="validate-setup-note">On the server of the node that will validate, run author_rotateKeys against 127.0.0.1 and paste the line it prints. Never run it through a public RPC. '
            + '<a href="/validate/node" class="item-link" data-spa-link="true">The node guide</a> has the command.</p>'
            + `<label for="validate-manage-keys" class="validate-label">New session keys (0x, ${esc(lay.hexLength)} characters)</label>`
            + `<textarea id="validate-manage-keys" class="validate-keys-input mono" rows="5" data-input-kind="hex" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="validate-manage-msg"${invalid()}>${esc(w.input.text || '')}</textarea>`
            + msgP('validate-manage-msg', w.msg.text)
            + (w.keyCheck ? keysTable(w.keyCheck) : '')
            + `<div class="validate-setup-actions">${cancel}${reviewBtn('Check and review')}</div>`;
    }
    function amountForm(intro, label) {
        return `<p class="validate-setup-note">${esc(intro)}</p>`
            + `<label for="validate-manage-amount" class="validate-label">${esc(label)}</label>`
            + `<div class="validate-lookup-row"><input id="validate-manage-amount" type="text" inputmode="decimal" class="mono" data-input-kind="amount" data-amount-strict autocomplete="off" aria-describedby="validate-manage-msg" value="${esc(w.input.text || '')}"${invalid()}>`
            + '<button type="button" class="validate-text-btn" data-manage-action="max">Max</button></div>'
            + msgP('validate-manage-msg', w.msg.text)
            + `<div class="validate-setup-actions">${cancel}${reviewBtn()}</div>`;
    }
    function payeeForm() {
        const p = w.input.payee;
        const radio = (v, label) => `<label class="validate-setup-choice"><input type="radio" name="validate-manage-payee" value="${v}"${p.kind === v ? ' checked' : ''}> ${esc(label)}</label>`;
        return `<p class="validate-setup-note">Rewards now: ${esc(M.payeeLabel(w.state.payee, shortAddr))}.</p>`
            + '<fieldset class="validate-setup-payee"><legend class="validate-label">Where rewards go</legend>'
            + radio('staked', 'Add rewards to my bond') + radio('stash', 'Pay rewards to this stash, unbonded') + radio('account', 'Pay rewards to another account')
            + '<label for="validate-manage-payee-account" class="validate-label">Rewards account</label>'
            + `<input id="validate-manage-payee-account" type="text" class="mono" data-input-kind="address" autocomplete="off" spellcheck="false" aria-describedby="validate-manage-msg" value="${esc(p.account || '')}"${p.kind === 'account' ? '' : ' hidden'}>`
            + '</fieldset>'
            + msgP('validate-manage-msg', w.msg.text)
            + `<div class="validate-setup-actions">${cancel}${reviewBtn()}</div>`;
    }
    function form() {
        const s = w.state;
        if (w.kind === 'commission') return commissionForm();
        if (w.kind === 'keys') return keysForm();
        if (w.kind === 'payee') return payeeForm();
        if (w.kind === 'bondExtra') {
            return amountForm(`Bonded: ${pdex(s.active)} PDEX. The most you can add now is ${pdex(M.maxBondMore(s, w.fee))} PDEX, keeping the network fee and 1 PDEX free for later fees.`, 'Amount to add (PDEX)');
        }
        return amountForm(`Unbonding: ${pdex(M.unlockingTotal(s))} PDEX. Bonded: ${pdex(s.active)} PDEX. Rebonding takes the most recent unbonding amounts first.`, 'Amount to rebond (PDEX)');
    }
    function paintForm(moved) {
        if (!live()) return;
        panel(TITLES[w.kind], form());
        if (moved) focusPanel();
    }

    // Commission and the nominations flag sign staking.validate with both fields: the press reads the state and the
    // limits again (the copy read at mount can be minutes old), so what is signed is the chain's commission and flag.
    async function freshRead(wanted = () => true) {
        try {
            const [state, limits] = await Promise.all([readManageState(w.api, stash), readManageLimits(w.api)]);
            if (!state || !wanted()) return false;
            w.state = state; w.limits = limits;
            return true;
        } catch (e) { return false; }
    }
    const statusPanel = (title, text, buttons = '') => panel(title, `<p class="validate-msg" role="status">${esc(text)}</p><div class="validate-setup-actions">${cancel}${buttons}</div>`);

    async function open(kind, amount = null) {
        const offered = !blockedNow();   // the flag the nominations button offered to set, as it was drawn
        const title = kind === 'nominations' ? M.nominationsLabel(!offered) : TITLES[kind];
        Object.assign(w, { kind, trigger: kind, msg: {}, pendingMsg: null, needsConfirm: false, keyCheck: null, review: null, after: null, block: null });
        if (kind === 'commission' || kind === 'nominations') {
            const ok = await freshRead();
            if (!live() || w.kind !== kind) return;
            if (!ok) return statusPanel(title, M.NOMINATIONS_TEXT['BN-45']);
        }
        const s = w.state;
        w.input = { text: kind === 'bondExtra' && amount != null ? planckToInput(amount) : '', confirm100: false, payee: { kind: (s.payee && ['staked', 'stash', 'account'].includes(s.payee.kind)) ? s.payee.kind : 'staked', account: (s.payee && s.payee.account) || '' } };
        if (kind === 'nominations') {
            const p = M.nominationsPressProblem(s, w.limits, offered);
            if (!p) return toReview(M.nominationsStep(s));
            if (p.id === 'BN-40' || p.id === 'BN-41') return panel(title, `<p class="validate-msg" role="status">${esc(p.text)}</p><div class="validate-setup-actions"><button type="button" class="validate-secondary" data-manage-action="done">Back to manage</button></div>`);
            if (p.id === 'BN-43') return statusPanel(title, p.text, '<button type="button" class="validate-text-btn" data-manage-action="goto-bond">Bond more</button>');
            if (p.id === 'BN-42') return statusPanel(title, p.text, '<button type="button" class="validate-text-btn" data-manage-action="goto-commission">Change commission</button>');
            return statusPanel(title, p.text);
        }
        const idle = M.notValidatingProblem(kind, s.validating);
        if (idle) return panel(TITLES[kind], `<p class="validate-msg" role="status">${esc(idle)}</p><div class="validate-setup-actions">${cancel}</div>`);
        if (kind === 'chill') return toReview({ kind: 'chill' });
        if (kind === 'bondExtra') {
            w.fee = await estimateManageFee(w.api, s.stash, { kind: 'bondExtra', value: big(s.balance && s.balance.free) || 1n });
            if (!live()) return;
        }
        paintForm(true);
    }

    // ── form to step ──
    const fail = (text, extra = {}) => { setMsg({ text, field: true, ...extra }); paintForm(false); return null; };
    async function stepFromForm() {
        const s = w.state, k = w.kind, text = String(w.input.text || '').trim();
        if (k === 'commission') {
            const idle = M.notValidatingProblem(k, s.validating) || M.commissionBondProblem({ active: s.active, minValidatorBond: w.limits.minValidatorBond });
            if (idle) return fail(idle, { bondLink: !M.notValidatingProblem(k, s.validating) });
            const prefs = s.prefs || { commission: 0, blocked: false };
            const p = text ? parsePercent(text) : { ok: true, perbill: Number(prefs.commission) };
            if (!p.ok) return fail(p.message);
            const c = M.commissionChange(p.perbill, { current: prefs.commission, minCommission: w.limits.minCommission,
                median: w.params ? w.params.medianCommission : null, confirmed: w.input.confirm100 });
            if (!c.ok) { w.needsConfirm = w.needsConfirm || c.needsConfirm; return fail(c.message); }
            // The flag as the chain has it (read again when the form opened): a commission change never moves it.
            return { step: { kind: k, commission: p.perbill, blocked: !!prefs.blocked }, warning: c.warning };
        }
        if (k === 'keys') {
            const lay = w.limits.layout;
            const parsed = keysForSetup(w.input.text, { layout: lay && lay.ok ? lay.layout : null, specVersion: w.limits.specVersion });
            if (!parsed.ok) return fail(parsed.message);
            setMsg({ text: 'Checking the chain...' }); w.keyCheck = null; paintForm(false);
            let owners;
            try { owners = await readKeyOwners(w.api, parsed.keys, s.stash); } catch (e) { return fail('The explorer could not check these keys against the chain. Try again.'); }
            if (!live()) return null;
            const c = classifyKeyOwners(parsed.keys, { ...owners, stash: s.stash, isSame });
            const problem = M.rotateKeysProblem(c);
            if (problem && c.conflict) { w.keyCheck = { ...c, summary: keyCheckSummary(c, parsed.keys) }; setMsg({ field: true }); paintForm(false); return null; }
            if (problem) return fail(problem);
            return { step: { kind: k, keysHex: parsed.keysHex, names: parsed.keys.map(x => x.name), count: parsed.keys.length }, keys: parsed.keys };
        }
        if (k === 'payee') {
            const next = { kind: w.input.payee.kind, account: String(w.input.payee.account || '').trim() };
            const c = M.payeeChange(next, s.payee, { isAddress: d.isAddress, isSame, stash: s.stash });
            if (!c.ok) return fail(c.message);
            return { step: { kind: k, payee: next.kind === 'account' ? next : { kind: next.kind } } };
        }
        const a = parsePdexAmount(text);
        if (!a.ok) return fail(a.message);
        if (k === 'bondExtra') {
            const c = M.bondMoreCheck(a.planck, { max: M.maxBondMore(s, w.fee) });
            return c.ok ? { step: { kind: k, value: a.planck } } : fail(c.message);
        }
        const c = M.rebondCheck(a.planck, { state: s });
        return c.ok ? { step: { kind: k, value: a.planck } } : fail(c.message);
    }

    async function toReview(x) {
        const r0 = x && x.step ? x : { step: x };
        const step = r0.step, s = w.state;
        let signer = M.signerFor(step.kind, s), fee = null, proxy = null;
        if (w.role.role === 'proxy') {
            const pa = proxyAction(step.kind, { state: s, me, isSame, typesProblem: w.typesProblem });
            if (!pa.ok) return fail(pa.reason);
            proxy = { real: pa.real, type: pa.type, delegate: me };
            signer = me;
            try { const info = await buildProxyCall(w.api, pa.real, pa.type, M.buildManageCall(w.api, step)).paymentInfo(me); fee = info && info.partialFee != null ? BigInt(info.partialFee.toString()) : null; } catch (e) { fee = null; }
        } else if (!w.ms) fee = await estimateManageFee(w.api, signer, step);
        if (!live()) return;
        // The real call's fee can be above the one Max used.
        if (step.kind === 'bondExtra' && fee != null && step.value > M.maxBondMore(s, fee)) { w.fee = fee; return fail(M.bondMoreCheck(step.value, { max: M.maxBondMore(s, fee) }).message); }
        let call = null;
        try { call = M.buildManageCall(w.api, step); if (proxy) call = buildProxyCall(w.api, proxy.real, proxy.type, call); } catch (e) { call = null; }
        // The wallet session this review was shown for: a change after this
        // point makes submitSignedTx refuse (issue #70 rule).
        w.review = { kind: step.kind, stash: s.stash, signer, step, state: s, limits: w.limits, fee, call, keys: r0.keys || null, warning: r0.warning || '', proxy, ms: w.ms,
            inSet: IN_SET.has(model.state), revision: typeof d.revision === 'function' ? d.revision() : null };
        setMsg();
        w.attempt = null;
        paintReview(true);
    }

    function reviewNotes(r) {
        const k = r.kind, t = w.t;
        const P = (text) => `<p class="validate-setup-note">${esc(text)}</p>`;
        const T = (text) => infoLine(esc(text));   // timing (spec 5.3): a blue line
        if (k === 'commission') {
            return (r.warning ? linePanelHtml('is-warn validate-setup-note', 'bx-error', esc(r.warning)) : '') + T(M.commissionTimingText(t)) + P(M.COMMISSION_NOTE);
        }
        if (k === 'nominations') {
            const keep = M.nominationsText('BN-12', { x: perbillToPercent(r.step.commission) });
            return r.step.blocked
                ? T(M.NOMINATIONS_TEXT['BN-10']) + T(M.NOMINATIONS_TEXT['BN-11']) + T(keep) + linePanelHtml('is-warn validate-setup-note', 'bx-error', esc(M.NOMINATIONS_TEXT['BN-14']))
                : T(M.NOMINATIONS_TEXT['BN-20']) + T(M.NOMINATIONS_TEXT['BN-21']) + T(keep);
        }
        if (k === 'keys') return T(M.keysTimingText(t)) + panelHtml('is-warn validate-setup-note', 'bx-error', `<strong class="validate-manage-rule">${esc(M.ROTATE_RULE)}</strong>`, { tag: 'p' }) + P(M.PURGE_NOTE);
        if (k === 'bondExtra') return T('The added bond counts toward the election for the next era.') + T(M.unbondingText(w.limits, t));
        if (k === 'payee') return T(M.PAYEE_TIMING);
        if (k === 'chill') return panelHtml('is-warn', 'bx-error', '<ul class="validate-manage-facts">' + M.chillText(t, { inSet: r.inSet }).map(x => `<li>${esc(x)}</li>`).join('') + '</ul>');
        return T('Rebonded PDEX stops unbonding and is bonded again at once.');
    }
    function paintReview(moved) {
        if (!live()) return;
        const r = w.review;
        if (w.after) return paintResult();
        const it = M.reviewItem(r.step, { shortAddr, prefs: r.state.prefs });
        let args = '';
        try { args = r.call && typeof d.renderCall === 'function' ? d.renderCall(r.call) : ''; } catch (e) { args = ''; }
        let fee = r.fee == null ? 'The network fee could not be estimated; your wallet shows it.' : `Estimated network fee: ${pdex(r.fee)} PDEX.`;
        if (r.proxy) fee += ' ' + PROXY_FEE_NOTE;
        if (r.ms) fee = MULTISIG_FEE_NOTE;
        const who = r.proxy ? `Signed by your proxy account <span class="mono">${esc(r.signer)}</span> for the stash <span class="mono">${esc(r.stash)}</span>.`
            : r.ms ? `Signed by the multisig ${esc(r.ms.name)} <span class="mono">${esc(r.stash)}</span>: it needs ${r.ms.threshold} of ${r.ms.signers.length} approvals from its signers, in the multisig review that opens next.`
            : `Signed by ${isSame(r.signer, r.stash) ? 'the stash' : 'the controller'} <span class="mono">${esc(r.signer)}</span>.`;
        const chill = r.kind === 'chill', flip = r.kind === 'nominations';
        // One confirm step for Stop validating and the nominations flag: Cancel back to the menu, no form to go back to.
        const confirmOnly = chill || flip;
        panel(chill ? 'Stop validating' : flip ? it.text : 'Review',
            `<p class="validate-setup-note">${who}</p>`
            + `<ol class="validate-review" role="list"><li><span class="validate-review-text">${esc(it.text)}</span> <code class="mono">${esc(r.proxy ? 'proxy.proxy > ' + it.call : it.call)}</code>`
            + (args ? `<div class="validate-review-args">${args}</div>` : '') + '</li></ol>'
            + reviewNotes(r)
            + `<p class="validate-setup-note">${esc(fee)}</p>`
            + (r.ms ? linePanelHtml('is-warn validate-setup-note', 'bx-error', esc(MULTISIG_CHANGE_WARNING)) : '')
            + msgP('validate-manage-sign-msg', w.msg.sign)
            + `<div class="validate-setup-actions"><button type="button" class="validate-text-btn" data-manage-action="${confirmOnly ? 'cancel' : 'back'}">${confirmOnly ? 'Cancel' : 'Back'}</button>`
            + (chill ? `<button type="button" class="validate-secondary" data-manage-action="sign">${icon(ACTION_ICON.chill)}Stop validating</button>`
                : '<button type="button" class="validate-primary" data-manage-action="sign">Sign and submit</button>')
            + (chill ? ' <a href="/unstake" class="item-link" data-spa-link="true">Unbond instead</a>' : '') + '</div>');
        paintSignMsg();
        if (moved) focusPanel();
    }

    function paintResult() {
        const a = w.after, r = w.review;
        if (a.approval) {
            panel('Approval recorded', `<p role="status">Your approval is recorded. This change needs ${r.ms.threshold} of ${r.ms.signers.length} approvals: the other signers approve it from their own wallets, and the last approval runs it.</p>`
                + warnNote(MULTISIG_CHANGE_WARNING)
                + '<div class="validate-setup-actions"><button type="button" class="validate-secondary" data-manage-action="done">Back to manage</button></div>');
            return focusPanel();
        }
        if (a.applied) {
            const done = `Submitted and confirmed${w.block ? ` in block #${w.block}` : ''}.`;
            panel('Done', panelHtml('is-ok', 'bx-check-circle', `<p role="status">${esc(done + ' ' + M.appliedText(r, a.after || {}, { t: w.t, shortAddr }))}</p>`, { title: 'Change confirmed', esc })
                + '<div class="validate-setup-actions"><button type="button" class="validate-secondary" data-manage-action="done">Back to manage</button></div>');
        } else {
            panel('Waiting for the chain', linePanelHtml('is-warn', 'bx-time-five', 'The transaction went through, but the chain does not show the change for this stash yet. It can take a block.', ' role="status"')
                + '<div class="validate-setup-actions"><button type="button" class="validate-secondary" data-manage-action="recheck">Check again</button>'
                + '<button type="button" class="validate-text-btn" data-manage-action="done">Back to manage</button></div>');
        }
        focusPanel();
    }

    // Does the chain show the change of review r? The answer is painted only while mine(): the person may have moved on
    // during the read. Resolves to whether it was.
    async function showResult(r, mine) {
        let after;
        try { after = await readManageApplied(w.api, r); } catch (e) { after = { applied: false }; }
        if (!live() || !mine()) return false;
        w.after = after;
        paintResult();
        return true;
    }
    function recheck() {
        const r = w.review;
        return showResult(r, () => w.kind && w.review === r);
    }

    // Bond more and Rebond: may review r be signed now? The attempt for submitSignedTx, or null: then the line has said why.
    // Back, another action, a new review, a result that came and a panel that is gone stop it.
    async function askFirst(r, button) {
        const reads = w.reads, doc = box.ownerDocument;
        const wanted = () => live() && box.isConnected && reads === w.reads && !!w.kind && w.review === r && !w.after;
        const hold = createSignWait({ button, idleText: 'Sign and submit', wanted });
        let moved = false, once = null;
        const say = (text, links = []) => {
            const tabs = links.map(l => ({ href: l.href, label: l.text, tab: true }));
            if (!moved) return setSignMsg(text, true, tabs);
            // The amounts were read again: the form shows them, with what was typed.
            w.review = null;
            setMsg();
            paintForm(true);
            const p = q('#validate-manage-msg');
            showTxLineError(p, text, true);
            addTxResult(p, ...tabs);
        };
        try {
            once = await d.openPress({ group: 'ledger', address: r.signer, what: { action: ADDS_UP[r.kind], amount: planckToInput(r.step.value) }, hold, say,
                refresh: async () => (moved = await freshRead(wanted)) });
        } catch (e) { hold.threw(e, (text) => { if (wanted()) setSignMsg(text, true); }); }
        hold.end();
        if (once === null && wanted()) {
            if (doc.activeElement === doc.body || !doc.activeElement) button.focus({ preventScroll: true });
            if (button.scrollIntoView) button.scrollIntoView({ block: 'nearest' });   // the note above may have pushed it out of the window
        }
        return once;
    }

    async function sign(button) {
        const r = w.review;
        if (!r) return;
        w.msg.kept = null;
        paintKept();
        setSignMsg('');
        const once = ADDS_UP[r.kind] && typeof d.openPress === 'function' ? await askFirst(r, button) : undefined;
        if (once === null) return;
        const amount = r.kind === 'bondExtra' || r.kind === 'rebond' ? { bondRequested: String(r.step.value) } : {};
        // A multisig stash: submitSignedTx hands the inner call to the multisig
        // review, which reports how it ended here. The review's own text always
        // shows, on the kept line; an end without one shows only for the latest
        // attempt, in the form's message, also under a kept line: they are two facts.
        const attempt = {};
        w.attempt = attempt;
        // This is still the newest attempt, and its own review (or the result of it) is on screen.
        const own = () => !!w.kind && w.attempt === attempt && w.review === r;
        // What this attempt was not sure of is known now.
        const known = () => { const k = w.msg.kept; if (k && (k.warnings || []).some(x => x.by === attempt)) keep({ warnings: warningsBut(attempt) }); };
        // An earlier attempt came through: the form on screen now is not done, so it stays, and the chain is read again at
        // the menu. On the menu that is at once, without a line.
        const cameThrough = (part) => {
            if (!w.kind) return load({ again: true, focus: sameButton() });
            w.stale = true;
            return keep(part);
        };
        const msEnd = r.ms ? { onMultisigEnd: (outcome, end) => {
            if (!live()) return;
            if (outcome === 'approved') {
                known();
                if (!own()) return cameThrough({ approved: true });
                w.after = { approval: true };
                return paintResult();
            }
            if (outcome !== 'closed') return;
            if (end && end.text) keep({ warnings: [...warningsBut(attempt), { by: attempt, text: end.text }] });
            else if (w.attempt === attempt) setSignMsg(multisigClosedText(end, 'Start again when you are ready.'), !(end && end.ranFailed));
        } } : {};
        d.submit({
            ...msEnd,
            ...(once ? { once } : {}),
            buildTx: (api) => (r.proxy ? buildCheckedProxyTx(api, r) : buildCheckedManageTx(api, r)),
            label: r.kind === 'nominations' ? M.reviewItem(r.step).text : TITLES[r.kind],
            action: { key: M.MANAGE_ACTION, params: { kind: r.kind, expectEvents: M.expectedManageEvents(r.step), summary: M.manageSummary(r.step), stash: r.stash, ...amount } },
            button, idleText: r.kind === 'chill' ? undefined : 'Sign and submit',
            expectedWallet: r.signer, expectedRevision: r.revision,
            verify: (api) => verifyManage(api, r),
            onStage: (stage, m) => { const b = /#([\d,]+)/.exec(String((m && m.stageText) || '')); if (b) w.block = b[1]; },
            onError: (text, m) => { if (live()) setSignMsg(text, m); },
            onSuccess: async () => {
                if (!live()) return;
                known();
                if (own() && await showResult(r, own)) return;
                if (live()) cameThrough({ went: true });
            }
        });
    }

    // ── Review and approve, from the pending list ──
    function approve(hash) {
        const op = w.pending && w.pending.ops.find(o => o.hash === hash);
        if (!op || !w.ms || typeof d.multisigReview !== 'function') return;
        const press = {}, order = w.pending.ops.map(o => o.hash), others = w.pending.others;
        w.approvals.set(hash, press);
        w.approving = press;
        w.pendingMsg = null;
        const line = q('#validate-manage-pending-msg');
        if (line) line.remove();
        // An approval, or a call that ran: the list as it is now. What stays is a warning about another change, given since.
        const done = () => {
            if (!live()) return;
            const m = w.pendingMsg;
            if (!(m && m.kind === 'T' && m.hash !== hash)) w.pendingMsg = null;
            // A form opened since is left alone, as in closed().
            if (w.kind) { w.stale = true; return; }
            load({ again: !!w.pendingMsg });
        };
        const closed = (end) => {
            if (!live()) return;
            const text = (end && end.text) || '', m = w.pendingMsg;
            // Without words of its own an end never replaces a warning or what a newer approval said, and never speaks for
            // a newer press on the same change.
            const quiet = !text && (w.approvals.get(hash) !== press || (m && (m.kind === 'T' || w.approving !== press)));
            if (!quiet) w.pendingMsg = { hash, others, text, kind: text ? 'T' : end && end.ranFailed ? 'F' : 'P' };
            // A form opened since is left alone: the list is read when the person comes back to the menu.
            if (w.kind) { w.stale = true; return; }
            load({ again: true, focus: sameButton() || focusApproval(hash, order) });
        };
        d.multisigReview({ multisig: w.ms, mode: 'approve', callHash: op.hash, callHex: op.callHex, inner: { key: M.MANAGE_ACTION, params: { stash } },
            onSuccess: done, onEnd: (outcome, end) => { if (outcome === 'approved') done(); else if (outcome === 'closed') closed(end); } });
    }

    // ── wiring (one listener per mount, on this mount's own box) ──
    box.addEventListener('click', async (e) => {
        const t = e.target && e.target.closest ? e.target.closest('[data-manage-action]') : null;
        if (!t || !live() || t.disabled) return;
        const a = t.getAttribute('data-manage-action');
        if (a === 'done' && w.after && w.after.applied && typeof refresh === 'function') return refresh();
        if (a === 'retry') return load(w.how);
        if (a === 'done') return load();
        if (a === 'goto-bond') { w.kind = null; return open('bondExtra'); }
        if (a === 'goto-commission') { w.kind = null; return open('commission'); }
        if (a === 'ms-approve') return approve(t.getAttribute('data-hash'));
        if (TITLES[a] && !w.kind) return open(a);
        if (a === 'cancel') return w.stale ? load({ again: true, focus: () => q(`[data-manage-action="${w.trigger}"]`) }) : menu(true);
        if (a === 'back') { w.review = null; w.msg = {}; return paintForm(true); }
        if (a === 'max') {
            const v = w.kind === 'bondExtra' ? M.maxBondMore(w.state, w.fee) : M.unlockingTotal(w.state);
            w.input.text = planckToInput(v);
            const f = q('#validate-manage-amount'); if (f) f.value = w.input.text;
            return;
        }
        if (a === 'review') { const x = await stepFromForm(); if (x && live()) await toReview(x); return; }
        if (a === 'sign') return sign(t);
        if (a === 'recheck') return recheck();
    });
    box.addEventListener('input', (e) => {
        const t = e.target;
        if (!t || !live()) return;
        if (t.id === 'validate-manage-commission' || t.id === 'validate-manage-amount' || t.id === 'validate-manage-keys') {
            w.input.text = t.value;
            if (t.id === 'validate-manage-keys') {
                w.keyCheck = null;
                const lay = w.limits.layout;
                const r = keysForSetup(t.value, { layout: lay && lay.ok ? lay.layout : null, specVersion: w.limits.specVersion });
                const m = q('#validate-manage-msg');
                if (m) m.textContent = r.ok ? `${r.keys.length} keys, ${r.keys.reduce((n, k) => n + k.bytes, 0)} bytes. Press Check and review to check them against the chain.` : (t.value.trim() ? r.message : '');
            } else if (t.id === 'validate-manage-commission') {
                const p = parsePercent(t.value);
                const warn = q('#validate-manage-warn');
                if (warn) warn.textContent = p.ok ? M.commissionChange(p.perbill, { minCommission: w.limits.minCommission, median: w.params ? w.params.medianCommission : null, confirmed: true }).warning : '';
            }
        } else if (t.id === 'validate-manage-payee-account') w.input.payee.account = t.value;
    });
    box.addEventListener('change', (e) => {
        const t = e.target;
        if (!t || !live()) return;
        if (t.id === 'validate-manage-confirm100') w.input.confirm100 = !!t.checked;
        else if (t.name === 'validate-manage-payee') {
            w.input.payee.kind = t.value;
            const f = q('#validate-manage-payee-account');
            if (f) { if (t.value === 'account') f.removeAttribute('hidden'); else f.setAttribute('hidden', ''); enhanceInputActions(f); }
        }
    });

    await load();
}
