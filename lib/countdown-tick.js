// The one shared minute tick for every countdown on the page (designer spec
// cto-team/plans/2026-11-29-unstaking-countdown.md, section 4). DOM through the injected `doc`; imports only the
// formatter. script.js makes the one instance and hands `touch` to the views; a view calls touch() after it draws.
//
// A tick does one thing: for every [data-cd-eta] element it works out the words again from the eta already on the
// page and writes textContent when they differ. It reads nothing from the chain or the server, starts no re-read,
// calls no view, and never adds or removes a button, a chip role or a row (R6 stays: reaching zero only shows the
// waiting words). While the tab is hidden the interval is cleared, not skipped; on return the text is written once at
// once and the interval starts again. A tick that finds no countdown on the page stops. No minute alignment, so no
// timeout. Tested in test/countdown-tick.test.js; the interval is listed in test/no-refresh-intervals.test.js.

import { countdownText, readCd } from './countdown-text.js';

const EVERY_MS = 60000;

export function createCountdownTick({ doc, now = () => Date.now(), visible = null,
    setEvery = (f, ms) => setInterval(f, ms), clearEvery = (id) => clearInterval(id) } = {}) {
    let id = null, listening = false;
    const shown = () => (typeof visible === 'function' ? !!visible() : !(doc && doc.visibilityState === 'hidden'));
    const marked = () => (doc && typeof doc.querySelectorAll === 'function' ? Array.from(doc.querySelectorAll('[data-cd-eta]')) : []);
    const halt = () => { if (id != null) { clearEvery(id); id = null; } };
    function paint() {
        const els = marked();
        if (!els.length) { halt(); return; }
        const t = now();
        for (const el of els) {
            const text = countdownText(readCd((n) => el.getAttribute(n)), t);
            if (el.textContent !== text) el.textContent = text;
        }
    }
    const start = () => { if (id == null && shown() && marked().length) id = setEvery(paint, EVERY_MS); };
    const onVisibility = () => { if (!shown()) { halt(); return; } paint(); start(); };
    function touch() {
        if (!listening && doc && typeof doc.addEventListener === 'function') { doc.addEventListener('visibilitychange', onVisibility); listening = true; }
        start();
    }
    function stop() {
        halt();
        if (listening && typeof doc.removeEventListener === 'function') doc.removeEventListener('visibilitychange', onVisibility);
        listening = false;
    }
    return { touch, stop };
}
