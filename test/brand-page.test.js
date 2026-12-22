// lib/brand-page.js: the /brand page, moved out of script.js with no behaviour change. The real renderer runs in a
// happy-dom page with the document, window and escaper passed in, as script.js passes them.

import { test, describe, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { renderBrandPage } from '../lib/brand-page.js';
import { escapeHtml } from '../lib/html-escape.js';

const ROOT = ':root { --brand-primary: #E6007A; --brand-secondary: #00E676; --bg-dark: #0B0713; --error: #FF5252; --radius-md: 12px; --sidebar-width: 260px; }';

function page({ css = ROOT, clipboard = null } = {}) {
    const window = new Window({ url: 'http://localhost/brand' });
    const { document } = window;
    document.head.innerHTML = `<style>${css}</style>`;
    document.body.innerHTML = '<div id="brand-page-content"></div>';
    Object.defineProperty(window.navigator, 'clipboard', { value: clipboard, configurable: true });
    const render = () => renderBrandPage({ document, window, escapeHtml });
    return { window, document, render, root: document.getElementById('brand-page-content') };
}
const swatch = (root, name) => Array.from(root.querySelectorAll('.brand-swatch')).find(b => b.querySelector('.brand-swatch-name').textContent === name);
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

describe('/brand page', () => {
    afterEach(() => mock.timers.reset());

    test('without its container it does nothing', () => {
        const p = page();
        p.root.remove();
        const before = p.document.body.innerHTML;
        p.render();
        assert.equal(p.document.body.innerHTML, before);
    });

    test('swatches and the token table show the live :root values', () => {
        const p = page();
        p.render();
        assert.equal(p.root.querySelector('h1').textContent, 'Brand kit');
        assert.equal(swatch(p.root, 'Primary').dataset.copy, '#E6007A');
        assert.equal(swatch(p.root, 'Error').querySelector('.brand-swatch-hex').textContent, '#FF5252');
        const rows = Object.fromEntries(Array.from(p.root.querySelectorAll('.brand-token-table tbody tr')).map(r => Array.from(r.querySelectorAll('code')).map(c => c.textContent)));
        assert.equal(rows['--radius-md'], '12px');
        assert.equal(rows['--sidebar-width'], '260px');
    });

    test('a changed token is drawn on the next render, and a value is escaped', () => {
        const p = page();
        p.render();
        p.document.documentElement.style.setProperty('--brand-primary', '"><b id="x">');
        p.render();
        assert.equal(swatch(p.root, 'Primary').dataset.copy, '"><b id="x">');
        assert.equal(p.document.getElementById('x'), null);
    });

    test('a click copies the value, says "copied!", then the value comes back after 1.1 s', async () => {
        mock.timers.enable({ apis: ['setTimeout'] });
        const copied = [];
        const p = page({ clipboard: { writeText: async (v) => { copied.push(v); } } });
        p.render();
        const b = swatch(p.root, 'Primary'), label = b.querySelector('.brand-swatch-hex');
        b.click();
        await settle();
        assert.deepEqual(copied, ['#E6007A']);
        assert.equal(label.textContent, 'copied!');
        mock.timers.tick(1099);
        assert.equal(label.textContent, 'copied!');
        mock.timers.tick(1);
        assert.equal(label.textContent, '#E6007A');
    });

    test('a refused clipboard falls back to a hidden copy field, which is removed', async () => {
        mock.timers.enable({ apis: ['setTimeout'] });
        const p = page({ clipboard: { writeText: async () => { throw new Error('denied'); } } });
        const seen = [];
        p.document.execCommand = (cmd) => { seen.push([cmd, p.document.querySelector('textarea').value]); return true; };
        p.render();
        swatch(p.root, 'Background').click();
        await settle();
        assert.deepEqual(seen, [['copy', '#0B0713']]);
        assert.equal(p.document.querySelector('textarea'), null);
        assert.equal(swatch(p.root, 'Background').querySelector('.brand-swatch-hex').textContent, 'copied!');
    });

    test('a logo that fails to load is hidden in the header and replaced by its name on the cards', () => {
        const p = page();
        p.render();
        const imgs = Array.from(p.root.querySelectorAll('.js-brand-img'));
        assert.deepEqual(imgs.map(i => i.dataset.fallback), ['hide', 'plain', 'light', 'plain']);
        for (const i of imgs) i.dispatchEvent(new p.window.Event('error'));
        assert.equal(imgs[0].style.display, 'none');
        assert.deepEqual(Array.from(p.root.querySelectorAll('.brand-logo-card .brand-logo-fallback')).map(e => e.textContent), ['logo.png', 'logo.png', 'logo.png']);
        assert.equal(p.root.querySelectorAll('.brand-logo-card img').length, 0);
    });
});
