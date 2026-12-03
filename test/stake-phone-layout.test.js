// The advanced stake card at phone widths. Happy DOM checks the cascade, not pixel layout: below 900px the card is one
// flex column inside a 96vh cap, so every item must keep its own height (flex-shrink 0). Shrunk to fit, the pickers fall
// to a few pixels and their rows spill over the search, the filters and What you will sign.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';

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
