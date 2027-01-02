import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { u8aToHex } from '@polkadot/util';
import { blake2AsHex } from '@polkadot/util-crypto';
import { submitReviewedCall } from '../lib/reviewed-call-submit.js';
import { trackSignedTx } from '../lib/tx-submit.js';
import * as offline from '../lib/offline-signing.js';
import { offlineWait } from '../lib/offline-signing-wait.js';
import { REVIEW_CHANGED } from '../lib/call-review.js';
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
// The signer of the review as the transaction calls it: use(signer, payload) stands between the two.
function between(w, use) {
    const original = w.api.tx;
    const tx = call => {
        const result = original(call), signAsync = result.signAsync.bind(result);
        result.signAsync = (who, options) => signAsync(who, { ...options, signer: { ...options.signer, signPayload: p => use(options.signer, p) } });
        return result;
    };
    Object.assign(tx, original); w.api.tx = tx;
}
test('one review gives one signature: asked a second time it opens neither the review nor the wallet', async () => {
    const w = reviewWorld(chain); let second;
    between(w, async (signer, payload) => {
        const first = await signer.signPayload(payload);
        second = await signer.signPayload(payload).then(() => 'signed', e => e.message);
        return first;
    });
    const out = await run(w);
    assert.match(second, /already used/);
    assert.equal(out.reviews.length, 1); assert.equal(out.asked, 1); assert.equal(w.submitted.length, 1, JSON.stringify(out.errors));
});
test('a payload for another call than the reviewed one reaches neither the review nor the wallet', async () => {
    const w = reviewWorld(chain), other = w.api.tx.system.remark('0xab').method.toHex();
    assert.notEqual(other, w.callHex);
    between(w, (signer, payload) => signer.signPayload({ ...payload, method: other }));
    const out = await run(w);
    assert.equal(out.reviews.length, 0); assert.equal(out.asked, 0); assert.equal(w.submitted.length, 0);
    assert.deepEqual(out.errors, [REVIEW_CHANGED]);
});
for (const [what, change] of [['signer', () => ({ address: addr(7) })], ['chain', () => ({ genesisHash: '0x' + '77'.repeat(32) })]]) test(`a payload for another ${what} than the reviewed one reaches neither the review nor the wallet`, async () => {
    const w = reviewWorld(chain);
    between(w, (signer, payload) => signer.signPayload({ ...payload, ...change() }));
    const out = await run(w);
    assert.equal(out.reviews.length, 0); assert.equal(out.asked, 0); assert.equal(w.submitted.length, 0);
    assert.deepEqual(out.errors, [REVIEW_CHANGED]);
});
test('a signature of something else than the reviewed payload is never sent', async () => {
    const w = reviewWorld(chain);
    const out = await run(w, { signer: { signPayload: async p => ({ id: 0, signature: sign(w, { ...p, nonce: '0x06' }) }) } });
    assert.equal(out.reviews.length, 1); assert.equal(w.submitted.length, 0); assert.ok(out.errors.length);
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
        const result = await pending; assert.equal(result.error, LOST);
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

// Signing first (Offline file or QR): the signature is collected and checked
// before the tracker starts, and the wait ends by block height.
const EXPIRED = 'Time ran out. Nothing was sent. Start a new review to try again.';
const DESTROY = 'Destroy the old signed response. It stays valid until block 320.';
const spin = async (n = 60) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const open = new Set();
function signFirst(w, options = {}) {
    const o = { world: w, models: [], reviews: [], confirms: [], refs: [], log: [], asked: 0, result: null };
    const signer = { signPayload: p => { o.asked++; o.payload = p; return new Promise((resolve, reject) => {
        o.send = value => { o.log.push('reply'); resolve(value); };
        o.reply = (signature = sign(w, p)) => o.send({ id: 1, signature });
        o.cancel = () => reject(new Error('Offline signing cancelled. Nothing was sent.'));
    }); } };
    o.done = submitReviewedCall({ getContext: w.context, callHex: w.callHex, signer, signFirst: true, expiredText: EXPIRED,
        confirm: async (review, opts) => { o.reviews.push(review); o.confirms.push(opts); return true; },
        show: m => { o.log.push('show ' + m.stage); o.models.push(m); }, onReference: r => o.refs.push(r), ...options })
        .then(result => { o.result = result; return result; });
    open.add(o);
    o.waiting = async () => { await spin(); assert.equal(o.asked, 1, 'the offline signer must be asked: ' + o.result?.error); assert.equal(o.result, null); return o; };
    o.ended = async () => { await spin(); assert.ok(o.result, 'the run must have ended by now'); return o.result; };
    o.open = async () => { await spin(); assert.equal(o.result, null, 'the wait must still be open: ' + o.result?.error); };
    return o;
}
const offlineTest = (name, fn) => test('sign first: ' + name, async t => {
    const w = reviewWorld(chain);
    // A run a failed test left open is cancelled, so no timer outlives the test.
    try { await fn(w, t); } finally { for (const o of open) { o.cancel?.(); o.world.api.query.system.account = undefined; o.world.drop(); } open.clear(); await spin(5); w.api.query.system.account = undefined; w.drop(); await spin(5); t.mock.timers.reset(); }
});
const refusedAfterSigning = error => {
    assert.match(error, /Something changed after you signed\. Nothing was sent\. Start a new review and sign the new request\. Destroy the old signed response: it stays valid until block 320\.$/);
};

offlineTest('no tracker stage shows while the offline signer is pending', async w => {
    const o = await signFirst(w).waiting();
    assert.deepEqual(o.models, []);
    o.reply(); const { error } = await o.ended();
    assert.equal(error, null); assert.equal(w.submitted.length, 1); assert.equal(o.models[0].stage, 'signing');
});
offlineTest('one payload is built and its signed bytes are the ones submitted', async w => {
    let headers = 0; const info = w.api.derive.tx.signingInfo;
    w.api.derive.tx.signingInfo = (...a) => { headers++; return info(...a); };
    const o = await signFirst(w).waiting(), p = o.payload, signature = sign(w, p);
    assert.deepEqual(o.models, []);
    w.head(260); o.reply(signature); await o.ended();
    const ext = w.api.registry.createType('Extrinsic', { method: p.method }, { version: p.version });
    ext.addSignature(p.address, signature, p);
    assert.deepEqual(w.submitted, [ext.toHex()]); assert.equal(headers, 1); assert.equal(o.asked, 1);
});
offlineTest('the carrier given to the tracker offers only the method, the fee and the signed transaction', async w => {
    assert.equal(typeof offline.signedCarrier, 'function', 'signed transactions are handed over through a carrier');
    const tx = w.api.tx(w.callHex); let sent = 0;
    tx.send = async () => { sent++; return () => {}; };
    const allowed = ['method', 'paymentInfo', 'signAsync'];
    const carrier = new Proxy(offline.signedCarrier(w.api, tx), { get(target, key) {
        if (!allowed.includes(key)) throw new Error('unexpected member ' + String(key));
        return target[key];
    } });
    const errors = [], tracker = trackSignedTx({ api: w.api, action: { key: 'x', label: 'x' }, show: () => ({}), onError: m => errors.push(m) });
    tracker.start(); let checked;
    await tracker.send(carrier, w.pair.address, {}, { stillValid: () => true, beforeBroadcast: async signed => { checked = signed; } });
    tracker.stopWaiting();
    assert.equal(checked, tx); assert.equal(sent, 1); assert.deepEqual(errors, []);
});
offlineTest('the tracker starts only after the chain is read again and the signed bytes are checked', async w => {
    const read = w.api.rpc.chain.getHeader; let o;
    w.api.rpc.chain.getHeader = async () => { o?.log.push('read'); return read(); };
    o = signFirst(w); await o.waiting(); o.reply(); await o.ended();
    const after = o.log.slice(o.log.indexOf('reply'));
    assert.ok(after.indexOf('read') > 0 && after.indexOf('read') < after.indexOf('show signing'), after.join());
    assert.equal(o.log.indexOf('show signing') > o.log.indexOf('reply'), true, o.log.join());
    assert.equal(after.filter(x => x === 'read').length >= 2, true, 'and once more right before the broadcast');
});
offlineTest('the limit is the end block of the transaction less six blocks', async w => {
    const o = await signFirst(w).waiting(), { limit, deadline } = o.confirms[0];
    assert.ok(limit, 'the review gets the limit'); assert.equal(deadline, undefined);
    assert.equal(limit.death, 320); assert.equal(String(limit.death), o.reviews[0].validUntil);
    assert.equal(limit.cutoff, 314); assert.equal(limit.head, 256); assert.equal(limit.blockMs, 12000);
    const seen = [], off = limit.onHead(n => seen.push(n));
    w.head(257); off(); w.head(258); assert.deepEqual(seen, [257]); assert.equal(limit.head, 258);
    o.cancel(); await o.ended();
});
offlineTest('ten minutes on the clock end nothing while no new block arrives', async (w, t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 5000000 });
    const o = await signFirst(w).waiting();
    t.mock.timers.tick(600000); await o.open(); assert.equal(w.submitted.length, 0);
    o.reply(); assert.equal((await o.ended()).error, null); assert.equal(w.submitted.length, 1);
});
offlineTest('a head at the cutoff ends the wait, one before it does not', async w => {
    const o = await signFirst(w).waiting(), { signal } = o.confirms[0];
    w.head(313); await o.open(); assert.equal(signal.aborted, false);
    w.head(314); const { error } = await o.ended();
    assert.equal(error, EXPIRED); assert.equal(signal.aborted, true); assert.deepEqual(o.models, []);
    w.head(300); o.reply(); await spin(); assert.equal(w.submitted.length, 0, 'a lower head opens nothing again');
});
offlineTest('a reply loaded before the time ran out is named, because it stays valid', async w => {
    const o = await signFirst(w).waiting(); assert.ok(o.confirms[0].limit);
    o.confirms[0].limit.replied = true; w.head(314);
    assert.equal((await o.ended()).error, EXPIRED + ' ' + DESTROY);
});
offlineTest('a reply after the cutoff is refused by the fresh height read even when no head arrived', async w => {
    const o = await signFirst(w).waiting();
    w.state.height = 314; o.reply(); const { error } = await o.ended();
    assert.equal(error, EXPIRED + ' ' + DESTROY); assert.equal(w.submitted.length, 0); assert.deepEqual(o.models, []);
});
offlineTest('the blocks kept for sending are used, and two before the end nothing is sent', async w => {
    for (const [height, sent] of [[315, 1], [317, 1], [318, 0], [319, 0]]) {
        const x = reviewWorld(chain);
        const o = signFirst(x, { show: m => { if (m.stage === 'signing') x.head(height); } });
        await o.waiting(); o.reply(); const { error } = await o.ended();
        assert.equal(x.submitted.length, sent, String(height));
        assert.equal(error, sent ? null : EXPIRED + ' ' + DESTROY, String(height));
        const y = reviewWorld(chain), read = y.api.rpc.chain.getHeader;
        const quiet = signFirst(y, { show: m => { if (m.stage === 'signing') y.state.height = height; } });
        await quiet.waiting(); quiet.reply(); assert.ok(read); await quiet.ended();
        assert.equal(y.submitted.length, sent, height + ' without a head event');
        assert.equal(quiet.refs.length, sent);
        for (const z of [x, y]) { z.api.query.system.account = undefined; z.drop(); }
    }
});
offlineTest('a silent subscription ends the wait at twice the nominal time', async (w, t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 5000000 });
    const o = await signFirst(w).waiting();
    t.mock.timers.tick(2 * 58 * 12000 - 1); await o.open();
    t.mock.timers.tick(1); assert.equal((await o.ended()).error, EXPIRED); assert.equal(w.submitted.length, 0);
});
offlineTest('a lifetime with under ten blocks left is refused before the review', async w => {
    const context = () => ({ ...w.context(), signing: { period: '32' } }), at = n => async () => w.api.registry.createType('Header', { number: n });
    w.api.rpc.chain.getHeader = at(273); w.api.rpc.chain.subscribeNewHeads = async () => () => {};
    const o = signFirst(w, { getContext: context }); const { error } = await o.ended();
    assert.equal(error, 'This lifetime is too short for offline signing. Choose a longer lifetime and review again. Nothing was signed.');
    assert.equal(o.confirms.length, 0); assert.equal(o.asked, 0);
    w.api.rpc.chain.getHeader = at(272);
    const ok = await signFirst(w, { getContext: context }).waiting(); assert.equal(ok.confirms.length, 1); ok.cancel(); await ok.ended();
});
offlineTest('a node without new blocks is refused before the review', async w => {
    for (const broken of [undefined, async () => { throw new Error('no such method'); }, () => { throw new Error('closed'); }]) {
        w.api.rpc.chain.subscribeNewHeads = broken;
        const o = signFirst(w); const { error } = await o.ended();
        assert.equal(error, 'This node does not report new blocks. Try another node. Nothing was signed.');
        assert.equal(o.confirms.length, 0); assert.equal(o.asked, 0);
    }
});
offlineTest('a balance too low for the fee is refused before the review, an unknown fee is shown in it', async w => {
    w.api.query.system.account = async () => ({ data: { free: '1', reserved: '0', frozen: '0' } });
    const low = signFirst(w); assert.match((await low.ended()).error, /needs at least/);
    assert.equal(low.confirms.length, 0); assert.deepEqual(low.models, []);
    w.api.query.system.account = async () => { throw new Error('busy'); };
    const o = await signFirst(w).waiting(); assert.equal(o.confirms[0].feeUnknown, true); o.cancel(); await o.ended();
    w.api.query.system.account = async () => ({ data: { free: '999999999999999999999', reserved: '0', frozen: '0' } });
    const known = await signFirst(w).waiting(); assert.equal(known.confirms[0].feeUnknown, false); known.cancel(); await known.ended();
});
offlineTest('a balance that turns too low after signing is refused, and the old response is named', async w => {
    const o = await signFirst(w).waiting();
    w.api.query.system.account = async () => ({ data: { free: '1', reserved: '0', frozen: '0' } });
    o.reply(); const { error } = await o.ended();
    assert.equal(w.submitted.length, 0); assert.match(error, /^This account needs at least/); refusedAfterSigning(error);
});
offlineTest('a nonce that moves ends the wait at the next block, a failed nonce read does not', async w => {
    const next = w.api.rpc.system.accountNextIndex, o = await signFirst(w).waiting();
    w.api.rpc.system.accountNextIndex = async () => { throw new Error('busy'); };
    w.head(257); await o.open();
    w.api.rpc.system.accountNextIndex = next; w.state.nonce = '6';
    w.head(258); assert.equal((await o.ended()).error, 'The signer nonce changed. Review again; nothing was sent.');
    o.reply(); await spin(); assert.equal(w.submitted.length, 0);
});
offlineTest('one nonce read at a time', async w => {
    const next = w.api.rpc.system.accountNextIndex, o = await signFirst(w).waiting(); let reads = 0, release;
    w.api.rpc.system.accountNextIndex = () => { reads++; return new Promise(r => { release = r; }); };
    for (const n of [257, 258, 259]) { w.head(n); await spin(5); }
    assert.equal(reads, 1); release(await next()); await spin(5);
    w.head(260); await spin(5); assert.equal(reads, 2); release(await next());
    w.api.rpc.system.accountNextIndex = next; o.cancel(); await o.ended();
});
offlineTest('a runtime change ends the wait at the next block', async w => {
    const o = await signFirst(w).waiting();
    w.api.runtimeVersion = { ...w.api.runtimeVersion, specVersion: 395 }; w.head(257);
    assert.match((await o.ended()).error, /review changed or expired/i); assert.equal(w.submitted.length, 0);
});
offlineTest('a dropped connection ends the wait and coming back does not revive it', async w => {
    const o = await signFirst(w).waiting(); w.drop(); w.api.isConnected = true;
    assert.equal((await o.ended()).error, 'The connection to the node dropped. Nothing was sent. Start a new review.');
    o.reply(); await spin(); assert.equal(w.submitted.length, 0); assert.deepEqual(o.models, []);
});
offlineTest('leaving the page ends the wait and closes the subscription', async w => {
    const page = new AbortController(), o = await signFirst(w, { signal: page.signal }).waiting();
    assert.equal(w.headWatchers(), 1); page.abort(); await o.ended();
    assert.equal(o.confirms[0].signal.aborted, true); assert.equal(w.headWatchers(), 0); assert.equal(w.listenerCount(), 0);
    o.reply(); await spin(); assert.equal(w.submitted.length, 0);
});
offlineTest('a reply for another payload, another signer or changed bytes starts no tracker', async w => {
    for (const make of [p => ({ signature: sign(w, { ...p, nonce: '0x09' }) }), () => ({ signature: '0x01' + 'cc'.repeat(64) }), p => signed(w, p, { tip: '0x01' })]) {
        const o = await signFirst(w).waiting(); o.send(make(o.payload)); const { error } = await o.ended();
        assert.ok(error); assert.deepEqual(o.models, []); assert.equal(w.submitted.length, 0);
    }
});
offlineTest('one review signs once', async w => {
    const original = w.api.tx; let signer;
    const tx = call => { const v = original(call), go = v.signAsync.bind(v); v.signAsync = (a, opts) => { signer = opts.signer; return go(a, opts); }; return v; };
    Object.assign(tx, original); w.api.tx = tx;
    const o = await signFirst(w).waiting(); assert.deepEqual(o.models, []);
    await assert.rejects(signer.signPayload(o.payload), /already used/); assert.equal(o.asked, 1);
    o.reply(); await o.ended(); assert.equal(w.submitted.length, 1);
});
offlineTest('a head at the cutoff while the reply is being checked refuses it', async w => {
    const o = await signFirst(w).waiting();
    w.api.rpc.chain.getHeader = async () => { w.head(314); return w.api.registry.createType('Header', { number: 300 }); };
    o.reply(); const { error } = await o.ended();
    assert.equal(w.submitted.length, 0); assert.ok(error.startsWith(EXPIRED), error); assert.deepEqual(o.models, []);
});
function heldSend(w) {
    const original = w.api.tx;
    const tx = call => { const v = original(call); v.send = async () => { w.submitted.push(v.toHex()); w.head(314); return new Promise(() => {}); }; return v; };
    Object.assign(tx, original); w.api.tx = tx;
}
offlineTest('nothing after the broadcast started claims that nothing was sent', async (w, t) => {
    heldSend(w); t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 5000000 });
    const o = await signFirst(w).waiting(); assert.equal(w.headWatchers(), 1);
    t.mock.timers.tick(600000); await o.open();
    o.reply(); await spin(); assert.equal(w.submitted.length, 1); assert.equal(w.headWatchers(), 0, 'closed before the broadcast');
    assert.equal(o.result, null, 'a head at the cutoff is ignored now');
    t.mock.timers.tick(120001); const { error } = await o.ended();
    assert.match(error, /timed out/i); assert.doesNotMatch(error, /nothing was sent/i); assert.equal(o.models.at(-1).stage, 'waiting');
});
offlineTest('the subscription is closed on every way out', async () => {
    const ways = { cancel: (w, o) => o.cancel(), expiry: w => w.head(314), refusal: (w, o) => { w.state.nonce = '6'; o.reply(); },
        success: (w, o) => o.reply(), throw: (w, o) => o.reply() };
    for (const [way, act] of Object.entries(ways)) {
        const w = reviewWorld(chain);
        const o = await signFirst(w, way === 'throw' ? { onReference: () => { throw new Error('storage full'); } } : {}).waiting();
        assert.equal(w.headWatches(), 1, way); assert.equal(w.headWatchers(), 1, way);
        act(w, o); await o.ended(); assert.equal(w.headWatchers(), 0, way); assert.equal(w.submitted.length, way === 'success' ? 1 : 0, way);
        w.api.query.system.account = undefined; w.drop();
    }
});
offlineTest('a node that stops answering after the reply ends the run in two minutes, not at the end of the lifetime', async (w, t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 5000000 });
    const o = await signFirst(w).waiting();
    w.api.rpc.chain.getHeader = () => new Promise(() => {});
    o.reply(); await o.open(); t.mock.timers.tick(119999); await o.open();
    t.mock.timers.tick(1); const { error } = await o.ended();
    assert.equal(error, 'The node did not answer. Nothing was sent. Start a new review. ' + DESTROY);
    assert.equal(w.submitted.length, 0); assert.deepEqual(o.models, []); assert.equal(w.headWatchers(), 0);
});
offlineTest('a node that stops answering after the approval never opens the signer', async (w, t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 5000000 });
    const o = signFirst(w, { confirm: async () => { w.api.rpc.chain.getHeader = () => new Promise(() => {}); return true; } });
    await o.open(); t.mock.timers.tick(120000);
    assert.equal((await o.ended()).error, 'The node did not answer. Nothing was sent. Start a new review.'); assert.equal(o.asked, 0);
});
offlineTest('a node that stops answering before the broadcast is named, and nothing is sent', async (w, t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 5000000 });
    const o = signFirst(w, { show: m => { if (m.stage === 'signing') w.api.rpc.chain.getHeader = () => new Promise(() => {}); } });
    await o.waiting(); o.reply(); await o.open(); t.mock.timers.tick(120000);
    assert.equal((await o.ended()).error, 'The node did not answer. Nothing was sent. Start a new review. ' + DESTROY); assert.equal(w.submitted.length, 0);
});
offlineTest('a subscription that starts after the page was left is closed at once', async w => {
    const page = new AbortController(); let started, off = 0;
    w.api.rpc.chain.subscribeNewHeads = () => new Promise(resolve => { started = () => resolve(() => { off++; }); });
    const o = signFirst(w, { signal: page.signal }); await o.open(); assert.ok(started);
    page.abort(); await o.ended(); started(); await spin();
    assert.equal(off, 1); assert.equal(o.confirms.length, 0); assert.equal(o.asked, 0);
});
offlineTest('every other signing path keeps its two minutes, its tracker order and opens no subscription', async (w, t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 5000000 });
    const o = await signFirst(w, { signFirst: undefined }).waiting();
    assert.equal(o.models[0].stage, 'signing'); assert.equal(o.confirms[0].deadline, 5120000);
    assert.deepEqual(Object.keys(o.confirms[0]), ['signal', 'deadline']); assert.equal(w.headWatches(), 0);
    t.mock.timers.tick(120000); assert.equal((await o.ended()).error, EXPIRED);
});
offlineTest('a replacement keeps its pending, nonce and tip checks at every gate', async w => {
    const tx = { isSigned: true, signer: w.pair.address, nonce: '5', hash: '0x' + '55'.repeat(32), tip: '0', method: w.api.registry.createType('Call', w.callHex) };
    const row = { genesisHash: w.api.genesisHash.toHex(), signer: w.pair.address, txHash: tx.hash, nonce: '5', tip: '0',
        callHash: blake2AsHex(w.callHex), stage: 'submitted', kind: 'direct' };
    let pool = [tx], reads = 0; w.api.rpc.author.pendingExtrinsics = async () => { reads++; return pool; };
    const next = w.api.rpc.system.accountNextIndex; w.api.rpc.system.accountNextIndex = async () => w.api.registry.createType('Index', 6);
    const o = await signFirst(w, { replacement: { row, tip: '12345' } }).waiting();
    assert.deepEqual(o.models, []); assert.equal(o.reviews[0].tip, '12345'); assert.equal(o.reviews[0].nonce, '5');
    w.head(257); await o.open();
    const before = reads; o.reply(); assert.equal((await o.ended()).error, null);
    assert.equal(w.submitted.length, 1); assert.equal(reads - before >= 2, true, 'read again after the signature and before the broadcast');
    w.state.height = 256;
    const gone = await signFirst(w, { replacement: { row, tip: '12345' } }).waiting(); pool = []; gone.reply();
    refusedAfterSigning((await gone.ended()).error); assert.equal(w.submitted.length, 1);
    w.api.rpc.system.accountNextIndex = next;
});

// Rows 128 and 129: the 15 forms and the call workspace show the error this service returns, as it is given.
import { of, throwError } from 'rxjs';
const LOST = 'The connection or your wallet did not answer in time. Nothing was sent and no fee was charged. Press the button again when you are ready.';
const inPool = (w, answer) => { w.api.rpc.author.submitAndWatchExtrinsic = ext => { w.submitted.push(ext.toHex()); return answer(); }; };
const ends = {
    'pool.Dropped': w => ['Ready','Dropped'].map(t => w.api.registry.createType('ExtrinsicStatus', t)),
    'pool.Invalid': w => ['Ready','Invalid'].map(t => w.api.registry.createType('ExtrinsicStatus', t)),
    'pool.Usurped': w => ['Ready',{ Usurped:'0x'+'11'.repeat(32) }].map(t => w.api.registry.createType('ExtrinsicStatus', t)),
    'pool.FinalityTimeout': w => ['Ready',{ FinalityTimeout:'0x'+'11'.repeat(32) }].map(t => w.api.registry.createType('ExtrinsicStatus', t)),
    'pool.Nonce': () => new Error('1014: Priority is too low: (1 vs 1)'),
    'net.ConnectionLost': () => new Error('WebSocket is not connected')
};
for (const [key, end] of Object.entries(ends)) test('sent, and it can still go through ('+key+'): what the form shows last begins with "Not confirmed"', async () => {
    const w = reviewWorld(chain), last = end(w), thrown = last instanceof Error;
    inPool(w, () => thrown ? throwError(() => last) : of(...last));
    const out = await run(w), m = out.models.at(-1);
    assert.equal(w.submitted.length, 1);
    assert.deepEqual([m.key, m.stageText, m.tone], [key, 'Not confirmed', 'neutral']);
    // A status comes after the call was handed over: no error is returned and the words of the card stay.
    assert.equal(out.result.error, thrown ? 'Not confirmed. ' + m.text : null);
});
test('sent and refused by the node: the error is returned as it is', async () => {
    const w = reviewWorld(chain);
    inPool(w, () => throwError(() => new Error('1010: Invalid Transaction: Transaction has a bad signature')));
    const out = await run(w), m = out.models.at(-1);
    assert.deepEqual([w.submitted.length, m.stageText, m.tone, out.result.error], [1, 'Failed', 'error', m.text]);
    assert.doesNotMatch(m.text, /Not confirmed/);
});
for (const [name, text, said] of [['a lost connection', 'WebSocket is not connected', LOST],
    ['outdated metadata', 'Unable to sign: metadata is outdated', 'Unable to sign: metadata is outdated. Nothing was sent and no fee was charged.']]) {
    test(name + ' while the wallet signs: nothing was sent, and the form says so', async () => {
        const w = reviewWorld(chain), refs = [];
        const out = await run(w, { signer:{ signPayload:async () => { throw new Error(text); } }, onReference:r => refs.push(r) }), m = out.models.at(-1);
        assert.deepEqual([w.submitted.length, refs.length, m.stageText, m.tone, m.text, out.result.error], [0, 0, 'Failed', 'error', said, said]);
    });
    test(name + ' in the last check before the sending: the check ran, nothing was sent, and the form says so', async () => {
        const w = reviewWorld(chain); let refs = 0;
        const out = await run(w, { onReference:() => { refs++; throw new Error(text); } });
        assert.deepEqual([w.submitted.length, refs, out.models.at(-1).tone, out.result.error], [0, 1, 'error', said]);
    });
}

test('no answer in time before the call is built: nothing was sent, and the form says so', async t => {
    const w = reviewWorld(chain); let entered; const asked = new Promise(r => { entered = r; });
    const original = w.api.tx;
    w.api.tx = Object.assign(call => Object.assign(original(call), { paymentInfo: () => { entered(); return new Promise(() => {}); } }), original);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
        const pending = submitReviewedCall({ getContext: w.context, callHex: w.callHex, confirm: async () => true, timeoutMs: 60000,
            signer: { signPayload: async () => { throw new Error('never asked'); } } });
        await Promise.race([asked, pending]); t.mock.timers.tick(60001);
        assert.equal((await pending).error, LOST); assert.equal(w.submitted.length, 0);
    } finally { w.api.query.system.account = undefined; w.drop(); t.mock.timers.reset(); }
});
test('no answer in time while the wallet signs: the card says that nothing was sent, once', async t => {
    const w = reviewWorld(chain), models = []; let entered; const asked = new Promise(r => { entered = r; });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
        const pending = submitReviewedCall({ getContext: w.context, callHex: w.callHex, confirm: async () => true, timeoutMs: 60000, show: m => models.push(m),
            signer: { signPayload: () => { entered(); return new Promise(() => {}); } } });
        await asked; t.mock.timers.tick(60001);
        assert.equal((await pending).error, LOST);
        assert.deepEqual([models.at(-1).stage, models.at(-1).text], ['failed', LOST]); assert.equal(w.submitted.length, 0);
    } finally { w.api.query.system.account = undefined; w.drop(); t.mock.timers.reset(); }
});
for (const text of ['WebSocket is not connected', 'Unable to sign: metadata is outdated']) offlineTest('an error after the signature says once that nothing was sent, and does not ask for the button (' + text + ')', async w => {
    let refs = 0;
    const o = await signFirst(w, { onReference: () => { refs++; throw new Error(text); } }).waiting(); o.reply(); const { error } = await o.ended();
    refusedAfterSigning(error); assert.equal(refs, 1);
    assert.equal(error.match(/nothing was sent/gi).length, 1, error); assert.doesNotMatch(error, /Press the button/);
    assert.equal(w.submitted.length, 0);
});
test('offline: the words of an error before the hand over are not repeated in its own', () => {
    const wait = offlineWait({ api: {}, address: '', check() {}, within: (ms, p) => p, expiredText: EXPIRED, onEnd() {} });
    assert.equal(wait.text(LOST), LOST, 'before the signature: as it is');
    wait.replied();
    for (const [said, kept] of [[LOST, 'The connection or your wallet did not answer in time.'],
        ['Unable to sign: metadata is outdated. Nothing was sent and no fee was charged.', 'Unable to sign: metadata is outdated.']]) {
        assert.equal(wait.text(said).split(' Destroy ')[0], kept + ' Something changed after you signed. Nothing was sent. Start a new review and sign the new request.');
    }
});
// What is sent is checked last of all: the bytes against the approved payload, then the page and the account.
const signedAs = (w, change) => {
    const original = w.api.tx;
    w.api.tx = Object.assign(call => {
        const tx = original(call), signAsync = tx.signAsync.bind(tx);
        tx.signAsync = async (...a) => change(await signAsync(...a));
        return tx;
    }, original);
};
test('the bytes at the hand over are not the approved ones: refused, no reference, nothing sent', async () => {
    const w = reviewWorld(chain), refs = []; let swapped = 0;
    signedAs(w, signed => {
        swapped++;
        const p = { address: w.pair.address, blockHash: '0x' + '11'.repeat(32), era: '0x00', genesisHash: w.api.genesisHash.toHex(), method: w.api.tx.system.remark('0xab').method.toHex(), nonce: signed.nonce.toHex(), tip: '0x00',
            specVersion: '0x0000018a', transactionVersion: '0x00000003', signedExtensions: w.api.registry.signedExtensions, version: 4 };
        const other = w.api.registry.createType('Extrinsic', { method: p.method }, { version: 4 });
        other.addSignature(p.address, sign(w, p), p);
        other.send = async () => { w.submitted.push(other.toHex()); return () => {}; };
        return other;
    });
    const out = await run(w, { onReference: r => refs.push(r) });
    assert.deepEqual([swapped, w.submitted.length, refs.length], [1, 0, 0]); assert.ok(out.result.error);
});
test('the last check before the sending: a change while the reference is stored is refused before the hand over', async () => {
    const w = reviewWorld(chain), models = []; let refs = 0;
    const out = await run(w, { onReference: () => { refs++; w.state.revision++; w.state.address = addr(7); }, show: m => models.push(m) });
    assert.deepEqual([refs, w.submitted.length], [1, 0]);
    assert.equal(out.result.error, REVIEW_CHANGED); assert.equal(models.at(-1).stage, 'failed');
});
offlineTest('the last check before the sending: a change while the reference is stored is refused as not sent, with the old response named', async w => {
    let refs = 0;
    const o = await signFirst(w, { onReference: () => { refs++; w.state.revision++; } }).waiting(); o.reply(); const { error } = await o.ended();
    assert.deepEqual([refs, w.submitted.length], [1, 0]); refusedAfterSigning(error);
});

// `end`, the model behind the returned error: a form takes the look of its line from it, never from the words.
const view = m => m && [m.stage, m.key ?? null, m.tone];
test('end is the model of the last word, also when it ended before there was a tracker', async () => {
    const w = reviewWorld(chain);
    inPool(w, () => throwError(() => new Error('WebSocket is not connected')));
    let out = await run(w);
    assert.equal(out.result.end, out.models.at(-1));
    assert.deepEqual(view(out.result.end), ['failed', 'net.ConnectionLost', 'neutral']);
    assert.deepEqual(out.result.end.links.map(l => l.label), ['Your account']);   // no status came, so the tracker has no hash to look up
    out = await run(reviewWorld(chain), { signer: { signPayload: async () => { throw new Error('Cancelled'); } } });
    assert.equal(out.result.end.stage, 'cancelled');
    out = await run(reviewWorld(chain), { confirm: async () => false });
    assert.deepEqual([out.result.end.stage, out.result.end.tone === 'error'], ['cancelled', false]);
    // Before the tracker: an input that is refused, and a connection that was lost while the call was built.
    out = await run(reviewWorld(chain), { signer: {} });
    assert.equal(out.models.length, 0);
    assert.deepEqual([out.result.error, view(out.result.end)], ['No supported wallet signer.', ['failed', 'error', 'error']]);
    const lost = reviewWorld(chain), original = lost.api.tx;
    lost.api.tx = Object.assign(call => Object.assign(original(call), { paymentInfo: async () => { throw new Error('WebSocket is not connected'); } }), original);
    out = await run(lost);
    assert.deepEqual([out.result.error, out.result.end.tone, out.models.length], ['WebSocket is not connected', 'error', 0], 'nothing was sent, so it is not "not confirmed"');
    assert.equal(lost.submitted.length, 0);
});
test('no answer in time before the tracker: the end is an error without a transaction to look up', async t => {
    const w = reviewWorld(chain);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
        const pending = submitReviewedCall({ getContext: () => ({ ...w.context(), metadataHash: undefined }), callHex: w.callHex, confirm: async () => true, timeoutMs: 60000,
            signer: { signPayload: async () => { throw new Error('never asked'); }, metadataHash: () => new Promise(() => {}) } });
        let done; pending.then(r => { done = r; });
        w.api.query.system.account = () => new Promise(() => {});
        while (!done) { await new Promise(r => setImmediate(r)); t.mock.timers.tick(60001); }
        assert.deepEqual([done.error, done.end.stage, done.end.tone, done.end.links], [LOST, 'failed', 'error', []]);
        assert.equal(w.submitted.length, 0);
    } finally { t.mock.timers.reset(); w.drop(); }
});
test('a time limit after the sending: the end is one to look up, not a failure', async t => {
    const w = reviewWorld(chain), original = w.api.tx; let sent; const handed = new Promise(r => { sent = r; });
    w.api.tx = Object.assign(call => { const value = original(call); return Object.assign(value, { send: async () => { w.submitted.push(value.toHex()); sent(); return new Promise(() => {}); } }); }, original);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
        const pending = submitReviewedCall({ getContext: w.context, callHex: w.callHex, confirm: async () => true, timeoutMs: 60000, signer: { signPayload: async p => ({ signature: sign(w, p) }) } });
        await handed; t.mock.timers.tick(60001);
        const { error, end } = await pending;
        assert.deepEqual([w.submitted.length, end.stage, end.tone], [1, 'waiting', 'neutral']);
        assert.match(error, /timed out/);
    } finally { t.mock.timers.reset(); w.drop(); }
});
