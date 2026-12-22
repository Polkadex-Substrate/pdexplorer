#!/usr/bin/env node
//
// Can this code read the events of these blocks? Read-only: it asks the node and prints, and never opens the
// database. Run it on the server before queueing blocks again with tools/requeue-scan-range.mjs.
//
// Prints one line per block: the runtime spec, the number of events and their names, or the real error. The api is
// built exactly as the server builds it. Exit code 1 when a block could not be read.
//
// Usage (inside the backend container, so it talks to the same node):
//   docker compose exec backend node tools/check-block-events.mjs --blocks 472223,984718
//
//   --blocks  comma-separated heights
//   --ws      the node to ask; defaults to $POLKADEX_WS, then the public endpoint

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ApiPromise, WsProvider } from '@polkadot/api';
import { TypeRegistry, GenericExtrinsic } from '@polkadot/types';
import { installPolkadotFixes } from '../lib/tx-extensions.js';
import { canonicalRpc } from '../lib/rpc-methods.js';
import { oldRuntimeTypes } from '../lib/old-runtime-types.js';
import { shortErrorMessage } from '../lib/rpc-errors.js';

export async function checkBlock(api, number) {
    let spec = '?';
    try {
        const hash = await api.rpc.chain.getBlockHash(number);
        const at = await api.at(hash);
        spec = at.runtimeVersion.specVersion.toString();
        const events = await at.query.system.events();
        return { ok: true, line: `#${number} spec ${spec}: ${events.length} events: ${events.map(e => `${e.event.section}.${e.event.method}`).join(', ')}` };
    } catch (err) {
        return { ok: false, line: `#${number} spec ${spec}: FAILED: ${shortErrorMessage(err)}` };
    }
}

// The provider keeps trying (every endpoint in turn) until the deadline; without one, a node that is down would end
// the program with nothing printed.
export async function connect(endpoints, timeoutMs = 30_000) {
    const provider = new WsProvider(endpoints, 2500);
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no connection to the node within ${timeoutMs / 1000}s`)), timeoutMs); });
    try {
        return await Promise.race([ApiPromise.create({ provider, rpc: canonicalRpc(), typesBundle: oldRuntimeTypes() }), late]);
    } catch (err) {
        await provider.disconnect().catch(() => {});
        throw err;
    } finally { clearTimeout(timer); }
}

async function main(argv) {
    const flag = (name) => {
        const eq = argv.find(a => a.startsWith(name + '='));
        if (eq) return eq.slice(name.length + 1);
        const i = argv.indexOf(name);
        return i !== -1 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : '';
    };
    const list = (s) => s.split(',').map(x => x.trim()).filter(Boolean);
    const blocks = list(flag('--blocks'));
    if (!blocks.length || blocks.some(b => !/^\d+$/.test(b) || !Number.isSafeInteger(Number(b)))) {
        console.error(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter(l => l.startsWith('//')).map(l => l.slice(3)).join('\n'));
        return 1;
    }
    installPolkadotFixes({ TypeRegistry, GenericExtrinsic });
    const api = await connect(list(flag('--ws') || process.env.POLKADEX_WS || 'wss://rpc.polkadex.ee'));
    let failed = 0;
    try {
        for (const b of blocks) {
            const r = await checkBlock(api, Number(b));
            if (!r.ok) failed++;
            console.log(r.line);
        }
    } finally { await api.disconnect().catch(() => {}); }
    console.log(`${blocks.length - failed} of ${blocks.length} block(s) read.`);
    return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main(process.argv.slice(2)).then(code => process.exit(code), err => { console.error(`FAILED: ${shortErrorMessage(err)}`); process.exit(1); });
}
