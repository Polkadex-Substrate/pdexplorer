// The note about an open transaction keeps checking while its dialog is on screen: each new block the page hears of lets
// lib/open-result-view.js read the chain again, and the note changes once, when there is an answer. No network, nothing is sent.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as openResultLib from '../lib/open-result.js';
import { createOpenStore } from '../lib/open-result-store.js';
import { createUnknownResults } from '../lib/restake.js';
import { createOpenNotes } from '../lib/open-result-view.js';
import { world, closeWorlds, flush, defer, ME } from './helpers/dialog-world.js';
import { readRepo } from './helpers/source.js';

const { createOpenResults, OR_COPY } = openResultLib, SCRIPT = readRepo('script.js', import.meta.url);
const HASH = '0x' + 'ab'.repeat(32), TO = 'esRecipientAddressAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', OTHER = 'esOtherAddressBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const num = (n) => ({ toString: () => String(n) });
const signed = { isSigned: true, nonce: num(7), hash: HASH, era: { isMortalEra: true, asMortalEra: { period: num(32), phase: num(0), birth: () => num(992), death: () => num(1024) } } };
const pay = (to = TO, amount = '25') => ({ action: 'Transfer', amount, to });
const KEEPS = /This can take until block 1,024, about 5 minutes at most\. This page keeps checking\./, FOUND = { found: true, block: 1003 };
const worlds = [];
afterEach(async () => { for (const w of worlds.splice(0)) for (const x of w.trackers) x.stopWaiting(); await closeWorlds(); });
const until = async (is, what) => { for (let i = 0; i < 1000 && !is(); i++) await new Promise(r => setTimeout(r, 5)); assert.ok(is(), what); };

// The real dialogs and the real submit functions, on a chain the test moves. block(): the page hears of a new one.
function setup(make = null) {
    const w = world(), c = { height: 1000, nonce: 7, reads: 0, gate: null, refreshed: 0, refreshOk: true, refreshGate: null, found: { found: false, fromBlock: 1100, toBlock: 901 }, page: 1, node: {} };
    worlds.push(w);
    const read = async () => { c.reads++; const { height, nonce, gate } = c; if (gate) await gate.promise; if (c.fail) throw new Error('x'); return gate ? { height: c.height, nonce: c.nonce } : { height, nonce }; };
    const refresh = async () => { c.refreshed++; if (c.refreshGate) await c.refreshGate.promise; return c.refreshOk; };
    const open = createOpenResults({ height: () => c.height, read, lookup: async () => c.found });
    const notes = createOpenNotes({ doc: w.doc, results: open, revision: () => w.revision, node: () => c.node, page: () => c.page, refresh });
    w.openPress = (o) => notes.press(o); w.openNote = (o) => notes.opened(o);
    const hand = async (group, what, bytes = signed) => { const once = open.attempt({ group, address: ME, what, over: open.list(group).entries().slice() }), x = once.wrap({}); await x.beforeBroadcast(bytes); return { entry: once.entry, ...x }; };
    return { w, c, open, notes, hand, el: (id) => w.el(id), note: (id) => w.el(id).textContent,
        block: () => { if (notes.newBlock) notes.newBlock(); return flush(); } };
}
// How often a note is drawn.
function draws(el) {
    const own = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'innerHTML') || Object.getOwnPropertyDescriptor(el.ownerDocument.defaultView.Element.prototype, 'innerHTML'), x = { n: 0 };
    Object.defineProperty(el, 'innerHTML', { configurable: true, get() { return own.get.call(this); }, set(v) { x.n++; own.set.call(this, v); } });
    return x;
}
const D = {
    Send: { group: 'send', what: pay(), slot: 'send-open-note', modal: 'send-modal', button: 'submit-send-tx-btn', close: 'close-send-modal', input: 'send-amount-input', open: (w) => w.run.openSendModal() },
    Stake: { group: 'ledger', what: { action: 'Stake', amount: '50' }, slot: 'stake-open-note', modal: 'stake-modal', button: 'submit-stake-tx-btn', close: 'close-stake-modal', input: 'stake-amount-input', open: (w) => w.run.openStakeModal() },
    Unstake: { group: 'ledger', what: { action: 'Unstake', amount: '50' }, slot: 'unstake-open-note', modal: 'unstake-modal', button: 'submit-unstake-tx-btn', close: 'close-unstake-modal', input: 'unstake-amount-input', open: (w) => w.run.openUnstakeModal() }
};
// The dialog is open, its note says that the earlier one is open, and the opening has read the chain once.
async function opened(name) {
    const t = setup(), d = D[name]; await t.hand(d.group, d.what); await d.open(t.w);
    await until(() => /block 1,024/.test(t.note(d.slot)), name + ': the note');
    if (name === 'Send') await until(() => t.w.doc.activeElement === t.el('send-to-input'), 'the dialog is ready');   // its cursor comes a moment later
    assert.equal(t.c.reads, 1); await flush();
    return Object.assign(t, { d, say: () => t.note(d.slot), press: () => { t.w.press(d.button); return flush(); } });
}
const box = (t) => t.w.doc.querySelector('.confirm-dialog');

describe('the note changes by itself', () => {
    const over = /An earlier (un)?stake of 50 PDEX is settled.*The amounts here were read from the chain again\. Check them before you sign\.$/;
    const answers = {
        landed: { Send: [(c) => { c.nonce = 8; c.found = FOUND; }, /Your transfer of 25 PDEX to .* is in block 1,003\. Its page shows whether it succeeded\./] },
        used: { Send: [(c) => { c.nonce = 8; }, /is settled: it went through, or another transaction took its place\. This page did not find it/], Stake: [(c) => { c.nonce = 8; }, over], Unstake: [(c) => { c.nonce = 8; }, over] },
        gone: Object.fromEntries(['Send', 'Stake', 'Unstake'].map(n => [n, [(c) => { c.height = 1024; }, /did not go through and can no longer go through\. No fee was charged for it\.$/]]))
    };
    for (const [state, per] of Object.entries(answers)) for (const [name, [move, words]] of Object.entries(per)) {
        test(`${name}, ${state}: said once, without a press; typed text, focus and button stay, nothing is signed`, async () => {
            const t = await opened(name), { w, c, d } = t, input = t.el(d.input), b = t.el(d.button);
            input.value = '12.5'; input.focus(); const before = [b.disabled, b.outerHTML], drawn = draws(t.el(d.slot));
            await t.block(); assert.equal(c.reads, 2); assert.equal(drawn.n, 0, 'still open: not drawn again');
            move(c); await t.block(); await until(() => words.test(t.say()), `${name} ${state}: ${t.say()}`);
            assert.equal(drawn.n, 1, 'one change'); assert.doesNotMatch(t.say(), /Nothing was signed/);
            assert.deepEqual([input.value, w.doc.activeElement, b.disabled, b.outerHTML], ['12.5', input, ...before]);
            assert.equal(c.refreshed, state === 'used' && name !== 'Send' ? 1 : 0);
            const reads = c.reads; await t.block(); assert.deepEqual([c.reads, drawn.n], [reads, 1], 'nothing is open any more');
            assert.deepEqual([w.signers.length, w.signs.length, box(t)], [0, 0, null]);
            assert.equal(w.shown(d.modal), true);
        });
    }
    test('landed: the link is the page of its block, and the cursor on the old link goes to the new one', async () => {
        const t = await opened('Send'), el = t.el('send-open-note'); el.querySelector('a').focus();
        t.c.nonce = 8; t.c.found = FOUND; await t.block(); await until(() => /is in block 1,003/.test(t.say()), 'landed');
        assert.equal(el.querySelector('a').getAttribute('href'), `/tx/1003/${HASH}`); assert.ok(el.querySelector('.ui-panel.is-info'));
        assert.equal(t.w.doc.activeElement, el.querySelector('a'));
    });
    test('gone while the cursor is on its link: the cursor stays in the note', async () => {
        const t = await opened('Send'), el = t.el('send-open-note'); el.querySelector('a').focus();
        t.c.height = 1024; await t.block(); await until(() => /can no longer go through/.test(t.say()), 'gone');
        assert.equal(el.querySelector('a'), null); assert.equal(t.w.doc.activeElement, el);
    });
    test('the amounts could not be read again: it says so, and the next press still refuses', async () => {
        const t = await opened('Unstake'); t.c.nonce = 8; t.c.refreshOk = false; await t.block();
        await until(() => /could not be read again\. Reload the page\. Nothing can be signed until then\.$/.test(t.say()), 'old amounts');
        t.el('unstake-amount-input').value = '10'; await t.press(); assert.equal(t.w.signers.length, 0); assert.equal(t.c.refreshed, 2);
    });
    test('no answer when the dialog opened: a later block still brings the result', async () => {
        const t = setup(); await t.hand('send', pay()); t.c.fail = true; t.w.run.openSendModal(); await until(() => /did not get an answer from the chain/.test(t.note('send-open-note')), 'no answer');
        assert.match(t.note('send-open-note'), /This can take until block 1,024, about 5 minutes at most\. The check did not get an answer/);
        t.c.fail = false; t.c.nonce = 8; t.c.found = FOUND; await t.block(); await until(() => /is in block 1,003/.test(t.note('send-open-note')), 'landed');
    });
    test('two open ones: the answered one changes, the other keeps its words and is asked about again', async () => {
        const t = setup(); await t.hand('send', pay()); await t.hand('send', pay(OTHER, '3'), { ...signed, nonce: num(8), hash: '0x' + 'cd'.repeat(32) });
        t.w.run.openSendModal(); await until(() => /block 1,024/.test(t.note('send-open-note')), 'the note');
        const panels = () => Array.from(t.el('send-open-note').querySelectorAll('.ui-panel')).map(p => p.textContent), second = panels()[1];
        t.c.nonce = 8; t.c.found = FOUND; await t.block(); await until(() => /is in block 1,003/.test(panels()[0]), 'the first');
        assert.equal(panels()[1], second); const reads = t.c.reads; await t.block(); assert.equal(t.c.reads, reads + 1);
    });
    test('one that is sent after the dialog opened does not come into its note', async () => {
        const t = await opened('Send'); await t.hand('send', pay(OTHER, '3'), { ...signed, nonce: num(8) });
        t.c.nonce = 8; t.c.found = FOUND; await t.block(); await until(() => /is in block 1,003/.test(t.say()), 'landed');
        assert.equal(t.el('send-open-note').querySelectorAll('.ui-panel').length, 1);
    });
});

describe('when it does not read', () => {
    test('no note, a closed dialog, a hidden tab: not one read; and it goes on when the tab is back', async () => {
        const none = setup(); none.w.run.openSendModal(); await none.block(); assert.equal(none.c.reads, 0, 'no note');
        for (const name of Object.keys(D)) {
            const t = await opened(name); Object.defineProperty(t.w.doc, 'visibilityState', { configurable: true, value: 'hidden' });
            await t.block(); assert.equal(t.c.reads, 1, name + ': hidden');
            Object.defineProperty(t.w.doc, 'visibilityState', { configurable: true, value: 'visible' });
            await t.block(); assert.equal(t.c.reads, 2, name + ': back');
            t.el(d(name).close).click(); await flush(); assert.equal(t.w.shown(d(name).modal), false);
            await t.block(); assert.equal(t.c.reads, 2, name + ': closed');
        }
    });
    const d = (name) => D[name];
    test('one at a time: a slow one is not followed by a second', async () => {
        const t = await opened('Send'); t.c.gate = defer(); await t.block(); await t.block(); await t.block(); assert.equal(t.c.reads, 2);
        t.c.gate.resolve(); t.c.gate = null; await flush(); await t.block(); assert.equal(t.c.reads, 3);
    });
    test('not while the opening reads, while a press checks, while the question is open, or while the wallet is asked', async () => {
        const t = setup(); await t.hand('send', pay()); t.c.gate = defer(); t.w.run.openSendModal(); await flush(); assert.equal(t.c.reads, 1);
        await t.block(); assert.equal(t.c.reads, 1, 'the opening'); t.c.gate.resolve(); t.c.gate = null;
        await until(() => /block 1,024/.test(t.note('send-open-note')) && t.w.doc.activeElement === t.el('send-to-input'), 'ready');
        t.el('send-to-input').value = OTHER; t.el('send-amount-input').value = '3';
        t.c.gate = defer(); t.w.press('submit-send-tx-btn'); await flush(); assert.equal(t.c.reads, 2); await t.block(); assert.equal(t.c.reads, 2, 'the press');
        t.c.gate.resolve(); t.c.gate = null; await until(() => box(t), 'the question'); await t.block(); assert.equal(t.c.reads, 2, 'the question');
        box(t).querySelector('[data-confirm="confirm"]').click(); await until(() => t.w.signers.length === 1, 'the wallet'); await t.block(); assert.equal(t.c.reads, 2, 'the wallet');
        t.el('close-send-modal').click(); await flush(); assert.equal(t.w.signs.length, 0);
    });
    test('after Go back and after a refusal it goes on', async () => {
        const t = await opened('Send'); t.el('send-to-input').value = OTHER; t.el('send-amount-input').value = '3';
        await t.press(); await until(() => box(t), 'the question'); box(t).querySelector('[data-confirm="cancel"]').click(); await flush();
        const reads = t.c.reads; await t.block(); assert.equal(t.c.reads, reads + 1); await flush();
        t.el('send-to-input').value = TO; t.el('send-amount-input').value = '25'; await t.press(); assert.match(t.say(), /Nothing was signed now\./);
        t.c.nonce = 8; t.c.found = FOUND; await t.block(); await until(() => /is in block 1,003/.test(t.say()), 'landed'); assert.doesNotMatch(t.say(), /Nothing was signed/);
    });
});

describe('an answer that comes too late', () => {
    test('closed, another wallet, another node, another page: nothing is drawn and no amounts are read', async () => {
        const cases = { closed: (t) => t.el('close-unstake-modal').click(), wallet: (t) => { t.w.revision++; }, node: (t) => { t.c.node = {}; }, page: (t) => { t.c.page++; } };
        for (const [name, act] of Object.entries(cases)) {
            const t = await opened('Unstake'); t.c.gate = defer(); await t.block(); assert.equal(t.c.reads, 2, name);
            const was = t.say(), drawn = draws(t.el('unstake-open-note')); act(t); t.c.nonce = 8; t.c.gate.resolve(); t.c.gate = null; await flush();
            assert.deepEqual([t.say(), drawn.n, t.c.refreshed], [was, 0, 0], name);
            assert.equal(t.open.list('ledger').entries().length, 1, name + ': it is not over, it was not said');
        }
    });
    test('closed and opened again: the opening says it, with amounts of its own read', async () => {
        for (const during of ['gate', 'refreshGate']) {
            const t = await opened('Unstake'), gate = defer(); t.c[during] = gate; t.c.nonce = 8; await t.block(); assert.deepEqual([t.c.reads, t.c.refreshed], [2, during === 'gate' ? 0 : 1]);
            t.el('close-unstake-modal').click(); t.c[during] = null; gate.resolve(); await flush(); assert.doesNotMatch(t.say(), /read from the chain again/, during);
            t.w.run.openUnstakeModal(); await until(() => /read from the chain again/.test(t.say()), during); assert.equal(t.c.refreshed, during === 'gate' ? 1 : 2);
        }
    });
    test('the amounts were being read when the dialog was opened again: the old check does not end it', async () => {
        const t = await opened('Unstake'), gate = defer(); t.c.refreshGate = gate; t.c.nonce = 8; await t.block(); assert.equal(t.c.refreshed, 1);
        t.el('close-unstake-modal').click(); t.w.run.openUnstakeModal(); gate.resolve(); t.c.refreshGate = null;
        await until(() => /read from the chain again/.test(t.say()), 'the opening says it');
    });
});

describe('the next press', () => {
    test('landed by itself: the same payment is still a question, and nothing is signed before its answer', async () => {
        const t = await opened('Send'); t.c.nonce = 8; t.c.found = FOUND; await t.block(); await until(() => /is in block 1,003/.test(t.say()), 'landed');
        t.el('send-to-input').value = TO; t.el('send-amount-input').value = '25'; await t.press(); await until(() => box(t), 'the question');
        assert.match(box(t).textContent, /Send the same transfer again\?/); assert.equal(t.w.signers.length, 0);
    });
    test('still open: the press makes its own check and refuses; another payment is asked about', async () => {
        const t = await opened('Send'); await t.block(); assert.equal(t.c.reads, 2);
        t.el('send-to-input').value = TO; t.el('send-amount-input').value = '25'; await t.press(); assert.equal(t.c.reads, 3);
        assert.match(t.say(), /This page keeps checking\. Nothing was signed now\./); assert.equal(t.w.signers.length, 0);
        t.el('send-to-input').value = OTHER; await t.press(); await until(() => box(t), 'the question'); assert.equal(t.w.signers.length, 0);
    });
    test('a press while the check is on its way waits for it: a used one signs nothing, and is said', async () => {
        const t = await opened('Unstake'); t.c.gate = defer(); await t.block(); t.el('unstake-amount-input').value = '10';
        await t.press(); assert.equal(t.w.signers.length, 0); t.c.nonce = 8; t.c.gate.resolve(); t.c.gate = null;
        await until(() => /read from the chain again/.test(t.say()), 'said'); await flush(); assert.equal(t.w.signers.length, 0);
        await until(() => !t.el('submit-unstake-tx-btn').disabled, 'the button is back'); await t.press(); assert.equal(t.w.signers.length, 1, 'the next one signs');
    });
    test('a press while the check is on its way, still open: its own check after that one', async () => {
        const t = await opened('Send'); t.c.gate = defer(); await t.block(); t.el('send-to-input').value = TO; t.el('send-amount-input').value = '25';
        await t.press(); assert.equal(t.c.reads, 2); t.c.gate.resolve(); t.c.gate = null; await until(() => /Nothing was signed now\./.test(t.say()), 'refused');
        assert.deepEqual([t.c.reads, t.w.signers.length], [3, 0]);
    });
});

describe('after the review', () => {
    test('the stake moved and the note said it by itself: the next press still stops once, with fresh amounts, and signs nothing', async () => {
        const t = await opened('Unstake'); t.c.nonce = 8; await t.block(); await until(() => /read from the chain again\. Check them before you sign\.$/.test(t.say()), 'said');
        assert.deepEqual([t.c.refreshed, t.open.list('ledger').entries().length], [1, 1]);
        t.el('unstake-amount-input').value = '10'; await t.press(); await until(() => /Nothing was signed now\.$/.test(t.say()), 'stopped once');
        assert.deepEqual([t.c.refreshed, t.w.signers.length, t.open.list('ledger').entries().length], [2, 0, 0]);
        await until(() => !t.el('submit-unstake-tx-btn').disabled, 'the button is back'); await t.press(); assert.equal(t.w.signers.length, 1, 'the next one signs');
    });
    test('the same for Stake, with the press its dialog makes', async () => {
        const t = await opened('Stake'), press = () => t.notes.press({ group: 'ledger', address: ME, what: { action: 'Stake', amount: '10' }, slot: 'stake-open-note', button: 'submit-stake-tx-btn' });
        t.c.nonce = 8; await t.block(); await until(() => /read from the chain again\. Check them before you sign\.$/.test(t.say()), 'said');
        assert.equal(await press(), null, 'stopped once'); assert.match(t.say(), /Nothing was signed now\.$/); assert.ok(await press(), 'the next one goes on');
    });
    test('the opening got no answer, a later check did: the note says that it keeps checking, once', async () => {
        const t = setup(), d = D.Send; await t.hand(d.group, d.what); t.c.fail = true; await d.open(t.w); await until(() => /did not get an answer/.test(t.note(d.slot)), 'no answer');
        await t.block(); const drawn = draws(t.el(d.slot)); assert.match(t.note(d.slot), /did not get an answer/);
        t.c.fail = false; await t.block(); await until(() => KEEPS.test(t.note(d.slot)), 'keeps checking'); assert.doesNotMatch(t.note(d.slot), /did not get an answer/);
        await t.block(); t.c.fail = true; await t.block(); assert.equal(drawn.n, 1, 'one that fails later is not read out'); assert.match(t.note(d.slot), KEEPS);
    });
    test('two notes, the cursor on the second link: it stays there when the first one changes', async () => {
        const t = setup(), d = D.Send, second = { ...signed, nonce: num(9), hash: '0x' + 'cd'.repeat(32) }; await t.hand('send', pay()); await t.hand('send', pay(OTHER, '3'), second);
        await d.open(t.w); await until(() => t.el(d.slot).querySelectorAll('a').length === 2 && t.w.doc.activeElement === t.el('send-to-input'), 'two links'); await flush();
        const link = t.el(d.slot).querySelectorAll('a')[1], to = link.getAttribute('href'); link.focus(); t.c.nonce = 8; t.c.found = FOUND; await t.block();
        await until(() => /is in block 1,003/.test(t.note(d.slot)), 'the first one landed'); assert.equal(t.w.doc.activeElement.getAttribute('href'), to);
    });
});

describe('the words and the wiring', () => {
    test('a note of a dialog says that the page keeps checking; where nothing checks, the button is named', async () => {
        assert.equal(OR_COPY['OR-12'], 'This can take until block {block}, about {minutes} at most. Press the button again to check.');
        assert.equal(OR_COPY['OR-12a'], 'This can take until block {block}, about {minutes} at most.');
        assert.equal(OR_COPY['OR-12c'], 'This can take until block {block}, about {minutes} at most. This page keeps checking.');
        for (const name of Object.keys(D)) assert.match((await opened(name)).say(), KEEPS, name);
        const t = setup(), said = []; await t.hand('second:4', { action: 'Second', n: 4 });
        await t.notes.press({ group: 'second:4', address: ME, what: { action: 'Second', n: 4 }, say: (m) => said.push(m) });
        assert.match(said[0], /at most\. Press the button again to check\. Nothing was signed now\.$/);
    });
    test('the help says it too', () => {
        const help = readRepo('lib/help-topics.js', import.meta.url);
        assert.doesNotMatch(help, /Press the button again later and the page checks the chain/);
        assert.equal(help.split('While the dialog is open, the page keeps checking the chain and shows the result when it knows it.').length, 3);
    });
    test('script.js: each block the page hears of reaches the note', async () => {
        const at = SCRIPT.indexOf('const pageHead = createPageHead()'), code = SCRIPT.slice(at, SCRIPT.indexOf('function restakeDialogView()', at)), w = world(), chain = { height: 1000, nonce: 7 }; worlds.push(w);
        const account = { system: { account: async () => ({ nonce: num(chain.nonce) }) } };
        const globalApi = { query: account, at: async () => ({ query: account }), rpc: { chain: { getFinalizedHead: async () => 'final', getHeader: async () => ({ number: num(chain.height) }) } } };
        const names = { ...openResultLib, createOpenStore, window: { localStorage: null, addEventListener() {} }, createOpenNotes, createUnknownResults, globalApi, routeGeneration: 1, isSameAddress: (a, b) => a === b, fetchApiJson: async () => FOUND, walletSession: { revision: () => 1 }, stakeRefresh: { again: async () => false }, document: w.doc };
        const s = new Function(...Object.keys(names), code + '; return { seenHead, openResults, openNotes };')(...Object.values(names));
        s.seenHead(1000); await s.openResults.attempt({ group: 'send', address: ME, what: pay() }).wrap({}).beforeBroadcast(signed);
        w.openNote = (o) => s.openNotes.opened(o); w.run.openSendModal(); await until(() => /until block|ends at block/.test(w.el('send-open-note').textContent), 'the note');
        chain.nonce = 8; s.seenHead(1005); await until(() => /is in block 1,003/.test(w.el('send-open-note').textContent), 'landed without a press');
    });
});
