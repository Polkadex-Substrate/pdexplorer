import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { captureMainnetCapabilities } from '../lib/capability-capture.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/metadata-mainnet-394.json', import.meta.url)));
function node(overrides = {}) {
    const calls = [];
    const answers = {
        chain_getBlockHash: fixture.genesisHash,
        chain_getFinalizedHead: fixture.blockHash,
        chain_getHeader: { number: '0x' + fixture.blockNumber.toString(16) },
        state_getRuntimeVersion: { specName: fixture.specName, specVersion: fixture.specVersion, transactionVersion: fixture.transactionVersion },
        state_getMetadata: fixture.metadata,
        ...overrides
    };
    return { calls, call: async (method, params = []) => {
        calls.push({ method, params });
        assert.ok(Object.hasOwn(answers, method), 'only expected read-only RPC calls');
        if (answers[method] instanceof Error) throw answers[method];
        return answers[method];
    } };
}
test('capture binds real metadata, runtime and provenance to one finalized mainnet block', async () => {
    const n = node();
    const got = await captureMainnetCapabilities({ call: n.call, endpoint: 'wss://rpc2.polkadex.ee', now: () => '2026-12-01T12:00:00.000Z' });
    assert.equal(got?.network, 'mainnet');
    assert.equal(got.finalized, true);
    assert.equal(got.genesisHash, fixture.genesisHash);
    assert.equal(got.blockHash, fixture.blockHash);
    assert.equal(got.blockNumber, fixture.blockNumber);
    assert.equal(got.specVersion, 394);
    assert.equal(got.transactionVersion, 3);
    assert.equal(got.endpoint, 'wss://rpc2.polkadex.ee');
    assert.equal(got.fetchedAt, '2026-12-01T12:00:00.000Z');
    assert.equal(got.metadata, fixture.metadata);
    assert.equal(got.metadataSha256, createHash('sha256').update(Buffer.from(fixture.metadata.slice(2), 'hex')).digest('hex'));
    assert.ok(got.pallets.find(p => p.name === 'Multisig').calls.includes('as_multi'));
    assert.ok(got.pallets.find(p => p.name === 'Council').storage.includes('Members'));
    assert.equal(got.pallets.some(p => p.name === 'Sudo'), false);
    assert.equal(got.pallets.some(p => p.name === 'NominationPools'), false);
    for (const { method, params } of n.calls.filter(c => /Header|RuntimeVersion|Metadata/.test(c.method))) {
        assert.deepEqual(params, [fixture.blockHash], method);
    }
    assert.deepEqual(n.calls[0], { method: 'chain_getBlockHash', params: [0] });
});
test('another chain is rejected before its metadata is accepted', async () => {
    const n = node({ chain_getBlockHash: '0x' + '11'.repeat(32) });
    await assert.rejects(() => captureMainnetCapabilities({ call: n.call }), /not Polkadex mainnet/i);
    assert.equal(n.calls.length, 1);
});
for (const [name, overrides, message] of [
    ['missing finalized head', { chain_getFinalizedHead: null }, /finalized block/i],
    ['malformed block', { chain_getHeader: { number: 'unknown' } }, /block number/i],
    ['stale node', { state_getRuntimeVersion: { specName: 'node', specVersion: 373, transactionVersion: 2 } }, /runtime/i],
    ['malformed version', { state_getRuntimeVersion: { specName: 'node', specVersion: 394 } }, /runtime/i],
    ['malformed metadata', { state_getMetadata: '0xdeadbeef' }, /metadata/i],
    ['pruned state', { state_getMetadata: new Error('State already discarded') }, /State already discarded/]
]) test(name + ' produces no usable capture', async () => {
    await assert.rejects(() => captureMainnetCapabilities({ call: node(overrides).call }), message);
});
