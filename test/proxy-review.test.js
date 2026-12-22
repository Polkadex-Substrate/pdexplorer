import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { prepareCallReview, reviewedCallOutcome } from '../lib/call-review.js';
import { chainFixture, reviewWorld, addr, event } from './helpers/call-review-world.js';
import { blake2AsHex } from '@polkadot/util-crypto';

let chain;
before(async () => { chain = await chainFixture(); });
after(async () => chain.disconnect());
function setup() {
    const w = reviewWorld(chain), {api, state, pair, callHex} = w;
    const real = addr(4), delegate = pair.address, callHash = blake2AsHex(callHex);
    state.proxies = [{delegate, proxyType:'Any', delay:10}];
    state.pendingCalls = [];
    state.held = '0';
    api.query.proxy.announcements = async account => {
        assert.equal(account, delegate);
        return [state.pendingCalls,state.held];
    };
    const pending = () => {
        state.pendingCalls.push({real,callHash,height:246});
        state.held = '4590000000000';
    };
    const prepare = (mode,changes={}) => prepareCallReview({api, signer:mode==='reject'?real:delegate, callHex,
        origin:{kind:'proxy', real, delegate, mode, type:'Any', ...changes}});
    return {...w,prepare,pending,real,delegate,callHash};
}
test('announce the precise call hash with a live delayed delegation and reserve estimate',async()=>{
    const w=setup(), r=await w.prepare('announce');
    assert.equal(r.tx.method.method,'announce');
    assert.equal(String(r.tx.method.args[1]),w.callHash);
    assert.equal(r.model.proxy.delay,10);
    assert.equal(r.model.proxy.reserved,'0');
    assert.equal(r.model.proxy.required,'4590000000000');
    await r.revalidate();
    w.pending();
    await assert.rejects(r.revalidate,/already announced/i);
});
test('wait through the exact delay and recheck authority, height, hash and deposit',async()=>{
    const w=setup();w.pending();
    w.state.height=255;
    await assert.rejects(w.prepare('execute'),/block 256/i);
    w.state.height++;
    const r=await w.prepare('execute');
    assert.equal(r.model.proxy.eligible,256);
    assert.equal(r.tx.method.method,'proxyAnnounced');
    assert.equal(r.tx.method.args[3].toHex(),w.callHex);
    assert.equal(r.model.proxy.required,'0');
    w.state.height++;await r.revalidate();
    w.state.held='1';await assert.rejects(r.revalidate,/review/i);
    w.state.held='4590000000000';
    w.state.pendingCalls[0].callHash=blake2AsHex('other');
    await assert.rejects(r.revalidate,/announcement/i);
    w.state.proxies=[];await assert.rejects(r.revalidate,/delegat/i);
});
test('delegate can withdraw and real account can veto pending hashes after revocation',async()=>{
    const w=setup(); w.pending(); w.state.proxies=[];
    for(const [mode,method,target] of [['remove','removeAnnouncement',w.real],['reject','rejectAnnouncement',w.delegate]]){
        const r=await w.prepare(mode);
        assert.equal(r.tx.method.method,method);
        assert.equal(r.tx.method.args[0].toHex(),w.api.registry.createType('MultiAddress',target).toHex());
        assert.equal(String(r.tx.method.args[1]),w.callHash);
        assert.equal(r.model.proxy.reserved,'4590000000000');
        w.state.pendingCalls[0].real=addr(9);
        await assert.rejects(r.revalidate,/announcement/i);
        w.state.pendingCalls[0].real=w.real;
    }
    await assert.rejects(w.prepare('reject',{real:addr(8)}),/signer|account/i);
});
test('no delayed proxy bypass of call filters or pending limits', async()=>{
    const w=setup();
    w.state.proxies[0].proxyType='Staking';
    await assert.rejects(w.prepare('announce',{type:'Staking'}),/filter/i);
    w.state.proxies[0].proxyType='Any';
    w.state.pendingCalls=Array.from({length:32},()=>({real:w.real,callHash:blake2AsHex('other'),height:1}));
    await assert.rejects(w.prepare('announce'),/limit/i);
    await assert.rejects(w.prepare('invalid'),/action/i);
});
test('announcement confirmation requires the right event and never means execution',async()=>{
    const w=setup(), success=event('system','ExtrinsicSuccess');
    const {model}=await w.prepare('announce');
    const result=(hash)=>reviewedCallOutcome(model,'finalized',[success,event('proxy','Announced',[w.real,w.delegate,hash])]);
    assert.equal(result(w.callHash).execution,'announced');
    assert.equal(result(w.callHash).executed,false);
    assert.equal(result('0x00').execution,'unverified');
    w.pending();
    for(const mode of ['remove','reject']){
        const r=await w.prepare(mode);
        assert.equal(reviewedCallOutcome(r.model,'finalized',[success]).execution,'cancelled');
    }
    const execute=await w.prepare('execute');
    assert.equal(reviewedCallOutcome(execute.model,'finalized',[success]).executed,false);
    assert.equal(reviewedCallOutcome(execute.model,'finalized',[success,event('proxy','ProxyExecuted',[{isErr:false}])]).executed,true);
});
test('maintenance is direct only and binds the current definitions and both reserves',async()=>{
    const w=setup(), {api,delegate:signer}=w;
    api.query.proxy.proxies=async()=>[w.state.proxies,'2610000000000'];
    w.pending();
    const prepare=(tx,origin)=>prepareCallReview({api,signer,callHex:tx.method.toHex(),origin});
    const remove=api.tx.proxy.removeProxies();
    const r=await prepare(remove);
    assert.equal(r.model.maintenance.count,1);
    assert.equal(r.model.maintenance.reserved,'2610000000000');
    assert.equal(r.model.maintenance.required,'0');
    w.state.proxies[0].delay++;
    await assert.rejects(r.revalidate,/review/i);
    await assert.rejects(prepare(api.tx.utility.batch([remove])),/wrapper|direct/i);
    await assert.rejects(prepare(remove,{kind:'multisig',multisig:w.multisig}),/wrapper|direct/i);
    w.state.held='1';
    const poke=await prepare(api.tx.proxy.pokeDeposit());
    assert.equal(poke.model.maintenance.required,'7200000000000');
    assert.equal(poke.model.maintenance.reserved,'2610000000001');
    w.state.held='2';await assert.rejects(poke.revalidate,/review/i);
});
test('announcement reserve increase must be affordable on every review',async()=>{
    const w=setup(), r=await w.prepare('announce');
    w.api.query.system.account=async()=>({data:{free:'1000000000000',reserved:'0',frozen:'0'}});
    await assert.rejects(r.revalidate,/deposit/i);
});
test('announcement replacement must afford the reserve, network fee and higher tip together',async()=>{
    const w=setup();
    const minimum=BigInt(String(w.api.consts.balances.existentialDeposit));
    const required=minimum+4590000000000n+BigInt(w.state.fee)+100n;
    let free=required;
    w.api.query.system.account=async()=>({data:{free, reserved:0, frozen:0}});
    const review=await prepareCallReview({api:w.api, signer:w.delegate, callHex:w.callHex,
        origin:{kind:'proxy',real:w.real,delegate:w.delegate,mode:'announce',type:'Any'},replacement:{nonce:'5',tip:'100'}});
    free--;
    await assert.rejects(review.revalidate,/deposit and fee/i);
});
