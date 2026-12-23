import {MAINNET_GENESIS_HASH} from './payout-bot-config.js';
import {encodeScaleCall} from './scale-params.js';

function heads(api,n,signal){
    if(!Number.isInteger(n)||n<1||n>3)throw new Error('Head limit is 1 to 3.');
    return new Promise((resolve,reject)=>{
        let stop,done=false;
        const rows=[];
        const finish=error=>{
            if(done)return;
            done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);
            stop?.();
            if(error)reject(error);else resolve(rows);
        };
        const abort=()=>finish(new Error('Stopped.'));
        const timer=setTimeout(abort,20000);
        signal?.addEventListener('abort',abort,{once:true});
        try{
            Promise.resolve(api.rpc.chain.subscribeFinalizedHeads(h=>{
                if(done)return;
                rows.push({number:String(h.number),hash:String(h.hash)});
                if(rows.length===n)finish();
            })).then(fn=>{if(done)fn();else stop=fn;},()=>finish(new Error('Heads unavailable.')));
        }catch{finish(new Error('Heads unavailable.'));}
    });
}
function validate(value,depth=0){
    if(depth>16)throw new Error('Argument depth limit.');
    if(value&&typeof value==='object')for(const [key,v] of Object.entries(value)){
        if(['prototype','constructor','__proto__'].includes(key))throw new Error('Invalid argument.');
        validate(v,depth+1);
    }
}
export async function snippetRead(api,args,{draft,signal}={}){
    if(signal?.aborted)throw new Error('Stopped.');
    if(!api?.isConnected||String(api.genesisHash)!==MAINNET_GENESIS_HASH)throw new Error('Connect to mainnet.');
    if(!Array.isArray(args)||JSON.stringify(args).length>16384)throw new Error('Invalid request.');
    validate(args);
    const [kind,pallet,method,values]=args;
    if(kind==='heads'&&args.length===2)return heads(api,pallet,signal);
    if(typeof pallet!=='string'||typeof method!=='string'||!/^\w+$/.test(pallet)||!/^\w+$/.test(method))throw new Error('Invalid method.');
    if(kind==='encode'&&args.length===4){
        const result=encodeScaleCall(api.registry,{pallet,method,args:values});
        if(!result.ok||result.hex.length>16386)throw new Error('Invalid call arguments or size limit.');
        draft(result.hex);return result.hex;
    }
    if(args.length!==3)throw new Error('Unsupported arguments.');
    // No generic property traversal, author RPC or transaction submission.
    switch(kind+'.'+pallet+'.'+method){
    case 'query.system.number':return (await api.query.system.number()).toJSON();
    case 'query.staking.activeEra':return (await api.query.staking.activeEra()).toJSON();
    case 'query.session.currentIndex':return (await api.query.session.currentIndex()).toJSON();
    case 'constant.balances.existentialDeposit':return String(api.consts.balances.existentialDeposit);
    case 'constant.staking.bondingDuration':return String(api.consts.staking.bondingDuration);
    case 'runtime.core.version':{
        const at=await api.rpc.chain.getFinalizedHead();
        const raw=await api.rpc.state.call('Core_version','0x',at);
        const bytes=typeof raw==='string'?raw:raw.toHex();
        if(bytes.length>32768)throw new Error('Response limit.');
        const version=api.registry.createType('RuntimeVersion',bytes);
        if(version.toHex()!==bytes.toLowerCase())throw new Error('Invalid runtime version.');
        return version.toJSON();
    }
    default:throw new Error('Unsupported read.');
    }
}
