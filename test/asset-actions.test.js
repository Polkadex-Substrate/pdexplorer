import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {addr,reviewWorld,chainFixture} from './helpers/call-review-world.js';
import {assetAction,assetState} from '../lib/asset-actions.js';
import {prepareCallReview} from '../lib/call-review.js';
import {encodeAddress,decodeAddress} from '@polkadot/util-crypto';

let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>{await chain.disconnect();});
const option=x=>({isSome:!!x,isNone:!x,unwrap:()=>x});
const id='900719925474099312345';
function setup(pallet='assets') {
    const w=reviewWorld(chain), sender=w.pair.address;
    const record={balance:'9007199254740999',status:'Liquid',reason:{isConsumer:true}};
    const asset={minBalance:'5',isSufficient:false,status:'Live',admin:addr(9)};
    const approval={amount:'41',deposit:'1000000000000'};
    const accounts=new Map([[sender,record],[addr(2),{...record}]]);
    const metadata=async()=>({decimals:6}); metadata.size=async()=>1;
    const reads=[];
    w.api.query[pallet]={metadata,asset:async key=>option(key===id&&asset),
        account:async (_,a)=>option(accounts.get(a)),
        approvals:async (_,a,b)=>{reads.push([a,b]);return option(b===sender||b===addr(3)?approval:null);}};
    const system=w.api.query.system.account;
    w.api.query.system.account=async a=>({...await system(a),providers:1});
    const input={pallet,id,decimals:6,action:'transferKeepAlive',recipient:addr(4),amount:'9007199254.740993'};
    return {...w,record,asset,accounts,approval,reads,input,sender,build:(fields={},who=sender)=>assetAction(w.api,who,{...input,...fields})};
}
for(const pallet of ['assets','poolAssets']) test(pallet+' exact amount, transfer all and minimum', async()=>{
    const w=setup(pallet);
    const sent=await w.build();
    assert.equal(sent?.tx.method.toHex(),w.api.tx[pallet].transferKeepAlive(id,addr(4),'9007199254740993').method.toHex());
    assert.equal(sent.model.ownerBalance,w.record.balance);
    const all=await w.build({action:'transferAll',keepAlive:false});
    assert.equal(all.tx.method.toHex(),w.api.tx[pallet].transferAll(id,addr(4),false).method.toHex());
    assert.equal(all.model.amount,w.record.balance);
    assert.equal((await w.build({action:'transferAll',keepAlive:true})).model.amount,'9007199254740994');
    assert.equal((await w.build({action:'transfer'})).tx.method.method,'transfer');
});
for(const fail of ['decimal','metadata','minimum','dust','frozen','blocked','network','provider','balance','self','unsafeRefund','privileged']) test('refuses '+fail,async()=>{
    const w=setup(),f=w.input;
    if(fail==='decimal')f.amount='1.0000001';
    if(fail==='metadata')f.decimals=8;
    if(fail==='minimum')f.amount='0.000001';
    if(fail==='dust'){f.action='transfer';f.amount='9007199254.740996';}
    if(fail==='frozen')w.asset.status='Frozen';
    if(fail==='blocked')w.accounts.set(addr(4),{status:'Blocked',balance:'10'});
    if(fail==='network')f.recipient=encodeAddress(decodeAddress(addr(4)),42);
    if(fail==='provider')w.api.query.system.account=async()=>({providers:0});
    if(fail==='balance')f.amount='9007199254.741';
    if(fail==='self')f.recipient=w.sender;
    if(fail==='unsafeRefund'){f.action='refund';w.record.reason={isDepositHeld:true,asDepositHeld:'5'};}
    if(fail==='privileged')f.action='mint';
    await assert.rejects(w.build());
});
test('approval is additive and cancellation shows the existing deposit',async()=>{
    const w=setup();
    const add=await w.build({action:'approveTransfer',delegate:addr(3),amount:'0.000011'});
    assert.equal(add?.model.allowance,'41'); assert.equal(add.model.nextAllowance,'52'); assert.equal(add.model.reserve,'0');
    const cancel=await w.build({action:'cancelApproval',delegate:addr(3)});
    assert.equal(cancel.model.release,'1000000000000');
    assert.equal(cancel.tx.method.method,'cancelApproval');
    const fresh=await w.build({action:'approveTransfer',delegate:addr(6)});
    assert.equal(fresh.model.reserve,'1000000000000');
    await assert.rejects(w.build({action:'cancelApproval',delegate:addr(6)}));
});
test('delegate and exact approval bound to the live origin, balance and destination',async()=>{
    const w=setup(),f={action:'transferApproved',owner:addr(2),amount:'0.000041'};
    const done=await w.build(f);
    assert.deepEqual(w.reads[0],[addr(2),w.sender]);
    assert.equal(done.model.nextAllowance,'0');
    assert.equal(done.tx.method.toHex(),w.api.tx.assets.transferApproved(id,addr(2),addr(4),41).method.toHex());
    await assert.rejects(w.build({...f,amount:'0.000042'}));
    await assert.rejects(w.build(f,addr(7)));
    w.approval.amount='22';w.accounts.get(addr(2)).balance='91';
    w.accounts.set(addr(4),{status:'Liquid',balance:'42'});
    const next=await assetState(w.api,done.model);
    assert.deepEqual([next.ownerBalance,next.recipientBalance,next.allowance],['91','42','22']);
});
test('touch, refund without burning and depositor checks',async()=>{
    const w=setup();
    await assert.rejects(w.build({action:'touch'}));
    w.accounts.delete(w.sender);
    assert.equal((await w.build({action:'touch'})).model.reserve,'1000000000000');
    assert.equal((await w.build({action:'touchOther'})).tx.method.method,'touchOther');
    w.accounts.set(w.sender,{balance:'0',status:'Liquid',reason:{isDepositHeld:true,asDepositHeld:'88'}});
    const refund=await w.build({action:'refund'});
    assert.equal(refund.model.release,'88');
    assert.equal(refund.tx.method.toHex(),w.api.tx.assets.refund(id,false).method.toHex());
    w.accounts.set(addr(4),{balance:'0',status:'Liquid',reason:{isDepositFrom:true,asDepositFrom:[w.sender,'88']}});
    assert.equal((await w.build({action:'refundOther'})).model.release,'88');
    await assert.rejects(w.build({action:'refundOther'},addr(7)));
});
for (const kind of ['direct','proxy','multisig']) test(kind+' review binds asset state and rejects stale balances', async()=>{
    const w=setup(), origin={kind,asset:w.input};
    let actor=w.sender;
    if(kind==='proxy'){actor=addr(2);Object.assign(origin,{real:actor,type:'Any'});w.state.proxies=[{delegate:w.sender,proxyType:'Any',delay:0}];}
    if(kind==='multisig'){origin.multisig=w.multisig;actor=w.multisig.address;w.accounts.set(actor,{...w.record});}
    const callHex=w.api.tx.assets.transferKeepAlive(id,addr(4),'9007199254740993').method.toHex();
    const args={api:w.api,signer:w.sender,origin,callHex};
    const review=await prepareCallReview(args);
    assert.equal(review.model.asset.owner,actor);
    await assert.rejects(prepareCallReview({...args,callHex:w.callHex}));
    await assert.rejects(prepareCallReview({...args,origin:{kind:'direct'}}));
    w.accounts.get(actor).balance='9007199254740998';
    await assert.rejects(review.revalidate);
});
test('missing decimals require raw units, approval funding includes the fee',async()=>{
    const w=setup();w.api.query.assets.metadata.size=async()=>0;
    w.input.decimals=null;
    await assert.rejects(w.build());
    assert.equal((await w.build({amount:'55'})).model.amount,'55');
    const input={...w.input,action:'approveTransfer',amount:'20',delegate:addr(6)};
    const callHex=w.api.tx.assets.approveTransfer(id,addr(6),20).method.toHex();
    w.api.query.system.account=async()=>({data:{free:String(1000000000000n+BigInt(String(w.api.consts.balances.existentialDeposit))),reserved:0,frozen:0}});
    await assert.rejects(prepareCallReview({api:w.api,signer:w.sender,origin:{kind:'direct',asset:input},callHex}),/deposit/);
});
test('asset detail offers one review, discloses exact units and clears it on edits',async()=>{
    const {Window}=await import('happy-dom');
    const {mountAssetDirectory}=await import('../lib/asset-directory-view.js');
    const w=setup(), q=w.api.query.assets;
    Object.assign(w.asset,{owner:addr(1),issuer:addr(1),freezer:addr(1),supply:'999999999999999999'});
    q.asset.entriesPaged=async()=>[];
    w.api.at=async()=>w.api; w.api.rpc.chain.getFinalizedHead=async()=>1;
    const win=new Window({width:320}),root=win.document.body;
    const get=s=>root.querySelector(s),field=(name,value)=>{
        const el=get('[name="'+name+'"]'); el.value=value; el.dispatchEvent(new win.Event('input',{bubbles:true}));
    };
    let asked=0;
    const tick=()=>new Promise(resolve=>setTimeout(resolve,20));
    try {
        await mountAssetDirectory(root,{getApi:async()=>w.api,search:'?id='+id,signing:{
            getContext:w.context,multisigs:()=>[w.multisig],getSigner:async()=>({signPayload:()=>{asked++;}})}});
        const panel=get('[data-asset-actions]');
        assert.ok(panel);assert.equal(panel.open,false);panel.open=true;
        field('recipient',addr(4));field('amount','9007199254.740993');
        get('[data-asset-review]').click();
        for(let i=0;i<60&&!get('.call-review');i++)await tick();
        assert.ok(get('.call-review'),panel.textContent);
        assert.match(get('.call-review').textContent,/9007199254\.740993/);
        assert.match(get('.call-review').textContent,/9007199254740993/);
        field('amount','2');
        assert.equal(get('.call-review'),null);
        field('assetAction','approveTransfer');field('delegate',addr(3));
        get('[data-allowance]').click();await tick();
        assert.match(get('[data-action-result]').textContent,/0\.000041/);
        assert.equal(asked,0); assert.equal(w.submitted.length,0);
    } finally {w.drop();await win.happyDOM.close();}
});
