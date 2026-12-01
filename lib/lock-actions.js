// The one-click releases offered in the balance breakdown: withdraw unbonded
// PDEX, remove finished democracy votes and unlock, undelegate, remove a
// council vote, and remove a leftover staking lock. Pure: lockActions reads
// the snapshot lib/balance-locks-chain.js builds, lockActionSpec says what a
// button signs and who may sign it. lib/balance-locks-view.js renders the
// buttons and runs them through script.js's submitSignedTx (wallet lookup,
// fee preflight, lib/tx-submit.js watchdog). Tested in
// test/lock-actions.test.js; the re-read before signing in
// test/stale-unlock-plan.test.js and, for Cancel vote, in
// test/cancel-vote-prior.test.js.
//
// Only what succeeds now is offered; everything else gets the block or date
// it becomes possible. The pallet rules this follows (spec 392:
// pallet-staking 45.1.0, pallet-democracy, pallet-elections-phragmen):
//   - staking.withdrawUnbonded(num_slashing_spans), signed by the controller,
//     frees chunks with era <= CurrentEra; num_slashing_spans is
//     SlashingSpans(stash).prior.length + 1, or 0 with no record;
//   - staking.migrateCurrency(stash): any signed account; for a stash with
//     no ledger it removes the "staking " lock and refunds the fee. No event
//     then, so success is the lock being gone from balances.locks;
//   - democracy.removeVote(index): finished, ongoing or cancelled referenda;
//     a winning vote with conviction becomes a prior lock until
//     end + periods x VoteLockingPeriod (if that is still ahead), and
//     PriorLock::accumulate keeps the max block AND the max amount, so the
//     batch removes only votes that cannot accumulate
//     (lib/democracy-lock-projection.js), worked out again from the chain
//     just before signing. Cancel vote (a running referendum) may be
//     included after it ends, so it is refused when the merge with an
//     earlier lock could hold more PDEX for longer than either lock alone.
//     A missing or unreadable VoteLockingPeriod counts as unbounded;
//   - democracy.unlock(target) clears an expired prior (rejig) and sets the
//     lock to max(recorded votes, prior); the only call that rejigs, so
//     removeVote and undelegate batches lead with it whenever a prior is on
//     record, whatever its date at drawing;
//   - democracy.undelegate: accumulates (now + periods x VoteLockingPeriod,
//     delegated balance) into the prior;
//   - elections.removeVoter: releases the "phrelect" lock and the deposit;
//   - pallet-balances: frozen is the largest lock or freeze and a hold counts
//     toward it, so a lower vote lock adds only the reducible balance change.

import { lockIdText, toBig, balanceBreakdown } from './balance-locks.js';
import { projectDemocracyLocks, cancelStretchesPrior, lockPeriodOf, LOCK_PERIODS } from './democracy-lock-projection.js';
import { readDemocracy } from './balance-locks-chain.js';
import { formatPlanck } from './tx-status.js';

const max = (a, b) => (a > b ? a : b);
const min = (a, b) => (a < b ? a : b);
const sat = (a, b) => (a > b ? a - b : 0n);
const largest = (xs) => (xs || []).reduce((a, x) => max(a, toBig(x.amount)), 0n);
const n = (x) => { if (x == null || x === '') return null; const v = Number(x); return Number.isFinite(v) ? v : null; };
const short = (a) => { const s = String(a || ''); return s.length > 16 ? `${s.slice(0, 8)}...${s.slice(-6)}` : s; };

export function slashingSpanCount(spans) {
    let s = spans;
    if (s && typeof s.isSome === 'boolean') s = s.isSome ? s.unwrap() : null;
    if (!s || s.prior == null) return 0;
    const len = typeof s.prior.length === 'number' ? s.prior.length : Array.from(s.prior).length;
    return len + 1;
}

// chunks: [{ value, era }]. A chunk is withdrawable once CurrentEra (else
// ActiveEra) reaches its era. The date is when ActiveEra reaches it:
// activeEraStart + (era - activeEra) x eraMs, or eras from now without a start.
export function unbondingSchedule({ chunks = [], currentEra = null, activeEra = null, activeEraStart = null, eraMs = 0, now = Date.now() } = {}) {
    const eraNow = n(currentEra) ?? n(activeEra);
    let withdrawable = 0n, readyCount = 0;
    const pending = [];
    for (const c of chunks) {
        const era = Number(c.era), value = toBig(c.value);
        if (eraNow != null && era <= eraNow) { withdrawable += value; readyCount++; continue; }
        const erasLeft = eraNow == null ? null : era - eraNow;
        // basis (lib/countdown-text.js): 'start' from the era start, 'eras' from the read time, null without a date.
        let eta = null, basis = null;
        if (Number(eraMs) > 0) {
            if (n(activeEra) != null && n(activeEraStart) != null) { eta = Number(activeEraStart) + (era - Number(activeEra)) * Number(eraMs); basis = 'start'; }
            else if (erasLeft != null) { eta = Number(now) + erasLeft * Number(eraMs); basis = 'eras'; }
        }
        pending.push({ value: value.toString(), era, erasLeft, eta, basis });
    }
    pending.sort((a, b) => a.era - b.era);
    return { withdrawable: withdrawable.toString(), readyCount, pending, eraMs: Number(eraMs) > 0 ? Number(eraMs) : null };
}

const etaOf = (block, at) => (at && n(at.blockMs) && n(at.block) != null ? Number(at.now) + (Number(block) - Number(at.block)) * Number(at.blockMs) : null);
// A block that may be unknown (Infinity: VoteLockingPeriod unreadable) as the model carries it: null.
const known = (b) => (Number.isFinite(b) ? b : null);
// The account's votes, prior and delegation as votingOf records them, to tell
// an account change from blocks going by.
const votingKey = (dem) => JSON.stringify([!!dem.delegating, toBig(dem.prior && dem.prior.amount).toString(), Number(dem.prior && dem.prior.until) || 0,
    (dem.votes || []).map(v => [Number(v.index), typeof v.aye === 'boolean' ? v.aye : null, v.conviction || null, toBig(v.balance).toString()]).sort((x, y) => x[0] - y[0])]);

// A running vote's conviction lock, said beside its countdown (spec 2026-11-29 section 12.3, D8): the lock periods
// (0 for None and split votes) and how many days they hold after the end (null when VoteLockingPeriod or the block
// time is unreadable). Display only; nothing signed reads it.
function convictionAfter(dem, index, at) {
    const v = (dem.votes || []).find(x => Number(x.index) === Number(index));
    const periods = (v && LOCK_PERIODS[v.conviction]) || 0;
    const per = lockPeriodOf(dem.lockingPeriod);
    const ms = n(at.blockMs);
    const extraDays = !periods ? 0 : Number.isFinite(per) && ms ? Math.round((periods * per * ms) / 86400000) : null;
    return { periods, extraDays };
}

export function democracyActions(dem, at = {}) {
    if (!dem) return null;
    const block = Number(at.block) || 0;
    const proj = projectDemocracyLocks(dem, { now: block });
    const eta = (b) => (Number.isFinite(b) ? etaOf(b, at) : null);
    if (proj.mode === 'delegating') {
        const u = proj.undelegate;
        return { mode: 'delegating', remove: [], cancel: [], unlock: false, rejigFirst: false,
            lockNow: (at.lockAmount != null ? toBig(at.lockAmount) : proj.current.amount).toString(),
            undelegate: { target: dem.target, conviction: dem.conviction, lockUntil: known(u.until), lockUntilEta: eta(u.until),
                lockAmount: u.amount.toString(), freeAtOnce: u.until <= block, byPrior: u.byPrior, rejigFirst: u.rejigFirst,
                betterAfter: u.betterAfter, betterAfterEta: u.betterAfter ? eta(u.betterAfter) : null } };
    }
    const remove = [], cancel = [], waitFor = [];
    for (const v of proj.votes) {
        if (v.state === 'ongoing') { cancel.push({ index: v.index, end: v.end, eta: eta(v.end), ...convictionAfter(dem, v.index, at) }); waitFor.push(v.index); }
        else if (v.state === 'unknown') waitFor.push(v.index);   // no referendum info read: offer nothing for it
        else if (v.safe) remove.push({ index: v.index, state: v.state, lockUntil: v.lockUntil });
    }
    // The lock as the pallet last set it: every recorded vote and the prior.
    const lockNow = at.lockAmount != null && toBig(at.lockAmount) > 0n ? toBig(at.lockAmount) : proj.current.amount;
    const b = proj.batch;
    const lockAfter = b.lock;
    const lockedUntil = b.prior.until > block ? b.prior.until : null;
    const prior = proj.current.prior.until > block && proj.current.prior.amount > 0n
        ? { amount: proj.current.prior.amount.toString(), until: proj.current.prior.until, eta: eta(proj.current.prior.until) } : null;
    return {
        mode: 'direct', remove, cancel, waitFor, rejigFirst: b.rejigFirst, voting: votingKey(dem),
        // Any prior on record, ended or not: Cancel vote leads with an unlock.
        priorOnRecord: proj.current.prior.amount > 0n,
        unlock: lockAfter < lockNow,
        lockNow: lockNow.toString(), lockAfter: lockAfter.toString(),
        freed: (lockNow > lockAfter ? lockNow - lockAfter : 0n).toString(),
        // Only the prior stays under conviction; a running vote is the cancel line's.
        lockedUntil, lockedUntilAmount: lockedUntil ? b.prior.amount.toString() : '0', lockedUntilEta: lockedUntil ? eta(lockedUntil) : null,
        // The prior as it stands, and the winning votes kept out of the batch
        // until their own conviction lock ends.
        prior,
        // until null: VoteLockingPeriod could not be read, so its end is unknown.
        held: proj.held.map(h => ({ index: h.index, amount: h.amount.toString(), until: known(h.until), eta: eta(h.until) }))
    };
}

// What lowering lock `id` to `to` adds to Transferable (balanceBreakdown with
// frozen before and after), and the part of the cleared lock that stays staked.
// heldBy: the largest other lock or freeze (not staking) that keeps part of
// the cleared amount locked, so staking is not blamed for it.
export function unlockGain(snap, id, to) {
    const own = (l) => lockIdText(l.id) === id;
    const before = toBig(snap.frozen);
    const target = toBig(to);
    const after = min(before, max(target, largest([...(snap.locks || []).filter(l => !own(l)), ...(snap.freezes || [])])));
    const transferable = (frozen) => balanceBreakdown({ ...snap, frozen }).transferable;
    const gain = sat(transferable(after), transferable(before));
    const ownAmount = largest((snap.locks || []).filter(own));
    const cleared = sat(ownAmount, target);
    const stuck = sat(cleared, gain);
    const others = [...(snap.locks || []).filter(l => !own(l) && lockIdText(l.id) !== 'staking '), ...(snap.freezes || [])]
        .reduce((a, l) => (toBig(l.amount) > toBig(a && a.amount) ? l : a), null);
    const byOther = others ? min(stuck, sat(min(toBig(others.amount), ownAmount), target)) : 0n;
    const stake = snap.staking && snap.staking.bonded ? toBig(snap.staking.total) : 0n;
    return { spendable: gain.toString(), staysStaked: min(sat(stuck, byOther), stake).toString(),
        heldBy: byOther > 0n ? { id: lockIdText(others.id), amount: toBig(others.amount).toString() } : null };
}

export function lockActions(snap = {}) {
    const locks = snap.locks || [];
    const lockOf = (id) => largest(locks.filter(l => lockIdText(l.id) === id));
    const st = snap.staking || {};
    let withdraw = null;
    if (st.bonded && Array.isArray(st.chunks) && st.chunks.length) {
        const sched = unbondingSchedule({ chunks: st.chunks, currentEra: st.currentEra, activeEra: st.activeEra, activeEraStart: st.activeEraStart, eraMs: snap.eraMs, now: snap.now });
        const signer = st.controller || snap.address || null;
        withdraw = { ...sched, active: st.active == null ? null : toBig(st.active).toString(), spans: Number(st.spans) || 0, controller: st.controller || null, stash: st.stash || snap.address || null, signer,
            controllerDiffers: !!(st.controller && snap.address && String(st.controller) !== String(snap.address)) };
    }
    const demLock = lockOf('democrac');
    const at = { block: snap.block, blockMs: snap.blockMs, now: snap.now, lockAmount: demLock > 0n ? demLock.toString() : null };
    const dem = snap.democracy && (demLock > 0n || (snap.democracy.votes || []).length || snap.democracy.delegating)
        ? democracyActions(snap.democracy, at)
        : null;
    // A cancelled vote: what the next unlock frees, from the same plan without that vote.
    const afterCancel = (c) => unlockGain(snap, 'democrac', democracyActions({ ...snap.democracy, votes: (snap.democracy.votes || []).filter(v => v.index !== c.index) }, at).lockAfter);
    const democracy = dem && dem.mode === 'direct'
        ? { ...dem, ...unlockGain(snap, 'democrac', dem.lockAfter), cancel: dem.cancel.map(c => ({ ...c, ...afterCancel(c) })) }
        : dem;
    const v = snap.elections && snap.elections.voter;
    const elections = v ? { votes: Number(v.votes) || 0, stake: toBig(v.stake).toString(), deposit: toBig(v.deposit).toString() } : null;
    const stakingLock = lockOf('staking ');
    const orphan = stakingLock > 0n && !st.bonded && snap.address ? { stash: snap.address, amount: stakingLock.toString() } : null;
    return { withdraw, democracy, elections, orphan };
}

// After migrateCurrency: the "staking " lock is no longer in balances.locks.
export function lockRemoved(locks) {
    return !Array.from(locks || []).some(l => lockIdText(l && l.id) === 'staking ');
}

function batchAll(api, calls) {
    if (calls.length === 1) return calls[0];
    if (!(api.tx.utility && typeof api.tx.utility.batchAll === 'function')) throw new Error('This runtime has no utility.batchAll; do the steps one at a time from your wallet app.');
    return api.tx.utility.batchAll(calls);
}
const call = (api, section, method) => {
    const f = api.tx[section] && api.tx[section][method];
    if (typeof f !== 'function') throw new Error(`This runtime has no ${section}.${method}.`);
    return f;
};
const ELECTIONS = ['elections', 'phragmenElection', 'electionsPhragmen'];
// What the batch does: its removes, the unlock, and the lock it leaves.
const planKey = (d) => JSON.stringify(d ? [d.remove.map(r => Number(r.index)).sort((x, y) => x - y), !!d.unlock, d.lockAfter, d.lockedUntil, d.lockedUntilAmount] : null);
// The account's democracy state from the chain now: votingOf, its referenda,
// the block and VoteLockingPeriod (null when it cannot be read, which the
// projection treats as unbounded). null when unreadable.
async function liveDemocracy(api, address) {
    const q = (api && api.query) || {};
    if (!(q.system && typeof q.system.number === 'function')) return null;
    const [dem, block] = await Promise.all([readDemocracy(q, address), q.system.number()]);
    const raw = api.consts && api.consts.democracy ? api.consts.democracy.voteLockingPeriod : null;
    const period = Number.isFinite(lockPeriodOf(raw)) ? lockPeriodOf(raw) : null;
    return dem ? { dem: { ...dem, lockingPeriod: period }, block: Number(String(block)) } : null;
}
const STALE = 'Your votes or locks changed since this page loaded. Reload to see the safe options.';
// The plan changed with the account as drawn: only blocks went by.
const MOVED_ON = 'Time has moved on since this page loaded: a vote lock or a referendum has ended, so what can be removed or unlocked is different now. Reload to see the safe options.';
const PERIOD_UNREAD = 'The vote lock period could not be read from the chain just now, so these removals cannot be checked. Reload and try again.';
const blockText = (b) => Number(b).toLocaleString('en-US');
const pdexText = (v) => `${formatPlanck(toBig(v).toString())} PDEX`;
// Cancel vote refused: the referendum could end first and its vote's lock
// merge with an earlier one into more PDEX for longer (issue #73).
const stretchText = (index, end, x) => `Cancelling this vote now could keep more PDEX locked for longer. Referendum #${index} ends at block ${blockText(end)}; `
    + 'if it has ended by the time this transaction is included and your side wins, '
    + (x.held === 'vote'
        ? `the ${pdexText(x.amount)} of this vote ${Number.isFinite(x.until) ? 'would' : 'could'} stay locked until block ${blockText(x.stretchedTo)}, `
            + `when your earlier vote lock of ${pdexText(x.priorAmount)} ends, `
            + `${Number.isFinite(x.until) ? `instead of block ${blockText(x.until)}` : 'even if its own conviction lock ends sooner'}. `
        : `your earlier vote lock of ${pdexText(x.amount)} would stay `
            + `${Number.isFinite(x.stretchedTo) ? `until block ${blockText(x.stretchedTo)}` : 'until your vote\'s conviction lock ends'} instead of block ${blockText(x.until)}. `)
    + 'Leave the vote in place; once the referendum ends, this panel shows when it can be removed.';

// What a button signs. { error } when it cannot be offered to this wallet;
// else { key, label, params, buildTx(api), verify?(api), check?(api) }.
export function lockActionSpec(kind, model, address, { connected = null, isSame = (a, b) => String(a) === String(b), ref = null } = {}) {
    const a = (model && model.actions) || {};
    const own = connected && isSame(connected, address);
    const needOwn = 'Connect this account\'s wallet to do this.';
    if (kind === 'withdraw') {
        const w = a.withdraw;
        if (!w || toBig(w.withdrawable) <= 0n) return { error: 'Nothing has finished unbonding yet.' };
        if (!connected || !isSame(connected, w.signer)) {
            return { error: w.controllerDiffers
                ? `This stash's controller is a different account (${short(w.signer)}). Connect the controller account to withdraw; the runtime only accepts withdrawUnbonded from it.`
                : 'Connect this account\'s wallet to withdraw.' };
        }
        return { key: 'staking.withdraw', label: 'Withdraw unstaked PDEX', params: {},
            buildTx: (api) => call(api, 'staking', 'withdrawUnbonded')(w.spans) };
    }
    if (kind === 'democracy-unlock') {
        const d = a.democracy;
        if (!d || d.mode !== 'direct' || (!d.remove.length && !d.unlock)) return { error: 'Nothing to remove or unlock right now.' };
        if (!own) return { error: needOwn };
        const label = !d.remove.length ? 'Unlock voted PDEX' : d.unlock ? 'Remove votes and unlock' : 'Remove finished votes';
        return { key: 'democracy.unlock', label, params: { n: d.remove.length, unlock: !!d.unlock, freed: d.unlock ? d.freed : null,
            spendable: d.unlock ? d.spendable : null, staked: d.unlock ? d.staysStaked : null },
            // Re-read first: votes, the prior or a referendum may have changed
            // since the panel was drawn; a different plan needs a new review.
            buildTx: async (api) => {
                const live = await liveDemocracy(api, address);
                const plan = live && democracyActions(live.dem, { block: live.block, lockAmount: d.lockNow });
                if (planKey(plan) !== planKey(d)) {
                    if (live && live.dem.lockingPeriod == null) throw new Error(PERIOD_UNREAD);
                    // The account as drawn: only blocks went by (a lock or a referendum ended).
                    throw new Error(d.voting && plan && plan.voting === d.voting ? MOVED_ON : STALE);
                }
                const calls = [];
                const unlock = () => call(api, 'democracy', 'unlock')(address);
                // Whenever a prior is on record, even with no final unlock:
                // removeVote's PriorLock::accumulate would carry a prior that
                // has ended by inclusion forward to the new block.
                if (d.rejigFirst) calls.push(unlock());
                for (const r of d.remove) calls.push(call(api, 'democracy', 'removeVote')(r.index));
                if (d.unlock) calls.push(unlock());
                return batchAll(api, calls);
            } };
    }
    if (kind === 'democracy-cancel') {
        const d = a.democracy;
        const c = d && (d.cancel || []).find(x => Number(x.index) === Number(ref));
        if (!c) return { error: 'That vote is not one that can be cancelled here.' };
        if (!own) return { error: needOwn };
        return { key: 'democracy.removeVote', label: `Cancel vote on referendum #${c.index}`, params: { ref: c.index, spendable: c.spendable, staked: c.staysStaked },
            // Re-read first, as Remove votes and unlock does: the vote, its
            // referendum, the prior and the block now. A referendum that ended
            // since the panel was drawn makes removeVote accumulate a
            // conviction lock. One still running may end before inclusion
            // (the wallet, a multisig's other signers): refuse when that could
            // hold a larger earlier lock until the vote's later date (#73).
            // With a prior on record, unlock first: should it end before
            // inclusion, removeVote would carry it forward.
            buildTx: async (api) => {
                const live = await liveDemocracy(api, address);
                const v = live && !live.dem.delegating ? (live.dem.votes || []).find(x => Number(x.index) === Number(c.index)) : null;
                if (!v) throw new Error(STALE);
                const info = (live.dem.referenda || {})[v.index];
                if (!(info && info.ongoing)) throw new Error('This referendum has just ended; reload to see the safe options.');
                const x = cancelStretchesPrior(v, info.end, live.dem.prior, live.dem.lockingPeriod);
                if (x) throw new Error(stretchText(v.index, info.end, x));
                const remove = call(api, 'democracy', 'removeVote')(c.index);
                return toBig(live.dem.prior && live.dem.prior.amount) > 0n ? batchAll(api, [call(api, 'democracy', 'unlock')(address), remove]) : remove;
            } };
    }
    if (kind === 'democracy-undelegate') {
        const d = a.democracy;
        if (!d || d.mode !== 'delegating') return { error: 'This account is not delegating its votes.' };
        if (!own) return { error: needOwn };
        return { key: 'democracy.undelegate', label: 'Undelegate votes', params: { target: d.undelegate && d.undelegate.target },
            // Any prior on record: unlock first, or undelegate's accumulate
            // carries a prior that has ended by inclusion to the new date.
            buildTx: (api) => (d.undelegate && d.undelegate.rejigFirst
                ? batchAll(api, [call(api, 'democracy', 'unlock')(address), call(api, 'democracy', 'undelegate')()])
                : call(api, 'democracy', 'undelegate')()) };
    }
    if (kind === 'elections-remove') {
        if (!a.elections) return { error: 'This account has no council vote.' };
        if (!own) return { error: needOwn };
        return { key: 'elections.removeVoter', label: 'Remove council vote', params: {},
            buildTx: (api) => {
                const sec = ELECTIONS.find(s => api.tx[s] && typeof api.tx[s].removeVoter === 'function');
                if (!sec) throw new Error('This runtime has no elections.removeVoter.');
                return api.tx[sec].removeVoter();
            } };
    }
    if (kind === 'migrate-currency') {
        const o = a.orphan;
        if (!o) return { error: 'This account has no leftover staking lock.' };
        if (!connected) return { error: 'Connect a wallet first. Any account can submit this, not only the one with the lock.' };
        const read = async (api) => lockRemoved(await api.query.balances.locks(o.stash));
        return { key: 'staking.migrateCurrency', label: 'Remove leftover staking lock', params: { stash: o.stash },
            buildTx: (api) => call(api, 'staking', 'migrateCurrency')(o.stash),
            verify: async (api) => ((await read(api)) ? 'applied' : null),
            check: async (api) => ((await read(api))
                ? { ok: true, text: 'The leftover staking lock is gone. The PDEX it held is transferable again.' }
                : { ok: false, text: 'The transaction was included, but the staking lock is still there. Refresh in a minute; if it stays, contact the Polkadex team.' }) };
    }
    return { error: 'This action is not available here.' };
}
