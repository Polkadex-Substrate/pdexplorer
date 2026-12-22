import { u8aConcat, u8aToHex } from '@polkadot/util';
import { checkAssetFeeExtension } from './tx-extensions.js';
import { feeShortfall, transferOf } from './fee-preflight.js';

function value(raw, name, bits = 128n) {
    const s = String(raw);
    if (!/^(0|[1-9]\d{0,38})$/.test(s) || BigInt(s) >= 2n ** bits) throw new Error('Invalid ' + name + '.');
    return s;
}

function checkExtension(api) {
    if (checkAssetFeeExtension(api.registry).status !== 'ok') throw new Error('Fee assets unavailable. Use PDEX.');
}

export async function feeAssets(api, cursor) {
    checkExtension(api);
    const keys = await api.query.assetConversion.pools.keysPaged({ args: [], pageSize:65, ...(cursor ? {startKey:cursor} : {}) });
    const ids = new Set();
    for (const key of keys.slice(0,64)) {
        const [a,b] = key.args[0];
        const other = a.isNative ? b : b.isNative ? a : null;
        if (other?.isWithId) ids.add(value(other.asWithId, 'asset ID'));
    }
    return { ids:[...ids], next:keys.length > 64 ? keys[63].toHex() : null };
}

export async function signingPlan(api, address, fields) {
    const currentNonce = value(await api.rpc.system.accountNextIndex(address), 'current nonce', 32n);
    const nonce = value(fields.nonce || currentNonce, 'nonce', 32n);
    if (BigInt(nonce) < BigInt(currentNonce)) throw new Error('Nonce already used or pending. Use the next nonce.');
    const options = { nonce, tip:value(fields.tip || '0', 'tip') };
    if (fields.period) {
        if (!['32','64','128','256','512','1024','2048'].includes(fields.period)
            || BigInt(fields.period) > BigInt(String(api.consts.system.blockHashCount))) throw new Error('Choose a supported lifetime.');
        options.era = Number(fields.period);
    }
    if (fields.asset) {
        checkExtension(api);
        options.assetId = { WithId:value(fields.asset, 'asset ID') };
    }
    return { currentNonce, options };
}

export function matchesOptions(registry, payload, plan) {
    const opts = plan?.options;
    const asset = opts?.assetId ? u8aToHex(registry.createType('TAssetConversion', opts.assetId).toU8a()) : null;
    return (payload.assetId ?? null) === asset && BigInt(payload.tip) === BigInt(opts?.tip ?? 0)
        && (!opts || BigInt(payload.nonce) === BigInt(opts.nonce))
        && (!opts?.era || registry.createType('ExtrinsicEra', payload.era).asMortalEra.period.eqn(opts.era));
}

// Spec 394 uses NativeOrWithId<u128>, including in the exact-output runtime API.
// The v14 metadata does not expose api.call for this method.
async function quoteFee(api, address, id, total) {
    const r = api.registry;
    const token = variant => r.createType('TAssetConversion', variant).unwrap().toU8a();
    const args = u8aToHex(u8aConcat(token({WithId:id}), token('Native'), r.createType('u128',total).toU8a(), new Uint8Array([1])));
    const [raw, details, holding] = await Promise.all([
        api.rpc.state.call('AssetConversionApi_quote_price_tokens_for_exact_tokens',args),
        api.query.assets.asset(id), api.query.assets.account(id,address)
    ]);
    const quote = r.createType('Option<u128>',raw.toU8a(true));
    if (quote.isNone || quote.unwrap().isZero() || u8aToHex(quote.toU8a()) !== raw.toHex()) throw new Error('No liquidity for this fee. Choose another asset.');
    const asset = details.isSome && details.unwrap(), account = holding.isSome && holding.unwrap();
    if (String(asset?.status) !== 'Live' || String(account?.status) !== 'Liquid'
        || BigInt(value(account.balance,'asset balance')) < BigInt(String(quote.unwrap())) + BigInt(value(asset.minBalance,'asset minimum'))) {
        throw new Error('Insufficient transferable balance for the fee in asset #' + id + '.');
    }
    return String(quote.unwrap());
}

export async function reviewFees(api, tx, address, plan, fee, deposit) {
    const {tip,assetId} = plan.options;
    const total = value(BigInt(fee) + BigInt(tip), 'total fee');
    const native = assetId ? '0' : total;
    const transfer = transferOf(tx);
    if (!assetId || transfer || BigInt(deposit)) {
        const {data} = await api.query.system.account(address);
        if (feeShortfall({ ...transfer, fee:native, deposit, free:value(data.free,'balance'),
            reserved:value(data.reserved,'reserve'), frozen:value(data.frozen,'freeze'), ed:api.consts.balances.existentialDeposit })) {
            throw new Error('Insufficient free PDEX for the amount, fee, tip and deposit.');
        }
    }
    const quote = assetId ? await quoteFee(api,address,assetId.WithId,total) : null;
    return { currentNonce:plan.currentNonce, feeAsset:assetId ? 'Asset #' + assetId.WithId : 'PDEX', quote, total };
}
