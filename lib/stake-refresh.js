// My Account after a stake (WP4 of design 2026-11-22-stake-card-simple-and-advanced.md, section 6 state 20; UX
// spec 2026-11-22-post-action-refresh-ux.md, sections 0, 2, 5 and 9: balances SWAP, nominations SWAP plus LATER).
//
// After a staking action of the Stake card (staking.bondNominate: a first stake, an addition, a change of validators
// or of where rewards go) is in a block with clean events, the post-action core (lib/post-action.js) tells this
// component. It reads the account from the chain (readStakeFigures, the same fields /api/wallet serves) and changes,
// in place, what My Account shows of it: Total Balance and Total Staked with the neutral wash, the Stake button's
// words (SC-150, SC-151) and the "Your validators" card (its own re-read, which keeps
// today's "count from the next election" wording). Nothing is remounted, and nothing changes for a transaction that
// failed, was dropped or usurped, or never reached a block. One that ended without proof (processed, unverified) gets
// a plain re-read that draws only what the chain has. A withdrawal (reorg, or failed after a block) re-reads the
// chain, with the same wash. A read that returns a block older than the inclusion is not drawn.
// This file adds no timer: the core's own poll asks again, and its deadline marks the tile "May be behind" (S14).
//
// While the action is tracked (in a block, and the server's copy has not caught up yet, at most the chain poll
// deadline), tracked(address) gives its block: the card shows SC-141 when it is opened again. adopt(payload) takes
// the server's later copy in place when it differs from the page only in what this file paints (and opens or closes
// Send and Unstake to match it).
//
// A chain read outranks a server copy older than its block (review of 2026-11-23): until the server's freshness has
// that block, overlay(payload) keeps the chain's balance and stake figures over the copy (adopt and the full
// renderWalletDashboard both go through it), so the card never plans a first stake on a bonded account. A withdrawal
// re-reads the chain (a reorg of one action never undoes another); a 'recheck' (processed, unverified, confirmed)
// is a plain re-read that claims nothing. A chain read opens Send and Unstake only where their own gate closed them.
//
// Opus review of 2026-11-23: only the tracked stake's own reorg or failed notice withdraws it (the core's run id on
// its notices), tracking ends once the server has the stake's block (an equal copy, a copy taken in place or drawn
// in full), and a withdrawal whose chain read fails never turns a bonded account into "0 staked": the figures stay
// and Total Staked is marked "May be behind" (S14).
//
// The Lead's ruling of 2026-11-23: while that mark is on because a read failed (a withdrawal the chain could not
// re-read, or the core giving up on the stake's read), the page cannot tell bonded from unbonded. The payload's
// staking.ledgerRead is then LEDGER_UNSETTLED: the card refuses with SC-109b as for a failed ledger read, Unstake is
// closed with its title, and the mark stays, until a successful chain read or a server copy replaces the figures.
//
// Opus review 2 of 2026-11-23: a stake in a block that no chain read has reached is unsettled too. From its in-block
// notice until a chain read at or beyond its block is drawn (the core's poll, a re-read, or the one read a re-open of
// the card makes) or a server copy at or beyond that block arrives, the page still holds the copy from before the
// stake, so the payload is LEDGER_UNSETTLED (a failed read, or a node behind the block, never lets the card plan bond
// on an account bonded in it). Total Staked is marked only once the core gives up, as before. A withdrawn stake keeps
// its block as the floor: a server copy older than it settles nothing, since it predates the block the stake was in
// and may be in again (resent); a copy or chain read at or beyond it does.

//
// CEO, December 2026 (a payout's cards change together): lib/account-figures.js reads the account at an action's block and
// hands the figures over: known() draws them for ANY action and keeps them over an older server copy exactly as a stake's
// own read is kept (compared by block height, never older over newer); fresh() draws a plain read. A stake whose figures are already drawn reads nothing itself,
// and expect() lets it wait for the read on its way. An open Send dialog's available amount follows every paint, so Max
// and the figure beside it are always the same one.
//
// Several actions can be in blocks at once, and any of those blocks can be replaced, in any order. Every action whose block
// drew figures has its own entry (lib/drawn-log.js), a stake's own read too: forget(run) takes that action's out, so the
// page and what is held over the server's copy go to the newest action still in its block, or to what was there before the
// first of them. Newer figures that took over since (a server copy with the block, a plain read, fresh()) stay. A read
// that answers after a newer block was drawn is not drawn; it gets its place under it. A stake withdraws itself (it reads
// the chain first), and figures from before a withdrawn stake never call the bonded state settled. With another account on
// the page it only leaves what is held, and its block stays the floor. An entry is keyed by its action's block, and figures
// are compared by the block they were read at: a stake's own read can be of a later block, and holds until the server has it.
// Figures read under the floor are drawn unsettled and marked, and not at all where they would turn a bonded account into
// "0 staked". The floor is the highest block of the account's unread or withdrawn stakes, until a read or copy reaches it.

import { balanceBreakdown, accountBalances, sendableBalance } from './balance-locks.js';
import { caughtUp, pollDeadlineMs, samePayload } from './freshness.js';
import { STAKE_COPY, LEDGER_UNSETTLED } from './stake-plan.js';
import { chipHtml, linePanelHtml } from './ui-parts.js';
import { STRINGS } from './refresh-ui.js';
import { linked, drawnOver, placeUnder, unlink } from './drawn-log.js';

export const STAKE_KEY = 'staking.bondNominate';
const unsettled = (d) => !!(d && d.staking && d.staking.ledgerRead === LEDGER_UNSETTLED);
// The action bar's gates as script.js draws them (renderWalletDashboard), with today's titles.
const GATES = [
    { id: 'wallet-act-send', key: 'send', on: (d) => sendableBalance(d) > 0, title: 'No transferable balance available.' },
    { id: 'wallet-act-unstake', key: 'unstake', on: (d) => Number((d.staking || {}).activeStaked || 0) > 0 && !unsettled(d), title: 'No active bond to unstake.' }
];
export const STAKE_DOMAINS = Object.freeze(['balance', 'staking.ledger', 'staking.nominations']);

// planck (u128 as text or codec) to a PDEX number, exactly as server.js formatPDEX does for /api/wallet.
export function pdexOf(balance) {
    try {
        const planck = BigInt(String(balance == null ? 0 : balance.toString()));
        return Number(planck / 1000000000000n) + Number(planck % 1000000000000n) / 1e12;
    } catch (e) { return Number(balance) / 1e12; }
}
const some = (o) => (o && typeof o.isSome === 'boolean' ? (o.isSome ? o.unwrap() : null) : o || null);

// The account's balance and stake from the chain, in the shape of /api/wallet's balance and staking blocks (the
// fields the page reads), plus the block the read saw. Throws when a read fails.
export async function readStakeFigures(api, address) {
    const q = api.query;
    const [account, bondedOpt, nominatorsOpt, number] = await Promise.all([q.system.account(address), q.staking.bonded(address),
        q.staking.nominators(address), q.system.number ? q.system.number() : null]);
    const bonded = some(bondedOpt);
    const controller = bonded ? String(bonded) : address;
    const ledger = some(await q.staking.ledger(controller));
    const spendable = balanceBreakdown(accountBalances(account.data, api.consts.balances && api.consts.balances.existentialDeposit));
    const free = pdexOf(account.data.free), reserved = pdexOf(account.data.reserved);
    const totalStaked = ledger ? pdexOf(ledger.total) : 0;
    const nominators = some(nominatorsOpt);
    const targets = nominators ? Array.from(nominators.targets || []).map(t => String(t)) : [];
    return {
        block: number == null ? null : Number(number.toString()),
        balance: { free, reserved, total: free + reserved, transferable: pdexOf(spendable.transferable), transferableAllowDeath: pdexOf(spendable.transferableAllowDeath) },
        staking: { isStaker: totalStaked > 0, isNominator: targets.length > 0, totalStaked, activeStaked: ledger ? pdexOf(ledger.active) : 0,
            activeStakedPlanck: ledger ? String(ledger.active.toString()) : '0',
            unlocking: ledger ? Array.from(ledger.unlocking || []).reduce((t, u) => t + pdexOf(u.value), 0) : 0,
            nominating: targets, ledgerRead: 'ok', controller: bonded ? controller : null }
    };
}

// The page's payload with the figures read from the chain. A validator already named on the page keeps its name.
export function withFigures(data, fig, same = (a, b) => a === b) {
    const old = (data && data.staking) || {};
    const named = (a) => { const v = (old.nominating || []).find(x => same(x.address, a)); return { address: a, name: v ? v.name : null }; };
    const staking = { ...old, ...fig.staking };
    if (Array.isArray(fig.staking.nominating)) staking.nominating = fig.staking.nominating.map(v => (typeof v === 'string' ? named(v) : v));
    return { ...data, balance: { ...(data && data.balance), ...fig.balance }, staking };
}

// My Account's Stake button (SC-150 with no stake, SC-151 with one; a stake that could not be read is not called none).
export function stakeButtonHtml(staking, esc) {
    const st = staking || {};
    const [a, b] = Number(st.totalStaked) > 0 || st.ledgerRead === 'failed' ? ['SC-151', 'SC-151s'] : ['SC-150', 'SC-150s'];
    return `<button class="wallet-action-btn" id="wallet-act-stake"><i class='bx bx-plus-circle'></i>`
        + `<div><strong data-sc="${a}">${esc(STAKE_COPY[a])}</strong><span data-sc="${b}">${esc(STAKE_COPY[b])}</span></div></button>`;
}
// SC-109c in the figure slot when the stake could not be read (fidelity review ruling c).
const stakedText = (data, pdex, esc) => { const st = (data && data.staking) || {}; return st.ledgerRead === 'failed' ? esc(STAKE_COPY['SC-109c']) : `${pdex(st.totalStaked)} PDEX`; };
// The Total Staked tile (a failed ledger read says so, never 0).
export function stakedTileHtml(data, { pdex, esc }) {
    return `<div class="staking-summary-card"><div class="label" id="wallet-staked-label">Total Staked</div><div class="value" id="wallet-staked-value">${stakedText(data, pdex, esc)}</div></div>`;
}
// A /stake shortcut that cannot open the card: SC-121 in the read-only callout (with no wallet: lib/stake-intro.js).
export function stakeIntentNoteHtml(id, esc) {
    return linePanelHtml('is-info', 'bx-info-circle', `<span data-sc="${id}">${esc(STAKE_COPY[id])}</span>`, ' id="stake-intent-note"');
}

//   doc       the page            post   the post-action core (subscribe)
//   data      () => the payload My Account shows      setData(payload) makes it the page's payload
//   read      (address) => readStakeFigures(...)      onData(payload, tracked) the card, if open, follows
//   nominations (address) re-reads the "Your validators" card       fmt { pdex, esc, usd(total) }
//   actions   { send, unstake }: the handlers of the action bar's Send and Unstake, for a button the server's copy opens
export function createStakeRefresh({ doc, post, data, setData, read, same = (a, b) => a === b, fmt, now = Date.now, onData = () => {}, nominations = null, actions = {} }) {
    const { pdex, esc, usd = null } = fmt;
    let last = null;   // { address, block, run, at, before, prev, applied }: the tracked action (run: the core's run id)
    let bestRead = null;   // A best-head refresh is not an action, but late action reads still have to beat it.
    const behindBest = (address, block) => bestRead && sameAccount(address, bestRead.address) && block != null && block < bestRead.block;
    let held = null;   // { address, block, fig, passed }: the chain figures on the page and the block they were read at, until the server has it (passed: fresh() drew newer ones)
    let pend = null;   // { address, block }: a stake's block no chain read has reached (or a withdrawn stake's): unsettled
    let log = [];      // { address, block, run, stake, before, prev, mark }: the actions whose blocks drew figures (mark, prev: held)
    let owed = null;   // a withdrawn stake's entry while its figures are still on the page (the chain is being read again)
    let coming = null; // { address, block, figures }: the read at an action's block that is on its way
    const bound = new WeakSet();   // action buttons that have their click handler
    const sameAccount = (a, b) => { if (a == null || b == null) return false; try { return a === b || !!same(a, b); } catch (e) { return false; } };
    const mine = (a) => !!last && sameAccount(last.address, a);
    const freshness = (block) => ({ v: 1, chainHead: block, pending: [] });
    // The first read of a stake just in a block is on its way: unsettled, but not marked before the core gives up.
    const waiting = () => !!last && !last.applied && !last.gaveUp && sameAccount(last.address, (data() || {}).address);
    const reaches = (block, floor) => block == null || Number(block) >= floor;
    const heldFor = (address) => (held && sameAccount(held.address, address) ? held : null);
    const figuresOf = (d) => ({ balance: d.balance || {}, staking: d.staking || {},
        serverHead: caughtUp('staking.ledger', d.freshness, d.freshness?.chainHead) ? d.freshness.chainHead : null });
    const owedBy = (d) => (owed && sameAccount(owed.address, d.address) ? owed : null);
    // The page's figures without those of a withdrawn stake.
    const pageBefore = (d) => (owedBy(d) ? owed.before : figuresOf(d));
    // Figures from before a withdrawn stake: it may be in a block again, so they settle nothing about the bond.
    const gone = (b) => ({ ...b, gone: true, staking: { ...b.staking, ledgerRead: LEDGER_UNSETTLED } });
    // The block an unread or withdrawn stake was in: older figures settle nothing. A lower one never replaces it.
    const floorOf = (address) => (pend && sameAccount(pend.address, address) ? pend.block : null);
    const setFloor = (address, block) => { pend = { address, block: Math.max(block, floorOf(address) ?? block) }; };
    // Figures over d; under the floor they stay unsettled and never turn a bonded account into "0 staked".
    const over = (d, fig, block, floor) => (floor == null || reaches(block, floor) ? withFigures(d, fig, same) : back(d, gone(fig)));

    function tracked(address) {
        if (!mine(address)) return null;
        const d = data();
        if (now() - last.at >= pollDeadlineMs('staking.ledger', d && d.freshness)) return null;
        if (d && caughtUp('staking.ledger', d.freshness, last.block)) return null;
        return { block: last.block };
    }
    function wash(el) {
        el.classList.remove('is-value-changed');
        void el.offsetWidth;   // restart the one-shot wash (T5)
        el.classList.add('is-value-changed');
    }
    function setText(id, text) {
        const el = doc.getElementById(id);
        if (!el || el.textContent === text) return;
        el.textContent = text;
        wash(el);
    }
    // Only what changed is touched; nodes stay, so focus and scroll stay (U3, U4).
    function paint(next) {
        setText('wallet-staked-value', stakedText(next, pdex, (s) => s));
        const total = next.balance ? next.balance.total : 0;
        setText('wallet-total-value', `${pdex(total)} PDEX`);
        const value = doc.getElementById('wallet-total-value');
        const sub = value && value.parentNode ? value.parentNode.querySelector('.value-usd') : null;
        if (sub && sub.getAttribute('data-pdex-amount') !== String(total)) { sub.setAttribute('data-pdex-amount', String(total)); if (usd) sub.innerHTML = usd(total); }
        const avail = doc.getElementById('send-available');
        const text = next.balance ? pdex(sendableBalance(next, (doc.getElementById('send-keep-alive') || {}).checked !== false)) : null;
        if (avail && text !== null && avail.textContent !== text) avail.textContent = text;
        const btn = doc.getElementById('wallet-act-stake');
        if (btn) {
            const box = doc.createElement('div');
            box.innerHTML = stakeButtonHtml(next.staking, esc);
            const want = box.querySelector('div');
            const have = btn.querySelector('div');
            if (have && want && have.innerHTML !== want.innerHTML) have.innerHTML = want.innerHTML;
        }
    }
    // Send and Unstake open or close with the server's copy (a first stake opens Unstake), in place, with today's
    // titles. Only from the server's copy: it arrives after the page cleared any "could not be refreshed" block.
    // fromChain: a chain read opens only a button its own gate closed (its title), never one the page blocked.
    function gates(next, fromChain = false) {
        for (const g of GATES) {
            const b = doc.getElementById(g.id);
            if (!b) continue;
            const on = g.on(next);
            if (on && b.disabled && (!fromChain || b.getAttribute('title') === g.title)) {
                b.disabled = false;
                b.removeAttribute('title');
                if (!bound.has(b) && typeof actions[g.key] === 'function') b.addEventListener('click', actions[g.key]);
                bound.add(b);
            } else if (!on && !b.disabled) {
                bound.add(b);   // enabled when drawn: it has its handler
                b.disabled = true;
                b.setAttribute('title', g.title);
            }
        }
    }
    // S14 on Total Staked when the core gives up on a read (no timer here: the core's deadline); it stays while the
    // bonded state is unsettled.
    function behind(on) {
        on = on || (unsettled(data()) && !waiting());
        const label = doc.getElementById('wallet-staked-label');
        if (!label) return;
        const mark = label.querySelector('.ui-chip');
        if (on && !mark) label.insertAdjacentHTML('beforeend', chipHtml('is-wait is-bare', 'bx-error', STRINGS.S14, esc));
        else if (!on && mark) mark.remove();
    }
    function take(next) {
        setData(next);
        paint(next);
        if (!unsettled(next)) behind(false);
        try { onData(next, tracked(next.address)); } catch (e) { /* the card follows on its own next open */ }
    }
    // The bonded state cannot be told: these figures stay, marked, and the card and Unstake refuse until a read settles it.
    function unsure(d, mark = true) {
        const next = { ...d, staking: { ...((d && d.staking) || {}), ledgerRead: LEDGER_UNSETTLED } };
        take(next);
        gates(next, true);
        if (mark) behind(true);
    }
    // A server copy with the chain figures over it while the server is behind the block they were read at.
    function cover(next) {
        if (next) owed = null;   // this copy is on the page now
        if (!held || !next || !sameAccount(held.address, next.address)) return next;
        const caught = block => caughtUp('staking.ledger', next.freshness, block);
        if (caught(held.block)) { held = null; return next; }
        // A server copy can replace the base under several still newer actions.
        // Roll back to that copy, never to a covered action or a different account.
        const base = linked(log, held).find(e => !caught(e.mark.block));
        if (base && base.before && (!base.prev || caught(base.prev.block)) &&
            caught(next.freshness?.chainHead) && next.freshness.chainHead > (base.before.serverHead ?? -1)) {
            base.prev = null;
            const floor = base.before.floor;
            base.before = { ...figuresOf(next), floor: caught(floor) ? null : floor };
        }
        return withFigures(next, held.fig, same);
    }
    // A server copy older than the unread (or withdrawn) stake's block does not settle the page.
    function keep(next) {
        if (!pend || !next || !sameAccount(pend.address, next.address) || caughtUp('staking.ledger', next.freshness, pend.block)) return next;
        return { ...next, staking: { ...(next.staking || {}), ledgerRead: LEDGER_UNSETTLED } };
    }
    // The server has the tracked stake's block: tracking ends (not while a later read of its own is held, which it takes
    // back itself), and the bonded state is settled.
    function settled(copy) {
        if (!copy) return;
        const own = last && log.some(e => e.run === last.run && e.mark === held);
        if (last && !own && sameAccount(last.address, copy.address) && caughtUp('staking.ledger', copy.freshness, last.block)) last = null;
        if (pend && sameAccount(pend.address, copy.address) && caughtUp('staking.ledger', copy.freshness, pend.block)) pend = null;
    }
    // A copy drawn in full (renderWalletDashboard).
    function overlay(next) {
        const out = keep(cover(next));
        settled(next);
        return out;
    }
    // A read no action's entry stands for is on the page: no entry puts older figures over it.
    function supersede() {
        for (const e of [...log, last]) if (e) e.before = null;
        owed = null;
    }
    // Chain figures read at block drawn in place; run: the action they belong to, in its own block at.
    function drawChain(d, fig, block, run = null, at = block) {
        const prev = heldFor(d.address);
        const stake = run != null && mine(d.address) && last.run === run;
        const floor = floorOf(d.address);
        const before = { ...(stake && last.before && last.prev === prev ? last.before : pageBefore(d)), floor };   // the floor comes back with these figures
        if (block != null && Number.isFinite(Number(block))) {
            held = { address: d.address, block: Number(block), fig };
            if (run != null) log = drawnOver(log, { address: d.address, block: Number(at), run, stake, before, prev, mark: held });
            owed = null;
        } else supersede();
        // A read at or beyond the stake's block: it is applied, and the bonded state is settled.
        if (floor != null && reaches(block, floor)) pend = null;
        if (mine(d.address) && reaches(block, last.block)) last.applied = true;
        const next = over(d, fig, block, floor);
        take(next);   // clears the mark when the read settles the bonded state
        gates(next, true);
        behind(false);   // marked while it is unsettled
    }
    // Figures read at a block (readAt) older than the ones drawn: never drawn over them. The action gets its place under the
    // first newer one, which is then what a replaced block goes back to.
    function placeLate(address, fig, block, run, stake, readAt) {
        log = linked(log, held);
        const above = placeUnder(log, readAt, (h) => (sameAccount(h.address, address) ? h.block : null));
        if (!above) return;
        const e = { address, block, run, stake, before: above.before, prev: above.prev, mark: { address, block: readAt, fig } };
        log.splice(log.indexOf(above), 0, e);
        above.prev = e.mark;
        if (!above.before) return;
        const floor = above.before.floor;
        above.before = { ...over(above.before, fig, readAt, floor), floor: readAt < floor ? floor : null };
    }
    // An action's figures at its block, read at readAt: every action's entry is made here, so that it has one at most and a
    // replaced block takes all of it out. The first read drawn for a block stays: a later one may hold newer blocks' figures.
    // False: not drawn.
    function drawAction(address, fig, block, run, readAt = block) {
        if (behindBest(address, readAt) || caughtUp('staking.ledger', data()?.freshness, readAt)) return false;
        const old = linked(log, held).find(e => e.run === run);
        if (old && old.block >= block) return false;
        if (old) undo(run);   // the same action in another block
        if (heldFor(address) && held.block > readAt) { placeLate(address, fig, block, run, mine(address) && last.run === run, readAt); return false; }
        drawChain(data(), fig, readAt, run, block);
        return true;
    }
    // The figures at an action's own block (lib/account-figures.js). False: another account, or the page is already as new.
    function known(address, fig, block, run) {
        const d = data();
        if (!d || !sameAccount(d.address, address) || caughtUp('staking.ledger', d.freshness, block)) return false;
        return drawAction(address, fig, block, run);
    }
    // An action's entry taken out. Its entry when its figures were the held ones, else null (newer ones stay).
    function takeOut(run) {
        log = linked(log, held);
        const e = log.find(x => x.run === run);
        if (!e) return null;
        log = log.filter(x => x !== e);
        if (bestRead && sameAccount(bestRead.address, e.address) && e.block <= bestRead.block) bestRead = null;
        if (e.stake && e.before) e.before = gone(e.before);
        unlink(e, [...log, last, owed], (x) => (x.before.gone ? gone(e.before) : e.before));
        // A later read of an older action holds the replaced block too: from here it counts for that action's own block only.
        for (const x of log) if (x.block < e.block && x.mark.block >= e.block) x.mark.block = x.block;
        if (held !== e.mark) return null;
        held = e.prev;
        return e;
    }
    // The page with the figures from before a replaced block; never "0 staked" for a stake that may be in a block again.
    function back(d, before) {
        const bonded = (x) => Number((x.staking || {}).totalStaked) > 0;
        return before.gone && bonded(d) && !bonded(before) ? { ...d, staking: { ...d.staking, ledgerRead: LEDGER_UNSETTLED } }
            : withFigures(d, { balance: before.balance, staking: before.staking }, same);
    }
    function undo(run) {
        const e = takeOut(run), d = data();
        if (!e || !d || !sameAccount(d.address, e.address)) return;
        // The tracked stake was on the page only through this action's read: it is unread again.
        if (mine(d.address) && !(held && held.block >= last.block)) { last.applied = false; setFloor(last.address, last.block); }
        if (!e.before) return;   // a later read of the chain is on the page
        if (e.before.floor != null) setFloor(d.address, e.before.floor);
        const next = keep(back(d, owed ? owed.before : e.before));
        owed = null;
        take(next);
        gates(next, true);
        behind(false);   // marked while the bonded state is unsettled
    }
    // That block was replaced: the newest action still in its block, or the page before the first, unless newer figures took over.
    function forget(run) {
        if (!last || last.run !== run) undo(run);
        else if (!mine((data() || {}).address)) release();   // on the page, the tracked stake takes its own back (withdraw)
    }
    // A read of the best block after a replaced one: drawn, not kept over the server's copies.
    function fresh(address, fig) {
        const d = data();
        const older = (x) => !!x && sameAccount(x.address, address) && x.block > fig.block;
        if (!d || !sameAccount(d.address, address) || behindBest(address, fig.block) || older(held) || older(pend) || caughtUp('staking.ledger', d.freshness, fig.block + 1)) return;
        supersede();
        bestRead = { address, block: fig.block };
        // Retain a best read over a lagging copy even after the only action
        // was replaced. Keep the identity of a surviving action's log entry.
        held = heldFor(address) || { address };
        Object.assign(held, { passed: true, fig, block: fig.block });
        const next = withFigures(d, fig, same);
        take(next);
        gates(next, true);
    }
    function expect(address, block, figures) { coming = { address, block, figures }; }
    // A stake's own read: the one already on its way for its block, when there is one.
    function readFor(want) {
        const c = coming;
        if (!c || !sameAccount(c.address, want.address) || c.block !== want.block) return read(want.address);
        coming = null;
        return c.figures.then(f => f || read(want.address));
    }
    // A plain chain read of the page's account, drawn unless it is older than the figures already drawn; claims nothing.
    function reread(address, ok = () => true) {
        return Promise.resolve().then(() => read(address)).then((fig) => {
            const d = data();
            if (!ok() || !d || !sameAccount(d.address, address)) return false;
            const floor = Math.max(held && sameAccount(held.address, address) ? held.block : -Infinity, mine(address) ? last.block : -Infinity,
                pend && sameAccount(pend.address, address) ? pend.block : -Infinity);
            if (fig.block != null && fig.block < floor) return false;
            if (fig.block != null && mine(address) && !last.applied) drawAction(address, fig, last.block, last.run, fig.block);   // a tracked stake's first read is its own
            else drawChain(d, fig, fig.block);
            return true;
        }, () => false);
    }

    function apply(address) {
        const want = last;
        return Promise.resolve().then(() => readFor(want)).then((fig) => {
            const d = data();
            if (last !== want || !d || !sameAccount(d.address, address)) return null;   // moved on (U13)
            if (fig.block != null && fig.block < want.block) return freshness(fig.block);   // the node is behind the block: asked again
            drawAction(address, fig, want.block, want.run, fig.block != null ? fig.block : want.block);
            want.applied = true;
            // Not drawn over a newer read of the chain: that one has this block, so it settles the bonded state. One that
            // fresh() drew over what is held stays as it is on the page.
            if (pend && heldFor(address) && reaches(held.block, pend.block)) {
                pend = null;
                const next = held.passed ? { ...d, staking: { ...d.staking, ledgerRead: 'ok' } } : withFigures(d, held.fig, same);
                take(next);
                gates(next, true);
            }
            if (nominations) { try { nominations(address); } catch (e) { /* its own card */ } }
            return freshness(fig.block != null ? fig.block : want.block);
        }, () => null);
    }
    // The tracked stake's block was replaced: its figures are no longer held over the server's copy, and its block is the floor.
    function release() {
        const was = last;
        last = null;
        setFloor(was.address, was.block);
        const e = takeOut(was.run);
        if (e && e.before) owed = e;
        return was;
    }
    // The chain is read again, so an earlier action still in its block stays drawn; when the read fails, what the page
    // showed under this action comes back, unless newer figures took its place. The stake's block stays the floor until a
    // read settles it.
    function withdraw(d) {
        const was = release();
        behind(false);
        if (!was.applied) {   // nothing drawn: the page is unsettled (marked now) until a read at or beyond the block
            try { onData(d, null); } catch (e) { /* nothing drawn */ }
        }
        reread(d.address, () => last === null).then((drawn) => {
            const now = data();
            if (drawn || last !== null || !pend || !now || !sameAccount(now.address, was.address) || !(was.applied || owedBy(now))) return;   // !pend: a server copy settled it
            const before = owedBy(now) && owed.before;
            owed = null;
            unsure(before ? back(now, before) : now);   // unsettled until a read settles it
        });
    }
    function reload(ctx = {}) {
        const d = data();
        if (!d || !d.address) return null;
        if (ctx.reason === 'account') { bestRead = null; last = null; held = null; pend = null; log = []; owed = null; return null; }
        if (ctx.reason === 'reorg' || ctx.reason === 'failed') {
            // Only the tracked stake's own notice: another action's reorg or failure leaves it as drawn.
            if (mine(d.address) && ctx.info && ctx.info.run != null && ctx.info.run === last.run) withdraw(d);
            return null;
        }
        if (ctx.reason === 'recheck') { reread(d.address); return null; }
        const included = ctx.reason === 'inBlock' && ctx.info && ctx.info.key === STAKE_KEY && ctx.block != null && Number.isFinite(Number(ctx.block));
        // before: the page at THIS inclusion (never an earlier action's), for a withdrawal the chain cannot re-read.
        if (included) {
            last = { address: d.address, block: Number(ctx.block), run: ctx.info.run, at: now(), before: pageBefore(d), prev: heldFor(d.address), applied: false };
            const own = linked(log, held).find(e => e.run === last.run && e.block >= last.block) || null;
            if (own) {   // its figures are on the page already, or under a newer action's
                own.stake = true;
                last.applied = true;
                if (nominations) { try { nominations(d.address); } catch (e) { /* its own card */ } }
                try { onData(d, tracked(d.address)); } catch (e) { /* the card follows on its own next open */ }
                return freshness(last.block);
            }
            setFloor(d.address, last.block);
            unsure(d, false);   // unsettled until a read reaches the block (unmarked while the core still polls)
        }
        if (included || (ctx.poll && mine(d.address) && !last.applied)) return apply(d.address);
        // Another action's inclusion (a payout, a transfer): this component reads nothing for it, so its poll ends here
        // (the page's own reload draws those).
        return ctx.poll && ctx.block != null && Number.isFinite(Number(ctx.block)) ? freshness(Number(ctx.block)) : null;
    }
    function state(s) {
        if (s === 'could-not-refresh' && last && !last.applied && mine((data() || {}).address)) { last.gaveUp = true; unsure(data()); }
        else if (s === 'current') behind(false);
    }
    if (post && typeof post.subscribe === 'function') post.subscribe(STAKE_DOMAINS.slice(), { account: () => { const d = data(); return d ? d.address : null; }, reload, state });

    // The server's copy of the page (an R2 poll): with nothing tracked, the same as before (equal: keep the page,
    // take the freshness; different: false, the caller draws it). While a stake is tracked, a copy that differs only
    // in balance and stake, and opens or closes no action, is taken in place.
    function adopt(copy) {
        const d = data();
        if (!d || !copy || !sameAccount(d.address, copy.address)) return false;
        const next = keep(cover(copy));
        if (samePayload(d, next)) { d.freshness = next.freshness; if (mine(d.address)) try { onData(d, tracked(d.address)); } catch (e) { /* follows later */ } settled(next); return true; }
        if (!mine(d.address)) return false;
        if (!samePayload({ ...d, balance: next.balance, staking: next.staking }, next)) return false;
        take(next);
        gates(next);
        settled(next);
        return true;
    }
    // The card opened by hand while the bonded state is unsettled: one fresh chain read (drawn only at or beyond the
    // block); a settled page reads nothing.
    function opened(address) {
        const d = data();
        if (d && unsettled(d) && sameAccount(d.address, address)) reread(address);
    }
    // The chain read again now, drawn when it is not older than the page: true when that worked (lib/open-result-view.js).
    const again = (address) => reread(address);
    return { tracked, again, adopt, reload, paint, overlay, opened, known, forget, fresh, expect };
}
