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

import {parityReviewModels} from './helpers/parity-review-models.js';
test('in a Spanish review, text that stays English is marked English and translated text Spanish',async()=>{
    const w=new Window(),doc=w.document;
    const base=(await parityReviewModels()).direct;
    const PDEX='1000000000000';
    const models={
        ...(await parityReviewModels()),
        slash:{...base,staking:{action:'cancelDeferredSlash',slash:{era:1,index:0,validator:'v',own:PDEX,others:[]}}},
        stake:{...base,staking:{action:'reapStash',stash:'s'}},
        child:{...base,child:{action:'close',parent:{id:1,funds:PDEX},id:2,value:PDEX,description:'d',curatorFee:'0',reserve:'0'}},
        curator:{...base,child:{action:'unassign',parent:{id:1,funds:PDEX},id:2,value:PDEX,description:'d',curatorFee:'0',reserve:'0',slash:PDEX}},
        destroy:{...base,lifecycle:{action:'startDestroy',pallet:'assets',id:'1',role:'Owner',status:'Live',accounts:1,approvals:0}},
        burn:{...base,admin:{action:'burn',pallet:'assets',id:'1',reserve:'0',release:'0'}},
        owner:{...base,admin:{action:'transferOwnership',pallet:'assets',id:'1',reserve:'0',release:'0'}},
        freeze:{...base,indices:{action:'freeze',before:{index:1,encoded:'e',amount:PDEX},after:{amount:'0'}}},
        proxies:{...base,maintenance:{action:'removeProxies',count:0,definitions:[],reserved:'0',required:'0'}},
        withdraw:{...base,proxy:{action:'remove',delegate:'d',callHash:'h',reserved:'0',required:'0'}}
    };
    // The same review in both languages, text by text: equal text stayed English, different text was translated.
    const texts=(language,model)=>{
        w.localStorage.setItem('pdex_display_v1',JSON.stringify({language}));
        doc.body.innerHTML='<section></section>';
        const root=doc.querySelector('section'),stop=new AbortController();
        void confirmCallReview(root,model,{signal:stop.signal});
        const out=[],walk=node=>{
            for(const c of node.childNodes){
                if(c.nodeType===3&&c.data.trim())out.push({text:c.data,lang:c.parentElement.closest('[lang]')?.lang,tag:c.parentElement.localName});
                else if(c.nodeType===1)walk(c);
            }
        };
        walk(root);stop.abort();return out;
    };
    try{
        for(const [name,model] of Object.entries(models)){
            const en=texts('en',model),es=texts('es',model);
            assert.equal(es.length,en.length,name);
            let same=0,changed=0;
            es.forEach((x,i)=>{
                assert.equal(en[i].lang,'en',name);
                if(x.tag==='pre'||x.tag==='textarea')return;
                const stayed=x.text===en[i].text;
                if(stayed)same++;else changed++;
                assert.equal(x.lang,stayed?'en':'es',name+': '+x.text);
            });
            assert.ok(same&&changed,name);
        }
    }finally{await w.happyDOM.close();}
});

test('Spanish batch controls keep pallet names, methods and imported bytes exact', async () => {
    const win = new Window(), root = win.document.body;
    try {
        win.localStorage.setItem('pdex_display_v1', '{"language":"es"}');
        const f = loadFixture('metadata-mainnet-394.json'), registry = registryFromMetadata(f.metadata);
        const ui = mountScaleCallWorkspace(root, { getContext: () => ({ ...f, registry, metadata: registry.metadata }) });
        const get = selector => root.querySelector(selector);
        for (const [selector, value] of [['[data-scale-pallet]', 'Utility'], ['[data-scale-method]', 'batch_all']]) {
            const el = get(selector); el.value = value; el.dispatchEvent(new win.Event('change'));
        }
        assert.equal(get('[data-scale-add]').textContent, 'Añadir elemento');
        assert.equal(get('[data-batch-import]').textContent, 'Insertar llamada');
        for (const hex of ['0x000004ab', '0x000004cd']) {
            get('[data-batch-input]').value = hex;
            get('[data-batch-import]').click();
        }
        assert.equal(get('[data-move-up="1"]').getAttribute('aria-label'), 'Subir elemento 2');
        get('[data-move-up="1"]').click();
        assert.equal(get('[data-scale-remove]').textContent, 'Eliminar elemento 1');
        assert.equal(get('[data-scale-path="args.calls[0].pallet"]').value, 'System');
        assert.equal(get('[data-scale-path="args.calls[0].method"]').value, 'remark');
        assert.equal(get('[data-scale-path="args.calls[0].args.remark"]').value, '0xcd');
        ui.destroy();
    } finally { await win.happyDOM.close(); }
});
