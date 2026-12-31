// The real index.html, styles.css and lib/scroll-aids.js in a real browser, for test/scroll-aids-browser.test.js.
// script.js is replaced by a small stand-in (no chain, no API): it marks the active menu entry and section as
// routeTo does, fills the page with rows, and opens and closes the phone menu.
import { readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, extname } from 'node:path';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ORIGIN = 'https://explorer.test';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff' };

const STAND_IN = `<script type="module">
import { createScrollAids } from '/lib/scroll-aids.js';
const aids = createScrollAids({ win: window });
const sidebar = document.getElementById('sidebar');
document.querySelector('.js-sidebar-open').addEventListener('click', () => sidebar.classList.add('open'));
window.go = (route, rows = 80) => {
    history.replaceState(null, '', '/' + route);
    document.querySelectorAll('.nav-item').forEach((n) => n.classList.toggle('active', n.getAttribute('data-target') === route));
    aids.reveal();
    sidebar.classList.remove('open');
    // The real section of the shell for this route, as routeTo shows it, with rows below to make a long page.
    const title = document.querySelector('.nav-item.active')?.textContent.trim() || route;
    document.getElementById('stand-in')?.remove();
    document.querySelectorAll('.page-section').forEach((s) => { s.classList.remove('active'); s.style.display = 'none'; });
    const page = document.querySelector('.page-section[data-page="' + route + '"]') || document.querySelector('.page-section[data-page="home"]');
    page.classList.add('active');
    page.style.display = '';
    const list = document.createElement('div');
    list.id = 'stand-in';
    list.innerHTML = '<h2>' + title + '</h2>' + Array.from({ length: rows }, (_, i) => '<div class="list-item">Row ' + (i + 1) + ' of ' + title + '</div>').join('');
    page.append(list);
    window.scrollTo(0, 0);
};
window.go(location.pathname.slice(1) || 'home');
window.ready = true;
</script>`;

export async function openPage(browser, { route = '', width = 1280, height = 720, touch = false, notice = false, reducedMotion = 'reduce' } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const html = readFileSync(join(ROOT, 'index.html'), 'utf8')
        .replace(/<script\b(?![^>]*ld\+json)[\s\S]*?<\/script>/g, '')
        .replace('</body>', STAND_IN + '</body>')
        .replace('<head>', '<head><base href="/">')
        .replace('id="storage-notice-banner" class="storage-notice" style="display: none;"', `id="storage-notice-banner" class="storage-notice" style="display: ${notice ? 'block' : 'none'};"`);
    await page.route('**/*', (r) => {
        const url = new URL(r.request().url());
        if (url.origin !== ORIGIN) return r.abort();
        const file = [join(ROOT, url.pathname), join(ROOT, 'public', url.pathname), join(ROOT, 'node_modules', url.pathname.replace(/^\/vendor\//, ''))]
            .find((f) => extname(f) && existsSync(f) && statSync(f).isFile());
        if (!file) return extname(url.pathname) ? r.fulfill({ status: 404 }) : r.fulfill({ contentType: 'text/html', body: html });
        return r.fulfill({ contentType: TYPES[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    });
    await page.goto(`${ORIGIN}/${route}`);
    await page.waitForFunction(() => window.ready === true);
    await page.evaluate(() => document.fonts.ready);
    return { page, context, errors };
}

// Two frames: the module updates in one.
export const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
