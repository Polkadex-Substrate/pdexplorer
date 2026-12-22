import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {chainFixture,reviewWorld,addr,event} from './helpers/call-review-world.js';
import {prepareCallReview,reviewedCallOutcome} from '../lib/call-review.js';
import {collectiveProposal} from '../lib/collective-proposal.js';
let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>{await chain.disconnect();});
const none={isSome:false},some=value=>({isSome:true,unwrap:()=>value});
const hash='0x'+'11'.repeat(32);
function world(){
    const w=reviewWorld(chain),{api,pair}=w,address=pair.address;
    const seats=[address,addr(3),addr(5),addr(6)];
    const state={seats,active:[],cost:none,proposal:none};
    const collective={members:async()=>state.seats,proposals:async()=>state.active,
        costOf:async()=>state.cost,proposalOf:async()=>state.proposal};
    Object.assign(api.query,{council:collective,technicalCommittee:collective,
        technicalMembership:{members:async()=>state.seats,prime:async()=>none}});
    const input={body:'council',action:'propose',threshold:'3',hex:w.callHex};
    const build=opts=>collectiveProposal(api,address,{...input,...opts});
    return {...w,address,input,build,state};
}
test('real collective calls bind exact length, weight, seat list and spec 394 hold',async()=>{
    const w=world(),{api}=w;
    const len=(w.callHex.length-2)/2;
    const p=await w.build();
    assert.equal(p.tx.method.toHex(),api.tx.council.propose(3,w.callHex,len).method.toHex());
    assert.equal(p.model.length,len);
    assert.equal(p.model.weight.refTime,'100000');
    assert.equal(p.model.hold,'0');
    w.state.active=[hash,hash,hash];
    assert.equal((await w.build()).model.hold,String(2n*BigInt(api.consts.balances.existentialDeposit)+2n));
    assert.equal((await w.build({body:'technicalCommittee'})).model.hold,'0');
    const exec=await w.build({action:'execute',body:'technicalCommittee'});
    assert.equal(exec.tx.method.toHex(),api.tx.technicalCommittee.execute(w.callHex,len).method.toHex());
    w.state.active.push(p.model.hash);
    await assert.rejects(w.build(),/active/i);
});
test('rejects inactive signers, unsupported bodies, invalid bounds, trailing bytes and insufficient funds',async()=>{
    const w=world();
    for(const threshold of ['0','-1','5','2.5'])await assert.rejects(w.build({threshold}),/threshold/i);
    await assert.rejects(w.build({body:'sudo'}),/body/i);
    await assert.rejects(w.build({hex:w.callHex+'00'}),/call/i);
    w.api.query.system.account=async()=>({data:{free:0,reserved:0,frozen:0}});
    await assert.rejects(w.build(),/balance/i);
    w.state.seats.shift();
    await assert.rejects(w.build(),/member/i);
});
test('membership changes require a strict Council majority, self changes require technical membership',async()=>{
    const w=world(),{api}=w;
    const hex=api.tx.technicalMembership.setPrime(addr(3)).method.toHex();
    for(const opts of [{threshold:'2'},{body:'technicalCommittee'},{action:'execute'}])
        await assert.rejects(w.build({...opts,hex}),/majority/i);
    assert.equal((await w.build({hex})).model.threshold,3);
    await assert.rejects(w.build({action:'changeKey',who:addr(3)}),/member/i);
    const key=await w.build({action:'changeKey',who:addr(12),body:'technicalCommittee'});
    assert.equal(key.tx.method.toHex(),api.tx.technicalMembership.changeKey(addr(12)).method.toHex());
    w.state.seats.shift();
    await assert.rejects(w.build({action:'changeKey',who:addr(12),body:'technicalCommittee'}),/member/i);
});
test('only a resolved, held proposal can release funds to its original owner',async()=>{
    const w=world(),opts={action:'release',hash};
    await assert.rejects(w.build(opts),/hold/i);
    w.state.cost=some([addr(8),'1234']);w.state.proposal=some({});
    await assert.rejects(w.build(opts),/active/i);
    w.state.proposal=none;w.state.seats=[];
    const built=await w.build(opts);
    assert.equal(built.model.owner,addr(8));
    assert.equal(built.model.refund,'1234');
    assert.equal(built.tx.method.toHex(),w.api.tx.council.releaseProposalCost(hash).method.toHex());
});
test('review refuses substituted bytes, wrappers and seat changes after approval',async()=>{
    const w=world(),p=await w.build();
    const opts={api:w.api,signer:w.address,callHex:p.tx.method.toHex(),origin:{kind:'direct',collective:w.input}};
    const review=await prepareCallReview(opts);
    assert.equal(review.model.collective.hash,p.model.hash);
    await assert.rejects(prepareCallReview({...opts,callHex:w.callHex}),/changed/i);
    for(const kind of ['proxy','multisig','recovered'])await assert.rejects(prepareCallReview({...opts,origin:{...opts.origin,kind}}),/direct/i);
    w.state.seats[2]=addr(13);
    await assert.rejects(review.revalidate(),/changed/i);
});
test('dispatch and queue receipts require the right body, event and proposal hash',()=>{
    const success=event('system','ExtrinsicSuccess');
    const check=(action,receipt,threshold=3)=>reviewedCallOutcome({collective:{body:'council',action,hash,threshold,signer:addr(7)},batches:0},'finalized',[success,receipt],chain.registry);
    const proposal=event('council','Proposed',[addr(7),3,hash,3]);
    assert.equal(check('propose',proposal).execution,'queued');
    assert.equal(check('propose',proposal).executed,false);
    assert.equal(check('execute',event('technicalCommittee','MemberExecuted',[hash,{isErr:false}])).execution,'unverified');
    assert.equal(check('execute',event('council','MemberExecuted',[hash,{isErr:false}])).executed,true);
    assert.equal(check('propose',event('council','Executed',[hash,{isErr:false}]),1).executed,true);
    assert.equal(check('execute',event('council','MemberExecuted',[hash,{isErr:true,asErr:{toString:()=>'BadOrigin'}}])).execution,'failed');
});
import {Window} from 'happy-dom';
import {mountCollectivePanel} from '../lib/collective-proposal-view.js';
import {confirmCallReview} from '../lib/call-review-view.js';
test('motion review names the actual origin, hold and threshold',async()=>{
    const win=new Window(),w=world(),p=await w.build(),root=win.document.body;
    const review=await prepareCallReview({api:w.api,signer:w.address,callHex:p.tx.method.toHex(),origin:{kind:'direct',collective:w.input}});
    const abort=new AbortController();
    try {
        confirmCallReview(root,{...review.model,tip:'0',payload:{specVersion:394,transactionVersion:3}},{signal:abort.signal});
        assert.match(root.textContent,/Council.*3 of 4/);
        assert.match(root.textContent,/Motion hold/);
        assert.match(root.textContent,/100000.*256/);
        assert.doesNotMatch(root.textContent,/multisig approval/i);
    } finally {abort.abort();await win.happyDOM.close();}
});
test('compose, edit, cancel and change accounts without a wallet signature',async()=>{
    const w=world(),win=new Window({width:320}),root=win.document.body,q=s=>root.querySelector(s);
    let reset,calls=0;
    const wait=async()=>{for(let i=0;i<50&&!q('.call-review');i++)await new Promise(r=>setImmediate(r));assert.ok(q('.call-review'),root.textContent);};
    try {
        mountCollectivePanel(root,{getContext:w.context,watch:f=>{reset=f;},body:'council',composed:()=>w.callHex,
            getSigner:async()=>({signPayload:()=>{calls++;}})});
        assert.ok(q('[data-motion-use]'));
        q('[data-motion-use]').click();
        assert.equal(q('[data-motion-hex]').value,w.callHex);
        q('[data-motion-review]').click();await wait();
        q('[data-motion-threshold]').dispatchEvent(new win.Event('input',{bubbles:true}));
        assert.equal(q('.call-review'),null);
        q('[data-motion-review]').click();await wait();
        w.state.revision++; reset();
        assert.equal(q('.call-review'),null);assert.equal(calls,0);
    } finally {await win.happyDOM.close();}
});
test('membership templates encode only Council proposals and validate the current roster',async()=>{
    const w=world();
    for (const [method,who,other] of [['addMember',addr(11)],['removeMember',addr(3)],['swapMember',addr(3),addr(11)],
        ['setPrime',addr(3)],['clearPrime'],['resetMembers',addr(1)+'\n'+addr(8)]]){
        const opts={membership:method,who,other};
        const built=await w.build(opts);
        assert.equal(built.tx.method.args[1].section,'technicalMembership');
        assert.equal(built.tx.method.args[1].method,method);
        await assert.rejects(w.build({...opts,body:'technicalCommittee'}),/Council/);
    }
    await assert.rejects(w.build({membership:'addMember',who:addr(3)}),/member/i);
    await assert.rejects(w.build({membership:'setPrime',who:addr(12)}),/member/i);
});
test('collective links open the right motion panel beside the shared call composer',async()=>{
    const {mountPreimages}=await import('../lib/preimage-directory-view.js');
    const win=new Window(),w=world(),root=win.document.body;
    try{
        await mountPreimages(root,{getContext:w.context,search:'?motion=technicalCommittee'});
        assert.ok(root.querySelector('[data-motion-panel]')?.open);
        assert.equal(root.querySelector('[data-motion-body]').value,'technicalCommittee');
        assert.ok(root.querySelector('[data-motion-action] option[value="release"]').disabled);
    }finally{await win.happyDOM.close();}
});
test('seat lost during wallet signing prevents broadcast',async()=>{
    const {submitReviewedCall}=await import('../lib/reviewed-call-submit.js');
    const w=world(),built=await w.build();
    let signed=0;
    const result=await submitReviewedCall({getContext:w.context,origin:{kind:'direct',collective:w.input},
        callHex:built.model.hexOuter,confirm:async()=>true,signer:{signPayload:async p=>{
            signed++;w.state.seats.shift();
            return {id:1,signature:w.api.registry.createType('ExtrinsicPayload',p,{version:p.version}).sign(w.pair).signature};
        }}});
    assert.equal(signed,1);
    assert.match(result.error,/member|changed/i);
    assert.equal(w.submitted.length,0);
});

test('field layout respects hidden state for direct key changes',async()=>{
    const {readFileSync}=await import('node:fs');
    const win=new Window(),w=world(),doc=win.document;
    try {
        const style=doc.createElement('style');
        style.textContent=readFileSync(new URL('../styles.css',import.meta.url),'utf8');
        doc.head.append(style);
        mountCollectivePanel(doc.body,{getContext:w.context,body:'technicalCommittee'});
        const action=doc.querySelector('[data-motion-action]');
        action.value='changeKey';
        action.dispatchEvent(new win.Event('change',{bubbles:true}));
        const field=doc.querySelector('[data-motion-threshold]').parentElement;
        assert.equal(field.hidden,true);
        assert.equal(win.getComputedStyle(field).display,'none');
        action.value='propose';
        action.dispatchEvent(new win.Event('change',{bubbles:true}));
        assert.equal(win.getComputedStyle(field).display,'flex');
    } finally {await win.happyDOM.close();}
});
