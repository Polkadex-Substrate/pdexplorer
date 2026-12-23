import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {chainFixture,event} from './helpers/call-review-world.js';
import {agendaPage,dispatchResults} from '../lib/scheduler-agenda.js';
let chain;
before(async()=>{chain=await chainFixture();});after(async()=>{await chain.disconnect();});
const head='0x'+'ab'.repeat(32),past='0x'+'cd'.repeat(32),some=v=>({isSome:true,unwrap:()=>v});
const task='0x64656d6f6372616307000000'+'00'.repeat(20);
function world(){
    const r=chain.registry,hex=chain.tx.system.remark('0x1234').method.toHex();
    const schedule=r.lookup.getTypeDef(chain.query.scheduler.agenda.meta.type.asMap.value).sub.sub.type;
    const item=(call,args={})=>some(r.createType(schedule,{origin:{system:'Root'},priority:12,call,...args}));
    const entries=[{isSome:false},item({Inline:hex},{maybeId:task,maybePeriodic:[20,3]}),
        item({Lookup:{hash_:'0x'+'a1'.repeat(32),len:400}})];
    const state={calls:[],events:[event('scheduler','Dispatched',[[99,4],some(task),{isOk:false,asErr:'BadOrigin'}]),
        event('scheduler','Dispatched',[[99,5],{isSome:false},{isOk:true}]),event('balances','Transfer')]};
    const agenda=Object.assign(async()=>entries,{entriesPaged:async opts=>{
        state.opts=opts;
        return Array.from({length:opts.pageSize},(_,i)=>[{args:[300+i],toHex:()=>'0x0'+i},i===0?entries:[]]);
    }});
    const query={scheduler:{agenda,retries:async key=>{state.calls.push(key);return some({remaining:2,totalRetries:3,period:6});}},
        system:{number:async()=>100,events:async()=>state.events},
        babe:{epochIndex:async()=>2,currentSlot:async()=>1250,genesisSlot:async()=>1000},
        session:{currentIndex:async()=>4},staking:{activeEra:async()=>some({index:1}),erasStartSessionIndex:async()=>some(2)}};
    const consts={babe:{epochDuration:100,expectedBlockTime:12000},staking:{sessionsPerEra:6},elections:{termDuration:80}};
    const api={rpc:{chain:{getFinalizedHead:async()=>head,getBlockHash:async n=>n===99?past:head}},
        at:async h=>{state.at=String(h);return {registry:r,query,consts};}};
    return {api,state,entries,hex};
}
test('pinned agenda pages preserve holes, exact task names, origins, raw inline calls, preimages and retries',async()=>{
    const w=world(),page=await agendaPage(w.api);
    assert.equal(page.rows?.length,2);
    assert.equal(w.state.at,head);assert.ok(w.state.opts.pageSize<=10);
    const [inline,lookup]=page.rows;
    assert.equal(inline.index,1);assert.equal(inline.block,300);assert.equal(inline.name,task);assert.equal(inline.referendum,7);
    assert.match(inline.origin,/Root/);assert.equal(inline.priority,12);
    assert.equal(inline.hex,w.hex);assert.equal(inline.call,'system.remark');
    assert.deepEqual(inline.periodic,[20,3]);assert.equal(inline.retry.remaining,2);assert.equal(inline.retry.period,6);
    assert.deepEqual(w.state.calls[0],[300,1]);
    assert.equal(lookup.hash,'0x'+'a1'.repeat(32));assert.equal(lookup.length,400);
    assert.ok(page.next.cursor);await agendaPage(w.api,page.next);
    assert.equal(w.state.opts.startKey,page.next.cursor);assert.equal(w.state.at,head);
});
test('session and era durations use slots, election uses blocks, missing sources do not hide scheduled tasks',async()=>{
    const w=world(),page=await agendaPage(w.api,{block:'300'});
    assert.equal(page.deadlines?.sessionMs,600000);
    assert.equal(page.deadlines.eraMs,4200000);
    assert.equal(page.deadlines.election,160);
    const at=await w.api.at(head);delete at.query.babe;
    const other=await agendaPage(w.api,{block:'301'});
    assert.equal(other.rows[0].block,301);assert.equal(other.deadlines.sessionMs,undefined);
    await assert.rejects(agendaPage(w.api,{block:'4294967296'}),/block/i);
});
test('execution result is bound to the task, with success, failure and unavailable history kept separate',async()=>{
    const w=world(),rows=await dispatchResults(w.api,'99');
    assert.equal(rows.length,2);assert.equal(w.state.at,past);
    assert.equal(rows[0].referendum,7);assert.equal(rows[0].index,4);assert.match(rows[0].result,/BadOrigin/);
    assert.equal(rows[1].referendum,null);assert.equal(rows[1].result,'Executed');
    await assert.rejects(dispatchResults(w.api,'110'),/finalized/i);
    w.state.events[0]=event('scheduler','Dispatched',[[99,4],some(task.slice(0,-1)+'1'),{isOk:true}]);
    assert.equal((await dispatchResults(w.api,'99'))[0].referendum,null);
    w.api.rpc.chain.getBlockHash=async()=> '0x'+'00'.repeat(32);
    await assert.rejects(dispatchResults(w.api,'99'),/unavailable/i);
});

import {Window} from 'happy-dom';
import {mountAgenda} from '../lib/scheduler-agenda-view.js';
test('agenda is read-only, shows estimates separately and links to the right task, preimage and result',async()=>{
    const w=world(),win=new Window({width:320}),root=win.document.body,q=s=>root.querySelector(s);
    const wait=async s=>{
        for(let i=0;i<80&&!q(s);i++)await new Promise(r=>setImmediate(r));
        assert.ok(q(s),root.textContent);
    };
    try{
        const ui=mountAgenda(root,{getApi:async()=>w.api});
        const panel=q('[data-agenda]');assert.ok(panel);
        panel.open=true;panel.dispatchEvent(new win.Event('toggle'));
        await wait('a[href="/democracy/referendum/7"]');
        assert.ok(q('a[href^="/preimages?hash=0xa1"]'));
        assert.match(root.textContent,/system.remark/);assert.match(root.textContent,/Root/);
        assert.match(root.textContent,/estimate/i);assert.match(root.textContent,/Election.*160/i);
        assert.match(root.textContent,/2 of 3/);assert.match(root.textContent,/20 blocks/);
        assert.equal(q('[data-agenda-sign]'),null);
        q('[data-agenda-number]').value='99';
        q('[data-agenda-lookup]').click();
        await wait('[data-dispatch]');
        assert.match(root.textContent,/BadOrigin/);assert.match(root.textContent,/Executed/);
        q('[data-agenda-number]').value='-1';
        q('[data-agenda-lookup]').click();
        assert.match(root.textContent,/valid block/i);
        assert.equal(q('[data-dispatch]'),null);
        ui.destroy();
    }finally{await win.happyDOM.close();}
});
