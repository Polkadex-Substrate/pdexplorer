// The Unstake popup's chunk list (designer spec cto-team/plans/2026-11-29-unstaking-countdown.md, section 5): the one
// chain read script.js refreshWithdrawableUnbonded makes when the popup opens, and what the popup then shows.
// Import-light (the api is passed in); tested in test/countdown-surfaces.test.js.
//
// The read (at open, never on a timer): Staking.Bonded (whose key signs withdrawUnbonded, F-057), the ledger,
// CurrentEra (pallet_staking's withdraw_unbonded frees at current_era; ActiveEra only when CurrentEra cannot be read,
// as before) and ActiveEra with its start, which dates the chunks still unbonding; the era length from the constants.
// The view: the withdrawable amount and whether the row and its button show (the chain's answer, exactly as before:
// more than zero at CurrentEra), and the countdown list of the chunks still unbonding (lib/countdown-text.js). The
// countdown never shows the button; only the next read at open does.

import { unbondingSchedule } from './lock-actions.js';
import { chunkListHtml, clockPanelHtml } from './countdown-text.js';

const some = (o) => (o && typeof o.isSome === 'boolean' ? (o.isSome ? o.unwrap() : null) : (o == null ? null : o));
const num = (x) => { if (x == null) return null; const v = Number(typeof x.toNumber === 'function' ? x.toNumber() : x.toString()); return Number.isFinite(v) ? v : null; };
const soft = (p) => Promise.resolve(p).then((v) => v, () => null);

// null when the account has no ledger.
export async function readUnstakeChunks(api, address) {
    const st = api.query.staking;
    const bondedOpt = await st.bonded(address);
    const controller = bondedOpt && bondedOpt.isSome ? bondedOpt.unwrap().toString() : String(address);
    const ledger = some(await st.ledger(controller));
    if (!ledger) return null;
    const [cur, act] = await Promise.all([typeof st.currentEra === 'function' ? soft(st.currentEra()) : null, typeof st.activeEra === 'function' ? soft(st.activeEra()) : null]);
    const a = some(act);
    const c = (api.consts && api.consts.staking) || {}, babe = (api.consts && api.consts.babe) || {};
    const eraMs = num(c.sessionsPerEra) * num(babe.epochDuration) * num(babe.expectedBlockTime);
    return {
        controller,
        chunks: Array.from(ledger.unlocking || []).map(u => ({ value: String(u.value.toString()), era: num(u.era) })),
        currentEra: num(some(cur)), activeEra: a ? num(a.index) : null, activeEraStart: a && a.start != null ? num(some(a.start)) : null,
        eraMs: eraMs > 0 ? eraMs : null
    };
}

// read: readUnstakeChunks's answer; fig(planck) gives the figure. listHtml is '' when nothing is still unbonding.
// clockHtml (spec 13.1): the full live clock for the soonest pending chunk, above the list; its bar and CK-12 start at
// eta - bondingDuration x eraMs (bondingDuration: the staking constant script.js already holds). Display only.
export function unstakePopupView(read, { now = Date.now(), fig = (v) => String(v), bondingDuration = null } = {}) {
    if (!read) return { withdrawable: '0', showWithdraw: false, listHtml: '', clockHtml: '' };
    // CurrentEra decides; the era start dates only the chunks still unbonding (with no start: whole eras from now).
    const s = unbondingSchedule({ chunks: read.chunks, currentEra: read.currentEra, activeEra: read.activeEra, activeEraStart: read.activeEraStart, eraMs: read.eraMs || 0, now });
    const next = s.pending.filter(p => p.eta != null).sort((a, b) => a.eta - b.eta)[0];
    const bd = Number(bondingDuration), eraMs = Number(s.eraMs);
    const span = bd > 0 && eraMs > 0 ? bd * eraMs : null;
    const key = `unstake:${read.controller}`;
    const clockHtml = next ? clockPanelHtml({ eta: next.eta, basis: next.basis, amount: fig(next.value), key,
        start: span == null ? null : Number(next.eta) - span, days: span == null ? null : Math.round(span / 86400000) }, now) : '';
    // The soonest line is keyed to the clock (it follows the digits) and, when it is the only one, hidden while it runs.
    return { withdrawable: s.withdrawable, showWithdraw: BigInt(s.withdrawable) > 0n, listHtml: chunkListHtml(s.pending, { now, fig, eraMs: s.eraMs, clockKey: clockHtml ? key : null }), clockHtml };
}
