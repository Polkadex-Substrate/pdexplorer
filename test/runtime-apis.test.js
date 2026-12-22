import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {u8aToHex,compactAddLength,u8aConcat} from '@polkadot/util';
import {blake2AsHex} from '@polkadot/util-crypto';
import {chainFixture} from './helpers/call-review-world.js';
import {runtimeCatalog,runRuntimeQuery,queryLink,loadQuery} from '../lib/runtime-apis.js';

let chain,metadata;
const apiName='AssetConversionApi',method='quote_price_tokens_for_exact_tokens';
const amount='9007199254740993123456789';
const block='0x'+'42'.repeat(32);
const query={at:'42',api:apiName,method,values:{amount}};
before(async()=>{
    chain=await chainFixture();
    // Real 394 portable types with a small v15 method inventory. The saved
    // v14 fixture has no runtime API declarations of its own.
    const apis=[{name:apiName,docs:['Price API'],methods:[{name:method,inputs:[{name:'amount',type:6}],output:6,docs:['Exact output.']}]},
        {name:'SessionKeys',methods:[{name:'generate_session_keys',inputs:[],output:6}]}];
    const v15=chain.registry.createType('MetadataV15',{...Object.fromEntries(chain.runtimeMetadata.asV15),pallets:[],apis});
    metadata=u8aToHex(u8aConcat(Uint8Array.of(1),compactAddLength(u8aConcat(Uint8Array.of(109,101,116,97,15),v15.toU8a()))));
});
after(async()=>chain.disconnect());
export function world(){
    const log=[],data={metadata,version:1,output:u8aToHex(chain.registry.createType('u128',amount).toU8a())};
    const api={genesisHash:chain.genesisHash,rpc:{chain:{getBlockHash:async n=>n===42?block:null,getFinalizedHead:async()=>block},
        state:{getRuntimeVersion:async at=>{
            assert.equal(at,block);
            return {specVersion:394,apis:[[blake2AsHex(apiName,64),data.version],[blake2AsHex('SessionKeys',64),1]]};
        },call:async(name,input,at)=>{
            log.push([name,input,at]);
            if(name==='Metadata_metadata_at_version') return input==='0x0f000000'?data.metadata:'0x00';
            return data.output;
        }}}};
    return {api,log,data};
}
test('typed metadata lookup and execution use the same historical block and preserve u128 values',async()=>{
    const {api,log,data}=world();
    const catalog=await runtimeCatalog(api,'42');
    assert.equal(catalog?.block,block);
    assert.equal(catalog.apis[0].name,apiName);
    assert.match(catalog.apis[0].methods[0].docs,/Exact output/);
    assert.equal(catalog.apis[0].methods[0].fields[0].type,6);
    const result=await runRuntimeQuery(catalog,query);
    assert.equal(result.hex,data.output);
    assert.equal(result.value,amount);
    assert.deepEqual(log.at(-1),[apiName+'_'+method,data.output,block]);
    assert.equal(catalog.registry===chain.registry,false);
    assert.equal((await runtimeCatalog(api)).block,block);
});
test('query sharing is data only and bound to a block and metadata schema',async()=>{
    const {api,log}=world(), catalog=await runtimeCatalog(api,'42');
    const url=queryLink(catalog,query);
    assert.ok(url?.startsWith('#api='));
    const loaded=loadQuery(url);
    assert.equal(loaded.at,block);
    assert.equal(loaded.values.amount,amount);
    assert.equal(log.filter(([name])=>!name.startsWith('Metadata_')).length,0);
    assert.throws(()=>loadQuery('#api='+encodeURIComponent('{"__proto__":{}}')));
    assert.throws(()=>loadQuery('#api='+'x'.repeat(8193)));
    await assert.rejects(runRuntimeQuery(catalog,{...loaded,schema:'0x00'}));
});
for (const name of ['missing metadata','version','archive','invalid block','timeout']) test(name+' surfaces an actionable failure',async()=>{
    const {api,data}=world();
    if(name==='missing metadata') data.metadata='0x00';
    if(name==='version') {
        data.version=0;
        const c=await runtimeCatalog(api,'42');
        await assert.rejects(runRuntimeQuery(c,query),/version/i);
        return;
    }
    if(name==='archive') api.rpc.state.getRuntimeVersion=async()=>{throw new Error('pruned');};
    if(name==='timeout') api.rpc.chain.getFinalizedHead=()=>new Promise(()=>{});
    await assert.rejects(runtimeCatalog(api,name==='invalid block'?'-1':'',{timeoutMs:name==='timeout'?10:5000}),/metadata|version|archive|block|timed out/i);
});
test('unknown and stateful calls, invalid input and wrong block cannot run or fall back',async()=>{
    const {api,log}=world(),c=await runtimeCatalog(api,'42');
    for (const q of [{...query,api:'SessionKeys',method:'generate_session_keys',values:{}},{...query,method:'unknown'},
        {...query,values:{amount:'1.25'}},{...query,at:'2'}]) await assert.rejects(runRuntimeQuery(c,q));
    assert.ok(log.every(([name])=>name.startsWith('Metadata_')));
});
test('noncanonical and trailing results are decode errors',async()=>{
    const {api,data}=world(),c=await runtimeCatalog(api,'42');
    data.output+='00';
    await assert.rejects(runRuntimeQuery(c,query),/decode/i);
});
test('keyboard query UI saves, restores and shares only pinned inputs, clears stale output',async()=>{
    const {Window}=await import('happy-dom');
    const {mountRuntimeApis}=await import('../lib/runtime-apis-view.js');
    const win=new Window({url:'https://example.test/runtime',width:320}),root=win.document.body;
    const {api,log}=world(),q=s=>root.querySelector(s),tick=()=>new Promise(resolve=>setTimeout(resolve,30));
    let link;
    const mount=()=>mountRuntimeApis(root,{getApi:()=>api,write:async value=>{link=value;}});
    let stop=mount();
    try {
        const details=q('details');assert.ok(details);
        details.open=true;
        details.dispatchEvent(new win.Event('toggle'));
        for(let i=0;i<20&&!q('[data-scale-path="args.amount"]');i++)await tick();
        const field=q('[data-scale-path="args.amount"]');
        assert.ok(field,root.textContent);
        assert.match(root.textContent,/Exact output/);
        field.value=amount;field.dispatchEvent(new win.Event('input',{bubbles:true}));
        q('[data-api-run]').click();await tick();
        assert.match(q('[data-api-output]').textContent,new RegExp(amount));
        q('[data-api-save]').click();q('[data-api-share]').click();await tick();
        assert.ok(link.startsWith('https://example.test/runtime#api='));
        const runs=()=>log.filter(([n])=>n===apiName+'_'+method).length;
        assert.equal(runs(),1);
        field.value='1';field.dispatchEvent(new win.Event('input',{bubbles:true}));
        assert.equal(q('[data-api-output]').textContent,'');
        q('[data-api-restore]').click();await tick();
        assert.equal(q('[data-scale-path="args.amount"]').value,amount);
        assert.equal(q('[data-api-block]').value,block);
        stop();win.location.hash=new URL(link).hash;stop=mount();await tick();
        assert.ok(q('details').open);
        assert.equal(q('[data-scale-path="args.amount"]').value,amount);
        assert.equal(runs(),1);
    } finally {stop?.();await win.happyDOM.close();}
});
test('a shared query opened before the API connects survives the initial connection notification',async()=>{
    const {Window}=await import('happy-dom');
    const {mountRuntimeApis}=await import('../lib/runtime-apis-view.js');
    const {api,log}=world();
    const link=queryLink(await runtimeCatalog(api,'42'),query);
    const win=new Window({url:'https://example.test/runtime'+link});
    let ready,notify;
    const root=win.document.body;
    const stop=mountRuntimeApis(root,{getApi:()=>new Promise(resolve=>{ready=resolve;}),watch:cb=>{notify=cb;}});
    try {
        notify();ready(api);await new Promise(resolve=>setTimeout(resolve,50));
        assert.equal(root.querySelector('[data-scale-path="args.amount"]')?.value,amount);
        assert.ok(log.every(([name])=>name.startsWith('Metadata_')));
        notify();
        assert.equal(root.querySelector('[data-scale-path="args.amount"]'),null);
    } finally {stop();await win.happyDOM.close();}
});
