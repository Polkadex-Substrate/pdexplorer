// The price page's words and figures (nav pages spec 2026-12-24, WP2, "Price"): the names on the time axis for every range,
// stale and flat read from the feed's own timestamps and prices, the source line and the four tiles.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { pricePageChartConfig } from '../lib/chart-configs.js';
import { escapeHtml } from '../lib/html-escape.js';
import { parse } from './helpers/head-page.js';
const P = await import('../lib/price-view.js').catch(() => ({}));
const need = (n) => { assert.equal(typeof P[n], 'function', `lib/price-view.js does not export ${n}`); return P[n]; };

const HOUR = 3600000, DAY = 24 * HOUR;
const END = new Date(2026, 11, 26, 14, 0).getTime();   // local time, as the page shows it
const series = (days, step, price = () => 0.18) => Array.from({ length: Math.round(days * DAY / step) + 1 }, (_, i, a) => ({ timestamp: END - days * DAY + i * step, price: price(i), volume24h: 10 }));
const labels = (h) => pricePageChartConfig(h, false).data.labels;
const text = (html) => parse(html).document.body.textContent.replace(/\s+/g, ' ').trim();
// The names Chart.js would draw: the hook the config gives the scale, on a stand-in for the scale.
const drawn = (h, { width = 1000, phone = false } = {}) => {
    const cfg = pricePageChartConfig(h, false, { phone }), x = cfg.options.scales.x;
    const axis = { options: x, chart: { width }, getLabels: () => cfg.data.labels, ticks: null };
    assert.equal(typeof x.afterBuildTicks, 'function', 'the axis picks no points to name');
    x.afterBuildTicks(axis);
    return axis.ticks.map(t => cfg.data.labels[t.value]);
};

describe('the time axis', () => {
    test('two days or less: the time of day', () => assert.deepEqual([labels(series(2, HOUR))[0], labels(series(2, HOUR)).at(-1)], ['14:00', '14:00']));
    test('7, 30, 90 and 120 days: day and month, however many points', () => {
        for (const days of [7, 30, 90, 120]) for (const step of [HOUR, DAY]) {
            const l = labels(series(days, step));
            assert.equal(l.at(-1), '26 Dec', `${days} days`);
            assert.ok(l.every(x => /^\d{1,2} [A-Z][a-z]{2}$/.test(x)), `${days} days: ${l[0]}`);
        }
    });
    test('longer: month and year, however few points', () => {
        for (const step of [DAY, 30 * DAY]) assert.deepEqual([labels(series(360, step))[0], labels(series(360, step)).at(-1)], ['Dec 2025', 'Dec 2026']);
    });
    test('no range names a day or a month twice in a row, none is empty, and there are 12 names at most', () => {
        for (const [days, step] of [[2, HOUR], [7, HOUR], [30, HOUR], [90, HOUR], [120, DAY], [130, DAY], [365, DAY], [1500, DAY]]) {
            const names = drawn(series(days, step));
            assert.ok(names.length >= 3 && names.length <= 12, `${days} days: ${names.length} names`);
            assert.ok(names.every((n, i) => n && n !== names[i - 1]), `${days} days: ${names.join(' | ')}`);
        }
    });
    test('at 640 and below, 6 at most; and never more than there is room for', () => {
        assert.equal(pricePageChartConfig(series(30, HOUR), false, { phone: true }).options.scales.x.ticks.maxTicksLimit, 6);
        assert.equal(pricePageChartConfig(series(30, HOUR), false).options.scales.x.ticks.maxTicksLimit, 12);
        for (const days of [7, 30, 365]) assert.ok(drawn(series(days, HOUR * 6), { phone: true }).length <= 6);
        assert.ok(drawn(series(365, DAY), { width: 250, phone: true }).length <= 3);
        assert.ok(drawn(series(30, HOUR), { width: 0 }).length >= 1);
    });
    test('axisTicks leaves out a first day that is only part there: its name would be written over the next', () => {
        assert.deepEqual(need('axisTicks')(['1', '2', '2', '2', '2', '3', '3', '3', '3'], 12), [1, 5]);
        assert.deepEqual(P.axisTicks(['1', '1', '1', '2', '2', '2', '3'], 12), [0, 3, 6]);
        assert.deepEqual(P.axisTicks([], 12), []);
    });
    test('one point, and none', () => { assert.deepEqual(labels(series(0, HOUR)), ['14:00']); assert.deepEqual(labels([]), []); });
});

describe('stale and flat, from the feed itself', () => {
    const facts = (o) => need('priceFacts')({ now: END, ...o });
    test('stale: the newest point is more than 24 hours old, wherever it comes from', () => {
        assert.equal(facts({ history: series(1, HOUR) }).stale, false);
        assert.equal(facts({ history: [], latest: { timestamp: END - DAY } }).stale, false);
        assert.equal(facts({ history: [], latest: { timestamp: END - DAY - 1 } }).stale, true);
        assert.equal(facts({ history: series(1, HOUR), latest: { timestamp: END - 9 * DAY } }).stale, false, 'the history is newer');
        assert.deepEqual(facts({ history: [], latest: null }), { last: null, stale: false, flat: false });
    });
    test('flat: two points or more, and the high is the low', () => {
        assert.equal(facts({ history: series(30, HOUR) }).flat, true);
        assert.equal(facts({ history: series(30, HOUR, i => 0.18 + (i === 4 ? 1e-6 : 0)) }).flat, false);
        assert.equal(facts({ history: series(0, HOUR) }).flat, false);
    });
    test('the summary: the price and its change; when stale, the chip and the time of the last update in place of the change', () => {
        const f = need('priceSummaryHtml'), latest = { price: 0.179851, pctChange24h: 1.234, timestamp: END };
        assert.equal(text(f(latest, { stale: false }, escapeHtml)), '$0.17985 +1.23% (24h)');
        const at = new Date(2026, 10, 26, 14, 5).getTime();
        const old = f({ ...latest, timestamp: at }, { stale: true, last: at }, escapeHtml);
        assert.equal(text(old), '$0.17985 Stale Last update 26 Nov 2026, 14:05.');
        assert.ok(parse(old).document.querySelector('.ui-chip.is-wait .bx-time-five'));
        assert.equal(f(null, { stale: false }, escapeHtml), 'No price data yet.');
    });
    test('the change tile: 0.00% in no colour when nothing moved, green up, red down', () => {
        const change = (h) => { const e = parse(need('priceStatsHtml')(h, '30D')).document.querySelector('.price-change'); return [e.textContent, e.className]; };
        assert.deepEqual(change(series(30, DAY)), ['0.00%', 'price-change']);
        assert.deepEqual(change(series(1, DAY, i => 1 + i)), ['+100.00%', 'price-change positive']);
        assert.deepEqual(change(series(1, DAY, i => 2 - i)), ['-50.00%', 'price-change negative']);
        assert.deepEqual(change(series(1, DAY, i => 1 - i * 1e-6)), ['0.00%', 'price-change'], 'never "-0.00%"');
    });
});

test('one source is a source, more are sources; a provider with no points is not named', () => {
    const f = need('priceSourceText');
    assert.equal(f({ coingecko: { label: 'CoinGecko', count: 5 }, cmc: { label: 'CoinMarketCap', count: 0 } }), 'Source: CoinGecko');
    assert.equal(f({ a: { label: 'A', count: 1 }, b: { count: 2 } }), 'Sources: A, b');
    assert.equal(f(undefined), '');
});
test('the four tiles, and nothing for a period without prices', () => {
    const d = parse(need('priceStatsHtml')(series(30, DAY, i => 0.1 + i / 100), '30D')).document;
    const grid = d.querySelector('.staking-summary-grid.ui-tiles');
    assert.equal(grid.getAttribute('data-tiles'), String(grid.children.length));
    assert.deepEqual(Array.from(grid.children).map(c => c.textContent.trim()), ['30D change+300.00%', '30D high$0.4', '30D low$0.1', '30D volume$310']);
    assert.equal(P.priceStatsHtml([], '7D'), '');
    assert.equal(P.priceStatsHtml([{ timestamp: END, price: undefined }], '7D'), '');
});
test('a history of years is read without running out of arguments', () => {
    const h = Array.from({ length: 300000 }, (_, i) => ({ timestamp: END - i * 60000, price: 1 }));
    assert.doesNotThrow(() => { need('priceStatsHtml')(h, 'ALL'); P.priceFacts({ history: h, now: END }); P.priceAxisLabels(h); });
});
