import {test,expect} from '@playwright/test';
test('staking maintenance keeps retirement separate and labels the history window',async({page,context})=>{
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4179'?route.continue():route.abort());
    await context.routeWebSocket(/.*/,socket=>socket.close());
    await page.goto('/e2e/fixture.html?staking-tools');
    const root=page.locator('main');
    await root.getByText('Staking maintenance',{exact:true}).press('Enter');
    await root.getByRole('combobox',{name:'Action',exact:true}).selectOption('purgeKeys');
    await expect(root.locator('[data-stake-target]')).toBeHidden();
    await root.getByRole('button',{name:'Review',exact:true}).press('Enter');
    await expect(root.locator('[data-stake-status]')).toHaveText('Connect a signing account.');
    await root.getByText('Slashes and offences',{exact:true}).press('Enter');
    await root.getByLabel('Through block').fill('101');
    await root.getByRole('button',{name:'Load history'}).press('Enter');
    await expect(root.locator('[data-stake-rows]')).toContainText('finalized');
    expect(await root.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});
