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
import { declsAt, declsIn } from './helpers/phone-width.js';
import { world, closeWorlds, settings } from './helpers/dialog-world.js';
import { bodyOf, readRepo } from './helpers/source.js';
import { Window } from 'happy-dom';

const { buildTxModel, txCardHtml } = T;
const notConfirmed = (m) => typeof T.notConfirmed === 'function' && T.notConfirmed(m);
const HASH = '0x' + 'ab'.repeat(32), ME = 'e' + 'x'.repeat(47);
const A = { id: 't', key: 'balances.transfer', label: 'Transfer', params: { amount: '25', to: 'e' + 'y'.repeat(47) } };
const SEEN = { txHash: HASH, sentBlock: 99, address: ME };
const thrown = (text) => [A, 'failed', null, new Error(text)];
// Each of the five, as the tracker gives it to the card.
const OPEN = {
    'pool.Dropped': [A, { type: 'Dropped' }, null, null],
    'pool.Invalid': [A, { type: 'Invalid' }, null, null],
    'pool.FinalityTimeout': [A, { type: 'FinalityTimeout' }, null, null],
    'pool.Nonce': thrown('1014: Priority is too low: (1 vs 1)'),
    'net.ConnectionLost': thrown('WebSocket disconnected')
};
const REAL = {
    'pool.Usurped': [A, { type: 'Usurped' }, null, null],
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
    test('in a block whose result could not be read: not confirmed, with the block', () => {
        const m = buildTxModel(...OPEN['pool.FinalityTimeout'], { ...SEEN, blockNumber: 9 });
        assert.deepEqual([m.stageText, m.tone, m.links], ['Not confirmed', 'neutral', [{ href: '/block/9', label: 'Block #9' }, ACCOUNT]]);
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
    const open = buildTxModel(...OPEN['pool.Dropped'], SEEN), real = buildTxModel(...REAL['pool.Usurped'], SEEN);
    test('democracy rows and governance pages: the words in a neutral box, read politely', () => {
        const box = (m, draw) => { const map = new Map(); demPendingStage(map, 'ref:2', 'aye', 'failed', m); return draw(map.get('ref:2')); };
        const cells = (p) => JSON.stringify(democracyCells({ pdex: String, num: String, esc: escapeHtml, pending: () => p, myVote: () => null }).cell('ref', { refIndex: 2, status: 'Ongoing', tallyKnown: 1 }, 'vote'));
        const pageOf = (p) => renderGovActions(govActionModel({ kind: 'referendum', id: '2', index: 2, status: 'Ongoing', endBlock: 1200, currentBlock: 1000, timeline: [], sources: { chain: true } }, { account: 'x', pending: p }), { esc: escapeHtml });
        for (const draw of [cells, pageOf]) {
            assert.match(box(open, draw).replaceAll('\\"', '"'), /class="motion-tx-error is-unconfirmed" role="status">One node dropped/);
            assert.match(box(real, draw).replaceAll('\\"', '"'), /class="motion-tx-error" role="alert">Another transaction/);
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
        assert.match(bodyOf(script, 'submitUnstakeTx'), /onError: \(err, m\) => fail\(.*, notConfirmed\(m\)\),/);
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
        assert.match(item, /few minutes/);
        assert.match(item, /Look up the transaction/);
        assert.match(item, /Your account/);
        assert.match(item, /[Dd]o not send it again/);
        assert.match(topic(), /<b>Not confirmed<\/b> cards stay until you close them/);
    });
});
