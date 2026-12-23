import {hexToU8a} from '@polkadot/util';

const unwrap=o=>o?.isSome?o.unwrap():null;
function height(value){
    if(!/^(0|[1-9]\d{0,9})$/.test(value)||Number(value)>4294967295)throw new Error('Enter a valid block number.');
    return Number(value);
}
function taskName(maybeId){
    const raw=unwrap(maybeId);
    const name=raw?.toHex?.()??(raw==null?null:String(raw));
    const match=/^0x64656d6f63726163([a-f0-9]{8})(?:0{40})?$/i.exec(name||'');
    return {name,referendum:match?new DataView(hexToU8a('0x'+match[1]).buffer).getUint32(0,true):null};
}
async function deadlines({query:q,consts:c},now){
    const result={},term=Number(c?.elections?.termDuration);
    if(term>0)result.election=now+term-now%term;
    const duration=Number(c?.babe?.epochDuration),ms=Number(c?.babe?.expectedBlockTime);
    if(!q.babe||!(duration>0&&ms>0))return result;
    try{
        const [genesis,index,slot]=await Promise.all([q.babe.genesisSlot(),q.babe.epochIndex(),q.babe.currentSlot()]);
        const remaining=Number(genesis)+(Number(index)+1)*duration-Number(slot);
        if(!(remaining>=0&&remaining<=duration))return result;
        result.sessionMs=remaining*ms;
        const [session,active]=await Promise.all([q.session.currentIndex(),q.staking.activeEra()]);
        const era=unwrap(active);
        if(!era)return result;
        const first=unwrap(await q.staking.erasStartSessionIndex(era.index));
        const sessions=Number(c.staking.sessionsPerEra),left=Number(first)+sessions-Number(session)-1;
        if(first!=null&&left>=0&&left<sessions)result.eraMs=result.sessionMs+left*duration*ms;
    }catch{ /* Optional deadline sources can be unavailable at an older block. */ }
    return result;
}
function describe(registry,block,index,task){
    const {call,origin}=task,period=unwrap(task.maybePeriodic);
    const row={block,index,...taskName(task.maybeId),origin:JSON.stringify(origin.toHuman()),priority:Number(task.priority),
        periodic:period?[Number(period[0]),Number(period[1])]:null};
    if(call.isInline){
        row.hex=call.asInline.toHex();
        try{
            const decoded=registry.createType('Call',row.hex);
            if(decoded.toHex()===row.hex){
                row.call=decoded.section+'.'+decoded.method;
                row.args=decoded.toHuman().args;
            }
        }catch{ /* Preserve the exact bytes when this registry cannot decode the call. */ }
    }else if(call.isLookup||call.isLegacy){
        const part=call.isLookup?call.asLookup:call.asLegacy;
        row.hash=String(part.hash_??part.hash);
        row.length=call.isLookup?Number(part.len):null;
    }
    return row;
}
export async function agendaPage(api,{block,cursor,hash}={}){
    const requested=block==null?null:height(block);
    const pin=hash||String(await api.rpc.chain.getFinalizedHead());
    const at=await api.at(pin),q=at.query.scheduler;
    if(!q?.agenda)throw new Error('Agenda unavailable.');
    const now=height(await at.query.system.number());
    const entries=requested===null?await q.agenda.entriesPaged({args:[],pageSize:7,...(cursor?{startKey:cursor}:{})}):
        [[{args:[requested]},await q.agenda(requested)]];
    const rows=[];
    for(const [key,list] of entries.slice(0,6)){
        const h=height(key.args[0]);
        Array.from(list).forEach((entry,index)=>{
            if(entry.isSome)rows.push(describe(at.registry,h,index,entry.unwrap()));
        });
    }
    rows.sort((a,b)=>a.block-b.block||a.index-b.index);
    for(let i=0;i<rows.length;i+=8){
        await Promise.all(rows.slice(i,i+8).map(async row=>{
            const retry=unwrap(await q.retries([row.block,row.index]));
            row.retry=retry?{remaining:Number(retry.remaining),total:Number(retry.totalRetries),period:Number(retry.period)}:null;
        }));
    }
    return {now,hash:pin,rows,deadlines:await deadlines(at,now),next:entries.length>6?{hash:pin,cursor:entries[5][0].toHex()}:null};
}

export async function dispatchResults(api,raw){
    const h=height(raw),at=await api.at(await api.rpc.chain.getFinalizedHead());
    if(h>height(await at.query.system.number()))throw new Error('Block not finalized yet.');
    const hash=String(await api.rpc.chain.getBlockHash(h));
    if(!/^0x[0-9a-f]{64}$/i.test(hash)||/^0x0+$/.test(hash))throw new Error('Block history unavailable.');
    let records;
    try{records=await (await api.at(hash)).query.system.events();}
    catch{throw new Error('Block history unavailable. Try an archive node.');}
    const rows=[];
    for(const {event} of records){
        if(event.section!=='scheduler'||!['Dispatched','CallUnavailable','PeriodicFailed','RetryFailed','PermanentlyOverweight'].includes(event.method))continue;
        const [task,name,outcome]=event.data;
        const result=event.method!=='Dispatched'?event.method:outcome.isOk?'Executed':'Failed · '+String(outcome.asErr);
        rows.push({block:Number(task[0]),index:Number(task[1]),...taskName(name),result,at:h});
    }
    return rows;
}
