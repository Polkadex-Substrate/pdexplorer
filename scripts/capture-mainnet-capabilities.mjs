#!/usr/bin/env node
// Read-only. No wallet, keys, author_* RPC, or transaction submission.
import { mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { rpcClient } from '../lib/json-rpc-client.js';
import { captureMainnetCapabilities } from '../lib/capability-capture.js';

const args = process.argv.slice(2);
const options = { '--endpoint': 'wss://rpc2.polkadex.ee', '--out': 'mainnet-capabilities.json', '--timeout-ms': '30000' };
for (let i = 0; i < args.length; i += 2) {
    if (!Object.hasOwn(options, args[i]) || !args[i + 1]) {
        console.error('Usage: node scripts/capture-mainnet-capabilities.mjs [--endpoint wss://…] [--out file.json] [--timeout-ms 30000]');
        process.exit(2);
    }
    options[args[i]] = args[i + 1];
}
const timeout = Number(options['--timeout-ms']);
if (!Number.isInteger(timeout) || timeout < 1 || timeout > 120000) {
    console.error('--timeout-ms must be an integer between 1 and 120000.');
    process.exit(2);
}
let client;
const deadline = setTimeout(() => {
    console.error('Mainnet capability capture timed out. Nothing written.');
    // Also bound WebSocket handshakes, which have no RPC request timer yet.
    process.exit(1);
}, timeout);
try {
    client = rpcClient(options['--endpoint']);
    const capture = await captureMainnetCapabilities({ call: client.call, endpoint: options['--endpoint'] });
    const out = resolve(options['--out']);
    mkdirSync(dirname(out), { recursive: true });
    const temporary = `${out}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(capture, null, 2) + '\n', { flag: 'wx' });
    renameSync(temporary, out);
    console.log(`Mainnet spec ${capture.specVersion}, finalized #${capture.blockNumber} (${capture.blockHash})\nMetadata SHA-256: ${capture.metadataSha256}\nWrote ${out}`);
} catch (e) {
    console.error(`Capture failed: ${e.message}`);
    process.exitCode = 1;
} finally {
    clearTimeout(deadline);
    client?.close();
}
