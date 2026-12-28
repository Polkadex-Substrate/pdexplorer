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

test('treasury spend reviews keep the full payout address and return focus on cancel without submitting', async ({ page, context }) => {
    const blocked = [];
    await context.route('**/*', route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin === 'http://127.0.0.1:4179' && request.method() === 'GET' && !url.pathname.startsWith('/api/')) return route.continue();
        blocked.push(request.resourceType());
        return route.abort();
    });
    await context.routeWebSocket(/.*/, socket => { blocked.push('websocket'); socket.close(); });
    await page.goto('/e2e/fixture.html?treasury-spends');
    const main = page.getByRole('main');
    await expect(main.getByRole('button', { name: 'Pay out', exact: true })).toBeEnabled();
    const beneficiary = await page.evaluate(() => window.parity.spend.beneficiary);
    for (const size of ['100%', '200%']) {
        await page.evaluate(value => { document.documentElement.style.fontSize = value; }, size);
        for (const [action, confirm] of [['Pay out', 'Pay out'], ['Check status', 'Clear record']]) {
            const opener = main.getByRole('button', { name: action, exact: true });
            await opener.press('Enter');
            const review = page.getByRole('alertdialog');
            const cancel = review.getByRole('button', { name: 'Cancel', exact: true });
            const proceed = review.getByRole('button', { name: confirm, exact: true });
            await expect(cancel).toBeFocused();
            await expect(review).toContainText('1,500.000000000001 PDEX');
            await expect(review).toContainText(beneficiary);
            if (size === '200%' && page.viewportSize().width <= 375) {
                const addressLine = review.locator('p').filter({ hasText: beneficiary });
                const fragments = await addressLine.evaluate((line, address) => {
                    const text = line.firstChild;
                    const start = text.textContent.indexOf(address);
                    const range = document.createRange();
                    range.setStart(text, start);
                    range.setEnd(text, start + address.length);
                    return range.getClientRects().length;
                }, beneficiary);
                expect(fragments).toBeGreaterThan(1);
            }
            if (action === 'Pay out') {
                await expect(review).toContainText(/fee.*not refunded/i);
            } else {
                await expect(review).toContainText(/no payment/i);
                await expect(review).toContainText(/fee.*refunded/i);
            }
            expect(await review.evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
                el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth + 1)).toBe(true);
            await review.getByRole('heading').scrollIntoViewIfNeeded();
            await expect(review.getByRole('heading')).toBeInViewport();
            await page.keyboard.press('Shift+Tab');
            await expect(proceed).toBeFocused();
            await proceed.scrollIntoViewIfNeeded();
            await expect(proceed).toBeInViewport({ ratio: 0.99 });
            await page.keyboard.press('Tab');
            await expect(cancel).toBeFocused();
            await cancel.scrollIntoViewIfNeeded();
            await expect(cancel).toBeInViewport({ ratio: 0.99 });
            await cancel.press('Enter');
            await expect(review).toHaveCount(0);
            await expect(opener).toBeFocused();
            expect(await page.evaluate(() => window.parity.spend.submissions)).toBe(0);
        }
    }
    expect(blocked).toEqual([]);
});
