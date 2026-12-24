import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {stringToHex} from '@polkadot/util';
import {bountyPage,bountyDetail,bountyAction,verifyBounty} from '../lib/bounty.js';
import {chainFixture,reviewWorld,addr,event} from './helpers/call-review-world.js';
import {prepareCallReview,reviewedCallOutcome} from '../lib/call-review.js';
import {submitReviewedCall} from '../lib/reviewed-call-submit.js';
const unit=1000000000000n;
const some=x=>({isSome:true,unwrap:()=>x}),none={isSome:false};
let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>{await chain.disconnect();});
function world(){
    const w=reviewWorld(chain),{api,pair}=w,s=pair.address;
    const state={height:100,seats:[s,addr(1),addr(2),addr(3),addr(4)],children:0,description:'Build a tool',funds:new Map(),
        item:{proposer:addr(6),bond:unit,value:100n*unit,curatorDeposit:0,fee:0,status:'Proposed'}};
    const raw=()=>api.registry.createType('Lookup'+chain.query.bounties.bounties.meta.type.asMap.value,state.item);
    api.query.bounties={
        bounties:Object.assign(async id=>Number(id)===7 && state.item?some(raw()):none,{entriesPaged:async opts=>{
            state.page=opts;return Array.from({length:opts.pageSize},(_,i)=>[{args:[i+7],toHex:()=>'0x'+String(i).padStart(2,'0')},some(raw())]);
        }}),
        bountyDescriptions:async()=>some(api.registry.createType('Bytes',stringToHex(state.description)))};
    api.query.system.number=async()=>state.height;
    api.query.system.account=async a=>({nonce:5,data:state.funds.get(a)||{free:500n*unit,reserved:0n,frozen:0n}});
    api.query.childBounties={parentChildBounties:async()=>state.children,childrenCuratorFees:async()=>0};
    api.query.council={members:async()=>state.seats,proposals:async()=>[]};
    api.rpc.chain.getFinalizedHead=async()=>'0x'+'ab'.repeat(32);
    api.at=async hash=>{state.at=String(hash);return {runtimeVersion:api.runtimeVersion,query:api.query,registry:api.registry};};
    const build=(action,opts={})=>bountyAction(api,s,{action,id:'7',...opts});
    return {...w,s,state,build};
}
test('bounded finalized pages, human-readable descriptions, raw bytes, safe links and exact values',async()=>{
    const {api,state}=world(),page=await bountyPage(api);
    assert.equal(page.rows.length,10);
    assert.equal(page.rows[0].id,7);
    assert.equal(page.rows[0].value,String(100n*unit));
    assert.equal(page.rows[0].description,state.description);
    assert.equal(page.next.cursor,'0x09');
    await bountyPage(api,page.next);
    assert.equal(state.page.startKey,'0x09');assert.equal(state.at,page.block);
    state.description='0x'+'00'.repeat(32);
    const record=await bountyDetail(api,'7');
    assert.equal(record.preimage,state.description);
    assert.equal(record.raw,stringToHex(state.description));
    await assert.rejects(bountyDetail(api,'-1'),/number/i);
    await assert.rejects(bountyDetail(api,'8'),/found/i);
});
test('bounty creation uses exact UTF-8 bytes, minimum and available balance including fee and bond',async()=>{
    const w=world(),input={description:'☃',value:'10000000000000'};
    const {tx,model}=await w.build('propose',input);
    assert.equal(model.reserve,'1030000000000');
    assert.equal(tx.method.toHex(),w.api.tx.bounties.proposeBounty(input.value,stringToHex('☃')).method.toHex());
    await assert.rejects(w.build('propose',{...input,value:'9999999999999'}),/minimum/i);
    await assert.rejects(w.build('propose',{...input,description:'🚀'.repeat(4097)}),/description/i);
    w.state.funds.set(w.s,{free:BigInt(model.reserve),reserved:0,frozen:0});
    await assert.rejects(w.build('propose',input),/balance/i);
});
test('Council approval, nomination and closure are correctly bound motions, never direct privileged calls',async()=>{
    const w=world(),opts={target:addr(8),fee:String(unit)};
    for(const action of ['approve','approveWithCurator','close']){
        const p=await w.build(action,opts);
        assert.equal(p.tx?.method.section,'council');
        assert.equal(p.tx.method.method,'propose');
        assert.equal(p.model.collective.threshold,3);
        assert.equal(p.tx.method.args[1].section,'bounties');
    }
    w.state.item.status='Funded';
    assert.equal((await w.build('assign',opts)).tx.method.args[1].method,'proposeCurator');
    w.state.item.value=50001n*unit;
    await assert.rejects(w.build('assign',opts),/cap/i);
    w.state.seats.shift();
    await assert.rejects(w.build('close'),/Council/i);
});
test('curator deposit clamps, extensions, child locks, beneficiary and inactivity follow live status',async()=>{
    const w=world(),{item}=w.state;
    item.status={CuratorProposed:{curator:w.s}};item.fee=unit;
    assert.equal((await w.build('accept')).model.reserve,String(10n*unit));
    item.status={Active:{curator:w.s,updateDue:123}};
    assert.equal((await w.build('extend',{description:'Progress'})).tx.method.method,'extendBountyExpiry');
    assert.equal((await w.build('award',{target:addr(4)})).tx.method.method,'awardBounty');
    assert.equal((await w.build('unassign')).tx.method.method,'unassignCurator');
    w.state.children=1;
    await assert.rejects(w.build('award',{target:addr(4)}),/child/i);
    await assert.rejects(w.build('close'),/child/i);
    item.status={Active:{curator:addr(6),updateDue:100}};
    await assert.rejects(w.build('unassign'),/curator|expiry/i);
    w.state.height=101;
    assert.match((await w.build('unassign')).model.warning,/slash/i);
    await assert.rejects(w.build('extend'),/curator/i);
});
test('claim unlock and beneficiary, deposit adjustment and finalized receipt validation',async()=>{
    const w=world(),{item}=w.state;
    const poke=await w.build('adjust');
    assert.equal(poke.tx?.method.method,'pokeDeposit');
    item.status={PendingPayout:{curator:addr(9),beneficiary:addr(4),unlockAt:101}};
    await assert.rejects(w.build('claim'),/101/);
    w.state.height=101;
    const built=await w.build('claim');
    assert.equal(built.model.item.beneficiary,addr(4));
    const success=event('system','ExtrinsicSuccess'),receipt=event('bounties','BountyClaimed',[7,99,addr(4)]);
    const check=events=>reviewedCallOutcome({kind:'direct',batches:0,bounty:built.model},'finalized',events,w.api.registry);
    assert.equal(check([success]).executed,false);
    const done={...check([success,receipt]),finalizedHash:'0x'+'22'.repeat(32)};
    assert.equal(done.executed,true);
    await assert.rejects(verifyBounty(w.api,built.model,done),/verify/i);
    w.state.item=null;
    const result=await verifyBounty(w.api,built.model,done);
    assert.equal(result.id,7);assert.equal(result.balances[addr(4)].free,String(500n*unit));
    assert.equal(w.state.at,done.finalizedHash);
});
test('direct review binds role, bytes and wallet state through broadcast',async()=>{
    const w=world(),bounty={action:'award',id:'7',target:addr(8)};
    w.state.item.status={Active:{curator:w.s,updateDue:200}};
    const built=await w.build('award',bounty),callHex=built.tx?.method.toHex();
    assert.ok(callHex,'Expected a reviewed award call');
    for(const kind of ['multisig','proxy','recovered'])await assert.rejects(prepareCallReview({api:w.api,signer:w.s,callHex,origin:{kind,bounty}}),/direct/i);
    await assert.rejects(prepareCallReview({api:w.api,signer:w.s,callHex:w.callHex,origin:{kind:'direct',bounty}}),/changed/i);
    let signed=0;
    const res=await submitReviewedCall({getContext:w.context,callHex,origin:{kind:'direct',bounty},confirm:async()=>true,
        signer:{signPayload:async p=>{
            signed++;w.state.children=1;
            return {id:1,signature:w.api.registry.createType('ExtrinsicPayload',p,{version:p.version}).sign(w.pair).signature};
        }}});
    assert.equal(signed,1);assert.match(res.error,/child|changed/i);assert.equal(w.submitted.length,0);
});
import {Window} from 'happy-dom';
import {readFileSync} from 'node:fs';
import {mountBounties} from '../lib/bounty-view.js';
async function page(search=''){
    const w=world(),win=new Window({url:'https://example.org/bounties'+search,width:320});
    const root=win.document.body,q=s=>root.querySelector(s);
    let signed=0,reset;
    await mountBounties(root,{search,getContext:w.context,getSigner:async()=>({signPayload:()=>{signed++;}}),watch:fn=>{reset=fn;}});
    return {win,w,q,root,reset,signatures:()=>signed};
}
test('governance navigation, capability and stable detail links expose the directory',async()=>{
    const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8');
    const x=await page();
    try {
        assert.ok(x.q('a[href="/bounties?id=7"]'));
        assert.ok(x.q('[data-bounty-more]'));
        assert.ok(read('index.html').includes('data-target="bounties"'));
        assert.ok(read('script.js').includes('mountBounties('));
        assert.ok(read('lib/runtime-capabilities.js').includes('query.bounties.bounties'));
    }finally{await x.win.happyDOM.close();}
});
test('detail shows role guidance, precise value, motion and cancellation without signing',async()=>{
    const x=await page('?id=7');
    try{
        assert.match(x.root.textContent,/Build a tool/);
        assert.ok(x.q('[data-bounty-action]'));
        x.q('[data-bounty-action]').value='approve';
        x.q('[data-bounty-action]').dispatchEvent(new x.win.Event('change',{bubbles:true}));
        x.q('[data-bounty-review]').click();
        for(let i=0;i<80&&!x.q('.call-review');i++)await new Promise(resolve=>setImmediate(resolve));
        const review=x.q('.call-review');
        assert.ok(review,x.root.textContent);
        assert.match(review.textContent,/Bounty #7/);
        assert.match(review.textContent,/100 PDEX/);
        assert.match(review.textContent,/3 of 5/);
        x.reset();
        assert.equal(x.q('.call-review'),null);
        assert.equal(x.signatures(),0);
    }finally{await x.win.happyDOM.close();}
});
test('empty or invalid amounts do not open a wallet and unsafe description markup stays text',async()=>{
    const x=await page('?new=1');
    try {
        const value=x.q('[data-bounty-value]');
        assert.ok(value);
        x.q('[data-bounty-description]').value='<img onerror="attack()">';
        value.value='0.0000000000011';
        x.q('[data-bounty-review]').click();
        await new Promise(resolve=>setImmediate(resolve));
        assert.match(x.q('[data-bounty-status]').textContent,/decimal|amount/i);
        assert.equal(x.signatures(),0);assert.equal(x.q('img'),null);
    }finally{await x.win.happyDOM.close();}
});
test('six seats need four Council votes to spend, seven need five, and closing uses a strict majority',async()=>{
    const w=world();
    w.state.seats.push(addr(5));
    assert.equal((await w.build('approve')).model.collective.threshold,4);
    w.state.seats.push(addr(7));
    assert.equal((await w.build('approve')).model.collective.threshold,5);
    assert.equal((await w.build('close')).model.collective.threshold,4);
});
test('a queued Council bounty approval is not a finalized bounty decision',async()=>{
    const w=world(),built=await w.build('approve'),motion=built.model.collective;
    const review=await prepareCallReview({api:w.api,signer:w.s,callHex:built.model.hexOuter,origin:{kind:'direct',bounty:{id:'7',action:'approve'}}});
    const result=reviewedCallOutcome(review.model,'finalized',[event('system','ExtrinsicSuccess'),
        event('council','Proposed',[w.s,2,motion.hash,3])],w.api.registry);
    assert.equal(result.execution,'queued');assert.equal(result.executed,false);
    await assert.rejects(verifyBounty(w.api,built.model,result),/verify/);
});
test('proposal review preserves the readable description as inert text and the exact deposit',async()=>{
    const x=await page('?new=1');
    try{
        x.q('[data-bounty-value]').value='20';
        x.q('[data-bounty-description]').value='Build <img src=x> demo';
        x.q('[data-bounty-review]').click();
        for(let i=0;i<80&&!x.q('.call-review');i++)await new Promise(resolve=>setImmediate(resolve));
        const review=x.q('.call-review');
        assert.ok(review,x.root.textContent);
        assert.match(review.textContent,/Build <img src=x> demo/);
        assert.match(review.textContent,/1.22 PDEX/);
        assert.equal(review.querySelector('img'),null);
    }finally{x.reset();await x.win.happyDOM.close();}
});

// Nav pages WP3 (spec 2026-12-24-nav-pages-spec.md): the shared head with its action at the right, and the empty line.
import {checkHead,dashes,text} from './helpers/nav-page.js';
test('one head above the card, with Propose bounty on the list and All bounties elsewhere',async()=>{
    for(const [search,label,href] of [['','Propose bounty','/bounties?new=1'],['?id=7','All bounties','/bounties'],['?new=1','All bounties','/bounties']]){
        const x=await page(search);
        try{
            const as=checkHead(x.root,'Bounties').querySelectorAll('.ui-page-head-actions[data-bounty-nav] a.ui-action');
            assert.deepEqual(Array.from(as,a=>[text(a),a.getAttribute('href')]),[[label,href]]);
            assert.equal(x.root.querySelectorAll('header.ui-page-head').length,0);
            assert.deepEqual(dashes(x.root),[]);
        }finally{await x.win.happyDOM.close();}
    }
});
test('with no bounty the page says so in one quiet line',async()=>{
    const win=new Window({url:'https://example.org/bounties'}),w=world();
    w.api.query.bounties.bounties.entriesPaged=async()=>[];
    await mountBounties(win.document.body,{search:'',getContext:w.context,getSigner:async()=>null});
    try{
        const lines=Array.from(win.document.querySelectorAll('p.ui-empty'),text);
        assert.deepEqual(lines,['No active bounties.']);
        assert.equal(win.document.querySelectorAll('article').length,0);
    }finally{await win.happyDOM.close();}
});
