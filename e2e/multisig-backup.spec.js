import { test, expect } from '@playwright/test';
import { encodeAddress } from '@polkadot/util-crypto';
import { normalizeMultisig } from '../lib/multisig.js';
import { KNOWN_GENESIS } from '../lib/fixture-name.js';

test('mainnet wallet import preview fits narrow screens and saves only on confirmation',async({page,context})=>{
    await context.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:4179' ? route.continue() : route.abort());
    await context.routeWebSocket(/.*/, socket => socket.close());
    const wallet=normalizeMultisig({name:'Team',threshold:2,signers:[1,2].map(n=>encodeAddress(new Uint8Array(32).fill(n),88))});
    const genesisHash=Object.keys(KNOWN_GENESIS).find(k=>KNOWN_GENESIS[k]==='mainnet');
    const body={schemaVersion:1,kind:'multisig-wallets',genesisHash,wallets:[wallet]};
    await page.goto('/e2e/fixture.html?multisig');
    await page.getByText('Back up or restore wallets',{exact:true}).press('Enter');
    await page.getByLabel('Restore JSON').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(body))});
    await expect(page.locator('[data-ms-preview]')).toContainText(wallet.address);
    expect(await page.evaluate(()=>localStorage.getItem('pdex_multisigs_v1'))).toBeNull();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    await page.getByRole('button',{name:'Save wallets'}).press('Enter');
    await expect(page.locator('main')).toHaveText('Wallets saved');
    expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('pdex_multisigs_v1')))).toEqual([wallet]);
});
