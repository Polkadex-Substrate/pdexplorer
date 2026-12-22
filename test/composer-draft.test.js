import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadFixture, registryFromMetadata } from './helpers/extrinsic-builders.js';
import { encodeScaleCall } from '../lib/scale-params.js';
import { readCallDraft, shareCall, restoreCall } from '../lib/composer-draft.js';
const fixture = loadFixture('metadata-mainnet-394.json');
const registry = registryFromMetadata(fixture.metadata);
const ctx = { registry, genesisHash: fixture.genesisHash, specVersion: 394, transactionVersion: 3,
    address: 'private-signer', source: 'private-wallet', origin: { name: 'private-label' } };
const transfer = { pallet: 'Balances', method: 'transfer_keep_alive', args: {
    dest: { variant: 'Id', value: '0x' + '34'.repeat(32) }, value: '99999999999999999999999999' } };
const remark = { pallet: 'System', method: 'remark', args: { remark: {mode:'hex',value:'0x1234'} } };
for (const call of [transfer, remark, { pallet: 'Utility', method: 'batch_all', args: { calls: [transfer, remark] } }]) {
    test('editable byte-exact draft and isolated link for ' + call.pallet, () => {
        const hex = encodeScaleCall(registry, call).hex;
        assert.ok(hex);
        assert.deepEqual(readCallDraft(registry, hex), call);
        const fragment = shareCall(ctx, hex);
        assert.match(fragment, /^#call=/);
        assert.doesNotMatch(fragment, /private/);
        assert.deepEqual(restoreCall(ctx, fragment), call);
        assert.throws(() => restoreCall({ ...ctx, specVersion: 395 }, fragment), /runtime/i);
        assert.throws(() => restoreCall({ ...ctx, genesisHash: '0x' + 'ab'.repeat(32) }, fragment), /runtime/i);
        assert.throws(() => restoreCall(ctx, fragment + '&sign=1'));
        assert.throws(() => readCallDraft(registry, hex + '00'));
        assert.throws(() => readCallDraft(registry, hex.slice(0, -2)));
    });
}
test('malformed, excessive or noncanonical inputs cannot become drafts', () => {
    for (const bad of ['0x0000fd00', '0xffff', '0x0000' + '00'.repeat(65537), '0x0000ff', '0x', '0x0000000']) {
        assert.throws(() => readCallDraft(registry, bad));
    }
});
