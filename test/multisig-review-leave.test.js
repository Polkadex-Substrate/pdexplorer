// The multisig review goes with the page it was opened on, like Stake and Send (test/dialog-leave.test.js), except from the
// click on its sign button until the submission is over (issue 294). The review, submitSignedTx, the start of routeTo, the
// close wiring and the tracker are the real ones; only the chain and the wallet are fakes.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { world, closeWorlds, ACTIONS, flush, defer } from './helpers/dialog-world.js';
import * as closeControl from '../lib/close-control.js';
import { SIGNING_CAP_MS } from '../lib/tx-status.js';
import { SIGNER_WAIT_MS } from '../lib/sign-wait.js';

afterEach(closeWorlds);

const MODAL = 'multisig-review-modal', NOT_CONFIRMED = /not confirmed/i;
const held = () => closeControl.anyDialogHeld();
// One review; its caller hears its end in ends.
async function opened(o = {}) {
    const { setup = () => {}, ...opts } = o, w = world({ ...opts, review: true });
    w.ends = [];
    setup(w);
    w.again = async (name) => { const p = w.run.submitSignedTx({ buildTx: () => w.tx, label: 'Test', action: { key: 'x' }, onMultisigEnd: (outcome, m) => w.ends.push([name, outcome, m.text]) }); await flush(); return p; };
    w.again('A'); await flush();
    assert.equal(w.shown(MODAL), true, 'the review did not open: ' + w.cards.join());
    w.sign = () => w.el('multisig-review-sign');
    w.says = () => w.el('multisig-review-error').textContent;
    return w;
}
const gone = async (w, ends = [['A', 'closed', '']]) => {
    w.leave();
    assert.equal(w.shown(MODAL), false, 'the review stayed over the next page');
    await flush();
    assert.deepEqual(w.ends, ends);
    w.leave(); await flush();
    assert.deepEqual([w.ends.length, held()], [ends.length, false]);
};
const stays = (w, when) => { w.leave(); assert.equal(w.shown(MODAL), true, 'closed while ' + when); };
// Up to the moment the wallet is asked for the account, before the tracker.
async function clicked(o) {
    const w = await opened(o);
    assert.equal(w.sign().disabled, false, 'not ready to sign: ' + w.says());
    w.sign().click(); await flush();
    assert.deepEqual([w.signers.length, w.trackers.length], [1, 0], 'this is not the moment before the tracker: ' + w.says());
    return w;
}
const send = async (w, i = 0) => {
    const status = [];
    w.signs[i].resolve({ send: async (cb) => { status.push(cb); return () => {}; }, nonce: { toNumber: () => 1 } }); await flush();
    status[0]({ status: { isBroadcast: true, type: 'Broadcast', isReady: true }, events: [] }); await flush();
    return status;
};

test('closes with its page while the accounts load, and the late answer brings nothing back', async () => {
    const accounts = defer(), w = await opened({ setup: (x) => { x.accounts = () => accounts.promise; } });
    assert.match(w.el('multisig-review-content').textContent, /Loading/);
    await gone(w);
    accounts.resolve([]); await flush();
    assert.deepEqual([w.shown(MODAL), w.ends.length], [false, 1]);
});
test('closes while it waits for the reader', async () => {
    const w = await opened();
    assert.equal(w.sign().disabled, false);
    await gone(w);
    assert.equal(w.signers.length, 0);
});
test('closes while it shows an error', async () => {
    const w = await opened({ setup: (x) => { x.accounts = async () => []; } });
    assert.match(w.el('multisig-review-content').textContent, /signer/);
    await gone(w);
});
test('closes with "Find my signer in my wallets", also while the wallets are asked', async () => {
    for (const press of [false, true]) {
        const found = defer(), w = await opened({ setup: (x) => { x.accounts = async () => []; x.askWallets = () => found.promise; } });
        assert.ok(w.el('multisig-review-ask'));
        if (press) w.el('multisig-review-ask').click();
        await gone(w);
        found.resolve([]); await flush();
        assert.equal(w.shown(MODAL), false);
    }
});
test('opened from a dialog that signs: it goes with the page as well', async () => {
    const w = world({ review: true });
    await ACTIONS.Send.open(w); w.press('submit-send-tx-btn'); await flush();
    assert.deepEqual([w.shown('send-modal'), w.shown(MODAL)], [false, true]);
    w.leave();
    assert.deepEqual([w.shown(MODAL), held()], [false, false]);
});
test('stays while the wallet is asked for the account, while it signs and while it is sent; the wallet is asked once', async () => {
    const w = await clicked();
    assert.equal(held(), true, 'the pager could leave now');
    stays(w, 'the wallet is asked for the account');
    await w.answer();
    assert.equal(w.sign().getAttribute('aria-busy'), 'true');
    assert.equal(held(), false, 'the busy button says it from here');
    stays(w, 'the wallet signs');
    const status = await send(w);
    stays(w, 'it is sent');
    assert.deepEqual([w.signers.length, w.signs.length, status.length, w.ends.length], [1, 1, 1, 0]);
    w.trackers[0].stopWaiting(); await flush();   // not in a block in time
    assert.match(w.says(), NOT_CONFIRMED);
    assert.equal(w.shown(MODAL), true);
    w.leave(); await flush();
    assert.equal(w.shown(MODAL), false);
    assert.deepEqual([w.ends.length, w.ends[0][1], held()], [1, 'closed', false]);
    assert.match(w.ends[0][2], NOT_CONFIRMED);
});
test('declined in the wallet: the reason stays, and it closes at the next navigation', async () => {
    const w = await clicked();
    await w.answer(); stays(w, 'the wallet signs');
    w.signs[0].reject(new Error('Cancelled')); await flush();
    assert.deepEqual([w.shown(MODAL), w.ends.length], [true, 0]);
    assert.ok(w.says());
    await gone(w);
});
for (const [name, end] of [['refused before the wallet signs', (s) => { s.fail('Refused.'); s.resolve(undefined); }], ['an unexpected error', (s) => s.reject(new Error('unexpected'))]]) test(`${name}: the reason stays, nothing is held, and it closes at the next navigation`, async () => {
    const w = await clicked();
    stays(w, 'the wallet is asked');
    end(w.signers[0]); await flush();
    assert.deepEqual([w.shown(MODAL), held(), w.signs.length], [true, false, 0]);
    assert.match(w.says(), /Refused|unexpected/);
    await gone(w);
});
test('the checks before the signature fail: nothing is held, and it closes at the next navigation', async () => {
    const w = await clicked();
    w.callable = defer();
    await w.answer(); stays(w, 'the call is checked');
    w.callable.reject(new Error('No such call.')); await flush();
    assert.match(w.says(), /No such call/);
    await gone(w);
    assert.equal(w.signs.length, 0);
});
test('a wallet that never gives the account: held until the limit, then it closes at the next navigation', async () => {
    const w = await opened({ real: true }), real = globalThis.setTimeout, caps = [];
    globalThis.setTimeout = (f, ms, ...rest) => (ms === SIGNER_WAIT_MS ? (caps.push(f), 0) : real(f, ms, ...rest));
    try { w.sign().click(); await flush(); } finally { globalThis.setTimeout = real; }
    assert.deepEqual([caps.length, w.signers.length], [1, 1]);
    stays(w, 'the wallet is asked');
    caps[0](); await flush();
    assert.match(w.says(), /did not answer/);
    await gone(w);
    await w.answer(0);
    assert.deepEqual([w.requests.length, w.signs.length, w.shown(MODAL)], [0, 0, false], 'a late answer reached the wallet');
});
test('a wallet that never signs: once the wait is given up it closes at the next navigation', async () => {
    const w = await clicked(), real = globalThis.setTimeout, caps = [];
    globalThis.setTimeout = (f, ms, ...rest) => (ms === SIGNING_CAP_MS ? (caps.push(f), 0) : real(f, ms, ...rest));
    try { await w.answer(); } finally { globalThis.setTimeout = real; }
    stays(w, 'the wallet signs');
    caps[0](); await flush();
    w.leave(); await flush();
    assert.deepEqual([w.shown(MODAL), w.ends.length, held()], [false, 1, false]);
});
test('a second try in the same review stays held when the first request, given up long ago, ends', async () => {
    const w = await clicked(), real = globalThis.setTimeout, caps = [];
    globalThis.setTimeout = (f, ms, ...rest) => (ms === SIGNING_CAP_MS ? (caps.push(f), 0) : real(f, ms, ...rest));
    try { await w.answer(); } finally { globalThis.setTimeout = real; }
    caps[0](); await flush();
    w.el('multisig-review-load').click(); await flush();
    w.sign().click(); await flush();
    assert.equal(w.signers.length, 2, w.says());
    w.signs[0].reject(new Error('Cancelled')); await flush();
    assert.equal(held(), true, 'the first request let go of the second try');
    stays(w, 'the second try asks the wallet');
    w.signers[1].fail('Refused.'); w.signers[1].resolve(undefined); await flush();
    w.leave(); await flush();
    assert.deepEqual([w.shown(MODAL), w.ends.length, held()], [false, 1, false]);
});
test('the X while the wallet is asked for the account closes it as before: nothing is held, nothing is signed', async () => {
    const w = await clicked();
    w.el('close-multisig-review').click(); await flush();
    assert.deepEqual([w.shown(MODAL), held()], [false, false]);
    await w.answer();
    assert.deepEqual([w.signs.length, w.ends], [0, [['A', 'closed', '']]]);
});
test('a newer review: what the older one held is let go, and its end closes nothing', async () => {
    const w = await clicked();
    await w.again('B');
    assert.equal(held(), false, 'the older review holds the newer one');
    await w.answer();   // the older one: its review is gone, so nothing is signed
    assert.deepEqual([w.signs.length, w.shown(MODAL), w.ends], [0, true, [['A', 'closed', '']]]);
    await gone(w, [['A', 'closed', ''], ['B', 'closed', '']]);
});
test('a newer review that asks the wallet stays held when the older one ends', async () => {
    const w = await clicked();
    await w.again('B');
    w.sign().click(); await flush();
    assert.equal(w.signers.length, 2);
    w.signers[0].fail('Refused.'); w.signers[0].resolve(undefined); await flush();
    assert.equal(held(), true, 'the older end let go of the newer review');
    stays(w, 'the newer review asks the wallet');
    assert.deepEqual(w.ends, [['A', 'closed', '']]);
    await w.answer(1);
    assert.equal(w.signs.length, 1);
    stays(w, 'the newer review signs');
    w.signs[0].reject(new Error('Cancelled')); await flush();
    await gone(w, [['A', 'closed', ''], ['B', 'closed', '']]);
});
test('Pay out keeps its own rule: the review it opened closes also while the wallet is asked or signs', async () => {
    for (const signing of [false, true]) {
        const w = await clicked(), left = [];
        if (signing) await w.answer();
        w.run.setPayoutRun({ review: { leave: () => left.push(1) } });
        w.leave(); await flush();
        assert.deepEqual([w.shown(MODAL), left.length, held()], [false, 1, false]);
        if (signing) { w.signs[0].reject(new Error('Cancelled')); await flush(); }
    }
});

test('leaving during call preparation stops the old multisig review before it opens', async () => {
    const w = world({ review: true }), call = defer();
    const pending = w.run.submitSignedTx({ buildTx: () => call.promise, label: 'Test' });
    w.leave();
    call.resolve(w.tx);
    await pending;
    assert.equal(w.reviews.length, 0);
    assert.equal(w.shown(MODAL), false);
    assert.equal(w.signers.length, 0);
    assert.match(w.cards.join(), /nothing was sent/i);
});

test('a late preparation cannot replace a newer review on the same page', async () => {
    const w = world({ review: true }), slow = defer();
    const first = w.run.submitSignedTx({ buildTx: () => slow.promise, label: 'First' });
    await w.run.submitSignedTx({ buildTx: () => w.tx, label: 'Second' });
    assert.equal(w.shown(MODAL), true);
    slow.resolve(w.tx);
    await first;
    assert.deepEqual(w.reviews.map(r => r.inner.label), ['Second']);
    assert.equal(w.signers.length, 0);
    w.leave();
});
