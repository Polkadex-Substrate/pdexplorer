import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {stringToHex} from '@polkadot/util';
import {chainFixture,reviewWorld,addr} from './helpers/call-review-world.js';
import {accountLinks,usernameState,prepareLinks,verifyLinks} from '../lib/identity-links.js';
import {prepareCallReview} from '../lib/call-review.js';
import {submitReviewedCall} from '../lib/reviewed-call-submit.js';
let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>{await chain.disconnect();});
const some=v=>({isSome:true,isNone:false,unwrap:()=>v}),none={isSome:false,isNone:true};
function world(){
    const w=reviewWorld(chain),{api}=w,s=w.pair.address,r=api.registry;
    const raw=s=>r.createType('Data',{Raw:stringToHex(s)});
    const bytes=s=>r.createType('Bytes',stringToHex(s));
    const unit=3330000000000n;
    const opaque=r.createType('Data',{BlakeTwo256:'0x'+'bb'.repeat(32)});
    const pending=new Map([['test.pdex',[s,100,{type:'Allocation'}]],['someone.pdex',[addr(3),120,{type:'Allocation'}]]]);
    const state={subs:[[addr(2),raw('Laptop')],[addr(3),opaque]],parent:s,held:unit*2n,identity:true,
        pending,primary:'test1.pdex',height:100,owner:s,authority:addr(9),provider:{type:'Allocation'},until:null};
    const find=key=>Buffer.from(key.slice(2),'hex').toString();
    api.query.identity={
        identityOf:async()=>state.identity?some({toHex:()=>'0x1234'}):none,
        subsOf:async who=>who===state.parent?[state.held,state.subs.map(x=>x[0])]:[0,[]],
        superOf:async who=>{const pair=state.subs.find(x=>x[0]===who);return pair?some([state.parent,pair[1]]):none;},
        usernameOf:async()=>state.primary?some(bytes(state.primary)):none,
        pendingUsernames:Object.assign(async key=>pending.has(find(key))?some(pending.get(find(key))):none,
            {entriesPaged:async()=>[...pending].map(([name,value])=>[{args:[bytes(name)]},some(value)])}),
        usernameInfoOf:async key=>pending.has(find(key))||!state.owner?none:some({owner:state.owner,provider:state.provider}),
        unbindingUsernames:async()=>state.until==null?none:some(state.until),
        authorityOf:async key=>find(key)==='pdex'?some({accountId:state.authority}):none};
    api.query.system.number=async()=>state.height;
    api.at=async hash=>{state.hash=hash;return {runtimeVersion:api.runtimeVersion,query:api.query};};
    return {...w,s,state,unit,opaque,build:input=>prepareLinks(api,s,input)};
}
test('parents see all linked keys and only their own pending names, with primary and deposit',async()=>{
    const w=world(),data=await accountLinks(w.api,w.s);
    assert.equal(data.primary,'test1.pdex');
    assert.deepEqual(data.pending.map(p=>p.name),['test.pdex']);
    assert.equal(data.subs.length,2);assert.equal(data.subs[0].label,'Laptop');
    assert.equal(data.held,String(2n*w.unit));
});
test('add, rename, remove and replace respect deposits, ownership and 32-byte names without changing other fields',async()=>{
    const w=world();
    const add=await w.build({action:'add',target:addr(4),label:'é'.repeat(16)});
    assert.equal(add.model.after,String(3n*w.unit));
    assert.equal(add.tx.method.method,'addSub');
    await assert.rejects(w.build({action:'add',target:addr(4),label:'é'.repeat(17)}),/32 bytes/);
    await assert.rejects(w.build({action:'add',target:addr(3),label:'Other'}),/parent|linked/i);
    await assert.rejects(w.build({action:'remove',sub:addr(8)}),/own|linked/i);
    const rename=await w.build({action:'rename',sub:addr(2),label:'Desktop'});
    assert.equal(rename.tx.method.method,'renameSub');
    assert.equal(rename.model.after,String(2n*w.unit));
    assert.equal((await w.build({action:'remove',sub:addr(2)})).model.after,String(w.unit));
    const replace=await w.build({action:'replace',sub:addr(2),target:addr(4),label:'New'});
    assert.equal(replace.tx.method.method,'setSubs');
    assert.equal(replace.tx.method.args[0][1][1].toHex(),w.opaque.toHex());
    w.state.identity=false;
    await assert.rejects(w.build({action:'add',target:addr(4),label:'New'}),/identity/i);
});
test('the departing account takes the lesser of held and configured deposit',async()=>{
    const w=world();
    w.state.parent=addr(9);w.state.subs[0][0]=w.s;w.state.held=100n;w.state.identity=false;
    const result=await w.build({action:'quit'});
    assert.equal(result.model.paidTo,w.s);
    assert.equal(result.model.after,'0');assert.equal(result.model.before,'100');
    assert.equal(result.tx.method.toHex(),w.api.tx.identity.quitSub().method.toHex());
});
test('username controls follow owner, suffix authority, grace, provider and callable methods',async()=>{
    const w=world();
    const opts=name=>usernameState(w.api,w.s,name);
    assert.deepEqual((await opts('test.pdex')).actions,['accept']);
    assert.equal((await w.build({action:'accept',name:'test.pdex'})).tx.method.method,'acceptUsername');
    await assert.rejects(w.build({action:'accept',name:'someone.pdex'}),/authorized|available/i);
    const name='alias.pdex';
    assert.deepEqual((await opts(name)).actions,['primary']);
    assert.equal((await w.build({action:'primary',name})).tx.method.method,'setPrimaryUsername');
    w.state.authority=w.s;
    assert.equal((await w.build({action:'unbind',name})).tx.method.method,'unbindUsername');
    w.state.provider={type:'System'};
    assert.ok(!(await opts(name)).actions.includes('unbind'));
    w.state.provider={type:'Allocation'};w.state.until=101;
    await assert.rejects(w.build({action:'removeName',name}),/101|available/i);
    w.state.height=101;
    assert.equal((await w.build({action:'removeName',name})).tx.method.method,'removeUsername');
    delete w.api.tx.identity.removeUsername;
    assert.ok(!(await opts(name)).actions.includes('removeName'));
    await assert.rejects(opts('a'.repeat(32)+'.pdex'),/32|username/i);
});
test('the complete roster is bound during review and exact finalized ownership is required',async()=>{
    const w=world(),links={action:'remove',sub:addr(2)},p=await w.build(links);
    assert.ok(p.tx,'Expected a removal call');
    const args={api:w.api,signer:w.s,origin:{kind:'direct',links},callHex:p.tx.method.toHex()};
    for(const kind of ['proxy','multisig','recovered'])await assert.rejects(prepareCallReview({...args,origin:{kind,links}}),/direct/i);
    await assert.rejects(prepareCallReview({...args,callHex:w.callHex}),/changed/i);
    const r=await prepareCallReview(args);
    const outcome={executed:true,finalized:true,finalizedHash:'0x'+'66'.repeat(32)};
    await assert.rejects(verifyLinks(w.api,p.model,outcome),/verify/i);
    w.state.subs.shift();w.state.held=w.unit;
    await assert.rejects(r.revalidate(),/changed|own|linked/i);
    assert.equal(await verifyLinks(w.api,p.model,outcome),true);
    assert.equal(w.state.hash,outcome.finalizedHash);
});
test('lost suffix authority before broadcast invalidates the signed action',async()=>{
    const w=world(),links={action:'unbind',name:'alias.pdex'};
    w.state.authority=w.s;
    const p=await w.build(links);
    assert.ok(p.tx,'Expected an unbinding call');
    let signed=0;
    const result=await submitReviewedCall({getContext:w.context,origin:{kind:'direct',links},callHex:p.tx.method.toHex(),confirm:async()=>true,
        signer:{signPayload:async payload=>{
            signed++;w.state.authority=addr(3);
            return {id:1,signature:w.api.registry.createType('ExtrinsicPayload',payload,{version:payload.version}).sign(w.pair).signature};
        }}});
    assert.equal(signed,1);
    assert.match(result.error,/authorized|available|changed/i);assert.equal(w.submitted.length,0);
});

import {Window} from 'happy-dom';
import {readFileSync} from 'node:fs';
import {Subject} from 'rxjs';
import {leaveDialog} from '../lib/close-control.js';
import {mountLinks} from '../lib/identity-links-view.js';
test('identity dialog shows sub-account ownership, primary and pending names and closes review on edit',async()=>{
    const win=new Window({width:320}),doc=win.document,w=world();
    const root=doc.body,q=s=>root.querySelector(s);
    let signed=0;
    const ui=mountLinks(root,{getContext:w.context,current:()=>true,getSigner:async()=>({signPayload:()=>signed++})});
    const wait=async predicate=>{
        for(let i=0;i<100&&!predicate();i++)await new Promise(r=>setImmediate(r));
        assert.ok(predicate(),root.textContent);
    };
    try{
        const detail=q('[data-links-panel]');
        assert.ok(detail);
        detail.open=true;detail.dispatchEvent(new win.Event('toggle'));
        await wait(()=>root.textContent.includes('test.pdex'));
        assert.match(root.textContent,/test1.pdex/);assert.ok(root.textContent.includes('Laptop'));
        assert.ok(!root.textContent.includes('someone.pdex'));
        q('[data-links-action]').value='rename';
        q('[data-links-action]').dispatchEvent(new win.Event('change',{bubbles:true}));
        q('[data-links-label]').value='Desk';
        q('[data-links-review]').click();
        await wait(()=>q('.call-review'));
        assert.match(q('.call-review').textContent,/Desk/);
        assert.match(q('.call-review').textContent,/6.66 PDEX/);
        q('[data-links-label]').dispatchEvent(new win.Event('input',{bubbles:true}));
        assert.equal(q('.call-review'),null);assert.equal(signed,0);
        q('[data-links-name]').value='someone.pdex';q('[data-links-check]').click();
        await wait(()=>q('[data-links-status]').textContent.includes('available'));
        assert.equal(q('[data-links-username-review]')?.hidden??true,true);
        assert.ok(readFileSync(new URL('../index.html',import.meta.url),'utf8').includes('data-identity-links'));
    }finally{ui?.destroy();await win.happyDOM.close();}
});

test('the dialog of a sub-account change stays while the transaction is on its way, and may close once it ended',async()=>{
    const win=new Window({width:320}),doc=win.document,w=world(),sent=new Subject();
    doc.body.innerHTML='<div class="modal" style="display:flex"><div id="links"></div></div>';
    const modal=doc.querySelector('.modal'),root=doc.getElementById('links'),q=s=>root.querySelector(s);
    const type=v=>w.api.registry.createType('ExtrinsicStatus',v),line=()=>q('[data-links-status]').textContent;
    let subscribed=false;
    w.api.rpc.author.submitAndWatchExtrinsic=()=>{subscribed=true;return sent;};   // nothing leaves this process
    const ui=mountLinks(root,{getContext:w.context,current:()=>true,getSigner:async()=>({signPayload:async p=>(
        {id:1,signature:w.api.registry.createType('ExtrinsicPayload',p,{version:p.version}).sign(w.pair).signature})})});
    const wait=async predicate=>{
        for(let i=0;i<300&&!predicate();i++)await new Promise(r=>setTimeout(r,5));
        assert.ok(predicate(),root.textContent);
    };
    try{
        q('[data-links-panel]').open=true;q('[data-links-panel]').dispatchEvent(new win.Event('toggle'));
        await wait(()=>root.textContent.includes('test.pdex'));
        q('[data-links-action]').value='rename';
        q('[data-links-action]').dispatchEvent(new win.Event('change',{bubbles:true}));
        q('[data-links-label]').value='Desk';
        q('[data-links-review]').click();
        await wait(()=>q('.call-review'));
        q('.call-review-ack input').click();q('[data-review-confirm]').click();
        await wait(()=>subscribed);
        const signing=line();
        sent.next(type('Ready'));
        await wait(()=>line()!==signing);
        await new Promise(r=>setTimeout(r,10));
        assert.equal(leaveDialog(modal),false,'closed while the transaction is on its way: '+line());
        const waiting=line();
        sent.next(type('Invalid'));
        await wait(()=>line()!==waiting);
        await new Promise(r=>setTimeout(r,10));
        assert.equal(leaveDialog(modal),true);
    }finally{ui?.destroy();await win.happyDOM.close();w.drop();}
});

test('conflicting action descriptions cannot silently change the selected review',async()=>{
    const w=world(),links={action:'remove',sub:addr(2)},p=await w.build(links);
    await assert.rejects(prepareCallReview({api:w.api,signer:w.s,callHex:p.tx.method.toHex(),
        origin:{kind:'direct',links,pure:{action:'create',index:3}}}),/one action/i);
});
test('finalized username receipts verify the actual owner and grace entry',async()=>{
    const w=world(),input={action:'accept',name:'test.pdex'},p=await w.build(input);
    const done={finalized:true,executed:true,finalizedHash:'0x'+'aa'.repeat(32)};
    await assert.rejects(verifyLinks(w.api,p.model,done),/verify/i);
    w.state.pending.delete(input.name);
    assert.equal(await verifyLinks(w.api,p.model,done),true);
    w.state.authority=w.s;
    const u=await w.build({...input,action:'unbind'});
    await assert.rejects(verifyLinks(w.api,u.model,done),/verify/i);
    w.state.until=600;
    assert.equal(await verifyLinks(w.api,u.model,done),true);
});
