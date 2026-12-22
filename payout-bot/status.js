// Payout bot status file, lock file and /health (#199, spec 2.6).
//
// The status file is written atomically (a temporary file, then rename) with mode 0600. At start the bot restores
// feeDay, feeSpentTodayPlanck, lastEraDone, pendingUntilBlock, failedCalls and skippedValidators from it. A missing
// file means zeros. An unreadable or invalid file in live mode fails closed: today's spend is taken as
// maxFeePerDay, so nothing is paid until the next UTC day or until an operator looks.
//
// The lock file <statusFile>.lock holds a random token, the pid (for people reading it) and a heartbeat time the
// holder refreshes every minute. Containers all run as pid 1, so a pid says nothing about who holds the lock: a
// second bot stops unless the heartbeat is older than LOCK_STALE_MS. A bot checks the token is still its own before
// it sends anything, and stops when it is not.

import { readFileSync, writeFileSync, renameSync, chmodSync, unlinkSync, openSync, closeSync, writeSync, statSync, linkSync, ftruncateSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { BotExit } from './log.js';

export const STATUS_VERSION = 1;
export const STATES = Object.freeze(['ok', 'dry-run', 'stopped-balance', 'stopped-fee-cap', 'partial', 'error']);
export const LOCKED_TEXT = 'Another payout bot is using this status file.';
export const LOCK_HEARTBEAT_MS = 60 * 1000;
export const LOCK_STALE_MS = 5 * 60 * 1000;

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
        pendingUntilBlock: 0,
        // The part sent and not yet finalized: { txHash, entries, feePlanck, pendingUntilBlock }, or null.
        inFlight: null,
        // Calls that failed (other than AlreadyClaimed), by "validator:era:page": { era (the active era of the
        // attempt), error }. Not sent again in that active era; tried once more in the next.
        failedCalls: {},
        // Validators a call failed for with NotStash, by address: { era, error }. Skipped for the rest of that era.
        skippedValidators: {}
    };
}

const PLANCK = /^\d{1,40}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const nonNegInt = (v) => Number.isInteger(v) && v >= 0;
const isMemo = (m) => m && typeof m === 'object' && !Array.isArray(m)
    && Object.values(m).every(v => v && typeof v === 'object' && nonNegInt(v.era) && typeof v.error === 'string');
const isInFlight = (v, until) => v && typeof v === 'object'
    && (v.txHash === null || /^0x[\da-f]{64}$/i.test(v.txHash))
    && typeof v.feePlanck === 'string' && PLANCK.test(v.feePlanck)
    && nonNegInt(v.pendingUntilBlock) && v.pendingUntilBlock > 0 && v.pendingUntilBlock === until
    && Array.isArray(v.entries) && v.entries.length > 0 && v.entries.length <= 30
    && v.entries.every(e => e && typeof e.validator === 'string' && e.validator.length > 0
        && nonNegInt(e.era) && nonNegInt(e.page));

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
    if (s.failedCalls != null && !isMemo(s.failedCalls)) return 'invalid';
    if (s.skippedValidators != null && !isMemo(s.skippedValidators)) return 'invalid';
    if (s.inFlight != null && !isInFlight(s.inFlight, s.pendingUntilBlock)) return 'invalid';
    status.feeDay = s.feeDay;
    status.feeSpentTodayPlanck = s.feeSpentTodayPlanck;
    status.lastEraDone = s.lastEraDone;
    status.pendingUntilBlock = s.pendingUntilBlock;
    status.failedCalls = { ...(s.failedCalls || {}) };
    status.skippedValidators = { ...(s.skippedValidators || {}) };
    status.inFlight = s.inFlight == null ? null : {
        txHash: s.inFlight.txHash, feePlanck: s.inFlight.feePlanck,
        pendingUntilBlock: s.inFlight.pendingUntilBlock,
        entries: s.inFlight.entries.map(({ validator, era, page }) => ({ validator, era, page }))
    };
    return 'ok';
}

export function failClosed(status, config, now) {
    status.feeDay = utcDay(now);
    status.feeSpentTodayPlanck = config.planck.maxFeePerDay.toString();
}

// Keep an unresolved part reserved on each day when it may still be included.
export function rollFeeDay(status, now) {
    const today = utcDay(now);
    if (status.feeDay !== today) {
        status.feeDay = today;
        status.feeSpentTodayPlanck = status.pendingUntilBlock
            ? (status.inFlight?.feePlanck ?? status.feeSpentTodayPlanck) : '0';
    }
}

const replacer = (k, v) => (typeof v === 'bigint' ? v.toString() : v);
export function writeStatus(file, status, scrub = (s) => s) {
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, scrub(JSON.stringify(status, replacer, 2)) + '\n', { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
}

// The lock as found: { raw, token, heartbeat (ms) }. An old lock holding only a pid has no heartbeat time: the
// file's modification time stands in for it (wall clock).
function readLock(file, nowMs) {
    let raw;
    try { raw = readFileSync(file, 'utf8'); } catch (e) { return null; }
    try {
        const j = JSON.parse(raw);
        if (j && typeof j === 'object' && typeof j.token === 'string') {
            const hb = Date.parse(j.heartbeatAt);
            return { raw, token: j.token, heartbeat: Number.isFinite(hb) ? hb : -Infinity, clock: nowMs };
        }
    } catch (e) { /* an old pid lock */ }
    let mtime = -Infinity;
    try { mtime = statSync(file).mtimeMs; } catch (e) { /* removed meanwhile */ }
    return { raw, token: null, heartbeat: mtime, clock: Date.now() };
}

/**
 * Takes the lock or throws BotExit(1). Returns { token, owned(), heartbeat(now), release() }.
 *   now       the clock the heartbeat is written and judged with
 *   staleMs   a lock whose heartbeat is older than this is taken over
 */
export function acquireLock(file, { now = () => new Date(), staleMs = LOCK_STALE_MS, token = randomBytes(16).toString('hex') } = {}) {
    const body = (at) => JSON.stringify({ token, pid: process.pid, startedAt: started, heartbeatAt: at.toISOString() }) + '\n';
    const started = now().toISOString();
    const handle = {
        token,
        owned() { const l = readLock(file, 0); return !!l && l.token === token; },
        // Refreshes the heartbeat while the lock is still ours; false when it is not.
        heartbeat(at = now()) {
            if (!handle.owned()) return false;
            let fd;
            try {
                fd = openSync(file, 'r+');
                if (JSON.parse(readFileSync(fd, 'utf8')).token !== token) return false;
                // Write only this inode. A takeover can replace the pathname while we
                // write, but this descriptor can never overwrite the new owner's file.
                const text = body(at);
                writeSync(fd, text, 0, 'utf8');
                ftruncateSync(fd, Buffer.byteLength(text));
                return handle.owned();
            } catch (e) { return false; }
            finally { if (fd !== undefined) closeSync(fd); }
        },
        release() { try { if (handle.owned()) unlinkSync(file); } catch (e) { /* gone already */ } }
    };
    for (let tries = 0; tries < 3; tries++) {
        try {
            const fd = openSync(file, 'wx', 0o600);
            try { writeSync(fd, body(now())); } finally { closeSync(fd); }
            return handle;
        } catch (e) {
            if (!e || e.code !== 'EEXIST') throw new BotExit(1, `Cannot create the lock file ${file}.`, 'error');
        }
        const found = readLock(file, now().getTime());
        if (!found) continue;                                   // removed meanwhile: try again
        if (found.clock - found.heartbeat <= staleMs) throw new BotExit(1, LOCKED_TEXT, 'error');
        // Stale. Move it aside under a name of our own, and make sure what we moved is the stale lock we judged
        // (another bot may have replaced it a moment ago); if not, put it back and stop.
        const aside = `${file}.stale-${token}`;
        try { renameSync(file, aside); } catch (e) { continue; }
        let moved = null;
        try { moved = readFileSync(aside, 'utf8'); } catch (e) { /* gone */ }
        if (moved !== found.raw) {
            try { linkSync(aside, file); } catch (e) { /* a newer lock is in place */ }
            try { unlinkSync(aside); } catch (e) { /* gone */ }
            throw new BotExit(1, LOCKED_TEXT, 'error');
        }
        try { unlinkSync(aside); } catch (e) { /* gone */ }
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
