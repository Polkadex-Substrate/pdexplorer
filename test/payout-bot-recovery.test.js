// #209: offline regressions. Real codecs and files; fake chain and signing.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, readFileSync, renameSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { main } from '../payout-bot/index.js';
import { acquireLock, newStatus, restoreStatus } from '../payout-bot/status.js';
import { loadConfigFile } from '../payout-bot/config.js';
import { real394, closeReal, world, devKeys, tmp, writeConfig, writeSecret, runCli,
    readJson, existsSync, V1, DEV_PHRASE, cleanupTmp } from './helpers/payout-bot-world.js';

let real, keys;
before(async () => { real = await real394(); keys = await devKeys(); });
after(async () => { await closeReal(); cleanupTmp(); });
const DAY1 = '2026-12-18T23:59:59.000Z';
const DAY2 = '2026-12-19T00:00:01.000Z';
const now = () => new Date(DAY1);
function live(over = {}) {
    const dir = tmp();
    writeSecret(dir, 'fee-account.key', DEV_PHRASE + '\n');
    const file = writeConfig(dir, { dryRun: false, feeAddress: keys.phraseAddress, ...over });
    const status = join(dir, 'payout-bot.status.json');
    return { dir, file, status, lock: status + '.lock' };
}
const run = (w, file, extra = {}) => runCli(main, w, ['--config', file, '--once'], { now, ...extra });

test('a failed pre-send status write exits with no broadcast, including loop mode', async () => {
    for (const once of [true, false]) {
        const w = world(real).owe(V1, 1290);
        const { file, status } = live();
        // A directory at the temporary filename makes the real atomic write fail.
        mkdirSync(`${status}.tmp-${process.pid}`);
        const r = await runCli(main, w, ['--config', file, ...(once ? ['--once'] : [])], { now, sleep: async () => {}, maxChecks: 3 });
        assert.equal(w.submits.length, 0, 'broadcast without durable intent');
        assert.equal(r.code, 1);
        assert.equal(w.signs.length, 1, 'a persistence failure must stop the loop');
    }
});

test('ownership lost during signing prevents send and preserves the new owner status', async () => {
    const w = world(real).owe(V1, 1290);
    const { file, status, lock } = live();
    const sign = w.chain.sign;
    w.chain.sign = async (...args) => {
        const signed = await sign(...args);
        writeFileSync(lock, JSON.stringify({ token: 'new-owner', heartbeatAt: DAY1 }));
        writeFileSync(status, 'new owner status\n');
        return signed;
    };
    const r = await run(w, file);
    assert.equal(w.submits.length, 0);
    assert.equal(r.code, 1);
    assert.equal(readFileSync(status, 'utf8'), 'new owner status\n');
});

test('ownership lost while finalizing never overwrites the new owner status', async () => {
    const w = world(real).owe(V1, 1290);
    const { file, status, lock } = live();
    const send = w.chain.send;
    w.chain.send = async (...args) => {
        const result = await send(...args);
        writeFileSync(lock, JSON.stringify({ token: 'new-owner', heartbeatAt: DAY1 }));
        writeFileSync(status, 'new owner status\n');
        return result;
    };
    const r = await run(w, file);
    assert.equal(readFileSync(status, 'utf8'), 'new owner status\n');
    assert.equal(r.code, 1);
});

test('a fee finalized after midnight counts on the new day and constrains the next part', async () => {
    const w = world(real);
    for (let i = 0; i < 20; i++) w.owe(V1, 1250 + i);
    const { file, status } = live({ maxFeePerDay: '0.1' });
    let time = DAY1;
    const send = w.chain.send;
    w.chain.send = async (...args) => { const result = await send(...args); time = DAY2; return result; };
    const r = await run(w, file, { now: () => new Date(time) });
    assert.equal(w.submits.length, 1, 'the finalized fee must constrain the new day');
    assert.equal(r.code, 5);
    assert.equal(readJson(status).feeDay, '2026-12-19');
    assert.equal(readJson(status).feeSpentTodayPlanck, '72000000000');
});

test('a rejected part crossing midnight leaves the new day at zero', async () => {
    const w = world(real).owe(V1, 1290);
    w.st.submitMode = 'reject';
    const { file, status } = live();
    let time = DAY1;
    const send = w.chain.send;
    w.chain.send = async (...args) => { const result = await send(...args); time = DAY2; return result; };
    const r = await run(w, file, { now: () => new Date(time) });
    assert.equal(r.code, 6);
    assert.equal(readJson(status).feeDay, '2026-12-19');
    assert.equal(readJson(status).feeSpentTodayPlanck, '0');
});

test('a pending transaction hash and entries survive restart while mortality blocks another send', async () => {
    const w = world(real).owe(V1, 1290);
    w.st.submitMode = 'timeout';
    const { file, status } = live();
    assert.equal((await run(w, file)).code, 6);
    const pending = readJson(status).inFlight;
    assert.equal((await run(w, file)).code, 6);
    assert.deepEqual(readJson(status).inFlight, pending);
    assert.equal(w.submits.length, 1);
});

test('invalid in-flight data fails restoration without partially restoring fee totals', () => {
    const { file, status } = live();
    const config = loadConfigFile(file);
    const initial = newStatus(config, { loop: false, now: now() });
    const invalid = { ...initial, feeSpentTodayPlanck: '5', pendingUntilBlock: 99,
        inFlight: { txHash: 'not-a-hash', entries: [], feePlanck: '-1', pendingUntilBlock: 99 } };
    writeFileSync(status, JSON.stringify(invalid));
    assert.equal(restoreStatus(status, initial), 'invalid');
    assert.equal(initial.feeSpentTodayPlanck, '0');
});

test('heavy reads failing despite successful era reads trigger a reconnect', async () => {
    const bad = world(real).owe(V1, 1290);
    bad.api.query.staking.erasRewardPoints = async () => { throw new Error('heavy read unavailable'); };
    const fresh = world(real).owe(V1, 1290);
    let connections = 0;
    const connect = async () => ++connections === 1 ? bad.chain : fresh.chain;
    const file = writeConfig(tmp());
    const r = await runCli(main, { connect }, ['--config', file], { now, sleep: async () => {}, maxChecks: 5 });
    assert.equal(connections, 2);
    assert.equal(bad.disconnected, true);
    assert.equal(r.events.filter(e => e.event === 'run_done').length, 1);
});

test('heartbeat cannot replace a new owner installed after its ownership check', () => {
    const file = join(tmp(), 'lock');
    const owner = acquireLock(file, { now });
    let next;
    // Date serialization is after the ownership check and before the heartbeat write.
    const at = { toISOString() {
        renameSync(file, file + '.old');
        next = acquireLock(file, { now });
        return DAY2;
    } };
    assert.equal(owner.heartbeat(at), false);
    assert.equal(readJson(file).token, next.token);
    owner.release();
    assert.equal(next.owned(), true);
    next.release();
});

test('crash handling releases the lock with pending intent saved before exiting', async () => {
    const w = world(real).owe(V1, 1290);
    const { file, status, lock } = live();
    const proc = new EventEmitter();
    let atExit;
    w.chain.send = async () => {
        proc.emit('uncaughtException', new Error('fake crash'));
        return { finalized: false };
    };
    const r = await run(w, file, { proc, exit: () => { atExit = { locked: existsSync(lock), status: readJson(status) }; } });
    assert.equal(atExit.locked, false);
    assert.ok(atExit.status.inFlight.txHash);
    assert.equal(atExit.status.state, 'error');
    assert.equal(r.code, 1);
});

test('loop startup waits out a killed process lock before connecting', async () => {
    const w = world(real).owe(V1, 1290);
    const file = writeConfig(tmp());
    const config = loadConfigFile(file);
    let time = new Date(DAY1).getTime();
    writeFileSync(config.statusFile + '.lock', JSON.stringify({ token: 'killed', heartbeatAt: new Date(time).toISOString() }));
    const sleeps = [];
    const r = await runCli(main, w, ['--config', file], { now: () => new Date(time), maxChecks: 1,
        sleep: async ms => { assert.equal(w.connects, 0); sleeps.push(ms); time += ms; } });
    assert.equal(r.code, 0, r.out);
    assert.equal(w.connects, 1);
    assert.ok(sleeps.length > 0 && sleeps.every(ms => ms <= 60000));
    assert.ok(time - new Date(DAY1).getTime() > 300000);
});

test('a still-pending part reserves its estimated fee on the next UTC day', async () => {
    const w = world(real).owe(V1, 1290);
    w.st.submitMode = 'timeout';
    const { file, status } = live();
    await run(w, file);
    const r = await run(w, file, { now: () => new Date(DAY2) });
    assert.equal(r.code, 6);
    assert.equal(readJson(status).feeDay, '2026-12-19');
    assert.equal(readJson(status).feeSpentTodayPlanck, '15000000000');
    assert.equal(w.submits.length, 1);
});

test('a status failure on an idle loop check exits with an error', async () => {
    const w = world(real);
    const file = writeConfig(tmp());
    const config = loadConfigFile(file);
    const r = await runCli(main, w, ['--config', file], { now, maxChecks: 3,
        sleep: async () => { mkdirSync(`${config.statusFile}.tmp-${process.pid}`); } });
    assert.equal(r.code, 1);
});

test('a healthy owner keeps its lock while loop startup retries for a bounded window', async () => {
    const w = world(real);
    const file = writeConfig(tmp());
    const config = loadConfigFile(file);
    let time = new Date(DAY1).getTime();
    const owner = acquireLock(config.statusFile + '.lock', { now: () => new Date(time) });
    let waits = 0;
    const r = await runCli(main, w, ['--config', file], { now: () => new Date(time), maxChecks: 1,
        sleep: async ms => { time += ms; waits++; assert.ok(waits <= 7); owner.heartbeat(new Date(time)); } });
    assert.equal(r.code, 1);
    assert.equal(w.connects, 0);
    assert.equal(owner.owned(), true);
    owner.release();
});

test('a stop during signing exits cleanly without broadcast or reserving an unsent part', async () => {
    const w = world(real).owe(V1, 1290);
    const { file, status } = live();
    let stopped = false;
    const sign = w.chain.sign;
    w.chain.sign = async (...args) => { const result = await sign(...args); stopped = true; return result; };
    const r = await run(w, file, { stopping: () => stopped });
    assert.equal(r.code, 0, r.out);
    assert.equal(w.submits.length, 0);
    assert.equal(readJson(status).pendingUntilBlock, 0);
    assert.equal(readJson(status).feeSpentTodayPlanck, '0');
});
