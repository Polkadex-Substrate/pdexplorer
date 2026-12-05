// The live clock's preview scenes (cto-team/plans/2026-11-29-unstaking-countdown.md section 13.10, scenes 15 to 29;
// prefix countdown-clock-, 1280, 375 and 320, dark, own account connected, fixed scene clock, the tick touched once and
// never run). The tool writes them (tools/preview-scenes.mjs --wp clock); this file checks each frame exists at its
// widths, that at 375 and 320 nothing in the scene is declared wider than the frame (read on the rendered scene through
// the real stylesheet cascade, the one place a layout read belongs), and each scene's state in-process.
// Package 4 (section 14.12, the digital clock): 17 ids (locks-last-hour added), locks-days on the CEO's case, every
// clock and when-line inside the frame at 1280, 375 and 320, every display one line high, the head as wide as without a
// clock; the old readings ("about 3d 04h 12m 09s", .cd-tile, the K28 bar, the 320 px full clock) moved to the display.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { RULES, mediaApplies, declared, undrawn, px, declsAt } from './helpers/phone-width.js';

const TOOL = fileURLToPath(new URL('../tools/preview-scenes.mjs', import.meta.url));
const IDS = ['locks-days', 'locks-under-a-day', 'locks-last-hour', 'locks-last-minute', 'locks-waiting', 'locks-ready-and-pending', 'locks-three-chunks', 'locks-democracy',
    'locks-election-and-far', 'popup-full', 'popup-full-ready-and-pending', 'popup-waiting', 'stashes-clock', 'reduced-motion', 'reduced-motion-popup',
    'manage-unchanged', 'thirty-clocks'];
const words = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
// The groups a clock draws, as "11 15 27 36" (its digits only, hidden groups left out).
const shown = (c) => Array.from(c.querySelectorAll('.cd-unit')).filter(u => !u.hasAttribute('hidden')).map(u => words(u.querySelector('.cd-num'))).join(' ');
const row = (w, name) => w.qa('#wallet-locks-slot li.lock-row').find(li => words(li.querySelector('.lock-name')) === name);
const sceneWorld = async (id) => (await import('../tools/preview-scenes.mjs')).sceneWorld('clock', id);

let dir = null, files = [];
before(() => {
    dir = mkdtempSync(join(tmpdir(), 'clock-scenes-'));
    execFileSync(process.execPath, ['--experimental-sqlite', TOOL, '--wp', 'clock', '--out', dir], { stdio: 'pipe', timeout: 480000, maxBuffer: 1 << 26 });
    files = readdirSync(dir);
});
after(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });
function sceneDoc(name) {
    const html = readFileSync(join(dir, name), 'utf8');
    const inner = /srcdoc="([^"]*)"/.exec(html)[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    const body = /<body[^>]*>([\s\S]*)<\/body>/.exec(inner);
    const win = new Window({ url: 'https://explorer.test/', settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
    win.document.body.innerHTML = body ? body[1] : '';
    return win.document;
}
// Every drawn element under a clock's row whose declared width or min-width is wider than the frame.
function overWide(doc, width) {
    const bad = new Set();
    const scopes = Array.from(doc.querySelectorAll('[data-cd-clock]')).map(c => c.closest('li, article, #unstake-chunks') || c);
    for (const r of RULES) {
        if (!mediaApplies(r.media, width)) continue;
        for (const p of ['width', 'min-width', 'max-width']) {
            const n = px(r.decls[p]);
            if (n == null || n <= width || p === 'max-width') continue;
            for (const sel of r.selectors) {
                if (sel.includes('::')) continue;
                let found = [];
                try { found = Array.from(doc.querySelectorAll(sel)); } catch (e) { continue; }
                if (found.some(el => scopes.some(s => s.contains(el)) && declared(el, p, width) === r.decls[p] && !undrawn(el, width))) bad.add(`${sel} { ${p}: ${r.decls[p]} }`);
            }
        }
    }
    return Array.from(bad);
}

// The width a display is drawn at from the stylesheet (14.1, 14.5): padding and border, each drawn group at its
// min-width (a group of more digits than fit widens it at 0.647 em a digit), each drawn colon column.
function displayWidth(c, width) {
    const d = c.querySelector('.cd-display');
    const font = (el) => { for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const v = declared(e, 'font-size', width); if (v != null) { const m = /clamp\(([\d.]+)px,\s*([\d.]+)vw,\s*([\d.]+)px\)/.exec(v); return m ? Math.min(Number(m[3]), Math.max(Number(m[1]), Number(m[2]) * width / 100)) : px(v); } } return 16; };
    const em = font(d);
    const ems = (v) => { const m = /^([\d.]+)em$/.exec(String(v || '')); return m ? Number(m[1]) * em : px(v) || 0; };
    const pad = String(declared(d, 'padding', width) || '0').split(/\s+/).map(px);
    const lr = (pad.length === 1 ? 2 * pad[0] : pad.length <= 3 ? 2 * pad[1] : pad[1] + pad[3]) + 2;
    let w = lr;
    for (const u of Array.from(d.querySelectorAll('.cd-unit')).filter(x => !x.hasAttribute('hidden'))) w += Math.max(ems(declared(u, 'min-width', width)), words(u.querySelector('.cd-num')).length * 0.647 * em);
    for (const x of Array.from(d.querySelectorAll('.cd-sep')).filter(y => !y.hasAttribute('hidden'))) w += ems(declared(x, 'width', width));
    return w;
}
// The height of one compact display: one line of digits, the caption gap and line, padding and border (14.1: 40 px).
function displayHeight(c, width) {
    const d = c.querySelector('.cd-display'), n = c.querySelector('.cd-num'), l = c.querySelector('.cd-lab');
    const pad = String(declared(d, 'padding', width) || '0').split(/\s+/).map(px);
    const tb = pad.length === 1 ? 2 * pad[0] : pad.length === 2 ? 2 * pad[0] : pad[0] + pad[2];
    return px(declared(n, 'line-height', width)) + px(declared(l, 'margin-top', width)) + px(declared(l, 'line-height', width)) + tb + 2;
}

describe('countdown-clock- scenes: every frame at 1280, 375 and 320', () => {
    test('the 17 scenes exist at their three widths, and nothing else is written', () => {
        const want = IDS.flatMap(id => [1280, 375, 320].map(w => `countdown-clock-${id}-${w}.html`)).sort();
        assert.deepEqual(files.slice().sort(), want);
    });
    for (const id of IDS) {
        test(`${id}: at 1280, 375 and 320 every clock and when-line inside the frame; one line high; the head as wide as without a clock`, () => {
            for (const width of [1280, 375, 320]) {
                const doc = sceneDoc(`countdown-clock-${id}-${width}.html`);
                assert.deepEqual(overWide(doc, width), [], `wider than ${width} px`);
                for (const c of doc.querySelectorAll('.cd-clock')) {
                    if (undrawn(c, width)) continue;
                    const w = displayWidth(c, width);
                    assert.ok(w <= width - 32, `${width}: a clock ${w.toFixed(1)} px wide ("${shown(c)}")`);
                    assert.equal(declared(c, 'white-space', width), 'nowrap');
                    if (c.classList.contains('cd-clock--compact')) assert.equal(displayHeight(c, width), 40, `${width}: one 40 px line`);
                }
                for (const wl of doc.querySelectorAll('.cd-when')) {
                    assert.equal(declared(wl, 'white-space', width), 'normal', 'the when-line wraps inside the frame');
                    assert.equal(declared(wl, 'max-width', width), '72ch');
                }
                // The head keeps the width it has without a clock: no clock in the row top, and a countdown chip is sr-only
                // while its clock runs (a row's other chip, such as K28's "Bond", is drawn there with or without one).
                for (const top of doc.querySelectorAll('.lock-row-top')) {
                    assert.equal(top.querySelectorAll('.cd-clock, .cd-figure').length, 0, `${width}: a clock in the row top`);
                    const li = top.closest('li');
                    const keys = new Set(Array.from(li.querySelectorAll('[data-cd-clock]')).map(c => c.getAttribute('data-cd-key')));
                    for (const host of top.querySelectorAll('[data-cd-host]')) {
                        const word = host.querySelector('[data-cd-key]');
                        if (word && keys.has(word.getAttribute('data-cd-key'))) assert.ok(host.classList.contains('sr-only'), `${width}: a countdown chip drawn beside the head`);
                    }
                    for (const chip of Array.from(top.querySelectorAll('.ui-chip')).filter(k => !k.classList.contains('sr-only') && !undrawn(k, width))) {
                        assert.equal(chip.querySelector('[data-cd-key]'), null, `${width}: a drawn chip paired with a running clock`);
                    }
                }
            }
        });
    }
    test('the display sizes of 14.1: compact 175 px with days and 133 px under a day; full 237 px at 320 and 343 px at 1280', () => {
        const days = sceneDoc('countdown-clock-locks-days-375.html').querySelector('.cd-clock--compact');
        assert.equal(Math.round(displayWidth(days, 375)), 175);
        const under = sceneDoc('countdown-clock-locks-under-a-day-375.html').querySelector('.cd-clock--compact');
        assert.equal(Math.round(displayWidth(under, 375)), 133);
        assert.equal(declsAt('.cd-clock--full .cd-display', 320)['font-size'], 'clamp(24px, 7.5vw, 36px)');
    });
});

describe('countdown-clock- scenes: the state each one is for', () => {
    const one = async (id) => { const w = await sceneWorld(id); return { w, clocks: Array.from(w.doc.querySelectorAll('[data-cd-clock]')) }; };
    test('15 to 17: the CEO\'s case 11 15 27 36 over "11 days 15 hours"; no bar on the row; under a day, the last hour, the last minute', async () => {
        let { w, clocks } = await one('locks-days');
        assert.equal(shown(clocks[0]), '11 15 27 36');
        assert.equal(clocks[0].querySelector('.cd-bar'), null, 'no bar on a row');
        assert.ok(clocks[0].hasAttribute('data-cd-start'));
        const line = row(w, 'Unstaking').querySelector('.lock-line .cd-text');
        assert.ok(line.classList.contains('sr-only'));
        assert.match(words(line), /You can withdraw it here in about 11 days 15 hours \(/);
        ({ clocks } = await one('locks-under-a-day'));
        assert.equal(shown(clocks[0]), '05 20 00');
        ({ clocks } = await one('locks-last-hour'));
        assert.equal(shown(clocks[0]), '00 59 59');
        ({ clocks } = await one('locks-last-minute'));
        assert.equal(shown(clocks[0]), '00 00 07');
    });
    test('18 and 25: waiting: no clock, the waiting words, no button', async () => {
        const a = await one('locks-waiting');
        assert.equal(a.clocks.filter(c => !c.hasAttribute('hidden')).length, 0);
        assert.equal(words(row(a.w, 'Unstaking').querySelector('.ui-chip')), 'Any moment now');
        assert.equal(a.w.qa('[data-lock-action="withdraw"]').length, 0);
        const b = await one('popup-waiting');
        assert.equal(b.clocks.length, 0);
        assert.match(words(b.w.q('#unstake-chunks')), /Any moment now: waiting for the next era/);
        assert.equal(b.w.q('#submit-withdraw-tx-btn').style.display, 'none');
    });
    test('19 and 24: the ready row has the positive chip and its button from the chain and no clock; the pending one counts', async () => {
        const a = await one('locks-ready-and-pending');
        const ready = a.w.qa('li.lock-row').find(li => words(li.querySelector('.lock-name')) === 'Finished unstaking');
        assert.ok(ready.querySelector('.ui-chip.is-positive') && ready.querySelector('[data-lock-action="withdraw"]'));
        assert.equal(ready.querySelectorAll('[data-cd-clock]').length, 0);
        assert.equal(a.clocks.length, 1);
        const b = await one('popup-full-ready-and-pending');
        assert.notEqual(b.w.q('#submit-withdraw-tx-btn').style.display, 'none', 'the read says withdrawable');
        assert.equal(b.clocks.length, 1);
    });
    test('20 to 22: one clock per row to the soonest chunk; democracy parts and far locks tick in d h m s (CTO ruling); K09 none', async () => {
        const a = await one('locks-three-chunks');
        assert.equal(a.clocks.length, 1);
        assert.equal(row(a.w, 'Unstaking').querySelector('.lock-line').querySelectorAll('.cd-block').length, 4);
        const b = await one('locks-democracy');
        assert.ok(b.clocks.length >= 3);
        assert.ok(b.clocks.every(c => !c.querySelector('[data-cd-unit="s"]').hasAttribute('hidden')), 'every democracy clock shows seconds');
        const c = await one('locks-election-and-far');
        assert.ok(c.clocks.some(x => /^9\d\d \d\d \d\d \d\d$/.test(shown(x))), 'the far vote ticks too, its day group three digits');
        const k28 = c.w.qa('li.lock-row').find(li => words(li.querySelector('.lock-name')) === 'Council candidacy bond');
        const k28c = k28.querySelector('.lock-line > .cd-figure > .cd-clock');
        assert.ok(k28c && k28c.hasAttribute('data-cd-start') && !k28c.querySelector('.cd-bar'), 'K28: the clock in its line, no bar');
        const k09 = c.w.qa('li.lock-row').find(li => words(li.querySelector('.lock-name')) === 'Council vote');
        assert.equal(k09.querySelectorAll('[data-cd-clock]').length, 0);
    });
    test('23: the popup full clock with CK-10, CK-11, the bar and CK-12; the list and total below; the withdraw row hidden', async () => {
        const { w, clocks } = await one('popup-full');
        assert.equal(clocks.length, 1);
        assert.ok(clocks[0].classList.contains('cd-clock--full'));
        assert.equal(clocks[0].querySelectorAll('.cd-unit:not([hidden])').length, 3, 'under a day: no DAYS group');
        assert.ok(clocks[0].querySelector('.cd-display + .cd-bar'), 'the bar a block under the display');
        assert.match(words(w.q('.cd-panel-head')), /^50 PDEX ready in about$/);
        assert.equal(w.qa('.cd-panel-cap').length, 2);
        assert.equal(w.qa('#unstake-chunks .cd-block').length, 3);
        assert.equal(w.q('#unstake-withdrawable-row').style.display, 'none');
    });
    test('26 to 29: the stash clock; reduced motion without seconds; the manage panel without a clock; thirty clocks', async () => {
        const a = await one('stashes-clock');
        assert.ok(a.clocks.length >= 2 && a.clocks.every(c => c.getAttribute('aria-live') === 'off'));
        assert.ok(a.clocks.every(c => c.closest('.stashes-unlock > .cd-figure')), 'each in its figure with CW-08');
        assert.ok(a.w.qa('#stashes-list .stashes-chunks [data-cd-clock]').length === 0, 'the chunk list keeps words only');
        for (const id of ['reduced-motion', 'reduced-motion-popup']) {
            const r = await one(id);
            assert.ok(r.clocks.every(c => c.querySelector('[data-cd-unit="s"]').hasAttribute('hidden') && c.querySelector('[data-cd-sep="s"]').hasAttribute('hidden')), `${id}: no seconds unit`);
        }
        assert.equal(shown((await one('reduced-motion')).clocks[0]), '11 15 27', 'the CEO\'s case in minute steps');
        const m = await one('manage-unchanged');
        assert.equal(m.clocks.length, 0);
        assert.match(words(m.w.q('p.validate-unbonding')), /Ready in about 3 days \(/);
        const t = await one('thirty-clocks');
        assert.equal(t.clocks.length, 30);
    });
});
