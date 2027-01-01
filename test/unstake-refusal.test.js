// What the Unstake dialog says when the network refused it (decodeUnstakeError in script.js): what to look at first, never
// "try again" at once, and an end that is still open keeps its own words.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildTxModel, notConfirmed, ERROR_COPY } from '../lib/tx-status.js';
import { world, closeWorlds } from './helpers/dialog-world.js';
import { bodyOf, readRepo } from './helpers/source.js';
import { openEnds } from './helpers/multisig-review-dom.js';
import { registryFromMetadata, loadFixture } from './helpers/extrinsic-builders.js';

const SCRIPT = readRepo('script.js', import.meta.url), BODY = bodyOf(SCRIPT, 'decodeUnstakeError');
const decode = new Function('notConfirmed', 'stakingFormatPDEX', `return (${BODY});`)(notConfirmed, (n) => Number(n).toLocaleString('en-US'));
const TRAP = new Error('1002: Verification Error: Runtime error: Execution failed: wasm trap: wasm `unreachable` instruction executed');
const HASH = '0x' + 'ab'.repeat(32), inBlock = (n) => 'Failed in block #' + n;
function insufficient(registry) {
    const staking = registry.metadata.pallets.find(p => p.name.toString() === 'Staking'), e = registry.lookup.getSiType(staking.errors.unwrap().type).def.asVariant.variants.find(v => v.name.toString() === 'InsufficientBond');
    return registry.createType('DispatchError', { Module: { index: staking.index.toNumber(), error: [e.index.toNumber(), 0, 0, 0] } });
}
const ALL = 'The network refused this unstake, although it was for the full amount. Your stake on the chain may have changed since this page loaded. Look at your account page first, then reload this page before you try again.';
const NOTHING = 'The unstake did not work and the reason could not be read. Look at your account page before you try again.';
const part = (min) => `The network refused this unstake. The usual reason is that what stays staked would be below the network minimum${min}. Look at your account page first. Then unstake less, or press Max to unstake everything (1,250 PDEX); your validators are cleared in the same transaction.`;
afterEach(closeWorlds);
async function until(ok, what) { for (let i = 0; i < 3000; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 5)); } assert.fail('never came: ' + what); }

describe('the words', () => {
    test('everything', () => assert.equal(decode(TRAP, { active: 1250, amt: 1250, minBond: 100, isFullUnbond: true }, 'x'), ALL));
    test('a part: with the minimum, and without one that is not known', () => {
        assert.equal(decode(TRAP, { active: 1250, amt: 1200, minBond: 100 }, 'x'), part(' of 100 PDEX'));
        for (const minBond of [0, undefined]) assert.equal(decode(TRAP, { active: 1250, amt: 1200, minBond }, 'x'), part(''));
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
    // The models lib/tx-status.js builds, with the real error codes of mainnet; decode gets them as submitUnstakeTx gives them.
    const said = (m, ctx) => decode(m.raw || m.text, ctx, m.text, m);
    test('a failure in a block keeps the sentence of the status card: that transaction was not refused, it was in the block', () => {
        const registry = registryFromMetadata(loadFixture('metadata-mainnet-394.json').metadata), error = insufficient(registry);
        for (const extra of [[[{ event: { section: 'system', method: 'ExtrinsicFailed', data: [error] } }], null], [[], error]]) for (const isFullUnbond of [true, false]) {
            const m = buildTxModel({ key: 'staking.unbond', label: 'Unstake', params: { amount: '10' } }, { type: 'InBlock', isInBlock: true }, ...extra, { registry, blockNumber: 77, txHash: HASH });
            assert.deepEqual([m.stage, m.key, m.raw, m.stageText], ['failed', 'staking.InsufficientBond', 'staking.InsufficientBond', inBlock(77)]);
            assert.equal(said(m, { active: 1250, amt: 1200, minBond: 100, isFullUnbond }), ERROR_COPY['staking.InsufficientBond']);
        }
    });
    test('a refusal at the door (1002), as the tracker gives it', () => {
        const m = buildTxModel({ key: 'staking.unbond', label: 'Unstake' }, 'failed', null, TRAP); assert.deepEqual([m.stage, m.key, m.raw], ['failed', 'pool.Validation', TRAP.message]);
        assert.equal(said(m, { active: 1250, amt: 1200, minBond: 100 }), part(' of 100 PDEX')); assert.equal(said(m, { active: 1250, amt: 1250, isFullUnbond: true }), ALL);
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
    test('a failure in a block, through the real tracker: the sentence of the card, not a refusal', async () => {
        const w = world(), registry = registryFromMetadata(loadFixture('metadata-mainnet-394.json').metadata), models = []; w.api.registry = registry;
        w.showTxStatus = (...a) => { const m = buildTxModel(...a); models.push(m); return m; };
        w.run.openUnstakeModal(); w.el('unstake-amount-input').value = '10'; w.press('submit-unstake-tx-btn');
        await until(() => w.signers.length === 1, 'the wallet'); await w.answer(); await until(() => w.signs.length === 1, 'the signature');
        let told = null; w.signs[0].resolve({ isSigned: true, hash: HASH, nonce: { toString: () => '1' }, send: async (f) => { told = f; return () => {}; } }); await until(() => told, 'the network');
        told({ status: { type: 'InBlock', isInBlock: true, asInBlock: { toHex: () => HASH } }, events: [], dispatchError: insufficient(registry), txHash: { toHex: () => HASH } });
        const line = w.el('unstake-modal-error'); await until(() => w.shown('unstake-modal-error') && line.textContent, 'the line'); for (const x of w.trackers) x.stopWaiting();
        assert.deepEqual([models.at(-1).key, models.at(-1).stageText], ['staking.InsufficientBond', inBlock(5)]);
        assert.equal(line.textContent, ERROR_COPY['staking.InsufficientBond']); assert.equal(w.el('unstake-amount-input').value, '10');
    });
    test('both presses, everything and a part, give the model with the words', () => {
        const calls = bodyOf(SCRIPT, 'submitUnstakeTx').match(/decodeUnstakeError\([\s\S]*?\}, err, m\), m\)/g); assert.equal(calls && calls.length, 2);
    });
});
