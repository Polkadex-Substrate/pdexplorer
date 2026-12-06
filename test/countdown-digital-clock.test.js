// The digital clock (CEO: "The countdown timer UX is not looking that great. How about a 'digital clock' design?";
// cto-team/plans/2026-11-29-unstaking-countdown.md section 14, package 4): T35 to T44. One recessed display with four
// two-digit groups, captions and colons, on a line of its own with one when-line under it; no bar on rows, the popup's
// bar a 6 px block; the colons stay steady (CEO 2026-12-05); one rounding rule (the sentence is the
// clock cut short), written in the same paint as the digits; at zero the figure hides and the hidden words come back.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { encodeAddress } from '@polkadot/util-crypto';
import * as formatter from '../lib/countdown-text.js';
import { createCountdownTick } from '../lib/countdown-tick.js';
import { describeAccountLocks } from '../lib/balance-locks.js';
import { lockDisplay } from '../lib/lock-rows.js';
import { rowHtml, renderBalanceLocks } from '../lib/balance-locks-view.js';
import { unstakePopupView } from '../lib/unstake-popup.js';
import { mountStashesPage } from '../lib/stashes-view.js';
import { escapeHtml } from '../lib/html-escape.js';
import { RULES, STYLES, undrawn } from './helpers/phone-width.js';
import { rootProps } from './helpers/css-rules.js';

// Read from the module object, so a missing export fails the tests that use it, not the whole file.
const { clockUnits, clockHtml, leftText, cdHtml, whenText, CD_COPY, CK_COPY, CW_COPY } = formatter;
const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);
const S = 1000, MIN = 60 * S, H = 60 * MIN, DAY = 24 * H;
const CEO = 11 * DAY + 15 * H + 27 * MIN + 36 * S;   // the CEO's case: 11 : 15 : 27 : 36 over "11 days 15 hours"
const PDEX = 10n ** 12n;
const ME = 'esm9mgCefMrQ2EbGGyMNXGAFA3vnRGDid7GheURpcFRTjyokX';
const s = (v) => v.toString();
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const words = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
const dom = (html) => { const doc = new Window({ url: 'https://explorer.test/' }).document; doc.body.innerHTML = html; return doc; };
// What the eye gets from an element: its text with every [hidden], undrawn or sr-only part dropped, white space removed.
function drawn(el, width = 1280) {
    const out = [];
    const off = (n) => undrawn(n, width) || n.classList.contains('sr-only') || n.tagName === 'DETAILS';
    const walk = (n) => { for (const k of n.childNodes) { if (k.nodeType === 3) out.push(k.textContent); else if (k.nodeType === 1 && !off(k)) walk(k); } };
    if (!off(el)) walk(el);
    return out.join('').replace(/\s+/g, '');
}
// The numbers a sentence names, by unit (null for a unit it does not name; "a minute" names none).
function named(text) {
    const out = { d: null, h: null, m: null };
    for (const m of String(text).matchAll(/(\d+) (day|hour|minute)s?\b/g)) out[m[2][0]] = Number(m[1]);
    return out;
}
// The d, h and m a clock element draws (a hidden day group is 0).
function digits(el) {
    const v = (k) => { const u = el.querySelector(`[data-cd-unit="${k}"]`); return u && !u.hasAttribute('hidden') ? Number(words(u.querySelector('.cd-num'))) : 0; };
    return { d: v('d'), h: v('h'), m: v('m') };
}
const base = (sel) => { const out = {}; for (const r of RULES) if (!r.media && r.selectors.includes(sel)) Object.assign(out, r.decls); return out; };
const { props } = rootProps(STYLES);

// ── T35 the stylesheet ──
describe('T35 the parsed stylesheet: a display, no decoration, no compact bar, no new hue', () => {
    const CLOCK = /\.cd-(clock|display|num|lab|sep|when|bar)\b/;
    const clockRules = RULES.filter(r => r.selectors.some(x => CLOCK.test(x)));
    const block = RULES.filter(r => r.selectors.some(x => /\.cd-/.test(x)));
    const where = (r) => `${r.selectors.join(', ')} (line ${r.line})`;
    test('no rule naming the clock parts declares position, border-bottom, or a text-decoration other than none', () => {
        assert.ok(clockRules.length > 15, `${clockRules.length} rules`);
        for (const r of clockRules) {
            assert.equal(r.decls.position, undefined, where(r));
            assert.equal(r.decls['border-bottom'], undefined, where(r));
            assert.ok(!r.decls['text-decoration'] || r.decls['text-decoration'] === 'none', where(r));
        }
    });
    test('.cd-clock declares text-decoration: none and white-space: nowrap; .cd-bar is a block with a margin-top', () => {
        assert.equal(base('.cd-clock')['text-decoration'], 'none');
        assert.equal(base('.cd-clock')['white-space'], 'nowrap');
        assert.equal(base('.cd-bar').display, 'block');
        assert.ok(base('.cd-bar')['margin-top'], '.cd-bar margin-top');
    });
    test('no selector names .cd-tile, .cd-tiles, .cd-clock-about, .has-clock or .cd-clock--compact .cd-bar', () => {
        const gone = /\.cd-tiles?\b|\.cd-clock-about\b|\.has-clock\b|\.cd-clock--compact \.cd-bar\b/;
        assert.deepEqual(RULES.filter(r => r.selectors.some(x => gone.test(x))).map(where), []);
    });
    test('the display is the recessed readout fill', () => {
        assert.equal(base('.cd-display').background, 'var(--bg-dark)');
    });
    test('violet clock (14.12): violet digits and line on the dark panel, violet bar fill, no other accent hue', () => {
        assert.equal(base('.cd-display').color, 'var(--accent-violet-text)');
        assert.match(base('.cd-display').border, /^1px solid var\(--accent-violet-line\)$/);
        assert.equal(base('.cd-bar-fill').background, 'var(--accent-violet-text)');
        assert.equal(base('.cd-lab').color, 'var(--text-secondary)');
        assert.equal(base('.cd-display').background, 'var(--bg-dark)');
        const BANNED = /--accent-violet(?![\w-])|--accent-green|--accent-blue|--accent-red|--brand-primary|--brand-gradient/;
        for (const r of block) for (const [k, v] of Object.entries(r.decls)) assert.doesNotMatch(v, BANNED, `${where(r)} { ${k}: ${v} }`);
        for (const r of block) if (r.selectors.some(x => /\.cd-sep\b/.test(x))) assert.equal(r.decls.color, undefined, 'separators inherit the digit colour');
    });
    test('every colour in the block is a token, white or black with alpha, or a system colour; amber only on the when-line icon', () => {
        const NAMED = /\b(white|black|red|orange|yellow|green|blue|gray|grey|silver|amber|pink|purple|violet)\b/i;
        for (const r of block) {
            for (const [k, v] of Object.entries(r.decls)) {
                const at = `${r.selectors.join(', ')} { ${k}: ${v} } (line ${r.line})`;
                assert.doesNotMatch(v, /#[0-9a-f]{3,8}\b/i, at);
                for (const m of v.matchAll(/rgba?\(([^)]*)\)/g)) assert.match(m[1], /^\s*(255,\s*255,\s*255|0,\s*0,\s*0)\s*,\s*[\d.]+\s*$/, at);
                for (const m of v.matchAll(/var\((--[\w-]+)/g)) assert.ok(m[1] in props, `${at}: ${m[1]} is not a token`);
                assert.doesNotMatch(v.replace(/var\([^)]*\)|rgba?\([^)]*\)/g, ''), NAMED, at);
                if (/--accent-amber/.test(v)) assert.deepEqual(r.selectors, ['.cd-when .bx'], at);
            }
        }
        assert.ok(block.some(r => r.selectors.includes('.cd-when .bx') && /var\(--accent-amber\)/.test(r.decls.color || '')), 'the when-line icon is amber');
    });
});

// ── T36 the bar ──
describe('T36 the bar is a block under the display, on the full form only', () => {
    const ETA = NOW + CEO, START = ETA - 28 * DAY;
    test('compact with a start: no .cd-bar, data-cd-start kept', () => {
        const doc = dom(clockHtml({ eta: ETA, basis: 'start' }, NOW, { start: START, key: 'k' }));
        assert.equal(doc.querySelectorAll('.cd-bar').length, 0);
        assert.equal(doc.querySelector('.cd-clock').getAttribute('data-cd-start'), String(START));
    });
    test('full with a start: exactly one .cd-bar, the next sibling after .cd-display', () => {
        const doc = dom(clockHtml({ eta: ETA, basis: 'start' }, NOW, { start: START, form: 'full' }));
        const bars = doc.querySelectorAll('.cd-bar');
        assert.equal(bars.length, 1);
        assert.equal(doc.querySelector('.cd-display').nextElementSibling, bars[0]);
        assert.ok(bars[0].parentElement.classList.contains('cd-clock'));
    });
    test('without a start: none, in either form', () => {
        for (const form of ['compact', 'full']) assert.equal(dom(clockHtml({ eta: ETA, basis: 'start' }, NOW, { form })).querySelectorAll('.cd-bar').length, 0, form);
    });
});

// ── T37 the markup per state ──
describe('T37 the markup per state, both sizes', () => {
    const at = (left, o = {}) => dom(clockHtml({ eta: NOW + left, basis: o.basis || 'start' }, NOW, o)).querySelector('.cd-clock');
    const shown = (c) => drawn(c.querySelector('.cd-display'));
    const nums = (c) => Array.from(c.querySelectorAll('.cd-unit')).filter(u => !u.hasAttribute('hidden')).map(u => words(u.querySelector('.cd-num')));
    for (const form of ['compact', 'full']) {
        test(`${form}: with days 11DAYS:15HRS:27MIN:36SEC in one display; 3 days 03; separators h, m, s`, () => {
            const c = at(CEO, { form });
            assert.equal(c.querySelectorAll(':scope > .cd-display').length, 1);
            assert.equal(shown(c), '11DAYS:15HRS:27MIN:36SEC');
            assert.deepEqual(Array.from(c.querySelectorAll('.cd-sep')).map(x => [x.getAttribute('data-cd-sep'), words(x)]), [['h', ':'], ['m', ':'], ['s', ':']]);
            assert.deepEqual(Array.from(c.querySelectorAll('.cd-lab')).map(words), ['DAYS', 'HRS', 'MIN', 'SEC']);
            assert.equal(nums(at(3 * DAY + 4 * H, { form }))[0], '03');
        });
        test(`${form}: under a day the d unit and the h separator are hidden; last hour, last minute, 958 days`, () => {
            const c = at(5 * H + 20 * MIN, { form });
            assert.ok(c.querySelector('[data-cd-unit="d"]').hasAttribute('hidden'));
            assert.ok(c.querySelector('[data-cd-sep="h"]').hasAttribute('hidden'));
            assert.equal(shown(c), '05HRS:20MIN:00SEC');
            assert.deepEqual(nums(at(59 * MIN + 59 * S, { form })), ['00', '59', '59']);
            assert.deepEqual(nums(at(7 * S, { form })), ['00', '00', '07']);
            assert.equal(nums(at(958 * DAY + 5 * S, { form, basis: 'blocks' }))[0], '958');
        });
        test(`${form}: reduced hides the s unit and the s separator`, () => {
            const c = at(CEO, { form, reduced: true });
            assert.ok(c.querySelector('[data-cd-unit="s"]').hasAttribute('hidden'));
            assert.ok(c.querySelector('[data-cd-sep="s"]').hasAttribute('hidden'));
            assert.equal(shown(c), '11DAYS:15HRS:27MIN');
        });
    }
    test('zero, past zero, eras and no basis: the empty string; no "about" anywhere inside a clock', () => {
        for (const [left, basis] of [[0, 'start'], [-S, 'start'], [3 * DAY, 'eras'], [3 * DAY, null]]) {
            for (const form of ['compact', 'full']) assert.equal(clockHtml({ eta: NOW + left, basis }, NOW, { form }), '', `${left} ${basis} ${form}`);
        }
        for (const left of [CEO, 5 * H, 7 * S]) for (const form of ['compact', 'full']) for (const reduced of [false, true]) assert.doesNotMatch(words(at(left, { form, reduced })), /about/i);
    });
    test('CK-04 and CK-06 verbatim', () => {
        assert.equal(CK_COPY['CK-04'], ':');
        assert.deepEqual(CK_COPY['CK-06'], { d: 'DAYS', h: 'HRS', m: 'MIN', s: 'SEC' });
    });
});

// ── T38 one rounding rule ──
describe('T38 the sentence is the clock cut short (the table of 14.3, then a sweep)', () => {
    const four = (u) => [u.d, u.h, u.m, u.s];
    const ROWS = [
        [CEO, 'start', [11, 15, 27, 36], '11 days 15 hours'],
        [11 * DAY + 59 * MIN + 59 * S, 'start', [11, 0, 59, 59], '11 days'],
        [86400001, 'start', [1, 0, 0, 1], '1 day'],
        [86400000, 'start', [1, 0, 0, 0], '1 day'],
        [86399000, 'start', [0, 23, 59, 59], '23 hours 59 minutes'],
        [5 * H + 19 * MIN + 24 * S, 'start', [0, 5, 19, 24], '5 hours 19 minutes'],
        [3600000, 'start', [0, 1, 0, 0], '1 hour'],
        [59 * MIN + 59 * S, 'start', [0, 0, 59, 59], '59 minutes'],
        [60000, 'start', [0, 0, 1, 0], '1 minute'],
        [59000, 'start', [0, 0, 0, 59], 'a minute'],
        [1, 'start', [0, 0, 0, 1], 'a minute'],
        [957 * DAY + 13 * H + 22 * MIN + 10 * S, 'blocks', [957, 13, 22, 10], '957 days'],
        [6 * DAY + 23 * H + 59 * MIN + 30 * S, 'blocks', [6, 23, 59, 30], '6 days 23 hours']
    ];
    for (const [left, basis, clock, want] of ROWS) {
        test(`${basis} ${left} ms: clock ${clock.join(' ')}, words "${want}"`, () => {
            const u = clockUnits(left, basis);
            assert.deepEqual(four(u), clock);
            assert.equal(leftText(left, basis), want);
            const n = named(want);
            for (const k of ['d', 'h', 'm']) if (n[k] != null) assert.equal(n[k], u[k], k);
        });
    }
    test('0: no clock and the waiting words; eras 19 d 6 h: no clock and "20 days" (unchanged); CD-08 verbatim', () => {
        assert.equal(clockUnits(0, 'start'), null);
        assert.equal(leftText(0, 'start'), null);
        assert.equal(clockUnits(19 * DAY + 6 * H, 'eras'), null);
        assert.equal(leftText(19 * DAY + 6 * H, 'eras'), '20 days');
        assert.equal(CD_COPY['CD-08'], 'a minute');
    });
    test('the sweep: every number in leftText equals the clockUnits number of its unit; "a minute" from 59 000 ms to 1 ms', () => {
        const check = (l, basis) => {
            const u = clockUnits(l, basis), n = named(leftText(l, basis));
            for (const k of ['d', 'h', 'm']) if (n[k] != null && n[k] !== u[k]) assert.fail(`${basis} ${l} ms: words ${leftText(l, basis)}, clock ${four(u).join(' ')}`);
        };
        for (let l = S; l <= 29 * DAY; l += 7 * S) check(l, 'start');
        for (let l = S; l <= 2 * H; l += S) check(l, 'start');
        for (let l = S; l <= 960 * DAY; l += 997 * S) check(l, 'blocks');
        for (let l = 59000; l >= 1; l -= 1) if (l % 997 === 0 || l < 1100 || l > 58000) assert.equal(leftText(l, 'start'), 'a minute', String(l));
    });
});

// ── the tick on a fake page ──
function world(html, { reduced = false, observer = true, animate = true } = {}) {
    const w = new Window({ url: 'https://explorer.test/' });
    const doc = w.document;
    doc.body.innerHTML = html;
    let t = NOW, seq = 0, calm = reduced, flip = null, seen = null;
    const live = new Map(), anims = [];
    const opts = { doc, now: () => t, visible: () => true,
        watch: observer ? (cb) => { seen = cb; return { observe: () => {}, disconnect: () => {} }; } : () => null,
        reduced: () => calm, onReduced: (f) => { flip = f; },
        setEvery: (f, ms) => { const id = ++seq; live.set(id, { f, ms }); return id; }, clearEvery: (id) => { live.delete(id); } };
    if (animate) opts.animate = (el, frames, o) => { anims.push({ el, frames, opts: o }); };
    const tick = createCountdownTick(opts);
    const step = (ms = S) => { t += ms; for (const x of [...live.values()]) x.f(); };
    return { w, doc, tick, anims, step, run: (n, ms = S) => { for (let i = 0; i < n; i++) step(ms); }, now: () => t, at: (ms) => { t = ms; },
        pace: () => [...live.values()].map(v => v.ms), see: (el, on) => seen([{ target: el, isIntersecting: on }]), motion: (on) => { calm = on; flip(); },
        clocks: () => Array.from(doc.querySelectorAll('[data-cd-clock]')) };
}
const clock = (left, o = {}) => clockHtml({ eta: NOW + left, basis: o.basis || 'start' }, NOW, { key: o.key, start: o.start, form: o.form, reduced: o.reduced });
const visibleSeps = (el) => Array.from(el.querySelectorAll('.cd-sep')).filter(x => !x.hasAttribute('hidden'));

// ── T39 words follow digits in time ──
describe('T39 a paired sentence follows its digits in the same paint', () => {
    const page = (x, eta, basis, key = 'k') => {
        x.doc.body.innerHTML = `<p>${clockHtml({ eta, basis }, x.now(), { key })} <span id="s">${cdHtml({ eta, basis, form: 'left' }, x.now(), { key })}</span>`
            + ` <span id="u">${cdHtml({ eta, basis, form: 'left' }, x.now())}</span></p>`;
        x.tick.touch();
        return x.clocks()[0];
    };
    const agree = (x, el, label) => {
        const n = named(words(x.doc.getElementById('s'))), g = digits(el);
        for (const k of ['d', 'h', 'm']) if (n[k] != null) assert.equal(n[k], g[k], `${label}: "${words(x.doc.getElementById('s'))}" beside ${g.d}d ${g.h}h ${g.m}m`);
    };
    test('across a minute, an hour and a day boundary: equal in every paint; the unpaired sentence changes on the wall minute only', () => {
        for (const [left, n] of [[3 * H + 5 * MIN + 10 * S, 75], [3 * H + 10 * S, 20], [DAY + 10 * S, 20]]) {
            const x = world('', { observer: false });
            const el = page(x, NOW + left, 'start');
            agree(x, el, `${left} at touch`);
            let u = words(x.doc.getElementById('u'));
            const changes = [];
            for (let i = 1; i <= n; i++) {
                x.step();
                agree(x, el, `${left} +${i} s`);
                const v = words(x.doc.getElementById('u'));
                if (v !== u) { changes.push(x.now()); u = v; }
            }
            for (const t of changes) assert.equal(t % MIN, 0, `the unpaired sentence changed off the wall minute at ${t}`);
        }
    });
    test('inside the dead band (20 s on blocks, 4 s on start): still equal, and the sentence\'s date is the new eta\'s day', () => {
        const x = world('', { observer: false });
        const E = Date.UTC(2026, 11, 1, 23, 59, 50);   // 20 s later is the next day
        page(x, E, 'blocks');
        x.run(5);
        let el = page(x, E + 20 * S, 'blocks');
        assert.equal(el.getAttribute('data-cd-eta'), String(E + 20 * S));
        agree(x, el, 'blocks after the re-read');
        assert.match(words(x.doc.getElementById('s')), /\(2026-12-02\)\.$/, 'the date from the new eta');
        for (let i = 1; i <= 20; i++) { x.step(); agree(x, el, `blocks +${i} s`); }
        const y = world('', { observer: false });
        const E2 = NOW + 2 * H + MIN + 58 * S;
        page(y, E2, 'start');
        el = page(y, E2 + 4 * S, 'start');
        agree(y, el, 'start after the re-read');
        for (let i = 1; i <= 10; i++) { y.step(); agree(y, el, `start +${i} s`); }
    });
});

// ── T40 the colons stay steady (CEO 2026-12-05: "the separator ':' needn't blink") ──
describe('T40 the colons never blink; digits never animate', () => {
    const snap = (el) => Array.from(el.querySelectorAll('.cd-sep')).map(n => [n.getAttribute('class'), n.getAttribute('style'), n.hasAttribute('hidden'), n.textContent].join('|'));
    const secs = (el) => words(el.querySelector('[data-cd-unit="s"] .cd-num'));
    test('several seconds of the real tick: no separator changes opacity, class, style or animation; the seconds still count', () => {
        const x = world(`<p>${clock(2 * H + 30 * S)}</p><p>${clock(2 * DAY + 30 * S, { form: 'full' })}</p>`, { observer: false });
        const own = [];
        for (const n of x.doc.querySelectorAll('.cd-sep')) n.animate = (frames, o) => { own.push([n, frames, o]); return null; };
        x.tick.touch();
        const before = x.clocks().map(snap), shown = x.clocks().map(secs);
        const seen = new Set();
        for (let i = 0; i < 8; i++) {
            x.step();
            x.clocks().forEach((c, j) => { assert.deepEqual(snap(c), before[j], `second ${i + 1}: separators unchanged`); seen.add(secs(c)); });
        }
        assert.equal(x.anims.filter(a => a.el.classList.contains('cd-sep')).length, 0, 'no animate call for a separator');
        assert.equal(x.anims.filter(a => a.el.classList.contains('cd-num')).length, 0, 'no digit animation either');
        assert.equal(own.length, 0, 'no el.animate on a separator');
        assert.ok(seen.size >= 8 && secs(x.clocks()[0]) !== shown[0], 'the digits still tick each second');
        x.run(70);
        assert.equal(x.anims.filter(a => a.el.classList.contains('cd-sep')).length, 0, 'also across a minute rollover');
    });
    test('the browser default (el.animate) is never called on a separator either', () => {
        const x = world(`<p>${clock(2 * H)}</p><p>${clock(3 * DAY, { form: 'full' })}</p>`, { observer: false, animate: false });
        const calls = [];
        for (const n of x.doc.querySelectorAll('.cd-sep')) n.animate = (frames, o) => { calls.push([frames, o]); return null; };
        x.tick.touch();
        assert.doesNotThrow(() => x.run(5));
        assert.equal(calls.length, 0);
        assert.equal(secs(x.clocks()[0]), '55');
    });
    test('the only animation left is the one snap fade of a whole clock; off screen and reduced motion play none', () => {
        const x = world('', { observer: false });
        x.doc.body.innerHTML = `<p>${clock(3 * H, { key: 'k' })}</p>`;
        x.tick.touch();
        x.step();
        x.anims.length = 0;
        x.doc.body.innerHTML = `<p>${clockHtml({ eta: NOW + 3 * H + 60 * S, basis: 'start' }, x.now(), { key: 'k' })}</p>`;
        x.tick.touch();
        assert.equal(x.anims.length, 1, 'the snap fade only');
        assert.ok(x.anims[0].el.hasAttribute('data-cd-clock'));
        const y = world(`<p>${clock(3 * H)}</p><p>${clock(4 * H)}</p>`);
        y.tick.touch();
        const [, b] = y.clocks();
        y.see(b, false);
        y.run(3);
        assert.equal(y.anims.length, 0, 'no animation while ticking, on or off screen');
        const z = world(`<p>${clock(3 * H)}</p>`, { reduced: true, observer: false });
        z.tick.touch();
        z.run(3, MIN);
        assert.equal(z.anims.length, 0);
    });
});

// ── T41 reduced motion ──
describe('T41 reduced motion: minute steps, no seconds group, the last minute 00 : 01', () => {
    test('minute pace; the s unit and its separator hidden; the numbers equal the sentence\'s; off again: seconds and 1 000 ms', () => {
        const x = world(`<p>${clock(CEO, { key: 'k' })} <span id="s">${cdHtml({ eta: NOW + CEO, basis: 'start', form: 'left' }, NOW, { key: 'k' })}</span></p>`, { reduced: true, observer: false });
        x.tick.touch();
        const el = x.clocks()[0];
        assert.deepEqual(x.pace(), [60000]);
        assert.ok(el.querySelector('[data-cd-unit="s"]').hasAttribute('hidden'));
        assert.ok(el.querySelector('[data-cd-sep="s"]').hasAttribute('hidden'));
        for (let i = 0; i < 3; i++) {
            const n = named(words(x.doc.getElementById('s'))), g = digits(el);
            for (const k of ['d', 'h']) if (n[k] != null) assert.equal(n[k], g[k], k);
            x.step(MIN);
        }
        x.motion(false);
        assert.deepEqual(x.pace(), [1000]);
        assert.ok(!el.querySelector('[data-cd-unit="s"]').hasAttribute('hidden'), 'seconds shown again');
        assert.ok(!el.querySelector('[data-cd-sep="s"]').hasAttribute('hidden'));
    });
    test('the last minute reads 00 : 01 under reduced motion, beside "a minute"', () => {
        const x = world(`<p>${clock(30 * S, { reduced: true })} <span id="s">${cdHtml({ eta: NOW + 30 * S, basis: 'start', form: 'left' }, NOW)}</span></p>`, { reduced: true, observer: false });
        x.tick.touch();
        const el = x.clocks()[0];
        assert.equal(drawn(el.querySelector('.cd-display')), '00HRS:01MIN');
        assert.match(words(x.doc.getElementById('s')), /^About a minute left \(/);
    });
});

// ── T42 contrast ──
describe('T42 contrast from the :root tokens (WCAG 2.1)', () => {
    const resolve = (v, n = 0) => { const m = /^var\((--[\w-]+)(?:,\s*([^)]+))?\)$/.exec(String(v || '').trim()); return !m || n > 6 ? String(v || '').trim() : resolve(props[m[1]] || m[2], n + 1); };
    const parse = (v) => {
        const c = resolve(v);
        const m = /^rgba?\(([^)]*)\)$/.exec(c);
        if (m) { const p = m[1].split(',').map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; }
        const h = c.replace('#', ''), f = h.length === 3 ? h.split('').map(x => x + x).join('') : h.slice(0, 6);
        return [0, 2, 4].map(i => parseInt(f.slice(i, i + 2), 16)).concat(1);
    };
    const over = (top, under) => { const t = parse(top), u = parse(under); return `rgb(${[0, 1, 2].map(i => Math.round(t[i] * t[3] + u[i] * (1 - t[3]))).join(',')})`; };
    const lum = (v) => { const [r, g, b] = parse(v).slice(0, 3).map(c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    test('the 14.6 table, from the stylesheet', () => {
        const panel = base('.cd-display').background;
        const rows = [
            ['digits and colons on the panel (14.12: violet, was white 19.99 under 14.6)', base('.cd-display').color, panel, 7.26, 7.0],
            ['captions on the panel', base('.cd-lab').color, panel, 7.87, 4.5],
            ['when-line icon on the surface', base('.cd-when .bx').color, 'var(--bg-surface)', 9.43, 3],
            ['when-line text on the surface', base('.cd-when').color, 'var(--bg-surface)', 18.4, 4.5],
            ['bar fill on its track', base('.cd-bar-fill').background, over(base('.cd-bar').background, 'var(--bg-surface)'), 4.86, 3]
        ];
        for (const [what, fg, bg, table, need] of rows) {
            const r = ratio(fg, bg);
            assert.ok(r >= need, `${what}: ${r.toFixed(2)} under ${need}`);
            assert.ok(Math.abs(r - table) < 0.25, `${what}: ${r.toFixed(2)}, the table says ${table}`);
        }
        assert.ok(ratio('var(--text-muted)', panel) < 4.5, '--text-muted fails on the panel');
    });
    test('no rule in the block uses --text-muted', () => {
        for (const r of RULES.filter(x => x.selectors.some(sel => /\.cd-/.test(sel)))) {
            for (const v of Object.values(r.decls)) assert.doesNotMatch(v, /--text-muted/, `${r.selectors.join(', ')} (line ${r.line})`);
        }
    });
});

// ── the surfaces: the real rows, the popup and the stash row ──
function snap(over = {}) {
    return {
        address: ME, now: NOW, free: s(20_000n * PDEX), reserved: '0', frozen: '0', ed: s(PDEX),
        block: 1_000_000, blockMs: 12000, bondingDays: 28, eraMs: DAY, termDuration: 50400,
        locks: [], freezes: [], holds: [], reserves: [],
        staking: { bonded: false, total: '0', active: '0', unlocking: '0', chunks: [], currentEra: null, activeEra: null, activeEraStart: null, spans: 0, controller: null, stash: null },
        democracy: null, elections: null, identity: null, proxy: null, pallets: { vesting: false, ormlVesting: false }, ...over
    };
}
const model = (over) => ({ address: ME, ...describeAccountLocks(snap(over)), freshness: { v: 1, chainHead: 41 } });
const bonded = (total, chunks, o = {}) => ({ bonded: true, total: s(total), active: s(total - chunks.reduce((a, c) => a + BigInt(c.value), 0n)), unlocking: '0', chunks,
    currentEra: 120, activeEra: 120, activeEraStart: NOW, spans: 0, controller: ME, stash: ME, ...o });
// Unstaking chunks (pdex, era) with the era start; a democracy prior lock with a D6 child; a council candidacy and vote.
function account({ chunks = [[150, 132]], start = NOW + CEO - 12 * DAY, soon = false } = {}) {
    const B = soon ? 20 * 50400 - 10 : 20 * 50400 - 7200;
    return model({
        block: B, holds: [{ id: 'Staking.Staking', amount: s(1_000n * PDEX) }], reserved: s(1_001n * PDEX),
        staking: bonded(1_000n * PDEX, chunks.map(([v, era]) => ({ value: s(BigInt(v) * PDEX), era })), { activeEraStart: start }),
        locks: [{ id: 'democrac', amount: s(40n * PDEX), reasons: 'All' }, { id: 'phrelect', amount: s(9n * PDEX), reasons: 'All' }], frozen: s(40n * PDEX),
        democracy: { delegating: false, lockingPeriod: 216000, votes: [], referenda: {}, prior: { until: B + (soon ? 5 : 7200 * 3), amount: s(40n * PDEX) } },
        elections: { voter: { votes: 2, stake: s(9n * PDEX), deposit: '0' }, candidacy: { role: 'Candidate', deposit: s(PDEX) } }
    });
}
const rowsOf = (m) => lockDisplay(m, { canSign: true, connected: ME, now: NOW }).groups.flatMap(g => g.rows);
const panel = (m) => dom(renderBalanceLocks(m, { helpIcon: () => '', canSign: true, connected: ME, page: 'wallet', now: NOW }));
const rowEl = (doc, name) => Array.from(doc.querySelectorAll('li.lock-row')).find(li => words(li.querySelector('.lock-name')) === name) || null;
const SPAN = /\d+\s*(days?|hours?|minutes?|seconds?|d|h|m|s|DAYS|HRS|MIN|SEC)\b/;
// The one-line-of-context contract for every clock on a page of rows (14.2, T43).
function checkFigures(doc) {
    const clocks = Array.from(doc.querySelectorAll('[data-cd-clock]'));
    for (const c of clocks) {
        const fig = c.parentElement;
        assert.ok(fig && fig.classList.contains('cd-figure'), 'the clock is in a figure');
        assert.equal(fig.getAttribute('aria-hidden'), 'true');
        assert.equal(fig.querySelectorAll('.cd-clock').length, 1);
        const when = fig.querySelectorAll('.cd-when');
        assert.equal(when.length, 1, 'one when-line');
        const t = words(when[0]);
        assert.match(t, /\babout\b/);
        assert.match(t, /\b\d{4}-\d{2}-\d{2}\b/);
        assert.doesNotMatch(t.replace(/ If your side wins[^.]*\./, ''), SPAN, `no time span in "${t}"`);
        assert.equal(c.closest('.ui-chip, a, abbr, .lock-row-top'), null, 'not in a chip, a link or the row top');
        const owner = fig.closest('li') || fig.closest('.stashes-unlock');
        const own = Array.from(owner.querySelectorAll('.cd-figure')).filter(f => (f.closest('li') || f.closest('.stashes-unlock')) === owner);
        assert.equal(own.length, 1, 'one figure per row');
        const key = c.getAttribute('data-cd-key');
        const sr = Array.from(doc.querySelectorAll('[data-cd-sr]')).filter(e => e.getAttribute('data-cd-key') === key);
        assert.ok(sr.length >= 1, `the hidden text paired with ${key}`);
        for (const e of sr) {
            const hidden = e.getAttribute('data-cd-sr') === 'host' ? e.closest('[data-cd-host]') : e;
            assert.ok(hidden && hidden.classList.contains('sr-only'), `${words(e)} is sr-only`);
        }
    }
    return clocks.length;
}
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setTimeout(r, 0)); };
const addr = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
const OWN = addr(71);
async function stashes({ start = NOW - DAY + 100 * S, chunks = [{ value: String(5n * PDEX), era: 501 }] } = {}) {
    const w = new Window({ url: 'https://explorer.test/' });
    w.document.body.innerHTML = '<div id="validate-root"></div>';
    const total = chunks.reduce((a, c) => a + BigInt(c.value), 0n);
    const ch = { bonded: String(500n * PDEX), unlocking: String(total), chunks, validatorEntry: false, commission: null, blocked: false, nominatorEntry: false,
        targets: [], payee: { kind: 'staked', account: '' }, payeeRead: true, nextKeys: null, inSession: false };
    const row = { stash: OWN, account: OWN, via: 'own', controller: OWN, failed: false, multisig: false, kind: 'inactive', chain: ch };
    const d = {
        account: { status: 'connected', address: OWN, source: 'talisman' }, getActive: () => ({ status: 'connected', address: OWN, source: 'talisman' }), isSame: (a, b) => a === b, esc: escapeHtml,
        shortAddr: (a) => a.slice(0, 6), helpIcon: () => '', search: '', replaceShow: () => {}, getAccounts: async () => [{ address: OWN, name: 'Alpha', source: 'talisman' }],
        refreshAccounts: async () => [], waitApi: async () => ({ fake: true }),
        readChain: async () => ({ rows: [row], era: { active: 500, current: 500, start }, consts: { historyDepth: 84, sessionsPerEra: 6, bondingDuration: 28, eraMs: DAY } }),
        readQuota: async () => 16, readMinStake: async () => String(10n * PDEX), readFree: async () => ({}),
        fetchJson: async (url) => { if (/staking-rewards/.test(url)) return { unclaimed: [], unclaimedComputing: false, summary: { unclaimedTotal: 0 } }; if (/proxied/.test(url)) return { stashes: [] }; throw new Error('unexpected ' + url); },
        isMultisig: () => false, select: () => {}, navigate: () => {}, copy: () => {}, onActiveChange: () => () => {},
        setTimer: (f) => setTimeout(f, 0), clearTimer: (x) => clearTimeout(x), now: () => NOW, touch: () => {}
    };
    mountStashesPage(w.document.getElementById('validate-root'), d);
    await flush();
    return w.document;
}
const popup = (chunks, start = NOW) => {
    const v = unstakePopupView({ controller: ME, chunks: chunks.map(([p, era]) => ({ value: String(BigInt(p) * PDEX), era })), currentEra: 120, activeEra: 120, activeEraStart: start, eraMs: DAY },
        { now: NOW, fig: (x) => (BigInt(x) / PDEX).toString(), bondingDuration: 28 });
    return dom(`<p id="unstake-chunks">${v.clockHtml}${v.listHtml}</p>`);
};
// Today's markup (origin/main c966b2e) for rows and a popup with no clock: the eras basis, a K09 row.
const TODAY_K03_ERAS = '<li class="lock-row is-rest" data-lock-key="hold:Staking.Staking:unstaking"><div class="lock-row-main"><div class="lock-row-top"><h4 class="lock-row-head" id="lk-1lh5kj6"><span class="lock-amount">150 PDEX</span> <span class="lock-name">Unstaking</span></h4><span class="ui-chip is-wait"><i class="bx bx-time-five" aria-hidden="true"></i><span class="cd-text" data-cd-eta="1796385600000" data-cd-basis="eras" data-cd-form="chip">Until about 2026-12-04</span></span></div><p class="lock-line"><span class="cd-text" data-cd-eta="1796385600000" data-cd-basis="eras" data-cd-form="line" data-cd-amount="150" data-cd-era="124" data-cd-erams="86400000">You can withdraw it here in about 4 days (2026-12-04).</span></p><details class="validate-disclosure lock-details"><summary>Details<span class="sr-only"> for Unstaking</span></summary><p>On chain: hold Staking.Staking</p><p>Still unbonding: 150 PDEX from era 124, about 2026-12-04</p><p><a href="/help/unstaking" class="item-link">How unstaking works</a></p></details></div></li>';
const TODAY_K09 = '<li class="lock-row is-act" data-lock-key="lock:phrelect"><span class="ui-tile is-violet" aria-hidden="true"><i class="bx bx-group" aria-hidden="true"></i></span><div class="lock-row-main"><div class="lock-row-top"><h4 class="lock-row-head" id="lk-1o3atgl"><span class="lock-amount">9 PDEX</span> <span class="lock-name">Council vote</span></h4><span class="ui-chip is-neutral"><i class="bx bx-lock-alt" aria-hidden="true"></i>Vote active</span></div><p class="lock-line">Backs 2 candidates. Removing the vote releases 9 PDEX. <span class="lock-cd">No end date: it stays for as long as your vote stands, also across elections.</span></p><details class="validate-disclosure lock-details"><summary>Details<span class="sr-only"> for Council vote</span></summary><p>On chain: lock phrelect</p><p>Council election vote: you back 2 candidates with 9 PDEX. That PDEX stays locked while the vote stands.</p></details></div><div class="lock-row-action"><button type="button" class="ui-action" data-lock-action="elections-remove" data-confirm="C1" data-icon="bx-user-minus" aria-describedby="lk-1o3atgl"><i class="bx bx-user-minus" aria-hidden="true"></i><span class="ui-action-label">Remove council vote</span></button></div></li>';
const TODAY_POPUP_ERAS = '<span class="cd-block"><span class="cd-text" data-cd-eta="1796385600000" data-cd-basis="eras" data-cd-form="short" data-cd-amount="100" data-cd-era="124" data-cd-erams="86400000">100 PDEX: Ready in about 4 days (2026-12-04)</span></span>';

// ── T43 one line of context, per surface ──
describe('T43 one line of context under every clock, per surface', () => {
    test('rowHtml and childHtml: one figure with one clock and one when-line ("about", the ISO date, no span); the chip and the sentence sr-only', () => {
        const doc = panel(account());
        assert.ok(checkFigures(doc) >= 3, 'unstaking, the earlier vote lock (a child row), the election');
        assert.ok(doc.querySelector('li.lock-child > .cd-figure'), 'a child row carries its figure');
        assert.ok(doc.querySelector('.lock-row-main > .lock-row-top + .cd-figure'), 'a chip row carries its figure under the head');
        assert.ok(doc.querySelector('.lock-line > .cd-figure + .lock-cd.sr-only'), 'a row with no countdown chip carries it in its line');
    });
    test('the one-chunk K03 row in the CEO\'s case: the eye gets the head, the digits and CW-01; the span appears once', () => {
        const r = rowsOf(account()).find(x => x.kindId === 'K03');
        const doc = dom(rowHtml(r, NOW));
        const li = doc.querySelector('li.lock-row');
        const date = day(NOW + CEO);
        assert.equal(drawn(li), `150PDEXUnstaking11DAYS:15HRS:27MIN:36SEC${`Ready to withdraw here about ${date}.`.replace(/\s+/g, '')}`);
        assert.equal(words(li.querySelector('.cd-when')), fill(CW_COPY['CW-01'], { date }));
        const line = li.querySelector('.lock-line .cd-text');
        assert.ok(line.classList.contains('sr-only') && line.hasAttribute('data-cd-sr'));
        assert.equal(words(line), `You can withdraw it here in about 11 days 15 hours (${date}).`);
        assert.ok(li.querySelector('.ui-chip').classList.contains('sr-only'));
    });
    test('several chunks: CW-02 for the soonest; the parts and the total stay visible, the soonest part keyed', () => {
        const doc = panel(account({ chunks: [[150, 132], [30, 125], [20, 140]] }));
        checkFigures(doc);
        const li = rowEl(doc, 'Unstaking');
        assert.equal(words(li.querySelector('.cd-when')), fill(CW_COPY['CW-02'], { amount: '30', date: day(NOW + CEO - 7 * DAY) }));
        const blocks = Array.from(li.querySelectorAll('.lock-line .cd-block'));
        assert.equal(blocks.length, 4);
        assert.ok(blocks.every(b => !b.querySelector('.sr-only')), 'the parts and the total are visible');
        const keyed = li.querySelectorAll('.lock-line [data-cd-key]');
        assert.equal(keyed.length, 1);
        assert.match(words(keyed[0]), /^30 PDEX in about /);
        assert.equal(keyed[0].hasAttribute('data-cd-sr'), false);
    });
    test('the stash row: the figure with CW-08, then CD-21 as the sr-only text', async () => {
        const doc = await stashes();
        assert.equal(checkFigures(doc), 1);
        assert.match(words(doc.querySelector('.stashes-unlock .cd-when')), /^5 PDEX unlocking, next about \d{4}-\d{2}-\d{2}\.$/);
        const eras = await stashes({ start: null });
        assert.ok(eras.querySelector('.stashes-unlock [data-cd-form="next"]'), 'the CD-21 fact');
        assert.equal(eras.querySelectorAll('.cd-figure, .sr-only[data-cd-eta], [data-cd-sr], [data-cd-key]').length, 0, 'no clock: today\'s markup');
    });
    test('the popup: one full clock, not in a chip; the only pending line keyed, sr-only and data-cd-sr; two lines both visible', () => {
        const one = popup([[100, 124]]);
        assert.equal(one.querySelectorAll('.cd-clock--full').length, 1);
        assert.equal(one.querySelector('.cd-clock').closest('.ui-chip, a, abbr'), null);
        const line = one.querySelector('.cd-block .cd-text');
        assert.equal(line.getAttribute('data-cd-key'), one.querySelector('.cd-clock').getAttribute('data-cd-key'));
        assert.ok(line.classList.contains('sr-only') && line.hasAttribute('data-cd-sr'));
        const two = popup([[100, 124], [50, 122]]);
        const keyed = two.querySelectorAll('.cd-block [data-cd-key]');
        assert.equal(keyed.length, 1);
        assert.match(words(keyed[0]), /^50 PDEX: /);
        assert.equal(two.querySelectorAll('.cd-block .sr-only').length, 0);
    });
    test('with no clock the markup equals today\'s, byte for byte', () => {
        const rows = rowsOf(model({ holds: [{ id: 'Staking.Staking', amount: s(1_000n * PDEX) }], reserved: s(1_001n * PDEX),
            staking: bonded(1_000n * PDEX, [{ value: s(150n * PDEX), era: 124 }], { activeEraStart: null }),
            locks: [{ id: 'phrelect', amount: s(9n * PDEX), reasons: 'All' }], elections: { voter: { votes: 2, stake: s(9n * PDEX), deposit: '0' }, candidacy: { role: 'Candidate', deposit: s(PDEX) } } }));
        assert.equal(rowHtml(rows.find(r => r.kindId === 'K03'), NOW), TODAY_K03_ERAS);
        assert.equal(rowHtml(rows.find(r => r.kindId === 'K09'), NOW), TODAY_K09);
        assert.equal(popup([[100, 124]], null).body.querySelector('#unstake-chunks').innerHTML, TODAY_POPUP_ERAS);
    });
    test('whenText gives the CW string of each form', () => {
        const eta = NOW + CEO, date = day(eta);
        const want = { line: `Ready to withdraw here about ${date}.`, part: `Next: 30 PDEX ready to withdraw here about ${date}.`, chip: `Until about ${date}.`, left: `Until about ${date}.`,
            earliest: `Until about ${date} at the earliest: a winning vote with conviction stays locked longer.`, ends: `It ends about ${date}.`,
            election: `The next council election is about ${date}.`, announce: `The next announced call can be executed from about ${date}.`, next: `30 PDEX unlocking, next about ${date}.` };
        for (const [form, text] of Object.entries(want)) assert.equal(whenText({ eta, basis: 'blocks', form, amount: '30' }), text, form);
        assert.equal(whenText({ eta, basis: 'blocks', form: 'ends', vars: { extra: '7' } }), `It ends about ${date}.${fill(CD_COPY['CL-05'], { days: '7 days' })}`);
        assert.equal(whenText({ eta, basis: 'blocks', form: 'ends', vars: { extra: '?' } }), `It ends about ${date}.${CD_COPY['CL-06']}`);
        assert.doesNotMatch(JSON.stringify(CW_COPY), /[–—]/);
    });
});

// ── T44 zero without a read ──
describe('T44 zero without a read: the figure hides, the hidden words come back, nothing else', () => {
    test('a paint past the eta: figure hidden, the sentence CD-13 and the chip CD-05 no longer sr-only; no button, no is-positive', () => {
        const x = world(renderBalanceLocks(account({ chunks: [[150, 121]], start: NOW - DAY + 30 * S }), { helpIcon: () => '', canSign: true, connected: ME, page: 'wallet', now: NOW }), { observer: false });
        x.tick.touch();
        const li = rowEl(x.doc, 'Unstaking');
        const fig = li.querySelector('.cd-figure');
        const line = li.querySelector('.lock-line .cd-text[data-cd-sr]');
        const chip = li.querySelector('.ui-chip[data-cd-host]');
        assert.ok(fig && !fig.hasAttribute('hidden') && line.classList.contains('sr-only') && chip.classList.contains('sr-only'));
        const buttons = x.doc.querySelectorAll('button').length;
        x.run(40);
        assert.ok(fig.hasAttribute('hidden'), 'one write hides clock and when-line');
        assert.ok(!fig.querySelector('[data-cd-clock]').hasAttribute('hidden'));
        assert.ok(!line.classList.contains('sr-only'));
        assert.equal(words(line), CD_COPY['CD-13']);
        assert.ok(!chip.classList.contains('sr-only'));
        assert.equal(words(chip), CD_COPY['CD-05']);
        assert.ok(chip.classList.contains('is-wait'));
        assert.equal(x.doc.querySelectorAll('button').length, buttons);
        assert.equal(x.doc.querySelectorAll('.is-positive, [data-lock-action="withdraw"]').length, 0);
    });
});

function fill(t, vars) { return String(t).replace(/\{([^{}]+)\}/g, (m, k) => (vars[k] == null ? m : String(vars[k]))); }
