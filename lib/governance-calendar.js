// The governance calendar's events that have no date: a cancelled referendum never reaches its planned end block. The
// List shows them last, with "No date"; the Month grid has no day for them, so a caption says how many there are.

const undated = (e) => !e.startTime && !e.endTime;

export const undatedLast = (events) => events.filter(e => !undated(e)).concat(events.filter(undated));

// The date cell's text when an event has no end: "No date" when it has no date at all, else a dash.
export const noEndText = (e) => (undated(e) ? 'No date' : '\u2014');

// A makeTable `directional` comparator on a time: an event without one stays last in both directions.
export const byTime = (key) => (a, b, dir) => {
    const x = a[key], y = b[key];
    if (!x || !y) return (x ? 0 : 1) - (y ? 0 : 1);
    return dir === 'desc' ? y - x : x - y;
};

export function undatedCaption(events) {
    const n = events.filter(e => e.kind === 'referendum' && e.status === 'Cancelled' && undated(e)).length;
    if (!n) return '';
    return n === 1 ? '1 cancelled referendum has no date. See List.' : `${n.toLocaleString('en-US')} cancelled referenda have no date. See List.`;
}
