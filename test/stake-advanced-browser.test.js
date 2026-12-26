// The Advanced view of the Stake card, measured in a real browser: every stake-advanced scene of tools/preview-scenes.mjs at
// 1280, 768, 375 and 320, then the live card (the real modules and stylesheet, no wallet, no chain) for what only a browser
// can answer: where the page scrolls to and what a press on help does. Skipped where no Chromium is installed; the
// rules behind the pixels are also held in test/stake-phone-layout.test.js and test/stake-picker-view.test.js.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
let browser = null, dir = null;
try { browser = await createRequire(import.meta.url)('playwright').chromium.launch(); } catch (e) { browser = null; }
const skip = browser ? false : 'no Chromium installed';
const SIZES = [[1280, 768], [768, 1024], [375, 667], [320, 568]];

after(async () => { if (browser) await browser.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

// The page inside a scene file, at the size of the screen.
async function eachScene(sizes, fn) {
    const ids = [...new Set(readdirSync(dir).filter(f => f.startsWith('stake-advanced-')).map(f => f.replace(/-\d+\.html$/, '')))];
    assert.ok(ids.length >= 9, `only ${ids.length} scenes of the Advanced view`);
    const page = await browser.newPage();
    const bad = [];
    for (const id of ids) {
        for (const [width, height] of sizes) {
            const inner = readFileSync(join(dir, `${id}-${width}.html`), 'utf8').match(/srcdoc="([^"]*)"/)[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&');
            await page.setViewportSize({ width, height });
            await page.setContent(inner);
            await page.evaluate(() => document.fonts.ready);
            for (const m of await fn(page, width, height, id)) bad.push(`${id} at ${width}: ${m}`);
        }
    }
    await page.close();
    assert.deepEqual(bad, []);
}

describe('the scenes', { skip }, () => {
    before(() => {
        dir = mkdtempSync(join(tmpdir(), 'stake-scenes-'));
        execFileSync(process.execPath, ['--experimental-sqlite', join(ROOT, 'tools/preview-scenes.mjs'), '--out', dir, '--wp', 'stake'], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 240_000 });
    }, { timeout: 300_000 });
    test('1. the foot and its button are on the screen at both ends of the scroll', () => eachScene(SIZES, (page, w, h) => page.evaluate(([w, h]) => {
        const out = [], s = document.querySelector('.stake-scroll');
        for (const y of [0, s.scrollHeight]) {
            s.scrollTop = y;
            for (const e of [document.querySelector('.stake-foot'), document.querySelector('#submit-stake-tx-btn'), document.querySelector('#stake-review-link')]) {
                if (!e) { out.push('no review link'); continue; }
                if (e.hidden) continue;
                const r = e.getBoundingClientRect();
                if (r.width < 1 || r.top < 0 || r.left < 0 || r.bottom > h + 0.5 || r.right > w + 0.5) out.push(`${e.id || e.className} is off the screen: ${[r.left, r.top, r.right, r.bottom].map(Math.round)}`);
            }
        }
        const foot = document.querySelector('.stake-foot').getBoundingClientRect().height;
        if (w === 320 && foot > 150) out.push(`the foot takes ${Math.round(foot)} px`);
        const review = document.querySelector('#stake-review-link');
        if (review && review.hidden !== !document.querySelector('#stake-sign').innerHTML.trim()) out.push('the review link does not follow the section');
        if (w >= 900 && review && !review.hidden) {
            const [a, b, c] = ['#stake-fee', '#stake-review-link', '#submit-stake-tx-btn'].map(x => document.querySelector(x).getBoundingClientRect());
            if (!(a.right <= b.left && b.right <= c.left && a.top < c.bottom && b.top < c.bottom && a.bottom > c.top && b.bottom > c.top)) out.push('the fee, the link and the button are not one row');
        }
        return out;
    }, [w, h])));

    test('2. every control is large enough, none is wider than the card, no text under 12 px; the fold shut and open', () => eachScene(SIZES, (page, w) => page.evaluate((w) => {
        const least = w < 900 ? 44 : 24, out = [];
        const card = document.querySelector('.stake-modal-body'), scroll = document.querySelector('.stake-scroll'), fold = document.querySelector('.stake-filter-more');
        const seen = (e) => e.checkVisibility() && e.getBoundingClientRect().width > 0;
        const name = (e) => e.id || e.getAttribute('data-f') || e.getAttribute('data-sc') || e.className || e.tagName;
        for (const open of [false, true]) {
            if (fold) fold.open = open;   // no list, no filters: the scene of a list that failed
            for (const e of card.querySelectorAll('button, select, summary, input, .stake-why, .help-inline-icon, .stake-f-check, .stake-payee-opt')) {
                if (!seen(e)) continue;
                if (/^(checkbox|radio)$/.test(e.type || '')) { if (!e.closest('label')) out.push(`${name(e)} has no label around it`); continue; }   // the row is the target
                const r = e.getBoundingClientRect();
                if (r.width < least - 0.1 || r.height < least - 0.1) out.push(`${name(e)} is ${Math.round(r.width)} by ${Math.round(r.height)}`);
            }
            if (scroll.scrollWidth > scroll.clientWidth) out.push('the card scrolls sideways');
            const c = card.getBoundingClientRect();
            const walk = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
            while (walk.nextNode()) {
                const e = walk.currentNode.parentElement;
                if (!walk.currentNode.textContent.trim() || !seen(e) || e.closest('option')) continue;
                if (parseFloat(getComputedStyle(e).fontSize) < 12) out.push(`${name(e)} has text under 12 px`);
                const r = document.createRange(); r.selectNodeContents(walk.currentNode);
                const b = r.getBoundingClientRect();
                if (b.right > c.right + 0.5 && getComputedStyle(e).textOverflow !== 'ellipsis') out.push(`${name(e)} runs out of the card`);
            }
            const boxes = Array.from(card.querySelectorAll('.stake-filter-bar :is(label span, select, input, output, button, .stake-why, summary)')).filter(seen).filter(e => !e.querySelector('*') || e.matches('button, .stake-why'));
            for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
                if (boxes[i].contains(boxes[j]) || boxes[j].contains(boxes[i])) continue;
                const a = boxes[i].getBoundingClientRect(), b = boxes[j].getBoundingClientRect();
                if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) out.push(`${name(boxes[i])} lies over ${name(boxes[j])}`);
            }
        }
        return [...new Set(out)];
    }, w)));

    test('3. with the filters shut, the first validator is within 420 px of the search field on a phone', () => eachScene([[375, 667], [320, 568]], (page, w, h, id) => page.evaluate(([id]) => {
        const f = document.querySelector('.stake-filter-more');
        if (!f) return id === 'stake-advanced-list-failed' ? [] : ['no filters'];
        if (f.open !== (id === 'stake-advanced-filters-open')) return ['the fold is not as the scene left it'];
        f.open = false;
        const row = document.querySelector('#stake-validator-list > *');
        const d = row.getBoundingClientRect().top - document.querySelector('#stake-validator-search').getBoundingClientRect().top;
        return d > 0 && d <= 420 ? [] : [`${Math.round(d)} px`];
    }, [id])));

    test('4. no control in the card is pink', () => eachScene(SIZES, (page) => page.evaluate(() => Array.from(document.querySelectorAll('.stake-modal-body input'))
        .filter(e => /^(range|checkbox|radio)$/.test(e.type) && getComputedStyle(e).accentColor !== 'rgb(103, 69, 210)' || getComputedStyle(e).accentColor === 'rgb(230, 0, 122)')
        .map(e => `${e.getAttribute('data-f') || e.name || e.id} is ${getComputedStyle(e).accentColor}`))));

    test('5. "Chosen for you" is on the screen once at most, and in the first stake it is', () => eachScene(SIZES, (page, w, h, id) => page.evaluate((id) => {
        const n = (document.querySelector('.stake-modal-body').innerText.match(/chosen for you/gi) || []).length;
        return n > 1 && id !== 'stake-advanced-confirm-automatic' || (id === 'stake-advanced-first' && n !== 1) ? [`${n} times`] : [];
    }, id)));

    test('6. the whole of Simple is Simple: the box of the help link does not lie over it', () => eachScene(SIZES, (page) => page.evaluate(() => {
        const b = document.querySelector('#stake-view-simple'), r = b.getBoundingClientRect();
        return [1, r.width / 2, r.width - 1].filter(x => !b.contains(document.elementFromPoint(r.left + x, r.top + r.height / 2))).map(x => `covered at ${Math.round(x)}`);
    })));
});

// ── the live card ──
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' };
const HTML = readFileSync(join(ROOT, 'index.html'), 'utf8');
const MODAL = HTML.slice(HTML.indexOf('<div id="stake-modal"'), HTML.indexOf('<!-- Payout Rewards Modal -->'));
const LIVE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles.css">
<script type="importmap">{"imports":{"@polkadot/util-crypto":"/stub.js"}}</script></head><body>${MODAL}<script type="module">
import { createStakeCard } from '/lib/stake-card-view.js';
import { createStakePicker } from '/lib/stake-picker-view.js';
import { escapeHtml as esc } from '/lib/html-escape.js';
const $ = (id) => document.getElementById(id);
const list = Array.from({ length: 14 }, (_, i) => ({ address: 'v' + i, name: 'Validator ' + i, active: true, commission: 5, blocked: false, selfStake: 1000, totalStake: 50000, exposurePages: 1,
    exposureNominators: 20, identity: { hasIdentity: false, verified: false, parent: null }, slashEras: [], commissionHistory: { raisedRecently: false, pendingRaise: false },
    perf: { 28: { status: 'ok', apr: 19 - i / 10, erasUsed: 28, electedEras: 28, missedEras: 0, reliability: 100 } } }));
const meta = { full: true, activeEra: 1884, maxNominations: 16, exposurePageSize: 256 };
let selected = [], card = null, picker = null;
const relist = () => picker && picker.render('', new Map(selected.map(r => [r.address, r])));
card = createStakeCard({ root: $('stake-modal'), esc, storage: { getItem: () => 'advanced', setItem() {} }, connected: () => 'me', quota: () => 16, onView: relist, estimate: async () => ({ status: 'ok', fee: 13012345678n }),
    selection: { get: () => selected.slice(), set: (r) => { selected = r; if (card) card.render(); } } });
picker = createStakePicker({ barEl: $('stake-filter-bar'), listEl: $('stake-validator-list'), noteEl: null, storage: null, escapeHtml: esc, shortAddress: (a) => a, onAdd: (a) => { selected.push({ address: a, name: a }); card.markManual(); relist(); } });
$('stake-modal').style.display = 'flex';
card.open({ data: { address: 'me', balance: { free: 1204.55, transferable: 1203.55 }, staking: { totalStaked: 0, nominating: [], ledgerRead: 'ok', controller: null }, network: { minStake: 100, eraDurationMs: 864e5, unbondingMs: 28 * 864e5 } } });
card.setSnapshot({ validators: list, meta }); picker.setData({ validators: list, meta }); relist();
$('stake-amount-input').value = '250'; card.render();
window.pressed = 0; $('submit-stake-tx-btn').addEventListener('click', () => { window.pressed++; });
window.state = () => picker.getState(); window.chosen = () => selected.length; window.put = (f) => { selected = f(selected); card.render(); };
window.newList = () => { picker.setData({ validators: list.slice(1), meta }); relist(); }; window.ready = true;
</script></body></html>`;
async function live(width, height, { reducedMotion = 'reduce' } = {}) {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion });
    page.setDefaultTimeout(5000);
    await page.route('**/*', (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: LIVE });
        if (path === '/stub.js') return route.fulfill({ contentType: 'text/javascript', body: 'export const decodeAddress = (a) => a; export const encodeAddress = (a) => a;' });
        if (!/^\/(lib\/[\w-]+\.js|styles\.css)$/.test(path)) return route.fulfill({ status: 404, body: '' });
        return route.fulfill({ contentType: TYPES[extname(path)], body: readFileSync(join(ROOT, path), 'utf8') });
    });
    await page.goto('http://stake.test/');
    await page.waitForFunction(() => window.ready, null, { timeout: 10_000 });
    return page;
}

describe('the live card', { skip }, () => {
    test('SC-57 brings "What you will sign" into view and takes the focus there, on a phone, a desktop and a short screen', async () => {
        for (const [w, h] of [[375, 667], [320, 568], [768, 1024], [1280, 700], [844, 390], [1200, 420]]) {
            const page = await live(w, h);
            await page.locator('#stake-review-link').click({ timeout: 3000 });
            const r = await page.evaluate(() => {
                const head = document.querySelector('#stake-sign [data-sc="SC-64"]'), b = head.getBoundingClientRect();
                const foot = document.querySelector('.stake-foot').getBoundingClientRect(), top = document.querySelector('.stake-head').getBoundingClientRect();
                const at = document.elementFromPoint(b.left + 20, b.top + b.height / 2);
                return { focused: document.activeElement === head, seen: head.contains(at) || at === head, inside: b.top >= 0 && b.bottom <= innerHeight, over: b.bottom > foot.top && b.top < foot.bottom || b.top < top.bottom && b.bottom > top.top,
                    open: document.querySelector('#stake-modal').style.display, pressed: window.pressed, chosen: window.chosen(), window: scrollY };
            });
            assert.deepEqual(r, { focused: true, seen: true, inside: true, over: false, open: 'flex', pressed: 0, chosen: 8, window: 0 }, `${w} by ${h}`);
            await page.close();
        }
    });
    test('SC-57 is at once with less motion, smooth without, and works from the keyboard', async () => {
        for (const reducedMotion of ['reduce', 'no-preference']) {
            const page = await live(375, 667, { reducedMotion });
            await page.locator('#stake-review-link').focus();
            const top = () => document.querySelector('#stake-sign').getBoundingClientRect().top;
            const now = await page.evaluate(`document.querySelector('#stake-review-link').click(); (${top})()`);
            if (reducedMotion === 'reduce') assert.ok(now < 667, `still at ${now}`);
            else { assert.ok(now > 667, 'it jumped'); await page.waitForFunction(`(${top})() < 667`, null, { timeout: 5000 }); }
            await page.close();
        }
        const page = await live(375, 667);
        await page.locator('#stake-review-link').focus();
        await page.keyboard.press('Enter');
        assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-sc')), 'SC-64');
        assert.equal(await page.evaluate(() => window.pressed), 0);
        await page.close();
    });
    test('in the fold: help changes nothing, the words do, a preset keeps the fold and the focus', async () => {
        const page = await live(320, 568);
        await page.locator('.stake-filter-more > summary').click({ timeout: 3000 });
        const state = () => page.evaluate(() => JSON.stringify(window.state()));
        const was = await state();
        for (const w of await page.locator('.stake-filter-more .stake-why').all()) await w.click();
        assert.equal(await state(), was);
        await page.locator('label:has([data-f="spread"])').click();
        assert.notEqual(await state(), was);
        await page.locator('[data-preset="all"]').focus();
        await page.keyboard.press('Enter');
        assert.deepEqual(await page.evaluate(() => [document.querySelector('.stake-filter-more').open, document.activeElement.getAttribute('data-preset')]), [true, 'all']);
        await page.close();
    });
    test('a list that arrives while a number is typed leaves the typing alone', async () => {
        const page = await live(1280, 900);
        await page.locator('.stake-filter-more > summary').click();
        await page.locator('[data-f="minSelfStake"]').fill('');
        await page.keyboard.type('12');
        await page.evaluate(() => window.newList());
        await page.keyboard.type('5');
        assert.equal(await page.evaluate(() => window.state().minSelfStake), 125);
        await page.close();
    });
    test('SC-74b needs every one of the automatic picks and no other', async () => {
        const page = await live(1280, 900);
        const head = () => page.evaluate(() => document.querySelector('#stake-selected-count').getAttribute('data-sc'));
        assert.equal(await head(), 'SC-74b');
        await page.evaluate(() => window.put((l) => l.slice(1)));
        assert.equal(await head(), 'SC-74', 'one is missing');
        await page.close();
        const other = await live(1280, 900);
        await other.evaluate(() => window.put((l) => [...l.slice(1), { address: 'v13', name: 'Validator 13' }]));
        assert.equal(await other.evaluate(() => document.querySelector('#stake-selected-count').getAttribute('data-sc')), 'SC-74', 'one is another');
        await other.close();
    });
});
