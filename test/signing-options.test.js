import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { u8aToHex } from '@polkadot/util';
import { of } from 'rxjs';
import { addr, reviewWorld, chainFixture } from './helpers/call-review-world.js';
import { submitReviewedCall } from '../lib/reviewed-call-submit.js';
import * as options from '../lib/signing-options.js';

let chain;
before(async () => { chain = await chainFixture(); });
after(async () => { await chain.disconnect(); });
const id = '900719925474099312345';
function world() {
    const w = reviewWorld(chain), { api, state } = w, r = api.registry;
    api.derive.tx.signingInfo = (_, nonce) => of({ header:w.header(), mortalLength:64, nonce:r.createType('Index',nonce ?? state.nonce) });
    w.signing = { nonce:'7', period:'128', tip:'9007199254740993', asset:id };
    w.quote = '91827364555891009';
    w.balance = String(BigInt(w.quote) + 100n);
    w.calls = [];
    api.rpc.state.call = async (method, args) => {
        w.calls.push([method, args]);
        return r.createType('Bytes', u8aToHex(r.createType('Option<u128>', w.quote).toU8a()));
    };
    api.query.assets = {
        asset:async () => ({isSome:true,unwrap:()=>({status:'Live',minBalance:'100'})}),
        account:async (asset, address) => {
            assert.equal(asset,id); assert.equal(address,state.address);
            return { isSome:true, unwrap:()=>({status:'Liquid', balance:w.balance}) };
        }
    };
    return w;
}
async function run(w, extra={}) {
    const signPayload = async p => ({id:1, signature:w.api.registry.createType('ExtrinsicPayload',p,{version:4}).sign(w.pair).signature});
    try {
        return await submitReviewedCall({getContext:()=>({...w.context(),signing:w.signing}),callHex:w.callHex,
            signer:{signPayload}, confirm:async m=>{w.review=m;return true;}, ...extra});
    } finally { w.api.query.system.account = undefined; w.drop(); }
}
test('spec 394 signs exact outer options and quotes native fee plus tip using exact-output SCALE',async()=>{
    const w=world(), r=w.api.registry;
    const res=await run(w);
    assert.equal(w.submitted.length,1,res.error);
    const tx=r.createType('Extrinsic',w.submitted[0]);
    assert.equal(tx.nonce.toString(),'7');
    assert.equal(tx.tip.toString(),w.signing.tip);
    assert.equal(tx.assetId.unwrap().asWithId.toString(),id);
    assert.equal(tx.era.asMortalEra.period.toString(),'128');
    assert.equal(w.review.currentNonce,'5');
    assert.equal(w.review.validUntil,'384');
    assert.equal(w.review.feeAsset,'Asset #'+id);
    assert.equal(w.review.quote,w.quote);
    const expected = r.createType('(Lookup105,u128,bool)',[[{WithId:id},'Native'],BigInt(w.signing.tip)+123n,true]).toHex();
    assert.deepEqual(w.calls[0],['AssetConversionApi_quote_price_tokens_for_exact_tokens',expected]);
    assert.ok(w.calls.length >= 3);
});
for (const kind of ['proxy','multisig']) test(kind+' pays the quoted fee from the signing account',async()=>{
    const w=world();
    w.state.proxies=[{delegate:w.pair.address, proxyType:'Any',delay:0}];
    const origin=kind==='proxy'?{kind,real:addr(2),type:'Any'}:{kind,multisig:w.multisig};
    const res=await run(w,{origin});
    assert.equal(w.submitted.length,1,res.error);
    assert.equal(w.review.quote,w.quote);
    assert.notEqual(w.review.outerHex,w.callHex);
});
for (const [key,value] of [['nonce','4'],['nonce','4294967296'],['tip','-1'],['tip',String(2n**128n)],['period','48'],['asset','1e6']]) {
    test('blocks invalid '+key+' '+value+' before review', async()=>{
        const w=world(); w.signing[key]=value;
        const res=await run(w); assert.equal(w.review,undefined,res.error); assert.ok(res.error); assert.equal(w.submitted.length,0);
    });
}
for (const fail of ['short','illiquid','stale','edited','consumed','nativeTip']) test(fail+' blocks signing or submission', async()=>{
    const w=world();
    if(fail==='short') w.balance=w.quote;
    if(fail==='illiquid') w.quote=null;
    if(fail==='nativeTip') Object.assign(w.signing,{asset:'',tip:String(10n**22n)});
    let asked=0;
    const res=await run(w,{confirm:async()=>{
        if(fail==='stale') w.quote='200';
        if(fail==='edited') w.signing.tip='1';
        if(fail==='consumed') w.state.nonce='6';
        return true;
    },signer:{signPayload:()=>{asked++;}}});
    assert.ok(res.error); assert.equal(asked,0,res.error); assert.equal(w.submitted.length,0);
});
test('only PDEX pairs are offered, in bounded pages with exact IDs',async()=>{
    const w=world(),r=w.api.registry;
    const keys=[[{WithId:id},'Native'],['Native',{WithId:0}],[{WithId:1},{WithId:2}]].map(pair=>({args:[r.createType('Lookup105',pair)]}));
    w.api.query.assetConversion={pools:{keysPaged:async ({pageSize})=>{assert.ok(pageSize<=65);return keys;}}};
    assert.deepEqual(await options.feeAssets?.(w.api),{ids:[id,'0'],next:null});
});
for (const path of ['raw','walletconnect','full','altered','quoteAfterSignature']) test(path+' wallet with advanced options',async()=>{
    const w=world(),r=w.api.registry;
    const sign=p=>r.createType('ExtrinsicPayload',p,{version:4}).sign(w.pair).signature;
    const hash='0x'+'33'.repeat(32);
    const {createWalletConnectSigner}=await import('../lib/walletconnect-signer.js');
    const signer=path==='raw'?{signRaw:async p=>({signature:u8aToHex(w.pair.sign(p.data,{withType:true}))})}
        :path==='walletconnect'?createWalletConnectSigner({getRegistry:()=>r,getMetadataHash:async()=>hash,
            request:async(_,params)=>({signature:sign(params.transactionPayload)})})
        :{signPayload:async p=>{
            if (path==='altered') p.assetId=null;
            if (path==='quoteAfterSignature') w.quote='100';
            const ext=r.createType('Extrinsic',{method:p.method},{version:4});
            ext.addSignature(p.address,sign(p),p);
            return {id:2,signedTransaction:ext.toHex(),signature:sign(p)};
        }};
    const res=await run(w,{signer,getContext:()=>({...w.context(),signing:w.signing,metadataHash:path==='walletconnect'?hash:null})});
    assert.ok(w.review,res.error);
    if (path==='altered'||path==='quoteAfterSignature') {
        assert.equal(w.submitted.length,0); assert.ok(res.error); return;
    }
    assert.equal(w.submitted.length,1,res.error);
    assert.equal(r.createType('Extrinsic',w.submitted[0]).assetId.unwrap().asWithId.toString(),id);
    if (path==='walletconnect') assert.equal(w.review.payload.metadataHash,hash);
});
test('the composer includes the phone metadata hash in review without a host override',async()=>{
    const w=world(), hash='0x'+'22'.repeat(32);
    const {createWalletConnectSigner}=await import('../lib/walletconnect-signer.js');
    const signer=createWalletConnectSigner({getRegistry:()=>w.api.registry,getMetadataHash:async()=>hash,
        request:async(_,params)=>({signature:w.api.registry.createType('ExtrinsicPayload',params.transactionPayload,{version:4}).sign(w.pair).signature})});
    const res=await run(w,{signer});
    assert.equal(w.review.payload.metadataHash,hash);
    assert.equal(w.submitted.length,1,res.error);
});
test('changed phone metadata after confirmation never reaches the wallet',async()=>{
    const w=world(); let hash='0x'+'22'.repeat(32), asked=0;
    const {createWalletConnectSigner}=await import('../lib/walletconnect-signer.js');
    const signer=createWalletConnectSigner({getRegistry:()=>w.api.registry,getMetadataHash:async()=>hash,request:async()=>{asked++;}});
    const res=await run(w,{signer,confirm:async()=>{hash='0x'+'33'.repeat(32);return true;}});
    assert.equal(asked,0); assert.ok(res.error); assert.equal(w.submitted.length,0);
});
