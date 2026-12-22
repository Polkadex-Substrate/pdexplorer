import {test,expect} from '@playwright/test';
test('keyboard run in isolated JS, no globals, explicit stop and bounded layout',async({page,context})=>{
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4179'?route.continue():route.abort());
    await context.routeWebSocket(/.*/,socket=>socket.close());
    await page.goto('/e2e/fixture.html?playground');
    const panel=page.locator('[data-play-panel]');
    await panel.locator(':scope > summary').press('Enter');
    const code=panel.getByRole('textbox',{name:'JavaScript'}),run=panel.getByRole('button',{name:'Run',exact:true});
    await code.fill('console.log(typeof document, typeof localStorage, typeof fetch, 6*7)');
    await run.press('Enter');
    await expect(panel.locator('[data-play-output]')).toHaveText('undefined undefined undefined 42');
    await code.fill('console.log(await api.heads(2))');
    await run.press('Enter');
    await panel.getByRole('button',{name:'Stop',exact:true}).press('Enter');
    await expect(panel.getByRole('status')).toHaveText('Stopped.');
    expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});
