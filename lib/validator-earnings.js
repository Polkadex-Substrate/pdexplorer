// Staking rewards in a period: a rate or a sum (spec cto-team/design/2026-12-23-account-page-spec.md, section 4).
//
// A payout to a validator's own stash can include commission taken from its nominators, so dividing it by the
// validator's own bond is not a return: an account with a 100 PDEX bond read "453% APR". Such a period gets the sum and
// the reason, never a percentage. A nominator's payouts are a return on its bond, so it keeps the rate. When the page
// cannot tell which it is, it shows the sum and says the rate is missing.
//
// Used by script.js renderWalletAprCard (My Account) and renderStakingAprCard (/staking-rewards). Import-free.

const DAY = 86400000;
export const inPeriod = (claimed, now, days) => (Array.isArray(claimed) ? claimed : [])
    .filter(r => r && r.timestamp && (!days || r.timestamp >= now - days * DAY));

// 'validator', 'nominator' or 'unknown' for one period (days 0: all time), from data the page already has.
//   claimed, unclaimed   the rows of /api/staking-rewards; each names the validator whose era was paid (null: not known)
//   validates            true when the account validates now; anything else is not evidence (it may wait for a seat)
//   nominates            true when it has nominations now
export function earningsRole({ address, claimed, unclaimed = [], days = 0, validates = null, nominates = null, now = Date.now(), same = (a, b) => a === b }) {
    const own = (r) => !!(r && r.validator && same(r.validator, address));
    const rows = inPeriod(claimed, now, days);
    if (validates === true || rows.some(own) || (unclaimed || []).some(own)) return 'validator';
    return nominates === true || rows.some(r => r.validator) || (unclaimed || []).some(r => r && r.validator) ? 'nominator' : 'unknown';
}

// The sum of a period, in words. label: '30d'. The heading, the amount and the note, all plain text.
export function earningsText({ address, claimed, role, days, label, bonded, now = Date.now(), same = (a, b) => a === b, pdex, number }) {
    const rows = inPeriod(claimed, now, days);
    const amount = `${pdex(rows.reduce((s, r) => s + (Number(r.amount) || 0), 0))} PDEX`;
    const payouts = `${number(rows.length)} payout${rows.length === 1 ? '' : 's'}`;
    // A period with payouts from other validators too (it nominated for a part of it) is not all validator earnings.
    const title = role === 'validator' && !rows.some(r => r.validator && !same(r.validator, address)) ? 'Validator earnings' : 'Staking earnings';
    const note = role === 'validator' ? `This can include commission from nominators, so it is not a return on the ${pdex(bonded)} PDEX bonded.`
        : 'No rate is shown: we could not check who paid them.';
    return { count: rows.length, title, heading: `${title}, ${String(label).toLowerCase()}`, amount, payouts, note };
}
