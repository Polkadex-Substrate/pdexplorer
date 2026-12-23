// tools/install-autodeploy.sh: one idempotent command on the server that writes
// the systemd service and timer, the state directory and the config template,
// then enables the timer. Plus the operator doc and the CI shell-syntax gate.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const INSTALL = path.join(ROOT, 'tools/install-autodeploy.sh');
const BIN = path.join(ROOT, 'test/fixtures/autodeploy-bin');

let tmp;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'autodeploy-install-')); });
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
let n = 0;
function sandbox() {
    const d = path.join(tmp, `case${++n}`);
    const W = path.join(d, 'world');
    fs.mkdirSync(W, { recursive: true });
    fs.writeFileSync(path.join(W, 'head'), 'a'.repeat(40) + '\n');
    // the backend runs commit A (as /api/version reports it), which the checkout knows
    fs.writeFileSync(path.join(W, 'running'), 'a'.repeat(40) + '\n');
    fs.writeFileSync(path.join(W, 'known'), 'a'.repeat(40) + '\n');
    return { d, W, units: path.join(d, 'systemd'), state: path.join(d, 'state'), conf: path.join(d, 'conf') };
}
function install(s, extra = {}) {
    const r = spawnSync('/bin/bash', [INSTALL], {
        encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'],
        env: {
            PATH: `${BIN}:/usr/bin:/bin`, AD_WORLD: s.W, INSTALL_EUID: '0',
            DEPLOY_DIR: ROOT, AUTODEPLOY_SYSTEMD_DIR: s.units, AUTODEPLOY_STATE_DIR: s.state, AUTODEPLOY_CONF_DIR: s.conf,
            ...extra,
        },
    });
    return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

describe('install-autodeploy.sh', () => {
    test('writes the service and a 2-minute timer, the state dir and a root-only config; enables the timer', () => {
        const s = sandbox();
        const r = install(s);
        assert.equal(r.code, 0, r.out);
        const svc = read(path.join(s.units, 'pdexplorer-autodeploy.service'));
        const tmr = read(path.join(s.units, 'pdexplorer-autodeploy.timer'));
        assert.match(svc, /^Type=oneshot$/m);
        assert.match(svc, new RegExp(`^ExecStart=/bin/bash ${ROOT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/tools/autodeploy\\.sh$`, 'm'));
        assert.match(svc, /^User=root$/m);
        assert.match(svc, /^TimeoutStartSec=120min$/m, 'room for a build plus both health waits and a rollback');
        assert.match(tmr, /^OnUnitActiveSec=2min$/m);
        assert.match(tmr, /^Unit=pdexplorer-autodeploy\.service$/m);
        assert.match(tmr, /WantedBy=timers\.target/);
        assert.equal(fs.statSync(s.state).mode & 0o777, 0o700);
        const env = path.join(s.conf, 'autodeploy.env');
        assert.ok(fs.existsSync(env));
        assert.equal(fs.statSync(env).mode & 0o777, 0o600);
        assert.ok(!/^[A-Z_]+=\S/m.test(read(env)), 'the template sets nothing; every line is a comment');
        const sc = read(path.join(s.W, 'systemctl.log'));
        assert.match(sc, /daemon-reload/);
        assert.match(sc, /enable --now pdexplorer-autodeploy\.timer/);
    });

    test('idempotent: a second run changes nothing and keeps an edited config', () => {
        const s = sandbox();
        assert.equal(install(s).code, 0);
        const env = path.join(s.conf, 'autodeploy.env');
        fs.writeFileSync(env, 'ALERT_EMAIL=ops@example.test\n', { mode: 0o600 });
        const svc1 = read(path.join(s.units, 'pdexplorer-autodeploy.service'));
        const r = install(s);
        assert.equal(r.code, 0, r.out);
        assert.equal(read(path.join(s.units, 'pdexplorer-autodeploy.service')), svc1);
        assert.equal(read(env), 'ALERT_EMAIL=ops@example.test\n');
    });

    test('refuses to run without root, before writing anything', () => {
        const s = sandbox();
        const r = install(s, { INSTALL_EUID: '1000' });
        assert.notEqual(r.code, 0);
        assert.match(r.out, /root|sudo/i);
        assert.ok(!fs.existsSync(s.units));
    });
});

describe('install-autodeploy.sh: the RUNNING build must already carry autodeploy', () => {
    const A = 'a'.repeat(40);
    for (const [label, setup] of [
        ['the backend is down', (s) => fs.rmSync(path.join(s.W, 'running'))],
        ['the backend reports "unknown"', (s) => fs.writeFileSync(path.join(s.W, 'running'), 'unknown\n')],
        ['the running commit has no tools/autodeploy.sh', (s) => fs.writeFileSync(path.join(s.W, `no_autodeploy_${A}`), '')],
        ['the running commit\'s deploy.sh predates DEPLOY_SHA', (s) => fs.writeFileSync(path.join(s.W, `old_deploysh_${A}`), '')],
    ]) {
        test(`refuses when ${label}, before writing anything, and says to run deploy.sh first`, () => {
            const s = sandbox();
            setup(s);
            const r = install(s);
            assert.notEqual(r.code, 0, r.out);
            assert.match(r.out, /ERROR/);
            assert.match(r.out, /deploy\.sh/);
            assert.ok(!fs.existsSync(path.join(s.units, 'pdexplorer-autodeploy.timer')), 'no timer installed');
            assert.ok(!read(path.join(s.W, 'systemctl.log')).includes('enable'), 'nothing enabled');
        });
    }

    test('the check reads the commit /api/version reports, through git (not the working tree)', () => {
        const s = sandbox();
        assert.equal(install(s).code, 0);
        const g = read(path.join(s.W, 'git.log'));
        assert.match(g, new RegExp(`cat-file -e ${A}:tools/autodeploy\\.sh`));
        assert.match(g, new RegExp(`show ${A}:deploy\\.sh`));
        assert.ok(read(path.join(s.W, 'curl.log')).includes('/api/version'));
    });
});

describe('autodeploy: docs and CI', () => {
    test('install order: pull, then deploy.sh by hand, then install-autodeploy.sh', () => {
        const doc = read(path.join(ROOT, 'docs/autodeploy.md'));
        const block = (doc.split(/^## Install.*$/m)[1] || '').split(/^## /m)[0];
        const pull = block.indexOf('pull --ff-only origin main');
        const dep = block.indexOf('sudo bash /opt/pdexplorer/deploy.sh');
        const ins = block.indexOf('sudo bash /opt/pdexplorer/tools/install-autodeploy.sh');
        assert.ok(pull >= 0 && dep > pull && ins > dep, `order in the Install section: ${block}`);
    });

    test('docs/autodeploy.md covers pause, resume, manual deploy, rollback, logs and branch protection', () => {
        const doc = read(path.join(ROOT, 'docs/autodeploy.md'));
        assert.match(doc, /autodeploy\.paused/);
        assert.match(doc, /journalctl -u pdexplorer-autodeploy/);
        assert.match(doc, /--deploy/);
        assert.match(doc, /roll(ing)? ?back/i);
        assert.match(doc, /branch protection/i);
        assert.match(doc, /install-autodeploy\.sh/);
        assert.ok(!/[\u2013\u2014]/.test(doc), 'no en or em dashes');
    });

    test('the CI shell-syntax step covers tools/*.sh (both new scripts)', () => {
        const ci = read(path.join(ROOT, '.github/workflows/ci.yml'));
        assert.match(ci, /for f in [^\n]*tools\/\*\.sh/);
        assert.ok(fs.existsSync(path.join(ROOT, 'tools/autodeploy.sh')));
        assert.ok(fs.existsSync(INSTALL));
    });

    test('ci.yml gives mutation-shard 45 minutes and changes no other job timeout', () => {
        // A cancelled run is never deployed, and some harnesses take about 30 minutes.
        // Split the jobs mapping by indentation: a job key sits at 2 spaces and
        // its own settings at exactly 4, so step level keys are not counted.
        const jobs = {};
        let inJobs = false;
        let job = null;
        for (const line of read(path.join(ROOT, '.github/workflows/ci.yml')).split('\n')) {
            if (/^\S/.test(line) && !line.startsWith('#')) inJobs = /^jobs:\s*(#.*)?$/.test(line);
            if (!inJobs) continue;
            const key = line.match(/^ {2}([\w-]+):\s*(#.*)?$/);
            if (key) { job = key[1]; jobs[job] = {}; continue; }
            const setting = job && line.match(/^ {4}([\w-]+):\s*([^#]*?)\s*(#.*)?$/);
            if (setting) jobs[job][setting[1]] = setting[2];
        }
        const timeouts = Object.fromEntries(Object.entries(jobs).map(([n, j]) => [n, j['timeout-minutes'] ?? null]));
        assert.deepEqual(timeouts, {
            test: null, plan: null, 'mutation-shard': '45', mutation: null, 'parity-browser': '15'
        });
    });
});
