// What a dialog shows while an earlier transaction has no known result, and what its button does then
// (lib/open-result-view.js, and the wiring of Send, Stake, Unstake and Second in script.js). No network, nothing is sent.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as openResultLib from '../lib/open-result.js';
import { createUnknownResults } from '../lib/restake.js';
import { createOpenNotes } from '../lib/open-result-view.js';
import { createConfirmDialog } from '../lib/confirm-dialog.js';
import { world, closeWorlds, flush, defer, ME } from './helpers/dialog-world.js';
import { bodyOf, readRepo } from './helpers/source.js';
import { INDEX_HTML } from './helpers/head-page.js';

const { createOpenResults } = openResultLib;
const storeLib = await import('../lib/open-result-store.js').catch((e) => { if (e && e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; });   // the wiring makes the store too
const SCRIPT = readRepo('script.js', import.meta.url);
const HASH = '0x' + 'ab'.repeat(32), TO = 'esRecipientAddressAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', OTHER = 'esOtherAddressBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const num = (n) => ({ toString: () => String(n) });
const signed = { isSigned: true, nonce: num(7), hash: HASH, era: { isMortalEra: true, asMortalEra: { period: num(32), phase: num(0), birth: () => num(992), death: () => num(1024) } } };
const worlds = [];
afterEach(async () => { for (const w of worlds.splice(0)) for (const x of w.trackers) x.stopWaiting(); await closeWorlds(); });

// The real dialogs and the real submit functions, on a chain the test moves.
function setup() {
    const w = world(), c = { height: 1000, nonce: 7, reads: 0, gate: null, refreshed: 0, refreshOk: true, found: { found: false, fromBlock: 1100, toBlock: 901 }, page: 1, node: {} };
    worlds.push(w);
    const read = async () => { c.reads++; if (c.gate) await c.gate.promise; if (c.fail) throw new Error('x'); return { height: c.height, nonce: c.nonce }; };
    const open = createOpenResults({ height: () => c.height, read, lookup: async () => c.found });
    const notes = createOpenNotes({ doc: w.doc, results: open, revision: () => w.revision, node: () => c.node, page: () => c.page, refresh: async () => { c.refreshed++; return c.refreshOk; } });
    w.openPress = (o) => { w.asked = o; return notes.press(o); }; w.openNote = (o) => notes.opened(o);
    const hand = async (group, what) => { const once = open.attempt({ group, address: ME, what }), x = once.wrap({}); await x.beforeBroadcast(signed); return { entry: once.entry, ...x }; };
    // The dialog puts the cursor in the recipient field shortly after it opens (a timer): a person presses after that, so the test does too.
    const ready = async () => { for (let i = 0; i < 500 && w.doc.activeElement !== w.el('send-to-input'); i++) await new Promise(r => setTimeout(r, 10)); assert.equal(w.doc.activeElement.id, 'send-to-input', 'the dialog is ready'); };
    const send = async (to = TO, amount = '25') => { w.doc.activeElement?.blur?.(); w.run.openSendModal(); await ready(); w.el('send-to-input').value = to; w.el('send-amount-input').value = amount; w.press('submit-send-tx-btn'); await flush(); };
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
        assert.match(t.note('send-open-note'), /To avoid paying twice.*ends at block 1,024.*Nothing was signed now\./s);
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
        assert.match(t.box().textContent, /Send the same transfer again\?.*is in block 1,003\. Its page shows whether it succeeded\./s);
        assert.ok(t.box().querySelector(`a[href="/tx/1003/${HASH}"]`));
        assert.equal(t.w.signers.length, 0);
    });
    test('in a block: the note informs, it does not warn; a proven transfer is not read again at a press', async () => {
        const t = setup(); await t.hand('send', pay()); t.c.nonce = 8; t.c.found = { found: true, block: 1003 }; t.w.run.openSendModal(); await flush();
        const panel = t.w.el('send-open-note').querySelector('.ui-panel');
        assert.ok(panel.classList.contains('is-info') && !panel.classList.contains('is-warn')); assert.ok(panel.querySelector('.bx-info-circle'));
        assert.equal(t.c.reads, 1); await t.send(OTHER, '3');
        assert.deepEqual([t.c.reads, t.w.signers.length], [1, 1]);
    });
    test('the search got no answer: a question, not "did not go through"', async () => {
        const t = setup(); await t.hand('send', pay()); t.c.height = 1024; t.c.found = null; await t.send();
        assert.match(t.box().textContent, /search for it got no answer.*Send it a second time/s); assert.equal(t.w.signers.length, 0);
    });
    test('the links say that they open a new tab, and are 44 px high', async () => {
        const t = setup(); await t.hand('send', pay()); await t.send(OTHER, '3');
        for (const a of [t.w.el('send-open-note').querySelector('a'), t.box().querySelector('a')]) assert.equal(a.getAttribute('aria-label'), 'Open the earlier transfer (opens in a new tab)');
        assert.match(readRepo('styles.css', import.meta.url), /\n\.open-note-link \{ display: flex; align-items: center; min-height: 44px;/);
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
        assert.match(t.note('unstake-open-note'), /An earlier unstake of 50 PDEX.*Nothing was signed now/s);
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
        assert.match(t.note('unstake-open-note'), /could not be read again\. Reload the page\. Nothing can be signed until then\.$/);
        assert.equal(t.w.signers.length, 0);
        // It keeps refusing, also what was on its way to the wallet, until the amounts were read.
        const reads = t.c.reads; t.w.press('submit-unstake-tx-btn'); await flush();
        assert.deepEqual([t.w.signers.length, t.c.refreshed, t.c.reads], [0, 2, reads], 'the amounts are tried again, the proof is not');
        await assert.rejects(t.hand('ledger', { action: 'Stake', amount: '1' }), /Reload the page/);
        assert.match(await t.notes.settle(ME), /Reload the page/); assert.equal(t.open.list('ledger').entries().length, 1);
        t.c.refreshOk = true; t.w.press('submit-unstake-tx-btn'); await flush();
        assert.match(t.note('unstake-open-note'), /read from the chain again/); assert.equal(t.w.signers.length, 0);
        t.w.press('submit-unstake-tx-btn'); await flush(); assert.equal(t.w.signers.length, 1);
    });
    // Manage this validator (/validate) has amounts of its own, and reads only those while the wallet page is not on screen.
    const manage = (t, form = true, ok = true) => t.notes.press({ group: 'ledger', address: ME, what: { action: 'Stake', amount: '5' }, say: () => {}, form: () => form, refresh: async () => ok });
    test('Manage read its own amounts and goes on; the next Unstake on the wallet page says so and reads before it signs', async () => {
        const t = setup(); await t.hand('ledger', { action: 'Unstake', amount: '1250' }); t.c.nonce = 8;
        assert.equal(await manage(t), null, 'said there'); assert.deepEqual([t.c.refreshed, t.open.list('ledger').entries().length], [0, 0]);
        assert.ok(await manage(t), 'the next press there signs');
        assert.ok(await t.notes.press({ group: 'send', address: ME, what: pay() }), 'a transfer is not asked about the stake'); assert.equal(t.c.refreshed, 0);
        t.w.run.openUnstakeModal(); await flush(); assert.equal(t.c.refreshed, 1, 'read when the dialog opens'); assert.match(t.note('unstake-open-note'), /An earlier unstake of 1,250 PDEX is settled.*The amounts here were read from the chain again\. Check them before you sign\./s);
        t.w.el('unstake-amount-input').value = '10'; t.w.press('submit-unstake-tx-btn'); await flush(); assert.deepEqual([t.c.refreshed, t.w.signers.length], [1, 1], 'once');
    });
    test('the same when the wallet page cannot be read: nothing is signed there until it can, and Manage is not held back', async () => {
        const t = setup(); await t.hand('ledger', { action: 'Unstake', amount: '50' }); t.c.nonce = 8; t.c.refreshOk = false; await manage(t);
        for (let i = 0; i < 3; i++) { if (i < 2) await unstake(t, '10'); else { t.w.press('submit-unstake-tx-btn'); await flush(); } assert.match(t.note('unstake-open-note'), /could not be read again\. Reload the page\. Nothing can be signed until then\.$/); }
        assert.equal(t.w.signers.length, 0); assert.ok(await manage(t));
        assert.equal(await t.notes.settle(ME), '', 'Stake again reads the chain itself'); const other = await t.notes.press({ group: 'ledger', address: OTHER, what: { action: 'Unstake', amount: '1' } }); assert.ok(other, 'another account');
        t.c.refreshOk = true; await unstake(t, '10'); assert.match(t.note('unstake-open-note'), /read from the chain again/); assert.equal(t.w.signers.length, 0); t.w.press('submit-unstake-tx-btn'); await flush(); assert.equal(t.w.signers.length, 1);
    });
    test('Manage could not read its own, or the wallet page was read too: nothing is left for the wallet page', async () => {
        const t = setup(); await t.hand('ledger', { action: 'Unstake', amount: '50' }); t.c.nonce = 8;
        await manage(t, true, false); assert.equal(t.open.list('ledger').entries().length, 1, 'it still holds everything back'); await manage(t, false);
        await unstake(t, '10'); assert.deepEqual([t.note('unstake-open-note'), t.c.refreshed, t.w.signers.length], ['', 0, 1]);
    });
    test('Stake again, before it reads the chain: what the final chain has answered holds it back no longer, and is said once', async () => {
        const t = setup(); assert.deepEqual([await t.notes.settle(ME), t.c.reads], ['', 0]);
        await t.hand('ledger', { action: 'Unstake', amount: '50' });
        assert.equal(await t.notes.settle(ME), ''); assert.equal(t.open.list('ledger').entries().length, 1);
        t.c.height = 1024;
        assert.match(await t.notes.settle(ME), /Your unstake of 50 PDEX.*can no longer go through/);
        assert.equal(t.open.list('ledger').entries().length, 0);
        const view = readRepo('lib/restake-view.js', import.meta.url), card = readRepo('lib/stake-card-view.js', import.meta.url);
        assert.ok(view.indexOf('await settle(s.address)') > 0 && view.indexOf('await settle(s.address)') < view.indexOf('withinTime(readRestake(node, s.address), checkMs);\n            if'));
        for (const src of [view, card]) assert.match(src, /\(signed\) \{ sending\.handed\(signed\); \}/, 'the signed bytes give its last block');
        assert.match(SCRIPT, /settle: \(a\) => openNotes\.settle\(a\)/);
    });
    test('Second: the refusal goes where its errors go', async () => {
        const t = setup(), said = []; await t.hand('second:4', { action: 'Second', n: 4 });
        const once = await t.notes.press({ group: 'second:4', address: ME, what: { action: 'Second', n: 4 }, say: (m) => said.push(m) });
        assert.equal(once, null); assert.match(said[0], /You seconded proposal 4 at/);
    });
});

// A function of script.js alone: every name it uses is a stand-in, except those given. What it assigns stays in the scope.
function only(fn, given) {
    const any = new Proxy(function () {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : any), apply: () => any });
    const scope = new Proxy({ ...given }, { has: (_, k) => typeof k === 'string', get: (t, k) => (k === Symbol.unscopables ? undefined : k in t ? t[k] : k in globalThis && k !== 'document' ? globalThis[k] : any) });
    return new Function('scope', `with (scope) { return (${SCRIPT.includes('async function ' + fn + '(') ? 'async ' : ''}${bodyOf(SCRIPT, fn)}); }`)(scope);
}
// The memory, the notes and their wiring as script.js makes them, on a node whose best block is past the final one.
function wired() {
    const at = SCRIPT.indexOf('const pageHead = createPageHead()'), code = SCRIPT.slice(at, SCRIPT.indexOf('function restakeDialogView()', at)), num2 = (n) => ({ toString: () => String(n) });
    assert.ok(at > 0);
    const chain = { final: [1001, 7], best: [1040, 9] }, account = (of) => ({ system: { account: async () => ({ nonce: num2(chain[of][1]) }) } });
    const globalApi = { query: account('best'), at: async (h) => ({ query: account(h || 'best') }), rpc: { chain: { getFinalizedHead: async () => 'final', getHeader: async (h) => ({ number: num2(chain[h || 'best'][0]) }) } } };
    const names = { ...openResultLib, ...storeLib, window: { localStorage: null, addEventListener() {} }, createOpenNotes, createUnknownResults, globalApi, routeGeneration: 1, isSameAddress: (a, b) => a === b, fetchApiJson: async () => ({ found: false }), walletSession: { revision: () => 1 }, stakeRefresh: { again: async () => false }, document: { getElementById: () => null } };
    return Object.assign(new Function(...Object.keys(names), code + '; return { seenHead, openResults, openNotes, openPress, restakeUnknown };')(...Object.values(names)), { chain });
}

describe('the wiring', () => {
    test('Unstake of everything and Second pass the attempt on, and stop on null', async () => {
        for (const [fn, args, given, what] of [
            ['submitUnstakeTx', [], { currentWalletData: { address: ME }, getStoredWallet: () => ME, isSameAddress: () => true, signerRoles: () => ({ controllerDiffers: false }), isPositiveNumberInput: () => true, unstakeFullUnbondIntent: true, unstakeMaxPlanck: '500', planckToPdexString: () => '5', console: { log() {} } }, { action: 'Unstake', amount: '5' }],
            ['secondPublicProposal', [4, 1, null], { getStoredWallet: () => ME, askToSign: async () => true }, { action: 'Second', n: 4 }]]) {
            for (const once of [{ mine: true }, null]) {
                const sent = [], asked = [];
                await only(fn, { ...given, openPress: async (o) => { asked.push(o); return once; }, submitSignedTx: async (o) => { sent.push(o); } })(...args);
                assert.deepEqual([asked.length, asked[0].what], [1, what], fn);
                assert.deepEqual(sent.map(o => o.once), once ? [once] : [], fn);
            }
        }
    });
    test('Stake again, Stake and Unstake have one memory; the height is that of the page, the proof that of the final chain', async () => {
        const s = wired(); s.seenHead(1000);
        const once = await s.openPress({ group: 'ledger', address: ME, what: { action: 'Unstake', amount: '50' } });
        await once.wrap({}).beforeBroadcast(signed);
        assert.equal(once.entry.block, 1024);
        assert.equal(s.restakeUnknown.pending(ME), true);
        assert.deepEqual([await s.openNotes.settle(ME), s.restakeUnknown.pending(ME)], ['', true], 'only the best block is past it');
        s.chain.final = [1024, 7];
        assert.match(await s.openNotes.settle(ME), /can no longer go through/); assert.equal(s.restakeUnknown.pending(ME), false);
    });
    test('another page and another wallet close an open question', async () => {
        const t = setup(); let closed = 0; t.w.closeOpenQuestion = () => { closed++; };
        t.w.leave(); assert.equal(closed, 1, 'routeTo');
        only('onWalletChanged', { closeOpenQuestion: () => { closed++; } })(); assert.equal(closed, 2, 'onWalletChanged');
    });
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
