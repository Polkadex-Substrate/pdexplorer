import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { u8aToHex } from '@polkadot/util';
import { submitReviewedCall } from '../lib/reviewed-call-submit.js';
import { createWalletConnectSigner } from '../lib/walletconnect-signer.js';
import { chainFixture, reviewWorld, addr } from './helpers/call-review-world.js';
let chain;
before(async () => { chain = await chainFixture(); });
after(async () => { await chain?.disconnect(); });
const sign = (w, payload) => w.api.registry.createType('ExtrinsicPayload', payload, { version: payload.version }).sign(w.pair).signature;
function signed(w, payload, change = {}) {
    const p = { ...payload, ...change }, signature = sign(w, p);
    const ext = w.api.registry.createType('Extrinsic', { method: p.method }, { version: p.version });
    ext.addSignature(p.address, signature, p);
    return { id: 0, signature, signedTransaction: ext.toHex() };
}
async function run(w, options = {}) {
    const out = { reviews: [], errors: [], models: [], asked: 0 };
    const signer = { signPayload: async p => { out.asked++; return { id:0, signature:sign(w,p) }; } };
    try {
        out.result = await submitReviewedCall({ getContext:w.context, callHex:w.callHex, origin:{kind:'direct'}, signer,
            confirm:async review => { out.reviews.push(review); return true; }, show:m => out.models.push(m), ...options });
        await new Promise(resolve => setTimeout(resolve, 20));
        if (out.result?.error) out.errors.push(out.result.error);
        return out;
    } finally { w.api.query.system.account = undefined; w.drop(); }
}
test('the real Submittable path reviews the exact payload before asking the wallet and submits once', async () => {
    const w = reviewWorld(chain); const out = await run(w);
    assert.equal(out.reviews.length,1); assert.equal(out.asked,1); assert.equal(w.submitted.length,1,JSON.stringify(out.errors));
    const review = out.reviews[0];
    assert.equal(review.signer,w.pair.address); assert.equal(review.nonce,'5'); assert.ok(review.era !== '0x00');
    assert.equal(review.feeAsset,'PDEX'); assert.equal(review.payload.method,w.callHex);
    assert.equal(review.payload.genesisHash,w.api.genesisHash.toHex());
    assert.ok(review.metadataFingerprint); assert.equal(Object.isFrozen(review.payload),true);
});
test('declining the review never opens the wallet', async () => {
    const w=reviewWorld(chain), out=await run(w,{confirm:async()=>false});
    assert.equal(out.asked,0); assert.equal(w.submitted.length,0); assert.match(out.errors.join(''),/cancel|declin/i);
});
for (const change of ['account','revision','nonce','era','metadata','runtime','feeAsset','fee','disconnect']) test(change+' changes during approval invalidate the request before the wallet',async()=>{
    const w=reviewWorld(chain);
    const out=await run(w,{confirm:async()=>{
        if(change==='account')w.state.address=addr(7);
        if(change==='revision')w.state.revision++;
        if(change==='nonce')w.state.nonce='6';
        if(change==='era')w.state.height=321;
        if(change==='metadata')w.api.runtimeMetadata={toU8a:()=>new Uint8Array([1])};
        if(change==='runtime')w.api.runtimeVersion={...w.api.runtimeVersion,specVersion:395};
        if(change==='feeAsset')w.state.assetId='1';
        if(change==='fee')w.state.fee='124';
        if(change==='disconnect'){w.drop();w.api.isConnected=true;}
        return true;
    }});
    assert.equal(out.asked,0);assert.equal(w.submitted.length,0);assert.ok(out.errors.length,'an invalidated approval must report why');
});
for (const field of ['nonce','era','tip','assetId','address','method','mode']) test('a returned signed transaction cannot change reviewed '+field,async()=>{
    const w=reviewWorld(chain);
    const out=await run(w,{signer:{signPayload:async p=>signed(w,p,{[field]:{nonce:'0x06',era:'0x00',tip:'0x01',assetId:'0x0101000000000000000000000000000000',address:addr(8),method:w.api.tx.system.remark('0xab').method.toHex(),mode:1}[field]})}});
    assert.equal(w.submitted.length,0);assert.ok(out.errors.length,'different signed fields must fail the review guard');
});
test('unchanged returned signed transactions retain their exact bytes and signer updates',async()=>{
    const w=reviewWorld(chain);let returned, updates=0;
    const out=await run(w,{signer:{signPayload:async p=>{returned=signed(w,p);return returned;},update:()=>{updates++;}}});
    assert.ok(returned, 'the wallet must be called');assert.deepEqual(out.errors,[]);assert.deepEqual(w.submitted,[returned.signedTransaction]);
    assert.equal(updates,1);
});
test('nonce consumed while the wallet is signing prevents broadcast',async()=>{
    const w=reviewWorld(chain);const out=await run(w,{signer:{signPayload:async p=>{const r=signed(w,p);w.state.nonce='6';return r;}}});
    assert.equal(w.submitted.length,0);assert.match(out.errors.join(''),/nonce|review|changed/i);
});
test('WalletConnect reuses the same payload review and cryptographic reply checks',async()=>{
    const w=reviewWorld(chain);let requests=0;
    const signer=createWalletConnectSigner({getRegistry:()=>w.api.registry,request:async(method,params)=>{requests++;return {signature:sign(w,params.transactionPayload)};}});
    const out=await run(w,{signer});assert.deepEqual(out.errors,[]);assert.equal(requests,1);assert.equal(w.submitted.length,1);
});
test('raw-only injected wallets sign the exact reviewed transaction bytes',async()=>{
    const w=reviewWorld(chain);let raw;
    const out=await run(w,{signer:{signRaw:async p=>{raw=p;return {signature:u8aToHex(w.pair.sign(p.data,{withType:true}))};}}});
    assert.deepEqual(out.errors,[]);assert.ok(raw);assert.equal(w.submitted.length,1);
});

test('the shared service checks again after signAsync returns and before broadcast', async () => {
    const w = reviewWorld(chain), original = w.api.tx;
    const tx = call => {
        const result = original(call), signAsync = result.signAsync.bind(result);
        result.signAsync = async (...args) => { const signed = await signAsync(...args); w.state.nonce = '6'; return signed; };
        return result;
    };
    Object.assign(tx, original); w.api.tx = tx;
    const out = await run(w);
    assert.equal(w.submitted.length, 0, 'nonce changed after the wallet returned');
    assert.ok(out.errors.length);
});
test('WalletConnect metadata-hash mode is approved explicitly and preserved in the submitted bytes', async () => {
    const w = reviewWorld(chain), hash = '0x' + '33'.repeat(32);
    const signer = createWalletConnectSigner({ getRegistry: () => w.api.registry, getMetadataHash: async () => hash,
        request: async (method, params) => ({ signature: sign(w, params.transactionPayload) }) });
    const out = await run(w, { signer, getContext: () => ({ ...w.context(), metadataHash: hash }) });
    assert.deepEqual(out.errors, []);
    assert.equal(Number(out.reviews[0].payload.mode), 1);
    assert.equal(out.reviews[0].payload.metadataHash, hash);
    assert.equal(w.submitted.length, 1);
});

test('a newer runtime reported by the node invalidates a stale decorated API before signing', async () => {
    const w = reviewWorld(chain);
    w.api.rpc.state.getRuntimeVersion = async () => ({ specVersion: 395, transactionVersion: 3 });
    const out = await run(w); assert.equal(w.submitted.length, 0); assert.equal(out.asked, 0); assert.ok(out.errors.length);
});
test('proxy or multisig state changes while approval is open never reach the wallet', async () => {
    for (const kind of ['proxy', 'multisig']) {
        const w = reviewWorld(chain);
        w.state.proxies = [{ delegate: w.pair.address, proxyType: 'Any', delay: '0' }];
        const origin = kind === 'proxy' ? { kind, real: addr(5), type: 'Any' } : { kind, multisig: w.multisig };
        const out = await run(w, { origin, confirm: async () => {
            if (kind === 'proxy') w.state.proxies = [];
            else w.state.pending = { approvals: [addr(2)], depositor: addr(2), when: { height: '25', index: '0' }, deposit: '14' };
            return true;
        } });
        assert.equal(w.submitted.length, 0); assert.equal(out.asked, 0); assert.ok(out.errors.length);
    }
});
test('direct, proxy and multisig reviews all use the existing signed submission path', async () => {
    for (const kind of ['proxy', 'multisig']) {
        const w = reviewWorld(chain);
        w.state.proxies = [{ delegate: w.pair.address, proxyType: 'Any', delay: '0' }];
        const origin = kind === 'proxy' ? { kind, real: addr(5), type: 'Any' } : { kind, multisig: w.multisig };
        const out = await run(w, { origin }); assert.deepEqual(out.errors, []); assert.equal(w.submitted.length, 1);
        assert.equal(w.api.registry.createType('Extrinsic', w.submitted[0]).method.section, kind);
        assert.equal(out.reviews[0].callHex, w.callHex);
    }
});

test('a signing deadline cancels the request and a late wallet reply cannot broadcast', async t => {
    const w = reviewWorld(chain); let entered, release, payload;
    const started = new Promise(resolve => { entered = resolve; });
    const reply = new Promise(resolve => { release = resolve; });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
        const pending = submitReviewedCall({ getContext: w.context, callHex: w.callHex, confirm: async () => true, timeoutMs: 60000,
            signer: { signPayload: async p => { payload = p; entered(); return reply; } } });
        await started; t.mock.timers.tick(60001);
        const result = await pending; assert.match(result.error, /timed out/i);
        release({ signature: sign(w, payload) });
        for (let i = 0; i < 20; i++) await Promise.resolve();
        assert.equal(w.submitted.length, 0);
    } finally { w.api.query.system.account = undefined; w.drop(); t.mock.timers.reset(); }
});

test('a deadline after broadcast starts is unverified and never claims nothing was sent', async t => {
    const w = reviewWorld(chain), original = w.api.tx, models = []; let entered;
    const sending = new Promise(resolve => { entered = resolve; });
    const tx = call => {
        const value = original(call);
        value.send = async () => { w.submitted.push(value.toHex()); entered(); return new Promise(() => {}); };
        return value;
    };
    Object.assign(tx, original); w.api.tx = tx;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
        const pending = submitReviewedCall({ getContext: w.context, callHex: w.callHex, confirm: async () => true,
            signer: { signPayload: async p => ({ signature: sign(w, p) }) }, timeoutMs: 60000, onOutcome: model => models.push(model) });
        await sending; t.mock.timers.tick(60001);
        const result = await pending; assert.equal(w.submitted.length, 1);
        assert.doesNotMatch(result.error, /nothing was sent/i);
        assert.equal(models.at(-1).stage, 'waiting'); assert.equal(models.at(-1).tone, 'neutral');
    } finally { w.api.query.system.account = undefined; w.drop(); t.mock.timers.reset(); }
});
test('revoked delayed authority while wallet is open blocks broadcast',async()=>{
    const w=reviewWorld(chain);
    w.state.proxies=[{delegate:w.pair.address,proxyType:'Any',delay:5}];
    w.api.query.proxy.announcements=async()=>[[],0];
    let asked=false;
    const out=await run(w,{origin:{kind:'proxy',real:addr(5),type:'Any',mode:'announce'},
        signer:{signPayload:async p=>{
            asked=true;w.state.proxies=[];
            return {id:0,signature:sign(w,p)};
        }}});
    assert.equal(asked,true);
    assert.equal(out.reviews[0].proxy.action,'announce');
    assert.equal(w.submitted.length,0);
});
test('a pause applied after acknowledgement blocks the reviewed wrapper before wallet access',async()=>{
    const w=reviewWorld(chain);
    let paused=false;
    w.api.at=async()=>({runtimeVersion:w.api.runtimeVersion,query:{
        safeMode:{enteredUntil:async()=>({isNone:true})},
        multiBlockMigrations:{cursor:async()=>({isNone:true})},
        txPause:{pausedCalls:async ([p,m])=>({isNone:!(paused&&p==='System'&&m==='remark')})}
    }});
    const inner=w.api.tx.system.remark('0x01').method;
    w.callHex=w.api.tx.utility.batchAll([inner]).method.toHex();
    const out=await run(w,{confirm:async()=>{paused=true;return true;}});
    assert.equal(paused,true);
    assert.equal(out.asked,0);
    assert.equal(w.submitted.length,0);
    assert.match(String(out.errors[0]),/paused/i);
});

// Pauses and safe mode as the chain reports them, by [pallet, call] name.
function dispatchRules(w,{paused=[],safe=false}){
    const asked=[];
    w.api.at=async()=>({runtimeVersion:w.api.runtimeVersion,query:{
        safeMode:{enteredUntil:async()=>safe?{isNone:false,unwrap:()=>99999}:{isNone:true}},
        multiBlockMigrations:{cursor:async()=>({isNone:true})},
        txPause:{pausedCalls:async name=>{asked.push(name.join('.'));return {isNone:!paused.includes(name.join('.'))};}}
    }});
    return asked;
}
const INNER='Balances.transfer_keep_alive';
const proxyModes={immediate:'Proxy.proxy',announce:'Proxy.announce',execute:'Proxy.proxy_announced',remove:'Proxy.remove_announcement',reject:'Proxy.reject_announcement'};
function proxyWorld(mode){
    const w=reviewWorld(chain),real=addr(5),delegate=addr(6),hash=w.api.registry.createType('Call',w.callHex).hash.toHex();
    const waiting=['execute','remove','reject'].includes(mode);
    w.state.proxies=[{delegate:w.pair.address,proxyType:'Any',delay:mode==='immediate'?0:5}];
    w.api.query.proxy.announcements=async()=>[waiting?[{real:mode==='reject'?w.pair.address:real,callHash:hash,height:1}]:[],0];
    return {w,origin:{kind:'proxy',real:mode==='reject'?w.pair.address:real,type:'Any',mode,...(mode==='reject'?{delegate}:{})}};
}
for(const mode of ['remove','reject'])test('proxy '+mode+' goes through while the announced call is paused, and still stops on its own pause or safe mode',async()=>{
    const free=proxyWorld(mode),asked=dispatchRules(free.w,{paused:[INNER]});
    const ok=await run(free.w,{origin:free.origin});
    assert.deepEqual(ok.errors,[]);assert.equal(free.w.submitted.length,1);
    assert.ok(asked.includes(proxyModes[mode]),'its own call is still checked');
    const outer=proxyWorld(mode);dispatchRules(outer.w,{paused:[proxyModes[mode]]});
    const stopped=await run(outer.w,{origin:outer.origin});
    assert.match(String(stopped.errors[0]),/paused/i);assert.equal(outer.w.submitted.length,0);assert.equal(stopped.asked,0);
    const safe=proxyWorld(mode);dispatchRules(safe.w,{safe:true});
    const held=await run(safe.w,{origin:safe.origin});
    assert.match(String(held.errors[0]),/safe mode/i);assert.equal(safe.w.submitted.length,0);
});
for(const mode of ['immediate','announce','execute'])test('proxy '+mode+' still stops when the inner call or its own call is paused, and in safe mode',async()=>{
    for(const [rules,why] of [[{paused:[INNER]},/paused/i],[{paused:[proxyModes[mode]]},/paused/i],[{safe:true},/safe mode/i]]){
        const {w,origin}=proxyWorld(mode);dispatchRules(w,rules);
        const out=await run(w,{origin});
        assert.match(String(out.errors[0]),why);assert.equal(w.submitted.length,0);assert.equal(out.asked,0);
    }
    const {w,origin}=proxyWorld(mode);dispatchRules(w,{});
    assert.deepEqual((await run(w,{origin})).errors,[]);
});
test('direct, recovered and every multisig mode stop on a paused inner call, and a mode name on another origin exempts nothing',async()=>{
    const cases={
        direct:w=>({kind:'direct'}),
        'direct named remove':w=>({kind:'direct',mode:'remove'}),
        recovered:w=>{w.api.query.recovery={proxy:async()=>({isNone:false,isSome:true,unwrap:()=>addr(9)})};return {kind:'recovered',lost:addr(9),mode:'reject'};},
        initiate:w=>({kind:'multisig',multisig:w.multisig,mode:'initiate'}),
        approve:w=>{
            w.state.pending={approvals:[addr(2)],depositor:addr(2),when:{height:'25',index:'0'},deposit:'14'};
            return {kind:'multisig',multisig:{...w.multisig},mode:'approve'};
        }
    };
    for(const [name,make] of Object.entries(cases)){
        const w=reviewWorld(chain),origin=make(w);dispatchRules(w,{paused:[INNER]});
        const out=await run(w,{origin});
        assert.match(String(out.errors[0]),/paused/i,name);assert.equal(w.submitted.length,0,name);assert.equal(out.asked,0,name);
    }
});
