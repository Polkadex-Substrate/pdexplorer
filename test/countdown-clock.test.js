// The live clock (CEO 2026-11-30: "an animated countdown timer with reducing seconds/minutes/hours is what I was
// expecting"; cto-team/plans/2026-11-29-unstaking-countdown.md section 13, package 3). The formatter additions
// (lib/countdown-text.js clockUnits, clockProgress, clockHtml, CK strings) and the two-pace tick
// (lib/countdown-tick.js) on a fake document, a fake clock, a fake observer and a spy animate: T20 to T25 and T28 to T31,
// T33 and T34. CTO ruling 2026-11-30: block-based locks of 7 days or more tick with d h m s like the others.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { clockUnits, clockProgress, clockHtml, clockPanelHtml, clockPct, leftText, cdHtml, CK_COPY } from '../lib/countdown-text.js';
import { createCountdownTick } from '../lib/countdown-tick.js';
import { intervalOffenders, INTERVALS } from './no-refresh-intervals.test.js';
import { readRepo } from './helpers/source.js';
import { parseRules } from './helpers/css-rules.js';

const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);
const S = 1000, MIN = 60000, H = 60 * MIN, DAY = 24 * H;
const DASH = /[\u2013\u2014]/;
const four = (u) => (u ? [u.d, u.h, u.m, u.s] : u);
const words = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');

// ── the formatter ──
describe('T20 clockUnits on the fine basis', () => {
    test('no clock for -1, 0, NaN, null and undefined', () => {
        for (const l of [-1, 0, NaN, null, undefined, '']) assert.equal(clockUnits(l, 'start'), null, String(l));
    });
    test('seconds rounded up: never zero before zero, and every boundary', () => {
        const cases = [[1, [0, 0, 0, 1]], [999, [0, 0, 0, 1]], [1000, [0, 0, 0, 1]], [1001, [0, 0, 0, 2]],
            [59000, [0, 0, 0, 59]], [59001, [0, 0, 1, 0]], [60000, [0, 0, 1, 0]], [60001, [0, 0, 1, 1]],
            [3599000, [0, 0, 59, 59]], [3600000, [0, 1, 0, 0]], [3600001, [0, 1, 0, 1]],
            [86399000, [0, 23, 59, 59]], [86400000, [1, 0, 0, 0]], [86400001, [1, 0, 0, 1]],
            [27 * DAY + 23 * H + 59 * MIN + 59 * S, [27, 23, 59, 59]]];
        for (const [l, want] of cases) {
            const u = clockUnits(l, 'start');
            assert.deepEqual(four(u), want, `${l} ms`);
            assert.deepEqual(u.show, ['d', 'h', 'm', 's']);
        }
    });
    test('clockHtml: h, m and s two digits, days not padded; compact leaves out a 0 day, full shows it', () => {
        const doc = new Window().document;
        const nums = (html) => { doc.body.innerHTML = html; return Array.from(doc.querySelectorAll('.cd-unit')).filter(u => !u.hasAttribute('hidden')).map(u => words(u.querySelector('.cd-num'))); };
        assert.deepEqual(nums(clockHtml({ eta: NOW + 3 * DAY + 4 * H + 12 * MIN + 9 * S, basis: 'start' }, NOW)), ['3', '04', '12', '09']);
        assert.deepEqual(nums(clockHtml({ eta: NOW + 5 * H + 20 * MIN, basis: 'start' }, NOW)), ['05', '20', '00']);
        assert.deepEqual(nums(clockHtml({ eta: NOW + 7 * S, basis: 'start' }, NOW, { form: 'full' })), ['0', '00', '00', '07']);
        assert.deepEqual(nums(clockHtml({ eta: NOW + 12 * DAY, basis: 'start' }, NOW)), ['12', '00', '00', '00']);
        doc.body.innerHTML = clockHtml({ eta: NOW + 3 * DAY + 4 * H + 12 * MIN + 9 * S, basis: 'start' }, NOW);
        const shown = Array.from(doc.querySelector('.cd-clock').childNodes).filter(n => !(n.hasAttribute && n.hasAttribute('hidden'))).map(words).join(' ');
        assert.equal(shown, 'about 3d 04h 12m 09s');
    });
});

describe('T21 clockUnits on the other bases', () => {
    test('blocks: four units under 7 days AND from 7 days (CTO ruling 2026-11-30: far locks tick too)', () => {
        assert.deepEqual(four(clockUnits(7 * DAY - 1, 'blocks')), [7, 0, 0, 0]);
        assert.deepEqual(clockUnits(7 * DAY - 1, 'blocks').show, ['d', 'h', 'm', 's']);
        assert.deepEqual(four(clockUnits(7 * DAY, 'blocks')), [7, 0, 0, 0]);
        assert.deepEqual(clockUnits(7 * DAY, 'blocks').show, ['d', 'h', 'm', 's']);
        assert.deepEqual(four(clockUnits(7 * DAY + 1, 'blocks')), [7, 0, 0, 1]);
        const far = clockUnits(958 * DAY - 30 * MIN, 'blocks');
        assert.deepEqual([...four(far), far.show.join('')], [957, 23, 30, 0, 'dhms']);
        assert.equal(leftText(958 * DAY - 30 * MIN, 'blocks'), '958 days', 'the sentence beside it keeps "about 958 days"');
    });
    test('eras and a missing basis: no clock, and clockHtml gives the empty string', () => {
        for (const b of ['eras', null, undefined, 'other']) {
            assert.equal(clockUnits(3 * DAY, b), null, String(b));
            assert.equal(clockHtml({ eta: NOW + 3 * DAY, basis: b }, NOW), '');
        }
        assert.equal(clockHtml({ eta: null, basis: 'start' }, NOW), '');
        assert.equal(clockHtml({ eta: NOW - 1, basis: 'start' }, NOW), '', 'no clock at or past zero');
    });
    test('reduced: d, h, m with minutes rounded up, the same numbers as the sentence', () => {
        const cases = [[59 * S, [0, 0, 1], '1 minute'], [60 * S, [0, 0, 1], '1 minute'], [60 * S + 1, [0, 0, 2], '2 minutes'], [23 * H + 59 * MIN + 30 * S, [1, 0, 0], '1 day']];
        for (const [l, want, sentence] of cases) {
            const u = clockUnits(l, 'start', { reduced: true });
            assert.deepEqual([u.d, u.h, u.m], want, `${l} ms`);
            assert.deepEqual(u.show, ['d', 'h', 'm']);
            assert.equal(leftText(l, 'start'), sentence);
        }
    });
});

describe('T22 clockProgress', () => {
    test('null without a start, or with the start at or after the eta', () => {
        assert.equal(clockProgress(null, NOW + DAY, NOW), null);
        assert.equal(clockProgress(NOW + DAY, NOW + DAY, NOW), null);
        assert.equal(clockProgress(NOW + 2 * DAY, NOW + DAY, NOW), null);
    });
    test('0 before the start, 0.5 half way, 1 at and after the eta, never outside 0 to 1', () => {
        const s = NOW, e = NOW + 10 * DAY;
        assert.equal(clockProgress(s, e, s - DAY), 0);
        assert.equal(clockProgress(s, e, s), 0);
        assert.equal(clockProgress(s, e, s + 5 * DAY), 0.5);
        assert.equal(clockProgress(s, e, e), 1);
        assert.equal(clockProgress(s, e, e + 99 * DAY), 1);
        for (let t = s - DAY; t <= e + DAY; t += 7 * H) { const p = clockProgress(s, e, t); assert.ok(p >= 0 && p <= 1, String(p)); }
    });
});

describe('T34 the CK strings', () => {
    test('verbatim and with no em or en dash', () => {
        assert.deepEqual(CK_COPY['CK-01'], { d: 'd', h: 'h', m: 'm', s: 's' });
        assert.deepEqual(CK_COPY['CK-02'], { d: ['day', 'days'], h: ['hour', 'hours'], m: ['min', 'min'], s: ['sec', 'sec'] });
        assert.equal(CK_COPY['CK-03'], 'about');
        assert.equal(CK_COPY['CK-10'], '{amount} PDEX ready in about');
        assert.equal(CK_COPY['CK-11'], 'Estimated for {date}, from era timing.');
        assert.equal(CK_COPY['CK-12'], 'About {pct}% of the {days}-day unstaking period has passed.');
        assert.doesNotMatch(JSON.stringify(CK_COPY), DASH);
    });
    test('CK-12 {pct}: a whole number from 0 to 99 while counting', () => {
        for (const [p, want] of [[0, 0], [0.004, 0], [0.5, 50], [0.8929, 89], [0.999, 99], [1, 99]]) {
            const v = clockPct(p);
            assert.equal(v, want, String(p));
            assert.ok(Number.isInteger(v));
        }
        const doc = new Window().document;
        doc.body.innerHTML = clockPanelHtml({ eta: NOW + 3 * DAY, basis: 'start', amount: '150', start: NOW + 3 * DAY - 28 * DAY, days: 28 }, NOW);
        assert.equal(words(doc.querySelector('[data-cd-pct]')), 'About 89% of the 28-day unstaking period has passed.');
        assert.doesNotMatch(words(doc.body), DASH);
    });
});

// ── the tick ──
// A page with clocks and sentences, and every fake the tick is given. t: the fake clock; step(ms) moves it and runs the
// live interval once (one paint).
function world(html, { reduced = false, observer = true } = {}) {
    const w = new Window({ url: 'https://explorer.test/' });
    const doc = w.document;
    doc.body.innerHTML = html;
    let t = NOW, shown = true, seq = 0, calm = reduced, flip = null, seen = null;
    const live = new Map(), set = [], cleared = [], anims = [], observed = new Set();
    const tick = createCountdownTick({ doc, now: () => t, visible: () => shown,
        watch: observer ? (cb) => { seen = cb; return { observe: (el) => observed.add(el), disconnect: () => observed.clear() }; } : () => null,
        reduced: () => calm, onReduced: (f) => { flip = f; }, animate: (el, frames, opts) => { anims.push({ el, frames, opts }); },
        setEvery: (f, ms) => { const id = ++seq; live.set(id, { f, ms }); set.push(ms); return id; }, clearEvery: (id) => { cleared.push(id); live.delete(id); } });
    const step = (ms = S) => { t += ms; for (const x of [...live.values()]) x.f(); };
    const x = {
        w, doc, tick, live, set, cleared, anims, observed, step,
        run: (n, ms = S) => { for (let i = 0; i < n; i++) step(ms); },
        at: (ms) => { t = ms; }, now: () => t,
        pace: () => [...live.values()].map(v => v.ms),
        see: (el, on) => seen([{ target: el, isIntersecting: on }]),
        hide: () => { shown = false; doc.dispatchEvent(new w.Event('visibilitychange')); },
        show: () => { shown = true; doc.dispatchEvent(new w.Event('visibilitychange')); },
        motion: (on) => { calm = on; flip(); },
        clocks: () => Array.from(doc.querySelectorAll('[data-cd-clock]'))
    };
    return x;
}
const clock = (left, o = {}) => clockHtml({ eta: NOW + left, basis: o.basis || 'start' }, NOW, { key: o.key, start: o.start, form: o.form });
const sentence = (left, o = {}) => cdHtml({ eta: NOW + left, basis: o.basis || 'start', form: 'short' }, NOW);
// The seconds a clock shows (visible units only).
function shownSeconds(el) {
    const v = {};
    for (const u of el.querySelectorAll('.cd-unit')) if (!u.hasAttribute('hidden')) v[u.getAttribute('data-cd-unit')] = Number(words(u.querySelector('.cd-num')));
    return (v.d || 0) * 86400 + (v.h || 0) * 3600 + (v.m || 0) * 60 + (v.s || 0);
}
// Count textContent writes on these nodes from now on.
function spyText(nodes) {
    const box = { n: 0 };
    let p = Object.getPrototypeOf(nodes[0]), desc = null;
    while (p && !(desc = Object.getOwnPropertyDescriptor(p, 'textContent'))) p = Object.getPrototypeOf(p);
    for (const el of nodes) Object.defineProperty(el, 'textContent', { configurable: true, get() { return desc.get.call(this); }, set(v) { box.n++; desc.set.call(this, v); } });
    return box;
}

describe('T23 the tick starts, changes pace and stops', () => {
    test('nothing runs with no countdown; one interval at 1 000 ms once a clock is on screen, however many touch()', () => {
        const none = world('<p>no countdown</p>');
        none.tick.touch();
        assert.deepEqual(none.set, []);
        const x = world(`<p>${clock(3 * DAY)} ${sentence(3 * DAY)}</p><p>${clock(5 * H)}</p>`);
        x.tick.touch(); x.tick.touch(); x.tick.touch();
        assert.deepEqual(x.set, [1000]);
        assert.deepEqual(x.pace(), [1000]);
    });
    test('the tab hidden clears it and nothing paints; visible again paints at once and starts one interval', () => {
        const x = world(`<p>${clock(3 * DAY)}</p>`);
        x.tick.touch();
        const el = x.clocks()[0];
        x.hide();
        assert.equal(x.live.size, 0);
        assert.equal(x.cleared.length, 1);
        const before = shownSeconds(el);
        x.at(NOW + 90 * S);
        x.tick.touch();
        assert.equal(x.live.size, 0, 'touch while hidden starts nothing');
        assert.equal(shownSeconds(el), before, 'no paint while hidden');
        x.show();
        assert.equal(shownSeconds(el), 3 * 86400 - 90, 'painted at once');
        assert.deepEqual(x.pace(), [1000]);
        assert.deepEqual(x.set, [1000, 1000]);
    });
    test('every clock off screen: the one interval moves to 60 000 ms, no digit is written, the sentences still change on the minute', () => {
        const x = world(`<p>${clock(3 * H)} <span id="s">${sentence(3 * H)}</span></p>`);
        x.tick.touch();
        const el = x.clocks()[0];
        x.see(el, false);
        assert.deepEqual(x.pace(), [60000]);
        assert.equal(x.live.size, 1);
        const digits = spyText(Array.from(el.querySelectorAll('.cd-num')));
        const was = words(x.doc.getElementById('s'));
        x.run(3, MIN);
        assert.equal(digits.n, 0, 'no digit written off screen');
        assert.notEqual(words(x.doc.getElementById('s')), was, 'the sentence moved');
        assert.match(words(x.doc.getElementById('s')), /Ready in about 2 hours 57 minutes/);
        x.see(el, true);
        assert.equal(shownSeconds(el), 3 * 3600 - 180, 'a clock back on screen is painted at once');
        assert.deepEqual(x.pace(), [1000]);
    });
    test('no countdown left stops it; with no observer every clock counts as on screen', () => {
        const x = world(`<p id="a">${clock(3 * DAY)}</p>`);
        x.tick.touch();
        x.doc.getElementById('a').remove();
        x.step();
        assert.equal(x.live.size, 0);
        const y = world(`<p>${clock(2 * H)}</p>`, { observer: false });
        y.tick.touch();
        assert.deepEqual(y.pace(), [1000]);
        y.run(3);
        assert.equal(shownSeconds(y.clocks()[0]), 2 * 3600 - 3);
    });
});

describe('T24 a paint writes text and a transform only', () => {
    test('120 paints, 30 clocks: 0 queries, 0 attribute reads, 0 layout reads, 0 elements made; 30 text writes a second, more only on a rollover; no fetch, no api', () => {
        const html = Array.from({ length: 30 }, (_, i) => `<p>${clock(3 * DAY + i * MIN + 30 * S, { start: NOW - 20 * DAY, key: `k${i}` })}</p>`).join('');
        const x = world(html, { observer: false });
        x.tick.touch();
        const W = x.w;
        const count = { q: 0, attr: 0, layout: 0, made: 0 };
        // Counted when the tick itself calls it (the nearest caller frame is lib/countdown-tick.js), not happy-dom inside.
        const mine = () => { const frames = String(new Error().stack).split('\n').slice(3); const f = frames.find(l => !/happy-dom|countdown-clock\.test/.test(l)); return !!f && /countdown-tick\.js/.test(f) && frames.indexOf(f) === 0; };
        const wrap = (obj, name, key) => { const f = obj[name]; obj[name] = function (...a) { if (mine()) count[key]++; return f.apply(this, a); }; };
        for (const proto of [W.Element.prototype, W.Document.prototype]) { wrap(proto, 'querySelectorAll', 'q'); wrap(proto, 'querySelector', 'q'); }
        wrap(W.Element.prototype, 'getAttribute', 'attr'); wrap(W.Element.prototype, 'hasAttribute', 'attr');
        wrap(W.Element.prototype, 'getBoundingClientRect', 'layout'); wrap(W, 'getComputedStyle', 'layout');
        for (const p of ['offsetWidth', 'offsetHeight', 'offsetTop', 'offsetLeft']) Object.defineProperty(W.HTMLElement.prototype, p, { configurable: true, get() { if (mine()) count.layout++; return 0; } });
        wrap(x.doc, 'createElement', 'made');
        const digits = spyText(Array.from(x.doc.querySelectorAll('.cd-num')));
        let fetched = 0, api = 0;
        const saved = globalThis.fetch;
        globalThis.fetch = async () => { fetched++; throw new Error('no fetch from a tick'); };
        globalThis.api = new Proxy({}, { get: () => { api++; throw new Error('no api from a tick'); } });
        const perPaint = [];
        try {
            for (let i = 0; i < 120; i++) { const n0 = digits.n; x.step(); perPaint.push([digits.n - n0, words(x.clocks()[0].querySelector('[data-cd-u="s"]'))]); }
        } finally { globalThis.fetch = saved; delete globalThis.api; }
        assert.deepEqual(count, { q: 0, attr: 0, layout: 0, made: 0 });
        assert.deepEqual([fetched, api], [0, 0]);
        for (const [n, s] of perPaint) {
            if (s === '59') assert.ok(n <= 120, `a rollover wrote ${n}`);
            else assert.equal(n, 30, `a normal second wrote ${n}`);
        }
        assert.ok(perPaint.some(([, s]) => s === '59'), 'the run crossed a rollover');
    });
});

describe('T25 stepping', () => {
    test('with jitter of plus and minus 40 ms the seconds shown step by exactly one each paint; a paint 2 100 ms late steps two', () => {
        const x = world(`<p>${clock(2 * H + 17 * S)}</p>`, { observer: false });
        x.tick.touch();
        const el = x.clocks()[0];
        let last = shownSeconds(el);
        const f = () => [...x.live.values()][0].f();
        for (let i = 1; i <= 120; i++) {
            x.at(NOW + i * S + (i % 2 ? 40 : -40));
            f();
            const s = shownSeconds(el);
            assert.equal(last - s, 1, `paint ${i}`);
            last = s;
        }
        x.at(NOW + 120 * S + 2100);
        f();
        assert.equal(last - shownSeconds(el), 2);
    });
});

describe('T28 reduced motion: minute steps', () => {
    test('the interval is 60 000 ms, no seconds unit shown, no animation, the units equal the sentence; switching it off goes to 1 000 ms with seconds', () => {
        const x = world(`<p>${clock(60 * S + 1)} <span id="s">${sentence(60 * S + 1)}</span></p>`, { reduced: true });
        x.tick.touch();
        const el = x.clocks()[0];
        assert.deepEqual(x.pace(), [60000]);
        assert.ok(el.querySelector('[data-cd-unit="s"]').hasAttribute('hidden'), 'no seconds unit shown');
        assert.equal(words(el.querySelector('[data-cd-u="m"]')), '02', 'minutes rounded up');
        assert.match(words(x.doc.getElementById('s')), /in about 2 minutes/);
        const y = world(`<p>${clock(3 * H)}</p>`, { reduced: true });
        y.tick.touch();
        y.run(5, MIN);
        assert.equal(y.anims.length, 0, 'no animation under reduced motion');
        y.motion(false);
        assert.deepEqual(y.pace(), [1000]);
        assert.ok(!y.clocks()[0].querySelector('[data-cd-unit="s"]').hasAttribute('hidden'), 'the seconds unit appears');
    });
});

describe('T29 animation', () => {
    test('only changed units, opacity and transform only, 200 ms; not on first paint; compact seconds fade only', () => {
        const x = world(`<p>${clock(2 * H + 30 * S)}</p><p>${clock(2 * H + 30 * S, { form: 'full' })}</p>`, { observer: false });
        x.tick.touch();
        assert.equal(x.anims.length, 0, 'nothing on first paint');
        x.step();
        const [compact, full] = x.clocks();
        assert.equal(x.anims.length, 2, 'one changed unit per clock');
        for (const a of x.anims) {
            assert.equal(a.el.getAttribute('data-cd-u'), 's');
            assert.equal(a.opts.duration, 200);
            for (const f of a.frames) assert.deepEqual(Object.keys(f).filter(k => k !== 'opacity' && k !== 'transform'), []);
        }
        const c = x.anims.find(a => compact.contains(a.el)), f = x.anims.find(a => full.contains(a.el));
        assert.deepEqual(c.frames.flatMap(Object.keys), ['opacity', 'opacity'], 'compact seconds: fade only');
        assert.ok(f.frames.some(k => 'transform' in k), 'full form slides');
        x.anims.length = 0;
        x.run(30);
        assert.ok(x.anims.some(a => a.el.getAttribute('data-cd-u') === 'm'), 'the minute unit plays when it changes');
    });
    test('a missing el.animate writes the text and throws nothing (the browser default)', () => {
        const w = new Window();
        w.document.body.innerHTML = `<p>${clock(2 * H)}</p>`;
        for (const n of w.document.querySelectorAll('.cd-num')) n.animate = undefined;
        let f = null, t = NOW;
        const tick = createCountdownTick({ doc: w.document, now: () => t, visible: () => true, watch: () => null, reduced: () => false, onReduced: () => {}, setEvery: (g) => { f = g; return 1; }, clearEvery: () => {} });
        tick.touch();
        t += S;
        assert.doesNotThrow(() => f());
        assert.equal(words(w.document.querySelector('[data-cd-u="s"]')), '59');
    });
});

describe('T30 re-anchoring when the page re-reads the chain', () => {
    const E = NOW + 3 * H;
    const page = (x, eta, basis = 'blocks', key = 'k03:me') => {
        x.doc.body.innerHTML = `<p>${clockHtml({ eta, basis }, x.now(), { key })} <span id="s">${cdHtml({ eta, basis, form: 'left' }, x.now())}</span></p>`;
        x.tick.touch();
        return x.clocks()[0];
    };
    test('blocks: 20 s later keeps the digits on the old target while the sentence takes the new eta; 40 s from the shown target snaps', () => {
        const x = world('', { observer: false });
        page(x, E);
        x.run(10);
        let el = page(x, E + 20 * S);
        assert.equal(shownSeconds(el), Math.ceil((E - x.now()) / 1000), 'the digits keep counting to the shown eta');
        assert.equal(x.doc.querySelector('#s .cd-text').getAttribute('data-cd-eta'), String(E + 20 * S), 'the sentence takes the new eta');
        assert.match(words(x.doc.getElementById('s')), /^About 3 hours 1 minute left \(/);
        x.anims.length = 0;
        el = page(x, E + 40 * S);
        assert.equal(shownSeconds(el), Math.ceil((E + 40 * S - x.now()) / 1000), 'snapped');
        assert.equal(x.anims.filter(a => a.el.classList.contains('cd-num')).length, 0, 'a snap plays no digit animation');
        assert.equal(x.anims.filter(a => a.el === el).length, 1, 'the whole clock fades once');
    });
    test('start: 6 s snaps; an earlier eta beyond the band snaps down; no key always snaps; a key gone from the page is forgotten', () => {
        const x = world('', { observer: false });
        page(x, E, 'start');
        let el = page(x, E + 6 * S, 'start');
        assert.equal(shownSeconds(el), Math.ceil((E + 6 * S - x.now()) / 1000));
        el = page(x, E + 6 * S - 40 * S, 'blocks', 'k2');
        el = page(x, E - 40 * S, 'blocks', 'k2');
        assert.equal(shownSeconds(el), Math.ceil((E + 6 * S - 40 * S - x.now()) / 1000), 'kept inside the band (6 s on blocks)');
        el = page(x, E - 80 * S, 'blocks', 'k2');
        assert.equal(shownSeconds(el), Math.ceil((E - 80 * S - x.now()) / 1000), 'snapped down');
        x.doc.body.innerHTML = `<p>${clockHtml({ eta: E, basis: 'blocks' }, x.now())}</p>`;
        x.tick.touch();
        x.doc.body.innerHTML = `<p>${clockHtml({ eta: E + 10 * S, basis: 'blocks' }, x.now())}</p>`;
        x.tick.touch();
        assert.equal(shownSeconds(x.clocks()[0]), Math.ceil((E + 10 * S - x.now()) / 1000), 'no key: no memory');
        page(x, E, 'blocks', 'gone');
        x.doc.body.innerHTML = '<p>nothing</p>';
        x.tick.touch();
        el = page(x, E + 20 * S, 'blocks', 'gone');
        assert.equal(shownSeconds(el), Math.ceil((E + 20 * S - x.now()) / 1000), 'forgotten, so the new eta at once');
    });
});

describe('T31 the bar', () => {
    test('present only with a start before the eta; scaleX equals clockProgress to three places', () => {
        const doc = new Window().document;
        doc.body.innerHTML = clock(3 * DAY);
        assert.equal(doc.querySelector('.cd-bar'), null, 'no start: no bar and no empty track');
        doc.body.innerHTML = clockHtml({ eta: NOW + DAY, basis: 'start' }, NOW, { start: NOW + DAY });
        assert.equal(doc.querySelector('.cd-bar'), null, 'start at the eta: no bar');
        const start = NOW - 25 * DAY, eta = NOW + 3 * DAY;
        doc.body.innerHTML = clockHtml({ eta, basis: 'start' }, NOW, { start });
        assert.equal(doc.querySelector('.cd-bar-fill').getAttribute('style'), `transform:scaleX(${clockProgress(start, eta, NOW).toFixed(3)})`);
    });
    test('changed on the minute pass only, and every style write names transform, never width', () => {
        const x = world(`<p>${clock(10 * MIN, { start: NOW - 10 * MIN })}</p>`, { observer: false });
        x.tick.touch();
        const fill = x.doc.querySelector('.cd-bar-fill');
        const real = fill.style, writes = [];
        Object.defineProperty(fill, 'style', { configurable: true, value: new Proxy(real, { set(o, k, v) { writes.push([String(k), x.now()]); o[k] = v; return true; } }) });
        x.run(120);
        assert.ok(writes.length >= 1 && writes.length <= 3, `${writes.length} writes`);
        for (const [k, t] of writes) { assert.equal(k, 'transform'); assert.equal(t % MIN, 0, 'on the minute'); }
        assert.equal(fill.style.transform, `scaleX(${clockProgress(NOW - 10 * MIN, NOW + 10 * MIN, NOW + 2 * MIN).toFixed(3)})`);
    });
});

// ── T33 the R6 guard ──
describe('T33 the interval guard with the clock', () => {
    const FILE = { file: 'lib/countdown-tick.js', text: readRepo('lib/countdown-tick.js', import.meta.url) };
    const LINE = '    setEvery = (f, ms) => setInterval(f, ms), clearEvery = (id) => clearInterval(id) } = {}) {';
    const OLD_WHY = 'clock: the one shared minute tick that rewrites countdown text from etas already on the page (no chain read, no server read, starts no re-read; cleared while the tab is hidden)';
    const NEW_WHY = /^clock: the one shared countdown tick, every 1 s while a clock is on screen/;
    test('with an EMPTY list: exactly one offender on that line with the "not on the list" reason; with the entry, zero', () => {
        const err = intervalOffenders([FILE], []);
        const at = FILE.text.split('\n').indexOf(LINE) + 1;
        assert.ok(at > 0, 'the line is in the module, unchanged');
        assert.equal(err.length, 1, '\n' + err.join('\n'));
        assert.equal(err[0], `lib/countdown-tick.js:${at}: ${LINE.trim()}  <- a setInterval that is not on the list: add it to test/no-refresh-intervals.test.js with its reason if it is not a re-read`);
        const entry = INTERVALS.filter(e => e.file === 'lib/countdown-tick.js');
        assert.equal(entry.length, 1);
        assert.deepEqual(intervalOffenders([FILE], entry), []);
    });
    test('the entry carries the new reason exactly; the old reason fails the match; a second copy of the line fails', () => {
        const entry = INTERVALS.find(e => e.file === 'lib/countdown-tick.js');
        assert.equal(entry.why, 'clock: the one shared countdown tick, every 1 s while a clock is on screen and every 60 s otherwise; it rewrites clock digits and countdown text from etas already on the page (no chain read, no server read, starts no re-read; cleared while the tab is hidden or no countdown is left)');
        assert.equal(String(entry.has), String(/setEvery = \(f, ms\) => setInterval\(f, ms\)/));
        assert.match(entry.why, NEW_WHY);
        assert.doesNotMatch(OLD_WHY, NEW_WHY);
        const twice = { file: FILE.file, text: FILE.text.replace(LINE, `${LINE}\n${LINE}`) };
        const err = intervalOffenders([twice], [entry]);
        assert.equal(err.length, 1, err.join('\n'));
        assert.match(err[0], /<- a setInterval that is not on the list/);
    });
});

// Designer's live-clock review, fix 1: after a re-anchor the chip's sr-only word and its clock must agree, so the chip
// shows a visible word or a running clock, never neither and never both (CD-05 once the clock is gone).
describe('T30b the chip word and its clock agree after a re-anchor', () => {
    const T0 = NOW + 30 * S, E = T0 + 40 * S;   // a minute pass falls between the shown eta and the sentence's earlier one
    const chipPage = (x, eta, basis = 'blocks', key = 'chip:me') => {
        const cd = { eta, basis, form: 'chip' };
        x.doc.body.innerHTML = `<span class="ui-chip is-wait has-clock" id="chip">${cdHtml(cd, x.now(), { cls: 'sr-only', attrs: ' data-cd-sr' })}${clockHtml({ eta, basis }, x.now(), { key })}</span>`;
        x.tick.touch();
    };
    // What the chip shows to the eye right now: a visible word, a running clock, or both or neither.
    const shows = (x) => {
        const chip = x.doc.getElementById('chip');
        const t = chip.querySelector('.cd-text');
        const word = !t.classList.contains('sr-only') && words(t) !== '';
        const clk = !chip.querySelector('[data-cd-clock]').hasAttribute('hidden');
        return { word, clk, text: words(t) };
    };
    const every = (x, seconds, label) => {
        for (let i = 0; i < seconds; i++) {
            x.step();
            const s = shows(x);
            assert.equal(s.word !== s.clk, true, `${label}: at +${i + 1} s the chip shows word=${s.word} clock=${s.clk} "${s.text}"`);
        }
    };
    test('a later eta (20 s on blocks): no second without a word or a clock; the word is CD-05 once the clock is gone', () => {
        const x = world('', { observer: false });
        x.at(T0);
        chipPage(x, E);
        x.run(4);
        chipPage(x, E + 20 * S);
        assert.deepEqual([shows(x).word, shows(x).clk], [false, true]);
        every(x, 60, 'later eta');
        assert.equal(shows(x).text, 'Any moment now');
    });
    test('an earlier eta (20 s on blocks): never "Any moment now" beside a running clock', () => {
        const x = world('', { observer: false });
        x.at(T0);
        chipPage(x, E);
        x.run(4);
        chipPage(x, E - 20 * S);
        const s0 = shows(x);
        assert.equal(s0.word, false, `no visible word while the clock runs ("${s0.text}")`);
        every(x, 45, 'earlier eta');
        assert.equal(shows(x).text, 'Any moment now');
    });
});

// Fix 2: the progress bar on a compact clock sat at bottom: -4px and was clipped by contain: content on .cd-clock.
describe('T31b the compact bar is inside its clock box', () => {
    const rules = parseRules(readRepo('styles.css', import.meta.url));
    const find = (sel) => rules.filter(r => r.selectors.includes(sel));
    test('the compact bar is at bottom: 0 and the clock has room under its digits on the lock line and the stash row', () => {
        const bar = find('.cd-clock--compact .cd-bar');
        assert.equal(bar.length, 1);
        assert.equal(bar[0].decls.bottom, '0');
        const pad = rules.filter(r => !r.media && r.selectors.includes('.lock-line > .cd-clock') && r.selectors.includes('.stashes-bonded > .cd-clock'));
        assert.equal(pad.length, 1, 'one shared rule for both');
        assert.equal(pad[0].decls['padding-bottom'], '4px');
    });
    test('the two chip rules made dead by it are gone', () => {
        assert.equal(find('.ui-chip.has-clock .cd-clock').length, 0);
        assert.equal(find('.ui-chip.has-clock .cd-clock--compact .cd-bar').length, 0);
    });
});
