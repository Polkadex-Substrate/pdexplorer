import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {addr,chainFixture,reviewWorld,event} from './helpers/call-review-world.js';
import {prepareStaking,verifyStaking,slashWindow} from '../lib/staking-maintenance.js';
import {prepareCallReview,reviewedCallOutcome} from '../lib/call-review.js';
let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>{await chain.disconnect();});
const done={executed:true,finalized:true,finalizedHash:'0x'+'cd'.repeat(32)};
const opt=x=>x==null?{isSome:false}:{isSome:true,unwrap:()=>x};
function world(){
    const w=reviewWorld(chain),api=w.api,who=w.pair.address;
    const s={stash:who,controller:who,total:1234567891234n,active:1,targets:[who],payee:{type:'Stash'},
        keys:'0x1234',queued:[],activeSet:[],intent:0,locks:[],members:[who,addr(4),addr(5),addr(6),addr(7)],
        deferred:[{validator:addr(3),own:'123',others:[[addr(9),'11']]}]};
    api.query.session={validators:async()=>s.activeSet,queuedKeys:async()=>s.queued,nextKeys:async()=>opt(s.keys)};
    api.query.balances={locks:async()=>s.locks};
    api.query.council={members:async()=>s.members,proposals:async()=>[]};
    api.query.staking={
        bonded:async a=>opt(String(a)===s.stash?s.controller:null),
        ledger:async a=>opt(String(a)===s.controller?{stash:s.stash,total:s.total,active:s.active}:null),
        nominators:async a=>opt(String(a)===addr(2)?{targets:s.targets}:null),
        payee:async()=>opt(s.payee),virtualStakers:async()=>opt(null),
        validators:Object.assign(async()=>({commission:0}),{size:async()=>s.intent}),
        minCommission:async()=>5,chillThreshold:async()=>opt(80),counterForValidators:async()=>9,
        maxValidatorsCount:async()=>opt(10),minValidatorBond:async()=>2,
        slashingSpans:async()=>opt({prior:[3,4]}),activeEra:async()=>opt({index:90}),
        unappliedSlashes:async n=>Number(n)===95?s.deferred:[]};
    api.rpc.chain.getFinalizedHead=async()=>100;
    api.rpc.chain.getHeader=async hash=>({number:hash,parentHash:hash-1});
    api.rpc.chain.getBlockHash=async n=>n;
    api.at=async hash=>({query:{...api.query,system:{...api.query.system,events:async()=>{
        if(hash===98)throw new Error('pruned');
        return hash===99?[event('staking','Slashed',[who,'789']),event('staking','SlashReported',[addr(8),3,88]),
            event('offences','Offence',['0x01','0x02']),event('system','ExtrinsicSuccess')]:[];
    }}}});
    return {...w,who,s,build:(action,extra={})=>prepareStaking(api,who,{action,...extra})};
}
test('kick binds the controller, nominated stash, exact bytes, receipt and finalized state',async()=>{
    const w=world(),{s,api,who}=w;
    s.stash=addr(6);s.targets=[s.stash];s.intent=1;
    const staking={action:'kick',target:addr(2)},p=await w.build('kick',staking);
    assert.equal(p.model?.hexOuter,api.tx.staking.kick([addr(2)]).method.toHex());
    assert.equal(p.model.fee,'123');assert.equal(p.model.stash,s.stash);
    const ctx={api,signer:who,callHex:p.model.hexOuter};
    for(const kind of ['proxy','multisig','recovered'])await assert.rejects(prepareCallReview({...ctx,origin:{kind,staking}}),/direct/i);
    const origin={kind:'direct',staking};
    await assert.rejects(prepareCallReview({...ctx,origin,callHex:w.callHex}),/changed/i);
    const review=await prepareCallReview({...ctx,origin});
    const result=a=>reviewedCallOutcome(review.model,'finalized',[event('system','ExtrinsicSuccess'),
        event('staking','Kicked',[a,s.stash])],api.registry);
    assert.equal(result(who).executed,false);assert.equal(result(addr(2)).executed,true);
    await assert.rejects(verifyStaking(api,p.model,done),/verify/i);
    s.targets=[];
    await assert.rejects(review.revalidate(),/nominat|changed/i);
    assert.equal(await verifyStaking(api,p.model,done),true);
});
test('retirement requires registered keys and rejects active, queued or waiting validators',async()=>{
    const w=world(),{s,api,who}=w;
    const {model}=await w.build('purgeKeys');
    assert.equal(model?.hexOuter,api.tx.session.purgeKeys().method.toHex());
    s.activeSet=[who];await assert.rejects(w.build('purgeKeys'),/active/i);
    s.activeSet=[];s.queued=[[who,{}]];await assert.rejects(w.build('purgeKeys'),/queued/i);
    s.queued=[];s.intent=1;await assert.rejects(w.build('purgeKeys'),/chill/i);
    s.intent=0;s.keys=null;await assert.rejects(w.build('purgeKeys'),/key/i);
    assert.equal(await verifyStaking(api,model,done),true);
});
test('controller payees must migrate before pairing to stash, with no overwrite',async()=>{
    const w=world(),{s,api}=w;
    await assert.rejects(w.build('setController'),/already/i);
    s.controller=addr(4);s.payee={type:'Controller'};
    await assert.rejects(w.build('setController'),/payee/i);
    const {model}=await w.build('updatePayee');
    assert.equal(model.hexOuter,api.tx.staking.updatePayee(s.controller).method.toHex());
    s.payee={type:'Account',asAccount:s.controller};
    assert.equal(await verifyStaking(api,model,done),true);
    const pair=await w.build('setController');
    assert.equal(pair.model.hexOuter,api.tx.staking.setController().method.toHex());
    const ledger=api.query.staking.ledger;
    api.query.staking.ledger=async a=>String(a)===w.who?opt({stash:addr(8)}):ledger(a);
    await assert.rejects(w.build('setController'),/ledger/i);
});
test('only bonded legacy locks migrate here, only dust can be reaped with exact spans',async()=>{
    const w=world(),{s,api,who}=w;
    await assert.rejects(w.build('migrateCurrency'),/lock/i);
    s.locks=[{id:'staking ',amount:99}];
    assert.equal((await w.build('migrateCurrency')).model.hexOuter,api.tx.staking.migrateCurrency(who).method.toHex());
    await assert.rejects(w.build('reapStash',{target:who}),/funded/i);
    s.total=0n;
    assert.equal((await w.build('reapStash',{target:who})).model.hexOuter,api.tx.staking.reapStash(who,3).method.toHex());
    await assert.rejects(w.build('restoreLedger'),/unsupported/i);
});
test('other stakers require real minimum commission or capacity conditions',async()=>{
    const w=world(),{s,api}=w;
    const target=s.stash=addr(8);s.controller=addr(7);s.intent=1;
    assert.equal((await w.build('forceApplyMinCommission',{target})).model.hexOuter,api.tx.staking.forceApplyMinCommission(target).method.toHex());
    assert.equal((await w.build('chillOther',{target})).model.hexOuter,api.tx.staking.chillOther(target).method.toHex());
    api.query.staking.counterForValidators=async()=>8;
    await assert.rejects(w.build('chillOther',{target}),/threshold/i);
});
test('bounded finalized history separates reports, actual debits, offences, pruned blocks and pending slashes',async()=>{
    const {api,who}=world(),r=await slashWindow(api,'95','');
    assert.equal(r.deferred?.[0].others[0].account,addr(9));assert.equal(r.deferred[0].own,'123');
    assert.equal(r.from,89);assert.equal(r.to,100);assert.deepEqual(r.missing,[98]);
    assert.deepEqual(r.events.map(x=>x.kind),['Slashed','SlashReported','Offence']);
    assert.equal(r.events[0].account,who);assert.equal(r.events[0].amount,'789');assert.equal(r.events[0].block,99);
    assert.equal(r.events[1].era,88);assert.equal(r.events[2].account,undefined);
    await assert.rejects(slashWindow(api,'-1',''),/era/i);
    await assert.rejects(slashWindow(api,'95','101'),/finalized/i);
});
test('cancellation binds validator and amount to a live slash index and a three-quarters motion',async()=>{
    const w=world(),{s,api}=w,staking={action:'cancelDeferredSlash',era:95,index:0};
    const {model}=await w.build(staking.action,staking);
    assert.equal(model?.collective.threshold,4);
    assert.equal(model.collective.hex,api.tx.staking.cancelDeferredSlash(95,[0]).method.toHex());
    const review=await prepareCallReview({api,signer:w.who,callHex:model.hexOuter,origin:{kind:'direct',staking}});
    assert.equal(review.model.collective.hash,model.collective.hash);
    s.deferred[0].own='456';
    await assert.rejects(review.revalidate(),/changed/i);
    s.members.shift();await assert.rejects(w.build(staking.action,staking),/member/i);
});

import {Window} from 'happy-dom';
import {mountStakingTools} from '../lib/staking-maintenance-view.js';
import {confirmCallReview} from '../lib/call-review-view.js';
test('retirement needs explicit approval and the full review is cleared on abort',async()=>{
    const w=world(),win=new Window(),root=win.document.body,controller=new AbortController();
    try{
        const {model}=await w.build('purgeKeys');
        const prepared=await prepareCallReview({api:w.api,signer:w.who,callHex:model.hexOuter,origin:{kind:'direct',staking:{action:'purgeKeys'}}});
        const decision=confirmCallReview(root,{...prepared.model,tip:'0',nonce:'1',era:'0x00',validUntil:'128',payload:{genesisHash:String(w.api.genesisHash),specVersion:394,transactionVersion:3}},{signal:controller.signal});
        assert.match(root.textContent,/remove my session keys/i);
        const boxes=root.querySelectorAll('input[type=checkbox]');
        boxes[0].click();assert.equal(root.querySelector('[data-review-confirm]').disabled,true);
        boxes[1].click();assert.equal(root.querySelector('[data-review-confirm]').disabled,false);
        controller.abort();assert.equal(await decision,false);
        assert.equal(root.querySelector('[data-review-confirm]'),null);
    }finally{controller.abort();await win.happyDOM.close();}
});
test('review is invalidated during signer lookup and history clears on account or network change',async()=>{
    const w=world(),win=new Window(),root=win.document.body;
    let reset,release,started;
    const looking=new Promise(resolve=>{started=resolve;});
    try{
        const ui=mountStakingTools(root,{getContext:()=>({api:w.api,address:w.who}),
            watch:fn=>{reset=fn;return ()=>{};},getSigner:()=>new Promise(resolve=>{release=resolve;started();})});
        const el=k=>root.querySelector('[data-stake-'+k+']');
        assert.ok(el('action'));
        el('panel').open=true;el('action').value='purgeKeys';el('action').dispatchEvent(new win.Event('change'));
        const reviewing=el('review').onclick();
        await looking;reset();release({});await reviewing;
        assert.equal(root.querySelector('[data-review-confirm]'),null);
        el('history').open=true;el('era').value='95';
        await el('load').onclick();
        assert.match(el('rows').textContent,/Slashed/);assert.match(el('rows').textContent,/Offence/);
        assert.match(el('rows').textContent,/98/);assert.match(el('rows').textContent,/Council/);
        reset();assert.equal(el('rows').textContent,'');
        ui.destroy();assert.equal(root.textContent,'');
    }finally{await win.happyDOM.close();}
});
