// The dialogs that sign (Stake, Send, Unstake, Identity) go with the page they were opened on, except while a request is with
// the wallet or a transaction is on its way. The functions, the click wiring and the start of routeTo are the real ones of
// script.js, run on index.html's own markup with the real tracker (lib/tx-submit.js); only the chain and the wallet are fakes.
import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Subject } from 'rxjs';
import { runPage, parse } from './helpers/head-page.js';
import { chainFixture, addr } from './helpers/call-review-world.js';
import { world, closeWorlds, type, ACTIONS, identityDialog, flush, defer, ME } from './helpers/dialog-world.js';

afterEach(closeWorlds);
import * as closeControl from '../lib/close-control.js';
import { SIGNING_CAP_MS } from '../lib/tx-status.js';

// One click, up to the moment the wallet is asked for the account.
async function clicked(a) {
    const w = world();
    await a.open(w); await flush();
    assert.equal(w.shown(a.modal), true, 'the dialog did not open: ' + w.errors.join());
    w.press(a.button); await flush();
    if (w.question.yes()) await flush();   // Clear identity asks first
    assert.deepEqual(w.question.asked, [], 'the browser was asked');
    assert.equal(w.signers.length, 1, 'the click did not reach the wallet: ' + w.doc.querySelector(`#${a.modal} [id$=error]`)?.textContent);
    return w;
}

for (const [name, a] of Object.entries(ACTIONS)) describe(name, () => {
    test('closes with its page', async () => {
        const w = world();
        await a.open(w); await flush();
        assert.equal(w.shown(a.modal), true);
        w.leave();
        assert.equal(w.shown(a.modal), false);
    });
    test('stays while the wallet is asked for the account, while it signs and while the transaction is sent; the wallet is asked once', async () => {
        const w = await clicked(a);
        assert.deepEqual([w.trackers.length, w.el(a.button).textContent.trim()], [0, 'Open your wallet…'], 'this is not the moment before the tracker');   // busy from the click on (#293)
        w.leave();
        assert.equal(w.shown(a.modal), true, 'closed while the wallet is asked for the account');
        await w.answer();
        assert.equal(w.el(a.button).getAttribute('aria-busy'), 'true');
        w.leave();
        assert.equal(w.shown(a.modal), true, 'closed while the wallet signs');
        const status = [];
        w.signs[0].resolve({ send: async (cb) => { status.push(cb); return () => {}; }, nonce: { toNumber: () => 1 } }); await flush();
        status[0]({ status: { isBroadcast: true, type: 'Broadcast', isReady: true }, events: [] }); await flush();
        w.leave();
        assert.equal(w.shown(a.modal), true, 'closed while it is sent');
        assert.deepEqual([w.signers.length, w.signs.length, status.length], [1, 1, 1]);
        w.trackers[0].stopWaiting(); await flush();   // not in a block in time: the status card has it from here
        w.leave();
        assert.equal(w.shown(a.modal), false);
    });
    test('a cancelled signature: it closes at the next navigation', async () => {
        const w = await clicked(a);
        await w.answer(); w.leave();
        w.signs[0].reject(new Error('Cancelled')); await flush();
        assert.equal(w.shown(a.modal), true, 'the reason is still to be read');
        w.leave();
        assert.equal(w.shown(a.modal), false);
    });
    test('refused before the wallet signs, or an unexpected error: it closes at the next navigation', async () => {
        for (const end of [(s) => { s.fail('Refused.'); s.resolve(undefined); }, (s) => { s.reject(new Error('unexpected')); }]) {
            const w = await clicked(a), lost = (e) => assert.equal(e.message, 'unexpected');
            process.once('unhandledRejection', lost);
            w.leave();
            assert.equal(w.shown(a.modal), true);
            end(w.signers[0]); await flush();
            process.removeListener('unhandledRejection', lost);
            w.leave();
            assert.equal(w.shown(a.modal), false);
        }
    });
    test('a wallet that never answers: once the wait is given up it closes at the next navigation', async () => {
        const w = await clicked(a), real = globalThis.setTimeout, caps = [];
        globalThis.setTimeout = (f, ms, ...rest) => (ms === SIGNING_CAP_MS ? (caps.push(f), 0) : real(f, ms, ...rest));
        try { await w.answer(); } finally { globalThis.setTimeout = real; }
        w.leave();
        assert.deepEqual([w.shown(a.modal), caps.length, w.signs.length], [true, 1, 1]);
        caps[0](); await flush();   // the signature request itself is still unanswered
        w.leave();
        assert.equal(w.shown(a.modal), false);
    });
});

describe('waits before the wallet is asked', () => {
    for (const [name, key] of [['Withdraw', 'spans'], ['Stake', 'recheck']]) test(`${name}: the chain is still being read`, async () => {
        const a = ACTIONS[name], w = world();
        w[key] = defer();
        await a.open(w); w.press(a.button); await flush();
        assert.equal(w.signers.length, 0);
        w.leave();
        assert.equal(w.shown(a.modal), true);
        w[key].resolve({ isSome: false }); await flush();
        assert.equal(w.signers.length, 1);
    });
    test('a form that is refused holds nothing', async () => {
        const w = world();
        await ACTIONS.Send.open(w); type(w, 'send-amount-input', '0');
        w.press('submit-send-tx-btn'); await flush();
        assert.equal(w.signers.length, 0);
        w.leave();
        assert.equal(w.shown('send-modal'), false);
    });
    test('Unstake and Withdraw: a press of one while the other runs starts nothing and lets go of nothing (#293)', async () => {
        for (const [first, second] of [['Unstake', 'Withdraw'], ['Withdraw', 'Unstake']]) {
            const w = await clicked(ACTIONS[first]);
            w.press(ACTIONS[second].button); await flush();
            assert.equal(w.signers.length, 1);
            w.leave();
            assert.equal(w.shown('unstake-modal'), true);
            w.signers[0].resolve(undefined); await flush();
            w.leave();
            assert.equal(w.shown('unstake-modal'), false);
        }
    });
    test('a multisig account: the dialog stays until the review opens, and holds nothing after it', async () => {
        const w = world();
        w.multisig = { address: ME };
        await ACTIONS.Send.open(w); w.press('submit-send-tx-btn');
        assert.equal(w.shown('send-modal'), true);
        await flush();
        assert.deepEqual([w.reviews.length, w.signers.length], [1, 0]);
        w.leave();
        assert.equal(w.shown('send-modal'), false);
    });
});

describe('what a navigation leaves alone', () => {
    test('a dialog opened after it, also when another one closed with it', async () => {
        const w = world();
        await ACTIONS.Unstake.open(w);
        w.leave();
        await ACTIONS.Stake.open(w); await flush();
        assert.deepEqual([w.shown('unstake-modal'), w.shown('stake-modal')], [false, true]);
    });
    test('an identity that is still loading does not bring its dialog back', async () => {
        const w = world();
        w.mount = defer();
        const opening = w.run.openIdentityModal();
        w.leave();
        assert.equal(w.shown('identity-modal'), false);
        w.mount.resolve(); await opening; await flush();
        assert.equal(w.shown('identity-modal'), false);
    });
    test('Pay out closes on every navigation, also while it signs, as before', () => {
        const w = world();
        w.el('payout-modal').style.display = 'flex';
        w.el('submit-payout-tx-btn').setAttribute('aria-busy', 'true');
        w.leave();
        assert.equal(w.shown('payout-modal'), false);
    });
});

describe('the actions with their own review in the Identity dialog', () => {
    let chain;
    before(async () => { chain = await chainFixture(); });
    after(() => chain.disconnect());
    const dialog = () => identityDialog(chain);
    test('a judgement: held while the wallet is asked and signs, not while the review waits for the reader', async () => {
        const x = await dialog();
        try {
            x.q('[data-judgement-review]').click();
            await x.until(() => x.asked.length, 'the wallet was not asked');
            assert.equal(closeControl.leaveDialog(x.modal), false, 'closed while the wallet is asked for the account');
            x.asked[0].resolve(x.signer);
            await x.until(() => x.q('.call-review'), 'no review');
            x.q('.call-review-ack input').click(); x.q('[data-review-confirm]').click();
            await x.until(() => x.signs.length, 'the wallet was not asked to sign');
            assert.equal(closeControl.leaveDialog(x.modal), false, 'closed while the wallet signs');
            x.signs[0].reject(new Error('Cancelled')); await flush();
            assert.equal(closeControl.leaveDialog(x.modal), true);
        } finally { await x.close(); }
    });
    test('a sub-account or username change: held from the click, let go when it fails', async () => {
        const x = await dialog(), reads = [];
        try {
            x.api.query.identity.subsOf = () => { const d = defer(); reads.push(d); return d.promise; };
            x.q('[data-links-panel]').open = true; await flush();
            x.q('[data-links-action]').innerHTML = '<option value="add" selected>Add</option>';   // the list that a finished load gives
            x.q('[data-links-target]').value = addr(8); x.q('[data-links-label]').value = 'Desk';
            const before = reads.length;
            x.q('[data-links-review]').disabled = false; x.q('[data-links-review]').click();
            await x.until(() => reads.length > before, 'the click did not reach the chain');
            assert.equal(closeControl.leaveDialog(x.modal), false);
            reads.forEach(d => d.reject(new Error('No answer'))); await flush();
            assert.equal(closeControl.leaveDialog(x.modal), true);
        } finally { await x.close(); }
    });
    // Nothing leaves this process: the api's only submission endpoint is replaced by a stream that the test drives.
    for (const [end, status] of [['is in a block', { InBlock: '0x' + '11'.repeat(32) }], ['is refused by the network', 'Invalid']]) {
        test(`a judgement on its way: held after the wallet signed, until it ${end}`, async () => {
            const x = await dialog(), sent = new Subject(), type = (v) => x.api.registry.createType('ExtrinsicStatus', v);
            const line = () => x.q('[data-judgement-status]').textContent;
            let subscribed = false;
            x.api.rpc.author.submitAndWatchExtrinsic = () => { subscribed = true; return sent; };
            try {
                x.q('[data-judgement-review]').click();
                await x.until(() => x.asked.length, 'the wallet was not asked');
                x.asked[0].resolve({ signPayload: async (p) => ({ id: 1, signature: x.api.registry.createType('ExtrinsicPayload', p, { version: p.version }).sign(x.pair).signature }) });
                await x.until(() => x.q('.call-review'), 'no review');
                x.q('.call-review-ack input').click(); x.q('[data-review-confirm]').click();
                await x.until(() => subscribed, 'nothing was submitted');
                const signing = line();
                sent.next(type('Ready'));
                await x.until(() => line() !== signing, 'the status did not follow');
                await flush();
                assert.equal(closeControl.leaveDialog(x.modal), false, 'closed while the transaction is on its way: ' + line());
                const waiting = line();
                sent.next(type(status));
                await x.until(() => line() !== waiting, 'the end was not shown');
                await flush();
                assert.equal(closeControl.leaveDialog(x.modal), true, 'still held: ' + line());
            } finally { await x.close(); x.drop(); }
        });
    }
    test('a review that only waits for the reader closes', async () => {
        const x = await dialog();
        try {
            x.q('[data-judgement-review]').click();
            await x.until(() => x.asked.length, 'the wallet was not asked');
            x.asked[0].resolve(x.signer);
            await x.until(() => x.q('.call-review'), 'no review');
            assert.equal(closeControl.leaveDialog(x.modal), true);
            await flush();
            assert.equal(x.signs.length, 0);
        } finally { await x.close(); }
    });
});

describe('the whole page', () => {
    const seed = { pdex_tour_seen_v1: '1', pdex_wallet_address: ME, pdex_wallet_source: 'polkadot-js', pdex_wallet_last_source: 'polkadot-js' };
    const mine = { address: ME, identity: 'Unknown', balance: { free: 500, reserved: 0, total: 500, transferable: 499, transferableAllowDeath: 500 },
        staking: { totalStaked: 200, activeStaked: 200, activeStakedPlanck: '200000000000000', nominating: [], ledgerRead: 'ok' }, rewards: {}, network: {}, recentTransactions: [] };
    const page = (steps) => runPage({ path: 'blocks', seed, wallets: { 'polkadot-js': [ME] }, api: { '/api/wallet/': mine }, steps });
    const open = (html) => { const e = parse(html).document.body.firstElementChild; return !!e.style.display && e.style.display !== 'none'; };
    test('Back closes Unstake and Identity; a link that opens Stake opens it', async () => {
        const p = await page([{ wait: 100 }, { go: '/wallet/' + ME, wait: 400 }, { click: '#wallet-act-unstake' }, { dump: '#unstake-modal' }, { back: true, wait: 200 }, { dump: '#unstake-modal' },
            { go: '/wallet/' + ME, wait: 400 }, { click: '#wallet-act-identity' }, { dump: '#identity-modal' }, { go: '/stake', wait: 500 }, { dump: '#identity-modal' }, { dump: '#stake-modal' }]);
        assert.deepEqual(p.dumps.map(open), [true, false, true, false, true], p.errors.join(' | '));
    });
});

test('Send holds while checking a multisig call but cannot open a review on another page', async () => {
    const w = world();
    w.multisig = { address: ME };
    w.callable = defer();
    await ACTIONS.Send.open(w);
    w.press('submit-send-tx-btn');
    await flush();
    w.leave();
    assert.equal(w.shown('send-modal'), true);
    w.callable.resolve();
    await flush();
    assert.deepEqual([w.reviews.length, w.signers.length], [0, 0]);
    assert.match(w.el('send-modal-error').textContent, /nothing was sent/i);
    assert.equal(w.el('submit-send-tx-btn').hasAttribute('aria-busy'), false);
    w.leave();
    assert.equal(w.shown('send-modal'), false, 'the old Send dialog still holds the page');
});

for (const [id, sign] of [
    ['council-candidacy-modal', 'submit-candidacy-tx-btn'],
    ['council-withdraw-modal', 'council-withdraw-sign'],
    ['council-vote-modal', 'submit-vote-tx-btn'],
    ['treasury-spend-modal', 'treasury-spend-sign']
]) {
    test(id + ' closes on navigation when idle', () => {
        const w = world();
        w.el(id).style.display = 'flex';
        w.leave();
        assert.equal(w.shown(id), false);
    });
    test(id + ' stays through wallet selection and signing, then closes after leaving', async () => {
        const w = world(), button = w.el(sign);
        w.el(id).style.display = 'flex';
        const done = w.run.submitSignedTx({ button, buildTx: () => w.tx, label: 'Review' });
        await flush();
        assert.equal(w.signers.length, 1);
        w.leave(); await flush();
        assert.equal(w.shown(id), true, 'left while choosing the wallet');
        await w.answer(); await flush();
        assert.equal(button.getAttribute('aria-busy'), 'true');
        assert.equal(w.shown(id), true, 'left before signing ended');
        w.signs[0].reject(new Error('Cancelled'));
        await done; await flush();
        assert.equal(w.shown(id), false, 'stayed after the wallet declined');
    });
}

for (const [id, sign] of [['council-candidacy-modal', 'submit-candidacy-tx-btn'], ['council-vote-modal', 'submit-vote-tx-btn']]) {
    test(id + ' takes just one press during wallet lookup', async () => {
        const w = world({ real: true });
        w.el(id).style.display = 'flex';
        w.el('vote-stake-input').value = '1';
        w.el(sign).click(); w.el(sign).click(); await flush();
        assert.equal(w.signers.length, 1);
        w.el(id).style.display = 'none';
        await w.answer();
    });
    test(id + ' stops on close and a late wallet cannot sign in a new opening', async () => {
        const w = world({ real: true }), modal = w.el(id);
        modal.style.display = 'flex';
        w.el('vote-stake-input').value = '1';
        modal.querySelector('.modal-close-btn').addEventListener('click', () => { modal.style.display = 'none'; });
        w.el(sign).click(); await flush();
        modal.querySelector('.modal-close-btn').click();
        assert.equal(w.shown(id), false);
        modal.style.display = 'flex';
        w.el(sign).click(); await flush();
        assert.equal(w.signers.length, 2);
        await w.answer(0);
        assert.equal(w.requests.length, 0);
        await w.answer(1);
        assert.equal(w.requests.length, 1);
        w.requests[0].reject(new Error('Cancelled')); await flush();
    });
}
