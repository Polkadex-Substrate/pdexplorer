import { test,before,after } from 'node:test';
import assert from 'node:assert/strict';
import { chainFixture,reviewWorld,addr } from './helpers/call-review-world.js';
import { blake2AsHex } from '@polkadot/util-crypto';
import { preimagePage,inspectPreimage,reviewPreimage,agendaLinks } from '../lib/preimage-directory.js';
import { assertCallableTransaction } from '../lib/runtime-capabilities.js';
let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>chain.disconnect());
const none={isSome:false,isNone:true},some=value=>({isSome:true,isNone:false,unwrap:()=>value});
function setup(){
    const w=reviewWorld(chain),{api,state,callHex}=w;
    const hash=blake2AsHex(callHex),len=(callHex.length-2)/2;
    const records={},pages=[];
    const storage=key=>{
        records[key]=new Map();
        const type=chain.query.preimage[key].creator.meta.type.asMap.value;
        const value=h=>records[key].has(h)?some(api.registry.createType('Lookup'+type,records[key].get(h))):none;
        return Object.assign(async h=>value(h),{entriesPaged:async opts=>{
            pages.push([key,opts]);
            const entries=Array.from(records[key].keys());
            return entries.slice(opts.startKey?entries.indexOf(opts.startKey)+1:0).slice(0,opts.pageSize)
                .map(h=>[{args:[h],toHex:()=>h},value(h)]);
        }});
    };
    state.bytes=callHex;
    const q={requestStatusFor:storage('requestStatusFor'),statusFor:storage('statusFor'),preimageFor:async key=>{
        assert.deepEqual(key,[hash,len]);
        return state.bytes?some(api.registry.createType('Bytes',state.bytes)):none;
    }};
    api.query.preimage=q;
    let heads=0;
    api.rpc.chain.getFinalizedHead=async()=>String(++heads);
    api.at=async block=>({query:api.query,registry:api.registry,block});
    const add=(owner=state.address)=>records.requestStatusFor.set(hash,{Unrequested:{ticket:[owner,null],len}});
    const legacy=()=>records.statusFor.set(hash,{Unrequested:{deposit:[state.address,'9007199254740993'],len}});
    return {...w,records,q,pages,hash,len,add,legacy,inspect:()=>inspectPreimage(api,hash),
        review:(action,extra={})=>reviewPreimage(w.context,{hash,action,...extra})};
}
test('both status generations use finalized pages with exclusive cursors and exact legacy deposits',async()=>{
    const w=setup();w.legacy();w.add();
    for(let i=0;i<13;i++)w.records.requestStatusFor.set(blake2AsHex('record'+i),{Requested:{count:3,maybeLen:null,maybeTicket:null}});
    const first=await preimagePage(w.api,{});
    assert.equal(first.rows.length,12);
    assert.equal(first.rows[0].owner,w.state.address);
    assert.equal(first.rows[1].length,null);
    assert.equal(first.rows[1].requests,3);
    const last=await preimagePage(w.api,{...first.next,block:first.block});
    assert.equal(last.rows.length,2);assert.equal(last.next.source,'statusFor');
    const old=await preimagePage(w.api,{...last.next,block:first.block});
    assert.equal(old.rows[0].deposit,'9007199254740993');
    assert.equal(old.block,first.block);assert.equal(old.next,null);
    assert.equal((await w.inspect()).record.source,'requestStatusFor');
});
test('inspector validates bytes before decoding and separates missing, requested and unknown calls',async()=>{
    const w=setup();w.add();
    const value=await w.inspect();
    assert.equal(value.hex,w.callHex);
    assert.equal(value.call.method,'transferKeepAlive');
    w.state.bytes='0x00';
    await assert.rejects(w.inspect,/length|hash/i);
    w.state.bytes=null;
    assert.equal((await w.inspect()).state,'unavailable');
    w.records.requestStatusFor.set(w.hash,{Requested:{count:1,maybeLen:null,maybeTicket:null}});
    assert.equal((await w.inspect()).state,'requested');
    w.records.requestStatusFor.clear();
    assert.equal((await w.inspect()).state,'missing');
    const bytes='0xffff',hash=blake2AsHex(bytes);
    w.records.requestStatusFor.set(hash,{Requested:{count:2,maybeLen:2,maybeTicket:null}});
    w.q.preimageFor=async()=>some(w.api.registry.createType('Bytes',bytes));
    assert.equal((await inspectPreimage(w.api,hash)).state,'unknown');
});
test('note binds hash and length, rechecks request state, and refuses manager authority',async()=>{
    const w=setup();
    const input={hex:w.callHex,length:w.len};
    const review=await w.review('note',input);
    assert.equal(review.model?.hash,w.hash);
    const tx=await review.buildTx(w.api);
    assert.equal(tx.method.method,'notePreimage');
    assert.equal(tx.method.args[0].toHex(),w.callHex);
    await assertCallableTransaction(w.api,tx,w.state.address);
    await assert.rejects(w.review('note',{...input,hash:blake2AsHex('other')}),/hash/i);
    await assert.rejects(w.review('note',{...input,length:w.len+1}),/length/i);
    await assert.rejects(w.review('note',{hex:'0x1'}),/hex/i);
    w.records.requestStatusFor.set(w.hash,{Requested:{count:2,maybeLen:null,maybeTicket:null}});
    await assert.rejects(review.beforeBroadcast(tx),/changed/i);
    assert.equal((await w.review('note',input)).model.record.requests,2);
    w.add();await assert.rejects(w.review('note',input),/already/i);
    for(const method of ['requestPreimage','unrequestPreimage']){
        await assert.rejects(assertCallableTransaction(w.api,w.api.tx.preimage[method](w.hash),w.state.address),/privileged/i);
        await assert.rejects(w.review(method),/unsupported/i);
    }
});
test('unnote requires an unrequested record owned by the current account, and migration requires legacy storage',async()=>{
    const w=setup();
    await assert.rejects(w.review('unnote'),/owner/i);
    w.add(addr(4));await assert.rejects(w.review('unnote'),/owner/i);
    w.add();
    const r=await w.review('unnote'),tx=await r.buildTx(w.api);
    assert.equal(tx.method.method,'unnotePreimage');
    await assertCallableTransaction(w.api,tx,w.state.address);
    await assert.rejects(w.review('update'),/legacy/i);
    w.records.requestStatusFor.set(w.hash,{Requested:{count:1,maybeTicket:[w.state.address,null],maybeLen:w.len}});
    await assert.rejects(r.beforeBroadcast(tx),/request/i);
    w.records.requestStatusFor.clear();w.legacy();
    const update=await w.review('update'),m=await update.buildTx(w.api);
    assert.equal(m.method.method,'ensureUpdated');
    await assertCallableTransaction(w.api,m,w.state.address);
    w.state.revision++;await assert.rejects(update.beforeBroadcast(m),/changed/i);
});
test('scheduled preimage lookups retain their block and index, with no guessed hashes for inline calls',async()=>{
    const w=setup();
    w.api.query.scheduler={agenda:async block=>[none,some({call:{isInline:true}}),some({call:{isLookup:true,asLookup:{hash:w.hash,len:w.len}}})]};
    assert.deepEqual(await agendaLinks(w.api,'44'),[{block:44,index:2,hash:w.hash,length:w.len}]);
    await assert.rejects(agendaLinks(w.api,'-2'),/block/i);
});
import {prepareCallReview} from '../lib/call-review.js';
test('generic signing cannot bypass owner checks for preimage actions',async()=>{
    const w=setup();
    const tx=w.api.tx.preimage.unnotePreimage(w.hash);
    await assert.rejects(prepareCallReview({api:w.api,signer:w.state.address,callHex:tx.method.toHex()}),/Preimages page/);
});
import { Window } from 'happy-dom';
import { readFileSync } from 'node:fs';
import { mountPreimages } from '../lib/preimage-directory-view.js';
import { successCopy, buildTxModel } from '../lib/tx-status.js';

async function page(w,search='') {
    const win=new Window({url:'https://example.org/preimages'+search,width:320}),root=win.document.body,requests=[];
    await mountPreimages(root,{getContext:w.context,search,send:async (opts,params)=>requests.push({opts,params})});
    return {root,requests,win,q:s=>root.querySelector(s),close:()=>win.happyDOM.close()};
}
test('links, verified status and owner-only controls in the compact inspector',async()=>{
    const w=setup();w.add();
    let x=await page(w);
    try{
        assert.ok(x.q('a[href="/preimages?hash='+w.hash+'"]'));
    }finally{await x.close();}
    x=await page(w,'?hash='+w.hash);
    try{
        assert.match(x.root.textContent,/balances.transferKeepAlive/);
        assert.ok(x.root.textContent.includes(w.state.address));
        assert.ok(x.q('[data-unnote]'));
        await x.q('[data-unnote]').onclick();
        assert.equal(x.requests.length,0);
        assert.match(x.q('[data-review]').textContent,/fee/i);
        w.state.revision++;
        await x.q('[data-confirm]').onclick();
        assert.equal(x.requests.length,0);
        assert.match(x.root.textContent,/changed/i);
    }finally{await x.close();}
    w.add(addr(4));x=await page(w,'?hash='+w.hash);
    try{assert.equal(x.q('[data-unnote]'),null);}finally{await x.close();}
});
test('the preimage line: neutral for an open end and a no in the wallet, red with an icon for an error, plain for the rest',async()=>{
    const w=setup(),x=await page(w),line=x.q('[data-message]');
    const end={ open: buildTxModel({}, { type: 'Dropped' }, null, null), no: buildTxModel({}, 'failed', null, new Error('Cancelled')), real: buildTxModel({}, 'failed', null, new Error('Some words of a wallet')) };
    const look=()=>[line.textContent,line.getAttribute('data-state'),line.querySelector('i')?.className||null,line.getAttribute('role')];
    const NOTE=['note','bx bx-info-circle ui-hint-icon','status'],RED=['error','bx bx-error-circle ui-hint-icon','status'];
    try{
        assert.ok(line.classList.contains('ui-caption'),'a class with a look for each state');
        x.q('[data-bytes]').value=w.callHex;
        await x.q('[data-note]').onclick();await x.q('[data-confirm]').onclick();
        const send=x.requests[0].opts;
        for(const [m,want] of [[end.real,RED],[end.open,NOTE],[end.real,RED],[end.no,NOTE]]) {
            send.onError(m.text,m);assert.deepEqual(look(),[m.text,...want]);
        }
        await x.q('[data-note]').onclick();assert.deepEqual(look(),['',null,null,'status'],'the next review clears it');
        x.q('[data-bytes]').value='zz';await x.q('[data-note]').onclick();
        assert.deepEqual(look().slice(1),RED,'a refused review');
    }finally{await x.close();}
});
test('raw and composed data have explicit review, and edits invalidate a pending method',async()=>{
    const w=setup(),x=await page(w);
    try{
        const field=x.q('[data-bytes]');
        assert.ok(field);
        assert.ok(x.q('[data-scale-encode]'));
        field.value=w.callHex;
        await x.q('[data-note]').onclick();
        assert.ok(x.q('[data-review]').textContent.includes(w.hash));
        assert.ok(x.q('[data-review]').textContent.includes(w.len+' bytes'));
        assert.equal(x.requests.length,0);
        await x.q('[data-confirm]').onclick();
        assert.equal(x.requests[0].params.action,'note');
        assert.equal((await x.requests[0].opts.buildTx(w.api)).method.method,'notePreimage');
        field.value='0x00';
        field.dispatchEvent(new x.win.Event('input',{bubbles:true}));
        assert.equal(x.q('[data-confirm]'),null);
        await assert.rejects(x.requests[0].opts.buildTx(w.api),/changed/);
    }finally{await x.close();}
});
test('proposal details link to preimages and all three outcomes name the operation',()=>{
    const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
    assert.ok(read('lib/gov-detail-view.js').includes('/preimages?hash='));
    assert.ok(read('index.html').includes('data-page="preimages"'));
    assert.ok(read('script.js').includes('mountPreimages('));
    for (const [action,label] of [['note','noted'],['unnote','removed'],['update','updated']]) {
        assert.match(successCopy('preimage.manage',{action}).title,new RegExp(label,'i'));
    }
});
test('review shows known deposit rules and the status that will change, then invalidates on fee change',async()=>{
    const w=setup(),x=await page(w);
    try{
        x.q('[data-bytes]').value=w.callHex;
        await x.q('[data-note]').onclick();
        assert.match(x.q('[data-review]').textContent,/Deposit: none/i);
        w.state.fee='222';
        await x.q('[data-confirm]').onclick();
        assert.equal(x.requests.length,0);
        assert.match(x.root.textContent,/changed/i);
    }finally{await x.close();}
});
test('a requested hash without bytes is ready for supplying data but never for removal',async()=>{
    const w=setup();
    w.records.requestStatusFor.set(w.hash,{Requested:{count:2,maybeTicket:null,maybeLen:null}});
    const x=await page(w,'?hash='+w.hash);
    try{
        assert.ok(x.q('[data-compose]').open);
        assert.equal(x.q('[data-unnote]'),null);
        x.q('[data-bytes]').value='0x00';
        await x.q('[data-note]').onclick();
        assert.match(x.q('[data-message]').textContent,/hash mismatch/i);
    }finally{await x.close();}
});
test('scheduler uses the stored hash field of the real bounded codec, never the codec digest',async()=>{
    const w=setup(), bounded=spec=>some({call:w.api.registry.createType('FrameSupportPreimagesBounded',spec)});
    w.api.query.scheduler={agenda:async()=>[bounded({Lookup:{hash_:w.hash,len:w.len}}),bounded({Legacy:{hash_:w.hash}})]};
    const links=await agendaLinks(w.api,'33');
    assert.deepEqual(links.map(item=>item.hash),[w.hash,w.hash]);
});

// Nav pages WP3 (spec 2026-12-24-nav-pages-spec.md): the shared head, the Find row, and records a person can read.
import { checkHead, dashes, text } from './helpers/nav-page.js';
import { declared } from './helpers/phone-width.js';
test('one head above the card; All preimages is its action, only while a hash is open',async()=>{
    const w=setup();w.add();
    let x=await page(w);
    try{
        const head=checkHead(x.root,'Preimages');
        assert.equal(head.querySelectorAll('a,button').length,0);
        assert.ok(!/Browse all/.test(x.root.textContent));
        assert.deepEqual(dashes(x.root),[]);
        assert.equal(x.root.querySelectorAll('header.ui-page-head').length,0);
    }finally{await x.close();}
    x=await page(w,'?hash='+w.hash);
    try{
        const a=checkHead(x.root,'Preimages').querySelector('.ui-page-head-actions a.ui-action');
        assert.deepEqual([text(a),a.getAttribute('href')],['All preimages','/preimages']);
        assert.equal(x.q('[name=hash]').value,w.hash);
    }finally{await x.close();}
});
test('Find sits on the line of its input, and under it on a phone',async()=>{
    const x=await page(setup());
    try{
        const form=x.q('form[action="/preimages"]');
        assert.equal(declared(form,'display',1280),'grid');
        assert.equal(declared(form,'grid-template-columns',1280),'minmax(0, 1fr) auto');
        for(const w of [640,375,320])assert.equal(declared(form,'grid-template-columns',w),'minmax(0, 1fr)');
        assert.deepEqual(Array.from(form.children).map(e=>e.tagName),['LABEL','BUTTON']);
        assert.ok(form.querySelector('button.ui-action[type="submit"]'));
    }finally{await x.close();}
});
test('a record is its hash, a chip and a size with the exact bytes in the title',async()=>{
    const w=setup(),big=blake2AsHex('big');
    w.records.requestStatusFor.set(big,{Unrequested:{ticket:[w.state.address,null],len:1463899}});
    w.records.requestStatusFor.set(w.hash,{Requested:{count:2,maybeTicket:null,maybeLen:44}});
    const x=await page(w);
    try{
        const row=h=>x.q('a[href="/preimages?hash='+h+'"]').closest('article');
        const free=row(big),asked=row(w.hash);
        assert.equal(text(free.querySelector('.ui-chip.is-neutral')),'Unrequested');
        assert.equal(text(asked.querySelector('.ui-chip.is-info')),'Requested (2)');
        const size=free.querySelector('[title="1,463,899 bytes"]');
        assert.equal(text(size),'1.4 MB');
        assert.ok(/44 bytes/.test(asked.textContent));
        const a=free.querySelector('a');
        assert.equal(a.textContent,big);
        assert.equal(declared(a,'font-family',375),'monospace');
        assert.equal(declared(a,'overflow-wrap',375),'anywhere');
        assert.ok(free.textContent.includes(w.state.address),'the owner stays');
    }finally{await x.close();}
});
