import {scaleCalls} from './scale-params.js';

// Keep the exact pallet and snake_case call names used by PausedCalls.
function targets(registry,calls){
    const definitions=scaleCalls(registry),unique=new Map();
    let nodes=0;
    function visit(call,depth){
        if(++nodes>260||depth>18)throw new Error('Call inspection limit exceeded.');
        const [p,m]=call.callIndex;
        const def=definitions.find(c=>c.index[0]===p&&c.index[1]===m);
        if(!def)throw new Error('Cannot verify call name.');
        unique.set(p*256+m,[def.pallet,def.method]);
        for(const value of call.args){
            if(value?.callIndex&&value?.args)visit(value,depth+1);
            else if(Array.isArray(value))for(const item of value)if(item?.callIndex&&item?.args)visit(item,depth+1);
        }
    }
    for(const call of calls)visit(call,0);
    return [...unique.values()];
}

export async function dispatchState(query,height,names){
    const unavailable=()=>new Error('Cannot verify pause or migration state.');
    let until,cursor;
    const paused=[];
    try{
        [until,cursor]=await Promise.all([query.safeMode.enteredUntil(),query.multiBlockMigrations.cursor()]);
        for(let i=0;i<names.length;i+=12){
            const part=names.slice(i,i+12);
            const values=await Promise.all(part.map(name=>query.txPause.pausedCalls(name)));
            for(const [j,raw] of values.entries()){
                if(typeof raw?.isNone!=='boolean')throw unavailable();
                if(!raw.isNone)paused.push(part[j].join('.'));
            }
        }
    }catch{throw unavailable();}
    if(typeof until?.isNone!=='boolean'||typeof cursor?.isNone!=='boolean')throw unavailable();
    const end=until.isNone?null:BigInt(String(until.unwrap()));
    const safe=end!==null&&BigInt(String(height))<=end;
    return {safe,until:end?.toString(),migration:!cursor.isNone,paused};
}

export async function checkDispatch(registry,query,height,calls){
    const names=targets(registry,calls);
    const state=await dispatchState(query,height,names);
    if(state.migration)throw new Error('Runtime migration in progress. Try again later.');
    if(state.safe&&names.some(([p])=>!['System','SafeMode','TxPause'].includes(p)))
        throw new Error('Safe mode through block '+state.until+'. Try again later.');
    if(state.paused.length)throw new Error(state.paused[0]+' is paused.');
}
