import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { bodyOf } from './helpers/source.js';
import { mountScaleCallWorkspace } from '../lib/scale-call-view.js';
import { loadFixture, registryFromMetadata } from './helpers/extrinsic-builders.js';
const script = readFileSync(new URL('../script.js', import.meta.url), 'utf8');
const fixture = loadFixture('metadata-mainnet-394.json');
test('Runtime & RPC mounts the real read-only editor with live identity and cleans up on route leave', async () => {
    const win = new Window(); win.document.body.innerHTML = '<div id="runtime-page-content"></div>';
    const registry = registryFromMetadata(fixture.metadata), cleanup = []; let context, notify, watches = 0;
    const api = { registry, runtimeMetadata: registry.metadata, genesisHash: { toHex: () => fixture.genesisHash },
        runtimeVersion: { specVersion: 394, transactionVersion: 3 } };
    const sandbox = vm.createContext({
        document: win.document, globalApi: api, capabilitySession: { error: () => null, subscribe: fn => { notify = fn; watches++; return () => { watches--; }; } },
        pageScope: { add: fn => cleanup.push(fn) }, chainStateMeta: { pallets: [] },
        stakingEscapeHtml: x => String(x), fetch: async () => ({ ok: true, json: async () => ({}) }),
        mountScaleCallWorkspace: (root, options) => {
            context = options.getContext();
            return mountScaleCallWorkspace(root, options);
        }
    });
    vm.runInContext('async ' + bodyOf(script, 'renderRuntimePage'), sandbox);
    try {
        await sandbox.renderRuntimePage();
        assert.ok(win.document.querySelector('[data-scale-pallet]'), 'the actual page must mount the editor');
        assert.equal(context.registry, registry);
        assert.equal(context.genesisHash, fixture.genesisHash);
        assert.equal(Number(context.specVersion), 394);
        assert.equal(watches, 1, 'page subscribes to capability events');
        api.runtimeVersion.specVersion = 395; notify();
        assert.equal(win.document.querySelector('[data-scale-pallet]').disabled, true, 'runtime events invalidate the editor immediately');
        for (const fn of cleanup) fn();
        assert.equal(watches, 0);
        assert.equal(win.document.querySelector('[data-scale-pallet]'), null);
    } finally { for (const fn of cleanup) fn(); await win.happyDOM.close(); }
});
