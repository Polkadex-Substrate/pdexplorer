import {networkFromGenesis} from './fixture-name.js';
import {hexToU8a,u8aToHex} from '@polkadot/util';

const hash = /^0x[a-f0-9]{64}$/i;
const hex = /^0x(?:[a-f0-9]{2})*$/i;
const pageSize = 10;
const maxHex = 65536 * 2 + 2;
const allowed = ['label','mode','at','args','pallet','item','key','decode'];

function definition(input) {
    const {mode,at='',label='',args=[],decode=false}=input;
    if (!['query','map','raw'].includes(mode) || typeof label!=='string' || label.length>80) throw new Error('Check query mode and label.');
    if (typeof at!=='string' || (at && !hash.test(at) && (!/^\d{1,10}$/.test(at) || Number(at)>4294967295))) throw new Error('Choose a valid block.');
    const row={mode,at,label};
    if (mode==='raw') {
        if (typeof input.key!=='string' || input.key.length<4 || input.key.length>4098 || !hex.test(input.key)) throw new Error('Enter a hex storage key.');
        if (typeof decode!=='boolean') throw new Error('Invalid decoding option.');
        row.key=input.key.toLowerCase();row.decode=decode;
        if (!decode) return row;
    }
    const name=s=>typeof s==='string' && /^[a-z][a-zA-Z0-9_]{0,95}$/.test(s) && !Object.hasOwn(Object.prototype,s) && s!=='prototype';
    if (!name(input.pallet) || !name(input.item)) throw new Error('Select a pallet and storage item.');
    row.pallet=input.pallet;row.item=input.item;
    if (mode!=='raw') {
        if (!Array.isArray(args) || args.length>16 || args.some(a=>typeof a!=='string' || !a.trim() || a.length>2048)) throw new Error('Use consecutive storage keys.');
        row.args=args.map(a=>a.trim());
    }
    return row;
}
export function workspaceFile(rows) {
    if (!Array.isArray(rows)||rows.length>12) throw new Error('Pin up to 12 queries.');
    const file=JSON.stringify({version:1,network:'mainnet',queries:rows.map(definition)},null,2);
    if (file.length>65536) throw new Error('Workspace too large.');
    return file;
}
export function parseWorkspace(text) {
    if (typeof text!=='string' || text.length>65536) throw new Error('Workspace too large.');
    const data=JSON.parse(text);
    if (data?.version!==1 || data.network!=='mainnet' || !Array.isArray(data.queries)) throw new Error('Choose a mainnet workspace.');
    if (Object.keys(data).some(k=>!['network','version','queries'].includes(k)) ||
        data.queries.some(q=>!q || Object.keys(q).some(k=>!allowed.includes(k)))) throw new Error('Unrecognized workspace field.');
    return JSON.parse(workspaceFile(data.queries)).queries;
}

function decodeValue(registry,type,value) {
    const codec=registry.createType('Lookup'+type,hexToU8a(value));
    if (u8aToHex(codec.toU8a())!==value.toLowerCase()) throw new Error('Incomplete SCALE decode.');
    // JSON numbers are rounded for some types. Primitive bigints stay decimal strings.
    return JSON.parse(JSON.stringify(codec.toPrimitive(),(_,v)=>typeof v==='bigint'?String(v):v));
}
export async function readStorage(api,input,{block,cursor}={}) {
    const spec=definition(input);
    if (!api || api.isConnected===false) throw new Error('Reconnect to mainnet.');
    if (networkFromGenesis(String(api.genesisHash))!=='mainnet') throw new Error('Choose Polkadex mainnet.');
    const chain=api.rpc.chain;
    block=String(block ?? (spec.at ? hash.test(spec.at)?spec.at:await chain.getBlockHash(Number(spec.at)) : await chain.getFinalizedHead()));
    if (!hash.test(block)||/^0x0{64}$/.test(block)) throw new Error('Block unavailable.');
    const at=await api.at(block);
    let type,entry,count;
    if (spec.mode!=='raw' || spec.decode) {
        const group=at.query[spec.pallet];
        entry=group?.[spec.item];
        const meta=entry?.creator?.meta?.type;
        if (!meta) throw new Error('Storage unavailable at this block.');
        count=meta.isMap?meta.asMap.hashers.length:0;
        type=meta.isMap?meta.asMap.value:meta.asPlain;
    }
    let keys,next=null,prefix=null;
    if (spec.mode==='map') {
        if (!entry.keysPaged || spec.args.length>=count) throw new Error('Enter only a map key prefix.');
        prefix=entry.keyPrefix(...spec.args);
        if (cursor && !cursor.startsWith(prefix)) throw new Error('Invalid map cursor.');
        const items=await entry.keysPaged({args:spec.args,pageSize:pageSize+1,...(cursor?{startKey:cursor}:{})});
        keys=items.slice(0,pageSize).map(key=>key.toHex());
        if (keys.some(key=>!key.startsWith(prefix)||key===cursor)) throw new Error('Unexpected map key.');
        if (items.length>pageSize) next=keys.at(-1);
    } else if (spec.mode==='query') {
        if (spec.args.length!==count) throw new Error('Enter all '+count+' storage keys.');
        keys=[entry.key(...spec.args)];
    } else keys=[spec.key];
    const rows=await Promise.all(keys.map(async key=>{
        const value=await api.rpc.state.getStorage.raw(key,block);
        const row={key,hex:null,decoded:null,missing:value===null,truncated:false};
        if (row.missing) return row;
        if (typeof value!=='string' || !hex.test(value)) throw new Error('Invalid storage bytes.');
        row.truncated=value.length>maxHex;
        row.hex=value.slice(0,maxHex);
        if (type!=null && !row.truncated) {
            try { row.decoded=decodeValue(at.registry,type,value); }
            catch { row.error='Cannot decode as the selected type.'; }
        }
        return row;
    }));
    return {block,rows,prefix,next};
}
