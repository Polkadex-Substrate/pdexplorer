// #199 payout bot: the shared config contract (spec section 1), the CLI's --check-config and --version, and the
// shape of the payout-bot/ folder (a separate entry point that does not import the explorer server).
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseConfig, DEFAULTS, toPlanck } from '../payout-bot/config.js';
import { main } from '../payout-bot/index.js';
import { MAINNET_GENESIS, V1, V2, addr, fixtureText, tmp, writeConfig, runCli, cleanupTmp, tmpCount, DEV_PHRASE, DEV_SEED_HEX } from './helpers/payout-bot-world.js';

import { encodeAddress } from '@polkadot/util-crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BOT = join(ROOT, 'payout-bot');
const read = (f) => readFileSync(join(ROOT, f), 'utf8');
const BASE = '/srv/bot';
after(() => { cleanupTmp(); });

const TABLE_DEFAULTS = {
    configVersion: 1,
    network: 'polkadex-mainnet',
    genesisHash: MAINNET_GENESIS,
    rpc: ['wss://rpc.polkadex.ee'],
    allowLocalWs: false,
    mode: 'list',
    dryRun: true,
    feeAddress: '',
    keyFile: '',
    keyPasswordFile: '',
    keyEnv: '',
    minFreeBalance: '2',
    maxFeePerDay: '1',
    maxCallsPerRun: 28,
    checkEveryMinutes: 30,
    statusFile: join(BASE, 'payout-bot.status.json'),
    healthPort: 0,
    logLevel: 'info'
};
const KEYS = ['configVersion', 'network', 'genesisHash', 'rpc', 'allowLocalWs', 'mode', 'validators', 'dryRun', 'feeAddress', 'keyFile',
    'keyPasswordFile', 'keyEnv', 'minFreeBalance', 'maxFeePerDay', 'maxCallsPerRun', 'checkEveryMinutes', 'statusFile', 'healthPort', 'logLevel'];

const base = () => ({ ...JSON.parse(fixtureText()) });
const parse = (obj) => parseConfig(JSON.stringify(obj), { baseDir: BASE });
const refusal = (obj) => { try { parse(obj); } catch (e) { return e.message; } return null; };

describe('payout bot config: the shared fixture (spec 1.3, 1.4)', () => {
    test('the fixture has the exact layout of 1.3: JSON.stringify with 2 spaces, rpc on one line, trailing newline', () => {
        const text = fixtureText();
        const obj = JSON.parse(text);
        assert.deepEqual(Object.keys(obj), KEYS, 'keys are not in the order of the table');
        const formatted = JSON.stringify(obj, null, 2).replace(/"rpc": \[\s+("[^"]+")\s+\]/, '"rpc": [$1]') + '\n';
        assert.equal(text, formatted);
        assert.deepEqual(obj.validators, [encodeAddress(new Uint8Array(32).fill(1), 88), encodeAddress(new Uint8Array(32).fill(2), 88)]);
    });
    test('the example config in payout-bot/ is the fixture, byte for byte', () => {
        assert.ok(existsSync(join(BOT, 'payout-bot.config.example.json')), 'payout-bot/payout-bot.config.example.json is missing');
        assert.equal(readFileSync(join(BOT, 'payout-bot.config.example.json'), 'utf8'), fixtureText());
    });
    test('the loader accepts the fixture and resolves every value, relative paths against the config folder', () => {
        const c = parseConfig(fixtureText(), { baseDir: BASE });
        for (const k of KEYS) {
            if (k === 'validators') assert.deepEqual(c.validators, [V1, V2]);
            else if (k === 'keyFile') assert.equal(c.keyFile, join(BASE, 'fee-account.key'));
            else assert.deepEqual(c[k], TABLE_DEFAULTS[k], `config.${k}`);
        }
    });
    test('every absent key takes the default of the table', () => {
        const c = parse({ configVersion: 1, genesisHash: MAINNET_GENESIS, validators: [V1] });
        for (const k of KEYS) {
            if (k === 'validators') assert.deepEqual(c.validators, [V1]);
            else assert.deepEqual(c[k], TABLE_DEFAULTS[k], `default of ${k}`);
        }
        assert.equal(DEFAULTS.dryRun, true);
        assert.equal(DEFAULTS.maxCallsPerRun, 28);
    });
    test('amounts are PDEX decimal strings, converted to planck (12 decimals)', () => {
        assert.equal(toPlanck('2'), 2_000_000_000_000n);
        assert.equal(toPlanck('0.015'), 15_000_000_000n);
        assert.equal(toPlanck('1.000000000001'), 1_000_000_000_001n);
        const c = parse({ ...base(), minFreeBalance: '2.5', maxFeePerDay: '0.25' });
        assert.equal(c.planck.minFreeBalance, 2_500_000_000_000n);
        assert.equal(c.planck.maxFeePerDay, 250_000_000_000n);
    });
    test('ws:// is accepted for loopback hosts with allowLocalWs, and a validator in another format is refused, not converted', () => {
        for (const url of ['ws://127.0.0.1:9944', 'ws://localhost:9944', 'ws://[::1]:9944']) {
            assert.deepEqual(parse({ ...base(), rpc: [url], allowLocalWs: true }).rpc, [url]);
        }
        assert.deepEqual(parse({ ...base(), rpc: ['wss://a.example', 'wss://b.example'] }).rpc, ['wss://a.example', 'wss://b.example']);
    });
    test('all mode with an empty list, and a live config with a key file, a password file and a fee address, load', () => {
        assert.equal(parse({ ...base(), mode: 'all', validators: [] }).mode, 'all');
        const live = parse({ ...base(), dryRun: false, feeAddress: addr(9), keyFile: './k.json', keyPasswordFile: './k.pass' });
        assert.equal(live.dryRun, false);
        assert.equal(live.keyPasswordFile, join(BASE, 'k.pass'));
        assert.equal(parse({ ...base(), dryRun: false, feeAddress: addr(9), keyFile: '', keyEnv: 'PAYOUT_FEE_SEED' }).keyEnv, 'PAYOUT_FEE_SEED');
    });
});

describe('payout bot config: refusals (exit 2, exact words)', () => {
    const cases = [
        ['an unknown key', (o) => { o.dryrun = false; }, 'Config error: unknown key "dryrun".'],
        ['rpc with https://', (o) => { o.rpc = ['https://rpc.polkadex.ee']; }, 'Config error: rpc endpoints must use wss://.'],
        ['rpc with ws:// to another host', (o) => { o.rpc = ['ws://example.org']; o.allowLocalWs = true; }, 'Config error: rpc endpoints must use wss://.'],
        ['ws:// to loopback without allowLocalWs', (o) => { o.rpc = ['ws://127.0.0.1:9944']; }, 'Config error: ws:// is allowed only to this machine, with "allowLocalWs": true.'],
        ['no rpc', (o) => { o.rpc = []; }, 'Config error: rpc must list 1 to 5 endpoints.'],
        ['validators empty in list mode', (o) => { o.validators = []; }, 'Config error: validators must list at least one stash in list mode.'],
        ['validators in all mode', (o) => { o.mode = 'all'; }, 'Config error: validators must be empty in all mode.'],
        ['a duplicate stash', (o) => { o.validators = [V1, V2, V1]; }, 'Config error: validators lists the same stash twice.'],
        ['a prefix 42 address', (o) => { o.validators = [encodeAddress(new Uint8Array(32).fill(1), 42)]; }, 'Config error: validators[0] is not a Polkadex address (SS58 prefix 88).'],
        ['an amount as a JSON number', (o) => { o.minFreeBalance = 2; }, 'Config error: minFreeBalance must be a decimal string of PDEX, such as "2".'],
        ['maxFeePerDay over the hard bound', (o) => { o.maxFeePerDay = '101'; }, 'Config error: maxFeePerDay must be more than 0 and at most 100.'],
        ['dryRun false with no key source', (o) => { o.dryRun = false; o.feeAddress = addr(9); o.keyFile = ''; o.keyEnv = ''; }, 'Config error: with dryRun false, set exactly one of keyFile and keyEnv.'],
        ['dryRun false with both key sources', (o) => { o.dryRun = false; o.feeAddress = addr(9); o.keyEnv = 'FEE_SEED'; }, 'Config error: with dryRun false, set exactly one of keyFile and keyEnv.'],
        ['dryRun false with no fee address', (o) => { o.dryRun = false; }, 'Config error: with dryRun false, feeAddress is required.'],
        ['a wrong type', (o) => { o.dryRun = 'false'; }, 'Config error: dryRun must be true or false.'],
        ['another configVersion', (o) => { o.configVersion = 2; }, 'Config error: configVersion must be 1.'],
        ['no genesisHash', (o) => { delete o.genesisHash; }, 'Config error: genesisHash must be 0x followed by 64 hex characters.'],
        ['maxCallsPerRun out of range', (o) => { o.maxCallsPerRun = 301; }, 'Config error: maxCallsPerRun must be a whole number from 1 to 300.'],
        ['checkEveryMinutes out of range', (o) => { o.checkEveryMinutes = 4; }, 'Config error: checkEveryMinutes must be a whole number from 5 to 1440.'],
        ['a privileged health port', (o) => { o.healthPort = 80; }, 'Config error: healthPort must be 0 or a whole number from 1024 to 65535.'],
        ['a password file without a key file', (o) => { o.keyFile = ''; o.keyPasswordFile = './p'; }, 'Config error: keyPasswordFile needs keyFile.'],
        ['an invalid fee address', (o) => { o.feeAddress = 'not-an-address'; }, 'Config error: feeAddress is not a Polkadex address (SS58 prefix 88).'],
        ['a bad key variable name', (o) => { o.keyEnv = 'FEE SEED'; o.keyFile = ''; }, 'Config error: keyEnv must be the name of an environment variable.'],
        ['an unknown log level', (o) => { o.logLevel = 'trace'; }, 'Config error: logLevel must be one of debug, info, warn, error.'],
        // Review fix 14: the secret pasted where the path or the variable name goes is refused without echoing it.
        ['a mnemonic pasted into keyFile', (o) => { o.keyFile = DEV_PHRASE; }, 'Config error: keyFile must be the path of the key file, not the secret itself.'],
        ['a 0x seed pasted into keyFile', (o) => { o.keyFile = DEV_SEED_HEX; }, 'Config error: keyFile must be the path of the key file, not the secret itself.'],
        ['a bare hex seed pasted into keyFile', (o) => { o.keyFile = DEV_SEED_HEX.slice(2); }, 'Config error: keyFile must be the path of the key file, not the secret itself.'],
        ['a hex seed pasted into keyEnv', (o) => { o.keyFile = ''; o.keyEnv = 'e' + DEV_SEED_HEX.slice(3); }, 'Config error: keyEnv must be the name of an environment variable, not the secret itself.']
    ];
    for (const [name, change, message] of cases) {
        test(name, () => { const o = base(); change(o); assert.equal(refusal(o), message); });
    }
    test('a refused secret-looking keyFile is not echoed in the message', () => {
        const o = base(); o.keyFile = DEV_PHRASE;
        const msg = refusal(o);
        assert.ok(msg && !msg.includes('bottom') && !msg.includes('walk'), msg);
    });
    test('a path with words or a hex-named folder is still a path', () => {
        const o = base(); o.keyFile = './keys/fee account.key';
        assert.equal(refusal(o), null);
        const o2 = base(); o2.keyFile = '/srv/' + DEV_SEED_HEX.slice(2) + '/fee.key';
        assert.equal(refusal(o2), null);
    });
    test('a file that is not JSON, or not one object', () => {
        assert.throws(() => parseConfig('{ "configVersion": 1,', { baseDir: BASE }), { message: 'Config error: the file is not valid JSON.' });
        assert.throws(() => parseConfig('[]', { baseDir: BASE }), { message: 'Config error: the file must hold one JSON object.' });
    });
    test('the CLI exits 2 and logs the refusal, without connecting', async () => {
        const dir = tmp();
        const file = writeConfig(dir, { dryrun: true });
        let connected = false;
        const out = [];
        const code = await main({ argv: ['--config', file, '--once'], env: {}, write: (s) => out.push(s), connect: async () => { connected = true; throw new Error('no'); } });
        assert.equal(code, 2);
        assert.equal(connected, false);
        assert.match(out.join(''), /Config error: unknown key \\"dryrun\\"\./);
    });
});

describe('payout bot CLI', () => {
    test('--check-config prints Config OK and exits 0 without touching the network', async () => {
        const dir = tmp();
        const file = writeConfig(dir);
        let connected = false;
        const out = [];
        const code = await main({ argv: ['--config', file, '--check-config'], env: {}, write: (s) => out.push(s), connect: async () => { connected = true; } });
        assert.equal(code, 0);
        assert.equal(connected, false);
        assert.equal(out.join('').trim(), 'Config OK');
    });
    test('--config falls back to PAYOUT_BOT_CONFIG', async () => {
        const dir = tmp();
        const file = writeConfig(dir);
        const r = await runCli(main, null, ['--check-config'], { env: { PAYOUT_BOT_CONFIG: file } });
        assert.equal(r.code, 0);
        assert.equal(r.out.trim(), 'Config OK');
    });
    test('--version prints the version; an unknown option is refused', async () => {
        const v = await runCli(main, null, ['--version']);
        assert.equal(v.code, 0);
        assert.match(v.out.trim(), /^payout-bot \d+\.\d+\.\d+$/);
        const bad = await runCli(main, null, ['--live']);
        assert.equal(bad.code, 2);
        assert.match(bad.out, /unknown option \\"--live\\"/);
    });
    test('the real entry point runs as a separate process: node payout-bot/index.js --check-config', () => {
        const dir = tmp();
        const file = writeConfig(dir);
        const r = spawnSync(process.execPath, [join(BOT, 'index.js'), '--config', file, '--check-config'], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
        assert.equal(r.status, 0, r.stderr);
        assert.equal(r.stdout.trim(), 'Config OK');
    });
});

describe('payout bot folder (spec 2.1)', () => {
    const files = existsSync(BOT) ? readdirSync(BOT) : [];
    const js = files.filter(f => f.endsWith('.js'));
    test('the files of 2.1 are there', () => {
        for (const f of ['index.js', 'config.js', 'keys.js', 'chain.js', 'run.js', 'status.js', 'log.js', 'Dockerfile', 'docker-compose.example.yml', 'README.md', 'payout-bot.config.example.json']) {
            assert.ok(files.includes(f), `payout-bot/${f} is missing`);
        }
    });
    test('it imports no server, database or explorer module: only its own files, the two import-free libs and @polkadot', () => {
        assert.ok(js.length >= 7);
        for (const f of js) {
            const src = readFileSync(join(BOT, f), 'utf8');
            for (const m of src.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
                const spec = m[1];
                const ok = spec.startsWith('node:') || spec.startsWith('@polkadot/') || /^\.\/[a-z-]+\.js$/.test(spec)
                    || spec === '../lib/payout-split.js' || spec === '../lib/era-exposure.js';
                assert.ok(ok, `payout-bot/${f} imports ${spec}`);
            }
        }
    });
    test('the Dockerfile copies only package files, the two libs and payout-bot/, and runs as a non-root user', () => {
        const df = read('payout-bot/Dockerfile');
        assert.match(df, /^FROM node:22/m);
        const copies = [...df.matchAll(/^COPY\s+(.+)$/gm)].map(m => m[1].trim().split(/\s+/).filter(p => !p.startsWith('--')).slice(0, -1)).flat();
        assert.deepEqual(copies.sort(), ['lib/era-exposure.js', 'lib/payout-split.js', 'package-lock.json', 'package.json', 'payout-bot/'].sort());
        assert.match(df, /^USER\s+(?!root\b)\S+/m);
        assert.match(df, /^ENTRYPOINT \["node","payout-bot\/index\.js"\]$/m);
    });
    test('the service is not in the root docker-compose.yml', () => {
        assert.doesNotMatch(read('docker-compose.yml'), /payout-bot/);
        assert.match(read('payout-bot/docker-compose.example.yml'), /payout-bot\/Dockerfile/);
    });
    test('the README is for operators: dry run first, the key rails, no server addresses, no dash characters in the folder', () => {
        const readme = read('payout-bot/README.md');
        for (const s of ['Dry run: nothing was signed or sent.', 'chmod 600', 'dryRun', 'feeAddress', '--check-config', 'maxFeePerDay', 'minFreeBalance']) {
            assert.ok(readme.includes(s), `the README does not mention ${s}`);
        }
        assert.doesNotMatch(readme.replace(/\b127\.0\.0\.1\b/g, ''), /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/, 'a server IP in the README (loopback is allowed)');
        for (const f of files) {
            if (statSync(join(BOT, f)).isDirectory()) continue;
            assert.doesNotMatch(readFileSync(join(BOT, f), 'utf8'), /[\u2013\u2014]/, `payout-bot/${f} has an en or em dash`);
        }
    });
});

describe('payout bot deployment files (review fixes 2, 5, 16)', () => {
    const compose = () => read('payout-bot/docker-compose.example.yml');
    const readme = () => read('payout-bot/README.md');
    test('compose gives the bot 11 minutes to finish the part in flight (stop_grace_period)', () => {
        const m = compose().match(/^\s*stop_grace_period:\s*"?(\d+)m"?\s*$/m);
        assert.ok(m, 'no stop_grace_period in minutes');
        assert.ok(Number(m[1]) >= 11, `stop_grace_period ${m[1]}m is shorter than the 10 minute finality wait`);
    });
    test('the README docker run line sets --stop-timeout of at least 660 seconds and an on-failure restart with a retry bound', () => {
        const run = readme().split('\n').find(l => l.startsWith('docker run '));
        assert.ok(run, 'no docker run line');
        const t = run.match(/--stop-timeout (\d+)/);
        assert.ok(t && Number(t[1]) >= 660, run);
        assert.match(run, /--restart on-failure:\d+/);
        assert.doesNotMatch(run, /unless-stopped/);
    });
    test('compose restarts on failure with a retry bound, so a config error does not loop forever', () => {
        assert.match(compose(), /^\s*restart:\s*"?on-failure:\d+"?\s*$/m);
        assert.doesNotMatch(compose(), /unless-stopped/);
    });
    test('the README says what a stop does and how to reach /health inside the container, and documents exit code 7', () => {
        const r = readme();
        assert.match(r, /SIGTERM/);
        assert.match(r, /stops starting new parts/);
        assert.match(r, /docker exec polkadex-payout-bot wget -qO- http:\/\/127\.0\.0\.1:/);
        assert.match(r, /^\| 7 \| /m);
    });
    test('the Dockerfile pins the same exact node image as the explorer backend, with a note on the digest', () => {
        const from = (t) => (t.match(/^FROM\s+(\S+)/m) || [])[1];
        const bot = read('payout-bot/Dockerfile');
        assert.equal(from(bot), from(read('Dockerfile.backend')));
        assert.match(from(bot), /^node:22\.\d+(\.\d+)?-alpine(@sha256:[0-9a-f]{64})?$/);
        assert.match(bot, /digest/i);
    });
});

describe('payout bot test hygiene (review fix 18)', () => {
    test('cleanupTmp removes every folder tmp() made', () => {
        const a = tmp(), b = tmp();
        assert.ok(existsSync(a) && existsSync(b));
        cleanupTmp();
        assert.equal(existsSync(a), false);
        assert.equal(existsSync(b), false);
        assert.equal(tmpCount(), 0);
    });
});
