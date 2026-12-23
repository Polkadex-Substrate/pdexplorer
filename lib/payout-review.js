// A multisig payout is signed in the multisig review (lib/multisig-view.js), which hides the payout modal. What is left on
// the page is the button the payout was opened from: the wallet tile (#wallet-act-payout) or the validator page's row
// (#validator-payout-btn). This keeps what that button says (cto-team/design/2026-12-23-small-fixes-spec.md, part A):
//   'open'      the review is open, or its transaction is on its way: disabled, "In review..."
//   'awaiting'  an approval was recorded and other signers are waited for: idle, with the "Awaiting signers" chip
//   null        nothing to say
//
// id names the button: { mode: 'own' | 'validator', account, validator }. The chip belongs to that account and that
// validator, and stays while something that was approved is still unpaid (keys), until a part is paid in a review here or
// the page is loaded again (it is kept in memory only).
//
// Import-free, no timers. Tested in test/payout-click-feedback.test.js.

export const PAYOUT_REVIEW_TEXT = Object.freeze({ open: 'In review\u2026', awaiting: 'Awaiting signers', closed: 'Review closed. Nothing was paid.' });

export const awaitingChipHtml = (tag = 'span') => `<${tag} class="ui-chip is-wait"><i class="bx bx-time-five" aria-hidden="true"></i>${PAYOUT_REVIEW_TEXT.awaiting}</${tag}>`;

/** o: { same(a, b) address equality, paint(id) draws the button again, focus(id), notice(text) } */
export function createPayoutReview({ same = (a, b) => a === b, paint, focus, notice }) {
    let open = null;
    let awaiting = [];   // { id, keys }
    const match = (a, b) => a.mode === b.mode && !!a.account && !!b.account && same(a.account, b.account) && (a.mode === 'own' || same(a.validator, b.validator));
    // What the button of id says now; keys: what it would pay now.
    const look = (id, keys) => {
        if (open && match(open.id, id)) return 'open';
        return awaiting.some(w => match(w.id, id) && (keys || []).some(k => w.keys.has(k))) ? 'awaiting' : null;
    };
    return {
        look,
        // The same for the validator page's row, with its words (lib/validator-payout.js imports nothing).
        row: (id, keys) => ({ state: look(id, keys), label: PAYOUT_REVIEW_TEXT.open, chipHtml: awaitingChipHtml() }),
        // The review opened to pay keys. Returns this review's own { end, leave, release }.
        start(id, keys) {
            const me = { id };
            let left = false, ended = false;
            const release = () => { if (open !== me) return; open = null; paint(id); };
            open = me;
            paint(id);
            return {
                release,
                // outcome, text: how lib/multisig-view.js says it ended (onEnd). text on 'closed': why it is not sure
                // that nothing was paid.
                end(outcome, text = '') {
                    if (ended) return;
                    ended = true;
                    if (outcome !== 'closed') awaiting = awaiting.filter(w => !match(w.id, id));
                    if (outcome === 'approved') awaiting.push({ id, keys: new Set(keys) });
                    if (open === me) release(); else if (outcome !== 'closed') paint(id);
                    if (outcome !== 'closed' || left) return;
                    focus(id);
                    notice(text || PAYOUT_REVIEW_TEXT.closed);
                },
                // The page was left: given back without a word. A transaction on its way still reports its end.
                leave() { left = true; release(); }
            };
        }
    };
}
