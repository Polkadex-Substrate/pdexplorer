// Time in words, for every list (nav pages spec 2026-12-24, section 1.4). Import-free: script.js, lib/balance-locks.js
// and server.js share this one copy.

// "1 day", "2 days", "0 days", "12,345 items". many is the plural word, the singular with an s when left out.
export const plural = (n, one, many = one + 's') => `${Number(n).toLocaleString('en-US')} ${Number(n) === 1 ? one : many}`;

// How long ago ts (ms) was. An unknown time must look unknown: Date.now() - null is a confident "56.6 years ago"
// (audit F-114), so anything that is not a real time is a hyphen. Rows reach back to 2021, so hours are not the largest
// unit (audit F-127).
export function timeAgo(ts, now = Date.now()) {
    const at = Number(ts);
    if (!Number.isFinite(at) || at <= 0) return '-';
    const s = Math.floor((now - at) / 1000);
    if (s < 0) return 'just now';   // clock skew between browser and chain
    const MIN = 60, HOUR = 3600, DAY = 86400;
    const [n, unit] = s < MIN ? [s, 'sec'] : s < HOUR ? [Math.floor(s / MIN), 'min'] : s < DAY ? [Math.floor(s / HOUR), 'hr']
        : s < 30 * DAY ? [Math.floor(s / DAY), 'day'] : s < 365 * DAY ? [Math.floor(s / (30 * DAY)), 'month']
            : [Number((s / (365.25 * DAY)).toFixed(1)), 'year'];
    return `${plural(n, unit)} ago`;
}
