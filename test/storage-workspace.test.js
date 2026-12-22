import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {chainFixture,addr} from './helpers/call-review-world.js';
import {readStorage,workspaceFile,parseWorkspace} from '../lib/storage-workspace.js';
import {u8aToHex} from '@polkadot/util';

let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>chain.disconnect());
const hash='0x'+'ab'.repeat(32), exact='900719925474099312345';
const supply={pallet:'balances',item:'totalIssuance',args:[],at:'77',mode:'query',label:'Issuance'};
function world(){
    const calls=[], state={value:u8aToHex(chain.registry.createType('u128',exact).toU8a())};
    const api={genesisHash:chain.genesisHash, isConnected:true,
        rpc:{chain:{getBlockHash:async n=>{assert.equal(n,77);return hash;},getFinalizedHead:async()=>hash},
            state:{getStorage:{raw:async(key,block)=>{calls.push([key,block]);return state.value;}}}},
        at:async block=>{assert.equal(String(block),hash);return {registry:chain.registry,query:state.query||chain.query};}};
    return {api,state,calls};
}
test('typed historical reads derive the key, decode against block metadata and preserve large integers',async()=>{
    const {api,calls}=world();
    const result=await readStorage(api,supply);
    assert.equal(result.block,hash);
    assert.deepEqual(calls,[[chain.query.balances.totalIssuance.key(),hash]]);
    assert.equal(result.rows[0].decoded,exact);
    assert.equal(result.rows[0].key,calls[0][0]);
});
test('raw bytes can be viewed alone or decoded with the selected block type, with explicit missing and truncation states',async()=>{
    const {api,state}=world();
    const raw={mode:'raw',key:'0xdeadbeef',at:hash};
    const result=await readStorage(api,raw);
    assert.equal(result.rows?.[0]?.hex,state.value);
    assert.equal(result.rows[0].decoded,null);
    const read=async()=> (await readStorage(api,{...supply,...raw,decode:true})).rows[0];
    assert.equal((await read()).decoded,exact);
    state.value+='01';
    assert.match((await read()).error,/decode/i);
    state.value=null;
    assert.equal((await read()).missing,true);
    state.value='0x'+'aa'.repeat(65537);
    const row=await read();assert.equal(row.truncated,true);assert.ok(row.hex.length<state.value.length);
    assert.equal(row.decoded,null);
});
test('map prefix and cursor advance within one snapshot, without reading an extra value',async()=>{
    const {api,state,calls}=world(),opts=[];
    const q=chain.query.assets.account;
    const keys=Array.from({length:11},(_,i)=>q.key(exact,addr(i+1)));
    state.query={assets:{account:Object.assign(()=>{},{creator:q.creator,keyPrefix:q.keyPrefix,keysPaged:async o=>{
        opts.push(o);
        return keys.slice(o.startKey?10:0).map(hex=>({toHex:()=>hex}));
    }})}};
    const spec={mode:'map',pallet:'assets',item:'account',args:[exact]};
    const first=await readStorage(api,spec);
    assert.equal(first.next,keys[9]);assert.equal(calls.length,10);
    assert.deepEqual(opts[0],{args:[exact],pageSize:11});
    api.rpc.chain.getFinalizedHead=()=>{throw new Error('snapshot changed');};
    const last=await readStorage(api,spec,{block:first.block,cursor:first.next});
    assert.equal(opts[1].startKey,keys[9]);assert.equal(last.next,null);assert.equal(last.rows.length,1);
    await assert.rejects(readStorage(api,{...spec,args:[exact,addr(1)]},{block:hash}),/prefix/i);
});
test('imports accept bounded public query definitions only, never cached results, polling intent or arbitrary object keys',()=>{
    const file=workspaceFile([{...supply,result:'private',poll:true},{mode:'raw',key:'0x00',label:'A'}]);
    assert.ok(!file.includes('private')&&!file.includes('poll'));
    const rows=parseWorkspace(file);
    assert.equal(rows.length,2);assert.equal(rows[0].label,'Issuance');
    const forged=spec=>JSON.stringify({...JSON.parse(file),queries:[spec]});
    for(const spec of [{...supply,item:'constructor'},{...supply,args:[Number(exact)]},{...supply,at:'-1'},
        {mode:'raw',key:'0x1'}, {...supply,endpoint:'ws://other.invalid'}])assert.throws(()=>parseWorkspace(forged(spec)));
    assert.throws(()=>workspaceFile(Array(13).fill(supply)),/12/);
    assert.throws(()=>parseWorkspace(JSON.stringify({...JSON.parse(file),network:'other'})),/mainnet/i);
});
test('reject wrong-network, missing history, holes in NMap prefixes and bad query arity',async()=>{
    const {api,calls}=world();
    await assert.rejects(readStorage({...api,genesisHash:hash},supply),/mainnet/);
    await assert.rejects(readStorage(api,{...supply,args:['1']}),/key/i);
    await assert.rejects(readStorage(api,{mode:'map',pallet:'assets',item:'account',args:['',addr(2)]}),/key|prefix/i);
    api.rpc.chain.getBlockHash=async()=>null;
    await assert.rejects(readStorage(api,supply),/block/i);
    assert.equal(calls.length,0);
});
import {Window} from 'happy-dom';
import {readFileSync} from 'node:fs';
import {mountStorage} from '../lib/storage-workspace-view.js';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function screen(w){
    const win=new Window({url:'https://example.org/chain-state',width:320});
    const root=win.document.body,storage=win.localStorage,timers=new Set();
    let handler;
    const mount=()=>mountStorage(root,{storage,getApi:()=>w.api,getSpec:()=>({...supply,at:''}),watch:cb=>{handler=cb;return()=>{handler=null;};},
        schedule:fn=>{timers.add(fn);return fn;},cancel:fn=>timers.delete(fn)});
    let view=mount();
    return {root,win,storage,timers,q:s=>root.querySelector(s),watcher:()=>handler,remount:()=>{view.destroy();view=mount();},
        close:async()=>{view.destroy();await win.happyDOM.close();}};
}
test('multiple pins persist edited labels and public definitions, no response bytes or polling state',async()=>{
    const w=world(),x=screen(w);
    try{
        assert.ok(x.q('[data-pin-query]'));
        x.q('[data-pin-query]').click();await tick();
        assert.match(x.root.textContent,new RegExp(exact));
        const label=x.q('[data-label]');label.value='Supply';label.dispatchEvent(new x.win.Event('change'));
        x.q('[data-raw-key]').value='0x1234';x.q('[data-pin-raw]').click();await tick();
        assert.equal(x.root.querySelectorAll('[data-pin]').length,2);
        x.q('[data-poll]').click();await tick();
        assert.equal(x.timers.size,1);
        x.q('[data-export]').click();
        const file=x.q('[data-file]').value;
        assert.equal(parseWorkspace(file)[0].label,'Supply');
        assert.equal(file.includes(w.state.value),false);
        x.remount();
        assert.equal(x.q('[data-label]').value,'Supply');
        assert.equal(x.timers.size,0);
        x.q('[data-remove]').click();x.q('[data-remove]').click();
        assert.equal(x.storage.length,0);
        const reads=w.calls.length;
        x.q('[data-file]').value=file;x.q('[data-import]').click();await tick();
        assert.equal(x.root.querySelectorAll('[data-pin]').length,2);
        assert.equal(w.calls.length,reads,'an imported definition never sends an RPC automatically');
    }finally{await x.close();}
});
test('late results cannot overwrite newer pins, disconnect clears output, reconnect resumes only explicit timers',async()=>{
    const w=world();let release;
    const original=w.api.rpc.state.getStorage.raw;
    w.api.rpc.state.getStorage.raw=()=>new Promise(resolve=>{release=resolve;});
    const x=screen(w);
    try{
        assert.ok(x.q('[data-pin-query]'));x.q('[data-pin-query]').click();await tick();
        w.api.rpc.state.getStorage.raw=original;
        x.q('[data-refresh]').click();await tick();
        release('0x'+'00'.repeat(16));await tick();
        assert.ok(x.root.textContent.includes(exact));
        x.q('[data-poll]').click();await tick();
        assert.equal(x.timers.size,1);
        w.api.isConnected=false;x.watcher()();await tick();
        assert.equal(x.timers.size,0);
        assert.ok(!x.root.textContent.includes(exact));
        assert.match(x.root.textContent,/offline|reconnect/i);
        w.api.isConnected=true;x.watcher()();await tick();
        assert.ok(x.root.textContent.includes(exact));
        assert.equal(x.timers.size,1);
        x.q('[data-poll]').click();
        assert.equal(x.timers.size,0);
        x.q('[data-poll]').click();await tick();
    }finally{await x.close();}
    assert.equal(x.watcher(),null);assert.equal(x.timers.size,0);
});
test('chain state registers workspace cleanup on the route scope',()=>{
    const script=readFileSync(new URL('../script.js',import.meta.url),'utf8');
    assert.ok(script.includes('mountStorage('));
    assert.match(script,/pageScope.add\(\(\) => storageWorkspace.destroy\(\)\)/);
});
import {storageBindings} from '../lib/storage-workspace-view.js';
test('a connection adopted after mounting has its own reconnect watcher, which leaves with the route',()=>{
    let api,notify,calls=0;
    const binding=storageBindings(null,()=>api,{subscribe:fn=>{notify=fn;return()=>{notify=null;};}});
    const stop=binding.watch(()=>calls++);
    const events=new Map();
    api={on:(event,fn)=>events.set(event,fn),off:(event,fn)=>{if(events.get(event)===fn)events.delete(event);}};
    notify();notify();
    assert.equal(typeof events.get('connected'),'function');
    events.get('connected')();
    assert.equal(calls,3);
    stop();assert.equal(events.size,0);assert.equal(notify,null);
});
