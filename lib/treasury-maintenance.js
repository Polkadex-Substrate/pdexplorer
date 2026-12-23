import {collectiveProposal} from './collective-proposal.js';
import {recipient,units} from './asset-actions.js';
import {assetAddress} from './asset-directory.js';
import {spendThresholdRange,COUNCIL_SPEND_CAP_PDEX} from './treasury-spend.js';
import {classifySpend,spendFromChain} from './treasury-payout.js';

const unwrap=o=>o.isSome?o.unwrap():null;
const approved=async(q,id)=>Array.from(await q.approvals(),Number).includes(id);
function number(id){
    if(!/^(0|[1-9]\d{0,9})$/.test(id)||Number(id)>4294967295)throw new Error('Enter a valid ID.');
    return Number(id);
}
export async function maintenanceMotion(api,address,input){
    const {action}=input,model={action},q=api.query.treasury;
    if(!['spendLocal','removeApproval','voidSpend'].includes(action)||!api.tx.treasury?.[action])
        throw new Error('Unsupported treasury action.');
    const seats=Array.from(await api.query.council.members(),assetAddress);
    if(!seats.includes(assetAddress(address)))throw new Error('Connect a Council member.');
    let call,threshold=Math.floor(seats.length/2)+1;
    if(action==='spendLocal'){
        threshold=spendThresholdRange(seats.length).min;
        const value=units(input.value,12);
        if(value>BigInt(COUNCIL_SPEND_CAP_PDEX)*1000000000000n)throw new Error('Above the Council cap. Use a referendum.');
        if((await q.approvals()).length>=Number(api.consts.treasury.maxApprovals))throw new Error('Approval queue full.');
        model.amount=String(value);model.beneficiary=recipient(input.beneficiary);
        call=api.tx.treasury.spendLocal(model.amount,model.beneficiary);
    }else{
        const id=model.id=number(input.id);
        if(action==='removeApproval'){
            if(!await approved(q,id))throw new Error('No queued approval for that local ID.');
            const proposal=unwrap(await q.proposals(id));
            if(!proposal)throw new Error('Local proposal unavailable.');
            model.amount=String(proposal.value);model.beneficiary=assetAddress(proposal.beneficiary);
            call=api.tx.treasury.removeApproval(id);
        }else{
            const spend=unwrap(await q.spends(id));
            if(!spend)throw new Error('Spend unavailable.');
            const row=spendFromChain(id,spend);
            const phase=classifySpend(row,Number(await api.query.system.number())).phase;
            if(phase==='expired')throw new Error('Spend expired. Check status in Spends.');
            if(!['scheduled','payable','expiring'].includes(phase))throw new Error('Payment attempted or unavailable. Check status in Spends.');
            Object.assign(model,row,{beneficiary:assetAddress(row.beneficiary)});
            call=api.tx.treasury.voidSpend(id);
        }
    }
    const motion=await collectiveProposal(api,address,{body:'council',action:'propose',threshold,hex:call.method.toHex()});
    if(motion.model.members.length!==seats.length)throw new Error('Council changed. Review again.');
    model.collective=motion.model;model.hexOuter=motion.tx.method.toHex();model.fee=motion.model.fee;
    return {tx:motion.tx,model};
}
export function treasuryReceipt(m,named){
    if(m.action==='spendLocal'){
        const rows=named('treasury','SpendApproved');
        if(rows.length!==1)return null;
        const [id,value,who]=rows[0].data;
        if(String(value)!==m.amount||assetAddress(who)!==m.beneficiary)return null;
        return {localId:number(id)};
    }
    if(m.action==='voidSpend'){
        const rows=named('treasury','AssetSpendVoided');
        if(rows.length!==1||Number(rows[0].data[0])!==m.id)return null;
    }
    return {};
}
export async function verifyMaintenance(api,m,outcome){
    const fail=()=>{throw new Error('Could not verify treasury state. Refresh.');};
    if(!outcome.executed||!outcome.finalized||!outcome.finalizedHash)fail();
    const q=(await api.at(outcome.finalizedHash)).query.treasury;
    if(m.action==='spendLocal'){
        const id=outcome.localId;
        if(!Number.isInteger(id)||!await approved(q,id))fail();
        const item=unwrap(await q.proposals(id));
        if(!item||String(item.value)!==m.amount||assetAddress(item.beneficiary)!==m.beneficiary)fail();
    }else if(m.action==='removeApproval'){
        if(await approved(q,m.id))fail();
    }else if((await q.spends(m.id)).isSome)fail();
    return true;
}
