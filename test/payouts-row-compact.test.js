// The validator page's one compact Payouts row (cto-team/design/payouts-row-compact-spec.md, follow-up to #198 and
// #206), through the real script.js glue: mountValidatorPayout is lifted from script.js by name into a vm whose page is
// what fetchValidatorDetails writes for the row (the #198 call, then the #206 slot), with the #198 field of the page
// (data.payouts) and a stub route. Nothing is signed; no network.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { bodyOf } from './helpers/source.js';
import { escapeHtml } from '../lib/html-escape.js';
import { payoutsView, payoutLineHtml, PAYOUTS_HELP_LINK } from '../lib/payout-health.js';
import * as VP from '../lib/validator-payout.js';

const SCRIPT = readFileSync(new URL('../script.js', import.meta.url), 'utf8');
const STYLES = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const flush = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r)); };
const pdex = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 });

const ALICE = 'espAliceValidatorStash1111111111111111111111111111';
const BOB = 'espBobSigner22222222222222222222222222222222222222';
// 34 unpaid eras, one page each, oldest 1240 (lost in 5 eras: expiring), the validator usually pays within 1 era.
const route = (over = {}) => {
    const entries = [];
    for (let era = 1240; era < 1274; era++) entries.push({ era, page: 0, stakers: 20, amount: 10 });
    return { validator: ALICE, bonded: true, fresh: true, reason: null, eras: 34, pages: 34, total: 340, totalPlanck: '3400000000000000', oldestEra: 1240, expiresInEras: 5, truncated: false, entries, ...over };
};
const health = (l, u = 0, o = null) => payoutsView({ l, p: 20, u, o }, { currentEra: 1275, fresh: true });

async function page({ answer = route(), payouts = health(1, 34, 1240), account = { address: BOB, source: 'polkadot-js', status: 'connected' } } = {}) {
    const win = new Window({ url: 'https://explorer.test/validator/' + ALICE });
    const doc = win.document;
    // What fetchValidatorDetails writes: the #198 call, then the slot (test/validator-payout-modal.test.js pins the order).
    doc.body.innerHTML = `<div class="list-header"><h2>Validator history - Alice</h2></div>${payoutLineHtml(payouts, escapeHtml)}`
        + `<div id="validator-payout-action" class="validator-payout-action" data-validator="${ALICE}" aria-live="polite"></div><div><strong>Validator:</strong> Alice</div>`;
    const opened = [];
    const ctx = vm.createContext({ document: doc, window: win, console, Promise, encodeURIComponent, String, Number, Array, Object, Set, Map, Math,
        fetchApiJson: async () => answer,
        walletSession: { getActiveAccount: () => account, onActiveAccountChange: () => () => {} }, pageScope: { add: () => {} },
        isSameAddress: (a, b) => String(a) === String(b), stakingEscapeHtml: escapeHtml, stakingFormatPDEX: pdex, stakingShortAddress: (a) => String(a).slice(0, 8),
        openValidatorPayoutModal: (v) => opened.push(v), startValidatorPayoutLive: () => {}, payoutReview: { look: () => null, row: () => null }, ...VP });
    const at = SCRIPT.indexOf('function mountValidatorPayout(');
    assert.ok(at >= 0, 'script.js has no mountValidatorPayout()');
    vm.runInContext(['let validatorPayoutSlot = null;', bodyOf(SCRIPT, 'mountValidatorPayout'), 'globalThis.__m = mountValidatorPayout;'].join('\n'), ctx);
    ctx.__m({ address: ALICE, identity: 'Alice', payouts });
    await flush();
    return { doc, opened, html: doc.body.innerHTML, rowEl: doc.querySelector('.payouts-row'), sub: doc.querySelector('.payouts-row-sub') };
}

describe('the validator page row (acceptance 1 to 6)', () => {
    test('1: "34 eras unpaid" is on the page exactly once', async () => {
        const p = await page({ answer: route({ expiresInEras: 50 }) });
        assert.equal((p.html.match(/34 eras? unpaid/g) || []).length, 1, p.html);
        assert.equal(norm(p.rowEl && p.rowEl.textContent), 'Payouts 34 eras unpaid 340.0000 PDEX waiting Pay out');
        assert.equal(norm(p.sub && p.sub.textContent), 'Oldest era 1240, lost in 50 eras · Anyone can pay; you pay only the fee');
    });
    test('1: expiring, the count is on line 2, still once', async () => {
        const p = await page();
        assert.equal((p.html.match(/34 eras? unpaid/g) || []).length, 1, p.html);
        assert.equal(norm(p.sub && p.sub.textContent), '34 eras unpaid · Anyone can pay; you pay only the fee');
    });
    test('2: no pages and no "and its nominators" in the row outside the amount title', async () => {
        const p = await page();
        const t = norm(p.doc.getElementById('validator-payout-action').textContent);
        assert.ok(!/\bpages?\b/.test(t), t);
        assert.ok(!t.includes('and its nominators'), t);
        const titled = Array.from(p.doc.querySelectorAll('#validator-payout-action [title]')).map(e => e.getAttribute('title'));
        assert.deepEqual(titled.filter(x => x.includes('and its nominators')), ['Goes to Alice and its nominators, not to you.']);
    });
    test('3: Pay out is in line 1, after the amount, the only button, and opens the modal', async () => {
        const p = await page();
        const btn = p.doc.getElementById('validator-payout-btn');
        assert.ok(btn && p.rowEl && p.rowEl.contains(btn), 'Pay out is not in line 1');
        const amount = Array.from(p.rowEl.querySelectorAll('strong')).find(s => /PDEX/.test(s.textContent));
        assert.ok(amount && (amount.compareDocumentPosition(btn) & 4), 'Pay out is not after the amount');
        assert.equal(p.doc.querySelectorAll('#validator-payout-action button').length, 1);
        btn.click();
        assert.equal(p.opened.length, 1);
        assert.deepEqual([p.opened[0].eras, p.opened[0].pages, p.opened[0].name], [34, 34, 'Alice']);
    });
    test('5: healthy and nothing waiting: no button, Nothing waiting', async () => {
        const p = await page({ answer: route({ entries: [], eras: 0, pages: 0, total: 0, oldestEra: null, expiresInEras: null }), payouts: health(1) });
        assert.equal(!!p.doc.querySelector('#validator-payout-action button'), false);
        assert.equal(norm(p.rowEl && p.rowEl.textContent), 'Payouts Pays within 1 era Nothing waiting');
    });
    test('6: the info icon link: How payouts work, the help href', async () => {
        for (const p of [await page(), await page({ answer: route({ entries: [], eras: 0, pages: 0, total: 0 }), payouts: health(1) })]) {
            const a = p.doc.querySelector('#validator-payout-action a[aria-label="How payouts work"]');
            assert.ok(a, 'no info icon link');
            assert.equal(a.getAttribute('href'), PAYOUTS_HELP_LINK);
            assert.ok(a.querySelector('.bx.bx-info-circle'));
        }
    });
    test('an on time validator with an unpaid era offers Pay out, not Nothing waiting', async () => {
        const answer = route({ eras: 1, pages: 1, total: 10, oldestEra: 1273, expiresInEras: 83, entries: [{ era: 1273, page: 0, stakers: 20, amount: 10 }] });
        const p = await page({ answer, payouts: health(1, 1, 1273) });
        assert.equal(norm(p.rowEl && p.rowEl.textContent), 'Payouts Pays within 1 era 10.0000 PDEX waiting Pay out');
        assert.equal(p.sub, null);
    });
    test('the whole row is in the slot: the #198 call adds nothing above it', async () => {
        const p = await page();
        assert.equal(!!p.doc.querySelector('.payouts-line'), false, 'the old #198 line is still drawn');
        assert.equal(p.doc.querySelectorAll('.payouts-row').length, 1);
    });
});

describe('the row on the page: script.js and styles.css', () => {
    test('mountValidatorPayout hands the page\'s #198 field to the row', () => {
        assert.match(bodyOf(SCRIPT, 'mountValidatorPayout'), /health: data\.payouts/);
    });
    test('one flex row that wraps, a quiet second line, tokens only, the old line rule gone', () => {
        const rule = (sel) => { const m = STYLES.match(new RegExp(`(^|\\n)${sel.replace(/[.]/g, '\\.')} \\{([^}]*)\\}`)); return m ? m[2] : null; };
        const r = rule('.payouts-row');
        assert.ok(r, 'no .payouts-row rule');
        assert.match(r, /display: flex/);
        assert.match(r, /flex-wrap: wrap/);
        assert.match(r, /align-items: center/);
        assert.match(r, /gap: (8|9|10)px/);
        assert.ok(rule('.payouts-row-sub'), 'no .payouts-row-sub rule');
        assert.equal(rule('.payouts-line'), null, 'the .payouts-line rule is still there');
        const block = STYLES.slice(STYLES.indexOf('.payouts-row'), STYLES.indexOf('.ui-tile {'));
        assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(block), 'a hex colour in the row rules');
    });
    test('the help icon link has a tap target of at least 24 px', () => {
        const m = STYLES.match(/\n\.payouts-row \.item-link, \.payouts-row-sub \.item-link \{([^}]*)\}/);
        assert.ok(m, 'no tap target rule for the help link');
        assert.match(m[1], /display: inline-flex/);
        assert.match(m[1], /min-width: (2[4-9]|[3-9]\d)px/);
        assert.match(m[1], /min-height: (2[4-9]|[3-9]\d)px/);
    });
    test('at 640 px and below the action drops under the chip and amount', () => {
        assert.match(STYLES, /@media \(max-width: 640px\) \{[^@]*\.payouts-row \.validator-payout-actions \{[^}]*flex-basis: 100%/);
    });
});
