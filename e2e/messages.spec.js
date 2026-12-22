import {test,expect} from '@playwright/test';

test('review message bytes by keyboard and decline before wallet access',async({page,context})=>{
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4179'?route.continue():route.abort());
    await context.routeWebSocket(/.*/,socket=>socket.close());
    await page.goto('/e2e/fixture.html?message');
    const field=page.getByLabel('Message to sign');
    const preview=page.getByRole('button',{name:'Review message'});
    await field.fill('0x41 ');
    await preview.press('Enter');
    const sign=page.getByRole('button',{name:'Sign message',exact:true});
    await expect(sign).toBeFocused();
    await expect(page.locator('[data-message-review]')).toContainText('0x3078343120');
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await sign.press('Escape');
    await expect(preview).toBeFocused();
    await page.getByRole('combobox',{name:'Input format'}).selectOption('hex');
    await field.fill('0x1');
    await preview.press('Enter');
    await expect(page.getByRole('status')).toContainText('complete hex bytes');
    await field.fill('0x41');
    await preview.press('Enter');
    await sign.press('Enter');
    await expect(page.getByRole('status')).toContainText('Message signing unavailable');
});
