import { publicAccount, reviewedCallOutcome } from './call-review.js';
import { networkFromGenesis } from './fixture-name.js';

const storageKey = 'pdex.activity.v1';
const hash = v => typeof v === 'string' && /^0x[a-f0-9]{64}$/i.test(v);
const number = v => /^\d{1,39}$/.test(String(v)) && BigInt(v) < (1n << 128n);
const states = ['draft','signing','submitted','included','finalized','failed','uncertain','replaced'];
const active = row => ['signing','submitted','included','uncertain'].includes(row.stage);
const terminal = row => ['failed','finalized','replaced'].includes(row.stage);
const matches = (a,b) => a.genesisHash === b.genesisHash && a.signer === b.signer;
function reference(value) {
    if (!value || networkFromGenesis(value.genesisHash) !== 'mainnet' || !hash(value.callHash) ||
        !['direct','multisig','proxy','recovered','unsigned'].includes(value.kind) || !states.includes(value.stage) ||
        !/^[a-f\d-]{36}$/.test(value.id)) throw new Error('Invalid mainnet transaction reference.');
    // Explicit whitelist. Never serialize wallet replies, call arguments or signed bytes.
    return { id:value.id, genesisHash:value.genesisHash, signer:value.kind === 'unsigned' ? null : publicAccount(value.signer),
        stage:value.stage, kind:value.kind, callHash:value.callHash, txHash:hash(value.txHash) ? value.txHash : null,
        block:Number.isSafeInteger(value.block) && value.block > 0 ? value.block : null,
        nonce:number(value.nonce) ? String(value.nonce) : null, tip:number(value.tip) ? String(value.tip) : '0',
        replaces:/^[a-f\d-]{36}$/.test(value.replaces) ? value.replaces : null,
        batches:Number.isSafeInteger(value.batches) ? value.batches : 0,
        threshold:Number.isSafeInteger(value.threshold) ? value.threshold : null,
        execution:['approved','executed','failed','unverified','announced','cancelled'].includes(value.execution) ? value.execution : null };
}
export function createActivity(storage) {
    const listeners = new Set(), live = new Set();
    function list() {
        const text = storage.getItem(storageKey);
        if (text === null) return [];
        const data = JSON.parse(text);
        if (!Array.isArray(data) || data.length > 50) throw new Error('Unreadable transaction activity.');
        return data.map(reference).map(row => row.stage === 'signing' && !live.has(row.id)
            ? {...row,stage:'uncertain'} : row);
    }
    function save(rows) {
        if (rows.length) storage.setItem(storageKey, JSON.stringify(rows));
        else storage.removeItem(storageKey);
        for (const notify of listeners) notify();
    }
    function start(identity, {replace}={}) {
        const rows = list(), id = crypto.randomUUID();
        const entry = reference({...identity,id,stage:identity.stage === 'draft' ? 'draft' : 'signing',replaces:replace});
        if (entry.stage !== 'draft' && rows.some(r => matches(entry,r) && r.id !== replace && active(r) &&
            r.callHash === entry.callHash)) throw new Error('Already pending. Check transaction activity first.');
        if (rows.length >= 50) {
            const drop = rows.findLastIndex(r=>!active(r));
            if (drop < 0) throw new Error('Check pending transactions before making another.');
            rows.splice(drop,1);
        }
        live.add(id);
        save([entry,...rows]);
        return id;
    }
    // final: false, for a failure read from a block that can still be replaced. While another one with the same number is open, the
    // row stays 'included' (Check status, or a finalized block, ends it), so the other one is not settled and the number stays refused.
    function update(id, {final, ...changes}) {
        const rows = list(), index = rows.findIndex(r => r.id === id);
        if (index < 0 || terminal(rows[index])) return;
        const current = rows[index];
        const row = reference({...current,...changes,id});
        const rivals = row.nonce !== null && row.txHash && row.signer ? rows.filter(r => r.id !== id && matches(r,row) && r.nonce === row.nonce && active(r)) : [];
        // Held back like that, it needs a word that knows: final: true, or an execution of its own (Check status reads a final block).
        const held = current.stage === 'included' && current.execution === 'failed';
        if (!(final ?? !(held && changes.execution == null)) && row.stage === 'failed' && (held || row.execution === 'failed') && rivals.length) {
            row.stage = 'included'; row.execution = 'failed';
        }
        if (!matches(current,row) || current.callHash !== row.callHash || (current.txHash && current.txHash !== row.txHash)) {
            throw new Error('Transaction identity changed.');
        }
        // One of two with the same number is in a finalized block, also as a failure: the other one can no longer land. A block that
        // is not final settles nothing: it can be replaced, and then the other one may still get in.
        if (row.stage === 'finalized' || (row.stage === 'failed' && row.execution === 'failed')) {
            for (const sibling of rivals) { sibling.stage = 'replaced'; sibling.execution = null; }
        }
        rows[index] = row;
        save(rows);
    }
    function reserve(id, nonce) {
        const rows = list(), item = rows.find(r => r.id === id);
        if (item?.stage !== 'signing' || !number(nonce)) throw new Error('Invalid nonce reservation.');
        const replace = rows.find(r => r.id === item.replaces);
        if (item.replaces && (!replace || !matches(item,replace) || replace.callHash !== item.callHash ||
            !['submitted','uncertain'].includes(replace.stage) || replace.nonce !== String(nonce))) throw new Error('Replacement is stale.');
        if (rows.some(r=>r.id!==id && r!==replace && matches(r,item) && active(r) && r.nonce!==null &&
            (replace ? BigInt(r.nonce) === BigInt(nonce) : BigInt(r.nonce) >= BigInt(nonce)))) {
            throw new Error('Nonce already reserved. Check activity first.');
        }
        update(id,{nonce});
    }
    return {start,update,list,reserve,remove(id) { live.delete(id); save(list().filter(r=>r.id!==id)); },
        subscribe(fn) { listeners.add(fn); return ()=>listeners.delete(fn); }};
}

export async function observeActivity(api, row, locate = async()=>null) {
    if (String(api.genesisHash) !== row.genesisHash || networkFromGenesis(row.genesisHash) !== 'mainnet' || !hash(row.txHash)) {
        throw new Error('Cannot verify this mainnet reference.');
    }
    const chain=api.rpc.chain;
    async function find(block) {
        if (!Number.isSafeInteger(block) || block < 1) return null;
        const hash = await chain.getBlockHash(block);
        const signed = await chain.getBlock(hash);
        const index = signed.block.extrinsics.findIndex(ext => String(ext.hash) === row.txHash);
        return index < 0 ? null : {block,hash,index};
    }
    let found = await find(row.block);
    if (!found) found = await find(await locate(row.txHash));
    if (!found) return {stage:'uncertain',execution:'unverified'};
    const {block,hash:atHash,index} = found;
    const finalized = Number((await chain.getHeader(await chain.getFinalizedHead())).number) >= block;
    const at = await api.at(atHash);
    const events = (await at.query.system.events()).filter(r => r.phase.isApplyExtrinsic && Number(r.phase.asApplyExtrinsic)===index);
    if (String(await chain.getBlockHash(block)) !== String(atHash)) return {stage:'uncertain',execution:'unverified'};
    const status = finalized ? 'finalized' : 'inBlock';
    const evidence = reviewedCallOutcome({...row,batches:row.batches ?? 0},status,events,at.registry);
    // History has no call arguments. A batch completion alone is not
    // proof for every nested call when the original tree is unavailable.
    if (row.batches > 0 && evidence.executed) evidence.execution = 'unverified';
    return {stage:finalized ? evidence.execution === 'failed' ? 'failed' : 'finalized' : 'included',
        execution:evidence.execution,block};
}

export async function checkReplacement(api, row, signer, tip, outerHex) {
    const reject = () => { throw new Error('Check the pending transaction, account, nonce and higher tip.'); };
    if (!row || String(api.genesisHash)!==row.genesisHash || networkFromGenesis(row.genesisHash)!=='mainnet' ||
        publicAccount(signer)!==row.signer || !['submitted','uncertain'].includes(row.stage) ||
        !hash(row.txHash) || !number(row.nonce) || !number(tip) || !number(row.tip) || BigInt(tip)<=BigInt(row.tip)) reject();
    const [account,pending]=await Promise.all([api.query.system.account(signer),api.rpc.author.pendingExtrinsics()]);
    const current=pending.find(tx=>String(tx.hash)===row.txHash);
    if (!current?.isSigned || (outerHex && current.method?.toHex() !== outerHex) || publicAccount(String(current.signer))!==row.signer || String(current.nonce)!==row.nonce ||
        String(current.tip)!==row.tip || BigInt(account.nonce)>BigInt(row.nonce)) reject();
    return {nonce:row.nonce,tip:String(tip)};
}
