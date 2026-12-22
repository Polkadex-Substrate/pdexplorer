import {test,expect} from '@playwright/test';
test('bounty proposal validates precision by keyboard and stays inside a narrow screen',async({page,context})=>{
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4179'?route.continue():route.abort());
    await context.routeWebSocket(/.*/,socket=>socket.close());
    await page.goto('/e2e/fixture.html?bounties');
    await page.getByLabel('Value (PDEX)',{exact:true}).fill('1.0000000000001');
    await page.getByLabel('Public description').fill('Build a guide');
    await page.getByRole('button',{name:'Review',exact:true}).press('Enter');
    await expect(page.locator('[data-bounty-status]')).toContainText('12 decimals');
    await page.getByLabel('Value (PDEX)',{exact:true}).fill('10');
    await expect(page.locator('[data-bounty-status]')).toBeEmpty();
    await expect(page.getByRole('link',{name:'All bounties'})).toHaveAttribute('href','/bounties');
    expect(await page.locator('.preimage-page').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});
