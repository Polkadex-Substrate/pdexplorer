import {MAINNET_GENESIS_HASH} from './payout-bot-config.js';

// The node advertises names, never trusted schemas or permission to submit.
const hash='Block hash?',key='Storage key',keys='Storage keys';
const reads={
    chain_getHeader:[hash],chain_getBlock:[hash],chain_getBlockHash:['Block number?'],chain_getFinalizedHead:[],
    system_chain:[],system_name:[],system_version:[],system_properties:[],system_health:[],
    state_getRuntimeVersion:[hash],state_getStorage:[key,hash],state_getStorageHash:[key,hash],
    state_getStorageSize:[key,hash],state_queryStorageAt:[keys,hash],state_getReadProof:[keys,hash],
    state_getKeysPaged:['Prefix','Count','Start key?',hash],rpc_methods:[],
    grandpa_roundState:[]
};
const subscriptions={
    chain_subscribeFinalizedHeads:['chain_unsubscribeFinalizedHeads','chain_finalizedHead'],
    chain_subscribeNewHeads:['chain_unsubscribeNewHeads','chain_newHead'],
    chain_subscribeAllHeads:['chain_unsubscribeAllHeads','chain_allHead'],
    state_subscribeRuntimeVersion:['state_unsubscribeRuntimeVersion','state_runtimeVersion'],
    state_subscribeStorage:['state_unsubscribeStorage','state_storage',keys]
};
const definition=name=>{
    if(typeof name!=='string')return;
    if(Object.hasOwn(reads,name))return {name,fields:reads[name]};
    if(Object.hasOwn(subscriptions,name)){
        const [stop,event,...fields]=subscriptions[name];
        return {name,stop,event,fields};
    }
};
export function catalog(names){
    if(!Array.isArray(names)||names.length>4096||names.some(x=>typeof x!=='string'||x.length>160))throw new Error('Invalid method list.');
    const available=new Set(names);
    return [...Object.keys(reads),...Object.keys(subscriptions)].filter(name=>available.has(name))
        .map(definition).filter(m=>!m.stop||available.has(m.stop));
}
export function endpoint(value){
    try{
        const u=new URL(value);
        if(u.protocol==='wss:'&&!u.username&&!u.password&&!/[?#\\\s]/.test(value)&&value.length<=1024)return u.href;
    }catch{}
    throw new Error('Use a wss:// endpoint without credentials, query or fragment.');
}
const validHash=v=>typeof v==='string'&&/^0x[a-f0-9]{64}$/i.test(v);
export function params(method,values){
    const spec=definition(method);
    if(!spec||!Array.isArray(values)||values.length>spec.fields.length)throw new Error('Unsupported method or parameters.');
    const storage=v=>{
        if(!/^0x(?:[0-9a-f]{2}){1,512}$/i.test(v))throw new Error('Enter a hex storage key.');
        return v;
    };
    const args=spec.fields.map((name,i)=>{
        const value=(values[i]??'').trim();
        if(!value&&name.endsWith('?'))return null;
        if(name===hash){
            if(!validHash(value))throw new Error('Enter a 32-byte block hash.');
            return value;
        }
        if(name==='Block number?'||name==='Count'){
            if(!/^(0|[1-9]\d{0,9})$/.test(value)||Number(value)>4294967295)throw new Error('Enter a valid block number or count.');
            if(name==='Count'&&(Number(value)<1||Number(value)>100))throw new Error('Choose 1 to 100 keys.');
            return Number(value);
        }
        if(name===keys){
            const list=value.split(',');
            if(list.length>16)throw new Error('Choose up to 16 keys.');
            return list.map(k=>storage(k.trim()));
        }
        return storage(value);
    });
    while(args.length&&args.at(-1)===null)args.pop();
    return args;
}

export function directRpc(connect,emit){
    let socket,timer,pending,subscription,verified,serial=0;
    function close(){
        clearTimeout(timer);
        const old=socket;
        socket=null;pending=subscription=verified=null;
        old?.close();
    }
    function fail(error){close();emit({state:'offline',error});}
    function watch(){clearTimeout(timer);timer=setTimeout(()=>fail('Node timed out. Reconnect.'),15000);}
    function send(method,args,reply){
        const id=++serial;
        pending={id,reply,method};watch();
        try{socket.send(JSON.stringify({jsonrpc:'2.0',id,method,params:args}));}
        catch{fail('Connection lost. Reconnect.');}
    }
    function receive(data){
        if(typeof data!=='string'||data.length>262144)return fail('Response too large. Choose a smaller query.');
        const msg=JSON.parse(data);
        if(msg?.jsonrpc!=='2.0')throw new Error();
        if(pending&&msg.id===pending.id){
            const {reply,method}=pending;
            pending=null;clearTimeout(timer);
            if(msg.error&&verified?.some(m=>m.name===method&&!m.stop))
                return emit({state:'ready',method,rejected:true});
            if(msg.error||!Object.hasOwn(msg,'result'))return fail('Node rejected the request. Check the method and reconnect.');
            reply(msg.result);
        }else if(subscription&&msg.method===subscription.event&&msg.params?.subscription===subscription.id&&Object.hasOwn(msg.params,'result')){
            emit({state:'live',method:subscription.name,result:msg.params.result});
        }
    }
    function open(url,developer=false){
        close();
        const client=socket=connect(endpoint(url));
        watch();
        client.onopen=()=>{
            if(client!==socket)return;
            send('chain_getBlockHash',[0],value=>{
                if(!validHash(value))return fail('Invalid genesis hash.');
                const genesis=value.toLowerCase(),main=genesis===MAINNET_GENESIS_HASH;
                if(!main&&developer!==true)return fail('Mainnet genesis mismatch. Check the endpoint.');
                send('rpc_methods',[],result=>{
                    const methods=catalog(result.methods);
                    verified=methods;
                    emit({state:'ready',genesis,network:main?'Polkadex mainnet':'Developer',methods,
                        advertised:[...new Set(result.methods)].sort()});
                });
            });
        };
        client.onmessage=e=>{
            if(socket!==client)return;
            try{receive(e.data);}catch{fail('Invalid node response. Reconnect.');}
        };
        client.onerror=client.onclose=()=>{if(socket===client)fail('Disconnected. Reconnect to verify again.');};
    }
    function call(method,values){
        const spec=verified?.find(m=>m.name===method);
        if(!spec)throw new Error('Method unavailable.');
        if(pending||subscription)throw new Error('Stop the current request first.');
        const args=params(method,values);
        send(method,args,result=>{
            if(!spec.stop)return emit({state:'ready',method,result});
            if(!(typeof result==='string'&&result.length>0&&result.length<256)&&!Number.isSafeInteger(result))
                return fail('Invalid subscription ID.');
            subscription={...spec,id:result};
            emit({state:'live',method});
        });
    }
    function stop(){
        if(pending){close();emit({state:'offline'});return;}
        if(!subscription)return;
        const {stop:method,id}=subscription;
        subscription=null;
        send(method,[id],ok=>ok===true?emit({state:'ready'}):fail('Subscription closed. Reconnect.'));
    }
    return {open,call,stop,close};
}
