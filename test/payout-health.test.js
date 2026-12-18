// #198 Payouts health: the pure part (lib/payout-health.js). Spec: cto-team/design/payouts-197-199-spec.md
// section 4 (4.2 definitions, 4.3 states, 4.4 table, 4.5 page line, 4.6 API object; acceptance 4.8.1, 4.8.4, 4.8.5).
//
// Every number here is made up for the test; no address belongs to anyone.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    UNPAID_SHOW, UNPAID_BEHIND, EXPIRING_ERAS, LAG_PROMPT, LAG_SLOW, MIN_PAID_ERAS, WINDOW_ERAS, FRESH_MS,
    lagEras, medianUpper, eraOfBlock, buildHealthRow, isHealthFresh, payoutsView, payoutsHealthMeta, withPayoutHealth,
    payoutsForAddress, payoutObservation, payoutPageSentence, comparePayouts, payoutFilterTag, PAYOUT_FILTER_OPTIONS,
    PAYOUTS_LABEL, PAYOUTS_HEADER_TITLE, PAYOUTS_HELP_LINK, payoutCellHtml, payoutLineHtml
} from '../lib/payout-health.js';
import { escapeHtml } from '../lib/html-escape.js';

const NOW = 1_797_580_800_000;
const CUR = 1295;          // currentEra in these tests (activeEra the same)
// An entry for the kv row: median lag l, paid eras p, unpaid eras u, oldest unpaid era o.
const E = (l, p, u = 0, o = null) => ({ l, p, u, o });
const view = (entry, { fresh = true, currentEra = CUR } = {}) => payoutsView(entry, { currentEra, fresh });
// An oldest unpaid era that expires in x eras: x = o + 85 - currentEra.
const oFor = (x) => x - 85 + CUR;

describe('the module is pure and the thresholds are the spec ones', () => {
    test('no import in lib/payout-health.js', () => {
        const src = readFileSync(new URL('../lib/payout-health.js', import.meta.url), 'utf8');
        assert.ok(!/^\s*import\s/m.test(src), 'lib/payout-health.js must not import anything');
        assert.ok(!/\brequire\(/.test(src));
    });
    test('constants', () => {
        assert.equal(UNPAID_SHOW, 2);
        assert.equal(UNPAID_BEHIND, 3);
        assert.equal(EXPIRING_ERAS, 7);
        assert.equal(LAG_PROMPT, 1);
        assert.equal(LAG_SLOW, 8);
        assert.equal(MIN_PAID_ERAS, 3);
        assert.equal(WINDOW_ERAS, 30);
        assert.equal(FRESH_MS, 2 * 60 * 60 * 1000);
    });
});

describe('4.2 lag, median and the era of a block', () => {
    test('lag of a paid era is paid_era - era; 1 is the earliest', () => {
        assert.equal(lagEras(100, 101), 1);
        assert.equal(lagEras(100, 104), 4);
        assert.equal(lagEras(100, null), null);
    });
    test('a lag below 1 is dropped: it never reaches the median', () => {
        assert.equal(lagEras(100, 100), null);
        assert.equal(lagEras(100, 99), null);
        const row = buildHealthRow({
            lagRows: [{ validator: 'V1', era: 70, paidEra: 70 }, { validator: 'V1', era: 71, paidEra: 60 }, { validator: 'V1', era: 72, paidEra: 73 },
                { validator: 'V1', era: 73, paidEra: 74 }, { validator: 'V1', era: 74, paidEra: 75 }],
            activeEra: 100, currentEra: 100, backfillComplete: true, now: 5
        });
        assert.equal(row.validators.V1.p, 3, 'only the three lags of 1 count');
        assert.equal(row.validators.V1.l, 1);
    });
    test('median: the upper middle value for an even count, null for nothing', () => {
        assert.equal(medianUpper([3]), 3);
        assert.equal(medianUpper([1, 2, 3]), 2);
        assert.equal(medianUpper([4, 1, 3, 2]), 3, 'even count: upper middle');
        assert.equal(medianUpper([1, 1, 9, 9]), 9);
        assert.equal(medianUpper([]), null);
    });
    test('the era of a block is 1 plus the highest era whose EraPaid block is at or below it', () => {
        const bounds = [{ era: 10, endBlock: 1000 }, { era: 11, endBlock: 2000 }, { era: 12, endBlock: 3000 }];
        assert.equal(eraOfBlock(1500, bounds), 11);
        assert.equal(eraOfBlock(2000, bounds), 12, 'the EraPaid block itself is the first block of the next era');
        assert.equal(eraOfBlock(2001, bounds), 12);
        assert.equal(eraOfBlock(999, bounds), null, 'no known end below: unknown');
    });
});

describe('buildHealthRow: the one kv row', () => {
    const lagRows = [];
    // V1: paid one era late for every era 1270..1294 except 1280 (paid 3 late)
    for (let e = 1270; e <= 1294; e++) lagRows.push({ validator: 'V1', era: e, paidEra: e === 1280 ? e + 3 : e + 1 });
    // V2: two paid eras in the window, one outside (1264 < 1295 - 30), one with an unknown paid era
    lagRows.push({ validator: 'V2', era: 1290, paidEra: 1292 }, { validator: 'V2', era: 1291, paidEra: 1293 }, { validator: 'V2', era: 1264, paidEra: 1265 }, { validator: 'V2', era: 1293, paidEra: null });
    const unpaid = [{ validator: 'V1', u: 1, o: 1294 }, { validator: 'V3', u: 4, o: 1291 }];
    const row = buildHealthRow({ lagRows, unpaid, activeEra: 1295, currentEra: 1295, backfillComplete: true, now: NOW });

    test('shape', () => {
        assert.equal(row.updatedAt, NOW);
        assert.equal(row.activeEra, 1295);
        assert.equal(row.currentEra, 1295);
        assert.equal(row.windowEras, 30);
        assert.equal(row.backfillComplete, true);
    });
    test('median lag and paid eras counted over the window only, unknown paid eras left out', () => {
        assert.deepEqual(row.validators.V1, { l: 1, p: 25, u: 1, o: 1294 });
        assert.deepEqual(row.validators.V2, { l: null, p: 2, u: 0, o: null }, 'two paid eras (under 3: no median), and the window starts at activeEra - 30 (1265)');
    });
    test('a validator with only unpaid rows has an entry', () => {
        assert.deepEqual(row.validators.V3, { l: null, p: 0, u: 4, o: 1291 });
    });
    test('the median needs 3 paid eras', () => {
        const r = buildHealthRow({ lagRows: [{ validator: 'A', era: 1290, paidEra: 1291 }, { validator: 'A', era: 1291, paidEra: 1292 }], unpaid: [], activeEra: 1295, currentEra: 1295, backfillComplete: true, now: NOW });
        assert.equal(r.validators.A.l, null);
        assert.equal(r.validators.A.p, 2);
        const r3 = buildHealthRow({ lagRows: [1290, 1291, 1292].map(e => ({ validator: 'A', era: e, paidEra: e + 2 })), unpaid: [], activeEra: 1295, currentEra: 1295, backfillComplete: true, now: NOW });
        assert.equal(r3.validators.A.l, 2);
        assert.equal(r3.validators.A.p, 3);
    });
});

describe('freshness and the payoutsHealth meta', () => {
    const row = { updatedAt: NOW, activeEra: 1295, currentEra: 1295, windowEras: 30, backfillComplete: true, validators: {} };
    test('fresh: backfillComplete and updatedAt within 2 hours', () => {
        assert.equal(isHealthFresh(row, NOW + FRESH_MS), true);
        assert.equal(isHealthFresh(row, NOW + FRESH_MS + 1), false);
        assert.equal(isHealthFresh({ ...row, backfillComplete: false }, NOW), false);
        assert.equal(isHealthFresh(null, NOW), false);
    });
    test('meta', () => {
        assert.deepEqual(payoutsHealthMeta(row, NOW), { windowEras: 30, activeEra: 1295, updatedAt: NOW, fresh: true });
        assert.deepEqual(payoutsHealthMeta(null, NOW), { windowEras: 30, activeEra: null, updatedAt: null, fresh: false });
    });
});

describe('4.3 states, first match wins, at their boundaries', () => {
    test('1: not fresh, or no entry: none, "No data yet", quiet', () => {
        for (const v of [view(E(1, 20, 5, oFor(3)), { fresh: false }), view(null), view(undefined)]) {
            assert.equal(v.state, 'none');
            assert.equal(v.tone, 'quiet');
            assert.equal(v.label, 'No data yet');
            assert.equal(v.detail, null);
            assert.equal(v.title, 'Not enough paid eras in the last 30 to say. A new validator shows this for its first eras.');
        }
        const nf = view(E(1, 20, 5, oFor(3)), { fresh: false });
        assert.equal(nf.medianLagEras, null, 'numbers are null when not fresh');
        assert.equal(nf.unpaidEras, null);
    });
    test('2: u >= 2 and x <= 7: expiring, red', () => {
        const v = view(E(1, 20, 2, oFor(7)));
        assert.equal(v.state, 'expiring');
        assert.equal(v.tone, 'error');
        assert.equal(v.label, '2 eras unpaid');
        assert.equal(v.detail, 'Oldest expires in 7 eras');
        assert.equal(v.expiresInEras, 7);
        assert.equal(v.title, `2 completed eras have rewards that are not paid out yet. The oldest is era ${oFor(7)} and is lost in 7 eras. Anyone can pay them out.`);
        const one = view(E(1, 20, 3, oFor(1)));
        assert.equal(one.state, 'expiring');
        assert.equal(one.detail, 'Oldest expires in 1 era');
        assert.equal(one.title, `3 completed eras have rewards that are not paid out yet. The oldest is era ${oFor(1)} and is lost in 1 era. Anyone can pay them out.`);
        assert.notEqual(view(E(1, 20, 2, oFor(8))).state, 'expiring', 'x 8 is not expiring');
        assert.notEqual(view(E(1, 20, 1, oFor(2))).state, 'expiring', 'u 1 is never shown');
    });
    test('3: u >= 3: behind, amber, second line from the lag', () => {
        const v = view(E(1, 26, 4, 1291));
        assert.equal(v.state, 'behind');
        assert.equal(v.tone, 'wait');
        assert.equal(v.label, '4 eras unpaid');
        assert.equal(v.detail, 'Usually pays within 1 era');
        assert.equal(v.title, '4 completed eras have rewards that are not paid out yet. The oldest is era 1291 and is lost in 81 eras. Anyone can pay them out.');
        assert.equal(view(E(5, 26, 3, 1291)).detail, 'Usually pays in about 5 eras');
        assert.equal(view(E(null, 1, 3, 1291)).detail, null, 'no line when l is null');
        assert.equal(view(E(null, 1, 3, 1291)).state, 'behind');
        assert.notEqual(view(E(1, 26, 2, oFor(8))).state, 'behind', 'u 2 is not behind');
    });
    test('the API object matches the spec example', () => {
        assert.deepEqual(view(E(1, 26, 4, 1291)), {
            state: 'behind', medianLagEras: 1, paidEras: 26, unpaidEras: 4, oldestUnpaidEra: 1291,
            expiresInEras: 81, tone: 'wait', label: '4 eras unpaid', detail: 'Usually pays within 1 era',
            title: '4 completed eras have rewards that are not paid out yet. The oldest is era 1291 and is lost in 81 eras. Anyone can pay them out.'
        });
    });
    test('4: l null (2 paid eras): none', () => {
        const v = view(E(null, 2, 2, oFor(20)));
        assert.equal(v.state, 'none');
        assert.equal(v.label, 'No data yet');
        assert.equal(v.paidEras, 2);
    });
    test('5: l <= 1: prompt, green; "2 eras unpaid" only when u is 2', () => {
        const v = view(E(1, 3, 0));
        assert.equal(v.state, 'prompt');
        assert.equal(v.tone, 'positive');
        assert.equal(v.label, 'Pays within 1 era');
        assert.equal(v.detail, null);
        assert.equal(v.title, 'Over the last 30 eras its rewards were usually paid in the era after they were earned. 3 paid eras counted.');
        assert.equal(view(E(1, 3, 1, oFor(80))).detail, null, 'one unpaid era is never shown');
        assert.equal(view(E(1, 3, 2, oFor(80))).detail, '2 eras unpaid');
    });
    test('6: l 2 to 7: steady, neutral', () => {
        for (const l of [2, 7]) {
            const v = view(E(l, 20, 2, oFor(30)));
            assert.equal(v.state, 'steady');
            assert.equal(v.tone, 'neutral');
            assert.equal(v.label, `Pays in about ${l} eras`);
            assert.equal(v.detail, '2 eras unpaid');
            assert.equal(v.title, `Over the last 30 eras its rewards were usually paid about ${l} eras after they were earned. 20 paid eras counted.`);
        }
    });
    test('7: l >= 8: slow, amber', () => {
        const v = view(E(8, 20, 0));
        assert.equal(v.state, 'slow');
        assert.equal(v.tone, 'wait');
        assert.equal(v.label, 'Pays in about 8 eras');
        assert.equal(v.detail, null);
        assert.equal(v.title, 'Over the last 30 eras its rewards were usually paid about 8 eras after they were earned. 20 paid eras counted.');
    });
});

describe('4.6 the API enrichment', () => {
    const row = { updatedAt: NOW, activeEra: 1295, currentEra: 1295, windowEras: 30, backfillComplete: true, validators: { V1: E(1, 26, 4, 1291), V2: E(3, 10, 0, null) } };
    test('every validator gains payouts and the payload gains payoutsHealth', () => {
        const out = withPayoutHealth([{ address: 'V1', name: 'a' }, { address: 'V2' }, { address: 'V9' }], row, { now: NOW });
        assert.equal(out.validators[0].name, 'a');
        assert.equal(out.validators[0].payouts.state, 'behind');
        assert.equal(out.validators[1].payouts.state, 'steady');
        assert.equal(out.validators[2].payouts.state, 'none');
        assert.deepEqual(out.payoutsHealth, { windowEras: 30, activeEra: 1295, updatedAt: NOW, fresh: true });
    });
    test('not fresh: state none for every validator and fresh false', () => {
        const out = withPayoutHealth([{ address: 'V1' }, { address: 'V2' }], row, { now: NOW + FRESH_MS + 1 });
        assert.deepEqual(out.validators.map(v => v.payouts.state), ['none', 'none']);
        assert.equal(out.payoutsHealth.fresh, false);
        const none = withPayoutHealth([{ address: 'V1' }], null, { now: NOW });
        assert.equal(none.validators[0].payouts.state, 'none');
        assert.equal(none.payoutsHealth.fresh, false);
    });
    test('one address (the validator page)', () => {
        assert.equal(payoutsForAddress(row, 'V1', NOW).state, 'behind');
        assert.equal(payoutsForAddress(row, 'V9', NOW).state, 'none');
    });
    test('the alert observation: the numbers when fresh, nulls when not, 0 for a validator with no entry', () => {
        assert.deepEqual(payoutObservation(row, 'V1', NOW), { unpaidEras: 4, oldestUnpaidEra: 1291, expiresInEras: 81 });
        assert.deepEqual(payoutObservation(row, 'V9', NOW), { unpaidEras: 0, oldestUnpaidEra: null, expiresInEras: null });
        assert.deepEqual(payoutObservation(row, 'V1', NOW + FRESH_MS + 1), { unpaidEras: null, oldestUnpaidEra: null, expiresInEras: null });
        assert.deepEqual(payoutObservation(null, 'V1', NOW), { unpaidEras: null, oldestUnpaidEra: null, expiresInEras: null });
    });
});

describe('4.5 the validator page sentence', () => {
    test('each state', () => {
        assert.equal(payoutPageSentence(view(E(1, 20))), 'Rewards are usually paid in the era after they are earned.');
        assert.equal(payoutPageSentence(view(E(4, 20))), 'Rewards are usually paid about 4 eras after they are earned.');
        assert.equal(payoutPageSentence(view(E(9, 20))), 'Rewards are usually paid about 9 eras after they are earned.');
        assert.equal(payoutPageSentence(view(E(1, 20, 4, 1291))), '4 completed eras are not paid out yet. The oldest is era 1291.');
        assert.equal(payoutPageSentence(view(E(1, 20, 3, oFor(5)))), `3 completed eras are not paid out yet. The oldest, era ${oFor(5)}, is lost in 5 eras.`);
        assert.equal(payoutPageSentence(view(E(1, 20, 3, oFor(1)))), `3 completed eras are not paid out yet. The oldest, era ${oFor(1)}, is lost in 1 era.`);
        assert.equal(payoutPageSentence(view(null)), 'Not enough paid eras yet to say how quickly this validator\'s rewards are paid.');
    });
    test('the line: label, chip, sentence and the help link; nothing when the field is absent', () => {
        const html = payoutLineHtml(view(E(1, 20, 4, 1291)), escapeHtml);
        assert.match(html, /Payouts/);
        assert.match(html, /class="ui-chip is-wait"/);
        assert.match(html, /bx-time-five/);
        assert.ok(html.includes('4 eras unpaid'));
        assert.ok(html.includes('4 completed eras are not paid out yet. The oldest is era 1291.'));
        assert.ok(html.includes(`href="${PAYOUTS_HELP_LINK}"`));
        assert.equal(PAYOUTS_HELP_LINK, '/help/claiming-rewards');
        assert.ok(html.includes('>How payouts work</a>'));
        assert.ok(!/style=/.test(html), 'no inline style');
        for (const [entry, cls] of [[E(1, 20), 'is-positive'], [E(4, 20), 'is-neutral'], [E(9, 20), 'is-wait'], [E(1, 20, 3, oFor(5)), 'is-error']]) {
            const p = view(entry);
            const line = payoutLineHtml(p, escapeHtml);
            assert.ok(line.includes(`class="ui-chip ${cls}"`), line);
            assert.ok(line.includes(escapeHtml(payoutPageSentence(p))), line);
        }
        const none = payoutLineHtml(view(null), escapeHtml);
        assert.match(none, /class="ui-quiet"[^>]*>No data yet/);
        assert.ok(none.includes('Not enough paid eras yet to say how quickly this validator&#39;s rewards are paid.'));
        assert.equal(payoutLineHtml(undefined, escapeHtml), '');
        assert.equal(payoutLineHtml(null, escapeHtml), '');
    });
});

describe('4.4 the Validators column', () => {
    test('label and header tooltip', () => {
        assert.equal(PAYOUTS_LABEL, 'Payouts');
        assert.equal(PAYOUTS_HEADER_TITLE, 'How quickly this validator\'s rewards get paid out. Rewards are not paid automatically: someone has to send a payout for each era, and rewards unpaid for 84 eras are lost. Based on the last 30 eras. A payout sent by anyone counts.');
    });
    test('the cell: one chip with its tone class, icon and title, the optional quiet second line', () => {
        const cases = [
            [E(1, 20), 'is-positive', 'bx-check', 'Pays within 1 era'],
            [E(4, 20), 'is-neutral', 'bx-calendar', 'Pays in about 4 eras'],
            [E(9, 20), 'is-wait', 'bx-time-five', 'Pays in about 9 eras'],
            [E(1, 20, 4, 1291), 'is-wait', 'bx-time-five', '4 eras unpaid'],
            [E(1, 20, 3, oFor(5)), 'is-error', 'bx-error-circle', '3 eras unpaid']
        ];
        for (const [entry, cls, ic, word] of cases) {
            const p = view(entry);
            const html = payoutCellHtml(p, escapeHtml);
            assert.ok(html.includes(`class="ui-chip ${cls}"`), html);
            assert.ok(html.includes(`bx ${ic}`), html);
            assert.ok(html.includes(word), html);
            assert.ok(html.includes(`title="${escapeHtml(p.title)}"`), html);
            assert.ok(!/style=/.test(html));
            if (p.detail) assert.ok(html.includes(`class="ui-caption payouts-detail">${escapeHtml(p.detail)}<`), html);
            else assert.ok(!html.includes('payouts-detail'));
        }
        const none = payoutCellHtml(view(null), escapeHtml);
        assert.ok(!none.includes('ui-chip'), 'none has no chip');
        assert.match(none, /class="ui-quiet"[^>]*>No data yet</);
        assert.match(payoutCellHtml(undefined, escapeHtml), /No data yet/, 'a list without the field shows no data');
    });
    test('sort: best first on the first click, No data yet last in both directions', () => {
        const rows = [
            { address: 'n1', payouts: view(null) },
            { address: 'e1', payouts: view(E(1, 20, 4, oFor(3))) },     // expiring u4 x3
            { address: 'e2', payouts: view(E(1, 20, 2, oFor(6))) },     // expiring u2 x6
            { address: 'e3', payouts: view(E(1, 20, 2, oFor(2))) },     // expiring u2 x2
            { address: 'b1', payouts: view(E(1, 20, 5, oFor(40))) },    // behind u5
            { address: 'b2', payouts: view(E(1, 20, 3, oFor(60))) },    // behind u3 x60
            { address: 'b3', payouts: view(E(1, 20, 3, oFor(20))) },    // behind u3 x20
            { address: 's1', payouts: view(E(9, 20)) },                 // slow l9
            { address: 's2', payouts: view(E(8, 20, 2, oFor(50))) },    // slow l8 u2
            { address: 's3', payouts: view(E(8, 20)) },                 // slow l8 u0
            { address: 't1', payouts: view(E(3, 20)) },                 // steady l3
            { address: 't2', payouts: view(E(2, 20, 2, oFor(50))) },    // steady l2 u2
            { address: 'p1', payouts: view(E(1, 20, 2, oFor(50))) },    // prompt u2
            { address: 'p2', payouts: view(E(1, 20)) },                 // prompt u0
            { address: 'n2' }                                           // no field at all
        ];
        const asc = rows.slice().sort((a, b) => comparePayouts(a, b, 'asc')).map(r => r.address);
        assert.deepEqual(asc, ['p2', 'p1', 't2', 't1', 's3', 's2', 's1', 'b2', 'b3', 'b1', 'e2', 'e3', 'e1', 'n1', 'n2']);
        const desc = rows.slice().sort((a, b) => comparePayouts(a, b, 'desc')).map(r => r.address);
        assert.deepEqual(desc, ['e1', 'e3', 'e2', 'b1', 'b3', 'b2', 's1', 's2', 's3', 't1', 't2', 'p1', 'p2', 'n1', 'n2']);
    });
    test('filter: the four options and what each row matches', () => {
        assert.deepEqual(PAYOUT_FILTER_OPTIONS, [
            { value: 'prompt', label: 'Pays within 1 era' },
            { value: 'later', label: 'Pays later' },
            { value: 'unpaid', label: 'Eras unpaid' },
            { value: 'none', label: 'No data yet' }
        ]);
        assert.equal(payoutFilterTag({ payouts: view(E(1, 20)) }), 'prompt');
        assert.equal(payoutFilterTag({ payouts: view(E(4, 20)) }), 'later');
        assert.equal(payoutFilterTag({ payouts: view(E(9, 20)) }), 'later');
        assert.equal(payoutFilterTag({ payouts: view(E(1, 20, 4, 1291)) }), 'unpaid');
        assert.equal(payoutFilterTag({ payouts: view(E(1, 20, 3, oFor(2))) }), 'unpaid');
        assert.equal(payoutFilterTag({ payouts: view(null) }), 'none');
        assert.equal(payoutFilterTag({}), 'none');
    });
    test('no dash characters in any text the module renders', () => {
        const src = readFileSync(new URL('../lib/payout-health.js', import.meta.url), 'utf8');
        assert.ok(!/[\u2013\u2014]/.test(src));
    });
});
