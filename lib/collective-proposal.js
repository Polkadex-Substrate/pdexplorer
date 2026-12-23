import {blake2AsHex,decodeAddress,encodeAddress} from '@polkadot/util-crypto';
import {hexToU8a} from '@polkadot/util';
import {feeShortfall} from './fee-preflight.js';

const account=raw=>encodeAddress(decodeAddress(String(raw).trim()),88);
const uint=v=>BigInt(String(v)).toString();
const unwrap=v=>v.isSome?v.unwrap():null;

async function membershipCall(api,input,model) {
    if (model.body!=='council' || model.action!=='propose') throw new Error('Use a Council proposal.');
    const members=Array.from(await api.query.technicalMembership.members(),account);
    model.technicalMembers=members;
    model.prime=String(unwrap(await api.query.technicalMembership.prime()) ?? '');
    const member=raw=>{
        const who=account(raw);
        if (!members.includes(who)) throw new Error('Choose a current member.');
        return who;
    };
    const fresh=raw=>{
        const who=account(raw);
        if (members.includes(who)) throw new Error('Choose a non-member.');
        return who;
    };
    switch (input.membership) {
    case 'addMember':
        if (members.length>=100) throw new Error('Committee full.');
        return api.tx.technicalMembership.addMember(fresh(input.who));
    case 'removeMember':return api.tx.technicalMembership.removeMember(member(input.who));
    case 'swapMember':return api.tx.technicalMembership.swapMember(member(input.who),fresh(input.other));
    case 'setPrime':return api.tx.technicalMembership.setPrime(member(input.who));
    case 'clearPrime':return api.tx.technicalMembership.clearPrime();
    case 'resetMembers':{
        const list=input.who.trim().split(/[\s,]+/).map(account);
        if (list.length>100 || new Set(list).size!==list.length) throw new Error('Use up to 100 distinct members.');
        return api.tx.technicalMembership.resetMembers(list);
    }
    default:throw new Error('Choose a membership action.');
    }
}

export async function collectiveProposal(api,address,input) {
    const {body,action}=input;
    if (!['technicalCommittee','council'].includes(body)) throw new Error('Choose a collective body.');
    if (Number(api.runtimeVersion.specVersion)!==394) throw new Error('Check membership rules and deposits for this runtime.');
    const signer=account(address),q=api.query[body];
    const council=body==='council';
    const model={body,action,signer,hold:'0'};
    const ed=uint(api.consts.balances.existentialDeposit);
    let tx;
    if (action==='release') {
        const hash=String(input.hash).trim().toLowerCase();
        if (!/^0x[0-9a-f]{64}$/.test(hash)) throw new Error('Enter a proposal hash.');
        const [proposal,cost]=await Promise.all([q.proposalOf(hash),q.costOf(hash)]);
        if (proposal.isSome) throw new Error('Proposal still active.');
        const held=unwrap(cost);
        if (!council || !held || BigInt(String(held[1]))<=0n) throw new Error('No proposal hold to release.');
        Object.assign(model,{hash,owner:account(held[0]),refund:uint(held[1])});
        tx=api.tx.council.releaseProposalCost(hash);
    } else if (action==='changeKey') {
        const members=Array.from(await api.query.technicalMembership.members(),account);
        const who=account(input.who);
        if (council || !members.includes(signer) || members.includes(who)) throw new Error('Use a technical member and a new non-member account.');
        Object.assign(model,{members,who});
        tx=api.tx.technicalMembership.changeKey(who);
    } else {
        if (!['execute','propose'].includes(action)) throw new Error('Choose a motion action.');
        const members=Array.from(await q.members(),account);
        if (!members.includes(signer)) throw new Error('Connect a current member of this body.');
        const threshold=action==='execute'?null:Number(input.threshold);
        if (action==='propose' && (!/^[1-9]\d*$/.test(input.threshold) || threshold>members.length))
            throw new Error('Choose a threshold between 1 and '+members.length+'.');
        const hex=input.membership ? (await membershipCall(api,input,model)).method.toHex() : String(input.hex).trim().toLowerCase();
        if (hex.length>131074 || !/^0x(?:[a-f0-9]{2})+$/.test(hex)) throw new Error('Enter a complete call up to 64 KiB.');
        const call=api.registry.createType('Call',hex);
        if (call.toHex()!==hex) throw new Error('Check the complete call bytes.');
        const length=call.encodedLength,hash=blake2AsHex(hexToU8a(hex));
        if (call.section==='technicalMembership') {
            if (call.method==='changeKey') throw new Error('Change your own key as a technical member.');
            if (!council || !threshold || threshold*2<=members.length) throw new Error('Requires a strict Council majority.');
        }
        const info=await api.tx(call).paymentInfo(signer);
        const weight={refTime:uint(info.weight.refTime),proofSize:uint(info.weight.proofSize)};
        Object.assign(model,{members,threshold,hash,weight,length,hex});
        if (action==='propose') {
            const max=api.consts[body].maxProposalWeight;
            if (Object.keys(weight).some(k=>BigInt(weight[k])>BigInt(String(max[k])))) throw new Error('Call exceeds the proposal weight limit.');
            const active=Array.from(await q.proposals(),String);
            if (active.includes(hash)) throw new Error('This proposal is already active.');
            if (threshold>1 && active.length>=100) throw new Error('Motion queue full.');
            // Runtime 394 Council: Delayed<2, Linear<2, 2 * ED>> on the prior queue size.
            if (council && threshold>1 && active.length>=2) model.hold=String(2n*BigInt(ed)+2n*BigInt(active.length-2));
            tx=council ? api.tx.council.propose(threshold,call,length) : api.tx.technicalCommittee.propose(threshold,call,length);
        } else tx=council ? api.tx.council.execute(call,length) : api.tx.technicalCommittee.execute(call,length);
    }
    const [{partialFee},{data}]=await Promise.all([tx.paymentInfo(signer),api.query.system.account(signer)]);
    model.fee=uint(partialFee);
    if (feeShortfall({fee:model.fee,deposit:model.hold,ed,free:data.free,frozen:data.frozen,reserved:data.reserved}))
        throw new Error('Insufficient balance for the fee and hold.');
    model.hexOuter=tx.method.toHex();
    return {tx,model};
}
