import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chainFixture, reviewWorld, addr } from './helpers/call-review-world.js';
import { prepareMultisig } from '../lib/multisig.js';
import { makeDraft, openDraft, verifyDraft } from '../lib/multisig-draft.js';
let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>chain.disconnect());
function setup(){
    const w=reviewWorld(chain);
    const pending={when:{height:251,index:4},approvals:[addr(2)],depositor:addr(2),deposit:'999'};
    return {...w,pending,save:()=>makeDraft(w.api,w.multisig,w.callHex),load:text=>openDraft(w.api,w.multisig,text)};
}
test('draft includes provenance, a re-derived wallet and decoded call bytes with no signatures',async()=>{
    const w=setup(), text=await w.save();
    const data=JSON.parse(text);
    assert.equal(data.schemaVersion,1);
    assert.equal(data.runtime.specVersion,394);
    assert.match(data.runtime.metadataFingerprint,/^0x[0-9a-f]{64}$/);
    assert.equal(data.callHex,w.callHex);
    assert.match(data.callHash,/^0x[0-9a-f]{64}$/);
    assert.equal(data.pending,null);
    assert.equal(data.wallet.address,w.multisig.address);
    assert.equal(/signature|secret|source|private/i.test(text),false);
    const opened=await w.load(text);
    assert.equal(opened.mode,'initiate');
    assert.equal(opened.call.method,'transfer_keep_alive');
    assert.equal(w.submitted.length,0);
});
test('mismatched chain, runtime, wallet, hash, call or extra signing fields reject before approval',async()=>{
    const w=setup(),text=await w.save();
    for(const change of [d=>d.kind='x',d=>d.schemaVersion=2,d=>d.runtime.genesisHash='0x00',d=>d.runtime.specVersion++,
        d=>d.runtime.metadataFingerprint='0x00',d=>d.runtime.transactionVersion++,d=>d.wallet.address=addr(4),
        d=>d.wallet.threshold=1,d=>d.callHash='0x00',d=>d.callHex+='00',d=>d.signature='0x00']){
        const draft=JSON.parse(text);change(draft);
        await assert.rejects(w.load(JSON.stringify(draft)));
    }
    await assert.rejects(openDraft(w.api,{...w.multisig,address:addr(3)},text));
    assert.equal(w.submitted.length,0);
});
test('only the matching pending timepoint and depositor permit approval, including at final review',async()=>{
    const w=setup(),empty=await w.save();w.state.pending=w.pending;
    await assert.rejects(w.load(empty),/pending|changed/i);
    const text=await w.save(), data=JSON.parse(text);
    assert.deepEqual(data.pending,{height:'251',index:'4',depositor:addr(2)});
    const draft=await w.load(text);
    assert.equal(draft.mode,'approve');
    const prepare=()=>prepareMultisig({api:w.api,multisig:w.multisig,signer:w.pair.address,callHex:w.callHex,mode:'approve'});
    const fresh=await prepare();
    assert.equal(fresh.kind,'execute');
    assert.doesNotThrow(()=>verifyDraft(w.api,draft,fresh));
    w.state.pending.depositor=addr(3);
    await assert.rejects(w.load(text),/pending|changed/i);
    const changed=await prepare();
    assert.throws(()=>verifyDraft(w.api,draft,changed),/pending|changed/i);
    w.state.pending.depositor=addr(2);w.state.pending.when.index++;
    await assert.rejects(w.load(text),/pending|changed/i);
    w.state.pending=null;
    await assert.rejects(w.load(text),/pending|changed/i);
});

import { Window } from 'happy-dom';
import { createMultisigUI } from '../lib/multisig-view.js';
import { createMultisigStore } from '../lib/multisig.js';
test('export and check a pending draft in the selected wallet, without opening a signer',async()=>{
    const w=setup(),win=new Window({url:'https://example.org',width:320});
    try{
        w.state.pending=w.pending;
        w.api.query.multisig.multisigs.entries=async()=>[];
        const root=win.document.body, q=s=>root.querySelector(s),storage=win.localStorage;
        const store=createMultisigStore(storage),m=store.save(w.multisig);
        const files=[];let asked=0;
        const ui=createMultisigUI({store,storage,api:()=>w.api,selected:()=>m.address,
            accounts:async()=>{asked++;return [];},download:(...args)=>files.push(args)});
        await ui.mountPending(root,m);
        const field=q('.multisig-new-call');
        field.value=w.callHex;
        const save=q('[data-draft-save]');assert.ok(save,'export a draft');
        await save.onclick();
        assert.equal(files[0][1],await w.save());
        const input=q('[data-draft-open]');
        Object.defineProperty(input,'files',{value:[{size:1200,text:async()=>files[0][1]}]});
        await input.onchange();
        const status=q('[data-draft-status]');
        assert.match(status.textContent,/Balances.*transfer_keep_alive/);
        assert.match(status.textContent,/251/);
        assert.equal(q('.multisig-new').textContent.trim(),'Review approval');
        w.state.pending=null;
        q('.multisig-new').click();
        for(let n=0;n<30 && !/changed/i.test(status.textContent);n++)await new Promise(r=>setTimeout(r,10));
        assert.match(status.textContent,/changed/i);
        assert.equal(asked,0);
        assert.equal(w.submitted.length,0);
        field.dispatchEvent(new win.Event('input'));
        assert.equal(q('.multisig-new').textContent.trim(),'Review transaction');
    }finally{await win.happyDOM.close();}
});
