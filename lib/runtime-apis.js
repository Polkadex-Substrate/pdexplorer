import {TypeRegistry, Metadata} from '@polkadot/types';
import {hexToU8a,u8aToHex,u8aConcat} from '@polkadot/util';
import {blake2AsHex} from '@polkadot/util-crypto';
import {metadataV15FromCallResult} from './metadata-hash.js';
import {networkFromGenesis} from './fixture-name.js';
import {encodeScaleValue,scaleType} from './scale-params.js';

const hash=/^0x[\da-f]{64}$/i;
const id=s=>typeof s==='string' && /^[A-Za-z_]\w{0,127}$/.test(s) && !['constructor','prototype','__proto__'].includes(s);
const docs=entry=>entry.docs.map(String).join(' ');
const hex=result=>typeof result==='string'?result:result.toHex();

// Only expose reviewed query interfaces. In particular, SessionKeys can
// change a node keystore, and consensus APIs can submit reports.
const queries=new Set(['AccountNonceApi','AssetsApi','AssetConversionApi','StakingApi','NominationPoolsApi',
    'TransactionPaymentApi','TransactionPaymentCallApi','PolkadexAssetHandlerRuntimeApi','PolkadexRewardsRuntimeApi',
    'PolkadexOcexRuntimeApi','IsmpRuntimeApi','AuthorityDiscoveryApi','MmrApi','RuntimeViewFunction']);
function readable(api,method) {
    if (/^(submit|generate_session|execute_block|apply_|set_|send_|publish|register|insert|remove|create_)/i.test(method)) return false;
    return queries.has(api) || (api==='Core' && method==='version') || (api==='SessionKeys' && method==='decode_session_keys')
        || (['BabeApi','GrandpaApi','BeefyApi','Metadata'].includes(api) && !method.includes('report'));
}
async function deadline(promise,ms) {
    let timer;
    try {
        return await Promise.race([promise,new Promise((_,reject)=>{
            timer=setTimeout(()=>reject(new Error('Runtime query timed out. Try again.')),ms);
        })]);
    } finally { clearTimeout(timer); }
}
async function snapshot(api,at) {
    const {chain,state}=api.rpc;
    const block=String(!at?await chain.getFinalizedHead():hash.test(at)?at:await chain.getBlockHash(Number(at)));
    if (!hash.test(block)||/^0x0{64}$/.test(block)) throw new Error('Block unavailable.');
    const version=await state.getRuntimeVersion(block);
    const versions=new Map(Array.from(version.apis,([key,v])=>[String(key),Number(v)]));
    for (const n of [16,15]) {
        const raw=await state.call('Metadata_metadata_at_version',n===16?'0x10000000':'0x0f000000',block);
        const bytes=metadataV15FromCallResult(hex(raw));
        if (!bytes) continue;
        const registry=new TypeRegistry(),meta=new Metadata(registry,bytes);
        if (meta.version!==n || u8aToHex(meta.toU8a())!==u8aToHex(bytes)) throw new Error('Unexpected metadata version or encoding.');
        registry.setMetadata(meta);
        const catalog=n===16?meta.asV16:meta.asV15;
        const apis=catalog.apis.map(item=>{
            const name=String(item.name),version=versions.get(blake2AsHex(name,64));
            const supported=Number.isSafeInteger(version) && version>0 && (n===15 || Number(item.version)===version);
            const methods=item.methods.map(entry=>{
                const method=String(entry.name);
                const fields=entry.inputs.map(p=>({name:String(p.name),type:Number(p.type),named:true}));
                const allowed=id(name) && id(method) && fields.every(f=>id(f.name)) && readable(name,method);
                return {name:method,fields,output:Number(entry.output),docs:docs(entry),
                    error:!supported?'Unsupported runtime API version.':!allowed?'Unavailable in the read-only browser.':''};
            });
            return {name,version,docs:docs(item),methods};
        }).filter(item=>item.methods.length);
        if (apis.length) return {api,registry,block,at,apis,schema:blake2AsHex(bytes),spec:String(version.specVersion)};
    }
    throw new Error('No runtime API metadata at this block. Choose another block.');
}

export async function runtimeCatalog(api,at='',{timeoutMs=20000}={}) {
    if (!api || api.isConnected===false || networkFromGenesis(String(api.genesisHash))!=='mainnet') throw new Error('Connect to Polkadex mainnet.');
    if (at && !hash.test(at) && (!/^\d{1,10}$/.test(at)||Number(at)>4294967295)) throw new Error('Enter a block number or hash.');
    try { return await deadline(snapshot(api,at),timeoutMs); }
    catch(e) {
        if (/^Runtime query timed|^No runtime API|^Unexpected metadata/.test(e.message)) throw e;
        throw new Error('Block or metadata unavailable. Historical queries may require an archive node.');
    }
}
function select(c,q) {
    if ((q.at!==c.at && q.at!==c.block) || (q.schema!==undefined && q.schema!==c.schema)) throw new Error('Block or metadata changed. Reload the query.');
    const method=c.apis.find(a=>a.name===q.api)?.methods.find(m=>m.name===q.method);
    if (!method || method.error) throw new Error(method?.error || 'Select a runtime API method.');
    if (!q.values || Object.keys(q.values).length!==method.fields.length) throw new Error('Check the query parameters.');
    const encoded=method.fields.map(f=>encodeScaleValue(c.registry,f.type,q.values[f.name],{path:'args.'+f.name}));
    const errors=encoded.flatMap(item=>item.errors);
    if (errors.length) throw Object.assign(new Error(errors[0].message),{errors});
    const bytes=u8aConcat(...encoded.map(e=>hexToU8a(e.hex)));
    if (bytes.length>65536) throw new Error('Query exceeds 64 KiB.');
    return {method,input:u8aToHex(bytes)};
}
export async function runRuntimeQuery(c,q,{timeoutMs=20000}={}) {
    const {method,input}=select(c,q);
    let raw;
    try { raw=hex(await deadline(c.api.rpc.state.call(q.api+'_'+method.name,input,c.block),timeoutMs)); }
    catch(e) {
        if (/timed out/.test(e.message)) throw e;
        throw new Error('Runtime call failed. Check the API version or use an archive node.');
    }
    try {
        if (!/^0x([a-f0-9]{2})*$/i.test(raw) || raw.length>524290) throw new Error();
        const result=c.registry.createType(c.registry.createLookupType(method.output),hexToU8a(raw));
        if (u8aToHex(result.toU8a())!==raw.toLowerCase()) throw new Error();
        const value=JSON.parse(JSON.stringify(result.toPrimitive(),(_,v)=>typeof v==='bigint'?String(v):v));
        return {block:c.block,type:scaleType(c.registry,method.output).label,value,hex:raw};
    } catch { throw new Error('Could not decode the complete result within 256 KiB.'); }
}

export function queryLink(c,q) {
    select(c,q);
    const link='#api='+encodeURIComponent(JSON.stringify({at:c.block,schema:c.schema,api:q.api,method:q.method,values:q.values}));
    if (link.length>8192) throw new Error('Query too long to share.');
    return link;
}
export function loadQuery(link) {
    try {
        if (typeof link!=='string' || !link.startsWith('#api=') || link.length>8192) throw new Error();
        const q=JSON.parse(decodeURIComponent(link.slice(5)),(k,v)=>{
            if (['constructor','prototype','__proto__'].includes(k)) throw new Error();
            return v;
        });
        if (!hash.test(q.at)||!hash.test(q.schema)||!id(q.api)||!id(q.method)||!q.values||
            typeof q.values!=='object'||Array.isArray(q.values)||Object.keys(q).length!==5) throw new Error();
        return q;
    } catch { throw new Error('Invalid runtime query link.'); }
}
