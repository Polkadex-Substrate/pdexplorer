import { decodeMultisigCall, pendingMultisig } from './multisig.js';
import { checkedWallet } from './multisig-backup.js';
import { decodeRaw, liveRuntime, rawIdentity } from './raw-decoder.js';

const changed = () => { throw new Error('The draft, runtime or pending transaction changed. Check the wallet and call again.'); };
const matches = (expected,actual) => expected === null ? actual === null :
    actual && Object.keys(expected).length === Object.keys(actual).length &&
    Object.entries(expected).every(([key,value])=>value===actual[key]);
const reference = pending => pending ? {...pending.when,depositor:pending.depositor} : null;

async function read(api, wallet, callHex) {
    const {callHash}=decodeMultisigCall(api,callHex);
    const {runtime,call}=decodeRaw(liveRuntime(api),'call',callHex);
    const row = wallet.threshold === 1 ? null :
        pendingMultisig(await api.query.multisig.multisigs(wallet.address,callHash));
    if (!matches(runtime,rawIdentity(liveRuntime(api)))) changed();
    return {call,record:{schemaVersion:1,kind:'multisig-draft',runtime,wallet,callHex,callHash,pending:reference(row)}};
}
export async function makeDraft(api, wallet, callHex) {
    const {record}=await read(api,checkedWallet(wallet),callHex);
    return JSON.stringify(record,null,2);
}
export async function openDraft(api, selected, text) {
    if(typeof text!=='string'||text.length>300000)changed();
    let input;
    try{ input=JSON.parse(text); }catch{changed();}
    const wallet=checkedWallet(selected);
    if(!input || typeof input!=='object' || checkedWallet(input.wallet).address!==wallet.address)changed();
    const {call,record}=await read(api,wallet,input.callHex);
    if(Object.keys(input).length!==Object.keys(record).length ||
        ['schemaVersion','kind','callHash','callHex'].some(k=>record[k]!==input[k]) ||
        !matches(record.runtime,input.runtime) || !matches(record.pending,input.pending))changed();
    return {...record,call,mode:record.pending?'approve':'initiate'};
}
export function verifyDraft(api,draft,prepared) {
    if(!matches(draft.runtime,rawIdentity(liveRuntime(api))) ||
        draft.wallet.address!==prepared.multisig.address || draft.callHash!==prepared.callHash ||
        draft.callHex!==prepared.callHex || !matches(draft.pending,reference(prepared.pending)))changed();
}
