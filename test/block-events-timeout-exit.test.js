import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';

// Exercise the actual CLI lifecycle, including its nonzero exit after a connection deadline.
// Importing connect() into the test process leaves Node 22's native WebSocket request timer
// alive on connection errors. The CLI already exits explicitly; keep that lifecycle in its
// own process and bound the test so a regression fails instead of hanging every CI shard.
test('block-events CLI reports a connection deadline and exits with failure', async () => {
    const result = await new Promise(resolve => {
        execFile(process.execPath, ['tools/check-block-events.mjs', '--blocks', '472223', '--ws', 'ws://127.0.0.1:1'], {
            cwd: new URL('../', import.meta.url), encoding: 'utf8', timeout: 45000
        }, (error, stdout, stderr) => resolve({ error, stdout, stderr }));
    });
    assert.equal(result.error?.killed, false, 'the CLI exceeded its connection deadline and failed to exit');
    assert.equal(result.error?.code, 1, result.stderr);
    assert.match(result.stderr, /FAILED: no connection to the node within 30s/);
    assert.equal(result.stdout, '', 'a failed connection must not report any block as checked');
});
