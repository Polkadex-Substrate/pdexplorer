import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Window} from 'happy-dom';
import {loadFixture,registryFromMetadata} from './helpers/extrinsic-builders.js';
import {mountScaleCallWorkspace} from '../lib/scale-call-view.js';
import {customCatalog,describeOrigin,eventRows,mountRuntimeTools} from '../lib/runtime-tools.js';
import {decodeRaw} from '../lib/raw-decoder.js';
const fixture=loadFixture('metadata-mainnet-394.json'),registry=registryFromMetadata(fixture.metadata);
const context={...fixture,registry,metadata:registry.metadata};
const id='0x'+'12'.repeat(32);

test('all active custom pallets expose metadata field types and storage links',()=>{
    const catalog=customCatalog(registry);
    for(const name of ['AssetConversion','PoolAssets','SafeMode','TxPause','MultiBlockMigrations','Ismp',
        'IsmpGrandpa','IsmpParams','HyperFungibleToken','Mixnet']){
        const row=catalog.find(x=>x.name===name);
        assert.ok(row?.storage.length,name);
        assert.ok(row.calls.length,name);
        if(name!=='Mixnet')assert.ok(row.events.length,name);
    }
    const h=catalog.find(x=>x.name==='HyperFungibleToken');
    assert.ok(h.storage.some(x=>x.href==='/chain-state?pallet=hyperFungibleToken&item=refundTerms'));
    assert.match(h.events.find(x=>x.name==='TokenSent').fields,/commitment.*H256/);
    assert.match(h.events.find(x=>x.name==='TokenSent').fields,/amount.*u128/);
    assert.match(h.calls.find(x=>x.name==='send').fields,/amount/i);
});
test('spec 394 origin rules distinguish disabled, system, privileged and unsigned calls',()=>{
    assert.match(describeOrigin('PoolAssets','create',394),/conversion/i);
    assert.match(describeOrigin('SafeMode','enter',394),/disabled/i);
    assert.match(describeOrigin('TxPause','pause',394),/Root/);
    assert.match(describeOrigin('Ismp','handle_unsigned',394),/unsigned/i);
    assert.match(describeOrigin('HyperFungibleToken','send',394),/signed/i);
    assert.match(describeOrigin('HyperFungibleToken','send',395),/unverified/i);
});
test('bridge commitments and exact values survive inspection, without remote success claims',()=>{
    const e={section:'hyperFungibleToken',method:'TokenSent',data:['sender','dest','9007199254740993',{evm:1},id]};
    const rows=eventRows(registry,[{event:e},{event:{...e,method:'TokenReceived'}}],'HyperFungibleToken','TokenSent');
    assert.equal(rows.length,1);assert.equal(rows[0].commitment,id);
    assert.equal(rows[0].amount,'9007199254740993');
    assert.equal(Object.hasOwn(rows[0],'settled'),false);
});
test('the common composer and nested decoder preserve a real TxPause call in Utility.batch',()=>{
    const lookup=(p,m)=>customCatalog(registry).find(x=>x.name===p)?.calls.find(x=>x.name===m);
    const entry=lookup('TxPause','pause');assert.ok(entry);
    const method=registry.createType('Call',{callIndex:new Uint8Array(entry.index),args:[['System','remark']]});
    const utility=registry.metadata.pallets.find(p=>p.name.toString()==='Utility');
    const hex=registry.createType('Call',{callIndex:new Uint8Array([Number(utility.index),0]),args:[[method]]}).toHex();
    const decoded=decodeRaw(context,'call',hex);
    assert.match(JSON.stringify(decoded.call),/TxPause/);
    assert.match(JSON.stringify(decoded.call),/pause/);
});
test('read-only disclosure sends the right draft to the shared editor, labels bridge finality and drops stale queries',async()=>{
    const w=new Window(),doc=w.document;
    try{
        doc.body.innerHTML='<section></section><aside></aside>';
        const root=doc.querySelector('section'),editor=mountScaleCallWorkspace(doc.querySelector('aside'),{getContext:()=>context});
        let resolve,reads=0;
        const api={registry,runtimeVersion:{specVersion:394},rpc:{chain:{getFinalizedHead:()=>new Promise(r=>{resolve=r;reads++;})}}};
        const close=mountRuntimeTools(root,{getApi:()=>api,editor});
        const el=k=>root.querySelector('[data-tools-'+k+']');
        assert.ok(el('panel'));el('panel').open=true;el('panel').ontoggle();
        el('pallet').value='HyperFungibleToken';el('pallet').onchange();
        assert.match(root.textContent,/settlement/i);
        assert.equal(root.querySelector('a[href^="https://swap.polkadex.ee/"]').hostname,'swap.polkadex.ee');
        assert.equal(reads,0);
        el('call').value='send';el('call').onchange();el('compose').click();
        assert.equal(doc.querySelector('[data-scale-method]').value,'send');
        const pending=el('read').onclick();
        assert.equal(reads,1);
        el('pallet').value='TxPause';el('pallet').onchange();
        resolve(id);await pending;assert.equal(el('status').textContent,'');
        close();editor.destroy();assert.equal(root.textContent,'');
    }finally{await w.happyDOM.close();}
});
test('consensus restart is never labeled as a wallet report',()=>{
    assert.match(describeOrigin('Beefy','set_new_genesis',394),/Root/);
});
test('finalized read displays the selected bridge commitment and pause state at one block',async()=>{
    const w=new Window(),root=w.document.body;
    const at={registry,query:{
        system:{events:async()=>[{event:{section:'hyperFungibleToken',method:'TokenSent',data:['a','b','12',{evm:1},id]}}]},
        safeMode:{enteredUntil:async()=>({isNone:true})},txPause:{pausedCalls:async()=>({isNone:false})},
        multiBlockMigrations:{cursor:async()=>({isNone:true})}
    }};
    const api={registry,runtimeVersion:{specVersion:394},rpc:{chain:{getFinalizedHead:async()=>id,getHeader:async h=>h===id?{number:100}:null}},
        at:async hash=>hash===id?at:null};
    try{
        const close=mountRuntimeTools(root,{getApi:()=>api,editor:{}});
        const el=k=>root.querySelector('[data-tools-'+k+']');
        assert.ok(el('panel'));el('panel').open=true;el('panel').ontoggle();
        el('pallet').value='HyperFungibleToken';el('pallet').onchange();
        el('event').value='TokenSent';el('event').onchange();await el('read').onclick();
        assert.match(el('status').textContent,/#100.*paused/i);
        assert.ok(el('rows').textContent.includes(id));
        el('call').onchange();assert.equal(el('rows').textContent,'');
        close();
    }finally{await w.happyDOM.close();}
});
test('on-chain u128s stay exact decimal raw units in event details',()=>{
    const amount=registry.createType('u128','900719925474099300000000000000');
    const e={section:'hyperFungibleToken',method:'TokenSent',data:['sender','dest',amount,{evm:1},id]};
    const [row]=eventRows(registry,[{event:e}],'HyperFungibleToken','TokenSent');
    assert.equal(row.amount,amount.toString());
});
