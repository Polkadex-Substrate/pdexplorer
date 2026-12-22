import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { TypeRegistry, GenericExtrinsic } from '@polkadot/types';
import { u8aToHex } from '@polkadot/util';
import { installPolkadotFixes } from '../lib/tx-extensions.js';
import { loadFixture, remarkCall, registryFromMetadata, buildSignedV4 } from './helpers/extrinsic-builders.js';
import { decodeRaw, importedRuntime, archiveRuntime, liveRuntime, exportRaw } from '../lib/raw-decoder.js';
import { encodeScaleCall } from '../lib/scale-params.js';
import { restoreCall } from '../lib/composer-draft.js';
installPolkadotFixes({ TypeRegistry, GenericExtrinsic });
const f = loadFixture('metadata-mainnet-394.json'), old = loadFixture('metadata-mainnet-373.json');
let ctx, past, call, api;
before(async () => {
    const runtime = source => ({ registry:registryFromMetadata(source.metadata), specVersion:source.specVersion,
        transactionVersion:source.transactionVersion, genesisHash:source.genesisHash });
    ctx = runtime(f);
    past = runtime(old);
    call = u8aToHex(remarkCall(ctx.registry));
    api = { registry:ctx.registry, runtimeVersion:f, genesisHash:f.genesisHash, runtimeMetadata:{toHex:()=>f.metadata},
        rpc:{chain:{getBlockHash:async n => {assert.equal(n,old.blockNumber);return old.blockHash;}},
            state:{getMetadata:async hash => { assert.equal(hash,old.blockHash);return {toHex:()=>old.metadata}; },
                getRuntimeVersion:async hash => { assert.equal(hash,old.blockHash);return old; }}}};
});
test('real signed v4 historical sample preserves signer, extensions, args and exact original bytes', () => {
    const hex = old.extrinsics[0].hex;
    const o = decodeRaw(past,'signed',hex);
    assert.equal(o.call.method,'payout_stakers');
    assert.equal(o.details.nonce,308);
    assert.ok(o.details.signature.sr25519);
    assert.ok(o.details.signer.id);
    assert.ok(o.extensions.includes('CheckNonce'));
    assert.equal(o.version,4);
    assert.equal(exportRaw(o,'hex'),hex);
    assert.equal(decodeRaw(past,'signed',exportRaw(o,'json')).hex,hex);
    assert.throws(()=>decodeRaw(past,'unsigned',hex));
    assert.throws(()=>decodeRaw(ctx,'signed',exportRaw(o,'json')), /metadata|runtime/i);
});
test('bare v5 and v4 decode without fabricated signatures', () => {
    for(const hex of [f.extrinsics[0].hex,ctx.registry.createType('Extrinsic',ctx.registry.createType('Call',call),{version:4}).toHex()]) {
        const o=decodeRaw(ctx,'unsigned',hex);
        assert.equal(o.details,null);
        assert.ok(o.call.method);
        assert.throws(()=>decodeRaw(ctx,'signed',hex));
        assert.throws(()=>decodeRaw(ctx,'unsigned',hex+'00'));
    }
});
test('complete nested calls, precise amounts, editable composer and versioned JSON round trip', () => {
    const child = { pallet:'Balances',method:'transfer_keep_alive',args:{dest:{variant:'Id',value:'0x'+'44'.repeat(32)},value:'98765432101234567890'} };
    const draft = {pallet:'Utility',method:'batch',args:{calls:[child,child]}};
    const hex=encodeScaleCall(ctx.registry,draft).hex;
    const o=decodeRaw(ctx,'call',hex);
    assert.deepEqual(o.call,draft);
    assert.deepEqual(restoreCall(ctx,o.fragment),draft);
    const data=JSON.parse(exportRaw(o,'json'));
    assert.equal(data.schemaVersion,1);
    assert.equal(data.runtime.specVersion,394);
    assert.equal(data.runtime.genesisHash,f.genesisHash);
    assert.deepEqual(decodeRaw(ctx,'call',JSON.stringify(data)).call,draft);
    for(const field of ['specVersion','transactionVersion','genesisHash','metadataFingerprint']) {
        assert.throws(()=>decodeRaw(ctx,'call',JSON.stringify({...data,runtime:{...data.runtime,[field]:'wrong'}})));
    }
    for(const change of [{schemaVersion:2},{kind:'signed'},{hex:hex+'01'}]) {
        assert.throws(()=>decodeRaw(ctx,'call',JSON.stringify({...data,...change})));
    }
});
test('raw and length-prefixed V4 signing payloads distinguish method and signed extensions', () => {
    const build = version => ctx.registry.createType('ExtrinsicPayload',{method:call,nonce:11,genesisHash:f.genesisHash,
        specVersion:version,transactionVersion:3},{version:4});
    const p=build(394);
    for(const [kind,hex] of [['payload',u8aToHex(p.toU8a({method:true}))],['encoded-payload',p.toHex()]]) {
        const o=decodeRaw(ctx,kind,hex);
        assert.equal(o.callHex,call);
        assert.equal(o.details.nonce,11);
        assert.equal(o.details.genesisHash,f.genesisHash);
        assert.equal(o.hex,hex);
        for(const wrong of ['signed','unsigned','call']) assert.throws(()=>decodeRaw(ctx,wrong,hex));
    }
    assert.throws(()=>decodeRaw(ctx,'encoded-payload',build(373).toHex()),/runtime|metadata/i);
});
test('metadata import checks the actual bytes against network and runtime records', async () => {
    assert.equal((await importedRuntime(f)).specVersion,394);
    for(const change of [{specVersion:373},{transactionVersion:9},{genesisHash:'0x'+'00'.repeat(32)},
        {metadata:f.metadata.slice(0,-4)}, {metadataSha256:'0'.repeat(64)}, {metadata:old.metadata}])
        await assert.rejects(importedRuntime({...f,...change}));
});
test('archive fetch binds one block to its metadata and versions, never falls back to head',async()=>{
    const a=await archiveRuntime(api,String(old.blockNumber));
    assert.equal(a.specVersion,373); assert.equal(a.blockHash,old.blockHash);
    assert.equal(liveRuntime(api).specVersion,394);
    assert.equal(decodeRaw(a,'signed',old.extrinsics[0].hex).call.method,'payout_stakers');
    await assert.rejects(archiveRuntime(api,'-1'));
    await assert.rejects(archiveRuntime({...api,genesisHash:'0x'},old.blockHash));
    await assert.rejects(archiveRuntime({...api,rpc:{...api.rpc,state:{}}},old.blockHash));
});
test('malformed, truncated, excessive and ambiguous inputs fail closed',()=>{
    for(const bad of ['0x','hello','0x0','0xgg','{','0x'+'00'.repeat(67000),call.slice(0,-2),call+'00'])
        assert.throws(()=>decodeRaw(ctx,'call',bad));
    assert.throws(()=>decodeRaw(ctx,'guess',call));
});

test('spec 394 signed review shows precise fees and excludes signature material from composer',()=>{
    const tip = '9007199254740993';
    const hex = buildSignedV4(ctx.registry, {call:remarkCall(ctx.registry), values:{
        CheckMortality:new Uint8Array([0]), CheckNonce:123, ChargeAssetTxPayment:{tip,assetId:null},
        CheckMetadataHash:{mode:'Disabled'}
    }});
    const record=decodeRaw(ctx,'signed',hex);
    assert.equal(record.details.nonce,123);
    assert.equal(BigInt(record.details.tip),BigInt(tip));
    assert.equal(record.details.assetId,null);
    assert.ok(record.details.signature.sr25519);
    assert.equal(record.fragment.split('.').at(-1),call);
    assert.ok(!record.fragment.includes(record.details.signature.sr25519.slice(2)));
});
test('archive records retain their source block through a file round trip',async()=>{
    const at = await archiveRuntime(api, old.blockHash);
    const o = decodeRaw(at, 'signed', old.extrinsics[0].hex);
    const file = JSON.parse(exportRaw(o,'json'));
    assert.equal(file.runtime.blockHash,old.blockHash);
    assert.throws(()=>decodeRaw({...at,blockHash:f.blockHash},'signed',JSON.stringify(file)),/mismatch/i);
});
test('metadata imports cannot relabel a known capture with a different network',async()=>{
    await assert.rejects(importedRuntime({...f,network:'testnet'}));
});
