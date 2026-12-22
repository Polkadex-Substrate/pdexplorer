import {test,expect} from '@playwright/test';

test('Settings keeps metadata local until requested and recovers from invalid imports',async({page,context})=>{
    await context.route('**/*',r=>new URL(r.request().url()).origin==='http://127.0.0.1:4179'?r.continue():r.abort());
    await context.routeWebSocket(/.*/,socket=>socket.close());
    await page.goto('/e2e/fixture.html?settings');
    const panel=page.locator('[data-settings-panel]');
    await panel.locator('summary').first().press('Enter');
    const address=panel.getByLabel('Account menu address');
    await address.selectOption('full');
    await panel.getByText('Reset display',{exact:true}).press('Enter');
    await expect(address).toHaveValue('short');
    await panel.locator('[data-settings-meta] summary').press('Enter');
    await expect(panel.getByRole('link',{name:'Download metadata and network JSON'})).toBeVisible();
    await panel.getByRole('button',{name:'Update connected extension'}).press('Enter');
    await expect(panel.locator('[data-settings-wallet]')).toContainText('Connect an extension');
    await panel.locator('[data-settings-dev] summary').press('Enter');
    await panel.getByLabel('Read definition (JSON)').fill('{}');
    await panel.getByRole('button',{name:'Run read'}).press('Enter');
    await expect(panel.locator('[data-settings-result]')).toContainText('Invalid');
    expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});
