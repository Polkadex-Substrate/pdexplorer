import { test, expect } from '@playwright/test';
import axe from 'axe-core';
import { parityReviewModels } from '../test/helpers/parity-review-models.js';

let reviews;
test.beforeAll(async () => { reviews = await parityReviewModels(); });
test.beforeEach(async ({ page, context }) => {
    // No external HTTP, WebSocket or service-worker traffic is permitted.
    await context.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:4179' ? route.continue() : route.abort('blockedbyclient'));
    await context.routeWebSocket(/.*/, socket => socket.close());
    await page.goto('/e2e/fixture.html');
    await page.waitForFunction(() => !!window.parity);
});
async function review(page, kind) {
    await page.evaluate(model => window.parity.setReview(model), reviews[kind]);
    await page.getByRole('button', { name: 'Review fixture transaction' }).click();
    await expect(page.getByRole('heading', { name: 'Review transaction', exact: true })).toBeFocused();
}
async function fits(page) {
    const clipped = await page.evaluate(() => [...document.querySelectorAll('button, input, select, textarea')]
        .filter(el => el.getClientRects().length)
        .filter(el => { const r = el.getBoundingClientRect(); return r.left < -1 || r.right > window.innerWidth + 1; })
        .map(el => el.getAttribute('aria-label') || el.textContent || el.tagName));
    expect(clipped).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}
for (const kind of ['direct', 'proxy', 'multisig']) {
    test(`${kind}: exact bytes, approval meaning, narrow layout and keyboard review`, async ({ page }) => {
        await review(page, kind);
        const form = page.getByRole('form', { name: 'Review transaction' });
        await expect(form).toContainText(reviews[kind].signer);
        await expect(form).toContainText(reviews[kind].executionAccount);
        await expect(page.getByLabel('Reviewed call bytes')).toHaveValue(reviews[kind].callHex);
        await expect(page.getByLabel('Submitted wrapper bytes')).toHaveValue(reviews[kind].outerHex);
        if (kind === 'multisig') await expect(form).toContainText('underlying multisig call will not execute');
        await fits(page);
        await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        await fits(page);
        await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
        await expect(page.getByRole('button', { name: 'Approve and open wallet' })).toBeDisabled();
        await page.keyboard.press('Tab'); await expect(page.getByLabel('Reviewed call bytes')).toBeFocused();
        await page.keyboard.press('Tab'); await expect(page.getByLabel('Submitted wrapper bytes')).toBeFocused();
        await page.keyboard.press('Tab'); await expect(page.getByRole('checkbox')).toBeFocused();
        await page.keyboard.press('Space'); await page.keyboard.press('Tab');
        await expect(page.getByRole('button', { name: 'Approve and open wallet' })).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(page.locator('#decision')).toHaveText('approved');
        await expect(page.getByRole('button', { name: 'Review fixture transaction' })).toBeFocused();
        await expect(form).toHaveCount(0);
    });
}
test('Escape, cancellation and invalidation remove actionable review controls', async ({ page }) => {
    for (const action of ['escape', 'cancel', 'invalidate']) {
        await review(page, 'multisig');
        if (action === 'escape') await page.keyboard.press('Escape');
        if (action === 'cancel') await page.getByRole('button', { name: 'Cancel', exact: true }).click();
        if (action === 'invalidate') await page.evaluate(() => window.parity.invalidateReview());
        await expect(page.locator('#decision')).toHaveText('declined');
        await expect(page.getByRole('button', { name: 'Approve and open wallet' })).toHaveCount(0);
    }
});
test('metadata editor validates input, encodes exact bytes and discards stale drafts', async ({ page }) => {
    await page.getByRole('combobox', { name: 'Pallet', exact: true }).selectOption('Balances');
    await page.getByRole('combobox', { name: 'Call', exact: true }).selectOption('transfer_keep_alive');
    await page.getByRole('button', { name: 'Encode call', exact: true }).click();
    await expect(page.locator('[aria-invalid="true"]').first()).toBeVisible();
    await expect(page.getByLabel('Encoded call (hex)', { exact: true })).toHaveValue('');
    await page.getByRole('combobox', { name: 'Pallet', exact: true }).selectOption('System');
    await page.getByRole('combobox', { name: 'Call', exact: true }).selectOption('remark');
    await page.locator('[data-scale-path="args.remark"]').fill('0x1234');
    await page.getByRole('button', { name: 'Encode call', exact: true }).click();
    const hex = await page.getByLabel('Encoded call (hex)', { exact: true }).inputValue();
    expect(await page.evaluate(value => window.parity.decode(value), hex)).toEqual({ section: 'system', method: 'remark', argument: '0x1234' });
    await page.getByRole('button', { name: 'Copy call data' }).click();
    expect(await page.evaluate(() => window.parity.copied)).toEqual([hex]);
    await fits(page);
    await page.evaluate(() => window.parity.changeRuntime());
    await expect(page.getByLabel('Encoded call (hex)', { exact: true })).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Copy call data' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Encode call', exact: true })).toBeDisabled();
    await expect(page.locator('[data-scale-status]')).toContainText('changed');
});
test('restore editable arguments, switch origin and fail closed offline', async ({ page }) => {
    await page.getByRole('combobox', { name: 'Pallet', exact: true }).selectOption('System');
    await page.getByRole('combobox', { name: 'Call', exact: true }).selectOption('remark');
    const field = page.locator('[data-scale-path="args.remark"]');
    await field.fill('0x1234');
    const encode = page.getByRole('button', { name: 'Encode call', exact: true });
    await encode.click();
    await page.getByText('Draft and sharing', { exact: true }).press('Enter');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await field.fill('0xab');
    await expect(page.getByRole('button', { name: 'Review transaction', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Load draft' }).click();
    await expect(field).toHaveValue('0x1234');
    await encode.click();
    const origin = page.getByLabel('Send as');
    await origin.selectOption('proxy');
    await expect(page.getByLabel('Proxied account')).toBeVisible();
    await fits(page);
    const action = page.getByLabel('Proxy action');
    await action.selectOption('announce');
    await expect(page.getByLabel('Proxy type')).toBeVisible();
    await action.selectOption('reject');
    const delegate = page.getByLabel('Delegate', { exact: true });
    await delegate.focus();
    await expect(delegate).toBeFocused();
    await expect(page.getByLabel('Proxied account')).toBeHidden();
    await fits(page);
    await page.getByText('Signing options', { exact:true }).press('Enter');
    await page.getByLabel('Nonce', {exact:true}).fill('4294967295');
    await page.getByRole('combobox', {name:'Lifetime'}).selectOption('128');
    await page.getByLabel('Tip (PDEX)').fill('0.000000000001');
    await expect(page.getByRole('combobox',{name:'Pay fees in'})).toHaveValue('');
    await expect(page.locator('[data-next]')).toHaveText('Connect a signing account.');
    await fits(page);
    await origin.selectOption('unsigned');
    await expect(page.getByLabel('Tip (PDEX)')).toBeHidden();
    await page.getByRole('button', { name: 'Review unsigned call' }).press('Enter');
    await expect(page.locator('[data-call-result]')).toContainText('Connect to mainnet');
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await fits(page);
});
test('batch import, keyboard ordering and fresh bytes after a change', async ({ page }) => {
    await page.getByRole('combobox', {name:'Pallet',exact:true}).selectOption('Utility');
    await page.getByRole('combobox', {name:'Call',exact:true}).selectOption('batch_all');
    await expect(page.locator('[data-batch-mode]')).toContainText('Rolls back');
    await page.getByText('Import a call',{exact:true}).press('Enter');
    for (const hex of ['0x000004ab','0x000004cd']) {
        await page.getByLabel('Call hex or exported call JSON').fill(hex);
        await page.getByRole('button',{name:'Insert call',exact:true}).press('Enter');
    }
    const encode = page.getByRole('button',{name:'Encode call',exact:true});
    await encode.click();
    const output = page.getByLabel('Encoded call (hex)', {exact:true});
    await expect(output).toHaveValue(/000004ab000004cd$/);
    await page.getByRole('button',{name:'Move item 2 up'}).press('Enter');
    await expect(output).toHaveValue('');
    await expect(page.locator('[data-scale-path="args.calls[0].pallet"]')).toBeFocused();
    await encode.click();
    await expect(output).toHaveValue(/000004cd000004ab$/);
    await fits(page);
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await fits(page);
});
test('raw decoder accepts a file, keeps only call bytes in the editor link and clears stale output', async ({ page }) => {
    await page.getByText('Decode raw data', { exact: true }).press('Enter');
    await page.getByLabel('Data type', { exact: true }).selectOption('call');
    const input = page.getByLabel('Hex or exported JSON', { exact: true });
    const run = page.getByRole('button', { name: 'Decode data', exact: true });
    await input.fill('0x00');
    await run.press('Enter');
    await expect(page.locator('[data-raw-status]')).not.toBeEmpty();
    await page.getByText('Load a file', { exact: true }).press('Enter');
    await page.getByLabel('Transaction file').setInputFiles({
        name: 'remark.hex', mimeType: 'text/plain', buffer: Buffer.from('0x0000081234')
    });
    await expect(input).toHaveValue('0x0000081234');
    await run.press('Enter');
    await expect(page.getByRole('heading', { name: 'System.remark' })).toBeFocused();
    await expect(page.getByRole('link', { name: 'Edit call only' })).toHaveAttribute('href', /#call=v1.*0x0000081234$/);
    await page.getByText('Runtime and bytes', { exact: true }).press('Enter');
    await fits(page);
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await fits(page);
    await input.fill('0x0000');
    await expect(page.locator('[data-raw-output]')).toBeEmpty();
});
test('activity restores tab drafts without signing and forgets references', async ({ page }) => {
    await page.getByRole('combobox',{name:'Pallet',exact:true}).selectOption('System');
    await page.getByRole('combobox',{name:'Call',exact:true}).selectOption('remark');
    await page.locator('[data-scale-path="args.remark"]').fill('0x1234');
    await page.getByRole('button',{name:'Encode call',exact:true}).click();
    await page.getByText('Draft and sharing',{exact:true}).press('Enter');
    await page.getByRole('button',{name:'Save draft'}).click();
    await page.reload();
    await page.getByText('Transaction activity',{exact:true}).press('Enter');
    const list = page.locator('[data-activity-list]');
    await expect(list).toContainText('Polkadex mainnet');
    await list.getByRole('button',{name:'Load draft'}).press('Enter');
    await expect(page.locator('[data-scale-path="args.remark"]')).toHaveValue('0x1234');
    await expect(page.locator('[data-scale-output]')).toHaveValue('');
    await fits(page);
    await list.getByRole('button',{name:'Forget'}).press('Enter');
    await expect(list).toContainText('No activity');
});
test('shared review and editor expose accessible names and pass automated WCAG checks', async ({ page }) => {
    await review(page, 'multisig');
    await page.getByRole('combobox', { name: 'Pallet', exact: true }).selectOption('System');
    await page.getByRole('combobox', { name: 'Call', exact: true }).selectOption('remark');
    await page.addScriptTag({ content: axe.source });
    const result = await page.evaluate(() => window.axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }
    }));
    expect(result.violations).toEqual([]);
});

test('pure proxy import rejects invalid JSON by keyboard without contacting a wallet', async ({page})=>{
    await page.getByText('Pure proxies',{exact:true}).press('Enter');
    await page.getByText('Import public definition',{exact:true}).press('Enter');
    await page.getByLabel('Definition (JSON)',{exact:true}).fill('{');
    await page.getByRole('button',{name:'Import',exact:true}).press('Enter');
    await expect(page.locator('[data-pure-status]')).toContainText('Check the definition JSON');
    await expect(page.locator('[data-pure-saved]')).toBeHidden();
    await fits(page);
});

test('offline signer selection stays separate from the wallet and unsigned paths',async({page})=>{
    await page.getByRole('combobox',{name:'Pallet',exact:true}).selectOption('System');
    await page.getByRole('combobox',{name:'Call',exact:true}).selectOption('remark');
    await page.locator('[data-scale-path="args.remark"]').fill('0x12');
    await page.getByRole('button',{name:'Encode call',exact:true}).press('Enter');
    const device=page.getByRole('combobox',{name:'Sign with',exact:true});
    await device.selectOption('offline');
    const account=page.getByLabel('Offline signer address');
    await account.fill('invalid');await account.focus();
    await expect(account).toBeFocused();await fits(page);
    await device.selectOption('hardware');
    await expect(account).toBeHidden();
    await expect(page.locator('[data-device-note]')).toContainText('device account');
    await page.getByLabel('Send as').selectOption('unsigned');
    await expect(device).toBeHidden();
    await fits(page);
});

test('Spanish review keeps long call bytes exact and forgets approval on Back',async({page})=>{
    await page.goto('/e2e/fixture.html?settings');
    await page.locator('[data-settings-panel] > summary').press('Enter');
    await page.locator('[data-settings-language]').selectOption('es');
    await page.goto('/e2e/fixture.html');
    await page.waitForFunction(()=>!!window.parity);
    const bytes='0x'+'ab'.repeat(20000);
    await page.evaluate(model=>window.parity.setReview(model),{...reviews.direct,callHex:bytes});
    const open=page.getByRole('button',{name:'Review fixture transaction'});
    await open.press('Enter');
    const form=page.getByRole('form',{name:'Revisar transacción'});
    await expect(form.getByRole('heading',{name:'Revisar transacción'})).toBeFocused();
    await expect(form.getByLabel('Bytes de la llamada revisada')).toHaveValue(bytes);
    await form.getByRole('checkbox').first().press('Space');
    await expect(form.getByRole('button',{name:'Aprobar y abrir la billetera'})).toBeEnabled();
    await page.evaluate(()=>{document.documentElement.style.fontSize='200%';});
    await fits(page);
    await page.goto('/e2e/fixture.html?settings');
    await page.goBack();
    await expect(open).toBeVisible();
    await expect(page.locator('[data-review-confirm]')).toHaveCount(0);
    await page.evaluate(model=>window.parity.setReview(model),reviews.direct);
    await open.press('Enter');
    await expect(form.getByRole('button',{name:'Aprobar y abrir la billetera'})).toBeDisabled();
    await page.evaluate(()=>window.parity.invalidateReview());
    await expect(open).toBeFocused();
});

test('Spanish editor focuses the first invalid field and links its error',async({page})=>{
    await page.goto('/e2e/fixture.html?settings');
    await page.locator('[data-settings-panel] > summary').press('Enter');
    await page.locator('[data-settings-language]').selectOption('es');
    await page.goto('/e2e/fixture.html');
    await page.getByRole('combobox',{name:'Pallet',exact:true}).selectOption('Balances');
    await page.getByRole('combobox',{name:'Llamada',exact:true}).selectOption('transfer_keep_alive');
    await page.getByRole('button',{name:'Codificar llamada',exact:true}).press('Enter');
    const invalid=page.locator('[aria-invalid="true"]:focus');
    await expect(invalid).toHaveCount(1);
    expect(await invalid.evaluate(el=>!!document.getElementById(el.getAttribute('aria-describedby'))?.textContent)).toBe(true);
    await fits(page);
});

test('Polkadex inspector reads a paused call and focuses its existing editor without submitting',async({page})=>{
    await page.goto('/e2e/fixture.html?runtime-tools');
    await page.locator('[data-tools-panel] > summary').press('Enter');
    await page.locator('[data-tools-pallet]').selectOption('HyperFungibleToken');
    await expect(page.locator('[data-tools-hint]')).toContainText('settlement');
    await page.locator('[data-tools-pallet]').selectOption('TxPause');
    await page.locator('[data-tools-call]').selectOption('pause');
    await page.getByRole('button',{name:'Check latest finalized block'}).press('Enter');
    await expect(page.locator('[data-tools-status]')).toContainText('Call paused');
    await page.getByRole('button',{name:'Open in composer'}).press('Enter');
    await expect(page.locator('[data-scale-method]')).toBeFocused();
    await expect(page.locator('[data-scale-method]')).toHaveValue('pause');
    await expect(page.locator('[data-scale-output]')).toHaveValue('');
    await fits(page);
});

test('batch errors focus the missing control and clear after correction', async ({ page }) => {
    await page.locator('[data-scale-pallet]').selectOption('Utility');
    await page.locator('[data-scale-method]').selectOption('batch_all');
    await page.locator('[data-scale-add]').press('Enter');
    await page.locator('[data-scale-path="args.calls[0].pallet"]').selectOption('System');
    await page.locator('[data-scale-encode]').press('Enter');
    const method = page.locator('[data-scale-path="args.calls[0].method"]');
    await expect(method).toBeFocused();
    await expect(method).toHaveAttribute('aria-invalid', 'true');
    await method.selectOption('remark');
    await expect(method).not.toHaveAttribute('aria-invalid', 'true');
    await page.getByText('Import a call', { exact: true }).press('Enter');
    const input = page.locator('[data-batch-input]');
    await input.fill('0x01');
    await page.locator('[data-batch-import]').press('Enter');
    await expect(input).toBeFocused();
    await expect(input).toHaveAccessibleDescription(/.+/);
    await input.fill('0x000004cd');
    await expect(page.locator('[data-batch-error]')).toBeEmpty();
    await expect(input).not.toHaveAttribute('aria-invalid', 'true');
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await fits(page);
    if (page.viewportSize().width === 1280) {
        await page.setViewportSize({ width: 768, height: 1024 });
        // Firefox can keep pre-resize rectangles inside collapsed details.
        // Measure the controls at tablet width, then check the closed state too.
        const disclosures = [
            ['Decode raw data', '[data-raw-source]'],
            ['Load a file', '[data-raw-file]'],
            ['Draft and sharing', '[data-share-call]'],
            ['Pure proxies', '[data-pure-index]'],
            ['Import public definition', '[data-pure-json]']
        ];
        for (const [name, control] of disclosures) {
            await page.getByText(name, { exact: true }).press('Enter');
            await expect(page.locator(control)).toBeVisible();
        }
        await fits(page);
        for (const [name, control] of disclosures.reverse()) {
            await page.getByText(name, { exact: true }).press('Enter');
            await expect(page.locator(control)).toBeHidden();
        }
        await expect(input).toHaveValue('0x000004cd');
        await fits(page);
    }
});
