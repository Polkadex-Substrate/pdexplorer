import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
const run = args => spawnSync(process.execPath, ['tools/check-parity-acceptance.mjs', ...args], { cwd: new URL('../', import.meta.url), encoding: 'utf8' });
test('normal CI checks the contract without claiming a release', () => {
    const result = run([]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /contract.*valid/i);
    assert.match(result.stdout, /not.*release/i);
});
test('release mode cannot silently drop an absent evidence file or ignore arguments', () => {
    for (const args of [['--release'], ['--release', 'missing-evidence.json'], ['--relase'], ['unexpected.json']]) {
        const result = run(args);
        assert.equal(result.status, 1, args.join(' '));
        assert.match(result.stderr, /evidence|usage|ENOENT/i);
    }
});
