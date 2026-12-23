import {MAINNET_GENESIS_HASH} from './payout-bot-config.js';

function integer(raw,min,max,name){
    if(typeof raw!=='string'||!/^(0|[1-9]\d{0,9})$/.test(raw)||Number(raw)<min||Number(raw)>max)
        throw new RangeError('Invalid '+name+'.');
    return Number(raw);
}
export function walletReferenda(db,{page='1',page_size='100'}={}){
    const number=integer(page,1,4294967295,'page');
    const size=integer(page_size,1,1000,'page size');
    return {page:number,pageSize:size,...db.referendumTitles(size,(number-1)*size)};
}
export function walletReferendum(db,index){
    const id=integer(index,0,4294967295,'index');
    const item=db.referendumTitles(1,0,id).items[0];
    return item?{...item,content:null,author:null,onchainData:{timeline:[]}}:null;
}

function required(value){
    if(value?.isSome!==true)throw new Error('Missing bridge mapping.');
    return value.unwrap();
}
function precision(raw){
    const n=Number(String(raw));
    if(!Number.isInteger(n)||n<0||n>255)throw new Error('Invalid registry precision.');
    return n;
}
function display(bytes){
    const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes.toU8a(true));
    if(/[\u0000-\u001f\u007f]/.test(text))throw new Error('Invalid registry metadata.');
    return text;
}
async function readRegistry(api){
    const blockHash=String(await api.rpc.chain.getFinalizedHead());
    if(!/^0x[0-9a-f]{64}$/i.test(blockHash))throw new Error('Invalid registry block.');
    const at=await api.at(blockHash),bridge=at.query.hyperFungibleToken;
    const entries=await bridge.tokenContracts.entriesPaged({args:[],pageSize:257});
    if(entries.length>256)throw new Error('Bridge registry limit exceeded.');
    const items=[];
    for(let start=0;start<entries.length;start+=32){
        const rows=entries.slice(start,start+32).map(([key,option])=>{
            const [dest,id]=key.args,contract=required(option).toHex();
            if(!/^0x(?:[a-f0-9]{2}){1,128}$/i.test(contract))throw new Error('Invalid contract mapping.');
            return {assetId:String(id),destination:dest.toJSON(),contract};
        });
        const ids=[...new Set(rows.map(v=>v.assetId).filter(id=>id!=='0'))];
        const [reverse,remote,metadata]=await Promise.all([
            bridge.contractToAsset.multi(rows.map(v=>[v.destination,v.contract])),
            bridge.precisions.multi(rows.map(v=>[v.assetId,v.destination])),
            ids.length?at.query.assets.metadata.multi(ids):[]
        ]);
        for(const [i,row] of rows.entries()){
            if(String(required(reverse[i]))!==row.assetId)throw new Error('Inconsistent bridge mapping.');
            const md=metadata[ids.indexOf(row.assetId)];
            const info=row.assetId==='0'?{symbol:'PDEX',name:'Polkadex',decimals:12}:
                {name:display(md.name),symbol:display(md.symbol),decimals:precision(md.decimals)};
            items.push({...row,...info,remoteDecimals:precision(required(remote[i]))});
        }
    }
    return {genesisHash:MAINNET_GENESIS_HASH,blockHash,specVersion:Number(at.runtimeVersion.specVersion),items};
}

// Collapse concurrent reads per API connection. Never retain a failed lookup.
export function bridgeRegistry(){
    const reads=new WeakMap();
    return async api=>{
        if(!api?.isConnected||api.genesisHash?.toHex()!==MAINNET_GENESIS_HASH)throw new Error('Mainnet unavailable.');
        const prior=reads.get(api);
        if(prior&&prior.until>Date.now())return prior.result;
        const request={until:Infinity,result:readRegistry(api)};
        reads.set(api,request);
        try{
            const snapshot=await request.result;
            request.until=Date.now()+10000;
            return snapshot;
        }catch(error){reads.delete(api);throw error;}
    };
}
