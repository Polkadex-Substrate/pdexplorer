// The waits between a click on a Sign button and the moment the wallet has the signature request
// (cto-team/design/payout-click-feedback-spec.md). Two answers come from outside and may never arrive: a chain read, and
// a wallet extension that is locked or shows its window behind others. Each gets a limit here, and an answer that comes
// after its limit, after the modal closed or after the account changed goes nowhere: no signature request, no send.
//
// Once the wallet has the request, lib/tx-submit.js owns the button and its own cap (SIGNING_CAP_MS) applies. A phone
// wallet (WalletConnect) is asked for its account without leaving the page, so the limit here never cuts the phone short.
//
// Also here: handOver, which knows whether an error came before the hand over to the network, and showTxLineError, the line of
// every signing dialog. No page code, so it runs under node --test. Tested in test/payout-click-feedback.test.js,
// test/before-hand-over.test.js and test/not-confirmed-card.test.js.

import { classifyThrownError, isDispatchError, notConfirmed, readableMessage } from './tx-status.js';

export const PAYOUT_CHECK_MS = 15000;  // one check of the chain: on opening the payout modal, and again just before signing
export const SIGNER_WAIT_MS = 60000;   // the wallet giving the page the account and its signer
// Reload: a second try waits on the wallet's same unanswered request (lib/wallet-sources.js), which only a reload drops.
export const WALLET_SILENT_TEXT = 'Your wallet did not answer. Open and unlock it, then try again. If it still does not answer, reload the page. Nothing was sent.';
export const ACCOUNT_CHANGED_TEXT = 'Your connected account changed. Check the details and sign again.';
export const SIGN_CLOSED_TEXT = 'The window was closed. Nothing was sent.';
export const SIGN_STOPPED_TEXT = 'Signing stopped. Nothing was sent.';   // the X was pressed and the window stays: what was typed is kept
export const CHECK_LATE_TEXT = 'The network did not answer in time. Nothing was sent. Try again; if it happens again, reload the page.';
// An unexpected error before the wallet had the request. It may be a later part, so it does not say nothing was sent.
export const SIGN_THREW_TEXT = 'Something went wrong before your wallet was asked to sign. Try again; if it happens again, reload the page.';
export const SIGN_WAIT_TEXT = Object.freeze({ checking: 'Checking…', wallet: 'Open your wallet…' });
// Already whole sentences about this click: shown as written, not inside "Part 1 of 1 did not go through".
export const isPlainStop = (text) => [WALLET_SILENT_TEXT, SIGN_CLOSED_TEXT, SIGN_STOPPED_TEXT, CHECK_LATE_TEXT, ACCOUNT_CHANGED_TEXT, SIGN_THREW_TEXT].includes(text);
// The role a line was made with, or got later (role="alert" reads an error out at once), also while it shows a note.
const roles = new WeakMap();
function ownRole(el) {
    const now = el.getAttribute('role');
    if (!roles.has(el) || now === 'alert') roles.set(el, now);
    return roles.get(el);
}
// The line of a signing dialog when an attempt was stopped by a limit or by a close: a note, not an error. False for any
// other text: the line is no note any more and the caller draws its error.
export function stopNote(el, text) {
    if (!el) return false;
    const own = ownRole(el);
    const note = isPlainStop(text);
    if (note) {
        el.setAttribute('data-state', 'note'); el.setAttribute('role', 'status');
        el.textContent = text; el.style.display = 'block';
    } else {
        if (el.getAttribute('data-state') === 'note') el.removeAttribute('data-state');
        if (own) el.setAttribute('role', own); else if (el.getAttribute('role') === 'status') el.removeAttribute('role');
    }
    return note;
}

const LINE_ICON = { ok: 'bx-check', note: 'bx-info-circle', error: 'bx-error-circle' };
const lineIcon = (look) => `<i class="bx ${LINE_ICON[look]} ui-hint-icon" aria-hidden="true"></i>`;

// One look for the error line of every dialog that signs. end: the model of the status card, or true for a note. An end
// that can still go through, and a no in the wallet, is a note (the info icon, the muted colour, read politely); every other
// message is an error again, whatever the line showed before. state: the data-state of an error, for a line that has one.
export function showTxLineError(el, msg, end, state = null) {
    if (!el) return;
    const own = ownRole(el);
    const field = !!el.classList && el.classList.contains('ui-field-error');   // shown and hidden by its hidden attribute
    if (!stopNote(el, msg)) {
        const open = end === true || notConfirmed(end) || (!!end && end.stage === 'cancelled'), look = open ? 'note' : state;
        if (look) el.setAttribute('data-state', look); else el.removeAttribute('data-state');
        if (own) el.setAttribute('role', open ? 'status' : own);
        el.textContent = msg;
        if (el.insertAdjacentHTML) el.insertAdjacentHTML('afterbegin', lineIcon(open ? 'note' : 'error'));
    }
    if (field) el.hidden = false;
    el.style.display = field ? '' : 'block';
}

// The line without a message: no look and no room of its own.
export function clearTxLine(el) {
    if (!el) return;
    const own = ownRole(el);
    el.textContent = ''; el.removeAttribute('data-state'); el.style.display = '';
    if (own) el.setAttribute('role', own);
}

// The result line of the forms without a status card (lib/reviewed-call-submit.js): this pair is all that draws in it.
// The look comes from the model, never from its words: null while it is on its way, else ok, note or error.
function lookOf(m) {
    if (typeof m === 'string') return Object.hasOwn(LINE_ICON, m) ? m : 'error';
    if (!m) return 'error';
    if (notConfirmed(m) || m.stage === 'cancelled') return 'note';
    if (m.stage === 'failed') return 'error';
    const ran = m.execution ? m.execution.executed : m.tone === 'ok';
    if (m.stage === 'finalized' || m.stage === 'confirmed') return ran ? 'ok' : 'note';
    if (m.stage === 'inBlock') return m.execution && !ran ? 'note' : null;   // recorded, opened, announced or not proven
    return ['signing', 'broadcast', 'sent'].includes(m.stage) ? null : 'note';
}
// Internal paths only: the check of the status card (SAFE_HREF in lib/tx-status.js), and a part of the page behind it.
const LINE_HREF = /^\/(?!\/)[A-Za-z0-9/_\-.?=&]*(#[A-Za-z0-9_-]+)?$/;
// Can still go through, so the person has to look first: these ends keep the links of their model. earlier: the same transaction
// was sent before (lib/reviewed-call-submit.js).
const toLookUp = (m) => notConfirmed(m) || ['waiting', 'processed', 'earlier'].includes(m?.stage);

// end: a model of the status card, or the look itself ('ok', 'note') for words the form found out on its own. None: an error.
// text: other words than the ones of the model.
export function showTxResult(el, end, text) {
    if (!el) return;
    clearTxLine(el);
    let look = lookOf(end);
    if (text != null && end && !look) look = 'note';   // an error while it is on its way: it can still go through
    el.textContent = text ?? (end && typeof end === 'object' ? [end.stageText, end.title, end.body, end.stage === 'failed' ? end.next : ''].filter(Boolean).join(' · ') : '');
    if (look) {
        el.setAttribute('data-state', look);
        el.insertAdjacentHTML('afterbegin', lineIcon(look));
    }
    if (toLookUp(end)) addTxResult(el, ...(end.links || []).map(l => ({ ...l, tab: true })));   // looking must not cost what was typed
}
// More words, or { href, label } links (tab: in a new tab, and the name says so), behind what the line says already: its look and its links stay. The links stand in a
// row of their own under the words, as on the status card, so a 44 px link never tears a sentence apart on a phone.
export function addTxResult(el, ...parts) {
    if (!el) return;
    let row = el.querySelector('.tx-card-links');
    for (const part of parts) {
        if (typeof part === 'string') { if (row) row.before(part); else el.append(part); continue; }
        if (!part || !LINE_HREF.test(part.href)) continue;
        if (!row) { row = el.ownerDocument.createElement('span'); row.className = 'tx-card-links'; el.append(row); }
        const a = el.ownerDocument.createElement('a');
        a.className = 'tx-card-link'; a.href = part.href; a.textContent = part.label;
        if (part.tab) { a.target = '_blank'; a.rel = 'noopener'; a.setAttribute('aria-label', `${part.label} (opens in a new tab)`); }
        if (!/\s$/.test(el.textContent)) row.append(' ');
        row.append(a);
    }
}

// Before and after the hand over to the network. The model of a thrown error (lib/tx-status.js) goes by its text only, and
// says of a lost connection and of a pending transaction that it can still go through. Before the hand over that is not true.
export const NOT_SENT_TEXT = 'Nothing was sent and no fee was charged.';
export const NO_ANSWER_TEXT = `The connection or your wallet did not answer in time. ${NOT_SENT_TEXT} Press the button again when you are ready.`;
const NO_WORDS_TEXT = 'The transaction could not be prepared or signed.';
// The error as it goes to the card: these two causes as a sentence of the explorer, every other one as it is.
export function notSentYet(error) {
    if (!error || typeof error !== 'object' || error.preflight === true || isDispatchError(error)) return error;
    const { key } = classifyThrownError(error);
    if (key === 'net.ConnectionLost') return { preflight: true, message: NO_ANSWER_TEXT };
    if (key !== 'pool.Nonce') return error;
    const own = readableMessage(error) || NO_WORDS_TEXT;
    return { preflight: true, message: own.includes(NOT_SENT_TEXT) ? own : `${own}${/[.!?]$/.test(own) ? '' : '.'} ${NOT_SENT_TEXT}` };
}
// Around the tracker (lib/tx-submit.js): it hands the transaction over right after beforeBroadcast has finished. The check of
// the caller runs first and can still refuse. From then on every result goes to the card as the tracker gives it.
export function handOver({ show, beforeBroadcast }) {
    let handed = false;
    return {
        show: (action, status, events, error, ...rest) => show(action, status, events, handed ? error : notSentYet(error), ...rest),
        async beforeBroadcast(signed) { if (beforeBroadcast) await beforeBroadcast(signed); handed = true; }
    };
}

// The promise's answer within ms, else a rejection with timedOut: true. An answer past the limit is refused also when
// the timer has not run yet (a phone or laptop that slept suspends timers).
export function withinTime(promise, ms, now = Date.now) {
    const from = now();
    const late = () => Object.assign(new Error('No answer in time.'), { timedOut: true });
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(late()), ms);
        const settle = (done) => (v) => { clearTimeout(timer); if (now() - from >= ms) reject(late()); else done(v); };
        Promise.resolve(promise).then(settle(resolve), settle(reject));
    });
}

// find(registry) (findSigner over the wallet registry, both lib/wallet-sources.js) within SIGNER_WAIT_MS. Once the time is up, or
// the attempt is over (wanted), no further wallet is asked.
export async function askInTime(find, registry, wanted) {
    let open = true;
    const asked = { read: (key) => (open && wanted() ? registry.read(key) : Promise.resolve({ status: 'empty', accounts: [] })), signer: (key) => registry.signer(key) };
    try { return await withinTime(find(asked), SIGNER_WAIT_MS); } finally { open = false; }
}

// The wallet's signer, asked last: the api still reads the chain (nonce, block) between the tracker's own checks and the
// request, and that read may stall too. refusal() is asked at the very moment of the request: a text when it must not
// be made any more, which ends the attempt with those words. Once the wallet has the request nothing is held back.
export function gatedSigner(signer, refusal) {
    const out = { ...signer };
    for (const name of ['signPayload', 'signRaw']) {
        if (signer && typeof signer[name] === 'function') out[name] = async (payload) => {
            const why = refusal();
            if (why) throw Object.assign(new Error(why), { preflight: true });
            return signer[name](payload);
        };
    }
    if (signer && typeof signer.update === 'function') out.update = (id, status) => signer.update(id, status);
    return out;
}

// One click's hold on the button, from the click until the tracker takes over or the attempt ends.
//   wanted()  false once the attempt is over from outside (the modal closed or was opened again)
//   wallet()  the wallet is being asked now
//   start()   called right before the wallet gets a request: gives the button back for the tracker to take, and says
//             whether the request may be made at all
//   end()     every other way out; harmless when called again or after start()
//   threw(e, stop)  signing threw outside its own guards: gives the button back, also from a tracker that will not, and
//             stops the attempt. After start() the wallet may have been asked, so the stop is "unconfirmed" (true)
export function createSignWait({ button, idleText, wanted }) {
    let holding = true, started = false;
    const show = (text) => {
        if (!holding || !button) return;
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
        button.innerHTML = '<i class="bx bx-loader-alt bx-spin" aria-hidden="true"></i> ' + text;
    };
    const end = () => {
        if (!holding) return;
        holding = false;
        if (button) { button.disabled = false; button.removeAttribute('aria-busy'); button.textContent = idleText; }
    };
    const threw = (e, stop) => {
        console.error('[sign-wait] unexpected error while signing', e);
        if (started) holding = true;   // the tracker had the button: take it back
        end();
        if (started) stop('the explorer could not confirm it in a block', true); else stop(SIGN_THREW_TEXT);
    };
    show(SIGN_WAIT_TEXT.checking);
    return { wanted, end, threw, holding: () => holding, started: () => started,
        wallet: () => show(SIGN_WAIT_TEXT.wallet),
        start: () => { end(); started = wanted(); return started; } };
}

// The payout modal's line: a note, or an error with its icon (the stylesheet colours it, row I31). lead(text) puts a
// reason in front of the notes that follow (why the modal is asking for a new look), until lead('').
export function createModalNote(el, live) {
    let lead = '', last = null;
    const note = (text, state, info = false) => {   // info: a note about how an attempt ended, with the icon of one
        if (!el || !live()) return;
        last = [text, state, info];
        const words = state === 'note' && lead ? `${lead} ${text}`.trim() : text;
        el.setAttribute('data-state', state);
        el.textContent = '';
        if (state === 'error' || info) el.innerHTML = `<i class="bx ${info ? 'bx-info-circle' : 'bx-error-circle'} ui-hint-icon" aria-hidden="true"></i>`;
        el.appendChild(el.ownerDocument.createTextNode(words));
        el.style.display = words ? 'block' : 'none';
    };
    note.lead = (text) => { if (text === lead) return; lead = text; if (last) note(...last); };
    return note;
}
