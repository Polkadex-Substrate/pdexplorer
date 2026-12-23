import {assetAddress} from './asset-directory.js';
import {checkRecipient} from './recipient-network.js';
import {feeShortfall} from './fee-preflight.js';

const transfers=['transfer','transferKeepAlive','transferAll','transferApproved'];
const approvals=['approveTransfer','cancelApproval'];
function number(value) {
    if (!/^\d{1,39}$/.test(String(value)) || BigInt(String(value)) >= 2n**128n) throw new Error('Invalid asset quantity.');
    return BigInt(String(value));
}
export function units(text,decimals) {
    if (!/^\d{1,39}(?:\.\d{1,255})?$/.test(text)) throw new Error('Enter a positive amount.');
    const [whole,fraction='']=text.split('.');
    if (fraction.length>(decimals??0)) throw new Error('Too many decimal places.');
    const amount=number((whole+fraction.padEnd(decimals??0,'0')).replace(/^0+(?=\d)/,''));
    if (!amount) throw new Error('Enter a positive amount.');
    return amount;
}
export function recipient(address) {
    const result=checkRecipient(address);
    if (!result.ok) throw new Error('Enter a Polkadex address.');
    return result.address;
}
function ledger(api,pallet) {
    if (!['assets','poolAssets'].includes(pallet) || !api.query[pallet]?.approvals) throw new Error('Asset instance unavailable.');
    return api.query[pallet];
}
const unwrap=result=>result?.isSome ? result.unwrap() : null;

async function read(api,{pallet,id,owner,recipient:dest,delegate}) {
    const q=ledger(api,pallet);
    const [from,to,approval]=await Promise.all([q.account(id,owner),dest && q.account(id,dest),
        delegate && q.approvals(id,owner,delegate)]);
    return {from:unwrap(from),to:unwrap(to),approval:unwrap(approval)};
}
function balances({from,to,approval}) {
    return {ownerBalance:String(number(from?.balance??0)), recipientBalance:String(number(to?.balance??0)),
        allowance:String(number(approval?.amount??0)), held:String(number(approval?.deposit??0))};
}
export async function assetState(api,model) {
    return balances(await read(api,model));
}

export async function assetAction(api,address,input) {
    const {pallet,action,decimals}=input, id=String(number(input.id));
    const q=ledger(api,pallet), constants=api.consts[pallet];
    const transfer=transfers.includes(action), approval=approvals.includes(action);
    if (!(transfer || approval || ['touch','touchOther','refund','refundOther'].includes(action))
        || !api.tx[pallet]?.[action]) throw new Error('Unsupported asset action.');
    const actor=assetAddress(address);
    const owner=action==='transferApproved'?recipient(input.owner):actor;
    const dest=transfer || action.endsWith('Other') ? recipient(input.recipient) : null;
    const delegate=approval ? recipient(input.delegate) : action==='transferApproved' ? actor : null;
    if (dest===owner || owner===delegate) throw new Error('Choose a different account.');
    const model={actor,pallet,id,action,decimals,owner,recipient:dest,delegate};
    const [details,size,state]=await Promise.all([q.asset(id),q.metadata.size(id),read(api,model)]);
    const asset=unwrap(details);
    if (String(asset?.status)!=='Live') throw new Error('Asset unavailable or frozen.');
    const liveDecimals=Number(size)>0 ? Number((await q.metadata(id)).decimals) : null;
    if (decimals!==liveDecimals || (decimals!==null && (!Number.isInteger(decimals)||decimals<0||decimals>255))) {
        throw new Error('Asset precision changed. Reload the asset.');
    }
    Object.assign(model,balances(state));
    const {from,to}=state, min=number(asset.minBalance), balance=number(model.ownerBalance), allowed=number(model.allowance);
    const keep=action==='transferKeepAlive' || (action==='transferAll' && input.keepAlive!==false);
    let amount=0n, next=allowed, reserve=0n, release=0n, args=[];
    if (transfer) {
        if (String(from?.status)!=='Liquid' || (to && String(to.status)!=='Liquid')) throw new Error('Check asset balances and account freezes.');
        amount=action==='transferAll' ? balance-(keep?min:0n) : units(input.amount,decimals);
        if (amount<=0n || amount>balance) throw new Error('Insufficient transferable balance.');
        const rest=balance-amount;
        if (rest<min && (keep || rest!==0n)) throw new Error('Leave the minimum or send the entire balance.');
        if (number(model.recipientBalance)+amount<min) throw new Error('Recipient needs the minimum balance.');
        number(number(model.recipientBalance)+amount);
        const sufficient=asset.isSufficient?.isTrue ?? asset.isSufficient;
        if (!to && !sufficient && !number((await api.query.system.account(dest)).providers)) {
            throw new Error('Open the recipient asset account first.');
        }
        args=[dest,action==='transferAll'?keep:String(amount)];
        if (action==='transferApproved') {
            if (!state.approval || amount>allowed) throw new Error('Insufficient remaining allowance.');
            next=allowed-amount;
            if (!next) release=number(model.held);
            args.unshift(owner);
        }
    } else if (approval) {
        args=[delegate];
        if (action==='approveTransfer') {
            amount=units(input.amount,decimals);
            next=number(allowed+amount);
            const required=number(constants.approvalDeposit);
            reserve=required>number(model.held)?required-number(model.held):0n;
            args.push(String(amount));
        } else {
            if (!state.approval) throw new Error('No approval for this delegate.');
            next=0n;
            release=number(model.held);
        }
    } else {
        const account=dest?to:from;
        if (dest) args=[dest];
        if (action.startsWith('touch')) {
            if (account) throw new Error('Asset account already exists.');
            reserve=number(constants.assetAccountDeposit);
        } else {
            if (!account || number(account.balance) || String(account.status)!=='Liquid') throw new Error('Refund requires an empty, liquid account.');
            const reason=account.reason;
            if (reason.isDepositHeld && !dest) release=number(reason.asDepositHeld);
            else if (reason.isDepositFrom) {
                const [payer,deposit]=reason.asDepositFrom;
                model.depositor=assetAddress(payer);
                if (dest && model.depositor!==actor && assetAddress(asset.admin)!==actor) throw new Error('Only the depositor or admin can refund this account.');
                release=number(deposit);
            } else throw new Error('No refundable account deposit.');
            if (!dest) args=[false]; // Never authorize burning a balance.
        }
    }
    Object.assign(model,{minimum:String(min),keep,amount:String(amount),nextAllowance:String(next),reserve:String(reserve),release:String(release)});
    return {tx:api.tx[pallet][action](id,...args),model};
}

export async function checkAssetDeposit(api,model,signer,fee) {
    if (!number(model.reserve)) return;
    const {data}=await api.query.system.account(model.actor);
    if (feeShortfall({fee:signer===model.actor?fee:0,deposit:model.reserve,free:number(data.free),
        frozen:number(data.frozen),reserved:number(data.reserved),ed:api.consts.balances.existentialDeposit})) {
        throw new Error('Insufficient PDEX for the asset deposit and fee.');
    }
}
