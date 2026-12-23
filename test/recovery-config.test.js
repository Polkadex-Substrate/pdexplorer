import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeAddress } from '@polkadot/util-crypto';
import { addr, chainFixture, reviewWorld } from './helpers/call-review-world.js';
import { readRecovery, prepareRecovery, verifyRecovery } from '../lib/recovery-config.js';
import { prepareCallReview } from '../lib/call-review.js';

let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>chain.disconnect());
const input={action:'create',friends:[addr(3),addr(2)],threshold:'2',delay:'14400'};
const config={friends:[addr(2),addr(3)],threshold:2,delayPeriod:14400,deposit:'6000000000000'};
function setup(){
    const w=reviewWorld(chain), {api,state}=w;
    state.config=null;state.active=[];
    api.query.recovery={
        recoverable:async a=>{assert.equal(a,state.address);return {isNone:!state.config,unwrap:()=>state.config};},
        activeRecoveries:{entries:async a=>{assert.equal(a,state.address);return state.active.map(who=>[{args:[a,who]},{}]);}}
    };
    api.query.identity={identityOf:async a=>({toHuman:()=>({info:{display:{Raw:a===addr(2)?'Alice':'Bob'}}})})};
    return {...w,prepare:(changes={})=>prepareRecovery(api,state.address,{...input,...changes})};
}
test('create uses the runtime limit, exact reserve, sorted keys and guardian identities',async()=>{
    const w=setup(),state=await readRecovery(w.api,w.state.address);
    assert.equal(state.max,9);assert.equal(state.config,null);
    const {tx,model}=await w.prepare();
    assert.equal(tx.method.method,'createRecovery');
    assert.deepEqual(Array.from(tx.method.args[0],String),config.friends);
    assert.equal(String(tx.method.args[1]),'2');assert.equal(String(tx.method.args[2]),'14400');
    assert.equal(model.after.deposit,'6000000000000');
    assert.deepEqual(model.names,['Alice','Bob']);
    assert.equal(await verifyRecovery(w.api,w.state.address,model),false);
    w.state.config=config;
    assert.equal(await verifyRecovery(w.api,w.state.address,model),true);
    await assert.rejects(w.prepare(),/already|existing/i);
});
test('refuse duplicates, foreign network, self, unsafe numbers, excessive guardians and insufficient free balance',async()=>{
    const w=setup();
    for(const changes of [{friends:[]},{friends:[addr(2),addr(2)]},{friends:[w.state.address,addr(2)]},
        {friends:[addr(3),encodeAddress(new Uint8Array(32).fill(1),42)]},{threshold:'0'},{threshold:'3'},
        {delay:'-1'},{delay:'4294967296'},{threshold:'1.2'},{friends:Array.from({length:10},(_,i)=>addr(i+1))}]){
        await assert.rejects(w.prepare(changes));
    }
    w.api.query.system.account=async()=>({data:{free:config.deposit,reserved:0,frozen:0}});
    await assert.rejects(w.prepare(),/balance|deposit|free/i);
});
test('recalculate only the owner reserve, block removal with attempts, verify deletion',async()=>{
    const w=setup(); w.state.config={...config,deposit:'7200000000000'};
    const {tx,model}=await w.prepare({action:'adjust'});
    assert.equal(tx.method.method,'pokeDeposit');assert.equal(tx.method.args[0].isNone,true);
    assert.equal(model.before.deposit,'7200000000000');
    assert.equal(model.after.deposit,config.deposit);
    w.state.active=[addr(5)];
    await assert.rejects(w.prepare({action:'remove'}),/active/i);
    w.state.active=[];
    const r=await w.prepare({action:'remove'});
    assert.equal(r.tx.method.method,'removeRecovery');
    assert.equal(await verifyRecovery(w.api,w.state.address,r.model),false);
    w.state.config=null;assert.equal(await verifyRecovery(w.api,w.state.address,r.model),true);
});
test('only the reviewed recovery form can request these exact direct bytes, and stale state stops signing',async()=>{
    const w=setup(),{api,state}=w;
    const callHex=(await w.prepare()).tx.method.toHex();
    const origin={kind:'direct',recovery:input};
    const prepare=(opts={})=>prepareCallReview({api,signer:state.address,origin,callHex,...opts});
    await assert.rejects(prepare({origin:{kind:'direct'}}),/privileged|unverified|recovery/i);
    await assert.rejects(prepare({callHex:w.callHex}),/review|match/i);
    await assert.rejects(prepare({origin:{kind:'multisig',multisig:w.multisig,recovery:input}}),/direct/i);
    const r=await prepare();
    assert.equal(r.model.recovery.after.deposit,config.deposit);
    assert.equal(r.model.outerHex,callHex);
    await r.revalidate();
    state.config=config;
    await assert.rejects(r.revalidate,/already|review/i);
    const remove=await w.prepare({action:'remove'});
    const removal=await prepare({origin:{kind:'direct',recovery:{action:'remove'}},callHex:remove.tx.method.toHex()});
    state.active=[addr(8)];await assert.rejects(removal.revalidate,/active/i);
});

import { Window } from 'happy-dom';
import { mountRecovery } from '../lib/recovery-view.js';
async function screen(w){
    const win=new Window({url:'https://example.org',width:320});
    let signed=0, refresh;
    const root=win.document.body;
    const ui=mountRecovery(root,{getContext:w.context,watch:cb=>{refresh=cb;return ()=>{};},getSigner:async()=>({
        signPayload:async()=>{signed++;throw new Error('stopped');}
    })});
    const q=s=>root.querySelector(s);
    const wait=async selector=>{
        for(let i=0;i<90&&!q(selector);i++)await new Promise(r=>setTimeout(r,10));
        assert.ok(q(selector),selector+' missing: '+root.textContent);
        return q(selector);
    };
    return {win,root,q,wait,signed:()=>signed,refresh:()=>refresh?.(),close:async()=>{ui?.destroy();w.drop();await win.happyDOM.close();}};
}
test('guardian setup shows identities and exact terms in an abortable, keyboard-accessible wallet review',async()=>{
    const w=setup(),x=await screen(w);
    try {
        assert.ok(x.q('summary'),'account recovery disclosure');
        x.q('summary').click();
        const guardian=await x.wait('[data-guardian]');
        guardian.value=addr(2);
        x.q('[data-add-guardian]').click();
        const other=x.root.querySelectorAll('[data-guardian]')[1];other.value=addr(3);
        x.q('[data-approvals]').value='2';x.q('[data-delay]').value='14400';
        x.q('[data-recovery-review]').click();
        const form=await x.wait('.call-review');
        assert.equal(x.win.document.activeElement,form.querySelector('h2'));
        for(const s of ['Alice','Bob',addr(2),addr(3),'2 of 2','14400 blocks','6 PDEX'])assert.ok(form.textContent.includes(s),s);
        assert.doesNotMatch(form.textContent,/multisig approval deposit|undefined/i);
        w.state.revision++;x.refresh();
        assert.equal(x.q('.call-review'),null);assert.equal(x.signed(),0);
    } finally {await x.close();}
});
test('active recovery disables removal and shows the rescuer. Removal warns about retained access',async()=>{
    const w=setup();w.state.config=config;w.state.active=[addr(5)];
    const x=await screen(w);
    try{
        assert.ok(x.q('summary'));x.q('summary').click();
        const select=await x.wait('[data-recovery-action]');
        assert.equal(select.querySelector('option[value="remove"]').disabled,true);
        assert.ok(x.root.textContent.includes(addr(5)));
        w.state.active=[];x.q('[data-refresh-recovery]').click();
        for(let i=0;i<50 && x.q('[data-recovery-action]')===select;i++)await new Promise(r=>setTimeout(r,10));
        const next=await x.wait('[data-recovery-action]');
        next.value='remove';next.dispatchEvent(new x.win.Event('change',{bubbles:true}));
        x.q('[data-recovery-review]').click();
        const form=await x.wait('.call-review');
        assert.match(form.textContent,/existing recovered access/i);
        form.dispatchEvent(new x.win.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        assert.equal(x.q('.call-review'),null);assert.equal(x.signed(),0);
    }finally{await x.close();}
});

import { advancedShellHtml } from '../lib/wallet-advanced-view.js';
test('recovery controls mount only on the owner dashboard',()=>{
    assert.match(advancedShellHtml({isOwn:true}),/id="wallet-recovery"/);
    assert.doesNotMatch(advancedShellHtml({isOwn:false}),/id="wallet-recovery"/);
});

import { bindWalletRecovery } from '../lib/recovery-view.js';
test('dashboard binding reads the selected address and releases both session listeners',async()=>{
    const w=setup(),win=new Window({url:'https://example.org'});
    const root=win.document.body;let destroy,stops=0;
    const watch=()=>()=>stops++;
    try{
        bindWalletRecovery(root,w.state.address,()=>w.api,{
            connected:()=>w.state.address,getActiveAccount:()=>({address:w.state.address}),
            source:()=>'',revision:()=>0,onActiveAccountChange:watch
        },{subscribe:watch,error:()=>null},()=>{}, {add:f=>{destroy=f;}});
        root.querySelector('summary').click();
        for(let i=0;i<25&&!root.querySelector('[data-guardian]');i++)await new Promise(r=>setTimeout(r,10));
        assert.ok(root.querySelector('[data-guardian]'),root.textContent);
        destroy();assert.equal(stops,2);
    }finally{await win.happyDOM.close();}
});
test('guardian count changes leave contact controls available and the final guardian required',async()=>{
    const w=setup(),x=await screen(w);
    try{
        x.q('summary').click();
        const field=await x.wait('[data-guardian]'),first=field.closest('.ui-field');
        const picker=x.win.document.createElement('button');
        picker.type='button';picker.textContent='Choose a contact';first.append(picker);
        const remove=first.parentElement.lastElementChild;
        x.q('[data-add-guardian]').click();
        assert.equal(remove.hidden,false);
        remove.click();
        assert.equal(x.root.querySelectorAll('[data-guardian]').length,1);
    }finally{await x.close();}
});
