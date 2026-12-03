// tools/autodeploy.sh: continuous deployment, pulled by the server.
//
// Every CI-green commit on main is deployed by a systemd timer on the VPS. The
// server pulls: `git ls-remote` for main's tip, the public GitHub REST API for
// the CI verdict on that exact SHA, then the existing deploy.sh with
// DEPLOY_SHA=<sha>, then a health check (/api/health 200 and the indexed block
// height advancing), with rollback to the previous SHA when it fails.
//
// These tests run the REAL script with stub commands on PATH (git, curl, docker,
// systemctl, sleep) and a fake deploy.sh in a temp checkout. Nothing here
// touches the network, GitHub or a real server.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { stripComments } from './helpers/source.js';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const SCRIPT = path.join(ROOT, 'tools/autodeploy.sh');

const A = 'a'.repeat(40);   // deployed
const B = 'b'.repeat(40);   // child of A: the normal next commit
const C = 'c'.repeat(40);   // child of B
const X = 'e'.repeat(40);   // a commit NOT descending from A (force-push)
const short = (s) => s.slice(0, 12);

let tmp;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'autodeploy-')); });
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const write = (p, s, mode) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s, mode ? { mode } : undefined); };
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
const lines = (p) => read(p).split('\n').filter(Boolean);

// ---- stubs -------------------------------------------------------------------
// git, curl, docker, systemctl and sleep stubs live in test/fixtures/autodeploy-bin
// and read/write the per-case world directory named by AD_WORLD.
const BIN = path.join(ROOT, 'test/fixtures/autodeploy-bin');

let n = 0;
// A sandbox: a fake checkout whose deploy.sh records how it was called.
function sandbox({ deployed = A, tip = B, head, running, parents, known } = {}) {
    const d = path.join(tmp, `case${++n}`);
    const W = path.join(d, 'world');
    fs.mkdirSync(W, { recursive: true });
    const bin = BIN;
    const dir = path.join(d, 'checkout');
    write(path.join(dir, '.git/HEAD'), 'ref: refs/heads/main\n');
    write(path.join(dir, 'deploy.sh'), `#!/bin/bash
# fake deploy.sh: honours DEPLOY_SHA
W="${W}"
echo "\${DEPLOY_SHA:-none}|$#|$*|\${RUN_LETSENCRYPT:-}|\${INTERACTIVE:-}|\${PDX_DEPLOY_LOCK_HELD:-}" >> "$W/deploy.log"
[ -f "$W/deploy_fail_\${DEPLOY_SHA}" ] && { echo "build failed"; exit 1; }
echo "\${DEPLOY_SHA}" > "$W/running"
[ -f "$W/migrate_\${DEPLOY_SHA}" ] && echo "kv|migration:new-\${DEPLOY_SHA}" >> "$W/schema"
exit 0
`);
    write(path.join(W, 'tip'), tip + '\n');
    write(path.join(W, 'head'), (head || deployed || A) + '\n');
    if (running !== null) write(path.join(W, 'running'), (running || deployed || A) + '\n');
    write(path.join(W, 'parents'), (parents || [`${C} ${B}`, `${B} ${A}`, `${A} ${'0'.repeat(40)}`, `${X} ${'f'.repeat(40)}`]).join('\n') + '\n');
    write(path.join(W, 'known'), (known || [A, B, C, X]).join('\n') + '\n');
    write(path.join(W, 'schema'), 'table|kv|CREATE TABLE kv\ntable|blocks|CREATE TABLE blocks\nkv|migration:hash-keyed-ids\n');
    const state = path.join(d, 'state');
    const conf = path.join(d, 'conf');
    fs.mkdirSync(conf, { recursive: true });
    if (deployed) write(path.join(state, 'deployed'), deployed + '\n');
    return { d, W, bin, dir, state, conf, lock: path.join(d, 'deploy.lock') };
}

function envFor(s, extra = {}) {
    return {
        PATH: `${s.bin}:/usr/bin:/bin`,
        AD_WORLD: s.W,
        DEPLOY_DIR: s.dir,
        AUTODEPLOY_STATE_DIR: s.state,
        AUTODEPLOY_CONF_DIR: s.conf,
        DEPLOY_LOCK_FILE: s.lock,
        REPO_URL: 'https://github.test/Polkadex-Substrate/pdexplorer.git',
        REPO_SLUG: 'Polkadex-Substrate/pdexplorer',
        GITHUB_API: 'https://api.github.test',
        BACKEND_URL: 'http://127.0.0.1:3001',
        HEALTH_TIMEOUT: '30', ADVANCE_TIMEOUT: '30', POLL_INTERVAL: '10',
        ...extra,
    };
}
function tick(s, args = [], extra = {}) {
    const r = spawnSync('/bin/bash', [SCRIPT, ...args], {
        encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'], env: envFor(s, extra),
    });
    return { code: r.status, out: (r.stdout || '') + (r.stderr || ''), err: r.error };
}

// A workflow run object, as GET /repos/{o}/{r}/actions/workflows/ci.yml/runs returns it.
function ciRun(sha, { status = 'completed', conclusion = 'success', event = 'push', branch = 'main', name = 'CI', id = 1 } = {}) {
    return { id, name, path: '.github/workflows/ci.yml', head_sha: sha, head_branch: branch, event, status,
        conclusion: status === 'completed' ? conclusion : null, created_at: `2026-12-03T10:0${id % 10}:00Z` };
}
function setRuns(s, sha, runs) {
    write(path.join(s.W, `runs_${sha}.json`), JSON.stringify({ total_count: runs.length, workflow_runs: runs }));
}
const deploys = (s) => lines(path.join(s.W, 'deploy.log'));
const apiCalls = (s) => lines(path.join(s.W, 'curl.log')).filter(u => u.includes('api.github.test'));
const deployedNow = (s) => read(path.join(s.state, 'deployed')).trim();
const rejected = (s) => read(path.join(s.state, 'rejected'));
const paused = (s) => fs.existsSync(path.join(s.conf, 'autodeploy.paused'));
const alerted = (s) => fs.existsSync(path.join(s.state, 'ALERT'));

describe('autodeploy: deciding whether there is anything to do', () => {
    test('main unchanged since the last deploy: no API call, no deploy', () => {
        const s = sandbox({ deployed: A, tip: A });
        const r = tick(s);
        assert.equal(r.code, 0, r.out);
        assert.equal(apiCalls(s).length, 0, 'no GitHub API call when the SHA is unchanged');
        assert.equal(deploys(s).length, 0);
        assert.ok(lines(path.join(s.W, 'git.log')).some(l => l.startsWith('ls-remote')), 'main is read with git ls-remote');
    });

    test('main unchanged since the last REJECTED SHA: no API call, no deploy', () => {
        const s = sandbox({ deployed: A, tip: B });
        write(path.join(s.state, 'rejected'), `${B}\t2026-12-03T00:00:00Z\tCI concluded failure\n`);
        write(path.join(s.state, 'last-rejected'), B + '\n');
        const r = tick(s);
        assert.equal(r.code, 0, r.out);
        assert.equal(apiCalls(s).length, 0);
        assert.equal(deploys(s).length, 0);
    });

    test('paused: does nothing but log (no git, no API, no deploy)', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [ciRun(B)]);
        write(path.join(s.conf, 'autodeploy.paused'), 'maintenance\n');
        const r = tick(s);
        assert.equal(r.code, 0, r.out);
        assert.match(r.out, /paused/i);
        assert.equal(lines(path.join(s.W, 'git.log')).length, 0, 'no git while paused');
        assert.equal(apiCalls(s).length, 0);
        assert.equal(deploys(s).length, 0);
    });

    test('lock held (a manual deploy.sh, or another tick): does nothing', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [ciRun(B)]);
        const r = spawnSync('flock', [s.lock, '/bin/bash', SCRIPT], {
            encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'], env: envFor(s),
        });
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.match(r.stdout + r.stderr, /lock/i);
        assert.equal(lines(path.join(s.W, 'git.log')).length, 0, 'no git while another deploy holds the lock');
        assert.equal(deploys(s).length, 0);
    });

    test('git ls-remote fails (network): waits, no deploy, nothing rejected', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [ciRun(B)]);
        write(path.join(s.W, 'lsremote_fail'), '');
        const r = tick(s);
        assert.equal(r.code, 0, r.out);
        assert.equal(deploys(s).length, 0);
        assert.equal(rejected(s), '');
    });
});

describe('autodeploy: the CI verdict for the exact SHA', () => {
    test('pending CI: waits, deploys nothing, rejects nothing, asks again next tick', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [ciRun(B, { status: 'in_progress' })]);
        let r = tick(s);
        assert.equal(r.code, 0, r.out);
        assert.equal(deploys(s).length, 0);
        assert.equal(rejected(s), '');
        assert.equal(apiCalls(s).length, 1);
        r = tick(s);
        assert.equal(apiCalls(s).length, 2, 'pending is asked again on the next tick');
        assert.equal(deploys(s).length, 0);
    });

    test('no CI run yet for the SHA: waits', () => {
        const s = sandbox({ deployed: A, tip: B });
        const r = tick(s);
        assert.equal(r.code, 0, r.out);
        assert.equal(deploys(s).length, 0);
        assert.equal(rejected(s), '');
    });

    test('the API URL asks for the CI workflow, that SHA, push events on main', () => {
        const s = sandbox({ deployed: A, tip: B });
        tick(s);
        const u = apiCalls(s)[0] || '';
        assert.match(u, /^https:\/\/api\.github\.test\/repos\/Polkadex-Substrate\/pdexplorer\/actions\/workflows\/ci\.yml\/runs\?/);
        assert.match(u, new RegExp(`head_sha=${B}`));
        assert.match(u, /event=push/);
        assert.match(u, /branch=main/);
    });

    test('failed CI: rejected for good, never deployed, never asked about again', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [ciRun(B, { conclusion: 'failure' })]);
        let r = tick(s);
        assert.equal(r.code, 0, r.out);
        assert.equal(deploys(s).length, 0);
        assert.match(rejected(s), new RegExp(B));
        assert.equal(read(path.join(s.state, 'last-rejected')).trim(), B);
        // Even if the API later said success (a re-run), the SHA stays rejected.
        setRuns(s, B, [ciRun(B, { id: 2 })]);
        const calls = apiCalls(s).length;
        r = tick(s);
        assert.equal(r.code, 0, r.out);
        assert.equal(deploys(s).length, 0);
        assert.equal(apiCalls(s).length, calls, 'a rejected SHA costs no further API calls');
    });

    test('cancelled CI: rejected too', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [ciRun(B, { conclusion: 'cancelled' })]);
        tick(s);
        assert.equal(deploys(s).length, 0);
        assert.match(rejected(s), new RegExp(B));
    });

    test('a green run that is NOT the push-to-main CI run for that SHA does not count', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [
            ciRun(B, { event: 'pull_request', branch: 'feat/x', id: 5 }),
            ciRun(B, { name: 'Other', id: 6 }),
            ciRun(C, { id: 7 }),
            ciRun(B, { status: 'queued', id: 3 }),
        ]);
        const r = tick(s);
        assert.equal(r.code, 0, r.out);
        assert.equal(deploys(s).length, 0, 'only the push-to-main CI run for B decides');
        assert.equal(rejected(s), '');
    });

    test('the newest push run decides (a re-run that went green)', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [ciRun(B, { conclusion: 'success', id: 9 }), ciRun(B, { conclusion: 'failure', id: 4 })]);
        tick(s);
        assert.equal(deploys(s).length, 1);
    });

    test('GitHub API unreachable: waits without deploying or rejecting', () => {
        const s = sandbox({ deployed: A, tip: B });
        write(path.join(s.W, 'api_fail'), '');
        const r = tick(s);
        assert.equal(r.code, 0, r.out);
        assert.equal(deploys(s).length, 0);
        assert.equal(rejected(s), '');
    });

    test('API rate limit: waits, and makes no further call until the reset time', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [ciRun(B)]);
        write(path.join(s.W, 'api_ratelimit'), '');
        let r = tick(s);
        assert.equal(r.code, 0, r.out);
        assert.match(r.out, /rate.?limit/i);
        assert.equal(deploys(s).length, 0);
        assert.equal(rejected(s), '');
        fs.rmSync(path.join(s.W, 'api_ratelimit'));
        r = tick(s);
        assert.equal(apiCalls(s).length, 1, 'no API call before the reset time');
        assert.equal(deploys(s).length, 0);
    });

    test('an optional token from the root-only env file is sent, never on the command line', () => {
        const s = sandbox({ deployed: A, tip: B });
        write(path.join(s.conf, 'autodeploy.env'), 'GITHUB_TOKEN=ghp_testtoken123\n', 0o600);
        const r = tick(s);
        assert.equal(r.code, 0, r.out);
        assert.ok(!read(path.join(s.W, 'curl.log')).includes('ghp_testtoken123'));
        assert.ok(!r.out.includes('ghp_testtoken123'), 'token never logged');
    });
});

describe('autodeploy: deploying', () => {
    test('CI success: deploys exactly that SHA through deploy.sh with DEPLOY_SHA, no arguments', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [ciRun(B)]);
        const r = tick(s);
        assert.equal(r.code, 0, r.out);
        const d = deploys(s);
        assert.equal(d.length, 1, r.out);
        const [sha, argc, args, runLe, interactive, held] = d[0].split('|');
        assert.equal(sha, B);
        assert.equal(argc, '0', 'deploy.sh gets no arguments');
        assert.equal(args, '');
        assert.equal(held, '1', 'deploy.sh is told the lock is already held');
        assert.ok(lines(path.join(s.W, 'git.log')).some(l => /^checkout .*--detach/.test(l) && l.includes(B)), 'checks out the exact SHA, detached');
        assert.equal(deployedNow(s), B);
        assert.match(read(path.join(s.state, 'history')), new RegExp(`deployed\\s+${B}`));
        assert.ok(!alerted(s));
    });

    test('health is checked: /api/health and the indexed block height on localhost', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [ciRun(B)]);
        tick(s);
        const urls = lines(path.join(s.W, 'curl.log'));
        assert.ok(urls.includes('http://127.0.0.1:3001/api/health'), urls.join('\n'));
        assert.ok(urls.includes('http://127.0.0.1:3001/api/blocks'), urls.join('\n'));
    });

    test('main moved between ls-remote and fetch: deploys nothing this tick', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [ciRun(B)]);
        write(path.join(s.W, 'tip_after_fetch'), C + '\n');
        const r = tick(s);
        assert.equal(r.code, 0, r.out);
        assert.equal(deploys(s).length, 0);
        assert.equal(rejected(s), '');
    });

    test('never passes --force-replace-cert, and strips RUN_LETSENCRYPT / INTERACTIVE', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [ciRun(B)]);
        tick(s, [], { RUN_LETSENCRYPT: '1', INTERACTIVE: '1' });
        for (const l of deploys(s)) {
            const [, argc, args, runLe, interactive] = l.split('|');
            assert.equal(argc, '0'); assert.ok(!/force-replace-cert/.test(args));
            assert.equal(runLe, ''); assert.equal(interactive, '');
        }
        const code = stripComments(fs.readFileSync(SCRIPT, 'utf8'), { line: '#', block: false });
        assert.ok(!/force-replace-cert/.test(code), 'autodeploy.sh must never mention --force-replace-cert outside comments');
    });

    test('non-descendant of the deployed SHA (force-push): refused and rejected', () => {
        const s = sandbox({ deployed: A, tip: X });
        setRuns(s, X, [ciRun(X)]);
        const r = tick(s);
        assert.equal(deploys(s).length, 0, r.out);
        assert.match(rejected(s), new RegExp(X));
        assert.match(r.out, /descendant/i);
    });

    test('...but the operator can deploy it by hand with --deploy', () => {
        const s = sandbox({ deployed: A, tip: X });
        setRuns(s, X, [ciRun(X)]);
        const r = tick(s, ['--deploy', X]);
        assert.equal(r.code, 0, r.out);
        assert.equal(deploys(s).length, 1);
        assert.equal(deploys(s)[0].split('|')[0], X);
        assert.equal(deployedNow(s), X);
    });

    test('--deploy by hand still refuses a SHA whose CI did not succeed', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [ciRun(B, { conclusion: 'failure' })]);
        const r = tick(s, ['--deploy', B]);
        assert.notEqual(r.code, 0);
        assert.equal(deploys(s).length, 0);
    });

    test('a manual deploy.sh that already put main\'s tip in place is adopted, not redeployed', () => {
        const s = sandbox({ deployed: A, tip: B, head: B, running: B });
        setRuns(s, B, [ciRun(B)]);
        const r = tick(s);
        assert.equal(r.code, 0, r.out);
        assert.equal(deploys(s).length, 0);
        assert.equal(deployedNow(s), B);
    });

    test('first run with no state: the running backend\'s build is the baseline', () => {
        const s = sandbox({ deployed: null, tip: B, head: B, running: A });
        setRuns(s, B, [ciRun(B)]);
        const r = tick(s);
        assert.equal(r.code, 0, r.out);
        assert.equal(deploys(s).length, 1, 'B descends from the running A, so it deploys');
        assert.equal(deployedNow(s), B);
    });
});

describe('autodeploy: failure, rollback and alerts', () => {
    test('health failure: rolls back to the previous SHA by the same path, rejects the bad SHA, alerts', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [ciRun(B)]);
        write(path.join(s.W, `health_${B}`), '503');
        write(path.join(s.conf, 'autodeploy.env'), 'ALERT_EMAIL=ops@example.test\n', 0o600);
        const r = tick(s);
        assert.notEqual(r.code, 0, 'a failed deploy exits non-zero so the unit shows failed');
        assert.deepEqual(deploys(s).map(l => l.split('|')[0]), [B, A], r.out);
        assert.equal(deployedNow(s), A);
        assert.match(rejected(s), new RegExp(B));
        assert.ok(alerted(s), 'status file written');
        assert.match(read(path.join(s.state, 'ALERT')), /rolled back/i);
        assert.match(r.out, /ALERT/);
        assert.match(read(path.join(s.W, 'email.log')), /to=ops@example\.test/, 'alert reuses the explorer email transport');
        assert.ok(!paused(s), 'a successful rollback does not pause');
        // The next tick does not retry B.
        const again = tick(s);
        assert.equal(again.code, 0, again.out);
        assert.equal(deploys(s).length, 2);
    });

    test('indexer not advancing after deploy: rolls back', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [ciRun(B)]);
        write(path.join(s.W, `stuck_${B}`), '');
        tick(s);
        assert.deepEqual(deploys(s).map(l => l.split('|')[0]), [B, A]);
        assert.equal(deployedNow(s), A);
        assert.match(rejected(s), new RegExp(B));
    });

    test('deploy.sh itself fails: rolls back', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [ciRun(B)]);
        write(path.join(s.W, `deploy_fail_${B}`), '');
        tick(s);
        assert.deepEqual(deploys(s).map(l => l.split('|')[0]), [B, A]);
        assert.equal(deployedNow(s), A);
    });

    test('rollback also fails: alerts, pauses, and stops (no loop)', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [ciRun(B)]);
        write(path.join(s.W, `health_${B}`), '503');
        write(path.join(s.W, `health_${A}`), '503');
        const r = tick(s);
        assert.notEqual(r.code, 0);
        assert.deepEqual(deploys(s).map(l => l.split('|')[0]), [B, A], 'exactly one rollback attempt');
        assert.ok(alerted(s));
        assert.match(read(path.join(s.state, 'ALERT')), /rollback/i);
        assert.ok(paused(s), 'pauses itself so the next tick does nothing');
        const again = tick(s);
        assert.equal(again.code, 0);
        assert.equal(deploys(s).length, 2, 'no further deploy attempts');
    });

    test('a schema migration ran in the failed deploy: no automatic rollback, alert and pause', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [ciRun(B)]);
        write(path.join(s.W, `health_${B}`), '503');
        write(path.join(s.W, `migrate_${B}`), '');
        const r = tick(s);
        assert.notEqual(r.code, 0);
        assert.deepEqual(deploys(s).map(l => l.split('|')[0]), [B], 'must not roll back over a migration');
        assert.ok(alerted(s));
        assert.match(read(path.join(s.state, 'ALERT')), /migration|schema/i);
        assert.ok(paused(s));
        assert.match(rejected(s), new RegExp(B));
    });

    test('schema state cannot be read after the failure: no automatic rollback either', () => {
        const s = sandbox({ deployed: A, tip: B });
        setRuns(s, B, [ciRun(B)]);
        write(path.join(s.W, `health_${B}`), '503');
        // readable before, unreadable after (set by the fake deploy via a marker)
        const orig = read(path.join(s.dir, 'deploy.sh'));
        write(path.join(s.dir, 'deploy.sh'), orig.replace('exit 0\n', `touch "${s.W}/schema_unavailable"\nexit 0\n`));
        const r = tick(s);
        assert.notEqual(r.code, 0);
        assert.deepEqual(deploys(s).map(l => l.split('|')[0]), [B]);
        assert.ok(paused(s));
    });

    test('--status prints the deployed SHA, pause and alert state', () => {
        const s = sandbox({ deployed: A, tip: A });
        const r = tick(s, ['--status']);
        assert.equal(r.code, 0, r.out);
        assert.match(r.out, new RegExp(A));
        assert.match(r.out, /paused:\s*no/i);
    });
});
