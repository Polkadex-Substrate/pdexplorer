import { checkRecipient } from './recipient-network.js';
import { KNOWN_GENESIS } from './fixture-name.js';

const storageKey = 'pdex.contacts.v1';
const genesisHash = Object.keys(KNOWN_GENESIS).find(hash => KNOWN_GENESIS[hash] === 'mainnet');
const header = { schemaVersion: 1, network: 'mainnet', genesisHash };
const invalid = () => { throw new Error('Invalid contacts file. Check the version, chain and fields.'); };
const record = (obj, allowed) => obj && typeof obj === 'object' && !Array.isArray(obj)
    && Object.keys(obj).every(key => allowed.includes(key));

export function contactAddress(address) {
    if (typeof address !== 'string' || address.length > 80) throw new Error('Enter a valid address.');
    const result = checkRecipient(address);
    if (result.ok) return result.address;
    if (result.reencoded) return result.reencoded;
    throw new Error('Enter a valid Polkadex address.');
}
function field(value = '', max) {
    if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]/.test(value)) invalid();
    return value.trim();
}
function normalize(row) {
    if (!record(row, ['name','address','group','tags','notes'])) invalid();
    const name = field(row.name, 64), address = contactAddress(row.address);
    if (!name) throw new Error('Enter a name.');
    if (row.address.trim() !== address) throw new Error('Use the Polkadex mainnet address. Verify it with the recipient.');
    const tags = row.tags === undefined ? [] : row.tags;
    if (!Array.isArray(tags) || tags.length > 20) invalid();
    const unique = new Map();
    for (const tag of tags) {
        const text = field(tag, 32);
        if (text.includes(',')) invalid();
        if (text && !unique.has(text.toLowerCase())) unique.set(text.toLowerCase(), text);
    }
    return { name, address, group:field(row.group, 48), tags:[...unique.values()], notes:field(row.notes, 500) };
}
function unpack(text) {
    if (typeof text !== 'string' || text.length > 2097152) invalid();
    let data;
    try { data = JSON.parse(text); } catch { invalid(); }
    if (!record(data, [...Object.keys(header),'contacts']) || Object.entries(header).some(([k,v]) => data[k] !== v)
        || !Array.isArray(data.contacts) || data.contacts.length > 1000) invalid();
    const rows = data.contacts.map(normalize);
    if (new Set(rows.map(c => c.address)).size !== rows.length) invalid();
    return rows;
}
const pack = contacts => JSON.stringify({ ...header, contacts });
export function createContacts(storage) {
    const previews = new WeakMap();
    function list() {
        let text;
        try { text = storage.getItem(storageKey); }
        catch { throw new Error('Allow local storage to use contacts.'); }
        return text === null ? [] : unpack(text);
    }
    function commit(rows) {
        if (rows.length > 1000) throw new Error('Keep up to 1,000 contacts.');
        const text = pack(rows);
        if (new TextEncoder().encode(text).length > 2097152) invalid();
        try {
            if (rows.length) storage.setItem(storageKey, text);
            else storage.removeItem(storageKey);
        } catch { throw new Error('Could not save contacts. Check local storage.'); }
    }
    function save(row, previous = null) {
        const rows = list(), address = contactAddress(row.address);
        const index = previous ? rows.findIndex(c => c.address === previous) : -1;
        if (previous && index < 0) throw new Error('Contact changed. Reload the list.');
        if (rows.some((c,i) => i !== index && c.address === address)) throw new Error('This account is already in contacts.');
        const contact = normalize(row);
        if (index < 0) rows.push(contact);
        else rows[index] = contact;
        commit(rows);
    }
    function preview(text) {
        const existing = list(), before = pack(existing);
        const contacts = new Map(existing.map(c => [c.address,c]));
        const rows = unpack(text).map(contact => {
            const local = contacts.get(contact.address);
            return { contact, local, state: !local ? 'new' : JSON.stringify(local) === JSON.stringify(contact) ? 'same' : 'conflict' };
        });
        const result = {rows};
        previews.set(result,{before,text});
        return result;
    }
    function apply(result, policy = 'keep') {
        const item = previews.get(result);
        const existing = list();
        if (!item || item.before !== pack(existing) || !['keep','replace'].includes(policy)) {
            throw new Error('Contacts changed. Preview the file again.');
        }
        const rows = new Map(existing.map(c => [c.address,c]));
        for (const entry of unpack(item.text)) {
            if (!rows.has(entry.address) || policy === 'replace') rows.set(entry.address, entry);
        }
        commit([...rows.values()]);
        previews.delete(result);
    }
    return { list, save, preview, apply,
        find(address) { const key = contactAddress(address); return list().find(c => c.address === key) || null; },
        forget(address) { const key = contactAddress(address); commit(list().filter(c => c.address !== key)); },
        backup: () => pack(list()) };
}
