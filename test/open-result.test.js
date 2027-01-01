// One memory of the transactions that were handed over and have no known result yet (lib/open-result.js): what an entry
// reads from the signed bytes, what three reads of the final chain prove about it, who it holds back, and that two attempts
// can never both go out. Shared with Stake again (createUnknownResults of lib/restake.js). No network: a real ApiPromise on
// the mainnet metadata fixture signs with a development key, and nothing is submitted.
import { test, describe, before, after, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { ApiPromise } from '@polkadot/api';
import { Keyring } from '@polkadot/keyring';
import { TypeRegistry, GenericExtrinsic } from '@polkadot/types';
import { hexToU8a, u8aToHex } from '@polkadot/util';
import { blake2AsHex, cryptoWaitReady, decodeAddress, encodeAddress } from '@polkadot/util-crypto';
import { installPolkadotFixes } from '../lib/tx-extensions.js';
import { signAndSendOptions, trackSignedTx } from '../lib/tx-submit.js';
import { buildTxModel } from '../lib/tx-status.js';
import { createUnknownResults, restakeCopy, unknownText, UNKNOWN_MS as RESTAKE_MS } from '../lib/restake.js';
import { createOpenResults, createPageHead, createOpenList, openCopy, readFinal, openWords, OR_COPY, UNKNOWN_MS, LIMIT_MS } from '../lib/open-result.js';
import { loadFixture } from './helpers/extrinsic-builders.js';
import { mockProvider } from './helpers/mock-provider.js';
import { readRepo } from './helpers/source.js';
import { closedWhileSending, declined, openEnds, refusedByNode } from './helpers/multisig-review-dom.js';
import { BLOCKS, FIN1, IN1, READY, flush, ok } from './helpers/tx-harness.js';

installPolkadotFixes({ TypeRegistry, GenericExtrinsic });

const who = (fill, prefix = 88) => encodeAddress(new Uint8Array(32).fill(fill), prefix);
const ME = who(1), OTHER = who(2), X = who(7), Y = who(9);
const same = (a, b) => u8aToHex(decodeAddress(a)) === u8aToHex(decodeAddress(b));
const T0 = new Date(2026, 11, 30, 14, 25, 10).getTime();
const HASH = '0x' + 'ab'.repeat(32);
const reg = new TypeRegistry();
const era = (current, period = 32) => reg.createType('ExtrinsicEra', { current, period });
const immortal = () => reg.createType('ExtrinsicEra', '0x00');
const signed = ({ nonce = 7, hash = HASH, at = 1000, period = 32, ...rest } = {}) =>
    ({ isSigned: true, nonce: reg.createType('Compact<Index>', nonce), hash: reg.createType('Hash', hash), era: era(at, period), ...rest });

// What the server says when it searched the newest 200 blocks and did not find the hash (server.js).
const NOT_FOUND = { found: false, scanned: 200, fromBlock: 1040, toBlock: 841 };
// The page: a clock, the newest block, the final chain. All of it is moved by the test.
function world(over = {}) {
    const w = { now: T0, height: 1003, final: { height: 1001, nonce: 7 }, found: NOT_FOUND, old: false, reads: [], lookups: [] };
    w.read = async (a) => { w.reads.push(a); return typeof w.final === 'function' ? w.final(a) : w.final; };
    w.lookup = async (h) => { w.lookups.push(h); return typeof w.found === 'function' ? w.found(h) : w.found; };
    w.open = createOpenResults({ same, now: () => w.now, height: () => w.height, old: () => w.old, read: w.read, lookup: w.lookup, ...over });
    // One attempt handed over: from now on nobody knows its result.
    w.hand = async (group, what, { address = ME, bytes = signed(), over: answered } = {}) => {
        const once = w.open.attempt({ group, address, what, over: answered }), hooks = once.wrap({});
        await hooks.beforeBroadcast(bytes);
        return { entry: once.entry, ...hooks };
    };
    return w;
}
const PAY = { action: 'Transfer', amount: '25', to: X };
const UNSTAKE = { action: 'Unstake', amount: '50' };
const SECOND = { action: 'Second', n: 4 };
const STAKE = { action: 'Stake', amount: '10' };
const states = (list) => list.map(r => r.state);
// The real multisig review, closed while sending: taken before a test stops the clock.
const reviewEnds = [];
before(async () => { for (const m of [...openEnds(), refusedByNode(), declined()]) reviewEnds.push([m, await closedWhileSending(m)]); });

describe('N, the hash and the last block come from the signed bytes', () => {
    const fin = 8412061, best = 8412064, NONCE = 7;
    let api, pair, provider;
    before(async () => {
        await cryptoWaitReady();
        const num = (n) => '0x' + n.toString(16).padStart(64, '0');
        const head = (n) => ({ parentHash: num(n - 1), number: '0x' + n.toString(16), stateRoot: num(0), extrinsicsRoot: num(0), digest: { logs: [] } });
        provider = mockProvider({ metadataHex: loadFixture('metadata-mainnet-394.json').metadata, specVersion: 394, extra: {
            chain_getHeader: (p) => head(p && p[0] ? Number(BigInt(p[0])) : best), chain_getFinalizedHead: () => num(fin) } });
        api = new ApiPromise({ provider: provider.provider, noInitWarn: true });
        await api.isReady;
        pair = new Keyring({ type: 'sr25519', ss58Format: 88 }).addFromUri('//Alice');
    });
    after(() => api.disconnect());

    const signature = (json) => u8aToHex(api.registry.createType('ExtrinsicPayload', json, { version: json.version }).sign(pair).signature);
    const plain = { signPayload: async (json) => ({ id: 1, signature: signature(json) }) };
    // A wallet that gives the whole transaction back, with its own nonce and era in it.
    const whole = (change = {}) => {
        const out = { signPayload: async (json) => {
            const own = { ...json, ...change }, x = api.registry.createType('Extrinsic', { method: json.method }, { version: 4 });
            const sig = signature(own);
            x.addSignature(json.address, sig, own);
            out.bytes = x.toHex();
            return { id: 2, signature: sig, signedTransaction: out.bytes };
        } };
        return out;
    };
    const sign = (signer, options = {}, tx = api.tx.balances.transferKeepAlive(X, 25n)) => tx.signAsync(pair.address, { nonce: NONCE, ...options, ...signAndSendOptions(signer) });
    async function entryOf(bytes, height = best) {
        const w = world(); w.height = height;
        return (await w.hand('send', PAY, { bytes })).entry;
    }

    test('a wallet that returns only the signature: the default era of the api is 32 blocks from the final block', async () => {
        assert.equal(String(api.consts.babe.expectedBlockTime), '12000');
        const s = await sign(plain), x = await entryOf(s);
        assert.equal(Number(s.era.asMortalEra.period), 32);
        assert.equal(s.era.asMortalEra.birth(best), fin, 'born at the final block it was signed on');
        assert.deepEqual([x.nonce, x.hash, x.block], [NONCE, blake2AsHex(s.toU8a()), fin + 32]);
    });
    test('a wallet that returns the whole transaction: the facts of its bytes, not of the request', async () => {
        const as = whole(), same1 = await entryOf(await sign(as));
        assert.deepEqual([same1.nonce, same1.hash, same1.block], [NONCE, blake2AsHex(hexToU8a(as.bytes)), fin + 32]);
        const own = whole({ nonce: api.registry.createType('Index', 9).toHex(), era: api.registry.createType('ExtrinsicEra', { current: fin, period: 64 }).toHex() });
        const s = await sign(own), x = await entryOf(s);
        assert.equal(s.toHex(), own.bytes, 'what is sent is what the wallet gave');
        assert.deepEqual([x.nonce, x.hash, x.block], [9, blake2AsHex(hexToU8a(own.bytes)), fin + 64]);
    });
    test('an immortal era has no last block', async () => {
        const x = await entryOf(await sign(plain, { era: 0 }));
        assert.equal(x.block, null);
        assert.equal(x.nonce, NONCE);
    });
    test('no block height, a height before the era, or a part that cannot be read: no last block, never a guess', async () => {
        const s = await sign(plain);
        for (const h of [null, '', 0, NaN, 3.5]) assert.equal((await entryOf(s, h)).block, null, String(h));
        for (const broken of [{}, { ...signed(), era: undefined }, { ...signed(), nonce: undefined }, { ...signed(), hash: '0x12' }, { ...signed(), isSigned: false },
            { ...signed(), get era() { throw new Error('codec'); } }]) assert.equal((await entryOf(broken, 1003)).block, null);
        assert.equal((await entryOf(signed({ at: 1000 }), 5)).block, null, 'the height is before the first block of any such era');
        assert.equal((await entryOf(signed(), 1003)).block, 1032, 'control');
    });
    test('era of 32 blocks, signed at once: a newest block that lags up to 16 blocks behind never gives a last block that is too early', async () => {
        const s = signed({ at: 1000 });   // born at 1000, last block before 1032
        for (let h = 984; h <= 1031; h++) assert.ok((await entryOf(s, h)).block >= 1032, `height ${h}`);
        for (let h = 1000; h <= 1015; h++) assert.equal((await entryOf(s, h)).block, 1032, `height ${h}`);
    });
    test('the guard changes no byte of a transfer, a stake or an unstake', async () => {
        const calls = [api.tx.balances.transferKeepAlive(X, 25n), api.tx.staking.bond(10n ** 13n, 'Staked'), api.tx.staking.unbond(10n ** 13n)];
        for (const tx of calls) {
            const call = tx.method.toHex(), s = await sign(plain, {}, tx), bytes = s.toHex();
            await entryOf(s);
            assert.equal(s.method.toHex(), call);
            assert.equal(s.toHex(), bytes);
        }
        assert.deepEqual(provider.sent.filter(m => /^author_/.test(m)), [], 'nothing was submitted');
    });
});

describe('what the final chain proves', () => {
    test('n above N: used; the entry of the ledger stays and refuses until the amounts were read again', async () => {
        const w = world(); await w.hand('ledger', UNSTAKE);
        w.final = { height: 1010, nonce: 8 };
        const [r] = await w.open.state(ME, 'ledger');
        assert.deepEqual([r.state, r.checked, r.press], ['used', true, 'refuse']);
        const old = 'An earlier unstake of 50 PDEX is settled, but the amounts here are old and could not be read again. Reload the page. Nothing can be signed until then.';
        await assert.rejects(w.hand('ledger', STAKE), { message: old, preflight: true });
        const shared = createUnknownResults({ same, now: () => w.now, list: w.open.list('ledger') });
        assert.equal(unknownText(shared.info(ME)), old, 'Stake again says the same');
        assert.throws(() => shared.begin(ME, null, 1n).handed(signed()), { message: old });
        w.now += 100 * UNKNOWN_MS; w.final = null;
        assert.deepEqual((await w.open.state(ME, 'ledger')).map(x => [x.state, x.checked, x.press]), [['used', true, 'refuse']], 'no clock, and it needs no second proof');
        assert.equal(w.reads.length, 1);
        w.open.finish([r]);
        assert.deepEqual(await w.open.state(ME, 'ledger'), [], 'said once');
        assert.deepEqual(w.lookups, [], 'the search by hash is for transfers');
    });
    test('open before the last block for every n up to N; gone at it only when n is N, a lower one proves nothing', async () => {
        for (const nonce of [5, 7]) {
            const w = world(); await w.hand('ledger', UNSTAKE);
            w.final = { height: 1031, nonce };
            const [r] = await w.open.state(ME, 'ledger');
            assert.deepEqual([r.state, r.checked, r.block, r.left, r.press], ['open', true, 1032, 1, 'refuse']);
            w.final = { height: 1032, nonce };
            const [g] = await w.open.state(ME, 'ledger');
            assert.deepEqual([g.state, g.checked, g.press], nonce === 7 ? ['gone', true, null] : ['used', true, 'refuse']);
            assert.equal(w.open.list('ledger').entries().length, nonce === 7 ? 0 : 1);
        }
    });
    test('a failed read, an empty one and a late one: open, and the check is said to have failed', async (t) => {
        const w = world(); await w.hand('send', PAY);
        for (const bad of [() => Promise.reject(new Error('no link')), () => null, () => ({ height: NaN, nonce: 8 }), () => ({ height: 1032 }), () => { throw new Error('sync'); }]) {
            w.final = bad;
            const [r] = await w.open.state(ME, 'send');
            assert.deepEqual([r.state, r.checked], ['open', false]);
        }
        assert.equal(LIMIT_MS, 8000);
        t.mock.timers.enable({ apis: ['setTimeout'] });
        let answer; w.final = () => new Promise(r => { answer = r; });
        let got = null; w.open.state(ME, 'send').then(r => { got = r; });
        await flush(); t.mock.timers.tick(7999); await flush();
        assert.equal(got, null);
        t.mock.timers.tick(1); await flush();
        assert.deepEqual([got[0].state, got[0].checked], ['open', false]);
        answer({ height: 1032, nonce: 7 }); await flush();
        assert.equal(w.open.list('send').entries().length, 1, 'an answer after the limit changes nothing');
    });
    test('the best head is past N, the final one is not: open', async () => {
        const at = [];
        const account = (nonce) => ({ system: { account: async () => ({ nonce: reg.createType('Index', nonce) }) } });
        const api = { query: account(8), rpc: { chain: { getFinalizedHead: async () => 'final', getHeader: async (h) => ({ number: reg.createType('Compact<BlockNumber>', h === 'final' ? 1001 : 1040) }) } },
            at: async (h) => { at.push(h); return { query: account(h === 'final' ? 7 : 8) }; } };
        assert.deepEqual(await readFinal(api, ME), { height: 1001, nonce: 7 });
        assert.deepEqual(at, ['final']);
        const w = world({ read: (a) => readFinal(api, a) }); await w.hand('ledger', UNSTAKE);
        assert.deepEqual(states(await w.open.state(ME, 'ledger')), ['open']);
    });
    test('a used transfer is looked up: found is landed, anything else stays used', async () => {
        const w = world(); await w.hand('send', PAY); w.final = { height: 1010, nonce: 8 };
        for (const no of [{ found: false }, null, { found: true }, () => Promise.reject(new Error('503'))]) {
            w.found = no;
            assert.deepEqual(states(await w.open.state(ME, 'send')), ['used']);
        }
        w.found = { found: true, block: 1005 };
        const [r] = await w.open.state(ME, 'send');
        assert.deepEqual([r.state, r.block], ['landed', 1005]);
        assert.deepEqual([...new Set(w.lookups)], [HASH]);
        assert.equal(w.open.list('send').entries().length, 1, 'kept until the person has answered');
    });
    test('a slow search does not hold the answer longer than the one limit', async (t) => {
        const w = world(); await w.hand('send', PAY); w.final = { height: 1010, nonce: 8 }; w.found = () => new Promise(() => {});
        t.mock.timers.enable({ apis: ['setTimeout'] });
        let got = null; w.open.state(ME, 'send').then(r => { got = r; });
        await flush(); t.mock.timers.tick(8000); await flush();
        assert.deepEqual([got[0].state, got[0].checked], ['used', true]);
    });
    test('a transfer that may have emptied its account: a final nonce of 0 does not prove that it did not go through', async () => {
        // An account that is emptied is removed, and with it its nonce. The first transaction of an account has nonce 0 too.
        for (const nonce of [0, 7]) {
            const w = world(); await w.hand('send', PAY, { bytes: signed({ nonce }) });
            w.final = { height: 1031, nonce: 0 };
            assert.deepEqual(states(await w.open.state(ME, 'send')), ['open']);
            w.final = { height: 1032, nonce: 0 }; w.found = { found: true, block: 1004 };
            assert.deepEqual(states(await w.open.state(ME, 'send')), ['landed']);
        }
        const w = world(); await w.hand('ledger', STAKE, { bytes: signed({ nonce: 0 }) });
        w.final = { height: 1032, nonce: 0 };
        assert.deepEqual(states(await w.open.state(ME, 'ledger')), ['used'], 'nonce 0 proves nothing in any group');
    });
    test('no entry, no read; only the entries of this account', async () => {
        const w = world();
        assert.deepEqual(await w.open.state(ME, 'send'), []);
        assert.deepEqual(w.reads, []);
        await w.hand('send', PAY, { address: OTHER });
        assert.deepEqual(await w.open.state(ME, 'send'), []);
        assert.equal((await w.open.state(encodeAddress(decodeAddress(OTHER), 42), 'send')).length, 1);
    });
    test('the clock ends only an entry without a nonce; one with a nonce and no last block stays until its final nonce has passed', async () => {
        const w = world();
        await w.hand('ledger', UNSTAKE);
        await w.hand('send', PAY, { bytes: { ...signed(), era: immortal() } });
        assert.equal(UNKNOWN_MS, 30 * 60_000);
        assert.equal(RESTAKE_MS, UNKNOWN_MS);
        await w.hand('second:1', SECOND, { bytes: {} });   // nothing of its bytes could be read
        w.now += UNKNOWN_MS - 1;
        assert.equal(w.open.list('second:1').entries().length, 1);
        w.now += 1;
        assert.equal(w.open.list('second:1').entries().length, 0);
        w.now += 100 * UNKNOWN_MS;
        assert.deepEqual(states(await w.open.state(ME, 'ledger')), ['open']);
        await assert.rejects(w.hand('ledger', STAKE), { preflight: true });
        const [r] = await w.open.state(ME, 'send', PAY);
        assert.deepEqual([r.state, r.press], ['open', 'refuse']);
        assert.match(w.open.text(r.entry, r), /could not read when this ends.*waits until the chain shows the result.*From 30 minutes after it was sent, a reload of the page ends the wait/s);
        w.final = { height: 1010, nonce: 8 };
        assert.deepEqual(states(await w.open.state(ME, 'send')), ['used']);
    });
    test('Stake again without a last block: its words name no time, for none is kept', async () => {
        const w = world(), mem = createUnknownResults({ same, now: () => w.now, list: w.open.list('ledger') });
        mem.begin(ME, null, 5n * 10n ** 12n).handed({ ...signed(), era: immortal() });
        w.now += 2 * UNKNOWN_MS;
        assert.match(unknownText(mem.info(ME)), /^An earlier Stake again of 5 PDEX, sent at 14:25, has no known result yet\..*could not read when this ends/s);
    });
    test('a proven transfer: no chain read any more, and it ends 30 minutes after it was proven', async () => {
        for (const found of [NOT_FOUND, { found: true, block: 1005 }]) {
            const w = world(); await w.hand('send', PAY); w.final = { height: 1010, nonce: 8 }; w.found = found;
            w.now += 5 * UNKNOWN_MS;
            await w.open.state(ME, 'send', PAY);
            assert.equal(w.reads.length, 1);
            w.now += UNKNOWN_MS - 1; const asked = w.lookups.length;
            assert.deepEqual((await w.open.state(ME, 'send', { ...PAY, amount: '3' })).map(r => r.press), [null]);
            assert.deepEqual([w.reads.length, w.lookups.length], [1, asked], 'another payment waits for nothing');
            assert.deepEqual((await w.open.state(ME, 'send', PAY)).map(r => r.press), ['ask']);
            assert.equal(w.reads.length, 1);
            w.now += 1;
            assert.deepEqual(await w.open.state(ME, 'send', PAY), []);
            await w.hand('send', PAY);
        }
    });
    test('out of its block again: the time it was sent stays the time it was sent', async () => {
        const w = world(), h = await w.hand('send', PAY);
        h.onStage('inBlock', {}); w.now += 7 * 60_000; h.onStage('resent', {});
        const [r] = await w.open.state(ME, 'send');
        assert.deepEqual([r.entry.at, w.open.text(r.entry, r).includes('at 14:25')], [T0, true]);
    });
    test('without a last block the nonce can still show that it is used, and nothing shows that it is gone', async () => {
        const w = world(); await w.hand('ledger', UNSTAKE, { bytes: { ...signed(), era: immortal() } });
        w.final = { height: 9_000_000, nonce: 7 };
        assert.deepEqual(states(await w.open.state(ME, 'ledger')), ['open']);
        w.final = { height: 9_000_000, nonce: 8 };
        assert.deepEqual(states(await w.open.state(ME, 'ledger')), ['used']);
    });
    test('an entry that ends while the chain is read is not reported', async () => {
        const w = world(), h = await w.hand('ledger', UNSTAKE);
        w.final = async () => { h.onStage('inBlock', {}); return { height: 1032, nonce: 7 }; };
        assert.deepEqual(await w.open.state(ME, 'ledger'), []);
    });
});

// Pseudo random, the same numbers in every run.
function dice(seed) { let a = seed; const f = (n) => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; }; return f; }

describe('"did not go through" (OR-15) is never said of a transaction that did', () => {
    // A chain of made up accounts: the transaction lands or not, a transfer may empty its account, which is then removed; a top up
    // starts it again at nonce 0. What state() says is held against what happened there.
    test('4,000 histories of a transfer: gone only when it is in no block, for any nonce, height, removal and search', async () => {
        const d = dice(7), seen = { gone: 0, gone0: 0, lied: [] };
        for (let i = 0; i < 4000; i++) {
            const N = d(4) === 0 ? d(3) : d(8), w = world(), h = await w.hand('send', PAY, { bytes: signed({ nonce: N }) }), D = h.entry.block;
            const landed = d(2) ? 1003 + d(D - 1003) : null, height = 1003 + d(80), final = landed != null && landed <= height;
            const emptied = landed != null && d(2) === 0, others = d(10);
            const nonce = final ? (emptied ? others : N + 1 + others) : N - (d(6) === 0 ? Math.min(N, 1) : 0);
            const top = height + d(4), bottom = d(3) ? top - 199 : top - d(40), inRange = landed != null && landed <= top && landed >= bottom;
            const said = [() => Promise.reject(new Error('503')), null, {}, { found: false }][d(12)];
            w.final = { height, nonce }; w.found = said !== undefined ? said : inRange ? { found: true, block: landed } : { found: false, fromBlock: top, toBlock: bottom };
            const [r] = await w.open.state(ME, 'send', PAY);
            if (r.state === 'gone') { seen.gone++; if (landed != null || nonce !== N || N === 0 || height < D || said !== undefined) seen.lied.push(JSON.stringify({ N, nonce, landed, height, D })); }
            else assert.equal(r.press, w.open.list('send').entries().includes(r.entry) && r.state === 'open' ? 'refuse' : 'ask');
        }
        assert.deepEqual(seen.lied, []);
        assert.ok(seen.gone > 200, `${seen.gone} said gone`);
    });
    test('every group, nonce and height: gone needs the last block, the same nonce, and one above 0', async () => {
        for (const [group, what] of [['send', PAY], ['ledger', UNSTAKE], ['second:4', SECOND]]) for (const N of [0, 1, 57]) for (const n of [0, 1, 56, 57, 58]) for (const height of [1031, 1032, 1033]) {
            const w = world(); await w.hand(group, what, { bytes: signed({ nonce: N }) }); w.final = { height, nonce: n };
            const [r] = await w.open.state(ME, group);
            assert.equal(r.state, n > N ? 'used' : height < 1032 ? 'open' : n === N && N > 0 ? 'gone' : 'used', `${group} ${N} ${n} ${height}`);
        }
    });
    test('the review probe: nonce 57 emptied the account, a top up and one more transaction give nonce 1', async () => {
        const w = world(); await w.hand('send', PAY, { bytes: signed({ nonce: 57 }) }); w.final = { height: 1032, nonce: 1 };
        const [r] = await w.open.state(ME, 'send', PAY);
        assert.deepEqual([r.state, r.press], ['used', 'ask']);
        assert.match(w.open.text(r.entry, r), /is over: it went through, or it can no longer go through\. This page did not find it/);
    });
    test('a search that failed, or did not reach back to the hand over, is no proof: a question that says so', async () => {
        for (const [found, words] of [[() => Promise.reject(new Error('503')), /search for it got no answer/], [null, /search for it got no answer/], [{ found: false, fromBlock: 1300, toBlock: 1101 }, /did not find it in the newest blocks/], [{ found: false, fromBlock: 1020, toBlock: 821 }, /did not find it/]]) {
            const w = world(); await w.hand('send', PAY); w.final = { height: 1032, nonce: 7 }; w.found = found;
            const [r] = await w.open.state(ME, 'send', PAY);
            assert.deepEqual([r.state, r.press], ['used', 'ask']);
            assert.match(w.open.question(r.entry, r).body, words);
        }
    });
});

describe('the last block of an entry', () => {
    // from: the height of the page when the attempt began; at: at the hand over.
    async function lastOf({ s, period, from, at, old = false }) {
        const w = world(); w.height = from;
        const once = w.open.attempt({ group: 'send', address: ME, what: PAY }); w.height = at; w.old = old;
        await once.wrap({}).beforeBroadcast(signed({ at: s, period }));
        return once.entry.block;
    }
    test('never before the true one: any period, any age of the bytes, a page up to 8 blocks behind, or 16 when they are signed at once', async () => {
        const d = dice(11);
        for (let i = 0; i < 6000; i++) {
            const period = 4 << d(9), s = 100_000 + d(9000), age = d(3) ? d(6) : d(period), behind = d(9), final = d(6);
            const from = s + final - d(9), at = Math.max(from, s + age - behind), truth = Number(era(s, period).asMortalEra.death(s));
            const got = await lastOf({ s, period, from, at, old: d(2) === 0 });
            assert.ok(got >= truth, JSON.stringify({ s, period, from, at, got, truth }));
        }
        for (let lag = 0; lag <= 16; lag++) for (let s = 2000; s < 2064; s++) assert.ok(await lastOf({ s, period: 32, from: s - lag, at: s - lag }) >= s + 32, `${s} ${lag}`);
    });
    test('exact for the 32 blocks of this chain while the page is fresh and the wallet takes up to 18 blocks', async () => {
        for (let s = 2000; s < 2032; s++) for (let age = 0; age <= 18; age++) for (const lag of [0, 1, 2]) for (const final of [0, 3, 5]) assert.equal(await lastOf({ s, period: 32, from: s + final - lag, at: Math.max(s + final, s + age) - lag }), s + 32, `${s} ${age} ${lag} ${final}`);
    });
    test('a period below 32, or a newest block older than two block times: one period later', async () => {
        assert.equal(await lastOf({ s: 1000, period: 32, from: 1003, at: 1003, old: true }), 1064);
        assert.ok(await lastOf({ s: 1000, period: 8, from: 995, at: 995 }) >= 1008, 'the review probe');
        assert.ok(await lastOf({ s: 1000, period: 8, from: 1000, at: 1000 }) >= 1016);
    });
});

describe('from the signature to the result, with the tracker of lib/tx-submit.js', () => {
    // The real tracker with a fake wallet and a fake link. Nothing leaves the process. Its long limits are never waited for.
    beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
    afterEach(() => mock.timers.reset());
    async function submit(w, { group = 'send', what = PAY, sign = async () => {}, link = async () => {}, own = {}, stillValid = () => true } = {}) {
        const out = { sent: 0, stages: [], errors: [], emit: null };
        const once = w.open.attempt({ group, address: ME, what });
        const hooks = once.wrap({ ...own, onStage: (s, m) => { out.stages.push(s); if (own.onStage) own.onStage(s, m); } });
        const api = { registry: {}, on: (e, f) => { if (e === 'disconnected') out.drop = f; }, off() {}, rpc: { chain: { getHeader: async (h) => ({ number: { toNumber: () => BLOCKS[h] || 99 } }) } } };
        const run = trackSignedTx({ api, action: { key: 'balances.transfer', params: { amount: '25', to: X } }, show: (a, st, ev, err, ex) => buildTxModel(a, st, ev, err, ex), onError: (t) => out.errors.push(t), onStage: hooks.onStage });
        const bytes = signed({ send: async (cb) => { await link(); out.sent++; out.emit = async (status, events) => { cb({ status, events, txHash: { toHex: () => HASH } }); await flush(); }; return () => {}; } });
        run.start();
        const done = run.send({ signAsync: async () => { await sign(); return bytes; } }, ME, {}, { stillValid, beforeBroadcast: hooks.beforeBroadcast });
        return Object.assign(out, { run, done, held: () => w.open.list(group).entries().length });
    }
    test('refused or cancelled before the hand over leaves nothing', async () => {
        for (const text of ['Cancelled', 'WebSocket disconnected']) {
            const w = world(), s = await submit(w, { sign: async () => { throw new Error(text); } });
            await s.done;
            assert.deepEqual([s.sent, s.held()], [0, 0], text);
        }
    });
    test('sent, in a block, final: the entry ends when the result is known', async () => {
        const w = world(), s = await submit(w); await s.done;
        assert.deepEqual([s.sent, s.held()], [1, 1]);
        await s.emit(READY); assert.equal(s.held(), 1);
        await s.emit(IN1, ok); assert.equal(s.held(), 0);
        await s.emit({ type: 'Retracted', isRetracted: true }); assert.equal(s.held(), 1, 'out of its block again');
        await s.emit(IN1, ok); await s.emit(FIN1, ok); assert.equal(s.held(), 0);
    });
    test('a link that is lost after the hand over keeps it', async () => {
        const w = world(), s = await submit(w, { link: async () => { throw new Error('WebSocket disconnected'); } }); await s.done;
        assert.deepEqual([s.sent, s.held(), s.stages.at(-1)], [0, 1, 'failed']);
        const w2 = world(), s2 = await submit(w2); await s2.done; await s2.emit(READY); s2.run.stopWaiting();
        assert.deepEqual([s2.stages.at(-1), s2.held()], ['waiting', 1]);
    });
    test('a refusal of the network after the hand over ends it', async () => {
        const w = world(), s = await submit(w, { link: async () => { throw new Error('1010: Invalid Transaction: Inability to pay some fees'); } }); await s.done;
        assert.equal(s.held(), 0);
    });
    // What one node says about its own pool proves nothing about the pools of the others: the last block decides.
    for (const type of ['Dropped', 'Invalid', 'Usurped', 'FinalityTimeout']) {
        test(`${type}: the tracker says failed, the entry stays until its last block and says what is true beside that card`, async () => {
            const w = world(), s = await submit(w); await s.done;
            await s.emit(READY); await s.emit({ type, [`is${type}`]: true });
            assert.deepEqual([s.stages.at(-1), s.held()], ['failed', 1]);
            const [r] = await w.open.state(ME, 'send', PAY);
            assert.equal(r.press, 'refuse');
            const text = w.open.text(r.entry, r);
            assert.match(text, /^Your transfer of 25 PDEX to .*, sent at \d\d:\d\d, was not confirmed\. One node reported a problem with it\. Other nodes may still hold it, so it can still go through\. /);
            assert.doesNotMatch(text, /no known result|not known yet/);
            assert.match(text, /paying twice/);
            w.final = { height: r.entry.block, nonce: r.entry.nonce };
            assert.equal((await w.open.state(ME, 'send', PAY))[0].state, 'gone');
            assert.equal(s.held(), 0);
        });
    }
    test('an answer nobody can read after the hand over keeps it; a node that refused the bytes at its door ends it', async () => {
        for (const [text, held] of [['1013: Transaction Already Imported', 1], ['1012: Transaction is temporarily banned', 1], ['1010: Invalid Transaction: Transaction has a bad signature', 0]]) {
            const w = world(), s = await submit(w, { link: async () => { throw new Error(text); } }); await s.done;
            assert.equal(s.held(), held, text);
        }
    });
    test('the same rule for Stake again: Dropped keeps its entry, with words that fit the card', () => {
        const mem = createUnknownResults({ now: () => T0 }), go = mem.begin(ME, null, 5n * 10n ** 12n);
        go.handed(signed()); go.stage('broadcast'); go.stage('failed', 'pool.Dropped');
        const lost = mem.info(ME);
        assert.ok(lost);
        assert.match(unknownText(lost), /^Your Stake again of 5 PDEX, sent at \d\d:\d\d, was not confirmed\. One node reported a problem with it\. Other nodes may still hold it, so it can still go through\./);
        assert.doesNotMatch(unknownText(lost), /no known result/);
    });
    test('a second proposal is not told that amounts were read again', async () => {
        const w = world(); await w.hand('second:4', SECOND);
        const [o] = await w.open.state(ME, 'second:4');
        assert.ok(w.open.text(o.entry, o).startsWith('You seconded proposal 4 at 14:25 and the result is not known yet. It can still go through. '));
        await assert.rejects(w.hand('second:4', SECOND), { message: 'Another second from this account was handed to the network a moment ago. This one was not sent. Your signature was not used.' });
        w.final = { height: 1005, nonce: 8 };
        const [r] = await w.open.state(ME, 'second:4');
        assert.equal(w.open.text(r.entry, r), 'Your earlier second of this proposal is settled. Check whether your account is already in its list of seconds before you second it again.');
        assert.deepEqual(w.open.list('second:4').entries(), [], 'no amounts to read, so it ends');
    });
    test('the height of the page: none when its newest block is old', () => {
        let now = T0; const head = createPageHead({ now: () => now });
        assert.equal(head.height(), null);
        head.seen(900); assert.equal(head.height(), 900); assert.equal(head.old(), false);
        now += 24_001; assert.deepEqual([head.height(), head.old()], [900, true], 'older than two block times'); now -= 24_001;
        now += 61_000; assert.equal(head.height(), null);
    });
    test('a wallet change right after the hand over: nothing is sent and the entry is gone', async () => {
        const w = world(); let held = null;
        const s = await submit(w, { stillValid: () => { const n = w.open.list('send').entries().length; if (n) held = n; return !n; } }); await s.done;
        assert.deepEqual([held, s.sent, s.held()], [1, 0, 0]);
    });
    test('an attempt that ended before its hand over is never handed over', async () => {
        const w = world(); let go; const gate = new Promise(r => { go = r; });
        const s = await submit(w, { own: { beforeBroadcast: () => gate } });
        await flush(); s.run.stopWaiting(); go(); await s.done;
        const once = w.open.attempt({ group: 'send', address: ME, what: PAY }).wrap({});
        once.onStage('signing'); once.onStage('cancelled', {});
        await assert.rejects(once.beforeBroadcast(signed()), { preflight: true });
        assert.equal(w.open.list('send').entries().length, s.sent);
    });
    test('the callbacks of the caller run as before; its own refusal comes first and leaves nothing', async () => {
        const w = world(), log = [], bytes = signed();
        const h = w.open.attempt({ group: 'send', address: ME, what: PAY }).wrap({ beforeBroadcast: async (s) => { log.push(['before', s === bytes, w.open.list('send').entries().length]); },
            onStage: (...a) => log.push(['stage', ...a]), onMultisigEnd: (...a) => log.push(['end', ...a]) });
        await h.beforeBroadcast(bytes); h.onStage('broadcast', { key: 'k' }); h.onMultisigEnd('closed', { text: null });
        assert.deepEqual(log, [['before', true, 0], ['stage', 'broadcast', { key: 'k' }], ['end', 'closed', { text: null }]]);
        const w2 = world(), no = w2.open.attempt({ group: 'send', address: ME, what: PAY }).wrap({ beforeBroadcast: async () => { throw new Error('mine'); } });
        await assert.rejects(no.beforeBroadcast(signed()), /mine/);
        assert.equal(w2.open.list('send').entries().length, 0);
    });
    test('a late word of the tracker does not bring back what the chain has answered', async () => {
        const w = world(), h = await w.hand('ledger', UNSTAKE); w.final = { height: 1032, nonce: 7 };
        assert.deepEqual(states(await w.open.state(ME, 'ledger')), ['gone']);
        h.onStage('waiting', {});
        assert.equal(w.open.list('ledger').entries().length, 0);
    });
    test('multisig: a review closed while sending, and the watch ended without an answer, holds back a second send', async () => {
        assert.equal(reviewEnds.length, 8);
        for (const [m, end] of reviewEnds) {
            const open = m.tone === 'neutral' && m.stage === 'failed';
            const w = world(); w.open.attempt({ group: 'ledger', address: ME, what: UNSTAKE }).wrap({}).onMultisigEnd(...end);
            assert.deepEqual(w.open.list('ledger').entries().map(x => x.kind), open ? ['review'] : [], m.key);
            const next = w.open.attempt({ group: 'ledger', address: ME, what: UNSTAKE }).wrap({}).beforeBroadcast(signed());
            if (open) await assert.rejects(next, { preflight: true }, m.key); else await next;
        }
    });
    test('multisig: approved, closed with a text, closed without one', async () => {
        for (const [outcome, info, kind] of [['approved', {}, 'proposal'], ['closed', { text: 'Not known.' }, 'review'], ['closed', { text: null }, null], ['executed', {}, null]]) {
            const w = world(); w.open.attempt({ group: 'ledger', address: ME, what: UNSTAKE }).wrap({}).onMultisigEnd(outcome, info);
            const list = w.open.list('ledger').entries();
            assert.deepEqual(list.map(x => [x.kind, x.block, x.at]), kind ? [[kind, null, T0]] : []);
            if (kind) {
                assert.deepEqual((await w.open.state(ME, 'ledger')).map(r => [r.state, r.press]), [['open', 'refuse']]);
                w.now += UNKNOWN_MS; assert.deepEqual(await w.open.state(ME, 'ledger'), []);
            }
        }
    });
});

// Every order in which two attempts can go on, by replay: at each point one or both of the waiting steps go on, in either
// order, and the next choice is made after everything ran or after one microtask.
async function everyOrder(make, check) {
    let path = [], runs = 0;
    for (;;) {
        const gates = [], w = make(() => new Promise(go => gates.push(go))), wide = [];
        let done = false; const all = w.run.then(() => { done = true; });
        for (let i = 0; ; i++) {
            if (!gates.length) { await flush(); if (!gates.length) break; }
            const orders = gates.length > 1 ? [[0], [1], [0, 1], [1, 0]] : [[0]], k = path[i] || 0;
            wide[i] = orders.length * 2; path[i] = k;
            const go = orders[k >> 1].map(j => gates[j]);
            for (const g of go) { gates.splice(gates.indexOf(g), 1); g(); }
            if (k & 1) await null; else await flush();
        }
        assert.ok(done, 'every attempt ended'); await all;
        check(w, path.join()); runs++;
        path = path.slice(0, wide.length);
        while (path.length && path.at(-1) + 1 >= wide[path.length - 1]) path.pop();
        if (!path.length) return runs;
        path[path.length - 1]++;
    }
}

describe('two attempts of one account and group are never both handed over', () => {
    const play = (gate, log, name, hooks) => (async () => {
        await gate();
        try { await hooks.beforeBroadcast(signed()); } catch (e) { log.refused.push(e); return; }
        await gate(); log.sent.push(name);
    })();
    const once = (w, gate, group, what, extra = {}) => w.open.attempt({ group, address: ME, what, ...extra }).wrap({ beforeBroadcast: gate });
    const again = (w, gate) => { const s = createUnknownResults({ same, now: () => w.now, list: w.open.list('ledger') }).begin(ME, null, 5n); return { beforeBroadcast: async (b) => { await gate(); s.handed(b); } }; };
    const pairs = {
        'the same transfer': [(w, g) => once(w, g, 'send', PAY), (w, g) => once(w, g, 'send', PAY)],
        'two other transfers': [(w, g) => once(w, g, 'send', PAY), (w, g) => once(w, g, 'send', { ...PAY, to: Y })],
        'Stake and Unstake': [(w, g) => once(w, g, 'ledger', STAKE), (w, g) => once(w, g, 'ledger', UNSTAKE)],
        'Stake again and Unstake': [again, (w, g) => once(w, g, 'ledger', UNSTAKE)],
        'Stake again twice': [again, again]
    };
    for (const [name, make] of Object.entries(pairs)) test(name, async () => {
        const runs = await everyOrder((gate) => {
            const w = world(), log = { sent: [], refused: [] };
            return { log, w, run: Promise.all(make.map((f, i) => play(gate, log, i, f(w, gate)))) };
        }, ({ log, w }, path) => {
            assert.deepEqual([log.sent.length, log.refused.length], [1, 1], path);
            assert.equal(log.refused[0].preflight, true);
            assert.match(log.refused[0].message, /handed to the network a moment ago|has no known result yet/);
            assert.equal(w.open.list(name.includes('transfer') ? 'send' : 'ledger').entries().length, 1);
        });
        assert.ok(runs > 100, `${runs} orders`);
    });
    test('the refused one gets OR-60 with the name of the other', async () => {
        const w = world(); await w.hand('ledger', UNSTAKE);
        await assert.rejects(w.hand('ledger', STAKE), { message: openCopy('OR-60', { noun: 'unstake' }), preflight: true });
        assert.match(openCopy('OR-60', { noun: 'unstake' }), /^Another unstake from this account .* This one was not sent\. Your signature was not used\.$/);
    });
    test('another account, another group and another proposal are never held back', async () => {
        const w = world();
        await w.hand('ledger', UNSTAKE); await w.hand('ledger', UNSTAKE, { address: OTHER });
        await w.hand('send', PAY); await w.hand('second:1', SECOND); await w.hand('second:2', SECOND);
        await assert.rejects(w.hand('second:1', SECOND), { preflight: true });
        await assert.rejects(w.hand('ledger', UNSTAKE, { address: encodeAddress(decodeAddress(ME), 42) }), { preflight: true });
    });
});

describe('Send: the same payment, and a question that was answered', () => {
    const press = async (w, what) => (await w.open.state(ME, 'send', what)).map(r => r.press);
    test('one account in two address formats, one amount in planck', async () => {
        const w = world(); await w.hand('send', { ...PAY, amount: '1' });
        const to42 = encodeAddress(decodeAddress(X), 42);
        for (const [to, amount] of [[X, '1'], [to42, '1.0'], [to42, '01.000000000000'], [X, '1.0000000000009'], [X, 'unreadable']]) assert.deepEqual(await press(w, { action: 'Transfer', to, amount }), ['refuse'], amount);
        assert.deepEqual(await press(w, { action: 'Transfer', to: to42, amount: 'any', planck: 10n ** 12n }), ['refuse']);
        for (const [to, amount] of [[X, '1.000000000001'], [X, '10'], [X, '.1'], [Y, '1']]) assert.deepEqual(await press(w, { action: 'Transfer', to, amount }), ['ask'], amount);
        assert.deepEqual(await press(w, undefined), [null], 'at opening nothing is typed yet');
    });
    test('the answered entry, and only that one, lets the other transfer go', async () => {
        const w = world(), one = await w.hand('send', PAY), other = { ...PAY, to: Y };
        await assert.rejects(w.hand('send', other), { preflight: true });
        const two = await w.hand('send', other, { over: one.entry });
        await assert.rejects(w.hand('send', { ...PAY, amount: '3' }, { over: one.entry }), { preflight: true });
        await w.hand('send', { ...PAY, amount: '3' }, { over: [one.entry, two.entry] });
        assert.equal(w.open.list('send').entries().length, 3);
    });
    test('no answer passes the same payment while it is open, nor anything of the ledger', async () => {
        const w = world(), one = await w.hand('send', PAY), u = await w.hand('ledger', UNSTAKE);
        await assert.rejects(w.hand('send', { ...PAY, amount: '25.0' }, { over: one.entry }), { preflight: true });
        await assert.rejects(w.hand('ledger', STAKE, { over: u.entry }), { preflight: true });
    });
    test('landed or used: the same payment is a question, another one goes, and the answer ends the entry', async () => {
        for (const found of [{ found: false }, { found: true, block: 1005 }]) {
            const w = world(), one = await w.hand('send', PAY); w.final = { height: 1010, nonce: 8 }; w.found = found.found ? found : NOT_FOUND;
            assert.deepEqual(await press(w, PAY), ['ask']);
            assert.deepEqual(await press(w, { ...PAY, amount: '3' }), [null]);
            await assert.rejects(w.hand('send', PAY), { preflight: true });
            const other = await w.hand('send', { ...PAY, amount: '3' }); other.onStage('finalized', {});
            await w.hand('send', PAY, { over: one.entry });
            assert.equal(w.open.list('send').entries().includes(one.entry), false);
            assert.equal(w.open.list('send').entries().length, 1);
        }
    });
    test('an attempt without the words its texts need is refused before anything is signed', () => {
        const w = world();
        for (const [group, what] of [['send', { action: 'Transfer', amount: '1' }], ['ledger', { action: 'Stake' }], ['second:4', { action: 'Second' }], ['ledger', { amount: '1' }], ['ledger', undefined]]) assert.throws(() => w.open.attempt({ group, address: ME, what }), /attempt/);
        assert.throws(() => w.open.attempt({ group: 'ledger', address: '', what: STAKE }), /attempt/);
    });
});

describe('one memory with Stake again', () => {
    const shared = (w) => createUnknownResults({ same, now: () => w.now, list: w.open.list('ledger') });
    test('Unstake holds Stake again back with its own words', async () => {
        const w = world(), mem = shared(w); await w.hand('ledger', UNSTAKE);
        const words = 'An earlier unstake of 50 PDEX, sent at 14:25, has no known result yet. It can still go through.';
        const x = mem.info(ME);
        assert.equal(x.kind, 'sent');
        assert.equal(unknownText(x), words);
        assert.throws(() => mem.begin(ME, null, 1n).handed(signed()), { message: words, preflight: true });
        assert.equal(mem.pending(OTHER), false);
    });
    test('Stake again holds Unstake back in the words it has today, and ends by its last block', async () => {
        const w = world(), mem = shared(w), s = mem.begin(ME, null, 1n); s.handed(signed());
        assert.deepEqual([s.entry.nonce, s.entry.hash, s.entry.block], [7, HASH, 1032]);
        await assert.rejects(w.hand('ledger', UNSTAKE), { message: openCopy('OR-60', { noun: 'Stake again' }), preflight: true });
        const [r] = await w.open.state(ME, 'ledger');
        assert.equal(r.press, 'refuse');
        assert.ok(w.open.text(r.entry, r).startsWith(restakeCopy('RS-94') + ' '));
        assert.ok(w.open.text(r.entry, r).includes(unknownText({ kind: 'sent', at: T0 })));
        w.now += 10 * UNKNOWN_MS;
        assert.equal(mem.pending(ME), true, 'no clock for an entry with a last block');
        w.final = { height: 1032, nonce: 7 };
        const [g] = await w.open.state(ME, 'ledger');
        assert.equal(g.state, 'gone');
        assert.equal(w.open.text(g.entry, g), 'Your Stake again of 0.000000000001 PDEX, sent at 14:25, did not go through and can no longer go through. No fee was charged for it.');
        assert.equal(w.open.text(g.entry, { state: 'used', sure: true }), 'An earlier Stake again of 0.000000000001 PDEX is settled: it went through, or another transaction took its place. The amounts here were read from the chain again. Check them before you sign.');
        assert.equal(mem.pending(ME), false);
        await w.hand('ledger', UNSTAKE);
    });
    test('an amount that is not known is left out, never "some PDEX"', () => {
        const w = world(), mem = shared(w); mem.mark(ME, null);
        assert.equal(w.open.text(w.open.list('ledger').entries()[0], { state: 'gone' }), 'Your Stake again, sent at 14:25, did not go through and can no longer go through. No fee was charged for it.');
        for (const file of ['script.js', 'lib/restake.js']) assert.doesNotMatch(readRepo(file, import.meta.url), /: 'some'/);
    });
    test('without a list it is the memory of today: a clock and no last block', () => {
        let now = T0; const mem = createUnknownResults({ same, now: () => now }), s = mem.begin(ME, null, 1n); s.handed(signed());
        assert.equal(s.entry.block, null);
        assert.equal(s.entry.nonce, 7);
        assert.throws(() => mem.begin(ME, null, 1n).handed(), { preflight: true });
        now += UNKNOWN_MS; assert.equal(mem.pending(ME), false);
    });
    test('a transfer holds neither back, and staking never holds a transfer', async () => {
        const w = world(), mem = shared(w); await w.hand('send', PAY);
        assert.equal(mem.pending(ME), false);
        mem.begin(ME, null, 1n).handed(signed());
        const other = world(), m2 = shared(other); m2.begin(ME, null, 1n).handed(signed());
        await other.hand('send', PAY);
    });
});

describe('the words', () => {
    test('every text of the list, no dash, and no gap is ever shown', () => {
        for (const id of ['OR-10', 'OR-11', 'OR-12', 'OR-13', 'OR-14', 'OR-15', 'OR-20', 'OR-22', 'OR-23', 'OR-24', 'OR-30', 'OR-31', 'OR-32', 'OR-33', 'OR-34', 'OR-34b', 'OR-40', 'OR-60']) assert.ok(OR_COPY[id], id);
        assert.equal(OR_COPY['OR-41'], undefined); assert.equal(OR_COPY['OR-50'], undefined);
        assert.doesNotMatch(Object.values(OR_COPY).join(), /[\u2013\u2014]/);
        assert.throws(() => openCopy('OR-10', { action: 'Stake' }), /OR-10/);
        assert.throws(() => openCopy('OR-99'), /OR-99/);
    });
    test('open: what, when, until which block, and what happened at the press', async () => {
        const w = world(), text = w.open.text;
        await w.hand('ledger', UNSTAKE); w.final = { height: 1007, nonce: 7 };
        const [r] = await w.open.state(ME, 'ledger');
        const base = 'An earlier unstake of 50 PDEX, sent at 14:25, has no known result yet. It can still go through.';
        assert.equal(text(r.entry, r), `${base} This can take until block 1,032, about 5 minutes at most. Press the button again to check.`);
        assert.equal(text(r.entry, { ...r, pressed: true }), `${text(r.entry, r)} Nothing was signed now.`);
        w.final = { height: 1031, nonce: 7 };
        const [soon] = await w.open.state(ME, 'ledger');
        assert.match(text(soon.entry, soon), /, about 1 minute at most\./);
        w.final = null;
        const [bad] = await w.open.state(ME, 'ledger');
        assert.ok(text(bad.entry, bad).startsWith(base));
        assert.doesNotMatch(text(bad.entry, bad), /Press the button again/, 'one of the two, not both');
        assert.match(text(bad.entry, bad), /The check did not get an answer from the chain\. Try again in a moment\.$/);
    });
    test('gone, used and landed; a proposal; an entry without a last block names none', async () => {
        const w = world(), t = (x, state, more = {}) => w.open.text(x, { state, checked: true, ...more });
        const u = (await w.hand('ledger', UNSTAKE)).entry, p = (await w.hand('send', PAY, { bytes: { ...signed(), era: immortal() } })).entry;
        const to = `${X.slice(0, 6)}...${X.slice(-4)}`;
        assert.equal(t(u, 'gone'), 'Your unstake of 50 PDEX, sent at 14:25, did not go through and can no longer go through. No fee was charged for it.');
        assert.equal(t(u, 'used', { sure: true }), 'An earlier unstake of 50 PDEX is settled: it went through, or another transaction took its place. The amounts here were read from the chain again. Check them before you sign.');
        assert.equal(t(u, 'used'), 'An earlier unstake of 50 PDEX is over: it went through, or it can no longer go through. The amounts here were read from the chain again. Check them before you sign.');
        assert.equal(t(p, 'open'), `You sent 25 PDEX to ${to} at 14:25 and the result is not known yet. To avoid paying twice, it cannot be sent again yet. ${openCopy('OR-12b')}`);
        assert.equal(t(p, 'landed', { block: 8412077 }), `Your transfer of 25 PDEX to ${to}, sent at 14:25, is in block 8,412,077. Its page shows whether it succeeded.`);
        const its = `Your transfer of 25 PDEX to ${to}, sent at 14:25, is`, over = 'over: it went through, or it can no longer go through.', look = 'Check your account before you send again.';
        assert.equal(t(p, 'used', { sure: true, searched: true }), `${its} settled: it went through, or another transaction took its place. This page did not find it in the newest blocks. ${look}`);
        assert.equal(t(p, 'used', { searched: true }), `${its} ${over} This page did not find it in the newest blocks. ${look}`);
        for (const sure of [true, false]) assert.equal(t(p, 'used', { sure, searched: false }), `${its} ${over} The search for it got no answer. ${look}`);
        assert.equal(t(p, 'gone'), `Your transfer of 25 PDEX to ${to}, sent at 14:25, did not go through and can no longer go through. No fee was charged for it.`);
        w.open.attempt({ group: 'ledger', address: OTHER, what: STAKE }).wrap({}).onMultisigEnd('approved', {});
        assert.equal(t(w.open.list('ledger').entries().at(-1), 'open'), 'Your approval for the stake of 10 PDEX is recorded. Nothing has moved yet. It runs when enough signers approve.');
    });
    test('an amount is grouped as everywhere else; what is kept and compared stays as it was typed', async () => {
        const what = { ...PAY, amount: '12500.5' }, w = world(), p = (await w.hand('send', what)).entry, u = (await w.hand('ledger', { ...UNSTAKE, amount: '1234567.001' })).entry;
        for (const [x, said] of [[p, '12,500.5 PDEX'], [u, '1,234,567.001 PDEX']]) for (const failed of [false, true]) {
            x.failed = failed;
            for (const text of [...(x === p ? [w.open.question(x, { state: 'open' }).body] : []), ...['open', 'gone', 'used', 'landed'].filter(s => x === p || s !== 'landed').map(state => w.open.text(x, { state, checked: true, block: 1005 }))]) { assert.ok(text.includes(said), text); assert.doesNotMatch(text, /\d{4,}/); }
        }
        assert.match(openWords({ action: 'Stake again', amount: '1,250', at: 1, kind: 'sent' }), /Stake again of 1,250 PDEX,/, 'grouped once');
        assert.match(openWords({ what: { action: 'Unstake', amount: '+12500' }, at: 1, kind: 'sent' }), /unstake of 12,500 PDEX,/, 'a typed plus sign is no part of the amount');
        assert.deepEqual([p.what, u.what.amount], [what, '1234567.001']); p.failed = false;
        assert.deepEqual(await Promise.all(['12500.50', '12500.6'].map(async (amount) => (await w.open.state(ME, 'send', { ...what, amount }))[0].press)), ['refuse', 'ask']);
    });
    test('the question of an open transfer and of one that is no longer waiting', async () => {
        const w = world(), x = (await w.hand('send', PAY)).entry, to = `${X.slice(0, 6)}...${X.slice(-4)}`;
        assert.deepEqual(w.open.question(x, { state: 'open' }), { title: 'Send this one as well?', back: 'Go back', go: 'Send this one as well',
            body: `An earlier transfer of 25 PDEX to ${to}, sent at 14:25, has no known result yet. It can still go through. If you continue, both can be paid.` });
        assert.deepEqual(w.open.question(x, { state: 'landed', block: 1005 }), { title: 'Send the same transfer again?', back: 'Go back', go: 'Send it a second time', body: w.open.text(x, { state: 'landed', block: 1005 }) });
    });
});

describe('the module', () => {
    test('imports nothing, touches no page, and is on the MONEY list', () => {
        const code = readRepo('lib/open-result.js', import.meta.url);
        assert.doesNotMatch(code, /^\s*(import|export .* from)\b/m);
        assert.doesNotMatch(code, /\b(document|window|localStorage|sessionStorage|fetch)\b[.(]/);
        assert.match(readRepo('AGENTS.md', import.meta.url), /`lib\/open-result\.js`/);
        assert.equal(typeof createOpenList({ now: () => 0 }).put, 'function');
    });
});
