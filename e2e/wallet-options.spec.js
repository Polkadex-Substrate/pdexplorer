import { test, expect } from '@playwright/test';

test('a failed pairing offers other wallets by keyboard at normal and large text', async ({ page, context }) => {
    await context.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:4179'
        ? route.continue() : route.abort('blockedbyclient'));
    await context.routeWebSocket(/.*/, socket => socket.close());
    const viewport = page.viewportSize();
    for (const width of viewport.width === 1280 ? [1280, 768] : [viewport.width]) {
        await page.setViewportSize({ width, height: viewport.height });
        await page.goto('/e2e/fixture.html?wallet-options');
        const phone = page.locator('.wallet-option-row[data-action="phone"]');
        for (const size of ['100%', '200%']) {
            await page.evaluate(value => { document.documentElement.style.fontSize = value; }, size);
            await phone.press('Enter');
            const other = page.getByRole('button', { name: 'Other wallets' });
            const retry = page.getByRole('button', { name: 'Try again' });
            const message = page.locator('#wallet-pairing-message');
            await expect(other).toBeFocused();
            await expect(other).toHaveAccessibleDescription(/WalletConnect is unavailable/);
            await expect(message).not.toContainText(/429|private provider detail/);
            for (const element of [message, other, retry]) {
                await expect(element).toBeVisible();
                const rect = await element.boundingBox();
                expect(rect.x).toBeGreaterThanOrEqual(-1);
                expect(rect.x + rect.width).toBeLessThanOrEqual(width + 1);
                expect(await element.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
                if (element !== message) expect(rect.height).toBeGreaterThanOrEqual(44);
            }
            await other.press('Enter');
            await expect(phone).toBeFocused();
            await expect(page.getByRole('button', { name: width <= 640 ? /Open in your wallet app/ : /Connect with Talisman/ })).toBeVisible();
        }
    }
});
