// What the Stake PDEX card signs (design 2026-11-22-stake-card-simple-and-
// advanced.md, sections 9 and 10.1; CEO decisions 2026-11-23).
//
// planStakeCalls turns the card's state into the list of calls, and
// buildStakeTx builds exactly that list: the review and the transaction come
// from one source (rule M6). The plan holds a call only for what changed (M7):
// an existing staker who adds PDEX signs bondExtra alone and their validators
// are not re-sent.
//
// Two or more calls go in ONE utility.batchAll, never forceBatch (finding F1,
// approved 2026-11-23). batchAll is atomic: if nominate fails after bond, the
// whole transaction reverts, so PDEX is never left staked behind no validator.
// The 394 metadata's own doc for utility.batch_all: "Send a batch of dispatch
// calls and atomically execute them. The whole transaction will rollback and
// fail if any of the calls failed." A runtime without batchAll gets a refusal,
// not a silent fall back to a non-atomic batch.
//
// Amounts are BigInt planck throughout (rule M3, finding F2); the typed string
// is parsed, never rewritten (M4). Max leaves 1 PDEX (the existential deposit,
// already kept back by the keep-alive `transferable` figure) plus 0.2 PDEX for
// about ten later fees (decision Q4).
//
// The only import is lib/tx-status.js (itself import-free), for the existing
// controller message: runs in Node tests and in the browser.

import { ERROR_COPY } from './tx-status.js';

export const PLANCK_PER_PDEX = 10n ** 12n;
const DECIMALS = 12;
// 0.2 PDEX: about ten later fees (claim, unstake, withdraw), decision Q4.
export const STAKE_FEE_RESERVE_PLANCK = 2n * 10n ** 11n;
export const STAKE_VIEW_KEY = 'pdex_stake_view_v1';

// The card's strings, by the spec's ids (section 7), verbatim. Where the spec
// gives two strings under one id ("A / B") they are a and b; SC-60t is the
// switch's title; SC-78b is the "No history yet" of SC-78; SC-161 to SC-164
// are lettered in the order the spec lists them.
export const STAKE_COPY = Object.freeze({
    'SC-01': 'Stake PDEX',
    'SC-02': 'Change only what you want. The review lists exactly what you will sign.',
    'SC-03': 'Amount to stake (PDEX)',
    'SC-03c': 'Amount to add (PDEX, optional)',
    'SC-04': 'You can stake up to {max} PDEX.',
    // Added after the spec: an account that stakes may leave the amount empty and change only its validators.
    'SC-04b': 'Leave it empty to keep your stake as it is and only change validators.',
    'SC-05': 'Max leaves 1 PDEX that must stay in the account and {reserve} PDEX for network fees.',
    'SC-11': 'You stake {amount} PDEX. It is locked while staked.',
    'SC-11b': 'You add {amount} PDEX to the {staked} PDEX you have staked.',
    'SC-12': 'It starts earning from the next era, the network\'s reward period of about {era}.',
    'SC-13': 'Unstaking takes {unbonding}. It earns nothing while it waits.',
    'SC-14': 'Rewards are added to your stake, so they earn too.',
    'SC-14b': 'Rewards are paid to this account as spendable PDEX.',
    'SC-14c': 'Rewards are paid to another account: {short}.',
    'SC-14d': 'Rewards are not being paid to any account. Set where they go in Advanced.',
    'SC-14e': 'Could not read where your rewards go. This action does not change it.',
    'SC-14f': 'The rewards change you made in Advanced is signed only from Advanced.',
    'SC-15': 'If a validator you chose is penalised, part of your stake can be cut, even while unstaking.',
    // {defer} is read from the runtime (lib/stake-how-view.js); when it cannot be read only SC-16b is said.
    'SC-16': 'The network applies a penalty {defer} eras after the offence, so stake that is unstaking is still at risk.',
    'SC-16b': 'The automatic choice skips validators penalised in the last 84 eras.',
    'SC-17': 'How it works',
    'SC-20': 'Past return',
    'SC-21': '{low}% to {high}% a year',
    'SC-21b': 'about {x}% a year',
    'SC-22': 'What these {n} validators paid per PDEX over the last 28 eras, after commission. Past rewards, not a guarantee.',
    'SC-22b': 'Last 28 eras, after commission. Not a guarantee.',
    'SC-23': 'On {amount} PDEX that was about {a} to {b} PDEX a year.',
    'SC-24a': 'No estimate: none of these validators has 7 eras of reward history yet.',
    'SC-24b': 'No estimate: reward history is still being built.',
    'SC-25': 'Each era the network places your stake behind one or a few of your validators, so your return depends on which. That is why this is a range.',
    'SC-30': '{n} validators chosen for you',
    'SC-30b': '{n} validators chosen by you',
    // Finding F3 (2026-11-27 spec): SC-30 and SC-30b for one validator.
    'SC-30s': '1 validator chosen for you',
    'SC-30bs': '1 validator chosen by you',
    'SC-30c': 'Your {n} validators',
    'SC-30cs': 'Your 1 validator',
    'SC-30d': 'Replacement: keep {k}, remove {r}, add {a}',
    'SC-31': 'Validators run the network. Your stake backs them and shares their rewards.',
    'SC-32': 'Chosen by past return, highest first, from validators that are active now, have at least 7 eras of reward history, accept new stake, take 10% commission or less with no recent raise, were not penalised in the last 84 eras, rarely miss blocks, and paid at least three quarters of the typical return. One per operator identity.',
    'SC-33': '{name}, {return}% a year, {commission}% commission (the validator\'s cut)',
    'SC-35': 'Change validators',
    'SC-36': 'Based on the 28 eras up to era {n}.',
    'SC-37': 'Only {k} validators pass every check right now, so {k} were chosen.',
    'SC-38': 'No validator passes every check right now, so none was chosen for you.',
    'SC-39': 'The validator list changed while this was open. Check the new choice, then sign.',
    'SC-39b': 'Your account changed while this was open. Check the amount and the validators, then sign.',
    'SC-40': 'This replaces your own selection of {n} validators with {m} chosen for you.',
    'SC-41': 'Replace my selection',
    'SC-42': 'Keep my selection',
    'SC-43': 'Use the automatic choice',
    'SC-50': 'Sign and stake',
    'SC-51': 'Sign and update validators',
    'SC-52': 'Sign and change rewards',
    'SC-53': 'Sign and update staking',
    'SC-55a': 'Enter an amount to continue.',
    'SC-55b': 'Nothing to sign yet. Change the amount, the validators or the rewards.',
    'SC-56': 'Network fee: about {fee} PDEX',
    'SC-56a': 'Network fee: estimating',
    'SC-56b': 'Network fee could not be read. Your wallet shows it before you approve.',
    'SC-57': 'Review what you will sign',
    'SC-60': 'Advanced',
    'SC-60b': 'Simple',
    'SC-60t': 'Choose validators, rewards and amounts yourself',
    // The advanced view (WP3): headings, the rewards group, the selection, the row values of SC-78 in
    // their parts (a to e, in the spec's order), the two control words of SC-79 and the line on the filters fold (SC-79c).
    // SC-74b is the heading while the selection is exactly the automatic choice, SC-74 once a person changed it.
    'SC-61': 'Amount',
    'SC-62': 'Rewards',
    'SC-63': 'Validators',
    'SC-64': 'What you will sign',
    'SC-65': 'Where rewards go',
    'SC-66': 'Add to my stake, so they earn too',
    'SC-67': 'Pay to this account as spendable PDEX',
    'SC-68': 'Pay to another account',
    'SC-69': 'Rewards account',
    'SC-70': 'Rewards will go to an account that is not this one. Check that you control it.',
    'SC-71': 'Enter a valid Polkadex address.',
    'SC-73': 'All validators',
    'SC-74': 'Your selection, {n} of {max}',
    'SC-74b': 'Chosen for you, {n} of {max}',
    'SC-75': 'Remove all',
    'SC-76': 'No validators selected. Add from the list, or use the automatic choice.',
    'SC-78a': '{x}% a year',
    'SC-78b': 'No history yet',
    'SC-78c': '{y}% commission',
    'SC-78d': 'own stake {z} PDEX',
    'SC-78e': '{n} stakers',
    'SC-79a': 'Past return over',
    'SC-79b': 'Highest past return',
    'SC-79c': 'Filters, {k} on',
    'SC-80a': 'Stake {amount} PDEX',
    'SC-80b': 'Add {amount} PDEX to your stake',
    'SC-80c': 'Choose {n} validators',
    'SC-80d': 'Replace your validators with these {n}',
    'SC-80e': 'Send rewards to {destination}',
    // Added after the spec: a staker's plan that adds PDEX (bondExtra) says so before signing, "also" when the plan does
    // more, then the unstaking time.
    'SC-81': 'This also stakes {amount} PDEX from your free balance.',
    'SC-81b': 'This stakes {amount} PDEX from your free balance.',
    'SC-82': 'Unstaking takes {unbonding}.',
    'SC-90': '{k} of your {n} validators are not active this era and earn nothing until they are elected.',
    'SC-91': '{k} have no reward history yet and are not in the past return figure.',
    'SC-92': '{name} paid well below the typical validator over the last 28 eras.',
    'SC-93': '{name} does not accept new stake. The network will most likely reject this, and the fee is still charged.',
    'SC-94': 'Paid less than three quarters of the typical validator, usually because a lot of PDEX is already staked with it.',
    'SC-95': 'More than 256 stakers, so rewards are paid in parts and each part needs its own Pay Out.',
    'SC-100': 'Enter an amount in PDEX, for example 250.',
    // On the card the figure is in the offer beside it (SC-102); where there is nothing to press, SC-101b gives it.
    'SC-101': 'That is more than this account can stake.',
    'SC-101b': 'The most is {max} PDEX.',
    'SC-102': 'Use {max} PDEX',
    'SC-104': 'This leaves {left} PDEX free. You need free PDEX to pay the fee when you claim rewards or unstake.',
    'SC-105': 'The smallest first stake is {min} PDEX.',
    'SC-106': 'Enter an amount to stake.',
    'SC-107': 'Choose at least one validator.',
    'SC-108': 'You can choose up to {max} validators. Remove one to add another.',
    'SC-109': 'Your account is still loading. Try again in a moment.',
    'SC-109b': 'The explorer cannot confirm yet what this account has staked, so nothing is signed from here. Close this card and open it again in a minute.',
    'SC-109c': 'Could not be read',
    'SC-110': 'Connect this account\'s wallet to stake from it.',
    'SC-111': 'Loading validators',
    'SC-112': 'Could not load the validator list.',
    'SC-113': 'Try again',
    'SC-114': 'Reward history is still being built, so past returns and some filters are not available yet.',
    'SC-115': 'Staking needs {need} PDEX free. This account has {have} PDEX. Send PDEX to this account, then open this again.',
    'SC-116': 'Copy address',
    'SC-120': 'Connect a wallet to stake PDEX.',
    'SC-121': 'This account is open read-only, so it cannot stake from here. Connect its wallet to stake.',
    'SC-122': 'Validators cannot be chosen right now, so there is nothing to sign yet.',
    'SC-123': 'Smallest stake: {min} PDEX',
    // The success card (lib/tx-status.js 'staking.bondNominate').
    'SC-130': '{amount} PDEX staked with {n} validators.',
    'SC-131': '{amount} PDEX added to your stake. Your validators are unchanged.',
    'SC-132': 'Your validators were updated: {n} chosen.',
    'SC-133': 'Rewards now go to: {destination}.',
    'SC-134': 'It starts earning from the next era (eras last {era}). Claim rewards with Pay Out on My Account.',
    'SC-140': 'Your PDEX is staked but earns nothing yet. No validators are chosen for this account.',
    'SC-141': 'Your last staking action is in block #{n}. The figures here update in a moment.',
    // My Account's button (lib/stake-refresh.js stakeButtonHtml): the label, and its line (s).
    'SC-150': 'Stake',
    'SC-150s': 'Stake PDEX and earn rewards',
    'SC-151': 'Stake more',
    'SC-151s': 'Add to your stake or change validators',
    'SC-160': '{k} of your {n} validators are not earning for you.',
    'SC-160s': '1 of your {n} validators is not earning for you.',
    'SC-161a': 'See a replacement',
    'SC-161b': 'Keep my validators',
    'SC-163a': 'Kept',
    'SC-163b': 'Removed',
    'SC-163c': 'Added',
    // The removal reasons, in the order of UNHEALTHY in lib/stake-pick.js.
    'SC-164a': 'not active this era',
    'SC-164b': '100% commission',
    'SC-164c': 'not accepting stake',
    'SC-164d': 'no reward history',
    'SC-164e': 'low return',
    'SC-164f': 'penalised recently',
    // Adding or changing validators (design 2026-11-27-nominate-more-and-my-stashes.md, section 3), verbatim. Where the
    // spec gives two strings under one id ("A / B") the second is s (singular), f (full) or b, as the spec names them.
    'NM-01': 'Add or change validators',
    'NM-02': 'Your validators',
    'NM-03': 'Add validators, remove some, or both. The review shows what stays, what goes and what is new before you sign.',
    'NM-04': 'Your validators, {n} of {max}',
    'NM-05': 'You can add {m} more.',
    'NM-05s': 'You can add 1 more.',
    'NM-07': 'The network keeps one list of validators for each account. Adding one sends your whole list again: the ones you keep and the new ones. Nothing changes for the ones you keep.',
    'NM-08': 'Active this era',
    'NM-09a': 'Remove',
    'NM-09b': 'Put back',
    'NM-09c': 'Add {name} to your validators',
    'NM-11': 'Add {a} validators. You keep all {k} you have.',
    'NM-11s': 'Add 1 validator. You keep all {k} you have.',
    'NM-13': 'This sends your full list of {n} validators in one transaction.',
    'NM-14': 'Nothing to sign yet. Add or remove a validator.',
    'NM-15': 'Remove the ones not earning',
    'NM-16': 'Removed because they are not earning for you. Put any of them back to keep it.',
    'NM-17': 'Also add PDEX or change where rewards go',
    'NM-18': 'Changes count from the next election, at the start of the next era. Until then your stake stays with your current validators.',
    'NM-19': 'Keep {k}, remove {r}, add {a}',
    'NM-20': '{n} of {max} chosen. You can add {m} more.',
    'NM-20f': '{n} of {max} chosen. That is the most the network allows.',
    'NM-21': 'This account is a validator. Choosing validators from it would stop it validating, so it is not done here.',
    'NM-21l': "To add PDEX to this validator's bond, use Bond more on your validator page.",
    'NM-30': '{a} validators added. You now have {n}.',
    'NM-30s': '1 validator added. You now have {n}.',
    'NM-31': 'Your validators were updated: {k} kept, {r} removed, {a} added.',
    'NM-40': 'Add to my validators',
    'NM-41': 'Stake with this validator',
    'NM-42': 'One of your validators',
    'NM-43': '{name} was added to your list. Review and sign to make it count.',
    'NM-44': '{name} is not added: your list is full. Remove one to add it.',
    'NM-45': 'This validator does not accept new stake.',
    'NM-46': '{name} is already one of your validators.',
    'NM-47': '{name} was added to the validators chosen for you.',
    'NM-47b': '{name} was added in place of {other}, the last of the validators chosen for you.',
    'NM-48': 'The validator list could not be loaded, so {name} was not added.',
    'NM-49': '{name} is not added: it is not in the list of validators you can choose from.',
    // The search field of the validator picker (section 2.7, strings 3.1).
    'VS-01': 'Find a validator',
    'VS-02': 'Search by name or address',
    'VS-03': '{n} validators match',
    'VS-03s': '1 validator matches',
    'VS-04': '{h} of them are outside your filters.',
    'VS-04s': '1 of them is outside your filters.',
    'VS-04o': 'It is outside your filters.',
    'VS-05': 'No validators match',
    'VS-06': 'Outside your filters, {h}',
    'VS-06c': 'These match your search but not the filters you set. Read the notes on each before you add it.',
    'VS-07': 'No validator matches "{q}". Check the spelling, or paste the full address.',
    'VS-08': 'This address is not a validator on Polkadex.',
    'VS-09': 'Clear search'
});

// Stake again with validators (issue 338): the words of the card for it, also used by lib/restake.js.
export const STAKE_AGAIN_COPY = Object.freeze({
    'RS-33': '{amount} PDEX will be staked again in the same transaction.',
    'RS-34': 'Stake again {amount} PDEX',
    'RS-50': 'Sign and stake again',
    'RS-55': 'Back to the amount'
});
export function stakeCopy(id, params = {}) {
    const t = STAKE_COPY[id] || STAKE_AGAIN_COPY[id];
    if (t == null) throw new Error(`No stake card string ${id}.`);
    return t.replace(/\{(\w+)\}/g, (m, k) => (params[k] == null ? m : String(params[k])));
}

// A past return in words, for an estimate of lib/stake-pick.js returnEstimate: SC-21, or SC-21b when both ends read the same.
export function returnFigure({ low, high }) {
    const lo = Number(low).toFixed(1), hi = Number(high).toFixed(1);
    return lo === hi ? { id: 'SC-21b', text: stakeCopy('SC-21b', { x: lo }) } : { id: 'SC-21', text: stakeCopy('SC-21', { low: lo, high: hi }) };
}

const big = (x) => {
    if (typeof x === 'bigint') return x;
    if (x == null || x === '') return 0n;
    try { return BigInt(String(x)); } catch (e) { return 0n; }
};

// Exact planck to a PDEX string: "1.5", never "1.500000000000", never rounded.
export function planckToPdexText(planck) {
    const v = big(planck);
    const neg = v < 0n;
    const abs = neg ? -v : v;
    const whole = abs / PLANCK_PER_PDEX;
    const frac = abs % PLANCK_PER_PDEX;
    const f = frac === 0n ? '' : '.' + frac.toString().padStart(DECIMALS, '0').replace(/0+$/, '');
    return `${neg ? '-' : ''}${whole}${f}`;
}

// DISPLAY ONLY (designer round 2, S6): the integer part of a planckToPdexText figure grouped by thousands, "1203.35" to
// "1,203.35". Never for maxText, the amount field, a plan line's params or anything parsed back: parseAmountPlanck
// refuses a grouped string on purpose.
export function groupPdexText(text) {
    const m = /^(-?)(\d+)(\.\d+)?$/.exec(String(text));
    return m ? `${m[1]}${m[2].replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${m[3] || ''}` : String(text);
}
// The validator list's failed line with its retry button: script.js loadStakeChoice and the preview scene draw this one markup.
export const stakeListFailedHtml = () => `<div class="stake-empty"><span data-sc="SC-112">${STAKE_COPY['SC-112']}</span> <button type="button" class="validate-secondary" data-stake-action="retry" data-sc="SC-113"><i class="bx bx-refresh" aria-hidden="true"></i>${STAKE_COPY['SC-113']}</button></div>`;
export const planckToPdexGrouped = (planck) => groupPdexText(planckToPdexText(planck));

// A typed amount to planck, or null when it is not a plain decimal PDEX
// amount: digits, optionally a dot and at most 12 more digits. No sign, no
// exponent, no separators, and no silent truncation of a 13th decimal.
const AMOUNT = /^(\d+)(?:\.(\d{1,12}))?$/;
const AMOUNT_LEADING_DOT = /^\.(\d{1,12})$/;
export function parseAmountPlanck(typed) {
    const s = String(typed == null ? '' : typed).trim();
    let m = AMOUNT.exec(s);
    if (!m) { const d = AMOUNT_LEADING_DOT.exec(s); if (d) m = [s, '0', d[1]]; }
    if (!m) return null;
    return BigInt(m[1]) * PLANCK_PER_PDEX + BigInt((m[2] || '').padEnd(DECIMALS, '0') || '0');
}

// The server sends some figures as PDEX numbers. Rounded to a micro-PDEX in
// the safe direction: down for what the account has, up for a minimum.
export function pdexNumberToPlanck(n, mode = 'floor') {
    const x = Number(n);
    if (!Number.isFinite(x) || x <= 0) return 0n;
    const micro = mode === 'ceil' ? Math.ceil(x * 1e6 - 1e-6) : Math.floor(x * 1e6);
    return BigInt(Math.max(0, micro)) * 10n ** 6n;
}

// What the account can stake on top of its stake, in planck: the server's
// keep-alive `transferable` (free minus the larger of frozen less reserved and
// the existential deposit; 0 when no fee can be paid). The route sends it as a
// PDEX number, so it is taken down to the micro-PDEX.
export function transferablePlanckOf(balance) {
    return balance ? pdexNumberToPlanck(balance.transferable, 'floor') : 0n;
}

// Max = transferable minus the fee reserve, never below zero (M3).
export function stakeMaxPlanck({ transferablePlanck, feeReservePlanck = STAKE_FEE_RESERVE_PLANCK }) {
    const t = big(transferablePlanck), r = big(feeReservePlanck);
    return t > r ? t - r : 0n;
}

// The amount check (design 10.1). Never returns a corrected string: the field
// keeps what was typed (M4).
//   empty        nothing typed (or 0 where the amount is optional)
//   invalid      not a plain PDEX amount, or 0 where an amount is required
//   over         more than the account can stake and still pay this fee
//   below-min    a first stake under the chain's minimum
//   low-reserve  payable, but above Max: less than the reserve stays free
//   ok
export function stakeAmountCheck({ typed, transferablePlanck, feeReservePlanck = STAKE_FEE_RESERVE_PLANCK, feeFloorPlanck = 0n, minStakePlanck = 0n, hasBond = false, optional = false }) {
    const transferable = big(transferablePlanck);
    const maxPlanck = stakeMaxPlanck({ transferablePlanck: transferable, feeReservePlanck });
    const minPlanck = big(minStakePlanck);
    const out = (code, planck = null) => ({ code, planck, maxPlanck, minPlanck,
        leftPlanck: planck == null ? null : (transferable > planck ? transferable - planck : 0n) });
    const s = String(typed == null ? '' : typed).trim();
    if (s === '') return out('empty');
    const planck = parseAmountPlanck(s);
    if (planck == null) return out('invalid');
    if (planck === 0n) return out(optional ? 'empty' : 'invalid', 0n);
    if (planck + big(feeFloorPlanck) > transferable) return out('over', planck);
    if (!hasBond && minPlanck > 0n && planck < minPlanck) return out('below-min', planck);
    if (planck > maxPlanck) return out('low-reserve', planck);
    return out('ok', planck);
}

// The message the existing modal shows for a check, or null (ok, low-reserve,
// and an empty optional amount sign as they are; the amber SC-104 line for
// low-reserve is rendered by the simple view, WP2).
export function stakeAmountMessage(check, { optional = false } = {}) {
    if (!check) return null;
    if (check.code === 'invalid') return stakeCopy('SC-100');
    if (check.code === 'over') return `${stakeCopy('SC-101')} ${stakeCopy('SC-101b', { max: planckToPdexGrouped(check.maxPlanck) })}`;
    if (check.code === 'below-min') return stakeCopy('SC-105', { min: planckToPdexGrouped(check.minPlanck) });
    if (check.code === 'empty' && !optional) return stakeCopy('SC-106');
    return null;
}

// Rewards destinations: { kind: 'staked' | 'stash' | 'account', account }.
// 'current' (or null) means "leave it as it is".
const PAYEE_KINDS = new Set(['staked', 'stash', 'account']);
function normPayee(p) {
    if (p == null || p === 'current') return null;
    const kind = typeof p === 'string' ? p : p.kind;
    if (!PAYEE_KINDS.has(kind)) return null;
    return kind === 'account' ? { kind, account: String((p && p.account) || '') } : { kind };
}
// The {destination} of SC-80e: words from the spec's own strings ("your
// stake", SC-80b and SC-14; "this account", SC-14b) or the address itself.
function destinationText(p) {
    if (p.kind === 'staked') return 'your stake';
    if (p.kind === 'stash') return 'this account';
    return p.account;
}
const samePayee = (a, b, same) => !!a && !!b && a.kind === b.kind && (a.kind !== 'account' || same(a.account, b.account));

export function payeeArg(p) {
    const n = normPayee(p);
    if (!n) throw new Error('Rewards destination is not set.');
    if (n.kind === 'staked') return 'Staked';
    if (n.kind === 'stash') return 'Stash';
    if (!n.account) throw new Error('Rewards to another account need that account\'s address.');
    return { Account: n.account };
}

// What a nominate changes (design 2026-11-27, rule V1): kept in the on-chain order, removed, and added in the order
// added. Each list counts an account once, however it is encoded (same decides; the card passes sameKey). Display only:
// the call still sends the selection as it is (planStakeCalls).
export function nominationDiff(current = [], next = [], same = (a, b) => a === b) {
    const once = (list) => { const out = []; for (const a of list || []) if (!out.some(x => same(x, String(a)))) out.push(String(a)); return out; };
    const cur = once(current), nxt = once(next);
    const has = (list, a) => list.some(b => same(a, b));
    return { kept: cur.filter(a => has(nxt, a)), removed: cur.filter(a => !has(nxt, a)), added: nxt.filter(b => !has(cur, b)) };
}

// The review lines for a nominate (design 2026-11-27, section 2.4), from its diff: added only, NM-11 (NM-11s for one)
// then NM-13; any removed, SC-30d then NM-13; no validators before (a first stake, or a stake with none), SC-80c.
export function nominateLines(diff) {
    const k = diff.kept.length, r = diff.removed.length, a = diff.added.length, n = k + a;
    if (!k && !r) return [{ id: 'SC-80c', params: { n } }];
    const head = r ? { id: 'SC-30d', params: { k, r, a } } : a === 1 ? { id: 'NM-11s', params: { k } } : { id: 'NM-11', params: { a, k } };
    return [head, { id: 'NM-13', params: { n } }];
}

function sameSet(a, b, same) {
    if (a.length !== b.length) return false;
    return a.every(x => b.some(y => same(x, y))) && b.every(y => a.some(x => same(x, y)));
}

// The plan (design 10.1). Order: bond or bondExtra, setPayee, nominate.
//   hasBond         the account already has a stake
//   amountPlanck    BigInt, 0n or null for none
//   currentTargets  the validators nominated on chain now
//   targets         the selection
//   currentPayee    where rewards go now (null when unknown)
//   payee           where they should go; 'current' or null leaves it
//   maxTargets      the chain's nominations quota
//   same            address comparison (SS58 prefixes differ), default ===
//   controllerDiffers  the stash's controller is another account: nominate
//                   and setPayee must be signed by the controller (394
//                   metadata), so a plan holding either is refused here
//                   rather than failing NotController on chain for a fee
//   stashDiffers    the account is only a controller (the ledger under its
//                   key belongs to another stash): bond and bondExtra must be
//                   signed by the stash, so a plan holding either is refused
//                   rather than failing NotStash for a fee
//   validating      the stash is in Staking.Validators (true), is not (false), the read failed (null), or was not
//                   asked (undefined: a first stake, which cannot be a validator). On this runtime nominate takes
//                   the stash out of Validators, so a plan holding nominate from a stake that validates is refused
//                   ('validating', NM-21), and one whose read failed too ('validating-unknown', SC-109b): rule V6,
//                   finding F1 of the 2026-11-27 spec. Plans without nominate are not affected.
//   isAddress       the check a rewards account must pass (the card passes the SS58 88 check of
//                   lib/wallet-safety.js); one that fails plans nothing (problem 'payee-invalid'),
//                   so payeeArg never builds an account the user did not get right; with no
//                   check given, every rewards account is refused (fail closed)
// currentPayee null (or 'failed') while a change of destination is asked for means the setting
// could not be read: setPayee would replace it unseen, so nothing is planned ('payee-unknown').
// hasBond null means the stake could not be read: bond would fail with
// AlreadyBonded on a staked account and bondExtra with NotStash on an
// unstaked one, each for a fee, so nothing is planned (problem
// 'bonded-unknown').
// Returns { calls, lines, primary, problems }, and diff (nominationDiff) when nominate is planned. Any problem
// empties `calls`, so nothing is signed; empty calls means an inactive primary.
//   rebondPlanck    stake again (issue 338): given at all, the plan is exactly rebond(value) then nominate(targets), or it
//                   is nothing. Never with bond, bondExtra or setPayee, never over validators there are, never with a
//                   missing or zero amount, and only once the stash is known not to validate.
export function planStakeCalls({ hasBond = false, amountPlanck = null, currentTargets = [], targets = [], currentPayee = null, payee = 'current', maxTargets = null, same = (a, b) => a === b, controllerDiffers = false, stashDiffers = false, isAddress = () => false, validating = undefined, rebondPlanck = undefined } = {}) {
    if (hasBond == null) return { calls: [], lines: [], primary: null, problems: ['bonded-unknown'] };
    if (rebondPlanck !== undefined) return planRebondNominate({ hasBond, amountPlanck, currentTargets, targets, payee, maxTargets, same, controllerDiffers, stashDiffers, validating, rebondPlanck });
    const amount = big(amountPlanck);
    const cur = (currentTargets || []).map(String);
    const next = [];
    for (const t of targets || []) if (!next.some(x => same(x, String(t)))) next.push(String(t));
    const problems = [];
    const calls = [];
    const lines = [];
    const wantPayee = normPayee(payee);
    if (wantPayee && wantPayee.kind === 'account') {
        wantPayee.account = wantPayee.account.trim();
        if (!isAddress(wantPayee.account)) problems.push('payee-invalid');
    }
    let nominateChanged;

    if (!hasBond) {
        if (amount <= 0n) problems.push('amount-required');
        const firstPayee = wantPayee || { kind: 'staked' };
        calls.push({ kind: 'bond', args: { value: amount.toString(), payee: firstPayee } });
        lines.push({ id: 'SC-80a', params: { amount: planckToPdexText(amount) } });
        // The bond carries the destination: one other than the default is a line of its own (5.2).
        if (firstPayee.kind !== 'staked') lines.push({ id: 'SC-80e', params: { destination: destinationText(firstPayee) } });
        nominateChanged = true;
    } else {
        if (amount > 0n) {
            calls.push({ kind: 'bondExtra', args: { value: amount.toString() } });
            lines.push({ id: 'SC-80b', params: { amount: planckToPdexText(amount) } });
        }
        if (wantPayee && (currentPayee == null || currentPayee === 'failed')) problems.push('payee-unknown');
        else if (wantPayee && !samePayee(wantPayee, normPayee(currentPayee), same)) {
            calls.push({ kind: 'setPayee', args: { payee: wantPayee } });
            lines.push({ id: 'SC-80e', params: { destination: destinationText(wantPayee) } });
        }
        nominateChanged = !sameSet(cur, next, same);
    }
    if (!next.length) problems.push('no-validators');
    if (maxTargets != null && Number(maxTargets) > 0 && next.length > Number(maxTargets)) problems.push('too-many');
    let diff = null;
    if (nominateChanged && next.length) {
        calls.push({ kind: 'nominate', args: { targets: next.slice() } });
        lines.push({ id: hasBond && cur.length ? 'SC-80d' : 'SC-80c', params: { n: next.length } });
        diff = nominationDiff(hasBond ? cur : [], next, same);
    }
    if (hasBond && diff && validating === true) problems.push('validating');
    else if (hasBond && diff && validating === null) problems.push('validating-unknown');
    if (controllerDiffers && calls.some(c => c.kind === 'nominate' || c.kind === 'setPayee')) problems.push('not-controller');
    if (stashDiffers && calls.some(c => c.kind === 'bond' || c.kind === 'bondExtra')) problems.push('not-stash');
    if (problems.length) return { calls: [], lines: [], primary: null, problems };
    const kinds = new Set(calls.map(c => c.kind));
    let primary = null;
    if (kinds.has('bond') || kinds.has('bondExtra')) primary = 'SC-50';
    else if (kinds.size === 1 && kinds.has('nominate')) primary = 'SC-51';
    else if (kinds.size === 1 && kinds.has('setPayee')) primary = 'SC-52';
    else if (kinds.size > 1) primary = 'SC-53';
    return diff ? { calls, lines, primary, problems, diff } : { calls, lines, primary, problems };
}

// rebond comes first: nominate checks the active bond (MinNominatorBond), which rebond has just raised.
function planRebondNominate({ hasBond, amountPlanck, currentTargets, targets, payee, maxTargets, same, controllerDiffers, stashDiffers, validating, rebondPlanck }) {
    const problems = [], next = [];
    let value = 0n;
    try { value = BigInt(rebondPlanck); } catch (e) { value = 0n; }
    for (const x of targets || []) if (!next.some(y => same(y, String(x)))) next.push(String(x));
    if (value <= 0n) problems.push('rebond-amount');
    if (!hasBond || big(amountPlanck) > 0n || normPayee(payee) || (currentTargets || []).length) problems.push('rebond-alone');
    if (!next.length) problems.push('no-validators');
    if (maxTargets != null && Number(maxTargets) > 0 && next.length > Number(maxTargets)) problems.push('too-many');
    if (validating !== false) problems.push(validating === true ? 'validating' : 'validating-unknown');
    if (controllerDiffers) problems.push('not-controller');
    if (stashDiffers) problems.push('not-stash');
    if (problems.length) return { calls: [], lines: [], primary: null, problems };
    return { calls: [{ kind: 'rebond', args: { value: value.toString() } }, { kind: 'nominate', args: { targets: next } }],
        lines: [{ id: 'RS-34', params: { amount: planckToPdexText(value) } }, { id: 'SC-80c', params: { n: next.length } }],
        primary: 'RS-50', problems, diff: nominationDiff([], next, same) };
}

// The account's stake could not be read, or the bonded state is not settled: SC-109b (fidelity review ruling c).
// SC-109 stays only for an account with no data at all.
export const STAKE_NOT_LOADED = STAKE_COPY['SC-109b'];
// staking.ledgerRead when the page cannot tell bonded from unbonded (lib/stake-refresh.js: a read failed after a
// stake was withdrawn, or the core gave up on it). The figures stay on the page, marked "May be behind", but nothing
// is signed (bond fails AlreadyBonded on a bonded account, bondExtra NotStash on an unbonded one), as for 'failed',
// until a successful chain or server read replaces them.
export const LEDGER_UNSETTLED = 'unsettled';

// The message for a plan that cannot be signed, or for an empty one.
export function planProblemMessage(plan, { maxTargets = null } = {}) {
    const p = (plan && plan.problems) || [];
    if (p.includes('bonded-unknown')) return STAKE_NOT_LOADED;
    if (p.includes('validating')) return stakeCopy('NM-21');
    if (p.includes('validating-unknown')) return STAKE_NOT_LOADED;
    if (p.includes('not-controller')) return ERROR_COPY['staking.NotController'];
    if (p.includes('not-stash')) return ERROR_COPY['staking.NotStash'];
    if (p.includes('rebond-amount') || p.includes('rebond-alone')) return STAKE_NOT_LOADED;
    if (p.includes('payee-unknown')) return stakeCopy('SC-14e');
    if (p.includes('amount-required')) return stakeCopy('SC-106');
    if (p.includes('no-validators')) return stakeCopy('SC-107');
    if (p.includes('too-many')) return stakeCopy('SC-108', { max: maxTargets });
    if (p.includes('payee-invalid')) return stakeCopy('SC-71');
    if (!plan || !plan.calls || !plan.calls.length) return stakeCopy('SC-55b');
    return null;
}

// The success card's params (lib/tx-status.js 'staking.bondNominate') from
// what the plan signs, never from the form: amount only with bond or
// bondExtra, n only with nominate, destination only with setPayee. An
// add-only plan has no n, so the card never says validators were nominated.
// first: the plan is a first stake (SC-80a), the one case for SC-130.
// Staking.Validators for the stash, read fresh from the chain (rule V6): true when it validates, false when it does
// not, null when the read failed or the api cannot answer. The entry is a value with a default, so its stored size
// tells presence (as lib/validator-delegate-chain.js reads it).
export async function readStashValidating(api, stash) {
    try {
        const v = api && api.query && api.query.staking && api.query.staking.validators;
        if (!v || typeof v.size !== 'function') return null;
        const n = Number(String(await v.size(String(stash))));
        return Number.isFinite(n) ? n > 0 : null;
    } catch (e) {
        return null;
    }
}

// Who must sign what (394 metadata), from the /api/wallet staking block:
// controllerDiffers when Staking.Bonded names another account (nominate,
// setPayee, chill and unbond fail NotController from the stash); stashDiffers
// when the account has no Bonded entry but a ledger under its key, so it is
// only a controller (bond and bondExtra fail NotStash from it). controller
// undefined (an older payload) claims neither.
export function signerRoles(staking, address, same = (a, b) => a === b) {
    const s = staking || {};
    return {
        controllerDiffers: !!(s.controller && !same(s.controller, address)),
        stashDiffers: s.controller === null && s.ledgerRead !== 'failed' && Number(s.totalStaked) > 0
    };
}

// The card's plan from the wallet payload and the form, for the view (what it
// shows and whether the primary is active) and for submitStakeTx (what is
// signed): one function, so the review and the transaction cannot differ.
//   typed      the amount as typed      targets   the selection (addresses)
//   connected  the wallet's account     payee     'current' (the simple view), or the advanced choice
//   currentPayee  where rewards go now (null when unread)   isAddress  the rewards account check
// Returns { message, kind, check, plan, hasBond }: message is the refusal
// ('account', 'amount' or 'plan' in kind), null when the plan can be signed.
//   validating  Staking.Validators for the stash (planStakeCalls), read by the card
//   again       stake again (issue 338): { planck, refusal }, from the card. The amount field does not count then; refusal is
//               the card's reason to sign nothing (lib/stake-card-view.js againRefusal), or null
export function stakeFormPlan(data, { typed = '', targets = [], maxTargets = null, same = (a, b) => a === b, connected = null, feeFloorPlanck = 0n, payee = 'current', currentPayee = null, isAddress, validating = undefined, again = null } = {}) {
    const out = (kind, message, rest = {}) => ({ kind, message, check: null, plan: null, hasBond: null, ...rest });
    if (!data) return out('account', STAKE_COPY['SC-109']);
    if (!same(connected, data.address)) return out('account', STAKE_COPY['SC-110']);
    const st = data.staking || {};
    if (st.ledgerRead === 'failed' || st.ledgerRead === LEDGER_UNSETTLED) return out('account', STAKE_COPY['SC-109b']);
    const hasBond = (Number(st.totalStaked) || 0) > 0;
    const check = stakeAmountCheck({ typed: again ? '' : typed, transferablePlanck: transferablePlanckOf(data.balance), feeReservePlanck: STAKE_FEE_RESERVE_PLANCK,
        feeFloorPlanck, minStakePlanck: pdexNumberToPlanck(data.network && data.network.minStake, 'ceil'), hasBond, optional: hasBond });
    const roles = signerRoles(st, data.address, same);
    const plan = planStakeCalls({ hasBond, amountPlanck: check.planck, currentTargets: (st.nominating || []).map(v => v.address), targets,
        maxTargets, same, payee, currentPayee, validating, ...(isAddress ? { isAddress } : {}), ...roles, ...(again ? { rebondPlanck: again.planck == null ? null : again.planck } : {}) });
    if (again && again.refusal) return out('plan', again.refusal, { check, hasBond });
    const amountMsg = stakeAmountMessage(check, { optional: hasBond });
    if (amountMsg) return out('amount', amountMsg, { check, plan, hasBond });
    const planMsg = planProblemMessage(plan, { maxTargets });
    return { kind: planMsg ? 'plan' : null, message: planMsg, check, plan, hasBond };
}

export function stakeResultParams(plan, { eraText = null } = {}) {
    const line = (ids) => ((plan && plan.lines) || []).find(l => ids.includes(l.id));
    const a = line(['SC-80a', 'SC-80b', 'RS-34']);
    const n = line(['SC-80c', 'SC-80d']);
    const d = line(['SC-80e']);
    const params = { amount: a ? a.params.amount : null, n: n ? n.params.n : null, destination: d ? d.params.destination : null, first: !!line(['SC-80a']), eraText };
    // Carry only counts from the reviewed selection, never the validator addresses.
    if (n?.id === 'SC-80d' && plan.diff) {
        const { kept, removed, added } = plan.diff;
        params.nomination = { kept: kept.length, removed: removed.length, added: added.length };
    }
    return params;
}

// The plan's calls through the api's own decorated extrinsics, one per entry,
// in order. staking.bond is (value, payee) on 392 to 394; a legacy runtime
// with (controller, value, payee) gets the stash as controller.
export function stakeCalls(api, plan, { stash } = {}) {
    return ((plan && plan.calls) || []).map((c) => {
        if (c.kind === 'bond') {
            const n = api.tx.staking.bond.meta && api.tx.staking.bond.meta.args ? api.tx.staking.bond.meta.args.length : 2;
            return n >= 3 ? api.tx.staking.bond(stash, c.args.value, payeeArg(c.args.payee)) : api.tx.staking.bond(c.args.value, payeeArg(c.args.payee));
        }
        if (c.kind === 'bondExtra') return api.tx.staking.bondExtra(c.args.value);
        if (c.kind === 'rebond') return api.tx.staking.rebond(c.args.value);
        if (c.kind === 'setPayee') return api.tx.staking.setPayee(payeeArg(c.args.payee));
        if (c.kind === 'nominate') return api.tx.staking.nominate(c.args.targets.slice());
        if (c.kind === 'chill') return api.tx.staking.chill();
        if (c.kind === 'unbond') return api.tx.staking.unbond(c.args.value);
        throw new Error(`Unknown stake call ${c.kind}.`);
    });
}

// One call bare; two or more in one atomic utility.batchAll (F1).
export function buildStakeTx(api, plan, opts = {}) {
    const calls = stakeCalls(api, plan, opts);
    if (!calls.length) throw new Error(stakeCopy('SC-55b'));
    if (calls.length === 1) return calls[0];
    if (!(api.tx.utility && typeof api.tx.utility.batchAll === 'function')) throw new Error('This runtime has no utility.batchAll; do the steps one at a time from your wallet app.');
    return api.tx.utility.batchAll(calls);
}

// The Unstake modal's full unstake: chill, then unbond the whole active stake,
// built by buildStakeTx in one atomic utility.batchAll. Under forceBatch a
// failed unbond (too many unlocking chunks, say) would leave the chill
// standing: the account stops nominating and earns nothing, the PDEX stays
// bonded, and the fee is paid. chill comes first because unbond to zero while
// still nominating fails InsufficientBond. Both are controller calls (394).
export function planFullUnbond(planck) {
    return { calls: [{ kind: 'chill', args: {} }, { kind: 'unbond', args: { value: String(planck) } }], lines: [], primary: null, problems: [] };
}

// The remembered view: 'simple' or 'advanced'; anything else, a missing
// store or a throwing one reads as 'simple'. Nothing else is stored.
export function loadStakeView(storage) {
    try {
        const v = storage && storage.getItem(STAKE_VIEW_KEY);
        return v === 'advanced' ? 'advanced' : 'simple';
    } catch (e) {
        return 'simple';
    }
}
export function saveStakeView(storage, view) {
    try {
        if (!storage) return false;
        storage.setItem(STAKE_VIEW_KEY, view === 'advanced' ? 'advanced' : 'simple');
        return true;
    } catch (e) {
        return false;
    }
}
