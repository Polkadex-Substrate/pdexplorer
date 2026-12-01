import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
const read = path => JSON.parse(readFileSync(new URL('../' + path, import.meta.url)));
const matrix = read('docs/mainnet-parity.json');
const upstream = read('test/snapshots/polkadot-apps-routes.json');

test('parity matrix covers every route at the pinned upstream revision, including hidden variants', () => {
    assert.deepEqual(matrix.routes.map(r => r.module).sort(), upstream.routes.map(r => r.module).sort());
    assert.equal(matrix.upstreamCommit, upstream.commit);
    for (const expected of upstream.routes) assert.equal(matrix.routes.find(r => r.module === expected.module).route, expected.name);
});
test('every parity entry has explicit status, runtime evidence, existing source paths and tracked remaining work', () => {
    const statuses = new Set(['implemented', 'partial', 'missing', 'runtime-dependent', 'product-decision']);
    assert.ok(matrix.routes.length > 0);
    for (const entry of [...matrix.routes, ...matrix.accountFeatures]) {
        assert.ok(statuses.has(entry.status), entry.name || entry.module);
        assert.ok(entry.evidence.length > 0);
        assert.ok(entry.runtime.length > 0);
        assert.ok(entry.code.length > 0);
        for (const path of entry.code) assert.ok(existsSync(new URL('../' + path, import.meta.url)), path);
        if (entry.status !== 'implemented') assert.ok(entry.issues.length > 0, entry.name || entry.module);
        for (const number of entry.issues) assert.ok(Number.isInteger(number) && number >= 116 && number <= 160);
    }
});
test('account matrix explicitly covers signing, storage, multisig, proxy, identity, recovery and local-key decisions', () => {
    const required = ['wallet-connection', 'native-transfer', 'signing-options', 'transaction-history', 'address-book',
        'multisig-discovery', 'multisig-execution', 'multisig-backup', 'proxy', 'pure-proxy', 'identity', 'sub-identities',
        'recovery-setup', 'recovery-execution', 'indices', 'local-keyring', 'offline-hardware', 'message-signing',
        'democracy-delegation', 'asset-balances'];
    assert.deepEqual(matrix.accountFeatures.map(x => x.id).sort(), required.sort());
});
test('matrix is bound to the recorded mainnet fixture, never labelled a fresh live verification', () => {
    const fixture = read('test/fixtures/metadata-mainnet-394.json');
    assert.equal(matrix.baseline?.genesisHash, fixture.genesisHash);
    assert.equal(matrix.baseline?.specVersion, fixture.specVersion);
    assert.equal(matrix.baseline?.blockHash, fixture.blockHash);
    assert.equal(matrix.baseline?.fetchedAt, fixture.fetchedAt);
    assert.equal(matrix.baseline?.source, 'recorded-fixture');
});
