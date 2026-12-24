// My Account after a payout (CEO: "when I claim payout, the unpaid rewards updates almost instantly. Can you update the
// other cards in the grids, such as transferable etc at the same time?"). Total Balance and its USD line, Total Staked,
// Claimed Rewards and the Balance breakdown change in the same paint as the Unpaid Rewards tile, from the connected
// node's state AT the payout's block (lib/account-figures.js), never from a guess about where the reward went.
//
// Real code: the lines of script.js that build the known-results store, the post-action core, the payout part, the
// stake part, the wallet sections and the account figures; the breakdown panel; the tracker and the status model; the
// chain state is real spec 393 codecs. Fakes: the node (one state per block), the wallet and the server, which reads
// the same chain at its own, possibly older, head. Addresses are the public substrate dev accounts.

import { test, describe, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { Window } from 'happy-dom';
import { readRepo } from './helpers/source.js';
import { registryFromMetadata, loadFixture } from './helpers/extrinsic-builders.js';
import { harness, READY, IN1, IN2, FIN1 } from './helpers/tx-harness.js';
import { createPostAction } from '../lib/post-action.js';
import { createKnownResults } from '../lib/known-results.js';
import { effectsFor } from '../lib/action-effects.js';
import { caughtUp, pollDeadlineMs, samePayload } from '../lib/freshness.js';
import * as payoutRefreshModule from '../lib/payout-refresh.js';
import * as stakeRefreshModule from '../lib/stake-refresh.js';
import * as sectionsModule from '../lib/wallet-sections.js';
import { mountBalanceLocks } from '../lib/balance-locks-view.js';
import { readAccountLocks } from '../lib/balance-locks-chain.js';
import { describeAccountLocks, sendableBalance } from '../lib/balance-locks.js';
import { escapeHtml } from '../lib/html-escape.js';
import { STRINGS, REFRESH_UI } from '../lib/refresh-ui.js';
import { ME, OTHER, V1, V2, V3, PAIRS, REGISTRY, rewarded, payoutStarted, itemCompleted, paidItem, otherPageItem, skippedItem, forceBatch, success } from './helpers/payout-events.js';

const figuresModule = await import('../lib/account-figures.js').then((m) => m, () => ({}));   // new here
const SCRIPT = readRepo('script.js', import.meta.url);
const line = (start) => { const i = SCRIPT.indexOf(start); return i < 0 ? '' : SCRIPT.slice(i, SCRIPT.indexOf('\n', i)); };
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const PDEX = 10n ** 12n;
const P = (x) => BigInt(Math.round(x * 1e4)) * 10n ** 8n;
const BLOCK_OF = { '0xb1': 42, '0xb2': 43 };
const ev = (section, method, data = []) => ({ event: { section, method, data } });
const f4 = (v) => Number(v || 0).toFixed(4);

// ── the chain: real codecs, one state per block ──
const registry = registryFromMetadata(loadFixture('metadata-testnet-393.json').metadata);
const T = (pallet, item, v) => {
    const it = registry.metadata.pallets.find(x => x.name.toString() === pallet).storage.unwrap().items.find(i => i.name.toString() === item);
    const name = registry.createLookupType(it.type.isPlain ? it.type.asPlain : it.type.asMap.value);
    return it.modifier.isOptional ? registry.createType(`Option<${name}>`, v) : registry.createType(name, v);
};
const num = (n) => ({ toString: () => String(n), toNumber: () => Number(n) });
const CONSTS = { balances: { existentialDeposit: num(PDEX) }, babe: { expectedBlockTime: num(12000), epochDuration: num(1200) },
    staking: { sessionsPerEra: num(6), bondingDuration: num(28) }, democracy: { voteLockingPeriod: num(100) } };
// 900 free with a vote lock of 60; 500 staked by hold. Amounts in PDEX.
const START = { free: 900, reserved: 500, frozen: 60, staked: 500, unlocking: [] };
function queryAt(states, n) {
    const s = states[n];
    const staked = P(s.staked), waiting = s.unlocking.reduce((a, u) => a + P(u), 0n);
    return {
        ...(s.vote ? { democracy: { votingOf: async () => T('Democracy', 'VotingOf', { Direct: { votes: [], delegations: { votes: 0, capital: 0 }, prior: [10, P(s.vote)] } }) } } : {}),
        system: { account: async () => T('System', 'Account', { data: { free: P(s.free), reserved: P(s.reserved), frozen: P(s.frozen) } }), number: async () => T('System', 'Number', n) },
        balances: {
            locks: async () => T('Balances', 'Locks', s.frozen ? [{ id: '0x' + Buffer.from(s.vote ? 'democrac' : 'phrelect').toString('hex'), amount: P(s.frozen), reasons: 'All' }] : []),
            freezes: async () => T('Balances', 'Freezes', []), reserves: async () => T('Balances', 'Reserves', []),
            holds: async () => T('Balances', 'Holds', s.reserved ? [{ id: { Staking: 'Staking' }, amount: P(s.reserved) }] : [])
        },
        staking: {
            bonded: async () => T('Staking', 'Bonded', s.staked ? ME : null),
            ledger: async () => T('Staking', 'Ledger', s.staked ? { stash: ME, total: staked, active: staked - waiting, unlocking: s.unlocking.map(u => ({ value: P(u), era: 950 })) } : null),
            nominators: async () => T('Staking', 'Nominators', { targets: [V1, V2], submittedIn: 1, suppressed: false }),
            currentEra: async () => T('Staking', 'CurrentEra', 900)
        }
    };
}

function world({ states = {}, claimedTotal = 10, visible = true, actions = null } = {}) {
    const chainStates = { 41: START, ...states };
    const win = new Window({ url: 'https://explorer.test/wallet', settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
    const doc = win.document;
    doc.body.innerHTML = `<div id="wallet-dashboard"></div><input id="typing">
        <div id="send-modal" style="display:flex"><strong id="send-available"></strong><input type="checkbox" id="send-keep-alive" checked></div>`;
    const timers = [];
    const log = { at: [], walletReads: 0, locksReads: 0 };
    const node = { gate: null, fail: null, head: null };                       // the connected node
    const srv = { head: 41, rewards: 41, chain: 41, tx: 41, claimedTotal, unpaid: PAIRS.map((p, i) => ({ ...p, amount: [1.5, 2.25, 3][i] })), recentClaimed: [], gate: null };   // the explorer's server
    const vis = { on: visible };
    Object.defineProperty(doc, 'visibilityState', { get: () => (vis.on ? 'visible' : 'hidden'), configurable: true });
    const view = (n) => ({ query: queryAt(chainStates, n), consts: CONSTS, tx: {} });
    const api = {
        genesisHash: { toHex: () => '0x' + '22'.repeat(32) }, consts: CONSTS, tx: {}, query: {},
        rpc: { chain: { getHeader: async () => { if (node.head == null) throw new Error('no head'); return { number: num(node.head), hash: Object.keys(BLOCK_OF).find(k => BLOCK_OF[k] === node.head) || '0xb0' }; } } },
        at: async (h) => { log.at.push(String(h)); const gate = node.gate; if (gate) await gate; if (node.fail) throw node.fail; return view(BLOCK_OF[String(h)] || 41); }
    };
    const fresh = () => ({ v: 1, chainHead: srv.head, indexed: { chain: srv.chain, rewards: srv.rewards, tx: srv.tx }, since: { chain: 1, rewards: 1, tx: 1 },
        kv: {}, pending: [], intervalMs: { chain: 12000, rewards: 60000, tx: 30000 } });
    const payload = async () => {
        const freshness = fresh(), fig = await stakeRefreshModule.readStakeFigures(view(srv.head), ME);
        return JSON.parse(JSON.stringify({ address: ME, identity: 'Unknown', balance: fig.balance, staking: { ...fig.staking, nominating: fig.staking.nominating.map(a => ({ address: a, name: null })) },
            rewards: { claimedTotal: srv.claimedTotal, unpaidTotal: srv.unpaid.reduce((t, e) => t + e.amount, 0), unpaidCount: srv.unpaid.length, unclaimedFresh: true, unpaidEntries: srv.unpaid, recentClaimed: srv.recentClaimed },
            recentTransactions: [], freshness }));
    };
    const ctx = {
        console: { log() {}, warn() {}, error() {} }, Promise, Object, JSON, Array, Map, Set, WeakMap, WeakSet, String, Number, Math, Date, Error, BigInt, encodeURIComponent, queueMicrotask,
        window: win, document: doc,
        setTimeout: (f, ms) => { const t = { f, ms, live: true }; timers.push(t); return t; }, clearTimeout: (t) => { if (t) t.live = false; },
        globalApi: api, isSameAddress: (a, b) => String(a) === String(b), getStoredWallet: () => ME, walletFetchGen: 0, routeGeneration: 0, walletAprData: null, stakeCard: null,
        walletSession: { revision: () => 1 }, payoutReview: { look: () => null }, multisigStore: { find: () => null }, getDiscussSession: () => null,
        fetch: async (url) => {
            if (!String(url).startsWith('/api/wallet/')) return { ok: true, status: 200, json: async () => ({}) };
            log.walletReads++;
            const body = await payload();
            if (srv.gate) await srv.gate;
            return { ok: true, status: 200, json: async () => body };
        },
        refreshWalletDashboardFor: (a) => vm.runInContext('walletSections', ctx).refresh(a),
        createKnownResults, createPostAction, effectsFor, caughtUp, pollDeadlineMs, samePayload, ...payoutRefreshModule, ...stakeRefreshModule, ...sectionsModule, ...figuresModule,
        stakingFormatPDEX: f4, stakingFormatNumber: (n) => String(n), stakingShortAddress: (x) => String(x).slice(0, 6), stakingEscapeHtml: escapeHtml,
        renderUsdSubscript: (n) => `$${(Number(n || 0) * 2).toFixed(2)}`, buildWalletActionBarMarkup: (d) => sectionsModule.actionBarHtml(d, { esc: escapeHtml, stakeable: sendableBalance(d), payoutButton: vm.runInContext('payoutRefresh', ctx).buttonHtml(d) }),
        applyWalletActionBlock() {}, clearWalletStaleBanner() {}, clearWalletActionBlock() {}, walletRefreshFailed() {}, readWalletCache: () => null, writeWalletCache() {},
        mountWalletNominations() {}, mountWalletRewardsTable() {}, mountWalletTxTable() {}, renderWalletAprCard() {}, walletTabOpened() {}
    };
    vm.createContext(ctx);
    vm.runInContext(['let currentWalletData = null;', line('const knownResults = createKnownResults('), line('const postAction = createPostAction('), line('const payoutRefresh = createPayoutRefresh('),
        line('const stakeRefresh = createStakeRefresh('), line('const walletSections = createWalletSections('), line('const accountFigures = createAccountFigures('),
        'globalThis.__g = { post: postAction, sections: walletSections, stake: stakeRefresh, payout: payoutRefresh, data: () => currentWalletData, setData: (d) => { currentWalletData = d; } };'].join('\n'), ctx);
    const g = ctx.__g;
    const q = (s) => doc.querySelector(s);
    const t = (s) => { const el = q(s); return el ? el.textContent.replace(/\s+/g, ' ').trim() : null; };
    const fetchJson = async () => { log.locksReads++; const freshness = fresh(), n = srv.head; const m = describeAccountLocks(await readAccountLocks(view(n), ME)); if (srv.gate) await srv.gate; return JSON.parse(JSON.stringify({ address: ME, ...m, freshness })); };
    const w = {
        win, doc, ctx, g, q, t, log, node, srv, vis, timers,
        async render() {
            const data = await payload();
            const shown = g.sections.overlay(g.stake.overlay(data), { frame: true });
            g.setData(shown);
            g.sections.draw(q('#wallet-dashboard'), shown, { prev: null, isOwn: true, usd: ctx.renderUsdSubscript(shown.balance.total), bar: ctx.buildWalletActionBarMarkup(shown) });
            q('#send-available').textContent = f4(sendableBalance(shown));
            await mountBalanceLocks(q('#wallet-locks-slot'), ME, { fetchJson, helpIcon: () => '', post: g.post, page: 'wallet', ...(actions ? { actions } : {}), setTimer: ctx.setTimeout, clearTimer: ctx.clearTimeout, reducedMotion: () => true });
            await flush();
        },
        // Every figure the user can compare, as one line.
        figures: () => ({ unpaid: t('#wallet-unpaid-value'), total: t('#wallet-total-value'), usd: t('#wsec-summary .value-usd'), staked: t('#wallet-staked-value'), claimed: t('#wallet-claimed-value'),
            transferable: t('[data-lock-figure="transferable"]'), locked: t('[data-lock-figure="locked"]'), reserved: t('[data-lock-figure="reserved"]'),
            row: Array.from(doc.querySelectorAll('li.lock-row')).map(li => li.querySelector('.lock-amount').textContent).sort().join(' '), send: t('#send-available') }),
        async submit(action, { events, hash } = {}) {
            const h = harness({ action: { id: 'a' + Math.random(), ...action }, registry: REGISTRY, core: g.post, hash });
            h.run.start(); await h.run.send(h.tx, ME, {}); await h.emit(READY);
            h.land = (status = IN1) => h.emit(status, events);
            return h;
        },
        live: (ms) => timers.filter(x => x.live && (ms == null || x.ms === ms)),
        fire: async (ms) => { const due = timers.filter(x => x.live && x.ms === ms); for (const x of due) { x.live = false; x.f(); } await flush(); return due.length; },
        // the figures after each turn of the event loop, one entry per distinct paint
        async watch(run) { const seen = [JSON.stringify(w.figures())]; const note = () => { const s = JSON.stringify(w.figures()); if (s !== seen.at(-1)) seen.push(s); };
            const p = run(); for (let i = 0; i < 40; i++) { await new Promise(r => setImmediate(r)); note(); } await p; note(); return seen.map(s => JSON.parse(s)); }
    };
    return w;
}
const PAY = (pairs) => ({ key: 'staking.payout', params: { k: pairs.length, remaining: 0, account: ME, pairs: pairs.map(p => ({ ...p })) } });
const paid = (p, planck) => [payoutStarted(p.era, p.validator), rewarded(p.validator, '9'.repeat(14)), rewarded(OTHER, '5000000000000'), rewarded(ME, planck), itemCompleted()];
const ALL = () => forceBatch(paid(PAIRS[0], '1500000000000'), paid(PAIRS[1], '2250000000000'), paid(PAIRS[2], '3000000000000'));   // 6.75 PDEX
const never = () => new Promise(() => {});
// 6.75 of rewards, 0.1 of fee, by reward destination.
const STAKED = { ...START, free: 899.9, reserved: 506.75, staked: 506.75 };
const STASH = { ...START, free: 906.65 };
const ELSEWHERE = { ...START, free: 899.9 };
const BEFORE = { unpaid: '6.7500 PDEX', total: '1400.0000 PDEX', usd: '$2800.00', staked: '500.0000 PDEX', claimed: '10.0000 PDEX', transferable: '899 PDEX', locked: '60 PDEX', reserved: '500 PDEX', row: '500 PDEX 60 PDEX', send: '899.0000' };

beforeEach(() => { mock.timers.enable({ apis: ['setTimeout'] }); });   // the tracker's own caps
afterEach(() => mock.timers.reset());

describe('a payout in a block: every card in one paint, from the node\'s state at that block', () => {
    for (const [name, after, want] of [
        ['staked (compounding)', STAKED, { total: '1406.6500 PDEX', usd: '$2813.30', staked: '506.7500 PDEX', transferable: '898.9 PDEX', reserved: '506.75 PDEX', row: '506.75 PDEX 60 PDEX', send: '898.9000' }],
        ['stash', STASH, { total: '1406.6500 PDEX', usd: '$2813.30', staked: '500.0000 PDEX', transferable: '905.65 PDEX', reserved: '500 PDEX', row: '500 PDEX 60 PDEX', send: '905.6500' }],
        ['another account', ELSEWHERE, { total: '1399.9000 PDEX', usd: '$2799.80', staked: '500.0000 PDEX', transferable: '898.9 PDEX', reserved: '500 PDEX', row: '500 PDEX 60 PDEX', send: '898.9000' }]
    ]) {
        test(`reward destination ${name}: the server says nothing yet, and all of it changes at once`, async () => {
            const w = world({ states: { 42: after } });
            await w.render();
            assert.deepEqual(w.figures(), BEFORE);
            const typing = w.q('#typing'); typing.focus(); typing.value = 'half a word';
            const nodes = ['#wallet-total-value', '#wallet-staked-value', '#wallet-claimed-value', '#wallet-unpaid-tile', '#wallet-act-payout', '[data-lock-figure="transferable"]'].map(w.q);
            w.srv.gate = never();
            const h = await w.submit(PAY(PAIRS), { events: ALL() });
            const paints = await w.watch(() => h.land());
            assert.deepEqual(paints, [BEFORE, { unpaid: '0.0000 PDEX', claimed: '16.7500 PDEX', locked: '60 PDEX', ...want }], 'the cards did not change together, once');
            assert.deepEqual(['#wallet-total-value', '#wallet-staked-value', '#wallet-claimed-value', '#wallet-unpaid-tile', '#wallet-act-payout', '[data-lock-figure="transferable"]'].map(w.q), nodes, 'a card was remounted');
            assert.ok(w.doc.activeElement === typing && typing.value === 'half a word', 'the typed field lost focus or text');
            assert.deepEqual(w.log.at, ['0xb1'], 'one read, at the payout\'s block');
            assert.equal(f4(sendableBalance(w.g.data())), want.send, 'Send Max uses another figure than the one shown');
            assert.equal(w.q('#wallet-claimed-label .ui-chip'), null);
        });
    }

    test('a batch with other validators\' and other accounts\' rewards: only this account\'s events count; a partial batch counts what was paid', async () => {
        const w = world({ states: { 42: STASH } });
        await w.render();
        w.srv.gate = never();
        const h = await w.submit(PAY(PAIRS), { events: forceBatch(paid(PAIRS[0], '1500000000000'), skippedItem(), otherPageItem(PAIRS[2])) });
        await h.land(); await flush();
        assert.equal(w.t('#wallet-claimed-value'), '11.5000 PDEX');
        assert.equal(w.t('#wallet-unpaid-value'), '5.2500 PDEX');
        assert.equal(w.t('[data-lock-figure="transferable"]'), '905.65 PDEX', 'the balance is what the chain holds, not a sum of rewards');
    });

    test('Updating on Claimed Rewards only while the figure is not known', async () => {
        for (const [events, want] of [[ALL(), null], [forceBatch(...PAIRS.map(otherPageItem)), STRINGS.S1]]) {
            const w = world({ states: { 42: STASH } });
            await w.render();
            const h = await w.submit(PAY(PAIRS), { events });
            await h.land(); await flush();
            await w.fire(REFRESH_UI.showDelayMs);
            assert.equal(w.t('#wallet-claimed-label .ui-chip'), want);
        }
    });
});

describe('the server\'s copy takes over without a jump back', () => {
    test('an answer older than the block changes nothing; the answer that has it takes over; the rewards are never counted twice', async () => {
        const w = world({ states: { 42: STAKED } });
        await w.render();
        let open; w.srv.gate = new Promise(r => { open = r; });
        const h = await w.submit(PAY(PAIRS), { events: ALL() });
        await h.land(); await flush();
        const now = w.figures();
        assert.equal(now.total, '1406.6500 PDEX', 'the fresh read was not drawn');
        const paints = await w.watch(async () => { open(); w.srv.gate = null; });   // the copies read at block 41
        assert.deepEqual(paints, [now], 'an older server copy was drawn over the block');
        w.srv.head = 42; w.srv.chain = 42; w.srv.unpaid = [];
        const next = await w.watch(async () => { await w.fire(2000); });
        assert.deepEqual(next, [now], 'the caught-up balance copy changed a figure');
        w.srv.rewards = 42; w.srv.tx = 42; w.srv.claimedTotal = 16.75; w.srv.recentClaimed = [{ era: 501, amount: 6.75, block: 42 }];
        const last = await w.watch(async () => { await w.fire(4000); });
        assert.deepEqual(last, [now], 'Claimed Rewards moved when the index caught up');
        assert.equal(w.g.data().rewards.claimedTotal, 16.75);
        assert.equal(w.live().length, 0, 'a timer was left behind: ' + w.live().map(x => x.ms));
        assert.deepEqual(w.log.at, ['0xb1']);
    });

    test('the index has the rows before its watermark says so: not counted twice', async () => {
        const w = world({ states: { 42: STASH } });
        w.srv.head = 41;
        await w.render();
        w.srv.claimedTotal = 16.75; w.srv.recentClaimed = [{ era: 501, amount: 6.75, block: 42 }];
        const h = await w.submit(PAY(PAIRS), { events: ALL() });
        await h.land(); await flush();
        assert.equal(w.t('#wallet-total-value'), '1406.6500 PDEX');
        assert.equal(w.t('#wallet-claimed-value'), '16.7500 PDEX');
    });

    test('a slow read of an older block never replaces a newer block\'s figures', async () => {
        const w = world({ states: { 42: STASH, 43: { ...STASH, free: 806.65 } } });
        await w.render();
        w.srv.gate = never();
        let open; w.node.gate = new Promise(r => { open = r; });
        const pay = await w.submit(PAY(PAIRS), { events: ALL() });
        await pay.land();
        w.node.gate = null;
        const send = await w.submit({ key: 'balances.transfer', params: { amount: '100', to: OTHER } }, { events: [ev('balances', 'Transfer', [ME, OTHER, '100000000000000']), success()], hash: '0x' + 'cd'.repeat(32) });
        await send.land(IN2); await flush();
        assert.equal(w.t('#wallet-total-value'), '1306.6500 PDEX');
        open(); await flush();
        assert.equal(w.t('#wallet-total-value'), '1306.6500 PDEX');
        assert.equal(w.t('[data-lock-figure="transferable"]'), '805.65 PDEX');
        assert.equal(w.t('#wallet-unpaid-value'), '0.0000 PDEX');
    });
});

describe('a replaced block', () => {
    test('every card goes back with the Unpaid tile, and forward again when the payout is back in a block', async () => {
        const w = world({ states: { 42: STAKED, 43: { ...STAKED, free: 899.8 } } });
        await w.render();
        w.srv.gate = never();
        const h = await w.submit(PAY(PAIRS), { events: ALL() });
        await h.land(); await flush();
        assert.equal(w.t('#wallet-staked-value'), '506.7500 PDEX');
        const paints = await w.watch(() => h.emit({ type: 'Retracted', asRetracted: '0xb1' }));
        assert.deepEqual(paints.at(-1), BEFORE, 'a figure of the replaced block stayed');
        assert.equal(paints.length, 2, 'not one paint');
        const again = await w.watch(() => h.land(IN2));
        assert.equal(again.length, 2);
        assert.equal(again[1].total, '1406.5500 PDEX');
        assert.equal(again[1].claimed, '16.7500 PDEX');
        assert.equal(again[1].transferable, '898.8 PDEX');
    });
    test('replaced while the node is still answering: that answer is not drawn', async () => {
        const w = world({ states: { 42: STAKED } });
        await w.render();
        w.srv.gate = never();
        let open; w.node.gate = new Promise(r => { open = r; });
        const h = await w.submit(PAY(PAIRS), { events: ALL() });
        await h.land();
        await h.emit({ type: 'Retracted', asRetracted: '0xb1' });
        open(); await flush();
        assert.deepEqual(w.log.at.slice(0, 1), ['0xb1'], 'the node was never asked');
        assert.deepEqual(w.figures(), BEFORE);
    });
    test('the server had already taken the replaced block over: the best block is read once and shown', async () => {
        const w = world({ states: { 42: STAKED, 43: { ...START, free: 899.5 } } });
        await w.render();
        w.srv.head = 42;
        const h = await w.submit(PAY(PAIRS), { events: ALL() });
        await h.land(); await flush();
        w.node.head = 43;
        await h.emit({ type: 'Retracted', asRetracted: '0xb1' }); await flush();
        assert.deepEqual(w.log.at, ['0xb1', '0xb2']);
        assert.equal(w.t('#wallet-staked-value'), '500.0000 PDEX');
        assert.equal(w.t('#wallet-total-value'), '1399.5000 PDEX');
        assert.equal(w.t('#wallet-claimed-value'), '10.0000 PDEX');
    });
});

describe('when the read does not answer, or is no longer wanted', () => {
    test('the read fails: the Unpaid tile and the events\' own figure at once, the rest with the server\'s copy', async () => {
        const w = world({ states: { 42: STASH } });
        await w.render();
        w.node.fail = new Error('node says no');
        const h = await w.submit(PAY(PAIRS), { events: ALL() });
        await h.land(); await flush();
        assert.equal(w.t('#wallet-unpaid-value'), '0.0000 PDEX');
        assert.equal(w.t('#wallet-claimed-value'), '16.7500 PDEX');
        assert.equal(w.t('#wallet-total-value'), '1400.0000 PDEX', 'a figure was guessed');
        w.srv.head = 42;
        await w.fire(2000);
        assert.equal(w.t('#wallet-total-value'), '1406.6500 PDEX');
        assert.equal(w.t('[data-lock-figure="transferable"]'), '905.65 PDEX', 'the breakdown never follows a payout');
    });
    test('the read is slow: the Unpaid tile waits a moment at most, a late answer is still drawn, a dead one ends', async () => {
        const w = world({ states: { 42: STASH } });
        await w.render();
        w.srv.gate = never();
        let open; w.node.gate = new Promise(r => { open = r; });
        const h = await w.submit(PAY(PAIRS), { events: ALL() });
        await h.land(); await flush();
        assert.equal(w.t('#wallet-unpaid-value'), '6.7500 PDEX', 'the tile did not wait for the other cards');
        const bound = Math.min(...w.live().map(x => x.ms));
        assert.ok(bound <= REFRESH_UI.showDelayMs, 'the tile waits too long: ' + bound);
        await w.fire(bound);
        assert.equal(w.t('#wallet-unpaid-value'), '0.0000 PDEX');
        assert.equal(w.t('#wallet-total-value'), '1400.0000 PDEX');
        open(); await flush();
        assert.equal(w.t('#wallet-total-value'), '1406.6500 PDEX');
        // a node that never answers
        const d = world({ states: { 42: STASH } });
        await d.render();
        d.srv.gate = never(); d.node.gate = never();
        const h2 = await d.submit(PAY(PAIRS), { events: ALL() });
        await h2.land(); await flush();
        for (let i = 0; i < 6 && d.live().length; i++) await d.fire(Math.min(...d.live().map(x => x.ms)));
        assert.equal(d.live().length, 0, 'a timer was left behind');
        assert.equal(d.t('#wallet-unpaid-value'), '0.0000 PDEX');
    });
    test('the wallet is switched mid-way: nothing of the old account is drawn', async () => {
        const w = world({ states: { 42: STASH } });
        await w.render();
        w.srv.gate = never();
        let open; w.node.gate = new Promise(r => { open = r; });
        const h = await w.submit(PAY(PAIRS), { events: ALL() });
        await h.land();
        assert.deepEqual(w.log.at, ['0xb1']);
        w.g.setData({ ...w.g.data(), address: OTHER });
        w.q('#wallet-locks-slot').remove();
        open(); await flush();
        assert.equal(w.t('#wallet-total-value'), '1400.0000 PDEX');
        assert.equal(w.t('#wallet-claimed-value'), '10.0000 PDEX');
        assert.equal(w.g.data().balance.total, 1400);
    });
    test('the tab is hidden: nothing is asked and no clock is set; back on screen, one read', async () => {
        const w = world({ states: { 42: STASH } });
        await w.render();
        const h = await w.submit(PAY(PAIRS), { events: ALL() });
        w.vis.on = false;
        await h.land(); await flush();
        w.srv.gate = never();
        assert.deepEqual(w.log.at, []);
        assert.equal(w.live().length, 0);
        assert.equal(w.t('#wallet-unpaid-value'), '0.0000 PDEX');
        w.vis.on = true;
        w.g.post.resume(); await flush();
        assert.deepEqual(w.log.at, ['0xb1']);
        assert.equal(w.t('#wallet-total-value'), '1406.6500 PDEX');
        w.g.post.resume(); await flush();
        assert.deepEqual(w.log.at, ['0xb1'], 'read again on the next return');
    });
    test('finalized after in block: no second read', async () => {
        const w = world({ states: { 42: STASH } });
        await w.render();
        const h = await w.submit(PAY(PAIRS), { events: ALL() });
        await h.land(); await flush();
        await h.land(FIN1); await flush();
        assert.deepEqual(w.log.at, ['0xb1']);
    });
});

describe('the same path for the account\'s other actions', () => {
    const cases = {
        send: [{ key: 'balances.transfer', params: { amount: '100', to: OTHER } }, [ev('balances', 'Transfer', [ME, OTHER, '100000000000000']), success()], { ...START, free: 799.9 }, { total: '1299.9000 PDEX', transferable: '798.9 PDEX', send: '798.9000' }],
        stake: [{ key: 'staking.bondNominate', params: {} }, [ev('staking', 'Bonded', [ME, '100000000000000']), success()], { ...START, free: 799.9, reserved: 600, staked: 600 }, { staked: '600.0000 PDEX', transferable: '798.9 PDEX', reserved: '600 PDEX', send: '798.9000' }],
        unstake: [{ key: 'staking.unbond', params: { amount: '50' } }, [ev('staking', 'Unbonded', [ME, '50000000000000']), success()], { ...START, free: 899.9, unlocking: [50] }, { staked: '500.0000 PDEX', transferable: '898.9 PDEX' }],
        withdraw: [{ key: 'staking.withdraw', params: {} }, [ev('staking', 'Withdrawn', [ME, '50000000000000']), success()], { ...START, free: 949.9, reserved: 450, staked: 450 }, { staked: '450.0000 PDEX', reserved: '450 PDEX', transferable: '948.9 PDEX' }],
        'a payout executed by a multisig': [{ key: 'multisig.transaction', params: { multisig: ME, kind: 'execute', threshold: 1, inner: PAY(PAIRS) } }, ALL(), STAKED, { staked: '506.7500 PDEX', claimed: '16.7500 PDEX', unpaid: '0.0000 PDEX', transferable: '898.9 PDEX' }]
    };
    for (const [name, [action, events, after, want]] of Object.entries(cases)) {
        test(`${name}: the cards change together from one read at the block`, async () => {
            const w = world({ states: { 42: after } });
            await w.render();
            w.srv.gate = never();
            const h = await w.submit(action, { events });
            const paints = await w.watch(() => h.land());
            const last = paints.at(-1);
            assert.deepEqual(Object.fromEntries(Object.keys(want).map(k => [k, last[k]])), want);
            assert.ok(paints.length <= 2, 'more than one paint');
            assert.deepEqual(w.log.at, ['0xb1']);
        });
    }
});

test('an unlock still waiting for its signature in the breakdown is not called done by a payout\'s block', async () => {
    const vote = { vote: 60 };
    const same = (a, b) => String(a) === String(b);
    const asked = [];
    const w = world({ states: { 41: { ...START, ...vote }, 42: { ...STASH, ...vote } }, actions: { connected: () => ME, isSame: same, api: () => ({}), submit: (o) => { asked.push(o.action.key); return never(); } } });
    await w.render();
    const h = await w.submit(PAY(PAIRS), { events: ALL() });
    const btn = w.q('[data-lock-action="democracy-unlock"]');
    assert.ok(btn, 'no Unlock button in the fixture');
    btn.click(); await flush();
    assert.deepEqual(asked, ['democracy.unlock']);
    await h.land(); await flush();
    assert.equal(w.t('[data-lock-figure="transferable"]'), '905.65 PDEX', 'the breakdown did not follow the payout');
    assert.equal(w.q('.lock-row-msg'), null, 'a message about an unlock nobody signed');
    assert.equal(w.q('[data-lock-action="democracy-unlock"]').getAttribute('aria-busy'), 'true', 'the pressed button was let go');
});
