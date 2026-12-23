import { test, expect } from '@playwright/test';

test('identity reserve follows typed bytes and additional fields fit at narrow widths',async({page,context})=>{
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4179'?route.continue():route.abort());
    await context.routeWebSocket(/.*/, socket=>socket.close());
    await page.goto('/e2e/fixture.html?identity');
    const reserve=page.locator('#identity-modal-deposit');
    await expect(reserve).toContainText('PDEX');
    const before=await reserve.textContent();
    await page.getByLabel('Display name',{exact:true}).fill('Alice');
    await expect(reserve).not.toHaveText(before);
    await page.getByText('Image, PGP and additional fields',{exact:true}).press('Enter');
    await page.getByRole('button',{name:'Add field',exact:true}).press('Enter');
    await expect(page.getByLabel('Key',{exact:true})).toBeFocused();
    await page.getByLabel('Key',{exact:true}).fill('Public');
    await page.getByLabel('Value',{exact:true}).fill('Example');
    await expect(reserve).toContainText('PDEX');
    await page.getByText('Sub-accounts and usernames',{exact:true}).press('Enter');
    await page.getByLabel('Username',{exact:true}).fill('bad name');
    await page.getByRole('button',{name:'Check username'}).press('Enter');
    await expect(page.locator('[data-links-status]')).toContainText('Check the username');
    await expect(page.getByLabel('Display name',{exact:true})).toHaveValue('Alice');
    expect(await page.locator('#identity-modal .ui-modal-card').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});
