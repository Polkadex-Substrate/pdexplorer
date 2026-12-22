import {test,expect} from '@playwright/test';
test('keyboard review checks raw preimage bytes and cannot sign an edited payload',async({page,context})=>{
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4179'?route.continue():route.abort());
    await context.routeWebSocket(/.*/,socket=>socket.close());
    await page.goto('/e2e/fixture.html?preimages');
    await page.getByText('Note a preimage',{exact:true}).press('Enter');
    await page.getByLabel('Raw hex',{exact:true}).fill('0xffff');
    await page.getByRole('button',{name:'Review preimage'}).press('Enter');
    const review=page.locator('[data-review]');
    await expect(review).toContainText('2 bytes');
    await expect(review).toContainText('unknown call metadata');
    await expect(review.getByRole('button',{name:'Sign and submit'})).toBeFocused();
    expect(await page.locator('.preimage-page').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    await page.getByLabel('Raw hex',{exact:true}).fill('0x01');
    await expect(review).toBeEmpty();
});
