import { test } from 'node:test';
import assert from 'node:assert/strict';
import { u8aToHex } from '@polkadot/util';
import { encodeAddress } from '@polkadot/util-crypto';
import { loadFixture, registryFromMetadata } from './helpers/extrinsic-builders.js';
import { SCALE_LIMITS, scaleCalls, scaleType, scaleDefault, encodeScaleValue, encodeScaleCall } from '../lib/scale-params.js';

const fixture = loadFixture('metadata-mainnet-394.json');
const registry = registryFromMetadata(fixture.metadata);
const who = '0x' + '11'.repeat(32);
const address = { variant: 'Id', value: who };
function call(pallet, method) {
    const p = registry.metadata.pallets.find(p => p.name.toString() === pallet);
    const c = registry.lookup.getSiType(p.calls.unwrap().type).def.asVariant.variants.find(c => c.name.toString() === method);
    return { pallet, method, index: [p.index.toNumber(), c.index.toNumber()], fields: c.fields.map(f => ({ name: f.name.unwrap().toString(), type: f.type.toNumber() })) };
}
const transfer = call('Balances', 'transfer_keep_alive');
const typeOf = (c, name) => c.fields.find(f => f.name === name).type;
const realCall = (c, args) => registry.createType('Call', { callIndex: c.index, args });
const hex = (type, value) => u8aToHex(registry.createType(registry.createLookupType(type), value).toU8a());

test('call catalog exposes names, indices and portable argument types from mainnet metadata', () => {
    const calls = scaleCalls(registry);
    const got = calls.find(c => c.pallet === 'Balances' && c.method === 'transfer_keep_alive');
    assert.ok(got, 'transfer call must be discoverable');
    assert.deepEqual(got.index, transfer.index);
    assert.deepEqual(got.fields.map(f => ({ name: f.name, type: f.type })), transfer.fields);
    assert.ok(calls.some(c => c.pallet === 'Assets' && c.method === 'transfer'));
});
test('schemas distinguish compact integers, variants, options, structs, tuples, bytes and nested calls', () => {
    const ms = call('Multisig', 'as_multi');
    assert.equal(scaleType(registry, typeOf(transfer, 'value'))?.kind, 'compact');
    assert.equal(scaleType(registry, typeOf(transfer, 'dest'))?.kind, 'enum');
    assert.equal(scaleType(registry, typeOf(ms, 'maybe_timepoint'))?.kind, 'option');
    assert.equal(scaleType(registry, typeOf(ms, 'max_weight'))?.kind, 'struct');
    assert.equal(scaleType(registry, typeOf(ms, 'call'))?.kind, 'call');
    assert.equal(scaleType(registry, typeOf(call('System', 'remark'), 'remark'))?.kind, 'bytes');
    const tuple = registry.lookup.types.find(t => t.type.def.isTuple && t.type.def.asTuple.length === 2);
    assert.equal(scaleType(registry, tuple.id)?.kind, 'tuple');
});
test('u128 values above Number.MAX_SAFE_INTEGER encode without rounding and round-trip', () => {
    const value = '340282366920938463463374607431768211455';
    const result = encodeScaleCall(registry, { pallet: 'Balances', method: 'transfer_keep_alive', args: { dest: address, value } });
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.equal(result.hex, realCall(transfer, { dest: { Id: who }, value }).toHex());
    const decoded = registry.createType('Call', result.hex);
    assert.equal(decoded.args[1].toString(), value);
    assert.equal(u8aToHex(decoded.toU8a()), result.hex);
});
test('field errors reject rounded numbers, decimals, scientific notation, negatives and overflow', () => {
    const type = typeOf(transfer, 'value');
    for (const value of [9007199254740992, '1.5', '1e9', '-1', '340282366920938463463374607431768211456', '']) {
        const result = encodeScaleValue(registry, type, value, { path: 'amount' });
        assert.equal(result.ok, false, String(value));
        assert.equal(result.errors[0]?.path, 'amount');
        assert.ok(result.errors[0]?.message);
    }
});
test('text and hex bytes are explicit and do not interpret a text prefix as hex', () => {
    const c = call('System', 'remark'), type = typeOf(c, 'remark');
    assert.equal(encodeScaleValue(registry, type, { mode: 'text', value: '0x41' }).hex, hex(type, u8aToHex(new TextEncoder().encode('0x41'))));
    assert.equal(encodeScaleValue(registry, type, { mode: 'hex', value: '0x41' }).hex, hex(type, '0x41'));
    for (const value of [{ mode: 'hex', value: '0x1' }, { mode: 'hex', value: 'wat' }, '0x41']) {
        assert.equal(encodeScaleValue(registry, type, value).ok, false);
    }
});
test('AccountId supports equivalent SS58 and public-key hex; rejects malformed addresses', () => {
    const vec = scaleType(registry, typeOf(call('Multisig', 'as_multi'), 'other_signatories'));
    assert.equal(vec?.kind, 'vec');
    assert.equal(scaleType(registry, vec.inner).kind, 'account');
    for (const prefix of [0, 42, 88]) assert.equal(encodeScaleValue(registry, vec.inner, encodeAddress(who, prefix)).hex, who);
    assert.equal(encodeScaleValue(registry, vec.inner, who).hex, who);
    assert.equal(encodeScaleValue(registry, vec.inner, 'not-an-address').ok, false);
});
test('Option distinguishes None from Some(0), and structured fields retain exact values', () => {
    const c = call('Multisig', 'as_multi');
    const type = typeOf(c, 'maybe_timepoint');
    assert.equal(encodeScaleValue(registry, type, { some: false }).hex, hex(type, null));
    assert.equal(encodeScaleValue(registry, type, { some: true, value: { height: '0', index: '0' } }).hex, hex(type, { height: 0, index: 0 }));
    const weight = typeOf(c, 'max_weight');
    const result = encodeScaleValue(registry, weight, { ref_time: '18446744073709551615', proof_size: '0' });
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.equal(result.hex, hex(weight, { refTime: '18446744073709551615', proofSize: '0' }));
});
test('vectors and nested RuntimeCalls encode a batch of independently verified real calls', () => {
    const inner = { pallet: 'Balances', method: 'transfer_keep_alive', args: { dest: address, value: '9007199254740993' } };
    const remark = { pallet: 'System', method: 'remark', args: { remark: { mode: 'text', value: 'hello' } } };
    const batch = call('Utility', 'batch_all');
    const got = encodeScaleCall(registry, { pallet: 'Utility', method: 'batch_all', args: { calls: [inner, remark] } });
    assert.equal(got.ok, true, JSON.stringify(got.errors));
    const expected = realCall(batch, { calls: [realCall(transfer, { dest: { Id: who }, value: '9007199254740993' }), realCall(call('System', 'remark'), { remark: u8aToHex(new TextEncoder().encode('hello')) })] });
    assert.equal(got.hex, expected.toHex());
});
test('asset calls use the same lossless editors; unknown fields and calls cannot silently reuse a draft', () => {
    const c = call('Assets', 'transfer_keep_alive');
    const args = { id: '9007199254740993', target: address, amount: '7' };
    const got = encodeScaleCall(registry, { pallet: c.pallet, method: c.method, args });
    assert.equal(got.ok, true, JSON.stringify(got.errors));
    assert.equal(got.hex, realCall(c, { ...args, target: { Id: who } }).toHex());
    assert.equal(encodeScaleCall(registry, { pallet: 'Assets', method: 'missing', args }).ok, false);
    assert.equal(encodeScaleCall(registry, { pallet: 'Balances', method: 'transfer_keep_alive', args }).ok, false);
});
test('invalid nested arguments report the exact field and bounded work rejects excessive vectors', () => {
    const got = encodeScaleCall(registry, { pallet: 'Utility', method: 'batch_all', args: { calls: [{ pallet: 'Balances', method: 'transfer_keep_alive', args: { dest: address, value: 'oops' } }] } });
    assert.equal(got.ok, false);
    assert.equal(got.errors[0]?.path, 'args.calls[0].args.value');
    const long = encodeScaleCall(registry, { pallet: 'Utility', method: 'batch_all', args: { calls: Array(65).fill({ pallet: 'System', method: 'remark', args: { remark: { mode: 'hex', value: '0x' } } }) } });
    assert.equal(long.ok, false);
    assert.match(long.errors[0]?.message || '', /64|limit/i);
});
test('defaults never invent a payable amount or account and do not recursively expand RuntimeCall', () => {
    assert.equal(scaleDefault(registry, typeOf(transfer, 'value')), '');
    assert.equal(scaleDefault(registry, typeOf(call('Multisig', 'as_multi'), 'call')), null);
    assert.deepEqual(scaleDefault(registry, typeOf(call('Utility', 'batch_all'), 'calls')), []);
});
test('named schemas use readable type names instead of dumping a large JSON definition into a label', () => {
    assert.equal(scaleType(registry, typeOf(call('Multisig', 'as_multi'), 'max_weight')).label, 'Weight');
    assert.equal(scaleType(registry, typeOf(call('Identity', 'set_identity'), 'info')).label, 'IdentityInfo');
});

function portable(types) {
    const r = registryFromMetadata(fixture.metadata), existing = r.lookup.types.toJSON();
    const first = Math.max(...existing.map(t => t.id)) + 1;
    r.setLookup(r.createType('PortableRegistry', { types: [...existing, ...types.map((def, id) => ({ id: first + id, type: { path: [], params: [],
        def: def.array ? { array: { ...def.array, type: first + def.array.type } } : def, docs: [] } }))] }));
    return { r, first };
}
test('defaults bound the expansion of nested fixed arrays before mounting controls', () => {
    const { r, first } = portable([{ primitive: 'U16' }, ...Array.from({ length: 4 }, (_, i) => ({ array: { len: 8, type: i } }))]);
    const value = scaleDefault(r, first + 4);
    const size = v => v === null ? 0 : Array.isArray(v) ? 1 + v.reduce((n, x) => n + size(x), 0) : 1;
    assert.ok(size(value) <= SCALE_LIMITS.nodes, 'default expansion respects the shared node budget');
});
test('Unicode scalar chars use u32 SCALE and reject lone surrogates or multiple characters', () => {
    const { r, first } = portable([{ primitive: 'Char' }]);
    for (const char of ['A', '🚀']) {
        const result = encodeScaleValue(r, first, char);
        assert.equal(result.ok, true, JSON.stringify(result.errors));
        assert.equal(result.hex, u8aToHex(r.createType('u32', char.codePointAt(0)).toU8a()));
    }
    for (const bad of ['', 'ab', String.fromCharCode(0xd800)]) assert.equal(encodeScaleValue(r, first, bad).ok, false);
});
