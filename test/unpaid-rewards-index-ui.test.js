// Story #179: the Unpaid Rewards tile, the Pay Out count and the Staking Rewards summary never show a zero for a
// list that is not known yet (not indexed for this address, or being indexed). Production showed "Updating" next
// to 0.0000 PDEX for stakers who are owed. A list is not known while the server says it is not fresh AND it holds
// nothing (lib/stashes.js rewardsFrom already reads it that way): the figure shows the existing placeholder "--"
// (the payout modal's own placeholder in index.html) with the existing marks (Updating, May be behind). A fresh
// empty list is a real zero and still reads 0.0000 PDEX.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { Window } from 'happy-dom';
import { readRepo, bodyOf } from './helpers/source.js';
import { createPayoutRefresh } from '../lib/payout-refresh.js';
import { STRINGS, REFRESH_UI } from '../lib/refresh-ui.js';
import { escapeHtml } from '../lib/html-escape.js';
import * as chartUpdate from '../lib/chart-update.js';
import { createLatest } from '../lib/wallet-aware.js';
import { ME, V1 } from './helpers/payout-events.js';
import * as payoutSplit from '../lib/payout-split.js';
const validatorEarnings = await import('../lib/validator-earnings.js').then(m => ({ ...m }), () => ({}));   // the earnings rule the lifted card calls

const fmt = { pdex: (v) => Number(v || 0).toFixed(4), number: (n) => String(n), short: (a) => String(a).slice(0, 6) + '...', esc: escapeHtml };
const none = { removed: [], held: [], expired: [], lagging: [], late: [], reorg: null };

function walletTile(rewards) {
    const window = new Window();
    const doc = window.document;
    const state = { wallet: { address: ME, rewards: { claimedTotal: 1, unpaidTotal: 0, unpaidCount: 0, unpaidEntries: [], ...rewards } } };
    const t = { now: 5_000_000 };
    const pr = createPayoutRefresh({ doc, known: { apply: () => none }, post: { subscribe: () => () => {}, arm() {} }, data: () => state.wallet, same: (a, b) => a === b, fmt, now: () => t.now });
    doc.body.innerHTML = `<div class="staking-summary-grid">${pr.tileHtml(state.wallet)}</div><div id="wallet-action-bar">${pr.buttonHtml(state.wallet)}</div>`;
    const value = () => doc.getElementById('wallet-unpaid-value').textContent.trim();
    const mark = () => { const c = doc.querySelector('#wallet-unpaid-label .ui-chip'); return c ? c.textContent.trim() : null; };
    const sub = () => doc.querySelector('#wallet-act-payout span').textContent.trim();
    return { pr, state, value, mark, sub, doc };
}

describe('the wallet Unpaid Rewards tile and Pay Out count', () => {
    test('being indexed (not fresh, computing, nothing listed): "--" with Updating, never 0.0000 PDEX; the count is not 0', () => {
        const p = walletTile({ unclaimedFresh: false, unclaimedComputing: true, unclaimedStaleReason: 'indexing' });
        assert.equal(p.value(), '--', `a list not indexed yet reads ${p.value()}`);
        assert.equal(p.mark(), STRINGS.S1);
        assert.doesNotMatch(p.sub(), /^0 /, `the Pay Out count reads ${p.sub()}`);
        assert.equal(p.sub(), '-- unclaimed entries');
        p.pr.paint({ reason: 'poll' });
        assert.equal(p.value(), '--', 'a repaint brought the zero back');
        assert.equal(p.sub(), '-- unclaimed entries');
    });

    test('behind and nothing listed: "--" with May be behind', () => {
        const p = walletTile({ unclaimedFresh: false, unclaimedComputing: false, unclaimedStaleReason: 'behind' });
        assert.equal(p.value(), '--');
        assert.equal(p.mark(), STRINGS.S14);
    });

    test('indexed rows while the index is behind: the figure, marked May be behind (regression guard)', () => {
        const p = walletTile({ unclaimedFresh: false, unclaimedComputing: false, unclaimedStaleReason: 'behind', unpaidTotal: 3, unpaidCount: 1, unpaidEntries: [{ era: 510, validator: V1, amount: 3 }] });
        assert.equal(p.value(), '3.0000 PDEX');
        assert.equal(p.mark(), STRINGS.S14);
        assert.equal(p.sub(), '1 unclaimed entry');
    });

    test('a fresh empty list is a real zero (regression guard)', () => {
        const p = walletTile({ unclaimedFresh: true, unclaimedComputing: false, unclaimedStaleReason: null });
        assert.equal(p.value(), '0.0000 PDEX');
        assert.equal(p.mark(), null);
        assert.equal(p.sub(), '0 unclaimed entries');
        p.state.wallet = { ...p.state.wallet, rewards: { ...p.state.wallet.rewards, unclaimedFresh: false, unclaimedComputing: true } };
        p.pr.paint({ reason: 'poll' });
        assert.equal(p.value(), '--', 'the in-place repaint of a list that became unknown still showed a zero');
    });
});

// #192: a reward whose validator stopped staking cannot be paid. The server leaves it out of the unpaid figures and
// counts it apart (rewards.unclaimableCount); the tile says how many in one line, linked to the help paragraph.
describe('the Unpaid Rewards tile: rewards that cannot be paid (#192)', () => {
    const HELP = '/help/claiming-rewards#validator-stopped';
    const lineOf = (p) => p.doc.getElementById('wallet-unpaid-unclaimable');

    test('one line on the tile, linked to the help; the figure and the count stay the payable ones', () => {
        const p = walletTile({ unclaimedFresh: true, unpaidTotal: 3, unpaidCount: 1, unpaidEntries: [{ era: 510, validator: V1, amount: 3 }], unclaimableCount: 2, unclaimableTotal: 4 });
        const line = lineOf(p);
        assert.ok(line, 'no line for the rewards that cannot be paid');
        assert.ok(line.closest('#wallet-unpaid-tile'), 'the line is not on the Unpaid Rewards tile');
        assert.equal(line.textContent.trim(), "2 rewards can't be paid because their validator stopped staking.");
        assert.equal(line.querySelector('a') && line.querySelector('a').getAttribute('href'), HELP);
        assert.equal(p.value(), '3.0000 PDEX');
        assert.equal(p.sub(), '1 unclaimed entry');
        const one = walletTile({ unclaimedFresh: true, unclaimableCount: 1 });
        assert.equal(lineOf(one) && lineOf(one).textContent.trim(), "1 reward can't be paid because its validator stopped staking.");
    });

    test('none: no line; a repaint adds, updates and removes it in place', () => {
        const p = walletTile({ unclaimedFresh: true });
        assert.equal(lineOf(p), null);
        const set = (n) => { p.state.wallet = { ...p.state.wallet, rewards: { ...p.state.wallet.rewards, unclaimableCount: n } }; p.pr.paint({ reason: 'poll' }); };
        set(3);
        assert.equal(lineOf(p) && lineOf(p).textContent.trim(), "3 rewards can't be paid because their validator stopped staking.");
        set(1);
        assert.equal(lineOf(p) && lineOf(p).textContent.trim(), "1 reward can't be paid because its validator stopped staking.");
        assert.equal(p.doc.querySelectorAll('#wallet-unpaid-unclaimable').length, 1);
        set(0);
        assert.equal(lineOf(p), null, 'the line stayed after the rewards left the list');
    });
});

describe('the Staking Rewards summary', () => {
    const SCRIPT = readRepo('script.js', import.meta.url);
    const line = (start) => { const i = SCRIPT.indexOf(start); assert.ok(i >= 0, 'not in script.js: ' + start); return SCRIPT.slice(i, SCRIPT.indexOf('\n', i)); };
    function page() {
        const win = new Window({ url: 'https://explorer.test/staking-rewards', settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
        const doc = win.document;
        doc.body.innerHTML = '<div id="staking-rewards-results"></div>';
        win.HTMLCanvasElement.prototype.getContext = function () { return { canvas: this }; };
        win.matchMedia = (q) => ({ matches: false, media: q });
        class FakeChart { constructor(ctx, cfg) { this.canvas = ctx.canvas; this.config = cfg; this.data = cfg.data; this.options = cfg.options; } update() {} destroy() {} }
        const ctx = {
            console, Promise, Object, JSON, Array, Map, Set, String, Number, Math, Date, encodeURIComponent,
            window: win, document: doc, Chart: FakeChart, ...chartUpdate, REFRESH_UI, ...validatorEarnings, isSameAddress: (a, b) => a === b,
            stakingFormatPDEX: (v) => Number(v || 0).toFixed(4), stakingFormatNumber: (n) => String(n), stakingShortAddress: (x) => String(x).slice(0, 6), stakingEscapeHtml: escapeHtml, stateLine: globalThis.stateLine, tileAmount: globalThis.tileAmount,
            createLatest, setTimeout: () => 0, formatLocalDateTime: () => 'now', downloadStakingRewardsCSV() {}, downloadStakingRewardsJSON() {}, downloadStakingRewardsTaxCSV() {},
            makeTable: (o) => { o.container.innerHTML = '<table><tr><td>' + o.rows.length + '</td></tr></table>'; },
            ...payoutSplit
        };
        vm.createContext(ctx);
        vm.runInContext([
            line('let stakingRewardsData = null;'), line('let stakingRewardsChart = null;'), line("let stakingRewardFilter = 'all';"),
            bodyOf(SCRIPT, 'getFilteredRewards'), bodyOf(SCRIPT, 'renderStakingAprCard'), bodyOf(SCRIPT, 'renderStakingRewards'), bodyOf(SCRIPT, 'renderStakingRewardsChart'),
            'globalThis.__render = (d) => { stakingRewardsData = d; renderStakingRewards(d); };'
        ].join('\n'), ctx);
        const results = doc.getElementById('staking-rewards-results');
        const unpaidCard = () => Array.from(results.querySelectorAll('.staking-summary-card')).find(c => /Unpaid rewards/.test(c.querySelector('.label').textContent));
        return { render: ctx.__render, unpaid: () => unpaidCard().querySelector('.value').textContent.trim(),
            unpaidLine: () => { const c = unpaidCard(); return c ? c.querySelector('.ui-caption') : null; }, text: () => results.textContent.replace(/\s+/g, ' ') };
    }
    const claimed = [{ era: 480, amount: 2, validator: V1, block: 4000, timestamp: 1_700_000_000_000, status: 'claimed' }];
    const body = (over) => ({ address: ME, identity: 'Unknown', claimed, unclaimed: [], apr: { bondedAmount: 5, apr30d: 4.5 },
        summary: { claimedTotal: 2, claimedCount: 1, unclaimedTotal: 0, unclaimedCount: 0, totalAmount: 2, eraCount: 1 }, index: { backfillComplete: true }, ...over });

    test('history but an unpaid list not indexed yet: the Unpaid rewards card reads "--", never 0.0000 PDEX', () => {
        const p = page();
        p.render(body({ unclaimedFresh: false, unclaimedComputing: true, unclaimedStaleReason: 'indexing' }));
        assert.equal(p.unpaid(), '--', `the card reads ${p.unpaid()}`);
    });

    test('a fresh empty list is a real zero (regression guard)', () => {
        const p = page();
        p.render(body({ unclaimedFresh: true, unclaimedComputing: false, unclaimedStaleReason: null }));
        assert.equal(p.unpaid(), '0 PDEX');   // amended 2026-12-24 (nav pages spec 1.2): the tiles use tileAmount
        assert.equal(p.unpaidLine(), null);
    });

    // #192: rewards whose validator stopped staking: one line in the Unpaid rewards card, linked to the help paragraph.
    const gone = (n) => Array.from({ length: n }, (_, i) => ({ era: 470 + i, amount: 4, validator: V1, status: 'unclaimable', reason: 'validator-not-bonded' }));
    test('#192: rewards that cannot be paid: one line in the Unpaid rewards card, linked to the help; not in the figure', () => {
        const p = page();
        p.render(body({ unclaimedFresh: true, unclaimable: gone(1), summary: { ...body().summary, unclaimableCount: 1, unclaimableTotal: 4 } }));
        assert.equal(p.unpaid(), '0 PDEX');   // amended 2026-12-24 (nav pages spec 1.2): the tiles use tileAmount
        const line = p.unpaidLine();
        assert.equal(line && line.textContent.trim(), "1 reward can't be paid because its validator stopped staking.");
        assert.equal(line.querySelector('a') && line.querySelector('a').getAttribute('href'), '/help/claiming-rewards#validator-stopped');
    });

    test('#192: only rewards that cannot be paid: the page shows the line, not "No staking rewards"', () => {
        const p = page();
        p.render(body({ claimed: [], unclaimedFresh: true, unclaimable: gone(2),
            summary: { claimedTotal: 0, claimedCount: 0, unclaimedTotal: 0, unclaimedCount: 0, totalAmount: 0, eraCount: 0, unclaimableCount: 2, unclaimableTotal: 8 } }));
        assert.doesNotMatch(p.text(), /No staking rewards/);
        const line = p.unpaidLine();
        assert.equal(line && line.textContent.trim(), "2 rewards can't be paid because their validator stopped staking.");
    });
});
