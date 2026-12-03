// deploy.sh, as tools/autodeploy.sh calls it: DEPLOY_SHA=<sha> deploys that
// exact commit instead of `git pull`ing main (which would race the timer), and
// one lock (flock) is shared by deploy.sh and the timer so they never overlap.
// Without DEPLOY_SHA a manual run behaves exactly as before.
//
// The REAL deploy.sh runs here, end to end, against a temp checkout with stub
// sudo, apt-get, docker, git, curl, openssl, chgrp and sleep on PATH.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const DEPLOY = path.join(ROOT, 'deploy.sh');
const SHA = '1234567890abcdef1234567890abcdef12345678';
const OLD = 'ffffffffffffffffffffffffffffffffffffffff';
const linux = fs.existsSync('/etc/os-release');

let tmp;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'autodeploy-deploysh-')); });
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const write = (p, s, mode) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s, mode ? { mode } : undefined); };
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };

let n = 0;
function sandbox() {
    const d = path.join(tmp, `case${++n}`);
    const bin = path.join(d, 'bin');
    const log = path.join(d, 'calls.log');
    const dir = path.join(d, 'checkout');
    const lock = path.join(d, 'deploy.lock');
    const s = (name, body) => write(path.join(bin, name), `#!/bin/bash\n${body}\n`, 0o755);
    s('sudo', '[ "$1" = "-n" ] && shift\nexec env "$@"');
    s('apt-get', `echo "apt-get $*" >> "${log}"`);
    s('docker', `echo "docker $*" >> "${log}"; exit 0`);
    s('openssl', 'echo "issuer=CN = Cloudflare Origin Certificate"');
    s('chgrp', 'exit 0');
    s('sleep', 'exit 0');
    s('curl', 'exit 7');
    // git: HEAD lives in a file; `pull` and `checkout` are logged, and record
    // whether the deploy lock was held at that moment.
    s('git', `
echo "git $*" >> "${log}"
case "$1" in
  pull) if flock -n "${lock}" true 2>/dev/null; then echo "lock-during-git: free" >> "${log}"; else echo "lock-during-git: held" >> "${log}"; fi ;;
  checkout) for x in "$@"; do case "$x" in checkout|-*) ;; *) [ -f "${d}/checkout_lies" ] || echo "$x" > "${d}/head" ;; esac; done
            if flock -n "${lock}" true 2>/dev/null; then echo "lock-during-git: free" >> "${log}"; else echo "lock-during-git: held" >> "${log}"; fi ;;
  rev-parse) case "$*" in *--short=12*) cut -c1-12 "${d}/head" ;; *) cat "${d}/head" ;; esac ;;
  cat-file) exit 0 ;;
  status) exit 0 ;;
  fetch) exit 0 ;;
esac
exit 0`);
    write(path.join(d, 'head'), OLD + '\n');
    write(path.join(dir, '.git/HEAD'), 'ref: refs/heads/main\n');
    write(path.join(dir, '.env'), `DOMAIN=example.test\nCERTBOT_PATH=${dir}/certbot\nDATA_PATH=${dir}/data\n`);
    write(path.join(dir, 'certbot/conf/live/example.test/fullchain.pem'), 'CERT\n');
    return { d, bin, log, dir, lock };
}
function run(s, env = {}, args = []) {
    const r = spawnSync('/bin/bash', [DEPLOY, ...args], {
        encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'],
        env: { PATH: `${s.bin}:/usr/bin:/bin`, DEPLOY_DIR: s.dir, DETECT_EUID: '0', DEPLOY_LOCK_FILE: s.lock, HOME: s.d, ...env },
    });
    return { code: r.status, out: (r.stdout || '') + (r.stderr || ''), calls: read(s.log).split('\n').filter(Boolean) };
}

describe('deploy.sh and DEPLOY_SHA', { skip: linux ? false : 'needs /etc/os-release (Linux)' }, () => {
    test('without DEPLOY_SHA: unchanged, `git pull --no-edit origin main`, no checkout', () => {
        const s = sandbox();
        const r = run(s);
        assert.equal(r.code, 0, r.out);
        assert.ok(r.calls.includes('git pull --no-edit origin main'), r.calls.join('\n'));
        assert.ok(!r.calls.some(c => c.startsWith('git checkout')), 'no checkout in a manual deploy');
        assert.match(r.out, /Deployment Complete/);
        assert.ok(r.calls.some(c => /^docker compose -p pdexplorer build/.test(c)));
    });

    test('with DEPLOY_SHA: checks out exactly that commit, detached, and never pulls', () => {
        const s = sandbox();
        const r = run(s, { DEPLOY_SHA: SHA });
        assert.equal(r.code, 0, r.out);
        assert.ok(!r.calls.some(c => c.startsWith('git pull')), 'must not pull main: that races the timer');
        assert.ok(r.calls.some(c => c.startsWith('git checkout') && c.includes('--detach') && c.includes(SHA)), r.calls.join('\n'));
        assert.equal(read(path.join(s.d, 'head')).trim(), SHA);
        assert.match(r.out, new RegExp(`Building ${SHA.slice(0, 12)}`), 'the build is stamped with that SHA');
    });

    test('DEPLOY_SHA must be a full 40-hex SHA: anything else stops before any work', () => {
        for (const bad of ['main', '1234567', 'origin/main', `${SHA};rm -rf /`]) {
            const s = sandbox();
            const r = run(s, { DEPLOY_SHA: bad });
            assert.notEqual(r.code, 0, bad);
            assert.ok(!r.calls.some(c => /^docker compose .* build/.test(c)), `${bad}: built anyway`);
            assert.ok(!r.calls.some(c => c.startsWith('git checkout') || c.startsWith('git pull')), bad);
        }
    });

    test('HEAD is not the requested SHA after checkout: stops before building', () => {
        const s = sandbox();
        write(path.join(s.d, 'checkout_lies'), '');
        const r = run(s, { DEPLOY_SHA: SHA });
        assert.notEqual(r.code, 0, r.out);
        assert.ok(!r.calls.some(c => /^docker compose .* build/.test(c)), r.calls.join('\n'));
    });

    test('a manual run holds the shared deploy lock while it works', () => {
        const s = sandbox();
        const r = run(s);
        assert.equal(r.code, 0, r.out);
        assert.ok(r.calls.includes('lock-during-git: held'), r.calls.join('\n'));
    });

    test('lock held by someone else (the timer): waits, and with no wait left stops before any work', () => {
        const s = sandbox();
        const r = spawnSync('flock', [s.lock, '/bin/bash', DEPLOY], {
            encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'],
            env: { PATH: `${s.bin}:/usr/bin:/bin`, DEPLOY_DIR: s.dir, DETECT_EUID: '0', DEPLOY_LOCK_FILE: s.lock, DEPLOY_LOCK_WAIT: '0', HOME: s.d },
        });
        const calls = read(s.log);
        assert.notEqual(r.status, 0, r.stdout + r.stderr);
        assert.match(r.stdout + r.stderr, /lock/i);
        assert.ok(!/git pull|docker compose/.test(calls), calls);
    });

    test('PDX_DEPLOY_LOCK_HELD=1 (the timer already holds it): does not try to take it again', () => {
        const s = sandbox();
        const r = spawnSync('flock', [s.lock, '/bin/bash', DEPLOY], {
            encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'],
            env: { PATH: `${s.bin}:/usr/bin:/bin`, DEPLOY_DIR: s.dir, DETECT_EUID: '0', DEPLOY_LOCK_FILE: s.lock, DEPLOY_LOCK_WAIT: '0', PDX_DEPLOY_LOCK_HELD: '1', DEPLOY_SHA: SHA, HOME: s.d },
        });
        assert.equal(r.status, 0, r.stdout + r.stderr);
    });

    test('the timer and deploy.sh use the same default lock file', () => {
        const lockPath = '/run/lock/pdexplorer-deploy.lock';
        assert.ok(fs.readFileSync(DEPLOY, 'utf8').includes(lockPath));
        assert.ok(fs.readFileSync(path.join(ROOT, 'tools/autodeploy.sh'), 'utf8').includes(lockPath));
    });
});
