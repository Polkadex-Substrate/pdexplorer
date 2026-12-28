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
import * as stakePlan from '../lib/stake-plan.js';
import { STRINGS, REFRESH_UI } from '../lib/refresh-ui.js';
import { linked, drawnOver, KEEP } from '../lib/drawn-log.js';
import { ME, OTHER, V1, V2, V3, PAIRS, REGISTRY, rewarded, payoutStarted, itemCompleted, paidItem, otherPageItem, skippedItem, forceBatch, success } from './helpers/payout-events.js';

const figuresModule = await import('../lib/account-figures.js').then((m) => m, () => ({}));   // new here
const SCRIPT = readRepo('script.js', import.meta.url);
const line = (start) => { const i = SCRIPT.indexOf(start); return i < 0 ? '' : SCRIPT.slice(i, SCRIPT.indexOf('\n', i)); };
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const PDEX = 10n ** 12n;
const P = (x) => BigInt(Math.round(x * 1e4)) * 10n ** 8n;
const BLOCK_OF = { '0xb1': 42, '0xb2': 43, '0xb3': 44, '0xb4': 45 };
const headerOf = async (h) => ({ number: num(h === undefined ? 99 : BLOCK_OF[h]) });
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
            rewards: { claimedTotal: srv.claimedTotal, unpaidTotal: srv.unpaid.reduce((t, e) => t + e.amount, 0), unpaidCount: srv.unpaid.length, unclaimedFresh: true, unpaidEntries: srv.unpaid, recentClaimed: srv.recentClaimed, claimedBlocks: srv.claimedBlocks },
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
        async submit(action, { events, hash, from = ME } = {}) {
            const h = harness({ action: { id: 'a' + Math.random(), ...action }, registry: REGISTRY, core: g.post, hash, getHeader: headerOf });
            h.run.start(); await h.run.send(h.tx, from, {}); await h.emit(READY);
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

// #280. The rewards index can hold a payout's block while its watermark stays below an older height it has to retry
// (srv.rewards), and a newer payout with 10 rewards pushes the first one's rows out of recentClaimed. claimedBlocks
// says which blocks are in the served total.
describe('two payouts while the rewards index has an older height to retry (#280)', () => {
    const TEN = Array.from({ length: 10 }, (_, i) => ({ era: 700 + i, validator: V1 }));
    const FIRST = { block: 42, rows: [{ era: 501, amount: 1.5 }] }, SECOND = { block: 43, rows: TEN.map(p => ({ era: p.era, amount: 0.5 })) };
    const AT_44 = { type: 'InBlock', asInBlock: '0xb3' };
    const claimed = (w) => w.t('#wallet-claimed-value');
    // What the server holds, built from one set of rows as server.js builds it. The hole at 41 pins the watermark at 40.
    const holds = (w, ...payouts) => {
        const rows = payouts.flatMap(p => p.rows.map(r => ({ ...r, block: p.block }))).sort((a, b) => b.block - a.block);
        w.srv.rewards = 40;
        w.srv.claimedTotal = 10 + rows.reduce((t, r) => t + r.amount, 0);
        w.srv.recentClaimed = rows.slice(0, 10);
        w.srv.claimedBlocks = [...new Set(rows.map(r => r.block))];
    };
    const reread = async (w, head) => { w.srv.head = head; w.srv.chain = head; w.srv.tx = head; await w.ctx.refreshWalletDashboardFor(ME); await flush(); };
    async function paidTwice() {
        const w = world({ states: { 42: { ...START, free: 901.4 }, 43: { ...START, free: 906.3 }, 44: { ...START, free: 906.3 } } });
        w.srv.unpaid = [{ ...PAIRS[0], amount: 1.5 }, ...TEN.map(p => ({ ...p, amount: 0.5 }))];
        holds(w);
        await w.render();
        const first = await w.submit(PAY([PAIRS[0]]), { events: forceBatch(paid(PAIRS[0], '1500000000000')), hash: '0x' + 'a1'.repeat(32) });
        await first.land(IN1); await flush();
        const second = await w.submit(PAY(TEN), { events: forceBatch(...TEN.map(p => paid(p, '500000000000'))), hash: '0x' + 'a2'.repeat(32) });
        await second.land(IN2); await flush();
        assert.equal(claimed(w), '16.5000 PDEX', 'the two payouts are not on the page');
        w.srv.unpaid = [];
        return { w, first, second };
    }

    test('the server has both blocks, the first one\'s row no longer in the newest 10: each is counted once', async () => {
        const { w } = await paidTwice();
        holds(w, FIRST, SECOND);
        const paints = await w.watch(() => reread(w, 43));
        assert.deepEqual([...new Set(paints.map(p => p.claimed))], ['16.5000 PDEX'], 'the first payout was added to a total that has it');
        assert.equal(w.g.data().rewards.claimedTotal, 16.5);
        assert.equal(w.g.data().rewards.claimedServed, undefined, 'something is still added to the server\'s total');
    });
    test('the server has the newer block and not the older one: that one is added once, and no more when it arrives', async () => {
        const { w } = await paidTwice();
        holds(w, SECOND);
        await reread(w, 43); await reread(w, 43);
        assert.equal(claimed(w), '16.5000 PDEX', 'the payout in the missing block is hidden or doubled');
        assert.equal(w.g.data().rewards.claimedServed, 15);
        holds(w, FIRST, SECOND);
        await reread(w, 44);
        assert.equal(claimed(w), '16.5000 PDEX', 'the older block arrived and its payout is counted twice');
        assert.equal(w.g.data().rewards.claimedServed, undefined);
    });
    for (const blockHash of [undefined, '0xff']) {
        test('an unrelated reward at the old height does not hide the new payout, hash ' + blockHash, async () => {
            const { w, second } = await paidTwice();
            holds(w, FIRST, SECOND); await reread(w, 43);
            await second.emit({ type: 'Retracted', asRetracted: '0xb2' }); await flush();
            await second.land(AT_44); await flush();
            holds(w, FIRST, { block: 43, rows: [{ era: 123, amount: 1, blockHash }] });
            await reread(w, 44);
            assert.equal(claimed(w), '17.5000 PDEX');
        });
    }
    test('a payout that lands again while the index still lists the replaced block counts once', async () => {
        const { w, second } = await paidTwice();
        holds(w, FIRST, SECOND);
        await reread(w, 43);
        await second.emit({ type: 'Retracted', asRetracted: '0xb2' }); await flush();
        await second.land(AT_44); await flush();
        assert.equal(claimed(w), '16.5000 PDEX', 'added the payout to its old listing');
        await reread(w, 44);
        assert.equal(claimed(w), '16.5000 PDEX', 'added again on refresh');
        holds(w, FIRST);
        await reread(w, 44);
        assert.equal(claimed(w), '16.5000 PDEX', 'temporarily missing from the index');
        holds(w, FIRST, { ...SECOND, block: 44 });
        await reread(w, 44);
        assert.equal(claimed(w), '16.5000 PDEX');
        assert.equal(w.g.data().rewards.claimedServed, undefined);
    });

    test('the newer block is replaced after the server listed it, repaired there, and the payout is back in a later one', async () => {
        const { w, second } = await paidTwice();
        holds(w, FIRST, SECOND);
        await reread(w, 43);
        assert.equal(claimed(w), '16.5000 PDEX');
        await second.emit({ type: 'Retracted', asRetracted: '0xb2' }); await flush();
        holds(w, FIRST);
        await reread(w, 43);
        assert.equal(claimed(w), '11.5000 PDEX', 'the rewards of the replaced block stayed');
        await second.land(AT_44); await flush();
        assert.equal(claimed(w), '16.5000 PDEX', 'the payout in its new block is not counted once');
        holds(w, FIRST, { ...SECOND, block: 44 });
        await reread(w, 44);
        assert.equal(claimed(w), '16.5000 PDEX', 'counted twice when the server has the new block');
    });
    test('a listed block the server takes out again (its rows are scanned anew): the payout is added again, once', async () => {
        const { w } = await paidTwice();
        holds(w, FIRST, SECOND);
        await reread(w, 43);
        holds(w, SECOND);
        await reread(w, 44);
        assert.equal(claimed(w), '16.5000 PDEX', 'the payout went missing with the server\'s row');
        assert.equal(w.g.data().rewards.claimedServed, 15);
    });

    // One server copy laid under the page's own figures: what the page would show for it.
    const copy = (w, address, rewards) => w.g.sections.overlay({ address, identity: 'Unknown', rewards, freshness: { v: 1, chainHead: 43, indexed: { chain: 43, rewards: 40, tx: 43 } } }, { frame: true }).rewards.claimedTotal;
    test('an account switch: the blocks listed for one account say nothing about another', async () => {
        const { w } = await paidTwice();
        assert.equal(copy(w, OTHER, { claimedTotal: 5, recentClaimed: [], claimedBlocks: [] }), 5, 'a payout went to another account\'s total');
        assert.equal(copy(w, OTHER, { claimedTotal: 5, recentClaimed: [], claimedBlocks: [43, 42] }), 5);
        assert.equal(copy(w, ME, { claimedTotal: 10, recentClaimed: [], claimedBlocks: [] }), 16.5, 'back on the first account, its payouts are gone');
        assert.equal(copy(w, ME, { claimedTotal: 16.5, recentClaimed: [], claimedBlocks: [43, 42] }), 16.5, 'back on the first account, its payouts are counted twice');
    });
    test('a copy without the list (kept, or an older server) goes by the newest rows, as before', async () => {
        const { w } = await paidTwice();
        assert.equal(copy(w, ME, { claimedTotal: 10, recentClaimed: [] }), 16.5);
        assert.equal(copy(w, ME, { claimedTotal: 11.5, recentClaimed: [{ era: 501, amount: 1.5, block: 42 }] }), 16.5);
        assert.equal(copy(w, ME, { claimedTotal: 16.5, recentClaimed: [{ era: 700, amount: 5, block: 43 }, { era: 501, amount: 1.5, block: 42 }] }), 16.5);
    });
    test('a list that is not one, or holds no block numbers, is no evidence: nothing throws and no payout is hidden', async () => {
        const { w } = await paidTwice();
        for (const bad of [null, '', '42,43', 42, true, {}, { 0: 42, 1: 43, length: 2 }, [], [null, undefined], ['', 'x'], [NaN, Infinity], [[42], { block: 43 }], [41, 44, 420]])
            assert.equal(copy(w, ME, { claimedTotal: 10, recentClaimed: [], claimedBlocks: bad }), 16.5, `claimedBlocks: ${JSON.stringify(bad)}`);
        assert.equal(copy(w, ME, { claimedTotal: 15, recentClaimed: [], claimedBlocks: [null, 'x', 43] }), 16.5, 'a good entry beside bad ones is not read');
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

// Several own actions in blocks at once: each block drew the cards over the one before it, and any of them can be
// replaced, in any order. The page then shows the newest action still in its block, or what it showed before the first
// of them, and holds no figure of a replaced block over the server's older copy. No read of the best block answers in
// these tests unless one says so.
describe('several actions in blocks, some of them replaced', () => {
    const at = (free, more = {}) => ({ ...START, free, ...more });
    const cards = (w) => { const f = w.figures(); return { total: f.total, staked: f.staked, send: f.send, transferable: f.transferable, reserved: f.reserved }; };
    const want = (s) => ({ total: `${f4(s.free + s.reserved)} PDEX`, staked: `${f4(s.staked)} PDEX`, send: f4(s.free - 1), transferable: `${s.free - 1} PDEX`, reserved: `${s.reserved} PDEX` });
    let made = 0;
    const submitted = async (w, action, events, from = ME) => {
        const h = await w.submit(action, { events, from, hash: '0x' + String(++made).padStart(64, '0') });
        let at = null;
        return { in: async (hash) => { at = hash; await h.land({ type: 'InBlock', asInBlock: hash }); await flush(); }, replaced: async () => { await h.emit({ type: 'Retracted', asRetracted: at }); await flush(); } };
    };
    const send = (w) => submitted(w, { key: 'balances.transfer', params: { amount: '1', to: OTHER } }, [ev('balances', 'Transfer', [ME, OTHER, '1000000000000']), success()]);
    const stake = (w, who = ME) => submitted(w, { key: 'staking.bondNominate', params: {} }, [ev('staking', 'Bonded', [who, '100000000000000']), success()], who);
    const open = async (states) => { const w = world({ states }); await w.render(); w.srv.gate = never(); return w; };
    // The server answers again, with its copy from before the actions.
    const olderCopy = async (w) => { w.srv.gate = null; await w.render(); };
    const S42 = at(800), S43 = at(700), S44 = at(600), S45 = at(550);
    const shows = (w, s, why) => assert.deepEqual(cards(w), want(s), why);

    test('a best read after the only action is replaced survives a lagging server', async () => {
        const w = await open({ 42: S42, 45: S45 });
        const a = await send(w);
        await a.in('0xb1');
        w.node.head = 45;
        await a.replaced();
        shows(w, S45);
        w.srv.head = 42; await olderCopy(w);
        shows(w, S45);
    });

    test('a replacement discards older actions covered by the server but leaves its newer copy', async () => {
        const w = await open({ 42: S42, 43: S43, 44: S44 });
        const a = await send(w), b = await send(w);
        await a.in('0xb1'); await b.in('0xb3');
        w.srv.head = 43; w.srv.gate = null; await w.render(); w.srv.gate = never();
        shows(w, S44);
        await b.replaced();
        shows(w, S43);
        await a.replaced();
        shows(w, S43);
    });

    test('out of order server copies never lower the rollback height under a transfer', async () => {
        const w = await open({ 42: S42, 43: S43, 44: S44, 45: S45 });
        const a = await send(w);
        await a.in('0xb4');
        w.srv.gate = null;
        for (const head of [44, 42, 43]) { w.srv.head = head; await w.render(); }
        w.srv.gate = never(); await a.replaced();
        shows(w, S44);
    });

    test('the best block remains above older server copies while the first transfer is still held', async () => {
        const w = await open({ 42: S42, 43: S43, 44: S44, 45: S45 });
        const a = await send(w), b = await send(w);
        await a.in('0xb1'); await b.in('0xb2');
        w.node.head = 45;
        await b.replaced();
        w.srv.gate = null;
        for (const head of [41, 44]) { w.srv.head = head; await w.render(); shows(w, S45); }
    });

    test('a late transfer read cannot cover the new best block after a replacement', async () => {
        const w = await open({ 42: S42, 43: S43, 45: S45 });
        const a = await send(w), b = await send(w);
        let answer;
        w.node.gate = new Promise(resolve => { answer = resolve; });
        await a.in('0xb1');
        w.node.gate = null;
        await b.in('0xb2');
        w.node.head = 45;
        await b.replaced();
        shows(w, S45, 'the best block was not read');
        answer(); await flush();
        shows(w, S45, 'the earlier transfer replaced fresher balances');
    });

    test('a replacement reveals the latest server copy underneath the transfer', async () => {
        const w = await open({ 42: S42, 44: S44 });
        const a = await send(w);
        await a.in('0xb3');
        shows(w, S44);
        w.srv.head = 42; w.srv.gate = null; await w.render(); w.srv.gate = never();
        shows(w, S44, 'the server copy covered a newer transfer');
        await a.replaced();
        shows(w, S42, 'rolled back past the latest copy');
    });

    test('two actions, both replaced, the newest first', async () => {
        const w = await open({ 42: S42, 43: S43 });
        const a = await send(w), b = await send(w);
        await a.in('0xb1'); await b.in('0xb2');
        shows(w, S43, 'the newest block is not on the page');
        await b.replaced();
        shows(w, S42, 'the older action is still in its block');
        await a.replaced();
        shows(w, START, 'the figures of a replaced block stayed');
        await olderCopy(w);
        shows(w, START, 'the figures of a replaced block were held over the server\'s copy');
    });
    test('two actions, both replaced, the oldest first', async () => {
        const w = await open({ 42: S42, 43: S43 });
        const a = await send(w), b = await send(w);
        await a.in('0xb1'); await b.in('0xb2');
        await a.replaced();
        shows(w, S43, 'the newer block\'s figures did not stay');
        await b.replaced();
        shows(w, START, 'the figures of a replaced block came back');
        await olderCopy(w);
        shows(w, START, 'the figures of a replaced block were held over the server\'s copy');
    });
    test('three actions, the middle one replaced: the newest stays, and what comes back after it is the first one\'s', async () => {
        const w = await open({ 42: S42, 43: S43, 44: S44 });
        const a = await send(w), b = await send(w), c = await send(w);
        await a.in('0xb1'); await b.in('0xb2'); await c.in('0xb3');
        await b.replaced();
        shows(w, S44, 'the newest block\'s figures did not stay');
        await c.replaced();
        shows(w, S42, 'the middle action\'s replaced figures came back');
        await olderCopy(w);
        shows(w, S42, 'the first action is still in its block');
        await a.replaced();
        shows(w, START, 'the figures of a replaced block stayed');
    });
    test('an action back in a later block, over another one: both replaced again', async () => {
        const w = await open({ 42: S42, 43: S43, 44: S44 });
        const a = await send(w), b = await send(w);
        await a.in('0xb1'); await b.in('0xb2');
        await a.replaced(); await a.in('0xb3');
        shows(w, S44, 'the action is back in a block');
        await a.replaced();
        shows(w, S43, 'the other action is still in its block');
        await b.replaced();
        shows(w, START, 'the figures of the first, replaced block came back');
        await olderCopy(w);
        shows(w, START, 'the figures of a replaced block were held');
    });
    test('the older block\'s read answers last: it is not drawn, and it is what the page goes back to', async () => {
        const w = await open({ 42: S42, 43: S43 });
        let answer; w.node.gate = new Promise(r => { answer = r; });
        const a = await send(w), b = await send(w);
        await a.in('0xb1');
        w.node.gate = null;
        await b.in('0xb2');
        answer(); await flush();
        shows(w, S43, 'an older block was drawn over a newer one');
        await b.replaced();
        shows(w, S42, 'the action still in its block is not on the page');
        await a.replaced();
        shows(w, START, 'the figures of a replaced block stayed');
    });
    test('the server\'s copy took over the first action: it is what two later, replaced actions go back to', async () => {
        const w = await open({ 42: S42, 43: S43, 44: S44 });
        const a = await send(w), b = await send(w), c = await send(w);
        await a.in('0xb1');
        w.srv.head = 42; w.srv.gate = null;
        await w.render();
        w.srv.gate = never();
        await b.in('0xb2'); await c.in('0xb3');
        await a.replaced();
        shows(w, S44, 'an older action took the newest figures off the page');
        await b.replaced(); await c.replaced();
        shows(w, S42, 'not the server\'s own copy');
        await a.replaced();
        shows(w, S42, 'an entry from before the server\'s copy came back');
    });
    test('a read of the best block took over: no older figures go over it, and none are held under it', async () => {
        const w = await open({ 42: S42, 43: S43, 44: S44, 45: S45 });
        const a = await send(w), b = await send(w), c = await send(w);
        await a.in('0xb1'); await b.in('0xb2');
        w.node.head = 44;
        await b.replaced();
        shows(w, S44, 'the best block was not read');
        w.node.head = null;
        await c.in('0xb4');
        await a.replaced();
        shows(w, S45, 'the newest block\'s figures did not stay');
        await c.replaced();
        shows(w, S44, 'older figures went over the read of the best block');
        w.srv.gate = null; await w.render();
        assert.equal(w.t('#wallet-total-value'), want(START).total, 'the first action\'s replaced figures were held over the server\'s copy');
    });
    test('replaced while the page shows another account: nothing of it is held when the page comes back', async () => {
        const w = await open({ 42: S42 });
        const a = await send(w);
        await a.in('0xb1');
        const mine = w.g.data();
        w.g.setData({ ...mine, address: OTHER });
        await a.replaced();
        assert.equal(w.g.data().balance.free, 800, 'the other account\'s figures were changed');
        w.g.setData(mine);
        w.srv.gate = null; await w.render();
        assert.equal(w.t('#wallet-total-value'), want(START).total, 'the replaced figures were held over the server\'s copy');
    });

    // A stake takes its own figures back, after a read of the chain (which fails here).
    const T42 = at(799, { reserved: 600, staked: 600 }), T43 = at(699, { reserved: 600, staked: 600 });
    const chip = (w) => w.t('#wallet-staked-label .ui-chip');
    const settled = (w) => { assert.equal(w.g.data().staking.ledgerRead, 'ok', 'a stake the chain has is called unsettled'); assert.equal(chip(w), null, 'a settled stake is marked'); };
    const unsettled = (w) => assert.equal(w.g.data().staking.ledgerRead, stakePlan.LEDGER_UNSETTLED, 'a stake no read has settled is called settled');
    test('a stake, then a transfer: the stake replaced first leaves the transfer\'s figures, both replaced leave neither', async () => {
        const w = await open({ 42: T42, 43: T43 });
        const s = await stake(w), b = await send(w);
        await s.in('0xb1'); await b.in('0xb2');
        shows(w, T43, 'the newest block is not on the page');
        await s.replaced();
        shows(w, T43, 'the transfer is still in its block');
        unsettled(w);
        await b.replaced();
        shows(w, START, 'the figures of a replaced block came back');
        unsettled(w);
        assert.equal(chip(w), 'May be behind');
        await olderCopy(w);
        shows(w, START, 'the figures of a replaced block were held');
    });
    test('a stake, then a transfer: both replaced, the transfer first', async () => {
        const w = await open({ 42: T42, 43: T43 });
        const s = await stake(w), b = await send(w);
        await s.in('0xb1'); await b.in('0xb2');
        await b.replaced();
        shows(w, T42, 'the stake is still in its block');
        await s.replaced();
        shows(w, START, 'the figures of a replaced block stayed');
        unsettled(w);
    });
    test('a transfer, then a stake: both replaced, the transfer first', async () => {
        const w = await open({ 42: S42, 43: T43 });
        const a = await send(w), s = await stake(w);
        await a.in('0xb1'); await s.in('0xb2');
        await a.replaced();
        shows(w, T43, 'the stake is still in its block');
        await s.replaced();
        shows(w, START, 'the withdrawn stake brought a replaced transfer back');
        await olderCopy(w);
        shows(w, START, 'the withdrawn stake held a replaced transfer');
    });
    test('a transfer, then a stake: both replaced, the stake first', async () => {
        const w = await open({ 42: S42, 43: T43 });
        const a = await send(w), s = await stake(w);
        await a.in('0xb1'); await s.in('0xb2');
        await s.replaced();
        shows(w, S42, 'the transfer is still in its block');
        await a.replaced();
        shows(w, START, 'the figures of a replaced block stayed');
        unsettled(w);
    });
    test('a transfer replaced while a withdrawn stake is read again: a failed read does not bring it back', async () => {
        const w = await open({ 42: S42, 43: T43 });
        const a = await send(w), s = await stake(w);
        await a.in('0xb1'); await s.in('0xb2');
        let fail; w.ctx.globalApi.query = { system: { account: () => new Promise((_, no) => { fail = () => no(new Error('gone')); }) }, staking: { bonded: async () => null, nominators: async () => null } };
        await s.replaced();
        await a.replaced();
        fail(); await flush();
        shows(w, START, 'the failed read brought a replaced transfer back');
        unsettled(w);
    });
    test('the server\'s copy arrives while a withdrawn stake is read again: a failed read leaves it on the page', async () => {
        const w = await open({ 42: T42, 43: S43 });
        const s = await stake(w);
        await s.in('0xb1');
        let fail; w.ctx.globalApi.query = { system: { account: () => new Promise((_, no) => { fail = () => no(new Error('gone')); }) }, staking: { bonded: async () => null, nominators: async () => null } };
        await s.replaced();
        w.srv.head = 43; w.srv.gate = null;
        await w.render();
        shows(w, S43, 'the server\'s copy is not on the page');
        fail(); await flush();
        shows(w, S43, 'older figures went over the server\'s copy');
        settled(w);   // the server's copy has the block
    });
    test('a stake no read has reached, between two transfers that are replaced: the page is back at the start and still unsettled', async () => {
        const w = await open({ 42: S42, 43: T43, 44: at(599, { reserved: 600, staked: 600 }) });
        const a = await send(w), s = await stake(w), b = await send(w);
        await a.in('0xb1');
        w.node.fail = new Error('no state');
        await s.in('0xb2');
        w.node.fail = null;
        await b.in('0xb3');
        await a.replaced(); await b.replaced();
        shows(w, START, 'a replaced transfer came back');
        unsettled(w);
    });
    test('a stake read after a newer action was drawn: it is not drawn over it, and it is what the page goes back to', async () => {
        const w = await open({ 42: T42, 43: T43 });
        let answer; w.node.gate = new Promise(r => { answer = r; });
        const s = await stake(w), b = await send(w);
        await s.in('0xb1');
        w.node.gate = null;
        await b.in('0xb2');
        await w.fire(REFRESH_UI.showDelayMs);
        answer(); await flush();
        shows(w, T43, 'an older block was drawn over a newer one');
        settled(w);
        await b.replaced();
        shows(w, T42, 'the stake is still in its block');
        settled(w);
    });
    test('two breakdown panels on the page, an older block read last: both blocks replaced, neither stays', async () => {
        const w = await open({ 42: S42, 43: S43 });
        w.srv.gate = null;
        const slot = w.doc.createElement('div'); w.doc.body.appendChild(slot);
        await mountBalanceLocks(slot, ME, { fetchJson: async () => JSON.parse(JSON.stringify({ address: ME, ...describeAccountLocks(await readAccountLocks({ query: queryAt({ 41: START }, 41), consts: CONSTS, tx: {} }, ME)), freshness: { v: 1, chainHead: 41, pending: [] } })), helpIcon: () => '', post: w.g.post, page: 'wallet', setTimer: w.ctx.setTimeout, clearTimer: w.ctx.clearTimeout, reducedMotion: () => true });
        await flush();
        w.srv.gate = never();
        assert.equal(w.doc.querySelectorAll('section.balance-locks').length, 2);
        let answer; w.node.gate = new Promise(r => { answer = r; });
        const a = await send(w), b = await send(w);
        await a.in('0xb1');
        w.node.gate = null;
        await b.in('0xb2');
        answer(); await flush();
        await b.replaced();
        shows(w, S42, 'the action still in its block is not on the page');
        await a.replaced();
        shows(w, START, 'the figures of a replaced block stayed');
    });

    // The node's best block, for a stake's own read; without one that read fails.
    const best = (w, n, s) => { w.ctx.globalApi.query = s ? queryAt({ [n]: s }, n) : {}; };
    test('a stake whose read answers after the hold, then replaced: the page is back at the start', async () => {
        const w = await open({ 42: T42 });
        let answer; w.node.gate = new Promise(r => { answer = r; });
        const s = await stake(w);
        await s.in('0xb1');
        await w.fire(REFRESH_UI.showDelayMs);
        shows(w, START, 'something was drawn before the read answered');
        answer(); await flush();
        shows(w, T42, 'the late answer is not on the page');
        settled(w);
        await s.replaced();
        shows(w, START, 'the figures of a replaced block stayed');
        unsettled(w);
        await olderCopy(w);
        shows(w, START, 'the figures of a replaced block were held over the server\'s copy');
    });
    test('a stake whose read answers after the hold, then a transfer: both replaced, the transfer first', async () => {
        const w = await open({ 42: T42, 43: T43 });
        let answer; w.node.gate = new Promise(r => { answer = r; });
        const s = await stake(w), b = await send(w);
        await s.in('0xb1');
        await w.fire(REFRESH_UI.showDelayMs);
        w.node.gate = null; answer(); await flush();
        await b.in('0xb2');
        await b.replaced();
        shows(w, T42, 'the stake is still in its block');
        await s.replaced();
        shows(w, START, 'the figures of a replaced block stayed');
    });
    test('a stake read at its block and again at a later one: replaced, neither read stays', async () => {
        const w = await open({ 42: T42, 43: T43, 44: at(599, { reserved: 700, staked: 700 }) });
        const gate = () => { let go; w.node.gate = new Promise(r => { go = r; }); return go; };
        const s = await stake(w), later = await stake(w);
        const first = gate(); await s.in('0xb1');
        const hold = w.live(REFRESH_UI.showDelayMs)[0];
        gate(); await later.in('0xb2');   // the read on its way is now this one's: the first stake reads the best block
        let head; const q = queryAt({ 44: at(599, { reserved: 700, staked: 700 }) }, 44), account = q.system.account;
        q.system.account = async (a) => { await new Promise(r => { head = r; }); return account(a); };
        w.ctx.globalApi.query = q;
        hold.live = false; hold.f(); await flush();
        first(); await flush();
        shows(w, T42, 'the read at the stake\'s block is not on the page');
        head(); await flush();
        shows(w, T42, 'a read that may hold newer blocks took the place of the one at the stake\'s block');
        best(w);
        await s.replaced();
        shows(w, START, 'the figures of a replaced block stayed');
    });
    // The page shows another account while the stake's block is replaced, so the stake is not told and nothing is taken out.
    const replacedElsewhere = async (w, s) => { const mine = w.g.data(); w.g.setData({ ...mine, address: OTHER }); await s.replaced(); w.g.setData(mine); };
    const cardsAre = (w, s, why) => { assert.equal(w.t('#wallet-total-value'), want(s).total, why); assert.equal(w.t('#wallet-staked-value'), want(s).staked, why); assert.equal(w.t('#send-available'), want(s).send, why); };
    test('a stake replaced while another account was shown, then in another block: that one replaced too, neither stays', async () => {
        const w = await open({ 42: T42, 43: T43 });
        const s = await stake(w);
        await s.in('0xb1');
        await replacedElsewhere(w, s);
        await s.in('0xb2');
        shows(w, T43, 'the stake\'s new block is not on the page');
        settled(w);
        await s.replaced();
        shows(w, START, 'the figures of a block the stake has left stayed');
        unsettled(w);
    });
    test('the same, and its new block is read after a newer one was drawn: it has one place, under the newer one', async () => {
        const w = await open({ 42: T42, 43: T43, 44: at(599, { reserved: 600, staked: 600 }) });
        const s = await stake(w), b = await send(w);
        await s.in('0xb1');
        await replacedElsewhere(w, s);
        let answer; w.node.gate = new Promise(r => { answer = r; });
        await s.in('0xb2');
        w.node.gate = null;
        await b.in('0xb3');
        answer(); await flush();
        shows(w, at(599, { reserved: 600, staked: 600 }), 'an older block was drawn over a newer one');
        await b.replaced();
        shows(w, T43, 'not the stake\'s new block');
        await s.replaced();
        shows(w, START, 'the figures of a block the stake has left stayed');
    });
    test('the same, and only the stake\'s own read reaches its new block: replaced, neither block\'s figures stay', async () => {
        const w = await open({ 42: T42, 43: T43 });
        const s = await stake(w);
        await s.in('0xb1');
        await replacedElsewhere(w, s);
        w.node.fail = new Error('no state'); best(w, 43, T43);
        await s.in('0xb2');
        cardsAre(w, T43, 'the stake\'s own read is not on the page');
        settled(w);
        best(w);
        await s.replaced();
        cardsAre(w, START, 'the figures of a block the stake has left stayed');
        unsettled(w);
    });
    test('the same, and its new block is read only when the card is opened: replaced, neither block\'s figures stay', async () => {
        const w = await open({ 42: T42, 43: T43 });
        const s = await stake(w);
        await s.in('0xb1');
        await replacedElsewhere(w, s);
        w.node.fail = new Error('no state');
        await s.in('0xb2');
        unsettled(w);
        best(w, 43, T43);
        w.g.stake.opened(ME); await flush();
        cardsAre(w, T43, 'the read is not on the page');
        settled(w);
        best(w);
        await s.replaced();
        cardsAre(w, START, 'the figures of a block the stake has left stayed');
        unsettled(w);
    });
    test('an old block\'s read answers after the server\'s newer copy and a newer action: the page goes back to the copy', async () => {
        const w = await open({ 42: S42, 43: S43, 44: S44 });
        let answer; w.node.gate = new Promise(r => { answer = r; });
        const a = await send(w), c = await send(w);
        await a.in('0xb1');
        w.node.gate = null;
        w.srv.head = 43; w.srv.gate = null; await w.render(); w.srv.gate = never();
        await c.in('0xb3');
        answer(); await flush();
        await c.replaced();
        shows(w, S43, 'an older block went under the newer action, over the server\'s copy');
    });
    test('an old block\'s read answers after a later read of the chain and a newer action: the page goes back to that read', async () => {
        const w = await open({ 42: S42, 43: T43, 44: S44, 45: S45 });
        let answer; w.node.gate = new Promise(r => { answer = r; });
        const a = await send(w), s = await stake(w), c = await send(w);
        await a.in('0xb1');
        w.node.gate = null;
        await s.in('0xb2');
        best(w, 44, S44);
        await s.replaced();
        assert.equal(w.t('#wallet-total-value'), want(S44).total, 'the chain was not read again');
        await c.in('0xb4');
        answer(); await flush();
        await c.replaced();
        assert.equal(w.t('#wallet-total-value'), want(S44).total, 'an older block went under the newer action, over the later read');
        assert.equal(w.t('#send-available'), want(S44).send);
    });
    test('two replaced actions, the best block read after each: the later read is on the page', async () => {
        const w = await open({ 42: S42, 43: S43, 44: S44, 45: S45 });
        const a = await send(w), b = await send(w);
        await a.in('0xb1'); await b.in('0xb2');
        w.node.head = 44; await b.replaced();
        shows(w, S44, 'the best block was not read');
        w.node.head = 45; await a.replaced();
        shows(w, S45, 'the later read is not on the page');
    });
    test('the server\'s copy from before a withdrawn stake arrives while the chain is read again: a failed read leaves it on the page', async () => {
        const w = await open({ 43: S43, 44: at(699, { reserved: 600, staked: 600 }) });
        const s = await stake(w);
        await s.in('0xb3');
        let fail; w.ctx.globalApi.query = { system: { account: () => new Promise((_, no) => { fail = () => no(new Error('gone')); }) }, staking: { bonded: async () => null, nominators: async () => null } };
        await s.replaced();
        w.srv.head = 43; w.srv.gate = null; await w.render();
        shows(w, S43, 'the server\'s copy is not on the page');
        fail(); await flush();
        shows(w, S43, 'the figures from before the stake went over the server\'s newer copy');
        unsettled(w);
    });

    // A stake's read that answers late, under a newer action.
    const T44 = at(599, { reserved: 600, staked: 600 });
    const readLate = (w) => { let go; w.node.gate = new Promise(r => { go = r; }); return async () => { go(); await flush(); }; };
    const bests = { 'the same stake': at(650, { reserved: 600, staked: 600 }), 'no stake': at(950, { reserved: 0, staked: 0, frozen: 0 }), 'another stake': at(550, { reserved: 700, staked: 700 }) };
    for (const [name, S] of Object.entries(bests)) for (const told of ['before', 'after']) {
        test(`the best block read says ${name}, then a stake's own older block answers (the page heard of the stake ${told} that read): the newer read stays`, async () => {
            const w = await open({ 42: T42, 43: T43, 44: T44, 45: S });
            const answer = readLate(w);
            const s = await stake(w), a = await send(w), b = await send(w);
            await s.in('0xb1');
            w.node.gate = null;
            await a.in('0xb2'); await b.in('0xb3');
            if (told === 'before') await w.fire(REFRESH_UI.showDelayMs);
            w.node.head = 45; await b.replaced();
            shows(w, S, 'the best block was not read');
            if (told === 'after') { await w.fire(REFRESH_UI.showDelayMs); unsettled(w); }
            await answer();
            shows(w, S, 'older figures went over the read of the best block');
            settled(w);
        });
    }
    test('a stake read late under a newer action, then replaced, and the chain cannot be read: the newer figures stay, no longer settled', async () => {
        const w = await open({ 42: T42, 43: T43 });
        const answer = readLate(w);
        const s = await stake(w), a = await send(w);
        await s.in('0xb1');
        w.node.gate = null;
        await a.in('0xb2');
        await w.fire(REFRESH_UI.showDelayMs);
        await answer();
        settled(w);
        await s.replaced();
        shows(w, T43, 'the transfer is still in its block');
        unsettled(w);
        assert.equal(chip(w), 'May be behind');
    });
    test('a late stake read never settles figures of a replaced block that are still on the page', async () => {
        const w = await open({ 41: at(900, { reserved: 0, staked: 0, frozen: 0 }), 42: at(800, { reserved: 0, staked: 0, frozen: 0 }), 43: at(700, { reserved: 0, staked: 0, frozen: 0 }), 44: T44, 45: at(499, { reserved: 600, staked: 600 }) });
        const a = await send(w), first = await stake(w), b = await send(w), s = await stake(w);
        await a.in('0xb2'); await first.in('0xb3'); await b.in('0xb4');
        await first.replaced();
        const answer = readLate(w);
        await s.in('0xb1');
        await w.fire(REFRESH_UI.showDelayMs);
        await b.replaced();
        unsettled(w);
        await answer();
        // The first stake was in 44: the newest action still in its block (43) is under it, so it settles nothing either.
        cardsAre(w, at(499, { reserved: 600, staked: 600 }), 'a stake that may be in a block again is shown as 0 staked');
        unsettled(w);
        assert.equal(chip(w), 'May be behind');
        w.srv.head = 44; w.srv.gate = null; await w.render();
        cardsAre(w, T44, 'a replaced block\'s figures stayed over the server\'s copy');
        settled(w);
    });
    test('a stake whose figures are drawn before the page hears of it: nothing is read again and Unstake never closes', async () => {
        const w = await open({ 42: T42, 43: T43 });
        let reads = 0; best(w, 43, T43); const q = w.ctx.globalApi.query, account = q.system.account; q.system.account = (x) => { reads++; return account(x); };
        const b = w.q('#wallet-act-unstake'), set = b.setAttribute.bind(b); let closed = 0;
        b.setAttribute = (k, v) => { if (k === 'title') closed++; return set(k, v); };
        const answer = readLate(w);
        const s = await stake(w), later = await stake(w);
        await s.in('0xb1'); await later.in('0xb2');
        await answer();
        shows(w, T43, 'the newest block is not on the page');
        settled(w);
        assert.equal(closed, 0, 'Unstake closed although the stake was read');
        assert.equal(reads, 0, 'the chain was read again');
    });
    test('a first stake drawn before the page hears of it, then a transfer: both replaced, the page never says nothing is staked', async () => {
        const w = await open({ 41: at(900, { reserved: 0, staked: 0, frozen: 0 }), 42: T42, 43: T43 });
        const s = await stake(w), a = await send(w);
        await s.in('0xb1'); await a.in('0xb2');
        await s.replaced(); await a.replaced();
        assert.equal(w.t('#wallet-staked-value'), want(T43).staked, 'a stake that may be in a block again is shown as 0 staked');
        unsettled(w);
    });

    // A stake's block replaced while another account is on the page, which then loads this one again.
    const away = (w, more = {}) => w.g.setData({ ...w.g.data(), address: OTHER, ...more });
    const NONE = at(900, { reserved: 0, staked: 0, frozen: 0 });
    for (const [name, START_] of [['a first stake', NONE], ['an addition', START]]) {
        test(`${name} replaced while another account is shown: the server's older copy is on the page, unsettled until a copy has the block`, async () => {
            const w = await open({ 41: START_, 42: T42, 43: START_ });
            const s = await stake(w);
            await s.in('0xb1');
            away(w);
            await s.replaced();
            assert.equal(w.g.data().address, OTHER);
            assert.equal(w.g.data().balance.free, 799, 'the other account\'s figures were changed');
            await olderCopy(w);
            cardsAre(w, START_, 'the replaced figures were held over the server\'s copy');
            unsettled(w);
            w.srv.head = 42; w.srv.gate = null; await w.render();
            settled(w);
        });
    }
    test('the same, with no account on the page: nothing is held, and a chain read at the block settles it', async () => {
        const w = await open({ 41: NONE, 42: T42, 43: T43 });
        const s = await stake(w);
        await s.in('0xb1');
        w.g.setData(null);
        await s.replaced();
        await olderCopy(w);
        cardsAre(w, NONE, 'the replaced figures were held over the server\'s copy');
        unsettled(w);
        best(w, 41, NONE); w.g.stake.opened(ME); await flush();
        unsettled(w);   // a node behind the block settles nothing
        best(w, 43, T43); w.g.stake.opened(ME); await flush();
        cardsAre(w, T43, 'the chain read is not on the page');
        settled(w);
    });
    test('the same, over an earlier transfer that is still in its block: that one is held, unsettled', async () => {
        const w = await open({ 42: S42, 43: T43 });
        const a = await send(w), s = await stake(w);
        await a.in('0xb1'); await s.in('0xb2');
        away(w);
        await s.replaced();
        await olderCopy(w);
        cardsAre(w, S42, 'not the transfer still in its block');
        unsettled(w);
    });
    test('a stake no read has reached, replaced while another account is shown: unsettled on return', async () => {
        const w = await open({ 41: NONE, 42: T42 });
        const s = await stake(w);
        w.node.fail = new Error('no state');
        await s.in('0xb1');
        away(w);
        await s.replaced();
        await olderCopy(w);
        cardsAre(w, NONE, 'something was held');
        unsettled(w);
    });
    test('the other account then stakes, unread and replaced too: the first account\'s figures never reach its page', async () => {
        const w = await open({ 42: T42 });
        const s = await stake(w), other = await stake(w, OTHER);
        await s.in('0xb1');
        away(w, { balance: { ...w.g.data().balance, free: 321, total: 654 } });
        await s.replaced();
        w.node.fail = new Error('no state');
        await other.in('0xb2'); await other.replaced();
        assert.equal(w.g.data().address, OTHER);
        assert.equal(w.g.data().balance.free, 321, 'another account\'s balance is on the page');
        assert.equal(w.g.data().balance.total, 654);
        unsettled(w);
    });

    // The node has no state at the stake's block, so the stake reads the best block, two blocks later.
    const T45 = at(499, { reserved: 600, staked: 600 });
    const readAt44 = async (w, s, hash = '0xb1') => { w.node.fail = new Error('no state'); best(w, 44, T44); await s.in(hash); w.node.fail = null; best(w); };
    const copyAt = async (w, n) => { w.srv.head = n; w.srv.gate = null; await w.render(); w.srv.gate = never(); };
    test('a stake read two blocks after its own: only a server copy with the block of that read takes over', async () => {
        const w = await open({ 42: T42, 43: T43, 44: at(598, { reserved: 600, staked: 600 }), 45: T45 });
        await readAt44(w, await stake(w));
        cardsAre(w, T44, 'the best block was not read');
        settled(w);
        for (const n of [42, 43]) { await copyAt(w, n); cardsAre(w, T44, `the server's copy at ${n} went over a read at 44`); settled(w); }
        await copyAt(w, 44);
        cardsAre(w, at(598, { reserved: 600, staked: 600 }), 'the server\'s copy at 44 did not take over');
        await copyAt(w, 45);
        cardsAre(w, T45, 'the server\'s copy at 45 did not take over');
        settled(w);
    });
    test('the same, read when the card is opened', async () => {
        const w = await open({ 42: T42, 43: T43 });
        const s = await stake(w), b = await send(w);
        w.node.fail = new Error('no state');
        await s.in('0xb1');
        best(w, 44, T44); w.g.stake.opened(ME); await flush(); best(w);
        cardsAre(w, T44, 'the best block was not read');
        w.node.fail = null;
        await b.in('0xb2');
        cardsAre(w, T44, 'the block between went over a later read');
        await b.replaced();
        await copyAt(w, 43);
        cardsAre(w, T43, 'figures that hold a replaced block stayed over the server\'s copy');
    });
    test('the same, then the stake\'s block is replaced: nothing of the read stays', async () => {
        const w = await open({ 42: T42 });
        const s = await stake(w);
        await readAt44(w, s);
        await s.replaced();
        cardsAre(w, START, 'the figures of a replaced block stayed');
        unsettled(w);
        await olderCopy(w);
        cardsAre(w, START, 'the figures of a replaced block were held');
        unsettled(w);
    });
    test('the same after a server copy between the two blocks: the chain is read again', async () => {
        const w = await open({ 42: T42, 43: T43 });
        const s = await stake(w);
        await readAt44(w, s);
        await copyAt(w, 43);
        best(w, 45, S45);
        await s.replaced();
        cardsAre(w, S45, 'the chain was not read again');
        settled(w);
    });
    test('the stake is read late over a transfer in the block between: one replaced, then the other', async () => {
        for (const order of ['stake', 'transfer']) {
            const w = await open({ 42: T42, 43: T43 });
            const s = await stake(w), a = await send(w);
            await a.in('0xb2');
            await readAt44(w, s);
            cardsAre(w, T44, 'a read of a later block was not drawn over an earlier one');
            settled(w);
            await (order === 'stake' ? s : a).replaced();
            cardsAre(w, order === 'stake' ? T43 : T44, `the ${order} was replaced`);
            await (order === 'stake' ? a : s).replaced();
            cardsAre(w, START, 'the figures of a replaced block stayed');
            unsettled(w);
        }
    });
    test('a transfer between the two blocks is read last: not drawn over the later read, and it is what the page goes back to', async () => {
        const w = await open({ 42: T42, 43: T43 });
        const s = await stake(w), a = await send(w);
        await readAt44(w, s);
        await a.in('0xb2');
        cardsAre(w, T44, 'an older block was drawn over a later read');
        await s.replaced();
        cardsAre(w, T43, 'the transfer is still in its block');
        await a.replaced();
        cardsAre(w, START, 'the figures of a replaced block stayed');
    });
    test('that transfer\'s block replaced: the read that held it gives way to the best block and to a server copy with the stake\'s block', async () => {
        for (const by of ['the best block', 'the server']) {
            const w = await open({ 42: T42, 43: at(698, { reserved: 600, staked: 600 }) });
            const s = await stake(w), a = await send(w);
            await readAt44(w, s);
            await a.in('0xb2');
            if (by === 'the best block') w.node.head = 43;
            await a.replaced();
            if (by === 'the server') await copyAt(w, 43);
            cardsAre(w, at(698, { reserved: 600, staked: 600 }), `figures that hold a replaced block stayed over ${by}`);
            settled(w);
        }
    });
    test('an action after the block of that read is drawn over it, and gives it back', async () => {
        const w = await open({ 42: T42, 45: T45 });
        const s = await stake(w), a = await send(w);
        await readAt44(w, s);
        await a.in('0xb4');
        cardsAre(w, T45, 'the newer block is not on the page');
        await a.replaced();
        cardsAre(w, T44, 'the stake is still in its block');
        settled(w);
    });
    test('that later read answers after a newer action was drawn: its place is by the block it was read at', async () => {
        const w = await open({ 42: T42, 43: T43, 45: T45 });
        const s = await stake(w), a = await send(w), b = await send(w);
        await a.in('0xb2');
        let answer; const q = queryAt({ 44: T44 }, 44), account = q.system.account;
        q.system.account = async (x) => { await new Promise(r => { answer = r; }); return account(x); };
        w.node.fail = new Error('no state'); w.ctx.globalApi.query = q;
        await s.in('0xb1');
        w.node.fail = null; best(w);
        await b.in('0xb4');
        answer(); await flush();
        cardsAre(w, T45, 'an older read was drawn over the newest block');
        settled(w);
        await b.replaced();
        cardsAre(w, T44, 'not the newest read of an action still in its block');
        await copyAt(w, 43);
        cardsAre(w, T44, 'the server\'s copy at 43 went over a read at 44');
        await a.replaced(); await s.replaced();
        await olderCopy(w);
        assert.notEqual(w.t('#wallet-total-value'), want(T44).total, 'the figures of a replaced block were held');
    });
    // Figures of a block under a withdrawn stake's: the stake may be in its block again, so they settle nothing.
    const BARE = at(890, { reserved: 0, staked: 0, frozen: 0 });
    const unstakeOff = (w) => assert.equal(w.q('#wallet-act-unstake').disabled, true, 'Unstake is open although the stake is not settled');
    const marked = (w) => { unsettled(w); assert.equal(chip(w), 'May be behind', 'an unsettled stake is not marked'); unstakeOff(w); };
    // A transfer in 42 that is read late, and a stake in 43 drawn before it answers.
    const lateUnder = async (states) => {
        const w = await open(states);
        const a = await send(w), s = await stake(w);
        const answer = readLate(w);
        await a.in('0xb1');
        await w.fire(REFRESH_UI.showDelayMs);
        w.node.gate = null;
        await s.in('0xb2');
        cardsAre(w, T43, 'the stake is not on the page');
        return { w, a, s, answer };
    };
    for (const by of ['a server copy', 'a chain read']) test(`a block under a withdrawn first stake is read late: the page stays bonded, unsettled and marked, until ${by} at the stake's block`, async () => {
        const { w, s, answer } = await lateUnder({ 41: NONE, 42: BARE, 43: T43 });
        await s.replaced();
        await answer();
        cardsAre(w, T43, 'a stake that may be in a block again is shown as 0 staked');
        marked(w);
        await olderCopy(w); w.srv.gate = never();
        unsettled(w);   // what is held over the older copy settles nothing either
        await copyAt(w, 42);
        unsettled(w);
        if (by === 'a server copy') await copyAt(w, 43);
        else {
            best(w, 42, BARE); w.g.stake.opened(ME); await flush();
            unsettled(w);
            best(w, 43, T43); w.g.stake.opened(ME); await flush();
        }
        cardsAre(w, T43, `${by} at the block is not on the page`);
        settled(w);
    });
    test('the same under a withdrawn addition: the older stake is drawn, unsettled and marked', async () => {
        const { w, a, s, answer } = await lateUnder({ 42: S42, 43: T43 });
        await s.replaced();
        await answer();
        cardsAre(w, S42, 'the action still in its block is not on the page');
        marked(w);
        await a.replaced();
        marked(w);
        best(w, 43, T43); w.g.stake.opened(ME); await flush();
        cardsAre(w, T43, 'the chain read is not on the page');
        settled(w);
    });
    for (const ends of ['fails', 'reaches the stake\'s block']) test(`the same while the chain is read again, a read that ${ends}`, async () => {
        const { w, a, s, answer } = await lateUnder({ 41: NONE, 42: BARE, 43: T43 });
        let go, no; const q = queryAt({ 43: T43 }, 43), account = q.system.account;
        q.system.account = async (x) => { await new Promise((y, n) => { go = y; no = n; }); return account(x); };
        w.ctx.globalApi.query = q;
        await s.replaced();
        await answer();
        cardsAre(w, T43, 'a stake that may be in a block again is shown as 0 staked');
        marked(w);
        if (ends === 'fails') no(new Error('gone')); else go();
        await flush();
        cardsAre(w, T43, 'the page left the bonded figures');
        if (ends !== 'fails') return settled(w);
        marked(w);
        await a.replaced();
        cardsAre(w, T43, 'the replaced transfer took the stake off the page');
        marked(w);
    });
    test('a block under a stake no read has reached yet is read late: unsettled, not marked while the stake is still asked for', async () => {
        const w = await open({ 41: NONE, 42: BARE, 43: T43 });
        const a = await send(w), s = await stake(w);
        const answer = readLate(w);
        await a.in('0xb1');
        await w.fire(REFRESH_UI.showDelayMs);
        w.node.gate = null; w.node.fail = new Error('no state');
        await s.in('0xb2');
        w.node.fail = null;
        await answer();
        cardsAre(w, BARE, 'the action in its block is not on the page');
        unsettled(w); unstakeOff(w);
        assert.equal(chip(w), null, 'marked while the stake is still asked for');
        best(w, 43, T43); await w.fire(2000);
        cardsAre(w, T43, 'the stake\'s own read is not on the page');
        settled(w);
    });
    test('the same under a newer action, which is replaced too: the page goes back to the bonded figures, unsettled', async () => {
        const { w, s, answer } = await lateUnder({ 41: NONE, 42: BARE, 43: T43, 44: T44 });
        await s.replaced();
        const c = await send(w);
        await c.in('0xb3');
        settled(w);   // this block is beyond the stake's
        await answer();
        cardsAre(w, T44, 'an older block was drawn over a newer one');
        await c.replaced();
        cardsAre(w, T43, 'a stake that may be in a block again is shown as 0 staked');
        marked(w);
        await olderCopy(w); w.srv.gate = never();
        unsettled(w);
        await copyAt(w, 43);
        settled(w);
    });

    // A second stake in a lower block than a withdrawn one's: the higher block stays the floor.
    const polls = (w) => w.timers.filter(x => x.live && x.ms !== REFRESH_UI.showDelayMs);
    const floorIs43 = async (w) => {
        await copyAt(w, 42);
        unsettled(w);
        await copyAt(w, 43);
        cardsAre(w, T43, 'the server\'s copy at the first stake\'s block is not on the page');
        settled(w);
    };
    const withdrawn = async (where) => {
        const w = await open({ 42: T42, 43: T43, 45: T45 });
        const first = await stake(w);
        await first.in('0xb2');
        if (where === 'another account') away(w);
        await first.replaced();
        if (where === 'another account') { await olderCopy(w); w.srv.gate = never(); }
        unsettled(w);
        return w;
    };
    for (const where of ['another account', 'this account']) {
        test(`a stake withdrawn with ${where} shown, then one read in a lower block: unsettled and marked until the first one's block, and nothing is asked for ever`, async () => {
            const w = await withdrawn(where);
            const before = polls(w).length;
            const second = await stake(w);
            await second.in('0xb1');
            cardsAre(w, T42, 'the second stake is not on the page');
            marked(w);
            assert.equal(polls(w).length, before, 'the stake is still asked for although it was read');
            await floorIs43(w);
        });
        test(`the same, the second one read by its own poll (${where})`, async () => {
            const w = await withdrawn(where);
            const second = await stake(w);
            w.node.fail = new Error('no state');
            await second.in('0xb1');
            unsettled(w);
            best(w, 42, T42); await w.fire(2000);
            cardsAre(w, T42, 'the second stake is not on the page');
            marked(w);
            assert.equal(await w.fire(4000), 0, 'the stake is still asked for although it was read');
            best(w, 43, T43); w.g.stake.opened(ME); await flush();
            cardsAre(w, T43, 'the chain read is not on the page');
            settled(w);
        });
        test(`the same, the second one replaced too (${where})`, async () => {
            const w = await withdrawn(where);
            const second = await stake(w);
            await second.in('0xb1');
            await second.replaced();
            best(w, 42, T42); w.g.stake.opened(ME); await flush();
            unsettled(w);
            best(w);
            await floorIs43(w);
        });
    }
    test('the second one is on the page only through another action of its block, which is replaced: the first one\'s block stays the floor', async () => {
        const w = await withdrawn('this account');
        const second = await stake(w), a = await send(w);
        w.node.fail = new Error('no state');
        await second.in('0xb1');
        w.node.fail = null;
        await a.in('0xb1');
        cardsAre(w, T42, 'the block is not on the page');
        marked(w);
        await a.replaced();
        await floorIs43(w);
    });
    for (const told of ['before', 'after']) test(`a stake read late at its own block (the page heard of it ${told} a newer action), then that action replaced: settled, for the older copy too`, async () => {
        const w = await open({ 41: NONE, 42: T42, 43: T43 });
        const answer = readLate(w);
        const s = await stake(w), a = await send(w);
        await s.in('0xb1');
        w.node.gate = null;
        if (told === 'before') await w.fire(REFRESH_UI.showDelayMs);
        await a.in('0xb2');
        if (told === 'after') await w.fire(REFRESH_UI.showDelayMs);
        await answer();
        await a.replaced();
        cardsAre(w, T42, 'the stake still in its block is not on the page');
        settled(w);
        await olderCopy(w);
        cardsAre(w, T42, 'the server\'s older copy went over the stake\'s own read');
        settled(w);
    });
    test('a withdrawn stake\'s block is no floor for another account\'s stake in a lower one', async () => {
        const w = await open({ 42: T42, 43: T43 });
        const s = await stake(w), other = await stake(w, OTHER);
        await s.in('0xb2');
        away(w);
        await s.replaced();
        await other.in('0xb1');
        assert.equal(w.g.data().address, OTHER);
        cardsAre(w, T42, 'the other account\'s own read is not on the page');
        settled(w);
    });
    test('the same after a later read of the chain took over: the first one\'s block is still the floor for a server copy', async () => {
        const w = await withdrawn('this account');
        const second = await stake(w), a = await send(w), b = await send(w);
        w.node.fail = new Error('no state');
        await second.in('0xb1');
        w.node.fail = null;
        await a.in('0xb1');
        w.node.fail = new Error('no state');
        await b.in('0xb3');
        w.node.fail = null;
        w.node.head = 45; await b.replaced(); w.node.head = null;
        cardsAre(w, T45, 'the best block was not read');
        settled(w);
        await a.replaced();
        await floorIs43(w);
    });
    test('more actions than are kept: the list stays bounded, and the newest still go back one by one', async () => {
        const N = KEEP + 3, states = {}, hash = (i) => `0xc${i}`;
        for (let i = 1; i <= N; i++) { BLOCK_OF[hash(i)] = 100 + i; states[100 + i] = at(800 - i); }
        const w = await open(states), done = [];
        for (let i = 1; i <= N; i++) { done[i] = await send(w); await done[i].in(hash(i)); }
        shows(w, states[100 + N], 'the newest block is not on the page');
        for (let i = N; i > N - KEEP + 1; i--) { await done[i].replaced(); shows(w, states[99 + i], `after action ${i} was replaced`); }
        // The list itself, drawn the same way.
        let log = [], prev = null;
        for (let run = 1; run <= N; run++) { const mark = { run }; log = drawnOver(log, { run, block: run, mark, prev }); prev = mark; }
        assert.deepEqual(log.map(e => e.run), Array.from({ length: KEEP }, (_, i) => N - KEEP + 1 + i), 'not the newest entries only');
        assert.equal(linked(log, prev).length, KEEP);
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
