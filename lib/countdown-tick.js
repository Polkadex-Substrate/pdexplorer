// The one shared tick for every countdown on the page (designer spec cto-team/plans/2026-11-29-unstaking-countdown.md,
// sections 4 and 13.4). DOM through the injected `doc`; imports only the formatter. script.js makes the one instance and
// hands `touch` to the views; a view calls touch() after it draws.
//
// A tick does two things, both from etas already on the page: it writes the digits of every live clock on screen
// ([data-cd-clock], each second), and once a minute it writes again the words of every countdown sentence
// (.cd-text[data-cd-eta], on or off screen), the bars and the CK-12 percent. It reads nothing from the chain or the
// server, starts no re-read, calls no view, and never adds or removes a button, a chip role or a row (R6 stays:
// reaching zero hides the clock and shows the waiting words, nothing else). One interval, two paces: 1 s while the tab
// is visible, a clock is on screen and reduced motion is off; 60 s otherwise. Cleared while the tab is hidden and when
// no countdown is left. No one-shot timer and no frame loop. Tested in test/countdown-tick.test.js and
// test/countdown-clock.test.js; the interval is listed in test/no-refresh-intervals.test.js.
//
// touch() makes the one query and caches what a paint needs (the parsed eta, the unit nodes, the last numbers written),
// so a paint makes no query and reads no attribute and no layout value. Re-anchoring (13.3): a clock with a key keeps
// the eta it shows while a new read moves the eta by no more than the dead band (30 s on blocks, 5 s on start), and
// snaps at once beyond it.

import { countdownText, readCd, isWaiting, CD_COPY, clockUnits, clockProgress, clockPctText, clockNum, clockWord } from './countdown-text.js';

const FAST = 1000, SLOW = 60000, MIN = 60000;
const BAND = { blocks: 30000, start: 5000 };
const SLIDE = [{ opacity: 0.2, transform: 'translateY(-30%)' }, { opacity: 1, transform: 'none' }];
const FADE = [{ opacity: 0.55 }, { opacity: 1 }];
const SNAP = [{ opacity: 0.4 }, { opacity: 1 }];
const TIMING = { duration: 200, easing: 'ease-out' };
const UNITS = ['d', 'h', 'm', 's'];
const MOTION_QUERY = '(prefers-reduced-motion: reduce)';

// Browser defaults; each has a test fake. No observer in the browser: every clock counts as on screen.
export function browserWatch(cb) {
    const IO = globalThis.IntersectionObserver;
    if (typeof IO !== 'function') return null;
    const io = new IO((entries) => cb(entries), { rootMargin: '100px' });
    return { observe: (el) => io.observe(el), disconnect: () => io.disconnect() };
}
const motionQuery = () => { try { return typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia(MOTION_QUERY) : null; } catch (_) { return null; } };
export const browserReduced = () => { const q = motionQuery(); return !!(q && q.matches); };
export function browserOnReduced(f) { const q = motionQuery(); if (q && typeof q.addEventListener === 'function') q.addEventListener('change', f); }
export const browserAnimate = (el, frames, opts) => (el && typeof el.animate === 'function' ? el.animate(frames, opts) : null);

export function createCountdownTick({ doc, now = () => Date.now(), visible = null, watch = browserWatch, reduced = browserReduced,
    onReduced = browserOnReduced, animate = browserAnimate,
    setEvery = (f, ms) => setInterval(f, ms), clearEvery = (id) => clearInterval(id) } = {}) {
    let id = null, pace = 0, t0 = 0, lastMinute = null, listening = false, observer = null, observing = false;
    let texts = [], clocks = [];
    const anchors = new Map();   // data-cd-key -> the eta its digits count to, across re-renders
    const ask = (f) => { try { return !!f(); } catch (_) { return false; } };
    let calm = ask(reduced);
    const shown = () => (typeof visible === 'function' ? !!visible() : !(doc && doc.visibilityState === 'hidden'));
    const alive = (x) => x.el.isConnected !== false;
    const halt = () => { if (id != null) { clearEvery(id); id = null; } pace = 0; };
    // The paint time on the whole second since the interval started: jitter never skips or doubles a second.
    const quant = (t) => (id == null ? t : t0 + Math.round((t - t0) / 1000) * 1000);
    const play = (el, frames) => { if (calm) return; try { animate(el, frames, TIMING); } catch (_) { /* no animation, the text is written */ } };

    const setHidden = (el, off) => { if (off) el.setAttribute('hidden', ''); else el.removeAttribute('hidden'); };
    // One clock's digits at tq; 'zero' when it reached zero (it is hidden, the waiting words show).
    function paintClock(c, tq) {
        const u = clockUnits(c.eta - tq, c.basis, { reduced: calm });
        if (!u) { if (!c.gone) { setHidden(c.el, true); c.gone = true; } return 'zero'; }
        const last = c.last;
        for (const k of UNITS) {
            const off = (k === 's' && calm) || (k === 'd' && c.form !== 'full' && u.d === 0);
            if (c.units[k] && c.off[k] !== off) { setHidden(c.units[k], off); c.off[k] = off; }
            if (off || !c.nums[k]) continue;
            const v = clockNum(k, u[k]);
            if (last && last[k] === v) continue;
            c.nums[k].textContent = v;
            if (last) play(c.nums[k], c.form !== 'full' && k === 's' ? FADE : SLIDE);
            if (c.form === 'full' && c.labs[k]) {
                const w = clockWord(k, u[k]);
                if (c.words[k] !== w) { c.labs[k].textContent = w; c.words[k] = w; }
            }
        }
        c.last = { d: clockNum('d', u.d), h: clockNum('h', u.h), m: clockNum('m', u.m), s: calm ? null : clockNum('s', u.s) };
        return 'ok';
    }
    // The bar and CK-12, from the same eta the digits count to.
    function paintBar(c, tq) {
        const p = clockProgress(c.start, c.eta, tq);
        if (p == null) return;
        if (c.fill) { const v = `scaleX(${p.toFixed(3)})`; if (c.bar !== v) { c.fill.style.transform = v; c.bar = v; } }
        if (c.pct) { const v = clockPctText(p, c.days); if (c.pctText !== v) { c.pct.textContent = v; c.pctText = v; } }
    }
    // The minute pass: every sentence (on or off screen), the bars, CK-12 and the zero flags.
    function minutePass(tq) {
        // Clocks first: a chip's word follows its own clock, so the clock's state must be settled before the words.
        for (const c of clocks) {
            if (!alive(c) || c.gone) continue;
            if (c.eta - tq <= 0) { setHidden(c.el, true); c.gone = true; continue; }
            paintBar(c, tq);
        }
        for (const x of texts) {
            if (!alive(x)) continue;
            // A chip with a clock shows its word exactly when the clock is gone, and then the waiting word (CD-05).
            const w = x.sr ? (x.clock ? x.clock.gone : isWaiting(x.cd, tq)) : false;
            const text = x.sr && x.clock ? (w ? CD_COPY['CD-05'] : countdownText(x.cd, tq)) : countdownText(x.cd, tq);
            if (x.last !== text) { x.el.textContent = text; x.last = text; }
            if (x.sr && w !== x.wait) { x.el.classList.toggle('sr-only', !w); x.wait = w; }
        }
    }
    function want() {
        if (!shown()) return 0;
        const live = clocks.some(c => alive(c) && !c.gone);
        if (!live && !texts.some(alive)) return 0;
        return !calm && clocks.some(c => c.on && !c.gone && alive(c)) ? FAST : SLOW;
    }
    function retune() {
        const ms = want();
        if (ms === pace && (ms === 0) === (id == null)) return;
        halt();
        if (ms > 0) { t0 = now(); id = setEvery(paint, ms); pace = ms; }
    }
    // Everything at once (touch, the tab visible again, the motion setting changed): clocks on screen, then the minute pass.
    function paintAll() {
        const tq = quant(now());
        for (const c of clocks) {
            if (!alive(c) || !c.on || c.gone) continue;
            if (paintClock(c, tq) === 'ok' && c.snap) { play(c.el, SNAP); }
            c.snap = false;
        }
        lastMinute = Math.floor(tq / MIN);
        minutePass(tq);
    }
    // The interval's callback: no query, no attribute or layout read; digits each second, the rest on the minute.
    function paint() {
        texts = texts.filter(alive);
        clocks = clocks.filter(alive);
        if (!texts.length && !clocks.length) { halt(); return; }
        const tq = quant(now());
        let zero = false;
        for (const c of clocks) if (c.on && !c.gone && paintClock(c, tq) === 'zero') zero = true;
        const minute = Math.floor(tq / MIN);
        if (minute !== lastMinute || zero) { lastMinute = minute; minutePass(tq); }
        if (zero) retune();
    }

    function parseClock(el) {
        const g = (n) => { const v = el.getAttribute(n); return v == null || v === '' ? null : v; };
        const eta = Number(g('data-cd-eta')), basis = g('data-cd-basis'), key = g('data-cd-key');
        const start = g('data-cd-start') == null ? null : Number(g('data-cd-start'));
        const c = { el, key, basis, start, form: g('data-cd-clock') === 'full' ? 'full' : 'compact', units: {}, nums: {}, labs: {}, words: {}, off: {},
            last: null, on: true, gone: false, snap: false, bar: null, pct: null, pctText: null, days: null, fill: el.querySelector('.cd-bar-fill') };
        for (const u of Array.from(el.querySelectorAll('[data-cd-unit]'))) {
            const k = u.getAttribute('data-cd-unit');
            c.units[k] = u; c.nums[k] = u.querySelector('.cd-num'); c.labs[k] = u.querySelector('.cd-lab');
            c.off[k] = u.hasAttribute('hidden'); c.words[k] = c.labs[k] ? c.labs[k].textContent : null;
        }
        if (c.fill) c.bar = c.fill.style.transform || null;
        const panel = typeof el.closest === 'function' ? el.closest('[data-cd-panel]') : null;
        c.pct = panel ? panel.querySelector('[data-cd-pct]') : null;
        if (c.pct) { c.days = c.pct.getAttribute('data-cd-days'); c.pctText = c.pct.textContent; }
        // 13.3: inside the dead band the digits keep their target; beyond it they snap (no digit animation, one fade).
        c.eta = eta;
        if (key != null && anchors.has(key)) {
            const was = anchors.get(key);
            if (Math.abs(eta - was) <= (BAND[basis] || BAND.start)) c.eta = was; else c.snap = true;
        }
        if (key != null) anchors.set(key, c.eta);
        return c;
    }
    function onSeen(entries) {
        const tq = quant(now());
        for (const e of entries || []) {
            const c = clocks.find(x => x.el === e.target);
            if (!c) continue;
            const was = c.on;
            c.on = !!e.isIntersecting;
            if (c.on && !was && shown() && !c.gone && alive(c)) { paintClock(c, tq); paintBar(c, tq); }
        }
        retune();
    }
    function collect() {
        const els = doc && typeof doc.querySelectorAll === 'function' ? Array.from(doc.querySelectorAll('[data-cd-eta], [data-cd-clock]')) : [];
        const oldClocks = new Map(clocks.map(c => [c.el, c])), oldTexts = new Map(texts.map(x => [x.el, x]));
        const keys = new Set();
        texts = []; clocks = [];
        for (const el of els) {
            if (el.hasAttribute('data-cd-clock')) {
                const c = oldClocks.get(el) || parseClock(el);
                clocks.push(c);
                if (c.key != null) keys.add(c.key);
            } else {
                texts.push(oldTexts.get(el) || { el, cd: readCd((n) => el.getAttribute(n)), last: el.textContent, sr: el.hasAttribute('data-cd-sr'), wait: false });
            }
        }
        // Each data-cd-sr word gets the clock in its own chip (null when it has none).
        const byEl = new Map(clocks.map(c => [c.el, c]));
        for (const x of texts) {
            const host = x.sr && x.el.parentElement;
            const own = host ? Array.from(host.children).find(n => n.hasAttribute && n.hasAttribute('data-cd-clock')) : null;
            x.clock = own ? byEl.get(own) || null : null;
        }
        for (const k of Array.from(anchors.keys())) if (!keys.has(k)) anchors.delete(k);
        if (!observer && clocks.length && !observing) { observing = true; observer = watch(onSeen) || null; }
        if (observer) { observer.disconnect(); for (const c of clocks) observer.observe(c.el); }
    }

    const onVisibility = () => { if (!shown()) { halt(); return; } retune(); paintAll(); };
    const onMotion = () => { calm = ask(reduced); for (const c of clocks) c.last = null; if (shown()) paintAll(); retune(); };
    function touch() {
        if (!listening) {
            if (doc && typeof doc.addEventListener === 'function') doc.addEventListener('visibilitychange', onVisibility);
            if (typeof onReduced === 'function') { try { onReduced(onMotion); } catch (_) { /* no motion setting */ } }
            listening = true;
        }
        collect();
        if (shown()) paintAll();
        retune();
    }
    function stop() {
        halt();
        if (observer) observer.disconnect();
        if (listening && doc && typeof doc.removeEventListener === 'function') doc.removeEventListener('visibilitychange', onVisibility);
        listening = false;
    }
    return { touch, stop };
}
