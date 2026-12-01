// Unstaking countdown (cto-team/plans/2026-11-29-unstaking-countdown.md, section 4): the one shared minute tick,
// lib/countdown-tick.js. A fake document (happy-dom), a fake clock and fake interval functions: the tick rewrites the
// text of [data-cd-eta] elements and does nothing else. Spec section 7 T3 (the tick part), T8 and T10.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { createCountdownTick } from '../lib/countdown-tick.js';
import { cdHtml } from '../lib/countdown-text.js';
import { intervalOffenders, INTERVALS } from './no-refresh-intervals.test.js';
import { readRepo } from './helpers/source.js';

const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);
const MIN = 60000, H = 60 * MIN, DAY = 24 * H;

// A page with countdowns and the fakes the tick is given.
function world(html) {
    const w = new Window({ url: 'https://explorer.test/' });
    const doc = w.document;
    doc.body.innerHTML = html;
    let t = NOW, shown = true, seq = 0;
    const live = new Map();
    const calls = { set: 0, clear: [] };
    const setEvery = (f, ms) => { calls.set++; const id = ++seq; live.set(id, { f, ms }); return id; };
    const clearEvery = (id) => { calls.clear.push(id); live.delete(id); };
    const tick = createCountdownTick({ doc, now: () => t, visible: () => shown, setEvery, clearEvery });
    const run = (n = 1, step = MIN) => { for (let i = 0; i < n; i++) { t += step; for (const x of [...live.values()]) x.f(); } };
    const hide = () => { shown = false; doc.dispatchEvent(new w.Event('visibilitychange')); };
    const show = () => { shown = true; doc.dispatchEvent(new w.Event('visibilitychange')); };
    return { w, doc, tick, live, calls, run, hide, show, at: (ms) => { t = ms; }, now: () => t };
}
const cd = (left, extra = {}) => cdHtml({ eta: NOW + left, basis: 'start', form: 'short', ...extra }, NOW);
// Every element and attribute, the text of countdown elements left out: what a tick may not change.
const shape = (doc) => Array.from(doc.body.querySelectorAll('*')).map(e => `${e.tagName}|${Array.from(e.attributes).map(a => `${a.name}=${a.value}`).join(',')}`).join('\n');

describe('T8 the tick', () => {
    test('one interval of 60 000 ms however many views call touch()', () => {
        const x = world(`<p>${cd(3 * DAY)}</p><p>${cd(5 * H)}</p>`);
        x.tick.touch(); x.tick.touch(); x.tick.touch();
        assert.equal(x.calls.set, 1);
        assert.equal(x.live.size, 1);
        assert.equal([...x.live.values()][0].ms, 60000);
    });
    test('a tick rewrites the text from the eta and nothing else: no element, attribute, button or chip role added or removed', () => {
        const x = world(`<ul><li class="lock-row"><span class="ui-chip is-wait">${cdHtml({ eta: NOW + 2 * H, basis: 'start', form: 'chip' }, NOW)}</span><p>${cd(2 * H)}</p></li></ul>`);
        const before = shape(x.doc);
        x.tick.touch();
        x.run(1, 30 * MIN);
        assert.equal(x.doc.querySelector('p').textContent, `Ready in about 1 hour 30 minutes (${new Date(NOW + 2 * H).toISOString().slice(0, 10)})`);
        x.run(100);
        assert.equal(shape(x.doc), before, 'only text moved');
        assert.equal(x.doc.querySelector('p').textContent, 'Any moment now: waiting for the next era');
        assert.equal(x.doc.querySelector('.ui-chip').textContent, 'Any moment now');
        assert.equal(x.doc.querySelectorAll('button').length, 0);
        assert.ok(x.doc.querySelector('.ui-chip').classList.contains('is-wait'), 'the chip keeps its wait role');
    });
    test('a tick makes no call: fetch and a throwing api are never touched across 100 ticks', () => {
        const x = world(`<p>${cd(3 * DAY)}</p>`);
        let fetched = 0, api = 0;
        const saved = globalThis.fetch;
        globalThis.fetch = async () => { fetched++; throw new Error('no fetch from a tick'); };
        x.w.fetch = globalThis.fetch;
        globalThis.api = new Proxy({}, { get: () => { api++; throw new Error('no api from a tick'); } });
        try {
            x.tick.touch();
            x.run(100);
        } finally { globalThis.fetch = saved; delete globalThis.api; }
        assert.equal(fetched, 0);
        assert.equal(api, 0);
    });
    test('hidden CLEARS the interval and nothing paints while hidden; visible paints at once and starts one interval', () => {
        const x = world(`<p>${cd(3 * DAY)}</p>`);
        x.tick.touch();
        const id = [...x.live.keys()][0];
        x.hide();
        assert.deepEqual(x.calls.clear, [id], 'the interval is cleared, not skipped');
        assert.equal(x.live.size, 0);
        const text = x.doc.querySelector('p').textContent;
        x.at(NOW + 2 * DAY);
        x.tick.touch();
        assert.equal(x.live.size, 0, 'touch while hidden starts nothing');
        assert.equal(x.doc.querySelector('p').textContent, text, 'no paint while hidden');
        x.show();
        assert.equal(x.doc.querySelector('p').textContent, `Ready in about 1 day (${new Date(NOW + 3 * DAY).toISOString().slice(0, 10)})`, 'one repaint at once');
        assert.equal(x.live.size, 1);
        assert.equal(x.calls.set, 2);
    });
    test('a tick that finds no countdown element stops the interval; touch() without one starts nothing', () => {
        const x = world(`<p id="a">${cd(3 * DAY)}</p>`);
        x.tick.touch();
        x.doc.getElementById('a').remove();
        x.run(1);
        assert.equal(x.live.size, 0);
        const y = world('<p>no countdown</p>');
        y.tick.touch();
        assert.equal(y.calls.set, 0);
    });
    test('stop() clears the interval', () => {
        const x = world(`<p>${cd(3 * DAY)}</p>`);
        x.tick.touch();
        x.tick.stop();
        assert.equal(x.live.size, 0);
    });
});

describe('T3 an element without an eta is never touched by the tick', () => {
    test('CD-06 carries no data-cd-eta; a tick leaves its text alone', () => {
        const x = world(`<p id="none">${cdHtml({ eta: null, basis: null, form: 'short', era: 520 }, NOW)}</p><p>${cd(DAY)}</p>`);
        const el = x.doc.getElementById('none');
        assert.equal(el.textContent, 'Ready when the chain reaches era 520');
        assert.equal(el.querySelector('[data-cd-eta]'), null);
        el.firstElementChild.textContent = 'left as it was';
        x.tick.touch();
        x.run(5);
        assert.equal(el.textContent, 'left as it was');
    });
});

describe('T10 the R6 guards with the tick', () => {
    const FILE = { file: 'lib/countdown-tick.js', text: readRepo('lib/countdown-tick.js', import.meta.url) };
    const LINE = '    setEvery = (f, ms) => setInterval(f, ms), clearEvery = (id) => clearInterval(id) } = {}) {';
    test('the module holds the one interval line exactly as the spec writes it, and no other setInterval on a code line', () => {
        const lines = FILE.text.split('\n');
        assert.ok(lines.includes(LINE), 'the spec line');
        const code = lines.filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l) && /setInterval/.test(l));
        assert.deepEqual(code, [LINE]);
        assert.doesNotMatch(FILE.text, /setTimeout/, 'no setTimeout (no minute alignment), so no-refresh-timers needs no entry');
    });
    test('with an EMPTY allow list: exactly one offender, on that line, "not on the list" (not a fixed-interval poll)', () => {
        const err = intervalOffenders([FILE], []);
        const at = FILE.text.split('\n').indexOf(LINE) + 1;
        assert.equal(err.length, 1, '\n' + err.join('\n'));
        assert.equal(err[0], `lib/countdown-tick.js:${at}: ${LINE.trim()}  <- a setInterval that is not on the list: add it to test/no-refresh-intervals.test.js with its reason if it is not a re-read`);
        assert.doesNotMatch(err[0], /fixed-interval poll/);
    });
    test('with the entry: zero offenders; a second copy of the line fails, with its message', () => {
        const entry = INTERVALS.filter(e => e.file === 'lib/countdown-tick.js');
        assert.equal(entry.length, 1);
        // Moved for the live clock (spec 13.8): the interval now has two paces, and its reason says so.
        assert.match(entry[0].why, /^clock: the one shared countdown tick, every 1 s while a clock is on screen/);
        assert.deepEqual(intervalOffenders([FILE], entry), []);
        const twice = { file: FILE.file, text: FILE.text.replace(LINE, `${LINE}\n${LINE}`) };
        const err = intervalOffenders([twice], entry);
        assert.equal(err.length, 1, err.join('\n'));
        assert.match(err[0], /^lib\/countdown-tick\.js:\d+: setEvery = \(f, ms\) => setInterval\(f, ms\).*<- a setInterval that is not on the list/);
    });
});
