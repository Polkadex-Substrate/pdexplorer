import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {addr,chainFixture,reviewWorld,event} from './helpers/call-review-world.js';
import {maintenanceMotion,verifyMaintenance} from '../lib/treasury-maintenance.js';
import {prepareCallReview,reviewedCallOutcome} from '../lib/call-review.js';
let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>{await chain.disconnect();});
const done={executed:true,finalized:true,finalizedHash:'0x'+'ab'.repeat(32)};
const some=x=>({isSome:true,unwrap:()=>x});
function world(){
    const w=reviewWorld(chain),{api}=w,address=w.pair.address;
    const state={members:[address,addr(1),addr(2),addr(3),addr(4),addr(5),addr(6)],approvals:[7],height:120,
        spend:{amount:'9007199254740993',beneficiary:addr(8),status:'Pending',validFrom:100,expireAt:140},
        local:{value:'123',beneficiary:addr(9)}};
    api.query.council={members:async()=>state.members,proposals:async()=>[]};
    api.query.system.number=async()=>state.height;
    api.query.treasury={
        approvals:async()=>state.approvals,
        spends:async n=>Number(n)===8&&state.spend?some(api.registry.createType('Lookup'+chain.query.treasury.spends.meta.type.asMap.value,state.spend)):{isSome:false},
        proposals:async n=>Number(n)===7?some(state.local):{isSome:false}};
    api.at=async hash=>{state.block=hash;return {runtimeVersion:api.runtimeVersion,query:api.query};};
    const build=(action,args={})=>maintenanceMotion(api,address,{action,id:'8',...args});
    return {...w,state,address,build};
}
test('local spend uses exact PDEX units, 3/5 seats and the approved cap',async()=>{
    const w=world(),args={beneficiary:addr(8),value:'3.000000000001'};
    const {model}=await w.build('spendLocal',args);
    assert.equal(model?.collective.threshold,5);
    assert.equal(model.collective.hex,w.api.tx.treasury.spendLocal('3000000000001',addr(8)).method.toHex());
    await assert.rejects(w.build('spendLocal',{...args,value:'50000.000000000001'}),/cap|referendum/i);
    await assert.rejects(w.build('spendLocal',{...args,value:'1.0000000000001'}),/decimal/i);
    w.state.members.shift();
    await assert.rejects(w.build('spendLocal',args),/member/i);
});
test('remove approval distinguishes local IDs from spend IDs and verifies the live queue',async()=>{
    const w=world(),args={id:'7'};
    const {model}=await w.build('removeApproval',args);
    assert.equal(model?.collective.threshold,4);
    assert.equal(model.beneficiary,addr(9));assert.equal(model.amount,'123');
    assert.equal(model.collective.hex,w.api.tx.treasury.removeApproval(7).method.toHex());
    await assert.rejects(w.build('removeApproval'),/approval/i);
    await assert.rejects(verifyMaintenance(w.api,model,done),/verify/i);
    w.state.approvals=[];
    assert.equal(await verifyMaintenance(w.api,model,done),true);
    assert.equal(w.state.block,done.finalizedHash);
});
test('void accepts pending and failed spends only, with expiry, paid and unknown state guards',async()=>{
    const w=world(),{model}=await w.build('voidSpend');
    assert.equal(model?.amount,'9007199254740993');assert.equal(model.beneficiary,addr(8));
    assert.equal(model.collective.hex,w.api.tx.treasury.voidSpend(8).method.toHex());
    w.state.spend.status='Failed';assert.equal((await w.build('voidSpend')).model.status,'Failed');
    w.state.spend.status={Attempted:null};
    await assert.rejects(w.build('voidSpend'),/paid|attempted/i);
    w.state.spend.status='Pending';w.state.height=141;
    await assert.rejects(w.build('voidSpend'),/expired/i);
    w.state.spend=null;
    await assert.rejects(w.build('voidSpend'),/unavailable/i);
    assert.equal(await verifyMaintenance(w.api,model,done),true);
    await assert.rejects(w.build('payout'),/unsupported/i);
});
test('queued approval links to a motion, does not claim execution and stops on payment changes',async()=>{
    const w=world(),treasury={action:'voidSpend',id:'8'},p=await w.build('voidSpend');
    assert.ok(p.model?.hexOuter);
    const ctx={api:w.api,signer:w.address,callHex:p.model.hexOuter};
    for(const kind of ['proxy','multisig','recovered'])await assert.rejects(prepareCallReview({...ctx,origin:{kind,treasury}}),/direct/i);
    const origin={kind:'direct',treasury};
    await assert.rejects(prepareCallReview({...ctx,origin,callHex:w.callHex}),/changed/i);
    const review=await prepareCallReview({...ctx,origin});
    const motion=p.model.collective;
    const result=reviewedCallOutcome(review.model,'finalized',[event('system','ExtrinsicSuccess'),
        event('council','Proposed',[w.address,17,motion.hash,4])],w.api.registry);
    assert.equal(result.execution,'queued');assert.equal(result.executed,false);
    await assert.rejects(verifyMaintenance(w.api,p.model,result),/verify/i);
    w.state.spend.beneficiary=addr(3);
    await assert.rejects(review.revalidate(),/changed/i);
});
test('immediate local approval requires matching receipt and finalized proposal',async()=>{
    const w=world();w.state.members=[w.address];
    const {model}=await w.build('spendLocal',{value:'0.000000000123',beneficiary:addr(9)});
    assert.ok(model?.hexOuter);
    const result=reviewedCallOutcome({kind:'direct',batches:0,treasury:model,collective:model.collective},'finalized',[
        event('system','ExtrinsicSuccess'),event('council','Executed',[model.collective.hash,{isErr:false}]),
        event('treasury','SpendApproved',[7,123,addr(9)])],w.api.registry);
    assert.equal(result.localId,7);
    assert.equal(await verifyMaintenance(w.api,model,{...result,finalizedHash:done.finalizedHash}),true);
    w.state.local.value='321';
    await assert.rejects(verifyMaintenance(w.api,model,{...result,finalizedHash:done.finalizedHash}),/verify/i);
});

import {Window} from 'happy-dom';
import {mountTreasuryMaintenance} from '../lib/treasury-maintenance-view.js';
test('member can review the exact voided spend and a changed wallet closes the review',async()=>{
    const w=world(),win=new Window({width:320}),root=win.document.body,q=s=>root.querySelector(s);
    let reset,signed=0;
    try{
        const ui=mountTreasuryMaintenance(root,{getContext:w.context,watch:f=>{reset=f;return ()=>{};},
            getSigner:async()=>({signPayload:()=>signed++})});
        const panel=q('details');assert.ok(panel);
        panel.open=true;q('[data-treasury-action]').value='voidSpend';
        q('[data-treasury-action]').dispatchEvent(new win.Event('change'));
        assert.ok(q('[data-treasury-value]').parentElement.hidden);
        q('[data-treasury-id]').value='8';q('[data-treasury-review]').click();
        for(let i=0;i<120&&!q('.call-review');i++)await new Promise(r=>setImmediate(r));
        assert.ok(q('.call-review'),root.textContent);
        const text=q('.call-review').textContent;
        assert.match(text,/Spend #8/);assert.ok(text.includes(addr(8)));
        assert.match(text,/9,?007\.199254740993 PDEX/);
        w.state.revision++;reset();assert.equal(q('.call-review'),null);assert.equal(signed,0);
        ui.destroy();
    }finally{await win.happyDOM.close();}
});
