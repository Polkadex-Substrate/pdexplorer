import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { bodyOf, stripComments } from './helpers/source.js';

const load = async (p) => { try { return await import(p); } catch (e) { if (e && e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; } };
const signWait = await load('../lib/sign-wait.js');   // the waits before the wallet has the request

const script = readFileSync(new URL('../script.js', import.meta.url), 'utf8');
function world({ gateError = null, rejectCall = false } = {}) {
    const log = [], api = {}, wallet = 'test-account';
    let valid = true;
    const ctx = vm.createContext({
        console, globalApi: api, getStoredWallet: () => wallet, liveRuntimeError: () => null,
        capabilitySession: { error: () => gateError, signingCheck: () => () => valid },
        assertCallableTransaction: async () => { log.push('check origin'); if (rejectCall) throw new Error('Only a current member can use this action'); },
        allInjected: () => { log.push('wallet lookup'); return { test: {} }; },
        signingKeys: () => ['test'], walletSources: { enabledKeys: () => ['test'] },
        walletSession: { source: () => 'test', lastSource: () => 'test', signingCheck: () => () => true },
        ...signWait, findSigner: async () => ({ account: { address: wallet }, signer: {} }), isSameAddress: () => true,
        multisigStore: { find: () => null }, postAction: { observe: () => ({ stage: f => f, show: f => f }) },
        showTxStatus: () => {}, WALLET_CHANGED_STALE: 'Wallet or chain changed',
        trackSignedTx: () => ({ start() {}, buildFailed: e => log.push(e.message),
            send: async (tx, address, signer, options) => {
                assert.equal(options.stillValid(), true); valid = false;
                log.push(options.stillValid() ? 'broadcast after runtime change' : 'blocked after runtime change');
            } })
    });
    vm.runInContext('async ' + bodyOf(script, 'resolveWalletSigner') + '\nasync ' + bodyOf(script, 'submitSignedTx'), ctx);
    return { ctx, log };
}
test('the production signer refuses wrong-chain capabilities before touching a wallet', async () => {
    const { ctx, log } = world({ gateError: 'This node is not Polkadex mainnet' });
    await ctx.resolveWalletSigner(text => { log.push(text); });
    assert.deepEqual(log, ['This node is not Polkadex mainnet']);
});
test('the production submitter checks origin before handing a call to the signing lifecycle', async () => {
    const { ctx, log } = world({ rejectCall: true });
    await ctx.submitSignedTx({ buildTx: () => ({ method: {} }), label: 'test' });
    assert.ok(log.includes('check origin'));
    assert.ok(log.includes('Only a current member can use this action'));
    assert.equal(log.includes('broadcast after runtime change'), false);
});
test('the production signing lifecycle receives the runtime-aware currentness check', async () => {
    const { ctx, log } = world();
    await ctx.submitSignedTx({ buildTx: () => ({ method: {} }), label: 'test' });
    assert.ok(log.includes('blocked after runtime change'));
    assert.equal(log.includes('broadcast after runtime change'), false);
});
test('adoption, runtime notifications and direct routes use the same gate as navigation', () => {
    const adopt = stripComments(bodyOf(script, 'adoptChainApi'));
    const check = stripComments(bodyOf(script, 'runLiveRuntimeCheck'));
    const route = stripComments(bodyOf(script, 'routeTo'));
    assert.match(adopt, /capabilitySession\.adopt\(api\)/);
    assert.match(check, /capabilitySession\.observeVersion\(version\)/);
    assert.match(check, /applyCapabilityNavigation\(document, capabilitySession\)/);
    assert.match(route, /capabilitySession\.routeError\(target\)/);
    assert.match(route, /capability-unavailable/);
});
test('the unavailable feature pane has its own noindex metadata rather than the home-page fallback', () => {
    const start = script.indexOf('const ROUTE_SEO =');
    const source = script.slice(start, script.indexOf('\n};', start) + 3);
    const seo = vm.runInNewContext(source + '\nROUTE_SEO');
    const shown = seo['capability-unavailable'] || seo.home;
    assert.equal(shown.noindex, true);
    assert.match(shown.title, /Feature unavailable/);
});
