import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {chainFixture, reviewWorld, addr} from './helpers/call-review-world.js';
import {readVoting, reviewVoting} from '../lib/democracy-editor.js';
let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>chain.disconnect());
const delegate={mode:'delegate',target:addr(2),conviction:'Locked3x',balance:'9007.199254740993'};
const split={mode:'split',ref:'42',aye:'9007.199254740993',nay:'0.000000000002'};
function setup(){
    const w=reviewWorld(chain), {api,state}=w;
    const type=chain.query.democracy.votingOf.creator.meta.type.asMap.value;
    const votes=val=>api.registry.createType('Lookup'+type,val);
    state.voting=votes({Direct:{votes:[],prior:[0,0]}});
    state.end=300;
    api.query.democracy={votingOf:async()=>state.voting,referendumInfoOf:async i=>({isSome:i===42&&!!state.end,unwrap:()=>({isOngoing:true,asOngoing:{end:state.end}})})};
    api.query.system.number=async()=>state.height;
    const read=()=>readVoting(api,state.address);
    return {...w,votes,read,review:input=>reviewVoting(w.context,input)};
}
test('split vote editing preserves both existing u128 sides and rechecks a same-total change',async()=>{
    const w=setup();
    const existing=(aye,nay)=>w.votes({Direct:{votes:[[42,{Split:{aye,nay}}]],prior:[500,25]}});
    w.state.voting=existing('9007199254740993','7');
    const before=await w.read();
    assert.deepEqual(before.votes?.[0],{index:42,aye:'9007199254740993',nay:'7'});
    const r=await w.review(split);
    assert.equal(r.model.balance,'9007199254740995');
    // A smaller vote does not shrink the old currency lock. Unlock is a separate action.
    assert.equal(r.model.locked,'9007199254741000');
    assert.equal(r.model.end,300);
    assert.equal(r.model.fee,'123');
    const tx=await r.buildTx(w.api);
    assert.equal(tx.method.args[1].asSplit.aye.toString(),'9007199254740993');
    assert.equal(tx.method.args[1].asSplit.nay.toString(),'2');
    await r.beforeBroadcast(tx);
    w.state.voting=existing('9007199254740994','6');
    await assert.rejects(r.beforeBroadcast(tx),/changed/i);
});
test('delegation discloses the current delegate and both old and new conviction periods',async()=>{
    const w=setup();
    w.state.voting=w.votes({Delegating:{target:addr(3),balance:'9007199254740999',conviction:'Locked2x',prior:[500,9]}});
    const r=await w.review(delegate);
    assert.equal(r.model?.before.target,addr(3));
    assert.equal(r.model.locked,'9007199254740999');
    assert.equal(r.model.oldPeriod,432000);
    assert.equal(r.model.newPeriod,864000);
    const tx=await r.buildTx(w.api);
    assert.equal(tx.method.method,'delegate');
    assert.equal(tx.method.args[2].toString(),'9007199254740993');
    await assert.rejects(w.review(split),/undelegate/i);
    await assert.rejects(r.beforeBroadcast(w.api.tx.democracy.undelegate()),/changed/i);
    w.state.revision++;
    await assert.rejects(r.buildTx(w.api),/changed/i);
});
test('reject self, invalid amounts, existing direct votes, expired referenda and insufficient funds',async()=>{
    const w=setup();
    await assert.rejects(w.review({...delegate,target:w.state.address}),/yourself/i);
    await assert.rejects(w.review({...delegate,balance:'1.0000000000001'}),/12 decimal/);
    await assert.rejects(w.review({...split,nay:'-1'}),/12 decimal/);
    await assert.rejects(w.review({...split,ref:''}),/index/);
    await assert.rejects(w.review({...split,ref:'4294967296'}),/index/);
    await assert.rejects(w.review({...split,aye:'0',nay:'0'}),/positive/);
    w.state.voting=w.votes({Direct:{votes:[[43,{Standard:{vote:{aye:true,conviction:'Locked1x'},balance:'99'}}]],prior:[0,0]}});
    await assert.rejects(w.review(delegate),/remove/i);
    const r=await w.review(split);
    w.state.height=300;
    await assert.rejects(r.buildTx(w.api),/ended/);
    w.state.height=256;
    w.api.query.system.account=async()=>({data:{free:'9007199254740995',frozen:0,reserved:0}});
    await assert.rejects(w.review(split),/fee/i);
});
test('post-submission check requires exact resulting vote or delegation',async()=>{
    const w=setup(),d=await w.review(delegate);
    assert.equal(typeof d.applied,'function');
    assert.equal(await d.applied(),false);
    w.state.voting=w.votes({Delegating:{target:addr(2),balance:'9007199254740993',conviction:'Locked3x',prior:[0,0]}});
    assert.equal(await d.applied(),true);
    w.state.voting=w.votes({Direct:{votes:[],prior:[0,0]}});
    const s=await w.review(split);
    assert.equal(await s.applied(),false);
    w.state.voting=w.votes({Direct:{votes:[[42,{Split:{aye:'9007199254740993',nay:2}}]],prior:[0,0]}});
    assert.equal(await s.applied(),true);
});
import {Window} from 'happy-dom';
import {readFileSync} from 'node:fs';
import {mountVoting} from '../lib/democracy-editor-view.js';
import {successCopy,buildTxModel} from '../lib/tx-status.js';

function panel(w) {
    const win=new Window({url:'https://example.org/democracy',width:320});
    const root=win.document.body,submitted=[];
    mountVoting(root,{getContext:w.context,
        submitSplit:async (options,params)=>submitted.push({...options,mode:'split',params}),
        submitDelegation:async (options,params)=>submitted.push({...options,mode:'delegate',params})});
    const q=s=>root.querySelector(s);
    const field=(name,value)=>{
        const el=q('[name="'+name+'"]');el.value=value;
        el.dispatchEvent(new win.Event('input',{bubbles:true}));
        el.dispatchEvent(new win.Event('change',{bubbles:true}));
    };
    return {q,root,field,win,submitted,close:async()=>win.happyDOM.close()};
}
test('existing splits load without rounding and editing after review invalidates signing',async()=>{
    const w=setup();
    w.state.voting=w.votes({Direct:{votes:[[42,{Split:{aye:'9007199254740993',nay:'7'}}]],prior:[500,25]}});
    const x=panel(w);
    try{
        const details=x.q('details');
        assert.ok(details,'advanced voting starts collapsed');
        assert.equal(details.open,false);
        details.open=true;
        await details.ontoggle();
        x.q('[data-edit-split]').click();
        assert.equal(x.q('[name=aye]').value,'9007.199254740993');
        assert.equal(x.q('[name=nay]').value,'0.000000000007');
        x.field('nay','0.000000000002');
        await x.q('[data-preview]').onclick();
        assert.match(x.q('[data-summary]').textContent,/9007\.199254740995/);
        assert.equal(x.submitted.length,0);
        x.field('aye','10');
        assert.ok(!x.q('[data-confirm]') || x.q('[data-confirm]').disabled);
        await x.q('[data-preview]').onclick();
        await x.q('[data-confirm]').onclick();
        assert.equal(x.submitted.length,1);
        const request=x.submitted[0];
        assert.equal(request.expectedWallet,w.state.address);
        assert.equal(request.mode,'split');
        assert.deepEqual(request.params,{ref:42,aye:'10',nay:'0.000000000002'});
        assert.equal((await request.buildTx(w.api)).method.args[1].asSplit.aye.toString(),'10000000000000');
        x.field('nay','12');
        await assert.rejects(request.buildTx(w.api),/review/i);
    }finally{await x.close();}
});
test('delegate preview discloses target, current lock, delay and fee, and refuses a switched account',async()=>{
    const w=setup(),x=panel(w);
    try{
        const details=x.q('details');
        assert.ok(details);details.open=true;await details.ontoggle();
        for(const [key,value] of Object.entries(delegate))x.field(key,value);
        await x.q('[data-preview]').onclick();
        const summary=x.q('[data-summary]').textContent;
        assert.ok(summary.includes(delegate.target));
        assert.match(summary,/864000 blocks/);
        assert.match(summary,/0\.000000000123 PDEX/);
        w.state.revision++;
        await x.q('[data-confirm]').onclick();
        assert.equal(x.submitted.length,0);
        assert.match(x.root.textContent,/changed/i);
    }finally{await x.close();}
});
test('wire the live form, revalidate before sending, and distinguish both finalized outcomes',()=>{
    const script=readFileSync(new URL('../script.js',import.meta.url),'utf8');
    assert.ok(script.includes('mountVoting('));
    assert.match(script,/submitSplit: .*submitSignedTx.*key: 'democracy.splitVote'/);
    assert.match(script,/submitDelegation: .*submitSignedTx.*key: 'democracy.delegate'/);
    assert.match(script,/run\.send\(tx, w.account.address, w.signer, \{ stillValid, invalidReason, beforeBroadcast \}/);
    assert.match(successCopy('democracy.splitVote',{ref:42,aye:'11',nay:'22'}).body,/11 PDEX Aye.*22 PDEX Nay/);
    assert.match(successCopy('democracy.delegate',delegate).body,/9007\.199254740993 PDEX/);
});
test('a changed delegate while editing invalidates the old information before confirmation',async()=>{
    const w=setup(),x=panel(w);
    try{
        const details=x.q('details');details.open=true;await details.ontoggle();
        for(const [key,value] of Object.entries(delegate))x.field(key,value);
        w.state.voting=w.votes({Delegating:{target:addr(7),balance:10,conviction:'Locked2x',prior:[0,0]}});
        await x.q('[data-preview]').onclick();
        assert.ok(!x.q('[data-confirm]'));
        assert.match(x.q('[data-status]').textContent,/changed/i);
    }finally{await x.close();}
});
test('fee changes or a changed runtime while the wallet is open invalidate the signed vote',async()=>{
    const w=setup(),r=await w.review(split),tx=await r.buildTx(w.api);
    w.state.fee='124';
    await assert.rejects(r.beforeBroadcast(tx),/changed/);
    w.state.fee='123';
    w.api.runtimeVersion={specVersion:395};
    await assert.rejects(r.beforeBroadcast(tx),/changed/);
});
test('the voting line: neutral for an open end and a no in the wallet, red with an icon for an error, plain for the rest',async()=>{
    const w=setup(),x=panel(w),line=x.q('[data-status]');
    w.state.voting=w.votes({Direct:{votes:[[42,{Split:{aye:'9',nay:'7'}}]],prior:[500,25]}});
    const end={ open: buildTxModel({}, { type: 'Dropped' }, null, null), no: buildTxModel({}, 'failed', null, new Error('Cancelled')), real: buildTxModel({}, 'failed', null, new Error('Some words of a wallet')) };
    const look=()=>[line.textContent,line.getAttribute('data-state'),line.querySelector('i')?.className||null,line.getAttribute('role')];
    const NOTE=['note','bx bx-info-circle ui-hint-icon','status'],RED=['error','bx bx-error-circle ui-hint-icon','status'];
    try{
        assert.ok(line.classList.contains('ui-caption'),'a class with a look for each state');
        x.q('details').open=true;await x.q('details').ontoggle();
        x.q('[data-edit-split]').click();x.field('nay','0.000000000002');
        await x.q('[data-preview]').onclick();
        assert.deepEqual(look(),['',null,null,'status']);
        await x.q('[data-confirm]').onclick();
        for(const [m,want] of [[end.real,RED],[end.open,NOTE],[end.real,RED],[end.no,NOTE]]) {
            x.submitted[0].onError(m.text,m);assert.deepEqual(look(),[m.text,...want]);
        }
        x.field('nay','0.000000000003');assert.deepEqual(look(),['',null,null,'status'],'an edit clears it');
        x.field('aye','x');await x.q('[data-preview]').onclick();
        assert.deepEqual(look().slice(1),RED,'a refused review');
    }finally{await x.close();w.drop?.();}
});
