// The network fee line of the Stake PDEX card (#stake-fee, lib/stake-fee.js) and the line under it when the wallet
// declines. The fee is an estimate on the transaction buildStakeTx builds for the button: it never signs, never sends,
// never holds the button and never changes what is signed. Real page code: the modal markup from index.html, the real
// openStakeModal, submitStakeTx and submitSignedTx from script.js, a real ApiPromise on the mainnet 394 metadata; only
// paymentInfo, the account read and the transaction watcher are stand-ins. Addresses are filler bytes at prefix 88.
import { test, describe, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { encodeAddress } from '@polkadot/util-crypto';
import { ApiPromise } from '@polkadot/api';
import { makeProfile, openTab, fakeExtension, A as ME, B as SOMEONE } from './helpers/wallet-world.js';
import { bodyOf } from './helpers/source.js';
import { loadFixture } from './helpers/extrinsic-builders.js';
import { mockProvider } from './helpers/mock-provider.js';
import * as stakePlan from '../lib/stake-plan.js';
import * as stakeCardView from '../lib/stake-card-view.js';
import { FEE_MARGIN, feePreflight } from '../lib/fee-preflight.js';
import { classifyThrownError } from '../lib/tx-status.js';
import { createStakePicker, loadPickerData, maxNominationsFrom } from '../lib/stake-picker-view.js';
import { payeeOf } from '../lib/validator-manage.js';

// Read by name, so that before the file exists each test fails on the behaviour it asks for.
const feeLib = await import('../lib/stake-fee.js').catch(() => ({}));
const need = (name) => { assert.equal(typeof feeLib[name], 'function', `lib/stake-fee.js has no ${name}: the card has no fee estimate`); return feeLib[name]; };

const SCRIPT = readFileSync(new URL('../script.js', import.meta.url), 'utf8');
const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const MODAL = HTML.slice(HTML.indexOf('<div id="stake-modal"'), HTML.indexOf('<!-- Payout Rewards Modal -->'));
const PDEX = 10n ** 12n;
const FEE = 13_012_345_678n;   // 0.013012..., shown rounded up to 0.0131
const OK = 'Network fee: about 0.0131 PDEX';
const WAITING = 'Network fee: estimating';
const UNKNOWN = 'Network fee could not be read. Your wallet shows it before you approve.';
const V = (n) => encodeAddress(new Uint8Array(32).fill(40 + n), 88);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const flush = async () => { for (let i = 0; i < 10; i++) await sleep(1); };
const settle = async () => { await sleep(430); await flush(); };
const never = () => new Promise(() => {});
function gate() { const g = {}; g.promise = new Promise((res, rej) => { g.resolve = res; g.reject = rej; }); return g; }

let real;
before(async () => {
    const fx = loadFixture('metadata-mainnet-394.json');
    const m = mockProvider({ metadataHex: fx.metadata, specVersion: fx.specVersion, specName: fx.specName, transactionVersion: fx.transactionVersion, extra: { state_getStorageSize: () => 0 } });
    real = await ApiPromise.create({ provider: m.provider, noInitWarn: true });
});
after(async () => { await real?.disconnect(); });

// The real api with paymentInfo and the account read answered here. asked: each transaction the fee was asked for.
// Signing or sending from an estimate is recorded and must stay empty.
function chain({ pay = async () => ({ partialFee: FEE }), free = 1000n * PDEX, frozen = 0n } = {}) {
    const asked = [], signed = [];
    const wrap = (tx) => {
        tx.paymentInfo = (who) => { asked.push({ hex: tx.method.toHex(), who }); return pay(asked.length, tx); };
        for (const k of ['sign', 'signAsync', 'signAndSend', 'send']) tx[k] = async () => { signed.push(k); };
        return tx;
    };
    const section = (s) => new Proxy({}, { get: (_, k) => (typeof real.tx[s][k] === 'function' ? (...a) => wrap(real.tx[s][k](...a)) : undefined) });
    const query = { system: { account: async () => ({ data: { free, reserved: 0n, frozen } }) }, staking: real.query.staking };
    const api = new Proxy(real, { get: (t, k) => (k === 'tx' ? { staking: section('staking'), utility: section('utility') } : k === 'query' ? query : Reflect.get(t, k, t)) });
    return { api, asked, signed };
}

describe('estimateFee: the fee check of every signed action, with the figure kept', () => {
    const tx = (paymentInfo) => ({ method: { section: 'staking', method: 'bond', args: [] }, paymentInfo, signAsync() { throw new Error('signed'); }, signAndSend() { throw new Error('signed'); } });
    const node = (free = 1000n * PDEX) => ({ consts: { balances: { existentialDeposit: PDEX } }, query: { system: { account: async () => ({ data: { free, reserved: 0n, frozen: 0n } }) } } });
    test('ok: the partialFee the node answered, asked once for the signing account', async () => {
        const who = [];
        assert.deepEqual(await need('estimateFee')(node(), tx(async (a) => { who.push(a); return { partialFee: FEE }; }), ME), { status: 'ok', fee: FEE });
        assert.deepEqual(who, [ME]);
    });
    test('the check is given nothing that can sign or send', async () => {
        let seen = null;
        await need('estimateFee')(node(), tx(async () => ({ partialFee: FEE })), ME, { preflight: (a, t, w, o) => { seen = t; return feePreflight(a, t, w, o); } });
        assert.deepEqual(Object.keys(seen).sort(), ['method', 'paymentInfo']);
    });
    test('refused, silent, empty or without paymentInfo: unknown, never a guess', async () => {
        const f = need('estimateFee');
        assert.deepEqual(await f(node(), tx(async () => { throw new Error('no such call'); }), ME), { status: 'unknown' });
        assert.deepEqual(await f(node(), tx(never), ME, { timeoutMs: 15 }), { status: 'unknown' });
        assert.deepEqual(await f(node(), tx(async () => ({})), ME), { status: 'unknown' });
        assert.deepEqual(await f(node(), { method: {} }, ME), { status: 'unknown' });
    });
    test('the balance cannot carry the fee: short, in the words of the check before signing', async () => {
        const want = await feePreflight(node(PDEX), tx(async () => ({ partialFee: FEE })), ME);
        assert.equal(want.status, 'short');
        assert.deepEqual(await need('estimateFee')(node(PDEX), tx(async () => ({ partialFee: FEE })), ME), { status: 'short', fee: FEE, text: want.text, fundAddress: want.fundAddress });
    });
});

describe('createStakeFee: when it asks and which answer it shows', () => {
    // t: what would be signed now (null: nothing); answers: one gate per question.
    function line({ multisig = () => false } = {}) {
        mock.timers.enable({ apis: ['setTimeout'] });
        const w = { t: { key: 'a', address: ME }, node: { n: 1 }, painted: [], asks: [] };
        w.fee = need('createStakeFee')({ target: () => w.t, api: () => w.node, multisig, paint: (s) => w.painted.push(s.status === 'ok' ? `ok ${s.fee}` : s.status),
            estimate: (node, t) => { const g = gate(); w.asks.push({ node, t, g }); return g.promise; } });
        w.plan = (key, address = ME) => { w.t = key ? { key, address } : null; w.fee.refresh(); };
        w.last = () => w.painted[w.painted.length - 1];
        w.tick = async (ms) => { mock.timers.tick(ms); await drain(); };
        w.answer = async (i, fee) => { w.asks[i].g.resolve({ status: 'ok', fee }); await drain(); };
        return w;
    }
    const drain = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
    const run = (name, fn) => test(name, async () => { try { await fn(); } finally { mock.timers.reset(); } });

    run('waits 400 ms after the last change, then asks once', async () => {
        const w = line();
        w.plan('a'); await w.tick(300); w.plan('b'); await w.tick(300); w.plan('c'); await w.tick(399);
        assert.equal(w.asks.length, 0);
        assert.deepEqual(new Set(w.painted), new Set(['waiting']));
        await w.tick(1);
        assert.deepEqual(w.asks.map(a => a.t.key), ['c']);
        await w.answer(0, 5n);
        assert.equal(w.last(), 'ok 5');
    });
    run('a redraw with the same plan keeps the figure and asks nothing', async () => {
        const w = line();
        w.plan('a'); await w.tick(400); await w.answer(0, 5n);
        const n = w.painted.length;
        w.plan('a'); w.plan('a'); await w.tick(1000);
        assert.equal(w.asks.length, 1);
        assert.equal(w.painted.length, n);
    });
    run('an answer for the plan before a change is dropped, whichever comes first', async () => {
        const w = line();
        w.plan('a'); await w.tick(400);
        w.plan('b'); await w.answer(0, 1n);
        assert.equal(w.last(), 'waiting', 'the old fee is not shown for the new plan');
        await w.tick(400); await w.answer(1, 2n);
        assert.equal(w.last(), 'ok 2');
    });
    run('a late refusal for an old plan does not replace the new figure', async () => {
        const w = line();
        w.plan('a'); await w.tick(400);
        w.plan('b'); await w.tick(400); await w.answer(1, 2n);
        w.asks[0].g.reject(new Error('late')); await drain();
        assert.equal(w.last(), 'ok 2');
    });
    run('the account changed without a redraw: the answer is dropped and the new account is asked', async () => {
        const w = line();
        w.plan('a'); await w.tick(400);
        w.t = { key: 'b', address: SOMEONE };
        await w.answer(0, 1n);
        assert.equal(w.last(), 'waiting');
        await w.tick(400);
        assert.equal(w.asks[1].t.address, SOMEONE);
    });
    run('the node connection changed: its answer is dropped and the new connection is asked', async () => {
        const w = line();
        w.plan('a'); await w.tick(400);
        w.node = { n: 2 };
        await w.answer(0, 1n);
        assert.equal(w.last(), 'waiting');
        await w.tick(400); await w.answer(1, 2n);
        assert.equal(w.asks[1].node.n, 2);
        assert.equal(w.last(), 'ok 2');
    });
    run('renew: the same connection came back, so the same plan is asked again and the first answer dropped', async () => {
        const w = line();
        w.plan('a'); await w.tick(400);
        w.fee.renew(); await w.answer(0, 1n);
        assert.equal(w.last(), 'waiting');
        await w.tick(400); await w.answer(1, 2n);
        assert.equal(w.last(), 'ok 2');
    });
    run('nothing to sign, or closed, while asking or before: hidden, and a late answer stays hidden', async () => {
        const w = line();
        w.plan('a'); await w.tick(400);
        w.fee.stop(); await w.answer(0, 1n);
        assert.equal(w.last(), 'hidden');
        w.plan('b'); w.plan(null); await w.tick(1000);
        assert.equal(w.last(), 'hidden');
        assert.equal(w.asks.length, 1, 'the question that had not been asked yet is not asked');
    });
    run('the estimate throws: unknown', async () => {
        const w = line();
        w.plan('a'); await w.tick(400); w.asks[0].g.reject(new Error('x')); await drain();
        assert.equal(w.last(), 'unknown');
    });
    run('a multisig account: the signer pays, so nothing is asked and the line says the wallet shows it', async () => {
        const w = line({ multisig: () => true });
        w.plan('a'); await w.tick(1000);
        assert.equal(w.last(), 'unknown');
        assert.equal(w.asks.length, 0);
    });
});

// ── the card, with the real page code ──
const LIFT = ['openStakeModal', 'loadStakeChoice', 'stakeCardView', 'submitStakeTx', 'fillStakeMax', 'submitSignedTx', 'showStakeError', 'clearStakeError',
    'stakeMaxNominations', 'renderStakeSelected', 'renderStakeValidatorList', 'stakePickerView', 'addStakeValidator', 'getStakeableBalance', 'formatDuration'];
function lift(name) {
    const at = SCRIPT.indexOf(`function ${name}(`);
    if (at === -1) return '';
    return (SCRIPT.slice(Math.max(0, at - 6), at) === 'async ' ? 'async ' : '') + bodyOf(SCRIPT, name) + '\n';
}
const list = [20, 19.5, 19, 18.5, 18, 17.5, 17, 16.5, 16].map((apr, i) => ({ address: V(i + 1), name: `Validator ${i + 1}`, active: true, commission: 5, blocked: false, selfStake: 1000, totalStake: 50000,
    exposurePages: 1, exposureNominators: 20, backers: 20, identity: { hasIdentity: false, verified: false, parent: null }, slashEras: [], commissionHistory: { raisedRecently: false, pendingRaise: false },
    perf: { 28: { status: 'ok', apr, erasUsed: 28, electedEras: 28, missedEras: 0, reliability: 100 } } }));
const firstTimer = () => ({ address: ME, balance: { free: 501, transferable: 500 }, staking: { totalStaked: 0, activeStaked: 0, nominating: [], ledgerRead: 'ok', controller: null },
    network: { minStake: 100, eraDurationMs: 86_400_000, unbondingMs: 28 * 86_400_000 } });

async function card({ node = chain(), multisig = null } = {}) {
    const profile = makeProfile({ extensions: [fakeExtension('polkadot-js', [{ address: ME, name: 'One' }])] });
    profile.local.setItem('pdex_wallet_address', ME);
    profile.local.setItem('pdex_wallet_source', 'polkadot-js');
    const tab = openTab(profile, { path: '/wallet/' + ME });
    const doc = tab.root.ownerDocument;
    doc.body.insertAdjacentHTML('beforeend', MODAL);
    tab.ctx.window.localStorage = profile.local;
    const snap = await loadPickerData(async () => ({ validators: list, activeEra: 500, maxNominations: 16, exposurePageSize: 256 }));
    const sent = [], reviews = [], copied = [];
    let tracker = null;
    Object.assign(tab.ctx, stakePlan, stakeCardView, {
        FEE_MARGIN, maxNominationsFrom, createStakePicker, payeeOf, Math, Number, parseFloat, BigInt, stakingFormatPDEX: String, stakingFormatNumber: String, showTxNotice: () => {},
        currentWalletData: firstTimer(), stakeSelected: new Map(), stakeValidators: [], stakePicker: null, stakeCard: null, stakeRefresh: { tracked: () => null, opened: () => {} },
        validatorsCache: snap, stakeQuotaWarned: false, loadValidatorsForPicker: async () => snap, readStakePayee: async () => ({ kind: 'staked', account: '' }),
        globalApi: node.api, liveRuntimeError: () => null, multisigStore: { find: () => multisig }, multisigUI: { review: async (o) => { reviews.push(o); } },
        navigator: { clipboard: { writeText: async (x) => { copied.push(x); } } },
        showTxStatus: () => ({ stage: 'failed' }), postAction: { observe: () => ({ stage: (f) => f, show: (f) => f }) },
        trackSignedTx: (o) => { tracker = o; return { start() {}, buildFailed() {}, send: async (tx, who) => { sent.push({ hex: tx.method.toHex(), who }); } }; }
    });
    vm.runInContext(LIFT.map(lift).join(''), tab.ctx);
    const open = async () => { await tab.fn('openStakeModal')(); await flush(); };
    await open();
    const $ = (id) => doc.getElementById(id);
    const type = async (v) => { $('stake-amount-input').value = v; $('stake-amount-input').dispatchEvent(new doc.defaultView.Event('input', { bubbles: true })); await flush(); };
    const fee = () => { const e = $('stake-fee'); assert.ok(e, 'the card has no fee line (#stake-fee)'); return e.hidden ? null : e.textContent.replace(/\s+/g, ' ').trim(); };
    // Ends the signing as lib/tx-submit.js does: the classified error to onError.
    const ends = (err) => { const m = classifyThrownError(err); tracker.onError(m.text, m); return m; };
    return { tab, doc, $, type, fee, open, sent, reviews, copied, ends, submit: async () => { await tab.fn('submitStakeTx')(); await flush(); }, close: () => tab.close() };
}
const planHex = (amount) => stakePlan.buildStakeTx(real, stakePlan.planStakeCalls({ hasBond: false, amountPlanck: amount, targets: list.slice(0, 8).map(v => v.address) }), { stash: ME }).method.toHex();

describe('the fee line in the card', () => {
    test('one polite live region in the foot, hidden while there is nothing to sign', async () => {
        const c = await card();
        assert.equal(c.fee(), null);
        assert.equal(c.$('stake-fee').getAttribute('aria-live'), 'polite');
        assert.ok(c.$('stake-fee').closest('.stake-foot'));
        c.close();
    });
    test('the fee of the very transaction the button signs, before the wallet is asked for anything', async () => {
        const node = chain();
        const c = await card({ node });
        await c.type('150');
        assert.equal(c.fee(), WAITING);
        assert.equal(node.asked.length, 0, 'nothing is asked while the amount may still change');
        await settle();
        assert.equal(c.fee(), OK);
        assert.equal(c.$('stake-fee').querySelector('[data-sc="SC-56"]').textContent, OK);
        assert.deepEqual(node.asked, [{ hex: planHex(150n * PDEX), who: ME }]);
        assert.deepEqual([c.sent.length, c.reviews.length, node.signed.length], [0, 0, 0], 'an estimate neither signs nor sends');
        await c.submit();
        assert.deepEqual(c.sent, [{ hex: planHex(150n * PDEX), who: ME }], 'what is signed is what was estimated');
        c.close();
    });
    test('the node refuses the estimate: the line says so and the button signs the same transaction', async () => {
        const c = await card({ node: chain({ pay: async () => { throw new Error('refused'); } }) });
        await c.type('150'); await settle();
        assert.equal(c.fee(), UNKNOWN);
        assert.equal(c.$('submit-stake-tx-btn').disabled, false);
        await c.submit();
        assert.deepEqual(c.sent, [{ hex: planHex(150n * PDEX), who: ME }]);
        c.close();
    });
    test('the node never answers: the button works meanwhile', async () => {
        const c = await card({ node: chain({ pay: never }) });
        await c.type('150'); await settle();
        assert.equal(c.fee(), WAITING);
        assert.equal(c.$('submit-stake-tx-btn').disabled, false);
        await c.submit();
        assert.equal(c.sent.length, 1);
        c.close();
    });
    test('the amount changes while the node is asked: the first answer is never shown', async () => {
        const first = gate();
        const c = await card({ node: chain({ pay: (n) => (n === 1 ? first.promise : Promise.resolve({ partialFee: 2n * FEE })) }) });
        await c.type('150'); await settle();
        await c.type('151'); first.resolve({ partialFee: FEE }); await flush();
        assert.equal(c.fee(), WAITING);
        await settle();
        assert.equal(c.fee(), 'Network fee: about 0.0261 PDEX');
        c.close();
    });
    test('the wallet switches account while the node is asked: no figure is shown for the old one', async () => {
        const first = gate();
        const c = await card({ node: chain({ pay: () => first.promise }) });
        await c.type('150'); await settle();
        c.tab.ctx.window.localStorage.setItem('pdex_wallet_address', SOMEONE);
        const st = vm.runInContext('getStoredWallet()', c.tab.ctx);
        if (st === ME) vm.runInContext(`getStoredWallet = () => ${JSON.stringify(SOMEONE)}`, c.tab.ctx);
        first.resolve({ partialFee: FEE }); await flush();
        assert.equal(c.fee(), null, 'nothing can be signed for this account now');
        c.close();
    });
    test('closed while the node is asked: hidden, and opened again it asks anew', async () => {
        const first = gate(), node = chain({ pay: (n) => (n === 1 ? first.promise : Promise.resolve({ partialFee: FEE })) });
        const c = await card({ node });
        await c.type('150'); await settle();
        c.$('stake-modal').style.display = 'none'; await flush();
        first.resolve({ partialFee: 9n * FEE }); await flush();
        assert.equal(c.fee(), null);
        await c.open(); await c.type('150'); await settle();
        assert.equal(c.fee(), OK);
        assert.equal(node.asked.length, 2);
        c.close();
    });
    test('the page asks again when the node connection returns, its runtime is checked or the wallet changes', async () => {
        const wiring = SCRIPT.match(/const renewStakeFee = [^\n]*\n[^\n]*renewStakeFee[^\n]*\n/);
        assert.ok(wiring, 'script.js does not renew the fee line');
        const node = chain(), on = {}, subs = {};
        const c = await card({ node });
        const api = new Proxy(node.api, { get: (t, k) => (k === 'on' ? (name, fn) => { (on[name] = on[name] || []).push(fn); } : Reflect.get(t, k, t)) });
        const nothing = () => {};
        Object.assign(c.tab.ctx, { chainApiAdopted: false, councilPollTimer: null, setNodeConnectedStatus: nothing, runLiveRuntimeCheck: nothing, watchRuntimeVersion: nothing, fetchNetworkStats: nothing,
            subscribeNewBlocks: nothing, runAssetFeeSelfCheck: nothing, knownResults: { prune: nothing }, openStore: { prune: nothing }, democracyView: { active: () => false }, spendMotionUI: { refresh: nothing } });
        c.tab.ctx.postAction.resume = nothing;
        c.tab.ctx.wired = { session: { adopt: nothing, subscribe: (f) => { subs.runtime = f; } }, wallet: { onActiveAccountChange: (f) => { subs.wallet = f; } } };
        vm.runInContext(`(() => { const capabilitySession = wired.session, walletSession = wired.wallet; ${wiring[0]} ${lift('adoptChainApi')} wired.adopt = adoptChainApi; })()`, c.tab.ctx);
        c.tab.ctx.wired.adopt(api);
        await c.type('150'); await settle();
        const first = node.asked.length;
        assert.equal(c.fee(), OK);
        assert.ok(on.connected, 'a connection that returns is not heard');
        let n = first;
        for (const [what, ring] of [['connection', () => on.connected.forEach(f => f())], ['runtime', () => subs.runtime()], ['wallet', () => subs.wallet()]]) {
            ring(); assert.equal(c.fee(), WAITING, what);
            await settle();
            assert.equal(node.asked.length, ++n, what);
            assert.equal(c.fee(), OK, what);
        }
        c.close();
    });
    test('the balance cannot carry the fee: what is missing and Copy address; the button is not held', async () => {
        const c = await card({ node: chain({ free: PDEX }) });
        await c.type('150'); await settle();
        const want = await feePreflight({ consts: real.consts, query: { system: { account: async () => ({ data: { free: PDEX, reserved: 0n, frozen: 0n } }) } } }, { method: {}, paymentInfo: async () => ({ partialFee: FEE }) }, ME);
        assert.equal(c.fee(), `${want.text} Copy address`);
        assert.ok(c.$('stake-fee').querySelector('.bx-error'), 'a warning carries an icon');
        assert.equal(c.$('submit-stake-tx-btn').disabled, false);
        const btn = c.$('stake-fee').querySelector('button');
        btn.click(); await flush();
        assert.deepEqual(c.copied, [want.fundAddress]);
        assert.equal(c.$('stake-fee').querySelector('button').textContent, 'Copied');
        c.close();
    });
    test('a multisig account: nothing is asked, and the review gets the same call', async () => {
        const node = chain();
        const c = await card({ node, multisig: { address: ME, threshold: 2, signatories: [ME, SOMEONE] } });
        await c.type('150'); await settle();
        assert.equal(c.fee(), UNKNOWN);
        assert.equal(node.asked.length, 0);
        await c.submit();
        assert.deepEqual(c.reviews.map(r => r.callHex), [planHex(150n * PDEX)]);
        c.close();
    });
});

describe('declined in the wallet is not a failure', () => {
    const look = (c) => { const e = c.$('stake-modal-error'); return { role: e.getAttribute('role'), state: e.getAttribute('data-state'), text: e.textContent, shown: e.style.display !== 'none' }; };
    test('declined, then a real failure, then declined again: each has its own role and colour', async () => {
        const c = await card();
        await c.type('150'); await c.submit();
        const no = c.ends(new Error('Cancelled'));
        assert.equal(no.stage, 'cancelled');
        assert.deepEqual(look(c), { role: 'status', state: 'note', text: no.text, shown: true });
        await c.submit();
        assert.deepEqual(look(c), { role: 'alert', state: null, text: '', shown: false }, 'a new press starts clean');
        const bad = c.ends(new Error('1014: Priority is too low'));
        assert.equal(bad.stage, 'failed');
        assert.deepEqual(look(c), { role: 'alert', state: null, text: bad.text, shown: true });
        c.ends(new Error('Cancelled'));
        assert.deepEqual(look(c), { role: 'status', state: 'note', text: no.text, shown: true });
        c.ends(new Error('1014: Priority is too low'));
        assert.deepEqual(look(c), { role: 'alert', state: null, text: bad.text, shown: true }, 'a failure after a decline is an alert again');
        c.close();
    });
});
