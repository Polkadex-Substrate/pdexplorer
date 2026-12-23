import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {chainFixture,reviewWorld,addr,event} from './helpers/call-review-world.js';
import {prepareCallReview,reviewedCallOutcome} from '../lib/call-review.js';
import {readAttempt,prepareAttempt,verifyAttempt} from '../lib/recovery-attempt.js';
import {submitReviewedCall} from '../lib/reviewed-call-submit.js';

let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>chain.disconnect());
const deposit='5000000000000',lost=addr(2),other=addr(3);
function world(){
    const w=reviewWorld(chain),{api,state}=w;
    const codec=(name,value)=>{
        const t=chain.query.recovery[name].creator.meta.type.asMap.value;
        return api.registry.createType('Option<Lookup'+t+'>',value);
    };
    state.config={friends:[addr(4),addr(5)],threshold:2,delayPeriod:50,deposit};
    state.attempt={created:206,deposit,friends:[addr(4),addr(5)]};
    const input={lost,rescuer:state.address};
    api.query.recovery={
        recoverable:async owner=>codec('recoverable',owner===lost?state.config:null),
        activeRecoveries:async(owner,rescuer)=>codec('activeRecoveries',owner===lost&&rescuer===input.rescuer?state.attempt:null),
        proxy:async who=>codec('proxy',who===input.rescuer?state.grant:null)
    };
    api.rpc.chain.getFinalizedHead=async()=>'0x'+'42'.repeat(32);
    api.at=async()=>api;
    return {...w,input,build:(action,signer=state.address)=>prepareAttempt(api,signer,{...input,action})};
}
test('claim requires both delay and threshold and cannot replace another grant',async()=>{
    const w=world();
    const info=await readAttempt(w.api,w.state.address,w.input);
    assert.equal(info?.eligible,256);
    assert.deepEqual(info.actions,['claim']);
    const granted=await w.build('claim');
    assert.equal(granted.tx.method.toHex(),w.api.tx.recovery.claimRecovery(lost).method.toHex());
    assert.equal(await verifyAttempt(w.api,granted.model),false);
    w.state.grant=lost;
    assert.equal(await verifyAttempt(w.api,granted.model),true);
    w.state.grant=other;await assert.rejects(w.build('claim'));
    w.state.grant=null;w.state.height=255;await assert.rejects(w.build('claim'));
    w.state.height++;w.state.attempt.friends.pop();await assert.rejects(w.build('claim'));
});
test('reserve and close identify the actual deposit beneficiary, cancel only removes access',async()=>{
    const w=world(),active=w.state.attempt;
    w.state.attempt=null;
    const start=await w.build('initiate');
    assert.equal(start?.model.deposit,deposit);
    assert.equal(start.model.beneficiary,lost);
    await assert.rejects(w.build('initiate',other));
    w.state.attempt=active;
    assert.equal(await verifyAttempt(w.api,start.model),true);
    await assert.rejects(w.build('initiate'));
    await assert.rejects(w.build('close'));
    const close=await w.build('close',lost);
    assert.equal(close.tx.method.toHex(),w.api.tx.recovery.closeRecovery(w.input.rescuer).method.toHex());
    assert.equal(close.model.beneficiary,lost);
    w.state.grant=lost;
    await assert.rejects(w.build('cancel',lost));
    w.state.attempt=null;
    assert.equal(await verifyAttempt(w.api,close.model),true);
    w.state.config=null;
    const cancel=await w.build('cancel');
    assert.equal(cancel.tx.method.toHex(),w.api.tx.recovery.cancelRecovered(lost).method.toHex());
    assert.equal(await verifyAttempt(w.api,cancel.model),false);
    w.state.grant=null;
    assert.equal(await verifyAttempt(w.api,cancel.model),true);
});
test('vouch binds the exact guardian and prevents stale approval',async()=>{
    const w=world();w.state.attempt.friends.pop();
    await assert.rejects(w.build('vouch',other));await assert.rejects(w.build('vouch',addr(4)));
    const vouch=await w.build('vouch',addr(5));
    assert.equal(vouch?.tx.method.toHex(),w.api.tx.recovery.vouchRecovery(lost,w.input.rescuer).method.toHex());
    const review=await prepareCallReview({api:w.api,signer:addr(5),callHex:vouch.model.hex,
        origin:{kind:'direct',attempt:{...w.input,action:'vouch'}}});
    assert.equal(review.model.attempt.signer,addr(5));
    w.state.height++;await review.revalidate();
    w.state.attempt.friends.push(addr(5));
    await assert.rejects(review.revalidate);
    assert.equal(await verifyAttempt(w.api,vouch.model),true);
});
test('fee and reserve must be affordable together',async()=>{
    const w=world();w.state.attempt=null;
    w.api.query.system.account=async()=>({data:{free:String(BigInt(deposit)+BigInt(String(w.api.consts.balances.existentialDeposit))),reserved:0,frozen:0}});
    await assert.rejects(w.build('initiate'),/deposit/);
});
test('recovered execution is distinct from the fee payer and preserves inner outcome checks',async()=>{
    const w=world(),request={api:w.api,signer:w.state.address,callHex:w.callHex,origin:{kind:'recovered',lost}};
    await assert.rejects(prepareCallReview(request));
    w.state.grant=lost;
    const review=await prepareCallReview(request);
    assert.equal(review.model.executionAccount,lost);
    assert.equal(review.model.signer,w.state.address);
    assert.equal(review.model.outerHex,w.api.tx.recovery.asRecovered(lost,w.api.registry.createType('Call',w.callHex)).method.toHex());
    await assert.rejects(prepareCallReview({...request,callHex:review.model.outerHex}));
    assert.equal(reviewedCallOutcome(review.model,'finalized',[event('system','ExtrinsicFailed')],w.api.registry).executed,false);
    const batch=w.api.tx.utility.batch([w.api.registry.createType('Call',w.callHex)]);
    const group=await prepareCallReview({...request,callHex:batch.method.toHex()});
    assert.equal(reviewedCallOutcome(group.model,'finalized',[event('system','ExtrinsicSuccess')],w.api.registry).executed,false);
    w.state.grant=other;await assert.rejects(review.revalidate);
});
test('revoked during wallet confirmation never submits',async()=>{
    const w=world();w.state.grant=lost;
    let asked=0;
    try{
        await submitReviewedCall({getContext:w.context,callHex:w.callHex,origin:{kind:'recovered',lost},confirm:async()=>true,
            signer:{signPayload:async p=>{asked++;w.state.grant=null;
                return {signature:w.api.registry.createType('ExtrinsicPayload',p,{version:4}).sign(w.pair).signature};}}});
        assert.equal(asked,1);
        assert.equal(w.submitted.length,0);
    }finally{w.drop();}
});
test('lookup shows live progress and only the eligible action, clearing review on edit',async()=>{
    const {Window}=await import('happy-dom');
    const {mountRecovery}=await import('../lib/recovery-view.js');
    const win=new Window({width:320}),root=win.document.body,w=world();
    const q=s=>root.querySelector(s);
    let asked=0;
    w.api.query.recovery.activeRecoveries.entries=async()=>[];
    const ui=mountRecovery(root,{getContext:w.context,getSigner:async()=>({signPayload:()=>{asked++;}}),watch:()=>()=>{}});
    const wait=async selector=>{
        for(let i=0;i<50 && !q(selector);i++)await new Promise(resolve=>setTimeout(resolve,20));
        assert.ok(q(selector),root.textContent.slice(0,280));return q(selector);
    };
    try {
        assert.ok(q('[data-attempt-panel]'));
        q('summary').click();
        await new Promise(resolve=>setTimeout(resolve,20));
        q('[data-attempt-panel]').open=true;
        q('[data-lost]').value=lost;
        q('[data-rescuer]').value=w.state.address;
        q('[data-check-attempt]').click();
        const claim=await wait('[data-attempt-action="claim"]');
        assert.match(q('[data-attempt-state]').textContent,/2 of 2/);
        assert.match(q('[data-attempt-state]').textContent,/256/);
        assert.equal(q('[data-attempt-action="close"]'),null);
        claim.click();
        const review=await wait('.call-review');
        assert.match(review.textContent,/Claim access/);
        assert.match(review.textContent,/5 PDEX/);
        q('[data-lost]').dispatchEvent(new win.Event('input',{bubbles:true}));
        assert.equal(q('.call-review'),null);assert.equal(asked,0);
    } finally {ui.destroy();w.drop();await win.happyDOM.close();}
});
