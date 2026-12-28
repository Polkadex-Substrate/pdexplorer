// The HASHED table of test/wp3-freeze.test.js also holds four signing files (issue #290).
// This file reads that table as text and holds no hash itself: an approved change of a signing
// file edits the table only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const ADDED = ['lib/wallet-sources.js', 'lib/signer-tracking.js', 'lib/wallet-session.js', 'lib/tx-status.js'];
const BEFORE = [
    'lib/validator-setup-steps.js', 'lib/validator-setup.js', 'lib/validator-setup-chain.js',
    'lib/validator-manage.js', 'lib/validator-manage-chain.js', 'lib/validator-delegate.js',
    'lib/validator-delegate-chain.js', 'lib/tx-submit.js', 'lib/fee-preflight.js'
];

const read = (path) => readFileSync(new URL('../' + path, import.meta.url));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// The entries as [path, hash] pairs, so a path listed twice is seen. Each line of the table must be
// an entry, a // comment or blank: anything else fails here and is never skipped.
function parseTable(source) {
    const tables = [...source.matchAll(/^const HASHED = \{\n([\s\S]*?)^\};$/gm)];
    assert.equal(tables.length, 1, `expected one HASHED table in test/wp3-freeze.test.js, found ${tables.length}`);
    const entries = [];
    for (const line of tables[0][1].split('\n')) {
        if (/^\s*(\/\/.*)?$/.test(line)) continue;
        const m = line.match(/^\s*'([^']+)': '([0-9a-f]{64})',?\s*(\/\/.*)?$/);
        assert.ok(m, `cannot read this line of the HASHED table: ${line}`);
        entries.push([m[1], m[2]]);
    }
    assert.ok(entries.length > 0, 'the HASHED table in test/wp3-freeze.test.js is empty');
    return entries;
}
const table = () => parseTable(read('test/wp3-freeze.test.js').toString('utf8'));

function recordedHash(file) {
    const found = table().filter(([path]) => path === file);
    assert.equal(found.length, 1, `${file} must be in the HASHED table of test/wp3-freeze.test.js once, found ${found.length}`);
    return found[0][1];
}

for (const file of ADDED) {
    test(`${file} is listed once, with the hash of its bytes now`, () => {
        assert.equal(recordedHash(file), sha256(read(file)), `${file} is not the file the table records`);
    });
    test(`a one byte change of ${file} is not accepted`, () => {
        const want = recordedHash(file);
        const bytes = read(file);
        assert.ok(bytes.length > 0, `${file} is empty`);
        for (const at of [0, bytes.length >> 1, bytes.length - 1]) {
            const changed = Buffer.from(bytes);
            changed[at] ^= 1;
            assert.notEqual(sha256(changed), want, `a change of byte ${at} is accepted`);
        }
    });
}

test('the nine files listed before are each still listed once', () => {
    for (const file of BEFORE) recordedHash(file);
});

test('a table that is missing, empty or not readable fails', () => {
    assert.throws(() => parseTable('const OTHER = {\n};\n'), /expected one HASHED table/);
    assert.throws(() => parseTable('const HASHED = {\n};\n'), /is empty/);
    assert.throws(() => parseTable("const HASHED = {\n    'lib/a.js': 'abc'\n};\n"), /cannot read this line/);
});
