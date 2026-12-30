// The question before a transaction that has no review of its own: clear identity, vote on a motion, close a motion, second a
// proposal, remove a proxy. The copy, and the one place that asks it (lib/confirm-dialog.js draws it).
//
// The answer comes later, and the page goes on meanwhile. So the caller takes the wallet and the session revision before it
// asks and hands both to submitSignedTx, which refuses once either changed. On top of that a question is a No when its page
// was left or its wallet changed (script.js closes it), and when the page knows by the time of a Yes that the item is gone.
// Tested in test/sign-question.test.js.

import { createConfirmDialog } from './confirm-dialog.js';
import { WALLET_CHANGED_STALE } from './tx-submit.js';
import { plural } from './relative-time.js';
import { estimateFee, stakeFeeText } from './stake-fee.js';
import { planckToPdexGrouped } from './stake-plan.js';
import { withinTime } from './sign-wait.js';
import { identityDeposits, proxyReturned } from './sign-question-money.js';
export { motionOutcome } from './sign-question-money.js';

export const QUESTION_READ_MS = 10_000;   // the longest a line of an open question says that it is being read
// A multisig: the signer chosen in its own review pays, so there is no figure here (the words of lib/multisig-view.js).
const MULTISIG_FEE = 'The signer pays the fee and any refundable multisig deposit.';

// ── the words: { title, confirmLabel, lines } ──
// A line is a text, or { text, read(api) }: read gives the text with its figures, or null when they are not known.
// multisig: the call runs inside multisig.as_multi, which charges its signer whatever the call itself says about its fee.

const IDENTITY_BACK = 'Your identity deposit and any sub-account deposits are returned in the same transaction.';
async function identityBack(api, address) {
    const d = await identityDeposits(api, address), pdex = planckToPdexGrouped;
    if (!d) return null;
    return `${pdex(d.identity + d.subs)} PDEX is returned in the same transaction: your identity deposit${d.subs > 0n ? ` of ${pdex(d.identity)} PDEX and ${pdex(d.subs)} PDEX for your sub-accounts` : ''}.`;
}
export const clearIdentityQuestion = ({ address = '' } = {}) => ({
    title: 'Clear your identity?', confirmLabel: 'Clear identity',
    lines: ['This removes your on-chain name and details, and any sub-accounts.',
        address ? { text: IDENTITY_BACK, read: (api) => identityBack(api, address) } : IDENTITY_BACK,
        'You can set a new identity later. That reserves a new deposit.']
});

// body: 'council' or 'technical committee'
export function motionVoteQuestion({ body, idx, aye, multisig = false }) {
    const side = aye ? 'Aye' : 'Nay';
    return { title: `Vote ${side} on ${body} motion #${idx}?`, confirmLabel: `Vote ${side}`,
        lines: ['Your vote is recorded on chain and is public.',
            'You can change it while the motion is open.' + (multisig ? '' : ' The first vote on a motion is free: the network fee is returned in the same transaction. A change of vote costs the fee.'),
            'No PDEX is locked. A vote does not run the motion: a member must close it.'] };
}

// outcome: 'passed' or 'failed' when the page is sure (motionOutcome in lib/sign-question-money.js), else both are said.
const closeLines = (outcome, multisig) => {
    if (outcome === 'passed') return ['It passed. The proposed call runs at once' + (multisig ? '.' : ' and you pay the fee for running it.')];
    if (outcome === 'failed') return ['It did not pass. Nothing runs' + (multisig ? '.' : ', and the network fee is returned in the same transaction.')];
    return ['If it passed, the proposed call runs at once' + (multisig ? '.' : ' and you pay the fee for running it.'),
        'If it did not pass, nothing runs' + (multisig ? '.' : ' and the network fee is waived.')];
};
export const motionCloseQuestion = ({ body, idx, outcome = null, multisig = false }) => ({
    title: `Close ${body} motion #${idx}?`, confirmLabel: 'Close motion',
    lines: ['This ends the vote. A closed motion cannot be reopened.', ...closeLines(outcome, multisig)]
});

// deposit: in PDEX as the page has it; pdex(n): the page's own format. An amount that is not a plain number above 0, or that
// the format rounds to nothing, is not shown.
export function secondQuestion({ idx, deposit, pdex }) {
    const amount = /^\d+(\.\d+)?$/.test(String(deposit)) ? pdex(Number(deposit)) : '';
    return { title: `Second public proposal #${idx}?`, confirmLabel: 'Second',
        lines: [/[1-9]/.test(amount) ? `This reserves ${amount} PDEX from your account, the same deposit as the proposer.` : 'This reserves a deposit equal to the proposer\'s.',
            'You get it back when the proposal becomes a referendum. There is no fixed date.',
            'You lose it if the proposal is cancelled or blacklisted.',
            'A second cannot be withdrawn.'] };
}

const PROXY_BACK = 'The deposit for this proxy is returned.';
async function proxyBack(api, owner) {
    const back = await proxyReturned(api, owner);
    return back && `${planckToPdexGrouped(back)} PDEX of your proxy deposit is returned in the same transaction.`;
}
// address: the proxy, short, as in its row. owner: the account whose deposit is read when the question opens. The delay is named because one delegate can have the same type at two delays.
export const removeProxyQuestion = ({ address, type, delay, owner = '' }) => ({
    title: `Remove ${type} proxy?`, confirmLabel: 'Remove proxy',
    lines: [`${address} can no longer act for your account as ${/^[aeiou]/i.test(type) ? 'an' : 'a'} ${type} proxy.`,
        ...(delay > 0 ? [`This is the entry with a delay of ${plural(delay, 'block')}.`] : []),
        owner ? { text: PROXY_BACK, read: (api) => proxyBack(api, owner) } : PROXY_BACK,
        'To undo this, add the proxy again.']
});

// ── what the page knows by now: why nothing can be signed any more, or '' (also when its data is not loaded) ──
// page: what the page of the item says itself (over in lib/gov-detail-view.js).

export function motionGone({ motions, members, hash, idx, mine, page }) {
    const m = Array.isArray(motions) ? motions.find((x) => x && x.hash === hash) || { index: -1 } : null;
    if (page === 'closed' || (m && m.index != null && Number(m.index) !== idx)) return 'This motion is no longer open. Nothing was signed.';
    const seat = Array.isArray(members) && members.length ? members.some((x) => x && mine(x)) : true;
    return page === 'seat' || !seat ? 'Your wallet no longer holds a seat. Nothing was signed.' : '';
}

export const proposalGone = ({ proposals, idx, page }) => (
    page === 'closed' || (Array.isArray(proposals) && !proposals.some((p) => p && Number(p.index) === Number(idx)))
        ? 'This proposal is no longer open for seconds. Nothing was signed.' : '');

// The button of a proxy's row, also after the list was drawn again; and its absence from a list that did load.
export const proxyButton = (btn) => '.proxy-remove-btn' + ['data-delegate', 'data-proxy-type', 'data-delay'].map((k) => `[${k}=${JSON.stringify(btn.getAttribute(k) || '')}]`).join('');
export const proxyGone = (list, button) => (list && list.querySelector('.proxy-table, .ui-empty') && !list.querySelector(button)
    ? 'This proxy is already removed. Nothing was signed.' : '');

// ── asking ──

/**
 * page()      the count of route changes; wallet() the revision of the wallet session; notice(text) a neutral notice
 * api() the node connection; multisig(address) is another account the payer
 * ask(question, { hold, button, gone, error, fee, payer }) -> Promise<boolean>. One question is open at a time: a second caller gets No.
 *   hold      the hold of the click (lib/close-control.js). Nothing is signed while the question is open, so it is let go,
 *             the page can be left, and it is taken again for a Yes
 *   button    a selector for the button pressed, for the focus after a redraw
 *   gone()    one of the checks above. Only what was not so before the question counts: a list that never had the item is old
 *   error     where the action shows its errors, for a wallet that changed; the notice when left out
 *   fee(api)  builds the call that a Yes signs, for payer. Its fee is a line of the question, read after it opened: it holds
 *             nothing back, and submitSignedTx checks the fee again itself
 * ask.close() closes an open question as a No.
 */
export function createSignQuestion({ doc, page, wallet, notice, api = () => null, multisig = () => false, estimate = estimateFee, timeoutMs = QUESTION_READ_MS }) {
    let open = null, closed = false;
    // One read for a line: after the question is drawn, within the time, and only for the connection it started on.
    const read = (f, otherwise) => {
        const node = api();
        return Promise.resolve().then(() => (node ? withinTime(Promise.resolve(f(node)), timeoutMs) : null))
            .then((x) => (x != null && api() === node ? x : otherwise), () => otherwise);
    };
    const feeLine = (fee, payer) => (multisig(payer) ? MULTISIG_FEE : { text: stakeFeeText({ status: 'waiting' }),
        later: read(async (node) => estimate(node, await fee(node), payer), { status: 'unknown' }).then(stakeFeeText) });
    async function ask({ title, confirmLabel, lines }, { hold = null, button = '', gone = () => '', error = notice, fee = null, payer = null } = {}) {
        if (open) return false;
        const at = page(), session = wallet(), before = gone();
        open = createConfirmDialog(doc, { title, confirmLabel, cancelLabel: 'Cancel', singleClicks: true });
        closed = false;
        if (hold) hold.end();
        const drawn = lines.map((x) => (x && x.read ? { text: x.text, later: read(x.read, null) } : x)).concat(fee ? [feeLine(fee, payer)] : []);
        let yes = false;
        try { yes = await open(drawn, { refocus: () => { const b = button && doc.querySelector(button); if (b) b.focus(); } }); } finally { open = null; }
        if ((yes || closed) && session !== wallet()) { error(WALLET_CHANGED_STALE); return false; }
        if (!yes || at !== page()) return false;
        const now = gone();
        if (now && now !== before) { notice(now); return false; }
        if (hold) hold.take();
        return true;
    }
    ask.close = () => { if (open) { closed = true; open.close(); } };
    return ask;
}
