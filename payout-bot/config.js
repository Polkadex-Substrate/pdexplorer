// Payout bot config (#199): the shared contract of spec section 1. One JSON object; an unknown key, a wrong type or
// an out-of-range value is refused (exit 2, "Config error: <reason>"), so a typo never changes behaviour silently.
// Amounts are decimal strings of PDEX, never JSON numbers. Relative paths resolve against the config file's folder.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { checkAddress, decodeAddress } from '@polkadot/util-crypto';
import { u8aToHex } from '@polkadot/util';
import { BotExit } from './log.js';

export const BOT_VERSION = '1.0.0';
export const SS58_PREFIX = 88;
export const DECIMALS = 12;
export const MAX_FEE_PER_DAY_BOUND = '100';

// The table of 1.1, in its order.
export const DEFAULTS = Object.freeze({
    configVersion: 1,
    network: 'polkadex-mainnet',
    genesisHash: null,
    rpc: Object.freeze(['wss://rpc.polkadex.ee']),
    allowLocalWs: false,
    mode: 'list',
    validators: Object.freeze([]),
    dryRun: true,
    feeAddress: '',
    keyFile: '',
    keyPasswordFile: '',
    keyEnv: '',
    minFreeBalance: '2',
    maxFeePerDay: '1',
    maxCallsPerRun: 28,
    checkEveryMinutes: 30,
    statusFile: './payout-bot.status.json',
    healthPort: 0,
    logLevel: 'info'
});
const KEYS = Object.keys(DEFAULTS);

export class ConfigError extends BotExit {
    constructor(reason) { super(2, `Config error: ${reason}`, 'refused'); }
}
const fail = (reason) => { throw new ConfigError(reason); };

const AMOUNT = /^\d{1,9}(\.\d{1,12})?$/;
// "0.015" -> 15000000000n (planck, 12 decimals).
export function toPlanck(text) {
    const s = String(text);
    if (!AMOUNT.test(s)) return null;
    const [whole, frac = ''] = s.split('.');
    return BigInt(whole) * 10n ** BigInt(DECIMALS) + BigInt((frac + '0'.repeat(DECIMALS)).slice(0, DECIMALS));
}
// 15000000000n -> "0.015"
export function formatPdex(planck) {
    const p = BigInt(planck);
    const neg = p < 0n;
    const a = neg ? -p : p;
    const unit = 10n ** BigInt(DECIMALS);
    const frac = (a % unit).toString().padStart(DECIMALS, '0').replace(/0+$/, '');
    return (neg ? '-' : '') + (a / unit).toString() + (frac ? '.' + frac : '');
}

export const isPolkadexAddress = (a) => typeof a === 'string' && a.length > 0 && checkAddress(a, SS58_PREFIX)[0] === true;
const publicKeyOf = (a) => u8aToHex(decodeAddress(a));

// An endpoint as it may appear in a log line: host and port only. Userinfo, path and query (where an rpc provider's
// API key often sits) never reach the log.
export function endpointHost(url) {
    try { return new URL(String(url)).host || 'invalid endpoint'; } catch (e) { return 'invalid endpoint'; }
}
// Every ws:// or wss:// URL inside a text (a library's error message, say) replaced by its host.
export const scrubEndpoints = (text) => String(text).replace(/\bwss?:\/\/[^\s'"()<>]+/gi, (m) => endpointHost(m));

// A secret pasted where a path or a variable name belongs: a mnemonic (12 to 24 lowercase words) or a 32-byte hex
// seed, with or without 0x. Such a value is refused without being echoed.
const looksLikeSecret = (v) => /^\s*(0x)?[0-9a-fA-F]{64}\s*$/.test(v) || /^\s*[a-z]+(\s+[a-z]+){11,23}\s*$/.test(v);

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
function checkEndpoint(url, allowLocalWs) {
    let u;
    try { u = new URL(url); } catch (e) { fail('rpc endpoints must use wss://.'); }
    if (u.protocol === 'wss:') return;
    if (u.protocol === 'ws:' && LOOPBACK.has(u.hostname)) {
        if (!allowLocalWs) fail('ws:// is allowed only to this machine, with "allowLocalWs": true.');
        return;
    }
    fail('rpc endpoints must use wss://.');
}

const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

/**
 * Parses and checks the config text. Returns the table's keys with every default filled in and paths absolute,
 * plus `planck` { minFreeBalance, maxFeePerDay } as bigint. Throws ConfigError.
 */
export function parseConfig(text, { baseDir = process.cwd() } = {}) {
    let raw;
    try { raw = JSON.parse(text); } catch (e) { fail('the file is not valid JSON.'); }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('the file must hold one JSON object.');
    for (const k of Object.keys(raw)) if (!KEYS.includes(k)) fail(`unknown key ${JSON.stringify(k)}.`);
    const c = {};
    for (const k of KEYS) c[k] = k in raw ? raw[k] : DEFAULTS[k];

    if (c.configVersion !== 1) fail('configVersion must be 1.');
    if (typeof c.network !== 'string' || !c.network.trim() || c.network.length > 64) fail('network must be a short name.');
    if (typeof c.genesisHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(c.genesisHash)) fail('genesisHash must be 0x followed by 64 hex characters.');
    c.genesisHash = c.genesisHash.toLowerCase();
    if (typeof c.allowLocalWs !== 'boolean') fail('allowLocalWs must be true or false.');
    if (!Array.isArray(c.rpc) || c.rpc.length < 1 || c.rpc.length > 5) fail('rpc must list 1 to 5 endpoints.');
    for (const url of c.rpc) {
        if (typeof url !== 'string') fail('rpc must list 1 to 5 endpoints.');
        checkEndpoint(url, c.allowLocalWs);
    }
    c.rpc = c.rpc.slice();
    if (c.mode !== 'list' && c.mode !== 'all') fail('mode must be "list" or "all".');
    if (!Array.isArray(c.validators) || c.validators.length > 256) fail('validators must be a list of at most 256 stashes.');
    const seen = new Set();
    c.validators.forEach((v, i) => {
        if (!isPolkadexAddress(v)) fail(`validators[${i}] is not a Polkadex address (SS58 prefix 88).`);
        const pk = publicKeyOf(v);
        if (seen.has(pk)) fail('validators lists the same stash twice.');
        seen.add(pk);
    });
    c.validators = c.validators.slice();
    if (c.mode === 'list' && !c.validators.length) fail('validators must list at least one stash in list mode.');
    if (c.mode === 'all' && c.validators.length) fail('validators must be empty in all mode.');
    if (typeof c.dryRun !== 'boolean') fail('dryRun must be true or false.');
    if (typeof c.feeAddress !== 'string') fail('feeAddress must be a string.');
    if (c.feeAddress && !isPolkadexAddress(c.feeAddress)) fail('feeAddress is not a Polkadex address (SS58 prefix 88).');
    for (const k of ['keyFile', 'keyPasswordFile', 'keyEnv', 'statusFile']) if (typeof c[k] !== 'string') fail(`${k} must be a string.`);
    if (c.keyFile && looksLikeSecret(c.keyFile)) fail('keyFile must be the path of the key file, not the secret itself.');
    if (c.keyPasswordFile && looksLikeSecret(c.keyPasswordFile)) fail('keyPasswordFile must be the path of the password file, not the secret itself.');
    if (c.keyEnv && looksLikeSecret(c.keyEnv)) fail('keyEnv must be the name of an environment variable, not the secret itself.');
    if (c.keyEnv && !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(c.keyEnv)) fail('keyEnv must be the name of an environment variable.');
    if (c.keyPasswordFile && !c.keyFile) fail('keyPasswordFile needs keyFile.');
    if (!c.dryRun) {
        if (!c.feeAddress) fail('with dryRun false, feeAddress is required.');
        if (!!c.keyFile === !!c.keyEnv) fail('with dryRun false, set exactly one of keyFile and keyEnv.');
    }
    for (const k of ['minFreeBalance', 'maxFeePerDay']) {
        if (typeof c[k] !== 'string' || !AMOUNT.test(c[k])) fail(`${k} must be a decimal string of PDEX, such as "2".`);
    }
    const maxFee = toPlanck(c.maxFeePerDay);
    if (maxFee <= 0n || maxFee > toPlanck(MAX_FEE_PER_DAY_BOUND)) fail('maxFeePerDay must be more than 0 and at most 100.');
    if (!isInt(c.maxCallsPerRun, 1, 300)) fail('maxCallsPerRun must be a whole number from 1 to 300.');
    if (!isInt(c.checkEveryMinutes, 5, 1440)) fail('checkEveryMinutes must be a whole number from 5 to 1440.');
    if (!(c.healthPort === 0 || isInt(c.healthPort, 1024, 65535))) fail('healthPort must be 0 or a whole number from 1024 to 65535.');
    if (!c.statusFile.trim()) fail('statusFile must name a file.');
    if (!['debug', 'info', 'warn', 'error'].includes(c.logLevel)) fail('logLevel must be one of debug, info, warn, error.');

    for (const k of ['keyFile', 'keyPasswordFile', 'statusFile']) if (c[k]) c[k] = resolve(baseDir, c[k]);
    Object.defineProperty(c, 'planck', { value: Object.freeze({ minFreeBalance: toPlanck(c.minFreeBalance), maxFeePerDay: maxFee }), enumerable: false });
    return c;
}

export function loadConfigFile(path) {
    let text;
    try { text = readFileSync(path, 'utf8'); } catch (e) { fail(`cannot read ${path}.`); }
    return parseConfig(text, { baseDir: dirname(resolve(path)) });
}
