import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { chainFixture, reviewWorld, event, addr } from './helpers/call-review-world.js';
import { prepareCallReview, reviewedCallOutcome } from '../lib/call-review.js';
import { confirmCallReview } from '../lib/call-review-view.js';
import * as workspace from '../lib/extrinsic-workspace.js';
import { mountScaleCallWorkspace } from '../lib/scale-call-view.js';
import { decodeRaw, exportRaw, liveRuntime } from '../lib/raw-decoder.js';
let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>{await chain.disconnect();});
const u=(name,...data)=>event('utility',name,data);
const ok=event('system','ExtrinsicSuccess');
const error={isBadOrigin:true};
function sample() {
    const w=reviewWorld(chain),tx=w.api.tx;
    const a=tx.system.remark('0xab'), b=tx.system.remark('0xcd');
    const nested=tx.utility.batch([a,b,a]);
    const batch=tx.utility.forceBatch([nested,b,a]);
    const prepare=(call=batch,origin={kind:'direct'})=>prepareCallReview({api:w.api,signer:w.pair.address,callHex:call.method.toHex(),origin});
    return {w,tx,a,b,nested,batch,prepare};
}
for(const kind of ['direct','proxy','multisig'])test(kind+' estimates nested calls and total wrapper independently',async()=>{
    const {w,batch,prepare}=sample();
    w.state.proxies=[{delegate:w.pair.address,proxyType:'Any',delay:'0'}];
    const origin=kind==='proxy'?{kind,type:'Any',real:addr(7)}:kind==='multisig'?{kind,multisig:w.multisig,mode:'initiate'}:{kind};
    const {model,revalidate}=await prepare(batch,origin);
    assert.ok(model.batch);
    assert.equal(model.batch.method,'forceBatch');
    assert.deepEqual(model.batch.children[0].children.map(x=>x.path),['1.1','1.2','1.3']);
    assert.equal(model.batch.children[1].fee,'123');
    assert.equal(model.batch.children[0].weight.refTime,'100000');
    assert.equal(model.batch.weight.proofSize,'256');
    assert.equal(model.batch.fee,model.fee);
    assert.ok(Object.isFrozen(model.batch.children[1]));
    if(kind!=='direct')assert.notEqual(model.outerHex,model.callHex);
    w.state.fee='888';
    await assert.rejects(revalidate);
});
test('a nested standalone estimate change invalidates a review even if the total is unchanged',async()=>{
    const {w,prepare}=sample();
    const result=await prepare();
    const tx=w.api.tx;
    w.api.tx=Object.assign(call=>{
        const sub=tx(call);
        if(call.section==='system')sub.paymentInfo=async()=>({partialFee:'999',weight:{refTime:1,proofSize:0}});
        return sub;
    },tx);
    await assert.rejects(result.revalidate(),/review|changed/i);
});
test('stopped inner batch and later forceBatch failure retain exact item paths',async()=>{
    const {prepare}=sample(),{model}=await prepare();
    const out=reviewedCallOutcome(model,'finalized',[
        u('ItemCompleted'),u('BatchInterrupted',1,error),u('ItemCompleted'),
        u('ItemFailed',error),u('ItemCompleted'),u('BatchCompletedWithErrors'),ok]);
    assert.equal(out.execution,'failed');
    assert.equal(out.outer,'success');
    assert.ok(out.items);
    assert.deepEqual(out.items.map(x=>[x.path,x.state]),[
        ['1','partial'],['1.1','completed'],['1.2','failed'],['1.3','skipped'],['2','failed'],['3','completed']
    ]);
    assert.ok(out.items[2].reason);
});
test('incomplete utility evidence cannot prove execution and atomic failure cannot claim partial success',async()=>{
    const {prepare,a,b,tx}=sample(),{model}=await prepare(tx.utility.batchAll([a,b]));
    const outcome=(events)=>reviewedCallOutcome(model,'finalized',events);
    assert.equal(outcome([u('BatchCompleted'),ok]).execution,'unverified');
    assert.equal(outcome([u('ItemCompleted'),u('ItemCompleted'),u('BatchCompleted'),ok]).execution,'executed');
    assert.equal(outcome([u('BatchCompletedWithErrors'),ok]).execution,'failed');
    assert.equal(outcome([event('system','ExtrinsicFailed',[error])]).executed,false);
    await assert.rejects(prepare(tx.utility.batch([])),/empty|one call/i);
});
test('approval without execution keeps batch calls unexecuted',async()=>{
    const {prepare,w,batch}=sample();
    const {model}=await prepare(batch,{kind:'multisig',multisig:w.multisig,mode:'initiate'});
    const out=reviewedCallOutcome(model,'finalized',[event('multisig','NewMultisig'),ok]);
    assert.equal(out.execution,'approved');
    assert.equal(out.items?.length||0,0);
});
test('review explains each boundary and standalone values before confirmation',async()=>{
    const {prepare,tx,a,b}=sample();
    const {model}=await prepare(tx.utility.batchAll([a,tx.utility.forceBatch([tx.utility.batch([b])])]));
    const win=new Window();
    try {
        const root=win.document.body;
        const promise=confirmCallReview(root,{...model,payload:{specVersion:394,transactionVersion:3},tip:'0'});
        const text=root.textContent;
        assert.match(text,/rolls back/i);
        assert.match(text,/continues/i);
        assert.match(text,/stops/i);
        assert.match(text,/standalone/i);
        assert.match(text,/proof size/i);
        root.querySelector('[data-review-cancel]').click();
        assert.equal(await promise,false);
    }finally{await win.happyDOM.close();}
});
test('typed editor imports only exact calls, moves rows by keyboard controls and clears stale bytes',async()=>{
    const {w,a,b}=sample();
    const win=new Window(),root=win.document.body;
    const ctx=liveRuntime(w.api);
    const editor=mountScaleCallWorkspace(root,{getContext:()=>ctx});
    const q=s=>root.querySelector(s);
    const set=(s,v)=>{const e=q(s);assert.ok(e,s);e.value=v;e.dispatchEvent(new win.Event('change',{bubbles:true}));};
    try {
        set('[data-scale-pallet]','Utility');set('[data-scale-method]','batch_all');
        assert.match(q('[data-batch-mode]')?.textContent||'',/rolls back/i);
        const insert=text=>{set('[data-batch-input]',text);q('[data-batch-import]').click();};
        insert(a.method.toHex());
        insert(exportRaw(decodeRaw(ctx,'call',b.method.toHex()),'json'));
        insert(a.method.toHex()+'00');
        assert.ok(q('[data-batch-error]').textContent);
        assert.equal(root.querySelectorAll('[data-scale-remove]').length,2);
        q('[data-scale-encode]').click();
        assert.ok(q('[data-scale-output]').value);
        q('[data-move-up="1"]').click();
        assert.equal(q('[data-scale-output]').value,'');
        assert.equal(q('[data-scale-path="args.calls[0].args.remark"]').value,'0xcd');
        assert.ok(win.document.activeElement===q('[data-scale-path="args.calls[0].pallet"]'));
        q('[data-move-down="0"]').click();
        q('[data-scale-remove="args.calls[1]"]').click();
        assert.equal(q('[data-scale-path="args.calls[0].args.remark"]').value,'0xab');
    }finally{editor.destroy(); await win.happyDOM.close();}
});

test('failure results display paths and reasons, then clear when the outcome is replaced',async()=>{
    const win = new Window();
    try {
        const root=win.document.body;
        const render=workspace.renderBatchResults;
        assert.equal(typeof render,'function');
        render(root,{items:[{name:'system.remark',path:'2.1',state:'failed',reason:'Bad origin'},
            {name:'balances.transferKeepAlive',path:'2.2',state:'skipped'}]});
        assert.ok(root.querySelector('details').open);
        assert.match(root.textContent,/2.1.*failed.*Bad origin/);
        assert.match(root.textContent,/2.2.*skipped/);
        render(root,null);
        assert.equal(root.textContent,'');
    }finally{await win.happyDOM.close();}
});
test('interruption with no preceding item evidence identifies a failed inner index without inferring successful siblings',async()=>{
    const {prepare,nested}=sample();
    const {model}=await prepare(nested);
    const outcome=reviewedCallOutcome(model,'finalized',[u('BatchInterrupted',1,error),ok]);
    assert.equal(outcome.execution,'failed');
    assert.deepEqual(outcome.items.map(i=>[i.path,i.state]),[['1','unverified'],['2','failed'],['3','skipped']]);
});