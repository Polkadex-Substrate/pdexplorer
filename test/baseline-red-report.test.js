// When the mutation harness baseline goes red, the CI log must name the failing
// test file and show the end of its output. Before this, tools/lib/first-fail.mjs
// ran each file with stdio 'ignore' and suite-runner.mjs dropped the error, so
// the log said only "BASELINE RED" (CI run 50250621694, two shards).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const ROOT = new URL('..', import.meta.url).pathname;
const FIRST_FAIL = join(ROOT, 'tools/lib/first-fail.mjs');
const SUITE_RUNNER = join(ROOT, 'tools/lib/suite-runner.mjs');

// node --test marks its children with NODE_TEST_CONTEXT, which makes a nested
// `node --test` report to this run and exit 0. Run the tools as CI does, without it.
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));

function fixtureDir() {
    const dir = mkdtempSync(join(tmpdir(), 'baseline-red-'));
    mkdirSync(join(dir, 'test'));
    writeFileSync(join(dir, 'test', 'green.test.js'),
        "import { test } from 'node:test';\ntest('fine', () => {});\n");
    writeFileSync(join(dir, 'test', 'red.test.js'),
        "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n" +
        "test('the flaky one', () => { assert.equal(1, 2, 'marker-7f3a: one is not two'); });\n");
    return dir;
}

describe('a red baseline names the failing test', () => {
    test('first-fail.mjs prints the failing file and the end of its output on stderr', () => {
        const dir = fixtureDir();
        try {
            const r = spawnSync('node', [FIRST_FAIL, 'test/green.test.js', 'test/red.test.js'], { cwd: dir, encoding: 'utf8', env: ENV });
            assert.equal(r.status, 1);
            assert.match(r.stderr, /FIRST FAIL: test\/red\.test\.js \(exit code 1\)/);
            assert.match(r.stderr, /marker-7f3a: one is not two/);
            assert.doesNotMatch(r.stderr, /green\.test\.js/);
        } finally { rmSync(dir, { recursive: true, force: true }); }
    });

    test('first-fail.mjs keeps only the last lines of a long output', () => {
        const dir = fixtureDir();
        try {
            const noisy = Array.from({ length: 400 }, (_, i) => `console.log('noise line ${i}');`).join('\n');
            writeFileSync(join(dir, 'test', 'red.test.js'),
                "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n" + noisy +
                "\ntest('late', () => { assert.equal(1, 2, 'marker-7f3a: late'); });\n");
            const r = spawnSync('node', [FIRST_FAIL, 'test/red.test.js'], { cwd: dir, encoding: 'utf8', env: ENV });
            assert.equal(r.status, 1);
            assert.match(r.stderr, /marker-7f3a: late/);
            assert.doesNotMatch(r.stderr, /noise line 0\b/);
            assert.ok(r.stderr.split('\n').length <= 130, 'the report is capped');
        } finally { rmSync(dir, { recursive: true, force: true }); }
    });

    test('a green run prints nothing', () => {
        const dir = fixtureDir();
        try {
            const r = spawnSync('node', [FIRST_FAIL, 'test/green.test.js'], { cwd: dir, encoding: 'utf8', env: ENV });
            assert.equal(r.status, 0);
            assert.equal(r.stderr, '');
        } finally { rmSync(dir, { recursive: true, force: true }); }
    });

    test('the harness baseline passes that report through to the CI log', () => {
        const dir = fixtureDir();
        try {
            const r = spawnSync('node', ['--input-type=module', '-e', `await import(${JSON.stringify(SUITE_RUNNER)});`], { cwd: dir, encoding: 'utf8', env: ENV });
            assert.equal(r.status, 2);
            assert.match(r.stderr, /BASELINE RED/);
            assert.match(r.stderr, /FIRST FAIL: test\/red\.test\.js/);
            assert.match(r.stderr, /marker-7f3a: one is not two/);
        } finally { rmSync(dir, { recursive: true, force: true }); }
    });
});
