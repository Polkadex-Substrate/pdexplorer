import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { blake2AsHex } from '@polkadot/util-crypto';
import { submitReviewedCall } from '../lib/reviewed-call-submit.js';
import { chainFixture, reviewWorld } from './helpers/call-review-world.js';
let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>{await chain.disconnect();});
async function submit(change) {
    const w=reviewWorld(chain), seen=[],refs=[], reserved=[];
    const tx={isSigned:true,signer:w.pair.address,nonce:'5',hash:'0x'+'55'.repeat(32),tip:'0',
        method:w.api.registry.createType('Call',w.callHex)};
    const row={genesisHash:w.api.genesisHash.toHex(),signer:w.pair.address,txHash:tx.hash,nonce:'5',tip:'0',
        callHash:blake2AsHex(w.callHex),stage:'submitted',kind:'direct'};
    let pool=[tx];
    w.api.rpc.author.pendingExtrinsics=async()=>pool;
    const args={getContext:w.context,callHex:w.callHex,
        replacement:{row,tip:'12345'},reserve:n=>reserved.push(n),
        onReference:value=>refs.push(value),
        confirm:async model=>{
            seen.push(model);
            if(change==='evicted')pool=[];
            if(change==='nonce')w.state.nonce='6';
            return true;
        },
        signer:{signPayload:async p=>({id:1,signature:w.api.registry.createType('ExtrinsicPayload',p,{version:p.version}).sign(w.pair).signature})}};
    if(change==='conflict')args.getContext=()=>({...w.context(),signing:{nonce:'6',tip:'7',asset:'1'}});
    if(change==='different')tx.method=w.api.tx.system.remark('0x12').method;
    if(change==='wrong identity')row.callHash='0x'+'77'.repeat(32);
    if(change==='reserve')args.reserve=()=>{throw new Error('Nonce reserved.');};
    if(change==='normal'||change==='reserve')delete args.replacement;
    if(change==='balance')args.replacement.tip='10000000000000000000000';
    if(change==='lower')args.replacement.tip='0';
    if(change==='offline')w.api.rpc.author.pendingExtrinsics=undefined;
    try {
        const result=await submitReviewedCall(args);
        return {result,seen,refs,reserved,sent:w.submitted,registry:w.api.registry};
    } finally {w.api.query.system.account=undefined;w.drop();}
}
for(const mode of ['normal','replacement'])test(mode+' binds the public reference and reviewed nonce before broadcast',async()=>{
    const {result,refs,reserved,seen,sent,registry}=await submit(mode);
    assert.equal(result.error,null);
    assert.equal(seen.length,1);
    assert.equal(sent.length,1);
    const tx=registry.createType('Extrinsic',sent[0]);
    assert.equal(tx.tip.toString(),mode==='normal'?'0':'12345');
    assert.equal(seen[0].tip,tx.tip.toString());
    assert.ok(reserved.length>=2);
    assert.ok(reserved.every(n=>n==='5'));
    assert.equal(refs.length,1);
    assert.equal(refs[0].txHash,tx.hash.toHex());
    assert.equal(refs[0].nonce,'5');
    assert.equal(refs[0].block,256);
    assert.ok(!JSON.stringify(refs).includes(tx.signature.toHex().slice(2)));
});
for(const reason of ['evicted','nonce','reserve','different','wrong identity','lower','balance','offline'])test('submission prevented for '+reason,async()=>{
    const {result,refs,sent}=await submit(reason);
    assert.equal(sent.length,0);
    assert.equal(refs.length,0);
    assert.ok(result.error);
});

test('manual signing options cannot silently override or be ignored by a replacement',async()=>{
    const {result,seen,sent,refs}=await submit('conflict');
    assert.match(result.error || '',/replacement/i);
    assert.deepEqual([seen.length,sent.length,refs.length],[0,0,0]);
});
