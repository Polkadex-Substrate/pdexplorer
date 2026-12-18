// Payout bot status file, lock file and /health (#199, spec 2.6).
//
// The status file is written atomically (a temporary file, then rename) with mode 0600. At start the bot restores
// feeDay, feeSpentTodayPlanck, lastEraDone and pendingUntilBlock from it. A missing file means zeros. An unreadable
// or invalid file in live mode fails closed: today's spend is taken as maxFeePerDay, so nothing is paid until the
// next UTC day or until an operator looks.
//
// The lock file <statusFile>.lock holds the pid of the bot using the status file. A second bot with the same status
// file stops. A lock whose pid is gone (or is this process's own pid, left by an earlier container that also ran
// as pid 1) is replaced.

import { readFileSync, writeFileSync, renameSync, chmodSync, unlinkSync, openSync, closeSync, writeSync } from 'node:fs';
import { BotExit } from './log.js';

export const STATUS_VERSION = 1;
export const STATES = Object.freeze(['ok', 'dry-run', 'stopped-balance', 'stopped-fee-cap', 'partial', 'error']);
export const LOCKED_TEXT = 'Another payout bot is using this status file.';

export const utcDay = (d) => d.toISOString().slice(0, 10);

export function emptyLastRun() {
    return { planned: 0, submitted: 0, paid: 0, alreadyClaimed: 0, failed: 0, skippedNotBonded: 0, parts: 0, feePlanck: '0' };
}

export function newStatus(config, { loop, now }) {
    return {
        version: STATUS_VERSION,
        pid: process.pid,
        loop: !!loop,
        dryRun: config.dryRun,
        network: config.network,
        genesisHash: config.genesisHash,
        feeAddress: config.feeAddress,
        startedAt: now.toISOString(),
        lastCheckAt: null,
        lastRunAt: null,
        lastOkAt: null,
        activeEra: null,
        lastEraDone: 0,
        state: config.dryRun ? 'dry-run' : 'ok',
        message: '',
        owed: { validators: 0, entries: 0, oldestEra: null },
        lastRun: emptyLastRun(),
        freeBalancePlanck: null,
        feeDay: utcDay(now),
        feeSpentTodayPlanck: '0',
        pendingUntilBlock: 0
    };
}

const PLANCK = /^\d{1,40}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const nonNegInt = (v) => Number.isInteger(v) && v >= 0;

/**
 * Reads the durable part of the status file into `status`.
 * Returns 'missing' | 'ok' | 'invalid'. On 'invalid' in live mode the caller fails closed (failClosed below).
 */
export function restoreStatus(file, status) {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch (e) { return e && e.code === 'ENOENT' ? 'missing' : 'invalid'; }
    let s;
    try { s = JSON.parse(text); } catch (e) { return 'invalid'; }
    if (!s || typeof s !== 'object' || s.version !== STATUS_VERSION) return 'invalid';
    if (typeof s.feeDay !== 'string' || !DAY.test(s.feeDay)) return 'invalid';
    if (typeof s.feeSpentTodayPlanck !== 'string' || !PLANCK.test(s.feeSpentTodayPlanck)) return 'invalid';
    if (!nonNegInt(s.lastEraDone) || !nonNegInt(s.pendingUntilBlock)) return 'invalid';
    status.feeDay = s.feeDay;
    status.feeSpentTodayPlanck = s.feeSpentTodayPlanck;
    status.lastEraDone = s.lastEraDone;
    status.pendingUntilBlock = s.pendingUntilBlock;
    return 'ok';
}

export function failClosed(status, config, now) {
    status.feeDay = utcDay(now);
    status.feeSpentTodayPlanck = config.planck.maxFeePerDay.toString();
}

// A new UTC day starts the day's fee spend at zero.
export function rollFeeDay(status, now) {
    const today = utcDay(now);
    if (status.feeDay !== today) { status.feeDay = today; status.feeSpentTodayPlanck = '0'; }
}

const replacer = (k, v) => (typeof v === 'bigint' ? v.toString() : v);
export function writeStatus(file, status, scrub = (s) => s) {
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, scrub(JSON.stringify(status, replacer, 2)) + '\n', { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
}

const alive = (pid) => {
    try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; }
};

// Takes the lock or throws BotExit(1). Returns { release }.
export function acquireLock(file) {
    for (let tries = 0; tries < 3; tries++) {
        try {
            const fd = openSync(file, 'wx', 0o600);
            writeSync(fd, String(process.pid));
            closeSync(fd);
            return { release() { try { if (readFileSync(file, 'utf8').trim() === String(process.pid)) unlinkSync(file); } catch (e) { /* gone already */ } } };
        } catch (e) {
            if (!e || e.code !== 'EEXIST') throw new BotExit(1, `Cannot create the lock file ${file}.`, 'error');
        }
        let pid = NaN;
        try { pid = Number(readFileSync(file, 'utf8').trim()); } catch (e) { /* removed meanwhile */ }
        if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && alive(pid)) throw new BotExit(1, LOCKED_TEXT, 'error');
        try { unlinkSync(file); } catch (e) { /* another bot removed it first */ }
    }
    throw new BotExit(1, LOCKED_TEXT, 'error');
}

// 200 when the last check is recent (within twice checkEveryMinutes) and the state is ok or dry-run, else 503.
export function healthOf(status, now, checkEveryMinutes) {
    if (!status || !status.lastCheckAt) return 503;
    const at = Date.parse(status.lastCheckAt);
    if (!Number.isFinite(at)) return 503;
    const fresh = now.getTime() - at <= 2 * checkEveryMinutes * 60 * 1000;
    return fresh && (status.state === 'ok' || status.state === 'dry-run') ? 200 : 503;
}

// The /health request handler (bound to 127.0.0.1 by index.js).
export function healthHandler({ getStatus, now = () => new Date(), checkEveryMinutes }) {
    return (req, res) => {
        const path = String(req.url || '').split('?')[0];
        if (path !== '/health') { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found\n'); return; }
        if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { 'Content-Type': 'text/plain', Allow: 'GET' }); res.end('Method not allowed\n'); return; }
        const status = getStatus();
        const code = healthOf(status, now(), checkEveryMinutes);
        res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(req.method === 'HEAD' ? '' : JSON.stringify(status, replacer));
    };
}
