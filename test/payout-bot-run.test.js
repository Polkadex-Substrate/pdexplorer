// #199 payout bot: one run (spec 2.3, 2.7, 2.9). The chain is a fake with the real mainnet 394 constants and call
// builders (test/helpers/payout-bot-world.js); the signer is a mock that records what it is handed. Nothing is
// signed, nothing touches a network.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { encodeAddress, decodeAddress } from '@polkadot/util-crypto';
import { main } from '../payout-bot/index.js';
import {
    real394, closeReal, world, devKeys, tmp, writeConfig, writeSecret, runCli, readJson, existsSync,
    V1, V2, V3, ZERO_ACCOUNT, DEV_PHRASE, PDEX, cleanupTmp
} from './helpers/payout-bot-world.js';

let real, keys;
before(async () => { real = await real394(); keys = await devKeys(); });
after(async () => { await closeReal(); cleanupTmp(); });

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
        assert.equal(c.endpoint, 'rpc.example.invalid', 'the endpoint is logged as its host only');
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

describe('payout bot review fixes: endpoints in logs (12)', () => {
    test('userinfo and query of an rpc endpoint never reach a log line; the host does', async () => {
        const w = world(real).owe(V1, 1290);
        w.chain.endpoint = 'wss://opuser:oppass99@rpc.example.invalid/ws?apikey=k123secret';
        const r = await once(w, dry({ rpc: ['wss://opuser:oppass99@rpc.example.invalid/ws?apikey=k123secret'] }).file);
        assert.equal(r.code, 0, r.out);
        for (const bad of ['oppass99', 'opuser', 'k123secret', 'apikey']) assert.ok(!r.out.includes(bad), `${bad} is in the log`);
        assert.equal(one(r, 'chain_connected').endpoint, 'rpc.example.invalid');
        assert.deepEqual(one(r, 'config_loaded').config.rpc, ['rpc.example.invalid']);
    });
});

describe('payout bot review fixes: the part in flight is on disk before it is sent (1, 10)', () => {
    test('pendingUntilBlock and the estimated fee are in the status file when send is called; finalize corrects both', async () => {
        const w = world(real, { best: 1000 }).owe(V1, 1290);
        const { dir, file } = live();
        const status = join(dir, 'payout-bot.status.json');
        const send = w.chain.send;
        let atSend = null;
        let sent = false;
        w.chain.send = async (signed, o) => { sent = true; try { atSend = JSON.parse(readFileSync(status, 'utf8')); } catch (e) { atSend = null; } return send(signed, o); };
        const r = await once(w, file);
        assert.ok(sent, 'send was not called');
        assert.ok(atSend, 'the status file was not written before sending');
        assert.equal(r.code, 0, r.out);
        assert.equal(atSend.pendingUntilBlock, 1064, 'pendingUntilBlock was not written before sending');
        assert.equal(atSend.feeSpentTodayPlanck, '15000000000', 'the estimated fee was not counted before sending');
        const st = readJson(status);
        assert.equal(st.pendingUntilBlock, 0, 'not cleared on finalize');
        assert.equal(st.feeSpentTodayPlanck, '14000000000', 'not corrected to the actual fee');
    });
    test('a kill while waiting for finality: the restarted bot sends nothing while the part may still be in the pool', async () => {
        const w = world(real, { best: 1000 }).owe(V1, 1290).owe(V1, 1291);
        const { dir, file } = live();
        const status = join(dir, 'payout-bot.status.json');
        let snapshot = null;
        const send = w.chain.send;
        w.chain.send = async (signed, o) => { try { snapshot = readFileSync(status, 'utf8'); } catch (e) { snapshot = null; } return send(signed, o); };
        await once(w, file);
        assert.ok(snapshot, 'the status file was not written before sending');
        // The process died during the wait: the status file is what it was when the part was sent.
        writeFileSync(status, snapshot);
        w.chain.send = send;
        const before = w.submits.length;
        const r = await once(w, file);
        assert.equal(r.code, 6, r.out);
        assert.equal(w.submits.length, before, 'a restart sent while the earlier part could still be included');
        assert.equal(ev(r, 'part_unconfirmed').length, 1);
    });
    test('a definite rejection by the node clears pendingUntilBlock and takes the estimate back out of today\'s spend', async () => {
        const w = world(real, { best: 1000 }).owe(V1, 1290);
        w.st.submitMode = 'reject';
        const { dir, file } = live();
        const r = await once(w, file);
        assert.equal(r.code, 6, r.out);
        const st = readJson(join(dir, 'payout-bot.status.json'));
        assert.equal(st.pendingUntilBlock, 0);
        assert.equal(st.feeSpentTodayPlanck, '0');
        assert.equal(st.state, 'partial');
        assert.equal(ev(r, 'part_rejected').length, 1, r.out);
    });
    test('pendingUntilBlock is the signed transaction\'s death block, not best + 64', async () => {
        const w = world(real, { best: 1000 }).owe(V1, 1290);
        w.st.submitMode = 'timeout';
        w.st.deathOffset = 40;
        const { dir, file } = live();
        const r = await once(w, file);
        assert.equal(r.code, 6, r.out);
        assert.equal(readJson(join(dir, 'payout-bot.status.json')).pendingUntilBlock, 1040);
        assert.equal(w.signs.length, 1);
        assert.equal(w.signs[0].options.mortalBlocks, 64);
    });
});

describe('payout bot review fixes: calls that fail (4)', () => {
    test('a failed call is stored, not retried in the same era, retried once in the next era after the fresh entries', async () => {
        const w = world(real).owe(V1, 1290).owe(V2, 1291).failWith(V1, 1290, 0, 'InvalidEraToReward');
        const { dir, file } = live();
        const status = join(dir, 'payout-bot.status.json');
        const r1 = await once(w, file);
        assert.equal(r1.code, 6, r1.out);
        const st1 = readJson(status);
        assert.ok(st1.failedCalls && st1.failedCalls[`${V1}:1290:0`], 'the failed call is not in the status file');
        assert.equal(st1.failedCalls[`${V1}:1290:0`].era, 1300);
        // Same era: it is left out, nothing is sent for it.
        const r2 = await once(w, file);
        assert.equal(w.submits.length, 1, 'the failed call was sent again in the same era');
        assert.ok(r2.code === 6 || r2.code === 0, r2.out);
        // Next era: one retry, after the fresh entry, then stored again.
        w.st.activeEra = 1301; w.st.currentEra = 1301;
        w.owe(V2, 1300);
        w.failWith(V1, 1290, 0, 'InvalidEraToReward');
        const r3 = await once(w, file);
        assert.equal(r3.code, 6, r3.out);
        assert.deepEqual(w.submits.at(-1).calls, [{ validator: V2, era: 1300, page: 0 }, { validator: V1, era: 1290, page: 0 }]);
        assert.equal(readJson(status).failedCalls[`${V1}:1290:0`].era, 1301);
        const n = w.submits.length;
        await once(w, file);
        assert.equal(w.submits.length, n, 'retried more than once in an era');
    });
    test('a failed call does not hold up the others when the run is cut by maxCallsPerRun', async () => {
        const w = world(real).owe(V1, 1290).owe(V2, 1295).failWith(V1, 1290, 0, 'InvalidEraToReward');
        const { file } = live({ maxCallsPerRun: 1 });
        await once(w, file);
        assert.deepEqual(w.submits[0].calls, [{ validator: V1, era: 1290, page: 0 }]);
        await once(w, file);
        assert.deepEqual(w.submits[1].calls, [{ validator: V2, era: 1295, page: 0 }], 'the failed call stayed at the head of the queue');
    });
    test('NotStash marks the validator skipped: none of its calls in the rest of the run or the era', async () => {
        const w = world(real);
        for (let i = 0; i < 10; i++) { w.owe(V1, 1250 + i); w.owe(V2, 1250 + i); }
        w.failWith(V1, 1250, 0, 'NotStash');
        const { dir, file } = live();
        const r = await once(w, file);
        assert.equal(r.code, 6, r.out);
        assert.equal(w.submits.length, 2);
        assert.ok(w.submits[1].calls.every(c => c.validator !== V1), 'a call for the NotStash validator was sent after it failed');
        const st = readJson(join(dir, 'payout-bot.status.json'));
        assert.ok(st.skippedValidators && st.skippedValidators[V1], 'the validator is not marked skipped');
        assert.equal(st.skippedValidators[V1].era, 1300);
        const n = w.submits.length;
        await once(w, file);
        assert.ok(w.submits.slice(n).flatMap(s => s.calls).every(c => c.validator !== V1), 'the skipped validator was paid again in the same era');
    });
});

describe('payout bot review fixes: chain identity (8, 9)', () => {
    test('a chain whose registry is not SS58 prefix 88 is refused (exit 4)', async () => {
        const w = world(real).owe(V1, 1290);
        w.api.registry.chainSS58 = 42;
        const r = await once(w, dry().file);
        assert.equal(r.code, 4, r.out);
        assert.ok(r.events.some(e => e.event === 'refused' && e.msg === 'Refusing to run: the chain does not use SS58 prefix 88.'), r.out);
        assert.equal(w.built.length, 0);
    });
    test('validators are matched by public key: reward points keyed in another address format still count', async () => {
        const w = world(real, { pointsPrefix: 42 }).owe(V1, 1290);
        const r = await once(w, dry().file);
        assert.equal(r.code, 0, r.out);
        assert.deepEqual(one(r, 'dry_run_part').entries, [{ validator: V1, era: 1290, page: 0 }]);
    });
    test('all mode keys are canonical prefix 88 addresses', async () => {
        const w = world(real, { pointsPrefix: 42 }).owe(V1, 1290);
        const r = await once(w, dry({ mode: 'all', validators: [] }).file);
        assert.equal(r.code, 0, r.out);
        assert.deepEqual(one(r, 'dry_run_part').entries, [{ validator: V1, era: 1290, page: 0 }]);
    });
    test('a reconnect inside a run re-checks the genesis before the next part: another chain stops the run (exit 4)', async () => {
        const w = world(real);
        for (let i = 0; i < 20; i++) w.owe(V1, 1250 + i);
        const { file } = live();
        const send = w.chain.send;
        w.chain.send = async (signed, o) => { const res = await send(signed, o); w.st.epoch++; w.st.genesis = '0x' + '33'.repeat(32); return res; };
        const r = await once(w, file);
        assert.equal(r.code, 4, r.out);
        assert.equal(w.submits.length, 1, 'a part was sent after a reconnect to another chain');
        assert.ok(r.events.some(e => e.event === 'refused' && e.msg === 'Refusing to run: the chain\'s genesis hash is not the configured one.'), r.out);
    });
    test('a reconnect to the same chain is checked and the run goes on', async () => {
        const w = world(real);
        for (let i = 0; i < 20; i++) w.owe(V1, 1250 + i);
        const { file } = live();
        const send = w.chain.send;
        w.chain.send = async (signed, o) => { const res = await send(signed, o); w.st.epoch++; return res; };
        const before = w.genesisReads || 0;
        const r = await once(w, file);
        assert.equal(r.code, 0, r.out);
        assert.equal(w.submits.length, 2);
        assert.ok((w.genesisReads || 0) > before, 'the genesis was not read again after the reconnect');
    });
});
