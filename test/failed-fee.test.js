// A failure in a block says what the network fee was, from what the chain reported, never from a rule (docs/UX-RULES.md 4:
// an error says whether money moved). The chain gives the fee back for some calls, and then the card says so.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import * as T from '../lib/tx-status.js';
import { showTxResult } from '../lib/sign-wait.js';
import { escapeHtml } from '../lib/html-escape.js';

const ev = (section, method, data = []) => ({ event: { section, method, data } });
const paid = (planck) => ev('transactionPayment', 'TransactionFeePaid', ['5x', planck, '0']);
const BAD = { isModule: true, asModule: { index: 9, error: 1 } };
const registry = { findMetaError: () => ({ section: 'staking', name: 'InsufficientBond', docs: ['Too low.'] }) };
const SEEN = { registry, blockNumber: 77, txHash: '0x' + 'ab'.repeat(32), sentBlock: 70, address: '5x' };
const model = (events, { type = 'InBlock', error = null, extra = SEEN, key = 'staking.unbond' } = {}) => T.buildTxModel({ key }, { type }, events, error, extra);
const FAILED = ev('system', 'ExtrinsicFailed', [BAD]);

describe('the fee of a failure in a block', () => {
    test('the exact fee the chain took, read from the events or beside a dispatch error', () => {
        for (const m of [model([paid('15800000000'), FAILED]), model([paid('15800000000'), FAILED], { error: BAD }), model([paid('15800000000'), FAILED], { type: 'Finalized' })]) {
            assert.deepEqual([m.stage, m.tone, m.stageText.startsWith('Fail'), m.next], ['failed', 'error', true, 'This transaction cost a network fee of 0.0158 PDEX.']);
            assert.match(T.txCardHtml(m, escapeHtml), /<div class="tx-card-next">This transaction cost a network fee of 0\.0158 PDEX\.<\/div>/);
        }
    });
    test('a fee the chain gave back: no fee was charged', () => {
        assert.equal(model([paid('0'), FAILED]).next, 'This transaction cost no network fee.');
    });
    test('the figure is exact, never cut or rounded to nothing, and a large one is grouped', () => {
        assert.equal(model([paid('15899999999'), FAILED]).next, 'This transaction cost a network fee of 0.015899999999 PDEX.');
        assert.equal(model([paid('15,800,000,000'), FAILED]).next, 'This transaction cost a network fee of 0.0158 PDEX.');
        assert.equal(model([paid('1'), FAILED]).next, 'This transaction cost a network fee of 0.000000000001 PDEX.');
        assert.equal(model([paid('1234500000000000'), FAILED]).next, 'This transaction cost a network fee of 1,234.5 PDEX.');
    });
    test('nothing is said when the chain reported no fee in PDEX, or one that cannot be read', () => {
        for (const events of [[FAILED], [paid('x'), FAILED], [paid(null), FAILED], [ev('transactionPayment', 'TransactionFeePaid'), FAILED], [ev('assetTxPayment', 'AssetTxFeePaid', ['5x', '5', '0', 1]), FAILED]]) assert.equal(model(events).next, '');
        assert.equal(model(null, { error: BAD }).next, '');
        assert.equal(model([ev('elsewhere', 'TransactionFeePaid', ['5x', '5', '0']), FAILED]).next, '', 'only the payment pallet');
    });
    test('the last word of the chain counts, and it is said of this transaction, beside texts that speak of another fee', () => {
        assert.equal(model([paid('5'), paid('15800000000'), FAILED]).next, 'This transaction cost a network fee of 0.0158 PDEX.');
        assert.match(T.ERROR_COPY['treasury.SpendExpired'], /that fee is refunded/);
    });
    test('a part that failed and a motion whose call failed are failures in a block too', () => {
        assert.equal(model([ev('utility', 'ItemFailed', [BAD]), paid('15800000000')]).next, 'This transaction cost a network fee of 0.0158 PDEX.');
        const failedCall = { isErr: true, asErr: BAD };
        assert.equal(model([ev('council', 'Executed', ['0x1', failedCall]), paid('0')], { key: 'council.close' }).next, 'This transaction cost no network fee.');
    });
    test('before a block nothing is said of a fee that was taken: a refusal, a no in the wallet, an open end', () => {
        const before = { ...SEEN, blockNumber: null };
        for (const m of [T.buildTxModel({}, 'failed', null, { preflight: true, message: 'Not now.' }, before), T.buildTxModel({}, 'failed', null, new Error('Cancelled'), before),
            T.buildTxModel({}, { type: 'Dropped' }, null, null, before), T.buildTxModel({}, { type: 'Dropped' }, [paid('5')], null, SEEN), T.buildTxModel({}, 'failed', null, new Error('1010: bad signature'), before),
            T.buildTxModel({}, { type: 'InBlock' }, [paid('5')], { preflight: true, message: 'Not now.' }, SEEN)]) assert.equal(m.next, '');
    });
    test('a success keeps its own words', () => {
        const m = model([paid('15800000000'), ev('system', 'ExtrinsicSuccess')], { key: 'balances.transfer' });
        assert.equal(m.tone === 'error' || /was charged/.test(m.next || ''), false);
    });
});

describe('the forms without a card', () => {
    const line = (m) => { const el = new Window().document.createElement('p'); el.setAttribute('role', 'status'); showTxResult(el, m); return el.textContent; };
    test('the line of a form says the fee of a failure too, and nothing more of a success', () => {
        assert.match(line(model([paid('15800000000'), FAILED])), / · This transaction cost a network fee of 0\.0158 PDEX\.$/);
        assert.doesNotMatch(line({ stage: 'finalized', stageText: 'Finalized', title: 'Done', body: 'It ran.', next: 'See more.', tone: 'ok', execution: { executed: true } }), /See more/);
    });
});
