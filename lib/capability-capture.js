// Operator-side capture; no signing API. All state is read at one finalized hash.
import { createHash } from 'node:crypto';
import { Metadata, TypeRegistry } from '@polkadot/types';
import { networkFromGenesis } from './fixture-name.js';
import { MIN_LIVE_SPEC } from './live-runtime.js';

export async function captureMainnetCapabilities({ call, endpoint, now = () => new Date().toISOString() }) {
    const genesisHash = await call('chain_getBlockHash', [0]);
    if (networkFromGenesis(genesisHash) !== 'mainnet') throw new Error('Endpoint is not Polkadex mainnet. Nothing written.');
    const blockHash = await call('chain_getFinalizedHead');
    if (!/^0x[\da-f]{64}$/i.test(blockHash || '')) throw new Error('No valid finalized block hash. Nothing written.');
    const header = await call('chain_getHeader', [blockHash]);
    const blockNumber = /^0x[\da-f]+$/i.test(header?.number || '') ? Number(header.number) : NaN;
    if (!Number.isSafeInteger(blockNumber) || blockNumber < 1) throw new Error('Invalid finalized block number. Nothing written.');
    const version = await call('state_getRuntimeVersion', [blockHash]);
    if (!version?.specName || !Number.isInteger(version.specVersion) || version.specVersion < MIN_LIVE_SPEC
        || !Number.isInteger(version.transactionVersion) || version.transactionVersion < 0) {
        throw new Error('Unknown or stale mainnet runtime version. Nothing written.');
    }
    const metadata = await call('state_getMetadata', [blockHash]);
    const registry = new TypeRegistry();
    let decoded;
    try {
        if (!/^0x(?:[\da-f]{2})+$/i.test(metadata || '')) throw new Error('invalid hex');
        decoded = new Metadata(registry, metadata);
        registry.setMetadata(decoded);
    } catch (e) { throw new Error(`Invalid runtime metadata: ${e.message}. Nothing written.`); }
    const pallets = decoded.asLatest.pallets.map(p => ({
        name: p.name.toString(),
        index: p.index.toNumber(),
        calls: p.calls.isSome ? registry.lookup.getSiType(p.calls.unwrap().type).def.asVariant.variants.map(v => v.name.toString()) : [],
        storage: p.storage.isSome ? p.storage.unwrap().items.map(i => i.name.toString()) : []
    }));
    return {
        schemaVersion: 1, network: 'mainnet', finalized: true, endpoint, fetchedAt: now(),
        genesisHash, blockHash, blockNumber,
        specName: version.specName, specVersion: version.specVersion, transactionVersion: version.transactionVersion,
        metadataVersion: decoded.version,
        metadataSha256: createHash('sha256').update(Buffer.from(metadata.slice(2), 'hex')).digest('hex'),
        metadata, pallets
    };
}
