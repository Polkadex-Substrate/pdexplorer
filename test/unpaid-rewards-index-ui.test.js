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
            window: win, document: doc, Chart: FakeChart, ...chartUpdate, REFRESH_UI,
            stakingFormatPDEX: (v) => Number(v || 0).toFixed(4), stakingFormatNumber: (n) => String(n), stakingShortAddress: (x) => String(x).slice(0, 6), stakingEscapeHtml: escapeHtml, stateLine: globalThis.stateLine,
            createLatest, setTimeout: () => 0, formatLocalDateTime: () => 'now', downloadStakingRewardsCSV() {}, downloadStakingRewardsJSON() {}, downloadStakingRewardsTaxCSV() {},
            makeTable: (o) => { o.container.innerHTML = '<table><tr><td>' + o.rows.length + '</td></tr></table>'; }
        };
        vm.createContext(ctx);
        vm.runInContext([
            line('let stakingRewardsData = null;'), line('let stakingRewardsChart = null;'), line("let stakingRewardFilter = 'all';"),
            bodyOf(SCRIPT, 'getFilteredRewards'), bodyOf(SCRIPT, 'renderStakingAprCard'), bodyOf(SCRIPT, 'renderStakingRewards'), bodyOf(SCRIPT, 'renderStakingRewardsChart'),
            'globalThis.__render = (d) => { stakingRewardsData = d; renderStakingRewards(d); };'
        ].join('\n'), ctx);
        const results = doc.getElementById('staking-rewards-results');
        const unpaidCard = () => Array.from(results.querySelectorAll('.staking-summary-card')).find(c => /Unpaid Rewards/.test(c.querySelector('.label').textContent));
        return { render: ctx.__render, unpaid: () => unpaidCard().querySelector('.value').textContent.trim() };
    }
    const claimed = [{ era: 480, amount: 2, validator: V1, block: 4000, timestamp: 1_700_000_000_000, status: 'claimed' }];
    const body = (over) => ({ address: ME, identity: 'Unknown', claimed, unclaimed: [], apr: { bondedAmount: 5, apr30d: 4.5 },
        summary: { claimedTotal: 2, claimedCount: 1, unclaimedTotal: 0, unclaimedCount: 0, totalAmount: 2, eraCount: 1 }, index: { backfillComplete: true }, ...over });

    test('history but an unpaid list not indexed yet: the Unpaid Rewards card reads "--", never 0.0000 PDEX', () => {
        const p = page();
        p.render(body({ unclaimedFresh: false, unclaimedComputing: true, unclaimedStaleReason: 'indexing' }));
        assert.equal(p.unpaid(), '--', `the card reads ${p.unpaid()}`);
    });

    test('a fresh empty list is a real zero (regression guard)', () => {
        const p = page();
        p.render(body({ unclaimedFresh: true, unclaimedComputing: false, unclaimedStaleReason: null }));
        assert.equal(p.unpaid(), '0.0000 PDEX');
    });
});
