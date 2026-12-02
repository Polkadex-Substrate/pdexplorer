import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parityReviewModels } from './helpers/parity-review-models.js';
import { loadFixture, registryFromMetadata } from './helpers/extrinsic-builders.js';
test('browser review models preserve real calls, wrapped origins and approval meaning', async () => {
    const reviews = await parityReviewModels();
    const fixture = loadFixture('metadata-mainnet-394.json'), registry = registryFromMetadata(fixture.metadata);
    assert.deepEqual(Object.keys(reviews), ['direct', 'proxy', 'multisig']);
    for (const [kind, review] of Object.entries(reviews)) {
        assert.equal(review.kind, kind);
        assert.equal(review.payload.genesisHash, fixture.genesisHash);
        assert.equal(Number(review.payload.specVersion), fixture.specVersion);
        const inner = registry.createType('Call', review.callHex), outer = registry.createType('Call', review.outerHex);
        assert.equal(inner.section, 'balances'); assert.equal(inner.method, 'transferKeepAlive');
        assert.equal(inner.args[1].toString(), '9007199254740993');
        assert.equal(outer.section, kind === 'direct' ? 'balances' : kind);
        assert.equal(review.intent, kind === 'multisig' ? 'approve' : 'execute');
        assert.equal(review.payload.method, review.outerHex);
        if (kind === 'direct') assert.equal(review.signer, review.executionAccount);
        else assert.notEqual(review.signer, review.executionAccount);
    }
});
