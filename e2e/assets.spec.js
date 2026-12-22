import { test, expect } from '@playwright/test';
test('asset details and raw balances remain keyboard accessible at narrow widths', async ({page,context})=>{
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4179'?route.continue():route.abort());
    await context.routeWebSocket(/.*/, socket=>socket.close());
    await page.goto('/e2e/fixture.html?assets');
    const panel=page.locator('.asset-directory');
    await expect(panel).toContainText('LP token ABC');
    await page.getByText('Raw units',{exact:true}).press('Enter');
    await expect(panel.getByText('9007199254740993123456789',{exact:true})).toBeVisible();
    expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    await page.getByLabel('ID, name or symbol').fill('88');
    await page.getByLabel('ID, name or symbol').press('Enter');
    await expect(panel).toContainText('Asset not found.');
});
