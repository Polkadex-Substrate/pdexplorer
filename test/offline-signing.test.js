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
    const code=await qrImage(frames[0]),side=(code.getModuleCount()+8)*4;
    const data=new Uint8ClampedArray(side*side*4).fill(255);
    for(let y=0;y<side-32;y++)for(let x=0;x<side-32;x++){
        if(!code.isDark(y>>2,x>>2))continue;
        const pos=((y+16)*side+x+16)*4;data[pos]=data[pos+1]=data[pos+2]=0;
    }
    assert.equal(u8aToHex(new Uint8Array(jsQR(data,side,side).binaryData)),u8aToHex(frames[0]));
    assert.equal(responseQr({data:'ab'.repeat(64)}),'0x'+'ab'.repeat(64));
    assert.throws(()=>responseQr({data:'not a signature'}));
});

import {Window} from 'happy-dom';
import {existsSync,readFileSync} from 'node:fs';
import {offlineSigner} from '../lib/offline-signing-view.js';
const EXPIRED='Time ran out. Nothing was sent. Start a new review to try again.';
async function panel(options){
    const w=reviewWorld(chain),{payload}=await run(w),win=new Window(),root=win.document.body,stop=new AbortController();
    const reply=offlineSigner(root,w.api.registry,stop.signal,options).signPayload(payload);
    const settled=reply.then(v=>({v}),e=>({e}));
    return {w,payload,win,root,stop,settled,el:k=>root.querySelector('[data-offline-'+k+']'),
        sign:()=>w.api.registry.createType('ExtrinsicPayload',payload,{version:payload.version}).sign(w.pair).signature,
        close:async()=>{stop.abort();await settled;await win.happyDOM.close();}};
}
const flush=async(n=60)=>{for(let i=0;i<n;i++)await new Promise(r=>setImmediate(r));};

test('the offline panel counts down to the deadline it is given, then says nothing was sent and takes no reply',async t=>{
    t.mock.timers.enable({apis:['setInterval','Date'],now:1000000});
    const p=await panel({deadline:1000000+95000});
    try{
        assert.equal(p.el('time')?.textContent,'Time left 1:35');
        assert.equal(p.el('time').getAttribute('role'),'timer');
        t.mock.timers.tick(1000);assert.equal(p.el('time').textContent,'Time left 1:34');
        t.mock.timers.tick(86000);assert.equal(p.el('time').textContent,'Time left 0:08');
        assert.equal(p.el('submit').disabled,false);
        p.el('reply').value=p.sign();
        t.mock.timers.tick(8000);
        assert.equal(p.el('time').textContent,'Time left 0:00');
        assert.equal(p.el('status').textContent,EXPIRED);
        for(const k of ['submit','download','file','reply'])assert.equal(p.el(k).disabled,true,k);
        p.el('submit').onclick();
        assert.ok(p.el('time'),'a late reply is not accepted');
        assert.equal(p.el('cancel').disabled,false);
        p.el('cancel').click();
        assert.match((await p.settled).e.message,/cancelled/i);
    }finally{await p.close();}
});
test('Submit refuses a reply after the deadline even when the timer has not ticked',async t=>{
    let now=1000000;
    t.mock.method(Date,'now',()=>now);
    t.mock.timers.enable({apis:['setInterval']});
    const p=await panel({deadline:now+60000});
    try{
        p.el('reply').value=p.sign();
        now+=60001;
        let done=false;p.settled.then(()=>{done=true;});
        p.el('submit').click();await flush(5);
        assert.equal(done,false,'the reply is not accepted');
        assert.equal(p.el('status').textContent,EXPIRED);
        assert.equal(p.el('time').textContent,'Time left 0:00');
        for(const k of ['submit','download','file','reply'])assert.equal(p.el(k).disabled,true,k);
    }finally{await p.close();}
});
test('the countdown stops on every way out of the offline panel',async t=>{
    const live=new Set(),set=globalThis.setInterval,clear=globalThis.clearInterval;
    t.after(()=>{globalThis.setInterval=set;globalThis.clearInterval=clear;});
    for(const exit of ['cancel','abort','submit','expiry']){
        const opts={deadline:Date.now()+(exit==='expiry'?-1:60000)};
        globalThis.setInterval=(f,ms)=>{const id=set(f,ms);live.add(id);return id;};
        globalThis.clearInterval=id=>{live.delete(id);clear(id);};
        const p=await panel(opts);
        try{
            assert.equal(live.size,exit==='expiry'?0:1,exit+': one countdown while there is time');
            if(exit==='cancel')p.el('cancel').click();
            if(exit==='abort')p.stop.abort();
            if(exit==='submit'){p.el('reply').value=p.sign();p.el('submit').click();assert.ok((await p.settled).v.signature);}
            if(exit!=='expiry')await p.settled;
            assert.equal(live.size,0,exit);
        }finally{await p.close();globalThis.setInterval=set;globalThis.clearInterval=clear;for(const id of live)clear(id);live.clear();}
    }
});
test('the review passes on the deadline that really ends it, and an expiry before broadcast can say nothing was sent',async t=>{
    t.mock.timers.enable({apis:['setTimeout','Date'],now:5000000});
    const w=reviewWorld(chain);let deadline,entered;
    const waiting=new Promise(r=>{entered=r;});
    try{
        const pending=submitReviewedCall({callHex:w.callHex,getContext:w.context,expiredText:EXPIRED,
            confirm:async(r,options)=>{deadline=options.deadline;return true;},
            signer:{signPayload:()=>{entered();return new Promise(()=>{});}}});
        await waiting;
        assert.equal(deadline,5000000+120000,'two minutes from the start of the review');
        t.mock.timers.tick(119999);await flush(5);
        assert.equal(w.submitted.length,0);
        let done=false;pending.then(()=>{done=true;});
        await flush(5);assert.equal(done,false);
        t.mock.timers.tick(1);
        assert.equal((await pending).error,EXPIRED);
        assert.equal(w.submitted.length,0);
    }finally{w.api.query.system.account=undefined;w.drop();}
});
test('a longer request timeout never shows more time than the signing cap allows',async t=>{
    t.mock.timers.enable({apis:['setTimeout','Date'],now:5000000});
    const w=reviewWorld(chain);let deadline;
    try{
        await submitReviewedCall({callHex:w.callHex,getContext:w.context,timeoutMs:600000,signer:{signPayload:async()=>{}},
            confirm:async(r,options)=>{deadline=options.deadline;return false;}});
        assert.equal(deadline,5000000+180000);
    }finally{w.api.query.system.account=undefined;w.drop();}
});
test('an expiry after broadcast started never claims nothing was sent',async t=>{
    const w=reviewWorld(chain),original=w.api.tx;let entered;
    const sending=new Promise(r=>{entered=r;});
    const tx=call=>{
        const value=original(call);
        value.send=async()=>{w.submitted.push(value.toHex());entered();return new Promise(()=>{});};
        return value;
    };
    Object.assign(tx,original);w.api.tx=tx;
    t.mock.timers.enable({apis:['setTimeout']});
    try{
        const pending=submitReviewedCall({getContext:w.context,callHex:w.callHex,confirm:async()=>true,expiredText:EXPIRED,
            signer:{signPayload:async p=>({signature:w.api.registry.createType('ExtrinsicPayload',p,{version:p.version}).sign(w.pair).signature})}});
        await sending;t.mock.timers.tick(120001);
        const {error}=await pending;
        assert.equal(w.submitted.length,1);assert.match(error,/timed out/i);assert.doesNotMatch(error,/nothing was sent/i);
    }finally{w.api.query.system.account=undefined;w.drop();}
});
test('the guide states the time limit and that a longer lifetime does not extend it',()=>{
    const text=readFileSync(new URL('../docs/offline-signing.md',import.meta.url),'utf8');
    assert.match(text,/two minutes/i);
    assert.match(text,/longer mortal lifetime does not extend/i);
    assert.doesNotMatch(text,/lifetime long enough to complete the exchange/);
});

// Follow only static imports: this is what every visitor downloads.
function eager(entry){
    const seen=new Set(),packages=new Set(),queue=[new URL(entry,import.meta.url)];
    while(queue.length){
        const url=queue.pop();
        if(seen.has(url.href)||!existsSync(url))continue;
        seen.add(url.href);
        for(const [,name] of readFileSync(url,'utf8').matchAll(/^(?:import|export)\s*(?:[^'"();]*?\sfrom\s*|[^'"();]*?\}\s*from\s*)?['"]([^'"]+)['"]/gm))
            if(name.startsWith('.'))queue.push(new URL(name,url));else packages.add(name);
    }
    return {seen,packages};
}
test('the QR encoder is not part of the code every visitor downloads',()=>{
    const {seen,packages}=eager('../script.js');
    assert.ok([...seen].some(f=>f.endsWith('/lib/offline-signing.js')),'the walk reaches the offline module');
    assert.ok(packages.has('@polkadot/util'));
    assert.equal(packages.has('qrcode-generator'),false);
    assert.equal(packages.has('jsqr'),false);
});
test('the QR is drawn only when opened; a failed load is short, can be retried and leaves the file route working',async()=>{
    let calls=0,broken=true;
    const p=await panel({deadline:Date.now()+60000,drawQr:async frame=>{
        calls++;if(broken)throw new Error('chunk 404 https://example.invalid/a.js');
        return qrImage(frame);
    }});
    try{
        const box=p.el('qr');
        // Opening fires the toggle event itself.
        const toggle=async open=>{box.open=open;await flush();};
        assert.equal(calls,0);
        await toggle(true);
        assert.equal(calls,1);
        assert.equal(p.el('position').textContent,'QR unavailable. Use the request file.');
        assert.equal(p.el('image').hidden,true);
        assert.equal(p.el('download').disabled,false);
        broken=false;
        await toggle(false);assert.equal(calls,1);
        await toggle(true);
        assert.equal(calls,2);
        assert.equal(p.el('image').hidden,false);
        assert.match(p.el('image').src,/^data:image\/gif/);
        assert.match(p.el('position').textContent,/^Frame 1 of 1$/);
        p.el('reply').value=p.sign();p.el('submit').click();
        assert.ok((await p.settled).v.signature);
    }finally{await p.close();}
});
test('a QR that loads after the panel closed changes nothing',async()=>{
    let release;
    const p=await panel({deadline:Date.now()+60000,drawQr:()=>new Promise(r=>{release=r;})});
    try{
        const image=p.el('image');
        p.el('qr').open=true;p.el('qr').ontoggle();
        assert.ok(release);
        p.el('cancel').click();await p.settled;
        release({createDataURL:()=>'data:image/gif;base64,late'});await flush();
        assert.doesNotMatch(image.getAttribute('src')||'',/late/);
    }finally{await p.close();}
});
