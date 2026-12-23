import {encodeAddress} from '@polkadot/util-crypto';
import {stringToHex,hexToU8a} from '@polkadot/util';
import {assetAddress} from './asset-directory.js';
import {recipient,units} from './asset-actions.js';
import {feeShortfall} from './fee-preflight.js';

const unwrap=o=>o?.isSome?o.unwrap():null;
const big=n=>BigInt(String(n));
function number(v){
    if(!/^(0|[1-9]\d{0,9})$/.test(v)||Number(v)>4294967295)throw new Error('Check the bounty number.');
    return Number(v);
}
// PalletId::into_sub_account_truncating, with SCALE ("bt", parent) or ("cb", parent, child).
function pot(api,parent,child){
    const bytes=new Uint8Array(32),view=new DataView(bytes.buffer);
    bytes.set([109,111,100,108]);bytes.set(api.consts.treasury.palletId.toU8a(true),4);
    bytes.set(child==null?[8,98,116]:[8,99,98],12);view.setUint32(15,parent,true);
    if(child!=null)view.setUint32(19,child,true);
    return encodeAddress(bytes,88);
}
async function parentRecord(api,q,id){
    const [v,count,fees,next,account]=await Promise.all([q.bounties.bounties(id),q.childBounties.parentChildBounties(id),
        q.childBounties.childrenCuratorFees(id),q.childBounties.parentTotalChildBounties(id),q.system.account(pot(api,id))]);
    const parent=unwrap(v);
    if(!parent)throw new Error('Parent bounty unavailable.');
    const {type,value}=parent.status;
    return {id,status:type,count:Number(count),fees:String(fees),next:Number(next),funds:String(account.data.free),
        curator:value.curator?assetAddress(value.curator):null,updateDue:value.updateDue==null?null:Number(value.updateDue)};
}
async function childRecord(api,q,p,id,entry){
    const item=unwrap(entry||await q.childBounties.childBounties(p,id));
    if(!item||Number(item.parentBounty)!==p)throw new Error('Child bounty unavailable. Refresh.');
    const [text,account]=await Promise.all([q.childBounties.childBountyDescriptionsV1(p,id),q.system.account(pot(api,p,id))]);
    const raw=unwrap(text)?.toHex()||'0x',status=item.status,part=status.value;
    const description=new TextDecoder().decode(hexToU8a(raw));
    return {id,status:status.type,description,raw,value:String(item.value),funds:String(account.data.free),
        fee:String(item.fee),deposit:String(item.curatorDeposit),curator:part.curator?assetAddress(part.curator):null,
        beneficiary:part.beneficiary?assetAddress(part.beneficiary):null,unlockAt:part.unlockAt==null?null:Number(part.unlockAt)};
}
export async function childPage(api,parentId){
    const p=number(parentId),hash=await api.rpc.chain.getFinalizedHead(),{query:q}=await api.at(hash);
    const parent=await parentRecord(api,q,p),limit=Number(api.consts.childBounties.maxActiveChildBountyCount);
    const entries=await q.childBounties.childBounties.entriesPaged({args:[p],pageSize:limit+1});
    if(entries.length!==parent.count)throw new Error('Child count changed. Refresh.');
    const rows=await Promise.all(entries.map(([key,v])=>childRecord(api,q,p,number(key.args[1]),v)));
    return {parent,rows,height:Number(await q.system.number()),limit};
}
function curatorReserve(c,fee){
    let amount=(big(fee)*big(c.curatorDepositMultiplier)+499999n)/1000000n;
    const min=unwrap(c.curatorDepositMin),max=unwrap(c.curatorDepositMax);
    if(max!=null&&amount>big(max))amount=big(max);
    if(min!=null&&amount<big(min))amount=big(min);
    return String(amount);
}
export function childChoices(parent,item,address,height,limit){
    const active=parent.status==='Active',manager=active&&address===parent.curator;
    if(!item)return manager&&parent.count<limit?['add']:[];
    const mine=address===item.curator,choices=[];
    switch(item.status){
    case 'Added':if(manager)choices.push('propose');break;
    case 'CuratorProposed':
        if(mine&&active)choices.push('accept');
        if(mine||manager)choices.push('unassign');break;
    case 'Active':
        if(active&&(mine||(manager&&item.deposit==='0')))choices.push('award');
        if(mine||manager||(active&&height>parent.updateDue))choices.push('unassign');break;
    case 'PendingPayout':
        if(height>=item.unlockAt)choices.push('claim');
        if(manager)choices.push('unassign');break;
    }
    if(manager&&item.status!=='PendingPayout')choices.push('close');
    return choices;
}
export async function childAction(api,address,input){
    const {action}=input,p=number(input.parent),signer=assetAddress(address),q=api.query;
    const parent=await parentRecord(api,q,p),id=action==='add'?parent.next:number(input.id);
    const item=action==='add'?null:await childRecord(api,q,p,id);
    const c=api.consts.bounties,k=api.consts.childBounties,height=Number(await q.system.number());
    if(!childChoices(parent,item,signer,height,Number(k.maxActiveChildBountyCount)).includes(action)){
        if(item?.status==='PendingPayout')throw new Error('Pending payout. Claim from block '+item.unlockAt+'.');
        if(parent.status!=='Active')throw new Error('Parent must be active.');
        if(action==='add')throw new Error('Check the parent curator and child limit.');
        throw new Error('Check the current curator and bounty status.');
    }
    const m={action,parent,id,item,signer,reserve:'0'};
    let tx;
    switch(action){
    case 'add':{
        const value=units(input.value,12);
        if(value<big(k.childBountyValueMinimum))throw new Error('Below the minimum child bounty.');
        if(big(parent.funds)-value<big(api.consts.balances.existentialDeposit))throw new Error('Keep the parent minimum balance.');
        m.value=String(value);m.description=String(input.description||'').trim();
        const hex=stringToHex(m.description);
        if(!m.description||(hex.length-2)/2>Number(c.maximumReasonLength))throw new Error('Check the description length.');
        tx=api.tx.childBounties.addChildBounty(p,m.value,hex);break;
    }
    case 'propose':
        m.target=recipient(input.target);m.curatorFee=/^0(?:\.0{1,12})?$/.test(input.fee)?'0':String(units(input.fee,12));
        if(big(m.curatorFee)>=big(item.value))throw new Error('Fee must be below the child value.');
        tx=api.tx.childBounties.proposeCurator(p,id,m.target,m.curatorFee);break;
    case 'accept':
        if(parent.curator!==signer)m.reserve=curatorReserve(c,item.fee);
        tx=api.tx.childBounties.acceptCurator(p,id);break;
    case 'unassign':
        if(item.status==='PendingPayout'||signer!==item.curator)m.slash=item.deposit;
        else m.release=item.deposit;
        tx=api.tx.childBounties.unassignCurator(p,id);break;
    case 'award':
        m.target=recipient(input.target);tx=api.tx.childBounties.awardChildBounty(p,id,m.target);break;
    case 'claim':
        if(big(item.funds)<=big(item.fee))throw new Error('Check the child balance.');
        m.payout=String(big(item.funds)-big(item.fee));m.release=item.deposit;
        tx=api.tx.childBounties.claimChildBounty(p,id);break;
    case 'close':
        m.returned=item.funds;m.release=item.deposit;tx=api.tx.childBounties.closeChildBounty(p,id);break;
    }
    if(item?.curator&&(action==='accept'||m.release!=null||m.slash!=null)){
        const {data}=await q.system.account(item.curator);
        m.reservedBefore=String(data.reserved);
        const delta=big(m.reserve)-big(m.release??0)-big(m.slash??0);
        const after=big(data.reserved)+delta;
        if(after<0n)throw new Error('Check the curator deposit.');
        m.reservedAfter=String(after);
    }
    if(action==='claim'){
        const credits=new Map([[item.curator,big(item.fee)+big(item.deposit)]]);
        credits.set(item.beneficiary,(credits.get(item.beneficiary)||0n)+big(m.payout));
        m.credits=await Promise.all([...credits].map(async([who,value])=>{
            const {data}=await q.system.account(who);
            return {who,expected:String(big(data.free)+value)};
        }));
    }
    const [{partialFee},{data}]=await Promise.all([tx.paymentInfo(signer),q.system.account(signer)]);
    m.curatorFee??=item?.fee??'0';m.fee=String(partialFee);m.hexOuter=tx.method.toHex();
    if(feeShortfall({fee:m.fee,deposit:m.reserve,free:data.free,reserved:data.reserved,frozen:data.frozen,ed:api.consts.balances.existentialDeposit}))
        throw new Error('Insufficient balance for deposit and fee.');
    return {model:m,tx};
}
export function childReceipt(m,named){
    const event={add:'Added',award:'Awarded',claim:'Claimed',close:'Canceled'}[m.action];
    if(!event)return true;
    const hits=named('childBounties',event);
    if(hits.length!==1)return false;
    const [parent,id,value,who]=hits[0].data;
    if(Number(parent)!==m.parent.id||Number(id)!==m.id)return false;
    if(m.action==='award')return assetAddress(value)===m.target;
    if(m.action==='claim')return String(value)===m.payout&&assetAddress(who)===m.item.beneficiary;
    return true;
}
export async function verifyChild(api,m,outcome){
    const fail=()=>{throw new Error('Could not verify the finalized child bounty. Refresh.');};
    if(!outcome.executed||!outcome.finalized||!outcome.finalizedHash)fail();
    const {query:q}=await api.at(outcome.finalizedHash),p=m.parent.id,after=await parentRecord(api,q,p);
    const entry=await q.childBounties.childBounties(p,m.id);
    const removed=['claim','close'].includes(m.action);
    const count=m.parent.count+(removed?-1:m.action==='add'?1:0);
    const expected=big(m.parent.funds)+big(m.returned||0)-big(m.value||0);
    const fees=big(m.parent.fees)+(m.action==='propose'?big(m.curatorFee):m.action==='close'?-big(m.item.fee):0n);
    if(after.count!==count||big(after.funds)!==expected||big(after.fees)!==(fees<0n?0n:fees))fail();
    if(removed){
        if(entry.isSome||big((await q.system.account(pot(api,p,m.id))).data.free)!==0n)fail();
    }else{
        const row=await childRecord(api,q,p,m.id,entry);
        if(row.funds!==(m.value??m.item.funds))fail();
        if(m.action==='add'&&(row.status!=='Added'||row.value!==m.value||row.description!==m.description))fail();
        if(m.action==='propose'&&(row.status!=='CuratorProposed'||row.curator!==m.target||row.fee!==m.curatorFee))fail();
        if(m.action==='accept'&&(row.status!=='Active'||row.curator!==m.signer||row.deposit!==m.reserve))fail();
        if(m.action==='unassign'&&(row.status!=='Added'||row.deposit!=='0'))fail();
        if(m.action==='award'&&(row.status!=='PendingPayout'||row.beneficiary!==m.target||row.curator!==m.signer))fail();
    }
    if(m.reservedAfter!=null){
        const {data}=await q.system.account(m.item.curator);
        if(String(data.reserved)!==m.reservedAfter)fail();
    }
    for(const {who,expected} of m.credits||[]){
        const {data}=await q.system.account(who);
        const fee=who===m.signer?big(outcome.childFee??0):0n;
        if(big(data.free)+fee!==big(expected))fail();
    }
    return after;
}
