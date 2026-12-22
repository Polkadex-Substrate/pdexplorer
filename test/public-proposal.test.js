import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {blake2AsHex} from '@polkadot/util-crypto';
import {hexToU8a} from '@polkadot/util';
import {addr,chainFixture,event,reviewWorld} from './helpers/call-review-world.js';
import {publicProposal,finalizedProposal} from '../lib/public-proposal.js';
import {prepareCallReview,reviewedCallOutcome} from '../lib/call-review.js';

let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>chain.disconnect());
const deposit='100000000000000',some=value=>({isSome:true,unwrap:()=>value}),none={isSome:false};
function setup() {
    const w=reviewWorld(chain),{api,state}=w;
    const hex=w.callHex,hash=blake2AsHex(hexToU8a(hex)),size=(hex.length-2)/2;
    state.props=[];state.hex=hex;state.owner=state.address;
    api.rpc.chain.getFinalizedHead=async()=>'0x'+'11'.repeat(32);
    api.at=async()=>api;
    api.query.preimage={
        requestStatusFor:async h=>h===hash&&state.hex?some({isUnrequested:true,asUnrequested:{len:size,ticket:[state.address,0]}}):none,
        preimageFor:async()=>some({toHex:()=>state.hex})
    };
    api.query.democracy={publicProps:async()=>state.props,metadataOf:async()=>state.meta?some(state.meta):none,
        depositOf:async()=>some([[state.address,addr(3)],deposit]),blacklist:async()=>state.ban?some([999,[]]):none,
        referendumInfoOf:async()=>some({isFinished:state.finished})};
    const input={action:'propose',hex,representation:'inline'};
    const build=(x={})=>publicProposal(api,state.address,{...input,...x});
    return {...w,input,hash,hex,build};
}
test('minimum deposit, exact proposal bytes, verified lookup and revalidation',async()=>{
    const w=setup(),inline=await w.build();
    assert.equal(inline?.model.deposit,deposit);
    assert.equal(inline.tx.method.args[0].asInline.toHex(),w.hex);
    const lookup=await w.build({representation:'lookup'});
    assert.equal(lookup.tx.method.args[0].asLookup.hash_.toHex(),w.hash);
    assert.equal(lookup.model.call.section,'balances');
    const request={kind:'direct',proposal:{...w.input,representation:'lookup'}};
    const args={api:w.api,signer:w.state.address,callHex:lookup.tx.method.toHex(),origin:request};
    const prepared=await prepareCallReview(args);
    assert.equal(prepared.model.proposal.hash,w.hash);
    await assert.rejects(prepareCallReview({...args,callHex:w.callHex}));
    await assert.rejects(prepareCallReview({...args,origin:{kind:'direct'}}));
    w.state.hex=null;
    await assert.rejects(prepared.revalidate);
});
for (const fail of ['invalid','long','unknown','missing','changed','blacklist','capacity','balance']) test('proposal refuses '+fail,async()=>{
    const w=setup(),input=w.input;
    if(fail==='invalid')input.hex+='ff';
    if(fail==='long')input.hex=w.api.tx.system.remark('0x'+'00'.repeat(129)).method.toHex();
    if(fail==='unknown')input.representation='legacy';
    if(fail==='missing'||fail==='changed'){input.representation='lookup';w.state.hex=fail==='missing'?null:'0x0102';}
    if(fail==='blacklist')w.state.ban=true;
    if(fail==='capacity')w.state.props=Array(100).fill([1,null,w.state.address]);
    if(fail==='balance')w.api.query.system.account=async()=>({data:{free:String(BigInt(deposit)+BigInt(String(w.api.consts.balances.existentialDeposit))),reserved:0,frozen:0}});
    await assert.rejects(w.build());
});
test('public metadata belongs to the proposer, binds old hash and verifies stored bytes',async()=>{
    const w=setup();
    const input={action:'set',index:'12',hash:w.hash};
    w.state.props=[[12,{},addr(7)]];
    await assert.rejects(w.build(input));
    w.state.props[0][2]=w.state.address;
    const built=await w.build(input);
    assert.equal(built.tx.method.toHex(),w.api.tx.democracy.setMetadata({Proposal:12},w.hash).method.toHex());
    const prepared=await prepareCallReview({api:w.api,signer:w.state.address,origin:{kind:'direct',proposal:input},callHex:built.tx.method.toHex()});
    w.state.meta=w.hash;
    await assert.rejects(prepared.revalidate);
    assert.equal((await w.build({...input,action:'clear'})).tx.method.args[1].isNone,true);
    w.state.meta=null;w.state.hex=null;
    await assert.rejects(w.build(input));
});
test('only finished referenda permit signed metadata removal',async()=>{
    const w=setup();w.state.meta=w.hash;
    const clear={index:'4',action:'clearFinished'};
    await assert.rejects(w.build(clear));
    w.state.finished=true;
    assert.equal((await w.build(clear)).tx.method.toHex(),w.api.tx.democracy.setMetadata({Referendum:4},null).method.toHex());
    await assert.rejects(w.build({...clear,action:'veto'}));
});
test('finalized receipt requires a unique scoped event, matching proposer and backing',async()=>{
    const w=setup(),built=await w.build();
    const success=event('system','ExtrinsicSuccess'),proposed=event('democracy','Proposed',[19,deposit]);
    const outcome=(events,stage='finalized')=>reviewedCallOutcome({kind:'direct',batches:0,proposal:built.model},stage,events,w.api.registry);
    assert.equal(outcome([success]).executed,false);
    assert.equal(outcome([success,proposed,proposed]).executed,false);
    const done=outcome([success,proposed]);
    assert.equal(done.proposalIndex,'19');
    w.state.props=[[19,built.tx.method.args[0],w.state.address]];
    const receipt=await finalizedProposal(w.api,built.model,done);
    assert.equal(receipt.backing,'200000000000000');
    assert.equal(receipt.proposer,w.state.address);
    await assert.rejects(finalizedProposal(w.api,built.model,outcome([success,proposed],'inBlock')));
    w.state.props[0][2]=addr(2);
    await assert.rejects(finalizedProposal(w.api,built.model,done));
});
test('proposal panel reviews a decoded call and deposit, protects privileged actions and clears on edit',async()=>{
    const {mountPreimages}=await import('../lib/preimage-directory-view.js');
    const {Window}=await import('happy-dom');
    const w=setup(),win=new Window({width:320}),root=win.document.body;
    const q=s=>root.querySelector(s);
    let asked=0;
    try {
        await mountPreimages(root,{getContext:w.context,search:'?hash='+w.hash,getSigner:async()=>({signPayload:()=>{asked++;}})});
        const panel=q('[data-proposal-form]');
        assert.ok(panel);
        panel.open=true;
        q('[data-propose-stored]').click();
        assert.equal(q('[data-proposal-hex]').value,w.hex);
        q('[data-proposal-review]').click();
        for(let i=0;i<60&&!q('[data-review-confirm]');i++)await new Promise(resolve=>setTimeout(resolve,20));
        assert.ok(q('[data-review-confirm]'),root.textContent.slice(0,900));
        assert.match(q('.call-review').textContent,/100 PDEX/);
        assert.match(q('.call-review').textContent,/transferKeepAlive/);
        assert.match(panel.textContent,/veto/i);
        q('[data-proposal-hex]').dispatchEvent(new win.Event('input',{bubbles:true}));
        assert.equal(q('[data-review-confirm]'),null);
        assert.equal(asked,0);
    } finally { w.drop();await win.happyDOM.close(); }
});
test('Democracy links straight to the proposal workflow even on an empty queue',async()=>{
    const {readFileSync}=await import('node:fs');
    const script=readFileSync(new URL('../script.js',import.meta.url),'utf8');
    assert.ok(script.includes('/preimages?propose=1'));
    const {mountPreimages}=await import('../lib/preimage-directory-view.js');
    const {Window}=await import('happy-dom');
    const w=setup(),win=new Window({width:320}),root=win.document.body;
    try {
        await mountPreimages(root,{getContext:w.context,search:'?propose=1&hash='+w.hash});
        assert.ok(root.querySelector('[data-proposal-form]').open);
    } finally {w.drop();await win.happyDOM.close();}
});
