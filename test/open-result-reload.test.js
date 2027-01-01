// A reload or a second tab while an earlier transaction has no known result: the real Send and Unstake dialogs, the wiring in
// script.js, the Cookie and Storage Notice, and the four messages of lib/tx-status.js that no longer invite a second send
// (design of 30 Dec 2026). No network, nothing is sent.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import * as openResultLib from '../lib/open-result.js';
import { createUnknownResults, unknownText } from '../lib/restake.js';
import { createOpenNotes } from '../lib/open-result-view.js';
import { classifyThrownError, STATUS_FAILURE_TEXT } from '../lib/tx-status.js';
import { isResetKey, resetBody } from '../lib/saved-data-reset.js';
import { HELP_TOPICS } from '../lib/help-topics.js';
import { world, closeWorlds, ME } from './helpers/dialog-world.js';
import { readRepo } from './helpers/source.js';
import { INDEX_HTML } from './helpers/head-page.js';

const lib = await import('../lib/open-result-store.js').catch((e) => { if (e && e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; });
const createOpenStore = (o) => { assert.equal(typeof lib.createOpenStore, 'function', 'lib/open-result-store.js keeps no copy yet'); return lib.createOpenStore(o); };
const SCRIPT = readRepo('script.js', import.meta.url), KEY = 'pdex_open_results', CHAIN = '0x' + '11'.repeat(32);
const HASH = '0x' + 'ab'.repeat(32), TO = ME.slice(0, -1) + (ME.endsWith('A') ? 'B' : 'A'), OTHER = ME.slice(0, -1) + (ME.endsWith('C') ? 'D' : 'C');
const num = (n) => ({ toString: () => String(n) });
const signed = { isSigned: true, nonce: num(7), hash: HASH, era: { isMortalEra: true, asMortalEra: { period: num(32), phase: num(0), birth: () => num(992), death: () => num(1024) } } };
const worlds = [];
afterEach(async () => { for (const w of worlds.splice(0)) for (const x of w.trackers) x.stopWaiting(); await closeWorlds(); });
// Waits for a state of the page, however slow the machine is.
async function until(ok, what) { for (let i = 0; i < 3000; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 5)); } assert.fail('never came: ' + what); }

function memory() {
    const m = new Map(), log = [];
    return { m, log, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { log.push('stored'); m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } };
}
// A page on a storage: its own memory, the real dialogs and the real submit functions, on a chain the test moves.
function setup(storage, { store = true } = {}) {
    const w = world(), c = { height: 1000, nonce: 7, reads: 0, refreshed: 0, found: { found: false, fromBlock: 1100, toBlock: 901 } };
    worlds.push(w);
    const copy = store ? createOpenStore({ storage: () => storage, genesis: () => CHAIN }) : null;
    const open = openResultLib.createOpenResults({ height: () => c.height, read: async () => { c.reads++; return { height: c.height, nonce: c.nonce }; }, lookup: async () => c.found, ...(copy ? { store: copy } : {}) });
    const notes = createOpenNotes({ doc: w.doc, results: open, revision: () => w.revision, node: () => 1, page: () => 1, refresh: async () => { c.refreshed++; return !c.fails; } });
    w.openPress = (o) => notes.press(o); w.openNote = (o) => notes.opened(o);
    const hand = async (group, what) => { const once = open.attempt({ group, address: ME, what }), x = once.wrap({}); await x.beforeBroadcast(signed); return { entry: once.entry, ...x }; };
    const note = (id) => w.el(id).textContent, box = () => w.doc.querySelector('.confirm-dialog');
    // Send puts the cursor in its first field a moment after it opens: a person presses after that.
    const fill = async (start, fields, button) => {
        w.doc.activeElement?.blur?.(); w.run[start]();
        if (start === 'openSendModal') await until(() => w.doc.activeElement && w.doc.activeElement.id === 'send-to-input', 'the dialog is ready');
        for (const [id, v] of Object.entries(fields)) w.el(id).value = v;
        w.press(button);
    };
    return { w, c, open, notes, hand, note, box, again: createUnknownResults({ list: open.list('ledger') }),
        send: (to = TO, amount = '25') => fill('openSendModal', { 'send-to-input': to, 'send-amount-input': amount }, 'submit-send-tx-btn'),
        unstake: (amount = '10') => fill('openUnstakeModal', { 'unstake-amount-input': amount }, 'submit-unstake-tx-btn') };
}
const pay = (to = TO, amount = '25') => ({ action: 'Transfer', amount, to }), UNSTAKE = { action: 'Unstake', amount: '50' };

describe('after a reload', () => {
    test('Send: the same payment is refused with the words and the link of before; another one is a question', async () => {
        const s = memory(); await setup(s).hand('send', pay()); const t = setup(s); await t.send(TO, '25.0');
        await until(() => /Nothing was signed now/.test(t.note('send-open-note')), 'the refusal');
        assert.match(t.note('send-open-note'), /You sent 25 PDEX to .*To avoid paying twice.*ends at block 1,0\d\d/s);
        assert.equal(t.w.el('send-open-note').querySelector('a').getAttribute('href'), '/search?q=' + HASH); assert.equal(t.w.signers.length, 0);
        const u = setup(s); await u.send(OTHER, '3'); await until(() => u.box(), 'the question');
        assert.match(u.box().textContent, /Send this one as well\?.*both can be paid/s); assert.equal(u.w.signers.length, 0);
        u.box().querySelector('[data-confirm="confirm"]').click(); await until(() => u.w.signers.length === 1, 'the wallet is asked');
    });
    test('typed with a plus sign, or with many zeros: refused after a reload too, Send and Unstake', async () => {
        for (const typed of ['+5', '5.' + '0'.repeat(40)]) {
            const s = memory(), t = setup(s); await t.send(TO, typed); await until(() => t.w.signers.length === 1, 'the wallet is asked');
            t.w.answer(); await until(() => t.w.signs.length === 1, 'the signature'); t.w.signs[0].resolve({ ...signed, send: async () => { s.log.push('sent'); return () => {}; } });
            await until(() => s.log.includes('sent'), 'the network call'); assert.deepEqual(s.log.slice(0, 2), ['stored', 'sent'], typed);
            const u = setup(s); await u.send(TO, typed); await until(() => /Nothing was signed now/.test(u.note('send-open-note')), 'the refusal'); assert.match(u.note('send-open-note'), /To avoid paying twice/); assert.equal(u.w.signers.length, 0);
        }
        const s = memory(), t = setup(s); await t.unstake('+50'); await until(() => t.w.signers.length === 1, 'the wallet is asked');
        t.w.answer(); await until(() => t.w.signs.length === 1, 'the signature'); t.w.signs[0].resolve({ ...signed, send: async () => { s.log.push('sent'); return () => {}; } });
        await until(() => s.log.includes('sent'), 'the network call'); assert.deepEqual(s.log.slice(0, 2), ['stored', 'sent']);
        const u = setup(s); await u.unstake('+50'); await until(() => /Nothing was signed now/.test(u.note('unstake-open-note')), 'the refusal'); assert.equal(u.w.signers.length, 0);
    });
    test('a transaction signed in the real dialog is stored before it is sent, and the next page refuses it', async () => {
        const s = memory(), t = setup(s); await t.send(); await until(() => t.w.signers.length === 1, 'the wallet is asked');
        t.w.answer(); await until(() => t.w.signs.length === 1, 'the signature'); assert.equal(s.m.size, 0, 'nothing before it is signed');
        t.w.signs[0].resolve({ ...signed, send: async () => { s.log.push('sent'); return () => {}; } });
        await until(() => s.log.includes('sent'), 'the network call'); assert.deepEqual(s.log.slice(0, 2), ['stored', 'sent']);
        const u = setup(s); await u.send(); await until(() => /To avoid paying twice/.test(u.note('send-open-note')) && /Nothing was signed now/.test(u.note('send-open-note')), 'the refusal'); assert.equal(u.w.signers.length, 0);
    });
    test('Unstake refuses, then asks for a fresh read when the chain has answered; Stake, Second and Stake again refuse', async () => {
        const s = memory(), first = setup(s); await first.hand('ledger', UNSTAKE); await first.hand('second:4', { action: 'Second', n: 4 });
        const t = setup(s); await t.unstake(); await until(() => /Nothing was signed now/.test(t.note('unstake-open-note')), 'the refusal');
        assert.match(t.note('unstake-open-note'), /An earlier unstake of 50 PDEX/);
        const said = [], press = (group, what) => t.notes.press({ group, address: ME, what, say: (m) => said.push(m) });
        assert.deepEqual([await press('ledger', { action: 'Stake', amount: '1' }), await press('second:4', { action: 'Second', n: 4 })], [null, null]);
        assert.match(said.join(' '), /An earlier unstake of 50 PDEX.*You seconded proposal 4/s);
        assert.throws(() => t.again.begin(ME, null, 1n).handed(signed), /An earlier unstake of 50 PDEX/);
        t.c.nonce = 8; t.w.press('submit-unstake-tx-btn'); await until(() => /read from the chain again/.test(t.note('unstake-open-note')), 'the fresh read');
        assert.deepEqual([t.c.refreshed, t.w.signers.length], [1, 0]);
        t.w.press('submit-unstake-tx-btn'); await until(() => t.w.signers.length === 1, 'the next press goes on');
    });
    test('nothing stored: no chain read, no note, and the wallet is asked', async () => {
        const t = setup(memory()); await t.send(); await until(() => t.w.signers.length === 1, 'the wallet is asked'); assert.deepEqual([t.c.reads, t.note('send-open-note')], [0, '']);
    });
    test('what is signed and sent is the same with and without the store', async () => {
        const run = async (store, start) => {
            const t = setup(memory(), { store }), said = [], sign = t.w.tx.signAsync; t.w.tx.signAsync = (who, o) => { said.push([who, Object.keys(o).sort()]); return sign(who, o); };
            await t[start](); await until(() => t.w.signers.length === 1, 'the wallet'); t.w.answer(); await until(() => t.w.signs.length === 1, 'the signature');
            const bytes = Object.freeze({ ...signed, send: async function () { said.push(this === bytes); return () => {}; } });
            t.w.signs[0].resolve(bytes); await until(() => said.length === 2, 'the network call'); return JSON.stringify(said);
        };
        for (const start of ['send', 'unstake']) assert.equal(await run(true, start), await run(false, start), start);
    });
});

describe('another tab', () => {
    test('its transaction is refused here without an event; the other tab knows the result: this one asks the final chain at the next press', async () => {
        const s = memory(), one = setup(s), two = setup(s); const tx = await one.hand('send', pay()); await two.send();
        await until(() => /Nothing was signed now/.test(two.note('send-open-note')), 'the refusal');
        tx.onStage('finalized', {}); assert.equal(s.m.has(KEY), false); two.notes.repaint(); assert.match(two.note('send-open-note'), /has no known result|result is not known yet/);
        two.c.nonce = 8; two.c.found = { found: true, block: 1001 }; two.w.press('submit-send-tx-btn'); await until(() => two.box(), 'the question');
        assert.match(two.box().textContent, /Send the same transfer again\?.*is in block 1,001/s); assert.equal(two.w.signers.length, 0);
    });
    test('a ledger one it ended: the next press reads the final chain and the amounts, signs nothing, and the press after it goes on', async () => {
        const s = memory(), one = setup(s), two = setup(s); const tx = await one.hand('ledger', UNSTAKE); await two.unstake();
        await until(() => /Nothing was signed now/.test(two.note('unstake-open-note')), 'the refusal');
        tx.onStage('finalized', {}); two.c.nonce = 8; two.w.press('submit-unstake-tx-btn');
        await until(() => /read from the chain again/.test(two.note('unstake-open-note')), 'the fresh read'); assert.deepEqual([two.c.refreshed, two.w.signers.length], [1, 0]);
        two.w.press('submit-unstake-tx-btn'); await until(() => two.w.signers.length === 1, 'the next press goes on');
    });
    test('the saved data was removed: this page still refuses with the words of before, and signs nothing', async () => {
        const s = memory(); await setup(s).hand('ledger', UNSTAKE); const t = setup(s); t.open.list('ledger').entries(); s.m.clear();
        assert.match(unknownText(t.again.info(ME)), /^An earlier unstake of 50 PDEX, sent at .* has no known result yet/, 'the Stake card and Stake again say no more than before');
        await t.unstake(); await until(() => /Nothing was signed now/.test(t.note('unstake-open-note')), 'the refusal');
        assert.match(t.note('unstake-open-note'), /An earlier unstake of 50 PDEX, sent at .* has no known result yet/); assert.doesNotMatch(t.note('unstake-open-note'), /settled|is over|amounts here/);
        assert.deepEqual([t.c.refreshed, t.w.signers.length, s.m.size], [0, 0, 0]);
    });
    test('"could not be read again" is said only after a read was tried and failed', async () => {
        const s = memory(); await setup(s).hand('ledger', UNSTAKE); const t = setup(s); t.c.fails = true; t.open.list('ledger').entries(); s.m.clear();
        assert.doesNotMatch(unknownText(t.again.info(ME)), /could not be read again/); t.c.nonce = 8;
        await t.unstake(); await until(() => /could not be read again/.test(t.note('unstake-open-note')), 'the failed read'); assert.equal(t.w.signers.length, 0); assert.ok(t.c.refreshed > 0); assert.match(unknownText(t.again.info(ME)), /could not be read again/);
    });
    test('markup in the storage never becomes markup of the page', async () => {
        const s = memory(), evil = '<img src=x onerror=alert(1)>', row = { v: 1, id: 'good0001', genesis: CHAIN, group: 'send', address: ME, what: pay(), kind: 'sent', at: Date.now(), nonce: 7, hash: HASH, block: 1056, after: 992 };
        s.m.set(KEY, JSON.stringify([row, ...['id', 'group', 'address', 'kind', 'hash'].map((k, i) => ({ ...row, id: 'evilrow' + i, [k]: evil })), ...['action', 'amount', 'to'].map((k, i) => ({ ...row, id: 'evilwhat' + i, what: { ...pay(), [k]: evil } }))]));
        const t = setup(s); await t.send(); await until(() => /Nothing was signed now/.test(t.note('send-open-note')), 'the refusal');
        assert.equal(t.w.el('send-open-note').querySelectorAll('.ui-panel').length, 1); assert.equal(t.w.el('send-open-note').querySelector('img'), null); assert.doesNotMatch(t.w.el('send-open-note').innerHTML, /onerror/);
    });
});

describe('script.js', () => {
    test('one store for the memory, on this chain; old copies go when the network is known; no listener', () => {
        const at = SCRIPT.indexOf('const pageHead = createPageHead()'), code = SCRIPT.slice(at, SCRIPT.indexOf('function restakeDialogView()', at));
        assert.match(SCRIPT, /import \{ createOpenStore \} from '\.\/lib\/open-result-store\.js';/);
        const m = new Map([[KEY, JSON.stringify([{ v: 1 }])]]), heard = [], num2 = (n) => ({ toString: () => String(n) });
        const window = { localStorage: { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }, addEventListener: (n, f) => heard.push([n, f]) };
        const names = { ...openResultLib, createOpenStore, createOpenNotes, createUnknownResults, window, globalApi: { genesisHash: { toHex: () => CHAIN } }, routeGeneration: 1, isSameAddress: (a, b) => a === b, fetchApiJson: async () => ({ found: false }), walletSession: { revision: () => 1 }, stakeRefresh: {}, document: { getElementById: () => null } };
        const s = new Function(...Object.keys(names), code + '; return { seenHead, openResults, openStore, openNotes };')(...Object.values(names));
        assert.deepEqual(heard, []); s.openStore.prune(); assert.equal(m.has(KEY), false);
        s.seenHead(1000); return s.openResults.attempt({ group: 'ledger', address: ME, what: UNSTAKE }).wrap({}).beforeBroadcast(signed).then(() => {
            assert.deepEqual(JSON.parse(m.get(KEY)).map(r => [r.genesis, r.group, r.nonce]), [[CHAIN, 'ledger', 7]]);
            assert.match(SCRIPT, /knownResults\.prune\(\);[^\n]*openStore\.prune\(\);/);
        });
    });
});

describe('the words around it', () => {
    test('the notice has the row, after pdex_known_results, and Reset removes the key', () => {
        const doc = new Window().document; doc.body.innerHTML = INDEX_HTML.match(/<div class="legal-page page-section" data-page="cookies"[\s\S]*?<!-- Search Page -->/)[0];
        const rows = [...doc.querySelectorAll('tr')].map(r => [...r.querySelectorAll('td')].map(c => c.textContent.trim())), i = rows.findIndex(r => r[0] === KEY);
        assert.ok(i > 0, 'no row for ' + KEY); assert.equal(rows[i - 1][0], 'pdex_known_results');
        assert.deepEqual(rows[i].slice(1), [
            'For a transfer, stake, unstake, stake again or second, or a transaction from a form (asset, bounty, proposal, proxy and others), that you sent in the last 30 minutes and whose result was not known yet: your account address, what it was, the amount, the recipient of a transfer, the transaction number, hash and last block, the time and the network. Of a form transaction only a fingerprint is kept in place of what it was. No signature.',
            'So the explorer can warn you before you send the same thing twice, after a reload or in another tab. Removed when this browser learns the result. A transfer or a form transaction can stay for the full 30 minutes, so the explorer can still hold back the same one or ask you before it goes out again. Not used after 30 minutes, and deleted the next time the explorer is open.']);
        assert.equal(isResetKey(KEY), true); assert.equal(isResetKey(lib.STORE_KEY), true);
    });
    test('Reset says that it forgets the transactions without a known result, on the page and in the dialog', () => {
        const doc = new Window().document; doc.body.innerHTML = INDEX_HTML.match(/<h2>Reset preferences<\/h2>[\s\S]*?<\/p>/)[0];
        assert.match(doc.body.textContent, /discussion sign-ins, watchlist, saved multisigs with their call data, and the transactions you sent in the last 30 minutes whose result is not known yet\. After a reset the explorer cannot warn you before you send one of them again: look at your account first\.$/);
        const more = ' It cannot be undone. It also forgets transactions you sent in the last 30 minutes whose result is not known yet: look at your account before you send one again.';
        assert.equal(resetBody(0), 'This removes your wallet connection, watchlist and settings from this browser.' + more);
        for (const n of [1, 2]) assert.ok(resetBody(n).includes('settings from this browser.' + more + ' Export your multisig'), String(n));
    });
    test('the help text no longer says that a reload forgets it', () => {
        const text = JSON.stringify(HELP_TOPICS); assert.doesNotMatch(text, /forgets this when you reload/);
        assert.equal(text.split('If your browser lets the explorer save data, it keeps this for up to 30 minutes, also after a reload and in another tab.').length, 3, 'Send and Unstake');
    });
});

describe('the four messages', () => {
    const POOL = 'Another node may still hold it, so it can still go through in the next few minutes. Check your account page before you send it again.';
    const now = {
        Dropped: STATUS_FAILURE_TEXT.Dropped, Invalid: STATUS_FAILURE_TEXT.Invalid,
        'pool.Nonce': classifyThrownError(new Error('1014: Priority is too low: (1 vs 1)')), 'pool.Validation': classifyThrownError(new Error('1002: Verification Error: TaggedTransactionQueue_validate_transaction'))
    };
    test('they say what one node did, and to look first', () => {
        assert.equal(now.Dropped, 'One node dropped this transaction before it was in a block. ' + POOL);
        assert.equal(now.Invalid, 'One node marked this transaction as invalid before it was in a block. ' + POOL);
        assert.equal(now['pool.Nonce'].text, 'The node did not take this transaction because another one from your account is pending or has just completed. That can also be an earlier try of this same one. Look at your account page and at any other card, wallet or tab, and wait for the other one to finish before you send again.');
        assert.equal(now['pool.Validation'].text, 'The node could not check this transaction and did not take it. Check your account page, then reload this page before you send it again. If it repeats, send us the support code.');
        for (const t of Object.values(now)) assert.doesNotMatch(t.text || t, /try again|nothing happened|no fee/i);
    });
    test('keys and stages are as before, and so are the other texts', () => {
        assert.deepEqual([now['pool.Nonce'].key, now['pool.Validation'].key], ['pool.Nonce', 'pool.Validation']);
        assert.deepEqual(Object.keys(STATUS_FAILURE_TEXT), ['Dropped', 'Usurped', 'Invalid', 'FinalityTimeout']);
        assert.equal(STATUS_FAILURE_TEXT.Usurped, 'One node replaced this transaction with another one from your account. Only one of the two can go through, usually the newer one. Check your account page before you send anything again.'); assert.match(STATUS_FAILURE_TEXT.FinalityTimeout, /not finalized in time/);
    });
});
