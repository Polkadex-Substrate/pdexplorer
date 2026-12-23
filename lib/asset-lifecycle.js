import {assetAddress} from './asset-directory.js';
import {recipient} from './asset-actions.js';
import {feeShortfall} from './fee-preflight.js';

const roles={freeze:'freezer',block:'freezer',thaw:'admin',freezeAsset:'freezer',thawAsset:'admin',
    setMinBalance:'owner',startDestroy:'owner',destroyAccounts:'signed',destroyApprovals:'signed',finishDestroy:'signed'};
const unwrap=v=>v.isSome?v.unwrap():null;
const counts=a=>({accounts:Number(a.accounts),approvals:Number(a.approvals)});
function raw(value,label){
    if(!/^(0|[1-9]\d{0,38})$/.test(String(value))||BigInt(value)>=2n**128n)throw new Error('Invalid '+label+'.');
    return String(value);
}

export async function prepareLifecycle(api,address,input){
    const {action,pallet}=input,id=raw(input.id,'asset ID'),signer=assetAddress(address);
    if(!Object.hasOwn(roles,action)||!['assets','poolAssets'].includes(pallet)||!api.tx[pallet]?.[action])
        throw new Error('Unsupported or privileged asset action.');
    const role=roles[action],q=api.query[pallet],asset=unwrap(await q.asset(id));
    if(!asset)throw new Error('Asset unavailable.');
    const status=String(asset.status);
    if(role==='signed'&&status!=='Destroying')throw new Error('Start destruction first.');
    if(role!=='signed'){
        if(!['Live','Frozen'].includes(status))throw new Error('Asset destruction already started.');
        if(assetAddress(asset[role])!==signer)throw new Error('Only the current '+role+' can do this.');
    }
    const m={action,id,pallet,role,signer,status,owner:assetAddress(asset.owner)};
    const args=[];
    if(['freeze','thaw','block'].includes(action)){
        m.target=recipient(input.target);
        const account=unwrap(await q.account(id,m.target));
        if(!account)throw new Error('Asset account unavailable.');
        m.account=String(account.status);
        m.accountAfter={freeze:'Frozen',block:'Blocked',thaw:'Liquid'}[action];
        if(m.account===m.accountAfter)throw new Error('Account already '+m.account.toLowerCase()+'.');
        args.push(m.target);
    }else if(action==='freezeAsset'||action==='thawAsset'){
        m.statusAfter=action==='freezeAsset'?'Frozen':'Live';
        if(m.statusAfter===status)throw new Error('Asset already '+status.toLowerCase()+'.');
    }else if(action==='setMinBalance'){
        if(asset.isSufficient?.isTrue??asset.isSufficient)throw new Error('Sufficient assets have a fixed minimum.');
        m.minimum=String(asset.minBalance);
        m.minimumAfter=raw(input.minimum,'minimum');
        if(m.minimumAfter===m.minimum)throw new Error('Minimum unchanged.');
        if(Number(asset.accounts)&&BigInt(m.minimumAfter)>BigInt(m.minimum))throw new Error('With existing accounts, only a lower minimum is allowed.');
        args.push(m.minimumAfter);
    }else{
        Object.assign(m,counts(asset));
        if(action==='startDestroy'){
            m.statusAfter='Destroying';m.supply=String(asset.supply);
        }else if(action==='finishDestroy'){
            if(m.accounts||m.approvals)throw new Error('Remove remaining accounts and approvals first.');
            m.release=String(BigInt(String(asset.deposit))+BigInt(String((await q.metadata(id)).deposit)));
        }else{
            m.counter=action==='destroyAccounts'?'accounts':'approvals';
            if(!m[m.counter])throw new Error('No '+m.counter+' left.');
            m.limit=Number(api.consts[pallet].removeItemsLimit);
            if(!Number.isSafeInteger(m.limit)||m.limit<=0)throw new Error('Removal limit unavailable.');
        }
    }
    const tx=api.tx[pallet][action](id,...args);
    const [{partialFee},{data}]=await Promise.all([tx.paymentInfo(signer),api.query.system.account(signer)]);
    m.fee=String(partialFee);m.hexOuter=tx.method.toHex();
    if(feeShortfall({fee:m.fee,free:data.free,reserved:data.reserved,frozen:data.frozen,
        ed:api.consts.balances.existentialDeposit}))throw new Error('Insufficient balance for the fee.');
    return {model:m,tx};
}
export async function verifyLifecycle(api,m,outcome){
    const fail=()=>{throw new Error('Could not verify the finalized asset. Refresh.');};
    if(!outcome.executed||!outcome.finalized||!outcome.finalizedHash)fail();
    const q=(await api.at(outcome.finalizedHash)).query[m.pallet],asset=unwrap(await q.asset(m.id));
    if(m.action==='finishDestroy'){
        if(asset)fail();
        return {destroyed:true};
    }
    if(!asset||String(asset.status)!==(m.statusAfter??m.status))fail();
    const state={...counts(asset),status:String(asset.status),minimum:String(asset.minBalance)};
    if(m.minimumAfter!=null&&state.minimum!==m.minimumAfter)fail();
    if(m.counter&&!(state[m.counter]<m[m.counter]))fail();
    if(m.target){
        state.account=String(unwrap(await q.account(m.id,m.target))?.status);
        if(state.account!==m.accountAfter)fail();
    }
    return state;
}
