import { Metadata, TypeRegistry } from '@polkadot/types';
import { compactAddLength, hexToU8a, u8aConcat, u8aToHex } from '@polkadot/util';
import { blake2AsHex } from '@polkadot/util-crypto';
import { networkFromGenesis } from './fixture-name.js';
import { classifyExtrinsic } from './extrinsic-formats.js';
import { readCallDraft, shareCall } from './composer-draft.js';
import { SCALE_LIMITS } from './scale-params.js';

// Only parse imported schemas once their bytes have been independently
// identified by the committed captures or a connected archive node.
const captures = [
    [373, 2, '431c7699f656cc82de0fd911165dbd6784855ed8370b71e6cc9f3a91da998c0d'],
    [394, 3, '5b8017cde655c4fcc64cd63f76ff4e3915e0ae1491327ed34deed467f32b860a']
];
const mismatch = () => { throw new Error('Metadata or runtime mismatch. Check the network and versions.'); };
const invalid = () => { throw new Error('Check the selected type, metadata and complete SCALE bytes.'); };
const hash = /^0x[0-9a-f]{64}$/i;
function identity(genesis, version) {
    const genesisHash = String(genesis).toLowerCase();
    const specVersion = Number(version?.specVersion), transactionVersion = Number(version?.transactionVersion);
    if (networkFromGenesis(genesisHash) !== 'mainnet' ||
        ![specVersion, transactionVersion].every(n => Number.isSafeInteger(n) && n > 0)) mismatch();
    return { genesisHash, specVersion, transactionVersion };
}
export function liveRuntime(api) {
    if (!api?.registry?.metadata || api.isConnected === false) throw new Error('Connect to mainnet or import metadata.');
    return { ...identity(api.genesisHash, api.runtimeVersion), registry: api.registry };
}
function fromMetadata(id, hex, blockHash) {
    const registry = new TypeRegistry();
    const meta = new Metadata(registry, hex);
    if (meta.version < 14) throw new Error('Choose a block with portable metadata (v14 or newer).');
    if (meta.toHex() !== hex) mismatch();
    registry.setMetadata(meta);
    return { ...id, registry, blockHash, metadataHex:hex };
}
export async function archiveRuntime(api, block) {
    const genesis = api?.genesisHash;
    if (networkFromGenesis(String(genesis)) !== 'mainnet') mismatch();
    const blockHash = hash.test(block) ? block.toLowerCase()
        : /^\d{1,10}$/.test(block) ? String(await api.rpc.chain.getBlockHash(Number(block))) : '';
    if (!hash.test(blockHash) || /^0x0+$/.test(blockHash)) throw new Error('Enter a valid block number or hash.');
    const [version, metadata] = await Promise.all([
        api.rpc.state.getRuntimeVersion(blockHash), api.rpc.state.getMetadata(blockHash)
    ]);
    return fromMetadata(identity(genesis, version), metadata.toHex(), blockHash);
}
export async function importedRuntime(file, api) {
    const id = identity(file?.genesisHash, file);
    if (file.network !== undefined && file.network !== 'mainnet') mismatch();
    const hex = file?.metadata;
    if (typeof hex !== 'string' || hex.length > 4194304 || !/^0x[0-9a-f]+$/i.test(hex) || hex.length % 2) mismatch();
    const digest = u8aToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', hexToU8a(hex)))).slice(2);
    if (file.metadataSha256 && file.metadataSha256 !== digest) mismatch();
    if (!captures.some(([s,t,d]) => s === id.specVersion && t === id.transactionVersion && d === digest)) {
        if (!api || !hash.test(file.blockHash)) mismatch();
        const at = await archiveRuntime(api, file.blockHash);
        if (at.genesisHash !== id.genesisHash || at.specVersion !== id.specVersion || at.transactionVersion !== id.transactionVersion ||
            at.metadataHex !== hex.toLowerCase()) mismatch();
        return at;
    }
    return fromMetadata(id, hex.toLowerCase());
}
export function rawIdentity(ctx) {
    return { ...identity(ctx.genesisHash, ctx), metadataFingerprint: blake2AsHex(ctx.registry.metadata.toU8a()) };
}
function parseInput(text, kind, runtime) {
    if (typeof text !== 'string' || text.length > 2 * SCALE_LIMITS.encoded + 2048) invalid();
    let hex = text.trim();
    if (hex.startsWith('{')) {
        let data;
        try { data = JSON.parse(hex); } catch { throw new Error('Invalid JSON. Choose an exported record.'); }
        if (data.schemaVersion !== 1 || data.kind !== kind) throw new Error('Check the file version and selected data type.');
        if (data.runtime?.blockHash !== runtime.blockHash) mismatch();
        if (Object.entries(runtime).some(([key, value]) => data.runtime?.[key] !== value)) mismatch();
        hex = data.hex;
    }
    if (typeof hex !== 'string' || hex.length > 2 * SCALE_LIMITS.encoded + 2 ||
        hex.length % 2 || !/^0x[0-9a-f]+$/i.test(hex)) invalid();
    return hex.toLowerCase();
}
export function decodeRaw(ctx, kind, text) {
    const runtime = rawIdentity(ctx), registry = ctx.registry;
    if (ctx.blockHash) runtime.blockHash = ctx.blockHash;
    const hex = parseInput(text, kind, runtime);
    let callHex = hex, details = null, version = null;
    try {
        if (kind === 'signed' || kind === 'unsigned') {
            const format = classifyExtrinsic(hex);
            version = format.version;
            if (kind === 'signed' ? format.byte !== 0x84 : ![4, 5].includes(format.byte)) invalid();
            const tx = registry.createType('Extrinsic', hex);
            if (tx.toHex() !== hex || tx.isSigned !== (kind === 'signed')) invalid();
            callHex = tx.method.toHex();
            if (tx.isSigned) details = tx.inner.signature.toJSON();
        } else if (kind === 'payload' || kind === 'encoded-payload') {
            version = 4;
            const bytes = hexToU8a(hex);
            let encoded = bytes;
            if (kind === 'payload') {
                const call = registry.createType('Call', bytes).toU8a();
                encoded = u8aConcat(compactAddLength(call), bytes.subarray(call.length));
            }
            const payload = registry.createType('ExtrinsicPayload', encoded, { version });
            if ((kind === 'payload' ? u8aToHex(payload.toU8a({method:true})) : payload.toHex()) !== hex) invalid();
            callHex = payload.method.toHex();
            const { method, ...extra } = payload.inner.toJSON();
            details = extra;
        } else if (kind !== 'call') invalid();
    } catch { invalid(); }
    if (kind === 'payload' || kind === 'encoded-payload') {
        if (['genesisHash','specVersion','transactionVersion'].some(k => details[k] !== runtime[k])) mismatch();
    }
    const call = readCallDraft(registry, callHex);
    return { runtime, kind, hex, callHex, call, details, version, fragment: shareCall(ctx, callHex),
        extensions: details ? Array.from(registry.signedExtensions) : [] };
}
export function exportRaw({ runtime, kind, hex }, format) {
    if (format === 'hex') return hex;
    if (format !== 'json') invalid();
    return JSON.stringify({ schemaVersion: 1, kind, runtime, hex }, null, 2);
}
