import { test } from 'node:test';
import assert from 'node:assert/strict';
import { harness } from './helpers/tx-harness.js';

for (const when of ['before signing', 'after signing']) test('runtime refusal has its own reason ' + when + ' and never broadcasts', async () => {
    const w = harness();
    let valid = when === 'after signing', signs = 0, broadcasts = 0;
    w.tx.signAsync = async () => {
        signs++; valid = false;
        return { send() { broadcasts++; } };
    };
    w.run.start();
    await w.run.send(w.tx, 'test', {}, {
        stillValid: () => valid,
        invalidReason: () => 'The mainnet runtime changed. Reload and review the transaction again. Nothing was sent.'
    });
    assert.equal(signs, when === 'after signing' ? 1 : 0);
    assert.equal(broadcasts, 0);
    assert.equal(w.last().stage, 'failed');
    assert.match(w.last().text, /mainnet runtime changed/);
    assert.doesNotMatch(w.last().text, /wallet changed/i);
});
