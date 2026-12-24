// Relative time in words (nav pages spec 2026-12-24, section 1.4): lib/relative-time.js holds the only copy of timeAgo
// and plural; script.js imports it. "1 mins ago" and "1 days ago" were on every list (audit finding 29).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readRepo, stripComments } from './helpers/source.js';
import { blocksToDays } from '../lib/balance-locks.js';

const RT = await import('../lib/relative-time.js').catch(() => ({}));
const need = (n) => { assert.equal(typeof RT[n], 'function', `lib/relative-time.js does not export ${n}`); return RT[n]; };
const NOW = Date.UTC(2026, 11, 24, 12, 0, 0), S = 1000, M = 60 * S, H = 60 * M, D = 24 * H;
const ago = (ms) => need('timeAgo')(NOW - ms, NOW);

describe('timeAgo(ts, now): one and more than one of every unit', () => {
    const CASES = [[S, '1 sec ago'], [2 * S, '2 secs ago'], [5 * S, '5 secs ago'], [59 * S, '59 secs ago'], [M, '1 min ago'], [2 * M, '2 mins ago'],
        [H, '1 hr ago'], [2 * H, '2 hrs ago'], [D, '1 day ago'], [2 * D, '2 days ago'], [29 * D, '29 days ago'], [30 * D, '1 month ago'], [60 * D, '2 months ago'],
        [365 * D, '1 year ago'], [366 * D, '1 year ago'], [730.5 * D, '2 years ago'], [877 * D, '2.4 years ago']];
    for (const [ms, want] of CASES) test(want, () => assert.equal(ago(ms), want));
    test('a clock behind the chain says "just now"', () => assert.equal(ago(-5 * S), 'just now'));
    test('an unknown time is a hyphen, never "56.6 years ago"', () => {
        for (const v of [null, undefined, NaN, 0, '', 'soon']) assert.equal(need('timeAgo')(v, NOW), '-', String(v));
    });
    test('now defaults to the clock', () => assert.equal(need('timeAgo')(Date.now() - 3 * H - 5 * S), '3 hrs ago'));
});

describe('plural(n, one, many)', () => {
    test('the word follows the number', () => {
        const plural = need('plural');
        assert.equal(plural(1, 'day', 'days'), '1 day');
        assert.equal(plural(2, 'day', 'days'), '2 days');
        assert.equal(plural(0, 'day', 'days'), '0 days');
        assert.equal(plural(1.5, 'day', 'days'), '1.5 days');
        assert.equal(plural(2, 'reply', 'replies'), '2 replies');
    });
    test('without a third argument the plural takes an s, and thousands are grouped', () => {
        assert.equal(need('plural')(2, 'item'), '2 items');
        assert.equal(need('plural')(12345, 'item'), '12,345 items');
    });
});

test('script.js imports both and keeps no copy of its own', () => {
    const src = stripComments(readRepo('script.js', import.meta.url));
    assert.match(src, /import \{[^}]*\btimeAgo\b[^}]*\} from '\.\/lib\/relative-time\.js'/);
    assert.ok(!/function timeAgo\(/.test(src), 'script.js still declares timeAgo');
});

test('a lock of one day reads "about 1 day", not "about 1 days" (lib/balance-locks.js)', () => {
    // 7,200 blocks of 12 seconds are one day.
    const perDay = 86400000 / 12000;
    assert.equal(blocksToDays(perDay, 12000), 1);
    const src = stripComments(readRepo('lib/balance-locks.js', import.meta.url));
    const daysText = new Function('plural', `${/const daysText = .*/.exec(src)[0]} return daysText;`)(RT.plural);
    assert.equal(daysText(1), 'about 1 day');
    assert.equal(daysText(2), 'about 2 days');
    assert.equal(daysText(0.4), 'under a day');
});
