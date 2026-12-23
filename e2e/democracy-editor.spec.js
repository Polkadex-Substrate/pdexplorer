import {test,expect} from '@playwright/test';
test('split vote review accepts exact amounts from the keyboard and disappears on edit',async({page,context})=>{
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4179'?route.continue():route.abort());
    await context.routeWebSocket(/.*/, socket=>socket.close());
    await page.goto('/e2e/fixture.html?voting');
    await page.getByText('Delegate or split votes',{exact:true}).press('Enter');
    await page.getByRole('combobox',{name:'Action',exact:true}).selectOption('split');
    await page.getByLabel('Referendum number').fill('42');
    await page.getByLabel('Aye (PDEX)').fill('9007.199254740993');
    await page.getByLabel('Nay (PDEX)').fill('0.000000000002');
    await page.getByRole('button',{name:'Review',exact:true}).press('Enter');
    const confirm=page.getByRole('button',{name:'Sign and submit',exact:true});
    await expect(confirm).toBeFocused();
    await expect(page.locator('[data-summary]')).toContainText('9007.199254740995 PDEX');
    expect(await page.locator('.voting-editor').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    await page.getByLabel('Nay (PDEX)').fill('2');
    await expect(confirm).toHaveCount(0);
});
