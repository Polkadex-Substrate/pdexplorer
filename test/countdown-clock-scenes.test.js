// The live clock's preview scenes (cto-team/plans/2026-11-29-unstaking-countdown.md section 13.10, scenes 15 to 29;
// prefix countdown-clock-, 1280, 375 and 320, dark, own account connected, fixed scene clock, the tick touched once and
// never run). The tool writes them (tools/preview-scenes.mjs --wp clock); this file checks each frame exists at its
// widths, that at 375 and 320 nothing in the scene is declared wider than the frame (read on the rendered scene through
// the real stylesheet cascade, the one place a layout read belongs), and each scene's state in-process.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { RULES, mediaApplies, declared, undrawn, px } from './helpers/phone-width.js';

const TOOL = fileURLToPath(new URL('../tools/preview-scenes.mjs', import.meta.url));
const IDS = ['locks-days', 'locks-under-a-day', 'locks-last-minute', 'locks-waiting', 'locks-ready-and-pending', 'locks-three-chunks', 'locks-democracy',
    'locks-election-and-far', 'popup-full', 'popup-full-ready-and-pending', 'popup-waiting', 'stashes-clock', 'reduced-motion', 'reduced-motion-popup',
    'manage-unchanged', 'thirty-clocks'];
const words = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
const shown = (c) => Array.from(c.querySelectorAll('.cd-clock-about, .cd-unit')).filter(u => !u.hasAttribute('hidden')).map(words).join(' ');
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

describe('countdown-clock- scenes: every frame at 1280, 375 and 320', () => {
    test('the 16 scenes exist at their three widths, and nothing else is written', () => {
        const want = IDS.flatMap(id => [1280, 375, 320].map(w => `countdown-clock-${id}-${w}.html`)).sort();
        assert.deepEqual(files.slice().sort(), want);
    });
    for (const id of IDS) {
        test(`${id}: at 375 and 320 no clock row is declared wider than the frame; the compact clock fits its chip budget`, () => {
            for (const width of [375, 320]) {
                const doc = sceneDoc(`countdown-clock-${id}-${width}.html`);
                assert.deepEqual(overWide(doc, width), [], `wider than ${width} px`);
                for (const c of doc.querySelectorAll('.cd-clock--compact')) assert.ok(shown(c).length <= 22, `"${shown(c)}" is longer than the chip word it replaces (22)`);
                for (const c of doc.querySelectorAll('.cd-clock--full')) assert.equal(declared(c, 'max-width', width), '320px');
            }
        });
    }
});

describe('countdown-clock- scenes: the state each one is for', () => {
    const one = async (id) => { const w = await sceneWorld(id); return { w, clocks: Array.from(w.doc.querySelectorAll('[data-cd-clock]')) }; };
    test('15 to 17: the K03 chip counts in d h m s, without a 0 day; the bar at about 89 percent', async () => {
        let { w, clocks } = await one('locks-days');
        assert.equal(shown(clocks[0]), 'about 3d 04h 12m 09s');
        assert.equal(clocks[0].querySelector('.cd-bar-fill').style.transform, 'scaleX(0.887)');
        assert.match(words(row(w, 'Unstaking').querySelector('.lock-line')), /You can withdraw it here in about 3 days 5 hours \(/);
        ({ clocks } = await one('locks-under-a-day'));
        assert.equal(shown(clocks[0]), 'about 05h 20m 00s');
        ({ clocks } = await one('locks-last-minute'));
        assert.equal(shown(clocks[0]), 'about 00h 00m 07s');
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
        assert.ok(b.clocks.every(c => / \d\ds$/.test(shown(c))), 'every democracy clock shows seconds');
        const c = await one('locks-election-and-far');
        assert.ok(c.clocks.some(x => /^about 958d \d\dh \d\dm \d\ds$/.test(shown(x))), 'the far vote ticks too');
        const k28 = c.w.qa('li.lock-row').find(li => words(li.querySelector('.lock-name')) === 'Council candidacy bond');
        assert.ok(k28.querySelector('.lock-line > .cd-clock .cd-bar'), 'K28 with its bar');
        const k09 = c.w.qa('li.lock-row').find(li => words(li.querySelector('.lock-name')) === 'Council vote');
        assert.equal(k09.querySelectorAll('[data-cd-clock]').length, 0);
    });
    test('23: the popup full clock with CK-10, CK-11, the bar and CK-12; the list and total below; the withdraw row hidden', async () => {
        const { w, clocks } = await one('popup-full');
        assert.equal(clocks.length, 1);
        assert.ok(clocks[0].classList.contains('cd-clock--full'));
        assert.equal(clocks[0].querySelectorAll('.cd-tile:not([hidden])').length, 4);
        assert.match(words(w.q('.cd-panel-head')), /^50 PDEX ready in about$/);
        assert.equal(w.qa('.cd-panel-cap').length, 2);
        assert.equal(w.qa('#unstake-chunks .cd-block').length, 3);
        assert.equal(w.q('#unstake-withdrawable-row').style.display, 'none');
    });
    test('26 to 29: the stash clock; reduced motion without seconds; the manage panel without a clock; thirty clocks', async () => {
        const a = await one('stashes-clock');
        assert.ok(a.clocks.length >= 2 && a.clocks.every(c => c.getAttribute('aria-live') === 'off'));
        assert.ok(a.w.qa('#stashes-list .stashes-chunks [data-cd-clock]').length === 0, 'the chunk list keeps words only');
        for (const id of ['reduced-motion', 'reduced-motion-popup']) {
            const r = await one(id);
            assert.ok(r.clocks.every(c => c.querySelector('[data-cd-unit="s"]').hasAttribute('hidden')), `${id}: no seconds unit`);
        }
        const m = await one('manage-unchanged');
        assert.equal(m.clocks.length, 0);
        assert.match(words(m.w.q('p.validate-unbonding')), /Ready in about 3 days \(/);
        const t = await one('thirty-clocks');
        assert.equal(t.clocks.length, 30);
    });
});
