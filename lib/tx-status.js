// Transaction status: what stage a submission is in, what went wrong, and what
// to tell the user. Feeds the in-page status card (lib/tx-status-card.js) that
// replaced the browser alert() popups, and the council motion cards.
//
// WHY THIS EXISTS (Oct 2026)
//
// After tabling a council motion the CEO got the popup "Propose
// treasury.rejectProposal(#72) was included on-chain." and could not tell what
// it meant. The old helper also:
//   - reported success at InBlock and unsubscribed, so Finalized was never seen;
//   - read only result.dispatchError, so a utility.forceBatch with a failed item
//     (stake + nominate, payout) and a council motion whose inner call failed
//     (council.Executed with an Err result) both reported success;
//   - printed section.name for module errors and toString() for everything
//     else, so Token and Arithmetic errors (what modern FRAME returns for "not
//     enough balance") reached the user as raw text.
//
// Everything here is pure: no DOM, no chain connection, no imports. Chain
// objects are read through the few duck-typed properties polkadot-js exposes
// (isModule, asToken, type, ...), so test/tx-status.test.js drives it with
// plain fakes. Nothing returned for display may contain a hex blob: every
// string goes through sanitize().

export const BUTTON_STAGE_TEXT = Object.freeze({
    signing: 'Waiting for wallet', broadcast: 'Broadcasting', inBlock: 'In block', finalized: 'Finalized'
});

// unconfirmed: included with clean events, then the node link dropped (or
// FinalityTimeout) before Finalized; neutral, never red. waiting: sent but not
// in a block within PRE_INBLOCK_CAP_MS; neutral, the explorer stops watching.
// confirmed: the status updates stopped, then a chain check saw the effect
// (lib/tx-submit.js watchdog). processed: the account nonce moved past the
// transaction but its effect was not seen; neutral, "check your account".
// unverified: the action's chain check saw a state that does not prove the
// effect (a treasury spend gone without a Paid event, #72); neutral, look the
// transaction up.
const CARD_STAGES = ['signing', 'broadcast', 'inBlock', 'finalized', 'failed', 'cancelled', 'stalled', 'unconfirmed', 'waiting', 'notice', 'confirmed', 'processed', 'unverified'];

// polkadot-js ExtrinsicStatus.type -> stage. Retracted is deliberately NOT a
// failure: the block was reorganised away and the transaction is back in the
// pool, so an InBlock and Finalized normally follow. Marking it failed would
// flip the card to red and then back to green.
const STATUS_STAGE = {
    Future: 'broadcast', Ready: 'broadcast', Broadcast: 'broadcast', Retracted: 'broadcast',
    InBlock: 'inBlock', Finalized: 'finalized',
    Dropped: 'failed', Invalid: 'failed', Usurped: 'failed', FinalityTimeout: 'failed'
};

export const STATUS_FAILURE_TEXT = Object.freeze({
    Dropped: 'One node dropped this transaction before it was in a block. Another node may still hold it, so it can still go through in the next few minutes. Check your account page before you send it again.',
    Usurped: 'One node replaced this transaction with another one from your account. Only one of the two can go through, usually the newer one. Check your account page before you send anything again.',
    Invalid: 'One node marked this transaction as invalid before it was in a block. Another node may still hold it, so it can still go through in the next few minutes. Check your account page before you send it again.',
    FinalityTimeout: 'The block with this transaction was not finalized in time. Check your account page before sending it again.'
});

export function stageOf(status) {
    if (status == null || status === 'signing') return 'signing';
    if (typeof status === 'string') return CARD_STAGES.includes(status) ? status : (STATUS_STAGE[status] || 'broadcast');
    const type = status.type || (status.isFinalized ? 'Finalized' : status.isInBlock ? 'InBlock' : '');
    return STATUS_STAGE[type] || 'broadcast';
}

// Never show a hex dump: hashes, call data and encoded errors mean nothing to
// a reader and look like a crash.
const HEX_BLOB = /0x[0-9a-fA-F]{12,}/g;
export const sanitize = (s) => String(s == null ? '' : s).replace(HEX_BLOB, '[data]');

export function shortAddress(a) {
    const s = String(a || '');
    return s.length > 12 ? `${s.slice(0, 6)}...${s.slice(-4)}` : s;
}

// Planck (12 decimals) to a short PDEX string. BigInt so u128 values survive.
export function formatPlanck(planck, decimals = 12, maxFrac = 4) {
    if (planck == null || planck === '') return null;
    let v;
    try { v = BigInt(String(planck).replace(/,/g, '')); } catch (_) { return null; }
    const neg = v < 0n; if (neg) v = -v;
    const base = 10n ** BigInt(decimals);
    const int = (v / base).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const frac = (v % base).toString().padStart(decimals, '0').slice(0, maxFrac).replace(/0+$/, '');
    return (neg ? '-' : '') + int + (frac ? '.' + frac : '');
}

// The network fee of a transaction in a block, in the words for a failure: what the chain reported (TransactionFeePaid, after what
// it gave back), never a rule. '' when it reported none in PDEX.
export function feeText(events) {
    const e = (Array.isArray(events) ? events : []).map(r => r && r.event).filter(x => x && String(x.section) === 'transactionPayment' && String(x.method) === 'TransactionFeePaid').pop();
    const fee = e && e.data && e.data[1] != null ? String(e.data[1]).replace(/,/g, '') : '';
    if (!/^\d+$/.test(fee)) return '';
    if (BigInt(fee) === 0n) return 'No network fee was charged.';
    const short = formatPlanck(fee);
    return `The network fee of ${short === '0' ? formatPlanck(fee, 12, 12) : short} PDEX was charged.`;
}

export function supportCode(txHash, key) {
    return txHash ? String(txHash).slice(0, 10) : (key ? String(key) : 'no-tx');
}

// --- Dispatch errors ---------------------------------------------------------
// Keys are `${metadata section}.${error name}` exactly as findMetaError
// returns them. Names checked against the pallets in the mainnet runtime via
// the bundled @polkadot/types-augment 10.13.1; anything unmapped falls back to
// the first sentence of the error's own metadata docs.
const FEE_SHORT = 'Not enough transferable PDEX for the amount plus fees. Locked PDEX (staking, voting, vesting) cannot be sent.';
const EXPENDABLE = 'This would leave your account below the minimum balance and remove it. Send a smaller amount, or untick Keep alive to send everything.';
const BELOW_MIN = 'The amount is below the minimum balance needed to open a new account.';
const ARITH = 'The amounts in this transaction did not add up on chain. This usually means a balance is lower than the amount used. Check the amount and try again.';
export const ERROR_COPY = Object.freeze({
    'council.NotMember': 'Only current council members can do this, and this account does not hold a seat. Connect a member account.',
    'council.DuplicateVote': 'You already cast this same vote on this motion. Nothing changed.',
    'council.WrongIndex': 'The motion number no longer matches the chain; it probably closed. Reload the page and try again.',
    'council.TooEarly': 'Too early to close. The motion has not reached its threshold and the voting period has not ended.',
    'council.DuplicateProposal': 'This exact motion is already open. Vote on the existing one under Council, Motions.',
    'council.WrongProposalWeight': 'The size estimate for closing this motion was too low. Reload and press Close again.',
    'council.WrongProposalLength': 'The size estimate for closing this motion was too low. Reload and press Close again.',
    'council.ProposalMissing': 'This motion is no longer open; it was probably closed already. Reload the page.',
    'treasury.InvalidIndex': 'There is no treasury proposal or spend with that number. It may already be paid, cleared or rejected. Refresh the Treasury page and try again.',
    'system.BadOrigin': 'This account is not allowed to do this. For a council motion that passed, it means too few members voted Aye for the call it runs: a treasury spend needs Ayes from at least three fifths of all council seats, whatever threshold the motion used.',
    'staking.InsufficientBond': 'The amount is below the minimum bond, or unbonding would leave less than the minimum. Use Max to unbond everything, or bond more.',
    'staking.AlreadyBonded': 'This account already has a bond. Add to your existing stake instead of creating a new one.',
    'staking.NoMoreChunks': 'Too many unbonding requests are in progress (limit 32). Withdraw matured funds first or wait for one to mature.',
    'staking.NotController': 'This action must be signed by the stake\'s controller (or stash) account. Connect that account.',
    'staking.NotStash': 'This action must be signed by the stake\'s controller (or stash) account. Connect that account.',
    'staking.AlreadyClaimed': 'Those rewards were already paid out. Refresh to see the current list.',
    'staking.EmptyTargets': 'Pick between 1 and 16 validators.',
    'staking.TooManyTargets': 'Pick between 1 and 16 validators.',
    'democracy.AlreadyVetoed': 'This account already vetoed this proposal; a member can veto a given proposal only once.',
    'democracy.InsufficientFunds': 'Not enough free PDEX to lock behind this vote. Enter a smaller amount.',
    'democracy.AlreadyDelegating': 'This account is delegating its votes. Undelegate before voting directly.',
    'democracy.ReferendumInvalid': 'This referendum has ended or does not exist. Reload.',
    'democracy.NotVoter': 'There is no vote to remove on that referendum. Refresh the page.',
    'democracy.NotDelegating': 'This account is not delegating its votes. Refresh the page.',
    'staking.AlreadyMigrated': 'There is no leftover staking lock on this account any more; it was already removed. Refresh the page.',
    'staking.IncorrectSlashingSpans': 'The slashing span count changed. Refresh the page and press Withdraw again.',
    'elections.MustBeVoter': 'This account has no council vote to remove. Refresh the page.',
    'balances.InsufficientBalance': FEE_SHORT,
    'balances.Expendability': EXPENDABLE,
    'balances.ExistentialDeposit': BELOW_MIN,
    'balances.LiquidityRestrictions': 'Part of your PDEX is locked and cannot be moved.',
    'identity.StickyJudgement': 'A registrar has already judged this identity, so it cannot be cleared this way.',
    'identity.NoIdentity': 'This account has no identity set.',
    'proxy.Duplicate': 'That proxy already exists.',
    'proxy.TooMany': 'This account has reached the maximum of 32 proxies.',
    'proxy.NotFound': 'That proxy does not exist; it may already be removed.',
    'proxy.NoSelfProxy': 'You cannot make your own account a proxy.',
    'elections.InsufficientCandidateFunds': 'Not enough free PDEX for the candidacy bond or the stake.',
    'elections.LowBalance': 'Not enough free PDEX for the candidacy bond or the stake.',
    'elections.InvalidWitnessData': 'The candidate list changed. Refresh the review and submit again; a multisig needs a new proposal.',
    'elections.InvalidRenouncing': 'This account no longer has the council role used for this withdrawal. Refresh the review; a multisig may need a new proposal.',
    'elections.DuplicatedCandidate': 'You are already a candidate.',
    'elections.MemberSubmit': 'Current members cannot stand as candidates.',
    'utility.TooManyCalls': 'Too many actions in one transaction. Do fewer at a time.',
    'token.FundsUnavailable': FEE_SHORT,
    'token.NotExpendable': EXPENDABLE,
    'token.BelowMinimum': BELOW_MIN,
    'token.OnlyProvider': 'This account cannot be emptied while other things depend on it.',
    'token.CannotCreate': 'The receiving account cannot be created.',
    'token.UnknownAsset': 'That asset does not exist.',
    'token.Frozen': 'These funds are frozen and cannot be moved.',
    'token.Unsupported': 'This operation is not supported for this asset.',
    'token.CannotCreateHold': 'The account cannot hold more reserved funds.',
    'token.Blocked': 'This account is blocked from this operation.',
    // treasury.payout and treasury.checkStatus (lib/treasury-payout.js has the rules).
    'treasury.EarlyPayout': 'This spend is not payable yet: the block it is valid from has not been reached. Try again from the block shown under Treasury, Spends.',
    'treasury.SpendExpired': 'This spend expired: its payout period ended, so it can no longer be paid. Check status clears it once the expiry block has passed, and that fee is refunded.',
    'treasury.AlreadyAttempted': 'This spend was already paid out. Check status clears it (the fee is refunded); refresh the Treasury page to see it.',
    'treasury.PayoutError': 'The treasury could not make the transfer, for example because its free balance is below the amount. Nothing was paid; the spend stays payable until it expires.',
    'treasury.NotAttempted': 'This spend has not been paid out yet, so there is no payment to check. Pay it out first; an expired spend can be cleared only after its expiry block.',
    'treasury.Inconclusive': 'The payment is still in progress. Check its status again later.',
    'arithmetic.Underflow': ARITH,
    'arithmetic.Overflow': ARITH,
    'arithmetic.DivisionByZero': ARITH
});
// The same chain error can mean something else in one action (#192). In a payout NotStash is about the validator,
// not the signer (anyone may sign a payout): its stash is no longer bonded, so the chain cannot pay its rewards.
const ACTION_ERROR_COPY = Object.freeze({
    'staking.payout': Object.freeze({ 'staking.NotStash': 'The validator for this reward has stopped staking, so the chain can\'t pay it.' })
});

// Collectives share pallet_collective's error enum; the elections pallet has
// several registered names. Match on the metadata section, never on the
// explorer's councilPalletName variable (that one is the elections pallet).
const COLLECTIVE_SECTION = /^(council|technicalCommittee|councilCollective|generalCouncil)$/;
const ELECTIONS_SECTION = /^(elections|phragmenElection|electionsPhragmen)$/;
function copyFor(key, actionKey) {
    const own = actionKey ? ACTION_ERROR_COPY[actionKey] : null;
    if (own && own[key]) return own[key];
    if (ERROR_COPY[key]) return ERROR_COPY[key];
    const dot = key.indexOf('.');
    const section = key.slice(0, dot), name = key.slice(dot + 1);
    if (COLLECTIVE_SECTION.test(section)) return ERROR_COPY['council.' + name] || null;
    if (ELECTIONS_SECTION.test(section)) return ERROR_COPY['elections.' + name] || null;
    return null;
}

function firstSentence(docs) {
    const t = sanitize(docs).replace(/\s+/g, ' ').trim();
    if (!t) return '';
    const m = t.match(/^.*?[.!?](?=\s|$)/);
    return (m ? m[0] : t).slice(0, 200);
}

const variantName = (x) => (x == null ? 'Unknown' : typeof x === 'string' ? x : x.type ? String(x.type) : String(x));

export function isDispatchError(e) {
    return !!e && typeof e === 'object' && (e.isModule || e.isToken || e.isArithmetic || e.isBadOrigin
        || e.isCannotLookup || e.isOther || e.isTransactional || e.isExhausted || e.isCorruption || e.isUnavailable
        || e.isConsumerRemaining || e.isNoProviders || e.isTooManyConsumers || e.isRootNotAllowed) === true;
}

// actionKey (optional): the action that failed, for an error its words depend on (ACTION_ERROR_COPY).
export function decodeDispatchError(e, registry, actionKey = null) {
    if (!e) return null;
    let key, docs = '';
    try {
        if (e.isModule) {
            try {
                const m = registry.findMetaError(e.asModule);
                key = `${m.section}.${m.name}`;
                docs = (m.docs || []).map(String).join(' ');
            } catch (_) { key = 'module.Unknown'; }
        } else if (e.isToken) key = 'token.' + variantName(e.asToken);
        else if (e.isArithmetic) key = 'arithmetic.' + variantName(e.asArithmetic);
        else if (e.isBadOrigin) key = 'system.BadOrigin';
        else if (e.isTransactional) key = 'transactional.' + variantName(e.asTransactional);
        else key = 'system.' + (typeof e.type === 'string' && /^[A-Za-z]+$/.test(e.type) ? e.type : 'Other');
    } catch (_) { key = 'system.Other'; }
    key = sanitize(key);
    const text = copyFor(key, actionKey) || firstSentence(docs) || `The chain rejected this transaction (${key}).`;
    return { key, text: sanitize(text) };
}

// --- Errors thrown before the chain (signing, RPC validation, transport) ----
// A node can reject a transaction or deny access without the user declining a signature.
export const CANCEL_RX = /^(?:cancelled|canceled|declined|request declined|(?:unsigned )?review cancelled|transaction review cancelled\. Nothing was signed|offline signing cancelled\. Nothing was sent)[.!]?$|\b(?:user (?:has )?(?:cancelled|canceled|rejected|denied|declined)|(?:cancelled|canceled|rejected|denied|declined) by (?:the )?user)\b/i;
const GENERIC = 'Something went wrong and we could not tell what. Nothing is lost if this card did not reach In block. Send us the support code below if it keeps happening.';
const THROWN = [
    ['pool.Payment', /Inability to pay some fees|\bPayment\b/i, (p) =>
        `Not enough free PDEX to pay the network fee. The fee comes from free PDEX, which must keep the minimum balance and any part of a lock (staking, votes, vesting) that reserved PDEX does not cover. Add PDEX to ${p.address ? shortAddress(p.address) : 'this account'}${p.amount != null ? ' or lower the amount' : ''}, then try again.`],
    // DEV NOTE carried from the spec: the metadata-hash cause is a hypothesis,
    // not confirmed. Re-test on testnet with two wallets and correct this text.
    ['pool.BadProof', /bad signature|BadProof/i, () =>
        'The network did not accept your wallet\'s signature. Nothing was sent and no fee was charged. Since the spec 392 upgrade this can mean your wallet does not support the metadata-hash check the chain now expects. Update your wallet app or extension, or try another wallet (Polkadot.js, Talisman, SubWallet, Nova), then try again. If it keeps failing, send us the support code.'],
    ['pool.Nonce', /\bStale\b|\bOutdated\b|\b1014\b|Priority is too low|temporarily banned|\bFuture\b/i, () =>
        'The node did not take this transaction because another one from your account is pending or has just completed. That can also be an earlier try of this same one. Look at your account page and at any other card, wallet or tab, and wait for the other one to finish before you send again.'],
    ['pool.Validation', /unreachable|TaggedTransactionQueue|\b1002\b/i, () =>
        'The node could not check this transaction and did not take it. Check your account page, then reload this page before you send it again. If it repeats, send us the support code.'],
    ['net.ConnectionLost', /disconnected|not connected|websocket|socket|connection (?:lost|closed|dropped)|abnormal closure|\b1006\b|timed? ?out/i, () =>
        'Lost connection to the node while waiting. The transaction may still have gone through. Check your account page before sending it again.']
];
// The message of an Error somebody wrote for a reader: the explorer's own
// guards (the keep-alive refusal in lib/wallet-safety.js, "The treasury pallet
// is not available on this runtime.", the batch and chill checks), a wallet,
// or polkadot-js. Engine errors (TypeError and friends) are bugs, and their
// text ("Cannot read properties of undefined") means nothing to a user, so
// they get the generic text like a non-Error or an empty message. Capped and
// sanitised: no hex blob, no wall of text.
const ENGINE_ERROR = /^(TypeError|ReferenceError|SyntaxError|RangeError|EvalError|URIError|InternalError)$/;
const MAX_MESSAGE = 300;
export function readableMessage(err) {
    const isError = err instanceof Error || (!!err && typeof err === 'object' && typeof err.message === 'string' && typeof err.name === 'string');
    if (!isError || ENGINE_ERROR.test(String(err.name)) || ENGINE_ERROR.test(String(err.constructor && err.constructor.name))) return null;
    const t = sanitize(err.message).replace(/\s+/g, ' ').trim();
    if (!t) return null;
    return t.length > MAX_MESSAGE ? t.slice(0, MAX_MESSAGE - 3).trimEnd() + '...' : t;
}

// What buildTx and the pre-flight guards throw, marked so buildTxModel shows
// it as written: never matched against the RPC or cancel patterns (a message
// naming treasury.rejectProposal is not a cancelled signature) and no support
// code, since nothing was signed. Anything without a readable message passes
// through unchanged and is classified as usual.
export function asPreflight(err) {
    const message = readableMessage(err);
    return message ? { preflight: true, message } : err;
}

export function classifyThrownError(err, params = {}) {
    const msg = String((err && err.message) || err || '');
    for (const [key, rx, text] of THROWN) {
        if (rx.test(msg)) return { stage: 'failed', key, text: text(params || {}), raw: msg };
    }
    if (CANCEL_RX.test(msg)) {
        return { stage: 'cancelled', key: 'wallet.Cancelled', raw: msg,
            text: 'Cancelled. You declined the signature in your wallet, so nothing was sent and no fee was charged. Press the button again when you are ready.' };
    }
    // The generic text only when there is nothing readable to show.
    const own = readableMessage(err);
    if (own) return { stage: 'failed', key: 'error', text: own, raw: msg };
    return { stage: 'failed', key: 'unknown', text: GENERIC, raw: msg };
}

// --- What the events say happened --------------------------------------------
// A failed extrinsic is still included in a block (F-056). So are a
// utility.forceBatch whose items failed and a council motion whose inner call
// failed; those two report ExtrinsicSuccess, which is how they slipped past.
const str = (x) => (x == null ? null : String(x));
const resultIn = (data) => Array.from(data || []).find(x => x && typeof x.isErr === 'boolean') || null;

export function evaluateEvents(events, registry, opts = {}) {
    const out = { ok: true, tone: 'ok', key: null, text: null, failedItems: 0, completedItems: 0,
        executed: null, approvalRecorded: false, multisigEvent: false, approved: false, disapproved: false, withdrawn: null, payouts: 0,
        fee: null, reserved: null, unreserved: null, proposalIndex: null, motionHash: null, spendEvents: [], spendResult: null };
    let extrinsicErr = null, itemErr = null, interrupted = null, execErr = null, proxyErr = null;
    const seen = new Set();
    for (const rec of (Array.isArray(events) ? events : [])) {
        const e = rec && rec.event;
        if (!e) continue;
        const s = String(e.section), m = String(e.method), d = e.data || [];
        seen.add(s + '.' + m);
        if (s === 'multisig') out.multisigEvent = true;
        if (s === 'system' && m === 'ExtrinsicFailed') extrinsicErr = d[0];
        else if (s === 'utility' && m === 'ItemFailed') { out.failedItems++; itemErr = itemErr || d[0]; }
        else if (s === 'utility' && m === 'ItemCompleted') out.completedItems++;
        else if (s === 'utility' && m === 'BatchInterrupted') interrupted = { index: Number(d[0]), error: d[1] };
        else if ((COLLECTIVE_SECTION.test(s) && (m === 'Executed' || m === 'MemberExecuted')) || (s === 'multisig' && m === 'MultisigExecuted')) {
            const r = resultIn(d);
            if (r && r.isErr) { out.executed = 'err'; execErr = execErr || r.asErr; }
            else if (out.executed !== 'err') out.executed = 'ok';
        }
        // pallet-proxy do_proxy: ProxyExecuted { result } carries the proxied
        // call's own result; the outer extrinsic succeeds either way.
        else if (s === 'proxy' && m === 'ProxyExecuted') { const r = resultIn(d); if (r && r.isErr) proxyErr = proxyErr || r.asErr; }
        else if (s === 'multisig' && (m === 'NewMultisig' || m === 'MultisigApproval')) out.approvalRecorded = true;
        else if (COLLECTIVE_SECTION.test(s) && m === 'Proposed') out.motionHash = str(d[2]);   // { account, proposal_index, proposal_hash, threshold }
        else if (COLLECTIVE_SECTION.test(s) && m === 'Approved') out.approved = true;
        else if (COLLECTIVE_SECTION.test(s) && m === 'Disapproved') out.disapproved = true;
        else if (s === 'staking' && m === 'Withdrawn') out.withdrawn = str(d[1]);
        else if (s === 'staking' && m === 'Bonded') out.bonded = str(d[1]);   // { stash, amount }
        else if (s === 'staking' && m === 'PayoutStarted') out.payouts++;
        else if (s === 'transactionPayment' && m === 'TransactionFeePaid') out.fee = str(d[1]);
        else if (s === 'balances' && m === 'Reserved') out.reserved = str(d[1]);
        else if (s === 'identity' && m === 'IdentityCleared') out.unreserved = str(d[1]);
        else if (s === 'treasury' && m === 'Proposed') out.proposalIndex = str(d[0]);
        else if (s === 'treasury' && (m === 'Paid' || m === 'PaymentFailed' || m === 'SpendProcessed')) out.spendEvents.push({ method: m, index: str(d[0]) });
    }
    const fail = (key, text) => Object.assign(out, { ok: false, tone: 'error', key, text: sanitize(text) });
    const decode = (e) => decodeDispatchError(e, registry, opts.actionKey);
    if (extrinsicErr) { const x = decode(extrinsicErr); return fail(x.key, x.text); }
    if (interrupted) {
        const x = decode(interrupted.error) || { key: 'utility.BatchInterrupted', text: '' };
        return fail(x.key, `Action ${interrupted.index + 1} in this transaction failed, so the actions after it did not run: ${x.text}`);
    }
    if (out.failedItems) {
        const x = decode(itemErr) || { key: 'utility.ItemFailed', text: '' };
        const total = out.failedItems + out.completedItems;
        if (opts.actionKey === 'staking.payout' && out.completedItems > 0) {
            return Object.assign(out, { tone: 'warn', key: x.key,
                text: x.key === 'staking.NotStash' ? `${out.failedItems} of ${total} payouts were skipped: ${x.text}`
                    : `${out.failedItems} of ${total} payouts were skipped, most likely already claimed.` });
        }
        return fail(x.key, `${out.failedItems} of ${total} actions in this transaction failed: ${x.text}`);
    }
    if (out.executed === 'err') {
        const x = decode(execErr) || { key: 'collective.Executed', text: '' };
        if (opts.actionKey === 'multisig.transaction') return fail(x.key, `The multisig approvals were complete and the call ran, but it failed: ${x.text} Nothing it would have done took effect. Propose it again if you still want it.`);
        if (opts.actionKey === 'council.propose') return fail(x.key, `The motion was recorded but the treasury call failed: ${x.text}`);
        if (opts.actionKey === 'council.close') return fail(x.key, `The motion passed but the proposed call failed: ${x.text} It is finished; table a new motion if you still want it.`);
        return fail(x.key, `The proposed call failed: ${x.text}`);
    }
    if (proxyErr) {
        const x = decode(proxyErr) || { key: 'proxy.ProxyExecuted', text: '' };
        return fail(x.key, `The transaction went through, but the call the proxy made for the stash failed: ${x.text} Nothing changed.`);
    }
    // An action that names the events proving it (the validator setup:
    // BatchCompleted, Bonded, ValidatorPrefsSet) succeeds only when all of
    // them are there; clean inclusion alone is not success.
    const expect = opts.params && Array.isArray(opts.params.expectEvents) ? opts.params.expectEvents : null;
    const missing = expect ? expect.filter(k => !seen.has(k)) : [];
    if (missing.length) {
        return fail('validator.setupUnreported', `The transaction was included, but the chain did not report ${missing.join(', ')}. The explorer cannot confirm the ${opts.actionKey === 'validator.manage' ? 'change' : 'setup'}. Open validator status before trying again.`);
    }
    // bond clamps silently: a Bonded amount below the one asked for (the
    // balance fell between the sign-time read and inclusion) is not plain success.
    const asked = opts.params && opts.params.bondRequested;
    if (asked != null && out.bonded != null && positive(asked)) {
        try {
            if (BigInt(String(out.bonded)) < BigInt(String(asked))) Object.assign(out, { tone: 'warn', bondShort: { bonded: out.bonded, requested: String(asked) }, prefsSet: seen.has('staking.ValidatorPrefsSet') });
        } catch (_) { /* an amount that does not parse is left to the chain reads */ }
    }
    if (SPEND_ACTIONS.has(opts.actionKey)) spendEventResult(out, opts.params);
    return out;
}

// treasury.payout and treasury.checkStatus succeed only by their events for
// this spend index: Paid, or SpendProcessed (paid or expired and cleared).
// PaymentFailed and no event at all are warnings, never success.
const SPEND_ACTIONS = new Set(['treasury.payout', 'treasury.checkStatus']);
function spendEventResult(out, params = {}) {
    const index = String(params && params.index);
    const seen = new Set(out.spendEvents.filter(e => e.index === index).map(e => e.method));
    out.spendResult = seen.has('Paid') ? 'paid' : seen.has('SpendProcessed') ? 'processed' : seen.has('PaymentFailed') ? 'failed' : null;
    if (out.spendResult === null || out.spendResult === 'failed') out.tone = 'warn';
}

// --- Success copy, per action key -------------------------------------------
const L = {
    council: { href: '/council', label: 'Council motions' },
    treasury: { href: '/treasury', label: 'Treasury' },
    democracy: { href: '/democracy', label: 'Democracy' }
};
const plural = (n, one, many) => `${n} ${Number(n) === 1 ? one : many}`;
const pdex = (planck) => formatPlanck(planck);
const positive = (planck) => { try { return BigInt(String(planck)) > 0n; } catch (_) { return false; } };
// What an unlock frees, and the part of the vote that stays staked (lib/lock-actions.js unlockGain).
const staysStaked = (p) => (positive(p.staked) ? `; ${pdex(p.staked)} PDEX stays staked until you unstake` : '');
function unlockedText(p) {
    if (!positive(p.spendable) && !positive(p.staked)) return 'The democracy lock was recalculated.';
    return `${positive(p.spendable) ? `About ${pdex(p.spendable)} PDEX is now spendable` : 'Nothing more is spendable'}${staysStaked(p)}.`;
}
const nextUnlockText = (p) => `The next Unlock makes ${positive(p.spendable) ? `about ${pdex(p.spendable)} PDEX spendable` : 'nothing more spendable'}${staysStaked(p)}.`;
const CONVICTION_MULT = { None: 0, Locked1x: 1, Locked2x: 2, Locked3x: 4, Locked4x: 8, Locked5x: 16, Locked6x: 32 };
// NM-30/30s and NM-31. Older results recorded only the final count (SC-132).
function nominationResult({ n, nomination }) {
    const { kept, removed, added } = nomination || {};
    if (![kept, removed, added].every(x => Number.isSafeInteger(x) && x >= 0)
        || kept + added !== n || kept + removed === 0 || added + removed === 0) {
        return `Your validators were updated: ${n} chosen.`;
    }
    return removed
        ? `Your validators were updated: ${kept} kept, ${removed} removed, ${added} added.`
        : `${plural(added, 'validator', 'validators')} added. You now have ${n}.`;
}

const COPY = {
    // Decide from the events: an execute-kind call can still end up as only an
    // approval when the chain's approval set differs from what was reviewed.
    // as_multi_threshold_1 emits no multisig event and propagates an inner failure
    // as ExtrinsicFailed, so a successful threshold-1 extrinsic means it executed.
    'multisig.transaction': (p, o) => p.kind === 'execute' && o.executed == null && !o.approvalRecorded && !o.multisigEvent && Number(p.threshold) !== 1
        ? { title: 'Included in block', body: 'The transaction was included in a block, but no multisig event found: the outcome is not confirmed. Check the multisig account\'s history.' }
        : o.executed === 'ok' || (p.kind === 'execute' && o.executed == null && !o.approvalRecorded)
        ? { title: 'Multisig transaction executed', body: 'The call was executed from the multisig wallet.' }
        : p.kind === 'cancel'
            ? { title: 'Multisig transaction cancelled', body: 'The pending call was removed and its deposit returned to the original depositor.' }
            : { title: 'Multisig approval recorded', body: 'Your approval was recorded. The underlying call has not executed yet. Other signers can review the same call data and complete it from My Account.' },
    // A treasury spend from the Treasury page (lib/treasury-spend-view.js); the
    // motion's page is linked by the hash in the Proposed event, else the reviewed one.
    'council.propose': (p, o) => {
        const hash = o.motionHash || p.hash;
        const links = hash ? [{ href: `/council/motion/${encodeURIComponent(hash)}`, label: 'Open the motion' }] : [];
        const spend = `The spend of ${p.amount} PDEX to ${shortAddress(p.beneficiary)}`;
        if (o.executed === 'ok' || Number(p.threshold) === 1) {
            return { title: 'Motion executed', body: `With a threshold of 1 the call ran as soon as you proposed it. ${spend} is approved; anyone can now pay it out under Treasury, Spends.`, links: [...links, L.treasury] };
        }
        // pallet_collective in current polkadot-sdk starts a motion with no
        // ayes, so the proposer is told to check rather than "your Aye counts".
        return { title: 'Motion tabled',
            body: `${spend} is approved if ${p.threshold} of ${p.seats || 'the'} council members vote Aye. If your own Aye is not listed on the motion, vote Aye too.`,
            next: 'Ask the other members to vote. When the threshold is reached any member can press Close to run it; after that anyone can pay out the spend under Treasury, Spends within the payout period.',
            links: [...links, L.council] };
    },
    // The Treasury page's Spends tab (lib/treasury-payout-view.js); o.spendResult from the events.
    'treasury.payout': (p, o) => (o.spendResult === 'paid'
        ? { title: 'Spend paid', body: `Spend #${p.index}: ${p.amount} PDEX was transferred from the treasury to ${shortAddress(p.beneficiary)}.`,
            next: 'The spend stays listed as Paid until someone presses Check status, which clears it; that fee is refunded.', links: [L.treasury] }
        : { title: 'Included, payment not confirmed', body: `The transaction is in a block, but the chain reported no payment for spend #${p.index}. Refresh the Treasury page before trying again.`, links: [L.treasury] }),
    'treasury.checkStatus': (p, o) => (o.spendResult === 'processed' || o.spendResult === 'paid'
        ? { title: 'Spend cleared', body: `Spend #${p.index} was removed from the treasury's list of spends (it was paid, or it expired). The fee is refunded.`, links: [L.treasury] }
        : o.spendResult === 'failed'
            ? { title: 'Payment failed', body: `The chain marked the payment of spend #${p.index} as failed. It can be paid out again until it expires.`, links: [L.treasury] }
            : { title: 'Included, result not confirmed', body: `The transaction is in a block, but the chain reported no result for spend #${p.index}. Refresh the Treasury page before trying again.`, links: [L.treasury] }),
    'council.vote': (p) => ({ title: 'Vote recorded',
        body: `You voted ${p.aye ? 'Aye' : 'Nay'} on ${p.body || 'council'} motion #${p.idx}. Reaching the threshold does not run the motion by itself.`,
        next: 'A member must press Close after the threshold is met or the voting period ends.', links: [L.council] }),
    'council.close': (p, o) => {
        let body = 'Motion closed.';
        if (o.executed === 'ok') body = 'Motion closed and executed. The proposed call ran successfully. Check Treasury for the new status.';
        else if (o.disapproved) body = 'Motion closed without enough Ayes. Nothing was executed.';
        if (o.executed === 'ok' && p.method === 'approveProposal') body += ' The treasury proposal is approved and is paid at the next spend period if funds are available; the proposer\'s bond is returned.';
        if (o.executed === 'ok' && p.method === 'rejectProposal') body += ' The treasury proposal is rejected; the proposer\'s bond is slashed to the treasury.';
        return { title: 'Motion closed', body, links: [L.council, L.treasury] };
    },
    'elections.candidacy': (p) => ({ title: 'Candidacy submitted',
        body: `You are now a council candidate${p.bond ? ` and ${p.bond} PDEX is reserved` : ' and the candidacy bond is reserved'} until you leave the list or win a seat. Voters can back you from the Council page.`, links: [L.council] }),
    'elections.withdraw': (p) => ({ title: p.role === 'Member' ? 'Council seat relinquished' : 'Candidacy withdrawn',
        body: `${p.role === 'Member' ? 'You have left the council.' : p.role === 'RunnerUp' ? 'You have left the runner-up list.' : 'You have left the candidate list.'} Your candidacy bond has been released. Your existing votes and voting locks are unchanged.`, links: [L.council] }),
    'elections.vote': (p) => ({ title: 'Votes recorded',
        body: `You backed ${plural(p.n, 'candidate', 'candidates')} with ${p.stake} PDEX. The stake stays locked while the vote stands; you can change it before the term ends.`, links: [L.council] }),
    'preimage.manage': p => ({ title: ({note:'Preimage noted',unnote:'Preimage removed',update:'Legacy record updated'})[p.action] || 'Preimage updated',
        body: 'Check the current record on the Preimages page.' }),
    'democracy.splitVote': p => ({ title: 'Split vote recorded',
        body: 'Referendum #'+p.ref+' · '+p.aye+' PDEX Aye and '+p.nay+' PDEX Nay.', links: [L.democracy] }),
    'democracy.delegate': p => ({ title: 'Votes delegated',
        body: p.balance+' PDEX delegated to '+shortAddress(p.target)+'.', links: [L.democracy] }),
    'democracy.vote': (p) => {
        const mult = CONVICTION_MULT[p.conviction];
        const days = mult && p.lockPeriodDays ? Math.round(mult * p.lockPeriodDays) : null;
        const lock = mult === 0 ? ' Your PDEX is only locked until the referendum ends.'
            : ` Your ${p.amount} PDEX is locked until the referendum ends${days ? `, and for about ${days} days after that if your side wins` : ', and longer if your side wins'}.`;
        return { title: 'Vote recorded', body: `You voted ${p.aye ? 'Aye' : 'Nay'} on referendum #${p.ref} with ${p.amount} PDEX at ${p.conviction || 'your chosen conviction'}.${lock}`,
            next: 'After the lock ends, open My Account, Balance breakdown, and press Remove votes and unlock.', links: [L.democracy] };
    },
    'democracy.second': (p) => ({ title: 'Proposal seconded',
        body: `You backed public proposal #${p.n}${p.deposit ? ` with a deposit of ${p.deposit} PDEX` : ''}, the same as the original proposer. You get the deposit back when the proposal becomes a referendum. You lose it if the proposal is cancelled or blacklisted.`,
        next: 'The most-backed proposal goes to referendum at each launch period.', links: [L.democracy] }),
    // The stake card's result strings (SC-130 to SC-134), chosen by what the plan
    // signed (lib/stake-plan.js stakeResultParams): amount with bond or bondExtra,
    // n with nominate, destination with setPayee. A missing part is never printed,
    // so a rewards-only plan never reads "null validators nominated."
    'staking.bondNominate': (p) => {
        const parts = [];
        // SC-130 for a first stake only (params from before `first` was carried count as one); adding
        // PDEX with new validators is SC-131's first sentence and the nomination result.
        if (p.amount && p.n && p.first !== false) parts.push(`${p.amount} PDEX staked with ${plural(p.n, 'validator', 'validators')}.`);
        else if (p.amount && p.n) parts.push(`${p.amount} PDEX added to your stake.`, nominationResult(p));
        else if (p.amount) parts.push(`${p.amount} PDEX added to your stake. Your validators are unchanged.`);
        else if (p.n) parts.push(nominationResult(p));
        if (p.destination) parts.push(`Rewards now go to: ${p.destination}.`);
        return { title: 'Staking updated', body: parts.join(' '),
            next: p.amount || p.n ? `It starts earning from the next era${p.eraText ? ` (eras last ${p.eraText})` : ''}. Claim rewards with Pay Out on My Account.` : undefined };
    },
    'staking.unbond': (p) => ({ title: 'Unbonding started',
        body: `${p.amount} PDEX is now unbonding and earns no rewards.${p.full ? ' Your nominations were also stopped.' : ''}`,
        next: `It can be withdrawn after ${p.unbondingText || 'the unbonding period'}. Come back then and press Withdraw unstaked PDEX. During this time it cannot be transferred.` }),
    'staking.withdraw': (p, o) => (o.withdrawn
        ? { title: 'Funds withdrawn', body: `${pdex(o.withdrawn)} PDEX moved from unbonding to your transferable balance.` }
        : { title: 'Nothing to withdraw yet', body: 'No unbonding amount has matured, so no PDEX moved. A fee was still charged.', next: 'Check the date shown under Unstaking.' }),
    'staking.migrateCurrency': (p) => ({ title: 'Leftover staking lock removal accepted',
        body: `The runtime accepted staking.migrateCurrency for ${shortAddress(p.stash)}, and the fee is refunded. The balance breakdown re-reads the locks to confirm the lock is gone.` }),
    'democracy.unlock': (p) => ({ title: (p.unlock != null ? p.unlock : !!p.freed) ? (p.n ? 'Votes removed and unlocked' : 'Unlocked') : 'Finished votes removed',
        body: `${p.n ? `${plural(p.n, 'finished vote was', 'finished votes were')} removed. ` : ''}${p.unlock === false ? 'The democracy lock stays until the date the balance breakdown shows.' : unlockedText(p)}`,
        next: 'Any PDEX still under a conviction lock or a running referendum stays locked; the breakdown shows until when.', links: [L.democracy] }),
    'democracy.removeVote': (p) => ({ title: 'Vote cancelled',
        // No claim from params cached before the gain fields.
        body: `Your vote on referendum #${p.ref} is removed and no longer counts.${p.spendable == null ? '' : ` ${nextUnlockText(p)}`}`, links: [L.democracy] }),
    'democracy.undelegate': () => ({ title: 'Votes undelegated',
        body: 'Your votes are no longer delegated. The larger of the delegated PDEX and any earlier vote lock stays locked until the later of the conviction period from now and that earlier lock\'s end; then press Unlock voted PDEX.', links: [L.democracy] }),
    'elections.removeVoter': () => ({ title: 'Council vote removed',
        body: 'Your council vote is removed. The lock and the voting deposit are released.', links: [L.council] }),
    'staking.payout': (p, o) => ({ title: 'Rewards claimed',
        body: `${plural(o.payouts || p.k || 0, 'validator-era entry was', 'validator-era entries were')} paid out.${o.tone === 'warn' && o.text ? ' ' + o.text : ''}`,
        next: `Rewards go to each nominator's payee; with the default Staked payee they are added to the bond.${p.remaining ? ` Run Pay Out again for the remaining ${p.remaining}.` : ''}` }),
    'balances.transfer': (p, o) => ({ title: 'PDEX sent',
        body: `${p.amount} PDEX sent to ${shortAddress(p.to)}.${o.fee ? ` Network fee ${pdex(o.fee)} PDEX.` : ''}`,
        next: 'The recipient sees it once this card reads Finalized.' }),
    'identity.set': (p, o) => ({ title: 'Identity saved',
        body: `Your identity is on chain.${o.reserved ? ` A refundable deposit of ${pdex(o.reserved)} PDEX is reserved while it is set.` : ' A refundable deposit is reserved while it is set.'} No registrar has verified it, so it shows as unverified.`,
        next: 'It can take a minute to appear on your account page.' }),
    'identity.clear': (p, o) => ({ title: 'Identity cleared',
        body: `Your identity was removed and your deposit${o.unreserved ? ` of ${pdex(o.unreserved)} PDEX` : ''} was returned.` }),
    'proxy.add': (p, o) => ({ title: 'Proxy added',
        body: `${shortAddress(p.delegate)} can now act for your account as a ${p.type} proxy${Number(p.delay) ? ` after a delay of ${p.delay} blocks` : ''}.${o.reserved ? ` A deposit of ${pdex(o.reserved)} PDEX is reserved.` : ''}`,
        next: 'Only add accounts you control. Remove it any time from your account page, Proxies; the deposit is returned.' }),
    'validator.setup': (p, o) => (o.bondShort ? { title: 'Validator setup included with a smaller bond',
        body: `Bonded ${pdex(o.bondShort.bonded)} PDEX of the ${pdex(o.bondShort.requested)} PDEX you asked for. The balance changed before the block.${o.prefsSet ? ' Your validator entry was set with the smaller bond.' : ''}`,
        next: 'To add the rest, bond more from this stash. The explorer now checks the chain for your keys and your validator entry.', links: [{ href: '/validate', label: 'Open validator status' }] } : {
        title: 'Validator setup included',
        body: `${p.summary ? p.summary + ' ' : ''}The chain reported every step.`,
        next: 'The explorer now checks the chain for your keys and your validator entry.', links: [{ href: '/validate', label: 'Open validator status' }] }),
    // Setup in separate steps (lib/validator-setup-steps.js): one bare call per
    // step; setKeys reports no event, the setup page re-reads NextKeys.
    'validator.setupStep': (p, o) => (o.bondShort ? { title: `Setup step ${p.n} of ${p.of} included with a smaller bond`,
        body: `Bonded ${pdex(o.bondShort.bonded)} PDEX of the ${pdex(o.bondShort.requested)} PDEX you asked for. The balance changed before the block.${o.prefsSet ? ' Your validator entry was set with the smaller bond.' : ''}`,
        next: 'To add the rest, bond more from this stash. The explorer now checks the chain for your keys and your validator entry.', links: [{ href: '/validate/setup', label: 'Open the setup page' }] }
        : p.last ? { title: 'Last setup step included',
            body: `${p.summary ? p.summary + ' ' : ''}The explorer now checks the chain for your keys and your validator entry.`, links: [{ href: '/validate', label: 'Open validator status' }] }
        : { title: `Setup step ${p.n} of ${p.of} included`,
            body: `${p.summary ? p.summary + ' ' : ''}${Number(p.of) - Number(p.n)} more to sign on the setup page.` }),
    // The manage panel (lib/validator-manage.js): one call; a call that deposits
    // no event (set_keys, set_payee) is confirmed by the panel's chain re-read.
    'validator.manage': (p, o) => (o.bondShort ? { title: 'Bond increased by less than you asked',
        body: `Bonded ${pdex(o.bondShort.bonded)} PDEX of the ${pdex(o.bondShort.requested)} PDEX you asked for. The balance changed before the block.`,
        next: 'The explorer now reads the chain to confirm the change.', links: [{ href: '/validate', label: 'Open validator status' }] } : {
        title: 'Validator change included',
        body: `${p.summary ? p.summary + ' ' : ''}${Array.isArray(p.expectEvents) && p.expectEvents.length ? 'The chain reported it.' : 'This call reports no event.'}`,
        next: 'The explorer now reads the chain to confirm the change.', links: [{ href: '/validate', label: 'Open validator status' }] }),
    'proxy.remove': (p) => ({ title: 'Proxy removed',
        body: `${shortAddress(p.delegate)} can no longer act for you as a ${p.type} proxy. The deposit was returned.` })
};
export const ACTION_KEYS = Object.freeze(Object.keys(COPY));

// Card title while the outcome is unknown (and on failure). The call sites'
// `label` is a developer string ("Propose treasury.rejectProposal(#72)") and
// is only the fallback for an action without a key.
// confirmed when the chain check only proves a state, not that THIS
// transaction caused it. A council seat or candidacy can also end at an
// election while the withdrawal waits in the pool (lib/council-candidacy-view.js
// withdrawalVerdict), so the card says what is known, not "Confirmed".
const CONFIRMED_COPY = {
    'elections.withdraw': (p) => {
        const what = p.role === 'Member' ? 'seat' : p.role === 'RunnerUp' ? 'runner-up position' : 'candidacy';
        return { title: `Your ${what} is no longer held (withdrawn or lost at an election)`,
            stageText: `${what.charAt(0).toUpperCase() + what.slice(1)} no longer held`,
            body: `The live status updates stopped. The chain shows this account no longer holds the ${what}: either this withdrawal went through, or an election removed it first. Open your account to see which.` };
    },
    // The spend's state, not proof this transaction made it: anyone may pay out or clear a spend.
    'treasury.payout': (p) => ({ title: `Spend #${p.index} is paid`, stageText: 'Spend paid',
        body: `The live status updates stopped. The chain shows spend #${p.index} paid out, by this transaction or another one. Refresh the Treasury page.` }),
    'treasury.checkStatus': (p) => ({ title: `Spend #${p.index} is cleared`, stageText: 'Spend cleared',
        body: `The live status updates stopped. The chain no longer lists spend #${p.index}: this transaction or another one cleared it. Refresh the Treasury page.` })
};

// The 'unverified' card: the chain check saw a state that does not show
// whether the action took effect. A payout's spend gone without a Paid event
// for it (#72): check_status also clears an expired unpaid spend, and
// void_spend a pending one, so it is not reported paid.
const UNVERIFIED_COPY = {
    'treasury.payout': (p, x = {}) => x.unchecked
        ? { title: `Spend #${p.index} cleared; payment could not be checked`, stageText: 'Payment could not be checked',
            body: `The live status updates stopped and spend #${p.index} is no longer on chain. The explorer could not read the recent blocks to look for its payment, so it cannot say whether it was paid, cleared after it expired unpaid, or voided.`,
            next: 'Look up the transaction to see what happened. Nothing is sent again unless you press a button again.', links: [L.treasury] }
        : { title: `Spend #${p.index} cleared; payment unverified`, stageText: 'Payment unverified',
            body: `The live status updates stopped and spend #${p.index} is no longer on chain, but the explorer found no payment for it. It may have been paid and then cleared, cleared after it expired unpaid, or voided.`,
            next: 'Look up the transaction to see what happened. Nothing is sent again unless you press a button again.', links: [L.treasury] }
};
const UNVERIFIED_DEFAULT = { stageText: 'Result unverified',
    body: 'The live status updates stopped, and the explorer could not confirm from the chain whether this transaction took effect.',
    next: 'Look up the transaction to see what happened before trying again.' };
export const PENDING_TITLE = Object.freeze({
    'multisig.transaction': 'Submitting a multisig transaction',
    'council.propose': 'Tabling a council motion', 'council.vote': 'Recording your motion vote', 'council.close': 'Closing the motion',
    'elections.candidacy': 'Submitting your candidacy', 'elections.vote': 'Recording your council votes',
    'elections.withdraw': 'Withdrawing your council candidacy',
    'preimage.manage': 'Updating the preimage',
    'democracy.splitVote': 'Recording your split vote', 'democracy.delegate': 'Delegating your votes',
    'democracy.vote': 'Recording your referendum vote', 'democracy.second': 'Seconding the proposal',
    'staking.bondNominate': 'Updating your stake', 'staking.unbond': 'Starting to unbond', 'staking.withdraw': 'Withdrawing unbonded PDEX',
    'staking.payout': 'Claiming staking rewards', 'balances.transfer': 'Sending PDEX', 'identity.set': 'Saving your identity',
    'identity.clear': 'Clearing your identity', 'proxy.add': 'Adding a proxy',
    'proxy.remove': 'Removing a proxy', 'staking.migrateCurrency': 'Removing the leftover staking lock',
    'democracy.unlock': 'Updating your democracy lock', 'democracy.removeVote': 'Cancelling your vote',
    'democracy.undelegate': 'Undelegating your votes', 'elections.removeVoter': 'Removing your council vote',
    'treasury.payout': 'Paying out a treasury spend', 'treasury.checkStatus': 'Checking a treasury spend',
    'validator.setup': 'Setting up your validator', 'validator.manage': 'Updating your validator',
    'validator.setupStep': 'Setting up your validator'
});
// A pending title that names the step (SW-70).
const pendingTitle = (key, p = {}) => (key === 'validator.setupStep' && p.n != null && p.of != null
    ? `${PENDING_TITLE[key]}, step ${p.n} of ${p.of}` : PENDING_TITLE[key]);

export function successCopy(key, params = {}, outcome = {}) {
    const fn = COPY[key];
    const c = fn ? fn(params || {}, outcome || {}) : { title: (params && params.label) || 'Transaction', body: 'The transaction went through.' };
    return { title: sanitize(c.title), body: sanitize(c.body), next: c.next ? sanitize(c.next) : '', links: c.links || [] };
}

// Ends of a watch after which nobody knows whether it goes through: one node gave it up, replaced it or did not take it, or the link was lost.
// The stage stays failed, the card says "Not confirmed": neutral, with the links to check it. A failure read from a block is a failure.
const NOT_CONFIRMED = new Set(['pool.Dropped', 'pool.Invalid', 'pool.Usurped', 'pool.FinalityTimeout', 'pool.Nonce', 'net.ConnectionLost']);
export const notConfirmed = (m) => !!m && m.stage === 'failed' && m.tone === 'neutral' && NOT_CONFIRMED.has(m.key);

// --- One model per card update ----------------------------------------------
// action = { id, key, label, params }; status = ExtrinsicStatus or a stage
// string ('signing', 'failed', 'stalled', 'notice'); error = thrown error,
// DispatchError, a pre-flight sentence (shown verbatim) or null.
export function buildTxModel(action = {}, status, events, error, extra = {}) {
    const p = action.params || {};
    const stage0 = stageOf(status);
    const m = { id: String(action.id || ''), stage: stage0, tone: 'pending', title: pendingTitle(action.key, p) || action.label || '',
        body: '', next: '', links: [], code: null, key: null, text: null, raw: null, outcome: null };
    const n = extra.blockNumber;
    if (stage0 === 'notice') return Object.assign(m, { tone: 'neutral', title: '', stageText: 'Notice', body: sanitize(error) });
    const failWith = (r) => Object.assign(m, { stage: r.stage || 'failed', tone: r.stage === 'cancelled' ? 'neutral' : 'error',
        key: r.key, text: sanitize(r.text), body: sanitize(r.text), raw: r.raw || r.key,
        // Nothing was signed for a pre-flight message, so there is nothing to trace.
        code: r.key === 'preflight' ? null : supportCode(extra.txHash, r.key) });
    if (error) {
        if (typeof error === 'string') failWith({ stage: CANCEL_RX.test(error) ? 'cancelled' : 'failed', key: 'preflight', text: error });
        else if (error.preflight === true) {
            failWith({ stage: 'failed', key: 'preflight', text: error.message, raw: error.message });
            // The fee preflight (lib/fee-preflight.js): the account to fund.
            if (error.fundAddress) m.fundAddress = String(error.fundAddress);
        }
        else if (isDispatchError(error)) failWith({ ...decodeDispatchError(error, extra.registry, action.key), stage: 'failed' });
        else failWith(classifyThrownError(error, p));
    } else if (stage0 === 'failed') {
        const type = (status && status.type) || 'Dropped';
        failWith({ stage: 'failed', key: 'pool.' + type, text: STATUS_FAILURE_TEXT[type] || STATUS_FAILURE_TEXT.Dropped });
    } else if (stage0 === 'signing' && extra.feeWarning) {
        m.next = sanitize(extra.feeWarning);
    } else if (stage0 === 'waiting' && extra.walletSilent) {
        Object.assign(m, { tone: 'neutral',
            body: 'Your wallet has not answered the signing request. If you approved it, the transaction may still go through, so check your account before trying again.',
            next: 'The explorer has stopped waiting and the button works again. If you did not approve it, nothing was sent.' });
    } else if (stage0 === 'unverified') {
        const c = UNVERIFIED_COPY[action.key] ? UNVERIFIED_COPY[action.key](p, extra) : UNVERIFIED_DEFAULT;
        Object.assign(m, { tone: 'neutral', body: sanitize(c.body), next: sanitize(c.next || ''), links: c.links || [] });
        if (c.title) m.title = sanitize(c.title);
        m.confirmedStageText = c.stageText;
    } else if (stage0 === 'processed') {
        Object.assign(m, { tone: 'neutral',
            body: 'The network processed a transaction from your account, but the live status updates stopped and the explorer could not confirm this one took effect. Check your account before trying again.',
            next: 'Open your account to see what happened. Nothing is sent again unless you press the button again.' });
    } else if (stage0 === 'waiting') {
        // Sent, never in a block within the cap. It may still land, so this is
        // not a failure and gets no support code; the link looks it up by hash.
        Object.assign(m, { tone: 'neutral',
            body: 'Still waiting for the network, check the transaction later. It was sent but has not been put in a block yet, and it may still go through. Check before sending it again.',
            next: 'The explorer has stopped watching it. If it never appears, nothing happened and no fee was charged.' });
    } else if (stage0 === 'inBlock' || stage0 === 'finalized' || stage0 === 'stalled' || stage0 === 'unconfirmed' || stage0 === 'confirmed') {
        const o = evaluateEvents(events, extra.registry, { actionKey: action.key, params: p });
        m.outcome = o;
        if (!o.ok) failWith({ stage: 'failed', key: o.key, text: o.text });
        else {
            Object.assign(m, successCopy(action.key, { ...p, label: action.label }, o));
            m.tone = stage0 === 'unconfirmed' ? 'neutral' : stage0 === 'stalled' || o.tone === 'warn' ? 'warn' : stage0 === 'finalized' || stage0 === 'confirmed' ? 'ok' : 'pending';
            if (stage0 === 'stalled') m.next = `Still waiting for finality. Your transaction was included in block #${n || '?'}; you can close this card.`;
            if (stage0 === 'unconfirmed') m.next = 'The connection to the node dropped before the block was finalized. Blocks are almost always finalized within a minute; open the transaction to confirm.';
            if (stage0 === 'confirmed' && CONFIRMED_COPY[action.key]) {
                const c = CONFIRMED_COPY[action.key](p);
                Object.assign(m, { title: c.title, body: c.body }); m.confirmedStageText = c.stageText;
            }
        }
    }
    if (m.stage === 'failed' && stage0 !== 'failed') m.next = feeText(events);   // it failed in a block
    if (stage0 === 'failed' && m.stage === 'failed' && NOT_CONFIRMED.has(m.key)) m.tone = 'neutral';
    const open = notConfirmed(m);
    const blockLink = n ? { href: `/block/${n}`, label: `Block #${n}` } : null;
    const txLink = (b) => ({ href: `/tx/${b}/${extra.txHash}`, label: 'View transaction' });
    if ((m.stage === 'finalized' || m.stage === 'unconfirmed') && n && extra.txHash) m.links = [txLink(n)].concat(m.links);
    else if ((m.stage === 'inBlock' || m.stage === 'stalled' || m.stage === 'unconfirmed' || (m.stage === 'failed' && n && !(open && extra.txHash && extra.sentBlock))) && blockLink) m.links = [blockLink].concat(m.links);
    // No block yet (or none since a Retracted, or the header read failed): the
    // block the chain was at when it was sent. The tx page looks a couple of
    // blocks either side and offers a scan by hash.
    else if ((m.stage === 'waiting' || m.stage === 'unconfirmed' || m.stage === 'processed' || m.stage === 'unverified' || open) && extra.txHash && extra.sentBlock) m.links = [{ href: `/tx/${extra.sentBlock}/${extra.txHash}`, label: 'Look up the transaction' }].concat(m.links);
    // Decided from chain state, not from the transaction's own events: the
    // account page is where the result shows.
    if ((m.stage === 'confirmed' || m.stage === 'processed' || (m.stage === 'waiting' && extra.walletSilent) || open) && extra.address) m.links = m.links.concat([{ href: `/account/${extra.address}`, label: 'Your account' }]);
    m.stageText = {
        signing: 'Waiting for your wallet', broadcast: 'Sent to the network',
        inBlock: n ? `In block #${n}` : 'In block', finalized: n ? `Finalized in block #${n}` : 'Finalized',
        failed: open ? 'Not confirmed' : n ? `Failed in block #${n}` : 'Failed', cancelled: 'Cancelled', stalled: 'Still waiting for finality',
        unconfirmed: n ? `Included in block #${n}, finality not yet confirmed` : 'Included, finality not yet confirmed',
        waiting: extra.walletSilent ? 'Still waiting for your wallet' : 'Still waiting for the network',
        confirmed: m.confirmedStageText || 'Confirmed on chain', processed: 'Processed, result not confirmed',
        unverified: m.confirmedStageText || 'Result unverified'
    }[m.stage] || 'In progress';
    delete m.confirmedStageText;
    return m;
}

// --- What submitSignedTx does next ------------------------------------------
// The lifecycle of one submission as a pure step function, so the rules are
// tested (test/tx-lifecycle.test.js) instead of living only in the browser
// shell. t is the tracker state; ev is one of
//   { type: 'status', status }      an ExtrinsicStatus from signAndSend
//   { type: 'outcome', stage, ok }  the events of an InBlock/Finalized, read
//   { type: 'disconnected' }        the node link dropped
//   { type: 'preCap' }              PRE_INBLOCK_CAP_MS since the first Sent
//   { type: 'finalityCap' }         FINALITY_CAP_MS since the first clean In block
//   { type: 'thrown' }              buildTx or signAndSend threw
// and the returned act tells the shell what to do:
//   ignore       nothing (already finished, or a timer that no longer applies)
//   sent         card Sent, button busy; armPreCap on the first one
//   resent       Retracted: card back to Sent, buttons enabled, block number reset
//   fail         failed card and onError
//   read         read the block number and events, then step an 'outcome'
//   firstOk      first clean inclusion: buttons enabled, onSuccess, arm the finality cap
//   ok           a later clean update; final when Finalized
//   unconfirmed  clean inclusion, finality never confirmed: neutral, no onError, stop;
//                firstOk: true when onSuccess has not run yet and is due now
//   waiting      not included in time: neutral, buttons enabled, no onError, stop
//   stalled      clean inclusion, finality cap passed: stop
//   lost         the link dropped before inclusion but the chain can still be
//                asked (canCheck): keep the button busy and keep checking
//   confirmed    a chain check saw the effect on chain (the subscription went
//                silent): success card, onSuccess when firstOk, stop
//   processed    the account nonce moved past this transaction but the effect
//                was not seen: neutral "could not confirm" card, stop
//   unverified   a chain check saw a state that does not prove the effect
//                (#72): neutral card, no onSuccess, stop
//   walletSilent the wallet never answered within SIGNING_CAP_MS: neutral, stop
// Extra events, for when the status subscription goes silent (an iOS in-app
// browser backgrounded or locked, a socket that reconnected: polkadot-js does
// not resubscribe author_* subscriptions):
//   { type: 'check', found }        a chain check: 'applied', 'unverified', 'processed' or 'pending'
//   { type: 'readError' }           reading an In block / Finalized result threw
//   { type: 'signingCap' }          SIGNING_CAP_MS since start, still not sent
// included is true only while the transaction sits in a block whose events
// checked clean; a Retracted clears it until the next clean inclusion.
// inBlockSeen is true once onSuccess has run: after that a dropped link or a
// FinalityTimeout is never a failure, Retracted or not (no onError after
// onSuccess). reading is true between 'read' and its 'outcome'; a drop then
// waits for the outcome (the events are already in hand, only the block
// number is being read), so the card can say "included in block #N".
export const PRE_INBLOCK_CAP_MS = 90000;
export const FINALITY_CAP_MS = 120000;
// The longest the tracker waits for a block header; then it goes on without
// the number. Bounds the wait a drop during the read puts on the outcome.
export const HEADER_READ_MS = 10000;
// How often a sent, not yet included transaction is checked on chain (about
// three blocks), and how long a wallet may take to answer before the button is
// released.
export const WATCHDOG_MS = 18000;
export const SIGNING_CAP_MS = 180000;
export function initialTxTrack() {
    return { done: false, sent: false, inBlockSeen: false, included: false, reading: false, dropped: false, capPassed: false, lost: false };
}
export function txStep(t, ev) {
    const s = { ...t };
    const out = (act, more) => Object.assign({ state: s, act }, more || {});
    const end = (act, more) => { s.done = true; return out(act, more); };
    if (t.done || !ev) return out('ignore');
    if (ev.type === 'status') {
        const stage = stageOf(ev.status);
        const type = ev.status && ev.status.type;
        if (stage === 'broadcast') {
            if (t.inBlockSeen) { s.included = false; return out('resent'); }
            s.sent = true;
            return out('sent', t.sent ? null : { armPreCap: true });
        }
        if (stage === 'failed') return type === 'FinalityTimeout' && (t.included || t.inBlockSeen) ? end('unconfirmed') : end('fail');
        if (stage === 'inBlock' || stage === 'finalized') { s.reading = true; return out('read'); }
        return out('ignore');
    }
    if (ev.type === 'outcome') {
        s.reading = false;
        if (!ev.ok) { s.included = false; return end('fail'); }
        s.included = true;
        if (t.dropped) { s.inBlockSeen = true; return end('unconfirmed', t.inBlockSeen ? null : { firstOk: true }); }
        const final = ev.stage === 'finalized';
        if (final) s.done = true;
        if (!t.inBlockSeen) { s.inBlockSeen = true; return out('firstOk', { final }); }
        return out('ok', { final });
    }
    if (ev.type === 'disconnected') {
        if (t.included) return end('unconfirmed');
        if (t.reading) { s.dropped = true; return out('ignore'); }
        if (t.inBlockSeen) return end('unconfirmed');
        if (t.sent && ev.canCheck) { s.lost = true; return out('lost'); }
        return end('fail');
    }
    if (ev.type === 'check') {
        if (!t.sent || t.reading || t.inBlockSeen) return out('ignore');
        if (ev.found === 'applied') { s.inBlockSeen = true; s.included = true; return end('confirmed', { firstOk: true }); }
        if (ev.found === 'unverified') return end('unverified');
        if (ev.found === 'processed') return end('processed');
        return out('ignore');
    }
    if (ev.type === 'readError') {
        if (!t.reading) return out('ignore');
        s.reading = false;
        return t.capPassed && !t.inBlockSeen ? end('waiting') : out('ignore');
    }
    if (ev.type === 'signingCap') return t.sent ? out('ignore') : end('walletSilent');
    if (ev.type === 'thrown') return end('fail');
    if (ev.type === 'preCap') {
        if (t.reading) { s.capPassed = true; return out('ignore'); }
        return t.inBlockSeen ? out('ignore') : end('waiting');
    }
    if (ev.type === 'finalityCap') return t.included ? end('stalled') : end('waiting');
    return out('ignore');
}

const STAGE_ICON = {
    signing: 'bx-loader-alt bx-spin', broadcast: 'bx-loader-alt bx-spin', inBlock: 'bx-cube', finalized: 'bx-check-circle',
    failed: 'bx-error-circle', cancelled: 'bx-minus-circle', stalled: 'bx-time-five', notice: 'bx-info-circle',
    unconfirmed: 'bx-cube', waiting: 'bx-time-five', confirmed: 'bx-check-circle', processed: 'bx-info-circle', unverified: 'bx-info-circle'
};
const SAFE_HREF = /^\/(?!\/)[A-Za-z0-9/_\-.?=&]*$/;

// The card markup. `esc` is the HTML escaper (lib/html-escape.js in the
// browser). Visible text is sanitised; hrefs are internal paths only. No
// role="status" here: the zone (#tx-status-zone) is the one aria-live region,
// and a live region per card made screen readers announce every update twice.
export function txCardHtml(m, esc) {
    const t = (s) => esc(sanitize(s));
    const links = (m.links || []).filter(l => l && SAFE_HREF.test(String(l.href)))
        .map(l => `<a href="${esc(String(l.href))}" class="tx-card-link">${t(l.label)}</a>`).join('');
    return `<div class="tx-card tx-${t(m.tone || 'pending')}" data-tx-id="${t(m.id)}">`
        + `<div class="tx-card-head"><i class='bx ${STAGE_ICON[notConfirmed(m) ? 'processed' : m.stage] || 'bx-info-circle'}' aria-hidden="true"></i>`
        + `<span class="tx-card-stage">${t(m.stageText || '')}</span>`
        + (m.stage === 'notice' ? '' : `<a href="/help/transaction-status" class="help-inline-icon" title="What these stages mean" aria-label="What these stages mean"><i class='bx bx-help-circle' aria-hidden="true"></i></a>`)
        + `<button type="button" class="tx-card-close" aria-label="Close transaction status"><i class='bx bx-x' aria-hidden="true"></i></button></div>`
        + (m.title ? `<div class="tx-card-title">${t(m.title)}</div>` : '')
        + (m.body ? `<div class="tx-card-body">${t(m.body)}</div>` : '')
        + (m.next ? `<div class="tx-card-next">${t(m.next)}</div>` : '')
        + (links ? `<div class="tx-card-links">${links}</div>` : '')
        + (m.fundAddress ? `<div class="tx-card-links"><button type="button" class="tx-card-copy-address" data-address="${esc(sanitize(m.fundAddress))}">Copy address</button></div>` : '')
        + (m.code ? `<div class="tx-card-foot"><span>Support code ${t(m.code)}</span><button type="button" class="tx-card-copy">Copy details</button></div>` : '')
        + '</div>';
}

// --- Council motions --------------------------------------------------------
export const THRESHOLD_ONE_WARNING = 'A threshold of 1 runs the call immediately when you propose it, with no council vote';

// A majority of the seats, or null when the seat count is unknown. Never 1 by
// default: that is a motion that runs with no vote.
export function defaultThreshold(seats) {
    const s = Number(seats);
    return Number.isInteger(s) && s > 0 ? Math.floor(s / 2) + 1 : null;
}

export function checkThreshold(raw, seats, confirmed) {
    const txt = String(raw == null ? '' : raw).trim();
    const value = /^\d+$/.test(txt) ? Number(txt) : NaN;
    const s = Number(seats) > 0 ? Number(seats) : 0;
    const r = { value, error: null, warning: null, needsConfirm: false, canSubmit: false };
    if (!Number.isInteger(value) || value < 1) r.error = 'Approval threshold must be a whole number of at least 1.';
    else if (s && value > s) r.error = `Threshold can't exceed the ${s} council seats.`;
    else if (value === 1) { r.warning = THRESHOLD_ONE_WARNING + '.'; r.needsConfirm = true; }
    else if (s && value < defaultThreshold(s)) r.warning = `Below a majority of the ${s} seats. Treasury approvals and rejections need more than half of all council seats, so this motion would likely fail when it runs.`;
    r.canSubmit = !r.error && (!r.needsConfirm || !!confirmed);
    return r;
}

// Card state from a voting record, by pallet_collective's own rules:
// approved when ayes >= threshold, disapproved when the remaining seats can no
// longer reach it (seats - nays < threshold), closeable either way or once the
// voting period has ended. Without a seat count the old nays >= threshold
// approximation is kept.
export function motionState(v, ctx = {}) {
    const ayesL = Array.isArray(v && v.ayes) ? v.ayes : [];
    const naysL = Array.isArray(v && v.nays) ? v.nays : [];
    const ayes = ayesL.length, nays = naysL.length;
    const threshold = Number(v && v.threshold) || 0;
    const seats = Number(ctx.seats) > 0 ? Number(ctx.seats) : 0;
    const end = Number(v && v.end) || 0, now = Number(ctx.currentBlock) || 0;
    const approved = threshold > 0 && ayes >= threshold;
    const disapproved = !approved && threshold > 0 && (seats ? seats - nays < threshold : nays >= threshold);
    const ended = end > 0 && now > 0 && now >= end;
    const decided = approved || disapproved;
    const base = approved ? { key: 'approved', label: 'Threshold met', badge: 'claimed' }
        : disapproved ? { key: 'rejected', label: 'Rejected', badge: 'unclaimed' }
        : ended ? { key: 'expired', label: 'Voting ended', badge: 'neutral' }
        : { key: 'voting', label: 'Voting open', badge: 'neutral' };
    const naysToReject = seats && threshold ? Math.max(1, seats - threshold + 1) : threshold;
    const same = typeof ctx.isSame === 'function' ? ctx.isSame : (a, b) => a === b;
    const you = ctx.you;
    const youVoted = !you ? null : ayesL.some(a => same(a, you)) ? 'aye' : naysL.some(a => same(a, you)) ? 'nay' : null;
    return { ...base, closeable: decided || ended, decided, ended, approved, disapproved,
        ayes, nays, threshold, naysToReject, youVoted,
        ayePct: threshold ? Math.min(100, Math.round(ayes / threshold * 100)) : 0,
        nayPct: naysToReject ? Math.min(100, Math.round(nays / naysToReject * 100)) : 0 };
}

export function pendingChipText(kind) {
    return kind === 'aye' ? 'Your Aye is being recorded' : kind === 'nay' ? 'Your Nay is being recorded' : 'Closing this motion';
}

// Is an in-flight vote or close finished from the card's point of view? A vote
// is settled only when it is in a block AND the voting record shows it (so a
// vote change from Aye to Nay is not settled by the old Aye). A close is
// settled when the motion is gone or the transaction is final.
export function pendingSettled(p, state) {
    if (!p) return true;
    if (p.error) return false;
    const landed = p.stage === 'inBlock' || p.stage === 'finalized';
    if (p.kind === 'close') return !state || p.stage === 'finalized';
    return landed && !!state && state.youVoted === p.kind;
}

// Merge live chain state into the REST motion list. live = { hashes, votings,
// stubs } from lib/collective-live.js. The live hash list is the truth for
// WHICH motions are open; live voting records are the truth for tallies; REST
// keeps everything else (call args, close weight bound). A new motion REST has
// not seen yet is shown from its stub once its voting record has arrived.
export function overlayLiveMotions(motions, live) {
    const list = Array.isArray(motions) ? motions : [];
    if (!live || !Array.isArray(live.hashes)) return list;
    const byHash = new Map(list.map(m => [m.hash, m]));
    const votings = live.votings || {}, stubs = live.stubs || {};
    const out = [];
    for (const h of live.hashes) {
        const v = votings[h];
        let m = byHash.get(h);
        if (!m) {
            if (!v) continue;
            const s = stubs[h] || {};
            m = { hash: h, section: s.section || '', method: s.method || '', args: s.args || [], lengthBound: s.lengthBound || 0,
                title: s.section && s.method ? `${s.section}.${s.method}` : '', live: true };
        }
        if (v) m = { ...m, index: v.index, threshold: v.threshold, ayes: v.ayes, nays: v.nays, end: v.end };
        out.push(m);
    }
    return out.sort((a, b) => (Number(b.index) || 0) - (Number(a.index) || 0));
}

// Can a re-render of the open motions patch cards in place? prev and next are
// { frame, cards: [{ hash, status, parts: { tally, voters, badge, actions } }] }
// where frame captures everything outside the cards (the REST snapshot, the
// filters, the wallet, and the hash and status of every open motion, since a
// status change moves the filter counts). Same frame and same visible cards:
// patch just the parts whose markup changed. Anything else: render it all.
export function motionPatchPlan(prev, next) {
    if (!prev || !next || prev.frame !== next.frame) return { full: true };
    const a = prev.cards || [], b = next.cards || [];
    if (a.length !== b.length || a.some((c, i) => c.hash !== b[i].hash || c.status !== b[i].status)) return { full: true };
    const changed = [];
    b.forEach((c, i) => {
        const parts = Object.keys(c.parts || {}).filter(k => (a[i].parts || {})[k] !== c.parts[k]);
        if (parts.length) changed.push({ hash: c.hash, parts });
    });
    return { full: false, changed };
}
