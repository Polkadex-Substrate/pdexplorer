// #198 Payouts health in script.js: the Validators column (4.4) and the line on the validator page (4.5).
// script.js is a browser bundle with no export surface, so, as elsewhere in this suite, the words and the markup
// are tested in lib/payout-health.js (test/payout-health.test.js) and these checks pin that script.js draws them
// through it. Acceptance 4.8.4 and 4.8.5.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readRepo, stripComments, bodyOf, assertOrder } from './helpers/source.js';
import { tableWorld } from './helpers/table-world.js';

const script = stripComments(readRepo('script.js', import.meta.url));
const styles = readRepo('styles.css', import.meta.url);

describe('the Validators table', () => {
    const fn = bodyOf(script, 'renderValidators');
    const col = fn.slice(fn.indexOf("key: 'payouts'"));

    test('a new last column labelled Payouts, with the header tooltip', () => {
        assert.ok(fn.includes("key: 'payouts'"), 'the column exists');
        assert.match(col, /^key: 'payouts', label: PAYOUTS_LABEL, title: PAYOUTS_HEADER_TITLE/);
        const keys = [...fn.matchAll(/key: ([A-Z_]+|'[a-zA-Z]+')/g)].map(m => m[1]);
        assert.equal(keys[keys.length - 1], "'payouts'", 'the last column');
    });
    test('sort: the payouts comparator, directional so No data yet stays last', () => {
        assert.match(col, /sort: comparePayouts, directional: true/);
    });
    test('filter: a select with the four options, matched on the derived state', () => {
        assert.match(col, /filter: \{ type: 'select', options: PAYOUT_FILTER_OPTIONS, derive: payoutFilterTag \}/);
    });
    test('the cell is drawn by lib/payout-health.js', () => {
        assert.match(col, /format: row => payoutCellHtml\(row\.payouts, stakingEscapeHtml\)/);
    });
    test('makeTable writes a column title on its header cell', () => {
        // Amended 2026-12-24 (nav pages spec 1.3): the heading is drawn by lib/table-parts.js, so the REAL table is read.
        const w = tableWorld();
        w.table({ rows: [], columns: [{ key: 'payouts', label: 'Payouts', title: 'Paid "on time"', sort: () => 0 }, { key: 'b', label: 'B' }] });
        assert.deepEqual(w.qa('th').map(th => th.getAttribute('title')), ['Paid "on time"', null]);
    });
    test('the imports come from lib/payout-health.js', () => {
        assert.match(script, /import \{[^}]*comparePayouts[^}]*\} from '\.\/lib\/payout-health\.js';/);
        for (const n of ['PAYOUTS_LABEL', 'PAYOUTS_HEADER_TITLE', 'PAYOUT_FILTER_OPTIONS', 'payoutFilterTag', 'payoutCellHtml', 'payoutLineHtml']) {
            assert.match(script, new RegExp(`import \\{[^}]*\\b${n}\\b[^}]*\\} from '\\./lib/payout-health\\.js';`), n);
        }
    });
    test('at 640 px and below the second line is hidden; the chip stays', () => {
        assert.match(styles, /@media \(max-width: 640px\) \{\s*\.payouts-detail \{ display: none; \}\s*\}/);
    });
});

describe('the validator page', () => {
    const fn = bodyOf(script, 'fetchValidatorDetails');
    test('one line directly under the page header, above the commission warning', () => {
        assert.match(fn, /\$\{payoutLineHtml\(data\.payouts, stakingEscapeHtml\)\}/);
        assertOrder(assert, fn, 'data-close-detail="validators"', 'payoutLineHtml(data.payouts', 'under the page header');
        assertOrder(assert, fn, 'payoutLineHtml(data.payouts', '${commissionWarning}', 'above the commission warning');
        assertOrder(assert, fn, 'payoutLineHtml(data.payouts', '<strong>Validator:</strong>', 'the first line of the body');
    });
});

test('script.js stays under 15,000 lines', () => {
    assert.ok(readRepo('script.js', import.meta.url).split('\n').length < 15000);
});
