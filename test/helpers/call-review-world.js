import { ApiPromise } from '@polkadot/api';
import { createSubmittable } from '@polkadot/api/submittable';
import { toPromiseMethod } from '@polkadot/api/promise';
import { TypeRegistry, GenericExtrinsic } from '@polkadot/types';
import { Keyring } from '@polkadot/keyring';
import { cryptoWaitReady, encodeAddress } from '@polkadot/util-crypto';
import { of } from 'rxjs';
import { mockProvider } from './mock-provider.js';
import { loadFixture } from './extrinsic-builders.js';
import { installPolkadotFixes } from '../../lib/tx-extensions.js';
import { normalizeMultisig } from '../../lib/multisig.js';

installPolkadotFixes({ TypeRegistry, GenericExtrinsic });
export const fixture = loadFixture('metadata-mainnet-394.json');
export const addr = n => encodeAddress(new Uint8Array(32).fill(n), 88);
export const event = (section, method, data = []) => ({ event: { section, method, data } });
export async function chainFixture() {
    await cryptoWaitReady();
    return ApiPromise.create({ provider: mockProvider({ metadataHex: fixture.metadata, specVersion: 394,
        extra: { chain_getBlockHash: () => fixture.genesisHash } }).provider, noInitWarn: true });
}
export function reviewWorld(chain) {
    // Local development key; all author RPC goes to the in-memory array below.
    const pair = new Keyring({ type: 'sr25519', ss58Format: 88 }).addFromUri('//Alice');
    const state = { nonce: '5', height: 256, fee: '123', pending: null, proxies: [], revision: 0, address: pair.address, assetId: null };
    const registry = chain.registry, submitted = [], listeners = new Map(), heads = new Set();
    let opened = 0;
    const header = () => registry.createType('Header', { number: state.height });
    const api = { registry, runtimeMetadata: chain.runtimeMetadata, runtimeVersion: chain.runtimeVersion, genesisHash: chain.genesisHash,
        isConnected: true, extrinsicType: 4, hasSubscriptions: true, consts: chain.consts,
        at: async () => ({runtimeVersion:api.runtimeVersion,query:api.query}),
        query: { safeMode:{enteredUntil:async()=>({isNone:true})}, txPause:{pausedCalls:async()=>({isNone:true})},
            multiBlockMigrations:{cursor:async()=>({isNone:true})},
            system: { account: async () => ({ nonce: state.nonce, data: { free: '999999999999999999999', reserved: '0', frozen: '0' } }) },
            proxy: { proxies: async () => [state.proxies, 0] }, council: { members: async () => [] },
            multisig: { multisigs: async () => ({ isNone: !state.pending, unwrap: () => state.pending }) } },
        derive: { tx: { signingInfo: () => of({ header: header(), mortalLength: 64, nonce: registry.createType('Index', state.nonce) }),
            events: () => of({ block: { extrinsics: [] }, events: [] }) } },
        call: {},
        // New heads are pushed by head(n) below; like a node, a new subscriber gets the current one first.
        rpc: { state: { getRuntimeVersion: async () => api.runtimeVersion }, system: { accountNextIndex: async () => registry.createType('Index', state.nonce) },
            chain: { getHeader: async () => header(), getBlockHash: async n => registry.createType('Header', { number: n }).hash,
                subscribeNewHeads: async fn => { opened++; heads.add(fn); fn(header()); return () => { heads.delete(fn); }; } },
            author: { submitAndWatchExtrinsic: ext => { submitted.push(ext.toHex()); return of(registry.createType('ExtrinsicStatus', 'Ready')); } } },
        on: (name, fn) => { const set = listeners.get(name) || new Set(); set.add(fn); listeners.set(name, set); },
        off: (name, fn) => listeners.get(name)?.delete(fn)
    };
    const make = createSubmittable('promise', api, toPromiseMethod, registry);
    const tx = call => { const value = make(typeof call === 'string' ? registry.createType('Call', call) : call); value.paymentInfo = async () => ({ partialFee: state.fee, weight: { refTime: '100000', proofSize: '256' } }); return value; };
    for (const [section, methods] of Object.entries(chain.tx)) tx[section] = Object.fromEntries(Object.entries(methods).map(([name, method]) => {
        const fn = (...args) => tx(method(...args).method); fn.meta = method.meta; return [name, fn];
    }));
    api.tx = tx;
    const context = () => ({ api, address: state.address, revision: state.revision, assetId: state.assetId });
    const multisig = normalizeMultisig({ signers: [pair.address, addr(2), addr(3)], threshold: 2 });
    const callHex = api.tx.balances.transferKeepAlive(addr(4), '9007199254740993').method.toHex();
    const drop = () => { api.isConnected = false; for (const fn of [...(listeners.get('disconnected') || [])]) fn(); };
    const head = n => { state.height = n; for (const fn of [...heads]) fn(header()); };
    return { api, pair, state, head, headWatchers: () => heads.size, headWatches: () => opened, context, multisig, callHex, submitted, drop, header, listenerCount: () => [...listeners.values()].reduce((n, set) => n + set.size, 0) };
}
