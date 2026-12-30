// The withdrawal of finished unstaking has one name wherever a person reads it: the row on My Account, the Unstake dialog, the
// status card after an unstake and the help article. Before, the dialog and the card had names of their own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readRepo } from './helpers/source.js';
import { successCopy } from '../lib/tx-status.js';
import { lockActionSpec } from '../lib/lock-actions.js';
import { HELP_TOPICS } from '../lib/help-topics.js';

const NAME = 'Withdraw unstaked PDEX';
const read = (file) => readRepo(file, import.meta.url);

test('the row on My Account and the card after an unstake use the name', () => {
    const w = { signer: 'A', stash: 'A', withdrawable: '1000000000000', spans: 0 };
    assert.equal(lockActionSpec('withdraw', { actions: { withdraw: w } }, 'A', { connected: 'A', isSame: (a, b) => a === b }).label, NAME);
    assert.match(successCopy('staking.unbond', { amount: '50', unbondingText: '28 days' }).next, new RegExp(`press ${NAME}\\. `));
});

test('the Unstake dialog: the button as drawn, at the press and after a failure, and the transaction it sends', () => {
    assert.match(read('index.html'), new RegExp(`<button[^>]*id="submit-withdraw-tx-btn"[^>]*>${NAME}</button>`));
    const script = read('script.js');
    assert.ok(script.includes(`btn.textContent = '${NAME}';`));
    assert.ok(script.includes(`label: '${NAME}',`) && script.includes(`idleText: '${NAME}',`));
});

test('the help article names the button, and the old names are gone from what a person reads', () => {
    const article = HELP_TOPICS.find((t) => t.slug === 'unstaking');
    assert.ok(article.body.includes(`<b>${NAME}</b>`));
    const old = /Withdraw unbonded(?! PDEX)/;   // "Withdraw unbonded PDEX" is the validator tools' word for the call
    assert.doesNotMatch(HELP_TOPICS.map((t) => t.body).join(' '), old);
    assert.doesNotMatch(read('index.html'), old);
    for (const p of [{ amount: '1' }, { amount: '1', full: true }]) assert.doesNotMatch(JSON.stringify(successCopy('staking.unbond', p)), old);
});
