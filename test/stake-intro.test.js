// /stake with no wallet (issue 299; design 2026-12-24, WP1c): what staking is, above the connect chooser.
//
// The page is the REAL one: initWalletPage, the picker loader and adoptChainApi are lifted from script.js into a wallet-world
// tab, with the real capability session, and only fetch and the node are fakes. The past return is compared with the REAL
// Stake card (lib/stake-card-view.js in the modal markup of index.html) on the same snapshot. Copy is checked by spec id.

import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { Window } from 'happy-dom';
import { encodeAddress } from '@polkadot/util-crypto';
import { ApiPromise } from '@polkadot/api';
import { makeProfile, openTab, A as ME } from './helpers/wallet-world.js';
import { bodyOf, readRepo } from './helpers/source.js';
import { loadFixture } from './helpers/extrinsic-builders.js';
import { mockProvider } from './helpers/mock-provider.js';
import * as refresh from '../lib/stake-refresh.js';
import { STAKE_COPY as SC } from '../lib/stake-plan.js';
import { createStakeCard } from '../lib/stake-card-view.js';
import { sameKey } from '../lib/stake-pick.js';
import { loadPickerData, maxNominationsFrom } from '../lib/stake-picker-view.js';
import { createCapabilitySession } from '../lib/runtime-capabilities.js';
import { escapeHtml } from '../lib/html-escape.js';

// The new module; missing before it is built, so each test fails on its own assertion.
const intro = await import('../lib/stake-intro.js').then((m) => m, () => ({}));

const SCRIPT = readRepo('script.js', import.meta.url);
const HTML = readRepo('index.html', import.meta.url);
const MODAL = HTML.slice(HTML.indexOf('<div id="stake-modal"'), HTML.indexOf('<!-- Payout Rewards Modal -->'));
const PDEX = 10n ** 12n;
const addr = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
const V = (n) => addr(40 + n);
const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setTimeout(r, 1)); };
const deferred = () => { const d = {}; d.promise = new Promise((res, rej) => { d.resolve = res; d.reject = rej; }); return d; };
const lift = (name) => {
    const at = SCRIPT.indexOf(`function ${name}(`);
    assert.ok(at > 0, `script.js has ${name}`);
    return (SCRIPT.slice(Math.max(0, at - 6), at) === 'async ' ? 'async ' : '') + bodyOf(SCRIPT, name) + '\n';
};

// ── the validator snapshot ──
const APRS = [20, 19.5, 19, 18.5, 18, 17.5, 17, 16.5, 16, 15.5, 15, 14.5];
const val = (n, apr, over = {}) => ({ address: V(n), name: `Validator ${n}`, active: true, commission: 5, blocked: false, selfStake: 1000, totalStake: 50000,
    exposurePages: 1, exposureNominators: 20, backers: 20, identity: { hasIdentity: false, verified: false, parent: null }, slashEras: [],
    commissionHistory: { raisedRecently: false, pendingRaise: false },
    perf: { 28: { status: 'ok', apr, erasUsed: 28, electedEras: 28, missedEras: 0, reliability: 100 } }, ...over });
const listOf = (aprs, over = {}) => aprs.map((apr, i) => val(i + 1, apr, over[i + 1] || {}));
const choice = (validators = listOf(APRS), over = {}) => ({ validators, activeEra: 500, maxNominations: 16, exposurePageSize: 256, ...over });

// ── the node ──
const codec = (v) => ({ toString: () => String(v) });
const CONSTS = { staking: { bondingDuration: 28, sessionsPerEra: 6 }, babe: { epochDuration: 1200, expectedBlockTime: 12000 } };
// A bond is a value, an Error (the read fails), a promise (it answers later) or null (the runtime has no such entry).
function fakeApi({ nominator = 0n, validator = 100n * PDEX, consts = CONSTS } = {}) {
    const reads = [];
    const read = (name, v) => async () => { reads.push(name); const x = await v; if (x instanceof Error) throw x; return codec(x); };
    const staking = {};
    if (nominator !== null) staking.minNominatorBond = read('nominator', nominator);
    if (validator !== null) staking.minValidatorBond = read('validator', validator);
    const wrap = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null).map(([k, v]) => [k, codec(v)]));
    return { reads, isConnected: true, on() {}, query: { staking }, consts: { staking: wrap(consts.staking || {}), babe: wrap(consts.babe || {}) },
        genesisHash: codec('0x3920bcb4960a1eef5580cd5367ff3f430eef052774f78468852f7b9cb39f8a3c'), runtimeMetadata: { asLatest: { pallets: [] } },
        runtimeVersion: { specName: codec('node'), specVersion: { toNumber: () => 394, toString: () => '394' }, transactionVersion: codec(3) } };
}

// ── the page ──
const tabs = [];
afterEach(() => { while (tabs.length) { try { tabs.pop().close(); } catch (e) { /* closed */ } } });
// list: what /api/staking/validator-choice answers, visit by visit (the last one repeats): an object, an Error or a promise.
async function page({ list = choice(), api = fakeApi(), intent = 'stake', path = '/stake', over = {} } = {}) {
    const tab = openTab(makeProfile({ extensions: [] }), { path });
    tabs.push(tab);
    const queue = Array.isArray(list) ? list.slice() : [list];
    const calls = [];
    const otherFetch = tab.ctx.fetch;
    const session = createCapabilitySession();
    Object.assign(tab.ctx, refresh, intro, { loadPickerData, maxNominationsFrom, capabilitySession: session, Math, Number, Date,
        fetch: async (url, init) => {
            if (!/^\/api\/(staking\/validator-choice|validators)/.test(String(url))) return otherFetch(url, init);
            calls.push(String(url));
            const next = await (String(url).startsWith('/api/validators') ? { validators: [] } : queue.length > 1 ? queue.shift() : queue[0]);
            if (next instanceof Error) throw next;
            return { ok: true, status: 200, json: async () => next };
        },
        setNodeConnectedStatus() {}, runLiveRuntimeCheck() {}, watchRuntimeVersion() {}, renewStakeFee() {}, fetchNetworkStats() {}, subscribeNewBlocks() {}, runAssetFeeSelfCheck() {},
        knownResults: { prune() {} }, openStore: { prune() {} }, postAction: { resume() {} }, democracyView: { active: () => false, restart() {} }, spendMotionUI: { refresh() {}, accountChanged() {} }, councilPollTimer: null });
    vm.runInContext('let globalApi = null, chainApiAdopted = false, validatorsCache = null, validatorsCacheAt = 0, stakeQuotaWarned = false; const VALIDATORS_CACHE_TTL = 60 * 1000;\n'
        + ['loadValidatorsForPicker', 'stakeMaxNominations', 'formatDuration', 'adoptChainApi'].map(lift).join(''), tab.ctx);
    Object.assign(tab.ctx, over);
    const p = { tab, root: tab.root, calls, session, adopt: (a) => tab.fn('adoptChainApi')(a), arm: (v) => tab.fn(`walletEntryIntent = ${JSON.stringify(v)}`),
        note: () => tab.root.querySelector('#stake-intent-note'),
        // The lines a person sees, in order: [id, text].
        lines: () => Array.from(tab.root.querySelectorAll('#stake-intent-note [data-sc]')).filter(el => !el.closest('[hidden]')).map(el => [el.getAttribute('data-sc'), text(el)]),
        ids: () => p.lines().map(l => l[0]), get: (id) => (p.lines().find(l => l[0] === id) || [])[1] ?? null };
    if (api) p.adopt(api);
    p.arm(intent);
    await tab.visit(path);
    await flush();
    return p;
}
const ALWAYS = ['SC-150s', 'SC-15', 'SC-120'];
const ALL = ['SC-150s', 'SC-20', 'SC-21', 'SC-22b', 'SC-123', 'SC-82', 'SC-15', 'SC-120'];
const without = (...ids) => ALL.filter(x => !ids.includes(x));

describe('/stake with no wallet: the block above the chooser', () => {
    test('every fact, in the order of the spec, word for word', async () => {
        const p = await page();
        assert.deepEqual(p.lines(), [
            ['SC-150s', 'Stake PDEX and earn rewards'], ['SC-20', 'Past return'], ['SC-21', '16.5% to 20.0% a year'],
            ['SC-22b', 'Last 28 eras, after commission. Not a guarantee.'], ['SC-123', 'Smallest stake: 100 PDEX'], ['SC-82', 'Unstaking takes 28 days.'],
            ['SC-15', 'If a validator you chose is penalised, part of your stake can be cut, even while unstaking.'], ['SC-120', 'Connect a wallet to stake PDEX.']]);
    });
    test('one info panel, directly above the chooser, with no button or link; SC-120 is its last line', async () => {
        const p = await page();
        const note = p.note();
        assert.ok(note, 'the block is there');
        assert.ok(note.classList.contains('ui-panel') && note.classList.contains('is-info') && !note.classList.contains('is-line'), 'a block panel');
        assert.equal(p.root.firstElementChild, note, 'first on the page');
        const chooser = p.root.querySelector('.wallet-option-row');
        assert.ok(chooser && (note.compareDocumentPosition(chooser) & 4), 'above the chooser');
        assert.equal(note.querySelectorAll('button, a, input, summary').length, 0, 'the chooser is the action');
        assert.ok(text(note).endsWith(SC['SC-120']));
        assert.equal(p.root.querySelectorAll('#stake-intent-note').length, 1);
        assert.ok(!/style=|[\u2013\u2014]/.test(note.outerHTML), 'no inline style, no dash');
    });
    test('before any answer: SC-150s, SC-15 and SC-120, at once, and answers that never come change nothing', async () => {
        const never = new Promise(() => {});
        const p = await page({ list: never, api: fakeApi({ nominator: never, validator: never, consts: {} }) });
        assert.deepEqual(p.ids(), ALWAYS);
    });
    test('My Account without the shortcut: no block, and nothing is read for it', async () => {
        const api = fakeApi();
        const p = await page({ api, intent: null, path: '/wallet' });
        assert.equal(p.note(), null);
        assert.ok(p.root.querySelector('.wallet-option-row'), 'the chooser is there');
        assert.deepEqual([p.calls, api.reads], [[], []]);
        p.arm('stake');
        await p.tab.visit('/stake');
        await flush();
        assert.deepEqual(p.ids(), ALL, 'the same tab on /stake has it');
    });
    test('what is drawn is escaped', async () => {
        const p = await page({ over: { formatDuration: () => '<img src=x>2 & 3' } });
        assert.equal(p.get('SC-82'), 'Unstaking takes <img src=x>2 & 3.');
        assert.equal(p.note().querySelector('img'), null);
    });
});

describe('the past return is the figure of the Stake card', () => {
    // A first stake on the REAL card, opened on the same snapshot: the figure in its simple and in its advanced view.
    async function cardFigure(answer) {
        const pick = await loadPickerData(async () => answer);
        const w = new Window({ url: 'https://explorer.test/wallet' });
        try {
            w.document.body.innerHTML = MODAL;
            let rows = [];
            const card = createStakeCard({ root: w.document.getElementById('stake-modal'), esc: escapeHtml, same: sameKey, connected: () => ME, quota: () => maxNominationsFrom(pick.meta, { warn() {} }),
                selection: { get: () => rows, set: (r) => { rows = r; } } });
            const token = card.open({ data: { address: ME, balance: { free: 501, transferable: 500 }, network: { minStake: 100, eraDurationMs: 86_400_000, unbondingMs: 28 * 86_400_000 },
                staking: { totalStaked: 0, activeStaked: 0, nominating: [], ledgerRead: 'ok', controller: null } } });
            card.setSnapshot(pick, token);
            const el = w.document.querySelector('#stake-modal .stake-return-value');
            return el ? [el.getAttribute('data-sc'), text(el)] : null;
        } finally { w.happyDOM.close(); }
    }
    const pageFigure = (p) => p.lines().find(l => l[0] === 'SC-21' || l[0] === 'SC-21b') || null;
    const big = (n) => ({ exposurePages: null, exposureNominators: n, backers: n });
    const cases = {
        'eight of twelve': choice(),
        'a quota under eight': choice(undefined, { maxNominations: 3 }),
        'no quota in the snapshot': choice(undefined, { maxNominations: undefined }),
        'both ends equal: SC-21b': choice(listOf([18, 18, 18])),
        'both ends equal only after rounding: SC-21b': choice(listOf([18.04, 18.01, 17.96])),
        'one validator': choice(listOf([17.3])),
        'the page size of the snapshot decides who fits (512)': choice(listOf(APRS, { 1: big(300) }), { exposurePageSize: 512, pageSize: 256 }),
        'the page size of the snapshot decides who fits (256)': choice(listOf(APRS, { 1: big(300) }), { exposurePageSize: 256, pageSize: 512 }),
        'left out by the rule: inactive, blocked, 100% commission, slashed': choice(listOf([30, 29, 28, 27, 18, 17.7, 16.2], { 1: { active: false }, 2: { blocked: true }, 3: { commission: 100 }, 4: { slashEras: [498] } })),
        'one operator once': choice(listOf(APRS, { 1: { identity: { hasIdentity: true, verified: true, parent: V(1) } }, 2: { identity: { hasIdentity: true, verified: true, parent: V(1) } } }))
    };
    for (const [name, answer] of Object.entries(cases)) {
        test(name, async () => {
            const want = await cardFigure(answer);
            assert.ok(want, 'the card shows a figure on this snapshot');
            assert.deepEqual(pageFigure(await page({ list: answer })), want);
        });
    }
    test('equal ends read "about", as the card says it', async () => {
        assert.deepEqual(pageFigure(await page({ list: choice(listOf([18, 18, 18])) })), ['SC-21b', 'about 18.0% a year']);
    });
    const none = {
        'the list fails': new Error('offline'), 'the snapshot is not built yet': { status: 'Initializing', validators: [] }, 'an answer that is no list': 'x',
        'no validator has history': choice(listOf(APRS).map(v => ({ ...v, perf: {} }))), 'the rule picks none': choice(listOf(APRS).map(v => ({ ...v, blocked: true })))
    };
    for (const [name, answer] of Object.entries(none)) {
        test(`${name}: no return line, the rest stays`, async () => {
            assert.deepEqual((await page({ list: answer })).ids(), without('SC-20', 'SC-21', 'SC-22b'));
        });
    }
    test('the list fails and there is no node: SC-150s, SC-15 and SC-120 still show', async () => {
        assert.deepEqual((await page({ list: new Error('offline'), api: null })).ids(), ALWAYS);
    });
});

describe('the smallest stake: the larger of the two bonds, from planck', () => {
    const shows = { 'the validator bond is larger': [{ nominator: 0n, validator: 100n * PDEX }, '100'], 'the nominator bond is larger': [{ nominator: 250n * PDEX, validator: 100n * PDEX }, '250'],
        'the validator bond is zero': [{ nominator: 5n * PDEX, validator: 0n }, '5'], 'grouped, with its decimals': [{ validator: 1234n * PDEX + PDEX / 2n }, '1,234.5'],
        'exact beyond a float': [{ validator: 12345678n * PDEX + 1n }, '12,345,678.000000000001'] };
    for (const [name, [bonds, want]] of Object.entries(shows)) {
        test(name, async () => { assert.equal((await page({ api: fakeApi(bonds) })).get('SC-123'), `Smallest stake: ${want} PDEX`); });
    }
    const never = new Promise(() => {});
    const out = { 'both are zero': { nominator: 0n, validator: 0n }, 'the nominator bond fails': { nominator: new Error('no'), validator: 100n * PDEX }, 'the validator bond fails': { nominator: 5n * PDEX, validator: new Error('no') },
        'the runtime has no validator bond': { nominator: 5n * PDEX, validator: null }, 'the validator bond never answers': { nominator: 5n * PDEX, validator: never }, 'a value that is no amount': { nominator: 5n * PDEX, validator: '' } };
    for (const [name, bonds] of Object.entries(out)) {
        test(`${name}: no such line, the rest stays`, async () => { assert.deepEqual((await page({ api: fakeApi(bonds) })).ids(), without('SC-123')); });
    }
});

describe('the unstaking time: from the live constants', () => {
    const put = (pallet, name, v) => ({ ...CONSTS, [pallet]: { ...CONSTS[pallet], [name]: v } });
    test('the words of the card: hours under two days, days from there', async () => {
        assert.equal((await page({ api: fakeApi({ consts: put('staking', 'bondingDuration', 1) }) })).get('SC-82'), 'Unstaking takes 24 hours.');
        assert.equal((await page({ api: fakeApi({ consts: put('babe', 'expectedBlockTime', 6000) }) })).get('SC-82'), 'Unstaking takes 14 days.');
    });
    for (const [pallet, name] of [['staking', 'bondingDuration'], ['staking', 'sessionsPerEra'], ['babe', 'epochDuration'], ['babe', 'expectedBlockTime']]) {
        for (const [how, v] of [['missing', null], ['zero', 0], ['no number', 'x']]) {
            test(`${name} ${how}: no such line, the rest stays`, async () => { assert.deepEqual((await page({ api: fakeApi({ consts: put(pallet, name, v) }) })).ids(), without('SC-82')); });
        }
    }
});

describe('the names exist in the runtime of mainnet', () => {
    let api;
    const bonds = {};
    before(async () => {
        const fx = loadFixture('metadata-mainnet-394.json');
        const le = (v) => '0x' + Buffer.from(Array.from({ length: 16 }, (_, i) => Number((v >> BigInt(8 * i)) & 255n))).toString('hex');
        const at = (key) => (bonds[key] === undefined ? null : le(bonds[key]));
        const mock = mockProvider({ metadataHex: fx.metadata, specVersion: fx.specVersion, specName: fx.specName, transactionVersion: fx.transactionVersion,
            extra: { state_getStorage: ([key]) => at(key), state_queryStorageAt: ([keys]) => [{ block: '0x' + '11'.repeat(32), changes: keys.map(k => [k, at(k)]) }] } });
        api = await ApiPromise.create({ provider: mock.provider, noInitWarn: true });
        bonds[api.query.staking.minNominatorBond.key()] = 7n * PDEX;
        bonds[api.query.staking.minValidatorBond.key()] = 100n * PDEX;
    });
    after(async () => { await api?.disconnect(); });
    test('both bonds and the four constants are read from a real api', async () => {
        assert.equal(typeof intro.readSmallestStake, 'function', 'lib/stake-intro.js readSmallestStake');
        assert.equal(await intro.readSmallestStake(api), 100n * PDEX);
        const c = api.consts, want = [c.staking.bondingDuration, c.staking.sessionsPerEra, c.babe.epochDuration, c.babe.expectedBlockTime].reduce((a, x) => a * Number(x.toString()), 1);
        assert.ok(want > 0);
        assert.equal(intro.unstakingMs(api), want);
    });
});

describe('late answers', () => {
    test('the node connects after the page is drawn: the two chain facts appear, in place, and the focus stays', async () => {
        const p = await page({ api: null });
        assert.deepEqual(p.ids(), without('SC-123', 'SC-82'));
        const row = p.root.querySelector('.wallet-option-row'), note = p.note();
        row.focus();
        p.adopt(fakeApi());
        await flush();
        assert.deepEqual(p.ids(), ALL);
        assert.equal(p.note(), note, 'the same block');
        assert.equal(p.root.ownerDocument.activeElement, row, 'the focus did not move');
    });
    test('a read lost with the connection is made again when the node is back, and drawn once', async () => {
        const never = new Promise(() => {});
        const api = fakeApi({ validator: never });
        const p = await page({ api });
        assert.deepEqual(p.ids(), without('SC-123'));
        api.query.staking.minValidatorBond = async () => codec(100n * PDEX);
        p.session.observeVersion(api.runtimeVersion);   // what script.js does on every reconnect
        await flush();
        assert.deepEqual(p.ids(), ALL);
        p.session.observeVersion(api.runtimeVersion);
        await flush();
        assert.deepEqual(p.ids(), ALL, 'nothing twice');
    });
    test('a node that is not mainnet, or whose runtime changed, is not read', async () => {
        const other = { ...fakeApi(), genesisHash: codec('0x' + '11'.repeat(32)) };
        assert.deepEqual((await page({ api: other })).ids(), without('SC-123', 'SC-82'));
        assert.deepEqual(other.reads, []);
    });
    const hold = () => { const list = deferred(), bond = deferred(); return { list, bond, opts: { list: list.promise, api: fakeApi({ validator: bond.promise }) }, answer: async () => { list.resolve(choice()); bond.resolve(100n * PDEX); await flush(); } }; };
    test('the page was left before the answers: nothing is painted, and a node that connects later is not read', async () => {
        const h = hold();
        const p = await page(h.opts);
        const note = p.note(), was = note && note.outerHTML;
        assert.ok(note, 'the block is there');
        p.tab.ctx.pageScope.leave();   // the router leaves the page
        await h.answer();
        assert.equal(note.outerHTML, was);
        const q = await page({ api: null });
        assert.ok(q.note());
        q.tab.ctx.pageScope.leave();
        const late = fakeApi();
        q.adopt(late);
        await flush();
        assert.deepEqual(late.reads, []);
        assert.deepEqual(q.ids(), without('SC-123', 'SC-82'));
    });
    test('the block was replaced by an account before the answers: nothing is painted', async () => {
        const h = hold();
        const p = await page(h.opts);
        const note = p.note(), was = note && note.outerHTML;
        assert.ok(note, 'the block is there');
        p.tab.fn('selectWallet')(ME, 'polkadot-js');
        await flush();
        assert.equal(p.note(), null, 'the account took its place');
        const page2 = p.root.innerHTML;
        await h.answer();
        assert.equal(p.root.innerHTML, page2);
        assert.equal(note.outerHTML, was);
    });
    for (const leave of [true, false]) {
        test(`a second visit${leave ? '' : ' drawn over the first'}: the first visit's answers stay out of its block`, async () => {
            const first = deferred(), second = deferred();
            const p = await page({ list: [first.promise, second.promise], api: null });
            const one = p.note();
            assert.ok(one, 'the block is there');
            if (leave) p.tab.ctx.pageScope.leave();
            p.arm('stake');
            await p.tab.visit('/stake');
            const two = p.note();
            assert.notEqual(two, one);
            first.resolve(choice(listOf([11, 10])));
            await flush();
            assert.deepEqual(p.ids(), ALWAYS, 'the second visit still waits for its own answer');
            second.resolve(choice());
            await flush();
            assert.equal(p.get('SC-21'), '16.5% to 20.0% a year');
        });
    }
});

describe('what the block leaves behind', () => {
    test('a list the server has not built yet is not kept: the card opened next asks again and gets the full one', async () => {
        const p = await page({ list: [{ status: 'Initializing' }, choice()] });
        assert.equal(p.get('SC-21'), null, 'no figure from the short list');
        const next = await p.tab.fn('loadValidatorsForPicker()');
        assert.equal(next.meta.full, true);
        const asked = p.calls.length;
        await p.tab.fn('loadValidatorsForPicker()');
        assert.equal(p.calls.length, asked, 'the full list is kept');
    });
    test('no past return from a list that is not full, whatever its rows say', () => {
        const full = { validators: listOf(APRS), meta: { ...choice(), full: true } };
        const opts = { quota: 16, same: sameKey };
        assert.ok(intro.firstStakeReturn(full, opts));
        assert.equal(intro.firstStakeReturn({ ...full, meta: { ...full.meta, full: false } }, opts), null);
    });
    test('a runtime without one of the bonds: no amount, and a failing read of the other is handled', async () => {
        const seen = [];
        const on = (e) => seen.push(e.message);
        process.on('unhandledRejection', on);
        try {
            assert.equal(await intro.readSmallestStake(fakeApi({ validator: null, nominator: new Error('lost') })), null);
            assert.equal(await intro.readSmallestStake(fakeApi({ nominator: null, validator: new Error('lost') })), null);
            await flush();
        } finally { process.off('unhandledRejection', on); }
        assert.deepEqual(seen, []);
    });
    test('leaving the page ends the subscription to the node', () => {
        const w = new Window();
        let watching = 0;
        const stop = intro.mountStakeIntro(w.document.body, { load: () => new Promise(() => {}), quota: () => 16, api: () => null, same: sameKey, duration: String, esc: escapeHtml,
            watch: () => { watching++; return () => { watching--; }; } });
        assert.equal(watching, 1);
        stop();
        assert.equal(watching, 0);
        w.happyDOM.close();
    });
});

describe('around the block', () => {
    test('SC-121, the read-only callout, is as it was', () => {
        assert.equal(refresh.stakeIntentNoteHtml('SC-121', escapeHtml), '<p class="ui-panel is-info is-line" id="stake-intent-note"><i class="bx bx-info-circle" aria-hidden="true"></i><span class="ui-panel-body">'
            + '<span data-sc="SC-121">This account is open read-only, so it cannot stake from here. Connect its wallet to stake.</span></span></p>');
    });
    test('it shows a limit and a return: AGENTS.md lists its file as MONEY', () => {
        assert.match(readRepo('AGENTS.md', import.meta.url).replace(/\s+/g, ' '), /Staking and validator actions:\*\*[^*]*`lib\/stake-intro\.js`/);
    });
    test('its styles: no pink, no green, nothing under 12 px', () => {
        const rules = readRepo('styles.css', import.meta.url).split('\n').filter(l => l.includes('.stake-start')).join('\n');
        assert.ok(rules, 'styles.css has .stake-start rules');
        assert.doesNotMatch(rules, /--brand|--accent-green|--success|#[0-9a-f]{3,8}\b/i);
        for (const m of rules.matchAll(/font-size:\s*([\d.]+)(rem|px)/g)) assert.ok(Number(m[1]) * (m[2] === 'rem' ? 16 : 1) >= 12, m[0]);
    });
});
