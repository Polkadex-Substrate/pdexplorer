// What a press would sign in each Stake scene of tools/preview-scenes.mjs, for test/stake-redesign-frozen.test.js.
// Run as its own process: the scenes share ApiPromises that stay open, so it prints the result and exits.
//   node --experimental-sqlite test/helpers/stake-signed-scenes.mjs '["stake/stake-simple-first-amount"]'
import { writeSync } from 'node:fs';
import { ApiPromise } from '@polkadot/api';
import { blake2AsHex } from '@polkadot/util-crypto';
import { sceneWorld } from '../../tools/preview-scenes.mjs';
import { buildStakeTx } from '../../lib/stake-plan.js';
import { loadFixture } from './extrinsic-builders.js';
import { mockProvider } from './mock-provider.js';

const fx = loadFixture('metadata-mainnet-394.json');
const mock = mockProvider({ metadataHex: fx.metadata, specVersion: fx.specVersion, specName: fx.specName, transactionVersion: fx.transactionVersion });
const api = await ApiPromise.create({ provider: mock.provider, noInitWarn: true });
const plain = (x) => JSON.parse(JSON.stringify(x, (k, v) => (typeof v === 'bigint' ? v.toString() : v)));

const out = {};
for (const key of JSON.parse(process.argv[2])) {
    const [pack, id] = key.split('/');
    const w = await sceneWorld(pack, id);
    await new Promise(r => setTimeout(r, 40));   // the card's own reads have answered
    const form = w.card.model().form;
    const calls = form.plan ? plain(form.plan.calls) : null;
    const tx = !form.message && calls && calls.length ? buildStakeTx(api, form.plan, { stash: w.card.data().address }) : null;
    out[key] = { refused: form.message ? form.kind : null, calls, callHash: tx ? blake2AsHex(tx.method.toHex()) : null };
    await w.window.happyDOM.close();
}
const text = '@@' + JSON.stringify(out);
for (let at = 0; at < text.length;) at += writeSync(1, text.slice(at, at + 4096));
process.exit(0);
