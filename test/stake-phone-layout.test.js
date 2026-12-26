// The advanced stake card at phone widths. Happy DOM checks the cascade, not pixel layout: below 900px the card is one
// flex column inside a 96vh cap, so every item must keep its own height (flex-shrink 0). Shrunk to fit, the pickers fall
// to a few pixels and their rows spill over the search, the filters and What you will sign.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { filterBarHtml } from '../lib/stake-picker-view.js';
import { rewardsHtml } from '../lib/stake-advanced-view.js';
import { DEFAULT_FILTERS } from '../lib/stake-filters.js';
import { escapeHtml } from '../lib/html-escape.js';
import { parseRules } from './helpers/css-rules.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

function advancedStakeCard(t, width) {
    const window = new Window({ width, height: 844, settings: {
        disableJavaScriptEvaluation: true,
        disableJavaScriptFileLoading: true,
        disableCSSFileLoading: true
    } });
    t.after(() => window.happyDOM.close());
    const { document } = window;
    document.write(html);
    const style = document.createElement('style');
    style.textContent = css;
    document.head.append(style);
    document.querySelector('#stake-modal').style.display = 'flex';
    const body = document.querySelector('#stake-modal .stake-modal-body');
    body.classList.replace('is-simple', 'is-advanced');
    body.querySelectorAll('[data-stake-view="advanced"]').forEach(e => e.removeAttribute('hidden'));
    for (const id of ['stake-rewards', 'stake-sign']) body.querySelector(`#${id}`).append(document.createElement('p'));
    return { body, style: element => window.getComputedStyle(element) };
}

const columnItems = ['.stake-row', '#stake-rewards', '#stake-selection', '.stake-search-row', '#stake-filter-bar', '.stake-picker-all', '#stake-sign'];

for (const width of [320, 390, 430, 600, 720, 844]) {
    test(`stake card items keep their height in the phone column at ${width}px`, t => {
        const { body, style } = advancedStakeCard(t, width);
        assert.equal(style(body).display, 'flex');
        assert.equal(style(body).flexDirection, 'column');
        for (const selector of columnItems) {
            const item = body.querySelector(selector);
            assert.ok(item, `${selector}: missing from the stake card`);
            assert.equal(style(item).getPropertyValue('flex-shrink'), '0', `${selector}: shrinks inside the 96vh card, so its content spills over the next section`);
        }
    });
}

test('the two column stake card from 900px keeps its grid', t => {
    const { body, style } = advancedStakeCard(t, 1200);
    assert.equal(style(body).display, 'grid');
});

// Touch sizes: under 900px everything a finger presses in Advanced is at least 44 by 44, from 900px at least 24. The pixels
// are measured in test/stake-advanced-browser.test.js; here the rules are held where no browser is installed.
const px = (v) => parseFloat(v) || 0;
function withControls(t, width) {
    const c = advancedStakeCard(t, width);
    c.body.querySelector('#stake-filter-bar').innerHTML = filterBarHtml(DEFAULT_FILTERS, { esc: escapeHtml, open: true, helpIcon: () => '<a href="#" class="help-inline-icon"></a>' });
    c.body.querySelector('#stake-rewards').innerHTML = rewardsHtml({ enabled: true, current: 'staked', account: '' }, escapeHtml);
    c.body.querySelector('#stake-selected-list').innerHTML = '<button type="button" class="stake-val-remove">x</button>';
    c.body.querySelector('#stake-validator-list').innerHTML = '<button type="button" class="stake-val-add">+</button>';
    return c;
}
const PRESSED = ['.stake-seg-btn', '.stake-chip', '.stake-filter-bar select', '.stake-filter-bar input[type="range"]', '.stake-filter-bar input[type="number"]', '#stake-clear-btn',
    '.stake-val-add', '.stake-val-remove', '.stake-why', '.stake-filter-bar .help-inline-icon', '.stake-f-check', '.stake-payee-opt', '.stake-filter-more > summary'];
for (const [width, least] of [[320, 44], [375, 44], [768, 44], [899, 44], [900, 24], [1280, 24]]) {
    test(`everything that is pressed in Advanced is at least ${least} px at ${width}`, t => {
        const { body, style } = withControls(t, width);
        for (const s of PRESSED) {
            const all = Array.from(body.querySelectorAll(s));
            assert.ok(all.length, `${s}: missing`);
            for (const e of all) {
                const d = style(e);
                assert.ok(Math.max(px(d.minHeight), px(d.height)) >= least, `${s}: height ${d.height || '-'}, min-height ${d.minHeight || '-'}`);
                if (/why|help|val-|clear/.test(s)) assert.ok(Math.max(px(d.minWidth), px(d.width)) >= least, `${s}: width ${d.width || '-'}, min-width ${d.minWidth || '-'}`);
            }
        }
    });
}
test('a filter is one row: 44 px, the rest, 44 px', t => {
    const { body, style } = withControls(t, 320);
    const rows = Array.from(body.querySelectorAll('.stake-filter-grid > *'));
    assert.equal(rows.length, 10, 'nine filters and Past return over');
    for (const r of rows) {
        assert.match(style(r).gridTemplateColumns, /^44px (minmax\(0(px)?, ?1fr\)|1fr) 44px$/, r.outerHTML.slice(0, 80));
        assert.deepEqual(Array.from(r.children).map(e => e.tagName + (e.classList.contains('stake-why') ? '.why' : '')), ['LABEL', 'SPAN.why']);
    }
});
test('ranges, checkboxes and radios in the card are violet, not pink', () => {
    const accents = parseRules(css).filter(r => r.decls['accent-color'] && r.selectors.some(s => /stake-/.test(s)));
    assert.ok(accents.length);
    for (const r of accents) assert.equal(r.decls['accent-color'], 'var(--accent-violet)', r.selectors.join());
    const covered = accents.flatMap(r => r.selectors).join(' ');
    for (const s of ['range', 'check', 'payee']) assert.ok(covered.includes(s), `${s} has no rule`);
});
test('the foot of Advanced is one row from 900px: the fee, the review link, the button', t => {
    const { body, style } = advancedStakeCard(t, 1200);
    const foot = style(body.querySelector('.stake-foot'));
    assert.deepEqual([foot.display, foot.flexDirection, foot.flexWrap], ['flex', 'row', 'wrap']);
    const order = (s) => Number(style(body.querySelector(s)).order) || 0;
    assert.ok(order('#stake-fee') < order('#stake-review-link') && order('#stake-review-link') < order('#submit-stake-tx-btn'));
    assert.ok(order('#stake-modal-error') < order('#stake-fee') && order('#submit-stake-tx-btn') < order('#stake-primary-reason'));
});
