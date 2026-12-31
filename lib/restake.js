// Stake again while unbonding (issue #338): the rules, the words and the chain read. No page and no signer: the dialog is
// lib/restake-view.js, submitRestakeTx in script.js hands the call to submitSignedTx. Tested in test/restake.test.js.
//
// staking.rebond(value), read in polkadot-sdk stable2512-3 (StakingLedger::rebond, Call::rebond): signed by the controller;
// takes the unbonding chunks from the last (newest) to the first, a finished one too, because it does not look at the era;
// a value above their total is capped; NoUnlockChunk without chunks; InsufficientBond when the active stake after it is under
// the existential deposit. It does not check MinNominatorBond, nominate does. Every amount here is planck as BigInt.
import { STAKE_AGAIN_COPY, parseAmountPlanck, planckToPdexGrouped, readStashValidating } from './stake-plan.js';
import { readUnstakeChunks } from './unstake-popup.js';
import { RUNNING, UNKNOWN_MS, createOpenList, isLost, openWords, saidFailed } from './open-result.js';

export const RESTAKE_COPY = Object.freeze({
    'B10': 'Stake again',
    'RS-01': 'Stake again',
    'RS-02': 'Put PDEX that is unstaking back into your stake.',
    'RS-03': 'or stake it again',
    'RS-10': 'Staked now',
    'RS-11': 'Unstaking',
    'RS-11n': ['({n} amount)', '({n} amounts)'],
    'RS-12': 'Ready to withdraw',
    'RS-13': 'Amount to stake again (PDEX)',
    'RS-14': 'What happens to each amount',
    'RS-14a': 'all staked again',
    'RS-14b': '{back} staked again, {stays} keeps unstaking',
    'RS-14c': 'keeps unstaking',
    'RS-14d': 'stays ready to withdraw',
    'RS-14e': '{back} staked again, {stays} stays ready to withdraw',
    'RS-15': 'The network takes the newest unstake first.',
    'RS-16': 'After this: {staked} PDEX staked, {unstaking} PDEX unstaking.',
    'RS-16b': 'After this: {staked} PDEX staked. Nothing is left unstaking.',
    'RS-17': 'It is staked again as soon as the transaction is in a block, and counts for rewards from the next era.',
    'RS-17b': 'It is staked again as soon as the transaction is in a block.',
    'RS-18': 'If you unstake it later, a new wait of {wait} starts.',
    'RS-18b': 'If you unstake it later, the full unbonding period starts again.',
    'RS-21': 'Also stake again the {ready} PDEX that is ready to withdraw',
    'RS-22': 'This includes PDEX you could withdraw now. Staked again, it has to wait {wait} before you can withdraw it.',
    'RS-22b': 'This includes PDEX you could withdraw now. Staked again, it has to wait the full unbonding period before you can withdraw it.',
    'RS-23': 'To take the {ready} PDEX out instead, close this and press Withdraw unstaked PDEX.',
    'RS-24': 'All of this PDEX has finished unstaking. You can withdraw it instead.',
    'RS-30': ['Your {n} validator stays as it is.', 'Your {n} validators stay as they are.'],
    'RS-31': 'No validators are chosen for this account. Staked PDEX earns nothing until you choose validators.',
    'RS-32': 'Stake again {amount} PDEX without validators? It will earn nothing until you choose validators. You can choose them later from Stake more, with one more transaction and fee.',
    'RS-35': 'After this {after} PDEX would be staked. Choosing validators needs at least {min} PDEX.',
    'RS-36': 'Use {need} PDEX',
    'RS-37': 'Even with all of it you would have {max} PDEX staked, below the {min} PDEX needed to choose validators. Stake more PDEX first, or stake again without validators.',
    'RS-40': 'Staking for this account is signed by its controller account {short}. Connect that account to stake again.',
    'RS-41': 'This account is a validator. Stake again from your validator page, under Manage, Rebond.',
    'RS-42': 'Open your validator page',
    'RS-43': 'Validators cannot be chosen here for an account that only controls another stash. Stake again now, then choose validators in your wallet app.',
    'RS-50': STAKE_AGAIN_COPY['RS-50'],
    'RS-51': 'Continue to validators',
    'RS-52': 'Stake again without validators',
    'RS-53': 'Sign and stake again without validators',
    'RS-54': 'Back',
    'RS-56': 'A multisig chooses validators in its own proposal, after this one has run.',
    'RS-56c': 'A multisig cannot do both in one proposal. Stake again without validators first, then choose validators in a second proposal after the first has run.',
    'RS-57': 'This runs when the last signer approves. The network then takes the newest unstake first, up to this amount.',
    'RS-60': 'Enter an amount to stake again.',
    'RS-61': 'Enter an amount in PDEX, for example 250. Up to 12 decimals.',
    'RS-62': 'That is more than is unstaking. The most is {max} PDEX.',
    'RS-63': 'Use {max} PDEX',
    'RS-64': 'The stake after this must be at least {ed} PDEX. Enter {need} PDEX or more.',
    'RS-64b': 'The stake after this must be at least {ed} PDEX.',
    'RS-70': 'Reading what is unstaking',
    'RS-71': 'What is unstaking could not be read. Your PDEX is not affected.',
    'RS-72': 'Connect this account\'s wallet to stake again.',
    'RS-73': '{amount} PDEX is staked again. It earns nothing yet: no validators are chosen.',
    'RS-74': 'Choose validators',
    'RS-80': 'Nothing is unstaking on this account any more. Nothing was staked again; the fee was charged.',
    'RS-80b': 'Nothing is unstaking on this account any more.',
    'RS-81': 'The network refused it: the stake would be below its minimum. Nothing was staked again; the fee was charged.',
    'RS-90': 'Your staking figures changed since this opened. Check the amounts and sign again. Nothing was sent.',
    'RS-91': 'Part of this PDEX finished unstaking since this opened. Check the amounts and sign again. Nothing was sent.',
    'RS-92': 'Your validators changed since this opened. Check the details and sign again. Nothing was sent.',
    'RS-90c': 'Your staking figures changed since this opened. Go back to the amount and check it. Nothing was sent.',
    'RS-91c': 'Part of this PDEX finished unstaking since this opened. Go back to the amount and check it. Nothing was sent.',
    'RS-92c': 'Your validators changed since this opened. Go back to the amount and check it. Nothing was sent.',
    'RS-93': 'This account started validating since this opened. Nothing was sent.',
    'RS-94': 'An earlier Stake again has no known result yet. If it went through, the Unstaking amount on My Account has gone down.',
    'RS-94b': 'You can send another one after {time}, or as soon as the result is known.',
    'RS-95': 'A Stake again proposal of this multisig is recorded and can still run. Look for it under Pending multisig transactions on My Account.',
    'RS-95b': 'You can propose another one after {time}, or as soon as this one has run.',
    'RS-95c': 'An earlier Stake again proposal has no known result yet. Look for it under Pending multisig transactions on My Account.',
    'RS-97': 'Show my account\'s events',
    'RS-97b': 'Show pending transactions'
});

// A text with every {gap} filled; a missing value is an error, never a gap on the page. A pair is the one and the many of n.
export function restakeCopy(id, params = {}) {
    const t = RESTAKE_COPY[id];
    if (t == null) throw new Error(`No stake again text ${id}.`);
    return (Array.isArray(t) ? t[Number(params.n) === 1 ? 0 : 1] : t).replace(/\{(\w+)\}/g, (m, k) => {
        if (params[k] == null) throw new Error(`The stake again text ${id} needs ${k}.`);
        return String(params[k]);
    });
}

const some = (o) => (o && typeof o.isSome === 'boolean' ? (o.isSome ? o.unwrap() : null) : (o == null ? null : o));
const text = (v) => (v == null ? null : String(v));
const fig = planckToPdexGrouped;

// Everything the dialog shows and the press compares, from the chain. null: no ledger under this account. A read that fails
// throws, so no figure is ever a made-up zero; only the two answers that have a safe "not known" are null (validating holds
// the button back, minNominatorBond holds the choice of validators back). The block comes first: the figures are at least as new.
export async function readRestake(api, address) {
    const q = api.query, st = q.staking;
    const block = Number(String(await q.system.number()));
    let bonded = null, ledger = null;
    // The popup's read (lib/unstake-popup.js), with the ledger and Bonded it got kept: nothing is read twice.
    const read = await readUnstakeChunks({ consts: api.consts, query: { staking: { currentEra: st.currentEra, activeEra: st.activeEra,
        bonded: async (a) => (bonded = await st.bonded(a)), ledger: async (a) => (ledger = await st.ledger(a)) } } }, address);
    if (!read) return null;
    if (read.currentEra == null) throw new Error('The current era could not be read.');
    const l = some(ledger), stash = String(l.stash), own = some(bonded) != null;
    const [nominators, validating, min] = await Promise.all([st.nominators(stash), readStashValidating(api, stash),
        Promise.resolve().then(() => st.minNominatorBond()).then(text, () => null)]);
    const n = some(nominators), days = api.consts.staking.bondingDuration;
    return {
        address, block, stash, controller: read.controller,
        controllerDiffers: own && read.controller !== address, controllerOnly: !own && stash !== address,
        active: text(l.active), chunks: read.chunks, currentEra: read.currentEra, activeEra: read.activeEra, activeEraStart: read.activeEraStart, eraMs: read.eraMs,
        bondingDuration: days == null ? null : Number(String(days)), targets: n ? Array.from(n.targets || []).map(String) : [],
        validating, minNominatorBond: min, ed: text(api.consts.balances.existentialDeposit)
    };
}

const isReady = (read, c) => Number(c.era) <= Number(read.currentEra);

export function restakeTotals(read) {
    let pending = 0n, ready = 0n, count = 0;
    for (const c of read.chunks) if (isReady(read, c)) ready += BigInt(c.value); else { pending += BigInt(c.value); count++; }
    return { pending, ready, total: pending + ready, count, onlyReady: count === 0 && ready > 0n };
}

// The most that can be staked again. Finished PDEX counts only when it was asked for, or when there is nothing else. The
// network starts at the newest chunk, so without it the sum stops at the first finished chunk from that end.
export function restakeLimit(read, includeReady) {
    const t = restakeTotals(read);
    if (includeReady || t.onlyReady) return t.total;
    let sum = 0n;
    for (let i = read.chunks.length - 1; i >= 0 && !isReady(read, read.chunks[i]); i--) sum += BigInt(read.chunks[i].value);
    return sum;
}

// What rebond(planck) does to each chunk, newest first, and to the totals.
export function restakeSplit(read, planck) {
    let left = BigInt(planck), active = BigInt(read.active), unstaking = 0n, ready = 0n;
    const rows = [];
    for (const c of [...read.chunks].reverse()) {
        const value = BigInt(c.value), back = left < value ? left : value, stays = value - back, done = isReady(read, c);
        left -= back; active += back;
        if (done) ready += stays; else unstaking += stays;
        rows.push({ value, era: c.era, back, stays, ready: done });
    }
    return { rows, active, unstaking, ready };
}

// The typed amount against the read. { ok, planck, id, text, fix }: one message per limit; fix is an amount one tap enters.
export function restakeCheck(typed, { read, includeReady = false }) {
    const no = (id, params, { as = id, planck = null, fix = null } = {}) => ({ ok: false, planck, id, text: restakeCopy(as, params), fix });
    if (!String(typed == null ? '' : typed).trim()) return no('RS-60');
    const planck = parseAmountPlanck(typed);
    if (planck == null) return no('RS-61');
    if (planck <= 0n) return no('RS-60');
    const limit = restakeLimit(read, includeReady), active = BigInt(read.active), ed = BigInt(read.ed);
    if (planck > limit) return no('RS-62', { max: fig(limit) }, { planck, fix: limit > 0n ? { planck: limit, text: restakeCopy('RS-63', { max: fig(limit) }) } : null });
    if (active + planck < ed) return no('RS-64', { ed: fig(ed), need: fig(ed - active) }, { planck, as: active + limit < ed ? 'RS-64b' : 'RS-64' });
    return { ok: true, planck, id: null, text: null, fix: null };
}

// Can validators be chosen after staking this amount again (nominate checks MinNominatorBond)? Used by the hand over to the Stake card.
export function restakeNominate(read, planck, limit) {
    if (read.minNominatorBond == null) return { ok: false, id: null, text: null, fix: null };
    const active = BigInt(read.active), min = BigInt(read.minNominatorBond), after = active + BigInt(planck);
    if (after >= min) return { ok: true, id: null, text: null, fix: null };
    if (active + limit < min) return { ok: false, id: 'RS-37', text: restakeCopy('RS-37', { max: fig(active + limit), min: fig(min) }), fix: null };
    const need = min - active;
    return { ok: false, id: 'RS-35', text: restakeCopy('RS-35', { after: fig(after), min: fig(min) }), fix: { planck: need, text: restakeCopy('RS-36', { need: fig(need) }) } };
}

// Which state the dialog is in, and whether anything may be signed in it. tracked: the block of the account's own action the
// page is still waiting for (lib/stake-refresh.js); unknown: an earlier one has no known result (createUnknownResults);
// unsettled: that page cannot tell what is bonded.
export function restakeState(read, { address, connected, same = (a, b) => a === b, tracked = null, unknown = false, unsettled = false }) {
    const no = (id) => ({ id, signable: false });
    if (!connected || !same(connected, address)) return no('connect');
    if (tracked && tracked.block != null && !(read && read.block >= tracked.block)) return no('tracked');
    if (unknown) return no('unknown');
    if (unsettled) return no('unsettled');
    if (!read || !read.chunks.length) return no('none');
    if (read.controllerDiffers) return no('controller');
    if (read.validating == null) return no('validating-unknown');
    if (read.validating) return no('validator');
    return { id: read.targets.length ? 'nominating' : 'not-nominating', signable: true };
}

export function restakePlan(planck) {
    const value = BigInt(planck);
    if (value <= 0n) throw new Error(RESTAKE_COPY['RS-60']);
    return { calls: [{ kind: 'rebond', args: { value: value.toString() } }] };
}
export function buildRestakeTx(api, plan) {
    if (!(api.tx.staking && typeof api.tx.staking.rebond === 'function')) throw new Error('Staking again is not available on this runtime.');
    return api.tx.staking.rebond(plan.calls[0].args.value);
}

const ledgerOf = (r) => JSON.stringify([r.stash, r.controller, r.active, r.ed, r.chunks.map(c => [String(c.value), Number(c.era)])]);

// The id of what the person must look at again, or null: before is what the dialog shows, after the read of this press.
export function restakeChanged(before, after) {
    if (!before || !after) return before === after ? null : 'RS-90';
    if (after.validating && !before.validating) return 'RS-93';
    if (ledgerOf(before) !== ledgerOf(after)) return 'RS-90';
    const targets = (r) => [...r.targets].sort().join();
    if (targets(before) !== targets(after)) return 'RS-92';
    return before.chunks.some((c, i) => isReady(before, c) !== isReady(after, after.chunks[i])) ? 'RS-91' : null;
}

// Nobody knows yet whether it went through: no dialog may invite a second one. One rule for every action (lib/open-result.js).
export { RESULT_UNKNOWN, UNKNOWN_MS, isLost } from './open-result.js';

// The Stake again transactions of this page whose result nobody knows, for the dialog and the card (issue 338). An entry
// starts when the signed transaction is handed to the network, not before: until then nothing can land. It ends when the
// tracker says how it went, when a newer read shows what this rebond does (rebondLanded), or UNKNOWN_MS after the hand over.
// polkadot-js signs for 32 blocks here (about 6.4 minutes; no caller asks for another era), so by then it can no longer be
// included. Nobody is held back longer. A multisig proposal has no such end; its entry (kind 'proposal') stops a second one
// by mistake, for the same time.
// list: the ledger list of createOpenResults, one memory with Stake and Unstake. There an entry whose last block could be read
// has no clock: the final chain ends it (its state()), and it is found again after a reload and in another tab, for 30 minutes
// (lib/open-result-store.js); then without the read, so rebondLanded does not end it. Without list the memory is Stake again's own and the clock ends it.

// Exactly the chunks this rebond leaves, and at least its amount more staked. A payout or a withdrawal is not enough.
function rebondLanded(x, read) {
    if (!read || !x.read || x.planck == null || !(read.block > x.read.block) || read.stash !== x.read.stash) return false;
    const list = (chunks) => JSON.stringify(chunks.map(c => [String(c.value), Number(c.era)]));
    const left = restakeSplit(x.read, x.planck).rows.reverse().filter(c => c.stays > 0n).map(c => ({ value: c.stays, era: c.era }));
    return list(read.chunks) === list(left) && BigInt(read.active) >= BigInt(x.read.active) + BigInt(x.planck);
}

export function createUnknownResults({ same = (a, b) => a === b, now = Date.now, list = createOpenList({ now }) } = {}) {
    const entry = (address, read, planck, kind) => {
        const x = { address, read, planck, kind, at: 0, nonce: null, hash: null, block: null, action: RESTAKE_COPY['RS-01'],
            amount: planck == null ? null : fig(planck), words: () => unknownText(x) };
        return x;
    };
    // The entry that holds this account back, or null. read: the newest one of the caller. own: an attempt that is not asked about itself.
    function find(address, read = null, own = null) {
        const mine = list.entries().filter(x => same(x.address, address));
        for (const x of mine) if (rebondLanded(x, read)) list.drop(x);
        return mine.find(x => x !== own && !rebondLanded(x, read)) || null;
    }
    return {
        // One attempt to send. handed(): it goes to the network now; throws, so that nothing is sent, when another one may still land.
        begin(address, read, planck) {
            const x = entry(address, read, planck, 'sent');
            list.start(x);
            let was = false;
            const open = () => { was = true; list.put(x); };
            return { entry: x, sent: () => was,
                handed(signed) { const other = find(address, null, x); if (other) throw Object.assign(new Error(unknownText(other)), { preflight: true }); list.sign(x, signed); open(); },
                // Before the hand over a lost connection or a silent wallet leaves nothing behind.
                stage(stage, key) {
                    if (stage === 'inBlock') was = true;
                    if (stage === 'broadcast' || stage === 'resent' || (was && isLost(stage, key))) { x.failed = saidFailed(stage, key); open(); }
                    else if (!RUNNING.has(stage)) list.drop(x);
                },
                end: () => list.drop(x) };
        },
        mark(address, read, { planck = null, kind = 'sent' } = {}) { list.put(entry(address, read, planck, kind)); },
        info(address, read = null, own = null) { const x = find(address, read, own); return x && { kind: x.kind, at: x.at, ...(x.what ? { what: x.what } : {}), ...(x.failed || x.proven || list.endless(x) ? { failed: x.failed, proven: x.proven, endless: list.endless(x), action: x.action, amount: x.amount } : {}) }; },
        pending(address, read = null, own = null) { return !!find(address, read, own); }
    };
}

// The words for an entry: what is not known, where to look, and when another one can be sent. The minute is rounded up.
// what: it is another action of this account (Stake, Unstake), said in the words of lib/open-result.js.
// So are a failure one node reported, one that is settled while the amounts are old, and one without a known end.
export function unknownText({ kind, at, what, failed, proven, endless, action, amount }) {
    if (what || failed || proven || endless) return openWords({ kind, at, what, failed, proven, endless, action, amount });
    const d = new Date(Math.ceil((at + UNKNOWN_MS) / 60_000) * 60_000), two = (n) => String(n).padStart(2, '0');
    const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
    return `${restakeCopy({ proposal: 'RS-95', review: 'RS-95c' }[kind] || 'RS-94')} ${restakeCopy(kind === 'proposal' ? 'RS-95b' : 'RS-94b', { time })}`;
}
// Which list has it, and the words of the button that leads there.
export const unknownPlace = ({ kind }) => (kind === 'sent' ? { which: 'events', text: RESTAKE_COPY['RS-97'] } : { which: 'pending', text: RESTAKE_COPY['RS-97b'] });

// For the status card (lib/tx-status.js 'staking.bondNominate'). Without validators it gets no amount: its words for an
// amount promise rewards from the next era. The dialog says what happened instead (RS-73).
export const restakeParams = ({ nominating, planck, eraText = null }) => (nominating ? { amount: fig(planck), first: false, eraText } : { first: false });

// A failure in words. The pallet's own refusals name the charged fee, so only for a call that was sent (sent).
export function restakeFailure(model, { sent = false } = {}) {
    const id = sent && model ? { 'staking.NoUnlockChunk': 'RS-80', 'staking.InsufficientBond': 'RS-81' }[model.key] : null;
    return id ? RESTAKE_COPY[id] : (model && model.text) || '';
}
