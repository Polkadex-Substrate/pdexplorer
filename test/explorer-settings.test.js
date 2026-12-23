import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Window} from 'happy-dom';
import {createSourceRegistry} from '../lib/wallet-sources.js';
import {snapshot,updateMetadata,preferences,paintAccount,parseOverrides,queryOverride,mountSettings} from '../lib/explorer-settings.js';

test('network snapshot identifies actual source, spec and exact v14 bytes',async()=>{
    const x=await snapshot();
    assert.equal(x?.specVersion,394);
    assert.equal(x.blockNumber,13494792);
    assert.equal(x.metadataSha256,'5b8017cde655c4fcc64cd63f76ff4e3915e0ae1491327ed34deed467f32b860a');
    assert.match(x.metadata,/^0x6d6574610e/);
    assert.equal(x.ss58Format,88);assert.equal(x.tokenDecimals,12);
    assert.equal(x.tokenSymbol,'PDEX');
    assert.ok(!('extrinsics' in x));
});
async function session(){
    const data=await snapshot(),sent=[];
    const wallet={accounts:{get:async()=>[{address:'alice'}]},metadata:{provide:async x=>{sent.push(x);return true;}}};
    const sources=createSourceRegistry({getInjected:()=>({demo:{enable:async()=>wallet}}),toAddress:a=>a});
    const api={genesisHash:{toHex:()=>data?.genesisHash},runtimeVersion:{specVersion:394,transactionVersion:3},
        rpc:{state:{getMetadata:{raw:async()=>data?.metadata}}}};
    const state={api,address:'alice',source:'demo',revision:1};
    return {data,sent,wallet,sources,state,current:()=>({...state})};
}
test('metadata goes only to explicitly chosen extension on an exact mainnet match',async()=>{
    const s=await session();
    assert.equal(typeof s.sources.metadata,'function');
    assert.equal(s.sources.metadata('demo'),null);
    assert.equal(await updateMetadata(s),'accepted');
    assert.equal(s.sent.length,1);
    const [d]=s.sent;
    assert.equal(d.rawMetadata,s.data.metadata);assert.equal(d.genesisHash,s.data.genesisHash);
    assert.equal(d.types.TAssetConversion,'Lookup652');
    assert.equal(d.userExtensions.ChargeAssetTxPayment.extrinsic.assetId,'Lookup652');
    assert.ok(!('address' in d));
    s.wallet.metadata.provide=async()=>false;
    await assert.rejects(()=>updateMetadata(s),/declined/i);
});
test('mismatched metadata, unsupported wallet, chain or account changes abort before provide',async()=>{
    for(const change of [
        s=>{s.state.api.genesisHash.toHex=()=>'';},
        s=>{s.state.api.runtimeVersion.specVersion=395;},
        s=>{s.state.api.rpc.state.getMetadata.raw=async()=>'0x00';},
        s=>{s.state.api.rpc.state.getMetadata.raw=async()=>{s.state.revision++;return s.data.metadata;};},
        s=>{s.wallet.accounts.get=async()=>[{address:'bob'}];},
        s=>{delete s.wallet.metadata;},
        s=>{s.state.address=null;}
    ]){
        const s=await session();change(s);
        await assert.rejects(()=>updateMetadata(s),/wallet|metadata|account|mainnet|changed|runtime/i);assert.deepEqual(s.sent,[]);
    }
});
test('only display choices are exported and reset, and menu identity stays text safe',()=>{
    const win=new Window(),store=win.localStorage;store.setItem('token','secret');
    const pref=preferences(store);
    assert.deepEqual(pref?.read(),{address:'short',icon:'none'});
    pref.save({address:'full',icon:'dots',addressBook:'secret'});
    assert.deepEqual(pref.read(),{address:'full',icon:'dots'});
    const root=win.document.body;
    paintAccount(root,'a'.repeat(48),'<wallet>',pref.read());
    assert.ok(root.textContent.includes('a'.repeat(48)));
    assert.equal(root.querySelector('wallet'),null);
    assert.ok(root.querySelector('svg[aria-hidden="true"]'));
    pref.reset();assert.equal(store.getItem('token'),'secret');
    paintAccount(root,'a'.repeat(48),'',pref.read());assert.ok(root.textContent.includes('…'));
    assert.equal(root.querySelector('svg'),null);
    return win.happyDOM.close();
});
const custom={version:1,specVersion:394,types:{LocalCount:'u32'},
    rpc:{name:'count',method:'state_getStorage',params:['0x0102'],result:'LocalCount'}};
test('isolated versioned developer definitions reject unsafe names, writes and mismatched types',()=>{
    const parse=x=>parseOverrides(JSON.stringify({...custom,...x}));
    assert.equal(parse({})?.rpc.name,'count');
    for(const change of [{version:2},{types:{AccountId:'u32'}},{types:{LocalCount:'Call'}},{endpoint:'wss://unexpected'},
        {rpc:{...custom.rpc,method:'author_submitExtrinsic'}},{rpc:{...custom.rpc,params:['bad']}},{types:{LocalCount:{constructor:'u32'}}}]){
        assert.throws(()=>parse(change),/invalid|unsupported|hex/i);
    }
});
test('direct read checks version before the isolated decode and terminates on cancellation',()=>{
    const posted=[],results=[];
    const worker={postMessage:data=>posted.push(data),terminate:()=>posted.push('end')};
    const run=()=>queryOverride('wss://node.test',JSON.stringify(custom),x=>results.push(x),()=>worker);
    const reply=data=>worker.onmessage({data:{state:'ready',...data}});
    run();assert.equal(posted[0]?.action,'open');assert.equal(posted[0].developer,false);
    reply({network:'Polkadex mainnet'});assert.equal(posted.at(-1).method,'state_getRuntimeVersion');
    reply({result:{specVersion:395}});assert.match(results.at(-1),/version/i);assert.equal(posted.at(-1),'end');
    run();reply({network:'Polkadex mainnet'});reply({result:{specVersion:394}});
    assert.equal(posted.at(-1).method,'state_getStorage');reply({result:'0x7b000000'});
    assert.equal(results.at(-1),'count · 123');assert.equal(posted.at(-1),'end');
    const cancel=run();cancel();reply({network:'Polkadex mainnet'});assert.equal(posted.at(-1),'end');
});
test('settings only contacts wallets on request, provides exports and cleans up',async()=>{
    const win=new Window(),root=win.document.body,s=await session();
    try{
        const close=mountSettings(root,{...s,storage:win.localStorage,refresh:()=>{}});
        const get=k=>root.querySelector('[data-settings-'+k+']');
        assert.ok(get('panel'));get('meta').open=true;await get('meta').ontoggle();
        assert.equal(s.sent.length,0);
        assert.match(get('snapshot').download,/394/);
        assert.match(get('info').textContent,/5b8017/);
        await get('update').onclick();assert.equal(s.sent.length,1);
        close();close();assert.equal(root.textContent,'');
    }finally{await win.happyDOM.close();}
});
