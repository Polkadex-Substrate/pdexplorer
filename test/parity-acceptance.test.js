import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { validateAcceptance } from '../tools/lib/parity-acceptance.mjs';
const root = new URL('../', import.meta.url);
const fixture = 'test/fixtures/metadata-mainnet-394.json';
const recorded = JSON.parse(readFileSync(new URL(fixture, root)));
const sha = createHash('sha256').update(Buffer.from(recorded.metadata.slice(2), 'hex')).digest('hex');
const commit = 'a'.repeat(40);
function setup() {
    const matrix = { baseline: { fixture, genesisHash: recorded.genesisHash, specVersion: 394 },
        routes: [{ module: 'extrinsics', status: 'partial', issues: [120] }], accountFeatures: [] };
    const manifest = { schemaVersion: 1, baseline: { ...matrix.baseline, metadataSha256: sha },
        features: [{ id: 'route:extrinsics', status: 'partial', issues: [120], coverage: 'foundation', workflows: ['review'] }],
        workflows: [{ id: 'review', delivery: 'foundation', features: ['route:extrinsics'], fixture,
            tests: ['test/reviewed-call-submit.test.js'], browserTests: ['e2e/parity.spec.js'], signing: true,
            origins: ['direct','proxy','multisig'], wallets: ['injected','walletconnect'],
            scenarios: ['account-change','runtime-change','rejection','failure','finality','approval-not-execution'] }] };
    return { matrix, manifest, root, commit };
}
const errors = input => validateAcceptance(input).join('\n');
test('a complete foundation contract is valid without claiming public parity', () => {
    assert.deepEqual(validateAcceptance(setup()), []);
});
test('omitted, duplicate and stale feature rows cannot silently leave the checklist', () => {
    for (const change of [x => x.manifest.features.pop(), x => x.manifest.features.push(x.manifest.features[0]),
        x => x.manifest.features[0].status = 'implemented', x => x.manifest.features[0].issues = []]) {
        const x=setup();change(x);assert.match(errors(x), /feature|status|issues/i);
    }
});
test('newly implemented features require a public workflow, never a foundation or legacy exemption', () => {
    for (const coverage of ['foundation','legacy','pending']) {
        const x=setup();x.matrix.routes[0].status='implemented';x.manifest.features[0].status='implemented';
        x.manifest.features[0].coverage=coverage;assert.match(errors(x), /public|implemented|legacy/i);
    }
});
test('fixture identity and metadata bytes must match PAR-01', () => {
    for (const field of ['fixture','genesisHash','specVersion','metadataSha256']) {
        const x=setup();x.manifest.baseline[field]='changed';assert.match(errors(x), /baseline|fixture|metadata/i);
    }
});
test('workflows need executable tests, fixture files and reciprocal feature links', () => {
    for (const change of [w=>w.tests=[], w=>w.browserTests=[], w=>w.tests=['missing.test.js'],
        w=>w.tests=['../package.json'], w=>w.fixture='missing.json', w=>w.features=['route:unknown']]) {
        const x=setup();change(x.manifest.workflows[0]);assert.match(errors(x), /workflow|test|fixture|feature|path/i);
    }
});
test('signing acceptance cannot omit an origin, wallet or failure/race outcome', () => {
    for (const field of ['origins','wallets','scenarios']) {
        const x=setup();x.manifest.workflows[0][field].pop();assert.match(errors(x), /origins|wallets|scenarios/);
    }
});
function release() {
    const x=setup();
    x.evidence={ commit, checks: Object.fromEntries(['tests','build','mutation','desktop-chromium','desktop-firefox','mobile-webkit',
        'keyboard','screen-reader','phone','nova'].map(k=>[k,{status:'passed',evidence:'https://example.test/report'}])),
        workflows:['review'], unresolved:['route:extrinsics'] };
    return x;
}
test('release evidence is tied to this commit and includes all automated and manual checks', () => {
    assert.deepEqual(validateAcceptance(release()),[]);
    for (const key of Object.keys(release().evidence.checks)) {
        const x=release();x.evidence.checks[key].status='pending';assert.match(errors(x),new RegExp(key));
    }
    const x=release();x.evidence.commit='b'.repeat(40);assert.match(errors(x),/commit/);
});
test('release evidence cannot omit a workflow, reference or unresolved scope', () => {
    for (const change of [e=>e.workflows=[], e=>e.unresolved=[], e=>e.checks.build.evidence='', e=>delete e.checks.tests]) {
        const x=release();change(x.evidence);assert.notEqual(errors(x),'');
    }
});

test('malformed manifests fail closed with diagnostics', () => {
    for (const manifest of [null, {}, {schemaVersion: 9}, {...setup().manifest, workflows: null}]) {
        const x = setup(); x.manifest = manifest;
        assert.notEqual(errors(x), '');
    }
});
test('browser evidence must reference browser specs, not DOM unit tests', () => {
    const x = setup(); x.manifest.workflows[0].browserTests = ['test/call-review-view.test.js'];
    assert.match(errors(x), /browser/i);
});
test('reciprocal workflow links and unique ids are required', () => {
    for (const change of [x => x.manifest.features[0].workflows = [],
        x => x.manifest.workflows.push(x.manifest.workflows[0]),
        x => x.manifest.features[0].workflows = ['absent']]) {
        const x = setup(); change(x); assert.match(errors(x), /workflow|link|duplicate/i);
    }
});
test('a public workflow must back a newly implemented feature', () => {
    const x = setup(); x.matrix.routes[0].status = 'implemented';
    Object.assign(x.manifest.features[0], {status: 'implemented', coverage: 'public'});
    assert.match(errors(x), /public/i);
    x.manifest.workflows[0].delivery = 'public';
    assert.equal(errors(x), '');
});

test('the committed checklist covers the actual PAR-01 inventory', () => {
    const read = path => JSON.parse(readFileSync(new URL(path, root)));
    assert.deepEqual(validateAcceptance({ root, matrix: read('docs/mainnet-parity.json'), manifest: read('docs/parity-acceptance.json') }), []);
});

test('accepted Settings workflow remains implemented with reciprocal public browser coverage', () => {
    const read = path => JSON.parse(readFileSync(new URL(path, root)));
    const settings = read('docs/mainnet-parity.json').routes.find(row => row.module === 'settings');
    const manifest = read('docs/parity-acceptance.json');
    const feature = manifest.features.find(row => row.id === 'route:settings');
    assert.equal(settings.status, 'implemented');
    assert.equal(feature.status, 'implemented');
    assert.equal(feature.coverage, 'public');
    const workflow = manifest.workflows.find(row => row.id === 'settings');
    assert.ok(feature.workflows.includes(workflow?.id));
    assert.ok(workflow.features.includes(feature.id));
    for (const path of ['test/explorer-settings.test.js', 'test/parity-language.test.js']) {
        assert.ok(workflow.tests.includes(path), path);
    }
    for (const path of ['e2e/settings.spec.js', 'e2e/parity.spec.js']) {
        assert.ok(workflow.browserTests.includes(path), path);
    }
    assert.equal(workflow.signing, false);
});
