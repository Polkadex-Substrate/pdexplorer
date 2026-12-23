import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as db from '../db.js';
import {walletReferenda,walletReferendum,bridgeRegistry} from '../lib/mobile-wallet-api.js';
import {MAINNET_GENESIS_HASH} from '../lib/payout-bot-config.js';
import {allRoutes} from '../lib/api-reference.js';
import {loadFixture,registryFromMetadata} from './helpers/extrinsic-builders.js';
const dir=mkdtempSync(join(tmpdir(),'wallet-reads-'));
before(()=>{
    db.initDb(dir,false,{awaitMigrator:false});
    for(const refIndex of [0,7,21])db.upsertDemocracyReferendum({refIndex,status:'ongoing'});
    db.createThreadIfMissing({id:'referendum-21',kind:'referendum',refKey:'21',title:'Increase council size'});
    db.createThreadIfMissing({id:'motion-7',kind:'motion',refKey:'7',title:'Different item'});
});
after(()=>rmSync(dir,{recursive:true,force:true}));
test('mobile clients see numeric indexes, indexed titles and bounded one-based pages',()=>{
    for(const page_size of ['100','1000']){
        const result=walletReferenda(db,{page_size});
        assert.equal(result?.total,3);
        assert.deepEqual(result.items,[{referendumIndex:21,title:'Increase council size'},{referendumIndex:7,title:null},{referendumIndex:0,title:null}]);
    }
    assert.deepEqual(walletReferenda(db,{page:'2',page_size:'2'}).items,[{referendumIndex:0,title:null}]);
    for(const bad of ['-1','1.2','0','1001',['1'],'1e2'])assert.throws(()=>walletReferenda(db,{page_size:bad}),/page/i);
});
test('details contain only indexed titles and no invented timeline or author',()=>{
    assert.deepEqual(walletReferendum(db,'21'),{referendumIndex:21,title:'Increase council size',author:null,content:null,onchainData:{timeline:[]}});
    assert.equal(walletReferendum(db,'99'),null);
    assert.throws(()=>walletReferendum(db,'01'),/index/i);
});
const id='9007199254740993000123',hash='0x'+'ab'.repeat(32),contract='0x'+'ce'.repeat(20);
const r=registryFromMetadata(loadFixture('metadata-mainnet-394.json').metadata);
const some=x=>({isSome:true,unwrap:()=>x});
function chain(){
    const state={evm:1},seen=[],entry=[{args:[{toJSON:()=>state},r.createType('u128',id)]},some(r.createType('Bytes',contract))];
    const q={hyperFungibleToken:{
        tokenContracts:{entriesPaged:async opt=>{assert.deepEqual(opt.args,[]);assert.ok(opt.pageSize<=257);seen.push('registry');return [entry];}},
        contractToAsset:{multi:async pairs=>{assert.deepEqual(pairs,[[state,contract]]);return [some(r.createType('u128',id))];}},
        precisions:{multi:async pairs=>{assert.deepEqual(pairs,[[id,state]]);return [some(18)];}}
    },assets:{metadata:{multi:async ids=>{assert.deepEqual(ids,[id]);return [{symbol:r.createType('Bytes','USDC'),name:r.createType('Bytes','USD Coin'),decimals:6}];}}}};
    const api={isConnected:true,genesisHash:{toHex:()=>MAINNET_GENESIS_HASH},rpc:{chain:{getFinalizedHead:async()=>hash}},
        at:async h=>{assert.equal(String(h),hash);return {query:q,runtimeVersion:{specVersion:394}};}};
    return {api,q,seen,entry};
}
test('exact chain and contract identify a bridged asset, with local and remote precision pinned to one block',async()=>{
    const {api,seen}=chain(),get=bridgeRegistry();
    assert.equal(typeof get,'function');
    const [a,b]=await Promise.all([get(api),get(api)]);
    assert.equal(seen.length,1);
    assert.deepEqual(a,b);
    assert.equal(a.blockHash,hash);
    assert.equal(a.genesisHash,MAINNET_GENESIS_HASH);
    assert.deepEqual(a.items,[{assetId:id,destination:{evm:1},contract,name:'USD Coin',symbol:'USDC',decimals:6,remoteDecimals:18}]);
});
test('wrong chain, missing reverse mapping, inconsistent ids and oversized reads fail closed',async()=>{
    for(const mutate of [
        x=>{x.api.genesisHash.toHex=()=>hash;},
        x=>{x.q.hyperFungibleToken.contractToAsset.multi=async()=>[{isSome:false}];},
        x=>{x.q.hyperFungibleToken.contractToAsset.multi=async()=>[some('11')];},
        x=>{x.q.hyperFungibleToken.tokenContracts.entriesPaged=async()=>Array(257).fill(x.entry);}
    ]){
        const x=chain();mutate(x);const get=bridgeRegistry();assert.equal(typeof get,'function');
        await assert.rejects(()=>get(x.api),/mainnet|registry|mapping|limit/i);
    }
});
test('wallet routes appear in the server and public API reference',()=>{
    const src=readFileSync(new URL('../server.js',import.meta.url),'utf8');
    for(const path of ['/api/democracy/referendums','/api/democracy/referendums/:index','/api/assets/bridged']){
        assert.ok(src.includes("app.get('"+path+"'"),path);
        assert.ok(allRoutes().some(r=>r.path===path),path);
    }
});
test('native PDEX uses its reserved id and chain decimals even without an Assets entry',async()=>{
    const {api,q,entry}=chain();
    entry[0].args[1]=r.createType('u128',0);
    q.assets.metadata.multi=async()=>{throw Error('native metadata must come from chain constants');};
    q.hyperFungibleToken.contractToAsset.multi=async()=>[some(0)];
    q.hyperFungibleToken.precisions.multi=async()=>[some(12)];
    const get=bridgeRegistry();assert.equal(typeof get,'function');
    const [row]=(await get(api)).items;
    assert.equal(row.assetId,'0');assert.equal(row.symbol,'PDEX');assert.equal(row.decimals,12);
});

test('real spec 394 storage keys and codecs resolve one route at the finalized hash',async()=>{
    const {ApiPromise}=await import('@polkadot/api');
    const {mockProvider}=await import('./helpers/mock-provider.js');
    const f=loadFixture('metadata-mainnet-394.json'),store=new Map();
    let mapping;
    const mock=mockProvider({metadataHex:f.metadata,specVersion:394,extra:{
        chain_getBlockHash:()=>f.genesisHash,chain_getFinalizedHead:()=>hash,
        state_getKeysPaged:([prefix,size,start,block])=>{
            assert.ok(mapping.startsWith(prefix));assert.equal(size,257);assert.equal(block,hash);
            return [mapping];
        },
        state_queryStorageAt:([keys,block])=>{
            assert.equal(block,hash);
            return [{block,changes:keys.map(key=>[key,store.get(key)??null])}];
        }
    }});
    const api=await ApiPromise.create({provider:mock.provider,noInitWarn:true});
    try{
        const bridge=api.query.hyperFungibleToken,dest={Evm:1};
        const put=(method,args,value)=>{
            const key=method.key(...args);
            const type=api.registry.createLookupType(method.meta.type.asMap.value);
            store.set(key,mock.u8aToHex(api.registry.createType(type,value).toU8a()));
            return key;
        };
        mapping=put(bridge.tokenContracts,[dest,id],contract);
        put(bridge.contractToAsset,[dest,contract],id);
        put(bridge.precisions,[id,dest],18);
        put(api.query.assets.metadata,[id],{deposit:0,name:'USD Coin',symbol:'USDC',decimals:6,isFrozen:false});
        const snapshot=await bridgeRegistry()(api);
        assert.deepEqual(snapshot.items,[{assetId:id,destination:{evm:1},contract,name:'USD Coin',symbol:'USDC',decimals:6,remoteDecimals:18}]);
    }finally{await api.disconnect();}
});
