import {test,expect} from '@playwright/test';
test('look up an account index by keyboard on a narrow screen',async({page,context})=>{
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4179'?route.continue():route.abort());
    await context.routeWebSocket(/.*/,socket=>socket.close());
    await page.goto('/e2e/fixture.html?indices');
    await page.locator('[data-indices] summary').press('Enter');
    const input=page.getByLabel('Account index',{exact:true});
    await input.fill('4294967296');
    await input.press('Enter');
    await expect(page.locator('[data-index-status]')).toContainText('4294967295');
    await page.locator('[data-owned-index="42"]').press('Enter');
    await expect(page.locator('[data-index-info]')).toContainText('1 PDEX reserved');
    await expect(page.locator('[data-index-target]')).toBeVisible();
    await page.locator('[data-index-action]').selectOption('freeze');
    await expect(page.locator('[data-index-target]')).toBeHidden();
    expect(await page.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});
