import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

test('retained finalized capture links the exact mainnet metadata used by the editor tests', () => {
    const url = new URL('../docs/runtime/mainnet-2026-12-02.json', import.meta.url);
    const evidence = JSON.parse(readFileSync(url));
    const fixture = JSON.parse(readFileSync(new URL(evidence.metadataFile, url)));
    assert.equal(evidence.network, 'mainnet');
    assert.equal(evidence.finalized, true);
    assert.equal(evidence.genesisHash, fixture.genesisHash);
    assert.equal(evidence.specVersion, fixture.specVersion);
    assert.equal(evidence.transactionVersion, fixture.transactionVersion);
    assert.ok(evidence.blockNumber > fixture.blockNumber);
    assert.match(evidence.blockHash, /^0x[\da-f]{64}$/);
    assert.equal(createHash('sha256').update(Buffer.from(fixture.metadata.slice(2), 'hex')).digest('hex'), evidence.metadataSha256);
    const matrix = JSON.parse(readFileSync(new URL('../docs/mainnet-parity.json', import.meta.url)));
    assert.equal(matrix.liveVerification.blockHash, evidence.blockHash);
    assert.equal(matrix.liveVerification.metadataSha256, evidence.metadataSha256);
});
