import { blake2AsHex } from '@polkadot/util-crypto';
import { hexToU8a } from '@polkadot/util';
import { sameAccount } from './multisig.js';
import { feeShortfall } from './fee-preflight.js';

const sources = ['requestStatusFor','statusFor'];
const pageSize = 12;
function hashOf(value) {
    if (!/^0x[0-9a-f]{64}$/i.test(String(value))) throw new Error('Enter a 32-byte hash.');
    return String(value).toLowerCase();
}
const present = v => v?.isSome ? v.unwrap() : null;
function recordOf(hash,source,status) {
    if (!status.isRequested && !status.isUnrequested) throw new Error('Unknown preimage status.');
    const requested = status.isRequested, legacy = source === 'statusFor';
    const data = requested ? status.asRequested : status.asUnrequested;
    const length = requested ? present(legacy ? data.len : data.maybeLen) : data.len;
    const ticket = requested ? present(legacy ? data.deposit : data.maybeTicket) : legacy ? data.deposit : data.ticket;
    return {hash,source,requested,requests:requested ? Number(data.count) : 0, length:length == null ? null : Number(length),
        owner:ticket ? String(ticket[0]) : null,deposit:legacy && ticket ? String(ticket[1]) : null};
}
async function lookup(q,hash) {
    if (!sources.some(key => typeof q?.[key] === 'function')) throw new Error('Preimage storage unavailable.');
    for (const source of sources) {
        const status = present(await q[source]?.(hash));
        if (status) return recordOf(hash,source,status);
    }
    return null;
}
async function finalized(api,block) {
    block ??= await api.rpc.chain.getFinalizedHead();
    return {block,at:await api.at(block)};
}
export async function preimagePage(api,{source,cursor,block}={}) {
    const snap = await finalized(api,block);
    const q = snap.at.query.preimage;
    const available = sources.filter(key => q?.[key]?.entriesPaged);
    source ??= available[0];
    if (!available.includes(source)) throw new Error('Preimage storage unavailable.');
    const entries = await q[source].entriesPaged({args:[],pageSize:pageSize+1,...(cursor?{startKey:cursor}:{})});
    const following = available[available.indexOf(source)+1];
    const next = entries.length > pageSize ? {source,cursor:entries[pageSize-1][0].toHex()} : following ? {source:following} : null;
    const rows = entries.slice(0,pageSize).map(([key,value])=>recordOf(hashOf(key.args[0]),source,value.unwrap()));
    return {block:snap.block,rows,next,source};
}
function decode(registry,hex) {
    try {
        const call = registry.createType('Call',hex);
        if (call.toHex() === hex) return {section:call.section,method:call.method,args:call.toHuman().args};
    } catch { /* Preimages may be opaque data or calls from an earlier runtime. */ }
    return null;
}
export async function inspectPreimage(api,value,block) {
    const hash = hashOf(value);
    const {at} = await finalized(api,block);
    const q = at.query.preimage, record = await lookup(q,hash);
    if (!record) return {hash,state:'missing'};
    if (record.length == null) return {hash,record,state:'requested'};
    const bytes = present(await q.preimageFor([hash,record.length]));
    if (!bytes) return {hash,record,state:'unavailable'};
    const hex = bytes.toHex();
    if ((hex.length-2)/2 !== record.length || blake2AsHex(hexToU8a(hex)) !== hash) throw new Error('Preimage length or hash mismatch.');
    const call = decode(at.registry,hex);
    return {hash,record,hex,call,state:call?'decoded':'unknown'};
}
export async function agendaLinks(api,raw) {
    if (!/^\d{1,10}$/.test(String(raw)) || Number(raw)>4294967295) throw new Error('Enter a valid block number.');
    const {at} = await finalized(api);
    if (!at.query.scheduler?.agenda) throw new Error('Schedule unavailable.');
    const block = Number(raw);
    const rows = await at.query.scheduler.agenda(block);
    return Array.from(rows,(entry,index)=>{
        const call = present(entry)?.call;
        // The generated type aliases the stored hash to hash_. The codec's
        // own .hash getter computes a digest of the wrapper instead.
        if (call?.isLookup) return {block,index,hash:hashOf(call.asLookup.hash_ ?? call.asLookup.hash),length:Number(call.asLookup.len)};
        if (call?.isLegacy) return {block,index,hash:hashOf(call.asLegacy.hash_ ?? call.asLegacy.hash),length:null};
        return null;
    }).filter(Boolean);
}

const stale = () => { throw new Error('Account, fee or preimage changed. Review again.'); };
export async function reviewPreimage(getContext,input) {
    const {api,address,revision} = getContext();
    if (!api || !address) throw new Error('Connect your account first.');
    const version = api.runtimeVersion, metadata = api.runtimeMetadata;
    const {action} = input;
    let hash,hex,length;
    if (action === 'note') {
        hex = String(input.hex).trim().toLowerCase();
        if (!/^0x(?:[0-9a-f]{2})+$/.test(hex)) throw new Error('Enter complete hex bytes.');
        length = (hex.length-2)/2;
        if (length > 4194304) throw new Error('Preimage exceeds 4 MiB.');
        hash = blake2AsHex(hexToU8a(hex));
        if (input.hash && hashOf(input.hash) !== hash) throw new Error('Preimage hash mismatch.');
        if (input.length != null && String(input.length)!==String(length)) throw new Error('Preimage length mismatch.');
    } else hash = hashOf(input.hash);
    function check() {
        const now = getContext();
        if (now.error || now.api!==api || api.isConnected===false || now.revision!==revision || !sameAccount(address,now.address)
            || version!==api.runtimeVersion || metadata!==api.runtimeMetadata) stale();
    }
    async function build() {
        check();
        const record = await lookup(api.query.preimage,hash);
        let tx;
        if (action === 'note') {
            if (record && (!record.requested || record.length != null)) throw new Error('Preimage already noted.');
            if (!api.tx.preimage?.notePreimage) throw new Error('Noting is unavailable.');
            tx = api.tx.preimage.notePreimage(hex);
            if (tx.method.args[0].toHex()!==hex) stale();
        } else if (action === 'unnote') {
            if (!record?.owner || record.requested || !sameAccount(record.owner,address)) throw new Error('Only the owner can remove an unrequested preimage.');
            if (!api.tx.preimage?.unnotePreimage) throw new Error('Removal unavailable.');
            tx = api.tx.preimage.unnotePreimage(hash);
        } else if (action === 'update') {
            if (record?.source!=='statusFor' || !api.tx.preimage?.ensureUpdated) throw new Error('Choose a legacy preimage.');
            tx = api.tx.preimage.ensureUpdated([hash]);
        } else throw new Error('Unsupported preimage action.');
        const [info,{data}] = await Promise.all([tx.paymentInfo(address),api.query.system.account(address)]);
        const fee = String(info.partialFee);
        if (!/^\d+$/.test(fee) || feeShortfall({fee,free:data.free,frozen:data.frozen,reserved:data.reserved,
            ed:api.consts.balances.existentialDeposit})) throw new Error('Check your free balance for the fee.');
        check();
        return {tx,model:{action,address,record,hash,length:length??record?.length,hex,fee,method:tx.method.toHex()}};
    }
    const {model} = await build(), fingerprint=JSON.stringify(model);
    async function buildTx(network) {
        if (network!==api) stale();
        const fresh = await build();
        if (JSON.stringify(fresh.model)!==fingerprint) stale();
        return fresh.tx;
    }
    return {model:{...model,call:hex?decode(api.registry,hex):null},revision,buildTx,
        beforeBroadcast:async signed=>{
            const tx=await buildTx(api);
            if (signed.method.toHex()!==tx.method.toHex()) stale();
        }};
}
