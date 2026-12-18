// #199 payout bot: one run (spec 2.3, 2.7, 2.9). The chain is a fake with the real mainnet 394 constants and call
// builders (test/helpers/payout-bot-world.js); the signer is a mock that records what it is handed. Nothing is
// signed, nothing touches a network.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { main } from '../payout-bot/index.js';
import {
    real394, closeReal, world, devKeys, tmp, writeConfig, writeSecret, runCli, readJson, existsSync,
    V1, V2, V3, ZERO_ACCOUNT, DEV_PHRASE, PDEX
} from './helpers/payout-bot-world.js';

let real, keys;
before(async () => { real = await real394(); keys = await devKeys(); });
after(async () => { await closeReal(); });

const ev = (r, name) => r.events.filter(e => e.event === name);
const one = (r, name) => { const l = ev(r, name); assert.equal(l.length, 1, `expected one ${name} line, got ${l.length}: ${r.out}`); return l[0]; };
const NOW = () => new Date('2026-12-18T10:00:00Z');

// A live config in a fresh folder: the dev phrase as the fee key (mode 600), feeAddress its address.
function live(over = {}) {
    const dir = tmp();
    writeSecret(dir, 'fee-account.key', DEV_PHRASE + '\n');
    const file = writeConfig(dir, { dryRun: false, feeAddress: keys.phraseAddress, ...over });
    return { dir, file };
}
function dry(over = {}) {
    const dir = tmp();
    return { dir, file: writeConfig(dir, over) };
}
const once = (w, file, extra = []) => runCli(main, w, ['--config', file, '--once', ...extra], { now: NOW });

describe('payout bot: chain refusals (exit 4)', () => {
    test('genesis mismatch: exit 4 with the exact words, disconnected, the signer is never called', async () => {
        const w = world(real, { genesis: '0x' + '11'.repeat(32) }).owe(V1, 1290);
        const { file } = live();
        const r = await once(w, file);
        assert.equal(r.code, 4);
        assert.ok(r.events.some(e => e.event === 'refused' && e.msg === 'Refusing to run: the chain\'s genesis hash is not the configured one.'), r.out);
        assert.equal(w.submits.length, 0);
        assert.equal(w.built.length, 0, 'a call was built on the wrong chain');
        assert.equal(w.disconnected, true);
    });
    test('a chain without payoutStakersByPage or forceBatch, or with other decimals, is refused', async () => {
        const w1 = world(real).owe(V1, 1290);
        w1.api.tx.utility = {};
        const r1 = await once(w1, dry().file);
        assert.equal(r1.code, 4);
        assert.ok(r1.events.some(e => e.event === 'refused' && e.msg === 'Refusing to run: the chain has no staking.payoutStakersByPage or utility.forceBatch.'), r1.out);
        const w2 = world(real).owe(V1, 1290);
        w2.chain.decimals = 18;
        const r2 = await once(w2, dry().file);
        assert.equal(r2.code, 4);
        assert.ok(r2.events.some(e => e.event === 'refused' && e.msg === 'Refusing to run: the chain does not use 12 decimals.'), r2.out);
    });
    test('no endpoint answers: exit 4', async () => {
        const r = await runCli(main, { connect: async () => { throw new Error('timeout'); } }, ['--config', dry().file, '--once'], { now: NOW });
        assert.equal(r.code, 4);
        assert.ok(r.events.some(e => e.event === 'refused' && e.msg === 'Refusing to run: could not connect to any rpc endpoint.'), r.out);
    });
    test('the connected chain line names the endpoint, the genesis and the spec version', async () => {
        const w = world(real);
        const r = await once(w, dry().file);
        assert.equal(r.code, 0);
        const c = one(r, 'chain_connected');
        assert.equal(c.endpoint, 'wss://rpc.example.invalid');
        assert.equal(c.specVersion, 394);
        assert.equal(c.genesis, w.st.genesis);
        assert.deepEqual(w.endpoints, ['wss://rpc.polkadex.ee']);
    });
});

describe('payout bot: dry run (the default)', () => {
    test('unpaid entries: no key file is opened, nothing is signed, dry_run_part and the closing line, exit 0', async () => {
        const w = world(real).owe(V1, 1290).owe(V2, 1291);
        const { dir, file } = dry();
        assert.equal(existsSync(join(dir, 'fee-account.key')), false);
        const r = await once(w, file);
        assert.equal(r.code, 0, r.out);
        assert.equal(w.submits.length, 0);
        const part = one(r, 'dry_run_part');
        assert.deepEqual(part.entries, [{ validator: V1, era: 1290, page: 0 }, { validator: V2, era: 1291, page: 0 }]);
        assert.equal(part.feePlanck, (10_000_000_000n + 4_500_000_000n * 2n).toString());
        assert.ok(r.events.some(e => e.msg === 'Dry run: nothing was signed or sent.'), r.out);
        assert.ok(w.feeAsks.every(a => a === ZERO_ACCOUNT), 'without a feeAddress the fee is estimated for the all-zero account');
        assert.equal(ev(r, 'refused').length, 0);
        const st = readJson(join(dir, 'payout-bot.status.json'));
        assert.equal(st.state, 'dry-run');
        assert.equal(st.dryRun, true);
    });
    test('--dry-run forces dry run on a live config: the key is not read (it does not even exist)', async () => {
        const w = world(real).owe(V1, 1290);
        const dir = tmp();
        const file = writeConfig(dir, { dryRun: false, feeAddress: keys.phraseAddress });
        const r = await once(w, file, ['--dry-run']);
        assert.equal(r.code, 0, r.out);
        assert.equal(w.submits.length, 0);
        assert.equal(one(r, 'dry_run_part').entries.length, 1);
        assert.ok(w.feeAsks.every(a => a === keys.phraseAddress), 'the fee is estimated for the configured fee account');
    });
    test('nothing owed: no call is built, exit 0', async () => {
        const w = world(real);
        const r = await once(w, dry().file);
        assert.equal(r.code, 0);
        assert.equal(w.built.length, 0);
        assert.equal(ev(r, 'dry_run_part').length, 0);
        assert.equal(one(r, 'owed_found').entries, 0);
    });
});

describe('payout bot: what is owed (list and all mode)', () => {
    test('the window is currentEra - historyDepth to activeEra - 1; eras without a reward and validators with zero points are skipped', async () => {
        const w = world(real, { activeEra: 1300, currentEra: 1300 })
            .owe(V1, 1215).owe(V1, 1216).owe(V1, 1299).owe(V1, 1300)
            .owe(V2, 1250, { points: 0 })
            .owe(V1, 1251, { reward: false });
        const r = await once(w, dry().file);
        assert.equal(r.code, 0, r.out);
        assert.deepEqual(one(r, 'dry_run_part').entries, [{ validator: V1, era: 1216, page: 0 }, { validator: V1, era: 1299, page: 0 }]);
        const owed = one(r, 'owed_found');
        assert.equal(owed.entries, 2);
        assert.equal(owed.oldestEra, 1216);
    });
    test('pages: every unclaimed page of a paged era; a legacy era is page 0 unless the ledger lists it', async () => {
        const w = world(real).owe(V1, 1290, { pages: 3, claimed: [1] }).owe(V2, 1291, { legacy: true }).owe(V3, 1291, { legacy: true }).legacyPaid(V3, 1291)
            .owe(V3, 1292, { pages: 0 });
        const r = await once(w, dry({ validators: [V1, V2, V3] }).file);
        assert.equal(r.code, 0, r.out);
        assert.deepEqual(one(r, 'dry_run_part').entries, [
            { validator: V1, era: 1290, page: 0 }, { validator: V1, era: 1290, page: 2 },
            { validator: V2, era: 1291, page: 0 }, { validator: V3, era: 1292, page: 0 }]);
    });
    test('all mode: every validator with rewards owed, from the era scans', async () => {
        const w = world(real).owe(V1, 1290, { pages: 2, claimed: [0] }).owe(V3, 1291, { legacy: true }).owe(V2, 1291, { legacy: true }).legacyPaid(V2, 1291)
            .owe(V2, 1292, { points: 0 }).owe(V1, 1293, { claimed: [0] });
        const r = await once(w, dry({ mode: 'all', validators: [] }).file);
        assert.equal(r.code, 0, r.out);
        assert.deepEqual(one(r, 'dry_run_part').entries, [{ validator: V1, era: 1290, page: 1 }, { validator: V3, era: 1291, page: 0 }]);
        assert.ok(w.reads.includes('erasStakersOverview.entries') && w.reads.includes('claimedRewards.entries'));
    });
    test('a failed chain read aborts the run: exit 1, nothing planned or signed', async () => {
        const w = world(real).owe(V1, 1290);
        const { file } = live();
        w.st.readFails = true;
        const r = await once(w, file);
        assert.equal(r.code, 1);
        assert.equal(w.built.length, 0);
        assert.equal(w.submits.length, 0);
        assert.ok(ev(r, 'error').length >= 1);
    });
});

describe('payout bot: validators that are not bonded (#192)', () => {
    test('are in no built call and one validator_not_bonded line names each, with the count skipped', async () => {
        const w = world(real, { bonded: [V1] }).owe(V1, 1290).owe(V2, 1290).owe(V2, 1291);
        const { file } = live();
        const r = await once(w, file);
        assert.equal(r.code, 0, r.out);
        assert.ok(w.built.length > 0);
        assert.ok(w.built.every(c => c.validator !== V2), 'a call for a validator that is not bonded was built');
        assert.deepEqual(w.submits.flatMap(s => s.calls), [{ validator: V1, era: 1290, page: 0 }]);
        const nb = one(r, 'validator_not_bonded');
        assert.equal(nb.validator, V2);
        assert.equal(nb.entries, 2);
        assert.equal(one(r, 'run_done').lastRun.skippedNotBonded, 2);
    });
});

describe('payout bot: planning with the 394 limits', () => {
    const forty = (w) => { for (let i = 0; i < 20; i++) { w.owe(V2, 1269 - i); w.owe(V1, 1250 + i); } return w; };
    test('40 entries: parts of at most 14, oldest era first (dry run, no cap)', async () => {
        const w = forty(world(real));
        const r = await once(w, dry({ maxCallsPerRun: 300 }).file);
        assert.equal(r.code, 0, r.out);
        const parts = ev(r, 'dry_run_part').map(p => p.entries);
        assert.deepEqual(parts.map(p => p.length), [14, 14, 12]);
        const eras = parts.flat().map(e => e.era);
        assert.deepEqual(eras, eras.slice().sort((a, b) => a - b), 'not oldest first');
        assert.equal(new Set(parts.flat().map(e => `${e.validator}:${e.era}`)).size, 40);
    });
    test('maxCallsPerRun 28 submits 28, the oldest, in two parts of 14; nonce, mortality 64 and no tip', async () => {
        const w = forty(world(real));
        const { dir, file } = live();
        const r = await once(w, file);
        assert.equal(r.code, 0, r.out);
        assert.deepEqual(w.submits.map(s => s.calls.length), [14, 14]);
        const sent = w.submits.flatMap(s => s.calls).map(c => c.era);
        assert.deepEqual(sent, Array.from({ length: 14 }, (_, i) => 1250 + i).flatMap(e => [e, e]));
        for (const s of w.submits) {
            assert.equal(s.address, keys.phraseAddress);
            assert.equal(s.options.nonce, 7);
            assert.equal(s.options.mortalBlocks, 64);
            assert.equal(s.options.tip, 0);
        }
        assert.equal(ev(r, 'part_submitted').length, 2);
        assert.equal(ev(r, 'part_finalized').length, 2);
        const done = one(r, 'run_done').lastRun;
        assert.equal(done.submitted, 28);
        assert.equal(done.paid, 28);
        assert.equal(done.parts, 2);
        const st = readJson(join(dir, 'payout-bot.status.json'));
        assert.equal(st.lastRun.submitted, 28);
        assert.notEqual(st.lastEraDone, 1300, 'work is left, so the era is not done');
    });
    test('a plan the chain refuses (one call over the block) stops the run with exit 6', async () => {
        const w = world(real).owe(V1, 1290);
        w.chain.paymentInfo = async () => ({ weight: { refTime: 10n ** 15n, proofSize: 10n ** 9n }, partialFee: 1n });
        const { file } = live();
        const r = await once(w, file);
        assert.equal(r.code, 6);
        assert.equal(w.submits.length, 0);
    });
});

describe('payout bot: forceBatch results', () => {
    test('one ItemFailed AlreadyClaimed: the other calls count as paid, logged at info, exit 0', async () => {
        const w = world(real).owe(V1, 1290).owe(V1, 1291).owe(V1, 1292).failWith(V1, 1291, 0, 'AlreadyClaimed');
        const { file } = live();
        const r = await once(w, file);
        assert.equal(r.code, 0, r.out);
        const ac = one(r, 'call_already_claimed');
        assert.equal(ac.level, 'info');
        assert.equal(ac.era, 1291);
        assert.equal(ev(r, 'call_failed').length, 0);
        const done = one(r, 'run_done').lastRun;
        assert.equal(done.paid, 2);
        assert.equal(done.alreadyClaimed, 1);
        assert.equal(done.failed, 0);
    });
    test('one ItemFailed NotStash: exit 6 and one call_failed naming the call', async () => {
        const w = world(real).owe(V1, 1290).owe(V1, 1291).owe(V1, 1292).failWith(V1, 1292, 0, 'NotStash');
        const { dir, file } = live();
        const r = await once(w, file);
        assert.equal(r.code, 6, r.out);
        const f = one(r, 'call_failed');
        assert.equal(f.level, 'warn');
        assert.deepEqual([f.validator, f.era, f.page, f.error], [V1, 1292, 0, 'staking.NotStash']);
        assert.equal(one(r, 'run_done').lastRun.paid, 2);
        assert.equal(readJson(join(dir, 'payout-bot.status.json')).state, 'partial');
    });
    test('a single call that fails with AlreadyClaimed is not a failure', async () => {
        const w = world(real).owe(V1, 1290).failWith(V1, 1290, 0, 'AlreadyClaimed');
        const { file } = live();
        const r = await once(w, file);
        assert.equal(r.code, 0, r.out);
        assert.equal(ev(r, 'call_already_claimed').length, 1);
        assert.equal(ev(r, 'call_failed').length, 0);
    });
    test('the actual fee is taken from TransactionFeePaid', async () => {
        const w = world(real).owe(V1, 1290);
        const { dir, file } = live();
        const r = await once(w, file);
        assert.equal(r.code, 0);
        assert.equal(one(r, 'part_finalized').feePlanck, (15_000_000_000n - 1_000_000_000n).toString());
        assert.equal(readJson(join(dir, 'payout-bot.status.json')).feeSpentTodayPlanck, '14000000000');
    });
});

describe('payout bot: idempotence (spec 2.7)', () => {
    test('a second run after a finalized first run builds no call', async () => {
        const w = world(real).owe(V1, 1290).owe(V2, 1291);
        const { dir, file } = live();
        const r1 = await once(w, file);
        assert.equal(r1.code, 0, r1.out);
        assert.equal(w.submits.length, 1);
        assert.equal(readJson(join(dir, 'payout-bot.status.json')).lastEraDone, 1300);
        w.built.length = 0;
        const r2 = await once(w, file);
        assert.equal(r2.code, 0, r2.out);
        assert.equal(w.built.length, 0);
        assert.equal(w.submits.length, 1);
    });
    test('an unconfirmed part sets pendingUntilBlock; the next run signs nothing until the block passes', async () => {
        const w = world(real, { best: 1000 }).owe(V1, 1290);
        w.st.submitMode = 'timeout';
        const { dir, file } = live();
        const r1 = await once(w, file);
        assert.equal(r1.code, 6, r1.out);
        assert.equal(ev(r1, 'part_unconfirmed').length, 1);
        const st1 = readJson(join(dir, 'payout-bot.status.json'));
        assert.equal(st1.pendingUntilBlock, 1064);
        assert.equal(st1.feeSpentTodayPlanck, '15000000000', 'the estimated fee counts toward today');
        w.st.submitMode = 'finalize';
        w.st.best = 1064;
        const r2 = await once(w, file);
        assert.equal(r2.code, 6, r2.out);
        assert.equal(w.submits.length, 1, 'signed while the earlier part could still be included');
        w.st.best = 1065;
        const r3 = await once(w, file);
        assert.equal(r3.code, 0, r3.out);
        assert.equal(w.submits.length, 2);
        assert.equal(readJson(join(dir, 'payout-bot.status.json')).pendingUntilBlock, 0);
    });
});
