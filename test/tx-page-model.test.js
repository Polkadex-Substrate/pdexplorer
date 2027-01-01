// lib/tx-page-model.js: what the transaction page says, from the answer of
// /api/extrinsic. The answers are real calls and events of the mainnet runtime
// (test/helpers/tx-answers.js), not shapes written by hand.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { txModel } from '../lib/tx-page-model.js';
import { ERROR_COPY } from '../lib/tx-status.js';
import {
    ex, event, moduleError, moved, ran, itemFailed, stopped, batchDone, proxied, multisigRan, eventsOf, answer, feePaid,
    ALICE, BOB, CAROL, VAULT, TREASURY, AUTHOR, PDEX, FEE, HASH
} from './helpers/tx-answers.js';

const send = (to, planck) => ex.balances.transferKeepAlive(to, planck);
const row = (m, id) => m.rows.find(r => r.id === id);
const text = (r) => (r === undefined ? undefined : r.kind === 'amount' ? r.value.text : r.kind === 'address' ? r.value.address : r.value);
const ids = (m) => m.rows.map(r => r.id);
const SHORT = { Token: 'FundsUnavailable' };
const FEE_LINE = 'This transaction cost a network fee of 0.015008157 PDEX.';
// Whatever fails or is not known never says that it worked.
const neverASuccess = (m) => {
    assert.notEqual(m.chip.text, 'Succeeded');
    assert.ok(!/Succeeded|sent from/.test(m.seo.description), m.seo.description);
};

describe('a plain transfer', () => {
    test('that moved: amount, from, to, fee, total and hash, in this order', () => {
        const m = txModel(answer(send(BOB, PDEX), eventsOf([moved(ALICE, BOB, PDEX)])));
        assert.equal(m.title, 'Transfer of 1 PDEX');
        assert.deepEqual(m.chip, { text: 'Succeeded', tone: 'green', icon: 'check' });
        assert.equal(m.panel, null);
        assert.deepEqual(m.rows.map(r => [r.label, text(r), r.note]), [
            ['Amount moved', '1 PDEX', null], ['From', ALICE, null], ['To', BOB, null],
            ['Network fee', '0.015008157 PDEX', 'Paid by the sender.'],
            ['Sender paid in total', '1.015008157 PDEX', 'Amount moved plus network fee.'],
            ['Hash', { full: HASH, short: '0xab12ab12…ab12ab12' }, null]
        ]);
        assert.deepEqual(row(m, 'from').copy, { text: ALICE, label: 'Copy sender address' });
        assert.deepEqual(row(m, 'to').copy, { text: BOB, label: 'Copy recipient address' });
        assert.deepEqual(row(m, 'hash').copy, { text: HASH, label: 'Copy transaction hash' });
        assert.equal(m.showCall, false);
        assert.equal(m.batch, null);
    });
    test('that failed: nothing moved, the fee was charged, and there is no total', () => {
        const m = txModel(answer(send(BOB, PDEX), eventsOf([], { error: SHORT })));
        assert.equal(m.title, 'Transfer of 1 PDEX failed');
        assert.deepEqual(m.chip, { text: 'Failed', tone: 'red', icon: 'x' });
        assert.deepEqual(m.panel, { tone: 'red', title: 'Failed. The 1 PDEX was not sent.', sentences: [ERROR_COPY['token.FundsUnavailable'], FEE_LINE], chainError: 'token.FundsUnavailable' });
        assert.deepEqual(m.rows.map(r => [r.label, text(r), r.note]).slice(0, 4), [
            ['Amount requested', '1 PDEX', 'Not sent.'], ['From', ALICE, null], ['To', BOB, 'Received nothing from this transaction.'],
            ['Network fee', '0.015008157 PDEX', 'Charged to the sender although the transfer failed.']
        ]);
        assert.equal(row(m, 'total'), undefined);
        neverASuccess(m);
    });
    test('the words for a module error are those of lib/tx-status.js, its documentation when it has none, and the numbers when it has no name', () => {
        const of = (error, over) => txModel(answer(send(BOB, PDEX), eventsOf([], { error }), over)).panel;
        assert.equal(of(moduleError('balances', 'InsufficientBalance')).sentences[0], ERROR_COPY['balances.InsufficientBalance']);
        assert.equal(of(moduleError('balances', 'InsufficientBalance')).chainError, 'balances.InsufficientBalance');
        const documented = of(moduleError('balances', 'DeadAccount'));
        assert.deepEqual([documented.sentences[0], documented.chainError], ['Beneficiary account must pre-exist.', 'balances.DeadAccount']);
        const unnamed = of({ Module: { index: 6, error: '0x02000000' } }, { errors: undefined });
        assert.deepEqual([unnamed.sentences[0], unnamed.chainError], ['The chain rejected this transaction (module 6, error 0x02000000).', null]);
        assert.equal(of('BadOrigin', { errors: undefined }).chainError, 'system.BadOrigin', 'an error with its name in the event needs no help');
    });
    test('transferAll: the amount that moved, or the whole balance when it did not', () => {
        const ok = txModel(answer(ex.balances.transferAll(BOB, false), eventsOf([moved(ALICE, BOB, 7n * PDEX)])));
        assert.equal(ok.title, 'Transfer of the whole balance');
        assert.deepEqual([text(row(ok, 'amount')), row(ok, 'amount').note], ['7 PDEX', 'The call requested the whole transferable balance.']);
        const bad = txModel(answer(ex.balances.transferAll(BOB, false), eventsOf([], { error: SHORT })));
        assert.equal(bad.title, 'Transfer of the whole balance failed');
        assert.equal(bad.panel.title, 'Failed. The balance was not sent.');
        assert.deepEqual([row(bad, 'amount').label, text(row(bad, 'amount')), row(bad, 'amount').note], ['Amount requested', 'The whole transferable balance', 'Not sent.']);
    });
    test('call and event differ: the event is what moved, the call is what was requested', () => {
        const m = txModel(answer(send(BOB, 2n * PDEX), eventsOf([moved(ALICE, BOB, PDEX)])));
        assert.equal(m.title, 'Transfer of 1 PDEX');
        assert.deepEqual([row(m, 'amount').label, text(row(m, 'amount')), row(m, 'amount').note], ['Amount moved', '1 PDEX', 'The call requested 2 PDEX.']);
        assert.equal(text(row(m, 'total')), '1.015008157 PDEX');
    });
    test('to itself: the chain writes no transfer event, and nothing moved', () => {
        const m = txModel(answer(send(ALICE, PDEX), eventsOf([])));
        assert.equal(m.chip.text, 'Succeeded');
        assert.deepEqual([row(m, 'amount').label, row(m, 'amount').note], ['Amount requested', 'Nothing moved: the account sent this to itself.']);
        assert.equal(row(m, 'total'), undefined, 'it paid the fee only');
        assert.ok(!m.seo.description.includes('sent from'));
        const old = txModel(answer(send(ALICE, PDEX), eventsOf([moved(ALICE, ALICE, PDEX)])));
        assert.equal(row(old, 'amount').note, 'The account sent this to itself.');
        assert.equal(row(old, 'total'), undefined);
    });
    test('that created the recipient or emptied the sender is still one transfer', () => {
        const created = [event('system', 'NewAccount', BOB), event('balances', 'Endowed', BOB, PDEX), moved(ALICE, BOB, PDEX)];
        const emptied = [moved(ALICE, BOB, PDEX), event('balances', 'DustLost', ALICE, 5n), event('system', 'KilledAccount', ALICE)];
        for (const inner of [created, emptied]) {
            const m = txModel(answer(ex.balances.transferAllowDeath(BOB, PDEX), eventsOf(inner)));
            assert.equal(m.chip.text, 'Succeeded');
            assert.equal(text(row(m, 'amount')), '1 PDEX');
            assert.equal(text(row(m, 'to')), BOB);
        }
    });
    test('the fee passed on by transfers to the treasury and the author is never the payment', () => {
        const share = [moved(ALICE, TREASURY, FEE * 8n / 10n), moved(ALICE, AUTHOR, FEE - FEE * 8n / 10n)];
        const m = txModel(answer(send(BOB, PDEX), eventsOf([moved(ALICE, BOB, PDEX)], { share })));
        assert.deepEqual([text(row(m, 'amount')), text(row(m, 'to')), text(row(m, 'total'))], ['1 PDEX', BOB, '1.015008157 PDEX']);
        // The recipient is the block author as well.
        const both = txModel(answer(send(AUTHOR, PDEX), eventsOf([moved(ALICE, AUTHOR, PDEX)], { share })));
        assert.equal(text(row(both, 'amount')), '1 PDEX');
        const none = txModel(answer(ex.system.remark('0x01'), eventsOf([], { share })));
        assert.equal(text(row(none, 'pdexMoved')), 'None, apart from the fee.');
        // Only the fee moved to the recipient: the payment itself is not proven.
        const unproven = txModel(answer(send(BOB, PDEX), eventsOf([], { share })));
        neverASuccess(unproven);
    });
    test('no transfer event: the result is not known, and it says to check first', () => {
        const m = txModel(answer(send(BOB, PDEX), eventsOf([])));
        assert.deepEqual([m.result, m.chip.text, m.title], ['unknown', 'Result not known', 'Transfer of 1 PDEX, result not known']);
        assert.ok(m.panel.sentences.includes('Check the account before you send again.'));
        assert.equal(row(m, 'amount').note, 'Whether it was sent is not known.');
        neverASuccess(m);
    });
    test('1 planck, 1,234,567.890123456789 PDEX and 30 digits are exact', () => {
        for (const [planck, words] of [[1n, '0.000000000001 PDEX'], [1234567890123456789n, '1,234,567.890123456789 PDEX'], [123456789012345678901234567890n, '123,456,789,012,345,678.90123456789 PDEX']]) {
            const m = txModel(answer(send(BOB, planck), eventsOf([moved(ALICE, BOB, planck)])));
            assert.equal(text(row(m, 'amount')), words);
            assert.equal(row(m, 'amount').value.raw, String(planck));
            assert.equal(m.title, `Transfer of ${words}`);
            assert.equal(row(m, 'total').value.raw, String(planck + FEE));
        }
    });
});

describe('the network fee', () => {
    test('with a tip, without a fee, and not reported', () => {
        const ok = [moved(ALICE, BOB, PDEX)];
        const tip = txModel(answer(send(BOB, PDEX), eventsOf(ok, { tip: PDEX / 100n })));
        assert.equal(row(tip, 'fee').note, 'Paid by the sender. Includes a tip of 0.01 PDEX.');
        assert.equal(tip.technical.find(r => r.id === 'tip').value.text, '0.01 PDEX');
        const free = txModel(answer(send(BOB, PDEX), eventsOf(ok, { fee: 0n })));
        assert.deepEqual([text(row(free, 'fee')), row(free, 'fee').note], ['0 PDEX', 'This transaction cost no network fee.']);
        const none = txModel(answer(send(BOB, PDEX), eventsOf(ok, { fee: null })));
        assert.equal(text(row(none, 'fee')), 'Not reported by the chain for this transaction.');
        assert.equal(row(none, 'total'), undefined);
    });
    test('in another asset: its own unit, and no total', () => {
        const events = [moved(ALICE, BOB, PDEX), event('assetConversionTxPayment', 'AssetTxFeePaid', ALICE, 1500000n, 0n, { WithId: 7 }), ...eventsOf([], { fee: null })];
        const m = txModel(answer(send(BOB, PDEX), events, { assets: { 7: { symbol: 'USDT', decimals: 6 } } }));
        assert.deepEqual([text(row(m, 'fee')), row(m, 'fee').note], ['1.5 USDT (asset 7)', 'Paid by the sender.']);
        assert.equal(row(m, 'total'), undefined);
        assert.equal(text(row(txModel(answer(send(BOB, PDEX), events)), 'fee')), '1,500,000 units (asset 7)');
    });
});

describe('another asset', () => {
    const call = ex.assets.transfer(7, BOB, 2500000n);
    const events = eventsOf([event('assets', 'Transferred', 7, ALICE, BOB, 2500000n)]);
    test('with its symbol and decimals when the answer has them, else in raw units', () => {
        const m = txModel(answer(call, events, { assets: { 7: { symbol: 'USDT', decimals: 6 } } }));
        assert.equal(m.title, 'Transfer of 2.5 USDT (asset 7)');
        assert.deepEqual([text(row(m, 'amount')), text(row(m, 'from')), text(row(m, 'to')), m.chip.text], ['2.5 USDT (asset 7)', ALICE, BOB, 'Succeeded']);
        assert.equal(row(m, 'total'), undefined, 'the fee is PDEX');
        const raw = txModel(answer(call, events));
        assert.deepEqual([raw.title, text(row(raw, 'amount'))], ['Transfer of 2,500,000 units (asset 7)', '2,500,000 units (asset 7)']);
    });
    // Whoever makes an asset chooses its symbol, so it can be called PDEX.
    test('one that calls itself PDEX never reads as PDEX: its number is part of every amount', () => {
        const assets = { 7: { symbol: 'PDEX', decimals: 12 } }, pay = ex.assets.transfer(7, BOB, 5n * PDEX), paid = event('assets', 'Transferred', 7, ALICE, BOB, 5n * PDEX);
        const m = txModel(answer(pay, eventsOf([paid]), { assets }));
        assert.deepEqual([m.title, text(row(m, 'amount'))], ['Transfer of 5 PDEX (asset 7)', '5 PDEX (asset 7)']);
        assert.match(m.seo.title, /^Transfer of 5 PDEX \(asset 7\) - /);
        assert.match(m.seo.description, /^5 PDEX \(asset 7\) sent from /);
        const failed = txModel(answer(pay, eventsOf([], { error: SHORT }), { assets }));
        assert.deepEqual([failed.title, failed.panel.title, text(row(failed, 'amount'))], ['Transfer of 5 PDEX (asset 7) failed', 'Failed. The 5 PDEX (asset 7) was not sent.', '5 PDEX (asset 7)']);
        const batch = txModel(answer(ex.utility.batch([pay, send(CAROL, PDEX)]), eventsOf([paid, ran(), moved(ALICE, CAROL, PDEX), ran(), batchDone()]), { assets }));
        assert.deepEqual(batch.batch.rows.map(r => [r.value.title, r.value.amount.text]), [['Transfer of 5 PDEX (asset 7)', '5 PDEX (asset 7)'], ['Transfer of 1 PDEX', '1 PDEX']]);
        assert.deepEqual([text(row(batch, 'pdexMoved')), text(row(batch, 'assetMoved-7'))], ['1 PDEX', '5 PDEX (asset 7)']);
    });
    test('a symbol with marks that turn the reading direction cannot hide that number', () => {
        const m = txModel(answer(call, events, { assets: { 7: { symbol: 'PD\u202eEX\u2066\u200f', decimals: 6 } } }));
        assert.equal(m.title, 'Transfer of 2.5 PDEX (asset 7)');
    });
    test('one unit is "1 unit", and decimals that cannot be right are not used', () => {
        const one = ex.assets.transfer(7, BOB, 1n), took = eventsOf([event('assets', 'Transferred', 7, ALICE, BOB, 1n)]);
        assert.equal(text(row(txModel(answer(one, took)), 'amount')), '1 unit (asset 7)');
        assert.equal(txModel(answer(one, eventsOf([], { error: SHORT }))).panel.title, 'Failed. The 1 unit (asset 7) was not sent.');
        assert.equal(txModel(answer(call, eventsOf([], { error: SHORT }))).panel.title, 'Failed. The 2,500,000 units (asset 7) were not sent.');
        for (const decimals of [61, 255, -1, 1.5]) assert.equal(text(row(txModel(answer(one, took, { assets: { 7: { symbol: 'USDT', decimals } } })), 'amount')), '1 unit (asset 7)', String(decimals));
    });
    test('the transfer of a different asset does not prove it', () => neverASuccess(txModel(answer(call, eventsOf([event('assets', 'Transferred', 8, ALICE, BOB, 2500000n)])))));
});

describe('a batch', () => {
    const three = (kind = 'batch') => ex.utility[kind]([send(BOB, PDEX), send(CAROL, 2n * PDEX), send(BOB, 3n * PDEX)]);
    test('that ran: every action, the total and who paid', () => {
        const m = txModel(answer(three(), eventsOf([moved(ALICE, BOB, PDEX), ran(), moved(ALICE, CAROL, 2n * PDEX), ran(), moved(ALICE, BOB, 3n * PDEX), ran(), batchDone()])));
        assert.deepEqual([m.title, m.chip.text, m.panel], ['Batch of 3 actions', 'Succeeded', null]);
        assert.deepEqual(m.batch.rows.map(r => [r.label, r.chip.text, r.value.title, r.value.amount.text, r.value.to.address, r.note]), [
            ['Action 1', 'Ran', 'Transfer of 1 PDEX', '1 PDEX', BOB, null], ['Action 2', 'Ran', 'Transfer of 2 PDEX', '2 PDEX', CAROL, null], ['Action 3', 'Ran', 'Transfer of 3 PDEX', '3 PDEX', BOB, null]]);
        assert.deepEqual(ids(m), ['pdexMoved', 'from', 'fee', 'hash']);
        assert.deepEqual([row(m, 'pdexMoved').label, text(row(m, 'pdexMoved')), row(m, 'pdexMoved').note], ['PDEX moved in total', '6 PDEX', 'Actions 1, 2 and 3.']);
        assert.equal(m.showCall, true);
    });
    test('that stopped: what ran, what failed and what did not run', () => {
        const m = txModel(answer(three(), eventsOf([moved(ALICE, BOB, PDEX), ran(), moved(ALICE, CAROL, 2n * PDEX), ran(), stopped(2, SHORT)])));
        assert.deepEqual([m.title, m.chip.text], ['Batch of 3 actions, stopped at action 3', 'Partly done']);
        assert.deepEqual(m.panel, { tone: 'amber', title: '2 of 3 actions ran. Action 3 failed.', chainError: 'token.FundsUnavailable', sentences: [
            `Action 3 in this transaction failed, so the actions after it did not run: ${ERROR_COPY['token.FundsUnavailable']}`, 'Actions 1 and 2 ran and stay in effect.', FEE_LINE] });
        assert.deepEqual([text(row(m, 'pdexMoved')), row(m, 'pdexMoved').note], ['3 PDEX', 'Actions 1 and 2.']);
        const last = m.batch.rows[2];
        assert.deepEqual([last.chip.text, last.value.amount.text, last.note, last.chainError], ['Failed', '3 PDEX', 'Not sent.', 'token.FundsUnavailable']);
        neverASuccess(m);
    });
    test('with one action that no event proves: nothing of it is called a success', () => {
        const m = txModel(answer(ex.utility.batch([send(BOB, PDEX), send(CAROL, PDEX)]), eventsOf([moved(ALICE, BOB, PDEX), ran(), ran(), batchDone()])));
        assert.deepEqual([m.chip.text, m.batch.rows.map(r => r.chip.text)], ['Result not known', ['Ran', 'Not known']]);
        neverASuccess(m);
    });
    test('with a mark left over after the last action: the result is not known', () => {
        const m = txModel(answer(three(), eventsOf([moved(ALICE, BOB, PDEX), ran(), moved(ALICE, CAROL, 2n * PDEX), ran(), moved(ALICE, BOB, 3n * PDEX), ran(), batchDone(), itemFailed(SHORT)])));
        assert.equal(m.chip.text, 'Result not known');
        neverASuccess(m);
    });
    test('the total is exact where a floating point number is not', () => {
        const big = 9007199254740993n * PDEX;
        const m = txModel(answer(ex.utility.batch([send(BOB, big), send(CAROL, 1n)]), eventsOf([moved(ALICE, BOB, big), ran(), moved(ALICE, CAROL, 1n), ran(), batchDone()])));
        assert.equal(text(row(m, 'pdexMoved')), '9,007,199,254,740,993.000000000001 PDEX');
    });
    test('that stopped at its first action did nothing', () => {
        const m = txModel(answer(three(), eventsOf([stopped(0, SHORT)])));
        assert.deepEqual([m.title, m.chip.text, m.panel.tone, m.panel.title], ['Batch of 3 actions failed', 'Failed', 'red', '0 of 3 actions ran. Action 1 failed.']);
        assert.deepEqual(m.batch.rows.map(r => [r.chip.text, r.note]), [['Failed', 'Not sent.'], ['Did not run', 'Not sent.'], ['Did not run', 'Not sent.']]);
        assert.equal(text(row(m, 'pdexMoved')), 'None, apart from the fee.');
        neverASuccess(m);
    });
    test('batchAll that failed: nothing of it ran', () => {
        const m = txModel(answer(three('batchAll'), eventsOf([], { error: SHORT })));
        assert.deepEqual([m.title, m.chip.text, m.panel.title], ['Batch of 3 actions failed', 'Failed', 'Failed. Nothing changed.']);
        assert.ok(m.batch.rows.every(r => r.state === 'notRun' && r.note === 'Not sent.'));
        neverASuccess(m);
    });
    test('forceBatch with failed items: the others stay', () => {
        const m = txModel(answer(three('forceBatch'), eventsOf([moved(ALICE, BOB, PDEX), ran(), itemFailed(SHORT), moved(ALICE, BOB, 3n * PDEX), ran(), event('utility', 'BatchCompletedWithErrors')])));
        assert.deepEqual([m.title, m.chip.text, m.panel.title], ['Batch of 3 actions, 1 failed', 'Partly done', '2 of 3 actions ran. Action 2 failed.']);
        assert.equal(m.panel.sentences[0], `1 of 3 actions in this transaction failed: ${ERROR_COPY['token.FundsUnavailable']}`);
        assert.equal(m.panel.sentences[1], 'Actions 1 and 3 ran and stay in effect.');
        assert.equal(row(m, 'pdexMoved').note, 'Actions 1 and 3.');
        const all = txModel(answer(three('forceBatch'), eventsOf([itemFailed(SHORT), itemFailed(SHORT), itemFailed(SHORT), event('utility', 'BatchCompletedWithErrors')])));
        assert.deepEqual([all.chip.text, all.panel.title], ['Failed', '0 of 3 actions ran. Actions 1, 2 and 3 failed.']);
    });
    test('of 70 payments: all are counted, and those the answer cut are not guessed', () => {
        const to = (i) => [BOB, CAROL][i % 2];
        const calls = Array.from({ length: 70 }, (_, i) => send(to(i), BigInt(i + 1)));
        const m = txModel(answer(ex.utility.batch(calls), eventsOf([...calls.flatMap((_, i) => [moved(ALICE, to(i), BigInt(i + 1)), ran()]), batchDone()])));
        assert.deepEqual([m.title, m.chip.text, m.batch.total, m.batch.rows.length], ['Batch of 70 actions', 'Succeeded', 70, 70]);
        assert.deepEqual([row(m, 'pdexMoved').value.raw, row(m, 'pdexMoved').note], [String(70 * 71 / 2), 'Actions 1 to 70.']);
        assert.equal(m.batch.rows[69].value.title, 'This action is not listed here. The raw data has it.');
        assert.equal(m.batch.rows[69].value.to, null);
    });
    test('a proxy inside a batch: the account that paid is named, and its failure counts', () => {
        const call = ex.utility.batch([send(BOB, PDEX), ex.proxy.proxy(VAULT, null, send(CAROL, 2n * PDEX))]);
        const ok = txModel(answer(call, eventsOf([moved(ALICE, BOB, PDEX), ran(), moved(VAULT, CAROL, 2n * PDEX), proxied(), ran(), batchDone()])));
        assert.equal(ok.chip.text, 'Succeeded');
        assert.deepEqual([ok.batch.rows[1].value.title, ok.batch.rows[1].value.from.address], ['Transfer of 2 PDEX, through a proxy', VAULT]);
        assert.equal(row(ok, 'from'), undefined, 'the money left two accounts');
        const bad = txModel(answer(call, eventsOf([moved(ALICE, BOB, PDEX), ran(), proxied({ Err: SHORT }), ran(), batchDone()])));
        assert.deepEqual([bad.chip.text, bad.panel.title, bad.batch.rows[1].note], ['Partly done', '1 of 2 actions ran. Action 2 failed.', 'Not sent.']);
        assert.equal(bad.panel.chainError, 'token.FundsUnavailable');
        neverASuccess(bad);
    });
    test('a batch inside a batch keeps its own items apart', () => {
        const call = ex.utility.batch([ex.utility.batch([send(BOB, PDEX), send(CAROL, PDEX)]), send(BOB, 3n * PDEX)]);
        const ok = txModel(answer(call, eventsOf([moved(ALICE, BOB, PDEX), ran(), moved(ALICE, CAROL, PDEX), ran(), batchDone(), ran(), moved(ALICE, BOB, 3n * PDEX), ran(), batchDone()])));
        assert.deepEqual([ok.chip.text, text(row(ok, 'pdexMoved')), ok.batch.rows[0].value.title], ['Succeeded', '5 PDEX', 'Batch of 2 actions']);
        const inner = txModel(answer(call, eventsOf([moved(ALICE, BOB, PDEX), ran(), stopped(1, SHORT), ran(), moved(ALICE, BOB, 3n * PDEX), ran(), batchDone()])));
        assert.deepEqual([inner.chip.text, inner.batch.rows[0].chip.text, inner.batch.rows[1].chip.text, text(row(inner, 'pdexMoved'))], ['Partly done', 'Partly done', 'Ran', '4 PDEX']);
    });
    test('events that do not fit the call: the result is not known, no action is called done', () => {
        const m = txModel(answer(three(), eventsOf([moved(ALICE, BOB, PDEX), ran(), batchDone()])));
        assert.equal(m.chip.text, 'Result not known');
        assert.ok(m.batch.rows.every(r => r.chip.text === 'Not known'));
        neverASuccess(m);
    });
    test('an old runtime that reports only the end of the batch', () => {
        const m = txModel(answer(three(), eventsOf([moved(ALICE, BOB, PDEX), moved(ALICE, CAROL, 2n * PDEX), stopped(2, SHORT)])));
        assert.deepEqual([m.chip.text, m.batch.rows.map(r => r.chip.text), text(row(m, 'pdexMoved'))], ['Partly done', ['Ran', 'Ran', 'Failed'], '3 PDEX']);
    });
});

describe('a proxy', () => {
    const call = ex.proxy.proxy(VAULT, null, send(BOB, PDEX));
    test('From is the account the money left, the signer has a row of its own', () => {
        const m = txModel(answer(call, eventsOf([moved(VAULT, BOB, PDEX), proxied()])));
        assert.deepEqual([m.title, m.chip.text], ['Transfer of 1 PDEX, through a proxy', 'Succeeded']);
        assert.deepEqual([text(row(m, 'from')), text(row(m, 'to')), text(row(m, 'signedBy')), row(m, 'fee').note], [VAULT, BOB, ALICE, 'Paid by the signer.']);
        assert.equal(row(m, 'total'), undefined);
        assert.ok(m.showCall);
    });
    test('whose call failed: the chain calls it a success, the page does not', () => {
        const m = txModel(answer(call, eventsOf([proxied({ Err: SHORT })])));
        assert.deepEqual([m.title, m.chip.text, m.chip.tone], ['Transfer of 1 PDEX failed, through a proxy', 'Call failed', 'red']);
        assert.equal(m.panel.title, 'The call failed. The 1 PDEX was not sent.');
        assert.equal(m.panel.sentences[0], `The transaction went through, but the call the proxy made failed: ${ERROR_COPY['token.FundsUnavailable']} Nothing changed.`);
        assert.deepEqual([row(m, 'amount').label, row(m, 'amount').note, text(row(m, 'from'))], ['Amount requested', 'Not sent.', VAULT]);
        neverASuccess(m);
    });
});

describe('a multisig', () => {
    const inner = send(BOB, PDEX);
    const call = ex.multisig.asMulti(2, [BOB, CAROL], null, inner, { refTime: 1, proofSize: 1 });
    test('an approval has not run the call, and does not look like a payment', () => {
        const first = event('multisig', 'NewMultisig', ALICE, VAULT, '0x' + '11'.repeat(32));
        const m = txModel(answer(call, eventsOf([event('balances', 'Reserved', ALICE, PDEX), first])));
        assert.deepEqual([m.title, m.chip.text, m.panel.tone], ['Multisig approval: Transfer of 1 PDEX', 'Approval recorded', 'blue']);
        assert.deepEqual([row(m, 'amount').label, row(m, 'amount').note, text(row(m, 'from')), text(row(m, 'signedBy'))], ['Amount requested', 'Not sent yet.', VAULT, ALICE]);
        neverASuccess(m);
        const byHash = txModel(answer(ex.multisig.approveAsMulti(2, [BOB, CAROL], null, '0x' + '11'.repeat(32), { refTime: 1, proofSize: 1 }), eventsOf([first])));
        assert.deepEqual([byHash.title, byHash.chip.text], ['Multisig approval', 'Approval recorded']);
    });
    test('the last approval that ran, and the one whose call failed', () => {
        const ok = txModel(answer(call, eventsOf([moved(VAULT, BOB, PDEX), multisigRan()])));
        assert.deepEqual([ok.title, ok.chip.text, text(row(ok, 'from')), text(row(ok, 'signedBy'))], ['Transfer of 1 PDEX, by a multisig', 'Succeeded', VAULT, ALICE]);
        const bad = txModel(answer(call, eventsOf([multisigRan({ Err: SHORT })])));
        assert.deepEqual([bad.title, bad.chip.text], ['Transfer of 1 PDEX failed, by a multisig', 'Call failed']);
        assert.deepEqual(bad.panel.sentences.slice(0, 2), [`The proposed call failed: ${ERROR_COPY['token.FundsUnavailable']}`, 'Nothing it would have done took effect.']);
        neverASuccess(bad);
        // A batchAll that failed inside it: which of its actions failed is not reported, and nobody is blamed.
        const all = txModel(answer(ex.multisig.asMulti(2, [BOB, CAROL], null, ex.utility.batchAll([inner, inner]), { refTime: 1, proofSize: 1 }), eventsOf([multisigRan({ Err: SHORT })])));
        assert.deepEqual([all.title, all.panel.title, all.batch.rows.map(r => r.chip.text)], ['Batch of 2 actions failed, by a multisig', 'The call failed.', ['Did not run', 'Did not run']]);
    });
    test('an approval through a proxy has not run the call either', () => {
        const m = txModel(answer(ex.proxy.proxy(VAULT, null, call), eventsOf([event('multisig', 'NewMultisig', VAULT, CAROL, '0x' + '11'.repeat(32)), proxied()])));
        assert.deepEqual([m.title, m.chip.text, text(row(m, 'from'))], ['Multisig approval: Transfer of 1 PDEX', 'Approval recorded', CAROL]);
    });
});

describe('other calls', () => {
    test('a known call has a short name and a sentence, an unknown one its own words', () => {
        const m = txModel(answer(ex.staking.nominate([BOB, CAROL]), eventsOf([])));
        assert.deepEqual([m.title, ids(m)], ['Nominate 2 validators', ['action', 'signedBy', 'pdexMoved', 'fee', 'hash']]);
        assert.deepEqual(row(m, 'action').value, { title: 'Nominate 2 validators', sentence: 'Chooses the validators this stake backs.' });
        assert.equal(text(row(m, 'pdexMoved')), 'None, apart from the fee.');
        const other = txModel(answer(ex.staking.reapStash(BOB, 0), eventsOf([])));
        assert.deepEqual([other.title, row(other, 'action').value.sentence], ['Staking: reap stash', null]);
        const failed = txModel(answer(ex.staking.nominate([BOB]), eventsOf([], { error: 'BadOrigin' })));
        assert.deepEqual([failed.title, failed.panel.title], ['Nominate 1 validator failed', 'Failed. Nothing changed.']);
        assert.equal(row(failed, 'fee').note, 'Charged to the signer although the transaction failed.');
    });
    test('a council motion whose call failed', () => {
        const close = ex.council.close('0x' + '11'.repeat(32), 1, { refTime: 1, proofSize: 1 }, 10);
        const m = txModel(answer(close, eventsOf([event('council', 'Approved', '0x' + '11'.repeat(32)), event('council', 'Executed', '0x' + '11'.repeat(32), { Err: 'BadOrigin' })])));
        assert.deepEqual([m.title, m.chip.text, m.panel.chainError], ['Close a council motion failed', 'Call failed', 'system.BadOrigin']);
        assert.ok(m.panel.sentences[0].startsWith('The proposed call failed: '));
        neverASuccess(m);
    });
    test('balances that changed without a transfer are not called "none"', () => {
        const m = txModel(answer(ex.staking.payoutStakers(BOB, 5), eventsOf([event('balances', 'Deposit', BOB, 3n * PDEX), event('staking', 'Rewarded', BOB, 'Staked', 3n * PDEX)])));
        assert.deepEqual([text(row(m, 'pdexMoved')), row(m, 'pdexMoved').note], ['No transfer between accounts.', 'The events list other changes of balances.']);
    });
    test('unsigned: the chain added it, and nobody paid a fee', () => {
        const m = txModel(answer(ex.timestamp.set(1), eventsOf([], { signer: null }), { from: 'System' }));
        assert.equal(text(row(m, 'signedBy')), 'No one. The chain added this transaction itself.');
        assert.equal(text(row(m, 'fee')), 'None. This transaction has no signer.');
        assert.equal(m.technical.find(r => r.id === 'nonce'), undefined);
    });
});

describe('what the answer does not have', () => {
    test('no events: not known, unless the server saw the failure', () => {
        const m = txModel(answer(send(BOB, PDEX), eventsOf([moved(ALICE, BOB, PDEX)]), { eventTrees: undefined }));
        assert.equal(m.chip.text, 'Result not known');
        assert.equal(m.eventCount, null);
        neverASuccess(m);
        assert.equal(txModel(answer(send(BOB, PDEX), eventsOf([]), { eventTrees: undefined, status: 'failed' })).chip.text, 'Failed');
        const empty = txModel({});
        assert.deepEqual([text(row(empty, 'signedBy')), text(row(empty, 'fee'))], ['Not known.', 'Not known. The events of this transaction are not at hand.']);
        for (const broken of [null, {}, { call: {}, eventTrees: [null, {}] }]) neverASuccess(txModel(broken));
    });
    test('finality: final, not yet, or nothing said', () => {
        const of = (finalized) => txModel(answer(send(BOB, PDEX), eventsOf([moved(ALICE, BOB, PDEX)]), { finalized })).finality;
        assert.deepEqual(of(true), { state: 'final', chip: { text: 'Final', tone: 'neutral', icon: 'lock' }, line: null });
        assert.equal(of(false).chip.text, 'Not final yet');
        assert.equal(of(false).line, 'A block is usually final within a minute. Until then it can still be replaced. Reload the page to check.');
        assert.equal(of(undefined), null);
    });
});

describe('names, details and texts for search engines', () => {
    const plain = (over) => txModel(answer(send(BOB, PDEX), eventsOf([moved(ALICE, BOB, PDEX)]), over));
    test('a name stands beside the full address, also one with markup, as it is', () => {
        const nasty = '<img src=x onerror=alert(1)>';
        const m = plain({ names: { [BOB]: nasty } });
        assert.deepEqual([row(m, 'to').value.name, row(m, 'to').value.address], [nasty, BOB]);
        assert.equal(row(m, 'from').value.name, null);
        assert.ok(!JSON.stringify(m.seo).includes('<'), 'never in the texts of the page head');
    });
    test('technical details', () => {
        assert.deepEqual(plain().technical.map(r => [r.label, r.kind, text(r)]), [
            ['Full hash', 'hash', { full: HASH, short: HASH }], ['Call', 'text', 'balances.transferKeepAlive'], ['Block', 'block', { number: 13796737, text: '13,796,737' }],
            ['Signed by', 'address', ALICE], ['Nonce', 'text', '1,234']]);
        assert.equal(plain().meta.blockText, 'Block 13,796,737');
        assert.equal(plain().eventCount, 6);
    });
    test('the corrected block', () => {
        assert.equal(plain().correction, null);
        assert.equal(plain({ correctedFrom: 13796736 }).correction, 'The link pointed at block #13,796,736. The transaction is in block #13,796,737; the address was corrected.');
    });
    test('title and description', () => {
        const short = (x) => `${x.slice(0, 6)}…${x.slice(-5)}`;
        assert.deepEqual(plain().seo, { title: 'Transfer of 1 PDEX - Polkadex Explorer',
            description: `1 PDEX sent from ${short(ALICE)} to ${short(BOB)} in block 13,796,737 on 1 Jan 2027, 07:03 UTC. Network fee 0.015008157 PDEX. Succeeded.` });
        const failed = txModel(answer(send(BOB, PDEX), eventsOf([], { error: SHORT }))).seo;
        assert.equal(failed.title, 'Transfer of 1 PDEX failed - Polkadex Explorer');
        assert.equal(failed.description, `Transfer of 1 PDEX failed, signed by ${short(ALICE)}, in block 13,796,737 on 1 Jan 2027, 07:03 UTC. Network fee 0.015008157 PDEX. Failed.`);
    });
    test('the fee event that counts is the one the chain wrote last', () => {
        const m = txModel(answer(send(BOB, PDEX), [feePaid(ALICE, 5n), ...eventsOf([moved(ALICE, BOB, PDEX)])]));
        assert.equal(text(row(m, 'fee')), '0.015008157 PDEX');
    });
    test('the module is a MONEY file, needs no page code and holds no long dash', () => {
        for (const f of ['tx-page-model.js', 'tx-answer.js']) {
            const src = fs.readFileSync(new URL(`../lib/${f}`, import.meta.url), 'utf8');
            assert.ok(!/[\u2013\u2014]/.test(src), f);
            assert.deepEqual([...src.matchAll(/from '([^']+)'/g)].map(x => x[1]).filter(x => !['./tx-status.js', './call-tree.js'].includes(x)), [], f);
            assert.ok(fs.readFileSync(new URL('../AGENTS.md', import.meta.url), 'utf8').includes(`lib/${f}`), f);
        }
    });
});
