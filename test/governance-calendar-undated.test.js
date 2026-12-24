// The governance calendar with events that have no date: a cancelled referendum never reaches its planned end. The List
// puts them last with "No date"; the Month grid, which cannot hold them, says how many there are.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { runPage } from './helpers/head-page.js';

const DAY = 86400000, NOW = Date.now();
const ref = (i, status, endTime, over = {}) => ({ id: 'ref-' + i, kind: 'referendum', title: 'Referendum #' + i, status, startTime: null, endTime, isActive: status === 'Ongoing', link: '/democracy/referendum/' + i, ...over });
const EVENTS = [ref(43, 'Ongoing', NOW + 2 * DAY + 3600000), ref(40, 'Cancelled', null), ref(39, 'Passed', NOW - 1000),
    { id: 'motion-7', kind: 'motion', title: 'Council Motion #7', status: 'approved', startTime: NOW - 3 * DAY, endTime: null, isActive: false, link: '/council/motion/7' }];
const BODY = '#calendar-body';
const docOf = (html) => { const w = new Window(); w.document.body.innerHTML = html || ''; return w.document; };
const text = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : null);
const rowsOf = (html) => Array.from(docOf(html).querySelectorAll('tbody tr')).map(tr => Array.from(tr.querySelectorAll('td')).map(text));

describe('the calendar page', () => {
    const P = {};
    before(async () => {
        const scene = (events, steps) => runPage({ path: 'calendar', api: { '/api/governance/calendar': { events } }, steps });
        const list = { click: '[data-cal-view="list"]' };
        P.one = await scene(EVENTS, [{ dump: BODY }, list, { dump: BODY }, { click: `${BODY} th[data-col="endTime"]` }, { dump: BODY }, { click: `${BODY} th[data-col="endTime"]` }, { dump: BODY },
            { click: '[data-cal-filter="motion"]' }, { click: '[data-cal-view="month"]' }, { dump: BODY }]);
        P.two = await scene([...EVENTS, ref(38, 'Cancelled', null)], [{ dump: BODY }]);
        P.none = await scene(EVENTS.filter(e => e.status !== 'Cancelled'), [{ dump: BODY }]);
    }, { timeout: 300000 });
    const titles = (i) => rowsOf(P.one.dumps[i]).map(r => r[1]);

    test('List: every event, the undated one last, whatever the order of the date column', () => {
        assert.deepEqual(P.one.errors, []);
        assert.deepEqual(titles(1), ['Referendum #43', 'Referendum #39', 'Council Motion #7', 'Referendum #40']);
        assert.equal(titles(2).at(-1), 'Referendum #40');
        assert.equal(titles(3).at(-1), 'Referendum #40');
        assert.notDeepEqual(titles(2), titles(3), 'the column sorts');
    });
    test('List: the date cell says No date; an event with only a start keeps its dash', () => {
        const rows = Object.fromEntries(rowsOf(P.one.dumps[1]).map(r => [r[1], r]));
        assert.equal(Object.keys(rows).length, 4, 'the List shows the events');
        assert.equal(rows['Referendum #40'][4], 'No date');
        assert.equal(rows['Council Motion #7'][4], '-');   // nav pages WP3 (spec 2026-12-24): no em dash on the page
        assert.match(rows['Referendum #43'][4], /^\d{4}-\d{2}-\d{2} \(2d [01]h left\)$/);
        assert.match(rows['Referendum #39'][4], /^\d{4}-\d{2}-\d{2}$/);
    });
    test('Month: the caption counts them, and no day holds one', () => {
        const d = docOf(P.one.dumps[0]);
        assert.equal(text(d.querySelector('p.ui-caption')), '1 cancelled referendum has no date. See List.');
        assert.ok(!Array.from(d.querySelectorAll('.calendar-dot')).some(a => /#40/.test(a.textContent)));
        assert.ok(Array.from(d.querySelectorAll('.calendar-dot')).some(a => /#39/.test(a.textContent)));
        assert.equal(text(docOf(P.two.dumps[0]).querySelector('p.ui-caption')), '2 cancelled referenda have no date. See List.');
    });
    test('Month: no caption when every referendum has a date, or the filter leaves them out', () => {
        assert.equal(docOf(P.none.dumps[0]).querySelectorAll('p.ui-caption').length, 0);
        assert.ok(P.one.dumps[4]);
        assert.equal(docOf(P.one.dumps[4]).querySelectorAll('p.ui-caption').length, 0);
    });
});
