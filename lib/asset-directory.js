import { decodeAddress, encodeAddress } from '@polkadot/util-crypto';

const pageSize = 12;
function units(value, label = 'quantity') {
    if (!/^\d{1,39}$/.test(String(value)) || BigInt(String(value)) >= 2n ** 128n) throw new Error('Invalid asset ' + label + '.');
    return String(BigInt(String(value)));
}
export function assetAddress(address) {
    try {
        const key = decodeAddress(String(address).trim());
        if (key.length === 32) return encodeAddress(key, 88);
    } catch { /* Show the same actionable error for any invalid account. */ }
    throw new Error('Enter a valid account address.');
}
function label(bytes) {
    if (!bytes) return null;
    try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.toU8a ? bytes.toU8a(true) : bytes).trim();
        return /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(text) ? null : text || null;
    } catch { return null; }
}
export function assetAmount(raw, decimals) {
    if (raw == null) return 'Unavailable';
    if (decimals === null) return raw + ' raw';
    if (!decimals) return raw;
    const padded = raw.padStart(decimals + 1, '0');
    const fraction = padded.slice(-decimals).replace(/0+$/, '');
    return padded.slice(0, -decimals) + (fraction ? '.' + fraction : '');
}
async function describe(q, pallet, id, details, address) {
    // AssetMetadata uses ValueQuery. The decoded default is not evidence of zero decimals.
    const [size, holding] = await Promise.all([q.metadata.size(id), address ? q.account(id, address) : null]);
    const meta = Number(size) > 0 ? await q.metadata(id) : null;
    const precision = Number(meta?.decimals);
    const decimals = Number.isInteger(precision) && precision >= 0 && precision <= 255 ? precision : null;
    const status = String(details.status);
    const minimum = units(details.minBalance);
    const team = Object.fromEntries(['owner','issuer','admin','freezer'].map(k => [k, assetAddress(details[k])]));
    const record = holding && !holding.isNone ? holding.unwrap() : null;
    const accountStatus = record ? String(record.status) : address ? 'No account' : null;
    const balance = record ? units(record.balance) : address ? '0' : null;
    // Spec 394 exposes account status, but no per-account holds ledger for these instances.
    let transferable = null;
    if (address) {
        if (!record || ['Frozen','Destroying'].includes(status) || ['Frozen','Blocked'].includes(accountStatus)) transferable = '0';
        else if (status === 'Live' && accountStatus === 'Liquid') {
            const remaining = BigInt(balance) - BigInt(minimum);
            transferable = remaining > 0n ? String(remaining) : '0';
        }
    }
    return { pallet, id, team, status, minimum, supply: units(details.supply), decimals,
        name: label(meta?.name), symbol: label(meta?.symbol), address, accountStatus,
        holds: null, balance, transferable, amount: assetAmount(balance, decimals) };
}

export async function assetPage(api, { pallet = 'assets', address, id, block, cursor } = {}) {
    if (!['assets','poolAssets'].includes(pallet)) throw new Error('Unknown asset instance.');
    if (id != null) id = units(id, 'ID');
    if (address) address = assetAddress(address);
    block ??= await api.rpc.chain.getFinalizedHead();
    const q = (await api.at(block)).query[pallet];
    if (!q?.asset?.entriesPaged || !q.metadata?.size || !q.account) throw new Error('This asset instance is unavailable.');
    const entries = id != null
        ? [[{ args: [id] }, await q.asset(id)]]
        : await q.asset.entriesPaged({ args: [], pageSize: pageSize + 1, ...(cursor ? { startKey: cursor } : {}) });
    const next = entries.length > pageSize ? entries[pageSize - 1][0].toHex() : null;
    const rows = await Promise.all(entries.slice(0, pageSize).filter(([, value]) => !value.isNone)
        .map(([key, value]) => describe(q, pallet, units(key.args[0], 'ID'), value.unwrap(), address)));
    return { block, next, rows };
}
