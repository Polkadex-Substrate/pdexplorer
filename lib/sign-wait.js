// The waits between a click on a Sign button and the moment the wallet has the signature request
// (cto-team/design/payout-click-feedback-spec.md). Two answers come from outside and may never arrive: a chain read, and
// a wallet extension that is locked or shows its window behind others. Each gets a limit here, and an answer that comes
// after its limit, after the modal closed or after the account changed goes nowhere: no signature request, no send.
//
// Once the wallet has the request, lib/tx-submit.js owns the button and its own cap (SIGNING_CAP_MS) applies. A phone
// wallet (WalletConnect) is asked for its account without leaving the page, so the limit here never cuts the phone short.
//
// Import-free, so it runs under node --test. Tested in test/payout-click-feedback.test.js.

export const BONDED_READ_MS = 15000;   // the validators of a part, read again just before signing
export const SIGNER_WAIT_MS = 60000;   // the wallet giving the page the account and its signer
export const WALLET_SILENT_TEXT = 'Your wallet did not answer. Open the wallet extension, unlock it, then try again. Nothing was sent.';
export const ACCOUNT_CHANGED_TEXT = 'Your connected account changed. Check the details and sign again.';
export const SIGN_CLOSED_TEXT = 'The window was closed. Nothing was sent.';
export const SIGN_WAIT_TEXT = Object.freeze({ checking: 'Checking…', wallet: 'Open your wallet…' });
// Already whole sentences about this click: shown as written, not inside "Part 1 of 1 did not go through".
export const isPlainStop = (text) => text === WALLET_SILENT_TEXT || text === SIGN_CLOSED_TEXT;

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

// The wallet registry (lib/wallet-sources.js) for one attempt: once the attempt is over no further wallet is asked.
export const whileWanted = (registry, wanted) => ({
    read: (key) => (wanted() ? registry.read(key) : Promise.resolve({ status: 'empty', accounts: [] })),
    signer: (key) => registry.signer(key)
});

// One click's hold on the button, from the click until the tracker takes over or the attempt ends.
//   wanted()  false once the attempt is over from outside (the modal closed or was opened again)
//   wallet()  the wallet is being asked now
//   start()   called right before the wallet gets a request: gives the button back for the tracker to take, and says
//             whether the request may be made at all
//   end()     every other way out; harmless when called again or after start()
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
    show(SIGN_WAIT_TEXT.checking);
    return { wanted, end, holding: () => holding, started: () => started,
        wallet: () => show(SIGN_WAIT_TEXT.wallet),
        start: () => { end(); started = wanted(); return started; } };
}

// The payout modal's line: a note, or an error with its icon (the stylesheet colours it, row I31). lead(text) puts a
// reason in front of the notes that follow (why the modal is asking for a new look), until lead('').
export function createModalNote(el, live) {
    let lead = '', last = null;
    const note = (text, state) => {
        if (!el || !live()) return;
        last = [text, state];
        const words = state === 'note' && lead ? `${lead} ${text}`.trim() : text;
        el.setAttribute('data-state', state);
        el.textContent = '';
        if (state === 'error') el.innerHTML = '<i class="bx bx-error-circle ui-hint-icon" aria-hidden="true"></i>';
        el.appendChild(el.ownerDocument.createTextNode(words));
        el.style.display = words ? 'block' : 'none';
    };
    note.lead = (text) => { if (text === lead) return; lead = text; if (last) note(...last); };
    return note;
}
