import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ApiPromise } from '@polkadot/api';
import { Window } from 'happy-dom';
import { mockProvider } from './helpers/mock-provider.js';
import { createCapabilitySession, assertCallableTransaction, applyCapabilityNavigation } from '../lib/runtime-capabilities.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/metadata-mainnet-394.json', import.meta.url)));
const address = '0x' + '11'.repeat(32);
let real;
before(async () => {
    const { provider } = mockProvider({ metadataHex: fixture.metadata, specVersion: 394,
        extra: { chain_getBlockHash: () => fixture.genesisHash } });
    real = await ApiPromise.create({ provider, noInitWarn: true });
});
after(async () => { await real?.disconnect(); });
function api(overrides = {}) {
    return { genesisHash: real.genesisHash, runtimeVersion: real.runtimeVersion, runtimeMetadata: real.runtimeMetadata,
        registry: real.registry, tx: real.tx, query: real.query, isConnected: true, ...overrides };
}
function session(a = api()) { const gate = createCapabilitySession(); gate.adopt(a); return gate; }

test('signing is closed until verified mainnet metadata is available', () => {
    assert.match(createCapabilitySession().error(), /not ready/i);
    assert.match(session(api({ genesisHash: '0x' + '22'.repeat(32) })).error(), /not Polkadex mainnet/);
    assert.match(session(api({ runtimeMetadata: null })).error(), /metadata/i);
    assert.match(session(api({ isConnected: false })).error(), /offline/i);
    assert.match(session(api({ runtimeVersion: { specVersion: 373 } })).error(), /runtime/i);
    assert.equal(session().error(), null);
});
test('route gates require both metadata and the callable read API; history and off-chain pages stay available', () => {
    const gate = session();
    for (const route of ['council', 'democracy/referendum/1', 'treasury', 'validators', 'validate/setup', 'stake', 'wallet']) assert.equal(gate.routeError(route), null, route);
    assert.equal(gate.routeError('assets'), null);
    assert.equal(session(api({query:{...real.query,assets:null}})).routeError('assets?pool=1'),null);
    assert.match(session(api({query:{...real.query,assets:null,poolAssets:null}})).routeError('assets'), /not available/i);
    assert.match(gate.routeError('sudo'), /not available/i);
    assert.match(gate.routeError('staking/pools'), /not available/i);
    assert.match(session(api({ query: { ...real.query, council: {} } })).routeError('council'), /not available/i);
    // A decorated-looking function must not conjure a pallet absent from metadata.
    assert.match(session(api({ tx: { ...real.tx, sudo: { sudo() {} } } })).routeError('sudo'), /not available/i);
    for (const route of ['block/10', 'tx/10/1', 'account/' + address, 'help', 'developers', 'utilities']) assert.equal(gate.routeError(route), null);
    assert.equal(createCapabilitySession().routeError('council'), null, 'REST browsing need not wait on a browser WebSocket');
});
test('runtime upgrades invalidate capabilities immediately, even before API redecorates, until reload', () => {
    const gate = session();
    const valid = gate.signingCheck();
    gate.observeVersion({ specName: 'node', specVersion: 395, transactionVersion: 3 });
    assert.match(gate.error(), /runtime changed.*reload/i);
    assert.equal(valid(), false);
    assert.match(gate.routeError('council'), /reload/i);
    assert.equal(gate.routeError('block/100'), null, 'historical browsing remains available');
    gate.observeVersion(real.runtimeVersion);
    assert.match(gate.error(), /reload/i, 'a late callback must not restore old capabilities');
});
test('checks catch network, metadata and connection changes during async fee/signing waits', () => {
    for (const change of [a => { a.genesisHash = '0x' + '22'.repeat(32); }, a => { a.isConnected = false; },
        a => { a.runtimeVersion = { specName: 'node', specVersion: 395, transactionVersion: 3 }; }, a => { a.runtimeMetadata = {}; }]) {
        const a = api(); const gate = session(a); const valid = gate.signingCheck();
        assert.equal(valid(), true);
        change(a);
        assert.equal(valid(), false);
        assert.ok(gate.error());
    }
});
test('a disconnect invalidates an in-flight review even if the same runtime reconnects before signing finishes', () => {
    const listeners = {};
    const a = api({ on: (event, fn) => { listeners[event] = fn; } });
    const gate = session(a), valid = gate.signingCheck();
    a.isConnected = false;
    listeners.disconnected?.();
    a.isConnected = true;
    assert.equal(valid(), false);
    assert.equal(gate.signingCheck()(), true, 'a new review may start on the same verified runtime');
});
test('an offline wrong-chain connection never restores a mainnet route', () => {
    assert.match(session(api({ genesisHash: '0x' + '22'.repeat(32), isConnected: false })).routeError('council'), /not Polkadex mainnet/);
});
test('a runtime notification invalidates even when the API has already updated, and a late old version cannot revive it', () => {
    const a = api(); const gate = session(a); const valid = gate.signingCheck();
    a.runtimeVersion = { specName: 'node', specVersion: 395, transactionVersion: 3 };
    gate.observeVersion(a.runtimeVersion);
    a.runtimeVersion = real.runtimeVersion;
    gate.observeVersion(a.runtimeVersion);
    assert.equal(valid(), false);
    assert.match(gate.error(), /reload/i);
});
test('callable signed actions pass; missing metadata, missing methods and privileged origins fail', async () => {
    const tx = real.tx.balances.transferKeepAlive(address, 1);
    await assertCallableTransaction(api(), tx, address);
    await assert.rejects(() => assertCallableTransaction(api(), tx, null), /connect.*wallet/i);
    await assert.rejects(() => assertCallableTransaction(api({ tx: {} }), tx, address), /not available/i);
    await assert.rejects(() => assertCallableTransaction(api(), real.tx.system.setCode('0x'), address), /privileged|origin/i);
    await assert.rejects(() => assertCallableTransaction(api(), { method: { section: 'sudo', method: 'sudo' } }, address), /not available/i);
});
test('collective submission checks current membership, never infers authority from a connected account', async () => {
    const tx = real.tx.council.vote('0x' + '00'.repeat(32), 0, true);
    const withMembers = members => api({ query: { ...real.query, council: { ...real.query.council, members: async () => members } } });
    await assertCallableTransaction(withMembers([address]), tx, address);
    await assert.rejects(() => assertCallableTransaction(withMembers([]), tx, address), /member/i);
    await assert.rejects(() => assertCallableTransaction(withMembers(null), tx, address), /membership/i);
});
test('unsupported navigation is hidden without exposing a flag-disabled link; works for every layout', async () => {
    const window = new Window(); const doc = window.document;
    const style = doc.createElement('style');
    style.textContent = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
    doc.head.append(style);
    doc.body.innerHTML = '<a class="nav-item" data-target="council">Council</a><a class="nav-item" data-target="sudo">Sudo</a><a class="nav-item" data-target="validate" hidden>Validate</a><a class="nav-item" data-target="blocks">Blocks</a>';
    const gate = session();
    applyCapabilityNavigation(doc, gate);
    assert.equal(doc.querySelector('[data-target=sudo]').hidden, true);
    assert.equal(window.getComputedStyle(doc.querySelector('[data-target=sudo]')).display, 'none', 'author flex styles must not override the hidden attribute');
    assert.equal(doc.querySelector('[data-target=council]').hidden, false);
    assert.equal(doc.querySelector('[data-target=validate]').hidden, true);
    gate.observeVersion({ specName: 'node', specVersion: 395, transactionVersion: 3 });
    applyCapabilityNavigation(doc, gate);
    assert.equal(doc.querySelector('[data-target=council]').hidden, true);
    assert.equal(doc.querySelector('[data-target=blocks]').hidden, false);
    await window.happyDOM.close();
});

test('capability observers follow readiness, disconnects and versions, and unsubscribe on route leave', () => {
    const listeners = {};
    const a = api({ on: (name, fn) => { listeners[name] = fn; } });
    const gate = createCapabilitySession(), seen = [];
    const stop = gate.subscribe(() => seen.push(gate.error()));
    gate.adopt(a);
    assert.deepEqual(seen, [null], 'readiness is notified without polling');
    a.isConnected = false; listeners.disconnected();
    assert.match(seen.at(-1), /offline/i);
    a.isConnected = true; gate.observeVersion(a.runtimeVersion);
    assert.equal(seen.at(-1), null);
    gate.observeVersion({ specName: 'node', specVersion: 395, transactionVersion: 3 });
    assert.match(seen.at(-1), /reload/i);
    stop(); const count = seen.length;
    gate.observeVersion(a.runtimeVersion); assert.equal(seen.length, count);
});

test('deferred slash cancellation and ledger repair stay out of direct signing',async()=>{
    const {signedOriginPolicy}=await import('../lib/runtime-capabilities.js');
    for(const method of ['cancelDeferredSlash','restoreLedger','deprecateControllerBatch','manualSlash'])
        assert.equal(signedOriginPolicy({section:'staking',method}),'restricted',method);
    assert.equal(signedOriginPolicy({section:'staking',method:'kick'}),'signed');
});
