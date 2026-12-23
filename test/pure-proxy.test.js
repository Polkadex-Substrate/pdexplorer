import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {blake2AsU8a,encodeAddress} from '@polkadot/util-crypto';
import {stringToHex} from '@polkadot/util';
import {chainFixture,reviewWorld,event,addr} from './helpers/call-review-world.js';
import {pureDefinition,preparePure,verifyPure} from '../lib/pure-proxy.js';
import {prepareCallReview,reviewedCallOutcome} from '../lib/call-review.js';
import {submitReviewedCall} from '../lib/reviewed-call-submit.js';
let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>{await chain.disconnect();});
const held='2610000000000';
function world(){
    const w=reviewWorld(chain),api=w.api,spawner=w.pair.address;
    const tuple=api.registry.createType('([u8;16],AccountId,u32,u32,NodePolkadexRuntimeProxyType,u16)',
        [stringToHex('modlpy/proxy____'),spawner,13727856,3,'Any',4]);
    const pure=encodeAddress(blake2AsU8a(tuple.toU8a()),88);
    const definition={version:1,genesisHash:String(api.genesisHash),pure,spawner,height:13727856,extIndex:3,type:'Any',index:4};
    const state={proxies:[{delegate:spawner,proxyType:'Any',delay:0}],free:'0',asset:null,reserved:'0',deposit:held};
    api.query.proxy.proxies=async()=>[state.proxies,state.deposit];
    const signerAccount=api.query.system.account;
    api.query.system.account=async who=>who===pure?{data:{free:state.free,reserved:state.reserved,frozen:0}}:signerAccount(who);
    for(const kind of ['assets','poolAssets'])api.query[kind]={
        asset:{keysPaged:async()=>[{args:[7],toHex:()=>'0x12'}]},
        account:async (id,who)=>state.asset===kind&&who===pure?{isSome:true,unwrap:()=>({balance:23})}:{isSome:false}};
    api.at=async hash=>{state.block=hash;return {runtimeVersion:api.runtimeVersion,query:api.query};};
    const build=opts=>preparePure(api,spawner,{action:'retire',definition,...opts});
    return {...w,definition,spawner,pure,build,state};
}
test('creation coordinates derive a public mainnet definition and reject inconsistent imports',()=>{
    const {api,definition:d}=world();
    assert.deepEqual(pureDefinition(api,{...d,private:'ignored'}),d);
    for(const change of [{version:2},{pure:addr(9)},{height:1},{index:65536},{extIndex:-1},{type:'Governance'},{genesisHash:'0x00'}])
        assert.throws(()=>pureDefinition(api,{...d,...change}));
});
test('creation needs funds and a scoped finalized event with matching address and active storage',async()=>{
    const w=world(),input={action:'create',index:'4'};
    const p=await w.build(input);
    assert.equal(p.model.deposit,held);
    assert.equal(p.tx.method.toHex(),w.api.tx.proxy.createPure('Any',0,4).method.toHex());
    const receipt=event('proxy','PureCreated',[w.pure,w.spawner,'Any',4,13727856,3]);
    const outcome=events=>reviewedCallOutcome({pure:p.model,kind:'direct',batches:0},'finalized',[event('system','ExtrinsicSuccess'),...events],w.api.registry);
    assert.equal(outcome([]).executed,false);
    assert.equal(outcome([receipt,receipt]).executed,false);
    const done={...outcome([receipt]),finalizedHash:'0x'+'55'.repeat(32)};
    assert.equal(done.executed,true);
    assert.deepEqual(await verifyPure(w.api,p.model,done),w.definition);
    assert.equal(w.state.block,done.finalizedHash);
    w.state.proxies=[];
    await assert.rejects(verifyPure(w.api,p.model,done),/confirm|verify/i);
    w.api.query.system.account=async()=>({data:{free:held,reserved:0,frozen:0}});
    await assert.rejects(w.build(input),/balance/i);
});
test('retirement wraps killPure in proxy with original coordinates and exposes authority and released deposit',async()=>{
    const w=world();
    w.state.proxies.push({delegate:addr(8),proxyType:'Staking',delay:3});
    const p=await w.build();
    assert.equal(p.model.deposit,held);
    assert.equal(p.model.delegates.length,2);
    const inner=w.api.tx.proxy.killPure(w.spawner,'Any',4,13727856,3);
    assert.equal(p.tx.method.toHex(),w.api.tx.proxy.proxy(w.pure,'Any',inner.method).method.toHex());
    const ready=await prepareCallReview({api:w.api,signer:w.spawner,origin:{kind:'direct',pure:{action:'retire',definition:w.definition}},callHex:p.tx.method.toHex()});
    assert.equal(ready.model.executionAccount,w.pure);
    const success=event('system','ExtrinsicSuccess'),proxy=event('proxy','ProxyExecuted',[{isErr:false}]);
    const killed=event('proxy','PureKilled',[w.pure,w.spawner,'Any',4]);
    const check=events=>reviewedCallOutcome(ready.model,'finalized',events,w.api.registry);
    assert.equal(check([success,proxy]).executed,false);
    assert.equal(check([success,killed]).executed,false);
    const done={...check([success,proxy,killed]),finalizedHash:'0x'+'55'.repeat(32)};
    assert.equal(done.executed,true);
    await assert.rejects(verifyPure(w.api,p.model,done));
    w.state.proxies=[];w.state.deposit='0';
    assert.equal(await verifyPure(w.api,p.model,done),null);
});
test('blocks non-empty or unverifiable accounts and expired authority',async()=>{
    const w=world();
    for(const asset of ['assets','poolAssets']){
        w.state.asset=asset;await assert.rejects(w.build(),/7.*23|23.*7/);
    }
    w.state.asset=null;
    for(const k of ['free','reserved']){
        w.state[k]='100';await assert.rejects(w.build(),/0.0000000001 PDEX/);w.state[k]='0';
    }
    w.state.proxies[0].delay=3;
    await assert.rejects(w.build(),/immediate/i);
    w.state.proxies[0].delay=0;w.api.query.poolAssets.asset.keysPaged=async()=>{throw new Error('offline');};
    await assert.rejects(w.build(),/offline|verify/i);
});
test('funds received while signing prevent broadcast and wrappers cannot substitute the authority',async()=>{
    const w=world(),pure={action:'retire',definition:w.definition};
    const callHex=w.api.tx.proxy.proxy(w.pure,'Any',w.api.tx.proxy.killPure(w.spawner,'Any',4,13727856,3).method).method.toHex();
    for(const kind of ['proxy','multisig','recovered'])await assert.rejects(prepareCallReview({api:w.api,signer:w.spawner,callHex,origin:{kind,pure}}),/direct/i);
    let signed=0;
    const result=await submitReviewedCall({getContext:w.context,origin:{kind:'direct',pure},callHex,confirm:async()=>true,
        signer:{signPayload:async p=>{
            signed++;w.state.free='123';
            return {id:1,signature:w.api.registry.createType('ExtrinsicPayload',p,{version:p.version}).sign(w.pair).signature};
        }}});
    assert.equal(signed,1);assert.equal(w.submitted.length,0);
    assert.match(result.error,/PDEX|changed/i);
});

import {Window} from 'happy-dom';
import {mountPure} from '../lib/pure-proxy-view.js';
test('only public fields persist, use hands off to proxy review and retirement requires a second acknowledgement',async()=>{
    const win=new Window({url:'https://example.org/runtime',width:320}),root=win.document.body,w=world();
    const q=s=>root.querySelector(s);
    let selected,exported,signed=0;
    const ui=mountPure(root,{getContext:w.context,getSigner:async()=>({signPayload:()=>{signed++;}}),
        use:item=>{selected=item;},writeText:async text=>{exported=text;}});
    try{
        const panel=q('[data-pure-panel]');
        assert.ok(panel);
        panel.open=true;
        q('[data-pure-json]').value=JSON.stringify({...w.definition,private:'must-not-leak'});
        q('[data-pure-import]').click();
        assert.ok(!win.localStorage.getItem('pdex.pure.v1').includes('must-not-leak'));
        assert.equal(q('[data-pure-json]').value,'');
        q('[data-pure-export]').click();
        await new Promise(resolve=>setImmediate(resolve));
        assert.deepEqual(JSON.parse(exported),w.definition);
        q('[data-pure-use]').click();
        assert.equal(selected.pure,w.pure);
        panel.open=true;
        q('[data-pure-retire]').click();
        for(let i=0;i<80&&!q('.call-review');i++)await new Promise(resolve=>setImmediate(resolve));
        const form=q('.call-review');assert.ok(form,root.textContent);
        assert.match(form.textContent,/2.61 PDEX/);
        assert.match(form.textContent,/0 PDEX/);
        assert.match(form.textContent,/permanent/i);
        assert.ok(form.textContent.includes(w.spawner));
        form.querySelector('input[type=checkbox]').click();
        assert.ok(q('[data-review-confirm]').disabled);
        q('[data-remove-proxies-ack]').click();
        assert.equal(q('[data-review-confirm]').disabled,false);
        q('[data-review-cancel]').click();
        assert.equal(signed,0);
    } finally {ui?.reset();await win.happyDOM.close();}
});
