import { test, expect } from '@playwright/test';
test('asset details and raw balances remain keyboard accessible at narrow widths', async ({page,context})=>{
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4179'?route.continue():route.abort());
    await context.routeWebSocket(/.*/, socket=>socket.close());
    await page.goto('/e2e/fixture.html?assets');
    const panel=page.locator('.asset-directory');
    await expect(panel).toContainText('LP token ABC');
    await page.getByText('Raw units',{exact:true}).press('Enter');
    await expect(panel.getByText('9007199254740993123456789',{exact:true})).toBeVisible();
    await page.getByText('Transfer and approvals',{exact:true}).press('Enter');
    await page.getByRole('combobox',{name:'Action',exact:true}).selectOption('approveTransfer');
    await page.getByLabel('Amount',{exact:true}).fill('9007199254.7409');
    await page.getByRole('button',{name:'Review',exact:true}).press('Enter');
    await expect(page.locator('[data-action-result]')).toHaveText('Connect a signing account.');
    await expect(page.getByRole('button',{name:'Check allowance'})).toBeVisible();
    expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    await page.getByLabel('ID, name or symbol').fill('88');
    await page.getByLabel('ID, name or symbol').press('Enter');
    await expect(panel).toContainText('Asset not found.');
});

test('ordinary creation opens by keyboard and does not sign without a wallet',async({page,context})=>{
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4179'?route.continue():route.abort());
    await context.routeWebSocket(/.*/,socket=>socket.close());
    await page.goto('/e2e/fixture.html?asset-admin');
    const panel=page.locator('[data-asset-admin]');
    await panel.locator('summary').press('Enter');
    await panel.getByLabel('Asset ID').fill('9007199254740993');
    await panel.getByLabel('Minimum balance (raw units)').fill('1');
    await panel.getByRole('button',{name:'Review'}).press('Enter');
    await expect(panel.getByRole('status')).toHaveText('Connect a signing account.');
    await expect(panel.locator('[name="target"]')).toBeHidden();
    expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});

test('asset cleanup resumes with counts and a bounded keyboard choice',async({page,context})=>{
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4179'?route.continue():route.abort());
    await context.routeWebSocket(/.*/,socket=>socket.close());
    await page.goto('/e2e/fixture.html?asset-controls');
    const panel=page.locator('[data-asset-lifecycle]');
    await panel.locator('summary').press('Enter');
    await expect(panel).toContainText('1500 accounts');
    await expect(panel).toContainText('2 approvals');
    await expect(panel).toContainText('1000 per transaction');
    await expect(panel.locator('option[value="finishDestroy"]')).toHaveCount(0);
    await panel.getByRole('combobox',{name:'Control',exact:true}).selectOption('destroyApprovals');
    await panel.getByRole('button',{name:'Refresh'}).press('Enter');
    await expect(panel.getByRole('combobox',{name:'Control',exact:true})).toHaveValue('destroyAccounts');
    expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});
