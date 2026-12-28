// The /validate page in the REAL index.html and script.js (happy-dom, one page
// load per child process: test/helpers/full-page.js). Sprint 1 of the validator
// onboarding design (cto-team/plans/2026-11-17-validator-onboarding-design.md,
// section 7). Amended 27 Nov 2026 (CEO decision): FEATURE_FLAGS.validate is on
// for everyone, so with no URL parameter and nothing stored there is a nav
// entry and the routes render; /validate shows the connected wallet's status
// and /validate/<address> any stash. ?validate=1 and ?validate=0 no longer do
// anything, and a stored pdex_validate_enabled from earlier testing is removed.
//
// Synthetic accounts: 32 bytes of one repeated value. They belong to no one.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { encodeAddress } from '@polkadot/util-crypto';
import { WALLET_KEYS } from '../lib/wallet-session.js';

const RUNNER = fileURLToPath(new URL('./helpers/full-page.js', import.meta.url));
const addr = (n, prefix = 88) => encodeAddress(new Uint8Array(32).fill(n), prefix);
const A = addr(81), B = addr(82);
const remembered = (a, src) => ({ [WALLET_KEYS.address]: a, [WALLET_KEYS.source]: src, [WALLET_KEYS.lastSource]: src, [WALLET_KEYS.lastUsed]: a });
const PARAMS = { specVersion: 393, layout: { ok: true, bytes: 193, hexLength: 388 }, minValidatorBond: '123000000000000', minCommission: 0, maxValidatorsCount: null };
const STATUS = (a) => ({ address: a, state: 'waiting', headline: 'Waiting. Not elected for era 500.', pill: { word: 'Waiting', tone: 'neutral' }, rows: [], era: {}, session: {}, limits: {} });
const NAV = '#nav-validate';
const API = { '/api/validator/params': PARAMS, [`/api/validator/${A}/status`]: STATUS(A), [`/api/validator/${B}/status`]: STATUS(B) };

function page(scenario) {
    return new Promise((resolve, reject) => {
        execFile(process.execPath, [RUNNER, JSON.stringify({ api: API, probe: [NAV, '#validate-root .validate-headline', '#validate-root .validate-path'], ...scenario })], { timeout: 60000, maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
            const line = String(stdout).split('\n').find(l => l.startsWith('RESULT '));
            if (!line) return reject(new Error('the page did not report: ' + (err ? err.message : '') + '\n' + String(stderr).slice(-2000)));
            resolve(JSON.parse(line.slice(7)));
        });
    });
}

describe('on for everyone (no parameter, nothing stored)', () => {
    // Amended 27 Nov 2026: these three asserted the not-found page and a hidden nav entry (flag off by default).
    test('/validate renders the page, the nav entry is shown, the wallet page links are shown', async () => {
        const r = await page({ path: 'validate', probe: [NAV, '#validate-root .validate-path', '.validators-page .ui-page-head-actions'] });
        assert.equal(r.page, 'validate');
        assert.deepEqual([r.probe[NAV].count, r.probe[NAV].shown], [1, 1]);
        assert.equal(r.probe['#validate-root .validate-path'].count, 1);
        assert.equal(r.probe['.validators-page .ui-page-head-actions'].shown, 1, 'the Validators page links to the validator tools');
    });
    test('/validate/<address> too', async () => {
        const r = await page({ path: 'validate/' + B });
        assert.equal(r.page, 'validate');
        assert.ok(r.fetched.includes(`/api/validator/${B}/status`));
    });
    test('the other Validate routes render with no parameter: /validate/node, /validate/keys, /validate/setup', async () => {
        for (const path of ['validate/node', 'validate/keys', 'validate/setup']) {
            const r = await page({ path });
            assert.equal(r.page, 'validate', path);
        }
    });
    test('the validator help articles are in the help centre with no parameter', async () => {
        const current = '#help-sidebar-nav a[aria-current="page"]';
        const status = current + '[href="/help/validator-status"]';
        const r = await page({ path: 'help/validator-status', probe: ['#help-article', '#help-sidebar-nav a[href="/help/validator-setup"]', current, status] });
        assert.equal(r.probe[current].count, 1);
        assert.equal(r.probe[status].count, 1);
        for (const path of ['help', 'help/unknown-topic']) {
            const other = await page({ path, probe: [current] });
            assert.equal(other.probe[current].count, 0, path);
        }
        assert.equal(r.page, 'help');
        assert.match(r.probe['#help-article'].text, /Validator status/);
        assert.equal(r.probe['#help-sidebar-nav a[href="/help/validator-setup"]'].count, 1);
    });
});

describe('the old per-browser switch is gone', () => {
    // Amended: ?validate=1 was the per-browser opt-in; it is now a harmless parameter (the area is on without it).
    test('?validate=1 changes nothing: the page and the nav entry are there, and nothing is stored', async () => {
        const r = await page({ path: 'validate?validate=1' });
        assert.equal(r.page, 'validate');
        assert.equal(r.probe[NAV].shown, 1);
        // Amended (spec 2026-11-21 section 3): the keys checker moved to /validate/keys, so the hub no longer
        // reads the key layout; it shows the path strip instead.
        assert.equal(r.probe['#validate-root .validate-path'].count, 1);
        assert.ok(!r.fetched.includes('/api/validator/params'));
    });
    test('a stored pdex_validate_enabled=1 from earlier testing is harmless: /validate/<address> shows that stash', async () => {
        const r = await page({ path: 'validate/' + B, seed: { pdex_validate_enabled: '1' } });
        assert.equal(r.page, 'validate');
        assert.ok(r.fetched.includes(`/api/validator/${B}/status`));
        assert.match(r.probe['#validate-root .validate-headline'].text, /Waiting\. Not elected for era 500\./);
    });
    test('a connected wallet: /validate defaults to it', async () => {
        const r = await page({ path: 'validate', seed: { pdex_validate_enabled: '1', ...remembered(A, 'talisman') }, wallets: { talisman: [addr(81, 42)] }, steps: [{ wait: 300 }] });
        assert.equal(r.page, 'validate');
        assert.ok(r.fetched.includes(`/api/validator/${A}/status`), r.fetched.filter(u => u.includes('validator')).join(', '));
    });
    // Amended: ?validate=0 was the per-browser opt-out, used only by earlier testing. Nothing in the product depends on
    // it, and a stored opt-out never existed (it removed the key), so no stored value can hide the area. It is ignored.
    test('?validate=0 no longer turns it off: with or without an old stored opt-in the page and nav entry stay', async () => {
        for (const seed of [{}, { pdex_validate_enabled: '1' }]) {
            const r = await page({ path: 'validate?validate=0', seed });
            assert.equal(r.page, 'validate');
            assert.equal(r.probe[NAV].shown, 1);
        }
    });
    test('an odd stored value (0, empty, garbage) does not hide the area either', async () => {
        for (const v of ['0', '', 'off', 'false']) {
            const r = await page({ path: 'validate', seed: { pdex_validate_enabled: v } });
            assert.equal(r.page, 'validate', 'stored ' + JSON.stringify(v));
            assert.equal(r.probe[NAV].shown, 1);
        }
    });
});
