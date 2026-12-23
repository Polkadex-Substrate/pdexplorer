import {test,expect} from '@playwright/test';
test('calendar scheduler uses the keyboard and wraps long preimage links',async({page,context})=>{
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4179'?route.continue():route.abort());
    await context.routeWebSocket(/.*/,socket=>socket.close());
    await page.goto('/e2e/fixture.html?scheduler');
    await page.locator('[data-agenda] > summary').press('Enter');
    const panel=page.locator('[data-agenda]');
    await panel.locator('[data-agenda-rows] summary').press('Enter');
    await expect(panel.getByRole('link')).toHaveAttribute('href','/preimages?hash=0x'+'ab'.repeat(32));
    await expect(panel).toContainText('Root');
    expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    const field=page.getByLabel('Block number');
    await field.fill('4294967296');await field.press('Enter');
    await expect(panel.getByRole('status')).toContainText('valid block');
    await expect(panel.getByRole('link')).toHaveCount(0);
});
