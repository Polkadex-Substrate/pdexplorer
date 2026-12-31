// #206 the validator page's Pay out, through the real script.js glue (cto-team/design/206-validator-payout-spec.md 1.1,
// 3, 5.6 to 5.15). openValidatorPayoutModal, submitPayoutTx, openPayoutModal, batchTx and mountValidatorPayout are
// lifted from script.js by name into a vm whose document is index.html's body in happy-dom (as
// test/payout-modal-parts.test.js does for the own-rewards mode).
//
// Only the chain and the signature are fakes: a stub chain (claimed pages the test moves, a weight and partialFee per
// call, Staking.Bonded) and submitSignedTx as a spy whose onSuccess / onError the test calls, as the tracker would
// (lib/tx-submit.js: onSuccess once in a block, onError(text, model) when it failed). Nothing is signed.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { bodyOf, stripComments } from './helpers/source.js';
import { escapeHtml } from '../lib/html-escape.js';
import { payoutSignSet } from '../lib/payout-refresh.js';
import * as split from '../lib/payout-split.js';
import { buildTxModel, notConfirmed } from '../lib/tx-status.js';

const load = async (p) => { try { return await import(p); } catch (e) { if (e && e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; } };
const VP = await load('../lib/validator-payout.js');
const signWait = await load('../lib/sign-wait.js');   // the waits before the wallet has the request
const SCRIPT = readFileSync(new URL('../script.js', import.meta.url), 'utf8');
const CODE = stripComments(SCRIPT);
const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const BODY = HTML.slice(HTML.indexOf('<body'), HTML.lastIndexOf('</body>') + 7).replace(/^<body[^>]*>/, '').replace(/<\/body>$/, '').replace(/<script[\s\S]*?<\/script>/g, '');
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const flush = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r)); };
const line = (start) => { const i = SCRIPT.indexOf(start); assert.ok(i >= 0, 'not in script.js: ' + start); return SCRIPT.slice(i, SCRIPT.indexOf('\n', i)); };
function lift(name) {
    const at = SCRIPT.indexOf(`function ${name}(`);
    assert.ok(at >= 0, `script.js has no ${name}()`);
    const pre = SCRIPT.slice(Math.max(0, at - 6), at) === 'async ' ? 'async ' : '';
    return pre + bodyOf(SCRIPT, name) + '\n';
}

const ALICE = 'espAliceValidatorStash1111111111111111111111111111';
const BOB = 'espBobSigner22222222222222222222222222222222222222';
const W = 10n ** 10n;   // one payoutStakersByPage call
const k = (e) => `${e.era}:${e.validator}:${e.page}`;
const pages5 = () => [[1291, 0, 212, 310.1021], [1291, 1, 37, 41.9], [1292, 0, 200, 300], [1293, 0, 199, 290], [1294, 0, 198, 298.5491]]
    .map(([era, page, stakers, amount]) => ({ validator: ALICE, era, page, stakers, amount }));

// The stub chain: tx.staking.payoutStakersByPage, tx.utility.forceBatch, paymentInfo (weight and partialFee by call
// count), claimedRewards (the set the test moves), erasStakersOverview (era 1291 has 2 pages) and Staking.Bonded.
function stubChain({ maxCalls = 100 } = {}) {
    const st = { claimed: new Set(), gone: false, feeFails: false, fee: (n) => 5_600_000_000n * BigInt(n) };
    const weighable = (tx, n) => Object.assign(tx, { paymentInfo: async (who) => { st.payer = who; if (st.feeFails) throw new Error('no runtime api'); return { weight: { refTime: W * BigInt(n), proofSize: 10n * BigInt(n) }, partialFee: st.fee(n) }; } });
    st.api = {
        consts: { system: { blockWeights: { perClass: { normal: { maxExtrinsic: { refTime: W * BigInt(maxCalls), proofSize: 10n ** 9n } } } }, blockLength: { max: { normal: 5n * 1024n * 1024n } } }, staking: { historyDepth: 84 } },
        tx: { staking: { payoutStakersByPage: (v, era, page) => weighable({ section: 'staking', method: 'payoutStakersByPage', args: [v, era, page], encodedLength: 60 }, 1) },
            utility: { forceBatch: (calls) => weighable({ section: 'utility', method: 'forceBatch', calls, encodedLength: 60 * calls.length }, calls.length) } },
        query: { staking: {
            currentEra: async () => ({ isSome: true, unwrap: () => ({ toString: () => '1295' }) }),
            claimedRewards: async (era, v) => Array.from(st.claimed).filter(x => x.startsWith(`${era}:${v}:`)).map(x => Number(x.split(':')[2])),
            erasStakersOverview: async (era) => ({ isSome: true, unwrap: () => ({ pageCount: Number(era) === 1291 ? 2 : 1 }) }),
            bonded: async (v) => (st.gone ? { isSome: false, isNone: true } : { isSome: true, isNone: false, unwrap: () => v })
        } }
    };
    return st;
}
const callsOf = (tx) => (tx.section === 'utility' ? tx.calls : [tx]).map(c => ({ method: c.method, validator: c.args[0], era: Number(c.args[1]), page: c.args[2] }));

// The modal on index.html's body, in validator mode, opened as the page slot opens it.
function world({ maxCalls = 100, entries = pages5(), account = { address: BOB, source: 'polkadot-js', status: 'connected' } } = {}) {
    const chain = stubChain({ maxCalls });
    const win = new Window({ url: 'https://explorer.test/validator/' + ALICE, settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
    const doc = win.document;
    doc.body.innerHTML = BODY;
    const calls = [];
    const slot = { paid: [], nothingLeft: 0 };
    const ctx = vm.createContext({
        window: win, document: doc, console, setTimeout, clearTimeout, Promise, Map, Set, Array, Object, Number, String, BigInt, JSON, Math, Error, Date,
        getStoredWallet: () => account.address, isSameAddress: (a, b) => String(a) === String(b), showTxNotice: () => {},
        walletSession: { getActiveAccount: () => account, signingCheck: () => () => true }, submitSignedTx: async (o) => { calls.push(o); },
        stakingEscapeHtml: escapeHtml, stakingFormatPDEX: (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 }),
        stakingFormatNumber: (n) => Number(n || 0).toLocaleString('en-US'), stakingShortAddress: (a) => String(a).slice(0, 8) + '…' + String(a).slice(-6),
        payoutSignerName: () => 'Bob', multisigStore: { find: () => null },
        payoutSignSet, globalApi: chain.api, currentWalletData: null,
        payoutRefresh: { model: () => ({ button: 'enabled', payable: [{ era: 1290, validator: ALICE, amount: 1.5 }], payableTotal: 1.5 }), signable: () => [{ era: 1290, validator: ALICE, amount: 1.5 }],
            modalLine: () => {}, paint: () => {}, rowsHtml: (es) => es.map(e => `<div class="payout-entry" data-key="${e.era}:${e.validator}">Era ${e.era}</div>`).join('') },
        ...split, ...VP, ...signWait, notConfirmed
    });
    vm.runInContext([line('const PAYOUT_BATCH_MAX = '), 'let payoutRun = null;',
        ...['openValidatorPayoutModal', 'openPayoutModal', 'submitPayoutTx', 'batchTx', 'buildPayoutCall', 'payoutWeigher'].map(lift)].join('\n'), ctx);
    const get = (id) => doc.getElementById(id);
    const note = () => get('payout-modal-error');
    const view = { validator: ALICE, name: 'Alice', eras: 4, pages: entries.length, total: 1240.5512, entries,
        paid: (part) => slot.paid.push(part.map(k)), nothingLeft: () => { slot.nothingLeft++; } };
    const built = async (i) => callsOf(await calls[i].buildTx(chain.api));
    const inBlock = async (i) => { for (const c of await built(i)) chain.claimed.add(`${c.era}:${c.validator}:${c.page}`); calls[i].onSuccess(); await flush(); };
    return { doc, ctx, calls, chain, get, note, view, slot, built, inBlock,
        open: async (v = view) => { ctx.openValidatorPayoutModal(v); await flush(); },
        submit: async () => { await ctx.submitPayoutTx(); await flush(); },
        text: () => norm(note().textContent), state: () => note().getAttribute('data-state'), modal: () => get('payout-modal') };
}

describe('the modal in validator mode (spec 3.1 to 3.3, 5.7)', () => {
    test('the review is on screen, with who is paid, who pays and the fee, before the button is enabled', async () => {
        const w = world();
        w.ctx.openValidatorPayoutModal(w.view);
        const m = w.modal();
        assert.equal(m.style.display, 'flex');
        assert.equal(norm(m.querySelector('h3').textContent), 'Pay out this validator\'s rewards');
        const guide = m.querySelector('h3').nextElementSibling;
        assert.ok(guide && guide.classList.contains('is-info'), 'the guidance panel is not first under the title');
        assert.equal(norm(guide.textContent), 'You pay the fee. The rewards go to Alice and its nominators, not to you.');
        assert.equal(w.get('submit-payout-tx-btn').disabled, true, 'the button is enabled before the review');
        await flush();
        assert.equal(w.text(), 'This signature pays out 5 pages: eras 1291 to 1294.');
        assert.equal(w.state(), 'note');
        assert.equal(w.get('submit-payout-tx-btn').disabled, false);
        assert.equal(norm(w.get('payout-vp-signer').textContent), 'Signed by Bob. It only pays the fee.');
        assert.equal(norm(w.get('payout-vp-fee').textContent), 'Estimated network fee for this signature: 0.028 PDEX.');
        assert.equal(w.chain.payer, BOB, 'the fee was not measured for the signer');
        assert.deepEqual(Array.from(m.querySelectorAll('.payout-summary span')).map(s => s.textContent), ['Unpaid eras', 'Paid out to stakers']);
        assert.equal(w.get('payout-count').textContent, '4');
        assert.equal(w.get('payout-total').textContent, '1,240.5512 PDEX');
    });
    test('one row per page: era, page i of n only when the era lists more than one, stakers, amount', async () => {
        const w = world();
        await w.open();
        const rows = Array.from(w.doc.querySelectorAll('#payout-entries .payout-entry[data-key]'));
        assert.deepEqual(rows.map(r => r.getAttribute('data-key')), pages5().map(k));
        assert.equal(norm(rows[0].textContent), 'Era 1291 page 1 of 2 212 stakers 310.1021 PDEX');
        assert.equal(norm(rows[1].textContent), 'Era 1291 page 2 of 2 37 stakers 41.9000 PDEX');
        assert.equal(norm(rows[2].textContent), 'Era 1292 200 stakers 300.0000 PDEX');
    });
    test('the total is unknown: the tile says --', async () => {
        const w = world();
        await w.open({ ...w.view, total: null });
        assert.equal(w.get('payout-total').textContent, '--');
    });
    test('the fee cannot be estimated: the wallet will show it', async () => {
        const w = world();
        w.chain.feeFails = true;
        await w.open();
        assert.equal(norm(w.get('payout-vp-fee').textContent), 'The fee could not be estimated. Your wallet will show it.');
    });
    test('the own-rewards modal after it: the original title, caption, tile labels and rows (5.8)', async () => {
        const w = world();
        const before = { h3: w.modal().querySelector('h3').innerHTML, cap: w.modal().querySelector('.ui-section-caption').outerHTML,
            tiles: Array.from(w.modal().querySelectorAll('.payout-summary span')).map(s => s.textContent) };
        await w.open();
        w.ctx.currentWalletData = { address: BOB };   // the connected account's own wallet data, as on My Account
        w.ctx.openPayoutModal();
        await flush();
        const m = w.modal();
        assert.equal(m.querySelector('h3').innerHTML, before.h3);
        assert.equal(m.querySelector('.ui-section-caption').outerHTML, before.cap);
        assert.deepEqual(Array.from(m.querySelectorAll('.payout-summary span')).map(s => s.textContent), before.tiles);
        assert.equal(m.querySelector('#payout-vp-guide'), null);
        assert.equal(m.querySelector('#payout-vp-signer'), null);
        assert.equal(m.querySelector('#payout-vp-fee'), null);
        assert.deepEqual(Array.from(w.doc.querySelectorAll('#payout-entries .payout-entry')).map(r => r.getAttribute('data-key')), [`1290:${ALICE}`]);
        assert.equal(w.text(), 'This signature pays out 1 entry: era 1290.', 'the own review words changed');
    });
});

describe('signing (spec 3.2, 3.7, 4.3, 5.9, 5.10, 5.13)', () => {
    test('one signature: payoutStakersByPage per page with its own page, in one forceBatch; the label and the action record', async () => {
        const w = world();
        await w.open();
        await w.submit();
        assert.equal(w.calls.length, 1);
        const c = w.calls[0];
        const tx = await c.buildTx(w.chain.api);
        assert.equal(`${tx.section}.${tx.method}`, 'utility.forceBatch');
        assert.deepEqual(await w.built(0), pages5().map(e => ({ method: 'payoutStakersByPage', validator: ALICE, era: e.era, page: e.page })));
        assert.equal(c.label, 'Pay out validator rewards');
        assert.equal(c.action.key, 'staking.payout');
        assert.equal(c.action.params.account, BOB, 'the signer is not the account of the record');
        assert.equal(c.action.params.k, 5);
        assert.equal(c.action.params.remaining, 0);
        assert.deepEqual(c.action.params.pairs, [1291, 1292, 1293, 1294].map(era => ({ era, validator: ALICE })));
        assert.equal(c.idleText, 'Sign and pay out');
        assert.equal(c.busyText, 'Signing…');
    });
    test('an account with no stake, no nomination and no wallet data loaded opens, reviews and signs', async () => {
        const w = world();
        assert.equal(w.ctx.currentWalletData, null);
        await w.open();
        assert.equal(w.state(), 'note');
        await w.submit();
        assert.equal(w.calls.length, 1);
    });
    test('parts: 3 calls a part and 5 pages is 2 signatures, each after its own click; then the modal closes and the slot is told', async () => {
        const w = world({ maxCalls: 4 });
        await w.open();
        assert.equal(w.text(), 'Pay out part 1 of 2. This signature pays out 3 pages: eras 1291 to 1292.');
        await w.submit();
        assert.equal(w.calls[0].label, 'Pay out validator rewards (part 1 of 2)');
        assert.deepEqual(w.calls[0].action.params.pairs, [{ era: 1291, validator: ALICE }, { era: 1292, validator: ALICE }]);
        assert.equal(w.calls[0].action.params.remaining, 2);
        await w.submit();
        assert.equal(w.calls.length, 1, 'part 2 was handed over before part 1 was in a block');
        await w.inBlock(0);
        assert.deepEqual(w.slot.paid, [pages5().slice(0, 3).map(k)], 'the slot was not told which pages were paid');
        assert.equal(w.text(), 'Pay out part 2 of 2. This signature pays out 2 pages: eras 1293 to 1294.');
        assert.equal(w.calls.length, 1, 'part 2 was signed without a click');
        await w.submit();
        assert.equal(w.calls[1].label, 'Pay out validator rewards (part 2 of 2)');
        assert.deepEqual((await w.built(1)).map(c => [c.era, c.page]), [[1293, 0], [1294, 0]]);
        await w.inBlock(1);
        assert.equal(w.modal().style.display, 'none', 'the modal did not close after the last part');
        assert.equal(w.slot.paid.length, 2);
    });
    test('a page another account paid between parts is not built (a partial forceBatch failure continues)', async () => {
        const w = world({ maxCalls: 4 });
        await w.open();
        await w.submit();
        w.chain.claimed.add(k(pages5()[3]));
        await w.inBlock(0);
        assert.equal(w.text(), 'Pay out part 2 of 2. This signature pays out 1 page: era 1294.');
        await w.submit();
        assert.deepEqual((await w.built(1)).map(c => [c.era, c.page]), [[1294, 0]]);
    });
});

describe('not bonded and paid first (spec 3.4, 3.5, 5.11, 5.12)', () => {
    test('not bonded at open: the validator\'s sentence, red, the button disabled, nothing signed even on a click', async () => {
        const w = world();
        w.chain.gone = true;
        await w.open();
        assert.equal(w.text(), 'Alice stopped staking, so the chain can\'t pay these rewards. Nothing was sent.');
        assert.equal(w.state(), 'error');
        assert.equal(w.get('submit-payout-tx-btn').disabled, true);
        await w.submit();
        assert.equal(w.calls.length, 0, 'the wallet was asked');
    });
    test('not bonded just before signing: the same words, no wallet prompt', async () => {
        const w = world();
        await w.open();
        w.chain.gone = true;
        await w.submit();
        assert.equal(w.calls.length, 0, 'the wallet was asked');
        assert.equal(w.text(), 'Alice stopped staking, so the chain can\'t pay these rewards. Nothing was sent.');
        assert.equal(w.state(), 'error');
    });
    test('everything claimed at open: paid a moment ago by another account; the slot moves to state 4', async () => {
        const w = world();
        for (const e of pages5()) w.chain.claimed.add(k(e));
        await w.open();
        assert.equal(w.text(), 'These rewards were paid out a moment ago by another account. Nothing to sign.');
        assert.equal(w.get('submit-payout-tx-btn').disabled, true);
        assert.equal(w.slot.nothingLeft, 1);
        await w.submit();
        assert.equal(w.calls.length, 0);
    });
    test('the whole signature fails AlreadyClaimed: the sequence stops with its words; a click re-reads the chain and signs nothing', async () => {
        const w = world({ maxCalls: 4 });
        await w.open();
        await w.submit();
        for (const e of pages5()) w.chain.claimed.add(k(e));
        w.calls[0].onError('3 of 3 actions in this transaction failed: Those rewards were already paid out. Refresh to see the current list.', { stage: 'failed', key: 'staking.AlreadyClaimed', text: '3 of 3 actions in this transaction failed: Those rewards were already paid out. Refresh to see the current list.' });
        await flush();
        assert.equal(w.text(), 'Another account paid these rewards first. This signature paid nothing; only the fee was charged. Open Pay out again to see what is still unpaid.');
        assert.equal(w.state(), 'error');
        await w.submit();
        assert.equal(w.calls.length, 1, 'a click after AlreadyClaimed signed again');
        assert.equal(w.text(), 'These rewards were paid out a moment ago by another account. Nothing to sign.');
    });
    test('an open end and a no in the wallet are neutral with the info icon, a failure is red', async () => {
        const end = (...a) => buildTxModel({ key: 'staking.payout' }, ...a), look = (w) => [w.state(), w.get('payout-modal-error').querySelector('i').className];
        for (const [m, want, words] of [[end({ type: 'Usurped' }, null, null), ['note', 'bx bx-info-circle ui-hint-icon'], /not confirmed in a block/],
            [end('failed', null, new Error('Cancelled')), ['note', 'bx bx-info-circle ui-hint-icon'], /did not go through/],
            [end('failed', null, new Error('Some words of a wallet')), ['error', 'bx bx-error-circle ui-hint-icon'], /did not go through/]]) {
            const w = world(); await w.open(); await w.submit();
            w.calls[0].onError(m.text, m);
            for (let i = 0; i < 2; i++) { assert.deepEqual(look(w), want, m.key); assert.match(w.text(), words); await flush(); }
        }
    });
    test('review round 2, item 4: the validator stops staking after part 1 was paid: not Nothing was sent', async () => {
        const w = world({ maxCalls: 4 });
        await w.open();
        await w.submit();
        w.chain.gone = true;
        await w.inBlock(0);
        assert.equal(w.text(), 'Alice stopped staking, so the chain can\'t pay the rest of these rewards. What you already paid out stays paid; nothing more was sent.');
        assert.equal(w.state(), 'error');
        assert.ok(!/Nothing was sent/.test(w.text()));
    });
    test('review round 2, item 4: every listed era expired by the fresh read: not paid by another account', async () => {
        const w = world();
        w.chain.api.query.staking.currentEra = async () => ({ isSome: true, unwrap: () => ({ toString: () => '1400' }) });
        await w.open();
        assert.equal(w.text(), 'These rewards expired before anyone paid them out; the chain no longer pays them. Nothing to sign.');
        assert.equal(w.get('submit-payout-tx-btn').disabled, true);
        assert.equal(w.slot.nothingLeft, 0, 'the slot was told every era is paid');
        await w.submit();
        assert.equal(w.calls.length, 0);
    });
    test('NotStash in the block: the existing payout wording, then nothing was paid', async () => {
        const w = world();
        await w.open();
        await w.submit();
        const t = 'The validator for this reward has stopped staking, so the chain can\'t pay it.';
        w.calls[0].onError(t, { stage: 'failed', key: 'staking.NotStash', text: t });
        await flush();
        assert.equal(w.text(), t + ' Nothing was paid; only the fee was charged.');
    });
    test('one node gave it up, and it can still go through: the words for a result that is not known', async () => {
        for (const key of ['pool.Dropped', 'pool.Invalid', 'pool.Usurped', 'pool.Nonce', 'pool.FinalityTimeout', 'net.ConnectionLost']) {
            const w = world(); await w.open(); await w.submit();
            w.calls[0].onError('It can still go through.', { stage: 'failed', tone: 'neutral', key, text: 'It can still go through.' }); await flush();
            assert.equal(w.text(), split.payoutUnconfirmedText({ index: 1, total: 1 }), key);
        }
    });
    test('a wallet that rejects keeps the existing stopped words', async () => {
        const w = world();
        await w.open();
        await w.submit();
        w.calls[0].onError('Rejected in wallet', { stage: 'failed', key: 'wallet.notSigned', text: 'Rejected in wallet' });
        await flush();
        assert.equal(w.text(), split.payoutStoppedText({ index: 1, total: 1 }, 'Rejected in wallet'));
    });
});

describe('the page (spec 1.1, 5.6, 5.15)', () => {
    const page = bodyOf(SCRIPT, 'fetchValidatorDetails');
    test('the slot sits under the payouts line, above Validator:, always rendered', () => {
        const at = page.indexOf('<div id="validator-payout-action"');
        assert.ok(at > -1, 'no #validator-payout-action in the validator page');
        assert.ok(page.indexOf('${payoutLineHtml(data.payouts, stakingEscapeHtml)}') < at, 'not under the payouts line');
        assert.ok(at < page.indexOf('<strong>Validator:</strong>'), 'not above Validator:');
        const lineAt = page.indexOf('${payoutLineHtml(data.payouts, stakingEscapeHtml)}');
        assert.ok(!page.slice(lineAt + 50, at).includes('${'), 'the slot is rendered only on a condition');
        assert.match(page, /mountValidatorManageLink\(data\);\s*mountValidatorPayout\(data\);/, 'not filled next to mountValidatorManageLink');
    });
    test('mountValidatorPayout: one read of the route per open, the account change repaints only', async () => {
        const win = new Window({ url: 'https://explorer.test/validator/' + ALICE });
        const doc = win.document;
        doc.body.innerHTML = '<div id="validator-payout-action"></div>';
        const fetched = [], listeners = [], scoped = [], opened = [];
        const account = { address: '', source: '', status: 'none' };
        const ctx = vm.createContext({ document: doc, window: win, console, Promise, encodeURIComponent, String, Number, Array, Object, Set, Map, Math,
            fetchApiJson: async (u) => { fetched.push(u); return { validator: ALICE, bonded: true, fresh: true, reason: null, eras: 1, pages: 1, total: 1, totalPlanck: '1000000000000', oldestEra: 1294, expiresInEras: 85, truncated: false, entries: [{ era: 1294, page: 0, stakers: 3, amount: 1 }] }; },
            walletSession: { getActiveAccount: () => account, onActiveAccountChange: (cb) => { listeners.push(cb); return () => {}; } }, pageScope: { add: (f) => scoped.push(f) },
            isSameAddress: (a, b) => String(a) === String(b), stakingEscapeHtml: escapeHtml, stakingFormatPDEX: (n) => Number(n).toFixed(4), stakingShortAddress: (a) => String(a).slice(0, 8) + '…',
            openValidatorPayoutModal: (v) => opened.push(v), startValidatorPayoutLive: () => {}, payoutReview: { look: () => null, row: () => null }, ...VP });
        vm.runInContext(['let validatorPayoutSlot = null;', lift('mountValidatorPayout'), 'globalThis.__m = mountValidatorPayout;'].join('\n'), ctx);
        ctx.__m({ address: ALICE, identity: 'Alice', payouts: undefined });
        await flush();
        assert.deepEqual(fetched, [`/api/validator/${encodeURIComponent(ALICE)}/unpaid-payouts`]);
        assert.ok(norm(doc.body.textContent).includes('Connect a wallet to pay out'));
        assert.equal(listeners.length, 1);
        assert.ok(scoped.length >= 1, 'the account listener is not released with the page');
        Object.assign(account, { address: BOB, source: 'polkadot-js', status: 'connected' });
        listeners[0]({ reason: 'connect' });
        await flush();
        assert.equal(fetched.length, 1, 'an account change read the route again');
        doc.getElementById('validator-payout-btn').click();
        assert.equal(opened.length, 1);
        assert.equal(opened[0].name, 'Alice');
        ctx.__m({ address: ALICE, identity: 'Unknown' });
        await flush();
        doc.getElementById('validator-payout-btn').click();
        assert.equal(opened[1].name, 'espAlice…', 'without an identity the name is the short address');
    });
    test('review round 2, item 1: validator A to B before A\'s read returns: A\'s answer never reaches B\'s slot', async () => {
        assert.match(page, /<div id="validator-payout-action"[^>]*data-validator="\$\{stakingEscapeHtml\(data\.address\)\}"/, 'the slot does not say whose page it is on');
        const CAROL = 'espCarolValidator3333333333333333333333333333333333';
        const win = new Window({ url: 'https://explorer.test/validator/' + ALICE });
        const doc = win.document;
        const slotFor = (v) => { doc.body.innerHTML = `<div id="validator-payout-action" data-validator="${v}"></div>`; };
        const pending = new Map(), scoped = [];
        const answerOf = (v, over = {}) => ({ validator: v, bonded: true, fresh: true, reason: null, eras: 1, pages: 1, total: 1, totalPlanck: '1000000000000', oldestEra: 1294, expiresInEras: 85, truncated: false, entries: [{ era: 1294, page: 0, stakers: 3, amount: 1 }], ...over });
        const ctx = vm.createContext({ document: doc, window: win, console, Promise, encodeURIComponent, decodeURIComponent, String, Number, Array, Object, Set, Map, Math,
            fetchApiJson: (u) => new Promise((r) => pending.set(decodeURIComponent(u.split('/')[3]), r)),
            walletSession: { getActiveAccount: () => ({ address: BOB, source: 'polkadot-js', status: 'connected' }), onActiveAccountChange: () => () => {} }, pageScope: { add: (f) => scoped.push(f) },
            isSameAddress: (a, b) => String(a) === String(b), stakingEscapeHtml: escapeHtml, stakingFormatPDEX: (n) => Number(n).toFixed(4), stakingShortAddress: (a) => String(a).slice(0, 8) + '…',
            openValidatorPayoutModal: () => {}, startValidatorPayoutLive: () => {}, payoutReview: { look: () => null, row: () => null }, ...VP });
        vm.runInContext(['let validatorPayoutSlot = null;', lift('mountValidatorPayout'), 'globalThis.__m = mountValidatorPayout;'].join('\n'), ctx);
        slotFor(ALICE);
        ctx.__m({ address: ALICE, identity: 'Alice' });
        // The router leaves A's page (routeTo: pageScope.leave()) and B's page mounts before A's read returns.
        for (const f of scoped.splice(0)) f();
        slotFor(CAROL);
        ctx.__m({ address: CAROL, identity: 'Carol' });
        pending.get(CAROL)(answerOf(CAROL, { bonded: false }));
        await flush();
        const before = norm(doc.body.textContent);
        assert.ok(before.startsWith('This validator stopped staking'), before);
        pending.get(ALICE)(answerOf(ALICE));
        await flush();
        assert.equal(norm(doc.body.textContent), before, 'validator A\'s answer was painted into validator B\'s slot');
        assert.equal(!!doc.getElementById('validator-payout-btn'), false);
    });
    test('script.js imports the module, stays thin and under 15,000 lines', () => {
        assert.match(SCRIPT, /from '\.\/lib\/validator-payout\.js'/);
        assert.ok(SCRIPT.split('\n').length < 15000, 'script.js is 15,000 lines or more');
        assert.ok(!/[\u2013\u2014]/.test(lift('openValidatorPayoutModal') + lift('mountValidatorPayout')), 'a dash character in the new glue');
    });
    test('submitPayoutTx reads its entries and call builder from the validator run; the own mode is unchanged', () => {
        const submit = bodyOf(CODE, 'submitPayoutTx');
        assert.match(submit, /payoutRun\.mode === 'validator'/);
        assert.match(submit, /label: 'Payout rewards' \+ \(truncated \? ` \(part \$\{view\.index\} of \$\{view\.total\}\)` : ''\)/);
    });
});
