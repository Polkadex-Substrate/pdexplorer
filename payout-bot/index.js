// Polkadex payout bot (#199): pays staking rewards with staking.payoutStakersByPage, oldest era first, from a
// separate fee account. A separate entry point from the explorer: it imports no server or database code and reads
// chain state only.
//
//   node payout-bot/index.js --config <path> [--once] [--dry-run] [--check-config] [--version]
//
// --config falls back to the PAYOUT_BOT_CONFIG environment variable, then ./payout-bot.config.json.
// --once runs once and exits (cron). Without it the bot loops every checkEveryMinutes.
// --dry-run forces dry run on. There is no flag that turns dry run off: only "dryRun": false in the file does.
// --check-config validates the file, prints "Config OK" and exits, with no network.
// Exit codes: 0 done, 1 unexpected error or failed chain read, 2 config invalid, 3 key or fee account refused,
// 4 chain refused, 5 stopped by the balance floor or the daily fee cap, 6 partial, 7 (loop) no rpc endpoint answered
// after repeated reconnects.
//
// An uncaught exception or an unhandled rejection is logged as one fixed sentence (no stack, no message, so no
// secret can ride along), the status file is set to error (the part in flight is already on disk, spec 2.3 and
// review fix 1), no new part starts and the process exits 1.

import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { createLogger, BotExit } from './log.js';
import { loadConfigFile, BOT_VERSION } from './config.js';
import { connectChain } from './chain.js';
import { runBot, RUN_TEXT } from './run.js';
import { healthHandler } from './status.js';

// After a crash: exit 1 once stdout has had a moment to drain. Not unref'd: a crash must end the process even when a
// socket would keep it alive.
function defaultExit(code) { process.exitCode = code; setTimeout(() => process.exit(code), 1000); }

const FLAGS = new Set(['--once', '--dry-run', '--check-config', '--version']);

export function parseArgs(argv) {
    const out = { config: null, once: false, dryRun: false, checkConfig: false, version: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--config') {
            if (i + 1 >= argv.length) throw new BotExit(2, 'Config error: --config needs a path.');
            out.config = argv[++i];
        } else if (a.startsWith('--config=')) out.config = a.slice('--config='.length);
        else if (FLAGS.has(a)) {
            if (a === '--once') out.once = true;
            if (a === '--dry-run') out.dryRun = true;
            if (a === '--check-config') out.checkConfig = true;
            if (a === '--version') out.version = true;
        } else throw new BotExit(2, `Config error: unknown option ${JSON.stringify(a)}.`);
    }
    return out;
}

// An interruptible sleep: a stop signal wakes it at once.
function makeStopper() {
    let stopped = false;
    let wake = null;
    return {
        stopping: () => stopped,
        stop() { stopped = true; if (wake) wake(); },
        sleep: (ms) => new Promise((resolve) => {
            if (stopped) return resolve();
            const t = setTimeout(() => { wake = null; resolve(); }, ms);
            wake = () => { clearTimeout(t); wake = null; resolve(); };
        })
    };
}

/**
 * The CLI. Every dependency can be injected (the tests give a fake chain); returns the exit code.
 */
export async function main({
    argv = process.argv.slice(2), env = process.env, write = (s) => process.stdout.write(s),
    connect = connectChain, now = () => new Date(), sleep, stopping, maxChecks, listen = true,
    proc = null, exit = defaultExit, heartbeatMs
} = {}) {
    const log = createLogger({ level: 'info', write, now });
    let args;
    try { args = parseArgs(argv); } catch (e) { log.error('refused', e.message); return e.code; }
    if (args.version) { write(`payout-bot ${BOT_VERSION}\n`); return 0; }
    const path = args.config || env.PAYOUT_BOT_CONFIG || './payout-bot.config.json';
    let config;
    try { config = loadConfigFile(path); } catch (e) {
        if (e instanceof BotExit) { log.error('refused', e.message); return e.code; }
        throw e;
    }
    if (args.dryRun) config.dryRun = true;
    if (args.checkConfig) { write('Config OK\n'); return 0; }
    log.setLevel(config.logLevel);

    const stopper = makeStopper();
    const isStopping = stopping || stopper.stopping;
    let server = null;
    const onStatus = (getStatus) => {
        if (args.once || !config.healthPort || !listen) return;
        server = createServer(healthHandler({ getStatus, now, checkEveryMinutes: config.checkEveryMinutes }));
        server.on('error', (e) => log.error('error', `The health listener failed: ${String(e && e.message || e)}`));
        server.listen(config.healthPort, '127.0.0.1');
    };
    // Crash handlers: on `proc` (the process when run as a program; an emitter in the tests).
    const hooks = {};
    let crashed = false;
    const onCrash = (kind) => () => {
        if (crashed) return;
        crashed = true;
        if (typeof hooks.crash === 'function') { try { hooks.crash(kind); } catch (e) { /* the exit below still happens */ } }
        else log.error('error', RUN_TEXT.crash, { kind });
        exit(1);
    };
    const handlers = proc ? { uncaughtException: onCrash('uncaughtException'), unhandledRejection: onCrash('unhandledRejection') } : {};
    for (const [evt, fn] of Object.entries(handlers)) proc.on(evt, fn);
    try {
        const code = await runBot({
            config, once: args.once, connect, env, log, now,
            sleep: sleep || stopper.sleep, stopping: isStopping, maxChecks: maxChecks ?? Infinity, onStatus,
            hooks, ...(heartbeatMs ? { heartbeatMs } : {})
        });
        return crashed ? 1 : code;
    } finally {
        if (server) server.close();
        for (const [evt, fn] of Object.entries(handlers)) proc.removeListener(evt, fn);
    }
}

// Run as a program (not when imported by the tests).
const isMain = (() => {
    try { return !!process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch (e) { return false; }
})();
if (isMain) {
    const stopper = makeStopper();
    process.on('SIGTERM', () => stopper.stop());
    process.on('SIGINT', () => stopper.stop());
    // exitCode lets stdout drain; the unref'd timer ends the process should a socket still hold it open.
    const exit = (code) => { process.exitCode = code; setTimeout(() => process.exit(code), 2000).unref(); };
    main({ stopping: stopper.stopping, sleep: stopper.sleep, proc: process }).then(exit, () => {
        process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), level: 'error', event: 'error', msg: RUN_TEXT.crash }) + '\n');
        exit(1);
    });
}
