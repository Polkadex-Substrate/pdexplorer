// A fake chain for the payout bot tests (#199). No network: the api is a plain object whose queries answer from
// an in-memory state, while its consts and tx builders are the REAL ones of mainnet runtime 394 (a real
// ApiPromise booted from test/fixtures/metadata-mainnet-394.json through the mock provider), so the planner works
// with the chain's own block limits and the calls the bot builds are real staking.payoutStakersByPage and
// utility.forceBatch calls. The chain adapter (connect, paymentInfo, submit, ...) is the seam the bot injects;
// submit here never signs anything: it records the calls and answers with event records.
//
// Addresses are public keys 0x01.., 0x02.. (no one's account). The only secrets used are the public Substrate
// development phrase and seeds, which belong to no one.

import { ApiPromise } from '@polkadot/api';
import { Keyring } from '@polkadot/keyring';
import { cryptoWaitReady, encodeAddress, decodeAddress } from '@polkadot/util-crypto';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFixture } from './extrinsic-builders.js';
import { mockProvider } from './mock-provider.js';

export const MAINNET_GENESIS = '0x3920bcb4960a1eef5580cd5367ff3f430eef052774f78468852f7b9cb39f8a3c';
export const PDEX = 1_000_000_000_000n;
export const addr = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
export const V1 = addr(1);
export const V2 = addr(2);
export const V3 = addr(3);
export const ZERO_ACCOUNT = encodeAddress(new Uint8Array(32), 88);

// Public Substrate development secrets (in every Substrate tutorial): never a real account.
export const DEV_PHRASE = 'bottom drive obey lake curtain smoke basket hold race lonely fit walk';
export const DEV_SEED_HEX = '0xe5be9a5092b81bca64be81d212e7f2f9eba183bb7a90954f7b76361f6edb5c0a';
export const KEYSTORE_PASSWORD = 'pdx-test-only-password-71c9';

export const FIXTURE_PATH = new URL('../fixtures/payout-bot.config.example.json', import.meta.url);
export const fixtureText = () => readFileSync(FIXTURE_PATH, 'utf8');

let booted = null;
export async function real394() {
    if (!booted) {
        const fx = loadFixture('metadata-mainnet-394.json');
        booted = await ApiPromise.create({ provider: mockProvider({ metadataHex: fx.metadata, specVersion: fx.specVersion, specName: fx.specName, transactionVersion: fx.transactionVersion }).provider, noInitWarn: true });
    }
    return booted;
}
export async function closeReal() { if (booted) { const a = booted; booted = null; await a.disconnect(); } }

export async function devKeys() {
    await cryptoWaitReady();
    const kr = new Keyring({ type: 'sr25519', ss58Format: 88 });
    const phrase = kr.addFromMnemonic(DEV_PHRASE);
    const seed = kr.addFromUri(DEV_SEED_HEX);
    const bob = kr.addFromUri('//Bob');
    return { phraseAddress: phrase.address, seedAddress: seed.address, keystoreAddress: bob.address, keystoreJson: JSON.stringify(bob.toJson(KEYSTORE_PASSWORD)) };
}

// The weight TransactionPaymentApi reports, by what the call holds (the payout-split test's estimate for 394).
const PER_CALL = { refTime: 132_386_000_000n, proofSize: 997_088n };
const BATCH_BASE = 5_000_000n, BATCH_PER_ITEM = 5_000_000n;
export function weightOf(tx) {
    const m = tx.method;
    const n = m.section === 'utility' ? m.args[0].length : 1;
    const over = m.section === 'utility' ? BATCH_BASE + BATCH_PER_ITEM * BigInt(n) : 0n;
    return { refTime: PER_CALL.refTime * BigInt(n) + over, proofSize: PER_CALL.proofSize * BigInt(n) };
}
// About 0.015 PDEX for one payout and 0.028 for four (the measured mainnet fees).
export function feeOf(tx) {
    const n = tx.method.section === 'utility' ? tx.method.args[0].length : 1;
    return n === 1 ? 15_000_000_000n : 10_000_000_000n + 4_500_000_000n * BigInt(n);
}
// The (validator, era, page) of every payout in a built tx.
export function callsOf(tx) {
    const m = tx.method;
    const list = m.section === 'utility' ? Array.from(m.args[0]) : [m];
    return list.map(c => ({ validator: c.args[0].toString(), era: Number(c.args[1].toString()), page: Number(c.args[2].toString()) }));
}

const some = (v) => ({ isSome: true, isNone: false, unwrap: () => v, toString: () => String(v) });
const NONE = Object.freeze({ isSome: false, isNone: true, unwrap() { throw new Error('unwrap of None'); }, toString: () => '' });
const key = (...args) => ({ args: args.map(a => ({ toString: () => String(a), toNumber: () => Number(a) })) });

// Module errors of the fake registry: index 9 is staking.
export const ERRORS = { AlreadyClaimed: 14, NotStash: 0, InvalidEraToReward: 12 };
const ERROR_NAMES = Object.fromEntries(Object.entries(ERRORS).map(([k, v]) => [v, k]));
const moduleError = (name) => ({ isModule: true, asModule: { index: 9, error: ERRORS[name] }, toString: () => `{"module":{"index":9,"error":${ERRORS[name]}}}` });
const rec = (section, method, data = []) => ({ phase: { isApplyExtrinsic: true }, event: { section, method, data } });

/**
 * world(real, opts)
 *   opts.activeEra, opts.currentEra, opts.best, opts.genesis, opts.free (planck), opts.bonded (stashes bonded now)
 *   opts.pointsPrefix   the SS58 prefix the reward point keys are written in (88 by default; the bot compares by
 *                       public key, so another prefix must find the same validator)
 * State (w.st): epoch (bumped to say the provider reconnected), deathOffset (blocks from the best block to the
 * signed transaction's death block), submitMode 'finalize' | 'timeout' | 'reject'.
 * Methods:
 *   owe(validator, era, { pages = 1, claimed = [], points = 10, legacy = false, reward = true })
 *   failWith(validator, era, page, errorName)   the next submit answers ItemFailed for that call
 */
export function world(real, opts = {}) {
    const st = {
        activeEra: opts.activeEra ?? 1300,
        currentEra: opts.currentEra ?? opts.activeEra ?? 1300,
        best: opts.best ?? 5_000_000,
        genesis: opts.genesis ?? MAINNET_GENESIS,
        free: opts.free ?? 10n * PDEX,
        bonded: new Set(opts.bonded ?? [V1, V2, V3]),
        feeStaking: false,
        eras: new Map(),
        legacyClaimed: new Map(),
        fail: new Map(),
        submitMode: 'finalize',
        readFails: false,
        epoch: 0,
        deathOffset: 64
    };
    const w = { st, built: [], submits: [], signs: [], feeAsks: [], connects: 0, disconnected: false, reads: [] };
    const pointsKey = (v) => (opts.pointsPrefix && opts.pointsPrefix !== 88 ? encodeAddress(decodeAddress(v), opts.pointsPrefix) : v);
    const eraRec = (era) => {
        era = Number(era);
        if (!st.eras.has(era)) st.eras.set(era, { reward: null, points: new Map(), overview: new Map(), claimed: new Map() });
        return st.eras.get(era);
    };
    w.owe = (validator, era, { pages = 1, claimed = [], points = 10, legacy = false, reward = true } = {}) => {
        const e = eraRec(era);
        if (reward) e.reward = 1000n * PDEX;
        e.points.set(validator, points);
        if (!legacy) e.overview.set(validator, { pageCount: pages, own: PDEX, total: 2n * PDEX, nominatorCount: 3 });
        e.claimed.set(validator, claimed.slice());
        return w;
    };
    w.legacyPaid = (validator, era) => { const s = st.legacyClaimed.get(validator) || []; s.push(Number(era)); st.legacyClaimed.set(validator, s); return w; };
    w.failWith = (validator, era, page, name) => { st.fail.set(`${validator}:${era}:${page}`, name); return w; };
    const guard = (what) => { w.reads.push(what); if (st.readFails) throw new Error('RPC-CORE: state_getStorage failed (test)'); };

    const staking = {
        activeEra: async () => { guard('activeEra'); return some({ index: { toNumber: () => st.activeEra, toString: () => String(st.activeEra) }, start: some(0) }); },
        currentEra: async () => { guard('currentEra'); return some(st.currentEra); },
        erasValidatorReward: async (era) => { guard('erasValidatorReward'); const e = st.eras.get(Number(era)); return e && e.reward != null ? some(e.reward) : NONE; },
        erasRewardPoints: async (era) => {
            guard('erasRewardPoints');
            const e = st.eras.get(Number(era));
            const individual = new Map();
            let total = 0;
            if (e) for (const [v, p] of e.points) { const k = pointsKey(v); individual.set({ toString: () => k }, p); total += p; }
            return { total, individual };
        },
        erasStakersOverview: Object.assign(async (era, v) => {
            guard('erasStakersOverview');
            const e = st.eras.get(Number(era));
            const o = e && e.overview.get(String(v));
            return o ? some(o) : NONE;
        }, {
            entries: async (era) => {
                guard('erasStakersOverview.entries');
                const e = st.eras.get(Number(era));
                return e ? [...e.overview].map(([v, o]) => [key(era, v), some(o)]) : [];
            }
        }),
        erasStakersClipped: Object.assign(async () => ({ total: 0, own: 0, others: [] }), {
            entries: async (era) => {
                guard('erasStakersClipped.entries');
                const e = st.eras.get(Number(era));
                if (!e) return [];
                return [...e.points.keys()].filter(v => !e.overview.has(v)).map(v => [key(era, v), { total: 2n * PDEX, own: PDEX, others: [{ who: v, value: PDEX }] }]);
            }
        }),
        claimedRewards: Object.assign(async (era, v) => {
            guard('claimedRewards');
            const e = st.eras.get(Number(era));
            return (e && e.claimed.get(String(v))) || [];
        }, {
            entries: async (era) => {
                guard('claimedRewards.entries');
                const e = st.eras.get(Number(era));
                return e ? [...e.claimed].filter(([, p]) => p.length).map(([v, p]) => [key(era, v), p.slice()]) : [];
            }
        }),
        bonded: async (v) => { guard('bonded'); return st.bonded.has(String(v)) || (st.feeStaking && String(v) === w.feeAddress) ? some(String(v)) : NONE; },
        ledger: async (c) => {
            guard('ledger');
            c = String(c);
            if (st.feeController && c === w.feeAddress) return some({ stash: addr(77), legacyClaimedRewards: [] });
            if (st.bonded.has(c)) return some({ stash: c, legacyClaimedRewards: (st.legacyClaimed.get(c) || []).slice() });
            return NONE;
        }
    };
    const api = {
        genesisHash: { toHex: () => st.genesis },
        consts: real.consts,
        registry: {
            chainDecimals: [12],
            chainSS58: 88,
            findMetaError: ({ index, error }) => ({ section: Number(index) === 9 ? 'staking' : 'unknown', name: ERROR_NAMES[Number(error)] || 'Other', docs: [] })
        },
        query: {
            staking,
            system: { account: async (a) => { guard('system.account'); return { data: { free: st.free, reserved: 0n, frozen: 0n } }; } }
        },
        tx: {
            staking: {
                payoutStakersByPage: (v, era, page) => {
                    w.built.push({ validator: String(v), era: Number(era), page: Number(page) });
                    return real.tx.staking.payoutStakersByPage(v, era, page);
                }
            },
            utility: { forceBatch: (calls) => real.tx.utility.forceBatch(calls) }
        }
    };
    w.api = api;

    w.chain = {
        api,
        endpoint: 'wss://rpc.example.invalid',
        get genesisHash() { return st.genesis; },
        specVersion: 394,
        decimals: 12,
        readGenesis: async () => { w.genesisReads = (w.genesisReads || 0) + 1; return st.genesis; },
        epoch: () => st.epoch,
        paymentInfo: async (tx, address) => { w.feeAsks.push(String(address)); return { weight: weightOf(tx), partialFee: feeOf(tx) }; },
        nextNonce: async () => 7,
        bestBlock: async () => st.best,
        // sign: never signs; answers like chain.js sign (the death block of the mortal era it would use).
        sign: async (tx, pair, options = {}) => {
            const signed = { tx, address: pair && pair.address, options: { nonce: options.nonce, mortalBlocks: options.mortalBlocks, tip: options.tip },
                txHash: '0x' + String(w.signs.length + 1).padStart(64, '0'), pendingUntilBlock: st.best + st.deathOffset };
            w.signs.push(signed);
            return signed;
        },
        // The old one-step form, kept so a bot that signs and sends in one call still works against this fake.
        submit: async (tx, pair, options = {}) => w.chain.send(await w.chain.sign(tx, pair, options), options),
        send: async (signed, options = {}) => {
            const tx = signed.tx, pair = { address: signed.address };
            const calls = callsOf(tx);
            w.submits.push({ calls, address: signed.address, options: { ...signed.options, timeoutMs: options.timeoutMs } });
            const txHash = signed.txHash;
            if (typeof options.onSubmitted === 'function') options.onSubmitted(txHash);
            if (st.submitMode === 'timeout') return { finalized: false, txHash };
            if (st.submitMode === 'reject') return { finalized: false, rejected: true, txHash, error: '1010: Invalid Transaction: Transaction is outdated' };
            const events = [];
            const fails = calls.map(c => st.fail.get(`${c.validator}:${c.era}:${c.page}`) || null);
            calls.forEach((c, i) => {
                if (fails[i]) { events.push(rec('utility', 'ItemFailed', [moduleError(fails[i])])); return; }
                const e = st.eras.get(c.era);
                if (e) e.claimed.set(c.validator, (e.claimed.get(c.validator) || []).concat([c.page]));
                events.push(rec('staking', 'PayoutStarted', [c.era, c.validator, c.page]));
                if (calls.length > 1 || tx.method.section === 'utility') events.push(rec('utility', 'ItemCompleted', []));
            });
            st.fail.clear();
            const fee = feeOf(tx) - 1_000_000_000n;   // the actual fee is a little under the estimate
            if (tx.method.section === 'utility') events.push(rec('utility', fails.some(Boolean) ? 'BatchCompletedWithErrors' : 'BatchCompleted', []));
            events.push(rec('transactionPayment', 'TransactionFeePaid', [pair && pair.address, fee.toString(), '0']));
            if (tx.method.section !== 'utility' && fails[0]) events.push(rec('system', 'ExtrinsicFailed', [moduleError(fails[0]), {}]));
            else events.push(rec('system', 'ExtrinsicSuccess', [{}]));
            st.best += 3;
            return { finalized: true, txHash, blockHash: '0x' + 'ab'.repeat(32), blockNumber: st.best, events };
        },
        disconnect: async () => { w.disconnected = true; }
    };
    w.connect = async (endpoints) => { w.connects++; w.endpoints = endpoints; return w.chain; };
    return w;
}

// Temporary folders: every test file calls cleanupTmp() in its after() hook, so nothing is left in TMPDIR.
const made = [];
export function tmp(prefix = 'payout-bot-') { const d = mkdtempSync(join(tmpdir(), prefix)); made.push(d); return d; }
export function cleanupTmp() { while (made.length) { try { rmSync(made.pop(), { recursive: true, force: true }); } catch (e) { /* gone */ } } }
export const tmpCount = () => made.length;

// Writes payout-bot.config.json in `dir` from the fixture, with `over` applied. Returns its path.
export function writeConfig(dir, over = {}) {
    const base = JSON.parse(fixtureText());
    base.validators = [V1, V2];
    const cfg = { ...base, ...over };
    for (const k of Object.keys(over)) if (over[k] === undefined) delete cfg[k];
    const file = join(dir, 'payout-bot.config.json');
    writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
    return file;
}
export function writeSecret(dir, name, text, mode = 0o600) {
    const file = join(dir, name);
    writeFileSync(file, text);
    chmodSync(file, mode);
    return file;
}

// Runs the CLI entry in process with the fake chain; returns { code, out, events }.
export async function runCli(main, w, argv, extra = {}) {
    const out = [];
    const code = await main({ argv, env: extra.env || {}, write: (s) => out.push(String(s)), connect: w ? w.connect : async () => { throw new Error('no chain in this test'); }, now: extra.now, sleep: extra.sleep, stopping: extra.stopping, maxChecks: extra.maxChecks, proc: extra.proc, exit: extra.exit, heartbeatMs: extra.heartbeatMs });
    const text = out.join('');
    const events = text.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l));
    return { code, out: text, events };
}
export const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
export { existsSync };
