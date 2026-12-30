// The network fee line of the Stake PDEX card (#stake-fee): an estimate on the transaction the button builds, shown
// before the wallet is asked. It only asks: the check gets nothing that can sign or send, the button never waits for it
// and an unread fee holds nothing back. Tested in test/stake-fee.test.js.
import { feePreflight } from './fee-preflight.js';
import { icon, linePanelHtml } from './ui-parts.js';
import { stakeCopy, planckToPdexGrouped } from './stake-plan.js';

export const STAKE_FEE_DELAY_MS = 400;

// The fee check every signed action runs (lib/fee-preflight.js, unchanged), with the partialFee it read kept.
// { status: 'ok', fee } | { status: 'short', fee, text, fundAddress } | { status: 'unknown' }.
export async function estimateFee(api, tx, address, { timeoutMs, preflight = feePreflight } = {}) {
    if (!tx || typeof tx.paymentInfo !== 'function') return { status: 'unknown' };
    let fee = null;
    const asked = {
        method: tx.method,
        paymentInfo: async (who) => {
            const info = await tx.paymentInfo(who);
            if (info && info.partialFee != null) fee = BigInt(info.partialFee.toString());
            return info;
        }
    };
    const r = await preflight(api, asked, address, timeoutMs ? { timeoutMs } : {});
    if (fee == null) return { status: 'unknown' };
    if (r.status === 'ok') return { status: 'ok', fee };
    if (r.status === 'short') return { status: 'short', fee, text: r.text, fundAddress: r.fundAddress };
    return { status: 'unknown' };
}

// When to ask, and which answer to show.
//   target()    what a press would sign now: { key, address, ... }, or null when there is nothing to sign
//   api()       the node connection in use
//   multisig    the account is a multisig: another account signs and pays, so there is nothing to ask
//   estimate(node, target)  the estimate    paint(state)  'hidden', 'waiting' or one of the results above
// An answer is shown only if it is the newest question's, and the plan, the account and the connection are still the ones
// it was asked for. target() is read again then, because an account can change without a redraw of the card.
export function createStakeFee({ target, api, estimate, paint, multisig = () => false, delayMs = STAKE_FEE_DELAY_MS }) {
    let seq = 0, timer = null, key = null, node = null;
    const cancel = () => { seq++; if (timer) clearTimeout(timer); timer = null; };
    function stop() {
        cancel();
        key = null;
        paint({ status: 'hidden' });
    }
    function refresh() {
        const t = target();
        if (!t) return stop();
        const now = api();
        if (t.key === key && now === node) return;
        cancel();
        key = t.key; node = now;
        let direct = false;
        try { direct = !multisig(t.address); } catch (e) { direct = false; }
        if (!direct) return paint({ status: 'unknown' });
        const mine = seq;
        const current = () => { const n = target(); return !!n && n.key === t.key && api() === now; };
        paint({ status: 'waiting' });
        timer = setTimeout(async () => {
            if (!current()) return refresh();
            let r;
            try { r = await estimate(now, t); } catch (e) { r = { status: 'unknown' }; }
            if (mine !== seq) return;
            if (!current()) return refresh();
            paint(r);
        }, delayMs);
    }
    // renew: the connection dropped or came back, so what is shown or on its way is no longer known to hold.
    return { refresh, stop, renew() { key = null; refresh(); } };
}

// Rounded up to 4 decimals, so the figure shown is never below the estimate.
const STEP = 10n ** 8n;
const feeText = (planck) => planckToPdexGrouped(((BigInt(planck) + STEP - 1n) / STEP) * STEP);

const copyAddressHtml = (address, esc, cls) => `<button type="button" class="${cls}" data-stake-action="copy-address" data-address="${esc(address)}" data-sc="SC-116">${esc(stakeCopy('SC-116'))}</button>`;
// Too little PDEX for a first stake (SC-115): what is needed, what there is, and the address to send it to. Both views draw it.
export const cannotStakeHtml = (p, esc) => `<div class="ui-panel is-warn stake-cannot">${icon('bx-error')}<div class="ui-panel-body"><p data-sc="SC-115">${esc(p.text)}</p>${copyAddressHtml(p.address, esc, 'validate-secondary')}</div></div>`;

// The words of a state without markup, for the question before signing (lib/sign-question.js).
export const stakeFeeText = (state) => (state.status === 'waiting' ? stakeCopy('SC-56a') : state.status === 'ok' ? stakeCopy('SC-56', { fee: feeText(state.fee) })
    : state.status === 'short' ? state.text : stakeCopy('SC-56b'));

export function stakeFeeHtml(state, esc) {
    const line = (id, params) => `<span data-sc="${id}">${esc(stakeCopy(id, params))}</span>`;
    if (state.status === 'waiting') return line('SC-56a');
    if (state.status === 'ok') return line('SC-56', { fee: feeText(state.fee) });
    if (state.status === 'unknown') return line('SC-56b');
    if (state.status === 'short') {
        return linePanelHtml('is-warn', 'bx-error', `<span>${esc(state.text)}</span> ${copyAddressHtml(state.fundAddress, esc, 'validate-text-btn')}`);
    }
    return '';
}

// Copy address on the short line and on SC-115: the word says so for 1500 ms. A refused copy leaves the button as it is.
export async function copyFundAddress(btn, copyText) {
    if (!copyText) return;
    try { await copyText(btn.getAttribute('data-address')); } catch (e) { return; }
    btn.textContent = 'Copied';
    setTimeout(() => { btn.textContent = stakeCopy('SC-116'); }, 1500);
}
