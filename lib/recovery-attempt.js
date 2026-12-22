import {encodeAddress,decodeAddress} from '@polkadot/util-crypto';
import {checkRecipient} from './recipient-network.js';
import {feeShortfall} from './fee-preflight.js';

const account=x=>encodeAddress(decodeAddress(String(x)),88);
const unwrap=x=>x.isSome?x.unwrap():null;
function target(x) {
    const result=checkRecipient(x);
    if (!result.ok) throw new Error('Enter a Polkadex account.');
    return result.address;
}
function amount(value) {
    if (!/^\d{1,39}$/.test(String(value))) throw new Error('Could not verify recovery state.');
    return String(value);
}
export const recoveryLabels={initiate:'Start recovery',vouch:'Vouch for rescuer',claim:'Claim access',close:'Close attempt',cancel:'Give up access'};
export async function readAttempt(api,signer,input) {
    const lost=target(input.lost), rescuer=target(input.rescuer);
    if (lost===rescuer) throw new Error('Use different accounts.');
    signer=account(signer);
    const q=api.query.recovery;
    const [config,active,grant,header]=await Promise.all([q.recoverable(lost),q.activeRecoveries(lost,rescuer),
        q.proxy(rescuer),api.rpc.chain.getHeader()]);
    const settings=unwrap(config),attempt=unwrap(active);
    const guardians=Array.from(settings?.friends||[],account),vouches=Array.from(attempt?.friends||[],account);
    const threshold=settings?Number(amount(settings.threshold)):null;
    const delay=settings?Number(amount(settings.delayPeriod)):null;
    const created=attempt?Number(amount(attempt.created)):null;
    const eligible=settings&&attempt?created+delay:null;
    const deposit=amount(attempt?.deposit??api.consts.recovery.recoveryDeposit);
    const granted=grant.isSome?account(grant.unwrap()):null;
    const actions=[];
    if (settings && !attempt && signer===rescuer && !granted) actions.push('initiate');
    if (settings && attempt && !granted) {
        if (guardians.includes(signer) && !vouches.includes(signer)) actions.push('vouch');
        if (signer===rescuer && vouches.length>=threshold && Number(amount(header.number))>=eligible) actions.push('claim');
    }
    if (signer===lost && attempt) actions.push('close');
    if (signer===rescuer && granted===lost) actions.push('cancel');
    return {signer,lost,rescuer,guardians,vouches,threshold,created,eligible,delay,deposit,granted,actions,beneficiary:lost};
}

export async function prepareAttempt(api,signer,input) {
    const model=await readAttempt(api,signer,input);
    const {lost,rescuer,deposit}=model, {action}=input;
    if (!model.actions.includes(action)) throw new Error('Check the recovery role, approvals and delay.');
    let tx;
    switch (action) {
        case 'initiate': tx=api.tx.recovery.initiateRecovery(lost);break;
        case 'vouch': tx=api.tx.recovery.vouchRecovery(lost,rescuer);break;
        case 'claim': tx=api.tx.recovery.claimRecovery(lost);break;
        case 'close': tx=api.tx.recovery.closeRecovery(rescuer);break;
        case 'cancel': tx=api.tx.recovery.cancelRecovered(lost);break;
    }
    const [info,{data}]=await Promise.all([tx.paymentInfo(signer),api.query.system.account(signer)]);
    const fee=amount(info.partialFee);
    if (feeShortfall({fee,deposit:action==='initiate'?deposit:0,free:amount(data.free),
        frozen:amount(data.frozen),reserved:amount(data.reserved),ed:api.consts.balances.existentialDeposit})) {
        throw new Error('Insufficient free PDEX for the deposit and fee.');
    }
    return {tx,model:{...model,action,fee,hex:tx.method.toHex()}};
}
export async function verifyAttempt(api,{action,lost,rescuer,signer,deposit}) {
    const q=(await api.at(await api.rpc.chain.getFinalizedHead())).query.recovery;
    if (action==='claim'||action==='cancel') {
        const grant=unwrap(await q.proxy(rescuer));
        return action==='cancel'?!grant:!!grant&&account(grant)===lost;
    }
    const attempt=unwrap(await q.activeRecoveries(lost,rescuer));
    if (action==='close') return !attempt;
    if (action==='initiate') return !!attempt && amount(attempt.deposit)===deposit;
    return action==='vouch' && !!attempt && Array.from(attempt.friends,account).includes(signer);
}
export async function asRecovered(api,signer,lost,call) {
    const address=target(lost);
    const grant=unwrap(await api.query.recovery.proxy(signer));
    if (!grant || account(grant)!==address) throw new Error('Recovered access is unavailable for this account.');
    return {address,tx:api.tx.recovery.asRecovered(address,call)};
}
