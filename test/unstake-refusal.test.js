// What the Unstake dialog says when the network refused it (decodeUnstakeError in script.js): what to look at first, never
// "try again" at once, and an end that is still open keeps its own words.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildTxModel, notConfirmed } from '../lib/tx-status.js';
import { world, closeWorlds } from './helpers/dialog-world.js';
import { bodyOf, readRepo } from './helpers/source.js';
import { openEnds } from './helpers/multisig-review-dom.js';

const SCRIPT = readRepo('script.js', import.meta.url), BODY = bodyOf(SCRIPT, 'decodeUnstakeError');
const decode = new Function('notConfirmed', 'stakingFormatPDEX', `return (${BODY});`)(notConfirmed, (n) => Number(n).toLocaleString('en-US'));
const TRAP = new Error('1002: Verification Error: Runtime error: Execution failed: wasm trap: wasm `unreachable` instruction executed');
const ALL = 'The network refused this unstake, although it was for the full amount. Your stake on the chain may have changed since this page loaded. Look at your account page first, then reload this page before you try again.';
const NOTHING = 'The unstake did not work and the reason could not be read. Look at your account page before you try again.';
const part = (min) => `The network refused this unstake. The usual reason is that what stays staked would be below the network minimum${min}. Look at your account page first. Then unstake less, or press Max to unstake everything (1,250 PDEX); your validators are cleared in the same transaction.`;
afterEach(closeWorlds);
async function until(ok, what) { for (let i = 0; i < 3000; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 5)); } assert.fail('never came: ' + what); }

describe('the words', () => {
    test('everything', () => assert.equal(decode(TRAP, { active: 1250, amt: 1250, minBond: 100, isFullUnbond: true }, 'x'), ALL));
    test('a part: with the minimum, and without one that is not known', () => {
        assert.equal(decode(TRAP, { active: 1250, amt: 1200, minBond: 100 }, 'x'), part(' of 100 PDEX'));
        for (const minBond of [0, undefined]) assert.equal(decode({ message: 'staking.InsufficientBond' }, { active: 1250, amt: 1200, minBond }, 'x'), part(''));
    });
    test('nothing readable; a sentence of the status card stays as it is', () => {
        for (const raw of [null, undefined, '', new Error('')]) assert.equal(decode(raw, { active: 1 }, ''), NOTHING);
        assert.equal(decode(new Error('raw'), { active: 1 }, 'A sentence.'), 'A sentence.');
    });
    test('an end that is still open keeps its own words, also when its raw error looks like a refusal', () => {
        for (const m of openEnds().filter(notConfirmed)) for (const isFullUnbond of [true, false]) assert.equal(decode(TRAP, { active: 1250, amt: 1, minBond: 100, isFullUnbond }, m.text, { ...m, raw: TRAP }), m.text);
        const closed = buildTxModel({ label: 'Unstake' }, 'failed', null, TRAP); assert.equal(notConfirmed(closed), false);
        assert.equal(decode(TRAP, { active: 1250, amt: 1250, isFullUnbond: true }, closed.text, closed), ALL);
    });
    test('plain hyphens only, and no invitation to press Max again', () => assert.doesNotMatch(BODY.replace(/\/\/.*$/gm, ''), /[\u2013\u2014]|try Max again|minNominatorBond/));
});

describe('in the dialog', () => {
    test('a refusal: the words, as an error, and what was typed stays', async () => {
        const w = world(); w.run.openUnstakeModal(); w.el('unstake-amount-input').value = '10'; w.press('submit-unstake-tx-btn');
        await until(() => w.signers.length === 1, 'the wallet'); await w.answer(); await until(() => w.signs.length === 1, 'the signature');
        const line = w.el('unstake-modal-error'); w.signs[0].resolve({ isSigned: true, hash: '0x' + 'ab'.repeat(32), nonce: { toString: () => '1' }, send: async () => { throw TRAP; } });
        await until(() => w.shown('unstake-modal-error') && line.textContent, 'the line'); for (const x of w.trackers) x.stopWaiting();
        assert.equal(w.el('unstake-amount-input').value, '10'); assert.notEqual(line.getAttribute('data-state'), 'note');
        assert.match(line.textContent, /^The network refused this unstake\. .*minimum of 1 PDEX\. Look at your account page first\./);
    });
    test('both presses, everything and a part, give the model with the words', () => {
        const calls = bodyOf(SCRIPT, 'submitUnstakeTx').match(/decodeUnstakeError\([\s\S]*?\}, err, m\), m\)/g); assert.equal(calls && calls.length, 2);
    });
});
