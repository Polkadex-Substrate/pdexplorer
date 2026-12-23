import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {chainFixture,reviewWorld,addr} from './helpers/call-review-world.js';
import {prepareLifecycle,verifyLifecycle} from '../lib/asset-lifecycle.js';
import {prepareCallReview} from '../lib/call-review.js';
let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>{await chain.disconnect();});
const done={executed:true,finalized:true,finalizedHash:'0x'+'af'.repeat(32)};
function world(){
    const w=reviewWorld(chain),{api}=w,address=w.pair.address;
    const asset={owner:address,freezer:address,admin:address,status:'Live',isSufficient:false,accounts:1200,approvals:2,minBalance:'90071992547409933',supply:'999999999999999999999',deposit:'100000000000000'};
    const account={status:'Liquid',balance:500};
    const q=api.query.assets=api.query.poolAssets={asset:async()=>({isSome:true,unwrap:()=>asset}),
        metadata:async()=>({deposit:'10000000000000'}),account:async()=>({isSome:true,unwrap:()=>account})};
    api.at=async hash=>{w.state.block=hash;return {runtimeVersion:api.runtimeVersion,query:api.query};};
    const build=(action,args)=>prepareLifecycle(api,address,{pallet:'assets',id:'7',action,...args});
    return {...w,address,asset,account,build,q};
}
test('freezer freezes or blocks, admin thaws, and postconditions require finalized storage',async()=>{
    const w=world(),target=addr(4);
    const {model}=await w.build('freeze',{target});
    assert.equal(model?.hexOuter,w.api.tx.assets.freeze(7,target).method.toHex());
    await assert.rejects(verifyLifecycle(w.api,model,done),/verify/i);
    w.account.status='Frozen';
    assert.equal((await verifyLifecycle(w.api,model,done)).account,'Frozen');
    assert.equal(w.state.block,done.finalizedHash);
    const b=await w.build('block',{target,pallet:'poolAssets'});
    assert.equal(b.model.hexOuter,w.api.tx.poolAssets.block(7,target).method.toHex());
    w.asset.freezer=addr(2);
    await assert.rejects(w.build('block',{target}),/freezer/i);
    await assert.rejects(w.build('freezeAsset'),/freezer/i);
    w.asset.status='Frozen';
    assert.equal((await w.build('thawAsset')).model.statusAfter,'Live');
    assert.equal((await w.build('thaw',{target})).model.accountAfter,'Liquid');
    w.asset.admin=addr(3);
    await assert.rejects(w.build('thaw',{target}),/admin/i);
    await assert.rejects(w.build('thawAsset'),/admin/i);
    await assert.rejects(w.build('forceAssetStatus'),/unsupported|privileged/i);
});
test('minimum changes preserve raw u128 units and consult owner, sufficiency and live holder count',async()=>{
    const w=world(),set=minimum=>w.build('setMinBalance',{minimum});
    assert.equal((await set('90071992547409932')).model?.minimumAfter,'90071992547409932');
    await assert.rejects(set('90071992547409934'),/lower|decrease/i);
    await assert.rejects(set('1.1'),/minimum/i);
    w.asset.accounts=0;
    assert.equal((await set('90071992547409934')).model.hexOuter,w.api.tx.assets.setMinBalance(7,'90071992547409934').method.toHex());
    w.asset.isSufficient=true;await assert.rejects(set('1'),/sufficient/i);
    w.asset.isSufficient=false;w.asset.owner=addr(6);await assert.rejects(set('1'),/owner/i);
});
test('only owner starts destruction, signed accounts resume bounded batches, finish verifies absence',async()=>{
    const w=world();
    const start=await w.build('startDestroy');
    assert.equal(start.model?.statusAfter,'Destroying');
    await assert.rejects(w.build('destroyAccounts'),/destruction/i);
    w.asset.owner=addr(9);
    await assert.rejects(w.build('startDestroy'),/owner/i);
    w.asset.status='Destroying';
    await assert.rejects(w.build('finishDestroy'),/remain/i);
    const chunk=await w.build('destroyAccounts');
    assert.equal(chunk.model.limit,1000);
    assert.equal(chunk.model.accounts,1200);
    await assert.rejects(verifyLifecycle(w.api,chunk.model,done),/verify/i);
    w.asset.accounts=200;
    assert.equal((await verifyLifecycle(w.api,chunk.model,done)).accounts,200);
    w.asset.accounts=0;
    await assert.rejects(w.build('destroyAccounts'),/no accounts/i);
    await assert.rejects(w.build('finishDestroy'),/remain/i);
    const approval=await w.build('destroyApprovals');
    w.asset.approvals=0;
    assert.equal((await verifyLifecycle(w.api,approval.model,done)).approvals,0);
    const end=await w.build('finishDestroy');
    assert.equal(end.model.release,'110000000000000');
    await assert.rejects(verifyLifecycle(w.api,end.model,done),/verify/i);
    w.q.asset=async()=>({isSome:false});
    await assert.rejects(verifyLifecycle(w.api,end.model,{...done,executed:false}),/verify/i);
    assert.equal((await verifyLifecycle(w.api,end.model,done)).destroyed,true);
});
test('review refuses changed counters, indirect origins and unrelated call bytes',async()=>{
    const w=world(),lifecycle={action:'startDestroy',id:'7',pallet:'assets'};
    const p=await w.build('startDestroy');
    assert.ok(p.model?.hexOuter);
    const context={api:w.api,signer:w.address,callHex:p.model.hexOuter};
    for(const kind of ['proxy','multisig','recovered'])await assert.rejects(prepareCallReview({...context,origin:{kind,lifecycle}}),/direct/i);
    const origin={kind:'direct',lifecycle};
    await assert.rejects(prepareCallReview({...context,origin,callHex:w.callHex}),/changed/i);
    const reviewed=await prepareCallReview({...context,origin});
    w.asset.approvals++;
    await assert.rejects(reviewed.revalidate(),/changed/i);
});

import {Window} from 'happy-dom';
import {mountLifecycle} from '../lib/asset-lifecycle-view.js';
test('destruction has a separate acknowledgement, resets on account change and resumes from chain counts',async()=>{
    const w=world(),win=new Window({width:320}),root=win.document.body,q=s=>root.querySelector(s);
    let reset,signed=0;
    async function wait(s){
        for(let i=0;i<100&&!q(s);i++)await new Promise(r=>setImmediate(r));
        assert.ok(q(s),root.textContent);
    }
    try{
        mountLifecycle(root,{id:'7',pallet:'assets'},{
            getContext:w.context,watch:f=>{reset=f;},getSigner:async()=>({signPayload:()=>signed++})});
        const panel=q('[data-asset-lifecycle]');
        assert.ok(panel);panel.open=true;panel.dispatchEvent(new win.Event('toggle'));
        await wait('option[value="startDestroy"]');
        const select=q('[data-lifecycle-action]');
        select.value='startDestroy';select.dispatchEvent(new win.Event('change'));
        q('[data-lifecycle-review]').click();
        await wait('[data-lifecycle-ack]');
        assert.match(q('.call-review').textContent,/irreversible|permanent/i);
        q('.call-review input').click();
        assert.ok(q('[data-review-confirm]').disabled);
        q('[data-lifecycle-ack]').click();assert.equal(q('[data-review-confirm]').disabled,false);
        w.asset.status='Destroying';w.state.address=addr(3);w.state.revision++;reset();
        assert.equal(q('.call-review'),null);assert.equal(signed,0);
        await wait('option[value="destroyAccounts"]');
        assert.match(root.textContent,/1200 accounts/);assert.match(root.textContent,/2 approvals/);
        assert.match(root.textContent,/1000/);
        assert.equal(q('option[value="finishDestroy"]'),null);
        w.asset.accounts=0;w.asset.approvals=0;
        q('[data-lifecycle-refresh]').click();
        await wait('option[value="finishDestroy"]');
        assert.equal(q('option[value="destroyAccounts"]'),null);
    }finally{await win.happyDOM.close();}
});
