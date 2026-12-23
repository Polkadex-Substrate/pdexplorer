import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Window} from 'happy-dom';
import {language,label} from '../lib/parity-language.js';
import {mountSettings} from '../lib/explorer-settings.js';
import {confirmCallReview} from '../lib/call-review-view.js';
import {mountScaleCallWorkspace} from '../lib/scale-call-view.js';
import {loadFixture,registryFromMetadata} from './helpers/extrinsic-builders.js';

test('language selector persists only supported locales, provides exact fallback and reset',async()=>{
    const w=new Window(),root=w.document.body;
    try{
        const store=w.localStorage;
        const close=mountSettings(root,{storage:store,current:()=>({}),refresh:()=>{}});
        const picker=root.querySelector('[data-settings-language]');
        assert.ok(picker);assert.equal(picker.value,'en');picker.value='es';picker.onchange();
        assert.equal(language(w.document),'es');
        assert.equal(label('es','Cancel'),'Cancelar');
        assert.equal(label('es','constructor'),'constructor');
        assert.equal(label('es','pallet.transfer_keep_alive'),'pallet.transfer_keep_alive');
        assert.equal(label('xx','Cancel'),'Cancel');
        const prefs=JSON.parse(decodeURIComponent(root.querySelector('[data-settings-export]').href.split(',')[1]));
        assert.equal(prefs.language,'es');
        root.querySelector('[data-settings-reset]').click();assert.equal(language(w.document),'en');
        close();
    }finally{await w.happyDOM.close();}
});
test('Spanish review preserves data, long payloads and focus through reconnection',async()=>{
    const w=new Window({width:320}),doc=w.document;
    try{
        doc.body.innerHTML='<button>Open</button><section></section>';const start=doc.querySelector('button'),root=doc.querySelector('section');
        w.localStorage.setItem('pdex_display_v1',JSON.stringify({language:'es'}));
        const callHex='0x'+'de'.repeat(20000),signer='Cancel',call={section:'utility',method:'batchAll',args:['9007199254740993']};
        const model={kind:'direct',signer,executionAccount:'address',callHex,outerHex:callHex,call,fee:'1000000000001',
            tip:'0',nonce:'123',validUntil:900,era:'0x05',payload:{genesisHash:'genesis',transactionVersion:3,specVersion:394}};
        for(const cancel of [false,true]){
            start.focus();const ac=new AbortController(),decision=confirmCallReview(root,model,{signal:ac.signal});
            assert.equal(doc.activeElement.textContent,'Revisar transacción');
            assert.equal(doc.activeElement.lang,'es');
            assert.ok([...root.querySelectorAll('dd')].some(x=>x.textContent===signer));
            assert.match(root.textContent,/1\.000000000001 PDEX/);
            assert.deepEqual(JSON.parse(root.querySelector('pre').textContent),call);
            assert.equal(root.querySelector('[data-review-inner]').value,callHex);
            assert.equal(root.querySelector('[data-review-cancel]').textContent,'Cancelar');
            if(cancel)root.querySelector('[data-review-cancel]').click();else ac.abort();
            assert.equal(await decision,false);assert.equal(doc.activeElement,start);
        }
    }finally{await w.happyDOM.close();}
});
test('call editor localizes actions without changing pallet and method names',async()=>{
    const win=new Window(),root=win.document.body;
    try{
        win.localStorage.setItem('pdex_display_v1','{"language":"es"}');
        const f=loadFixture('metadata-mainnet-394.json'),registry=registryFromMetadata(f.metadata);
        const ui=mountScaleCallWorkspace(root,{getContext:()=>({...f,registry,metadata:registry.metadata})});
        assert.equal(root.querySelector('[data-scale-encode]').textContent,'Codificar llamada');
        const pallet=root.querySelector('[data-scale-pallet]');pallet.value='System';pallet.dispatchEvent(new win.Event('change'));
        assert.equal(win.document.activeElement,root.querySelector('[data-scale-method]'));
        assert.ok([...win.document.activeElement.options].some(x=>x.textContent==='remark'));
        ui.destroy();
    }finally{await win.happyDOM.close();}
});
