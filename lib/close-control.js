// One close control for every inner page and dialog.
//
// CEO request: "extend the close button in all the newly created inner pages,
// especially the governance pages, wallet connect etc." The explorer already had
// X buttons on the older detail pages (account, block, transaction, validator)
// and on the static dialogs, each written out by hand. The newer pages
// (governance items, discussion threads, the wallet picker, help, email
// preferences) had none, so a user who arrived by a shared link had nothing to
// press but the browser's back button, which on a fresh tab leaves the site.
//
// Behaviour, in one place:
//
//   Pages     close to history.back() when THIS tab's SPA pushed an entry (the
//             caller's depth counter; document.referrer is not proof, see audit
//             F-129), otherwise to the page's parent route, so a deep link never
//             dead-ends. referendum -> Democracy, motion -> Council, thread ->
//             Discussions, wallet switch -> previous page or Home.
//   Dialogs   close; Escape does the same by pressing the dialog's own close
//             control, so its teardown (clearing errors, fee state, chain
//             subscriptions) always runs; focus goes back to the opener.
//   Guard     unsent text is never discarded silently: closing asks first and
//             declining keeps the page or dialog. A transaction already in
//             flight (a busy submit button) is the exception: its text was
//             sent, closing only hides the dialog, nothing is cancelled and the
//             tx-status card (lib/tx-status-card.js) keeps tracking it.
//
// Pure apart from the elements it is handed, so tests/close-control.test.js
// drives it with a tiny fake DOM. Imported by script.js, which is capped at
// 15,000 lines, and by lib/gov-detail-view.js.

import { escapeHtml } from './html-escape.js';
import { withinTime } from './sign-wait.js';

// The control a dialog is closed through. data-modal-close is the explicit
// opt-in; the class and label cover the older hand-written buttons.
const DIALOG_CLOSE = '[data-modal-close], .modal-close-btn, [aria-label="Close"], [aria-label^="Close "]';
// Input types that are not free-text drafts. A search box is a filter, not unsent writing.
const NOT_TEXT = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'hidden', 'range', 'file', 'color', 'search', 'image']);

export const DISCARD_MESSAGE = 'Close without sending? What you typed here will be discarded.';

// Where a governance item page closes to.
export function govParentRoute(kind) {
    if (kind === 'referendum' || kind === 'proposal' || kind === 'external') return 'democracy';
    if (kind === 'motion') return 'council';   // council and Technical Committee motions both list on /council
    return 'home';
}

// The shared button. Pages pass `parent` (the SPA route without a leading
// slash); dialogs pass dialog:true. Same X icon as the existing buttons.
export function closeControlHtml({ parent, dialog = false, label = 'Close', cls = '' } = {}) {
    const attr = dialog ? 'data-modal-close' : `data-close-detail="${escapeHtml(parent || 'home')}"`;
    const klass = ['close-control', dialog ? 'close-control--dialog' : '', cls].filter(Boolean).join(' ');
    return `<button type="button" class="${escapeHtml(klass)}" ${attr} aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"><i class='bx bx-x' aria-hidden="true"></i></button>`;
}

// What a page close should do. depth = how many entries this tab's SPA pushed.
export function resolveClose(depth, parent) {
    const d = Math.max(0, Math.floor(Number(depth) || 0));
    // The depth stays put on a back: the popstate that history.back() causes is
    // the only thing that takes an entry off (two decrements per press made
    // repeated X presses fall through to the parent too early).
    if (d > 0) return { action: 'back', depth: d };
    return { action: 'navigate', to: parent || 'home', depth: 0 };
}

// Do it. Returns the new depth for the caller to keep.
export function closeToParent({ depth, parent, back, navigate }) {
    const r = resolveClose(depth, parent);
    if (r.action === 'back') back(); else navigate(r.to);
    return r.depth;
}

// May this close go ahead? confirmFn(message) -> boolean, or a promise of one (the in-app
// dialog). A promise holds the close: { close:false, reason:'asking', answer }.
export function decideClose({ dirty, pending, confirmFn, message = DISCARD_MESSAGE }) {
    if (pending) return { close: true, reason: 'pending' };
    if (!dirty) return { close: true, reason: 'clean' };
    const a = confirmFn(message);
    if (a && typeof a.then === 'function') return { close: false, reason: 'asking', answer: a };
    return a ? { close: true, reason: 'confirmed' } : { close: false, reason: 'kept' };
}

function textFields(root) {
    return Array.from(root.querySelectorAll('textarea, input')).filter(el => !NOT_TEXT.has(String(el.type || '').toLowerCase()));
}

// Unsent text: a field the user typed in (the input listener marks it, so a
// value the page filled in itself never counts), still holding something.
export function isDirty(root) {
    if (!root) return false;
    return textFields(root).some(el => el.dataset && el.dataset.draft === '1' && !el.readOnly && !el.disabled && String(el.value || '').trim() !== '');
}

// A signing step in flight: tx-submit marks the submit button aria-busy.
export function isPending(root) {
    return !!root && !!root.querySelector('[aria-busy="true"]');
}

// The page under a dialog is left (Back, or a link): the dialog goes with it, except while a transaction is being signed.
export function leaveDialog(modal) {
    if (!modal || !modal.style.display || modal.style.display === 'none' || isPending(modal) || holds.has(modal)) return false;
    modal.style.display = 'none';
    return true;
}

// The dialogs that go with their page on every navigation. Pay out has its own rule (leavePayoutModal in script.js).
export const PAGE_DIALOG_IDS = Object.freeze(['stake-modal', 'send-modal', 'unstake-modal', 'identity-modal', 'governance-detail-modal']);
export function leavePageDialogs(doc) {
    for (const id of PAGE_DIALOG_IDS) leaveDialog(doc.getElementById(id));
    // The vote dialog names one referendum: it never stays over another one, so it also goes as soon as its signing is over.
    const idx = doc.getElementById('referendum-vote-modal-idx'), was = idx && idx.textContent;
    leaveWhenOver(doc.getElementById('referendum-vote-modal'), () => idx.textContent === was);
}
// leaveDialog, now or when the signing that keeps the dialog has ended. mine(): it was not opened for something else since.
const leaving = new WeakSet();
function leaveWhenOver(modal, mine) {
    const shown = () => !!modal.style.display && modal.style.display !== 'none';
    if (!modal || leaveDialog(modal) || !shown() || leaving.has(modal)) return;
    leaving.add(modal);
    const look = () => {
        if (shown() && mine() && (isPending(modal) || holds.has(modal))) return;
        leaving.delete(modal); off(); seen.disconnect();
        if (mine()) leaveDialog(modal);
    };
    const off = watchHolds(look), seen = new modal.ownerDocument.defaultView.MutationObserver(look);
    seen.observe(modal, { subtree: true, attributes: true, attributeFilter: ['aria-busy', 'style'] });
}

// From a click until the tracker (lib/tx-submit.js) marks the button busy, the chain or the wallet may still be waited for.
// A hold keeps the dialog open for that time; each click has its own, so the end of one never lets go of another.
const holds = new Map();   // dialog, or page (heldBy) -> the holds on it
// Told in a microtask, when the caller is done: a hold that ends right before the tracker marks the button is no gap.
const watchers = new Set();
let telling = false;
function holdsChanged() {
    if (telling || !watchers.size) return;
    telling = true;
    Promise.resolve().then(() => { telling = false; for (const fn of Array.from(watchers)) fn(); });
}
export function watchHolds(fn) { watchers.add(fn); return () => { watchers.delete(fn); }; }
export function holdDialog(modal) {
    const token = {};
    const take = () => { if (modal) { holds.set(modal, (holds.get(modal) || new Set()).add(token)); holdsChanged(); } };
    take();
    const end = () => {
        const on = holds.get(modal);
        if (on && on.delete(token) && !on.size) { holds.delete(modal); holdsChanged(); }
    };
    // The shape submitSignedTx takes as `wait` (lib/sign-wait.js), which calls start() right before the tracker or the
    // multisig review takes over. It only watches: it never stops an attempt and never touches the button.
    // take(): held again after a question that let go of it was answered Yes (lib/sign-question.js).
    return { wanted: () => true, wallet() {}, start: () => { end(); return true; }, end, take };
}
// A click handler that holds its dialog: handler(event, hold), let go however it ends.
const holding = (take, handler) => async (event) => {
    const hold = take();
    try { return await handler(event, hold); } finally { hold.end(); }
};
export const holdingDialog = (modal, handler) => holding(() => holdDialog(modal), handler);
// What a form in el holds: its dialog, else the page it is on. A held page only stops the item pager.
const heldBy = (el) => (el && el.closest ? el.closest('.modal') || el.closest('.page-section') || el : null);
// A page has no close button to get out with, so there the wait for the chain and the wallet is held for this long at most
// (as long as a reviewed call may take, lib/reviewed-call-submit.js), and signal, the panel giving up, ends it at once.
export const PREPARE_MS = 120000;
function holdPreparing(el, signal) {
    const hold = holdDialog(heldBy(el));
    let settled;
    const over = new Promise((resolve) => { settled = resolve; });
    const end = () => { hold.end(); settled(); };
    if (signal) signal.addEventListener('abort', end, { once: true });
    withinTime(over, PREPARE_MS).catch(hold.end);
    return { ...hold, start: () => { end(); return true; }, end };
}
// Each stage of a call signed on a page, from the moment it was sent to its last one: what was read from the chain before may
// be old then. A list kept in memory (lib/chain-pages.js) compares the count. A failure counts too: the link may have
// dropped after the call had left. It counts also when the page was left meanwhile.
let stages = 0;
export const callStages = () => stages;
export const callStage = (stage) => { if (stage !== 'signing' && stage !== 'cancelled') stages++; };
// holdingDialog for a button on a page that signs with submitSignedTx (script.js): the hold is its `wait`, and hold.onStage its
// `onStage`. Typing in the form takes the busy button off the page, so the hold follows the call until its block.
export const holdingPage = (el, handler) => holding(() => {
    const page = heldBy(el);
    let call = null;
    const onStage = (stage) => {
        callStage(stage);
        const on = ['signing', 'broadcast', 'resent'].includes(stage);
        if (on && !call) call = holdDialog(page);
        else if (!on && call) { call.end(); call = null; }
    };
    return { ...holdPreparing(el), onStage };
}, handler);
// The same for a call with its own review: held, except while the review waits for the reader. Its status is shown in the
// dialog only and no button is busy, so the hold follows what sending(show) is told: on until the call left the pool.
// A panel on a page gives the signal it aborts with: before the yes there is nothing to wait for any more. After it the
// hold follows the call itself, which has its own time limits, also from the moment it was sent to its first status.
export async function holdReviewed(el, work, signal) {
    const modal = heldBy(el);
    let hold = signal ? holdPreparing(el, signal) : holdDialog(modal), onItsWay = false, over = false, stage = '';
    const going = () => onItsWay || (!!signal && stage === 'signing');   // the tracker always reports how signing ended
    const reading = (ask) => async (...args) => {
        hold.end();
        const yes = await ask(...args);
        if (yes && !over) hold = holdDialog(modal);
        return yes;
    };
    const sending = (show) => (m) => {
        stage = m.stage;
        if (signal) callStage(stage);
        const now = stage === 'broadcast';   // also after a block that was replaced (lib/tx-status.js stageOf)
        if (now !== onItsWay) {
            hold.end();
            if (now) hold = holdDialog(modal);
            onItsWay = now;
        } else if (over && !going()) hold.end();
        return show(m);
    };
    try { return await work(reading, sending); } finally { over = true; if (!going()) hold.end(); }
}

// Is any dialog or page held, also one that was closed or left meanwhile? Read by the item pager (lib/item-pager-view.js).
export const anyDialogHeld = () => holds.size > 0;

export function clearDrafts(root) {
    if (!root) return;
    textFields(root).forEach(el => { if (el.dataset) delete el.dataset.draft; });
}

// Escape: press the dialog's own close control (it carries the teardown, and
// the guard sees the click), else hide it as a last resort.
export function closeDialogElement(modal) {
    if (!modal) return;
    const btn = modal.querySelector(DIALOG_CLOSE);
    if (btn) { btn.click(); return; }
    modal.style.display = 'none';
}

export function onDialogKeydown(e, modal) {
    if (!e || e.key !== 'Escape' || !modal) return false;
    e.preventDefault();
    closeDialogElement(modal);
    return true;
}

// Who had focus before a dialog opened, so it can be handed back on close.
export function createFocusReturn(doc) {
    let saved = null;
    return {
        remember(el) { if (el) saved = el; },
        restore() {
            const el = saved;
            saved = null;
            if (!el || !doc.contains(el)) return false;   // re-rendered away while the dialog was open
            try { el.focus(); } catch (_) { return false; }
            return true;
        }
    };
}

// Delegated wiring, once per document: page controls, dialog X buttons and
// the backdrop, all behind the discard guard. Capture phase, so a blocked
// close stops before the dialog's own handler hides anything.
export function wireCloseControls(doc, { getDepth, setDepth, back, navigate, confirmFn }) {
    doc.addEventListener('input', (e) => {
        const t = e.target;
        if (t && t.dataset && textFieldTag(t)) t.dataset.draft = '1';
    }, true);

    doc.addEventListener('click', (e) => {
        const t = e.target;
        if (!t || !t.closest) return;

        const page = t.closest('[data-close-detail]');
        if (page) {
            e.preventDefault();
            e.stopPropagation();
            const scope = page.closest('.page-section') || page.closest('.modal') || page.parent || null;
            // A full page has no signing step of its own: an unrelated busy button
            // elsewhere must not bypass the draft prompt.
            const go = () => { clearDrafts(scope); setDepth(closeToParent({ depth: getDepth(), parent: page.getAttribute('data-close-detail'), back, navigate })); };
            const v = decideClose({ dirty: isDirty(scope), pending: false, confirmFn });
            if (v.reason === 'asking') { v.answer.then((yes) => { if (yes) go(); }); return; }
            if (!v.close) return;
            go();
            return;
        }

        const modal = t.closest('.modal');
        if (!modal) return;
        if (t !== modal && !t.closest(DIALOG_CLOSE)) return;
        const v = decideClose({ dirty: isDirty(modal), pending: isPending(modal), confirmFn });
        if (!v.close) {
            e.preventDefault(); e.stopImmediatePropagation();
            // Accepted later: forget the draft and press the same control again.
            if (v.reason === 'asking') v.answer.then((yes) => { if (yes) { clearDrafts(modal); t.click(); } });
            return;
        }
        clearDrafts(modal);
    }, true);
}

function textFieldTag(el) {
    const tag = String(el.tag || el.tagName || '').toLowerCase();
    return (tag === 'textarea' || tag === 'input') && !NOT_TEXT.has(String(el.type || '').toLowerCase());
}
