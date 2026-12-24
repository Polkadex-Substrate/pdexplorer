// The PDEX price page (nav pages spec 2026-12-24, WP2, "Price"): the words on the time axis, what the feed's own
// timestamps say about it (stale, flat), and the four tiles. Pure strings and numbers; times are the reader's local time.

import { chipHtml } from './ui-parts.js';

const DAY = 86400000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n) => String(n).padStart(2, '0');
const time = (d) => `${two(d.getHours())}:${two(d.getMinutes())}`;
const day = (d) => `${d.getDate()} ${MONTHS[d.getMonth()]}`;
const month = (d) => `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
const dateTime = (ts) => { const d = new Date(ts); return `${day(d)} ${d.getFullYear()}, ${time(d)}`; };
const range = (list) => list.reduce(([lo, hi], v) => [Math.min(lo, v), Math.max(hi, v)], [Infinity, -Infinity]);   // a long history is too long to spread

// One label per point, by the time the points cover: "14:00", "26 Nov" or "Nov 2026".
export function priceAxisLabels(history) {
    const at = history.map(p => Number(p.timestamp)), [from, to] = range(at);
    const word = to - from <= 2 * DAY ? time : to - from <= 120 * DAY ? day : month;
    return at.map(ts => word(new Date(ts)));
}

// Which points are named on the axis: the first one of each day (month, minute), so no name comes twice in a row, thinned
// evenly to at most limit.
export function axisTicks(labels, limit) {
    const starts = labels.map((_, i) => i).filter(i => !i || labels[i] !== labels[i - 1]);
    // A first day or month that is only part there would be written over the next one.
    if (starts.length > 2 && starts[1] - starts[0] < (starts[2] - starts[1]) / 2) starts.shift();
    const step = Math.ceil(starts.length / Math.max(1, limit));
    return starts.filter((_, i) => i % step === 0);
}

// history: the points of the period, oldest first. latest: the newest point the explorer holds, in the period or not.
export function priceFacts({ history = [], latest = null, now = Date.now() }) {
    const at = [latest, history[history.length - 1]].map(p => Number(p && p.timestamp)).filter(t => t > 0);
    const prices = history.map(p => Number(p.price)).filter(Number.isFinite), [low, high] = range(prices);
    const last = at.length ? Math.max(...at) : null;
    return { last, stale: last != null && now - last > DAY, flat: prices.length > 1 && high === low };
}

// "+1.20%" in green, "-1.20%" in red, "0.00%" in no colour.
function changeHtml(pct, tail = '') {
    const zero = Math.abs(pct) < 0.005;
    return `<span class="price-change${zero ? '' : pct > 0 ? ' positive' : ' negative'}">${zero ? '0.00' : (pct > 0 ? '+' : '') + pct.toFixed(2)}%${tail}</span>`;
}

// The meta line under the title. The 24 hour change is left out when the newest point is older than that.
export function priceSummaryHtml(latest, facts, esc) {
    if (!latest || typeof latest.price !== 'number') return 'No price data yet.';
    const p = latest.price, pct = latest.pctChange24h == null ? NaN : Number(latest.pctChange24h);
    const digits = p >= 1 ? 4 : p >= 0.01 ? 5 : 7;
    return `<span class="price-big">$${p.toLocaleString('en-US', { maximumFractionDigits: digits })}</span>`
        + (facts.stale ? ` ${chipHtml('is-wait', 'bx-time-five', 'Stale', esc)} <span>Last update ${dateTime(facts.last)}.</span>`
            : Number.isFinite(pct) ? ` ${changeHtml(pct, ' (24h)')}` : '');
}

export function priceSourceText(bySource) {
    const names = Object.entries(bySource || {}).filter(([, s]) => s && s.count > 0).map(([key, s]) => s.label || key);
    return names.length ? `${names.length > 1 ? 'Sources' : 'Source'}: ${names.join(', ')}` : '';
}

// The change, the high, the low and the volume of a period; '' when no point has a price.
export function priceStatsHtml(history, period) {
    const prices = history.map(p => Number(p.price)).filter(Number.isFinite);
    if (!prices.length) return '';
    const [low, high] = range(prices), first = prices[0], last = prices[prices.length - 1];
    const volume = history.map(p => Number(p.volume24h)).filter(Number.isFinite).reduce((a, b) => a + b, 0);
    const usd = (v) => '$' + v.toLocaleString('en-US', { maximumFractionDigits: v < 1 ? 6 : 4 });
    const tile = (label, value) => `<div class="staking-summary-card"><div class="label">${period} ${label}</div><div class="value">${value}</div></div>`;
    return '<div class="staking-summary-grid ui-tiles" data-tiles="4">'
        + tile('change', first > 0 ? changeHtml((last - first) / first * 100) : '-') + tile('high', usd(high)) + tile('low', usd(low))
        + tile('volume', volume > 0 ? '$' + volume.toLocaleString('en-US', { maximumFractionDigits: 0 }) : '-') + '</div>';
}
