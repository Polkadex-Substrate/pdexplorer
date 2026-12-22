import { test, expect } from '@playwright/test';
import { encodeAddress } from '@polkadot/util-crypto';

test('private contacts work with the keyboard on narrow screens and insert only the full address', async ({ page, context }) => {
    await context.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:4179' ? route.continue() : route.abort());
    await context.routeWebSocket(/.*/, socket => socket.close());
    const address = encodeAddress(new Uint8Array(32).fill(8),88);
    await page.goto('/e2e/fixture.html?contacts');
    await page.getByText('Private contacts',{exact:true}).press('Enter');
    await page.getByRole('button',{name:'Add contact'}).click();
    await page.getByLabel('Name',{exact:true}).fill('Local name');
    await page.getByLabel('Polkadex mainnet address',{exact:true}).fill(address);
    await page.getByLabel('Notes',{exact:true}).fill('Only in this browser');
    await page.getByRole('button',{name:'Save contact'}).press('Enter');
    await expect(page.getByText('Contact saved.')).toBeVisible();
    await page.getByRole('button',{name:'Choose a contact'}).press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).not.toContainText('Only in this browser');
    await expect(dialog).toContainText('Polkadex mainnet');
    await expect(dialog).toContainText(address);
    expect(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await page.getByRole('button',{name:'Choose a contact'}).press('Enter');
    await dialog.getByRole('button',{name:/Local name/}).press('Enter');
    await expect(page.locator('#send-to-input')).toHaveValue(address);
    await expect(page.locator('#send-to-input')).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
