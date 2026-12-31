import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { mountActivity } from '../lib/transaction-activity-view.js';
import { encodeAddress } from '@polkadot/util-crypto';
import { createActivity, observeActivity, checkReplacement } from '../lib/transaction-activity.js';
import { KNOWN_GENESIS } from '../lib/fixture-name.js';
const hash = n=>'0x'+n.repeat(64);
const genesisHash=Object.keys(KNOWN_GENESIS)[0];
const signer=encodeAddress(new Uint8Array(32).fill(1),88);
const identity={genesisHash,signer,kind:'direct',callHash:hash('1')};
const submitted={...identity,stage:'submitted',txHash:hash('2'),nonce:'2',block:123,tip:'0'};
function setup() {
    let saved=null;
    const storage={getItem:()=>saved,setItem:(_,v)=>{saved=v;},removeItem:()=>{saved=null;}};
    const mount=()=>createActivity(storage);
    return {store:mount(),mount,raw:()=>saved};
}
test('activity persists only public references and marks interrupted signing uncertain on reload',()=>{
    const {store,mount,raw}=setup();
    const id=store.start({...identity,stage:'draft',callHex:'private',signature:'private',payload:{name:'secret'}});
    assert.equal(store.list()[0].stage,'draft');
    store.update(id,{stage:'signing',nonce:'2',signature:'private'});
    assert.equal(store.list()[0].stage,'signing');
    assert.doesNotMatch(raw(),/private|secret|signature|callHex|payload/);
    assert.equal(mount().list()[0].stage,'uncertain');
    store.update(id,submitted);
    const next=mount();
    assert.equal(next.list()[0].txHash,submitted.txHash);
    next.update(id,{stage:'included',block:125});
    next.update(id,{stage:'finalized',execution:'approved'});
    store.update(id,{stage:'submitted'});
    assert.equal(store.list()[0].stage,'finalized');
    assert.equal(store.list()[0].execution,'approved');
    next.remove(id);
    store.update(id,{stage:'failed'});
    assert.deepEqual(mount().list(),[]);
});
test('prevent duplicate pending calls and nonce collisions while allowing an explicit replacement',()=>{
    const {store}=setup();
    const first=store.start(identity);
    store.update(first,submitted);
    assert.throws(()=>store.start(identity),/pending|activity/i);
    const other=store.start({...identity,callHash:hash('3')});
    assert.throws(()=>store.reserve(other,'2'),/nonce/i);
    assert.throws(()=>store.reserve(other,'1'),/nonce/i);
    store.reserve(other,'3');
    const replacement=store.start(identity,{replace:first});
    store.reserve(replacement,'2');
    assert.throws(()=>store.start(identity,{replace:first}),/pending|activity/i);
    store.update(first,{stage:'finalized',execution:'executed'});
    assert.throws(()=>store.reserve(replacement,'2'));
});
test('no cross-network activity and no mass storage of draft secrets',()=>{
    const {store}=setup();
    assert.throws(()=>store.start({...identity,genesisHash:hash('f')}));
    assert.throws(()=>store.start({...identity,signer:'no address'}));
    for(let i=0;i<70;i++)store.start({...identity,stage:'draft'});
    assert.ok(store.list().length<=50);
});
function chain(events) {
    const event=(section,method,data=[])=>({phase:{isApplyExtrinsic:true,asApplyExtrinsic:0},event:{section,method,data}});
    const api={genesisHash,rpc:{
        chain:{getFinalizedHead:async()=>hash('4'),getHeader:async()=>({number:130}),
            getBlockHash:async n=>{assert.equal(n,123);return hash('3');},
            getBlock:async()=>({block:{extrinsics:[{hash:submitted.txHash}]}})},
        author:{pendingExtrinsics:async()=>[{isSigned:true,signer,hash:submitted.txHash,nonce:2,tip:0}]}
    },query:{system:{account:async()=>({nonce:2})}},
    at:async()=>({query:{system:{events:async()=>[...events(event),event('system','ExtrinsicSuccess')]}}})};
    return api;
}
test('read-only recovery matches the transaction and phase, separating approval, execution and failure',async()=>{
    const ms=chain(e=>[e('multisig','NewMultisig')]);
    const result=await observeActivity(ms,{...submitted,kind:'multisig',threshold:2});
    assert.equal(result.stage,'finalized');
    assert.equal(result.execution,'approved');
    const proxy=chain(e=>[e('proxy','ProxyExecuted',[{isErr:true,asErr:{isBadOrigin:true}}])]);
    const out=await observeActivity(proxy,{...submitted,kind:'proxy'});
    assert.equal(out.stage,'failed');
    assert.equal(out.execution,'failed');
    const missing=chain(()=>[]);
    assert.equal((await observeActivity(missing,{...submitted,kind:'proxy'})).execution,'unverified');
    const other=chain(e=>[{...e('system','ExtrinsicFailed',[{}]),phase:{isApplyExtrinsic:true,asApplyExtrinsic:1}}]);
    assert.equal((await observeActivity(other,submitted)).execution,'executed');
    const changed=chain(()=>[]);changed.genesisHash=hash('f');
    await assert.rejects(observeActivity(changed,submitted));
});
test('a lookup never treats a missing hash or an unrelated block as execution',async()=>{
    const api=chain(()=>[]);
    api.rpc.chain.getBlock=async()=>({block:{extrinsics:[]}});
    assert.equal((await observeActivity(api,submitted,async()=>null)).stage,'uncertain');
    const found=await observeActivity(chain(()=>[]),{...submitted,block:null},async hash=>{
        assert.equal(hash,submitted.txHash);return 123;
    });
    assert.equal(found.stage,'finalized');
});
test('replacement requires the same pending transaction and signer nonce plus a higher exact tip',async()=>{
    const api=chain(()=>[]);
    assert.deepEqual(await checkReplacement(api,submitted,signer,'10000000000000001'),{nonce:'2',tip:'10000000000000001'});
    for(const change of [{nonce:'1'},{txHash:hash('a')},{tip:'99'},{genesisHash:hash('f')},{stage:'included'}]){
        await assert.rejects(checkReplacement(api,{...submitted,...change},signer,'1'));
    }
    api.query.system.account=async()=>({nonce:3});
    await assert.rejects(checkReplacement(api,submitted,signer,'1'));
});

test('replacement and original do not both remain pending after finalized evidence for the same nonce',()=>{
    const {store}=setup();
    const first=store.start(identity);store.update(first,submitted);
    const second=store.start(identity,{replace:first});
    store.reserve(second,submitted.nonce);
    store.update(second,{...submitted,txHash:hash('4'),tip:'99'});
    store.update(second,{stage:'finalized',execution:'executed'});
    assert.equal(store.list().find(r=>r.id===first).stage,'replaced');
});
// One node says the old one was replaced: uncertain. The chain decides, and what it said is never taken back.
for (const [name, newer] of [['went through', {stage:'finalized',execution:'executed'}], ['failed in a block', {stage:'failed',execution:'failed'}]]) {
    test('a transaction replaced on purpose ends as replaced when the newer one '+name+', whichever is heard first',()=>{
        for (const late of [false,true]) {
            const {store}=setup(), stage=id=>store.list().find(r=>r.id===id).stage;
            const first=store.start(identity);store.update(first,submitted);
            const second=store.start(identity,{replace:first});
            store.reserve(second,submitted.nonce);
            store.update(second,{...submitted,txHash:hash('4'),tip:'99'});
            if(!late){store.update(first,{stage:'uncertain'});assert.equal(stage(first),'uncertain');}
            store.update(second,newer);
            assert.equal(stage(first),'replaced');
            if(late){store.update(first,{stage:'uncertain'});assert.equal(stage(first),'replaced');}
            store.start(identity);   // the same call can be made again
        }
    });
}
test('a newer one that never reached a block does not settle the older one',()=>{
    const {store}=setup();
    const first=store.start(identity);store.update(first,submitted);
    const second=store.start(identity,{replace:first});
    store.reserve(second,submitted.nonce);
    store.update(second,{...submitted,txHash:hash('4'),tip:'99'});
    store.update(second,{stage:'failed'});
    assert.equal(store.list().find(r=>r.id===first).stage,'submitted');
});
test('partial batch event evidence during recovery cannot claim the batch executed',async()=>{
    const api=chain(e=>[e('utility','BatchCompleted')]);
    const result=await observeActivity(api,{...submitted,batches:1});
    assert.equal(result.execution,'unverified');
});

test('reload follows finalized heads without any signing or author request and releases subscriptions',async()=>{
    const win=new Window({url:'https://example.org/runtime'});
    const api=chain(()=>[]);
    delete api.rpc.author;
    let next, releases=0;
    const c=api.rpc.chain;
    c.subscribeFinalizedHeads=async callback=>{next=callback;return ()=>releases++;};
    c.getBlockHash=async n=>n===124?hash('7'):hash('3');
    c.getBlock=async block=>({block:{extrinsics:block===hash('7')?[{hash:submitted.txHash}]:[]}});
    const store=createActivity(win.localStorage);
    const id=store.start(identity);
    store.update(id,submitted);
    const view=mountActivity(win.document.body,{getContext:()=>({api,genesisHash,address:signer}),locate:async()=>null});
    try{
        view.reload();
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(typeof next,'function');
        await next({number:124,hash:hash('7')});
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(store.list()[0].stage,'finalized');
        assert.equal(store.list()[0].execution,'executed');
        assert.ok(win.document.querySelector('a').href.endsWith('/tx/124/'+submitted.txHash));
    }finally{view.destroy();await win.happyDOM.close();}
    assert.equal(releases,1);
});test('finalized proxy announcements and withdrawals survive reload without claiming call execution', async()=>{
    const win=new Window({url:'https://example.org'});
    const store=createActivity(win.localStorage);
    for(const [i,execution] of ['announced','cancelled'].entries()){
        const id=store.start({...identity,kind:'proxy'});
        store.update(id,{stage:'finalized',txHash:hash(String(i+2)),execution});
    }
    const view=mountActivity(win.document.body,{getContext:()=>({api:{},genesisHash,address:signer}),locate:async()=>null});
    try{
        assert.deepEqual(view.store.list().map(x=>x.execution).sort(),['announced','cancelled']);
        view.reload();
        assert.match(win.document.body.textContent,/Call announced/);
        assert.match(win.document.body.textContent,/Announcement cancelled/);
        assert.doesNotMatch(win.document.body.textContent,/Call executed/);
    }finally{view.destroy();await win.happyDOM.close();}
});

// A failure in a block uses the number, but that block can still be replaced until it is final.
function rivals() {
    const s=setup(), first=s.store.start(identity);
    s.store.update(first,submitted);
    const second=s.store.start(identity,{replace:first});
    s.store.reserve(second,submitted.nonce);
    s.store.update(second,{...submitted,txHash:hash('4'),tip:'99'});
    return {...s,first,second,row:id=>s.mount().list().find(r=>r.id===id)};
}
test('a failure in a block that is not final leaves the older one as it is, and the same number stays refused',()=>{
    for(const stage of ['submitted','uncertain']) {
        const {store,first,second,row}=rivals();
        store.update(first,{stage});
        store.update(second,{stage:'failed',execution:'failed',block:124,final:false});
        assert.equal(row(first).stage,stage);
        assert.deepEqual([row(second).stage,row(second).execution,row(second).block],['included','failed',124]);
        const third=store.start({...identity,callHash:hash('5')});
        assert.throws(()=>store.reserve(third,submitted.nonce),/Nonce already reserved/);
        assert.throws(()=>store.start(identity,{replace:first}),/pending/i);
        store.update(second,{stage:'failed',execution:'failed',block:124});
        assert.deepEqual([row(first).stage,row(second).stage],['replaced','failed']);
    }
});
test('a failure in a block with no other one of the same number is a failure at once',()=>{
    const {store}=setup(), id=store.start(identity);
    store.update(id,submitted);
    store.update(id,{stage:'failed',execution:'failed',block:124,final:false});
    assert.equal(store.list()[0].stage,'failed');
});
test('a row that was held back is not settled by a later word that does not know that the block is final',()=>{
    for(const word of [{stage:'failed'},{stage:'failed',execution:null},{stage:'failed',final:false},{stage:'failed',execution:null,final:false}]) {
        const {store,first,second,row}=rivals();
        store.update(second,{stage:'failed',execution:'failed',block:124,final:false});
        store.update(second,word);
        assert.deepEqual([row(first).stage,row(second).stage,row(second).execution],['submitted','included','failed'],JSON.stringify(word));
        store.update(second,{stage:'failed',final:true});
        assert.deepEqual([row(first).stage,row(second).stage],['replaced','failed']);
    }
});
test('a declined or failed one with the same number stays as it is when another one finalizes',()=>{
    const {store,first,second,row}=rivals();
    store.update(second,{stage:'failed',execution:null});   // the replacement was declined, or the node refused it
    const before=row(second);
    assert.deepEqual([before.stage,before.nonce],['failed',row(first).nonce]);
    store.update(first,{stage:'finalized',execution:'success',block:125});
    assert.equal(row(first).stage,'finalized');
    assert.deepEqual(row(second),before);
});
test('the page was closed between the block and its finality: Check status settles both, and not before it is final',async()=>{
    const {raw,store,first,second}=rivals();
    store.update(second,{stage:'failed',execution:'failed',block:123,final:false});
    const win=new Window({url:'https://example.org/runtime'}), until=async(ok,what)=>{for(let i=0;i<200 && !ok();i++)await new Promise(r=>setTimeout(r,5));assert.ok(ok(),what);};
    win.localStorage.setItem('pdex.activity.v1',raw());
    const api=chain(()=>[]); let head=122, reads=0;
    api.rpc.chain.getHeader=async()=>{reads++;return {number:head};};
    api.rpc.chain.getBlock=async()=>({block:{extrinsics:[{hash:hash('4')}]}});
    api.at=async()=>({query:{system:{events:async()=>[{phase:{isApplyExtrinsic:true,asApplyExtrinsic:0},event:{section:'system',method:'ExtrinsicFailed',data:[{isOther:true}]}}]}}});
    const view=mountActivity(win.document.body,{getContext:()=>({api,genesisHash,address:signer}),locate:async()=>null});
    const stages=()=>[first,second].map(id=>view.store.list().find(r=>r.id===id).stage);
    const check=()=>[...win.document.querySelectorAll('.tx-activity-entry')].find(c=>c.textContent.includes(hash('4'))).querySelector('[data-activity-refresh]');
    try{
        assert.ok(check(),'the row can be checked');
        let drawn=0; view.store.subscribe(()=>drawn++);
        check().click(); await until(()=>drawn===1,'the first check ended');
        assert.deepEqual([reads,...stages()],[1,'submitted','included'],'in a block, not final');
        head=130; await new Promise(r=>setImmediate(r));
        check().click(); await until(()=>drawn===2,'the second check ended');
        assert.deepEqual(stages(),['replaced','failed']);
    }finally{view.destroy();await win.happyDOM.close();}
});
test('one number is used once: refused while another one has it, also beside a replacement of a third',()=>{
    const {store}=setup(), first=store.start(identity);
    store.update(first,submitted);
    const other=store.start({...identity,callHash:hash('3')});
    store.update(other,{...submitted,callHash:hash('3'),txHash:hash('6'),stage:'uncertain'});   // the same number, from another tab
    const second=store.start(identity,{replace:first});
    assert.throws(()=>store.reserve(second,submitted.nonce),/Nonce already reserved/);
    store.remove(other);
    store.reserve(second,submitted.nonce);
});
