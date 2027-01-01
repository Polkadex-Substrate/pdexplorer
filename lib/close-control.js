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
//             tx-status card (lib/tx-status-card.js) keeps tracking it. Before
//             the wallet has the request, closing first stops the attempt (#293).
//
// Pure apart from the elements it is handed, so tests/close-control.test.js
// drives it with a tiny fake DOM. Imported by script.js, which is capped at
// 15,000 lines, and by lib/gov-detail-view.js.

import { escapeHtml } from './html-escape.js';
import { withinTime, createSignWait, gatedSigner, stopNote, SIGN_CLOSED_TEXT, SIGN_STOPPED_TEXT, SIGN_THREW_TEXT } from './sign-wait.js';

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

// The link back of an inner page: the first thing on it, above the title, and the only one (docs/design-standards.md, "Page
// header"). It does what the X does, so it says "Back" only when this tab has a page to go back to; opened by a direct link
// it names the page it opens. A list the item was opened from takes it over (lib/item-pager-view.js).
export function pageBackHtml({ parent, text, depth, list = null }) {
    const [href, name] = list ? [list.href, list.text] : ['/' + parent, text], back = resolveClose(depth, parent).action === 'back' && !(list && list.left);
    return `<a class="ui-page-back" href="${escapeHtml(href)}" ${list ? 'data-pager-back' : `data-close-detail="${escapeHtml(parent)}"`} data-page-back="${escapeHtml(JSON.stringify({ parent, text }))}">`
        + `<i class="bx bx-left-arrow-alt" aria-hidden="true"></i><span>${back ? 'Back' : escapeHtml(name)}</span></a>`;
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
export const PAGE_DIALOG_IDS = Object.freeze(['stake-modal', 'send-modal', 'unstake-modal', 'restake-modal', 'identity-modal', 'governance-detail-modal', 'multisig-review-modal']);
export function leavePageDialogs(doc) {
    for (const id of PAGE_DIALOG_IDS) leaveDialog(doc.getElementById(id));
    for (const id of ['council-vote-modal', 'council-candidacy-modal', 'council-withdraw-modal', 'treasury-spend-modal']) {
        const modal = doc.getElementById(id);
        if (!modal || !modal.style.display || modal.style.display === 'none') continue;
        const opening = openingOf(modal);
        leaveWhenOver(modal, () => openingOf(modal) === opening);
    }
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

// One signing attempt per dialog (issue #293), from the click until it is stopped or refused, or until the tracker gives the
// button back. The attempt is the `wait` that submitSignedTx takes: the dialog is held as above, the pressed button says what
// is waited for, and the other sign buttons of the dialog are off. X, Escape and the backdrop stop it as long as the wallet
// has no request (wireCloseControls), and so does whatever else hides the dialog.
const SIGN_BUTTONS = ['#submit-unstake-tx-btn', '#submit-withdraw-tx-btn', '#unstake-restake-btn', '#submit-restake-tx-btn', '#submit-identity-tx-btn', '#clear-identity-tx-btn',
    '[data-judgement-review]', '[data-links-review]', '[data-links-username-review]'].join(', ');
const attempts = new WeakMap();   // dialog -> its attempt
const isBusy = (button) => !!button && button.getAttribute('aria-busy') === 'true';
const hidden = (modal) => modal.style.display === 'none';

// Which opening of the dialog this is: it counts every time the dialog was hidden, also when it was shown again at once.
const openings = new WeakMap();
function openingOf(modal) {
    if (openings.has(modal)) return openings.get(modal)();
    let count = 0;
    const look = (records) => {
        if (!records.some((r) => /display:\s*none/.test(r.oldValue || '')) && !(records.length && hidden(modal))) return;
        count++;
        stopAttempt(modal);
    };
    const seen = new modal.ownerDocument.defaultView.MutationObserver(look);
    seen.observe(modal, { attributes: true, attributeOldValue: true, attributeFilter: ['style'] });
    const now = () => { look(seen.takeRecords()); return count; };
    openings.set(modal, now);
    return now();
}

// after(stopped): called once the buttons are back, for a dialog that has its own reasons to keep one off. say(text): where a stop is
// said. cancel: ends the work itself. Null while another attempt runs in the dialog: the click does nothing.
function startAttempt(modal, button, { after = null, cancel = null, say = (text) => stopNote(modal.querySelector('.staking-error'), text) } = {}) {
    const last = attempts.get(modal);
    if ((last && !last.settled()) || isBusy(button)) return null;
    const opening = openingOf(modal), idleText = button.textContent, hold = holdDialog(modal);
    let stopped = false, over = false, asked = false, wait;
    const wanted = () => openingOf(modal) === opening && !hidden(modal) && !stopped;
    const show = () => { wait = createSignWait({ button, idleText, wanted }); };
    const off = new Set(Array.from(modal.querySelectorAll(SIGN_BUTTONS)).filter((b) => b !== button && !b.disabled));
    const finish = () => {
        if (over) return;
        over = true; attempts.delete(modal); seen.disconnect();
        hold.end(); wait.end();
        for (const b of off) b.disabled = false;
        if (after) after(stopped);
    };
    // Once the tracker has taken the button, the attempt lasts until it gives it back.
    const settled = () => { if (!over && asked && wait.started() && !isBusy(button)) finish(); return over; };
    const seen = new modal.ownerDocument.defaultView.MutationObserver(settled);
    seen.observe(button, { attributes: true, attributeFilter: ['aria-busy'] });
    for (const b of off) b.disabled = true;
    show();
    const attempt = {
        wanted, settled, say, off,
        wallet: () => wait.wallet(),
        // The tracker, or the multisig review, takes over in this same turn; with a review the button is free after it.
        start: () => { const go = wait.start(); hold.end(); asked = go; if (go) Promise.resolve().then(settled); return go; },
        // Let go of while a question is open, and taken again for its Yes (lib/sign-question.js). The attempt goes on.
        end: () => { hold.end(); wait.end(); },
        take: () => { if (!over) { hold.take(); show(); } },
        // For what the end of the attempt may still do in the dialog: nothing in a later opening, nothing after a stop.
        only: (fn) => fn && ((...args) => (wanted() ? fn(...args) : undefined)),
        stop: () => {
            if (stopped || over || asked) return false;
            stopped = true;
            if (cancel) cancel();
            finish();
            return true;
        },
        // The handler returned: over, unless the tracker still has the button.
        done: () => { if (asked) settled(); else finish(); },
        threw: (e) => { const tell = !asked && wanted(); if (isBusy(button)) wait.threw(e, () => {}); finish(); if (tell) say(SIGN_THREW_TEXT); },
        // A panel with its own review (reviewAttempt): holdReviewed holds the dialog, the button is off with its label, and the
        // wallet has the request from the moment its signer is called.
        review: () => { hold.end(); wait.end(); button.disabled = true; off.add(button); },
        gate: (signer) => gatedSigner(signer, () => { if (!wanted()) return SIGN_CLOSED_TEXT; asked = true; return null; }),
        finish
    };
    attempts.set(modal, attempt);
    return attempt;
}
function stopAttempt(modal) {
    const attempt = attempts.get(modal);
    return attempt && attempt.stop() ? attempt : null;
}
// Does an attempt run in the dialog of this button? Asked by a handler that would first reset its form.
export const signingIn = (button) => { const attempt = attempts.get(heldBy(button)); return !!attempt && !attempt.settled(); };
// The page lets a sign button be used, or not. While an attempt runs it stays off, and comes back with the others.
export function allowSign(button, on) {
    if (!signingIn(button)) { button.disabled = !on; return; }
    if (isBusy(button)) return;
    const attempt = attempts.get(heldBy(button));
    if (on) attempt.off.add(button); else attempt.off.delete(button);
    button.disabled = true;
}
// A click on a sign button of a dialog: handler(event, attempt).
export const holdingDialog = (modal, handler, after) => async (event) => {
    const attempt = startAttempt(modal, event.currentTarget, { after });
    if (!attempt) return;
    try { return await handler(event, attempt); } catch (e) { attempt.threw(e); throw e; } finally { attempt.done(); }
};
// The same for a panel whose call has its own review: over when holdReviewed is. say and cancel: startAttempt.
export async function reviewAttempt(button, work, { say, cancel }) {
    const attempt = startAttempt(heldBy(button), button, { say, cancel });
    if (!attempt) return;
    try { return await holdReviewed(button, (reading, sending) => work(reading, sending, attempt)); } finally { attempt.finish(); }
}

// A click handler that holds its page: handler(event, hold), let go however it ends.
const holding = (take, handler) => async (event) => {
    const hold = take();
    try { return await handler(event, hold); } finally { hold.end(); }
};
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
// holding for a button on a page that signs with submitSignedTx (script.js): the hold is its `wait`, and hold.onStage its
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
    const going = () => onItsWay || stage === 'signing';   // the tracker always reports how signing ended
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

// One dialog opened from another (issue #338): the first closes with the same question as its X, and then() runs only once it
// is closed, so there is never a dialog over a dialog. While a transaction is being signed in it nothing happens.
export function switchDialog(modal, { confirmFn, then }) {
    const busy = () => hidden(modal) || isPending(modal) || holds.has(modal);
    if (!modal || busy()) return;
    const go = () => { clearDrafts(modal); modal.style.display = 'none'; then(); };
    const v = decideClose({ dirty: isDirty(modal), pending: false, confirmFn });
    if (v.reason === 'asking') v.answer.then((yes) => { if (yes && !busy()) go(); });
    else if (v.close) go();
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
export function wireCloseControls(doc, { getDepth, setDepth, back, navigate, confirmFn, notice = () => {} }) {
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
        // First the attempt ends: no wallet gets a request behind the question, and "nothing was sent" stays true.
        const stopped = stopAttempt(modal);
        const v = decideClose({ dirty: isDirty(modal), pending: isPending(modal), confirmFn });
        if (!v.close) {
            e.preventDefault(); e.stopImmediatePropagation();
            if (stopped) stopped.say(SIGN_STOPPED_TEXT);
            // Accepted later: forget the draft and press the same control again.
            if (v.reason === 'asking') v.answer.then((yes) => {
                if (!yes) return;
                const open = !hidden(modal);
                clearDrafts(modal); t.click();
                if (stopped && open) notice(SIGN_CLOSED_TEXT);
            });
            return;
        }
        clearDrafts(modal);
        if (stopped) notice(SIGN_CLOSED_TEXT);
    }, true);
}

function textFieldTag(el) {
    const tag = String(el.tag || el.tagName || '').toLowerCase();
    return (tag === 'textarea' || tag === 'input') && !NOT_TEXT.has(String(el.type || '').toLowerCase());
}
