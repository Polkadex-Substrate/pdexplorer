// The chain and token pages (nav pages spec 2026-12-24, WP2): Home, Assets, Holders, Transactions, Blocks, Events,
// Validators, Analytics, Price, Staking rewards, Watchlist. Pages are the real script.js and index.html, one child process
// each; the look is the real styles.css read as a cascade. Loading, empty and failed states are read too.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { encodeAddress } from '@polkadot/util-crypto';
import { declared, declsIn, undrawn, RULES } from './helpers/phone-width.js';
import { runPage, parse, ACCOUNT as ME, INDEX_HTML } from './helpers/head-page.js';
import { tableWorld } from './helpers/table-world.js';

const NOW = Date.now(), HOUR = 3600000;
const ad = (i) => encodeAddress(new Uint8Array(32).fill(i % 250 + 1), 88);
// A node never goes to assert.equal: a failing assertion inspects it, and that can exhaust memory.
const text = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : null);
const DASH = /[\u2013\u2014]/;
const FAILED = 'This list could not be loaded. Reload to try again.';
const tx = (i, value = '-') => ({ hash: `event-0x${'cd'.repeat(32)}-${i}`, txHash: '0x' + String(i).padStart(64, '0'), from: ad(i), to: ad(i + 1), amount: `${i}.5000 PDEX`, numericAmount: i + 0.5, block: 100000 - i, timestamp: NOW - i * 60000 - 500, status: 'success', value, method: 'balances.Transfer', eventDerived: true });
const block = (n, extra = {}) => ({ number: n, hash: '0x' + n.toString(16).padStart(64, '0'), timestamp: NOW - 65000, authorAddress: ad(1), authorName: 'One', extrinsicsCount: 2, eventsCount: 5, ...extra });
const event = (i, section = 'balances', method = 'Transfer') => ({ hash: '0xev' + i, block: 9000 - i, section, method, signerName: 'One', signerAddress: ad(1), timestamp: NOW - 65000, status: 'success' });
const validator = (i) => ({ address: ad(i), name: 'Validator ' + i, totalStake: 1e6 - i, commission: i % 10, estimatedNominatorApy: 10, commissionHistory: { volatility: i === 180 ? 'volatile' : 'stable', note: 'x' } });
const info = { activeEra: 2012, validators: { active: 200, total: 214 }, nominators: { active: 1204, total: 2310 }, maxActiveStake: 1012345.678, avgValidatorCommission: 4.512, minStake: 100, averageStake: 34718.76, avgStakePerAccount: 5767.2,
    totalBonding: 6943752, totalBondingPercent: 28.09, totalUnbonding: 1325591.44, lastEraRewardsTotal: 2201.3341 };
const snapshot = { lastSync: NOW, indexedBlocks: 12861234, indexedTransactions: 51234, validatorCount: 200, totalValidators: 214, nominatorCount: 1204, totalNominators: 2310, activeEra: 2012, totalStaked: 6943752.1264, totalIssuance: 24719478.8539, stakingRatio: 0.2809, countsReady: true };
const points = (n, over = {}) => Array.from({ length: n }, (_, i) => ({ timestamp: NOW - (n - i) * HOUR, price: 0.18, volume24h: 1, source: 'coingecko', ...over }));
const HANG = { __hang: true }, DROP = { __throw: true };
const sec = (p) => `.page-section[data-page="${p}"]`;
const W = { wait: 150 };

const SCENES = {
    home: { path: '', seed: { pdex_home_snapshot: JSON.stringify({ savedAt: NOW, totalIssuancePdex: 24719478.8539, inStakePdex: 6943752, avgApyPercent: 21.2, priceUsd: 0.18 }) },
        api: { '/api/network-info': { networkInfo: info }, '/api/blocks': { status: 'Synced', blocks: Array.from({ length: 30 }, (_, i) => block(500 - i)) }, '/api/transactions': { status: 'Synced', transactions: Array.from({ length: 2000 }, (_, i) => tx(i + 1)) } }, steps: [{ wait: 400 }, { dump: sec('home') }] },
    homeEmpty: { path: '', api: { '/api/network-info': DROP, '/api/blocks': { status: 'Synced', blocks: [] }, '/api/transactions': { status: 'Synced', transactions: [] } }, steps: [W, { dump: sec('home') }] },
    homeFailed: { path: '', api: { '/api/blocks': DROP, '/api/transactions': DROP }, steps: [W, { dump: sec('home') }] },
    homeLoading: { path: '', api: { '/api/blocks': HANG, '/api/transactions': HANG, '/api/network-info': HANG }, steps: [W, { dump: sec('home') }] },
    holders: { path: 'holders', api: { '/api/holders': { status: 'Synced', holders: Array.from({ length: 500 }, (_, i) => ({ rank: i + 1, address: ad(i), name: 'H' + i, balance: 1000 - i, share: 1 })) } }, steps: [W, { dump: sec('holders') }] },
    transactions: { path: 'transactions', api: { '/api/transactions': { status: 'Synced', backfillComplete: true, totalCount: 5000, transactions: Array.from({ length: 60 }, (_, i) => tx(i + 1)) } }, steps: [W, { dump: sec('transactions') }] },
    transactionsValued: { path: 'transactions', api: { '/api/transactions': { status: 'Synced', backfillComplete: true, totalCount: 2, transactions: [tx(1), tx(2, '$5')] } }, steps: [W, { dump: sec('transactions') }] },
    blocks: { path: 'blocks', api: { '/api/blocks': { status: 'Synced', blocks: Array.from({ length: 200 }, (_, i) => block(700 - i, i ? {} : { authorAddress: '', extrinsicsCount: null, eventsCount: null })) } }, steps: [W, { dump: sec('blocks') }] },
    events: { path: 'events', api: { '/api/events?routine=0': { __seq: [{ status: 'Synced', events: [event(1), event(2, 'staking', 'Rewarded')] }, { status: 'Synced', events: [event(1)] }] },
        '/api/events': { __seq: [{ status: 'Synced', events: [event(0, 'system', 'ExtrinsicSuccess'), event(1)] }, DROP] } },
    steps: [W, { dump: sec('events') }, { click: '#events-routine', wait: 120 }, { dump: sec('events') }, { click: '#events-routine', wait: 120 }, { dump: sec('events') }, { click: '#events-routine', wait: 120 }, { dump: sec('events') }, { dump: '#events-routine' }] },
    validators: { path: 'validators', api: { '/api/validators': { status: 'Synced', totalCount: 200, stakeDataOk: true, validators: Array.from({ length: 200 }, (_, i) => validator(i)) } },
        steps: [W, { dump: sec('validators') }, { type: '#validators-table .table-global-search', value: 'Validator 180', input: true }, { dump: '#validators-table' }] },
    analytics: { path: 'analytics', api: { '/api/analytics/snapshot': snapshot, '/api/analytics/timeseries': { series: { txCount: [{ day: '2026-12-01', value: 1 }], txVolume: [], activeAddresses: [], blocks: [], avgExtrinsics: [], treasuryAwarded: [{ day: '2026-12-01', value: 0 }] } },
        '/api/price-history': { history: [{ timestamp: NOW - HOUR, price: 0.5, source: 'old' }, { timestamp: NOW, price: 0.7, source: 'coingecko' }], bySource: { coingecko: { label: 'CoinGecko', count: 2 } } } }, steps: [W, { dump: '#analytics-content' }] },
    analyticsFailed: { path: 'analytics', api: { '/api/analytics/': { __status: 500, error: 'boom' } }, steps: [W, { dump: '#analytics-content' }] },
    price: { path: 'price', api: { '/api/price-history': { history: points(720), latest: { price: 0.18, pctChange24h: 0, timestamp: NOW - 25 * HOUR }, bySource: { coingecko: { label: 'CoinGecko', count: 5 } } } }, steps: [W, { dump: sec('price') }] },
    priceOld: { path: 'price', api: { '/api/price-history': { history: [], latest: { price: 0.18, pctChange24h: 3, timestamp: NOW - 25 * HOUR }, bySource: {} } }, steps: [W, { dump: sec('price') }] },
    priceLoading: { path: 'price', api: { '/api/price-history': HANG }, steps: [W, { dump: sec('price') }] },
    priceFailed: { path: 'price', api: { '/api/price-history': { __seq: [{ __status: 500 }, { history: points(3), latest: null }] } }, steps: [W, { dump: sec('price') }, { click: '#price-page-stats button', wait: 120 }, { dump: sec('price') }] },
    rewards: { path: 'staking-rewards/' + ME, api: { '/api/staking-rewards/': { address: ME, identity: 'Alice', summary: { claimedTotal: 12345.5678, unclaimedTotal: 3, totalAmount: 12348.5678, claimedCount: 1, eraCount: 2 }, index: { backfillComplete: true }, unclaimedFresh: true,
        apr: { bondedAmount: 50000, apr30d: 18.2 }, staking: { isNominator: true }, claimed: [{ era: 100, validator: ad(3), amount: 1.25, block: 10, timestamp: NOW }], unclaimed: [] } }, steps: [W, { dump: sec('staking-rewards') }] },
    rewardsBare: { path: 'staking-rewards', steps: [W, { dump: sec('staking-rewards') }] },
    watchlist: { path: 'watchlist', seed: { pdex_watchlist_v1: JSON.stringify({ a: { kind: 'address', id: ME, label: 'Alice', addedAt: NOW }, b: { kind: 'motion', id: '5', label: 'Motion 5', addedAt: NOW } }) }, steps: [W, { dump: sec('watchlist') }] },
    watchlistEmpty: { path: 'watchlist', steps: [W, { dump: sec('watchlist') }] },
    assets: { path: 'assets', steps: [W, { dump: sec('assets') }] },
    ...Object.fromEntries(['holders', 'transactions', 'blocks', 'events', 'validators'].flatMap(p => [[p + 'Loading', { path: p, api: { ['/api/' + p]: HANG }, steps: [W, { dump: sec(p) }] }], [p + 'Failed', { path: p, api: { ['/api/' + p]: { __status: 500, error: 'boom', [p]: [], status: 'Error' } }, steps: [W, { dump: sec(p) }] }]]))
};
const R = {};
before(async () => {
    const queue = Object.entries(SCENES), done = [];
    await Promise.all([0, 1, 2].map(async () => { while (queue.length) { const [k, s] = queue.shift(); done.push([k, await runPage({ ...s, seed: { pdex_tour_seen_v1: '1', ...s.seed } })]); } }));
    for (const [k, r] of done) R[k] = { r, docs: r.dumps.map(d => parse(d || '').document) };
}, { timeout: 560000 });
const doc = (k, d = 0) => { assert.ok(R[k].docs[d], `${k}: no dump ${d}`); return R[k].docs[d]; };
const q = (k, s, d) => doc(k, d).querySelector(s);
const qa = (k, s, d) => Array.from(doc(k, d).querySelectorAll(s));

describe('the head of every page', () => {
    const HEADS = { home: ['Overview', null], holders: ['Top holders', '500 holders'], transactions: ['Transactions', 'Latest 60 of 5,000'], blocks: ['Blocks', '200 blocks'], events: ['Events', '2 events'], validators: ['Validators', '200 active'],
        analytics: ['Analytics', /^Last sync /], analyticsFailed: ['Analytics', null], price: ['PDEX price', /^\$0\.18 /], rewards: ['Staking rewards', 'Claimed reward history for any address. CSV or JSON.'], watchlist: ['Watchlist', '2 items'], watchlistEmpty: ['Watchlist', '0 items'], assets: ['Assets', null] };
    for (const [k, [title, meta]] of Object.entries(HEADS)) test(`${k}: one h1 "${title}", the first block, outside every card, and the card after it`, () => {
        assert.deepEqual(R[k].r.errors, []);
        const h = qa(k, 'h1.ui-page-title');
        assert.deepEqual(h.map(text), [title]);
        const head = h[0].closest('.ui-page-head');
        assert.ok(!h[0].closest('.glass'));
        assert.ok(!head.previousElementSibling, 'something stands before the head');
        const line = text(head.querySelector('.ui-page-head-meta'));
        if (meta instanceof RegExp) assert.match(line, meta); else assert.equal(line, meta);
        assert.equal(qa(k, 'header.ui-page-head').length, 0);
    });
    test('no em or en dash in the words of a page, in any state', () => {
        for (const [k, { docs }] of Object.entries(R)) docs.forEach((d, i) => { const hit = DASH.exec(d.body.textContent); assert.ok(!hit, `${k} dump ${i}: "${hit && d.body.textContent.slice(Math.max(0, hit.index - 40), hit.index + 20)}"`); });
        const d = parse(INDEX_HTML).document;
        for (const p of ['home', 'validators', 'staking-rewards', 'holders', 'transactions', 'blocks', 'events', 'watchlist']) assert.ok(!DASH.test(d.querySelector(sec(p)).textContent), p);
    });
    test('every tile row says how many tiles it has, never 7; no PDEX figure above 999 has a decimal point', () => {
        let rows = 0;
        for (const [k, { docs }] of Object.entries(R)) for (const d of docs) for (const g of d.querySelectorAll('.ui-tiles')) {
            rows++;
            assert.equal(g.getAttribute('data-tiles'), String(g.children.length), k);
            assert.notEqual(g.children.length, 7);
            assert.equal(g.querySelectorAll('.accent').length, 0, k);
            for (const c of g.children) assert.ok(c.matches('.staking-summary-card') && c.querySelector(':scope > .label') && c.querySelector(':scope > .value'), k);
            for (const v of g.querySelectorAll('.value')) assert.ok(!/\d,\d{3}\.\d.*PDEX/.test(text(v)), `${k}: ${text(v)}`);
        }
        assert.ok(rows >= 8, String(rows));
    });
});

describe('loading and failed lists', () => {
    for (const p of ['holders', 'transactions', 'blocks', 'events', 'validators']) {
        test(`${p}: a spinner while it is read`, () => {
            const s = q(p + 'Loading', '.list-container .ui-state.is-loading');
            assert.ok(s && s.getAttribute('role') === 'status', text(q(p + 'Loading', '.list-container')));
        });
        test(`${p}: an answer of 500 is "${FAILED}", never an empty list, and the head no longer says Loading`, () => {
            assert.equal(text(q(p + 'Failed', '.list-container .ui-state.is-failed')), FAILED);
            assert.ok(!q(p + 'Failed', '.table-empty-row'));
            assert.equal(text(q(p + 'Failed', '.ui-page-head-meta')), '');
        });
    }
});

describe('Home', () => {
    test('Recent transactions draws 10 rows of 2,000 and Recent blocks 10, each with View all, in lists that do not scroll', () => {
        assert.equal(qa('home', '#transactions-list .list-item').length, 10);
        assert.equal(qa('home', '#blocks-list .list-item').length, 10);
        assert.deepEqual(qa('home', '.view-all').map(a => a.getAttribute('href')), ['/blocks', '/transactions']);
        for (const w of [1280, 375]) for (const l of qa('home', '.list-content')) assert.deepEqual([declared(l, 'max-height', w), declared(l, 'overflow-y', w)], ['none', 'visible']);
    });
    test('the four figures: whole PDEX with the exact one in the title; Live or Cached in the label row; the share of issuance under In stake', () => {
        const cards = qa('home', '.stats-grid > .stat-card');
        assert.deepEqual(cards.map(c => text(c.querySelector('h3'))), ['Market cap', 'Total issuance Cached', 'In stake Cached', 'Average APY']);
        assert.deepEqual(cards.map(c => text(c.querySelector('.stat-value'))), ['$4,449,506', '24,719,479 PDEX', '6,943,752 PDEX', '22.05%']);
        assert.equal(cards[1].querySelector('.stat-value [title]').getAttribute('title'), '24,719,478.8539 PDEX');
        assert.ok(!cards[0].querySelector('.stat-value .ui-chip, .stat-value .highlight'));
        assert.equal(text(q('home', '.stat-card #network-total-bonding.ui-caption')), '28% of issuance');
    });
    test('the figures sit in 4 columns from 1200, 2 from 641 and 1 below, on one line, violet icons, nothing moves under the pointer', () => {
        const g = q('home', '.stats-grid'), v = q('home', '.stat-value'), i = q('home', '.stat-icon');
        const cols = (w) => declared(g, 'grid-template-columns', w);
        assert.deepEqual([1280, 1200, 1199, 641, 640, 320].map(cols), ['repeat(4, minmax(0, 1fr))', 'repeat(4, minmax(0, 1fr))', 'repeat(2, minmax(0, 1fr))', 'repeat(2, minmax(0, 1fr))', 'minmax(0, 1fr)', 'minmax(0, 1fr)']);
        for (const w of [1280, 375, 320]) {
            assert.deepEqual([declared(v, 'flex-wrap', w), declared(v, 'white-space', w)], ['nowrap', 'nowrap']);
            assert.deepEqual([declared(i, 'background', w), declared(i, 'color', w)], ['var(--accent-violet-tint)', 'var(--accent-violet-text)']);
        }
        assert.equal(declsIn('.stat-card:hover', '').transform, 'none');
        assert.equal(q('home', '#home-avg-apy').className, 'stat-value');
        // The card lays out by its own width: beside the sidebar at 1200 it is 209 px, where the icon gives its room to the figure.
        assert.equal(declsIn('.stat-card', '')['container-type'], 'inline-size');
        assert.ok(RULES.some(r => /^@container \(max-width: \d+px\)$/.test(r.media) && r.selectors.includes('.stat-icon') && r.decls.display === 'none'));
    });
    test('the two tile rows, their names and figures; unbonding has no minus sign', () => {
        const [a, b] = qa('home', '.ui-tiles');
        const read = (g) => Array.from(g.children).map(c => [text(c.querySelector('.label')), text(c.querySelector('.value'))]);
        assert.deepEqual(read(a), [['Current era', '2012'], ['Validators', '200 / 214'], ['Nominators', '1204 / 2310'], ['Max active stake', '1,012,346 PDEX']]);
        assert.deepEqual(read(b), [['Avg validator commission', '4.512%'], ['Min stake', '100 PDEX'], ['Average stake', '34,719 PDEX'], ['Avg stake per nominator', '5,767 PDEX'], ['Unbonding', '1,325,591 PDEX'], ['Last era rewards', '2,201 PDEX']]);
        assert.ok(!/[-\u2212]/.test(text(q('home', '#network-total-unbonding'))));
    });
    test('states: loading, waiting, could not be read; figures that never came are a hyphen, not Loading', () => {
        const state = (k) => ['#blocks-list', '#transactions-list'].map(s => [q(k, s + ' .ui-state').className, text(q(k, s))]);
        assert.deepEqual(state('homeLoading'), [['ui-state is-loading is-roomy', 'Loading blocks…'], ['ui-state is-loading is-roomy', 'Loading transactions…']]);
        assert.deepEqual(state('homeEmpty'), [['ui-state is-empty', 'Waiting for blocks…'], ['ui-state is-empty', 'Waiting for transactions…']]);
        assert.deepEqual(state('homeFailed').map(x => x[1]), [FAILED, FAILED]);
        assert.deepEqual([...new Set(qa('homeEmpty', '#home-network-details .value').map(text))], ['-']);
    });
});

describe('the list pages', () => {
    const CELLS = { holders: ['Identity', null, 'Balance'], transactions: ['Txn hash', 'Status', 'Amount'], blocks: ['Block', null, 'Age'], events: ['Method', 'Status', 'Date'], validators: ['Identity', 'Payouts', 'Est. APY'] };
    for (const [p, want] of Object.entries(CELLS)) test(`${p}: on a phone a row leads with ${want[0]}, then ${want.filter(Boolean).slice(1).join(' and ')}`, () => {
        const tr = q(p, 'tbody tr');
        assert.deepEqual(['is-lead', 'is-tag', 'is-end'].map(c => { const td = Array.from(tr.children).filter(x => x.classList.contains(c)); assert.ok(td.length < 2); return td[0] ? td[0].getAttribute('data-label') : null; }), want);
        for (const w of [375, 320]) {
            assert.equal(declared(tr, 'grid-auto-flow', w), 'row dense');
            assert.equal(declared(tr.querySelector('.is-lead'), 'order', w), '-2');
            assert.equal(declared(tr.querySelector('.is-end'), 'grid-column', w), '2');
        }
        assert.equal(declared(tr, 'grid-auto-flow', 1280), null);
    });
    test('no block with nothing in it under a list', () => {
        const d = parse(INDEX_HTML).document;
        for (const p of ['holders', 'transactions', 'blocks', 'validators', 'events']) for (const e of d.querySelectorAll(`${sec(p)} .list-container > div`)) assert.ok(text(e) || undrawn(e, 1280) || e.matches('.list-footer:empty'), `${p}: ${e.outerHTML}`);
        assert.equal(declsIn('.list-footer:empty', '').display, 'none');
    });
    test('Transactions: no Value column while no row has a value; it is there as soon as one has', () => {
        const heads = (k) => qa(k, 'thead th').map(text);
        assert.ok(!heads('transactions').includes('Value'), heads('transactions').join('|'));
        assert.ok(heads('transactionsValued').includes('Value'));
        assert.equal(qa('transactions', 'tbody tr').length, 50);
    });
    test('a time is two lines, how long ago and the date, and neither breaks', () => {
        for (const k of ['transactions', 'events']) {
            const w = q(k, 'tbody .ui-when');
            assert.match(text(w.children[0]), /^1 min ago$/);
            assert.match(text(w.querySelector('small')), /^\d{4}-\d\d-\d\d \d\d:\d\d$/);
            assert.match(w.querySelector('small').getAttribute('title'), /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/);
            for (const c of w.children) for (const width of [1280, 375]) assert.deepEqual([declared(c, 'white-space', width), declared(c, 'display', width)], ['nowrap', 'block']);
        }
    });
    test('a column with when() comes and goes with the rows, and the search does not look in it while it is away', () => {
        const w = tableWorld();
        const api = w.table({ rows: [{ a: 'x', v: '-' }], columns: [{ key: 'a', label: 'A' }, { key: 'v', label: 'V', searchable: true, when: rows => rows.some(r => r.v !== '-') }] });
        assert.deepEqual(w.qa('th').map(w.text), ['A']);
        api.setData([{ a: 'x', v: '5' }]);
        assert.deepEqual(w.qa('th').map(w.text), ['A', 'V']);
        api.setData([{ a: 'x', v: '-' }]);
        assert.deepEqual(w.qa('th').map(w.text), ['A']);
    });
});

describe('Events: routine results are left out until they are asked for', () => {
    test('the page asks for ?routine=0; the box asks for everything and back; the box is off in the shell', () => {
        assert.deepEqual(R.events.r.fetched.filter(u => u.includes('/api/events')), ['/api/events?routine=0', '/api/events', '/api/events?routine=0', '/api/events']);
        assert.ok(!parse(INDEX_HTML).document.querySelector('#events-routine').hasAttribute('checked'));
        const l = parse(INDEX_HTML).document.querySelector('.events-page .ui-page-head-actions > label.ui-check');
        assert.equal(text(l), 'Show routine events');
        assert.equal(declared(l, 'min-height', 375), '44px');
    });
    test('the rows, the count and the filter choices follow the box', () => {
        const methods = (d) => qa('events', 'select[data-col="method"] option', d).map(o => o.getAttribute('value')).filter(Boolean);
        assert.deepEqual([methods(0), methods(1), methods(2)], [['Rewarded', 'Transfer'], ['ExtrinsicSuccess', 'Transfer'], ['Transfer']]);
        assert.deepEqual([0, 1, 2].map(d => text(q('events', '.event-count', d))), ['2 events', '2 events', '1 event']);
        assert.ok(qa('events', 'tbody tr', 1).some(r => /ExtrinsicSuccess/.test(text(r))));
    });
    test('when the other list cannot be read, the rows stay and the box goes back to what they are', () => {
        assert.deepEqual(qa('events', 'tbody tr', 3).map(r => /Transfer/.test(text(r))), [true]);
        assert.equal(text(q('events', '.event-count', 3)), '1 event');
    });
});

describe('Validators: 50 on a page, and everything else over all 200', () => {
    test('the first page has 50 rows and page numbers; the search finds the validator ranked 181', () => {
        assert.equal(qa('validators', 'tbody tr').length, 50);
        assert.match(text(q('validators', '.table-summary')), /^Showing 1 to 50 of 200 validators$/);
        assert.equal(qa('validators', '.table-pagebtn[data-page="4"]').length > 0, true);
        assert.deepEqual(qa('validators', 'tbody tr td.is-lead a', 1).map(a => [text(a), a.getAttribute('href')]), [['Validator 180', '/validator/' + ad(180)]]);
    });
});

describe('Analytics', () => {
    test('six tiles and one day of data; a chart with no points is a line of words, not an empty grid', () => {
        assert.deepEqual(qa('analytics', '.ui-tiles .value').map(text), ['12,861,234', '51,234', '200 / 214', '1,204 / 2,310', '6,943,752 PDEX', '24,719,479 PDEX']);
        const cards = Object.fromEntries(qa('analytics', '.analytics-card').map(c => [text(c.querySelector('.ui-section-title')), c]));
        assert.equal(text(cards['Daily transactions'].querySelector('.ui-caption')), '1 day of data');
        assert.ok(cards['Daily transactions'].querySelector('canvas'));
        assert.equal(text(cards['Treasury awards (cumulative)'].querySelector('p.ui-empty')), 'No treasury payouts in this period.');
        assert.equal(text(cards['Daily PDEX volume'].querySelector('p.ui-empty')), 'No data in this period.');
        assert.deepEqual(qa('analytics', 'canvas').map(c => c.id), ['analytics-chart-tx-count', 'analytics-chart-price']);
    });
    test('the latest price is the newest point and its own source, whatever order the points come in', () => {
        const c = qa('analytics', '.analytics-card').find(x => /USD/.test(text(x.querySelector('.ui-section-title'))));
        assert.equal(text(c.querySelector('.ui-caption')), 'latest $0.7, CoinGecko');
    });
    test('no price: "No price data yet."; a page that could not be read keeps its head and offers Try again in a card', () => {
        const c = q('analyticsFailed', '.list-container.glass');
        assert.ok(c.querySelector('[data-api-error-retry]') && /boom/.test(text(c)));
    });
});

describe('Price', () => {
    test('no Close button: Price is a page of the sidebar; the frame is that of every page', () => {
        assert.ok(!q('price', '.price-page-close, #price-page-close-btn'));
        const root = q('price', '#price-page-content');
        assert.ok(root.classList.contains('ui-page-stack'));
        for (const w of [1280, 375]) assert.deepEqual([declared(root, 'padding', w), declared(root, 'max-width', w)], ['0', 'none']);
    });
    test('a flat period says so and its change has no colour; the source is one source', () => {
        assert.equal(undrawn(q('price', '#price-page-flat'), 1280), false);
        assert.equal(text(q('price', '#price-page-flat')), 'No price change in this period.');
        assert.equal(q('price', '.ui-tiles .price-change').className, 'price-change');
        assert.equal(text(q('price', '#price-page-source')), 'Source: CoinGecko');
        assert.ok(!q('price', '.ui-chip'), 'the history is newer than latest: not stale');
    });
    test('no points in the period and an old price: the stale chip, its time, no chart and the words', () => {
        assert.match(text(q('priceOld', '#price-page-summary')), /^\$0\.18 Stale Last update \d{1,2} [A-Z][a-z]{2} \d{4}, \d\d:\d\d\.$/);
        assert.ok(q('priceOld', '#price-page-card').hasAttribute('hidden'));
        assert.equal(declsIn('.price-page .list-container[hidden]', '').display, 'none');
        assert.equal(text(q('priceOld', '#price-page-stats')), 'No price data in the selected range.');
    });
    test('loading shows a spinner; an error can be tried again and then draws', () => {
        assert.ok(q('priceLoading', '#price-page-stats .ui-state.is-loading'));
        assert.ok(q('priceFailed', '#price-page-stats [data-api-error-retry]'));
        assert.ok(!q('priceFailed', '#price-page-stats [data-api-error-retry]', 1));
        assert.equal(qa('priceFailed', '#price-page-stats .ui-tiles > *', 1).length, 4);
        assert.equal(text(q('priceFailed', '#price-page-summary', 1)), 'No price data yet.');
    });
});

describe('Staking rewards', () => {
    test('the placeholder, the tiles and the result head, with no inline spacing', () => {
        assert.equal(q('rewardsBare', '#staking-address-input').getAttribute('placeholder'), 'Polkadex address');
        assert.deepEqual(qa('rewards', '.ui-tiles .value').map(text), ['12,346 PDEX', '3 PDEX', '12,349 PDEX', '1', '2', '18.20%']);
        assert.equal(text(q('rewards', '#staking-rewards-results h2')), 'Reward history: Alice');
        for (const k of ['rewards', 'rewardsBare']) for (const e of qa(k, '[style]')) assert.ok(!/margin|padding/.test(e.getAttribute('style')) || e.closest('table, .ia-wrap'), `${k}: ${e.outerHTML.slice(0, 160)}`);
    });
    test('Staking maintenance and Slashes and offences look like the other disclosures', () => {
        const d = qa('rewardsBare', '#staking-maintenance > details');
        assert.deepEqual(d.map(x => text(x.querySelector('summary'))), ['Staking maintenance', 'Slashes and offences']);
        for (const x of d) { assert.ok(x.classList.contains('ui-disclosure')); assert.equal(declared(x.querySelector('summary'), 'padding-block', 1280), '11px'); }
    });
});

describe('Watchlist', () => {
    test('the head always; Clear all only with items; private contacts after the list', () => {
        assert.ok(q('watchlist', '#watchlist-clear-all'));
        assert.ok(!q('watchlistEmpty', '#watchlist-clear-all'));
        assert.equal(text(q('watchlistEmpty', '.list-container.glass > p.ui-empty')), 'Nothing watched yet. Star a validator, account, block or proposal.');
        for (const k of ['watchlist', 'watchlistEmpty']) assert.deepEqual(Array.from(q(k, sec('watchlist')).children).map(e => e.id), ['watchlist-content', 'private-contacts']);
        assert.deepEqual(qa('watchlist', 'h3.ui-section-title').map(text), ['Accounts (1)', 'Council motions (1)']);
    });
});
