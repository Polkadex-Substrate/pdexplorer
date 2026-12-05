// Unstaking countdown (CEO request 2026-11-29, cto-team/plans/2026-11-29-unstaking-countdown.md): the one formatter,
// lib/countdown-text.js. Import-free, no DOM, no clock of its own: every call is handed `now`. Spec section 7 T1 to T4
// and section 12.7 T13. Package 4 (spec 14.3): on the start and blocks bases the words are the clock cut short (S =
// ceil(left / 1000), each unit floored), "a minute" (CD-08) under 60 s; the eras basis is unchanged.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { leftText, countdownText, totalOf, CD_COPY } from '../lib/countdown-text.js';

const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);
const S = 1000, MIN = 60 * S, H = 60 * MIN, DAY = 24 * H;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const DASH = /[\u2013\u2014]/;
const abouts = (t) => (String(t).match(/\babout\b/gi) || []).length;
const short = (left, basis = 'start', eraMs = DAY) => countdownText({ eta: NOW + left, basis, form: 'short', eraMs }, NOW);

describe('T1 the formatter, fine basis (era start known)', () => {
    // Package 4 (spec 14.3): the clock's d, h and m, floored from S = ceil(left / 1000); "a minute" under 60 s.
    const TABLE = [
        [1, 'a minute'], [59 * S, 'a minute'], [60 * S, '1 minute'], [60 * S + 1, '1 minute'],
        [59 * MIN, '59 minutes'], [59 * MIN + 1, '59 minutes'], [H, '1 hour'], [H + MIN, '1 hour 1 minute'], [2 * H + 2 * MIN, '2 hours 2 minutes'],
        [23 * H + 59 * MIN, '23 hours 59 minutes'], [23 * H + 59 * MIN + 30 * S, '23 hours 59 minutes'], [DAY, '1 day'], [DAY + 1, '1 day'],
        [2 * DAY, '2 days'], [2 * DAY + 2 * H, '2 days 2 hours'], [3 * DAY + 4 * H, '3 days 4 hours'], [27 * DAY + 23 * H + 1 * S, '27 days 23 hours']
    ];
    for (const [left, want] of TABLE) {
        test(`${left} ms left reads "${want}"`, () => {
            assert.equal(leftText(left, 'start'), want);
            assert.equal(short(left), `Ready in about ${want} (${day(NOW + left)})`);
        });
    }
    test('zero or less left is the waiting state (CD-04), the date dropped', () => {
        assert.equal(leftText(0, 'start'), null);
        assert.equal(leftText(-5 * MIN, 'start'), null);
        assert.equal(short(0), 'Any moment now: waiting for the next era');
        assert.equal(short(-DAY), 'Any moment now: waiting for the next era');
    });
    test('never seconds, never "0 hours" or "0 minutes", "about" exactly once, singular and plural by count', () => {
        for (let left = 1; left < 40 * DAY; left += 7 * MIN + 13 * S + 1) {
            const t = short(left);
            assert.doesNotMatch(t, /second|\b0 (hours|minutes)\b/, t);
            assert.equal(abouts(t), 1, t);
            assert.doesNotMatch(t, /\b1 (days|hours|minutes)\b|\b([2-9]|\d\d+) (day|hour|minute)\b/, t);
        }
    });
    test('no em or en dash in any CD or CL string', () => {
        for (const [id, s] of Object.entries(CD_COPY)) assert.doesNotMatch(s, DASH, id);
    });
    test('the CD strings, verbatim from spec section 2.5', () => {
        assert.equal(CD_COPY['CD-01'], 'Ready in about {left}');
        assert.equal(CD_COPY['CD-03'], 'Ready within about a day');
        assert.equal(CD_COPY['CD-04'], 'Any moment now: waiting for the next era');
        assert.equal(CD_COPY['CD-05'], 'Any moment now');
        assert.equal(CD_COPY['CD-06'], 'Ready when the chain reaches era {era}');
        assert.equal(CD_COPY['CD-08'], 'a minute');
        assert.equal(CD_COPY['CD-10'], 'You can withdraw it here in about {left} ({date}).');
        assert.equal(CD_COPY['CD-11'], '{amount} PDEX in about {left} ({date})');
        assert.equal(CD_COPY['CD-12'], 'All {amount} PDEX: in about {left} ({date}).');
        assert.equal(CD_COPY['CD-13'], 'You can withdraw it here any moment now: waiting for the next era. Use Reload this section to check.');
        assert.equal(CD_COPY['CD-14'], '{amount} PDEX any moment now');
        assert.equal(CD_COPY['CD-15'], '{amount} PDEX ready when the chain reaches era {era}');
        // Review fix 2026-11-30: the total line read "any moment now: waiting" (two colons in one line); the second becomes a comma.
        assert.equal(CD_COPY['CD-16'], 'All {amount} PDEX: any moment now, waiting for the next era.');
        assert.equal(CD_COPY['CD-20'], 'Unstaking: {amount} PDEX.');
        assert.equal(CD_COPY['CD-21'], '{x} PDEX unlocking, next {next}');
        assert.equal(CD_COPY['CD-30'], '{amount} PDEX finished unstaking and is ready to withdraw.');
    });
    test('the forms: the locks line (CD-10, CD-13), a part (CD-11, CD-14, CD-15), the list item (CD-20), the stash fact (CD-21), the chip (CD-05)', () => {
        const at = (left, form, extra = {}) => countdownText({ eta: left == null ? null : NOW + left, basis: left == null ? null : 'start', form, ...extra }, NOW);
        assert.equal(at(3 * DAY + 4 * H, 'line'), `You can withdraw it here in about 3 days 4 hours (${day(NOW + 3 * DAY + 4 * H)}).`);
        assert.equal(at(-1, 'line'), CD_COPY['CD-13']);
        assert.equal(at(5 * H + 20 * MIN, 'part', { amount: '150' }), `150 PDEX in about 5 hours 20 minutes (${day(NOW + 5 * H + 20 * MIN)})`);
        assert.equal(at(0, 'part', { amount: '150' }), '150 PDEX any moment now');
        assert.equal(at(null, 'part', { amount: '150', era: 520 }), '150 PDEX ready when the chain reaches era 520');
        assert.equal(at(2 * DAY, 'short', { amount: '100' }), `100 PDEX: Ready in about 2 days (${day(NOW + 2 * DAY)})`);
        assert.equal(at(-1, 'short', { amount: '100' }), '100 PDEX: Any moment now: waiting for the next era');
        assert.equal(at(2 * DAY, 'next', { amount: '300' }), `300 PDEX unlocking, next ready in about 2 days (${day(NOW + 2 * DAY)})`);
        assert.equal(at(2 * DAY, 'chip'), `Until about ${day(NOW + 2 * DAY)}`);
        assert.equal(at(0, 'chip'), 'Any moment now');
    });
});

describe('T2 the coarse basis (no era start): days only, CD-03 in the last era', () => {
    test('above one era: days, rounded up; at or under one era: CD-03; zero: CD-04', () => {
        assert.equal(short(3 * DAY, 'eras'), `Ready in about 3 days (${day(NOW + 3 * DAY)})`);
        assert.equal(short(2 * DAY + 1, 'eras'), `Ready in about 3 days (${day(NOW + 2 * DAY + 1)})`);
        assert.equal(short(DAY + H, 'eras'), `Ready in about 2 days (${day(NOW + DAY + H)})`);
        assert.equal(short(DAY, 'eras'), `Ready within about a day (${day(NOW + DAY)})`);
        assert.equal(short(1, 'eras'), `Ready within about a day (${day(NOW + 1)})`);
        assert.equal(short(0, 'eras'), 'Any moment now: waiting for the next era');
        assert.equal(leftText(3 * DAY, 'eras'), '3 days');
    });
    test('never hours or minutes on the coarse basis', () => {
        for (let left = 1; left < 30 * DAY; left += 3 * H + 7 * MIN + 1) assert.doesNotMatch(short(left, 'eras'), /hour|minute|second/);
    });
});

describe('T3 no eta: CD-06, no countdown', () => {
    test('a chunk without an eta says the era it waits for', () => {
        assert.equal(countdownText({ eta: null, basis: null, form: 'short', era: 520 }, NOW), 'Ready when the chain reaches era 520');
        assert.equal(countdownText({ eta: null, basis: null, form: 'short', era: 520, amount: '5' }, NOW), '5 PDEX: Ready when the chain reaches era 520');
    });
});

describe('T4 the total line (section 2.6)', () => {
    const P = 10n ** 12n;
    const c = (value, left) => ({ value: String(value * P), era: 1, eta: NOW + left, basis: 'start' });
    test('none for one chunk, none for equal etas', () => {
        assert.equal(totalOf([c(5n, DAY)]), null);
        assert.equal(totalOf([c(5n, DAY), c(7n, DAY)]), null);
        assert.equal(totalOf([]), null);
    });
    test('different etas: the summed amount and the latest eta, CD-12; the waiting form when the last chunk waits', () => {
        const t = totalOf([c(5n, DAY), c(7n, 3 * DAY + 4 * H), c(1n, 2 * DAY)]);
        assert.deepEqual(t, { value: String(13n * P), eta: NOW + 3 * DAY + 4 * H, basis: 'start' });
        assert.equal(countdownText({ ...t, form: 'total', amount: '13' }, NOW), `All 13 PDEX: in about 3 days 4 hours (${day(NOW + 3 * DAY + 4 * H)}).`);
        assert.equal(countdownText({ ...t, form: 'total', amount: '13' }, NOW + 4 * DAY), 'All 13 PDEX: any moment now, waiting for the next era.');
    });
});

describe('T13 the formatter, basis blocks (section 12.1)', () => {
    const left = (ms, form = 'left') => countdownText({ eta: NOW + ms, basis: 'blocks', form }, NOW);
    test('under a day and 1 to 7 days as the fine basis; 7 days and more: the clock\'s days only (spec 14.3)', () => {
        assert.equal(leftText(5 * H + 20 * MIN, 'blocks'), '5 hours 20 minutes');
        assert.equal(leftText(3 * DAY + 4 * H, 'blocks'), '3 days 4 hours');
        assert.equal(leftText(7 * DAY - H, 'blocks'), '6 days 23 hours');
        assert.equal(leftText(7 * DAY, 'blocks'), '7 days');
        assert.equal(leftText(7 * DAY + 1, 'blocks'), '7 days');
        assert.equal(leftText(7 * DAY + 5 * H, 'blocks'), '7 days');
        assert.equal(leftText(960 * DAY, 'blocks'), '960 days');
        assert.equal(left(30 * DAY), `About 30 days left (${day(NOW + 30 * DAY)}).`);
    });
    test('zero: CL-04 on a row, CL-07 on a running referendum, CL-31 on the election; the date dropped', () => {
        assert.equal(left(0), 'Any moment now: waiting for the chain. Use Reload this section to check.');
        assert.equal(left(-H, 'earliest'), 'Any moment now: waiting for the chain. Use Reload this section to check.');
        assert.equal(left(0, 'ends'), 'It is due to end any moment now: waiting for the chain.');
        assert.equal(left(0, 'election'), 'The council election is due any moment now: waiting for the chain.');
    });
    test('the CL forms, verbatim (section 12.4), "about" exactly once, no seconds', () => {
        const at = NOW + 2 * DAY + 3 * H;
        assert.equal(left(2 * DAY + 3 * H, 'earliest'), `About 2 days 3 hours left at the earliest (${day(at)}): a winning vote with conviction stays locked longer.`);
        assert.equal(left(2 * DAY + 3 * H, 'ends'), `It ends in about 2 days 3 hours (${day(at)}).`);
        assert.equal(left(2 * DAY + 3 * H, 'election'), `The next council election is in about 2 days 3 hours (${day(at)}).`);
        for (let ms = 1; ms < 1000 * DAY; ms += 11 * H + 17 * MIN + 1) {
            for (const form of ['left', 'earliest', 'ends', 'election']) {
                const t = left(ms, form);
                assert.equal(abouts(t), 1, t);
                assert.doesNotMatch(t, /second/);
                if (ms >= 7 * DAY) assert.doesNotMatch(t, /hour|minute/, t);
            }
        }
    });
    test('a running referendum with conviction: CL-05 with the days, CL-06 when the period is unreadable', () => {
        const at = NOW + 5 * H;
        assert.equal(countdownText({ eta: at, basis: 'blocks', form: 'ends', extra: '30' }, NOW), `It ends in about 5 hours (${day(at)}). If your side wins, your vote then stays locked about 30 days more.`);
        assert.equal(countdownText({ eta: at, basis: 'blocks', form: 'ends', extra: '960' }, NOW), `It ends in about 5 hours (${day(at)}). If your side wins, your vote then stays locked about 960 days more.`);
        assert.equal(countdownText({ eta: at, basis: 'blocks', form: 'ends', extra: '?' }, NOW), `It ends in about 5 hours (${day(at)}). If your side wins, your vote then stays locked for its conviction period.`);
    });
    test('the CL strings, verbatim, without em or en dashes', () => {
        const want = {
            'CL-01': 'About {left} left ({date}).',
            'CL-02': 'About {left} left at the earliest ({date}): a winning vote with conviction stays locked longer.',
            'CL-03': 'It ends in about {left} ({date}).',
            'CL-04': 'Any moment now: waiting for the chain. Use Reload this section to check.',
            'CL-05': ' If your side wins, your vote then stays locked about {days} more.',
            'CL-06': ' If your side wins, your vote then stays locked for its conviction period.',
            'CL-07': 'It is due to end any moment now: waiting for the chain.',
            'CL-30': 'The next council election is in about {left} ({date}).',
            'CL-31': 'The council election is due any moment now: waiting for the chain.',
            'CL-50': 'No end date: it stays for as long as your vote stands, also across elections.',
            'CL-60': 'Voted PDEX can now be unlocked.'
        };
        for (const [id, s] of Object.entries(want)) { assert.equal(CD_COPY[id], s, id); assert.doesNotMatch(s, DASH, id); }
    });
});
