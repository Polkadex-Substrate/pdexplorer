import {before,test} from 'node:test';
import assert from 'node:assert/strict';
import {Keyring} from '@polkadot/keyring';
import {cryptoWaitReady} from '@polkadot/util-crypto';
import {u8aToHex,hexToU8a} from '@polkadot/util';
import {Window} from 'happy-dom';
import {messageDraft,signMessage,verifyMessage,mountMessageSigning} from '../lib/message-signing.js';
import {createWalletConnectSigner} from '../lib/walletconnect-signer.js';

let pair;
before(async()=>{await cryptoWaitReady();pair=new Keyring({type:'sr25519',ss58Format:88}).addFromUri('//Alice');});
const sign=data=>u8aToHex(pair.sign(hexToU8a(data),{withType:true}));
function world() {
    const state={address:pair.address,source:'polkadot-js',revision:1,origin:'https://example.test',genesis:'0xab'};
    const draft=messageDraft(state,'text','0x41 ');
    const calls=[];
    const signer={signRaw:async request=>{calls.push(request);return {signature:sign(request.data)};},
        signPayload:()=>assert.fail('never sign a transaction')};
    const run=(extra={})=>signMessage({draft,getContext:()=>state,resolve:async()=>({signer,account:pair,key:state.source}),...extra});
    return {state,draft,calls,signer,run};
}
test('explicit UTF-8, literal hex and exact verification bytes',async()=>{
    const w=world();
    assert.equal(w.draft?.data,'0x3078343120');
    assert.equal(messageDraft(w.state,'hex','0x41').data,'0x41');
    assert.equal(messageDraft(w.state,'text','✓').data,'0xe29c93');
    assert.ok(Object.isFrozen(w.draft));
    const result=await w.run();
    assert.deepEqual(w.calls,[{address:pair.address,data:w.draft.data,type:'bytes'}]);
    assert.equal(result.encoding,'raw');
    assert.equal(result.signedBytes,w.draft.data);
    assert.equal(verifyMessage(w.draft.data,result.signature,pair.address),'raw');
    assert.throws(()=>verifyMessage('0x41',result.signature,pair.address));
});
test('WalletConnect signs Bytes wrapping and records what actually verified',async()=>{
    const w=world();w.state.source='walletconnect';
    const draft=messageDraft(w.state,'hex','0xab00');
    const signer=createWalletConnectSigner({request:async(method,params)=>{
        assert.equal(method,'polkadot_signMessage');
        return {signature:sign(params.data)};
    }});
    const result=await w.run({draft,resolve:async()=>({signer,key:'walletconnect',account:pair})});
    assert.equal(result?.encoding,'wrapped');
    assert.equal(result.signedBytes,'0x3c42797465733eab003c2f42797465733e');
    assert.equal(verifyMessage(draft.data,result.signature,pair.address),'wrapped');
});
for (const raw of ['0x','0x1',' 0x00','00','0xzz','0x00 ']) test('reject malformed bytes '+raw,()=>{
    assert.throws(()=>messageDraft(world().state,'hex',raw),/hex/i);
});
for (const change of ['source','address','revision','genesis','origin','unsupported','wrongAccount','declined','wrongMessage','after']) test('reject '+change,async()=>{
    const w=world();
    const resolve=async()=>{
        if (change in w.state) w.state[change]='changed';
        if(change==='after'||change==='declined'||change==='wrongMessage')w.signer.signRaw=async p=>{
            if(change==='declined')throw new Error('Declined');
            if(change==='after')w.state.revision++;
            return {signature:sign(change==='wrongMessage'?'0x01':p.data)};
        };
        return {key:'polkadot-js',account:change==='wrongAccount'?{address:'bad'}:pair,signer:change==='unsupported'?{}:w.signer};
    };
    await assert.rejects(w.run({resolve}));
    assert.equal(w.calls.length,0);
});
test('review displays full untrusted payload, requires confirmation and clears exported data on edit',async()=>{
    const w=world(),win=new Window({width:320}),root=win.document.body;
    const q=s=>root.querySelector(s);
    let saved,changed;
    try{
        mountMessageSigning(root,{getContext:()=>w.state,watch:cb=>{changed=cb;return ()=>{};},
            resolve:async()=>({signer:w.signer,key:w.state.source,account:pair}),save:data=>{saved=data;}});
        const message=q('[data-message]');
        assert.ok(message);
        message.value='<img src=x> ';
        q('[data-preview-message]').click();
        assert.equal(w.calls.length,0);
        const preview=q('[data-message-review]');
        assert.ok(preview.textContent.includes(pair.address));
        assert.match(preview.textContent,/https:\/\/example.test/);
        assert.match(preview.textContent,/0x3c696d67207372633d783e20/);
        assert.equal(root.querySelector('img'),null);
        const confirm=q('[data-sign-message]');
        assert.equal(win.document.activeElement,confirm);
        confirm.click();confirm.click();
        await new Promise(resolve=>setTimeout(resolve,20));
        assert.equal(w.calls.length,1);
        q('[data-save-signature]').click();
        assert.equal(saved.encoding,'raw');
        assert.ok(saved.signature);
        message.dispatchEvent(new win.Event('input',{bubbles:true}));
        assert.equal(q('[data-save-signature]'),null);
        q('[data-preview-message]').click(); changed();
        assert.equal(q('[data-sign-message]'),null);
    } finally {await win.happyDOM.close();}
});
test('a proxy or multisig has no message signing key',()=>{
    for (const source of ['proxy','multisig',null]) assert.throws(()=>messageDraft({...world().state,source},'text','ok'),/signing wallet/);
});
test('Utilities connects the active source, clears on teardown and reports verified representation',async()=>{
    const {readFileSync}=await import('node:fs');
    const script=readFileSync(new URL('../script.js',import.meta.url),'utf8');
    const page=script.slice(script.indexOf('function renderUtilitiesPage()'),script.indexOf('// ─── /developers'));
    assert.ok(page.includes('pageScope.add(mountMessageSigning'));
    assert.match(page,/keys:\s*\[draft.source\]/);
    assert.match(page,/needs:\s*'signRaw'/);
    assert.ok(page.includes('verifyMessage('));
});
