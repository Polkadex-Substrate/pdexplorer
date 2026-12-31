// Back to top and the left menu, measured in a real browser on the real index.html, styles.css and
// lib/scroll-aids.js (test/helpers/scroll-aids-page.js). Skipped where no Chromium is installed; the rules are also
// held in test/scroll-aids.test.js. Every wait is for a state, never for a time.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { openPage, settle } from './helpers/scroll-aids-page.js';

let browser = null;
try { browser = await createRequire(import.meta.url)('playwright').chromium.launch(); } catch (e) { browser = null; }
const skip = browser ? false : 'no Chromium installed';
after(async () => { if (browser) await browser.close(); });

async function withPage(opts, fn) {
    const { page, context, errors } = await openPage(browser, opts);
    try { await fn(page); assert.deepEqual(errors, []); } finally { await context.close(); }
}
const menuState = (page) => page.evaluate(() => {
    const nav = document.querySelector('.sidebar-nav'), box = nav.getBoundingClientRect();
    const a = nav.querySelector('.nav-item.active').getBoundingClientRect();
    const more = [...document.querySelectorAll('.nav-more.is-on')].map((b) => b.getBoundingClientRect());
    return {
        inside: a.top >= box.top - 0.5 && a.bottom <= box.bottom + 0.5,
        covered: more.some((b) => a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5),
        labels: [...document.querySelectorAll('.nav-more.is-on')].map((b) => b.textContent),
        heights: more.map((b) => b.height), pageY: window.scrollY, at: nav.scrollTop,
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth
    };
});
const bottomOfPage = async (page) => {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForFunction(() => document.querySelector('.to-top.is-shown')
        && document.querySelector('.to-top-bar').getAttribute('stroke-dashoffset') === '0');
    await settle(page);
};
// The button against the footer links, the cards and the notice.
const buttonState = (page) => page.evaluate(() => {
    const btn = document.querySelector('.to-top').getBoundingClientRect();
    const hit = (e) => { const r = e.getBoundingClientRect(); return r.width && r.height && r.left < btn.right && r.right > btn.left && r.top < btn.bottom && r.bottom > btn.top; };
    return {
        width: btn.width, height: btn.height, inside: btn.right <= document.documentElement.clientWidth && btn.bottom <= innerHeight && btn.top >= 0,
        covers: [...document.querySelectorAll('.site-footer a, #tx-status-zone > *, #storage-notice-banner')].filter(hit).map((e) => e.textContent.trim().slice(0, 40)),
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth
    };
});
const clear = (s) => {
    assert.equal(s.width, 44); assert.equal(s.height, 44);
    assert.equal(s.inside, true);
    assert.deepEqual(s.covers, []);
    assert.ok(s.sideways <= 0, `the page is ${s.sideways} px too wide`);
};

describe('in a real browser', { skip }, () => {
    for (const route of ['treasury', 'runtime']) {
        test(`1280 x 720 on /${route}: the active entry is visible and clear of the buttons; the page stays at the top`, () => withPage({ route }, async (page) => {
            await settle(page);
            const s = await menuState(page);
            assert.equal(s.inside, true);
            assert.equal(s.covered, false);
            assert.equal(s.pageY, 0);
            assert.ok(s.at > 0);
            assert.ok(s.labels.length >= 1 && s.labels.every((l) => /^\d+ more$/.test(l)), s.labels.join());
            assert.ok(s.heights.every((h) => h === 32), s.heights.join());
        }));
    }
    test('1280 x 720: a press on N more moves the menu, and Tab never leaves the focus under a button', () => withPage({ route: 'home' }, async (page) => {
        await page.click('.nav-more.is-down');
        await page.waitForFunction(() => document.querySelector('.nav-more.is-up.is-on') && document.querySelector('.sidebar-nav').scrollTop > 0);
        await page.focus('.sidebar-nav .nav-item');
        const bad = [];
        for (let i = 0; i < 24; i++) {
            await page.keyboard.press('Tab');
            await settle(page);
            const name = await page.evaluate(() => {
                const a = document.activeElement;
                if (!a.matches('.sidebar-nav .nav-item')) return null;
                const r = a.getBoundingClientRect(), box = a.closest('nav').getBoundingClientRect();
                const under = [...document.querySelectorAll('.nav-more.is-on')].some((b) => { const c = b.getBoundingClientRect(); return r.top < c.bottom - 0.5 && r.bottom > c.top + 0.5; });
                return under || r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5 ? a.textContent.trim() : null;
            });
            if (name) bad.push(name);
        }
        assert.deepEqual(bad, []);
    }));
    test('1280 x 720: no button at the start, the ring at the end of a page, footer links free, and a press goes to the top', () => withPage({ route: 'treasury' }, async (page) => {
        await settle(page);
        assert.equal(await page.locator('.to-top').isVisible(), false);
        await bottomOfPage(page);
        clear(await buttonState(page));
        await page.click('.to-top');
        await page.waitForFunction(() => window.scrollY === 0 && !document.querySelector('.to-top.is-shown'));
        assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H2');
    }));
    test('375 x 700: the phone menu opens with the active entry visible and 44 px buttons; the end of a page is free', () => withPage({ route: 'runtime', width: 375, height: 700, touch: true }, async (page) => {
        await bottomOfPage(page);
        clear(await buttonState(page));
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.click('.js-sidebar-open');
        await page.waitForFunction(() => document.querySelector('#sidebar').getBoundingClientRect().left === 0);
        await settle(page);
        const s = await menuState(page);
        assert.equal(s.inside, true);
        assert.equal(s.covered, false);
        assert.ok(s.labels.length >= 1);
        assert.ok(s.heights.every((h) => h === 44), s.heights.join());
    }));
    for (const [width, height] of [[320, 568], [768, 1024], [1280, 720]]) {
        test(`${width} wide with a status card and with the storage notice: the button is above them, nothing sideways`, () => withPage({ route: 'treasury', width, height, notice: true }, async (page) => {
            await bottomOfPage(page);
            clear(await buttonState(page));
            await page.evaluate(() => {
                const card = document.createElement('div');
                card.className = 'tx-card-slot';
                card.innerHTML = '<div class="tx-card">Status card</div>';
                card.style.height = '90px';
                document.getElementById('storage-notice-banner').style.display = 'none';
                document.getElementById('tx-status-zone').appendChild(card);
            });
            await page.waitForFunction(() => document.querySelector('.to-top').style.bottom !== '' && document.querySelector('.to-top').getBoundingClientRect().bottom <= document.getElementById('tx-status-zone').getBoundingClientRect().top);
            await bottomOfPage(page);
            clear(await buttonState(page));
        }));
    }
    test('200% text at 1280 x 720: the menu and the button still hold', () => withPage({ route: 'runtime' }, async (page) => {
        await settle(page);
        await page.addStyleTag({ content: 'html { font-size: 200%; }' });
        // The text grows under a menu already drawn: it follows, without a new route. Waits for that state, after the
        // fonts the larger text asks for have arrived. The entries have a CSS transition, so the text grows over
        // several frames: the state counts only once nothing is still moving.
        await page.evaluate(() => document.fonts.ready);
        await page.waitForFunction(() => {
            const nav = document.querySelector('.sidebar-nav'), box = nav.getBoundingClientRect();
            const a = nav.querySelector('.nav-item.active').getBoundingClientRect();
            const covered = [...document.querySelectorAll('.nav-more.is-on')].some((b) => { const r = b.getBoundingClientRect(); return a.top < r.bottom - 0.5 && a.bottom > r.top + 0.5; });
            return document.fonts.status === 'loaded' && nav.getAnimations({ subtree: true }).length === 0 && parseFloat(getComputedStyle(document.documentElement).fontSize) === 32
                && a.top >= box.top - 0.5 && a.bottom <= box.bottom + 0.5 && !covered;
        });
        await settle(page);
        const s = await menuState(page);
        assert.equal(s.inside, true);
        assert.equal(s.covered, false);
        assert.ok(s.sideways <= 0, String(s.sideways));
        await bottomOfPage(page);
        clear(await buttonState(page));
    }));
});
