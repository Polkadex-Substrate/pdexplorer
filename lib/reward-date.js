// The Date column of the Staking Rewards table (#196). A claimed row's date is its payout's block time
// (`timestamp`); an unpaid row has no payout yet, so its date is when its era ended (`eraEnd`, ms or null, served
// by /api/staking-rewards from era_ends). Import-free.

const timeOf = (row) => {
    if (!row) return null;
    const t = Number(row.status === 'claimed' ? row.timestamp : row.eraEnd);
    return row.status === 'claimed'
        ? (row.timestamp ? t : null)
        : (row.eraEnd != null && row.eraEnd !== '' && Number.isFinite(t) && t > 0 ? t : null);
};
const eraOf = (row) => (row && row.era != null && Number.isFinite(Number(row.era)) ? Number(row.era) : -Infinity);

// The date sort, ascending (makeTable reverses it for descending): rows by time, claimed and unpaid interleaved;
// rows with no time after them all (the newest end), by era among themselves, so descending lists them first,
// newest era first. Ties by era, then block.
export function compareRewardDate(a, b) {
    const ta = timeOf(a), tb = timeOf(b);
    if (ta === null || tb === null) {
        if (ta !== tb) return ta === null ? 1 : -1;
        return eraOf(a) - eraOf(b);
    }
    return (ta - tb) || (eraOf(a) - eraOf(b)) || ((Number(a.block) || 0) - (Number(b.block) || 0));
}

// The Date cell of an unpaid row: the era's end (or that it is not known yet) over an "era ended" caption.
// esc: the page's HTML escaper; fmt: its local date and time formatter.
export function unpaidDateCellHtml(row, { esc, fmt }) {
    const era = esc(row && row.era != null ? row.era : '');
    const t = timeOf({ ...row, status: 'unclaimed' });
    const caption = '<div class="ui-caption">era ended</div>';
    if (t === null) {
        return `<div title="Not paid out yet. The time era ${era} ended is still being loaded."><span class="ui-quiet">Time not known yet</span>${caption}</div>`;
    }
    return `<div title="Not paid out yet. This is when era ${era} ended."><span style="white-space:nowrap;">${esc(fmt(t))}</span>${caption}</div>`;
}
