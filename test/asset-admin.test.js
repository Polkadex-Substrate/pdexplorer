import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {chainFixture,reviewWorld,addr} from './helpers/call-review-world.js';
import {prepareAdmin,verifyAdmin} from '../lib/asset-admin.js';
import {prepareCallReview} from '../lib/call-review.js';
import {submitReviewedCall} from '../lib/reviewed-call-submit.js';
let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>{await chain.disconnect();});
const option=x=>({isSome:!!x,unwrap:()=>x});
function world(){
    const w=reviewWorld(chain),{api}=w,address=w.pair.address;
    const asset={owner:address,issuer:address,admin:address,freezer:addr(8),status:'Live',supply:'900719925474099300',minBalance:10,deposit:'100000000000000'};
    const meta={deposit:'14000000000000',name:'Old',symbol:'O',decimals:2,isFrozen:false};
    const account={balance:'1234',status:'Liquid'};
    api.query.assets=api.query.poolAssets={asset:async id=>option(String(id)==='7'?asset:null),
        nextAssetId:async()=>option(null),metadata:Object.assign(async()=>meta,{size:async()=>1}),account:async()=>option(account)};
    const system=api.query.system.account;
    api.query.system.account=async()=>({...await system(),providers:1});
    api.at=async hash=>{w.state.block=hash;return {runtimeVersion:api.runtimeVersion,query:api.query};};
    const build=(action,opts)=>prepareAdmin(api,address,{pallet:'assets',id:'7',action,...opts});
    return {...w,address,asset,meta,account,build};
}
test('create uses a positive non-reserved u128, live availability and the exact reserve',async()=>{
    const w=world(),args={id:'90071992547409931234',admin:addr(2),minimum:'90071992547409933'};
    const {model}=await w.build('create',args);
    assert.equal(model?.reserve,'100000000000000');
    assert.equal(model.hexOuter,w.api.tx.assets.create(args.id,args.admin,args.minimum).method.toHex());
    for(const id of ['0','-1','04','1.1',String(2n**128n),'7'])await assert.rejects(w.build('create',{...args,id}),/ID|exists/i);
    await assert.rejects(w.build('create',{...args,minimum:'0'}),/minimum/i);
    await assert.rejects(w.build('create',{...args,pallet:'poolAssets'}),/pool|conversion/i);
    await assert.rejects(w.build('forceCreate',args),/privileged|unsupported/i);
    w.api.query.assets.nextAssetId=async()=>option('9');
    await assert.rejects(w.build('create',args),/9/);
    w.api.query.system.account=async()=>({data:{free:'100000000000000',frozen:0,reserved:0}});
    await assert.rejects(w.build('create',{...args,id:'9'}),/balance|funds/i);
});
test('metadata uses UTF-8 byte limits and deposit deltas, including literal 0x text',async()=>{
    const w=world(),data={name:'0xab',symbol:'é',decimals:'6'};
    const {model}=await w.build('setMetadata',data);
    assert.equal(model?.reserve,'2000000000000');
    assert.equal(model.hexOuter,w.api.tx.assets.setMetadata('7','0x30786162','0xc3a9',6).method.toHex());
    assert.equal((await w.build('clearMetadata')).model.release,'14000000000000');
    await assert.rejects(w.build('setMetadata',{...data,name:'é'.repeat(26)}),/50 bytes/);
    await assert.rejects(w.build('setMetadata',{...data,decimals:'256'}),/decimal/i);
    w.meta.isFrozen=true;
    await assert.rejects(w.build('setMetadata',data),/frozen/i);
});
test('owner moves both deposits and can update team roles, including eligible pool assets',async()=>{
    const w=world(),args={issuer:addr(2),admin:addr(3),freezer:addr(4),pallet:'poolAssets'};
    const {model}=await w.build('transferOwnership',{owner:addr(7)});
    assert.equal(model?.moved,'114000000000000');
    assert.equal((await w.build('setTeam',args)).model.hexOuter,w.api.tx.poolAssets.setTeam(7,addr(2),addr(3),addr(4)).method.toHex());
    w.asset.owner=addr(6);
    for(const a of ['clearMetadata','transferOwnership','setTeam'])await assert.rejects(w.build(a,args),/owner/i);
});
test('mint and burn preserve precision, reject unexpected dust and verify final supply and balance',async()=>{
    const w=world(),args={target:addr(9),amount:'12.34',decimals:2};
    const {model}=await w.build('mint',args);
    assert.equal(model?.amount,'1234');assert.equal(model.supplyAfter,'900719925474100534');
    assert.equal(model.hexOuter,w.api.tx.assets.mint(7,addr(9),1234).method.toHex());
    assert.equal((await w.build('burn',args)).model.balanceAfter,'0');
    await assert.rejects(w.build('burn',{...args,amount:'12.30'}),/minimum|entire/i);
    await assert.rejects(w.build('mint',{...args,amount:'1.005'}),/decimal/i);
    await assert.rejects(w.build('burn',{...args,decimals:3}),/precision/i);
    w.asset.admin=addr(8);await assert.rejects(w.build('burn',args),/admin/i);
    const result={finalized:true,executed:true,finalizedHash:'0xab'};
    await assert.rejects(verifyAdmin(w.api,model,result),/verify/i);
    w.asset.supply=model.supplyAfter;w.account.balance='2468';
    assert.equal((await verifyAdmin(w.api,model,result)).balance,'2468');
    assert.equal(w.state.block,result.finalizedHash);
});
test('admin review requires direct authority and stops on role loss during signing',async()=>{
    const w=world(),admin={pallet:'assets',id:'7',action:'mint',target:addr(9),amount:'1',decimals:2};
    const built=await w.build('mint',admin);
    assert.ok(built.model?.hexOuter);
    const callHex=built.model.hexOuter,ctx={api:w.api,signer:w.address,callHex};
    for(const kind of ['proxy','multisig','recovered'])await assert.rejects(prepareCallReview({...ctx,origin:{kind,admin}}),/direct/);
    const origin={kind:'direct',admin};
    await assert.rejects(prepareCallReview({...ctx,origin,callHex:w.callHex}),/changed/i);
    let signed=0;
    const result=await submitReviewedCall({getContext:w.context,origin,callHex,confirm:async()=>true,
        signer:{signPayload:async p=>{
            signed++;w.asset.issuer=addr(4);
            return {id:1,signature:w.api.registry.createType('ExtrinsicPayload',p,{version:p.version}).sign(w.pair).signature};
        }}});
    assert.equal(signed,1);assert.equal(w.submitted.length,0);assert.match(result.error,/issuer|changed/i);
});

import {Window} from 'happy-dom';
import {mountAssetAdmin} from '../lib/asset-admin-view.js';
test('creation shows deposit, team and minimum before signing and clears review on a wallet change',async()=>{
    const w=world(),win=new Window({width:320}),root=win.document.body,q=s=>root.querySelector(s);
    let reset,signed=0;
    const signing={getContext:w.context,watch:f=>{reset=f;},getSigner:async()=>({signPayload:()=>signed++})};
    try{
        mountAssetAdmin(root,null,signing);
        const panel=q('[data-asset-admin]');
        assert.ok(panel);
        panel.open=true;
        q('[name="id"]').value='8';q('[name="minimum"]').value='123';q('[name="admin"]').value=addr(2);
        q('[data-admin-review]').click();
        for(let i=0;i<100&&!q('.call-review');i++)await new Promise(r=>setImmediate(r));
        assert.ok(q('.call-review'),root.textContent);
        const text=q('.call-review').textContent;
        assert.match(text,/100 PDEX/);assert.match(text,/123 raw/);assert.ok(text.includes(addr(2)));
        w.state.revision++;reset();
        assert.equal(q('.call-review'),null);assert.equal(signed,0);
    }finally{await win.happyDOM.close();}
});
test('Manage offers only live roles and exposes supply changes and burn consequences',async()=>{
    const w=world(),win=new Window({width:320}),root=win.document.body,q=s=>root.querySelector(s);
    const row={pallet:'assets',id:'7',status:'Live',decimals:2,team:{owner:addr(5),issuer:addr(6),admin:w.address,freezer:addr(7)}};
    let reset;
    try{
        mountAssetAdmin(root,row,{getContext:w.context,watch:f=>{reset=f;},getSigner:async()=>({signPayload:()=>{throw Error('Unexpected signing');}})});
        const panel=q('[data-asset-admin]');
        assert.ok(panel);
        panel.open=true;
        assert.equal(q('option[value="mint"]'),null);assert.equal(q('option[value="setTeam"]'),null);
        assert.ok(q('option[value="burn"]'));
        assert.match(q('[name="amount"]').parentElement.textContent,/Burn amount/);
        q('[name="target"]').value=addr(2);q('[name="amount"]').value='10';
        q('[data-admin-review]').click();
        for(let i=0;i<100&&!q('.call-review');i++)await new Promise(r=>setImmediate(r));
        assert.ok(q('.call-review'),root.textContent);
        assert.match(q('.call-review').textContent,/supply after/i);
        assert.match(q('.call-review').textContent,/2\.34/);
        assert.ok(q('[data-asset-ack]'));
        w.state.address=addr(5);w.state.revision++;reset();
        assert.equal(q('.call-review'),null);assert.ok(q('option[value="setTeam"]'));
        assert.equal(q('[name="target"]')?.value||'','');
    }finally{await win.happyDOM.close();}
});
