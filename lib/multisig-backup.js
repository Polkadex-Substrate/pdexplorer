import { normalizeMultisig, MULTISIG_STORAGE_KEY } from './multisig.js';
import { KNOWN_GENESIS } from './fixture-name.js';

const genesisHash = Object.keys(KNOWN_GENESIS).find(key => KNOWN_GENESIS[key] === 'mainnet');
const header = {schemaVersion:1, kind:'multisig-wallets', genesisHash};
const plans = new WeakMap();
function invalid() { throw new Error('Choose a valid mainnet multisig backup.'); }
function fields(value, keys) {
    return value && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value,k));
}
export function checkedWallet(input) {
    if (!fields(input,['address','signers','threshold','name']) || !Array.isArray(input.signers)
        || typeof input.name !== 'string' || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(input.name)) invalid();
    const wallet = normalizeMultisig(input);
    if (wallet.address !== input.address || wallet.threshold !== input.threshold || wallet.name !== input.name ||
        wallet.signers.some((a,i)=>a!==input.signers[i])) invalid();
    return wallet;
}
function wallets(values) {
    if (!Array.isArray(values) || values.length > 200) invalid();
    const rows = values.map(checkedWallet);
    if (new Set(rows.map(w=>w.address)).size !== rows.length) invalid();
    return rows;
}
function saved(storage) {
    try { return wallets(JSON.parse(storage.getItem(MULTISIG_STORAGE_KEY) ?? '[]')); }
    catch { throw new Error('Multisig storage is unreadable. Your wallets were left unchanged.'); }
}
export function backupWallets(storage) {
    return JSON.stringify({...header,wallets:saved(storage)},null,2);
}
export function previewWallets(storage,text) {
    if (typeof text !== 'string' || text.length > 2_000_000) invalid();
    let input;
    try { input = JSON.parse(text); } catch { invalid(); }
    if (!fields(input,[...Object.keys(header),'wallets']) || Object.entries(header).some(([k,v])=>input[k]!==v)) invalid();
    const source = wallets(input.wallets);
    const existing = saved(storage), byAddress = new Map(existing.map(w=>[w.address,w]));
    const rows = source.map(wallet=>{
        const local = byAddress.get(wallet.address);
        return {wallet,localName:local?.name,status:!local?'new':local.name === wallet.name?'duplicate':'conflict'};
    });
    if (existing.length + rows.filter(r=>r.status==='new').length > 200) invalid();
    const preview = {rows};
    plans.set(preview,{before:JSON.stringify(existing),text});
    return preview;
}
export function applyWallets(storage, preview, replaceNames=[]) {
    const plan = plans.get(preview);
    const current = saved(storage);
    if (!plan || plan.before !== JSON.stringify(current)) throw new Error('Saved wallets changed. Preview again.');
    const fresh = previewWallets(storage,plan.text);
    const next = new Map(current.map(w=>[w.address,w]));
    for (const {wallet,status} of fresh.rows) {
        if (status==='new' || (status==='conflict' && replaceNames.includes(wallet.address))) next.set(wallet.address,wallet);
    }
    const result = JSON.stringify([...next.values()]);
    if (result !== plan.before) {
        try { storage.setItem(MULTISIG_STORAGE_KEY,result); }
        catch { throw new Error('Could not save wallets. Check site storage.'); }
    }
    plans.delete(preview);
}
