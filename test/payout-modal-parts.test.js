// The Pay out modal signs in parts (live bug, 5 Dec 2026: "1010: Invalid Transaction: Transaction would exhaust the
// block limits"). test/payout-split.test.js proves the planner (lib/payout-split.js); this file proves the MODAL that
// uses it: the real openPayoutModal and submitPayoutTx (and batchTx, buildPayoutCall and payoutWeigher) are lifted
// from script.js by name into a vm context whose document is index.html's own body in happy-dom.
//
// Only the chain and the signature are fakes:
//   * the chain: the mainnet 394 constants and call builders (a REAL ApiPromise from test/fixtures), a claimed-pages
//     store the test moves (staking.claimedRewards and erasStakersOverview, one page per era), and the weight the
//     chain reports for a built transaction (paymentInfo: a 256-nominator payoutStakers page each, as in
//     test/payout-split.test.js);
//   * the signature: submitSignedTx is a spy. The existing tracker's contract is that onSuccess runs once the
//     transaction is in a block and onError when it failed (lib/tx-submit.js); the test calls those by hand.
//     test/post-action-glue.test.js runs the same modal through the real tracker.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { ApiPromise } from '@polkadot/api';
import { encodeAddress } from '@polkadot/util-crypto';
import { bodyOf } from './helpers/source.js';
import { loadFixture } from './helpers/extrinsic-builders.js';
import { mockProvider } from './helpers/mock-provider.js';
import { escapeHtml } from '../lib/html-escape.js';
import { payoutSignSet, payoutModel } from '../lib/payout-refresh.js';
import * as payoutSplit from '../lib/payout-split.js';
import { buildTxModel, classifyThrownError, notConfirmed, STATUS_FAILURE_TEXT } from '../lib/tx-status.js';

// The ends the tracker calls failed while the transaction can still go through, and an error that gives each.
const STILL_OPEN = [['pool.Dropped', ''], ['pool.Usurped', ''], ['pool.Invalid', ''], ['pool.FinalityTimeout', ''], ['pool.Nonce', '1014: Priority is too low: (1 vs 1)'], ['net.ConnectionLost', 'WebSocket is not connected']];
const NOTE = ['note', 'bx-info-circle'];   // the look of an end that is no failure
const load = async (p) => { try { return await import(p); } catch (e) { if (e && e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; } };
const signWait = await load('../lib/sign-wait.js');   // the waits before the wallet has the request
const SCRIPT = readFileSync(new URL('../script.js', import.meta.url), 'utf8');
const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const BODY = HTML.slice(HTML.indexOf('<body'), HTML.lastIndexOf('</body>') + 7).replace(/^<body[^>]*>/, '').replace(/<\/body>$/, '').replace(/<script[\s\S]*?<\/script>/g, '');
const addr = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
const [ME, V1, V2, V3] = [31, 41, 42, 43].map(addr);
const keyOf = (e) => `${e.era}:${e.validator}`;
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const range = (a, n) => Array.from({ length: n }, (_, i) => a + i);
const line = (start) => { const i = SCRIPT.indexOf(start); assert.ok(i >= 0, 'not in script.js: ' + start); return SCRIPT.slice(i, SCRIPT.indexOf('\n', i)); };
function lift(name) {
    const at = SCRIPT.indexOf(`function ${name}(`);
    if (at < 0) return '';
    const pre = SCRIPT.slice(Math.max(0, at - 6), at) === 'async ' ? 'async ' : '';
    return pre + bodyOf(SCRIPT, name) + '\n';
}

// The weight the chain reports, by what the transaction holds (test/payout-split.test.js).
const PER_CALL = { refTime: 132_386_000_000n, proofSize: 997_088n };
function weightOf(tx) {
    const m = tx.method;
    const n = m.section === 'utility' ? m.args[0].length : 1;
    const over = m.section === 'utility' ? 5_000_000n * BigInt(n + 1) : 0n;
    return { refTime: PER_CALL.refTime * BigInt(n) + over, proofSize: PER_CALL.proofSize * BigInt(n) };
}

let api;
before(async () => {
    const fx = loadFixture('metadata-mainnet-394.json');
    api = await ApiPromise.create({ provider: mockProvider({ metadataHex: fx.metadata, specVersion: fx.specVersion, specName: fx.specName, transactionVersion: fx.transactionVersion }).provider, noInitWarn: true });
});
after(async () => { await api?.disconnect(); });

// The fake chain: real 394 constants and builders; claimed pages and weights the test controls. Staking.Bonded: every
// validator is bonded unless the test puts it in `gone` (it stopped staking); `failBonded` makes those reads fail.
function fakeChain() {
    const claimed = new Set();
    const st = { claimed, reads: 0, failReads: false, weighed: 0, gone: new Set(), failBonded: false };
    const weighable = (tx) => { tx.paymentInfo = async () => { st.weighed++; return { weight: (st.weigh || weightOf)(tx) }; }; return tx; };
    st.api = {
        registry: api.registry, consts: api.consts,
        tx: { utility: { forceBatch: (calls) => weighable(api.tx.utility.forceBatch(calls)) }, staking: { payoutStakers: (v, era) => weighable(api.tx.staking.payoutStakers(v, era)) } },
        query: { staking: {
            claimedRewards: async (era, v) => { st.reads++; if (st.failReads) throw new Error('rpc down'); return claimed.has(`${era}:${v}`) ? [0] : []; },
            erasStakersOverview: async () => ({ isSome: true, unwrap: () => ({ pageCount: 1 }) }),
            currentEra: async () => (st.currentEra == null ? { isSome: false } : { isSome: true, unwrap: () => ({ toString: () => String(st.currentEra) }) }),
            bonded: async (v) => { if (st.failBonded) throw new Error('rpc down'); return st.gone.has(String(v)) ? { isSome: false, isNone: true } : { isSome: true, isNone: false, unwrap: () => v }; }
        } }
    };
    return st;
}

// The modal on index.html's body, with the server's list (the payout view is a fake that lists everything given).
// With `rewards` (the /api/wallet rewards block) the wallet data carries it and the payout view is the real model
// (lib/payout-refresh.js payoutModel) over it.
function world(list, { rewards = null } = {}) {
    const chain = fakeChain();
    const win = new Window({ url: 'https://explorer.test/wallet', settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
    const doc = win.document;
    doc.body.innerHTML = BODY;
    const calls = [];
    const view = rewards
        ? { model: (d) => payoutModel(d && d.rewards), signable: (d) => payoutModel(d && d.rewards).signable }
        : { model: () => ({ button: 'enabled', payable: list, payableTotal: list.length * 1.5 }), signable: () => list };
    const ctx = vm.createContext({
        window: win, document: doc, console, setTimeout, clearTimeout, Promise, Map, Set, Array, Object, Number, String, BigInt, JSON, Math, Error, Date,
        getStoredWallet: () => ME, walletSession: { signingCheck: () => () => true }, showTxNotice: () => {}, submitSignedTx: async (o) => { calls.push(o); },
        stakingEscapeHtml: escapeHtml, stakingFormatPDEX: (n) => Number(n || 0).toFixed(4), stakingFormatNumber: (n) => String(n),
        payoutSignSet, setPayoutModalMode: () => {}, globalApi: chain.api, currentWalletData: rewards ? { address: ME, rewards } : { address: ME },
        payoutRefresh: { ...view, modalLine: () => {}, paint: () => {},
            rowsHtml: (es) => es.map(e => `<div class="payout-entry" data-key="${keyOf(e)}">${e.era}</div>`).join('') },
        ...payoutSplit, ...signWait, notConfirmed
    });
    vm.runInContext([line('const PAYOUT_BATCH_MAX = '), 'let payoutRun = null;',
        ...['openPayoutModal', 'submitPayoutTx', 'batchTx', 'buildPayoutCall', 'payoutWeigher'].map(lift)].join('\n'), ctx);
    const get = (id) => doc.getElementById(id);
    const note = () => get('payout-modal-error');
    // The pairs a handed-over call pays, read back from the real extrinsic.
    const paid = async (i) => {
        const tx = await calls[i].buildTx(chain.api);
        const items = tx.method.section === 'utility' ? tx.method.args[0] : [tx];
        return items.map(c => ({ era: Number(c.args[1].toString()), validator: c.args[0].toString() }));
    };
    // The part is in a block: the chain now has those pages claimed, then the tracker's success point.
    const inBlock = async (i) => { for (const p of await paid(i)) chain.claimed.add(keyOf(p)); calls[i].onSuccess(); await flush(); };
    return { doc, ctx, calls, chain, get, note, paid, inBlock,
        open: async () => { ctx.openPayoutModal(); await flush(); },
        submit: async () => { await ctx.submitPayoutTx(); await flush(); },
        text: () => norm(note().textContent), state: () => note().getAttribute('data-state'),
        icon: () => { const i = note().querySelector('i'); return i && i.className.match(/bx-[a-z-]+/)[0]; } };
}

// 60 unpaid eras over three validators, listed in a mixed order (the server's order is not the chain's).
const sixty = () => range(400, 60).map((era, i) => ({ era, validator: [V1, V2, V3][i % 3], amount: 1.5 }))
    .sort((a, b) => ((a.era * 7919) % 61) - ((b.era * 7919) % 61));
const part = (index, total, a, n) => `Pay out part ${index} of ${total}. This signature pays out ${n} entries: eras ${a} to ${a + n - 1}.`;

describe('the Pay out modal signs in parts that fit the block (live bug 1010)', () => {
    test('60 unpaid eras: five parts of at most 14, oldest first, each reviewed then signed, every era once', async () => {
        const w = world(sixty());
        await w.open();
        assert.equal(w.text(), part(1, 5, 400, 14), 'the modal does not open on part 1 of 5 and its eras');
        assert.equal(w.state(), 'note');
        const signed = [];
        for (let i = 0; i < 5; i++) {
            await w.submit();
            assert.equal(w.calls.length, i + 1, `part ${i + 1} was not handed to the wallet`);
            const pairs = await w.paid(i);
            assert.ok(pairs.length <= 14, `part ${i + 1} carries ${pairs.length} payouts`);
            const tx = await w.calls[i].buildTx(w.chain.api);
            assert.equal(`${tx.method.section}.${tx.method.method}`, 'utility.forceBatch');
            const wt = weightOf(tx), max = api.consts.system.blockWeights.perClass.normal.maxExtrinsic.unwrap();
            assert.ok(wt.refTime * 4n <= BigInt(max.refTime.toString()) * 3n, `part ${i + 1} is over 75% of the max extrinsic weight`);
            assert.equal(w.calls[i].label, `Payout rewards (part ${i + 1} of 5)`);
            signed.push(...pairs.map(p => p.era));
            await w.inBlock(i);
            if (i < 4) assert.equal(w.text(), part(i + 2, 5, 400 + 14 * (i + 1), i === 3 ? 4 : 14));
        }
        assert.deepEqual(signed, range(400, 60), 'not oldest first, or an era missing or signed twice');
        assert.equal(w.calls.length, 5);
    });

    test('part 2 is offered only after part 1 is in a block, and is never signed without a click', async () => {
        const w = world(sixty());
        await w.open();
        await w.submit();
        assert.equal(w.calls.length, 1);
        assert.equal(w.text(), part(1, 5, 400, 14), 'the review moved on before part 1 was in a block');
        await w.submit();   // a second click while part 1 is being signed
        assert.equal(w.calls.length, 1, 'part 2 was handed to the wallet before part 1 was in a block');
        const reads = w.chain.reads;
        await w.inBlock(0);
        assert.ok(w.chain.reads > reads, 'part 2 was not checked against the chain after part 1');
        assert.equal(w.text(), part(2, 5, 414, 14), 'part 2 is not offered after part 1 is in a block');
        assert.equal(w.get('submit-payout-tx-btn').disabled, false, 'part 2 cannot be signed');
        assert.equal(w.calls.length, 1, 'part 2 was signed without a click');
        await w.submit();
        assert.equal(w.calls.length, 2);
        assert.deepEqual((await w.paid(1)).map(p => p.era), range(414, 14));
    });

    test('a part\'s review lists exactly the eras its signature pays (gaps and one era twice)', async () => {
        const list = [{ era: 407, validator: V1 }, { era: 400, validator: V2 }, { era: 402, validator: V1 }, { era: 402, validator: V2 }, { era: 405, validator: V3 }]
            .map(e => ({ ...e, amount: 2 }));
        const w = world(list);
        await w.open();
        assert.equal(w.text(), 'This signature pays out 5 entries: eras 400, 402, 405, 407.');
        await w.submit();
        assert.deepEqual((await w.paid(0)).map(keyOf), [list[1], list[2], list[3], list[4], list[0]].map(keyOf), 'the signature is not the reviewed entries, oldest first');
    });

    test('an era claimed by someone else meanwhile is skipped when the next part is computed', async () => {
        const w = world(sixty());
        await w.open();
        await w.submit();
        w.chain.claimed.add(keyOf({ era: 414, validator: V3 }));   // era 414 (V3) paid out by another account
        w.chain.claimed.add(keyOf({ era: 420, validator: V3 }));
        await w.inBlock(0);
        assert.equal(w.text(), 'Pay out part 2 of 5. This signature pays out 14 entries: eras 415, 416, 417, 418, 419, 421, 422, 423, 424, 425, 426, 427, 428, 429.');
        await w.submit();
        const eras = (await w.paid(1)).map(p => p.era);
        assert.ok(!eras.includes(414) && !eras.includes(420), 'a claimed era was signed again');
        assert.deepEqual(eras, [...range(415, 5), ...range(421, 9)]);
    });

    test('a failed part stops the sequence with the planner\'s words; nothing more is signed; re-opening continues', async () => {
        const w = world(sixty());
        await w.open();
        await w.submit();
        await w.inBlock(0);
        await w.submit();
        w.calls[1].onError('Rejected in wallet');
        assert.equal(w.state(), 'error');
        assert.equal(w.text(), 'Part 2 of 5 did not go through: Rejected in wallet. Parts already paid stay paid. Open Pay out again to continue with what is still unpaid.');
        assert.ok(w.note().querySelector('.bx-error-circle'), 'no error icon');
        await flush();
        assert.equal(w.text(), 'Part 2 of 5 did not go through: Rejected in wallet. Parts already paid stay paid. Open Pay out again to continue with what is still unpaid.');
        await w.submit();   // a click after the stop checks the chain again and offers a part; it signs nothing
        assert.equal(w.calls.length, 2, 'a stopped sequence signed again');
        assert.equal(w.text(), part(1, 4, 414, 14));
    });

    test('a part the explorer could not confirm in a block stops the sequence: not "did not go through"', async () => {
        const w = world(sixty());
        await w.open();
        await w.submit();
        w.calls[0].onStage('unconfirmed');
        await flush();
        assert.deepEqual([w.state(), w.icon()], NOTE, 'nobody knows: neutral, not red');
        assert.equal(w.text(), 'Part 1 of 5 was not confirmed in a block. Check your recent transactions, then open Pay out again.');
        await w.submit();
        assert.equal(w.calls.length, 1, 'a stopped sequence signed again');
    });

    test('one node gave the part up, and it can still go through: not "did not go through"', async () => {
        for (const [key, message] of STILL_OPEN) {
            const model = classifyThrownError(new Error(message)), text = STATUS_FAILURE_TEXT[key.slice(5)] || model.text, w = world(sixty());
            await w.open(); await w.submit(); await w.inBlock(0); await w.submit();
            const m = { stage: 'failed', tone: 'neutral', key, text }; w.calls[1].onStage('failed', m); w.calls[1].onError(text, m);
            for (let i = 0; i < 2; i++) { assert.equal(w.text(), 'Part 2 of 5 was not confirmed in a block. Check your recent transactions, then open Pay out again.', key); await flush(); }
            assert.deepEqual([w.state(), w.icon()], NOTE); await w.submit(); assert.equal(w.calls.length, 2, 'a stopped sequence signed again'); assert.notEqual(w.icon(), NOTE[1], 'the icon stayed');
        }
    });
    test('what is known to have failed keeps its words', async () => {
        for (const key of ['pool.Validation', 'pool.Payment', 'pool.BadProof', 'wallet.notSigned', 'staking.NotStash', 'error']) {
            const w = world(sixty()); await w.open(); await w.submit(); w.calls[0].onError('A reason.', { stage: 'failed', key, text: 'A reason.' }); await flush();
            assert.match(w.text(), /^Part 1 of 5 did not go through: A reason\. Parts already paid stay paid\./, key);
            assert.deepEqual([w.state(), w.icon()], ['error', 'bx-error-circle'], key);
        }
    });
    test('a no in the wallet is neutral, with its words as before', async () => {
        const w = world(sixty()), m = buildTxModel({ key: 'staking.payout' }, 'failed', null, new Error('Cancelled'));
        assert.equal(m.stage, 'cancelled');
        await w.open(); await w.submit(); w.calls[0].onError(m.text, m); w.calls[0].onStage('cancelled', m);
        for (let i = 0; i < 2; i++) { assert.deepEqual([w.state(), w.icon()], NOTE); assert.match(w.text(), /^Part 1 of 5 did not go through: /); await flush(); }
        await w.submit(); assert.equal(w.calls.length, 1, 'a stopped sequence signed again');
    });

    test('eras past the history depth leave the parts: 60 listed, 6 expired, 54 left in four parts from era 406', async () => {
        const w = world(sixty());
        w.chain.currentEra = 490;   // mainnet historyDepth 84: era 406 is the oldest that can still be paid
        await w.open();
        assert.equal(w.text(), part(1, 4, 406, 14));
    });

    test('the pool\'s 1010 "exhaust the block limits" stops the part in plain words', async () => {
        const w = world(sixty());
        await w.open();
        await w.submit();
        w.calls[0].onError('1010: Invalid Transaction: Transaction would exhaust the block limits');
        assert.equal(w.state(), 'error');
        assert.match(w.text(), /^Part 1 of 5 did not go through: This payout is too large for one block, so nothing was paid\./);
        assert.ok(!/1010|invalid transaction/i.test(w.text()));
    });

    test('the claimed pages cannot be read: nothing is offered and nothing is signed', async () => {
        const w = world(sixty());
        w.chain.failReads = true;
        await w.open();
        assert.equal(w.state(), 'error');
        assert.equal(w.text(), payoutSplit.PAYOUT_SPLIT_TEXT.readFailed);
        await w.submit();
        assert.equal(w.calls.length, 0, 'signed with no fresh read of the claimed pages');
    });

    test('5 unpaid eras: one part, the same call, label and action as today; the modal closes once it is in a block', async () => {
        const list = range(500, 5).map((era, i) => ({ era, validator: i % 2 ? V1 : V2, amount: 1.5 }));
        const w = world(list);
        await w.open();
        assert.equal(w.text(), 'This signature pays out 5 entries: eras 500 to 504.', 'the review does not say what this signature pays');
        await w.submit();
        assert.equal(w.calls.length, 1);
        const o = w.calls[0];
        const tx = await o.buildTx(w.chain.api);
        assert.equal(tx.method.toHex(), api.tx.utility.forceBatch(list.map(e => api.tx.staking.payoutStakers(e.validator, e.era))).method.toHex(), 'not the call of today');
        assert.equal(o.label, 'Payout rewards');
        assert.deepEqual(JSON.parse(JSON.stringify(o.action)), { key: 'staking.payout', params: { k: 5, remaining: 0, account: ME, pairs: list.map(e => ({ era: e.era, validator: e.validator })) } });
        assert.deepEqual([o.button && o.button.id, o.busyText, o.idleText], ['submit-payout-tx-btn', 'Signing…', 'Sign and pay out']);
        assert.equal(w.get('payout-modal').style.display, 'flex');
        await w.inBlock(0);
        assert.equal(w.get('payout-modal').style.display, 'none', 'the modal stayed open with nothing left to pay');
        assert.equal(w.calls.length, 1);
    });
    // F-055's ceiling stays a ceiling: on a chain that weighs payouts lightly the planner alone would put all 40 in one
    // signature, and PAYOUT_BATCH_MAX (30) is what stops it. The literal 30 is pinned here, not read from script.js,
    // so raising the cap (tools/mutation-wallet.mjs) turns this red inside the harness's subset run instead of
    // falling through to a full-suite run.
    test('a chain that weighs payouts lightly: part 1 still stops at 30 of 40 (the PAYOUT_BATCH_MAX ceiling)', async () => {
        const w = world(range(400, 40).map((era, i) => ({ era, validator: [V1, V2, V3][i % 3], amount: 1.5 })));
        w.chain.weigh = () => ({ refTime: 1_000_000n, proofSize: 1_000n });
        await w.open();
        assert.equal(w.text(), part(1, 2, 400, 30), 'the review does not offer the first 30 of 40');
        await w.submit();
        assert.equal(w.calls.length, 1);
        assert.deepEqual((await w.paid(0)).map(p => p.era), range(400, 30), 'one signature carries more than the 30 ceiling');
    });
});

// #192: a validator that stopped staking (no Staking.Bonded entry) makes every payout of its eras fail with NotStash,
// and only the fee is charged. The modal never hands such a payout to the wallet: the review leaves it out and says
// how many, and the validators of the part are read again just before signing.
describe('the Pay out modal never signs a reward whose validator stopped staking (#192)', () => {
    const three = () => [{ era: 400, validator: V1, amount: 1.5 }, { era: 401, validator: V2, amount: 1.5 }, { era: 402, validator: V3, amount: 1.5 }];

    test('the review leaves them out and says how many; the signature pays the rest', async () => {
        const w = world(three());
        w.chain.gone.add(V2);
        await w.open();
        assert.equal(w.state(), 'note');
        assert.equal(w.text(), "This signature pays out 2 entries: eras 400, 402. 1 reward can't be paid because its validator stopped staking.");
        await w.submit();
        assert.equal(w.calls.length, 1);
        assert.deepEqual((await w.paid(0)).map(keyOf), [`400:${V1}`, `402:${V3}`]);
    });

    test('a validator that stops staking after the review is dropped just before signing; the rest is signed', async () => {
        const w = world(three());
        await w.open();
        assert.equal(w.text(), 'This signature pays out 3 entries: eras 400 to 402.');
        w.chain.gone.add(V3);
        await w.submit();
        assert.equal(w.calls.length, 1);
        assert.deepEqual((await w.paid(0)).map(keyOf), [`400:${V1}`, `401:${V2}`], 'a payout the chain will refuse was signed');
        assert.equal(w.text(), "This signature pays out 2 entries: eras 400 to 401. 1 reward can't be paid because its validator stopped staking.");
        const params = w.calls[0].action.params;
        assert.equal(params.k, 2);
        assert.deepEqual(params.pairs.map(keyOf), [`400:${V1}`, `401:${V2}`]);
        assert.equal(params.remaining, 0, 'a reward that cannot be paid is counted as left to pay out');
    });

    test('none left just before signing: the wallet is not asked, and the modal says why', async () => {
        const w = world(three());
        await w.open();
        [V1, V2, V3].forEach(v => w.chain.gone.add(v));
        await w.submit();
        assert.equal(w.calls.length, 0, 'the wallet was asked to sign payouts the chain will refuse');
        assert.equal(w.state(), 'error');
        assert.equal(w.text(), "3 rewards can't be paid because their validator stopped staking. Nothing was sent.");
    });

    test('the bond cannot be read just before signing: nothing is signed', async () => {
        const w = world(three());
        await w.open();
        w.chain.failBonded = true;
        await w.submit();
        assert.equal(w.calls.length, 0, 'signed without a fresh read of the validators\' bond');
        assert.equal(w.state(), 'error');
        assert.match(w.text(), /Nothing was sent\./);
    });

    // Follow-up: the server lists nothing that can be paid, only rewards whose validator stopped staking. Trying again
    // in a minute will not help, so the empty modal says why, in the line the tile already uses (payoutNotBondedText).
    test('every listed reward is from a validator that stopped staking: the opened modal says so, not "try again in a minute"', async () => {
        const unclaimable = three().map(e => ({ ...e, status: 'unclaimable', reason: 'validator-not-bonded' }));
        const w = world([], { rewards: { unpaidEntries: [], unpaidCount: 0, unpaidTotal: 0, unclaimedFresh: true, unclaimable, unclaimableCount: 3, unclaimableTotal: 4.5 } });
        await w.open();
        assert.equal(w.get('payout-modal').style.display, 'flex');
        const box = w.get('payout-entries');
        assert.equal(norm(box.textContent), "3 rewards can't be paid because their validator stopped staking.", 'the modal does not say why nothing can be paid');
        assert.ok(box.querySelector('.ui-state.is-empty'), 'not the empty state');
        assert.equal(w.get('submit-payout-tx-btn').disabled, true);
        assert.equal(w.calls.length, 0);
        // Guard: with nothing unclaimable, the empty modal keeps today's words.
        const none = world([], { rewards: { unpaidEntries: [], unpaidCount: 0, unpaidTotal: 0, unclaimedFresh: true, unclaimable: [], unclaimableCount: 0, unclaimableTotal: 0 } });
        await none.open();
        assert.equal(norm(none.get('payout-entries').textContent), 'No unclaimed rewards available to pay out. The indexer recomputes unpaid rewards in the background; try again in a minute.');
    });
});
