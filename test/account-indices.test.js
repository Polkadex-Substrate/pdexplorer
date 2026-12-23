import {encodeAddress} from '@polkadot/util-crypto';
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {chainFixture,reviewWorld,addr} from './helpers/call-review-world.js';
import {indexPage,indexInfo,prepareIndex,verifyIndex} from '../lib/account-indices.js';
import {prepareCallReview} from '../lib/call-review.js';
import {submitReviewedCall} from '../lib/reviewed-call-submit.js';
let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>{await chain.disconnect();});
const some=v=>({isSome:true,unwrap:()=>v}),none={isSome:false},deposit='1000000000000';
function world(){
    const w=reviewWorld(chain),{api}=w,owner=w.pair.address;
    const items=new Map([[42,[owner,deposit,false]],[43,[addr(8),'0',true]],[44,[owner,'1',false]]]);
    const state={};
    api.query.indices={accounts:Object.assign(async n=>items.has(n)?some(items.get(n)):none,{entriesPaged:async options=>{
        state.options=options;
        return [...items].map(([n,value])=>[{args:[n],toHex:()=>'0x'+n},some(value)]);
    }})};
    api.rpc.chain.getFinalizedHead=async()=>'0x'+'aa'.repeat(32);
    api.at=async hash=>{state.block=hash;return {runtimeVersion:api.runtimeVersion,query:api.query};};
    return {...w,state,owner,items,build:(action,opts)=>prepareIndex(api,owner,{action,index:'42',...opts})};
}
test('owned records are read in bounded finalized pages and resolve Index without confusing AccountId',async()=>{
    const w=world();
    const page=await indexPage(w.api,w.owner);
    assert.deepEqual(page.rows.map(x=>x.index),[42,44]);assert.ok(w.state.options.pageSize<=100);
    assert.equal(w.state.block,page.block);
    const details=await indexInfo(w.api,'42');
    assert.equal(details.owner,w.owner);
    assert.equal(details.encoded,'0x01a8');assert.equal(details.amount,deposit);
    for(const raw of ['','1.2','-1','4294967296'])await assert.rejects(indexInfo(w.api,raw),/index/i);
});
test('available claim, occupied or permanent state, deposit maintenance and insufficient funds',async()=>{
    const w=world();
    assert.equal((await w.build('claim',{index:'0'})).model.after?.amount,deposit);
    await assert.rejects(w.build('claim'),/occupied|assigned/i);
    await assert.rejects(w.build('free',{index:43}),/permanent|owner/i);
    await assert.rejects(w.build('forceTransfer'),/root|unsupported/i);
    await assert.rejects(w.build('adjust'),/current|unchanged/);
    const adjust=await w.build('adjust',{index:44});
    assert.equal(adjust.tx.method.toHex(),w.api.tx.indices.pokeDeposit(44).method.toHex());
    assert.equal(adjust.model.reserve,'999999999999');
    w.api.query.system.account=async()=>({data:{free:deposit,reserved:0,frozen:0}});
    await assert.rejects(w.build('claim',{index:12}),/balance/);
});
test('transfer resolves another index into an explicit account, moves the reserve, and rejects stale mappings',async()=>{
    const w=world(),indices={action:'transfer',index:42,target:'43'};
    const p=await w.build('transfer',indices);
    assert.equal(p.model.after?.owner,addr(8));
    assert.equal(p.tx.method.toHex(),w.api.tx.indices.transfer(addr(8),42).method.toHex());
    const ctx={api:w.api,signer:w.owner,callHex:p.tx.method.toHex(),origin:{kind:'direct',indices}};
    const review=await prepareCallReview(ctx);
    for(const kind of ['proxy','multisig','recovered'])await assert.rejects(prepareCallReview({...ctx,origin:{kind,indices}}),/direct/);
    await assert.rejects(prepareCallReview({...ctx,callHex:w.callHex}),/changed/i);
    assert.equal((await w.build('transfer',{target:addr(8)})).model.after.owner,addr(8));
    await assert.rejects(w.build('transfer',{target:encodeAddress(new Uint8Array(32).fill(8),42)}),/network|Polkadex/);
    w.items.get(43)[0]=addr(9);
    await assert.rejects(review.revalidate(),/changed/i);
    await assert.rejects(w.build('transfer',{target:'88'}),/unassigned/i);
    await assert.rejects(w.build('transfer',{target:w.owner}),/different/);
});
test('freeze burns the deposit permanently, free releases it and finalized storage must agree',async()=>{
    const w=world(),p=await w.build('freeze');
    assert.equal(p.model.after?.permanent,true);assert.equal(p.model.after.amount,'0');
    const done={finalized:true,executed:true,finalizedHash:'0x'+'cc'.repeat(32)};
    await assert.rejects(verifyIndex(w.api,p.model,done),/verify/i);
    const free=await w.build('free');
    assert.equal(free.tx.method.toHex(),w.api.tx.indices.free(42).method.toHex());
    w.items.set(42,[w.owner,'0',true]);
    await assert.rejects(w.build('free'),/permanent/i);
    assert.equal(await verifyIndex(w.api,p.model,done),true);
    w.items.delete(42);
    assert.equal(await verifyIndex(w.api,free.model,done),true);
    assert.equal(w.state.block,done.finalizedHash);
});
test('ownership lost during wallet signing cancels submission',async()=>{
    const w=world(),indices={action:'free',index:42};
    let signed=0;
    const result=await submitReviewedCall({getContext:w.context,origin:{kind:'direct',indices},
        callHex:w.api.tx.indices.free(42).method.toHex(),confirm:async()=>true,
        signer:{signPayload:async p=>{
            signed++;w.items.get(42)[0]=addr(5);
            return {id:1,signature:w.api.registry.createType('ExtrinsicPayload',p,{version:p.version}).sign(w.pair).signature};
        }}});
    assert.equal(signed,1);
    assert.equal(w.submitted.length,0);assert.match(result.error,/owner|changed/i);
});

import {Window} from 'happy-dom';
import {mountIndices} from '../lib/account-indices-view.js';
import {readFileSync} from 'node:fs';
test('owned index lookup gates irreversible freeze and cancels it on wallet changes',async()=>{
    const w=world(),win=new Window({width:320}),root=win.document.body,q=s=>root.querySelector(s);
    let reset,signed=0;
    const ui=mountIndices(root,{getContext:w.context,getSigner:async()=>({signPayload:()=>signed++}),watch:f=>{reset=f;return ()=>{};}});
    const wait=async s=>{
        for(let i=0;i<80&&!q(s);i++)await new Promise(r=>setImmediate(r));
        assert.ok(q(s),root.textContent);
    };
    try{
        const panel=q('[data-indices]');
        assert.ok(panel);panel.open=true;panel.dispatchEvent(new win.Event('toggle'));
        await wait('[data-owned-index="42"]');
        assert.equal(q('[data-owned-index="43"]'),null);
        q('[data-owned-index="42"]').click();
        await wait('option[value="freeze"]');
        q('[data-index-action]').value='freeze';
        q('[data-index-action]').dispatchEvent(new win.Event('change',{bubbles:true}));
        q('[data-index-review]').click();
        await wait('.call-review');
        assert.match(q('.call-review').textContent,/permanent/i);
        assert.match(q('.call-review').textContent,/forfeit.*1 PDEX/i);
        q('.call-review input[type=checkbox]').click();
        assert.ok(q('[data-review-confirm]').disabled);
        q('[data-index-ack]').click();
        assert.equal(q('[data-review-confirm]').disabled,false);
        w.state.revision++;reset();
        assert.equal(q('.call-review'),null);
        assert.equal(signed,0);
        assert.ok(readFileSync(new URL('../lib/wallet-advanced-view.js',import.meta.url),'utf8').includes('wallet-indices'));
    }finally{ui?.destroy();await win.happyDOM.close();}
});

test('a delayed opening toggle preserves the first lookup but closing clears it',async()=>{
    const w=world(),win=new Window(),root=win.document.body,q=s=>root.querySelector(s);
    const ui=mountIndices(root,{getContext:w.context,watch:()=>()=>{}});
    try{
        const panel=q('[data-indices]'),number=q('[data-index-number]'),status=q('[data-index-status]');
        panel.open=true;
        number.value='4294967296';
        q('[data-index-lookup]').dispatchEvent(new win.Event('submit',{cancelable:true}));
        await new Promise(resolve=>setImmediate(resolve));
        assert.match(status.textContent,/4294967295/);
        panel.dispatchEvent(new win.Event('toggle'));
        assert.match(status.textContent,/4294967295/);
        assert.equal(number.value,'4294967296');
        panel.open=false;
        panel.dispatchEvent(new win.Event('toggle'));
        assert.equal(number.value,'');
        assert.equal(status.textContent,'');
    }finally{ui.destroy();await win.happyDOM.close();}
});
