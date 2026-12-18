// #199 payout bot: loop mode (spec 2.4) and /health (2.6). The clock and the sleep between checks are injected;
// the chain is the fake of test/helpers/payout-bot-world.js.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { main } from '../payout-bot/index.js';
import { healthOf, healthHandler } from '../payout-bot/status.js';
import { real394, closeReal, world, devKeys, tmp, writeConfig, writeSecret, runCli, readJson, V1, V2, DEV_PHRASE } from './helpers/payout-bot-world.js';

let real, keys;
before(async () => { real = await real394(); keys = await devKeys(); });
after(async () => { await closeReal(); });

const ev = (r, name) => r.events.filter(e => e.event === name);
function clock(start = '2026-12-18T10:00:00Z') {
    let t = new Date(start).getTime();
    return { now: () => new Date(t), advance: (ms) => { t += ms; } };
}

describe('payout bot loop', () => {
    test('runs on the first check, not while activeEra equals lastEraDone with nothing left, and again when the era advances', async () => {
        const w = world(real, { activeEra: 1300 }).owe(V1, 1290);
        const dir = tmp();
        const file = writeConfig(dir);
        const c = clock();
        const sleeps = [];
        let checks = 0;
        const sleep = async (ms) => {
            sleeps.push(ms);
            c.advance(ms);
            checks++;
            if (checks === 2) { w.st.activeEra = 1301; w.st.currentEra = 1301; w.owe(V2, 1300); }
        };
        const r = await runCli(main, w, ['--config', file], { now: c.now, sleep, maxChecks: 3 });
        assert.equal(r.code, 0, r.out);
        assert.ok(sleeps.every(ms => ms === 30 * 60 * 1000), 'checks are not checkEveryMinutes apart');
        assert.equal(ev(r, 'run_done').length, 2, r.out);
        const idle = ev(r, 'era_check').filter(e => e.action === 'none');
        assert.equal(idle.length, 1);
        const parts = ev(r, 'dry_run_part').map(p => p.entries.map(e => e.era));
        assert.deepEqual(parts, [[1290], [1290, 1300]]);
        const st = readJson(join(dir, 'payout-bot.status.json'));
        assert.equal(st.loop, true);
        assert.equal(st.lastEraDone, 1301);
        assert.equal(st.activeEra, 1301);
    });
    test('a run that left work (the fee cap) runs again at the next check in the same era; exit 5 does not end the loop', async () => {
        const w = world(real);
        for (let i = 0; i < 20; i++) w.owe(V1, 1250 + i);
        const dir = tmp();
        writeSecret(dir, 'fee-account.key', DEV_PHRASE + '\n');
        const file = writeConfig(dir, { dryRun: false, feeAddress: keys.phraseAddress, maxFeePerDay: '0.1' });
        const c = clock('2026-12-18T22:00:00Z');
        const sleep = async (ms) => { c.advance(ms * 6); };   // 3 hours: the second check falls on the next UTC day
        const r = await runCli(main, w, ['--config', file], { now: c.now, sleep, maxChecks: 3 });
        assert.equal(r.code, 0, r.out);
        assert.equal(ev(r, 'stopped_fee_cap').length, 1);
        assert.deepEqual(w.submits.map(s => s.calls.length), [14, 6]);
        assert.equal(ev(r, 'era_check').filter(e => e.action === 'none').length, 1);
        assert.equal(readJson(join(dir, 'payout-bot.status.json')).lastEraDone, 1300);
    });
    test('a chain read failure is logged and retried; a genesis change ends the loop with exit 4', async () => {
        const w = world(real).owe(V1, 1290);
        const dir = tmp();
        const file = writeConfig(dir);
        const c = clock();
        let n = 0;
        w.st.readFails = true;
        const sleep = async (ms) => { c.advance(ms); n++; if (n === 1) w.st.readFails = false; if (n === 2) w.st.genesis = '0x' + '22'.repeat(32); };
        const r = await runCli(main, w, ['--config', file], { now: c.now, sleep, maxChecks: 5 });
        assert.equal(r.code, 4, r.out);
        assert.ok(ev(r, 'error').length >= 1);
        assert.equal(ev(r, 'run_done').length, 1);
        assert.ok(r.events.some(e => e.event === 'refused' && e.msg === 'Refusing to run: the chain\'s genesis hash is not the configured one.'));
        assert.equal(n, 2);
    });
    test('a stop signal finishes the part in flight, writes the status and exits 0', async () => {
        const w = world(real);
        for (let i = 0; i < 20; i++) w.owe(V1, 1250 + i);
        const dir = tmp();
        writeSecret(dir, 'fee-account.key', DEV_PHRASE + '\n');
        const file = writeConfig(dir, { dryRun: false, feeAddress: keys.phraseAddress });
        let stop = false;
        const submit = w.chain.submit;
        w.chain.submit = async (...a) => { const res = await submit(...a); stop = true; return res; };
        const r = await runCli(main, w, ['--config', file], { now: clock().now, sleep: async () => {}, stopping: () => stop, maxChecks: 5 });
        assert.equal(r.code, 0, r.out);
        assert.equal(w.submits.length, 1, 'a second part was signed after the stop signal');
        const st = readJson(join(dir, 'payout-bot.status.json'));
        assert.equal(st.lastRun.submitted, 14);
    });
});

describe('payout bot /health', () => {
    const base = { version: 1, state: 'ok', lastCheckAt: '2026-12-18T10:00:00.000Z' };
    test('200 while the last check is within twice checkEveryMinutes and the state is ok or dry-run, else 503', () => {
        const now = new Date('2026-12-18T10:59:00Z');
        assert.equal(healthOf(base, now, 30), 200);
        assert.equal(healthOf({ ...base, state: 'dry-run' }, now, 30), 200);
        assert.equal(healthOf(base, new Date('2026-12-18T11:00:01Z'), 30), 503);
        for (const state of ['stopped-balance', 'stopped-fee-cap', 'partial', 'error']) assert.equal(healthOf({ ...base, state }, now, 30), 503);
        assert.equal(healthOf({ ...base, lastCheckAt: null }, now, 30), 503);
    });
    test('the handler answers GET /health with the status JSON, 200 then 503 when the check is stale', () => {
        let t = new Date('2026-12-18T10:10:00Z');
        const handle = healthHandler({ getStatus: () => base, now: () => t, checkEveryMinutes: 30 });
        const call = (url, method = 'GET') => {
            const res = { code: 0, headers: {}, body: '', writeHead(c, h) { this.code = c; Object.assign(this.headers, h || {}); }, end(b) { this.body = b || ''; } };
            handle({ url, method }, res);
            return res;
        };
        const ok = call('/health');
        assert.equal(ok.code, 200);
        assert.deepEqual(JSON.parse(ok.body), base);
        assert.match(ok.headers['Content-Type'], /application\/json/);
        t = new Date('2026-12-18T11:01:00Z');
        const stale = call('/health');
        assert.equal(stale.code, 503);
        assert.deepEqual(JSON.parse(stale.body), base);
        assert.equal(call('/other').code, 404);
        assert.equal(call('/health', 'POST').code, 405);
    });
});
