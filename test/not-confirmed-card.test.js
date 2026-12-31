// The status card of a transaction that can still go through (docs/UX-RULES.md 3: show an unknown result as unknown, say how to
// check it, never invite a second send). For five ends of a watch nobody knows whether it goes through: the card says "Not
// confirmed" in the neutral look, with the links to check it. The stage stays `failed`, so every caller works as before. A real
// failure, in a block or before, stays "Failed" and red. The model and the markup are the real ones, the tracker too.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib/tx-status.js';
import { trackSignedTx } from '../lib/tx-submit.js';
import { escapeHtml } from '../lib/html-escape.js';
import { HELP_TOPICS } from '../lib/help-topics.js';
import { demPendingStage, democracyCells } from '../lib/democracy-patch.js';
import { govActionModel, renderGovActions } from '../lib/gov-actions.js';
import { rowMessage } from '../lib/lock-rows.js';
import * as signWait from '../lib/sign-wait.js';
import { declsAt, declsIn } from './helpers/phone-width.js';
import { world, closeWorlds, settings, ACTIONS, flush } from './helpers/dialog-world.js';
import { bodyOf, readRepo } from './helpers/source.js';
import { reviewDom } from './helpers/multisig-review-dom.js';
import { readdirSync } from 'node:fs';
import { Window } from 'happy-dom';

const { buildTxModel, txCardHtml } = T;
const notConfirmed = (m) => typeof T.notConfirmed === 'function' && T.notConfirmed(m);
const HASH = '0x' + 'ab'.repeat(32), ME = 'e' + 'x'.repeat(47);
const A = { id: 't', key: 'balances.transfer', label: 'Transfer', params: { amount: '25', to: 'e' + 'y'.repeat(47) } };
const SEEN = { txHash: HASH, sentBlock: 99, address: ME };
const thrown = (text) => [A, 'failed', null, new Error(text)];
// Each of the six, as the tracker gives it to the card.
const OPEN = {
    'pool.Dropped': [A, { type: 'Dropped' }, null, null],
    'pool.Invalid': [A, { type: 'Invalid' }, null, null],
    'pool.Usurped': [A, { type: 'Usurped' }, null, null],
    'pool.FinalityTimeout': [A, { type: 'FinalityTimeout' }, null, null],
    'pool.Nonce': thrown('1014: Priority is too low: (1 vs 1)'),
    'net.ConnectionLost': thrown('WebSocket disconnected')
};
const REAL = {
    'pool.Payment': thrown('1010: Invalid Transaction: Inability to pay some fees'),
    'pool.BadProof': thrown('1010: Invalid Transaction: Transaction has a bad signature'),
    'pool.Validation': thrown('1002: Verification Error'),
    preflight: [A, 'failed', null, { preflight: true, message: 'Not enough free PDEX.' }],
    error: thrown('Some words of a wallet'),
    unknown: [A, 'failed', null, new TypeError('x is undefined')]
};
const LOOK = { href: `/tx/99/${HASH}`, label: 'Look up the transaction' }, ACCOUNT = { href: `/account/${ME}`, label: 'Your account' };
const card = (m) => { const win = new Window({ settings }); win.document.body.innerHTML = txCardHtml(m, escapeHtml); return win.document.querySelector('.tx-card'); };
const topic = () => HELP_TOPICS.find(x => x.slug === 'transaction-status').body;

describe('the card of a transaction that can still go through', () => {
    test('replaced in the pool of one node: exactly one of the two can land, and nothing is said that is not proven', () => {
        const m = buildTxModel(...OPEN['pool.Usurped'], SEEN);
        assert.equal(m.body, 'One node replaced this transaction with another one from your account. Only one of the two can go through, usually the newer one. Check your account page before you send anything again.');
        assert.doesNotMatch(m.title + ' ' + m.text, /nothing (from this one )?happened|no fee|failed/i);
    });
    for (const [key, args] of Object.entries(OPEN)) {
        test(`${key}: "Not confirmed", neutral, with the two links; stage, words and support code as before`, () => {
            const m = buildTxModel(...args, SEEN);
            assert.deepEqual([m.key, m.stage, m.stageText, m.tone], [key, 'failed', 'Not confirmed', 'neutral']);
            assert.deepEqual(m.links, [LOOK, ACCOUNT]);
            assert.equal(notConfirmed(m), true);
            assert.ok(m.title && /[Cc]heck your account page|Look at your account page/.test(m.body), m.body);
            assert.ok(m.code, 'people need the support code here');
            const el = card(m);
            assert.ok(el.classList.contains('tx-neutral') && !el.classList.contains('tx-error'));
            assert.ok(el.querySelector('.tx-card-head > .bx-info-circle') && !el.querySelector('.bx-error-circle'));
            assert.equal(el.querySelector('.tx-card-stage').textContent, 'Not confirmed');
            assert.deepEqual(Array.from(el.querySelectorAll('.tx-card-link')).map(a => [a.getAttribute('href'), a.textContent]), [[LOOK.href, LOOK.label], [ACCOUNT.href, ACCOUNT.label]]);
            assert.deepEqual(Array.from(el.querySelectorAll('button')).map(b => b.textContent), ['', 'Copy details'], 'no other button, no Try again');
        });
        test(`${key}: a link only when its page is known`, () => {
            const links = (x) => buildTxModel(...args, x).links;
            assert.deepEqual(links({}), []);
            assert.deepEqual(links({ address: ME }), [ACCOUNT]);
            assert.deepEqual(links({ txHash: HASH, address: ME }), [ACCOUNT], 'no block at sending');
            assert.deepEqual(links({ sentBlock: 99, address: ME }), [ACCOUNT], 'no hash');
            assert.deepEqual(links({ txHash: HASH, sentBlock: 99 }), [LOOK]);
            assert.equal(buildTxModel(...args, {}).stageText, 'Not confirmed', 'the heading does not depend on the links');
        });
    }
    test('the look is the one of "Processed, result not confirmed"', () => {
        const a = card(buildTxModel(...OPEN['pool.Dropped'], SEEN)), b = card(buildTxModel(A, 'processed', null, null, SEEN));
        assert.deepEqual([a.className, a.querySelector('i').className], [b.className, b.querySelector('i').className]);
    });
    test('the links are internal paths and escaped', () => {
        const m = buildTxModel(...OPEN['pool.Dropped'], { txHash: '"><img src=x>', sentBlock: 99, address: 'javascript:alert(1)//"x' });
        const el = card(m);
        assert.equal(el.querySelectorAll('.tx-card-link, img').length, 0);
        for (const a of card(buildTxModel(...OPEN['pool.Dropped'], SEEN)).querySelectorAll('a')) assert.match(a.getAttribute('href'), /^\/(?!\/)/);
    });
});

describe('a real failure stays Failed and red', () => {
    for (const [key, args] of Object.entries(REAL)) {
        test(key, () => {
            const m = buildTxModel(...args, SEEN);
            assert.deepEqual([m.key, m.stage, m.stageText, m.tone, m.links], [key, 'failed', 'Failed', 'error', []]);
            assert.equal(notConfirmed(m), false);
            const el = card(m);
            assert.ok(el.classList.contains('tx-error') && el.querySelector('.bx-error-circle'));
        });
    }
    const failed = [{ event: { section: 'system', method: 'ExtrinsicFailed', data: [{ isBadOrigin: true, type: 'BadOrigin' }] } }];
    for (const [what, error] of [['from its events', null], ['from the dispatch error', { isBadOrigin: true, type: 'BadOrigin' }],
        ['with a cause that reads like one of the five', new Error('1014: Priority is too low')]]) {
        test(`a failure in a block, ${what}: "Failed in block", red, with the block`, () => {
            const m = buildTxModel(A, { type: 'InBlock' }, failed, error, { ...SEEN, registry: {}, blockNumber: 9 });
            assert.deepEqual([m.stage, m.stageText, m.tone, m.links], ['failed', 'Failed in block #9', 'error', [{ href: '/block/9', label: 'Block #9' }]]);
            assert.equal(notConfirmed(m), false);
        });
    }
    // The block was read, its result was not, and then the watch ended: no failure was seen, so none is claimed.
    test('in a block whose result could not be read: not confirmed, with the look up, else the block', () => {
        const m = buildTxModel(...OPEN['pool.FinalityTimeout'], { ...SEEN, blockNumber: 9 });
        assert.deepEqual([m.stageText, m.tone, m.links], ['Not confirmed', 'neutral', [LOOK, ACCOUNT]]);
        const block = { href: '/block/9', label: `Block #${9}` };
        assert.deepEqual(buildTxModel(...OPEN['pool.FinalityTimeout'], { txHash: HASH, address: ME, blockNumber: 9 }).links, [block, ACCOUNT], 'the block, when the look up has no start');
    });
    test('Cancelled stays Cancelled', () => {
        const m = buildTxModel(A, 'failed', null, new Error('Cancelled'), SEEN);
        assert.deepEqual([m.stage, m.stageText, m.links, notConfirmed(m)], ['cancelled', 'Cancelled', [], false]);
        assert.ok(card(m).querySelector('.bx-minus-circle'));
    });
});

describe('through the real tracker the callers get what they got', () => {
    const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };
    async function sent(send) {
        const off = {}, seen = { stages: [], errors: [], cards: [], ok: 0 }, button = { disabled: false, innerHTML: 'Send', setAttribute() {}, removeAttribute() {} };
        const api = { registry: {}, on: (e, f) => { off[e] = f; }, off() {}, rpc: { chain: { getHeader: async () => ({ number: { toNumber: () => 99 } }) } } };
        let cb; const tx = { signAndSend: async (a, o, f) => { cb = f; if (send) throw new Error(send); return () => {}; } };
        const run = trackSignedTx({ api, button, idleText: 'Send', action: A, show: (...a) => { const m = buildTxModel(...a); seen.cards.push(m); return m; },
            onError: (text, m) => seen.errors.push([text, m]), onSuccess: () => { seen.ok++; }, onStage: (s, m) => seen.stages.push([s, m && m.key]) });
        run.start(); await run.send(tx, ME, {}); await flush();
        const emit = async (type) => { cb({ status: { type }, events: [], txHash: { toHex: () => HASH } }); await flush(); };
        return { seen, button, emit, drop: async () => { off.disconnected(); await flush(); } };
    }
    const ends = { 'pool.Dropped': (s) => s.emit('Dropped'), 'pool.Invalid': (s) => s.emit('Invalid'), 'pool.FinalityTimeout': (s) => s.emit('FinalityTimeout'), 'net.ConnectionLost': (s) => s.drop() };
    for (const [key, end] of Object.entries(ends)) {
        test(`${key} after it was sent: stage failed, onError once with its words, the button free, the card with both links`, async () => {
            const s = await sent(); await s.emit('Ready'); await end(s);
            const m = s.seen.cards.at(-1);
            assert.deepEqual(s.seen.stages.at(-1), ['failed', key]);
            assert.equal(s.seen.errors.length, 1);
            assert.deepEqual([s.seen.errors[0][0], s.seen.errors[0][1].stage, s.seen.errors[0][1].key, s.seen.ok, s.button.disabled], [m.body, 'failed', key, 0, false]);
            assert.deepEqual([m.stageText, m.links], ['Not confirmed', [LOOK, ACCOUNT]]);
        });
    }
    test('pool.Nonce at the hand over: the same, with the account only', async () => {
        const { seen } = await sent('1014: Priority is too low: (1 vs 1)'), m = seen.cards.at(-1);
        assert.deepEqual([seen.stages.at(-1), seen.errors.length, m.stageText, m.links], [['failed', 'pool.Nonce'], 1, 'Not confirmed', [ACCOUNT]]);
    });
});

describe('places that show the end themselves are not red either', () => {
    const open = buildTxModel(...OPEN['pool.Dropped'], SEEN), real = buildTxModel(...REAL['pool.Payment'], SEEN);
    test('democracy rows and governance pages: the words in a neutral box, read politely', () => {
        const box = (m, draw) => { const map = new Map(); demPendingStage(map, 'ref:2', 'aye', 'failed', m); return draw(map.get('ref:2')); };
        const cells = (p) => JSON.stringify(democracyCells({ pdex: String, num: String, esc: escapeHtml, pending: () => p, myVote: () => null }).cell('ref', { refIndex: 2, status: 'Ongoing', tallyKnown: 1 }, 'vote'));
        const pageOf = (p) => renderGovActions(govActionModel({ kind: 'referendum', id: '2', index: 2, status: 'Ongoing', endBlock: 1200, currentBlock: 1000, timeline: [], sources: { chain: true } }, { account: 'x', pending: p }), { esc: escapeHtml });
        for (const draw of [cells, pageOf]) {
            assert.match(box(open, draw).replaceAll('\\"', '"'), /class="motion-tx-error is-unconfirmed" role="status">One node dropped/);
            assert.match(box(real, draw).replaceAll('\\"', '"'), /class="motion-tx-error" role="alert">Not enough free PDEX/);
        }
    });
    test('council motion cards: the same class from the same rule', () => {
        const script = readRepo('script.js', import.meta.url);
        assert.match(bodyOf(script, 'motionStage'), /open: notConfirmed\(m\)/);
        assert.match(bodyOf(script, 'renderCollectiveMotions'), /motion-tx-error\$\{pend\.open \? ' is-unconfirmed" role="status' : '" role="alert'\}"/);
    });
    test('the neutral box takes nothing of the red one', () => {
        const d = declsIn('.motion-tx-error.is-unconfirmed', '');
        assert.deepEqual([d.background, d['border-color']], ['transparent', 'var(--border-color)']);
    });
    test('lock rows: the info icon, no alert; a real failure stays red', () => {
        assert.deepEqual(rowMessage('withdraw', 'failed', { text: open.text, open: true }), { id: 'M12', role: 'info', icon: 'bx-info-circle', text: open.text });
        assert.deepEqual(rowMessage('withdraw', 'failed', { text: real.text, open: false }), { id: 'M12', role: 'error', icon: 'bx-error-circle', text: real.text, alert: true });
    });
    test('the lines in the Send, Stake and Unstake dialogs are notes, and the next message is an error again', async () => {
        const w = world();
        try {
            for (const [fn, id] of [['showSendError', 'send-modal-error'], ['showStakeError', 'stake-modal-error']]) {
                w.run[fn](open.text, fn === 'showStakeError' ? true : open);
                assert.deepEqual([w.el(id).textContent, w.el(id).getAttribute('data-state')], [open.text, 'note'], fn);
                w.run[fn](real.text, fn === 'showStakeError' ? false : real);
                assert.deepEqual([w.el(id).textContent, w.el(id).getAttribute('data-state')], [real.text, null], fn);
            }
        } finally { await closeWorlds(); }
        const script = readRepo('script.js', import.meta.url);
        assert.match(bodyOf(script, 'submitStakeTx'), /showStakeError\(m, !!end && \(end\.stage === 'cancelled' \|\| end\.tone === 'neutral'\)\)/);
        assert.match(bodyOf(script, 'submitUnstakeTx'), /onError: \(err, m\) => fail\(.*, m\),/);
    });
});

describe('phones and help', () => {
    test('the links of the card are 44 px high at 640 px and below, and on a coarse pointer', () => {
        for (const d of [declsAt('.tx-card-link', 320), declsAt('.tx-card-link', 640), declsIn('.tx-card-link', '@media (pointer: coarse)')]) assert.equal(d['min-height'], '44px');
        assert.equal(declsAt('.tx-card-link', 1280)['min-height'], undefined);
    });
    test('a card taller than the screen (large text) scrolls inside itself, so its heading and Close are never cut off', () => {
        const d = declsIn('.tx-card', '');
        assert.deepEqual([d['max-height'], d['overflow-y']], ['calc(100vh - 36px)', 'auto']);
    });
    test('the page behind the "?" says what "Not confirmed" means and what to do', () => {
        const item = (topic().match(/<li><b>Not confirmed<\/b>[\s\S]*?<\/li>/) || [''])[0];
        assert.ok(item, 'no entry for Not confirmed');
        assert.match(item, /still go through/);
        assert.match(item, /replaced it with another one from your account/);
        assert.match(item, /few minutes/);
        assert.match(item, /Look up the transaction/);
        assert.match(item, /Your account/);
        assert.match(item, /[Dd]o not send it again/);
        assert.match(topic(), /<b>Not confirmed<\/b> cards stay until you close them/);
    });
});

// One look for the line of every dialog that signs: an info icon and the muted colour for an end that can still go through, the
// error icon and the red for every other one, whatever stood there before.
describe('the line in the dialogs that sign', () => {
    const open = buildTxModel(...OPEN['pool.Dropped'], SEEN), real = buildTxModel(...REAL['pool.Payment'], SEEN);
    const declined = buildTxModel({ key: 'balances.transfer' }, 'failed', null, new Error('Cancelled'), {});   // the person said no in the wallet: neutral, never red (docs/design-standards.md)
    const icon = (el) => { const i = el.querySelectorAll('i'); return i.length === 1 && i[0].getAttribute('aria-hidden') === 'true' && i[0].className; };
    const look = (el) => [el.textContent, el.getAttribute('data-state'), icon(el)];
    const NOTE = ['note', 'bx bx-info-circle ui-hint-icon'], RED = [null, 'bx bx-error-circle ui-hint-icon'], ERROR = ['error', RED[1]];
    const line = signWait.showTxLineError;
    const node = (html) => { const win = new Window({ settings }); win.document.body.innerHTML = html; return win.document.body.firstElementChild; };
    test('showTxLineError: the look follows each message, in any order, and text is never markup', () => {
        assert.equal(typeof line, 'function', 'lib/sign-wait.js has no showTxLineError');
        const el = node('<div class="staking-error" style="display: none"></div>');
        for (const [m, want] of [[open, NOTE], [real, RED], [open, NOTE], [undefined, RED], [true, NOTE], [false, RED], [declined, NOTE], [real, RED]]) {
            line(el, 'x <b>1</b>', m);
            assert.deepEqual([...look(el), el.style.display, el.getAttribute('role')], ['x <b>1</b>', ...want, 'block', null]);
        }
        line(el, 'x', real, 'error'); assert.deepEqual(look(el), ['x', ...ERROR]);
        line(el, 'x', open, 'error'); assert.deepEqual(look(el), ['x', ...NOTE]);
        line(null, 'x');
        line(el, signWait.SIGN_CLOSED_TEXT, real);
        assert.deepEqual([el.textContent, el.getAttribute('data-state'), el.getAttribute('role')], [signWait.SIGN_CLOSED_TEXT, 'note', 'status'], 'a plain stop stays the note it was');
        line(el, 'x', real); assert.deepEqual([el.getAttribute('data-state'), el.getAttribute('role')], [null, null]);
    });
    test('showTxLineError: a line that is read out at once keeps that for errors, also after a note', () => {
        const el = node('<div class="staking-error" role="alert"></div>'), role = (...a) => { line(el, ...a); return el.getAttribute('role'); };
        assert.equal(typeof line, 'function', 'lib/sign-wait.js has no showTxLineError');
        assert.deepEqual([role('a', open), role('b', real), role(signWait.SIGN_CLOSED_TEXT), role('c', real)], ['status', 'alert', 'status', 'alert']);
    });
    test('a line keeps the role it was made with for its errors, also when a close note comes first', () => {
        for (const own of ['alert', 'status']) {
            const el = node(`<div class="staking-error" role="${own}"></div>`), role = () => el.getAttribute('role');
            signWait.stopNote(el, signWait.SIGN_CLOSED_TEXT); assert.equal(role(), 'status');
            line(el, 'x', real); assert.equal(role(), own);
            line(el, 'x', open); assert.equal(role(), 'status');
            line(el, 'x', real); assert.equal(role(), own);
            signWait.stopNote(el, signWait.SIGN_CLOSED_TEXT); signWait.stopNote(el, ''); assert.equal(role(), own, 'the caller draws the error itself');
        }
    });
    test('clearTxLine: an empty line has no look and no height of its own', () => {
        const el = node('<div class="staking-error" role="alert"></div>');
        line(el, 'x', open); signWait.clearTxLine(el);
        assert.deepEqual([el.innerHTML, el.getAttribute('data-state'), el.style.display, el.getAttribute('role')], ['', null, '', 'alert']);
        signWait.clearTxLine(null);
    });
    test('the review of a multisig: neutral for an open end, a no in the wallet and a watch that stopped, red for an error, in any order', async () => {
        const w = reviewDom();
        try {
            await w.open({}); const el = globalThis.document.getElementById('multisig-review-error');
            const RED_ALERT = [...RED, 'alert'], NOTE_STATUS = [...NOTE, 'status'], now = () => [...look(el), el.getAttribute('role')];
            for (const [m, want] of [[real, RED_ALERT], [open, NOTE_STATUS], [real, RED_ALERT], [declined, NOTE_STATUS]]) {
                await w.sign(); await w.fail(m);
                assert.deepEqual(now(), [m.text, ...want]);
                await w.load(); assert.deepEqual([el.textContent, el.getAttribute('data-state'), el.style.display], ['', null, ''], 'cleared by the next review');
            }
            await w.sign(); await w.stage('unconfirmed');
            assert.deepEqual(now(), ['Submission is not confirmed. Check its status and refresh pending transactions before signing again.', ...NOTE_STATUS]);
        } finally { await w.done(); }
    });
    describe('through the real dialogs', () => {
        const FAIL = { Send: 'send-modal-error', Stake: 'stake-modal-error', Unstake: 'unstake-modal-error', Withdraw: 'unstake-modal-error', 'Save identity': 'identity-modal-error', 'Clear identity': 'identity-modal-error' };
        for (const [name, id] of Object.entries(FAIL)) test(`${name}: neutral for an open end, red again for the next error`, async () => {
            const w = world();
            try {
                const asked = []; w.run.takeSubmits((o) => asked.push(o));
                await ACTIONS[name].open(w); await flush(); w.press(ACTIONS[name].button); await flush(); if (w.question.yes()) await flush();
                assert.equal(asked.length, 1, 'not submitted');
                const red = /Unstake|Withdraw/.test(name) ? ERROR : RED;
                asked[0].onError(open.text, open); assert.deepEqual(look(w.el(id)), [open.text, ...NOTE]);
                asked[0].onError(real.text, real); assert.deepEqual(look(w.el(id)), [real.text, ...red]);
                asked[0].onError(declined.text, declined); assert.deepEqual(look(w.el(id)), [declined.text, ...NOTE], 'declined in the wallet');
                asked[0].onError(open.text, open); w.press(ACTIONS[name].button); await flush(); if (w.question.yes()) await flush();
                assert.notEqual(w.el(id).textContent, open.text);
            } finally { await closeWorlds(); }
        });
        test('Unstake everything: the same', async () => {
            const w = world();
            try {
                const asked = []; w.run.takeSubmits((o) => asked.push(o));
                await ACTIONS.Unstake.open(w); w.run.fullUnstake(); await flush(); w.press('submit-unstake-tx-btn'); await flush();
                assert.equal(asked[0].action.params.full, true);
                asked[0].onError(open.text, open); assert.deepEqual(look(w.el('unstake-modal-error')), [open.text, ...NOTE]);
                asked[0].onError(real.text, real); assert.deepEqual(look(w.el('unstake-modal-error')), [real.text, ...ERROR]);
                asked[0].onError(declined.text, declined); assert.deepEqual(look(w.el('unstake-modal-error')), [declined.text, ...NOTE], 'declined in the wallet');
            } finally { await closeWorlds(); }
        });
        test('a Send check after an open end is red, not a note', async () => {
            const w = world();
            try { w.run.showSendError(open.text, open); w.run.showSendError('Enter a recipient address.'); assert.deepEqual(look(w.el('send-modal-error')), ['Enter a recipient address.', ...RED]); }
            finally { await closeWorlds(); }
        });
        test('the vote on a referendum', async () => {
            const el = node('<div id="referendum-vote-error" class="staking-error" style="display: none"></div>'), doc = el.ownerDocument;
            doc.body.insertAdjacentHTML('beforeend', '<input id="referendum-vote-amount" value="5"><button id="submit-referendum-vote-btn"></button>');
            const scope = { ...signWait, document: doc, pendingReferendumVote: { refIndex: 2, side: 'aye' }, isPositiveNumberInput: (x) => Number(x) > 0, pdexToPlanck: String, lockPeriodDays: () => 28, globalApi: {}, fanStage: () => () => {},
                democracyView: { stage() {} }, govDetailPage: { stage() {} }, asked: [], submitSignedTx: async (o) => { scope.asked.push(o); } };
            await new Function(...Object.keys(scope), `async ${bodyOf(readRepo('script.js', import.meta.url), 'submitReferendumVote')}\nreturn submitReferendumVote();`)(...Object.values(scope));
            for (const [m, want] of [[open, NOTE], [real, RED]]) { scope.asked[0].onError(m.text, m); assert.deepEqual(look(el), [m.text, ...want]); }
        });
    });
    test('every line has a class with a look for the note, and the icon stands apart from the words', () => {
        const html = readRepo('index.html', import.meta.url);
        for (const id of ['send-modal-error', 'stake-modal-error', 'unstake-modal-error', 'identity-modal-error', 'referendum-vote-error', 'council-withdraw-error', 'treasury-spend-error'])
            assert.match(html, new RegExp(`id="${id}" class="staking-error"`), id);
        assert.equal(declsIn('.staking-error[data-state="note"]', '').color, 'var(--text-secondary)');
        assert.equal(declsIn('.ui-field-error[data-state="note"]', '').color, 'var(--text-secondary)');
        assert.equal(declsIn('.ui-field-error[data-state="note"] .bx', '').color, 'inherit');
        assert.equal(declsIn('.staking-error > .ui-hint-icon', '')['margin-right'], '6px');
        assert.equal(declsIn('.validate-msg[data-state="note"]', '').color, 'var(--text-secondary)', 'the validator pages');
        assert.equal(declsIn('[data-state="error"] > .ui-hint-icon', '').color, 'var(--accent-red)');
    });
});

describe('the forms on lib/reviewed-call-submit.js', () => {
    test('each of them shows the returned error as it is given, so its heading stays', () => {
        const read = (f) => readRepo('lib/' + f, import.meta.url), users = readdirSync(new URL('../lib/', import.meta.url))
            .filter(f => /\.js$/.test(f) && f !== 'reviewed-call-submit.js' && /submitReviewedCall\(/.test(read(f)));
        assert.equal(users.length, 16, users.join(' '));   // 15 forms and the call workspace
        // The forms give it to the shared line with its model (test/form-results.test.js), the call workspace has a line of its own.
        for (const f of users) assert.match(read(f), f === 'extrinsic-workspace.js' ? /result\.error[^;]*\)\s*status\.textContent = result\.error;/
            : /result\.error[^;]*\)\s*(\{ tracking=false; )?showTxResult\(status,result\.end,result\.error\);/, f);
    });
});

describe('the card zone', () => {
    test('phones: the buttons of the card are 44 px high like its links, Close too', () => {
        for (const sel of ['.tx-card-copy', '.tx-card-copy-address', '.tx-card-close'])
            for (const d of [declsAt(sel, 320), declsAt(sel, 640), declsIn(sel, '@media (pointer: coarse)')]) assert.equal(d['min-height'], '44px', sel);
        assert.equal(declsAt('.tx-card-close', 320)['min-width'], '44px');
        assert.equal(declsAt('.tx-card-copy', 1280)['min-height'], undefined);
        assert.deepEqual(declsAt('.tx-card-copy-address', 1280), declsAt('.tx-card-copy', 1280), 'Copy address looks like Copy details');
    });
    test('two tall cards: the zone ends at the screen and scrolls, and no card is pressed flat', () => {
        const z = declsIn('#tx-status-zone', '');
        assert.deepEqual([z['max-height'], z['overflow-y']], ['calc(100vh - 36px)', 'auto']);
        assert.equal(declsIn('.tx-card-slot', '')['flex-shrink'], '0');
    });
    test('a card whose stage changes is brought to its heading, unless the person is in another card', async () => {
        const { showTxStatus, dismissTxStatus } = await import('../lib/tx-status-card.js');
        const win = new Window({ settings }), before = globalThis.document;
        globalThis.document = win.document;
        try {
            const show = (id, status) => showTxStatus({ ...A, id }, status, null, null, SEEN);
            show('one', 'broadcast'); show('two', 'broadcast');
            const zone = win.document.getElementById('tx-status-zone'), [one, two] = zone.children;
            Object.defineProperty(one, 'offsetTop', { value: 0 }); Object.defineProperty(two, 'offsetTop', { value: 300 });
            zone.scrollTop = 0; show('two', { type: 'Dropped' }); assert.equal(zone.scrollTop, 300);
            zone.scrollTop = 7; show('two', { type: 'Dropped' }); assert.equal(zone.scrollTop, 7, 'the same stage moves nothing');
            two.dispatchEvent(new win.Event('mouseenter')); show('one', { type: 'Dropped' }); assert.equal(zone.scrollTop, 7, 'the person reads the other card');
            two.dispatchEvent(new win.Event('mouseleave')); dismissTxStatus('one'); dismissTxStatus('two');
        } finally { globalThis.document = before; await win.happyDOM.close(); }
    });
    for (const how of ['touchmove', 'wheel']) test(`${how}: a person who moved the cards is not moved by another card, a new card still shows its heading`, async () => {
        const { showTxStatus, dismissTxStatus } = await import('../lib/tx-status-card.js');
        const win = new Window({ settings }), before = globalThis.document;
        globalThis.document = win.document;
        try {
            const show = (id, status) => showTxStatus({ ...A, id }, status, null, null, SEEN), top = (el, value) => Object.defineProperty(el, 'offsetTop', { value });
            show('a' + how, 'broadcast'); show('b' + how, 'broadcast');
            const zone = win.document.getElementById('tx-status-zone'), [one, two] = zone.children, box = { full: 200 };
            top(one, 0); top(two, 300);
            Object.defineProperty(zone, 'clientHeight', { value: 200 }); Object.defineProperty(zone, 'scrollHeight', { get: () => box.full });
            one.dispatchEvent(new win.Event(how, { bubbles: true }));
            zone.scrollTop = 0; show('b' + how, 'inBlock'); assert.equal(zone.scrollTop, 300, 'nothing to scroll: the person moved nothing');
            box.full = 600; zone.scrollTop = 5;
            one.dispatchEvent(new win.Event(how, { bubbles: true }));
            show('b' + how, { type: 'Dropped' }); assert.equal(zone.scrollTop, 5, 'the person was moved');
            const put = win.HTMLElement.prototype, own = Object.getOwnPropertyDescriptor(put, 'offsetTop');
            Object.defineProperty(put, 'offsetTop', { configurable: true, get: () => 500 });
            show('c' + how, 'broadcast'); assert.equal(zone.scrollTop, 500, 'a new card shows its heading');
            if (own) Object.defineProperty(put, 'offsetTop', own); else delete put.offsetTop;
            show('b' + how, 'broadcast'); assert.equal(zone.scrollTop, 300, 'the page placed the cards last');
            for (const id of 'abc') dismissTxStatus(id + how);
        } finally { globalThis.document = before; await win.happyDOM.close(); }
    });
});
