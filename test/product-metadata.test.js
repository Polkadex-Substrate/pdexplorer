// The product ships its own copy of the mainnet metadata (lib/data/), because the wallet signs with it: a refreshed
// test fixture must never change what the site offers. No product file may point into test/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { register } from 'node:module';
import { snapshot } from '../lib/explorer-settings.js';
import { loadCodecs } from '../lib/offline-codecs.js';
import { loadFixture, registryFromMetadata } from './helpers/extrinsic-builders.js';
import { readRepo, stripComments } from './helpers/source.js';

const PRODUCT = 'lib/data/metadata-mainnet-394.json';
const FIELDS = ['network', 'endpoint', 'fetchedAt', 'specName', 'specVersion', 'transactionVersion', 'genesisHash', 'blockHash',
    'blockNumber', 'metadata'];
const DIGEST = '5b8017cde655c4fcc64cd63f76ff4e3915e0ae1491327ed34deed467f32b860a';
const fixture = loadFixture('metadata-mainnet-394.json');

// Any string that is a path into test/, whatever reads it: import, import(), new URL, readFile, join('..', 'test', ...).
// Whole-line comments are dropped first; anything else that looks like such a path fails loudly.
function testPaths(source) {
    const code = stripComments(source);
    return [
        ...code.matchAll(/['"`}](?:[^'"`\s{}]*\.\.\/|\.?\/)?test\/[^'"`\s]*/g),
        ...code.matchAll(/['"`}][^'"`\s{}]*\.\.\/test['"`]/g),
        ...code.matchAll(/\b(?:join|resolve)\((?:(?:[^;\n()]|\([^()\n]*\))*,\s*)?['"`]test['"`]\s*[,)]/g)
    ].map(m => m[0]);
}

test('the scan finds every form of a path into test/, and only those', () => {
    for (const planted of [
        "import f from '../test/fixtures/a.json' with {type:'json'};",
        'export * from "../test/helpers/a.js";',
        "const {default:f}=await import('../test/fixtures/a.json',{with:{type:'json'}});",
        'const f = await import(`../../test/fixtures/${name}.json`);',
        "import './test/a.js';",
        "const u = new URL('../test/fixtures/a.json', import.meta.url);",
        "readFileSync('test/fixtures/a.json', 'utf8');",
        'readFileSync(`${ROOT}/test/fixtures/a.json`);',
        "readFileSync(ROOT + '/test/fixtures/a.json');",
        "readdirSync(new URL('../test', import.meta.url));",
        "readFileSync(join(ROOT, 'test', 'fixtures', 'a.json'));",
        "readFileSync(path.join(path.dirname(file), 'test', 'a.json'));",
        "import('./data/../../test/a.js');"
    ]) assert.equal(testPaths('const a = 1;\n' + planted + '\n').length, 1, planted);
    for (const clean of [
        "// import f from '../test/fixtures/a.json';",
        "/*\n * import('../test/fixtures/a.json')\n */",
        "import f from './data/a.json';",
        "fetch('/api/latest/block'); go('contest/1'); name === 'test';",
        "Promise.resolve(env === 'test');",
        "names.join(', ') + (mode === 'test' ? 'a' : 'b');"
    ]) assert.deepEqual(testPaths(clean), [], clean);
});

test('no product file imports or reads anything in test/', () => {
    const files = ['script.js', 'server.js', 'db.js', 'email.js', 'backfill-transactions-from-events.mjs', 'migrate-add-indexes.mjs',
        ...['lib', 'payout-bot'].flatMap(dir => readdirSync(new URL('../' + dir, import.meta.url), { recursive: true })
            .filter(f => /\.[cm]?js$/.test(f)).map(f => dir + '/' + f))];
    for (const known of ['lib/explorer-settings.js', 'lib/offline-codecs.js', 'lib/rpc-direct-worker.js']) assert.ok(files.includes(known), known);
    const found = files.flatMap(f => testPaths(readRepo(f, import.meta.url)).map(path => f + ': ' + path));
    assert.deepEqual(found, []);
});

test('the product metadata file has exactly the fields the product reads, each equal to the recorded fixture', () => {
    const url = new URL('../' + PRODUCT, import.meta.url);
    assert.ok(existsSync(url), PRODUCT + ' is missing');
    const data = JSON.parse(readFileSync(url, 'utf8'));
    assert.deepEqual(Object.keys(data).sort(), [...FIELDS].sort());
    // Not deepEqual on the metadata: a failure would print 1.4 MB.
    for (const field of FIELDS) assert.ok(data[field] === fixture[field], field + ' differs from the fixture');
    assert.match(data.metadata, /^0x(?:[0-9a-f]{2})+$/);
    assert.equal(createHash('sha256').update(Buffer.from(data.metadata.slice(2), 'hex')).digest('hex'), DIGEST);
});

test('snapshot() and loadCodecs() give the recorded spec and metadata, under the pinned digest', async () => {
    const data = await snapshot();
    assert.deepEqual(Object.keys(data), ['network', 'genesisHash', 'endpoint', 'fetchedAt', 'blockNumber', 'blockHash', 'specName',
        'specVersion', 'transactionVersion', 'tokenDecimals', 'tokenSymbol', 'ss58Format', 'metadataSha256', 'metadata']);
    for (const field of FIELDS) assert.ok(data[field] === fixture[field], field + ' differs from the fixture');
    assert.equal(data.metadataSha256, DIGEST);
    const codecs = await loadCodecs();
    assert.equal(codecs.spec, fixture.specVersion);
    assert.ok(codecs.registry.metadata.toHex() === registryFromMetadata(fixture.metadata).metadata.toHex(), 'codecs decode another metadata');
    assert.equal(codecs.types.length, codecs.registry.lookup.types.length);
});

// Module hooks for this test process only: a module imported with ?change=<json> gets the metadata file it asks for with
// those fields replaced, from wherever it asks. {file} becomes the path that was loaded; {flip} is the metadata with its
// last hex digit changed. A module imported without ?change= is untouched.
register('data:text/javascript,' + encodeURIComponent(`
    export async function resolve(specifier, context, next) {
        const found = await next(specifier, context);
        const change = context.parentURL && new URL(context.parentURL).searchParams.get('change');
        if (!change || !/metadata-mainnet-394\\.json$/.test(specifier)) return found;
        const url = new URL(found.url);
        url.searchParams.set('change', change);
        return { ...found, url: url.href };
    }
    export async function load(url, context, next) {
        const change = url.startsWith('file:') && url.includes('.json?') && new URL(url).searchParams.get('change');
        if (!change) return next(url, context);
        const file = new URL(url);
        file.search = '';
        const { readFile } = await import('node:fs/promises');
        const data = JSON.parse(await readFile(file, 'utf8'));
        const flipped = data.metadata.slice(0, -1) + (data.metadata.endsWith('0') ? '1' : '0');
        for (const [field, value] of Object.entries(JSON.parse(change)))
            data[field] = value === '{file}' ? file.pathname : value === '{flip}' ? flipped : value;
        return { format: 'json', shortCircuit: true, source: JSON.stringify(data) };
    }
`));
const changed = (module, change) => import(`../lib/${module}?change=${encodeURIComponent(JSON.stringify(change))}`);

test('both modules load the product file, not the fixture', async () => {
    const own = new URL('../' + PRODUCT, import.meta.url).pathname;
    const settings = await changed('explorer-settings.js', { fetchedAt: '{file}' });
    assert.equal((await settings.snapshot()).fetchedAt, own);
    const codecs = await changed('offline-codecs.js', { specVersion: '{file}' });
    assert.equal((await codecs.loadCodecs()).spec, own);
});

// A wallet and a connected node that agree with whatever the changed file says, so only the check of the file can refuse.
function agreeing(change) {
    const sent = [], says = { ...fixture, ...change };
    const api = { genesisHash: { toHex: () => says.genesisHash },
        runtimeVersion: { specVersion: says.specVersion, transactionVersion: says.transactionVersion },
        rpc: { state: { getMetadata: { raw: async () => says.metadata } } } };
    const state = { api, address: 'alice', source: 'demo', revision: 1 };
    const sources = { read: async () => ({ accounts: [{ address: 'alice' }] }),
        metadata: () => ({ provide: async x => { sent.push(x); return true; } }) };
    return { sent, session: { current: () => ({ ...state }), sources } };
}
const flipped = fixture.metadata.slice(0, -1) + (fixture.metadata.endsWith('0') ? '1' : '0');

test('a file with an unrelated change still passes, and its metadata reaches the wallet', async () => {
    const { snapshot, updateMetadata } = await changed('explorer-settings.js', { blockNumber: 1 });
    assert.equal((await snapshot()).blockNumber, 1);
    const { sent, session } = agreeing({});
    assert.equal(await updateMetadata(session), 'accepted');
    assert.equal(sent.length, 1);
    assert.ok(sent[0].rawMetadata === fixture.metadata, 'the wallet got another metadata');
});

for (const [name, change, seen] of [
    ['metadata', { metadata: '{flip}' }, { metadata: flipped }],
    ['genesis hash', { genesisHash: '0x' + '11'.repeat(32) }],
    ['spec version', { specVersion: 395 }],
    ['transaction version', { transactionVersion: 4 }]
]) test(`a file with a changed ${name} is refused, and nothing reaches the wallet`, async () => {
    const { snapshot, updateMetadata } = await changed('explorer-settings.js', change);
    await assert.rejects(snapshot(), /^Error: Metadata verification failed\.$/);
    const { sent, session } = agreeing(seen || change);
    await assert.rejects(updateMetadata(session), /^Error: Metadata verification failed\.$/);
    assert.deepEqual(sent, []);
});
