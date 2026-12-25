// The Stake PDEX card redesign changes how the card looks, never what it signs. For every Stake scene of
// tools/preview-scenes.mjs this holds the plan's calls (planck as decimal strings), which part refuses it if one does, and a
// hash of the call data buildStakeTx builds, recorded before the redesign in test/snapshots/stake-redesign-frozen.json.
// The recording is never written again for a layout change: a difference in calls or hash means the signed output moved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const FROZEN = JSON.parse(readFileSync(new URL('./snapshots/stake-redesign-frozen.json', import.meta.url), 'utf8'));
const HELPER = fileURLToPath(new URL('./helpers/stake-signed-scenes.mjs', import.meta.url));
const signed = JSON.parse(execFileSync(process.execPath, ['--experimental-sqlite', HELPER, JSON.stringify(Object.keys(FROZEN))],
    { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 240_000, stdio: ['ignore', 'pipe', 'inherit'] }).split('@@').pop());

test('the recording covers first stakes, top ups, new validators, new rewards and refusals', () => {
    const all = Object.values(FROZEN);
    const kinds = new Set(all.flatMap(s => (s.calls || []).map(c => c.kind)));
    assert.deepEqual([...kinds].sort(), ['bond', 'bondExtra', 'nominate', 'setPayee']);
    assert.ok(all.filter(s => s.callHash).length >= 20, 'enough scenes sign something');
    assert.ok(all.some(s => s.refused), 'a refused plan is recorded too');
});

for (const [key, want] of Object.entries(FROZEN)) {
    test(`${key}: the same calls as before the redesign`, () => assert.deepEqual(signed[key], want));
}
