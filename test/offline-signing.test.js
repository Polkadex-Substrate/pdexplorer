import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {u8aToHex,hexToU8a,u8aConcat} from '@polkadot/util';
import {decodeAddress} from '@polkadot/util-crypto';
import jsQR from 'jsqr';
import {submitReviewedCall} from '../lib/reviewed-call-submit.js';
import {reviewWorld,chainFixture,addr} from './helpers/call-review-world.js';
import {exportRequest,verifyResponse,qrFrames,qrImage,responseQr} from '../lib/offline-signing.js';
const metadataHash='0x'+'33'.repeat(32);
let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>{await chain.disconnect();});
async function run(w,fn,origin={kind:'direct'}){
    const registry=w.api.registry;
    let review,payload;
    const result=await submitReviewedCall({callHex:w.callHex,getContext:()=>({...w.context(),metadataHash}),origin,
        signer:{signPayload:async p=>{
            payload=p;
            const tx=registry.createType('ExtrinsicPayload',p,{version:p.version});
            const signature=tx.sign(w.pair).signature;
            const exported=exportRequest(registry,p);
            const reply=fn?fn({p,signature,exported,tx}):signature;
            return {id:1,signature:verifyResponse(registry,p,reply)};
        }},show:()=>{},confirm:async r=>{review=r;return true;}});
    await new Promise(resolve=>setTimeout(resolve,20));
    w.api.query.system.account=undefined;w.drop();
    return {result,review,payload};
}
test('active review exports a mortal metadata-bound request and verifies an imported signed extrinsic',async()=>{
    const w=reviewWorld(chain);
    let request;
    const {result,review}=await run(w,({p,signature,exported})=>{
        request=exported;
        const signed=w.api.registry.createType('Extrinsic',{method:p.method},{version:p.version});
        signed.addSignature(p.address,signature,p);
        return JSON.stringify({payload:p,signedTransaction:signed.toHex()});
    });
    assert.equal(request?.payload?.metadataHash,metadataHash);
    assert.deepEqual(request.payload,review.payload);assert.equal(request.validUntil,review.validUntil);
    assert.equal(request.payload.method,w.callHex);assert.equal(request.payload.genesisHash,String(w.api.genesisHash));
    assert.equal(result.error,null);assert.equal(w.submitted.length,1);
    const p=request.payload;
    for(const change of [{mode:0},{metadataHash:null},{genesisHash:'0x'+'ab'.repeat(32)},{era:'0x00'}])
        assert.throws(()=>exportRequest(w.api.registry,{...p,...change}));
});
test('a returned signature still needs the matching call, signer, runtime, nonce, account and unexpired session',async()=>{
    for(const change of ['wrong','payload','expired','nonce','account','disconnect','revision','runtime']){
        const w=reviewWorld(chain);
        const {result,payload}=await run(w,({p,signature})=>{
            if(change==='wrong')return '0x'+'cc'.repeat(64);
            if(change==='payload')return JSON.stringify({signature,payload:{...p,method:'0x0101'}});
            if(change==='expired')w.state.height=360;
            if(change==='nonce')w.state.nonce='6';
            if(change==='account')w.state.address=addr(3);
            if(change==='disconnect')w.drop();
            if(change==='revision')w.state.revision++;
            if(change==='runtime')w.api.rpc.state.getRuntimeVersion=async()=>({specVersion:395,transactionVersion:3});
            return signature;
        });
        assert.ok(payload);assert.ok(result.error,change);assert.equal(w.submitted.length,0,change);
    }
    const w=reviewWorld(chain);
    await run(w);
    assert.equal(w.submitted.length,1);
});
test('offline approval signs the reviewed multisig or proxy wrapper, never the unwrapped transfer',async()=>{
    for(const kind of ['multisig','proxy']){
        const w=reviewWorld(chain);
        w.state.proxies=[{delegate:w.pair.address,proxyType:'Any',delay:0}];
        const origin=kind==='multisig'?{kind,multisig:w.multisig,mode:'initiate'}:{kind,real:addr(6),type:'Any'};
        const {result,payload,review}=await run(w,null,origin);
        assert.equal(result.error,null);assert.equal(w.submitted.length,1);assert.equal(payload.method,review.outerHex);
        assert.notEqual(payload.method,w.callHex);
    }
});
test('Substrate binary multipart QR preserves the compact method and genesis; no blind hash fallback',async()=>{
    const w=reviewWorld(chain),r=w.api.registry;
    const {payload}=await run(w);
    const p={...payload,method:w.api.tx.system.remark('0x'+'da'.repeat(1350)).method.toHex()};
    const frames=qrFrames(r,p);
    assert.equal(frames.length,2);
    for(const [i,f] of frames.entries())assert.deepEqual([...f.slice(0,5)],[0,0,2,0,i]);
    const raw=u8aConcat(...frames.map(f=>f.slice(5)));
    const expected=u8aConcat(new Uint8Array([0x53,1,2]),decodeAddress(p.address),
        r.createType('ExtrinsicPayload',p,{version:p.version}).toU8a(),hexToU8a(p.genesisHash));
    assert.equal(u8aToHex(raw),u8aToHex(expected));
    assert.throws(()=>qrFrames(r,{...p,method:'0x'+'aa'.repeat(2501)}),/large|file/i);
    const code=qrImage(frames[0]),side=(code.getModuleCount()+8)*4;
    const data=new Uint8ClampedArray(side*side*4).fill(255);
    for(let y=0;y<side-32;y++)for(let x=0;x<side-32;x++){
        if(!code.isDark(y>>2,x>>2))continue;
        const pos=((y+16)*side+x+16)*4;data[pos]=data[pos+1]=data[pos+2]=0;
    }
    assert.equal(u8aToHex(new Uint8Array(jsQR(data,side,side).binaryData)),u8aToHex(frames[0]));
    assert.equal(responseQr({data:'ab'.repeat(64)}),'0x'+'ab'.repeat(64));
    assert.throws(()=>responseQr({data:'not a signature'}));
});
