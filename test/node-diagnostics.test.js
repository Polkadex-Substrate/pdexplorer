import {test} from 'node:test';
import assert from 'node:assert/strict';
import {TypeRegistry} from '@polkadot/types';
import {observeNode,headerId,rankBranches} from '../lib/node-diagnostics.js';
import {MAINNET_GENESIS_HASH as genesis} from '../lib/payout-bot-config.js';
import {catalog} from '../lib/rpc-direct.js';

const hash=n=>'0x'+n.toString(16).padStart(64,'0');
const header=(n,variant=0)=>({parentHash:hash(n-1),number:'0x'+n.toString(16),stateRoot:hash(variant),
    extrinsicsRoot:hash(2),digest:{logs:[]}});
const id=h=>new TypeRegistry().createType('Header',h).hash.toHex();
test('derive an exact header identifier, keep competing tips and never infer canonicality from height',()=>{
    const a=header(12),b=header(12,2),c=header(13),d=header(10);
    assert.equal(headerId(a),id(a));
    assert.notEqual(headerId(a),headerId(b));
    assert.throws(()=>headerId({...b,number:'invalid'}));
    assert.throws(()=>headerId({...b,digest:undefined}));
    const seen=[a,b,c,d].map(h=>({height:Number(h.number),hash:id(h)}));
    const status=finalized=>rankBranches(seen,new Map([[12,id(a)],[13,id(c)]]),finalized).map(x=>x.status);
    assert.deepEqual(status(12),['Finalized','Orphaned','Canonical','Unknown']);
    assert.deepEqual(status(11),['Canonical','Competing','Canonical','Unknown']);
    assert.deepEqual(status(null),['Canonical','Competing','Canonical','Unknown']);
});
const methods=['chain_getFinalizedHead','chain_getHeader','chain_getBlockHash','system_health','system_name','system_properties',
    'chain_subscribeAllHeads','chain_unsubscribeAllHeads'];
const spin=()=>new Promise(r=>setTimeout(r,20));
function world(options={}){
    const sockets=[],snapshots=[],a=header(12),b=header(12,8);
    const values={system_health:{peers:12,isSyncing:false},system_name:'test node',system_properties:{tokenSymbol:'PDEX'},
        chain_getFinalizedHead:id(a),chain_getHeader:a,chain_getBlockHash:id(a)};
    function worker(){
        const w={calls:[],terminate(){this.stopped=true;},send(msg){this.onmessage?.({data:msg});},
            postMessage(data){
                this.calls.push(data);
                queueMicrotask(()=>{
                    if(data.action==='open')return this.send({state:'ready',network:'Polkadex mainnet',genesis:options.genesis||genesis,
                        methods:catalog(options.methods||methods)});
                    const method=data.method;
                    if(method==='chain_subscribeAllHeads'){
                        this.stream=true;this.send({state:'live',method});
                        this.send({state:'live',method,result:b});
                    }else if(options.denied===method)this.send({state:'ready',method,rejected:true});
                    else this.send({state:'ready',method,result:values[method]});
                });
            }};
        sockets.push(w);return w;
    }
    const stop=observeNode({create:worker,url:'wss://node.example',genesis,render:s=>snapshots.push(s),...(options.doc?{doc:options.doc}:{})});
    return {stop,sockets,snapshots};
}
test('public observations include peers, latency, fork status and counters, with stale frames dropped on exit',async()=>{
    const {snapshots,sockets,stop}=world();
    try{
        await spin();
        const s=snapshots.at(-1);
        assert.equal(s?.best?.height,12);assert.equal(s.finalized.height,12);
        assert.equal(s.health.peers,12);assert.equal(s.health.isSyncing,false);
        assert.ok(s.latency>=0);assert.ok(s.requests>=5);assert.equal(s.notifications,1);
        assert.ok(s.rows.some(x=>x.status==='Orphaned'));
        assert.deepEqual(s.properties,{tokenSymbol:'PDEX'});
        assert.ok(sockets.flatMap(w=>w.calls).every(c=>!c.method||methods.includes(c.method)));
        const count=snapshots.length;stop();
        assert.ok(sockets.every(w=>w.stopped));
        sockets.find(w=>w.stream).send({state:'live',result:header(13)});
        assert.equal(snapshots.length,count);
    }finally{stop();}
});
test('missing subscriptions and denied chain data are explicit, and a changed genesis blocks every read',async()=>{
    const w=world({methods:methods.filter(n=>!n.includes('AllHeads')),denied:'chain_getFinalizedHead'});
    try{
        await spin();
        const s=w.snapshots.at(-1);
        assert.equal(s?.best?.height,12);assert.equal(s.finalized,null);
        assert.equal(s.stream,'Unavailable');assert.ok(s.errors.includes('chain_getFinalizedHead'));
    }finally{w.stop();}
    const other=world({genesis:hash(9)});
    try{
        await spin();
        assert.match(other.snapshots.at(-1).error,/genesis/i);
        assert.ok(other.sockets.flatMap(w=>w.calls).every(c=>c.action==='open'));
    }finally{other.stop();}
});
import {Window} from 'happy-dom';
import {mountDiagnostics} from '../lib/node-diagnostics.js';
test('diagnostics are opt-in, with zero peer counts and unavailable data distinguished, stopping on collapse',async()=>{
    const win=new Window(),root=win.document.body;
    let active=false,render;
    try{
        const dispose=mountDiagnostics(root,{observe:args=>{active=true;render=args.render;return ()=>{active=false;};}});
        assert.ok(root.querySelector('summary'));assert.equal(active,false);
        const panel=root.querySelector('details');panel.open=true;panel.ontoggle();
        assert.equal(active,true);
        render({best:{height:10,hash:hash(8)},finalized:null,health:{peers:0,isSyncing:true},
            rows:[],latency:0,requests:3,notifications:0,stream:'Unavailable',errors:['chain_getFinalizedHead']});
        assert.match(root.textContent,/0 peers/);assert.match(root.textContent,/Syncing/);
        assert.match(root.textContent,/Finalized.+Unavailable/);assert.match(root.textContent,/0 ms/);
        panel.open=false;panel.ontoggle();assert.equal(active,false);
        dispose();assert.equal(root.textContent,'');
    }finally{await win.happyDOM.close();}
});

function visibility(){
    const fns=new Set(),doc={hidden:false,addEventListener:(n,f)=>{if(n==='visibilitychange')fns.add(f);},removeEventListener:(n,f)=>fns.delete(f)};
    return {doc,fns,set(hidden){doc.hidden=hidden;for(const f of [...fns])f();}};
}
test('sampling stops while the tab is hidden, catches up when it is visible and never leaks',async t=>{
    t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
    const flush=async()=>{for(let i=0;i<40;i++)await new Promise(r=>setImmediate(r));};
    const seen=visibility(),w=world({doc:seen.doc}),reads=()=>w.sockets.flatMap(s=>s.calls).filter(c=>c.method==='system_health').length;
    try{
        await flush();assert.equal(reads(),1);
        t.mock.timers.tick(12000);await flush();assert.equal(reads(),2,'polls while visible');
        seen.set(true);
        t.mock.timers.tick(120000);await flush();assert.equal(reads(),2,'no polling while hidden');
        seen.set(false);t.mock.timers.tick(0);await flush();assert.equal(reads(),3,'one read on return');
        seen.set(true);seen.set(false);t.mock.timers.tick(0);await flush();assert.equal(reads(),3,'switching tabs quickly does not add reads');
        t.mock.timers.tick(12000);await flush();assert.equal(reads(),4,'the usual pace goes on');
        w.stop();
        assert.equal(seen.fns.size,0,'no listener left');
        seen.set(true);seen.set(false);t.mock.timers.tick(60000);await flush();assert.equal(reads(),4);
    }finally{w.stop();}
});
test('a sample that ends while hidden waits for the tab, and a failed node leaves no listener',async t=>{
    t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
    const flush=async()=>{for(let i=0;i<40;i++)await new Promise(r=>setImmediate(r));};
    const seen=visibility(),w=world({doc:seen.doc}),reads=()=>w.sockets.flatMap(s=>s.calls).filter(c=>c.method==='system_health').length;
    try{
        seen.set(true);await flush();assert.equal(reads(),1);
        t.mock.timers.tick(60000);await flush();assert.equal(reads(),1);
        seen.set(false);t.mock.timers.tick(0);await flush();assert.equal(reads(),2);
    }finally{w.stop();}
    const bad=visibility(),other=world({doc:bad.doc,genesis:hash(9)});
    try{await flush();assert.match(other.snapshots.at(-1).error,/genesis/i);assert.equal(bad.fns.size,0);}finally{other.stop();}
});
test('the mounted panel hands its own document to the observer',async()=>{
    const win=new Window(),root=win.document.body;let given;
    try{
        const dispose=mountDiagnostics(root,{observe:args=>{given=args.doc;return ()=>{};}});
        const panel=root.querySelector('details');panel.open=true;panel.ontoggle();
        assert.ok(given===win.document,'the panel document is passed on');dispose();
    }finally{await win.happyDOM.close();}
});
