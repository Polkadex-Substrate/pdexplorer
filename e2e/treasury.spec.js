import {test,expect} from '@playwright/test';
test('Council controls keep local IDs separate and show required authority',async({page,context})=>{
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4179'?route.continue():route.abort());
    await context.routeWebSocket(/.*/,socket=>socket.close());
    await page.goto('/e2e/fixture.html?treasury');
    await page.locator('main summary').press('Enter');
    await page.getByLabel('Spend ID').fill('8');
    const choice=page.getByRole('combobox',{name:'Motion',exact:true});
    await choice.selectOption('removeApproval');
    await expect(page.getByLabel('Local proposal ID')).toHaveValue('');
    await choice.selectOption('spendLocal');
    await expect(page.getByLabel('Local proposal ID')).toBeHidden();
    await page.getByLabel('Amount (PDEX)').fill('123');
    await page.getByRole('button',{name:'Review motion'}).press('Enter');
    await expect(page.getByRole('status')).toHaveText('Connect a Council member.');
    expect(await page.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});
