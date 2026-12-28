import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createValidatorAlertReporter, runValidatorAlertsTick, MAX_ALERT_AGE_MS } from '../lib/validator-alerts-run.js';

// Only injected transports. Never read deployment settings or contact Slack.
const host = 'https://hooks.slack.com';
const path = '/services/test-team/test-hook/synthetic';
const hook = host + path;

test('the server binds the existing webhook setting only to the validator alert tick', () => {
    const source = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
    const section = source.slice(source.indexOf('const validatorAlertsOn'), source.indexOf('finally { validatorAlertsRunning'));
    assert.match(section, /createValidatorAlertReporter\(process\.env\.FEEDBACK_SLACK_WEBHOOK\)/);
    assert.match(section, /runValidatorAlertsTick\(\{[^}]*onGiveUp: reportValidatorAlerts/);
});

test('only an exact Slack incoming webhook is enabled', () => {
    for (const url of [undefined, null, '', {}, 'https://hooks.slack.com', 'http://hooks.slack.com' + path,
        'https://user@hooks.slack.com' + path, host + '@example.com' + path, host + '.example.com' + path,
        host + ':443' + path, host + '/wrong' + path, host + '/services/x/y', host + '/services/x/y/..',
        hook + '?extra', hook + '#fragment', hook + '/', hook + '%2F', hook + '\n', ' ' + hook]) {
        assert.equal(createValidatorAlertReporter(url, () => assert.fail()), undefined);
    }
});

test('one bounded Slack POST contains fixed copy and counts only, with no redirects', async t => {
    const requests = [];
    let cancelled = 0;
    const timeout = t.mock.method(AbortSignal, 'timeout', () => new AbortController().signal);
    const report = createValidatorAlertReporter(hook, async (url, options) => {
        requests.push({ url, ...options });
        return { ok: false, status: 429, body: { cancel: async () => { cancelled++; } } };
    });
    assert.equal(typeof report, 'function');
    await report({ failed: 1, expired: 2, unreserved: 3, stash: 'private', email: 'private@example.com' });
    assert.equal(requests.length, 1);
    const [post] = requests;
    assert.equal(post.url, hook);
    assert.equal(post.method, 'POST');
    assert.equal(post.redirect, 'error');
    assert.equal(post.credentials, 'omit');
    assert.deepEqual(post.headers, { 'Content-Type': 'application/json' });
    assert.deepEqual(JSON.parse(post.body), { text: 'Explorer validator emails stopped retrying. Failed sends: 1. Expired: 2. Not queued: 3.' });
    assert.deepEqual(timeout.mock.calls[0].arguments, [5000]);
    assert.equal(post.signal, timeout.mock.calls[0].result);
    assert.equal(cancelled, 1);
    await report({ failed: 'private', expired: 1, unreserved: 1 });
    await report({ failed: 0, expired: 0, unreserved: 0 });
    assert.equal(requests.length, 1);
});

test('a Slack timeout cannot change the mail result, disclose its URL or start another attempt', async t => {
    const errors = t.mock.method(console, 'error', () => {});
    const warns = t.mock.method(console, 'warn', () => {});
    const abort = new AbortController();
    t.mock.method(AbortSignal, 'timeout', () => abort.signal);
    let requests = 0;
    const onGiveUp = createValidatorAlertReporter(hook, async (url, { signal }) => {
        requests++;
        abort.abort(new Error(url));
        signal.throwIfAborted();
    });
    const settled = [];
    const db = {
        getActiveValidatorAlertFollows: () => [],
        getDueValidatorAlerts: () => [{ active: true, eventKind: 'validator.disabled', createdAt: 0, attempts: 0 }],
        settleValidatorAlert: row => settled.push(row.result)
    };
    const result = await runValidatorAlertsTick({ db, enabled: true, now: () => MAX_ALERT_AGE_MS + 1, onGiveUp });
    assert.equal(requests, 1);
    assert.deepEqual(result, { skipped: null, sent: 0, stashes: 0 });
    assert.deepEqual(settled, ['failed']);
    assert.equal(errors.mock.callCount(), 1);
    assert.doesNotMatch(errors.mock.calls[0].arguments.join(' '), /hooks\.slack|synthetic/);
    assert.equal(warns.mock.callCount(), 0);
});

test('unsubscribes and failed settlements never count as exhausted sends', async t => {
    t.mock.method(console, 'warn', () => {});
    const settled = [], reports = [];
    const old = { eventKind: 'validator.disabled', createdAt: 0, attempts: 0 };
    const db = {
        getActiveValidatorAlertFollows: () => [],
        getDueValidatorAlerts: () => [{ ...old, active: false }, { ...old, active: true }],
        settleValidatorAlert: row => {
            if (row.result === 'failed') throw new Error('database unavailable');
            settled.push(row.result);
        }
    };
    await runValidatorAlertsTick({ db, enabled: true, now: () => MAX_ALERT_AGE_MS + 1, onGiveUp: counts => reports.push(counts) });
    assert.deepEqual(settled, ['skipped-unsubscribed']);
    assert.deepEqual(reports, []);
});
