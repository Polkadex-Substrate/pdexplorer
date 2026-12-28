// One signing attempt at a time in the dialogs that sign, and Close means closed (issue #293): Send, Stake, Unstake with
// Withdraw, and Identity with its panels. The code is script.js's own on index.html's markup, with the real close wiring,
// the real question, the real tracker and the real signer path (test/helpers/dialog-world.js). Only the chain and the
// wallet are fakes: signers are the wallet's unanswered account requests, requests its signature requests.
import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chainFixture, addr } from './helpers/call-review-world.js';
import { world, closeWorlds, ACTIONS, identityDialog, flush, defer, ME } from './helpers/dialog-world.js';
import * as closeControl from '../lib/close-control.js';
import { SIGNING_CAP_MS } from '../lib/tx-status.js';

const CLOSED = 'The window was closed. Nothing was sent.', STOPPED = 'Signing stopped. Nothing was sent.';
const LATE = 'The network did not answer in time. Nothing was sent. Try again; if it happens again, reload the page.';
const SILENT = 'Your wallet did not answer. Open and unlock it, then try again. If it still does not answer, reload the page. Nothing was sent.';
const SPANS = 'Could not check this account for past slashes. Nothing was sent. Try again in a moment.';
const OTHERS = { Send: [], Stake: [], Unstake: ['Withdraw'], Withdraw: ['Unstake'], 'Save identity': ['Clear identity'], 'Clear identity': ['Save identity'] };
const CHECK = 15000, WALLET = 60000;

// The two limits run when a test says so, and the tracker's own cap never keeps the process waiting.
const timers = [], realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (f, ms, ...rest) => ([CHECK, WALLET, SIGNING_CAP_MS].includes(ms) ? (timers.push({ f, ms }), 0) : realTimeout(f, ms, ...rest));
after(() => { globalThis.setTimeout = realTimeout; });
afterEach(closeWorlds);
const timeUp = async (ms) => {
    const due = timers.filter((t) => t.ms === ms);
    assert.ok(due.length, `nothing is limited to ${ms} ms`);
    for (const t of due) { timers.splice(timers.indexOf(t), 1); t.f(); }
    await flush();
};

const idle = (b) => !b.disabled && b.getAttribute('aria-busy') === null;
const busy = (b) => b.disabled && b.getAttribute('aria-busy') === 'true';
const escape = (modal) => closeControl.onDialogKeydown({ key: 'Escape', preventDefault() {} }, modal);
const WAYS = { X: (w) => w.modal.querySelector('[id^="close-"]').click(), Escape: (w) => escape(w.modal), backdrop: (w) => w.modal.click() };

async function opened(name, opts = { real: true }) {
    timers.length = 0;
    const a = ACTIONS[name], w = world(opts);
    await a.open(w); await flush();
    const modal = w.el(a.modal);
    return Object.assign(w, { a, modal, button: w.el(a.button), others: OTHERS[name].map((n) => w.el(ACTIONS[n].button)), label: w.el(a.button).textContent,
        line: () => { const e = modal.querySelector('.staking-error'); return e.style.display === 'none' ? '' : e.textContent; },
        note: () => { const e = modal.querySelector('.staking-error'); return [e.getAttribute('data-state'), e.getAttribute('role'), !!e.querySelector('i')]; },
        // a press, with the Yes that Clear identity asks for
        go: async () => { w.button.click(); if (name === 'Clear identity') { await flush(); assert.equal(w.question.yes(), true, 'no question'); } await flush(); },
        type: () => { const f = modal.querySelector(a.modal === 'identity-modal' ? '#identity-display' : a.modal === 'send-modal' ? '#send-amount-input' : a.modal === 'stake-modal' ? '#stake-amount-input' : '#unstake-amount-input');
            f.value = '7'; f.dispatchEvent(new w.win.Event('input', { bubbles: true })); return f; },
        asks: () => w.doc.querySelector('[role="alertdialog"]'),
        press2: (which) => { w.asks().querySelector(`[data-confirm="${which}"]`).click(); return flush(); } });
}
const allIdle = (w, why) => { for (const b of [w.button, ...w.others]) assert.equal(idle(b), true, `${why}: ${b.id} is not given back`); };
const nothingAsked = (w, why) => assert.deepEqual([w.requests.length, w.trackers.length], [0, 0], why + ': the wallet got a request');

for (const name of Object.keys(ACTIONS)) describe(name, () => {
    test('busy from the click on, the other sign buttons off; a second press, also of another button, does nothing', async () => {
        const w = await opened(name);
        await w.go();
        assert.equal(busy(w.button), true);
        assert.equal(w.button.textContent.trim(), 'Open your wallet…');
        for (const o of w.others) assert.deepEqual([o.disabled, o.getAttribute('aria-busy')], [true, null], 'the other sign button is on');
        for (const id of [w.a.button, ...OTHERS[name].map((n) => ACTIONS[n].button)]) { w.press(id); await flush(); if (w.question.yes()) await flush(); }
        w.button.disabled = true;
        assert.equal(w.signers.length, 1, 'a second attempt started');
        await w.answer();
        assert.deepEqual([w.requests.length, w.trackers.length], [1, 1]);
        assert.match(w.button.textContent, /Waiting for wallet/);
        w.press(w.a.button); await flush(); if (w.question.yes()) await flush();
        assert.equal(w.signers.length, 1, 'a second attempt started while the wallet signs');
        w.requests[0].reject(new Error('Cancelled')); await flush();
        allIdle(w, 'after the wallet declined');
        await w.go();
        assert.equal(w.signers.length, 2, 'a new click is a new attempt');
    });
    test('the other sign buttons stay off while the wallet signs, and one that was off for another reason stays off', async () => {
        const w = await opened(name);
        for (const o of w.others) o.disabled = true;
        await w.go(); await w.answer();
        w.requests[0].reject(new Error('Cancelled')); await flush();
        assert.deepEqual([idle(w.button), ...w.others.map((o) => o.disabled)], [true, ...w.others.map(() => true)]);
        for (const o of w.others) o.disabled = false;
        await w.go(); await w.answer();
        assert.ok(w.others.every((o) => o.disabled), 'on again while the wallet signs');
    });
    for (const [way, close] of Object.entries(WAYS)) test(`${way} while the wallet is asked, nothing typed: closed, said once, and the wallet never gets a request`, async () => {
        const w = await opened(name);
        await w.go(); close(w);
        assert.deepEqual([w.shown(w.a.modal), w.asks(), w.errors], [false, null, [CLOSED]]);
        allIdle(w, 'at the close');
        await w.answer();
        nothingAsked(w, 'after the close');
        assert.deepEqual([w.line(), w.errors], ['', [CLOSED]]);
    });
    test('with typed text: the attempt is over before the question is drawn; Keep editing keeps the text and a new click signs once', async () => {
        const w = await opened(name), field = w.type();
        await w.go(); WAYS.X(w);
        assert.ok(w.asks(), 'nothing was asked');
        allIdle(w, 'behind the question');
        assert.deepEqual([w.line(), ...w.note()], [STOPPED, 'note', 'status', false]);
        await w.answer();
        nothingAsked(w, 'behind the question');
        await w.press2('cancel');
        assert.deepEqual([w.shown(w.a.modal), field.value, w.line(), w.errors], [true, '7', STOPPED, []]);
        await w.go();
        assert.equal(w.line(), '', 'the line stays until the next click');
        assert.equal(w.signers.length, 2);
        await w.answer();
        assert.equal(w.requests.length, 1);
    });
    test('Discard: closed, said once, no request', async () => {
        const w = await opened(name);
        w.type(); await w.go(); WAYS.X(w);
        await w.press2('confirm');
        assert.deepEqual([w.shown(w.a.modal), w.errors], [false, [CLOSED]]);
        await w.answer();
        nothingAsked(w, 'after Discard');
    });
    test('closed once the wallet has the request: no question, no notice, and the request goes on', async () => {
        const w = await opened(name);
        w.type(); await w.go(); await w.answer();
        assert.equal(w.requests.length, 1);
        WAYS.X(w);
        assert.deepEqual([w.shown(w.a.modal), w.asks(), w.errors], [false, null, []]);
        assert.equal(busy(w.button), true, 'the tracker lost its button');
        w.requests[0].reject(new Error('Cancelled')); await flush();
        assert.deepEqual([w.line(), w.errors], ['', []], 'the end of a closed attempt is on the status card only');
        allIdle(w, 'after the end');
    });
    test('closed after the tracker took over and before the wallet has the request: refused, with why', async () => {
        const w = await opened(name);
        w.gap = defer();
        await w.go(); await w.answer();
        assert.deepEqual([w.trackers.length, w.requests.length], [1, 0]);
        WAYS.X(w); w.gap.resolve(); await flush();
        assert.equal(w.requests.length, 0);
        assert.ok(w.cards.includes(CLOSED), w.cards.join(' | '));
        assert.deepEqual(w.errors, []);
        allIdle(w, 'after the refusal');
    });
    test('closed and opened again: the old answer changes nothing, a new click has its own attempt', async () => {
        for (const old of ['answers', 'refuses', 'is silent']) {
            const w = await opened(name);
            await w.go(); WAYS.X(w);
            await w.a.open(w); await flush();
            assert.equal(w.line(), '');
            allIdle(w, 'opened again');
            await w.go();
            assert.equal(w.signers.length, 2);
            if (old === 'answers') await w.answer(0);
            else if (old === 'refuses') { w.signers[0].resolve({ status: 'rejected', accounts: [] }); await flush(); }
            else { const t = timers.find((x) => x.ms === WALLET); timers.splice(timers.indexOf(t), 1); t.f(); await flush(); }
            nothingAsked(w, 'the old wallet ' + old);
            assert.deepEqual([w.line(), busy(w.button), w.button.textContent.trim()], ['', true, 'Open your wallet…'], old);
            await w.answer(1);
            assert.equal(w.requests.length, 1);
        }
    });
    test('hidden by other code, also when it is shown again at once: over, without a notice of its own', async () => {
        for (const back of [false, true]) {
            const w = await opened(name);
            await w.go();
            w.modal.style.display = 'none'; if (back) w.modal.style.display = 'flex';
            await flush();
            allIdle(w, 'hidden, before the wallet answers');
            await w.answer();
            nothingAsked(w, 'hidden');
            allIdle(w, 'hidden');
            assert.deepEqual([w.errors, w.line()], [[], '']);
        }
    });
    test('the end of an attempt that was closed does not close or write in a new opening', async () => {
        const w = await opened(name);
        await w.go(); await w.answer(); WAYS.X(w);
        await w.a.open(w); await flush();
        w.requests[0].reject(new Error('Cancelled')); await flush();
        assert.deepEqual([w.shown(w.a.modal), w.line()], [true, '']);
        allIdle(w, 'opened again');
    });
    test('a wallet that never answers: after its limit a note, everything given back, and a late answer goes nowhere', async () => {
        const w = await opened(name);
        await w.go(); await timeUp(WALLET);
        assert.deepEqual([w.line(), ...w.note()], [SILENT, 'note', 'status', false]);
        allIdle(w, 'after the limit');
        await w.answer();
        nothingAsked(w, 'after the limit');
        w.signers.length = 0; await w.go();
        w.signers[0].resolve({ status: 'rejected', accounts: [] }); await flush();
        assert.equal(w.line(), 'Wallet extension authorization was rejected.');
        assert.notEqual(w.note()[0], 'note', 'an error must not look like a note');
        assert.notEqual(w.note()[1], 'status');
        allIdle(w, 'after a refusal');
    });
    test('an unexpected error gives everything back and says so without claiming that nothing was sent', async () => {
        const w = await opened(name, { real: false }), lost = (e) => assert.equal(e.message, 'unexpected');
        process.on('unhandledRejection', lost);
        try { await w.go(); w.signers[0].reject(new Error('unexpected')); await flush(); } finally { process.removeListener('unhandledRejection', lost); }
        allIdle(w, 'after a throw');
        assert.equal(w.line(), 'Something went wrong before your wallet was asked to sign. Try again; if it happens again, reload the page.');
        await w.go();
        assert.equal(w.signers.length, 2);
    });
    test('a multisig account: the call is prepared within a limit, a close stops it, and its review gives the buttons back', async () => {
        const w = await opened(name);
        w.multisig = { address: ME }; w.callable = defer();
        await w.go();
        assert.equal(w.button.textContent.trim(), 'Checking…');
        await timeUp(CHECK);
        assert.deepEqual([w.line(), w.note()[0], w.reviews.length], [LATE, 'note', 0]);
        allIdle(w, 'after the limit');
        await w.go(); WAYS.X(w);
        w.callable.resolve(); await flush();
        assert.deepEqual([w.reviews.length, w.errors], [0, [CLOSED]]);
        await w.a.open(w); await flush(); await w.go();
        assert.equal(w.reviews.length, 1);
        allIdle(w, 'with the review open');
    });
});

describe('the reads before the wallet is asked', () => {
    for (const [name, key] of [['Withdraw', 'spans'], ['Stake', 'recheck']]) test(`${name}: Checking… in the click itself; closed, typed or not, the late read asks no wallet`, async () => {
        for (const typed of [false, true]) {
            const w = await opened(name);
            w[key] = defer();
            if (typed) w.type();
            w.button.click();
            assert.deepEqual([busy(w.button), w.button.textContent.trim(), w.others.every((o) => o.disabled)], [true, 'Checking…', true]);
            WAYS.X(w);
            assert.equal(!!w.asks(), typed);
            allIdle(w, 'at the press of X');
            w[key].resolve({ isSome: false }); await flush();
            assert.equal(w.signers.length, 0, 'the wallet was asked');
            nothingAsked(w, 'after X');
        }
    });
    test('Stake: the card is let go of at the press of X, before the question', async () => {
        const w = await opened('Stake');
        w.recheck = defer(); w.type(); w.button.click();
        const before = w.letGo;
        WAYS.X(w);
        assert.ok(w.letGo > before);
    });
    test('Withdraw: no answer in time signs nothing, and a late one changes nothing', async () => {
        const w = await opened('Withdraw');
        w.spans = defer(); w.button.click(); await timeUp(CHECK);
        assert.deepEqual([w.line(), ...w.note()], [LATE, 'note', 'status', false]);
        allIdle(w, 'after the limit');
        w.spans.resolve({ isSome: false }); await flush();
        assert.deepEqual([w.signers.length, w.line()], [0, LATE]);
    });
    test('Withdraw: a read that fails signs nothing; none, some and a runtime without the storage sign with their count', async () => {
        const w = await opened('Withdraw');
        w.spans = defer(); w.button.click(); w.spans.reject(new Error('down')); await flush();
        assert.deepEqual([w.signers.length, w.line(), w.note()[0]], [0, SPANS, 'error']);
        allIdle(w, 'after a failed read');
        for (const [spans, count] of [[{ isSome: false }, 0], [{ isSome: true, unwrap: () => ({ prior: [1, 2] }) }, 3], [null, 0]]) {
            const v = await opened('Withdraw');
            v.spans = { promise: Promise.resolve(spans) };
            if (!spans) delete v.api.query.staking.slashingSpans;
            await v.go(); await v.answer();
            assert.deepEqual(v.withdrawn, [count]);
        }
    });
});

test('Withdraw: an account that needs its controller says so only in the opening of the click', async () => {
    const w = await opened('Withdraw');
    w.run.setController('someone else'); w.spans = defer();
    await w.go(); WAYS.X(w);
    await w.a.open(w); await flush();
    w.spans.resolve({ isSome: false }); await flush();
    assert.equal(w.line(), '', 'the old click wrote in the new opening');
    w.spans = null; await w.go();
    assert.match(w.line(), /controller is a different account/);
    nothingAsked(w, 'the controller is another account');
});

test('a panel that was closed: its signer refuses, also when its work goes on', async () => {
    const w = world(), modal = w.el('identity-modal'), button = w.el('clear-identity-tx-btn'), asked = [], work = defer();
    modal.style.display = 'flex';
    let signer;
    const run = closeControl.reviewAttempt(button, async (reading, sending, mine) => { mine.review(); signer = mine.gate({ signPayload: async () => { asked.push(1); return 'signed'; } }); await work.promise; }, { say() {}, cancel() {} });
    escape(modal);
    await assert.rejects(signer.signPayload({}), { message: CLOSED });
    assert.equal(asked.length, 0);
    work.resolve(); await run;
});

describe('Clear identity', () => {
    test('its question holds the other button, and Cancel gives everything back without a word', async () => {
        const w = await opened('Clear identity');
        w.button.click(); await flush();
        assert.deepEqual([idle(w.button), w.others[0].disabled], [true, true]);
        w.press(ACTIONS['Save identity'].button); await flush();
        assert.equal(w.signers.length, 0, 'Save started behind the question');
        w.others[0].disabled = true;
        w.question.no(); await flush();
        allIdle(w, 'after Cancel');
        assert.deepEqual([w.line(), w.errors, w.signers.length], ['', [], 0]);
    });
    test('hidden while the question is open: a Yes after it asks no wallet', async () => {
        const w = await opened('Clear identity');
        w.button.click(); await flush();
        w.modal.style.display = 'none'; await flush();
        w.question.yes(); await flush();
        assert.deepEqual([w.signers.length, w.requests.length], [0, 0]);
        allIdle(w, 'hidden');
    });
});

test('Send: a fee that cannot be read keeps Sign off after a stop', async () => {
    const w = await opened('Send');
    w.type(); await w.go();
    w.run.feeFails(true);
    WAYS.X(w); await w.press2('cancel');
    assert.deepEqual([w.button.disabled, w.button.getAttribute('aria-busy')], [true, null]);
});
test('Identity: opened again while the wallet signs, no button of it comes back before the attempt ends', async () => {
    const w = await opened('Clear identity');
    await w.go(); await w.answer(); WAYS.X(w);
    await w.a.open(w); await flush();
    assert.equal(w.others[0].disabled, true);
    w.requests[0].reject(new Error('Cancelled')); await flush();
    allIdle(w, 'after the end');
});
test('Identity: the panels ask the wallet through the attempt; one that is over asks nothing', async () => {
    const w = await opened('Save identity');
    let gave = 'still asking';
    w.editorAsks.getSigner(() => false).then((v) => { gave = v; }); await flush();
    assert.deepEqual([gave, w.signers.length], [undefined, 0]);
    const open = w.editorAsks.getSigner(() => true); await flush();
    w.signers.at(-1).resolve({ status: 'ok', accounts: [{ address: ME }] });
    assert.equal(typeof (await open).signPayload, 'function');
});

describe('the panels of the Identity dialog', { timeout: 60000 }, () => {
    let chain;
    before(async () => { chain = await chainFixture(); });
    after(() => chain.disconnect());
    const names = { judgement: '[data-judgement-review]', 'sub-account': '[data-links-review]', username: '[data-links-username-review]' };
    async function panel(name) {
        timers.length = 0;
        const x = await identityDialog(chain), saves = [], save = x.doc.getElementById('submit-identity-tx-btn'), link = name !== 'judgement';
        save.disabled = false; x.q('#clear-identity-tx-btn').disabled = false;
        save.addEventListener('click', closeControl.holdingDialog(x.modal, async () => { saves.push(1); await (x.saving || {}).promise; }));
        const reads = [], read = () => { const d = defer(); reads.push(d); return d.promise; };
        if (link) {
            x.q('[data-links-panel]').open = true; await flush();
            x.q('[data-links-action]').innerHTML = '<option value="add" selected>Add</option>'; x.q('[data-links-target]').value = addr(8); x.q('[data-links-label]').value = 'Desk';
            const none = { isSome: false, isNone: true }, some = (v) => ({ isSome: true, isNone: false, unwrap: () => v }), me = x.pair.address;
            Object.assign(x.api.query.identity, { identityOf: async () => some({ toHex: () => '0x1234' }), subsOf: async () => [0, []], pendingUsernames: async () => none, usernameOf: async () => none,
                usernameInfoOf: async () => some({ owner: me, provider: { type: 'Allocation' } }), authorityOf: async () => none, unbindingUsernames: async () => none });
            x.api.query.system = { ...x.api.query.system, number: async () => 100 };
            x.q('[data-links-choice]').innerHTML = '<option value="primary" selected>Make primary</option>'; x.q('[data-links-name]').value = 'desk.dot';
        }
        const button = x.q(names[name]), all = [save, x.q('#clear-identity-tx-btn'), ...Object.values(names).map((n) => x.q(n))];
        for (const b of all) b.disabled = false;
        const at = x.api.query.identity;
        const hold = () => { for (const k of ['identityOf', 'subsOf', 'superOf', 'registrars', 'usernameInfoOf', 'usernameOf', 'pendingUsernames', 'authorityOf', 'unbindingUsernames']) at[k] = read; x.api.query.system = { ...x.api.query.system, number: read }; };
        return Object.assign(x, { button, save, saves, all, reads, hold, status: x.q(link ? '[data-links-status]' : '[data-judgement-status]'), rest: all.filter((b) => b !== button) });
    }
    const back = (x, why) => { for (const b of x.all) assert.equal(idle(b), true, `${why}: ${b.outerHTML.slice(0, 80)} is not given back`); };

    for (const name of Object.keys(names)) test(`${name}: Checking… in the click, the four others off, one attempt, and a limit of its own`, async () => {
        const x = await panel(name);
        try {
            x.hold(); const label = x.button.textContent;
            x.button.click();
            assert.deepEqual([busy(x.button), x.button.textContent.trim(), x.rest.map((b) => b.disabled)], [true, 'Checking…', [true, true, true, true]]);
            await flush();
            const reads = x.reads.length;
            for (const b of x.all) { const was = b.disabled; b.disabled = false; b.click(); b.disabled = was; await flush(); }
            assert.deepEqual([x.saves.length, x.reads.length, x.asked.length], [0, reads, 0], 'a second attempt started');
            await timeUp(CHECK);
            assert.deepEqual([x.status.textContent, x.button.textContent, x.asked.length], [LATE, label, 0]);
            back(x, 'after the limit');
        } finally { await x.close(); }
    });
    test('Save while it runs keeps the panels off, and gives them back', async () => {
        const x = await panel('judgement');
        try {
            x.hold(); x.saving = defer(); x.save.click();
            assert.ok(x.all.filter((b) => b !== x.save).every((b) => b.disabled));
            x.modal.querySelector('#identity-display').dispatchEvent(new x.doc.defaultView.Event('input', { bubbles: true }));
            assert.equal(x.button.disabled, true, 'typing gave the panel back');
            x.button.disabled = false; x.button.click(); await flush();
            assert.equal(x.reads.length, 0, 'the panel started');
            x.saving.resolve(); await flush();
            back(x, 'after Save');
        } finally { await x.close(); }
    });
    test('X while it checks: closed with a notice, the late answers ask no wallet', async () => {
        const x = await panel('sub-account');
        try {
            x.hold(); x.button.click(); await flush();
            escape(x.modal);
            assert.deepEqual([x.modal.style.display, x.notices], ['none', [CLOSED]]);
            back(x, 'closed');
            x.reads.forEach((d) => d.resolve({ isSome: false, isNone: true })); await flush();
            assert.equal(x.asked.length, 0);
        } finally { await x.close(); }
    });
    for (const name of Object.keys(names)) test(`${name}: the wallet is asked, then X with typed text: a signer that answers behind the question goes nowhere`, async () => {
        const x = await panel(name);
        try {
            const f = x.modal.querySelector('#identity-display'); f.value = 'New name'; f.dispatchEvent(new x.doc.defaultView.Event('input', { bubbles: true }));
            x.button.click(); await x.until(() => x.asked.length, 'the wallet was not asked');
            assert.equal(x.button.textContent.trim(), 'Open your wallet…');
            escape(x.modal);
            assert.ok(x.doc.querySelector('[role="alertdialog"]'));
            back(x, 'behind the question');
            assert.equal(x.status.textContent, STOPPED);
            x.asked[0].resolve(x.signer); await flush();
            x.doc.querySelector('[data-confirm="cancel"]').click(); await flush();
            assert.deepEqual([x.q('.call-review'), x.signs.length, x.modal.style.display, f.value, x.status.textContent], [null, 0, 'flex', 'New name', STOPPED]);
        } finally { await x.close(); }
    });
    for (const name of Object.keys(names)) test(`${name}: its review on screen, then X with typed text: the review goes too, and nothing can be signed from it`, async () => {
        const x = await panel(name);
        try {
            const f = x.modal.querySelector('#identity-display'); f.value = 'New name'; f.dispatchEvent(new x.doc.defaultView.Event('input', { bubbles: true }));
            const label = x.button.textContent;
            x.button.click(); await x.until(() => x.asked.length, 'the wallet was not asked');
            x.asked[0].resolve(x.signer); await x.until(() => x.q('.call-review'), 'no review');
            assert.deepEqual([x.button.disabled, x.button.getAttribute('aria-busy'), x.button.textContent, x.rest.every((b) => b.disabled)], [true, null, label, true]);
            escape(x.modal); await flush();
            assert.equal(x.q('.call-review [data-review-confirm]'), null, 'the review is still there');
            back(x, 'behind the question');
            x.doc.querySelector('[data-confirm="cancel"]').click(); await flush();
            assert.deepEqual([x.signs.length, x.status.textContent, x.notices], [0, STOPPED, []]);
        } finally { await x.close(); }
    });
    for (const name of Object.keys(names)) test(`${name}: once the wallet has the request nothing says that nothing was sent, and no second attempt starts until it ends`, async () => {
        const x = await panel(name);
        try {
            x.button.click(); await x.until(() => x.asked.length, 'the wallet was not asked');
            x.asked[0].resolve(x.signer); await x.until(() => x.q('.call-review'), 'no review');
            x.q('.call-review-ack input').click(); x.q('[data-review-confirm]').click();
            await x.until(() => x.signs.length, 'the wallet was not asked to sign');
            x.modal.querySelector('#identity-display').dispatchEvent(new x.doc.defaultView.Event('input', { bubbles: true }));
            assert.ok(x.all.every((b) => b.disabled), 'typing gave a button back');
            escape(x.modal);
            assert.notEqual(x.status.textContent, STOPPED);
            assert.ok(x.all.every((b) => b.disabled), 'X stopped a request that the wallet has');
            x.doc.querySelector('[data-confirm="confirm"]').click(); await flush();   // typed text is asked about, as before
            assert.deepEqual([x.modal.style.display, x.notices], ['none', []]);
            x.signs[0].reject(new Error('Cancelled')); await flush();
            back(x, 'after the end');
        } finally { await x.close(); }
    });
});
