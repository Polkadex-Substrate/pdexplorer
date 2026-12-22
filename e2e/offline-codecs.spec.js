import {test,expect} from '@playwright/test';
test('Utilities converts XCM locally and clears stale bytes at phone widths',async({page,context})=>{
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4179'?route.continue():route.abort());
    await context.routeWebSocket(/.*/,socket=>socket.close());
    await page.goto('/e2e/fixture.html?offline-codecs');
    const panel=page.locator('[data-codec-panel]');
    await panel.locator('summary').press('Enter');
    const choice=panel.getByRole('combobox',{name:'Codec type'});
    await choice.selectOption('location');
    await panel.getByRole('button',{name:'Encode',exact:true}).press('Enter');
    const bytes=panel.getByLabel('SCALE bytes');
    await expect(bytes).toHaveValue('0x040100');
    await bytes.fill('0x0401');
    await panel.getByRole('button',{name:'Decode',exact:true}).press('Enter');
    await expect(panel.getByRole('status')).toContainText('bytes');
    await expect(panel.getByLabel('JSON value')).toHaveValue('');
    expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});
