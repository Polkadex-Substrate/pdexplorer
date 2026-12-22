import { sortAddresses, decodeAddress, encodeAddress } from '@polkadot/util-crypto';
import { getOnChainIdentity } from './identity.js';
import { networkFromGenesis } from './fixture-name.js';
import { feeShortfall } from './fee-preflight.js';
import { checkRecipient } from './recipient-network.js';

const account = value => encodeAddress(decodeAddress(String(value)),88);
function amount(value) {
    if (!/^\d{1,39}$/.test(String(value))) throw new Error('Cannot confirm the balance or deposit.');
    return BigInt(String(value));
}
function number(value,min,max,label) {
    if (!/^\d{1,10}$/.test(String(value)) || Number(value)<min || Number(value)>max)
        throw new Error('Enter '+label+' from '+min+' to '+max+'.');
    return Number(value);
}
export async function readRecovery(api,owner) {
    if (networkFromGenesis(api?.genesisHash)!=='mainnet' || !api?.query?.recovery?.recoverable ||
        !api.consts?.recovery || api.isConnected===false) throw new Error('Mainnet recovery is unavailable.');
    const {maxFriends,configDepositBase,friendDepositFactor}=api.consts.recovery;
    const max=number(maxFriends,1,65535,'guardian limit');
    const [option,rows]=await Promise.all([
        api.query.recovery.recoverable(owner),api.query.recovery.activeRecoveries.entries(owner)
    ]);
    const active=rows.map(([key])=>account(key.args[1])).sort();
    let config=null;
    if(!option.isNone){
        const data=option.unwrap();
        config={friends:Array.from(data.friends,account),threshold:number(data.threshold,1,max,'threshold'),
            delayPeriod:number(data.delayPeriod,0,4294967295,'delay'),deposit:String(amount(data.deposit))};
    }
    return {config,max,active,base:String(amount(configDepositBase)),factor:String(amount(friendDepositFactor))};
}
export async function prepareRecovery(api,owner,input) {
    owner=account(owner);
    const {config:before,max,active,base,factor}=await readRecovery(api,owner);
    const {action}=input;
    const reserve=n=>String(BigInt(base)+BigInt(n)*BigInt(factor));
    let tx,after;
    if(action==='create'){
        if(before)throw new Error('Recovery is already configured.');
        if(!Array.isArray(input.friends)||!input.friends.length||input.friends.length>max)throw new Error('Choose 1 to '+max+' guardians.');
        const keys=input.friends.map(address=>{
            const value=checkRecipient(address);
            if(!value.ok || value.address===owner)throw new Error('Choose another Polkadex account as guardian.');
            return value.address;
        });
        if(new Set(keys).size!==keys.length)throw new Error('Choose different guardians.');
        const friends=sortAddresses(keys,88);
        const threshold=number(input.threshold,1,friends.length,'approvals');
        const delayPeriod=number(input.delay,0,4294967295,'delay in blocks');
        after={friends,threshold,delayPeriod,deposit:reserve(friends.length)};
        tx=api.tx.recovery.createRecovery(friends,threshold,delayPeriod);
    } else if(!before) throw new Error('No recovery configuration. Refresh this account.');
    else if(action==='remove'){
        if(active.length)throw new Error('Close all active recovery attempts before removing guardians.');
        after=null;
        tx=api.tx.recovery.removeRecovery();
    } else if(action==='adjust'){
        if(!api.tx.recovery.pokeDeposit)throw new Error('Deposit adjustment is unavailable.');
        after={...before,deposit:reserve(before.friends.length)};
        tx=api.tx.recovery.pokeDeposit(null);
    } else throw new Error('Choose a recovery action.');
    const [{partialFee},{data},names]=await Promise.all([tx.paymentInfo(owner),api.query.system.account(owner),
        Promise.all((after||before).friends.map(a=>getOnChainIdentity(api,a)))]);
    const fee=amount(partialFee),increase=BigInt(after?.deposit||0)-BigInt(before?.deposit||0);
    if(feeShortfall({fee,deposit:increase>0n?increase:0n,free:amount(data.free),reserved:amount(data.reserved),
        frozen:amount(data.frozen),ed:amount(api.consts.balances.existentialDeposit)}))throw new Error('Insufficient free balance for the fee and deposit.');
    return {tx,model:{owner,action,before,after,active,names,fee:String(fee),hex:tx.method.toHex()}};
}
export async function verifyRecovery(api,owner,model) {
    if(account(owner)!==model.owner)return false;
    const {config}=await readRecovery(api,owner);
    return JSON.stringify(config)===JSON.stringify(model.after);
}
