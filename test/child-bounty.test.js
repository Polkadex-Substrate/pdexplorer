import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {addr,event,reviewWorld,chainFixture} from './helpers/call-review-world.js';
import {childAction,childPage,verifyChild} from '../lib/child-bounty.js';
import {prepareCallReview,reviewedCallOutcome} from '../lib/call-review.js';
import {decodeAddress} from '@polkadot/util-crypto';
import {u8aToHex} from '@polkadot/util';
const unit=1000000000000n,some=x=>({isSome:true,unwrap:()=>x}),none={isSome:false};
const done={executed:true,finalized:true,finalizedHash:'0x'+'ab'.repeat(32)};
let chain;
before(async()=>{chain=await chainFixture();});after(async()=>{await chain.disconnect();});
function world(){
    const w=reviewWorld(chain),{api}=w,address=w.pair.address;
    const state={height:100,parent:{Active:{curator:address,updateDue:110}},child:'Added',deposit:0,
        count:1,fees:0n,fee:0n,parentFunds:100n*unit,childFunds:20n*unit,missing:false};
    const raw=(p,k,v)=>api.registry.createType('Lookup'+chain.query[p][k].meta.type.asMap.value,v);
    const get=async(p,c)=>Number(p)===7&&Number(c)===2&&!state.missing?some(raw('childBounties','childBounties',{
        parentBounty:7,value:20n*unit,fee:state.fee,curatorDeposit:state.deposit,status:state.child})):none;
    api.query.bounties={bounties:async()=>some(raw('bounties','bounties',{proposer:addr(8),value:120n*unit,
        fee:5n*unit,curatorDeposit:unit,bond:0,status:state.parent}))};
    api.query.childBounties={childBounties:Object.assign(get,{entriesPaged:async opts=>{
        state.opts=opts;return state.missing?[]:[[{args:[7,2]},await get(7,2)]];
    }}),parentTotalChildBounties:async()=>3,parentChildBounties:async()=>state.count,childrenCuratorFees:async()=>state.fees,
        childBountyDescriptionsV1:async()=>some(api.registry.createType('Bytes','0x446f6373'))};
    api.query.system.number=async()=>state.height;
    api.query.system.account=async a=>{
        const key=u8aToHex(decodeAddress(a));
        const free=key.startsWith('0x6d6f646c70792f747273727908627407000000')?state.parentFunds:
            key.startsWith('0x6d6f646c70792f74727372790863620700000002000000')?state.childFunds:500n*unit;
        const credits=state.credits?.get(a)??0n;
        return {data:{free:free+credits,reserved:state.deposit,frozen:0}};
    };
    api.rpc.chain.getFinalizedHead=async()=>done.finalizedHash;
    api.at=async hash=>{state.at=hash;return {runtimeVersion:api.runtimeVersion,query:api.query};};
    const build=(action,opts={},actor=address)=>childAction(api,actor,{action,parent:7,id:2,...opts});
    return {...w,address,state,build};
}
test('list scopes the finalized child map to one parent and reads spendable accounts',async()=>{
    const w=world(),page=await childPage(w.api,7);
    assert.equal(page.rows?.length,1);assert.deepEqual(w.state.opts.args,[7]);assert.ok(w.state.opts.pageSize<=10);
    assert.equal(page.rows[0].description,'Docs');assert.equal(page.rows[0].funds,String(20n*unit));
    assert.equal(page.parent.funds,String(100n*unit));assert.equal(page.parent.count,1);assert.equal(w.state.at,done.finalizedHash);
});
test('add and assignment require active parent curator and affordable value and fee',async()=>{
    const w=world(),args={value:'5',description:'Docs'};
    const {model}=await w.build('add',args);
    assert.equal(model?.hexOuter,w.api.tx.childBounties.addChildBounty(7,String(5n*unit),'0x446f6373').method.toHex());
    assert.equal(model.id,3);
    await assert.rejects(w.build('add',{...args,value:'100'}),/balance|minimum/i);
    await assert.rejects(w.build('add',args,addr(9)),/parent curator/i);
    await assert.rejects(w.build('add',{...args,value:'0.1'}),/minimum/i);
    const assign={target:addr(9),fee:'1'};
    assert.equal((await w.build('propose',assign)).model.hexOuter,w.api.tx.childBounties.proposeCurator(7,2,addr(9),String(unit)).method.toHex());
    await assert.rejects(w.build('propose',{...assign,fee:'20'}),/fee/i);
    w.state.parent='Funded';await assert.rejects(w.build('propose',assign),/active/i);
});
test('deposit exemption, curator withdrawal, expiry slashing and safe award',async()=>{
    const w=world();w.state.child={CuratorProposed:{curator:w.address}};w.state.fee=unit;
    assert.equal((await w.build('accept')).model?.reserve,'0');
    w.state.child={CuratorProposed:{curator:addr(4)}};
    await assert.rejects(w.build('accept'),/curator/i);
    assert.ok(BigInt((await w.build('accept',{},addr(4))).model.reserve)>0n);
    w.state.child={Active:{curator:addr(4)}};w.state.deposit=unit;
    assert.equal((await w.build('unassign',{},addr(4))).model.release,String(unit));
    await assert.rejects(w.build('unassign',{},addr(9)),/expired|curator/i);
    w.state.height=111;
    assert.equal((await w.build('unassign',{},addr(9))).model.slash,String(unit));
    assert.equal((await w.build('award',{target:addr(6)},addr(4))).model.target,addr(6));
    await assert.rejects(w.build('award',{target:addr(6)},addr(7)),/curator/i);
});
test('unlock, paid receipt, balances and counters protect against duplicate and false claims',async()=>{
    const w=world();w.state.child={PendingPayout:{curator:addr(8),beneficiary:addr(2),unlockAt:100}};
    w.state.fee=unit;w.state.fees=unit;
    const {model}=await w.build('claim');assert.equal(model?.payout,String(19n*unit));
    const review={kind:'direct',batches:0,child:model};
    const events=[event('system','ExtrinsicSuccess')];
    assert.equal(reviewedCallOutcome(review,'finalized',events,w.api.registry).executed,false);
    events.push(event('childBounties','Claimed',[7,2,model.payout,addr(2)]));
    assert.equal(reviewedCallOutcome(review,'finalized',events,w.api.registry).executed,true);
    await assert.rejects(w.build('close'),/pending|payout/i);
    w.state.height=99;await assert.rejects(w.build('claim'),/100|unlock/i);
    await assert.rejects(verifyChild(w.api,model,done),/verify/i);
    w.state.missing=true;w.state.count=0;w.state.childFunds=0n;
    w.state.credits=new Map([[addr(8),unit],[addr(2),19n*unit]]);
    assert.equal((await verifyChild(w.api,model,done)).count,0);
    await assert.rejects(w.build('claim'),/unavailable|found/i);
});
test('close returns the remaining balance, binds exact parent and aborts on state changes',async()=>{
    const w=world(),child={action:'close',parent:7,id:2},p=await w.build('close');
    assert.equal(p.model?.returned,String(w.state.childFunds));
    const ctx={api:w.api,signer:w.address,callHex:p.model.hexOuter};
    for(const kind of ['proxy','multisig','recovered'])await assert.rejects(prepareCallReview({...ctx,origin:{kind,child}}),/direct/i);
    const review=await prepareCallReview({...ctx,origin:{kind:'direct',child}});
    w.state.childFunds++;await assert.rejects(review.revalidate(),/changed/i);
    w.state.childFunds=0n;w.state.missing=true;w.state.count=0;
    await assert.rejects(verifyChild(w.api,p.model,done),/verify/i);
    w.state.parentFunds+=20n*unit;
    assert.equal((await verifyChild(w.api,p.model,done)).funds,String(120n*unit));
});

import {Window} from 'happy-dom';
import {mountChildren} from '../lib/child-bounty-view.js';
test('parent disclosure renders the child, explains closure and drops stale reviews',async()=>{
    const w=world(),win=new Window({width:320}),root=win.document.body,q=s=>root.querySelector(s);
    let reset,signed=0;
    async function wait(s){
        for(let i=0;i<100&&!q(s);i++)await new Promise(r=>setImmediate(r));
        assert.ok(q(s),root.textContent);
    }
    try{
        mountChildren(root,7,{getContext:w.context,watch:f=>{reset=f;},getSigner:async()=>({signPayload:()=>signed++})});
        const panel=q('details');assert.ok(panel);
        panel.open=true;panel.dispatchEvent(new win.Event('toggle'));
        await wait('option[value="2"]');
        assert.match(root.textContent,/Docs/);assert.match(root.textContent,/20 PDEX/);
        const select=q('[data-child-action]');select.value='close';select.dispatchEvent(new win.Event('change'));
        q('[data-child-review]').click();await wait('.call-review');
        assert.match(q('.call-review').textContent,/return to parent/i);
        assert.ok(q('[data-child-ack]'));
        w.state.revision++;reset();assert.equal(q('.call-review'),null);assert.equal(signed,0);
    }finally{await win.happyDOM.close();}
});

test('a curator deposit is only confirmed after its reserve changes, and a paid child must credit both destinations',async()=>{
    const w=world(),curator=addr(9),beneficiary=addr(2);
    const old=w.api.query.system.account;
    let reserved=0n,paid=false;
    w.api.query.system.account=async address=>{
        const {data}=await old(address);
        if(address===curator){data.reserved=reserved;if(paid)data.free+=unit+w.state.deposit;}
        if(address===beneficiary&&paid)data.free+=19n*unit;
        return {data};
    };
    w.state.fee=unit;w.state.fees=unit;w.state.child={CuratorProposed:{curator}};
    const accepted=await w.build('accept',{},curator);
    w.state.child={Active:{curator}};w.state.deposit=BigInt(accepted.model.reserve);
    await assert.rejects(verifyChild(w.api,accepted.model,done),/verify/i);
    reserved=w.state.deposit;
    assert.equal((await verifyChild(w.api,accepted.model,done)).count,1);
    w.state.child={PendingPayout:{curator,beneficiary,unlockAt:100}};
    const claim=await w.build('claim');
    w.state.missing=true;w.state.count=0;w.state.childFunds=0n;reserved=0n;
    await assert.rejects(verifyChild(w.api,claim.model,done),/verify/i);
    paid=true;
    assert.equal((await verifyChild(w.api,claim.model,done)).count,0);
});
