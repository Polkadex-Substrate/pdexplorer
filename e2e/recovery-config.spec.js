import { test, expect } from '@playwright/test';

test('keyboard recovery setup fits the viewport and focuses each new guardian',async({page,context})=>{
    await context.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:4179' ? route.continue() : route.abort());
    await context.routeWebSocket(/.*/, socket => socket.close());
    await page.goto('/e2e/fixture.html?recovery');
    await page.getByText('Account recovery',{exact:true}).press('Enter');
    await page.getByRole('button',{name:'Add guardian'}).press('Enter');
    await expect(page.getByLabel('Guardian 2')).toBeFocused();
    await expect(page.getByLabel('Approvals needed')).toBeVisible();
    await expect(page.getByLabel('Delay in blocks')).toBeVisible();
    await page.getByRole('button',{name:'Remove guardian'}).last().press('Enter');
    await expect(page.getByRole('button',{name:'Add guardian'})).toBeFocused();
    await page.getByText('Recovery attempts and access',{exact:true}).press('Enter');
    await page.getByLabel('Account to recover').fill('invalid');
    await page.getByRole('button',{name:'Check attempt'}).press('Enter');
    await expect(page.locator('[data-attempt-panel] [role=status]')).toContainText('Connect a signing account');
    await expect(page.locator('[data-attempt-action]')).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});
