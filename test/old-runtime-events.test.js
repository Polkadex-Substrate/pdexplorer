// Events of blocks made before metadata v14 (runtime specs up to 273). Those runtimes encoded a module error as one
// byte; the library's default is the later [u8; 4], so every block holding a failed extrinsic was undecodable. The
// bytes are real mainnet system.events values. Real ApiPromise and api.at, no network (helpers/mock-provider.js).

import { test as nodeTest, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ApiPromise } from '@polkadot/api';
import { TypeRegistry, Metadata, GenericExtrinsic } from '@polkadot/types';
import { mockProvider } from './helpers/mock-provider.js';
import { metadataV13Hex } from './helpers/metadata-v13.js';
import { installPolkadotFixes } from '../lib/tx-extensions.js';
import { decodeDispatchError } from '../lib/tx-status.js';

const lib = await import('../lib/old-runtime-types.js').catch(() => ({}));
const tool = await import('../tools/check-block-events.mjs').catch(() => ({}));
installPolkadotFixes({ TypeRegistry, GenericExtrinsic });

const fixture = (n) => JSON.parse(readFileSync(new URL(`./fixtures/metadata-mainnet-${n}.json`, import.meta.url), 'utf8'));
const V13 = metadataV13Hex();
const M394 = fixture(394), M373 = fixture(373);

// block: [raw system.events, module index, error index]
const FAILED = {
    472223: ['0x0c00000000000000b0116209000000000200000001000000100639372c980300000000000000000000000000010000000001030601b048c10900000000000000', 6, 1],
    983711: ['0x0c00000000000000b01162090000000002000000010000001006e2c3d7a703000000000000000000000000000100000000010306017050f90900000000000000', 6, 1],
    984718: ['0x0c00000000000000b0116209000000000200000001000000100683bed8a7030000000000000000000000000001000000000103060468cad10a00000000000000', 6, 4],
    995756: ['0x0c00000000000000b01162090000000002000000010000001006125172c50200000000000000000000000000010000000001030d0f48a8162100000000000000', 13, 15]
};
const QUIET = '0x0400000000000000b011620900000000020000';   // 472224: the timestamp inherent only

const apis = [];
// Each test closes the apis it opened, without relying on a file-level after(): an open api keeps the process alive,
// and with only that hook this file never ended in CI (Node 22.11), while it did on 22.24.
const test = (name, fn) => nodeTest(name, async (t) => {
    try { await fn(t); } finally { while (apis.length) await apis.pop().disconnect(); }
});
const BLOCK = '0x' + 'ab'.repeat(32), PARENT = '0x' + 'cd'.repeat(32);

// An api at the head runtime (394) whose block BLOCK was made by `spec` with `metadata`, built as the server builds it.
async function apiFor({ spec = 271, metadata = V13, events = QUIET, bundle = lib.oldRuntimeTypes ? lib.oldRuntimeTypes() : undefined } = {}) {
    const version = (s) => ({ specName: 'node', implName: 'node', authoringVersion: 1, specVersion: s, implVersion: 0, apis: [], transactionVersion: 1, stateVersion: 0 });
    const zero = '0x' + '00'.repeat(32);
    const m = mockProvider({ metadataHex: M394.metadata, specVersion: 394, extra: {
        chain_getBlockHash: (p) => (p && p[0] ? BLOCK : '0x' + '11'.repeat(32)),
        chain_getHeader: () => ({ parentHash: PARENT, number: '0x7349f', stateRoot: zero, extrinsicsRoot: zero, digest: { logs: [] } }),
        state_getRuntimeVersion: (p) => version(p && p[0] ? spec : 394),
        state_getMetadata: (p) => (p && p[0] ? metadata : M394.metadata),
        state_getStorage: () => events, state_getStorageAt: () => events,
        state_queryStorageAt: ([keys]) => [{ block: BLOCK, changes: keys.map(k => [k, events]) }]
    } });
    const api = await ApiPromise.create({ provider: m.provider, noInitWarn: true, ...(bundle ? { typesBundle: bundle } : {}) });
    apis.push(api);
    return api;
}
const readEvents = async (opts) => (await (await apiFor(opts)).at(BLOCK)).query.system.events();
const names = (events) => events.map(e => `${e.event.section}.${e.event.method}`);

describe('real mainnet blocks of spec 271 with a failed extrinsic', () => {
    for (const [block, [raw, index, error]] of Object.entries(FAILED)) {
        test(`#${block} decodes`, async () => {
            const events = await readEvents({ events: raw });
            assert.deepEqual(names(events), ['system.ExtrinsicSuccess', 'treasury.Deposit', 'system.ExtrinsicFailed']);
            const [dispatchError, info] = events[2].event.data;
            assert.equal(dispatchError.isModule, true);
            assert.equal(dispatchError.asModule.index.toNumber(), index);
            assert.equal(dispatchError.asModule.error.toNumber(), error);
            assert.equal(info.class.toString(), 'Normal');
            assert.equal(events.toHex(), raw, 'the decoded value does not encode back to the bytes on chain');
        });
    }
    test('#472224 (no failure) still decodes', async () => {
        assert.deepEqual(names(await readEvents()), ['system.ExtrinsicSuccess']);
    });
    test('the failure is the type and nothing else: without the registration the same bytes are refused', async () => {
        await assert.rejects(readEvents({ events: FAILED[472223][0], bundle: null }), /Decoded input doesn't match input/);
    });
    test('a DispatchResult inside another event (council.Executed) reads the one-byte error too', async () => {
        const events = await readEvents({ events: '0x0400010000000c00' + '77'.repeat(32) + '01030601' + '00' });
        assert.deepEqual(names(events), ['council.Executed']);
        assert.equal(events[0].event.data[1].asErr.asModule.error.toNumber(), 1);
    });
    // TooManyConsumers was put in front of Token only after metadata v14, so on these runtimes 6 is Token.
    test('variant 6 is Token, not the later TooManyConsumers', async () => {
        const { registry } = await (await apiFor()).at(BLOCK);
        const e = registry.createType('DispatchError', '0x0602');
        assert.equal(e.isToken, true);
        assert.equal(e.toHex(), '0x0602');
    });
});

describe('which runtimes the registration covers', () => {
    const errorType = async (spec, metadata = V13) => (await (await apiFor({ spec, metadata })).at(BLOCK)).registry.createType('DispatchError', new Uint8Array([3, 6, 1, 0, 0, 0])).toHex();
    test('specs 268 to 273 (known metadata v13) are covered', async () => {
        for (const spec of [268, 271, 273]) assert.equal(await errorType(spec), '0x030601', `spec ${spec}`);
    });
    test('274, the first with metadata v14, and later ones are not', async () => {
        for (const spec of [274, 275, 276, 373, 394]) assert.equal(await errorType(spec), '0x030601000000', `spec ${spec}`);
    });
});

describe('metadata v14 runtimes are untouched', () => {
    // system.ExtrinsicFailed { dispatch_error: Module { index: 6, error: [2, 0, 0, 0] }, dispatch_info }, weight as two compacts.
    const failed = '0x0400010000000001' + '030602000000' + '04' + '08' + '00' + '00' + '00';
    for (const fx of [M373, M394]) {
        test(`spec ${fx.specVersion}: a failed extrinsic decodes the same with and without the registration`, async () => {
            const registration = lib.oldRuntimeTypes && lib.oldRuntimeTypes();
            assert.ok(registration, 'no registration for old runtimes');
            const opts = { spec: fx.specVersion, metadata: fx.metadata, events: failed };
            const plain = await readEvents({ ...opts, bundle: null }), withIt = await readEvents({ ...opts, bundle: registration });
            assert.deepEqual(withIt.toHuman(), plain.toHuman());
            assert.equal(withIt[0].event.data[0].asModule.error.toHex(), '0x02000000');
        });
        // The second safety: even if a v14 runtime were inside the spec bound, its events take their types from the metadata.
        test(`spec ${fx.specVersion}: the registered type is ignored for events even when forced on`, async () => {
            const forced = { spec: { node: { types: [{ minmax: [0, null], types: lib.OLD_RUNTIME_TYPES || {} }] } } };
            assert.ok(lib.OLD_RUNTIME_TYPES, 'no registered types');
            const events = await readEvents({ spec: fx.specVersion, metadata: fx.metadata, events: failed, bundle: forced });
            assert.equal(events[0].event.data[0].asModule.error.toHex(), '0x02000000');
            assert.equal(events.toHex(), failed);
        });
    }
    test('the signing payload at the head is byte for byte the same', async () => {
        assert.ok(lib.oldRuntimeTypes, 'no registration for old runtimes');
        const payload = async (bundle) => {
            const api = await apiFor({ bundle });
            const tx = api.tx.system.remark('0x01020304');
            const opts = { address: '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY', blockHash: BLOCK, genesisHash: PARENT, blockNumber: 100, era: api.createType('ExtrinsicEra', { current: 100, period: 64 }),
                nonce: 3, tip: 0, method: tx.method, version: 4, specVersion: 394, transactionVersion: 3, signedExtensions: api.registry.signedExtensions, runtimeVersion: api.runtimeVersion };
            const p = api.createType('SignerPayload', opts, { version: 4 });
            return { raw: p.toRaw().data, json: JSON.stringify(p.toPayload()), ext: JSON.stringify(api.registry.getSignedExtensionTypes()) };
        };
        assert.deepEqual(await payload(lib.oldRuntimeTypes()), await payload(null));
    });
});

describe('naming a failed extrinsic reads both shapes', () => {
    test('error as u8 (spec 271) and as [u8; 4] (394)', async () => {
        const old = await (await apiFor()).at(BLOCK);
        assert.equal(decodeDispatchError(old.registry.createType('DispatchError', '0x030601'), old.registry).key, 'balances.LiquidityRestrictions');
        const now = await apiFor();
        const pallet = now.registry.metadata.pallets.find(p => p.name.eq('Balances')).index.toNumber();
        const e = now.registry.createType('DispatchError', new Uint8Array([3, pallet, 2, 0, 0, 0]));
        assert.equal(decodeDispatchError(e, now.registry).key, 'balances.InsufficientBalance');
    });
});

describe('tools/check-block-events.mjs', () => {
    const check = async (opts) => { assert.equal(typeof tool.checkBlock, 'function', 'the check tool is missing'); return tool.checkBlock(await apiFor(opts), 472223); };
    test('prints the spec, the event count and the names', async () => {
        const r = await check({ events: FAILED[472223][0] });
        assert.equal(r.ok, true);
        assert.equal(r.line, '#472223 spec 271: 3 events: system.ExtrinsicSuccess, treasury.Deposit, system.ExtrinsicFailed');
    });
    test('prints the real error when the block does not decode', async () => {
        const r = await check({ events: FAILED[472223][0], bundle: null });
        assert.equal(r.ok, false);
        assert.match(r.line, /^#472223 spec 271: FAILED: .*Decoded input doesn't match input/);
    });
    test('a node that does not answer is an error, never silence', async () => {
        assert.equal(typeof tool.connect, 'function', 'the check tool is missing');
        await assert.rejects(tool.connect(['ws://127.0.0.1:1'], 300), /no connection to the node within 0\.3s/);
    });
    test('builds its api as the server does, and never opens the database', () => {
        const src = readFileSync(new URL('../tools/check-block-events.mjs', import.meta.url), 'utf8');
        assert.match(src, /rpc: canonicalRpc\(\), typesBundle: oldRuntimeTypes\(\)/);
        assert.match(src, /installPolkadotFixes\(\{ TypeRegistry, GenericExtrinsic \}\)/);
        assert.doesNotMatch(src, /node:sqlite|db\.js/);
    });
});
