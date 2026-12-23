import {test,expect} from '@playwright/test';
test('direct RPC rejects a non-secure endpoint before connecting and resets on close',async({page,context})=>{
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4179'?route.continue():route.abort());
    await context.routeWebSocket(/.*/,socket=>socket.close());
    await page.goto('/e2e/fixture.html?direct-rpc');
    const panel=page.locator('[data-direct-panel]'),summary=panel.locator(':scope > summary');
    await summary.press('Enter');
    await panel.getByLabel('WebSocket endpoint').fill('http://node.example');
    await panel.getByRole('button',{name:'Connect',exact:true}).press('Enter');
    await expect(panel.getByRole('status')).toContainText('wss://');
    expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    await summary.press('Enter');
    await expect(panel.locator('[data-direct-status]')).toBeEmpty();
});

test('node details distinguish unknown finality from a competing tip at phone width',async({page,context})=>{
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4179'?route.continue():route.abort());
    await context.routeWebSocket(/.*/,socket=>socket.close());
    await page.goto('/e2e/fixture.html?node-diagnostics');
    const panel=page.locator('main details');
    await panel.locator('summary').press('Enter');
    await expect(panel).toContainText('Finalized · Unavailable');
    await expect(panel).toContainText('Competing');
    await expect(panel).toContainText('0 peers');
    expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    await panel.locator('summary').press('Enter');
    await expect(panel.locator('p')).toHaveCount(0);
});
