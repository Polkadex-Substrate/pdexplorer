import { test,before,after } from 'node:test';
import assert from 'node:assert/strict';
import { blake2AsHex } from '@polkadot/util-crypto';
import { chainFixture,reviewWorld,addr } from './helpers/call-review-world.js';
import { readIdentity, encodeIdentity, prepareJudgement } from '../lib/identity-editor.js';

let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>chain.disconnect());
const hash='0x'+'12'.repeat(32);
function setup() {
    const w=reviewWorld(chain),{api,state}=w;
    const info=api.tx.identity.setIdentity({display:{Raw:'Team'},legal:{BlakeTwo256:hash},image:{Raw:'0xffff'},
        pgpFingerprint:'0x'+'ab'.repeat(20),additional:[[{Raw:'A'},{Sha256:hash}]]}).method.args[0];
    state.record={info,deposit:'9007199254740993',judgements:[]};
    state.registrar={account:addr(7),fee:'9007199254740997',fields:'3'};
    api.query.identity={identityOf:async()=>({isNone:!state.record,unwrap:()=>state.record}),
        registrars:async()=>[{isNone:true},{isNone:false,unwrap:()=>state.registrar}]};
    return {...w,info,read:()=>readIdentity(api,state.address),prepare:(action,extra={})=>prepareJudgement(api,state.address,{index:1,action,...extra})};
}
test('editing display preserves untouched non-text, hashed, additional and PGP bytes with an exact encoded deposit',async()=>{
    const w=setup(), snap=await w.read();
    assert.equal(snap.inputs.display,'Team');
    assert.equal(snap.inputs.pgpFingerprint,'0x'+'ab'.repeat(20));
    const changed=encodeIdentity(w.api,snap,{...snap.inputs,display:'0x1234'});
    const info=changed.tx.method.args[0];
    // toHuman renders hex-looking text as hex. Inspect the encoded text bytes directly.
    assert.equal(info.display.toJSON().raw,'0x307831323334');
    assert.equal(new TextDecoder().decode(info.display.asRaw.toU8a(true)),'0x1234');
    for(const k of ['legal','image','additional','pgpFingerprint'])assert.equal(info[k].toHex(),w.info[k].toHex(),k);
    assert.equal(changed.deposit,String(15630000000000n+BigInt(info.encodedLength)*60000000000n));
    assert.equal(snap.deposit,'9007199254740993');
    assert.equal(encodeIdentity(w.api,snap,snap.inputs).tx.method.args[0].toHex(),w.info.toHex());
});
test('additional keys and image are editable, UTF-8 and fingerprints are validated without truncation',async()=>{
    const w=setup(),s=await w.read();
    const change=fields=>encodeIdentity(w.api,s,{...s.inputs,...fields});
    const result=change({image:'photo',pgpFingerprint:'',additional:[...s.inputs.additional,['second','more']]});
    const value=result.tx.method.args[0];
    assert.equal(value.image.toHuman().Raw,'photo');
    assert.equal(value.pgpFingerprint.isNone,true);
    assert.equal(value.additional[1][1].toHuman().Raw,'more');
    assert.equal(value.additional[0].toHex(),w.info.additional[0].toHex());
    assert.throws(()=>change({display:'🚲'.repeat(9)}),/32 bytes/);
    assert.throws(()=>change({pgpFingerprint:'0x00'}),/fingerprint/i);
    assert.throws(()=>change({additional:[['','value']]}),/key/i);
});
test('read registrar indices without collapsing empty slots, bind requested fee and restrict cancellation',async()=>{
    const w=setup(),s=await w.read();
    assert.equal(s.registrars[0].index,1);
    assert.equal(s.registrars[0].fee,w.state.registrar.fee);
    assert.equal(s.registrars[0].fields,'3');
    const r=await w.prepare('request');
    assert.equal(r.tx.method.method,'requestJudgement');assert.equal(String(r.tx.method.args[1]),w.state.registrar.fee);
    await assert.rejects(w.prepare('cancel'),/pending/i);
    w.state.record.judgements=[[1,w.api.registry.createType('PalletIdentityJudgement',{FeePaid:99})]];
    assert.equal((await w.read()).registrars[0].status,'FeePaid');
    assert.equal((await w.prepare('cancel')).tx.method.method,'cancelRequest');
    await assert.rejects(w.prepare('request'),/pending/i);
    w.state.record.judgements=[];
    w.api.query.system.account=async()=>({data:{free:'1000000000000',reserved:'0',frozen:'0'}});
    await assert.rejects(w.prepare('request'),/balance/i);
});
test('registrar-only methods verify the current role, target bytes, masks and judgement choice',async()=>{
    const w=setup();
    const choices=[['fee',{fee:'9007199254740999'},'setFee'],['account',{address:addr(4)},'setAccountId'],
        ['fields',{fields:'17'},'setFields'],['judge',{address:addr(4),judgement:'Reasonable'},'provideJudgement']];
    for(const [mode,input] of choices)await assert.rejects(w.prepare(mode,input),/registrar/i);
    w.state.registrar.account=w.state.address;
    for(const [mode,input,method] of choices){
        const result=await w.prepare(mode,input);
        assert.equal(result.tx.method.method,method);
        if(mode==='judge')assert.equal(String(result.tx.method.args[3]),blake2AsHex(w.info.toU8a()));
    }
    await assert.rejects(w.prepare('judge',{address:addr(4),judgement:'FeePaid'}));
    await assert.rejects(w.prepare('fields',{fields:'18446744073709551616'}));
    await assert.rejects(w.prepare('force'));
});

import { prepareCallReview } from '../lib/call-review.js';
import { Window } from 'happy-dom';
import { readFileSync } from 'node:fs';
import { mountIdentityEditor } from '../lib/identity-editor-view.js';
test('judge only the reviewed target identity and invalidate changed registrar or target',async()=>{
    const w=setup();w.state.registrar.account=w.state.address;
    const input={action:'judge',index:1,address:addr(3),judgement:'Reasonable'};
    const callHex=(await w.prepare('judge',input)).tx.method.toHex();
    const prepare=(opts={})=>prepareCallReview({api:w.api,signer:w.state.address,callHex,origin:{kind:'direct',judgement:input},...opts});
    await assert.rejects(prepare({origin:{kind:'direct'}}),/privileged|unverified/i);
    await assert.rejects(prepare({origin:{kind:'multisig',multisig:w.multisig,judgement:input}}),/direct/i);
    const r=await prepare();
    assert.equal(r.model.judgement.subject,addr(3));
    assert.equal(r.model.judgement.display,'Team');
    w.state.record.info=w.api.tx.identity.setIdentity({display:{Raw:'Other'}}).method.args[0];
    await assert.rejects(r.revalidate,/review|changed/i);
    w.state.registrar.account=addr(5);
    await assert.rejects(prepare(),/registrar/i);
});
async function screen(w){
    const win=new Window({url:'https://example.org',width:320,settings:{disableJavaScriptEvaluation:true,disableJavaScriptFileLoading:true,disableCSSFileLoading:true}});
    win.document.body.innerHTML=readFileSync(new URL('../index.html',import.meta.url),'utf8').split('<body')[1].split('</body>')[0].replace(/^[^>]*>/,'');
    const root=win.document.querySelector('#identity-modal');root.style.display='flex';
    const editor=await mountIdentityEditor(root,{getContext:w.context,getSigner:async()=>({signPayload:async()=>{throw new Error('Unexpected wallet prompt');}})});
    return {win,root,editor,q:s=>root.querySelector(s),close:async()=>{editor?.destroy();w.drop();await win.happyDOM.close();}};
}
test('existing fields load from the codec, edit updates reserve and submit rechecks untouched bytes',async()=>{
    const w=setup(),x=await screen(w);
    try{
        assert.equal(x.q('#identity-display').value,'Team');
        assert.equal(x.q('#identity-pgpFingerprint').value,'0x'+'ab'.repeat(20));
        const old=x.q('#identity-modal-deposit').textContent;
        x.q('#identity-display').value='New team';
        x.q('#identity-display').dispatchEvent(new x.win.Event('input',{bubbles:true}));
        assert.notEqual(x.q('#identity-modal-deposit').textContent,old);
        const action=x.editor.save();
        const tx=await action.buildTx(w.api);
        assert.equal(tx.method.args[0].legal.toHex(),w.info.legal.toHex());
        w.state.record.info=w.api.tx.identity.setIdentity({display:{Raw:'Changed'}}).method.args[0];
        await assert.rejects(action.buildTx(w.api),/changed/i);
    }finally{await x.close();}
});
test('a non-registrar sees fees and request controls, with signer actions only after review',async()=>{
    const w=setup(),x=await screen(w);
    try{
        const action=x.q('[data-judgement-action]');
        assert.ok(action);
        assert.equal(action.querySelector('[value="judge"]'),null);
        assert.equal(action.value,'request');
        assert.match(x.q('[data-registrar-info]').textContent,/9,007\.199254740997/);
        x.q('[data-judgement-review]').click();
        for(let i=0;i<80&&!x.q('.call-review');i++)await new Promise(r=>setTimeout(r,10));
        assert.ok(x.q('.call-review'),x.q('[data-judgement-status]').textContent);
        assert.ok(x.q('.call-review').textContent.includes(w.state.registrar.account));
        x.q('.call-review-ack input').click();
        assert.equal(x.q('[data-review-confirm]')?.disabled,false);
        x.q('[data-review-cancel]').click();
        assert.equal(w.submitted.length,0);
    }finally{await x.close();}
});
test('current registrar sees all four management actions and no force controls', async()=>{
    const w=setup();w.state.registrar.account=w.state.address;
    const x=await screen(w);
    try{
        const actions=Array.from(x.root.querySelectorAll('[data-judgement-action] option'),o=>o.value);
        assert.deepEqual(actions,['request','fee','fields','account','judge']);
    }finally{await x.close();}
});

import vm from 'node:vm';
import { bodyOf } from './helpers/source.js';
test('the live dashboard save path preserves original hashes and rechecks the signed method',async()=>{
    const w=setup(),x=await screen(w);
    try{
        const script=readFileSync(new URL('../script.js',import.meta.url),'utf8'),calls=[];
        x.root.identityEditor=x.editor;
        const context=vm.createContext({document:x.win.document,TextEncoder,TextDecoder,IDENTITY_FIELD_KEYS:['display','legal','email','twitter','web','riot'],
            IDENTITY_FIELD_MAX_BYTES:32,currentWalletData:{address:w.state.address},getStoredWallet:()=>w.state.address,
            isSameAddress:(a,b)=>a===b,submitSignedTx:async request=>calls.push(request)});
        for(const name of ['showIdentityError','hideIdentityError','toIdData','submitSetIdentity']){
            if(script.includes('function '+name+'('))vm.runInContext((name==='submitSetIdentity'?'async ':'')+bodyOf(script,name),context);
        }
        x.q('#identity-display').value='New name';
        await context.submitSetIdentity();
        assert.equal(calls.length,1,x.q('#identity-modal-error').textContent);
        const tx=await calls[0].buildTx(w.api);
        assert.equal(tx.method.args[0].legal.toHex(),w.info.legal.toHex());
        assert.equal(tx.method.args[0].additional.toHex(),w.info.additional.toHex());
        await calls[0].beforeBroadcast(tx);
        await assert.rejects(calls[0].beforeBroadcast(w.api.tx.identity.clearIdentity()),/changed/i);
    }finally{await x.close();}
});
test('reviewing a judgement discloses the exact registered identity and its additional fields',async()=>{
    const w=setup();w.state.registrar.account=w.state.address;
    const x=await screen(w);
    try{
        const action=x.q('[data-judgement-action]');
        action.value='judge';action.dispatchEvent(new x.win.Event('change',{bubbles:true}));
        x.q('[data-registrar-address]').value=addr(8);
        await x.q('[data-judgement-review]').click();
        for(let i=0;i<80&&!x.q('.call-review');i++)await new Promise(r=>setTimeout(r,10));
        const target=x.q('[data-reviewed-identity]');
        assert.ok(target,'inspect target information before providing judgement');
        assert.match(target.textContent,/additional/);
        assert.ok(target.textContent.includes(hash));
        assert.ok(target.textContent.includes('Team'));
        x.q('[data-review-cancel]').click();
        assert.equal(w.submitted.length,0);
    } finally {await x.close();}
});
test('single-line controls preserve line breaks and boundary whitespace in untouched fields',async()=>{
    const w=setup();
    const info=w.api.tx.identity.setIdentity({display:{Raw:'A\nB'},web:{Raw:' test '},additional:[[{Raw:'X'},{Raw:'Y\nZ'}]]}).method.args[0];
    w.state.record.info=info;
    const x=await screen(w);
    try{
        x.q('#identity-legal').value='Other';
        const updated=(await x.editor.save().buildTx(w.api)).method.args[0];
        for(const key of ['display','web','additional'])assert.equal(updated[key].toHex(),info[key].toHex(),key);
    }finally{await x.close();}
});
test('switching accounts clears all previous fields and review actions while loading',async()=>{
    const w=setup(),x=await screen(w);
    try{
        x.editor.destroy();
        const next=mountIdentityEditor(x.root,{getContext:w.context});
        const previous=[x.q('[data-identity-extra]').childElementCount,x.q('[data-registrar-info]').textContent,x.q('[data-judgement-review]').disabled];
        (await next).destroy();
        assert.deepEqual(previous,[0,'',true]);
    }finally{await x.close();}
});
