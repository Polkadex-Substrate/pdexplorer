// lib/scroll-aids.js: Back to top with a progress ring, and the left menu that keeps its place
// (cto-team/design/2026-12-31-scroll-ring-menu-design.md). happy-dom has no layout, so the sizes and boxes are stubs.
// The pixels are held in test/scroll-aids-browser.test.js.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { createBackToTop, createMenuAid, createScrollAids } from '../lib/scroll-aids.js';
import { readRepo, stripComments } from './helpers/source.js';

const microtasks = () => new Promise((r) => setTimeout(r, 0));   // lets a MutationObserver deliver

function world(body = '', { reduce = false } = {}) {
    const win = new Window({ url: 'https://explorer.test/' });
    win.document.body.innerHTML = body;
    const s = { y: 0, h: 800, full: 4000, width: 1280 };
    const calls = [], frames = [], observers = [];
    Object.defineProperty(win, 'scrollY', { get: () => s.y, configurable: true });
    Object.defineProperty(win, 'innerHeight', { get: () => s.h, configurable: true });
    Object.defineProperty(win.document.documentElement, 'scrollHeight', { get: () => s.full, configurable: true });
    Object.defineProperty(win.document.documentElement, 'clientWidth', { get: () => s.width, configurable: true });
    win.scrollTo = (arg) => { calls.push(arg); };
    win.requestAnimationFrame = (fn) => frames.push(fn);
    win.matchMedia = (q) => ({ matches: reduce && /reduced-motion/.test(q) });
    win.ResizeObserver = class {
        constructor(fn) { this.fn = fn; this.seen = new Set(); this.on = true; observers.push(this); }
        observe(el) { this.seen.add(el); }
        disconnect() { this.on = false; }
    };
    const flush = () => { while (frames.length) frames.shift()(); };
    const resize = () => { observers.filter((o) => o.on).forEach((o) => o.fn([])); flush(); };
    const scroll = (y) => { s.y = y; win.dispatchEvent(new win.Event('scroll')); flush(); };
    const box = (el, r) => { el.getBoundingClientRect = () => { const v = typeof r === 'function' ? r() : r; return { left: 0, right: 0, top: 0, bottom: 0, width: (v.right || 0) - (v.left || 0), height: (v.bottom || 0) - (v.top || 0), ...v }; }; };
    return { win, doc: win.document, s, calls, frames, observers, flush, resize, scroll, box };
}

const PAGE = '<main><section class="page-section active"><h2>Treasury</h2></section></main><div id="tx-status-zone"></div><div id="storage-notice-banner"></div>';
function top(opts) {
    const w = world(PAGE, opts);
    w.api = createBackToTop({ win: w.win });
    w.btn = w.api.element;
    w.doc.querySelector('h2').getClientRects = () => [{}];
    return w;
}
const shown = (w) => w.btn.classList.contains('is-shown');
const offset = (w) => w.btn.querySelector('.to-top-bar').getAttribute('stroke-dashoffset');

describe('Back to top', () => {
    test('one button, named, with a ring that assistive technology does not see', () => {
        const w = top();
        assert.equal(w.doc.querySelectorAll('.to-top').length, 1);
        assert.equal(w.btn.getAttribute('aria-label'), 'Back to top');
        assert.equal(w.btn.title, 'Back to top');
        assert.equal(w.btn.type, 'button');
        assert.equal(w.btn.querySelector('svg').getAttribute('aria-hidden'), 'true');
        assert.equal(w.btn.querySelector('[aria-live]'), null);
    });
    test('shows only after more than one screen; hidden is out of the tab order and of the reading order', () => {
        const w = top();
        for (const y of [0, 400, 800]) {
            w.scroll(y);
            assert.equal(shown(w), false, `at ${y}`);
            assert.equal(w.btn.tabIndex, -1);
            assert.equal(w.btn.getAttribute('aria-hidden'), 'true');
        }
        w.scroll(801);
        assert.equal(shown(w), true);
        assert.equal(w.btn.tabIndex, 0);
        assert.equal(w.btn.hasAttribute('aria-hidden'), false);
    });
    test('the ring shows the scrolled share, 0 to 100 per cent, and follows a change of the page height', () => {
        const w = top();
        assert.equal(offset(w), '100');
        w.scroll(1600); assert.equal(offset(w), '50');
        w.scroll(3200); assert.equal(offset(w), '0');
        w.scroll(9999); assert.equal(offset(w), '0', 'rubber banding does not go past full');
        w.s.full = 7200; w.s.y = 1600; w.resize(); assert.equal(offset(w), '75');
        w.s.full = 800; w.s.y = 0; w.resize();
        assert.equal(offset(w), '100');
        assert.equal(shown(w), false);
    });
    test('many scroll events make one update in one frame', () => {
        const w = top();
        for (let i = 0; i < 20; i++) w.win.dispatchEvent(new w.win.Event('scroll'));
        assert.equal(w.frames.length, 1);
    });
    for (const [reduce, behavior] of [[false, 'smooth'], [true, 'instant']]) {
        test(`a press goes to the top (${behavior}) and puts the focus on the heading without scrolling`, () => {
            const w = top({ reduce });
            const h2 = w.doc.querySelector('h2'), focused = [];
            h2.focus = (o) => focused.push(o);
            w.scroll(2000);
            w.btn.click();
            assert.deepEqual(w.calls, [{ top: 0, behavior }]);
            assert.deepEqual(focused, [{ preventScroll: true }]);
            assert.equal(h2.getAttribute('tabindex'), '-1');
        });
    }
    test('with no visible heading the main region takes the focus', () => {
        const w = top();
        w.doc.querySelector('h2').getClientRects = () => [];
        w.scroll(2000);
        w.btn.click();
        assert.equal(w.doc.activeElement, w.doc.querySelector('main'));
    });
    test('a button that goes while it has the focus hands the focus to the heading', () => {
        const w = top();
        w.scroll(2000);
        w.btn.focus();
        assert.equal(w.doc.activeElement, w.btn);
        w.scroll(0);
        assert.equal(w.doc.activeElement, w.doc.querySelector('h2'));
    });
    test('sits above the status cards and the storage notice, measured; hidden when they leave no room', () => {
        const w = top();
        const zone = w.doc.getElementById('tx-status-zone'), notice = w.doc.getElementById('storage-notice-banner');
        let cards = 0, bar = 0;
        w.box(zone, () => (cards ? { left: 882, right: 1262, top: 800 - 24 - cards, bottom: 776 } : {}));
        w.box(notice, () => (bar ? { left: 0, right: 1280, top: 800 - bar, bottom: 800 } : {}));
        const room = () => w.doc.documentElement.style.getPropertyValue('--to-top-room');
        w.scroll(2000);
        assert.equal(w.btn.style.bottom, '');
        assert.equal(room(), '');
        cards = 200; w.resize();
        assert.equal(w.btn.style.bottom, '236px');
        assert.equal(room(), '292px', 'the end of the page leaves room for the raised button');
        bar = 300; w.resize();
        assert.equal(w.btn.style.bottom, '312px', 'the higher of the two');
        cards = 730; w.resize();
        assert.equal(shown(w), false);
        assert.equal(room(), '');
        cards = 0; bar = 0; w.resize();
        assert.equal(shown(w), true);
        assert.equal(w.btn.style.bottom, '');
        assert.ok(w.observers[0].seen.has(zone) && w.observers[0].seen.has(notice) && w.observers[0].seen.has(w.doc.body));
    });
    test('the topbar counts: a card that reaches up to it leaves no room', () => {
        const w = top();
        const bar = w.doc.createElement('header');
        bar.className = 'topbar';
        w.doc.body.prepend(bar);
        w.box(bar, { left: 0, right: 1280, top: 0, bottom: 72 });
        w.box(w.doc.getElementById('tx-status-zone'), { left: 882, right: 1262, top: 130, bottom: 776 });
        w.scroll(2000);
        assert.equal(shown(w), false);
    });
    test('something at the bottom left does not move it', () => {
        const w = top();
        w.box(w.doc.getElementById('tx-status-zone'), { left: 0, right: 300, top: 500, bottom: 776 });
        w.scroll(2000);
        assert.equal(w.btn.style.bottom, '');
    });
    test('a toast zone that is added later is watched and cleared too', async () => {
        const w = top();
        w.scroll(2000);
        const toasts = w.doc.createElement('div');
        toasts.id = 'governance-toast-zone';
        w.box(toasts, { left: 882, right: 1262, top: 700, bottom: 776 });
        w.doc.body.appendChild(toasts);
        await microtasks(); w.flush();
        assert.ok(w.observers[0].seen.has(toasts));
        assert.equal(w.btn.style.bottom, '112px');
    });
    test('destroy removes the button and its listeners', () => {
        const w = top();
        w.api.destroy();
        assert.equal(w.doc.querySelector('.to-top'), null);
        assert.equal(w.observers[0].on, false);
        w.win.dispatchEvent(new w.win.Event('scroll'));
        assert.equal(w.frames.length, 0);
    });
});

// A menu 300 px high with 20 entries of 40 px: entry i is at 40 * i in the content.
const ENTRIES = 20, ROW = 40;
function menu({ view = 300, count = ENTRIES, reduce = false, active = 0 } = {}) {
    const links = Array.from({ length: count }, (_, i) => `<a href="/p${i}" class="nav-item${i === active ? ' active' : ''}">P${i}</a>`).join('');
    const w = world(`<aside class="sidebar" id="sidebar"><nav class="sidebar-nav"><div class="nav-section-title">Group</div>${links}</nav></aside>`, { reduce });
    const nav = w.doc.querySelector('.sidebar-nav');
    let at = 0;
    w.moves = []; w.by = [];
    Object.defineProperty(nav, 'clientHeight', { get: () => view, configurable: true });
    Object.defineProperty(nav, 'scrollHeight', { get: () => Math.max(view, count * ROW), configurable: true });
    Object.defineProperty(nav, 'scrollTop', { get: () => at, set: (v) => { at = v; w.moves.push(v); }, configurable: true });
    nav.scrollBy = (o) => w.by.push(o);
    w.box(nav, { left: 0, right: 260, top: 100, bottom: 100 + view });
    w.items = [...nav.querySelectorAll('.nav-item')];
    w.items.forEach((a, i) => w.box(a, () => ({ left: 0, right: 260, top: 100 + i * ROW - at, bottom: 100 + i * ROW + ROW - at })));
    w.setAt = (v) => { at = v; };
    w.nav = nav;
    w.select = (i) => { w.items.forEach((a) => a.classList.remove('active')); if (i != null) w.items[i].classList.add('active'); w.api.reveal(); };
    w.api = createMenuAid({ win: w.win });
    w.up = w.doc.querySelector('.nav-more.is-up');
    w.down = w.doc.querySelector('.nav-more.is-down');
    w.label = (b) => (b.classList.contains('is-on') ? b.textContent : null);
    return w;
}

describe('the left menu', () => {
    test('the buttons are the first and last child of the menu, no entries, out of the tab order and hidden from assistive technology', () => {
        const w = menu();
        assert.equal(w.nav.firstElementChild, w.up);
        assert.equal(w.nav.lastElementChild, w.down);
        assert.equal(w.nav.parentElement.id, 'sidebar', 'no wrapper');
        assert.equal(w.nav.querySelectorAll('.nav-item').length, ENTRIES);
        for (const b of [w.up, w.down]) {
            assert.equal(b.tabIndex, -1);
            assert.equal(b.getAttribute('aria-hidden'), 'true');
        }
    });
    test('N counts the entries that are not fully visible, the one under the button too, and no heading', () => {
        const w = menu();
        assert.equal(w.label(w.up), null);
        // 300 px high, a 32 px button over the lower edge: entries 6 to 19 are not clear of it (entry 6 ends at 280).
        assert.equal(w.label(w.down), '14 more');
        w.setAt(200); w.api.update();
        assert.equal(w.label(w.up), '6 more');     // 0 to 4 above, 5 under the button
        assert.equal(w.label(w.down), '9 more');   // entry 11 ends at 480, under the button that starts at 468
        w.setAt(500); w.api.update();
        assert.equal(w.label(w.down), null);
        assert.equal(w.nav.classList.contains('has-more-up'), true);
        assert.equal(w.nav.classList.contains('has-more-down'), false);
    });
    test('when everything fits there are no buttons, no scroll padding and no move', () => {
        const w = menu({ view: 900, count: 5, active: 4 });
        w.api.reveal();
        assert.equal(w.label(w.up), null);
        assert.equal(w.label(w.down), null);
        assert.equal(w.nav.style.scrollPaddingTop, '');
        assert.equal(w.nav.className, 'sidebar-nav');
        assert.deepEqual(w.moves, []);
    });
    test('the active entry is brought into view, only as far as needed, clear of the button; the page is not scrolled', () => {
        const w = menu();
        w.select(12);   // ends at 520: the lower button needs 32 px more
        assert.equal(w.nav.scrollTop, 252);
        w.select(3);    // starts at 120, above the view
        assert.equal(w.nav.scrollTop, 88);
        w.select(19);   // the last: the very end, where no lower button is left
        assert.equal(w.nav.scrollTop, 500);
        w.select(0);
        assert.equal(w.nav.scrollTop, 0);
        assert.deepEqual(w.calls, [], 'the page');
        assert.equal(w.nav.style.scrollPaddingTop, '32px');
        assert.equal(w.nav.style.scrollPaddingBottom, '32px');
    });
    test('an entry already in view moves nothing, and so does a page without an entry', () => {
        const w = menu();
        w.setAt(100); w.api.update();
        w.select(5);      // 200 to 240 in a view of 100 to 400
        w.select(null);
        assert.deepEqual(w.moves, []);
    });
    test('a press scrolls the uncovered part less one entry, smooth, at once with reduced motion', () => {
        for (const [reduce, behavior] of [[false, 'smooth'], [true, 'instant']]) {
            const w = menu({ reduce });
            w.down.click(); w.up.click();
            assert.deepEqual(w.by, [{ top: 196, behavior }, { top: -196, behavior }]);   // 300 - 2 x 32 - 40
        }
    });
    test('the phone menu brings the active entry into view when it opens', async () => {
        const w = menu({ active: 15 });
        w.doc.getElementById('sidebar').classList.add('open');
        await microtasks();
        assert.equal(w.nav.scrollTop, 372);
    });
    test('a change of the menu size keeps the active entry in view until the person moves the menu', () => {
        const w = menu({ active: 15 });
        const shrink = (to) => { Object.defineProperty(w.nav, 'clientHeight', { get: () => to, configurable: true }); w.resize(); };
        w.api.reveal();
        shrink(280);
        assert.equal(w.nav.scrollTop, 392);
        w.nav.dispatchEvent(new w.win.Event('wheel'));
        w.setAt(0);
        shrink(260);
        assert.equal(w.nav.scrollTop, 0, 'left where the person put it');
        assert.equal(w.label(w.down), '15 more', 'but the count follows');
    });
    test('the entries are watched too, so one that wraps later keeps the active entry in view', () => {
        const w = menu({ active: 15 });
        assert.ok([...w.nav.children].every((a) => w.observers[0].seen.has(a)), 'entries and headings');
        w.box(w.items[15], () => ({ left: 0, right: 260, top: 700 - w.nav.scrollTop, bottom: 780 - w.nav.scrollTop }));
        w.resize();
        assert.equal(w.nav.scrollTop, 412);
    });
    test('an entry too tall to sit between the two buttons sits in the middle', () => {
        const w = menu({ view: 100, active: 10 });
        w.api.reveal();
        assert.equal(w.nav.scrollTop, 370);   // 400 to 440 in the middle of 370 to 470
        w.api.reveal();
        assert.equal(w.nav.scrollTop, 370, 'and does not swing to and fro');
    });
    test('an entry that gets the focus is brought clear of the buttons', () => {
        const w = menu();
        w.items[10].matches = () => false;   // focused by a press: the menu must not move under the pointer
        w.items[10].dispatchEvent(new w.win.Event('focusin', { bubbles: true }));
        assert.equal(w.nav.scrollTop, 0);
        w.items[10].matches = () => true;    // :focus-visible, a keyboard
        w.items[10].dispatchEvent(new w.win.Event('focusin', { bubbles: true }));
        assert.equal(w.nav.scrollTop, 10 * ROW + ROW + 32 - 300);
    });
    test('a press never passes an entry unseen, down and up, and in a short menu moves one entry', () => {
        for (const [view, count] of [[300, 20], [300, 13], [200, 25], [150, 9]]) {
            const w = menu({ view, count });
            w.nav.scrollBy = (o) => { w.setAt(Math.max(0, Math.min(count * ROW - view, w.nav.scrollTop + o.top))); w.api.update(); };
            for (const [btn, start] of [[w.down, 0], [w.up, count * ROW - view]]) {
                w.setAt(start); w.api.update();
                const seen = new Set();
                const look = () => {
                    const at = w.nav.scrollTop, top = at + (w.label(w.up) ? 32 : 0), end = at + view - (w.label(w.down) ? 32 : 0);
                    w.items.forEach((a, i) => { if (i * ROW >= top && (i + 1) * ROW <= end) seen.add(i); });
                };
                look();
                for (let i = 0; i < 40 && w.label(btn); i++) { btn.click(); look(); }
                assert.equal(w.label(btn), null);
                assert.equal(seen.size, count, `${view} px, ${count} entries`);
            }
        }
        const short = menu({ view: 90 });
        short.down.click();
        assert.equal(short.by[0].top, ROW);
    });
    test('a rest that the button itself covers is scrolled to, at both ends, unless the active entry would be covered', () => {
        const w = menu({ count: 8, active: 3 });   // 20 px more than the view, a button is 32
        w.api.reveal();
        assert.equal(w.nav.scrollTop, 20);
        assert.equal(w.label(w.down), null);
        w.select(5);                               // already in view at 0: still no "1 more" for the last entry
        w.setAt(0); w.select(4);
        assert.equal(w.nav.scrollTop, 20);
        const first = menu({ count: 8, active: 0 });
        first.api.reveal();
        assert.equal(first.nav.scrollTop, 0, 'the first entry would be under the other button');
        const t = menu({ active: 5 });
        t.setAt(20); t.api.reveal();
        assert.equal(t.nav.scrollTop, 0);
    });
    test('update never scrolls; a press snaps to an end the same way, but not past an entry', () => {
        const w = menu();
        w.setAt(480); w.api.update();
        assert.deepEqual(w.moves, []);
        const press = (at, btn) => { w.setAt(at); w.api.update(); w.by.length = 0; btn.click(); return w.by[0].top; };
        assert.equal(press(300, w.down), 200, 'the 4 px left are under the button');
        assert.equal(press(200, w.up), -200);
        assert.equal(press(280, w.down), 196, 'the end would pass an entry');
        assert.equal(press(220, w.up), -196);
    });
    test('entries with hidden are not counted, and an entry that appears or goes updates the count', async () => {
        const w = menu();
        w.items[19].hidden = true;
        await microtasks();
        assert.equal(w.label(w.down), '13 more');
        w.items[19].hidden = false;
        await microtasks();
        assert.equal(w.label(w.down), '14 more');
    });
    test('a press on the menu or on N more ends the following of the active entry', () => {
        for (const press of [(w) => w.nav.dispatchEvent(new w.win.Event('pointerdown')), (w) => w.down.click()]) {
            const w = menu({ active: 15 });
            w.api.reveal();
            press(w);
            w.setAt(0);
            Object.defineProperty(w.nav, 'clientHeight', { get: () => 260, configurable: true });
            w.resize();
            assert.equal(w.nav.scrollTop, 0);
        }
    });
    test('a route change to the same entry leaves a menu the person moved; another entry and the phone menu reveal', async () => {
        const w = menu({ active: 15 });
        w.api.reveal();
        w.nav.dispatchEvent(new w.win.Event('wheel'));
        w.setAt(0);
        w.api.reveal();
        assert.equal(w.nav.scrollTop, 0);
        w.doc.getElementById('sidebar').classList.add('open');
        await microtasks();
        assert.equal(w.nav.scrollTop, 372);
        w.nav.dispatchEvent(new w.win.Event('wheel'));
        w.setAt(0);
        w.select(16);
        assert.equal(w.nav.scrollTop, 412);
    });
    test('without ResizeObserver and MutationObserver the aids work on scroll, resize and route change', () => {
        const w = world(`${PAGE}<aside class="sidebar" id="sidebar"><nav class="sidebar-nav"><a class="nav-item">A</a><a class="nav-item">B</a></nav></aside>`);
        w.win.ResizeObserver = undefined;
        w.win.MutationObserver = undefined;
        const aids = createScrollAids({ win: w.win });
        const nav = w.doc.querySelector('.sidebar-nav'), btn = w.doc.querySelector('.to-top');
        let view = 100;
        Object.defineProperty(nav, 'clientHeight', { get: () => view });
        Object.defineProperty(nav, 'scrollHeight', { get: () => 400 });
        w.box(nav, { top: 0, bottom: 100 });
        [...nav.querySelectorAll('.nav-item')].forEach((a, i) => w.box(a, { top: i * 200, bottom: i * 200 + 40 }));
        w.win.dispatchEvent(new w.win.Event('resize')); w.flush();
        assert.equal(w.doc.querySelector('.nav-more.is-down').textContent, '1 more');
        w.scroll(2000);
        assert.equal(btn.classList.contains('is-shown'), true);
        w.s.y = 0; aids.reveal(); w.flush();
        assert.equal(btn.classList.contains('is-shown'), false);
        aids.destroy();
        assert.equal(w.doc.querySelector('.to-top, .nav-more'), null);
    });
    test('destroy puts the menu back', () => {
        const w = menu();
        w.api.destroy();
        assert.equal(w.doc.querySelector('.nav-scroll, .nav-more'), null);
        assert.equal(w.nav.parentElement.id, 'sidebar');
        assert.ok(w.observers.every((o) => !o.on));
    });
});

describe('wiring and styles', () => {
    test('script.js makes the aids once and reveals the active entry after it is set', () => {
        const s = readRepo('script.js', import.meta.url);
        assert.match(s, /const scrollAids = createScrollAids\(\{ win: window \}\);/);
        assert.match(s, /n\.classList\.add\('active'\);\n\s*\}\n\s*\}\);\n\s*scrollAids\.reveal\(\);/);
        const w = world('<main></main>');
        createScrollAids({ win: w.win }).reveal();   // a page without a sidebar does not throw
    });
    test('the module uses no timer, stores nothing and imports nothing', () => {
        const src = stripComments(readRepo('lib/scroll-aids.js', import.meta.url));
        assert.doesNotMatch(src, /setTimeout|setInterval|localStorage|sessionStorage|^import /m);
    });
    test('under dialogs and the phone menu, not printed, no fade motion with reduced motion, and the ring uses tokens', () => {
        const css = readRepo('styles.css', import.meta.url);
        const rule = css.match(/\n\.to-top \{[^}]*\}/)[0];
        assert.ok(Number(rule.match(/z-index: (\d+)/)[1]) < 90);
        assert.match(rule, /width: 44px; height: 44px/);
        assert.match(rule, /transition: opacity 150ms;/);
        assert.match(css, /@media print \{ \.to-top \{ display: none; \} \}/);
        assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.to-top \{ transition: none; \} \}/);
        assert.match(css, /\.to-top-bar \{ stroke: var\(--text-primary\); \}/);
        assert.match(css, /@media \(pointer: coarse\) \{ \.nav-more \{ min-height: 44px; \} \}/);
    });
    test('the end of a page has room for the button by default, 24 + 44 + 12 px', () => {
        const css = readRepo('styles.css', import.meta.url);
        const room = css.match(/\n\.site-footer \{[^}]*margin: 24px auto var\(--to-top-room, (\d+)px\);/);
        assert.ok(room && Number(room[1]) >= 80, 'default room under the footer');
    });
    test('menu entries are 44 px for a finger, set after the short-screen blocks; both buttons fade out, hover and press', () => {
        const css = readRepo('styles.css', import.meta.url);
        const touch = css.indexOf('@media (pointer: coarse) { .nav-item { min-height: 44px; } }');
        assert.ok(touch > css.lastIndexOf('.nav-item { padding: 4px 24px; }'));
        assert.match(css, /\.to-top:where\(:not\(\.is-shown\)\) \{ transition: opacity 150ms, visibility 0s linear 150ms; \}/);
        assert.ok(css.indexOf('.to-top:where(') < css.indexOf('.to-top { transition: none; }'), 'reduced motion wins');
        for (const b of ['to-top', 'nav-more']) {
            assert.match(css, new RegExp(`@media \\(hover: hover\\) \\{ \\.${b}:hover \\{`));
            assert.match(css, new RegExp(`\\n\\.${b}:active \\{`));
        }
        assert.match(css, /\.nav-more i \{ font-size: 16px; \}/);
    });
});
