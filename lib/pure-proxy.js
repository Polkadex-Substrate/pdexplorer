import {blake2AsU8a,decodeAddress,encodeAddress} from '@polkadot/util-crypto';
import {stringToU8a,u8aConcat} from '@polkadot/util';
import {networkFromGenesis} from './fixture-name.js';
import {formatPlanck} from './tx-status.js';
import {feeShortfall} from './fee-preflight.js';
import {proxyTypesOf,proxyTypesProblem} from './validator-delegate.js';

const account=who=>encodeAddress(decodeAddress(String(who)),88);
function number(raw,max=4294967295){
    if(!/^(0|[1-9]\d{0,9})$/.test(raw)||Number(raw)>max)throw new Error('Check the block and index values.');
    return Number(raw);
}
function units(value){
    if(!/^\d+$/.test(String(value)))throw new Error('Could not verify balance.');
    return BigInt(String(value));
}
function chain(api){
    if(networkFromGenesis(api.genesisHash)!=='mainnet'||Number(api.runtimeVersion.specVersion)!==394)
        throw new Error('Verify pure proxy support on this runtime.');
    const problem=proxyTypesProblem(proxyTypesOf(api));
    if(problem)throw new Error(problem);
    return String(api.genesisHash);
}
export function pureDefinition(api,raw){
    const genesisHash=chain(api);
    if(raw?.version!==1||raw.genesisHash!==genesisHash||!proxyTypesOf(api).includes(raw.type))
        throw new Error('Use a mainnet pure proxy definition.');
    const spawner=account(raw.spawner),height=number(raw.height),extIndex=number(raw.extIndex),type=raw.type,index=number(raw.index,65535);
    const encode=(kind,v)=>api.registry.createType(kind,v).toU8a();
    // pallet_proxy::pure_account uses a fixed-length tag, not a SCALE vector.
    const entropy=u8aConcat(stringToU8a('modlpy/proxy____'),decodeAddress(spawner),encode('u32',height),encode('u32',extIndex),
        encode(api.tx.proxy.createPure.meta.args[0].type.toString(),type),encode('u16',index));
    const pure=encodeAddress(blake2AsU8a(entropy),88);
    if(pure!==account(raw.pure))throw new Error('The creation details do not match this pure proxy.');
    return {version:1,genesisHash,pure,spawner,height,extIndex,type,index};
}

async function verifyEmpty(api,pure){
    const {data}=await api.query.system.account(pure);
    const total=units(data.free)+units(data.reserved);
    if(total>0n || units(data.frozen)>0n)
        throw new Error('Move or release '+formatPlanck(String(total||units(data.frozen)),12,12)+' PDEX first.');
    const counts=[];
    for(const kind of ['assets','poolAssets']){
        const q=api.query[kind];
        let startKey,count=0;
        for(;;){
            const keys=await q.asset.keysPaged({args:[],pageSize:32,...(startKey?{startKey}:{})});
            const accounts=await Promise.all(keys.map(k=>q.account(k.args[0],pure)));
            accounts.forEach((record,i)=>{
                if(record?.isSome===false)return;
                if(!record?.isSome)throw new Error('Could not verify asset balances.');
                throw new Error('Clear '+(kind==='assets'?'asset':'LP asset')+' #'+keys[i].args[0]+' ('+units(record.unwrap().balance)+' raw units) first.');
            });
            count+=keys.length;
            if(keys.length<32)break;
            const cursor=keys.at(-1).toHex();
            if(cursor===startKey||count>=4096)throw new Error('Could not verify every asset. Retirement blocked.');
            startKey=cursor;
        }
        counts.push(count);
    }
    return counts;
}
export async function preparePure(api,address,input){
    const signer=account(address),genesisHash=chain(api),action=input.action;
    const model={action,signer,genesisHash};
    let tx;
    if(action==='create'){
        model.index=number(input.index,65535);
        model.deposit=String(units(api.consts.proxy.proxyDepositBase)+units(api.consts.proxy.proxyDepositFactor));
        tx=api.tx.proxy.createPure('Any',0,model.index);
    }else if(action==='retire'){
        const d=pureDefinition(api,input.definition);
        const [defs,held]=await api.query.proxy.proxies(d.pure);
        const delegates=Array.from(defs,v=>[account(v.delegate),String(v.proxyType),number(v.delay)]);
        if(!delegates.some(([who,type,delay])=>who===signer&&type==='Any'&&delay===0))
            throw new Error('Use an immediate Any delegate for retirement.');
        const counts=await verifyEmpty(api,d.pure);
        Object.assign(model,{definition:d,delegates,counts,deposit:String(units(held))});
        const kill=api.tx.proxy.killPure(d.spawner,d.type,d.index,d.height,d.extIndex);
        tx=api.tx.proxy.proxy(d.pure,'Any',kill.method);
    }else throw new Error('Choose a pure proxy action.');
    const [{partialFee},{data}]=await Promise.all([tx.paymentInfo(signer),api.query.system.account(signer)]);
    model.fee=String(units(partialFee));model.hexOuter=tx.method.toHex();
    if(feeShortfall({fee:model.fee,deposit:action==='create'?model.deposit:0n,ed:api.consts.balances.existentialDeposit,
        free:data.free,frozen:data.frozen,reserved:data.reserved}))throw new Error('Insufficient balance for the fee and deposit.');
    return {tx,model};
}
export function pureReceipt(model,named){
    if(model.action==='create'){
        const events=named('proxy','PureCreated');
        if(events.length!==1)return null;
        const [pure,who,type,index,height,extIndex]=events[0].data;
        if(account(who)!==model.signer||String(type)!=='Any'||number(index)!==model.index)return null;
        return {created:{version:1,pure:account(pure),spawner:model.signer,type:'Any',index:model.index,
            height:number(height),extIndex:number(extIndex),genesisHash:model.genesisHash}};
    }
    const events=named('proxy','PureKilled'),proxy=named('proxy','ProxyExecuted'),d=model.definition;
    if(events.length!==1||proxy.length!==1||proxy[0].data[0]?.isErr!==false)return null;
    const [pure,spawner,type,index]=events[0].data;
    return account(pure)===d.pure&&account(spawner)===d.spawner&&String(type)===d.type&&number(index)===d.index?{retired:true}:null;
}
export async function verifyPure(api,model,outcome){
    const fail=()=>{throw new Error('Could not verify the finalized pure proxy. Check the transaction events.');};
    if(!outcome.finalized||!outcome.executed||!outcome.finalizedHash)fail();
    const created=model.action==='create';
    const d=pureDefinition(api,created?outcome.created:model.definition);
    const at=await api.at(outcome.finalizedHash);
    const [defs,deposit]=await at.query.proxy.proxies(d.pure);
    if(created){
        if(d.spawner!==model.signer||d.index!==model.index||String(deposit)!==model.deposit||
            !Array.from(defs).some(v=>account(v.delegate)===d.spawner&&String(v.proxyType)==='Any'&&number(v.delay)===0))fail();
        return d;
    }
    if(!outcome.retired||defs.length||units(deposit)!==0n)fail();
    return null;
}
