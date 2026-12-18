// #199 payout bot: the money and key rails (spec 2.3 step 8, 2.5, 2.6). Balance floor, daily fee cap (across a
// restart, reset on a new UTC day, fail closed on a corrupt status file), the key file rules, the fee account rules,
// the lock file, and the secret never appearing in a log line, the status file or an error.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, readFileSync, statSync, utimesSync } from 'node:fs';
import { main } from '../payout-bot/index.js';
import { acquireLock } from '../payout-bot/status.js';
import {
    real394, closeReal, world, devKeys, tmp, writeConfig, writeSecret, runCli, readJson, existsSync,
    V1, V2, addr, DEV_PHRASE, DEV_SEED_HEX, KEYSTORE_PASSWORD, PDEX, cleanupTmp
} from './helpers/payout-bot-world.js';

let real, keys;
before(async () => { real = await real394(); keys = await devKeys(); });
after(async () => { await closeReal(); cleanupTmp(); });

const ev = (r, name) => r.events.filter(e => e.event === name);
const DAY1 = () => new Date('2026-12-18T10:00:00Z');
const DAY1_LATE = () => new Date('2026-12-18T23:50:00Z');
const DAY2 = () => new Date('2026-12-19T00:30:00Z');
const run = (w, file, now = DAY1, env = {}) => runCli(main, w, ['--config', file, '--once'], { now, env });
const POSIX = process.platform !== 'win32';

function live(over = {}, key = DEV_PHRASE + '\n', mode = 0o600) {
    const dir = tmp();
    writeSecret(dir, 'fee-account.key', key, mode);
    const file = writeConfig(dir, { dryRun: false, feeAddress: keys.phraseAddress, ...over });
    return { dir, file, status: join(dir, 'payout-bot.status.json') };
}
const refusedWith = (r, msg) => r.events.some(e => e.event === 'refused' && e.msg === msg);

describe('payout bot: balance floor and daily fee cap (exit 5)', () => {
    test('free balance minus the fee below minFreeBalance: the exact words, exit 5, nothing signed', async () => {
        const w = world(real, { free: 2n * PDEX + 10_000_000_000n }).owe(V1, 1290);
        const { file, status } = live();
        const r = await run(w, file);
        assert.equal(r.code, 5, r.out);
        assert.ok(ev(r, 'stopped_balance').some(e => e.msg === 'Stopped: free balance is below minFreeBalance.'), r.out);
        assert.equal(w.submits.length, 0);
        assert.equal(readJson(status).state, 'stopped-balance');
    });
    test('the fee cap: exact words, exit 5; it holds across a restart and resets on the next UTC day', async () => {
        const w = world(real);
        for (let i = 0; i < 20; i++) w.owe(V1, 1250 + i);
        const { file, status } = live({ maxFeePerDay: '0.1' });
        // Part 1: 14 calls, estimated 0.073 PDEX, fits under 0.1. Part 2: 6 calls, 0.037 more, does not.
        const r1 = await run(w, file, DAY1);
        assert.equal(r1.code, 5, r1.out);
        assert.ok(ev(r1, 'stopped_fee_cap').some(e => e.msg === 'Stopped: maxFeePerDay reached.'), r1.out);
        assert.deepEqual(w.submits.map(s => s.calls.length), [14]);
        const st = readJson(status);
        assert.equal(st.state, 'stopped-fee-cap');
        assert.equal(st.feeDay, '2026-12-18');
        assert.equal(st.feeSpentTodayPlanck, '72000000000');
        // Restart the same day: the spend is restored from the status file.
        const r2 = await run(w, file, DAY1_LATE);
        assert.equal(r2.code, 5, r2.out);
        assert.equal(w.submits.length, 1, 'the cap did not hold across a restart');
        // The next UTC day: the spend starts at zero again.
        const r3 = await run(w, file, DAY2);
        assert.equal(r3.code, 0, r3.out);
        assert.deepEqual(w.submits.map(s => s.calls.length), [14, 6]);
        assert.equal(readJson(status).feeDay, '2026-12-19');
    });
    test('a corrupt status file in live mode: one status_unreadable error, today\'s spend taken as the cap, nothing signed', async () => {
        const w = world(real).owe(V1, 1290);
        const { file, status } = live();
        writeFileSync(status, '{ "version": 1, "feeSpentTodayPlanck": ');
        const r = await run(w, file);
        assert.equal(r.code, 5, r.out);
        const bad = ev(r, 'status_unreadable');
        assert.equal(bad.length, 1);
        assert.equal(bad[0].level, 'error');
        assert.ok(ev(r, 'stopped_fee_cap').length === 1);
        assert.equal(w.submits.length, 0);
    });
    test('a status file with a wrong field type is treated as corrupt too', async () => {
        const w = world(real).owe(V1, 1290);
        const { file, status } = live();
        writeFileSync(status, JSON.stringify({ version: 1, feeDay: '2026-12-18', feeSpentTodayPlanck: 12, lastEraDone: 0, pendingUntilBlock: 0 }));
        const r = await run(w, file);
        assert.equal(r.code, 5, r.out);
        assert.equal(ev(r, 'status_unreadable').length, 1);
        assert.equal(w.submits.length, 0);
    });
    test('a fee account holding more than 30 times maxFeePerDay gets a balance_high warning, not a stop', async () => {
        const w = world(real, { free: 31n * PDEX }).owe(V1, 1290);
        const { file } = live();
        const r = await run(w, file);
        assert.equal(r.code, 0, r.out);
        const hi = ev(r, 'balance_high');
        assert.equal(hi.length, 1);
        assert.equal(hi[0].level, 'warn');
        assert.equal(hi[0].msg, 'The fee account holds more than it needs.');
        assert.equal(w.submits.length, 1);
    });
});

describe('payout bot: key rails (exit 3)', () => {
    test('a key file readable by group or others is refused', { skip: !POSIX }, async () => {
        for (const mode of [0o644, 0o640, 0o604]) {
            const w = world(real).owe(V1, 1290);
            const { file } = live({}, DEV_PHRASE + '\n', mode);
            const r = await run(w, file);
            assert.equal(r.code, 3, r.out);
            assert.ok(refusedWith(r, 'Refusing to run: the key file can be read by other users. Run chmod 600 on it.'), r.out);
            assert.equal(w.connects, 0, 'the bot connected before refusing the key');
        }
    });
    test('a password file readable by others is refused the same way', { skip: !POSIX }, async () => {
        const w = world(real).owe(V1, 1290);
        const dir = tmp();
        writeSecret(dir, 'fee-account.json', keys.keystoreJson);
        writeSecret(dir, 'fee-account.pass', KEYSTORE_PASSWORD, 0o644);
        const file = writeConfig(dir, { dryRun: false, feeAddress: keys.keystoreAddress, keyFile: './fee-account.json', keyPasswordFile: './fee-account.pass' });
        const r = await run(w, file);
        assert.equal(r.code, 3);
        assert.ok(refusedWith(r, 'Refusing to run: the key file can be read by other users. Run chmod 600 on it.'), r.out);
    });
    test('a key that does not derive feeAddress is refused', async () => {
        const w = world(real).owe(V1, 1290);
        const { file } = live({ feeAddress: addr(9) });
        const r = await run(w, file);
        assert.equal(r.code, 3);
        assert.ok(refusedWith(r, 'Refusing to run: the key does not match feeAddress.'), r.out);
        assert.equal(w.submits.length, 0);
    });
    const STAKING = 'Refusing to run: the fee account is a staking account. Use a separate account that holds only fee money.';
    test('a fee account that is a stash (bonded), a controller (ledger) or a listed validator is refused', async () => {
        const w1 = world(real).owe(V1, 1290);
        w1.feeAddress = keys.phraseAddress; w1.st.feeStaking = true;
        const r1 = await run(w1, live().file);
        assert.equal(r1.code, 3);
        assert.ok(refusedWith(r1, STAKING), r1.out);
        const w2 = world(real).owe(V1, 1290);
        w2.feeAddress = keys.phraseAddress; w2.st.feeController = true;
        const r2 = await run(w2, live().file);
        assert.equal(r2.code, 3);
        assert.ok(refusedWith(r2, STAKING), r2.out);
        const w3 = world(real, { bonded: [V1, V2] }).owe(V1, 1290);
        const r3 = await run(w3, live({ validators: [V1, keys.phraseAddress] }).file);
        assert.equal(r3.code, 3);
        assert.ok(refusedWith(r3, STAKING), r3.out);
        for (const w of [w1, w2, w3]) assert.equal(w.submits.length, 0);
    });
    test('a 0x seed works; a keystore needs its password file; a password file needs a keystore; junk is refused', async () => {
        const w = world(real).owe(V1, 1290);
        const s = live({ feeAddress: keys.seedAddress }, DEV_SEED_HEX + '\n');
        assert.equal((await run(w, s.file)).code, 0);
        assert.equal(w.submits.at(-1).address, keys.seedAddress);

        const dir = tmp();
        writeSecret(dir, 'fee-account.json', keys.keystoreJson);
        const noPass = await run(world(real).owe(V1, 1290), writeConfig(dir, { dryRun: false, feeAddress: keys.keystoreAddress, keyFile: './fee-account.json' }));
        assert.equal(noPass.code, 3);
        assert.ok(refusedWith(noPass, 'Refusing to run: the key file is a keystore, so keyPasswordFile is required.'), noPass.out);

        const dir2 = tmp();
        writeSecret(dir2, 'fee-account.key', DEV_PHRASE);
        writeSecret(dir2, 'fee-account.pass', KEYSTORE_PASSWORD);
        const extraPass = await run(world(real).owe(V1, 1290), writeConfig(dir2, { dryRun: false, feeAddress: keys.phraseAddress, keyPasswordFile: './fee-account.pass' }));
        assert.equal(extraPass.code, 3);
        assert.ok(refusedWith(extraPass, 'Refusing to run: keyPasswordFile is set but the key file is not a keystore.'), extraPass.out);

        const junk = await run(world(real).owe(V1, 1290), live({}, 'not a key at all\n').file);
        assert.equal(junk.code, 3);
        assert.ok(refusedWith(junk, 'Refusing to run: the key file holds no valid mnemonic, seed or keystore.'), junk.out);

        const missing = tmp();
        const gone = await run(world(real).owe(V1, 1290), writeConfig(missing, { dryRun: false, feeAddress: keys.phraseAddress }));
        assert.equal(gone.code, 3);
        assert.ok(refusedWith(gone, 'Refusing to run: the key file cannot be read.'), gone.out);
    });
    test('keyEnv: the variable is read once and deleted from the environment; an empty variable is refused', async () => {
        const w = world(real).owe(V1, 1290);
        const dir = tmp();
        const file = writeConfig(dir, { dryRun: false, feeAddress: keys.phraseAddress, keyFile: '', keyEnv: 'PAYOUT_FEE_SECRET' });
        const env = { PAYOUT_FEE_SECRET: DEV_PHRASE };
        const r = await run(w, file, DAY1, env);
        assert.equal(r.code, 0, r.out);
        assert.equal('PAYOUT_FEE_SECRET' in env, false, 'the key variable is still in the environment');
        assert.ok(!r.out.includes(DEV_PHRASE));
        const r2 = await run(world(real).owe(V1, 1290), file, DAY1, {});
        assert.equal(r2.code, 3);
        assert.ok(refusedWith(r2, 'Refusing to run: the key variable is empty.'), r2.out);
    });
});

describe('payout bot: the secret is never written anywhere', () => {
    const words = DEV_PHRASE.split(' ');
    const leaks = (text) => [DEV_PHRASE, words.slice(0, 3).join(' '), words.slice(-3).join(' '), KEYSTORE_PASSWORD, DEV_SEED_HEX.slice(2, 22)].filter(s => text.includes(s));
    test('a paying run with the mnemonic: no log line and no status field holds it', async () => {
        const w = world(real).owe(V1, 1290).owe(V2, 1291).failWith(V2, 1291, 0, 'NotStash');
        const { file, status } = live();
        const r = await run(w, file);
        assert.equal(r.code, 6);
        assert.deepEqual(leaks(r.out), []);
        assert.deepEqual(leaks(readFileSync(status, 'utf8')), []);
    });
    test('a keystore with its password, and a wrong password: neither secret in the log, the status file or the error', async () => {
        const dir = tmp();
        writeSecret(dir, 'fee-account.json', keys.keystoreJson);
        writeSecret(dir, 'fee-account.pass', KEYSTORE_PASSWORD + '\n');
        const file = writeConfig(dir, { dryRun: false, feeAddress: keys.keystoreAddress, keyFile: './fee-account.json', keyPasswordFile: './fee-account.pass' });
        const w = world(real).owe(V1, 1290);
        const ok = await run(w, file);
        assert.equal(ok.code, 0, ok.out);
        assert.equal(w.submits[0].address, keys.keystoreAddress);
        const encoded = JSON.parse(keys.keystoreJson).encoded.slice(0, 24);
        assert.deepEqual(leaks(ok.out), []);
        assert.ok(!ok.out.includes(encoded));
        assert.deepEqual(leaks(readFileSync(join(dir, 'payout-bot.status.json'), 'utf8')), []);

        writeSecret(dir, 'fee-account.pass', 'wrong-' + KEYSTORE_PASSWORD.slice(0, 5));
        const bad = await run(world(real).owe(V1, 1290), file);
        assert.equal(bad.code, 3);
        assert.ok(refusedWith(bad, 'Refusing to run: the keystore could not be unlocked with keyPasswordFile.'), bad.out);
        assert.deepEqual(leaks(bad.out), []);
        assert.ok(!bad.out.includes('wrong-'));
    });
    test('an error thrown while signing does not carry the secret into the log', async () => {
        const w = world(real).owe(V1, 1290);
        w.chain.send = async () => { throw new Error('1010: Invalid Transaction: Inability to pay some fees'); };
        const { file, status } = live();
        const r = await run(w, file);
        assert.equal(r.code, 6, r.out);
        assert.ok(r.events.some(e => e.level === 'error' && /Inability to pay some fees/.test(e.msg)), r.out);
        assert.deepEqual(leaks(r.out), []);
        assert.deepEqual(leaks(readFileSync(status, 'utf8')), []);
    });
});

describe('payout bot: status file and lock (spec 2.6)', () => {
    test('the status file has every field, planck as strings, ISO times, mode 0600', async () => {
        const w = world(real, { free: 5n * PDEX }).owe(V1, 1290);
        const { status, file } = live();
        const r = await run(w, file);
        assert.equal(r.code, 0, r.out);
        const st = readJson(status);
        for (const k of ['version', 'pid', 'loop', 'dryRun', 'network', 'genesisHash', 'feeAddress', 'startedAt', 'lastCheckAt', 'lastRunAt', 'lastOkAt',
            'activeEra', 'lastEraDone', 'state', 'message', 'owed', 'lastRun', 'freeBalancePlanck', 'feeDay', 'feeSpentTodayPlanck', 'pendingUntilBlock']) {
            assert.ok(k in st, `status.${k} is missing`);
        }
        assert.equal(st.version, 1);
        assert.equal(st.loop, false);
        assert.equal(st.state, 'ok');
        assert.equal(st.feeAddress, keys.phraseAddress);
        assert.equal(st.lastCheckAt, '2026-12-18T10:00:00.000Z');
        assert.equal(st.freeBalancePlanck, (5n * PDEX).toString());
        assert.deepEqual(Object.keys(st.lastRun).sort(), ['alreadyClaimed', 'failed', 'feePlanck', 'paid', 'parts', 'planned', 'skippedNotBonded', 'submitted']);
        assert.deepEqual(st.owed, { validators: 1, entries: 1, oldestEra: 1290 });
        assert.equal(typeof st.lastRun.feePlanck, 'string');
        if (POSIX) assert.equal(statSync(status).mode & 0o777, 0o600);
    });
    const LOCKED = 'Another payout bot is using this status file.';
    const lockOf = (dir) => join(dir, 'payout-bot.status.json.lock');
    test('a lock with a fresh heartbeat stops a second bot (exit 1), even when it names this very pid (containers all run as pid 1)', async () => {
        const w = world(real).owe(V1, 1290);
        const dir = tmp();
        const file = writeConfig(dir);
        writeFileSync(lockOf(dir), JSON.stringify({ token: 'b'.repeat(32), pid: process.pid, heartbeatAt: DAY1().toISOString() }));
        const r = await run(w, file);
        assert.equal(r.code, 1, r.out);
        assert.ok(r.events.some(e => e.msg === LOCKED), r.out);
        assert.equal(w.connects, 0);
        assert.equal(JSON.parse(readFileSync(lockOf(dir), 'utf8')).token, 'b'.repeat(32), 'the other bot\'s lock was touched');
    });
    test('an old-style lock holding only this pid, written just now, is not taken as stale', async () => {
        const w = world(real).owe(V1, 1290);
        const dir = tmp();
        const file = writeConfig(dir);
        writeFileSync(lockOf(dir), String(process.pid));
        const r = await run(w, file, () => new Date());
        assert.equal(r.code, 1, r.out);
        assert.ok(r.events.some(e => e.msg === LOCKED), r.out);
    });
    test('a lock whose heartbeat is older than the bound is replaced, and removed after the run', async () => {
        const w = world(real).owe(V1, 1290);
        const dir = tmp();
        const file = writeConfig(dir);
        writeFileSync(lockOf(dir), JSON.stringify({ token: 'c'.repeat(32), pid: 1, heartbeatAt: new Date(DAY1().getTime() - 60 * 60 * 1000).toISOString() }));
        const r = await run(w, file);
        assert.equal(r.code, 0, r.out);
        assert.equal(existsSync(lockOf(dir)), false, 'the lock is left behind after the run');
        // An old-style pid lock that has not been touched for an hour is stale too.
        writeFileSync(lockOf(dir), '1');
        const old = new Date(Date.now() - 60 * 60 * 1000);
        utimesSync(lockOf(dir), old, old);
        const r2 = await run(w, file, () => new Date());
        assert.equal(r2.code, 0, r2.out);
    });
    test('the lock holds a random token and a heartbeat; heartbeat() refreshes it; release() leaves another bot\'s lock alone', () => {
        const dir = tmp();
        const file = lockOf(dir);
        const t0 = new Date('2026-12-18T10:00:00Z');
        const a = acquireLock(file, { now: () => t0 });
        const held = JSON.parse(readFileSync(file, 'utf8'));
        assert.equal(typeof held, 'object', 'the lock file holds no token and heartbeat');
        assert.match(held.token, /^[0-9a-f]{32}$/);
        assert.equal(held.heartbeatAt, t0.toISOString());
        assert.throws(() => acquireLock(file, { now: () => new Date(t0.getTime() + 60_000) }), { message: LOCKED });
        assert.equal(a.heartbeat(new Date(t0.getTime() + 120_000)), true);
        assert.equal(JSON.parse(readFileSync(file, 'utf8')).heartbeatAt, '2026-12-18T10:02:00.000Z');
        writeFileSync(file, JSON.stringify({ token: 'd'.repeat(32), pid: 1, heartbeatAt: t0.toISOString() }));
        assert.equal(a.owned(), false);
        assert.equal(a.heartbeat(new Date(t0.getTime() + 180_000)), false, 'a heartbeat over another bot\'s lock');
        a.release();
        assert.equal(JSON.parse(readFileSync(file, 'utf8')).token, 'd'.repeat(32));
    });
    test('a bot that lost its lock to another sends no further part (exit 1)', async () => {
        const w = world(real);
        for (let i = 0; i < 20; i++) w.owe(V1, 1250 + i);
        const { dir, file } = live();
        const send = w.chain.send;
        w.chain.send = async (signed, o) => {
            const res = await send(signed, o);
            writeFileSync(lockOf(dir), JSON.stringify({ token: 'e'.repeat(32), pid: 1, heartbeatAt: DAY1().toISOString() }));
            return res;
        };
        const r = await run(w, file);
        assert.equal(r.code, 1, r.out);
        assert.equal(w.submits.length, 1, 'a part was sent without the lock');
        assert.ok(r.events.some(e => e.msg === LOCKED), r.out);
        assert.equal(JSON.parse(readFileSync(lockOf(dir), 'utf8')).token, 'e'.repeat(32));
    });
});
