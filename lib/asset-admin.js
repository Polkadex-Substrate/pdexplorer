import {u8aToHex,stringToU8a} from '@polkadot/util';
import {assetAddress} from './asset-directory.js';
import {recipient,units} from './asset-actions.js';
import {feeShortfall} from './fee-preflight.js';

const roles=['owner','issuer','admin','freezer'];
const optional=v=>v?.isSome?v.unwrap():null;
const bool=v=>v?.isTrue??Boolean(v);
const bytes=v=>v.toHex?v.toHex():u8aToHex(stringToU8a(v));
function quantity(v,label){
    if(!/^(0|[1-9]\d{0,38})$/.test(String(v))||BigInt(v)>=2n**128n)throw new Error('Invalid '+label+'.');
    return String(v);
}
function field(v,limit){
    if(!v?.trim()||/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(v))throw new Error('Check the asset name and symbol.');
    const value=stringToU8a(v);
    if(value.length>limit)throw new Error('Name and symbol each allow '+limit+' bytes.');
    return value;
}
async function metadata(q,id){
    if(!Number(await q.metadata.size(id)))return null;
    const m=await q.metadata(id);
    return {name:bytes(m.name),symbol:bytes(m.symbol),decimals:Number(m.decimals),deposit:String(m.deposit),frozen:bool(m.isFrozen)};
}
const team=a=>Object.fromEntries(roles.map(k=>[k,assetAddress(a[k])]));
export async function prepareAdmin(api,address,input){
    const signer=assetAddress(address),{action,pallet}=input,id=quantity(input.id,'asset ID');
    if(!['assets','poolAssets'].includes(pallet)||!['create','transferOwnership','setTeam','setMetadata','clearMetadata','mint','burn'].includes(action)
        ||!api.tx[pallet]?.[action])throw new Error('Unsupported or privileged action.');
    const q=api.query[pallet],constants=api.consts[pallet];
    const asset=optional(await q.asset(id));
    const model={id,pallet,action,signer,reserve:'0',release:'0'};
    let args;
    if(action==='create'){
        if(pallet!=='assets')throw new Error('Pool asset creation requires the conversion account.');
        if(id==='0')throw new Error('Asset ID 0 is reserved.');
        if(asset)throw new Error('Asset ID already exists.');
        const next=optional(await q.nextAssetId());
        if(next!=null&&String(next)!==id)throw new Error('Use asset ID '+next+'.');
        const admin=recipient(input.admin),minimum=quantity(input.minimum,'minimum');
        if(minimum==='0')throw new Error('Minimum must be positive.');
        model.minimum=minimum;model.reserve=String(constants.assetDeposit);
        model.team={owner:signer,issuer:admin,admin,freezer:admin};
        args=[admin,minimum];
    }else{
        if(String(asset?.status)!=='Live')throw new Error('Asset unavailable or frozen.');
        model.before=team(asset);
        const role=action==='mint'?'issuer':action==='burn'?'admin':'owner';
        if(signer!==model.before[role])throw new Error('Only the current '+role+' can do this.');
        if(action==='setTeam'){
            const {issuer,admin,freezer}=input;
            args=[issuer,admin,freezer].map(v=>recipient(v));
            model.team={owner:signer,issuer:args[0],admin:args[1],freezer:args[2]};
        }else{
            const old=model.metadata=await metadata(q,id);
            const held=BigInt(old?.deposit??0);
            if(action==='transferOwnership'){
                const owner=recipient(input.owner);
                if(owner===signer)throw new Error('Choose a different owner.');
                model.moved=String(BigInt(String(asset.deposit))+held);
                if(BigInt(model.moved)&&!Number((await api.query.system.account(owner)).providers))throw new Error('New owner needs an active account.');
                model.team={...model.before,owner};args=[owner];
            }else if(action==='clearMetadata'){
                if(!old)throw new Error('No metadata to clear.');
                model.release=String(held);model.updated=null;args=[];
            }else if(action==='setMetadata'){
                if(old?.frozen)throw new Error('Metadata frozen.');
                const limit=Number(constants.stringLimit);
                const name=field(input.name,limit),symbol=field(input.symbol,limit);
                const decimals=Number(quantity(input.decimals,'decimals'));
                if(decimals>255)throw new Error('Enter 0 to 255 decimals.');
                const deposit=BigInt(String(constants.metadataDepositBase))+
                    BigInt(String(constants.metadataDepositPerByte))*BigInt(name.length+symbol.length);
                if(deposit>held)model.reserve=String(deposit-held);
                else model.release=String(held-deposit);
                model.updated={name:u8aToHex(name),symbol:u8aToHex(symbol),decimals,deposit:String(deposit),frozen:false};
                model.name=input.name;model.symbol=input.symbol;
                args=[model.updated.name,model.updated.symbol,decimals];
            }else{
                const decimals=old?.decimals??null;
                if(input.decimals!==decimals)throw new Error('Asset precision changed. Reload.');
                const amount=units(input.amount,decimals),target=recipient(input.target);
                const account=optional(await q.account(id,target)),burn=action==='burn';
                const minimum=BigInt(String(asset.minBalance)),balance=BigInt(String(account?.balance??0));
                const supply=BigInt(String(asset.supply)),delta=burn?-amount:amount;
                if(account&&String(account.status)!=='Liquid')throw new Error('Check the account freeze.');
                if(balance+delta<0n)throw new Error('Insufficient balance.');
                if(balance+delta<minimum&&(!burn||balance+delta!==0n))throw new Error('Keep the minimum or burn the entire balance.');
                if(!account&&!bool(asset.isSufficient)&&!Number((await api.query.system.account(target)).providers))throw new Error('Open the recipient asset account first.');
                Object.assign(model,{target,decimals,amount:String(amount),balance:String(balance),supply:String(supply),
                    balanceAfter:quantity(balance+delta,'balance'),supplyAfter:quantity(supply+delta,'supply')});
                args=[target,String(amount)];
            }
        }
    }
    const tx=api.tx[pallet][action](id,...args);
    const [{partialFee},{data}]=await Promise.all([tx.paymentInfo(signer),api.query.system.account(signer)]);
    model.fee=String(partialFee);model.hexOuter=tx.method.toHex();
    if(feeShortfall({fee:model.fee,deposit:model.reserve,free:data.free,reserved:data.reserved,frozen:data.frozen,
        ed:api.consts.balances.existentialDeposit}))throw new Error('Insufficient balance for deposit and fee.');
    return {model,tx};
}

export async function verifyAdmin(api,m,outcome){
    const fail=()=>{throw new Error('Could not verify the finalized asset. Refresh.');};
    if(!outcome.executed||!outcome.finalized||!outcome.finalizedHash)fail();
    const q=(await api.at(outcome.finalizedHash)).query[m.pallet];
    const asset=optional(await q.asset(m.id));
    if(!asset)fail();
    if(m.team&&roles.some(k=>team(asset)[k]!==m.team[k]))fail();
    if(m.action==='create'&&(String(asset.minBalance)!==m.minimum||String(asset.deposit)!==m.reserve))fail();
    if('updated' in m&&JSON.stringify(await metadata(q,m.id))!==JSON.stringify(m.updated))fail();
    const supply=String(asset.supply);
    if(!m.target)return {supply};
    const balance=String(optional(await q.account(m.id,m.target))?.balance??0);
    if(supply!==m.supplyAfter||balance!==m.balanceAfter)fail();
    return {supply,balance};
}
