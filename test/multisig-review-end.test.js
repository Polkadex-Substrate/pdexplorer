// The multisig review reports how it ended, once (lib/multisig-view.js onEnd).
//
// Fable review round 2, MEDIUM: for a multisig wallet, submitSignedTx hands the
// call to this review. Closing the review, or signing an approval that only
// records itself (the call runs after more signers), fired neither a stage nor
// an error, so a caller holding its buttons (the balance breakdown panel) was
// never told to release them. onEnd(outcome, { stage, text }):
//   'closed'    the review was closed, or replaced, with nothing in flight; or
//               the signer transaction ended without success after a close
//   'approved'  an approval was recorded; the call waits for other signers
//   'executed'  the call was executed (onSuccess runs too)
// The model also says ranFailed: true when the latest signature ran the call
// and the call failed as a whole (its text stays empty).
//
// No happy-dom (not always installed): a small stand-in for the elements the
// review touches, and a MutationObserver that sees style.display changes.

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createMultisigUI } from '../lib/multisig-view.js';
import { normalizeMultisig } from '../lib/multisig.js';
import { buildTxModel } from '../lib/tx-status.js';
import { A, B, C } from './helpers/wallet-world.js';
import { declined, openEnds, refusedByNode } from './helpers/multisig-review-dom.js';

const CALL = '0x0400';

function el(id) {
    return {
        id, disabled: false, textContent: '', value: '0', style: {}, listeners: {}, innerHTML: '',
        attributes: {}, getAttribute(n) { return this.attributes[n] ?? null; }, setAttribute(n, v) { this.attributes[n] = String(v); }, removeAttribute(n) { delete this.attributes[n]; },
        addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
        focus() {}, select() {}, querySelector() { return null; },
        fire(type) { return Promise.all((this.listeners[type] || []).map(fn => fn())); }
    };
}

let saved;
function world({ threshold = 2, accounts = [{ address: A, name: 'Alice', source: 'talisman' }], revision, callGuard } = {}) {
    const observers = [];
    const modal = el('multisig-review-modal');
    let display = 'none';
    Object.defineProperty(modal, 'style', { value: {
        get display() { return display; },
        set display(v) { display = v; for (const o of observers) if (o.on) queueMicrotask(() => o.cb([{ attributeName: 'style' }])); }
    } });
    const content = el('multisig-review-content');
    let parts = {};
    Object.defineProperty(content, 'innerHTML', {
        get() { return ''; },
        set(html) {
            const call = html.includes('<textarea') ? el('call') : null;
            if (call) call.value = (/<textarea[^>]*>([^<]*)<\/textarea>/.exec(html) || [])[1] || '';
            parts = { select: el('signer'), textarea: call, '#multisig-review-details': el('details'), '[role="alert"]': el('error'),
                '#multisig-review-sign': el('sign'), '#multisig-review-load': el('load') };
        }
    });
    content.querySelector = (sel) => parts[sel] || null;
    globalThis.document = {
        getElementById: (id) => (id === modal.id ? modal : id === content.id ? content : null),
        querySelectorAll: () => [modal]
    };
    globalThis.MutationObserver = class {
        constructor(cb) { this.cb = cb; this.on = false; observers.push(this); }
        observe() { this.on = true; }
        disconnect() { this.on = false; }
    };
    const multisig = normalizeMultisig({ signers: [A, B, C], threshold, name: 'Team wallet' });
    const tx = { method: { toHex: () => '0xabcd' }, paymentInfo: async () => ({ partialFee: { toString: () => '15000000000' } }) };
    const api = {
        genesisHash: { toHex: () => '0x' + '00'.repeat(32) },
        runtimeVersion: { specVersion: { toString: () => '392' } },
        registry: { createType: (_t, hex) => ({ toHex: () => hex, toU8a: () => new Uint8Array([4, 0]), section: 'balances', method: 'transferKeepAlive', toHuman: () => ({}) }) },
        query: { multisig: { multisigs: async () => ({ isNone: true }) } },
        consts: { multisig: { maxSignatories: 100, depositBase: '1', depositFactor: '1' } }
    };
    api.tx = Object.assign(() => ({ paymentInfo: async () => ({ weight: { refTime: 1000, proofSize: 100 } }) }),
        { multisig: { asMulti: () => tx, asMultiThreshold1: () => tx, approveAsMulti: () => tx } });
    const submits = [], ends = [], successes = [];
    const ui = createMultisigUI({
        store: { find: () => multisig }, storage: { getItem: () => null, setItem() {} }, api: () => api,
        accounts: async () => accounts, selected: () => multisig.address, select() {},
        submit: async (o) => { submits.push(o); }, refresh() {}, fetchJson: async () => ({}), ...(revision ? { revision } : {}), ...(callGuard ? { callGuard } : {})
    });
    const open = (extra = {}) => ui.review({ multisig, callHex: CALL, onSuccess: () => successes.push(1), onEnd: (outcome, model) => ends.push({ outcome, model }), ...extra });
    const sign = () => parts['#multisig-review-sign'].fire('click');
    const close = async () => { modal.style.display = 'none'; await new Promise(r => setTimeout(r, 0)); };
    return { api, open, sign, close, modal, submits, ends, successes, last: () => submits[submits.length - 1], parts: () => parts };
}

describe('the multisig review reports how it ended', () => {
    beforeEach(() => { saved = { document: globalThis.document, MutationObserver: globalThis.MutationObserver }; });
    afterEach(() => { globalThis.document = saved.document; globalThis.MutationObserver = saved.MutationObserver; });

    test('closed before signing: closed, once', async () => {
        const w = world();
        await w.open();
        assert.equal(w.parts()['#multisig-review-sign'].disabled, false, 'the review loaded and can be signed');
        assert.deepEqual(w.ends, []);
        await w.close();
        assert.deepEqual(w.ends.map(e => e.outcome), ['closed']);
        await w.close();
        assert.equal(w.ends.length, 1);
    });
    test('an approval recorded (threshold 2, first signer): approved with the waiting text, not closed, no onSuccess', async () => {
        const w = world();
        await w.open();
        await w.sign();
        assert.equal(w.submits.length, 1);
        w.last().onStage('inBlock', {});
        await w.last().onSuccess();
        await new Promise(r => setTimeout(r, 0));
        assert.deepEqual(w.ends.map(e => e.outcome), ['approved']);
        assert.match(w.ends[0].model.text, /Approval submitted; waiting for the other signers/);
        assert.equal(w.modal.style.display, 'none');
        assert.equal(w.successes.length, 0, 'the underlying call has not run');
    });
    test('executed (threshold 1): executed, and the caller\'s onSuccess runs', async () => {
        const w = world({ threshold: 1 });
        await w.open();
        await w.sign();
        await w.last().onSuccess();
        await new Promise(r => setTimeout(r, 0));
        assert.deepEqual(w.ends.map(e => e.outcome), ['executed']);
        assert.equal(w.successes.length, 1);
    });
    test('closed while the signer transaction is in flight: nothing until it ends; a failure then ends it', async () => {
        const w = world();
        await w.open();
        await w.sign();
        await w.close();
        assert.deepEqual(w.ends, [], 'still in flight');
        w.last().onStage('failed', { stage: 'failed', text: 'Nope.' });
        assert.deepEqual(w.ends.map(e => e.outcome), ['closed']);
    });
    test('closed while in flight, then the approval lands: approved', async () => {
        const w = world();
        await w.open();
        await w.sign();
        await w.close();
        await w.last().onSuccess();
        assert.deepEqual(w.ends.map(e => e.outcome), ['approved']);
    });
    test('a failure with the review still open does not end it; closing afterwards does', async () => {
        const w = world();
        await w.open();
        await w.sign();
        w.last().onStage('failed', { stage: 'failed', text: 'Nope.' });
        assert.deepEqual(w.ends, []);
        await w.close();
        assert.deepEqual(w.ends.map(e => e.outcome), ['closed']);
    });
    for (const stage of ['unconfirmed', 'waiting', 'stalled', 'processed', 'unverified']) test(`${stage}, then closed: closed, and the text says the submission is not confirmed`, async () => {
        const NOT_CONFIRMED = 'Submission is not confirmed. Check its status and refresh pending transactions before signing again.';
        const w = world();
        await w.open();
        await w.sign();
        w.last().onStage(stage, {});
        assert.deepEqual(w.ends, []);
        await w.close();
        assert.deepEqual(w.ends.map(e => [e.outcome, e.model.text]), [['closed', NOT_CONFIRMED]]);
        const v = world();
        await v.open();
        await v.sign();
        await v.close();
        v.last().onStage(stage, {});
        assert.deepEqual(v.ends.map(e => [e.outcome, e.model.text]), [['closed', NOT_CONFIRMED]], 'closed while in flight');
    });
    test('an end of the watch that can still go through is not confirmed too, closed after it or while in flight; a refusal and a no in the wallet are not', async () => {
        const NOT_CONFIRMED = 'Submission is not confirmed. Check its status and refresh pending transactions before signing again.';
        const all = [...openEnds().map(m => [m, NOT_CONFIRMED]), [refusedByNode(), ''], [declined(), '']];
        assert.equal(new Set(all.map(([m]) => m.key)).size, 8);
        for (const [m, text] of all) for (const first of [true, false]) {
            const w = world();
            await w.open(); await w.sign();
            if (first) await w.close();
            w.last().onStage(m.stage, m); w.last().onError(m.text, m);
            if (!first) { assert.equal(w.parts()['#multisig-review-sign'].disabled, true, 'not signed again as it is'); await w.close(); }
            await new Promise(r => setTimeout(r, 0));
            assert.deepEqual(w.ends.map(e => [e.outcome, e.model.text, e.model.ranFailed]), [['closed', text, false]], m.key + (first ? ', closed while in flight' : ', then closed'));
        }
    });
    // utility.forceBatch in a multisig: the call ran and paid some items, one failed. The status card calls that failed.
    const ev = (section, method, data = []) => ({ event: { section, method, data } });
    const moduleError = { isModule: false, type: 'Other', toString: () => 'Other' };
    const RAN = ev('multisig', 'MultisigExecuted', [A, {}, B, '0x01', { isErr: false, isOk: true }]);
    const DONE = ev('utility', 'ItemCompleted'), BAD = ev('utility', 'ItemFailed', [moduleError]), PAID = ev('staking', 'PayoutStarted', [1293, C]);
    const failedModel = (events) => { const m = buildTxModel({ key: 'multisig.transaction', params: { kind: 'execute', threshold: 2 } }, 'inBlock', events, null, { registry: {} }); assert.equal(m.stage, 'failed'); return m; };
    const PAYOUT = { key: 'staking.payout', params: { k: 2 } };
    const SOME_PAID = 'Some rewards were paid. Check the status card.';
    const PART_RAN = 'The multisig call ran, but not all of it succeeded. Check the status card.';
    const partial = [
        ['a payout batch with one item paid and one failed', PAYOUT, [PAID, DONE, BAD, RAN], SOME_PAID],
        ['the same from a threshold-1 multisig, which emits no MultisigExecuted', PAYOUT, [PAID, DONE, BAD], SOME_PAID],
        ['a payout batch in which every item failed: it ran, and nothing is said to be paid', PAYOUT, [BAD, BAD, RAN], PART_RAN],
        ['a batch that is not a payout', { key: 'balances.transfer', params: {} }, [DONE, BAD, RAN], PART_RAN],
        ['no action given', null, [DONE, BAD, RAN], PART_RAN]
    ];
    for (const [name, inner, events, text] of partial) test(`${name}: the review ends at once with the truth, and this call cannot be signed again from it`, async () => {
        for (const closedBefore of [false, true]) {
            const w = world();
            await w.open({ inner });
            await w.sign();
            if (closedBefore) await w.close();
            const m = failedModel(events);
            w.last().onStage('failed', m);
            w.last().onError(m.text, m);
            await new Promise(r => setTimeout(r, 0));
            assert.deepEqual(w.ends.map(e => [e.outcome, e.model.text]), [['closed', text]], closedBefore ? 'closed while in flight' : 'still open');
            assert.equal(w.modal.style.display, 'none', 'the review of a call that ran is still open');
            assert.equal(w.successes.length, 0);
        }
    });
    test('the call ran and failed as a whole: nothing took effect, so the review stays and closing it claims nothing', async () => {
        const w = world();
        await w.open({ inner: PAYOUT });
        await w.sign();
        w.last().onStage('failed', failedModel([ev('multisig', 'MultisigExecuted', [A, {}, B, '0x01', { isErr: true, asErr: moduleError }])]));
        assert.deepEqual(w.ends, []);
        await w.close();
        assert.deepEqual(w.ends.map(e => [e.outcome, e.model.text]), [['closed', '']]);
    });
    // ranFailed: a caller must not say "closed without recording an approval" of a call that ran and failed.
    const wholeFailure = () => failedModel([ev('multisig', 'MultisigExecuted', [A, {}, B, '0x01', { isErr: true, asErr: moduleError }])]);
    const fails = (o, m = wholeFailure()) => { o.onStage('failed', m); o.onError(m.text, m); };
    const again = async (w) => { await w.parts()['#multisig-review-load'].fire('click'); await w.sign(); };
    const seen = (ends) => ends.map(e => [e.outcome, e.model.text, e.model.ranFailed === true]);
    test('the call ran and failed as a whole: the end says ranFailed, closed after it or while in flight, or replaced', async () => {
        const after = world();
        await after.open();
        await after.sign();
        fails(after.last());
        assert.deepEqual(after.ends, [], 'the review stays open');
        await after.close();
        assert.deepEqual(seen(after.ends), [['closed', '', true]]);
        const before = world();
        await before.open();
        await before.sign();
        await before.close();
        fails(before.last());
        assert.deepEqual(seen(before.ends), [['closed', '', true]], 'closed while in flight');
        const replaced = world();
        await replaced.open();
        await replaced.sign();
        fails(replaced.last());
        await replaced.open({ onEnd() {} });
        assert.deepEqual(seen(replaced.ends), [['closed', '', true]], 'replaced by a new review');
    });
    test('ranFailed belongs to the latest signature: a new one in the same review clears it, however it ends', async () => {
        const ends = {
            cancelled: (o) => { o.onStage('cancelled', { stage: 'cancelled' }); o.onError('Cancelled.', { stage: 'cancelled' }); },
            'failed without running': (o) => fails(o, { stage: 'failed', text: 'Nope.' })
        };
        for (const [name, finish] of Object.entries(ends)) {
            for (const closedBefore of [false, true]) {
                const w = world();
                await w.open();
                await w.sign();
                fails(w.last());
                await again(w);
                assert.equal(w.submits.length, 2);
                if (closedBefore) await w.close();
                finish(w.last());
                await w.close();
                assert.deepEqual(seen(w.ends), [['closed', '', false]], `${name}, ${closedBefore ? 'closed while in flight' : 'then closed'}`);
            }
        }
        const twice = world();
        await twice.open();
        await twice.sign();
        fails(twice.last(), { stage: 'failed', text: 'Nope.' });
        await again(twice);
        fails(twice.last());
        await twice.close();
        assert.deepEqual(seen(twice.ends), [['closed', '', true]], 'the second signature is the one that ran');
    });
    test('a late report from an earlier signature does not mark the latest one as failed', async () => {
        const w = world();
        await w.open();
        await w.sign();
        fails(w.last());
        await again(w);
        w.submits[0].onStage('failed', wholeFailure());
        w.last().onStage('cancelled', { stage: 'cancelled' });
        await w.close();
        assert.deepEqual(seen(w.ends), [['closed', '', false]]);
    });
    test('an unconfirmed submission outranks a failed run, in either order: the text says so, and ranFailed is not claimed', async () => {
        const NOT_CONFIRMED = 'Submission is not confirmed. Check its status and refresh pending transactions before signing again.';
        const w = world();
        await w.open();
        await w.sign();
        fails(w.last());
        await again(w);
        w.last().onStage('waiting', {});
        await w.close();
        assert.deepEqual(seen(w.ends), [['closed', NOT_CONFIRMED, false]], 'failed, then unsure');
        const v = world();
        await v.open();
        await v.sign();
        v.last().onStage('waiting', {});
        await again(v);
        fails(v.last());
        await v.close();
        assert.deepEqual(seen(v.ends), [['closed', NOT_CONFIRMED, false]], 'unsure, then failed');
    });
    test('no other end says ranFailed: closed unsigned, ran in part, approved after a failed run', async () => {
        const idle = world();
        await idle.open();
        await idle.close();
        assert.deepEqual(seen(idle.ends), [['closed', '', false]]);
        const part = world();
        await part.open();
        await part.sign();
        fails(part.last(), failedModel([DONE, BAD, RAN]));
        assert.deepEqual(seen(part.ends), [['closed', PART_RAN, false]]);
        const ok = world();
        await ok.open();
        await ok.sign();
        fails(ok.last());
        await again(ok);
        await ok.last().onSuccess();
        assert.deepEqual(seen(ok.ends), [['approved', 'Approval submitted; waiting for the other signers.', false]]);
    });
    test('a new review replacing an idle one ends the old one', async () => {
        const w = world();
        const first = [];
        await w.open({ onEnd: (o) => first.push(o) });
        await w.open();
        assert.deepEqual(first, ['closed']);
        assert.deepEqual(w.ends, []);
    });
    test('an older submission that lands does not close the review that replaced it (#294)', async () => {
        const w = world(), late = [];
        await w.open({ onEnd: (outcome) => late.push(outcome) });
        await w.sign();
        const older = w.last();
        await w.open();
        older.onStage('inBlock', {});
        await older.onSuccess();
        await new Promise(r => setTimeout(r, 0));
        assert.deepEqual([late, w.modal.style.display, w.ends.length], [['approved'], 'flex', 0]);
    });
    test('a review that cannot start (no shared signer) still ends when closed', async () => {
        const w = world({ accounts: [] });
        await w.open();
        await w.close();
        assert.deepEqual(w.ends.map(e => e.outcome), ['closed']);
    });
    test('the stages are still forwarded to onStage', async () => {
        const w = world();
        const stages = [];
        await w.open({ onStage: (s) => stages.push(s) });
        await w.sign();
        w.last().onStage('inBlock', {});
        assert.deepEqual(stages, ['inBlock']);
    });
});

describe('#70: the review captures the wallet-session revision when it opens', () => {
    beforeEach(() => { saved = { document: globalThis.document, MutationObserver: globalThis.MutationObserver }; });
    afterEach(() => { globalThis.document = saved.document; globalThis.MutationObserver = saved.MutationObserver; });

    test('the signer transaction carries the revision from open, not the one at sign time', async () => {
        let rev = 'r1';
        const w = world({ revision: () => rev });
        await w.open();
        rev = 'r2';   // the wallet session changed while the review was open
        await w.sign();
        assert.equal(w.last().expectedRevision, 'r1');
    });
});

// Validator onboarding Sprint 5: a multisig stash's validator change is checked
// again when the approval that runs it is built (callGuard), because the chain
// limits can change between approvals. An approval that only records itself is
// not blocked: nothing runs yet.
describe('callGuard: the final approval re-checks the call against the chain as it is now', () => {
    beforeEach(() => { saved = { document: globalThis.document, MutationObserver: globalThis.MutationObserver }; });
    afterEach(() => { globalThis.document = saved.document; globalThis.MutationObserver = saved.MutationObserver; });

    test('the final signer passes the verified pending timepoint to the guard', async () => {
        let seen;
        const w = world({ callGuard: async (_api, _call, _m, pending) => { seen = pending; return ['Settings changed']; } });
        const when = { height: '345', index: '4' };
        w.api.query.multisig.multisigs = async () => ({ unwrap: () => ({ when, approvals: [B], depositor: B, deposit: '2' }) });
        await w.open({ mode: 'approve' });
        await w.sign();
        await assert.rejects(w.last().buildTx(), /Settings changed/);
        assert.deepEqual(seen?.when, when);
    });
    test('a runtime, network or wallet session change during the guard invalidates execution', async () => {
        for (const change of ['runtime', 'network', 'session']) {
            let rev = 1;
            const w = world({ threshold: 1, revision: () => rev, callGuard: async api => {
                if (change === 'runtime') api.runtimeVersion.specVersion = 393;
                if (change === 'network') api.genesisHash.toHex = () => '0x' + '11'.repeat(32);
                if (change === 'session') rev++;
                return [];
            } });
            await w.open();
            await w.sign();
            await assert.rejects(w.last().buildTx(), /changed/i, change);
        }
    });
    test('execute: a guard problem refuses at signing with the reason; nothing is returned to sign', async () => {
        const seen = [];
        const w = world({ threshold: 1, callGuard: async (api, call, m) => { seen.push([call.section, call.method, m.address]); return ['The minimum commission changed since you reviewed this: it is now 6%.']; } });
        await w.open();
        await w.sign();
        await assert.rejects(w.last().buildTx(), /checked this call again before this approval runs it: The minimum commission changed/);
        assert.equal(seen.length, 1);
        assert.equal(seen[0][0], 'balances');
    });
    test('execute with no problem: the transaction is built', async () => {
        const w = world({ threshold: 1, callGuard: async () => [] });
        await w.open();
        await w.sign();
        const tx = await w.last().buildTx();
        assert.equal(tx.method.toHex(), '0xabcd');
    });
    test('an approval that only records itself is not checked (the call does not run yet)', async () => {
        let called = 0;
        const w = world({ threshold: 2, callGuard: async () => { called++; return ['no']; } });
        await w.open();
        await w.sign();
        await w.last().buildTx();
        assert.equal(called, 0);
    });
});
