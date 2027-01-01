// Answers of /api/extrinsic/:block/:txHash for tests, built the way the server
// builds them: real calls and events of the mainnet runtime, through
// lib/call-tree.js and lib/tx-answer.js. Accounts are filler bytes.
import { decorateExtrinsics } from '@polkadot/types/metadata/decorate';
import { encodeAddress } from '@polkadot/util-crypto';
import { registryFromMetadata, loadFixture } from './extrinsic-builders.js';
import { callToTree, eventToTree } from '../../lib/call-tree.js';
import { errorsOf } from '../../lib/tx-answer.js';

export const registry = registryFromMetadata(loadFixture('metadata-mainnet-394.json').metadata);
registry.setChainProperties(registry.createType('ChainProperties', { ss58Format: 88, tokenDecimals: 12, tokenSymbol: 'PDEX' }));
export const ex = decorateExtrinsics(registry, registry.metadata, 15);

const account = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
export const [ALICE, BOB, CAROL, VAULT, TREASURY, AUTHOR] = [1, 2, 3, 4, 5, 6].map(account);
export const PDEX = 10n ** 12n;
export const FEE = 15008157000n;
export const HASH = '0x' + 'ab12'.repeat(16);

// A real event: encoded as the chain writes it, then decoded.
export function event(section, method, ...data) {
    const pallet = registry.metadata.pallets.find(p => p.name.toString().toLowerCase() === section.toLowerCase());
    const variant = registry.lookup.getSiType(pallet.events.unwrap().type).def.asVariant.variants.find(v => v.name.toString() === method);
    const bytes = variant.fields.flatMap((f, i) => [...registry.createType(registry.createLookupType(f.type), data[i]).toU8a()]);
    return registry.createType('Event', new Uint8Array([pallet.index.toNumber(), variant.index.toNumber(), ...bytes]));
}
// The error of a pallet by its name.
export function moduleError(section, name) {
    const pallet = registry.metadata.pallets.find(p => p.name.toString().toLowerCase() === section.toLowerCase());
    const at = registry.lookup.getSiType(pallet.errors.unwrap().type).def.asVariant.variants.find(v => v.name.toString() === name).index.toNumber();
    return { Module: { index: pallet.index.toNumber(), error: new Uint8Array([at, 0, 0, 0]) } };
}
const INFO = { weight: { refTime: 1, proofSize: 1 }, class: 'Normal', paysFee: 'Yes' };
export const moved = (from, to, planck) => event('balances', 'Transfer', from, to, planck);
export const ran = () => event('utility', 'ItemCompleted');
export const itemFailed = (error) => event('utility', 'ItemFailed', error);
export const stopped = (index, error) => event('utility', 'BatchInterrupted', index, error);
export const batchDone = () => event('utility', 'BatchCompleted');
export const proxied = (result = { Ok: null }) => event('proxy', 'ProxyExecuted', result);
export const multisigRan = (result = { Ok: null }, who = ALICE) => event('multisig', 'MultisigExecuted', who, { height: 1, index: 1 }, VAULT, '0x' + '11'.repeat(32), result);
export const feePaid = (who, fee = FEE, tip = 0n) => event('transactionPayment', 'TransactionFeePaid', who, fee, tip);

// The events of a transaction: the fee is taken first and shared out last, then the result.
export function eventsOf(inner, { signer = ALICE, fee = FEE, tip = 0n, error = null, share } = {}) {
    const before = signer && fee !== null ? [event('balances', 'Withdraw', signer, fee)] : [];
    const after = signer && fee !== null ? [...(share || [event('balances', 'Deposit', TREASURY, fee * 8n / 10n), event('balances', 'Deposit', AUTHOR, fee - fee * 8n / 10n)]), feePaid(signer, fee, tip)] : [];
    return [...before, ...inner, ...after, error ? event('system', 'ExtrinsicFailed', error, INFO) : event('system', 'ExtrinsicSuccess', INFO)];
}

export function answer(call, events, over = {}) {
    const signer = 'from' in over ? over.from : ALICE;
    const { assets, ...rest } = over;
    const tree = callToTree(registry.createType('Call', call.toHex()));
    const eventTrees = events.map(e => eventToTree(e));
    if (assets) for (const t of [tree, ...eventTrees]) t.assets = assets;
    const errors = errorsOf(events);
    return {
        hash: HASH, block: 13796737, correctedFrom: null, time: Date.UTC(2027, 0, 1, 7, 3, 12), event: `${tree.section} -> ${tree.method}`,
        from: signer, to: null, amount: null, status: events.some(e => e.method === 'ExtrinsicFailed') ? 'failed' : 'success',
        extrinsic: { nonce: '1,234' }, events: events.map(e => e.toHuman()), call: tree, eventTrees, finalized: true, ...(errors ? { errors } : {}), ...rest
    };
}
