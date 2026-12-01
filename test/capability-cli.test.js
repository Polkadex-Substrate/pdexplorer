import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/metadata-mainnet-394.json', import.meta.url)));
const script = new URL('../scripts/capture-mainnet-capabilities.mjs', import.meta.url);
async function run(overrides = {}, extraArgs = []) {
    const dir = mkdtempSync(join(tmpdir(), 'pdex-capabilities-'));
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise(r => server.once('listening', r));
    const methods = [];
    const answers = { chain_getBlockHash: fixture.genesisHash, chain_getFinalizedHead: fixture.blockHash,
        chain_getHeader: { number: '0x' + fixture.blockNumber.toString(16) },
        state_getRuntimeVersion: { specName: 'node', specVersion: 394, transactionVersion: 3 }, state_getMetadata: fixture.metadata, ...overrides };
    server.on('connection', ws => ws.on('message', bytes => {
        const { id, method } = JSON.parse(bytes);
        methods.push(method);
        if (answers[method] === 'hang') return;
        ws.send(JSON.stringify({ jsonrpc: '2.0', id, result: answers[method] }));
    }));
    const out = join(dir, 'capture.json');
    try {
        const result = await new Promise(resolve => {
            const child = spawn(process.execPath, [script.pathname, '--endpoint', `ws://127.0.0.1:${server.address().port}`, '--out', out, ...extraArgs]);
            let stdout = '', stderr = '';
            child.stdout.on('data', x => { stdout += x; }); child.stderr.on('data', x => { stderr += x; });
            child.on('close', code => resolve({ code, stdout, stderr }));
        });
        return { ...result, methods, files: readdirSync(dir), capture: readdirSync(dir).includes('capture.json') ? JSON.parse(readFileSync(out)) : null };
    } finally { for (const ws of server.clients) ws.terminate(); server.close(); rmSync(dir, { recursive: true, force: true }); }
}
test('operator command writes a complete finalized capture and its provenance', async () => {
    const got = await run();
    assert.equal(got.code, 0, got.stderr);
    assert.equal(got.capture?.genesisHash, fixture.genesisHash);
    assert.equal(got.capture.metadata, fixture.metadata);
    assert.equal(got.capture.finalized, true);
    assert.deepEqual([...new Set(got.methods)].sort(), ['chain_getBlockHash', 'chain_getFinalizedHead', 'chain_getHeader', 'state_getMetadata', 'state_getRuntimeVersion']);
    assert.match(got.stdout, /394.*finalized/i);
});
test('wrong chain produces a useful error and no artifact', async () => {
    const got = await run({ chain_getBlockHash: '0x' + '11'.repeat(32) });
    assert.equal(got.code, 1);
    assert.match(got.stderr, /not Polkadex mainnet/);
    assert.deepEqual(got.files, []);
});
test('a stalled endpoint times out without overwriting or producing a partial artifact', async () => {
    const got = await run({ chain_getFinalizedHead: 'hang' }, ['--timeout-ms', '100']);
    assert.equal(got.code, 1);
    assert.match(got.stderr, /timed out/i);
    assert.deepEqual(got.files, []);
});
