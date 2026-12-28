import { test, expect } from '@playwright/test';
import { renderNodeGuide } from '../lib/validator-node-guide.js';
import { escapeHtml as esc } from '../lib/html-escape.js';
import { NODE_RELEASE } from '../lib/validator-node-release.js';

// Render the real guide under the bundled stylesheet. No wallet, RPC or download.
test('the verified package link and checksum guidance fit at normal and large text', async ({ page, context }) => {
    await context.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:4179'
        ? route.continue() : route.abort('blockedbyclient'));
    await context.routeWebSocket(/.*/, socket => socket.close());
    await page.goto('/e2e/fixture.html');
    await page.waitForFunction(() => !!window.parity);
    await page.locator('main').evaluate((main, html) => { main.innerHTML = html; }, renderNodeGuide({ esc }));
    const client = page.locator('section[aria-labelledby="node-step-client"]');
    const link = client.getByRole('link', { name: 'Release notes and packages', exact: true });
    const advice = client.locator('p').filter({ hasText: 'SHA256SUMS' });
    await expect(link).toHaveAttribute('href', NODE_RELEASE.releaseNotesUrl);
    await expect(advice).toContainText('.deb and .rpm');
    const viewport = page.viewportSize();
    for (const width of viewport.width === 1280 ? [1280, 768] : [viewport.width]) {
        await page.setViewportSize({ width, height: viewport.height });
        for (const size of ['100%', '200%']) {
            await page.evaluate(value => { document.documentElement.style.fontSize = value; }, size);
            await link.focus();
            await expect(link).toBeFocused();
            for (const el of [link, advice]) {
                await expect(el).toBeVisible();
                const rect = await el.boundingBox();
                expect(rect.x).toBeGreaterThanOrEqual(-1);
                expect(rect.x + rect.width).toBeLessThanOrEqual(width + 1);
                expect(await el.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
            }
            if (width <= 375) expect((await link.boundingBox()).height).toBeGreaterThanOrEqual(44);
        }
    }
});
