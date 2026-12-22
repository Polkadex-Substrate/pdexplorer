import {test,expect} from '@playwright/test';
test('runtime API keyboard navigation reports missing metadata and invalid blocks',async({page,context})=>{
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4179'?route.continue():route.abort());
    await context.routeWebSocket(/.*/,socket=>socket.close());
    await page.goto('/e2e/fixture.html?apis');
    await page.getByText('Runtime APIs',{exact:true}).press('Enter');
    await expect(page.getByRole('status')).toContainText('No runtime API metadata');
    const at=page.getByLabel('Block number or hash');
    await at.fill('-42');
    await page.getByRole('button',{name:'Load APIs'}).press('Enter');
    await expect(page.getByRole('status')).toContainText('Enter a block number or hash');
    await expect(page.getByRole('button',{name:'Run query'})).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
