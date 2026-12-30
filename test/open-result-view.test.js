// What a dialog shows while an earlier transaction has no known result, and what its button does then
// (lib/open-result-view.js, and the wiring of Send, Stake, Unstake and Second in script.js). No network, nothing is sent.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createOpenResults } from '../lib/open-result.js';
import { createOpenNotes } from '../lib/open-result-view.js';
import { createConfirmDialog } from '../lib/confirm-dialog.js';
import { world, closeWorlds, flush, defer, ME } from './helpers/dialog-world.js';
import { bodyOf, readRepo } from './helpers/source.js';
import { INDEX_HTML } from './helpers/head-page.js';

const SCRIPT = readRepo('script.js', import.meta.url);
const HASH = '0x' + 'ab'.repeat(32), TO = 'esRecipientAddressAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', OTHER = 'esOtherAddressBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const num = (n) => ({ toString: () => String(n) });
const signed = { isSigned: true, nonce: num(7), hash: HASH, era: { isMortalEra: true, asMortalEra: { period: num(32), phase: num(0), birth: () => num(992), death: () => num(1024) } } };
const worlds = [];
afterEach(async () => { for (const w of worlds.splice(0)) for (const x of w.trackers) x.stopWaiting(); await closeWorlds(); });

// The real dialogs and the real submit functions, on a chain the test moves.
function setup() {
    const w = world(), c = { height: 1000, nonce: 7, reads: 0, gate: null, refreshed: 0, refreshOk: true, found: { found: false }, page: 1, node: {} };
    worlds.push(w);
    const read = async () => { c.reads++; if (c.gate) await c.gate.promise; if (c.fail) throw new Error('x'); return { height: c.height, nonce: c.nonce }; };
    const open = createOpenResults({ height: () => c.height, read, lookup: async () => c.found });
    const notes = createOpenNotes({ doc: w.doc, results: open, revision: () => w.revision, node: () => c.node, page: () => c.page, refresh: async () => { c.refreshed++; return c.refreshOk; } });
    w.openPress = (o) => { w.asked = o; return notes.press(o); }; w.openNote = (o) => notes.opened(o);
    const hand = async (group, what) => { const once = open.attempt({ group, address: ME, what }), x = once.wrap({}); await x.beforeBroadcast(signed); return { entry: once.entry, ...x }; };
    const send = async (to = TO, amount = '25') => { w.run.openSendModal(); w.el('send-to-input').value = to; w.el('send-amount-input').value = amount; w.press('submit-send-tx-btn'); await flush(); };
    return { w, c, open, notes, hand, send, note: (id) => w.el(id).textContent, box: () => w.doc.querySelector('.confirm-dialog'),
        click: async (which) => { w.doc.querySelector(`.confirm-dialog [data-confirm="${which}"]`).click(); await flush(); } };
}
const pay = (to = TO, amount = '25') => ({ action: 'Transfer', amount, to });

describe('Send', () => {
    test('no earlier transfer: no chain read, no note, and the wallet is asked', async () => {
        const t = setup(); await t.send();
        assert.deepEqual([t.c.reads, t.w.signers.length, t.note('send-open-note')], [0, 1, '']);
    });
    test('the same payment while it is open: refused, nothing signed, the input stays, the link is the search for its hash', async () => {
        const t = setup(); await t.hand('send', pay()); await t.send(TO, '25.0');
        assert.equal(t.w.signers.length, 0);
        assert.match(t.note('send-open-note'), /To avoid paying twice.*until block 1,024.*Nothing was signed now\./s);
        const a = t.w.el('send-open-note').querySelector('a');
        assert.deepEqual([a.getAttribute('href'), a.getAttribute('target'), a.textContent], ['/search?q=' + HASH, '_blank', 'Open the earlier transfer']);
        assert.equal(t.w.el('send-to-input').value, TO);
        assert.equal(t.w.el('submit-send-tx-btn').disabled, false);
        assert.equal(t.w.shown('send-modal-error'), false, 'a refusal is not an error');
    });
    test('the note is there when the dialog opens, and leaves when the result is known', async () => {
        const t = setup(), tx = await t.hand('send', pay()); t.w.run.openSendModal(); await flush();
        assert.match(t.note('send-open-note'), /result is not known yet/);
        assert.doesNotMatch(t.note('send-open-note'), /Nothing was signed/);
        tx.onStage('finalized', {}); t.notes.repaint();
        assert.equal(t.note('send-open-note'), '');
    });
    test('another payment: a question, Go back has the focus, no pink button; Go back signs nothing', async () => {
        const t = setup(); await t.hand('send', pay()); await t.send(OTHER, '3');
        assert.match(t.box().textContent, /Send this one as well\?.*both can be paid/s);
        assert.equal(t.w.doc.activeElement.textContent, 'Go back');
        assert.equal(t.box().querySelector('.confirm-dialog-danger, .validate-primary'), null);
        assert.ok(t.box().querySelector(`a[href="/search?q=${HASH}"][target="_blank"]`));
        await t.click('cancel');
        assert.deepEqual([t.w.signers.length, t.w.el('send-amount-input').value, t.w.doc.activeElement.id], [0, '3', 'submit-send-tx-btn']);
        t.w.press('submit-send-tx-btn'); await flush(); await t.click('confirm');
        assert.equal(t.w.signers.length, 1);
    });
    test('gone: said once, and this press goes on', async () => {
        const t = setup(); await t.hand('send', pay()); t.c.height = 1024; await t.send();
        assert.match(t.note('send-open-note'), /can no longer go through\. No fee was charged/);
        assert.equal(t.w.signers.length, 1);
    });
    test('in a block: the question names the block, and the link is its page', async () => {
        const t = setup(); await t.hand('send', pay()); t.c.nonce = 8; t.c.found = { found: true, block: 1003 }; await t.send();
        assert.match(t.box().textContent, /Send the same transfer again\?.*is in block 1,003/s);
        assert.ok(t.box().querySelector(`a[href="/tx/1003/${HASH}"]`));
        assert.equal(t.w.signers.length, 0);
    });
    test('during the check: a second press, a close, Back, a wallet or a node change: nothing is signed', async () => {
        const cases = {
            twice: (t) => t.w.el('submit-send-tx-btn').click(),
            close: (t) => { t.w.el('close-send-modal').click(); }, back: (t) => { t.c.page++; t.w.leave(); },
            wallet: (t) => { t.w.revision++; }, node: (t) => { t.c.node = {}; }
        };
        for (const [name, act] of Object.entries(cases)) {
            const t = setup(); await t.hand('send', pay()); t.c.gate = defer(); await t.send(OTHER, '3');
            assert.match(t.w.el('submit-send-tx-btn').textContent, /Checking/, name);
            act(t); t.c.gate.resolve(); await flush();
            assert.equal(t.w.signers.length, 0, name);
            assert.equal(!!t.box(), name === 'twice', name);
            if (name === 'twice') assert.equal(t.c.reads, 2, 'the opening and one press');
        }
    });
    test('a page or wallet change while the question is open closes it: nothing is signed', async () => {
        const t = setup(); await t.hand('send', pay()); await t.send(OTHER, '3');
        t.w.revision++; t.notes.close(); await flush();
        assert.deepEqual([t.box(), t.w.signers.length], [null, 0]);
    });
    test('the check failed: it says so and still refuses', async () => {
        const t = setup(); await t.hand('send', pay()); t.c.fail = true; await t.send();
        assert.match(t.note('send-open-note'), /did not get an answer from the chain/);
        assert.equal(t.w.signers.length, 0);
    });
});

describe('Stake, Unstake, Second', () => {
    const unstake = async (t, amount = '50') => { t.w.run.openUnstakeModal(); t.w.el('unstake-amount-input').value = amount; t.w.press('submit-unstake-tx-btn'); await flush(); };
    test('an open Unstake refuses another one, with the way to the account\'s events in a new tab', async () => {
        const t = setup(); await t.hand('ledger', { action: 'Unstake', amount: '50' }); await unstake(t, '10');
        assert.match(t.note('unstake-open-note'), /An earlier Unstake of 50 PDEX.*Nothing was signed now/s);
        const a = t.w.el('unstake-open-note').querySelector('a');
        assert.deepEqual([a.getAttribute('href'), a.getAttribute('target')], [`/account/${ME}?tab=events`, '_blank']);
        assert.equal(t.w.signers.length, 0);
    });
    test('its number was used: the stake is read again, this press signs nothing, the next one does', async () => {
        const t = setup(); await t.hand('ledger', { action: 'Unstake', amount: '50' }); t.w.run.openUnstakeModal(); await flush();
        t.c.nonce = 8; t.w.el('unstake-amount-input').value = '10'; t.w.press('submit-unstake-tx-btn'); await flush();
        assert.match(t.note('unstake-open-note'), /read from the chain again/);
        assert.deepEqual([t.c.refreshed, t.w.signers.length], [1, 0]);
        t.w.press('submit-unstake-tx-btn'); await flush();
        assert.equal(t.w.signers.length, 1);
    });
    test('the stake could not be read again: the note does not say that it was', async () => {
        const t = setup(); t.c.refreshOk = false; await t.hand('ledger', { action: 'Unstake', amount: '50' }); t.w.run.openUnstakeModal(); await flush();
        t.c.nonce = 8; t.w.el('unstake-amount-input').value = '10'; t.w.press('submit-unstake-tx-btn'); await flush();
        assert.match(t.note('unstake-open-note'), /could not be read again\. Reload the page/);
        assert.equal(t.w.signers.length, 0);
    });
    test('Stake again, before it reads the chain: what the final chain has answered holds it back no longer, and is said once', async () => {
        const t = setup(); assert.deepEqual([await t.notes.settle(ME), t.c.reads], ['', 0]);
        await t.hand('ledger', { action: 'Unstake', amount: '50' });
        assert.equal(await t.notes.settle(ME), ''); assert.equal(t.open.list('ledger').entries().length, 1);
        t.c.height = 1024;
        assert.match(await t.notes.settle(ME), /Your Unstake of 50 PDEX.*can no longer go through/);
        assert.equal(t.open.list('ledger').entries().length, 0);
        const view = readRepo('lib/restake-view.js', import.meta.url), card = readRepo('lib/stake-card-view.js', import.meta.url);
        assert.ok(view.indexOf('await settle(s.address)') > 0 && view.indexOf('await settle(s.address)') < view.indexOf('withinTime(readRestake(node, s.address), checkMs);\n            if'));
        for (const src of [view, card]) assert.match(src, /\(signed\) \{ sending\.handed\(signed\); \}/, 'the signed bytes give its last block');
        assert.match(SCRIPT, /settle: \(a\) => openNotes\.settle\(a\)/);
    });
    test('Second: the refusal goes where its errors go', async () => {
        const t = setup(), said = []; await t.hand('second:4', { action: 'Second', amount: '100' });
        const once = await t.notes.press({ group: 'second:4', address: ME, what: { action: 'Second', amount: '100' }, say: (m) => said.push(m) });
        assert.equal(once, null); assert.match(said[0], /An earlier Second of 100 PDEX/);
    });
});

describe('the wiring', () => {
    const CALLS = [['submitSendTx', "group: 'send'"], ['submitStakeTx', "group: 'ledger'"], ['submitUnstakeTx', "group: 'ledger'"], ['secondPublicProposal', "group: 'second:' + idx"]];
    test('each covered action asks, stops on null and passes the attempt on; Stake again never makes one', () => {
        for (const [fn, group] of CALLS) {
            const body = bodyOf(SCRIPT, fn);
            assert.ok(body.includes('await openPress({ ' + group), fn);
            assert.match(body, /once === null\) return/, fn);
        }
        assert.equal(bodyOf(SCRIPT, 'submitUnstakeTx').split('await openPress(').length, 3, 'both calls of Unstake');
        assert.doesNotMatch(bodyOf(SCRIPT, 'submitRestakeTx'), /openPress|once/);
        const body = bodyOf(SCRIPT, 'submitSignedTx');
        assert.ok(body.indexOf('once.wrap(') > 0 && body.indexOf('once.wrap(') < body.indexOf('const stage ='));
    });
    test('what is built, signed and sent is the same with and without once: transfer, stake, unstake, second', async () => {
        const flows = {
            transfer: (t) => t.send(),
            unstake: async (t) => { t.w.run.openUnstakeModal(); t.w.el('unstake-amount-input').value = '10'; t.w.press('submit-unstake-tx-btn'); await flush(); },
        };
        const run = async (once, start) => {
            const t = setup(), built = [], options = [], sent = []; if (!once) t.w.openPress = null;
            const sign = t.w.tx.signAsync; t.w.tx.signAsync = (who, o) => { options.push([who, Object.keys(o).sort()]); return sign(who, o); };
            const bytes = Object.freeze({ ...signed, send: async function () { sent.push(this === bytes); return () => {}; } });
            await start(t, built); await t.w.answer(); assert.equal(t.w.signs.length, 1);
            t.w.signs[0].resolve(bytes); await flush();
            return JSON.stringify([built, options, sent]);
        };
        for (const [name, start] of Object.entries(flows)) assert.equal(await run(true, start), await run(false, start), name);
        // Stake and Second hand the same option to the same submitSignedTx; there it only wraps the three callbacks.
        const body = bodyOf(SCRIPT, 'submitSignedTx');
        assert.equal(body.replace(/\/\/.*$/gm, '').match(/\bonce\b/g).length, 3, 'the option, the test and the wrap');
        for (const [fn, build] of [['submitStakeTx', 'buildTx: (api) => buildStakeTx(api, plan, { stash: data.address })'], ['secondPublicProposal', 'buildSecondTx(api, idx, seconds)']]) assert.ok(bodyOf(SCRIPT, fn).includes(build), fn);
    });
    test('the notes stand directly above the error line of their dialog and are announced', () => {
        for (const id of ['stake', 'send', 'unstake']) {
            assert.match(INDEX_HTML, new RegExp(`<div id="${id}-open-note" class="open-note" role="status"></div>\\s*<div id="${id}-modal-error"`), id);
        }
    });
    test('confirm dialog: a plain second button and a link inside the focus ring', async () => {
        const t = setup(), ask = createConfirmDialog(t.w.doc, { title: 'T', confirmLabel: 'Yes', cancelLabel: 'No', plain: true });
        const answer = ask('x', { link: { href: '/a', text: 'Look' } });
        const [link, no, yes] = [t.box().querySelector('a'), ...t.box().querySelectorAll('button')];
        assert.equal(yes.className, 'confirm-dialog-plain'); assert.equal(t.w.doc.activeElement, no);
        yes.focus(); yes.dispatchEvent(new t.w.win.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
        assert.equal(t.w.doc.activeElement, link);
        no.click(); assert.equal(await answer, false);
    });
});
