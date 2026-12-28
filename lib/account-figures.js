// The account's figures after an action, from the connected node AT the action's block (CEO: "when I claim payout, the
// unpaid rewards updates almost instantly. Can you update the other cards in the grids, such as transferable etc at the
// same time?"). The Unpaid Rewards tile follows what the block's events proved; the balance cards used to wait for
// /api/wallet, which reads the explorer's own node and indexes, and the breakdown was not re-read for a payout at all.
//
// The post-action core (lib/post-action.js, lead()) tells this file about an inclusion BEFORE it tells the page's
// components. One bounded read of the account at that block (system.account, the staking ledger and what the breakdown
// panel uses, all of one block hash) is drawn, and then the components are told, so every card changes in one paint:
// Total Balance and its USD line, Total Staked, Send and Unstake, an open Send or Stake dialog's available amount
// (lib/stake-refresh.js known()), the Balance breakdown (lib/balance-locks-view.js drawLocks()) and Claimed Rewards
// (lib/wallet-sections.js claimed(): the sum of this account's staking.Rewarded events in the transaction).
// Nothing here works out where a reward went or what a fee was: a figure is what the chain holds, or it is not drawn.
//
//   the read is slow      the components are told after FIGURES_HOLD_MS, as before; a later answer (up to
//                         FIGURES_READ_MS) is still drawn
//   it fails, or no hash  the components are told at once: the server's copy brings the figures, as before
//   an older block        never drawn over a newer one: known() and drawLocks() compare heights
//   the block is replaced undone(): what it drew goes back in the same paint as the Unpaid tile, and the best block is
//                         read once (the server may have taken the replaced block over already)
//   the tab is hidden     no read and no clock; one read on return (resume())
// One read per result, never a poll. Every timer is the page's injected clock and ends with its read.

import { readStakeFigures, STAKE_KEY } from './stake-refresh.js';
import { readAccountLocks } from './balance-locks-chain.js';
import { describeAccountLocks } from './balance-locks.js';
import { locksShown, drawLocks, forgetLocks } from './balance-locks-view.js';
import { REFRESH_UI } from './refresh-ui.js';

export const FIGURES_HOLD_MS = REFRESH_UI.showDelayMs;   // T1: a wait nobody is shown an indicator for
export const FIGURES_READ_MS = 8000;
const FIGURE_DOMAINS = ['balance', 'staking.ledger', 'locks'];

// What the transaction's own events paid this account, in planck (Rewarded { stash, dest, amount }; before that
// { stash, amount }), whatever the reward's destination is.
export function rewardedTo(events, address, same = (a, b) => a === b) {
    let sum = 0n;
    for (const r of Array.isArray(events) ? events : []) {
        const e = r && r.event;
        if (!e || String(e.section) !== 'staking' || !/^Reward(ed)?$/.test(String(e.method)) || !e.data || e.data[0] == null || !same(String(e.data[0]), address)) continue;
        try { sum += BigInt(String(e.data[e.data.length - 1])); } catch (err) { /* not an amount: nothing is claimed about it */ }
    }
    return sum;
}

// The account at one block: { block, stake (readStakeFigures' shape), locks (the breakdown panel's model) }. Throws when
// a read fails or the node answers for another block.
export async function readAccountFigures(api, address, hash, block) {
    const at = await api.at(hash);
    const view = { query: at.query, consts: at.consts || api.consts, tx: api.tx };
    const [stake, snap] = await Promise.all([readStakeFigures(view, address), readAccountLocks(view, address)]);
    if (stake.block !== Number(block)) throw new Error('the node answered for another block');
    return { block: stake.block, stake, locks: JSON.parse(JSON.stringify({ address: String(address), ...describeAccountLocks(snap) })) };   // as the route serves it
}

//   post (lead), api() -> the connected node's api, data() -> the payload My Account shows
//   stake { known, fresh, forget, expect }, sections { claimed, unclaimed, paintClaimed }
export function createAccountFigures({ doc, post, api, data, stake, sections, same = (a, b) => a === b, setTimer, clearTimer }) {
    const runs = new Map();   // run id -> { shown, key }: what a replaced block takes back
    let missed = null;        // the newest result that came in while the tab was hidden
    const sameAccount = (a, b) => { if (a == null || b == null) return false; try { return a === b || !!same(a, b); } catch (e) { return false; } };
    const visible = () => doc.visibilityState !== 'hidden';
    const isShown = (a) => (sameAccount((data() || {}).address, a) && !!doc.getElementById('wallet-total-value')) || locksShown(doc, a, sameAccount);

    // One read per account shown, all drawn together; an answer nobody waits for any more (live) is dropped.
    function read({ shown, block, hash, key, live }, draw) {
        const one = (a) => new Promise((resolve) => {
            const cut = setTimer(() => resolve(null), FIGURES_READ_MS);
            readAccountFigures(api(), a, hash, block).then(resolve, () => resolve(null)).then(() => clearTimer(cut));
        });
        const all = shown.map(one);
        if (key === STAKE_KEY) shown.forEach((a, i) => stake.expect(a, block, all[i].then(f => f && f.stake)));   // a stake's own part shares this read
        return Promise.all(all).then((figs) => figs.forEach((f, i) => { if (f && live() && isShown(shown[i])) draw(shown[i], f); }));
    }
    const drawAt = (run, key) => (a, f) => {
        stake.known(a, f.stake, f.block, run);
        drawLocks(doc, a, f.locks, { block: f.block, run, key, same: sameAccount });
    };

    function included({ changes, block, hash, events, run, key, live }) {
        const accounts = [];
        for (const c of changes) if (c.account != null && c.domains.some(d => FIGURE_DOMAINS.includes(d)) && !accounts.some(a => sameAccount(a, c.account))) accounts.push(c.account);
        for (const a of accounts) {
            const planck = rewardedTo(events, a, sameAccount);
            if (planck > 0n) {
                const eras = events.filter(r => r?.event?.section === 'staking' && r.event.method === 'PayoutStarted')
                    .map(r => Number(r.event.data?.[0])).filter(Number.isFinite);
                sections.claimed({ address: a, run, block, hash: hash?.toString(), eras, planck });
            }
        }
        const shown = accounts.filter(isShown);
        const result = { shown, block, hash, run, key, live };
        if (shown.length) runs.set(run, { shown, key });
        const node = api();
        const can = shown.length && hash != null && Number.isFinite(block) && node && typeof node.at === 'function';
        if (can && !visible() && !(missed && missed.block > block)) missed = result;
        if (!can || !visible()) { sections.paintClaimed(); return null; }
        return new Promise((resolve) => {
            let hold = null;
            const go = () => { if (hold !== null) clearTimer(hold); hold = null; if (live()) sections.paintClaimed(); resolve(); };
            hold = setTimer(go, FIGURES_HOLD_MS);
            read(result, drawAt(run, key)).then(go, go);
        });
    }
    function undone({ run, reason }) {
        const was = runs.get(run);
        runs.delete(run);
        if (missed && missed.run === run) missed = null;
        sections.unclaimed(run);
        stake.forget(run);
        forgetLocks(doc, run);
        // A stake reads the chain again itself (lib/stake-refresh.js withdraw); a failure proves no new state.
        if (was && reason === 'reorg' && was.key !== STAKE_KEY && visible()) best(was, () => !runs.has(run));
    }
    function best({ shown }, live) {
        const node = api();
        if (!node || typeof node.at !== 'function') return;
        Promise.resolve().then(() => node.rpc.chain.getHeader()).then((h) => read({ shown, block: Number(h.number.toString()), hash: h.hash, live }, (a, f) => {
            stake.fresh(a, f.stake);
            drawLocks(doc, a, f.locks, { block: f.block, same: sameAccount });
        })).catch(() => {});   // the figures from before the action stay
    }
    function resume() {
        const m = missed;
        missed = null;
        if (!m || !m.live()) return;
        const shown = m.shown.filter(isShown);
        if (shown.length) read({ ...m, shown }, drawAt(m.run, m.key)).catch(() => {});
    }
    post.lead({ included, undone, resume });
    return { included, undone, resume };
}
