// #206 Pay out a validator's unpaid rewards from its page (cto-team/design/206-validator-payout-spec.md).
//
// lib/validator-payout.js is import-free: the model of the page slot (section 1), its words and markup, the page-aware
// call builder (3.2), the validator-mode hooks of the existing payout sequence (lib/payout-split.js
// createPayoutSequence), the review and fee lines (3.3), what an outcome shows (3.4, 3.5) and the modal's second
// mode (3.1). Everything here runs on stubs: no chain, no network, nothing signed.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { escapeHtml } from '../lib/html-escape.js';
import * as split from '../lib/payout-split.js';
import { STRINGS } from '../lib/refresh-ui.js';
import { payoutsView, PAYOUTS_HELP_LINK, UNPAID_SHOW, LAG_PROMPT, LAG_SLOW, EXPIRING_ERAS } from '../lib/payout-health.js';

// The module is new: a missing file is a failing assertion here, not an import error.
const load = async (p) => { try { return await import(p); } catch (e) { if (e && e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; } };
const VP = await load('../lib/validator-payout.js');
const need = (name) => { assert.equal(typeof VP[name], 'function', `lib/validator-payout.js does not export ${name}()`); return VP[name]; };
const text = (name) => { assert.ok(VP.VP_TEXT && typeof VP.VP_TEXT[name] === 'string', `VP_TEXT.${name} is missing`); return VP.VP_TEXT[name]; };

const SRC = (() => { try { return readFileSync(new URL('../lib/validator-payout.js', import.meta.url), 'utf8'); } catch { return ''; } })();
const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const BODY = HTML.slice(HTML.indexOf('<body'), HTML.lastIndexOf('</body>') + 7).replace(/^<body[^>]*>/, '').replace(/<\/body>$/, '').replace(/<script[\s\S]*?<\/script>/g, '');
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const pdex = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };

const ALICE = 'espAliceValidatorStash1111111111111111111111111111';
const BOB = 'espBobSigner22222222222222222222222222222222222222';
const fmt = { esc: escapeHtml, pdex };

// The route's answer (spec 2.2): 4 eras, 5 pages, 1,240.5512 PDEX.
function routeData(over = {}) {
    const entries = [
        { era: 1291, page: 0, stakers: 212, amount: 310.1021 }, { era: 1291, page: 1, stakers: 37, amount: 41.9 },
        { era: 1292, page: 0, stakers: 200, amount: 300 }, { era: 1293, page: 0, stakers: 199, amount: 290 }, { era: 1294, page: 0, stakers: 198, amount: 298.5491 }
    ];
    return { validator: ALICE, bonded: true, fresh: true, reason: null, activeEra: 1295, indexedEra: 1294, eras: 4, pages: 5, total: 1240.5512,
        totalPlanck: '1240551200000000', oldestEra: 1291, expiresInEras: 81, truncated: false, entries, ...over };
}
const connected = (address = BOB, source = 'polkadot-js') => ({ address, source, status: 'connected' });
const none = { address: '', source: '', status: 'none' };
const view = (o) => need('validatorPayoutView')({ phase: 'ready', data: routeData(), account: connected(), ...o });
// The #198 field of the validator page (data.payouts): what the row's chip says when nothing is waiting.
const health = (l, u = 0, o = null) => payoutsView({ l, p: 20, u, o }, { currentEra: 1295, fresh: true });
const HEALTH = { prompt: health(1), steady: health(4), slow: health(9), behind: health(1, 4, 1291), none: payoutsView(null) };
const html = (v, o = {}) => need('validatorPayoutSlotHtml')(v, { ...fmt, name: 'Alice', returnTo: '/validator/' + ALICE, health: HEALTH.behind, ...o });
const shown = (markup) => { const w = new Window(); w.document.body.innerHTML = markup; return w.document.body; };
const words = (markup) => norm(shown(markup).textContent);

// The compact Payouts row (cto-team/design/payouts-row-compact-spec.md): the #198 line and this slot are one row.
// Line 1: Payouts, one status chip, the amount, the action. Line 2 (quiet): short facts and the help icon.
const row = (markup) => shown(markup).querySelector('.payouts-row');
const line1 = (markup) => { const r = row(markup); assert.ok(r, 'no .payouts-row'); return r; };
const line2 = (markup) => shown(markup).querySelector('.payouts-row-sub');
const chipsOf = (markup) => Array.from(shown(markup).querySelectorAll('.ui-chip'));
const helpOf = (el) => el && el.querySelector('a[aria-label="How payouts work"]');
const amountOf = (el) => Array.from(el.querySelectorAll('strong')).find(s => /PDEX/.test(s.textContent)) || null;

describe('the compact Payouts row: states, first match wins', () => {
    test('1: unpaid and payable: Payouts, the clock chip, the amount, Pay out; line 2 the oldest era and who can pay', () => {
        const m = html(view());
        const r = line1(m);
        assert.equal(norm(r.textContent), 'Payouts 4 eras unpaid 1,240.5512 PDEX waiting Pay out');
        const chips = chipsOf(m);
        assert.equal(chips.length, 1, 'one status chip');
        assert.ok(chips[0].classList.contains('is-wait') && chips[0].querySelector('.bx.bx-time-five'), 'not the amber clock chip');
        assert.equal(norm(chips[0].textContent), '4 eras unpaid');
        const amount = amountOf(r);
        assert.ok(amount, 'no bold amount');
        assert.equal(norm(amount.textContent), '1,240.5512 PDEX');
        assert.equal(amount.parentElement.getAttribute('title'), 'Goes to Alice and its nominators, not to you.');
        const sub = line2(m);
        assert.ok(sub && sub.classList.contains('ui-quiet'), 'line 2 is not quiet');
        assert.equal(norm(sub.textContent), 'Oldest era 1291, lost in 81 eras · Anyone can pay; you pay only the fee');
        const help = helpOf(sub);
        assert.ok(help, 'no info icon link on line 2');
        assert.equal(help.getAttribute('href'), '/help/claiming-rewards');
        assert.ok(help.querySelector('.bx.bx-info-circle'), 'the help link is not the info icon');
        assert.ok(sub.lastElementChild === help, 'line 2 does not end with the info icon');
    });
    test('1: the Pay out button is in line 1, after the amount, and the only button in the row', () => {
        const body = shown(html(view()));
        const r = body.querySelector('.payouts-row');
        const btn = body.querySelector('#validator-payout-btn');
        assert.ok(btn && r && r.contains(btn), 'the button is not in line 1');
        assert.equal(norm(btn.textContent), 'Pay out');
        assert.equal(btn.getAttribute('type'), 'button');
        assert.equal(btn.getAttribute('data-vp-action'), 'pay');
        assert.match(btn.className, /\bvalidate-secondary\b/);
        assert.ok(amountOf(r).compareDocumentPosition(btn) & 4, 'the button is not after the amount');
        assert.equal(body.querySelectorAll('button').length, 1, 'another button in the row');
    });
    test('1: singular forms and the oldest era that expires this era', () => {
        const one = (x) => view({ data: routeData({ eras: 1, pages: 1, total: 298.5491, oldestEra: 1294, expiresInEras: x, entries: [routeData().entries[4]] }) });
        const m = html(one(1));
        assert.equal(norm(chipsOf(m)[0].textContent), '1 era unpaid');
        assert.equal(norm(line2(m).textContent), 'Oldest era 1294, lost in 1 era · Anyone can pay; you pay only the fee');
        for (const x of [0, -2]) {
            const t = norm(line2(html(one(x))).textContent);
            assert.equal(t, 'Oldest era 1294 expires this era · Anyone can pay; you pay only the fee');
            assert.ok(!/lost in (0|-)/.test(t), t);
        }
    });
    test('1: no amount when the total is unknown or the list was cut; the counts stay whole', () => {
        const noTotal = html(view({ data: routeData({ total: null, totalPlanck: null }) }));
        assert.equal(norm(line1(noTotal).textContent), 'Payouts 4 eras unpaid Pay out');
        assert.ok(!/waiting/.test(norm(shown(noTotal).textContent)));
        const entries = [];
        for (let era = 1211; era <= 1283; era++) for (let p = 0; p < 7; p++) entries.push({ era, page: p, stakers: 3, amount: 1 });
        const cut = html(view({ data: routeData({ eras: 84, pages: 588, total: 588, oldestEra: 1211, expiresInEras: 9, truncated: true, entries }) }));
        assert.equal(norm(line1(cut).textContent), 'Payouts 84 eras unpaid Pay out');
        assert.equal(norm(line2(cut).textContent), 'Oldest era 1211, lost in 9 eras · Pay out lists the oldest 73 eras first');
        const first = view({ data: routeData({ eras: 3, pages: 600, oldestEra: 1291, expiresInEras: 3, truncated: true, entries: routeData().entries.slice(0, 2) }) });
        assert.equal(norm(line2(html(first)).textContent), '3 eras unpaid · Pay out lists the oldest era first');
        assert.equal(norm(line2(html(first, { health: HEALTH.prompt })).textContent), '3 eras unpaid · Pay out lists the oldest era first');
    });
    test('2: expiring: the chip says when the oldest is lost; line 2 counts the eras', () => {
        const m = html(view({ data: routeData({ expiresInEras: 7 }) }));
        const chips = chipsOf(m);
        assert.equal(chips.length, 1);
        assert.ok(chips[0].classList.contains('is-wait') && chips[0].querySelector('.bx.bx-error'), 'not the amber bx-error chip');
        assert.equal(norm(chips[0].textContent), 'Oldest lost in 7 eras');
        assert.equal(norm(line1(m).textContent), 'Payouts Oldest lost in 7 eras 1,240.5512 PDEX waiting Pay out');
        assert.equal(norm(line2(m).textContent), '4 eras unpaid · Anyone can pay; you pay only the fee');
        assert.ok(helpOf(line2(m)));
        assert.equal(norm(chipsOf(html(view({ data: routeData({ expiresInEras: 1 }) })))[0].textContent), 'Oldest lost in 1 era');
        assert.equal(norm(chipsOf(html(view({ data: routeData({ expiresInEras: 0 }) })))[0].textContent), 'Oldest expires this era');
        assert.equal(norm(chipsOf(html(view({ data: routeData({ expiresInEras: 8 }) })))[0].textContent), '4 eras unpaid', 'expiring at 8 eras left');
    });
    test('3: healthy with nothing waiting: the #198 lag chip, Nothing waiting, the info icon, no button', () => {
        const empty = view({ data: routeData({ entries: [], eras: 0, pages: 0, total: 0, totalPlanck: '0', oldestEra: null, expiresInEras: null }) });
        const m = html(empty, { health: HEALTH.prompt });
        assert.equal(norm(line1(m).textContent), 'Payouts Pays within 1 era Nothing waiting');
        const c = chipsOf(m);
        assert.equal(c.length, 1);
        assert.ok(c[0].classList.contains('is-positive') && c[0].querySelector('.bx.bx-check'));
        const quiet = Array.from(shown(m).querySelectorAll('.ui-quiet')).map(e => norm(e.textContent));
        assert.ok(quiet.includes('Nothing waiting'), quiet.join(' | '));
        assert.ok(helpOf(shown(m)), 'no info icon');
        assert.equal(!!shown(m).querySelector('button'), false, 'a button when nothing is waiting');
        const steady = html(empty, { health: HEALTH.steady });
        assert.equal(norm(line1(steady).textContent), 'Payouts Pays in about 4 eras Nothing waiting');
        assert.ok(chipsOf(steady)[0].classList.contains('is-neutral'));
    });
    test('3: on time with eras waiting and none expiring: the lag chip, the amount, Pay out, no line 2, never Nothing waiting', () => {
        const one = (over = {}, o = {}) => view({ data: routeData({ eras: 1, pages: 1, total: 298.5491, oldestEra: 1294, expiresInEras: 84, entries: [routeData().entries[4]], ...over }), ...o });
        const m = html(one(), { health: health(1, 1, 1294) });
        assert.equal(norm(line1(m).textContent), 'Payouts Pays within 1 era 298.5491 PDEX waiting Pay out');
        const c = chipsOf(m);
        assert.equal(c.length, 1);
        assert.ok(c[0].classList.contains('is-positive') && c[0].querySelector('.bx.bx-check'));
        assert.ok(line1(m).querySelector('#validator-payout-btn'));
        assert.ok(helpOf(line1(m)), 'no info icon');
        assert.equal(line2(m), null, 'a second line');
        assert.equal(norm(line1(html(one({ total: null }), { health: HEALTH.prompt })).textContent), 'Payouts Pays within 1 era Pay out');
        const two = view({ data: routeData({ eras: 2, pages: 2, total: 588.5491, oldestEra: 1293, expiresInEras: 83, entries: routeData().entries.slice(3) }) });
        assert.equal(norm(line1(html(two, { health: health(4, 2, 1293) })).textContent), 'Payouts Pays in about 4 eras 588.5491 PDEX waiting Pay out');
        const soon = html(one({ expiresInEras: 5 }), { health: HEALTH.prompt });
        assert.equal(norm(line1(soon).textContent), 'Payouts 1 era unpaid 298.5491 PDEX waiting Pay out', 'an era about to be lost is state 1');
    });
    test('4: a slow payer with nothing waiting keeps the #198 chip; with one era waiting it is state 1', () => {
        const empty = view({ data: routeData({ entries: [], eras: 0, pages: 0, total: 0 }) });
        const m = html(empty, { health: HEALTH.slow });
        assert.equal(norm(line1(m).textContent), 'Payouts Pays in about 9 eras Nothing waiting');
        assert.ok(chipsOf(m)[0].classList.contains('is-wait') && chipsOf(m)[0].querySelector('.bx.bx-time-five'));
        assert.equal(!!shown(m).querySelector('button'), false);
        const one = view({ data: routeData({ eras: 1, pages: 1, total: 298.5491, oldestEra: 1294, expiresInEras: 84, entries: [routeData().entries[4]] }) });
        assert.equal(norm(line1(html(one, { health: HEALTH.slow })).textContent), 'Payouts 1 era unpaid 298.5491 PDEX waiting Pay out');
    });
    test('5: no data yet: a neutral chip, no button', () => {
        const empty = view({ data: routeData({ entries: [], eras: 0, pages: 0, total: 0 }) });
        for (const health of [HEALTH.none, undefined, null]) {
            const m = html(empty, { health });
            const c = chipsOf(m);
            assert.equal(c.length, 1);
            assert.ok(c[0].classList.contains('is-neutral'), 'not a neutral chip');
            assert.equal(norm(c[0].textContent), 'No data yet');
            assert.equal(!!shown(m).querySelector('button'), false);
        }
    });
    test('6: a validator that stopped staking: the amber panel on one line, a Why link, no button', () => {
        const v = view({ data: routeData({ bonded: false }) });
        assert.equal(v.state, 'not-bonded');
        const body = shown(html(v));
        assert.equal(norm(body.textContent), 'This validator stopped staking, so its 4 unpaid eras can\'t be paid. Why');
        assert.ok(body.querySelector('.ui-panel.is-warn > .bx.bx-time-five'), 'not the amber panel with bx-time-five');
        const why = Array.from(body.querySelectorAll('a')).find(a => norm(a.textContent) === 'Why');
        assert.ok(why, 'no Why link');
        assert.equal(why.getAttribute('href'), split.NOT_BONDED_HELP);
        assert.equal(!!body.querySelector('button'), false);
        const one = view({ data: routeData({ bonded: false, eras: 1, pages: 1, total: 298.5491, oldestEra: 1294, entries: [routeData().entries[4]] }) });
        assert.equal(words(html(one)), 'This validator stopped staking, so its 1 unpaid era can\'t be paid. Why');
    });
    test('7: no wallet: Connect a wallet in the button slot; watch only: the quiet sentence on line 2', () => {
        const connect = view({ account: none });
        assert.equal(connect.state, 'connect');
        const r = line1(html(connect));
        const link = Array.from(r.querySelectorAll('a')).find(a => norm(a.textContent) === 'Connect a wallet to pay out');
        assert.ok(link, 'no Connect a wallet to pay out link in line 1');
        assert.equal(link.getAttribute('href'), '/wallet?returnTo=' + encodeURIComponent('/validator/' + ALICE));
        assert.match(link.className, /\bvalidate-secondary\b/);
        assert.equal(norm(r.textContent), 'Payouts 4 eras unpaid 1,240.5512 PDEX waiting Connect a wallet to pay out');
        assert.equal(!!r.querySelector('button'), false);
        const watch = view({ account: connected(BOB, '') });
        assert.equal(watch.state, 'watch');
        assert.equal(norm(line1(html(watch)).textContent), 'Payouts 4 eras unpaid 1,240.5512 PDEX waiting');
        assert.equal(norm(line2(html(watch)).textContent), 'Oldest era 1291, lost in 81 eras · Anyone can pay; you pay only the fee · This account is watch only. Connect a signing wallet to pay out.');
        const onTime = view({ account: connected(BOB, ''), data: routeData({ eras: 1, pages: 1, total: 298.5491, oldestEra: 1294, expiresInEras: 84, entries: [routeData().entries[4]] }) });
        const t = html(onTime, { health: HEALTH.prompt });
        assert.equal(norm(line1(t).textContent), 'Payouts Pays within 1 era 298.5491 PDEX waiting');
        assert.equal(norm(line2(t).textContent), 'This account is watch only. Connect a signing wallet to pay out.');
        assert.equal(shown(t).querySelectorAll('a[aria-label="How payouts work"]').length, 1);
        assert.equal(!!shown(html(watch)).querySelector('button'), false);
        assert.equal(view({ account: { address: '', source: '', status: 'restoring' } }).state, 'connect');
        assert.equal(view({ data: routeData({ bonded: null }) }).state, 'pay');
    });
    test('8: loading: Checking payouts, quiet, no button; failed: the quiet failed text with Try again in the button slot', () => {
        const loading = html(view({ phase: 'loading' }));
        assert.equal(norm(line1(loading).textContent), 'Payouts Checking payouts');
        assert.ok(Array.from(shown(loading).querySelectorAll('.ui-quiet')).some(e => norm(e.textContent) === 'Checking payouts'));
        assert.equal(!!shown(loading).querySelector('button'), false);
        assert.equal(chipsOf(loading).length, 0);
        const failed = html(view({ phase: 'failed' }));
        assert.equal(norm(line1(failed).textContent), 'Payouts Could not load this validator\'s unpaid rewards. Try again');
        const retry = line1(failed).querySelector('[data-vp-action="retry"]');
        assert.ok(retry && retry.tagName === 'BUTTON', 'no Try again button in line 1');
        assert.match(retry.className, /validate-text-btn/);
        const indexing = html(view({ data: routeData({ fresh: false, reason: 'indexing', entries: [], eras: 0, pages: 0, total: null }) }));
        assert.equal(norm(line1(indexing).textContent), 'Payouts Unpaid rewards are still being indexed. Check back in a few minutes.');
        assert.equal(!!shown(indexing).querySelector('button'), false);
        assert.equal(view({ phase: 'loading', data: routeData({ bonded: false }) }).state, 'loading');
        assert.equal(view({ data: routeData({ fresh: false, reason: 'indexing' }) }).state, 'pay', 'indexing with entries still pays');
    });
    test('9: after the visitor paid: Paid out, and the short sentence on line 2', () => {
        const paid = (n) => need('validatorPayoutView')({ phase: 'ready', data: routeData({ entries: [], eras: 0, pages: 0, total: 0 }), account: connected(), paidEras: n });
        const m = html(paid(4));
        const c = chipsOf(m);
        assert.equal(c.length, 1);
        assert.ok(c[0].classList.contains('is-positive') && c[0].querySelector('.bx.bx-check'));
        assert.equal(norm(line1(m).textContent), 'Payouts Paid out');
        assert.equal(norm(line2(m).textContent), 'You paid out 4 eras.');
        assert.equal(!!shown(m).querySelector('button'), false);
        assert.equal(norm(line2(html(paid(1))).textContent), 'You paid out 1 era.');
    });
    test('the index is behind: still one status chip, and the action stays', () => {
        assert.equal(VP.VP_BEHIND_TEXT, STRINGS.S14);
        const m = html(view({ data: routeData({ fresh: false, reason: 'behind' }) }));
        assert.equal(chipsOf(m).length, 1);
        assert.ok(shown(m).querySelector('#validator-payout-btn'));
        assert.equal(norm(line2(m).textContent), 'Oldest era 1291, lost in 81 eras · Anyone can pay; you pay only the fee · May be behind');
        const soon = html(view({ data: routeData({ fresh: false, reason: 'behind', expiresInEras: 3 }) }));
        assert.equal(norm(line2(soon).textContent), '4 eras unpaid · Anyone can pay; you pay only the fee · May be behind');
    });
    test('the validator\'s own stash sees exactly the same row', () => {
        assert.equal(html(view({ account: connected(ALICE) })), html(view({ account: connected(BOB) })));
    });
});

describe('the compact Payouts row: acceptance', () => {
    const all = () => [view(), view({ account: none }), view({ account: connected(BOB, '') }), view({ data: routeData({ expiresInEras: 3 }) }), view({ data: routeData({ fresh: false, reason: 'behind' }) }),
        view({ phase: 'loading' }), view({ phase: 'failed' }), view({ data: routeData({ bonded: false }) }), view({ data: routeData({ entries: [], eras: 0, pages: 0, total: 0 }) })];
    test('the count of unpaid eras appears once; no pages and no "and its nominators" in the visible row', () => {
        for (const v of [view(), view({ data: routeData({ expiresInEras: 3 }) })]) {
            const m = html(v);
            assert.equal((m.match(/4 eras? unpaid/g) || []).length, 1, m);
            const t = norm(shown(m).textContent);
            assert.ok(!/\bpages?\b/.test(t), t);
            assert.ok(!t.includes('and its nominators'), t);
            assert.ok(!t.includes('not paid out yet'), t);
            assert.ok(!t.includes('Anyone can pay them out'), t);
        }
    });
    test('the name is escaped (an identity is untrusted input)', () => {
        const m = html(view(), { name: '<img src=x onerror=1>' });
        assert.ok(!m.includes('<img'), 'the identity reached the markup unescaped');
        const amount = amountOf(shown(m));
        assert.ok(amount, 'no amount');
        assert.equal(amount.parentElement.getAttribute('title'), 'Goes to <img src=x onerror=1> and its nominators, not to you.');
    });
    test('only the existing kit: no inline style, no hex, no pink, no primary, no dash characters, no successfully or please', () => {
        for (const v of all()) for (const health of [HEALTH.behind, HEALTH.prompt, HEALTH.slow, HEALTH.none]) {
            const m = html(v, { health });
            assert.ok(!/style=/.test(m), 'inline style');
            assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(m.replace(/href="[^"]*"/g, '')), 'a hex colour');
            assert.ok(!/is-pink|validate-primary/.test(m));
            assert.ok(!/[\u2013\u2014]/.test(m), 'a dash character');
            assert.ok(!/successfully|please/i.test(m));
        }
    });
    test('the copies of the #198 numbers and the help link stay equal to lib/payout-health.js', () => {
        assert.equal(VP.VP_HELP_LINK, PAYOUTS_HELP_LINK);
        assert.equal(VP.VP_UNPAID_SHOW, UNPAID_SHOW);
        assert.equal(VP.VP_LAG_PROMPT, LAG_PROMPT);
        assert.equal(VP.VP_LAG_SLOW, LAG_SLOW);
        assert.equal(VP.VP_EXPIRING_ERAS, EXPIRING_ERAS);
    });
});

describe('the page-aware call builder (spec 3.2, 5.9)', () => {
    const fakeApi = (withPaged = true) => {
        const calls = [];
        const staking = { payoutStakers: (v, era) => { const c = { m: 'payoutStakers', args: [v, era] }; calls.push(c); return c; } };
        if (withPaged) staking.payoutStakersByPage = (v, era, page) => { const c = { m: 'payoutStakersByPage', args: [v, era, page] }; calls.push(c); return c; };
        return { tx: { staking }, calls };
    };
    test('each entry builds payoutStakersByPage(validator, era, page) with its own page; a legacy era is page 0', () => {
        const api = fakeApi();
        const call = need('validatorPayoutCall');
        assert.deepEqual(call(api, { validator: ALICE, era: 1291, page: 1 }), { m: 'payoutStakersByPage', args: [ALICE, 1291, 1] });
        assert.deepEqual(call(api, { validator: ALICE, era: 1291, page: 0 }), { m: 'payoutStakersByPage', args: [ALICE, 1291, 0] });
        assert.deepEqual(call(api, { validator: ALICE, era: 1200 }), { m: 'payoutStakersByPage', args: [ALICE, 1200, 0] });
    });
    test('without payoutStakersByPage it builds payoutStakers(validator, era)', () => {
        assert.deepEqual(need('validatorPayoutCall')(fakeApi(false), { validator: ALICE, era: 1291, page: 0 }), { m: 'payoutStakers', args: [ALICE, 1291] });
    });
    test('neither call on the runtime: a plain error, nothing built', () => {
        assert.throws(() => need('validatorPayoutCall')({ tx: { staking: {} } }, { validator: ALICE, era: 1, page: 0 }), /not available/);
    });
});

// A stub chain for the validator-mode plan: the claimed pages are a set the test moves; the runtime weighs each call the
// same; Staking.Bonded is true unless `gone`.
function stubChain({ perCall = 10n ** 10n } = {}) {
    const st = { claimed: new Set(), gone: false, failBonded: false, built: [], weighed: 0, partialFee: (n) => 15_000_000_000n + 4_333_333_333n * BigInt(n - 1) };
    const call = (v, era, page) => ({ kind: 'call', v, era: Number(era), page: Number(page), encodedLength: 60 });
    const weighable = (tx, n) => Object.assign(tx, { paymentInfo: async (who) => { st.weighed++; st.payer = who; return { weight: { refTime: perCall * BigInt(n), proofSize: 1000n * BigInt(n) }, partialFee: st.partialFee(n) }; } });
    st.api = {
        consts: { system: { blockWeights: { perClass: { normal: { maxExtrinsic: { refTime: 10n ** 15n, proofSize: 10n ** 9n } } } }, blockLength: { max: { normal: 5n * 1024n * 1024n } } }, staking: { historyDepth: 84 } },
        tx: { staking: { payoutStakersByPage: (v, era, page) => weighable(call(v, era, page), 1) } },
        query: { staking: {
            currentEra: async () => ({ isSome: true, unwrap: () => ({ toString: () => '1295' }) }),
            claimedRewards: async (era, v) => Array.from(st.claimed).filter(k => k.startsWith(`${era}:${v}:`)).map(k => Number(k.split(':')[2])),
            erasStakersOverview: async (era) => ({ isSome: true, unwrap: () => ({ pageCount: era === 1291 ? 2 : 1 }) }),
            bonded: async (v) => { if (st.failBonded) throw new Error('rpc down'); return st.gone ? { isSome: false, isNone: true } : { isSome: true, isNone: false, unwrap: () => v }; }
        } }
    };
    st.batch = (api, calls) => { if (calls.length === 1) return calls[0]; const tx = weighable({ kind: 'batch', calls, encodedLength: 60 * calls.length }, calls.length); st.built.push(tx); return tx; };
    return st;
}
const pages5 = () => routeData().entries.map(e => ({ validator: ALICE, era: e.era, page: e.page, stakers: e.stakers, amount: e.amount }));
const k = (e) => `${e.era}:${e.validator}:${e.page}`;
const flat = (tx) => (tx.kind === 'batch' ? tx.calls : [tx]);

describe('the validator-mode plan on the existing sequence (spec 3.1, 3.2, 5.9, 5.10)', () => {
    const hooksFor = (st, listed, max = 30) => need('validatorPayoutHooks')({ api: () => st.api, signer: BOB, listed: () => listed, split, batch: st.batch, max });
    test('two pages of one era are two calls in one batch, each with its own page', () => {
        const st = stubChain();
        const h = hooksFor(st, pages5());
        const tx = h.build(st.api, pages5().slice(0, 2));
        assert.equal(tx.kind, 'batch');
        assert.deepEqual(tx.calls.map(c => [c.era, c.page]), [[1291, 0], [1291, 1]]);
    });
    test('with a budget of 2 calls and 5 pages: 3 signatures, each after its own click; part 2 never signed without one', async () => {
        const st = stubChain();
        const h = hooksFor(st, pages5(), 2);
        const signed = [];
        let inBlock = null;
        const views = [];
        const seq = split.createPayoutSequence({ ...h, sign: (part) => { signed.push(part.map(k)); return new Promise(r => { inBlock = () => { for (const e of part) st.claimed.add(k(e)); r(); }; }); }, render: (v) => views.push(v.phase) });
        let v = await seq.start();
        assert.equal(v.phase, 'review');
        assert.equal(v.total, 3);
        assert.deepEqual(v.part.map(k), pages5().slice(0, 2).map(k), 'not oldest first');
        for (let i = 0; i < 3; i++) {
            const done = seq.confirm(v.part);
            await flush();
            assert.equal(signed.length, i + 1, `part ${i + 1} was not handed to the wallet`);
            inBlock();
            v = await done;
            await flush();
            assert.equal(signed.length, i + 1, `part ${i + 2} was signed without a click`);
        }
        assert.equal(v.phase, 'finished');
        assert.deepEqual(signed.flat(), pages5().map(k), 'every page once, oldest first');
    });
    test('a page claimed on chain between parts is not built; the review counts only what is still unpaid', async () => {
        const st = stubChain();
        const list = pages5();
        const h = hooksFor(st, list, 2);
        const signed = [];
        let inBlock = null;
        const seq = split.createPayoutSequence({ ...h, sign: (part) => { signed.push(part.map(k)); return new Promise(r => { inBlock = () => { for (const e of part) st.claimed.add(k(e)); r(); }; }); }, render: () => {} });
        let v = await seq.start();
        const done = seq.confirm(v.part);
        await flush();
        st.claimed.add(k(list[2]));   // era 1292 paid by another account meanwhile
        inBlock();
        v = await done;
        assert.equal(v.phase, 'review');
        assert.deepEqual(v.part.map(k), [k(list[3]), k(list[4])]);
        assert.ok(!h.left().some(e => k(e) === k(list[2])), 'the claimed page is still listed as unpaid');
    });
    test('the fee of the part under review is the chain\'s partialFee from the same paymentInfo call, asked by the signer', async () => {
        const st = stubChain();
        const h = hooksFor(st, pages5(), 2);
        const seq = split.createPayoutSequence({ ...h, sign: async () => {}, render: () => {} });
        const v = await seq.start();
        assert.equal(st.payer, BOB, 'the fee was not asked for the signer');
        assert.equal(h.feeOf(v.part), st.partialFee(2));
        assert.equal(h.feeOf([{ validator: ALICE, era: 1, page: 9 }, ...v.part]), null, 'a fee for a part that was never weighed');
    });
    test('the bonded hook is the existing #192 read: not bonded at open refuses with nothing signed', async () => {
        const st = stubChain();
        st.gone = true;
        const h = hooksFor(st, pages5());
        let signs = 0;
        const v = await split.createPayoutSequence({ ...h, sign: async () => { signs++; }, render: () => {} }).start();
        assert.equal(v.phase, 'refused');
        assert.equal(v.gone.length, 5);
        assert.equal(signs, 0);
    });
});

describe('what the action record carries (spec 3.7, 5.13)', () => {
    test('account is the signer; remaining the pages left; pairs only eras fully inside the part', () => {
        const params = need('validatorPayoutParams');
        const left = pages5();
        const p = params({ part: left.slice(0, 1), left, signer: BOB });
        assert.equal(p.account, BOB);
        assert.equal(p.k, 1);
        assert.equal(p.remaining, 4);
        assert.deepEqual(p.pairs, [], 'era 1291 has its page 1 still unpaid: it is not marked paid');
        const q = params({ part: left.slice(0, 3), left, signer: BOB });
        assert.deepEqual(q.pairs, [{ era: 1291, validator: ALICE }, { era: 1292, validator: ALICE }]);
        assert.equal(q.remaining, 2);
    });
});

describe('the modal words in validator mode (spec 3.3, 5.7)', () => {
    test('the review line: pages, a run of eras, one page, listed eras, the part prefix', () => {
        const review = need('validatorPayoutReview');
        const part = pages5();
        assert.equal(review({ index: 1, total: 1, part }), 'This signature pays out 5 pages: eras 1291 to 1294.');
        assert.equal(review({ index: 1, total: 1, part: part.slice(0, 1) }), 'This signature pays out 1 page: era 1291.');
        assert.equal(review({ index: 1, total: 2, part: part.slice(0, 3) }), 'Pay out part 1 of 2. This signature pays out 3 pages: eras 1291 to 1292.');
        assert.equal(review({ index: 1, total: 1, part: [part[0], part[4]] }), 'This signature pays out 2 pages: eras 1291, 1294.');
    });
    test('the fee line, measured or not', () => {
        const fee = need('validatorPayoutFeeText');
        assert.equal(fee(28_000_000_000n), 'Estimated network fee for this signature: 0.028 PDEX.');
        assert.equal(fee('15300000000'), 'Estimated network fee for this signature: 0.0153 PDEX.');
        assert.equal(fee(null), 'The fee could not be estimated. Your wallet will show it.');
    });
    test('the status card label, with the part', () => {
        const label = need('validatorPayoutLabel');
        assert.equal(label({ index: 1, total: 1 }), 'Pay out validator rewards');
        assert.equal(label({ index: 2, total: 3 }), 'Pay out validator rewards (part 2 of 3)');
    });
    test('the fixed texts', () => {
        assert.equal(text('title'), 'Pay out this validator\'s rewards');
        assert.equal(text('caption'), 'This sends staking.payoutStakersByPage for each unpaid page listed here, oldest eras first. Many pages are paid in parts, one signature each.');
        assert.equal(text('tileEras'), 'Unpaid eras');
        assert.equal(text('tileTotal'), 'Paid out to stakers');
        assert.equal(text('checking'), 'Checking which of these eras are still unpaid…');
        assert.equal(need('validatorPayoutGuide')('Alice'), 'You pay the fee. The rewards go to Alice and its nominators, not to you.');
        assert.equal(need('validatorPayoutSignedBy')('Bob'), 'Signed by Bob. It only pays the fee.');
    });
});

describe('what each outcome shows (spec 3.4, 3.5, 5.11, 5.12)', () => {
    const note = (v, o = {}) => need('validatorPayoutNote')({ index: 1, total: 1, part: null, paid: 0, message: '', gone: [], ...v }, { name: 'Alice', ...o });
    test('not bonded at open or just before signing: the validator\'s own sentence, red, button disabled', () => {
        const open = note({ phase: 'refused', gone: pages5(), message: split.payoutNotBondedText(5) });
        assert.deepEqual([open.text, open.state, open.disable], ['Alice stopped staking, so the chain can\'t pay these rewards. Nothing was sent.', 'error', true]);
        const late = note({ phase: 'stopped', gone: pages5(), message: `${split.payoutNotBondedText(5)} Nothing was sent.` });
        assert.deepEqual([late.text, late.state, late.disable], [open.text, 'error', true]);
    });
    test('nothing left at open and nothing paid here: paid first by another account; the slot moves to state 4', () => {
        const n = note({ phase: 'finished', paid: 0 });
        assert.equal(n.text, 'These rewards were paid out a moment ago by another account. Nothing to sign.');
        assert.equal(n.disable, true);
        assert.equal(n.nothingLeft, true);
    });
    test('every listed page paid: the modal closes', () => {
        assert.equal(note({ phase: 'finished', paid: 2 }).close, true);
    });
    test('review and checking', () => {
        assert.equal(note({ phase: 'checking' }).text, 'Checking which of these eras are still unpaid…');
        const r = note({ phase: 'review', part: pages5() });
        assert.deepEqual([r.text, r.state, r.disable], ['This signature pays out 5 pages: eras 1291 to 1294.', 'note', false]);
    });
    test('a failed read keeps the existing words', () => {
        const r = note({ phase: 'stopped', message: split.PAYOUT_SPLIT_TEXT.bondedReadFailed });
        assert.deepEqual([r.text, r.state], [split.PAYOUT_SPLIT_TEXT.bondedReadFailed, 'error']);
    });
    test('the whole signature failed AlreadyClaimed; NotStash in the block; anything else keeps the existing wording', () => {
        const fail = need('validatorPayoutFailText');
        assert.equal(fail({ key: 'staking.AlreadyClaimed', text: 'Those rewards were already paid out.' }),
            'Another account paid these rewards first. This signature paid nothing; only the fee was charged. Open Pay out again to see what is still unpaid.');
        assert.equal(fail({ key: 'staking.NotStash', text: 'The validator for this reward has stopped staking, so the chain can\'t pay it.' }),
            'The validator for this reward has stopped staking, so the chain can\'t pay it. Nothing was paid; only the fee was charged.');
        assert.equal(fail({ key: 'wallet.notSigned', text: 'Rejected in wallet' }), null);
        assert.equal(fail(null), null);
        const stopped = note({ phase: 'stopped', message: 'Part 1 of 1 did not go through: x.' }, { failText: 'Another account paid these rewards first. This signature paid nothing; only the fee was charged. Open Pay out again to see what is still unpaid.' });
        assert.equal(stopped.text, 'Another account paid these rewards first. This signature paid nothing; only the fee was charged. Open Pay out again to see what is still unpaid.');
    });
});

describe('the modal\'s second mode on index.html (spec 3.1, 5.7, 5.8)', () => {
    const page = () => { const w = new Window({ url: 'https://explorer.test/validator/x' }); w.document.body.innerHTML = BODY; return w.document; };
    const parts = (doc) => {
        const m = doc.getElementById('payout-modal');
        return { title: norm(m.querySelector('h3').textContent), titleHtml: m.querySelector('h3').innerHTML, caption: m.querySelector('.ui-section-caption').innerHTML,
            tiles: Array.from(m.querySelectorAll('.payout-summary span')).map(s => s.textContent), html: m.innerHTML };
    };
    test('validator mode: title (same help icon), the blue guidance panel first under the title, quiet caption, tiles, signer line', () => {
        const doc = page();
        need('setPayoutModalMode')(doc, 'validator', { name: 'Alice', signer: 'Bob', esc: escapeHtml });
        const m = doc.getElementById('payout-modal');
        assert.equal(norm(m.querySelector('h3').textContent), 'Pay out this validator\'s rewards');
        assert.ok(m.querySelector('h3 a.help-inline-icon[href="/help/claiming-rewards"]'), 'the help icon is gone');
        const guide = m.querySelector('h3').nextElementSibling;
        assert.ok(guide && guide.classList.contains('ui-panel') && guide.classList.contains('is-info'), 'the guidance panel is not the first thing under the title');
        assert.equal(norm(guide.textContent), 'You pay the fee. The rewards go to Alice and its nominators, not to you.');
        const cap = m.querySelector('.ui-section-caption');
        assert.equal(norm(cap.textContent), text('caption'));
        assert.ok(cap.classList.contains('ui-quiet'));
        assert.deepEqual(parts(doc).tiles, ['Unpaid eras', 'Paid out to stakers']);
        const signer = m.querySelector('#payout-vp-signer');
        assert.equal(norm(signer.textContent), 'Signed by Bob. It only pays the fee.');
        const btn = doc.getElementById('submit-payout-tx-btn');
        assert.ok(signer.compareDocumentPosition(btn) & 4, 'the signed by line is not above the button');
        assert.ok(m.querySelector('#payout-vp-fee'), 'no fee line');
        assert.ok(!m.innerHTML.includes('<img'), 'escaping');
        need('setPayoutModalMode')(doc, 'validator', { name: '<img src=x>', signer: 'Bob', esc: escapeHtml });
        assert.ok(!doc.getElementById('payout-modal').innerHTML.includes('<img'), 'the identity reached the modal unescaped');
        assert.equal(doc.querySelectorAll('#payout-vp-guide').length, 1, 'opening twice adds the panel twice');
    });
    test('the own mode restores the original title, caption, tiles and nothing of validator mode remains', () => {
        const doc = page();
        const before = parts(doc);
        need('setPayoutModalMode')(doc, 'validator', { name: 'Alice', signer: 'Bob', esc: escapeHtml });
        need('setPayoutModalMode')(doc, 'own');
        const after = parts(doc);
        assert.equal(after.titleHtml, before.titleHtml);
        assert.equal(after.caption, before.caption);
        assert.deepEqual(after.tiles, before.tiles);
        assert.equal(after.html, before.html, 'the own modal is not byte for byte what it was');
        const fresh = page();
        need('setPayoutModalMode')(fresh, 'own');
        assert.equal(parts(fresh).html, before.html, 'the own mode changed a modal that was never in validator mode');
    });
});

describe('the slot on the page (spec 1.1, 1.6, 5.14)', () => {
    const slotWorld = ({ answers = [routeData()], account = connected(), health = HEALTH.behind } = {}) => {
        const w = new Window({ url: 'https://explorer.test/validator/' + ALICE });
        const doc = w.document;
        doc.body.innerHTML = '<div id="validator-payout-action"></div>';
        const reads = [];
        const pending = [];
        const opened = [];
        const st = { account };
        const slot = need('createValidatorPayoutSlot')({ el: () => doc.getElementById('validator-payout-action'), validator: ALICE, name: 'Alice', returnTo: '/validator/' + ALICE, ...fmt, health,
            read: (a) => { reads.push(a); const next = answers.length > 1 ? answers.shift() : answers[0]; return new Promise((res, rej) => pending.push(() => (next instanceof Error ? rej(next) : res(next)))); },
            account: () => st.account, open: (v) => opened.push(v) });
        const answer = async () => { while (pending.length) pending.shift()(); await flush(); };
        return { doc, slot, reads, opened, answer, st, words: () => norm(doc.getElementById('validator-payout-action').textContent), el: () => doc.getElementById('validator-payout-action') };
    };
    test('one read per open: Checking while in flight, then the action; Try again reads again', async () => {
        const w = slotWorld({ answers: [Object.assign(new Error('HTTP 429'), { status: 429 }), routeData()] });
        w.slot.load();
        assert.equal(w.words(), 'Payouts Checking payouts');
        await w.answer();
        assert.equal(w.words(), 'Payouts Could not load this validator\'s unpaid rewards. Try again');
        w.el().querySelector('[data-vp-action="retry"]').click();
        assert.equal(w.reads.length, 2);
        await w.answer();
        assert.ok(w.el().querySelector('#validator-payout-btn'));
        assert.deepEqual(w.reads, [ALICE, ALICE]);
    });
    test('the button opens the modal with this validator, its pages and its name', async () => {
        const w = slotWorld();
        w.slot.load();
        await w.answer();
        w.el().querySelector('#validator-payout-btn').click();
        assert.equal(w.opened.length, 1);
        const v = w.opened[0];
        assert.equal(v.validator, ALICE);
        assert.equal(v.name, 'Alice');
        assert.deepEqual(v.entries.map(e => [e.validator, e.era, e.page]), pages5().map(e => [e.validator, e.era, e.page]));
        assert.deepEqual([v.eras, v.pages, v.total], [4, 5, 1240.5512]);
        assert.equal(typeof v.paid, 'function', 'the modal cannot tell the slot which pages were paid');
        assert.equal(typeof v.nothingLeft, 'function', 'the modal cannot tell the slot that nothing is left');
    });
    test('a connected account change repaints the button text only: no read', async () => {
        const w = slotWorld({ account: none });
        w.slot.load();
        await w.answer();
        assert.ok(w.words().includes('Connect a wallet to pay out'));
        w.st.account = connected();
        w.slot.paint();
        assert.equal(w.reads.length, 1, 'an account change read the route again');
        assert.ok(w.el().querySelector('#validator-payout-btn'));
    });
    test('after the last part: paid pages leave at once, Paid out and the short sentence, then one read of the route', async () => {
        const w = slotWorld({ answers: [routeData(), routeData()] });
        w.slot.load();
        await w.answer();
        w.slot.paid(pages5());
        assert.equal(w.reads.length, 2, 'the route is not read again after the block');
        const chip = w.el().querySelector('.ui-chip.is-positive');
        assert.ok(chip && chip.querySelector('.bx.bx-check'), 'no green chip');
        assert.equal(norm(chip.textContent), 'Paid out');
        assert.equal(w.words(), 'Payouts Paid out You paid out 4 eras.');
        assert.equal(!!w.el().querySelector('#validator-payout-btn'), false, 'the paid pages are still offered');
        await w.answer();   // the index still lists them (it is behind the chain): kept in memory, not offered again
        assert.equal(!!w.el().querySelector('#validator-payout-btn'), false, 'the paid pages came back from a lagging index');
        assert.ok(w.words().includes('You paid out 4 eras.'));
        assert.equal(w.reads.length, 2);
    });
    test('a later part not signed: the unpaid row again with the new counts (state 1 matches before Paid out)', async () => {
        const w = slotWorld();
        w.slot.load();
        await w.answer();
        w.slot.paid(pages5().slice(0, 3));
        await w.answer();
        const r = w.el().querySelector('.payouts-row'), sub = w.el().querySelector('.payouts-row-sub');
        assert.ok(r && sub, 'no compact row');
        assert.equal(norm(r.textContent), 'Payouts 2 eras unpaid 588.5491 PDEX waiting Pay out');
        assert.equal(norm(sub.textContent), 'Oldest era 1293, lost in 83 eras · Anyone can pay; you pay only the fee');
    });
    test('paid first by another account: the slot moves to state 4', async () => {
        const w = slotWorld();
        w.slot.load();
        await w.answer();
        w.slot.nothingLeft();
        assert.equal(w.words(), 'Payouts Pays within 1 era Nothing waiting');
        assert.equal(!!w.el().querySelector('button'), false);
    });
});

describe('review round 2 (#206): the slot is tied to its page, singular, no lost in 0 eras, a cut list, accurate outcomes', () => {
    const slotOn = (doc, o = {}) => need('createValidatorPayoutSlot')({ el: () => doc.getElementById('validator-payout-action'), validator: ALICE, name: 'Alice', returnTo: '/validator/' + ALICE, ...fmt,
        account: () => connected(), open: () => {}, ...o });
    const page = (attrs = '') => { const w = new Window({ url: 'https://explorer.test/validator/' + ALICE }); w.document.body.innerHTML = `<div id="validator-payout-action"${attrs}></div>`; return w.document; };
    const truncData = () => {
        const entries = [];
        for (let era = 1211; era <= 1283; era++) for (let p = 0; p < 7; p++) entries.push({ era, page: p, stakers: 3, amount: null });
        return routeData({ eras: 84, pages: 588, total: null, totalPlanck: null, oldestEra: 1211, expiresInEras: 1, truncated: true, entries });
    };
    test('item 1: a disposed slot paints nothing when its read returns after the page changed', async () => {
        const doc = page();
        let answerA = null;
        const a = slotOn(doc, { read: () => new Promise(r => { answerA = r; }) });
        assert.equal(typeof a.dispose, 'function', 'the slot has no dispose()');
        a.load();
        a.dispose();
        doc.getElementById('validator-payout-action').innerHTML = '<p>page B</p>';
        answerA(routeData());
        await flush();
        assert.equal(norm(doc.getElementById('validator-payout-action').textContent), 'page B', 'validator A\'s answer was painted after the slot was disposed');
        a.paint();
        assert.equal(norm(doc.getElementById('validator-payout-action').textContent), 'page B', 'a disposed slot repainted');
    });
    test('item 1: an answer for another validator is dropped', async () => {
        const doc = page();
        let answer = null;
        const s = slotOn(doc, { read: () => new Promise(r => { answer = r; }) });
        s.load();
        answer(routeData({ validator: BOB }));
        await flush();
        const el = doc.getElementById('validator-payout-action');
        assert.equal(!!el.querySelector('#validator-payout-btn'), false, 'another validator\'s pages are offered on this page');
        assert.equal(norm(el.textContent), 'Payouts Checking payouts');
        // The same validator written another way (the page's own address check says so) is kept.
        const doc2 = page();
        let answer2 = null;
        const s2 = slotOn(doc2, { read: () => new Promise(r => { answer2 = r; }), same: (x, y) => String(x).toLowerCase() === String(y).toLowerCase() });
        s2.load();
        answer2(routeData({ validator: ALICE.toUpperCase() }));
        await flush();
        assert.ok(doc2.getElementById('validator-payout-btn'), 'the same validator was dropped');
    });
    test('item 1: the slot never paints into another validator\'s page slot', async () => {
        const doc = page(` data-validator="${BOB}"`);
        let answer = null;
        const s = slotOn(doc, { read: () => new Promise(r => { answer = r; }) });
        s.load();
        answer(routeData());
        await flush();
        assert.equal(doc.getElementById('validator-payout-action').innerHTML, '', 'validator A painted into validator B\'s slot');
        const mine = page(` data-validator="${ALICE}"`);
        let answerMine = null;
        const m = slotOn(mine, { read: () => new Promise(r => { answerMine = r; }) });
        m.load();
        answerMine(routeData());
        await flush();
        assert.ok(mine.getElementById('validator-payout-btn'), 'the slot of its own page stayed empty');
    });
    test('item 2: the stopped-staking panel says 1 era in the singular', () => {
        const one = view({ data: routeData({ bonded: false, eras: 1, pages: 1, total: 298.5491, oldestEra: 1294, entries: [routeData().entries[4]] }) });
        assert.equal(one.state, 'not-bonded');
        const t = words(html(one));
        assert.ok(!/1 unpaid eras/.test(t), t);
        assert.equal(t, 'This validator stopped staking, so its 1 unpaid era can\'t be paid. Why');
        assert.equal(words(html(view({ data: routeData({ bonded: false }) }))), 'This validator stopped staking, so its 4 unpaid eras can\'t be paid. Why');
    });
    test('item 6: never lost in 0 eras or a negative count: the oldest expires this era', () => {
        for (const x of [0, -1, -3]) {
            const m = html(view({ data: routeData({ expiresInEras: x }) }));
            const chip = shown(m).querySelector('.ui-chip');
            assert.ok(chip, `no chip at ${x}`);
            assert.equal(norm(chip.textContent), 'Oldest expires this era');
            assert.ok(!/lost in (0|-)/.test(words(m)), words(m));
        }
        assert.equal(need('validatorPayoutExpiringText')(1), 'Oldest lost in 1 era');
        assert.equal(need('validatorPayoutExpiringText')(7), 'Oldest lost in 7 eras');
    });
    test('item 6: a cut list: the chip counts the whole, the modal tile only what the modal lists, and the button title says the rest comes next', async () => {
        const v = view({ data: truncData() });
        assert.equal(v.state, 'pay');
        const body = shown(html(v));
        const btn = body.querySelector('#validator-payout-btn');
        assert.equal(norm(btn.textContent), 'Pay out');
        assert.equal(norm(body.querySelector('.ui-chip').textContent), 'Oldest lost in 1 era');
        assert.equal(norm(body.querySelector('.payouts-row-sub').textContent), '84 eras unpaid · Pay out lists the oldest 73 eras first', 'the whole count is not on the row');
        assert.equal(btn.getAttribute('title'), 'Pay out lists the oldest 73 eras first; open it again for the rest.');
        assert.ok(!html(view()).includes('open it again for the rest'), 'the note shows on a list that was not cut');
        const doc = page();
        const opened = [];
        const s = slotOn(doc, { read: async () => truncData(), open: (o) => opened.push(o) });
        await s.load();
        doc.getElementById('validator-payout-btn').click();
        assert.equal(opened.length, 1);
        assert.deepEqual([opened[0].eras, opened[0].pages, opened[0].entries.length], [73, 511, 511], 'the modal tile counts more than the modal lists');
    });
    test('item 4: a validator that stops staking after part 1 was paid is not told Nothing was sent', () => {
        const note = (v, o = {}) => need('validatorPayoutNote')({ index: 2, total: 2, part: null, paid: 0, message: '', gone: [], ...v }, { name: 'Alice', ...o });
        const later = 'Alice stopped staking, so the chain can\'t pay the rest of these rewards. What you already paid out stays paid; nothing more was sent.';
        const fin = note({ phase: 'finished', paid: 1, gone: pages5().slice(3), message: split.payoutNotBondedText(2) });
        assert.deepEqual([fin.text, fin.state, fin.disable], [later, 'error', true]);
        const late = note({ phase: 'stopped', paid: 1, gone: pages5().slice(3), message: `${split.payoutNotBondedText(2)} Nothing was sent.` });
        assert.deepEqual([late.text, late.state], [later, 'error']);
        assert.equal(note({ phase: 'stopped', paid: 0, gone: pages5(), message: 'x' }).text, 'Alice stopped staking, so the chain can\'t pay these rewards. Nothing was sent.');
    });
    test('item 4: eras dropped because they expired are not described as paid by another account', () => {
        const note = (o) => need('validatorPayoutNote')({ phase: 'finished', index: 1, total: 1, part: null, paid: 0, message: '', gone: [] }, { name: 'Alice', ...o });
        const all = note({ expired: 5, listed: 5 });
        assert.equal(all.text, 'These rewards expired before anyone paid them out; the chain no longer pays them. Nothing to sign.');
        assert.equal(all.nothingLeft, false, 'the slot is told every era is paid');
        const some = note({ expired: 2, listed: 5 });
        assert.equal(some.text, 'Some of these rewards expired and the rest were paid out by another account. Nothing to sign.');
        assert.equal(note({ expired: 0, listed: 5 }).text, 'These rewards were paid out a moment ago by another account. Nothing to sign.');
        assert.equal(note({}).nothingLeft, true);
    });
    test('item 4: the hooks count what the fresh read dropped because it expired', async () => {
        const st = stubChain();
        st.api.query.staking.currentEra = async () => ({ isSome: true, unwrap: () => ({ toString: () => '1376' }) });   // keeps era 1292 and later
        const h = need('validatorPayoutHooks')({ api: () => st.api, signer: BOB, listed: () => pages5(), split, batch: st.batch, max: 30 });
        assert.equal(typeof h.dropped, 'function', 'the hooks do not say what expired');
        await h.recompute();
        assert.deepEqual(h.dropped(), { expired: 2, listed: 5 });
        st.api.query.staking.currentEra = async () => { throw new Error('rpc down'); };
        const h2 = need('validatorPayoutHooks')({ api: () => st.api, signer: BOB, listed: () => pages5(), split, batch: st.batch, max: 30 });
        await h2.recompute().catch(() => {});
        assert.equal(h2.dropped().expired, 0, 'a failed era read counts as expired');
    });
});

describe('the module (spec 5.15)', () => {
    test('lib/validator-payout.js exists and has no imports', () => {
        assert.ok(SRC.length > 0, 'lib/validator-payout.js does not exist');
        assert.ok(!/^\s*import\s/m.test(SRC) && !/\bimport\(/.test(SRC) && !/\brequire\(/.test(SRC), 'lib/validator-payout.js imports something');
    });
    test('no dash characters in the new texts', () => {
        assert.ok(SRC.length > 0);
        assert.ok(!/[\u2013\u2014]/.test(SRC), 'an en or em dash in lib/validator-payout.js');
    });
});

test('the note of a stop: rewards that cannot be paid are an error, also when the stop was neutral', () => {
    const v = { phase: 'stopped', message: 'Cancelled.', neutral: true, paid: 0 };
    assert.equal(need('validatorPayoutNote')({ ...v, gone: [] }, { name: 'Alice' }).state, 'note');
    const n = need('validatorPayoutNote')({ ...v, gone: [{ era: 1 }] }, { name: 'Alice' });
    assert.deepEqual([n.state, n.disable, n.text === v.message], ['error', true, false]);
});
