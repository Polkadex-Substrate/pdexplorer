import {decodeAddress,encodeAddress} from '@polkadot/util-crypto';
import {checkRecipient} from './recipient-network.js';
import {feeShortfall} from './fee-preflight.js';

function account(value){
    const key=decodeAddress(String(value).trim());
    if(key.length!==32)throw new Error('Enter a full account address.');
    return encodeAddress(key,88);
}
function parseIndex(raw){
    if(!/^(0|[1-9]\d{0,9})$/.test(raw)||Number(raw)>4294967295)throw new Error('Enter an index from 0 to 4294967295.');
    return Number(raw);
}
function record(api,index,value){
    const [owner,deposit,permanent]=value.isSome?value.unwrap():[null,0,false];
    return {index,encoded:api.registry.createType('MultiAddress',{Index:index}).toHex(),
        owner:owner?account(owner):null,amount:String(deposit),permanent:String(permanent)==='true'};
}
export async function indexPage(api,address,{cursor,block}={}){
    const hash=block||String(await api.rpc.chain.getFinalizedHead());
    const at=await api.at(hash),owner=account(address);
    const entries=await at.query.indices.accounts.entriesPaged({args:[],pageSize:65,...(cursor?{startKey:cursor}:{})});
    const rows=entries.slice(0,64).map(([key,v])=>record(api,parseIndex(key.args[0]),v)).filter(row=>row.owner===owner);
    return {rows,block:hash,next:entries.length>64?{block:hash,cursor:entries[63][0].toHex()}:null};
}
export async function indexInfo(api,raw,query=api.query){
    const index=parseIndex(raw);
    return record(api,index,await query.indices.accounts(index));
}
export async function prepareIndex(api,address,input){
    const {action}=input,signer=account(address);
    if(!['claim','transfer','free','freeze','adjust'].includes(action))throw new Error('Unsupported action. Force transfer requires Root.');
    const before=await indexInfo(api,input.index),{index}=before;
    const deposit=String(api.consts.indices.deposit);
    if(action==='claim'){
        if(before.owner)throw new Error('Index already assigned.');
    }else{
        if(before.permanent)throw new Error('This index is permanent.');
        if(before.owner!==signer)throw new Error('Only the current owner can manage this index.');
    }
    const after={...before},model={before,after,action,signer,reserve:'0'};
    let tx;
    switch(action){
    case 'claim':
        tx=api.tx.indices.claim(index);
        after.owner=signer;after.amount=deposit;model.reserve=deposit;
        break;
    case 'transfer':{
        const target=String(input.target||'').trim();
        if(/^\d+$/.test(target)){
            const destination=await indexInfo(api,target);
            if(!destination.owner)throw new Error('Destination index is unassigned.');
            model.destinationIndex=destination.index;
            after.owner=destination.owner;
        }else{
            const result=checkRecipient(target);
            if(!result.ok)throw new Error(result.message||'Enter a Polkadex address or index.');
            after.owner=result.address;
        }
        if(after.owner===signer)throw new Error('Choose a different recipient.');
        tx=api.tx.indices.transfer(after.owner,index);
        break;
    }
    case 'free':
        tx=api.tx.indices.free(index);
        after.owner=null;after.amount='0';break;
    case 'freeze':
        tx=api.tx.indices.freeze(index);
        after.permanent=true;after.amount='0';break;
    case 'adjust':{
        const delta=BigInt(deposit)-BigInt(before.amount);
        if(delta===0n)throw new Error('Deposit already current.');
        if(delta>0n)model.reserve=String(delta);
        tx=api.tx.indices.pokeDeposit(index);
        after.amount=deposit;
        break;
    }
    }
    const [{partialFee},{data}]=await Promise.all([tx.paymentInfo(signer),api.query.system.account(signer)]);
    model.fee=String(partialFee);
    if(feeShortfall({fee:model.fee,deposit:model.reserve,free:data.free,frozen:data.frozen,reserved:data.reserved,
        ed:api.consts.balances.existentialDeposit}))throw new Error('Insufficient balance for the deposit and fee.');
    model.hexOuter=tx.method.toHex();
    return {tx,model};
}
export async function verifyIndex(api,model,outcome){
    const fail=()=>{throw new Error('Could not verify the finalized index. Check again.');};
    if(!outcome.executed||!outcome.finalized||!outcome.finalizedHash)fail();
    const at=await api.at(outcome.finalizedHash);
    const row=await indexInfo(api,model.after.index,at.query);
    if(JSON.stringify(row)!==JSON.stringify(model.after))fail();
    return true;
}
