import {blake2AsHex} from '@polkadot/util-crypto';
import {hexToU8a} from '@polkadot/util';
import {inspectPreimage} from './preimage-directory.js';
import {feeShortfall} from './fee-preflight.js';
import {sameAccount} from './multisig.js';
import {callToTree} from './call-tree.js';

const unwrap=value=>value.isSome?value.unwrap():null;
const asHash=value=>String(value).toLowerCase();
function indexOf(raw) {
    if (!/^(0|[1-9]\d{0,9})$/.test(raw) || Number(raw)>4294967295) throw new Error('Enter a valid index.');
    return Number(raw);
}
const find=(items,index)=>Array.from(items).find(([i])=>Number(i)===index);
async function stored(api,hash) {
    const record=await inspectPreimage(api,hash);
    if (!record.hex) throw new Error('Note the preimage first.');
    return record.hex;
}

export async function publicProposal(api,address,input) {
    const q=api.query.democracy, {action}=input;
    const model={action,address,deposit:'0'};
    let tx;
    if (action==='propose') {
        const hex=String(input.hex).trim().toLowerCase();
        if (hex.length>131074 || !/^0x(?:[a-f0-9]{2})+$/.test(hex)) throw new Error('Enter complete call bytes up to 64 KiB.');
        const call=api.registry.createType('Call',hex);
        if (call.toHex()!==hex) throw new Error('Check the complete call encoding.');
        const hash=blake2AsHex(hexToU8a(hex)),len=(hex.length-2)/2;
        const [items,ban]=await Promise.all([q.publicProps(),q.blacklist(hash)]);
        if (items.length>=Number(api.consts.democracy.maxProposals)) throw new Error('Public proposal queue full.');
        if (ban.isSome && Number(ban.unwrap()[0])>Number((await api.rpc.chain.getHeader()).number)) throw new Error('This proposal is temporarily blocked.');
        let proposal;
        if (input.representation==='inline') {
            if (len>128) throw new Error('Over 128 bytes. Note a preimage and select Lookup.');
            proposal={Inline:hex};
        } else if (input.representation==='lookup') {
            if (await stored(api,hash)!==hex) throw new Error('Stored call differs from this proposal.');
            proposal={Lookup:{hash_:hash,len}};
        } else throw new Error('Choose Inline or Lookup.');
        const deposit=String(api.consts.democracy.minimumDeposit);
        tx=api.tx.democracy.propose(proposal,deposit);
        const bounded=tx.method.args[0];
        if (proposal.Inline ? bounded.asInline.toHex()!==hex :
            bounded.asLookup.hash_.toHex()!==hash || Number(bounded.asLookup.len)!==len) throw new Error('Cannot verify the bound proposal.');
        Object.assign(model,{hash,hex,deposit,representation:input.representation,bounded:bounded.toHex(),
            call:callToTree(call,{limits:{depth:40,nodes:4096,text:131074,items:128}})});
    } else {
        if (!['set','clear','clearFinished'].includes(action)) throw new Error('This action requires a different governance origin.');
        const index=indexOf(input.index),finished=action==='clearFinished';
        const owner=finished?{Referendum:index}:{Proposal:index};
        if (finished) {
            if (!unwrap(await q.referendumInfoOf(index))?.isFinished) throw new Error('Only finished referenda allow signed removal.');
        } else {
            const row=find(await q.publicProps(),index);
            if (!row || !sameAccount(String(row[2]),address)) throw new Error('Only the proposer can edit this metadata.');
        }
        const prior=unwrap(await q.metadataOf(owner));
        const hash=action==='set'?asHash(input.hash):null;
        if (hash) await stored(api,hash);
        if ((hash && asHash(prior)===hash) || (!hash && !prior)) throw new Error('No change to metadata.');
        tx=api.tx.democracy.setMetadata(owner,hash);
        Object.assign(model,{index,owner,hash,prior:prior?asHash(prior):null});
    }
    const [info,{data}]=await Promise.all([tx.paymentInfo(address),api.query.system.account(address)]);
    const fee=String(info.partialFee);
    if (!/^\d+$/.test(fee)||feeShortfall({fee,deposit:model.deposit,free:data.free,frozen:data.frozen,reserved:data.reserved,
        ed:api.consts.balances.existentialDeposit})) throw new Error('Insufficient free PDEX for the fee and deposit.');
    return {tx,model};
}

export async function finalizedProposal(api,model,outcome) {
    if (!outcome?.executed || !outcome.finalized) throw new Error('Await verified finality.');
    const at=await api.at(outcome.finalizedHash ?? await api.rpc.chain.getFinalizedHead());
    const q=at.query.democracy;
    if (model.action!=='propose') {
        const stored=unwrap(await q.metadataOf(model.owner));
        if ((stored?asHash(stored):null)!==model.hash) throw new Error('Metadata update unverified.');
        return {index:model.index};
    }
    const index=indexOf(outcome.proposalIndex);
    const [items,deposit]=await Promise.all([q.publicProps(),q.depositOf(index)]);
    const row=find(items,index),state=unwrap(deposit);
    if (!row || row[1].toHex()!==model.bounded || !sameAccount(String(row[2]),model.address)
        || !state || String(state[1])!==model.deposit || !state[0].length) throw new Error('Proposal backing unverified.');
    return {index,proposer:String(row[2]),backing:String(BigInt(state[0].length)*BigInt(model.deposit))};
}
