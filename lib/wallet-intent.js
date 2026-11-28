// The one-shot wallet intent as an object (spec cto-team/plans/2026-11-27-nominate-more-and-my-stashes.md, 2.5 and 4.5): a page
// that is not My Account (My stashes, a validator's page) arms it in script.js and goes to /stake; the stake route hands it to
// walletEntryIntent, and the FRESH dashboard paint runs it here, once (maybeRunWalletEntryIntent). The string intents 'stake' and
// 'unstake' stay with the existing code.
//   { kind: 'validators', add? }  the stake card as the validators editor (lib/stake-card-view.js intent 'validators'; add: a
//                                 validator to put in, Package C)
//   { kind: 'rewards' }           the stake card in the Advanced layout, on Rewards
//   { kind: 'payout' }            the existing Pay Out modal
//   { kind: 'unstake' }           the existing Unstake modal
// Each opens only from its live action-bar button, as the string intents do: no button (a view-only dashboard) or a disabled one
// (actions blocked) opens nothing. Import-free; nothing here signs. Tested in test/stashes-wiring.test.js.

export const WALLET_INTENTS = Object.freeze(['validators', 'rewards', 'payout', 'unstake']);

// h: { button(id), openStake(opts), openPayout(), openUnstake() }. Returns false for a value that is not an object intent.
export function runWalletIntent(intent, h) {
    if (!intent || typeof intent !== 'object') return false;
    const live = (id) => { const b = h.button(id); return !!(b && !b.disabled); };
    if (intent.kind === 'payout') { if (live('wallet-act-payout')) h.openPayout(); return true; }
    if (intent.kind === 'unstake') { if (live('wallet-act-unstake')) h.openUnstake(); return true; }
    if (!live('wallet-act-stake')) return true;
    if (intent.kind === 'validators') h.openStake(intent.add ? { intent: 'validators', add: String(intent.add) } : { intent: 'validators' });
    else if (intent.kind === 'rewards') h.openStake({ intent: 'rewards' });
    return true;
}
