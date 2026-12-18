// #199 payout bot: the chain adapter (payout-bot/chain.js) without a node. The api and the provider are stubs
// handed in through connectChain's `open` seam; signing is a stub signAsync that returns an extrinsic whose era is a
// real ExtrinsicEra of the mainnet 394 registry. Nothing is signed and nothing touches a network.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as chainJs from '../payout-bot/chain.js';
import { createLogger } from '../payout-bot/log.js';
import { real394, closeReal, MAINNET_GENESIS, cleanupTmp } from './helpers/payout-bot-world.js';

let real;
const { connectChain } = chainJs;
// Looked up at call time, so a missing export fails its own test with a clear message.
const signMortal = (...a) => { assert.equal(typeof chainJs.signMortal, 'function', 'chain.js exports no signMortal'); return chainJs.signMortal(...a); };
const NOT_MORTAL_TEXT = 'Refusing to send: the signed transaction is not mortal.';
before(async () => { real = await real394(); });
after(async () => { await closeReal(); cleanupTmp(); });

function stubApi() {
    return {
        genesisHash: { toHex: () => MAINNET_GENESIS },
        runtimeVersion: { specVersion: { toNumber: () => 394 } },
        registry: { chainDecimals: [12], chainSS58: 88 },
        rpc: { chain: { getBlockHash: async () => ({ toHex: () => MAINNET_GENESIS }), getHeader: async () => ({ number: { toNumber: () => 1010 } }) } },
        disconnect: async () => {}
    };
}
function stubProvider() {
    const handlers = {};
    return { handlers, on(evt, cb) { (handlers[evt] = handlers[evt] || []).push(cb); return () => {}; }, emit(evt) { for (const cb of handlers[evt] || []) cb(); } };
}
function capture() {
    const out = [];
    const log = createLogger({ write: (s) => out.push(s), now: () => new Date('2026-12-18T10:00:00Z') });
    return { log, text: () => out.join(''), events: () => out.join('').split('\n').filter(Boolean).map(l => JSON.parse(l)) };
}

describe('payout bot chain adapter: endpoints (review fixes 12, 13)', () => {
    // Without the open seam connectChain would dial a real socket: these tests must never do that.
    const seam = () => assert.match(String(connectChain), /\bopen\b/, 'connectChain has no open seam for tests');
    test('the normalised URL href is what the provider is opened with', async () => {
        seam();
        const seen = [];
        const chain = await connectChain(['wss://RPC.Example.invalid'], { timeoutMs: 1000, open: async (href) => { seen.push(href); return { api: stubApi(), provider: stubProvider() }; } });
        assert.deepEqual(seen, ['wss://rpc.example.invalid/']);
        assert.equal(chain.endpoint, 'rpc.example.invalid', 'the adapter names its endpoint by host only');
    });
    test('an endpoint that fails is logged by host only, also inside the error text', async () => {
        seam();
        const c = capture();
        const url = 'wss://opuser:oppass99@bad.example.invalid:9944/ws?apikey=k123secret';
        const chain = await connectChain([url, 'wss://good.example.invalid'], {
            timeoutMs: 1000, log: c.log,
            open: async (href) => { if (href.includes('bad')) throw new Error(`could not connect to ${href} (${url})`); return { api: stubApi(), provider: stubProvider() }; }
        });
        assert.equal(chain.endpoint, 'good.example.invalid');
        const t = c.text();
        for (const bad of ['oppass99', 'opuser', 'k123secret', 'apikey']) assert.ok(!t.includes(bad), `${bad} is in the log: ${t}`);
        assert.ok(c.events().some(e => e.endpoint === 'bad.example.invalid:9944'), t);
    });
    test('epoch() counts the provider reconnects after the first connection', async () => {
        seam();
        const provider = stubProvider();
        const chain = await connectChain(['wss://rpc.example.invalid'], { timeoutMs: 1000, open: async () => ({ api: stubApi(), provider }) });
        assert.equal(chain.epoch(), 0);
        provider.emit('connected');
        assert.equal(chain.epoch(), 1);
        assert.equal(chain.ss58, 88);
    });
});

describe('payout bot chain adapter: signing (review fix 10)', () => {
    const fakeTx = (era) => {
        const calls = [];
        const signed = { era, hash: { toHex: () => '0x' + 'cd'.repeat(32) } };
        return {
            calls,
            signAsync: async (pair, options) => { calls.push({ pair, options }); return signed; },
            signAndSend: () => { throw new Error('signAndSend must not be used'); }
        };
    };
    test('signAsync with the nonce, a 64 block era and no tip; pendingUntilBlock is the era\'s death block', async () => {
        const era = real.registry.createType('ExtrinsicEra', { current: 1000, period: 64 });
        const tx = fakeTx(era);
        const out = await signMortal(tx, { address: 'x' }, { nonce: 7, mortalBlocks: 64, tip: 0 }, async () => 1010);
        assert.deepEqual(tx.calls[0].options, { nonce: 7, era: 64, tip: 0 });
        assert.equal(out.pendingUntilBlock, 1064, 'not the death block of the signed era (best + 64 would be 1074)');
        assert.equal(out.txHash, '0x' + 'cd'.repeat(32));
    });
    test('an immortal signed transaction is refused before anything is sent', async () => {
        const era = real.registry.createType('ExtrinsicEra', new Uint8Array([0]));
        assert.equal(era.isImmortalEra, true);
        assert.equal(chainJs.NOT_MORTAL_TEXT, NOT_MORTAL_TEXT);
        await assert.rejects(() => signMortal(fakeTx(era), { address: 'x' }, { nonce: 7, mortalBlocks: 64, tip: 0 }, async () => 1010), { message: NOT_MORTAL_TEXT });
    });
});
