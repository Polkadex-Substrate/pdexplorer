// "My stashes" (spec cto-team/plans/2026-11-27-nominate-more-and-my-stashes.md, 4.5 to 4.7): the one delegated click handler
// for the row actions. A fixing action or a menu item is a link (it still works with scripts off, and its href is where the
// flow lives); the page reads the attributes the model gave it and opens the flow in place:
//   data-form="bondExtra|commission|nominations|payee|keys|rebond|chill"  the existing manage panel inside the row, on that form
//                                                                          (data-prefill: Bond more's amount, the shortfall, in planck)
//   data-intent="validators|rewards|payout|unstake"                        the one-shot wallet intent (lib/wallet-intent.js)
// Anything else is left to the router. Import-free and DOM-light. Nothing here signs. Tested in test/stashes-wiring.test.js.

const INTENTS = ['validators', 'rewards', 'payout', 'unstake'];   // lib/wallet-intent.js WALLET_INTENTS, the kinds it opens

const attr = (el, k) => { const v = el.getAttribute(k); return v == null || v === '' ? null : v; };

// The action an element carries, or null when it carries neither an intent nor a form.
export function stashActionOf(el) {
    if (!el || typeof el.getAttribute !== 'function') return null;
    const intent = attr(el, 'data-intent'), form = attr(el, 'data-form');
    if (!intent && !form) return null;
    const card = typeof el.closest === 'function' ? el.closest('[data-stash]') : null;
    return { id: attr(el, 'data-action') || attr(el, 'data-item') || '', intent, form, prefill: attr(el, 'data-prefill'), route: attr(el, 'href') || '',
        stash: card ? card.getAttribute('data-stash') : null };
}

// h: { manage(action) => boolean, intent({ kind }, action) }. Returns true when the press was taken (the link is not followed).
export function handleStashAction(e, h = {}) {
    const t = e && e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-intent], [data-form]') : null;
    const a = stashActionOf(t);
    if (!a) return false;
    if (a.form) {
        if (typeof h.manage !== 'function' || !h.manage(a)) return false;
        e.preventDefault();
        return true;
    }
    if (!INTENTS.includes(a.intent) || typeof h.intent !== 'function') return false;
    e.preventDefault();
    h.intent({ kind: a.intent }, a);
    return true;
}
