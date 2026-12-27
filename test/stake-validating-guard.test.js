// S12 package A, rule V6 in the card (design 2026-11-27-nominate-more-and-my-stashes.md, section 2.3 V6, finding F1;
// CTO rulings of 2026-11-27: the read is made only for an account that already has a stake, no server field). On this
// runtime staking.nominate takes the stash out of Staking.Validators, so the Stake card must never sign a nominate
// from a stash that validates: the card reads Staking.Validators for the stash when it opens (plan time) and again at
// the press (the stash may have become a validator after the card opened); true or a failed read signs nothing.
// Also the singular summaries SC-30s and SC-30bs in Simple (finding F3).
//
// The REAL page code runs as in test/stake-card-simple.test.js: the stake modal markup from index.html, the REAL
// openStakeModal, submitStakeTx and submitSignedTx lifted from script.js into a wallet-world tab, the card of
// lib/stake-card-view.js, and a REAL ApiPromise from the mainnet 394 metadata whose only storage answer is the stored
// size of Staking.Validators (state_getStorageSize), set per test. buildStakeTx is counted on the press path, so
// "nothing built" is observed, not inferred. Addresses are filler bytes at prefix 88 and belong to no one.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { encodeAddress, decodeAddress } from '@polkadot/util-crypto';
import { ApiPromise } from '@polkadot/api';
import { makeProfile, openTab, fakeExtension, A as ME } from './helpers/wallet-world.js';
import { bodyOf } from './helpers/source.js';
import { loadFixture } from './helpers/extrinsic-builders.js';
import { mockProvider } from './helpers/mock-provider.js';
import * as stakePlan from '../lib/stake-plan.js';
import * as stakeCardView from '../lib/stake-card-view.js';
import { holdingDialog, wireCloseControls } from '../lib/close-control.js';
import { FEE_MARGIN } from '../lib/fee-preflight.js';
import { pdexToPlanck } from '../lib/wallet-safety.js';
import { createStakePicker, loadPickerData, maxNominationsFrom } from '../lib/stake-picker-view.js';
import { payeeOf } from '../lib/validator-manage.js';

const SCRIPT = readFileSync(new URL('../script.js', import.meta.url), 'utf8');
const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const MODAL = HTML.slice(HTML.indexOf('<div id="stake-modal"'), HTML.indexOf('<!-- Payout Rewards Modal -->'));
const addr = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 1)); };
const V = (n) => addr(40 + n);
const LETTER = (n) => String.fromCharCode(64 + n);
const NM21 = 'This account is a validator. Choosing validators from it would stop it validating, so it is not done here.';
const SC109B = 'The explorer cannot confirm yet what this account has staked, so nothing is signed from here. Close this card and open it again in a minute.';

const LIFT = ['openStakeModal', 'loadStakeChoice', 'stakeCardView', 'submitStakeTx', 'fillStakeMax', 'submitSignedTx', 'showStakeError', 'clearStakeError',
    'stakeMaxNominations', 'renderStakeSelected', 'renderStakeValidatorList', 'stakePickerView', 'addStakeValidator',
    'getStakeableBalance', 'batchTx', 'buildBondOrExtra', 'formatDuration'];
const lift = (name) => { const at = SCRIPT.indexOf(`function ${name}(`); if (at === -1) return ''; return (SCRIPT.slice(Math.max(0, at - 6), at) === 'async ' ? 'async ' : '') + bodyOf(SCRIPT, name) + '\n'; };

// The chain: the stored size of Staking.Validators for any stash (0: absent; above 0: it validates; an Error: the read fails).
const chain = { size: 0 };
let api, mock;
before(async () => {
    const fx = loadFixture('metadata-mainnet-394.json');
    mock = mockProvider({ metadataHex: fx.metadata, specVersion: fx.specVersion, specName: fx.specName, transactionVersion: fx.transactionVersion,
        extra: { state_getStorageSize: () => { if (chain.size instanceof Error) throw chain.size; return chain.size; } } });
    api = await ApiPromise.create({ provider: mock.provider, noInitWarn: true });
});
after(async () => { await api?.disconnect(); });
const sizeReads = () => mock.calls.filter(c => c.method === 'state_getStorageSize').length;
const decode = (tx) => api.registry.createType('Call', tx.method.toHex());
const name = (c) => `${c.section}.${c.method}`;
const ss58 = (x) => encodeAddress(decodeAddress(x.toString()), 88);
const signedCalls = (c, i = 0) => { const top = decode(c.sent[i].tx); return name(top) === 'utility.batchAll' ? top.args[0] : [top]; };

const ERA = 500;
const APRS = [20, 19.5, 19, 18.5, 18, 17.5, 17, 16.5, 16, 15.5, 15, 14.5];
const val = (n, apr, over = {}) => ({ address: V(n), name: `Validator ${LETTER(n)}`, active: true, commission: 5, blocked: false, selfStake: 1000, totalStake: 50000,
    exposurePages: 1, exposureNominators: 20, backers: 20, identity: { hasIdentity: false, verified: false, parent: null }, slashEras: [],
    commissionHistory: { raisedRecently: false, pendingRaise: false },
    perf: { 28: { status: 'ok', apr, erasUsed: 28, electedEras: 28, missedEras: 0, reliability: 100 } }, ...over });
const fullList = (over = {}) => APRS.map((apr, i) => val(i + 1, apr, over[i + 1] || {}));
const snapshotOf = (list) => loadPickerData(async (url) => (url.endsWith('validator-choice')
    ? { validators: list, activeEra: ERA, maxNominations: 16, exposurePageSize: 256 }
    : { validators: list.map(v => ({ address: v.address, name: v.name, commission: v.commission, totalStake: v.totalStake })), commissionHistoryEra: ERA }));

const NETWORK = { minStake: 100, eraDurationMs: 86_400_000, unbondingMs: 28 * 86_400_000 };
const firstTimer = () => ({ address: ME, balance: { free: 501, transferable: 500 },
    staking: { totalStaked: 0, activeStaked: 0, nominating: [], ledgerRead: 'ok', controller: null }, network: NETWORK });
const staker = (nominating = [1, 2]) => ({ address: ME, balance: { free: 1000, transferable: 500 },
    staking: { totalStaked: 200, activeStaked: 200, nominating: nominating.map(n => ({ address: V(n), name: `Validator ${LETTER(n)}` })), ledgerRead: 'ok', controller: ME },
    network: NETWORK });

async function card({ data, keep, snapshot, storage = null }) {
    const ext = fakeExtension('polkadot-js', [{ address: ME, name: 'One' }]);
    const profile = makeProfile({ extensions: [ext] });
    profile.local.setItem('pdex_wallet_address', ME);
    profile.local.setItem('pdex_wallet_source', 'polkadot-js');
    if (storage) for (const [k, v] of Object.entries(storage)) profile.local.setItem(k, v);
    const tab = openTab(profile, { path: '/wallet/' + data.address });
    const doc = tab.root.ownerDocument;
    doc.body.insertAdjacentHTML('beforeend', MODAL);
    tab.ctx.window.localStorage = profile.local;
    const snap = snapshot || await snapshotOf(fullList());
    const sent = [];
    let builds = 0;
    Object.assign(tab.ctx, stakePlan, stakeCardView, {
        FEE_MARGIN, pdexToPlanck, maxNominationsFrom, createStakePicker, payeeOf, Math, Number, parseFloat, BigInt,
        stakingFormatPDEX: (n) => Number(n || 0).toFixed(4), stakingFormatNumber: (n) => String(n), showTxNotice: () => {},
        currentWalletData: data, stakeSelected: new Map(), stakeValidators: [], stakePicker: null, stakeCard: null,
        stakeRefresh: { tracked: () => null, opened: () => {} },
        validatorsCache: null, validatorsCacheAt: 0, VALIDATORS_CACHE_TTL: 60_000, stakeQuotaWarned: false,
        loadValidatorsForPicker: async () => { tab.ctx.validatorsCache = snap; return snap; },
        readStakePayee: async () => ({ kind: 'staked', account: '' }),
        refreshWalletDashboardFor: () => {},
        globalApi: api, liveRuntimeError: () => null,
        multisigStore: { find: () => null }, multisigUI: { review: async () => {} },
        showTxStatus: () => ({ stage: 'failed' }),
        postAction: { observe: () => ({ stage: (f) => f, show: (f) => f }) },
        trackSignedTx: (o) => ({ start() {}, buildFailed() {}, send: async (tx, who) => { sent.push({ tx, who, action: o.action }); } })
    });
    // The press path's builder, counted (the card's own Call details use their import, not this one).
    tab.ctx.buildStakeTx = (...a) => { builds++; return stakePlan.buildStakeTx(...a); };
    vm.runInContext(LIFT.map(lift).join(''), tab.ctx);
    await tab.fn('openStakeModal')(keep);
    await flush();
    const q = (s) => doc.querySelector('#stake-modal ' + s);
    const shown = (el) => { for (let e = el; e; e = e.parentElement) { if (e.hidden || (e.style && e.style.display === 'none')) return false; if (e.tagName === 'DETAILS' && !e.open && el !== e && !el.closest('summary')) return false; } return !!el; };
    const sc = (id) => Array.from(doc.querySelectorAll(`#stake-modal [data-sc="${id}"]`)).filter(shown).map(e => e.textContent.replace(/\s+/g, ' ').trim()).join(' | ');
    const primary = () => doc.getElementById('submit-stake-tx-btn');
    const reason = () => { const r = doc.getElementById('stake-primary-reason'); return r && !r.hidden ? r.textContent : ''; };
    const type = async (v) => { const i = doc.getElementById('stake-amount-input'); i.value = v; i.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true })); await flush(); };
    const click = async (sel) => { const el = q(sel); assert.ok(el, `no ${sel} in the card`); el.click(); await flush(); };
    const submit = async () => { await tab.fn('submitStakeTx')(); await flush(); };
    return { tab, doc, q, sc, primary, reason, type, click, submit, sent, builds: () => builds, close: () => tab.close() };
}

describe('rule V6 at plan time: the card reads Staking.Validators for the stash when it opens', () => {
    test('a validator stash with no validators chosen (state 8): the rule\'s picks are not signable, NM-21 says why, nothing is built or signed', async () => {
        chain.size = 2;
        const c = await card({ data: staker([]) });
        assert.equal(c.primary().disabled, true, 'the primary is inactive');
        assert.equal(c.reason(), NM21);
        await c.submit();
        assert.equal(c.builds(), 0, 'nothing built');
        assert.equal(c.sent.length, 0, 'nothing signed');
        c.close();
    });
    test('the same card on a stash that does not validate signs nominate as before', async () => {
        chain.size = 0;
        const c = await card({ data: staker([]) });
        assert.equal(c.primary().disabled, false);
        await c.submit();
        assert.deepEqual(signedCalls(c).map(name), ['staking.nominate']);
        c.close();
    });
    test('"Change validators" with a keep list on a validator stash: refused with NM-21', async () => {
        chain.size = 2;
        const c = await card({ data: staker([1, 2, 3]), keep: [V(1), V(2)] });
        assert.equal(c.primary().disabled, true);
        assert.equal(c.reason(), NM21);
        await c.submit();
        assert.equal(c.builds(), 0);
        assert.equal(c.sent.length, 0);
        c.close();
    });
    test('the read fails: treated as refused with SC-109b, nothing built or signed', async () => {
        chain.size = new Error('storage read failed');
        const c = await card({ data: staker([]) });
        assert.equal(c.primary().disabled, true);
        assert.equal(c.reason(), SC109B);
        await c.submit();
        assert.equal(c.builds(), 0);
        assert.equal(c.sent.length, 0);
        c.close();
    });
    test('adding PDEX alone to a validator\'s bond is not a nominate and signs as before', async () => {
        chain.size = 2;
        const c = await card({ data: staker([1, 2]) });
        await c.type('10');
        assert.equal(c.primary().disabled, false);
        const reads = sizeReads();
        await c.submit();
        assert.deepEqual(signedCalls(c).map(name), ['staking.bondExtra']);
        assert.equal(sizeReads(), reads, 'no nominate, so no read at the press');
        c.close();
    });
});

describe('rule V6 at the press: read again, fresh, before anything is built', () => {
    test('the stash became a validator after the card opened: nothing is built or signed, NM-21 under the primary', async () => {
        chain.size = 0;
        const c = await card({ data: staker([]) });
        assert.equal(c.primary().disabled, false, 'signable when the card opened');
        const reads = sizeReads();
        chain.size = 2;
        await c.submit();
        assert.equal(sizeReads(), reads + 1, 'one fresh read at the press');
        assert.equal(c.builds(), 0, 'nothing built');
        assert.equal(c.sent.length, 0, 'nothing signed');
        assert.equal(c.primary().disabled, true);
        assert.equal(c.reason(), NM21);
        c.close();
    });
    test('the read at the press fails: nothing is built or signed, SC-109b', async () => {
        chain.size = 0;
        const c = await card({ data: staker([1, 2, 3]), keep: [V(1), V(2)] });
        assert.equal(c.primary().disabled, false);
        chain.size = new Error('storage read failed');
        await c.submit();
        assert.equal(c.builds(), 0);
        assert.equal(c.sent.length, 0);
        assert.equal(c.reason(), SC109B);
        c.close();
    });
    test('the read at the press says "not validating": the plan on screen is signed, exactly', async () => {
        chain.size = 0;
        const c = await card({ data: staker([1, 2, 3]), keep: [V(1), V(2)] });
        const reads = sizeReads();
        await c.submit();
        assert.equal(sizeReads(), reads + 1);
        assert.equal(c.builds(), 1);
        assert.deepEqual(signedCalls(c).map(name), ['staking.nominate']);
        assert.ok(signedCalls(c)[0].args[0].map(ss58).includes(V(1)));
        c.close();
    });
});

describe('a first stake makes no Staking.Validators read (CTO ruling 2)', () => {
    test('open, type, sign: no read at open and none at the press', async () => {
        chain.size = 2;   // were it read, it would refuse: the account has no stake, so it cannot be a validator
        const before = sizeReads();
        const c = await card({ data: firstTimer() });
        await c.type('150');
        assert.equal(c.primary().disabled, false);
        await c.submit();
        assert.equal(sizeReads(), before, 'no read');
        assert.deepEqual(signedCalls(c).map(name), ['staking.bond', 'staking.nominate']);
        c.close();
    });
});

describe('the singular summaries in Simple (finding F3)', () => {
    test('one validator chosen by the rule: SC-30s', async () => {
        chain.size = 0;
        const over = {};
        for (let n = 2; n <= 12; n++) over[n] = { active: false };
        const c = await card({ data: firstTimer(), snapshot: await snapshotOf(fullList(over)) });
        assert.equal(c.sc('SC-30s'), '1 validator chosen for you');
        assert.equal(c.sc('SC-30'), '');
        c.close();
    });
    test('one validator chosen by you: SC-30bs', async () => {
        chain.size = 0;
        const c = await card({ data: staker([1, 2]), storage: { pdex_stake_view_v1: 'advanced' } });
        await c.click(`#stake-selected-list .stake-validator-item[data-addr="${V(2)}"] .stake-val-remove`);
        await c.click('#stake-view-simple');
        assert.equal(c.sc('SC-30bs'), '1 validator chosen by you');
        assert.equal(c.sc('SC-30b'), '');
        c.close();
    });
});

// S12 small item (CTO, 28 Nov): the NM-21 refusal leaves a validator nowhere to go when what it wanted was more bond, and the
// stake card cannot add bond to a validating stash. Under the refusal, one link to the manage panel's Bond more on the
// validator's own page (/validate follows the wallet; ?manage=bondExtra opens that form, lib/validator-status-view.js).
// The refusal text itself is unchanged.
describe('S12 the NM-21 refusal points to Bond more on the validator page', () => {
    const LINK = "To add PDEX to this validator's bond, use Bond more on your validator page.";
    test('under NM-21: one link to /validate?manage=bondExtra; pressing it closes the card', async () => {
        chain.size = 2;
        const c = await card({ data: staker([]) });
        assert.equal(c.reason(), NM21, 'the refusal is unchanged');
        const a = c.q('#stake-primary-fix a');
        assert.ok(a, 'the link under the refusal');
        assert.equal(a.textContent.trim(), LINK);
        assert.equal(stakePlan.STAKE_COPY['NM-21l'], LINK, 'the words live in STAKE_COPY (S12 review)');
        assert.equal(a.getAttribute('href'), '/validate?manage=bondExtra');
        assert.equal(a.getAttribute('data-spa-link'), 'true');
        assert.equal(a.getAttribute('data-sc'), 'NM-21l');
        assert.ok(!/[\u2013\u2014!]/.test(LINK));
        a.click();
        await flush();
        assert.equal(c.doc.getElementById('stake-modal').style.display, 'none', 'the card closes so the page underneath is seen');
        c.close();
    });
    test('no link when the stash does not validate', async () => {
        chain.size = 0;
        const c = await card({ data: staker([]) });
        const f = c.q('#stake-primary-fix');
        assert.ok(!f || f.hidden || !f.querySelector('a'));
        c.close();
    });
});

// Issue #293: the two reads at the press have a limit of 15 s each, and a press that was stopped changes nothing any more.
describe('the press as a signing attempt', () => {
    const LATE = [], real = globalThis.setTimeout;
    before(() => { globalThis.setTimeout = (f, ms, ...rest) => (ms === 15000 ? (LATE.push(f), 0) : real(f, ms, ...rest)); });
    after(() => { globalThis.setTimeout = real; });
    const defer = () => { const d = {}; d.promise = new Promise((r) => { d.resolve = r; }); return d; };
    async function pressed(data) {
        chain.size = 0; LATE.length = 0;
        const c = await card({ data }), modal = c.doc.getElementById('stake-modal');
        const handler = holdingDialog(modal, c.tab.fn('submitStakeTx'), (stopped) => (stopped ? c.tab.ctx.stakeCard.letGo() : c.tab.ctx.stakeCard.render()));
        const press = () => { handler({ currentTarget: c.primary() }); };
        const timeUp = async () => { assert.ok(LATE.length, 'the read has no limit'); LATE.pop()(); await flush(); };
        return Object.assign(c, { modal, press, timeUp, body: modal.querySelector('.stake-modal-body') });
    }
    const inert = (c) => !!c.modal.querySelector('#stake-sign').hasAttribute('inert') || c.body.getAttribute('aria-busy') === 'true';

    test('the stash read never answers: Checking…, then SC-109b, nothing built or signed; a late answer changes nothing', async () => {
        const c = await pressed(staker([])), read = defer();
        const label = c.primary().textContent;
        chain.size = read.promise;
        c.press(); await flush();
        assert.deepEqual([c.primary().disabled, c.primary().getAttribute('aria-busy'), c.primary().textContent.trim()], [true, 'true', 'Checking…'], 'the card drew over the busy button');
        await c.timeUp();
        assert.deepEqual([c.primary().getAttribute('aria-busy'), c.primary().textContent, c.reason(), inert(c)], [null, label, SC109B, false]);
        read.resolve(0); await flush();
        assert.deepEqual([c.builds(), c.sent.length, c.reason()], [0, 0, SC109B]);
        c.close();
    });
    test('the validator list never answers: it counts as a list that failed to load, and signing goes on', async () => {
        const c = await pressed(staker([]));
        c.tab.ctx.loadValidatorsForPicker = () => new Promise(() => {});
        c.press(); await flush();
        assert.equal(c.sent.length, 0);
        await c.timeUp();
        assert.deepEqual(signedCalls(c).map(name), ['staking.nominate']);
        c.close();
    });
    test('stopped while the list is read: the card is free at once, and the old answer does not touch the next press', async () => {
        const c = await pressed(staker([])), first = defer(), second = defer();
        const said = [];
        wireCloseControls(c.doc, { getDepth: () => 0, setDepth() {}, back() {}, navigate() {}, confirmFn: () => false, notice: (m) => said.push(m) });
        const amount = c.doc.getElementById('stake-amount-input'); amount.value = '10'; amount.dispatchEvent(new c.doc.defaultView.Event('input', { bubbles: true })); await flush();
        const list = c.tab.ctx.validatorsCache, closedList = { ...list, validators: list.validators.map((v) => ({ ...v, active: false })) };
        c.tab.ctx.loadValidatorsForPicker = () => first.promise; c.press(); await flush();
        assert.equal(inert(c), true);
        c.doc.getElementById('close-stake-modal').click();
        assert.deepEqual([inert(c), c.primary().disabled, c.primary().getAttribute('aria-busy'), amount.disabled], [false, false, null, false]);
        c.tab.ctx.loadValidatorsForPicker = () => second.promise; c.press(); await flush();
        first.resolve(closedList); await flush();
        assert.deepEqual([inert(c), c.primary().getAttribute('aria-busy'), c.sent.length], [true, 'true', 0], 'the old press let go of the new one');
        second.resolve(list); await flush();
        assert.equal(c.sent.length, 1);
        assert.deepEqual([c.modal.style.display, said], ['flex', []]);
        c.close();
    });
});
