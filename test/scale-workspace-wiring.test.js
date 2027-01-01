import { mountRuntimeTools } from '../lib/runtime-tools.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { bodyOf } from './helpers/source.js';
import { pageHeadHtml } from '../lib/ui-parts.js';
import { mountScaleCallWorkspace } from '../lib/scale-call-view.js';
import { loadFixture, registryFromMetadata } from './helpers/extrinsic-builders.js';
import { mountPlayground } from '../lib/playground-view.js';
import { mountDirectRpc } from '../lib/rpc-direct-view.js';
import { mountRuntimeApis } from '../lib/runtime-apis-view.js';
import { mountExtrinsicWorkspace } from '../lib/extrinsic-workspace.js';
const script = readFileSync(new URL('../script.js', import.meta.url), 'utf8');
const fixture = loadFixture('metadata-mainnet-394.json');
test('Runtime & RPC mounts the real composer with live identity and cleans up on route leave', async () => {
    const win = new Window(); win.document.body.innerHTML = '<div id="runtime-page-content"></div>';
    const registry = registryFromMetadata(fixture.metadata), cleanup = []; let context; const watches = new Set();
    const api = { registry, runtimeMetadata: registry.metadata, genesisHash: { toHex: () => fixture.genesisHash },
        runtimeVersion: { specVersion: 394, transactionVersion: 3 } };
    const sandbox = vm.createContext({
        document: win.document, globalApi: api, mountExtrinsicWorkspace, openResults: {}, mountRuntimeApis, mountDirectRpc, mountPlayground, mountRuntimeTools, waitGlobalApi:async()=>api,
        walletSession: { revision: () => 1, source: () => null, onActiveAccountChange: () => () => {} },
        getStoredWallet: () => null, multisigStore: { list: () => [] }, capabilitySession: { error: () => null, subscribe: fn => { watches.add(fn); return () => watches.delete(fn); } },
        pageScope: { add: fn => cleanup.push(fn) }, chainStateMeta: { pallets: [] },
        stakingEscapeHtml: x => String(x), pageHeadHtml, fetch: async () => ({ ok: true, json: async () => ({}) }),
        mountScaleCallWorkspace: (root, options) => {
            context = options.getContext();
            return mountScaleCallWorkspace(root, options);
        }
    });
    vm.runInContext('async ' + bodyOf(script, 'renderRuntimePage'), sandbox);
    try {
        await sandbox.renderRuntimePage();
        assert.ok(win.document.querySelector('[data-scale-pallet]'), 'the actual page must mount the editor');
        assert.ok(win.document.querySelector('[data-review-call]'), 'submission workspace is mounted');
        assert.equal(win.document.querySelector('[data-execution]').hidden, true, 'no action before encoding');
        assert.equal(context.registry, registry);
        assert.equal(context.genesisHash, fixture.genesisHash);
        assert.equal(Number(context.specVersion), 394);
        assert.ok(win.document.querySelector('[data-play-panel]'));
        assert.ok(win.document.querySelector('[data-direct-panel]'));
        assert.ok(win.document.querySelector('[data-api-load]'));
        const tools=win.document.querySelector('[data-tools-panel]');
        assert.ok(tools,'custom runtime inspector is mounted');
        tools.open=true;tools.ontoggle();
        const choose=tools.querySelector('[data-tools-pallet]');
        choose.value='TxPause';choose.onchange();
        tools.querySelector('[data-tools-compose]').click();
        assert.equal(win.document.querySelector('[data-scale-pallet]').value,'TxPause');
        assert.equal(win.document.activeElement,win.document.querySelector('[data-scale-method]'));
        assert.equal(watches.size, 4, 'API browser, custom inspector, playground and composer subscribe to capability events');
        api.runtimeVersion.specVersion = 395; for (const notify of watches) notify();
        assert.equal(win.document.querySelector('[data-scale-pallet]').disabled, true, 'runtime events invalidate the editor immediately');
        for (const fn of cleanup) fn();
        assert.equal(watches.size, 0);
        assert.equal(win.document.querySelector('[data-tools-panel]'),null);
        assert.equal(win.document.querySelector('[data-play-panel]'),null);
        assert.equal(win.document.querySelector('[data-direct-panel]'),null);
        assert.equal(win.document.querySelector('[data-api-load]'),null);
        assert.equal(win.document.querySelector('[data-scale-pallet]'), null);
        assert.equal(win.document.querySelector('[data-review-call]'), null);
    } finally { for (const fn of cleanup) fn(); await win.happyDOM.close(); }
});
