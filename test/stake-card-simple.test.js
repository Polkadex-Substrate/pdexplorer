// The Stake PDEX card's simple view (WP2 of design 2026-11-22-stake-card-simple-and-advanced.md,
// sections 2, 3, 4.2, 6, 7, 8, 9; CEO decisions of 2026-11-23: eight picks, no automatic re-pick for an
// existing staker, rewards added to the stake, Max leaves 1.2 PDEX, one atomic batchAll).
//
// Everything here runs the REAL page code: the stake modal markup is sliced out of index.html, the
// REAL openStakeModal, submitStakeTx, fillStakeMax, the picker glue and submitSignedTx are lifted from
// script.js into a wallet-world tab (real wallet session, real signer lookup against a fake
// extension), and the view is lib/stake-card-view.js over real lib/stake-pick.js and lib/stake-plan.js.
// globalApi is a REAL ApiPromise booted from the mainnet 394 metadata; only the transaction watcher is
// a recorder (it keeps the unsigned transaction submitSignedTx hands it). The validator list is a
// snapshot run through the real loadPickerData.
//
// Strings are checked by spec id, verbatim: each element that carries a spec string says which in
// data-sc. Names that do not exist in script.js are skipped when lifting, so the file also runs
// against the code before the change. Addresses are filler bytes at prefix 88; the names are
// "Validator A" to "Validator P". None belongs to anyone.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { encodeAddress, decodeAddress } from '@polkadot/util-crypto';
import { ApiPromise } from '@polkadot/api';
import { makeProfile, openTab, fakeExtension, A as ME, B as SOMEONE } from './helpers/wallet-world.js';
import { bodyOf, stripComments } from './helpers/source.js';
import { loadFixture } from './helpers/extrinsic-builders.js';
import { mockProvider } from './helpers/mock-provider.js';
import * as stakePlan from '../lib/stake-plan.js';
import * as stakeCardView from '../lib/stake-card-view.js';
import { FEE_MARGIN } from '../lib/fee-preflight.js';
import { pdexToPlanck } from '../lib/wallet-safety.js';
import { createStakePicker, loadPickerData, maxNominationsFrom } from '../lib/stake-picker-view.js';
import { payeeOf } from '../lib/validator-manage.js';
import { ERROR_COPY, SIGNING_CAP_MS } from '../lib/tx-status.js';

const SCRIPT = readFileSync(new URL('../script.js', import.meta.url), 'utf8');
const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const MODAL = HTML.slice(HTML.indexOf('<div id="stake-modal"'), HTML.indexOf('<!-- Payout Rewards Modal -->'));
const addr = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
const PDEX = 10n ** 12n;
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 1)); };
const V = (n) => addr(40 + n);
// Fidelity review 2026-11-24, ruling c: the bonded state could not be read.
const SC109B = 'The explorer cannot confirm yet what this account has staked, so nothing is signed from here. Close this card and open it again in a minute.';
const LETTER = (n) => String.fromCharCode(64 + n);

const LIFT = ['openStakeModal', 'loadStakeChoice', 'stakeCardView', 'submitStakeTx', 'fillStakeMax', 'submitSignedTx', 'showStakeError', 'clearStakeError',
    'stakeMaxNominations', 'renderStakeSelected', 'renderStakeValidatorList', 'stakePickerView', 'addStakeValidator',
    'getStakeableBalance', 'batchTx', 'buildBondOrExtra', 'formatDuration'];
function lift(name) {
    const at = SCRIPT.indexOf(`function ${name}(`);
    if (at === -1) return '';
    const pre = SCRIPT.slice(Math.max(0, at - 6), at) === 'async ' ? 'async ' : '';
    return pre + bodyOf(SCRIPT, name) + '\n';
}

let api;
before(async () => {
    const fx = loadFixture('metadata-mainnet-394.json');
    // Fixture (S12 package A): Staking.Validators for the stash reads as absent (stored size 0), so the card's rule V6
    // read says "not validating" and every plan here is planned as before.
    const mock = mockProvider({ metadataHex: fx.metadata, specVersion: fx.specVersion, specName: fx.specName, transactionVersion: fx.transactionVersion,
        extra: { state_getStorageSize: () => 0 } });
    api = await ApiPromise.create({ provider: mock.provider, noInitWarn: true });
});
after(async () => { await api?.disconnect(); });

const decode = (tx) => api.registry.createType('Call', tx.method.toHex());
const name = (c) => `${c.section}.${c.method}`;
const ss58 = (x) => encodeAddress(decodeAddress(x.toString()), 88);

// ── the validator snapshot ──
const ERA = 500;
const APRS = [20, 19.5, 19, 18.5, 18, 17.5, 17, 16.5, 16, 15.5, 15, 14.5];
function val(n, apr, over = {}) {
    return { address: V(n), name: `Validator ${LETTER(n)}`, active: true, commission: 5, blocked: false, selfStake: 1000, totalStake: 50000,
        exposurePages: 1, exposureNominators: 20, backers: 20, identity: { hasIdentity: false, verified: false, parent: null }, slashEras: [],
        commissionHistory: { raisedRecently: false, pendingRaise: false },
        perf: { 28: { status: 'ok', apr, erasUsed: 28, electedEras: 28, missedEras: 0, reliability: 100 } }, ...over };
}
const fullList = (over = {}) => APRS.map((apr, i) => val(i + 1, apr, over[i + 1] || {}));
async function snapshotOf(list, { full = true } = {}) {
    // Not built yet: the snapshot route answers with an empty list and the picker falls back to /api/validators.
    return loadPickerData(async (url) => (url.endsWith('validator-choice')
        ? (full ? { validators: list, activeEra: ERA, maxNominations: 16, exposurePageSize: 256 } : { status: 'Initializing', validators: [] })
        : { validators: list.map(v => ({ address: v.address, name: v.name, commission: v.commission, totalStake: v.totalStake })), commissionHistoryEra: ERA }));
}

// ── wallet payloads (/api/wallet) ──
const NETWORK = { minStake: 100, eraDurationMs: 86_400_000, unbondingMs: 28 * 86_400_000 };
const firstTimer = (balance = { free: 501, transferable: 500 }, stakingOver = {}) => ({ address: ME, balance,
    staking: { totalStaked: 0, activeStaked: 0, nominating: [], ledgerRead: 'ok', controller: null, ...stakingOver }, network: NETWORK });
const staker = (nominating = [1, 2], stakingOver = {}) => ({ address: ME, balance: { free: 1000, transferable: 500 },
    staking: { totalStaked: 200, activeStaked: 200, nominating: nominating.map(n => ({ address: V(n), name: `Validator ${LETTER(n)}` })), ledgerRead: 'ok', controller: ME, ...stakingOver },
    network: NETWORK });

// One open Stake card. snapshots: what loadValidatorsForPicker returns, call by call (an Error throws;
// the last one repeats). payee: what the chain read of Staking.Payee gives ('failed' for a read error).
// hold: do not wait for the first list load (a pending promise in snapshots keeps the card loading).
async function card({ data, snapshots, payee = { kind: 'staked', account: '' }, keep, connected = ME, storage = null, multisig = null, hold = false }) {
    const ext = fakeExtension('polkadot-js', [{ address: ME, name: 'One' }]);
    const profile = makeProfile({ extensions: [ext] });
    profile.local.setItem('pdex_wallet_address', connected);
    profile.local.setItem('pdex_wallet_source', 'polkadot-js');
    if (storage) for (const [k, v] of Object.entries(storage)) profile.local.setItem(k, v);
    const tab = openTab(profile, { path: '/wallet/' + data.address });
    const doc = tab.root.ownerDocument;
    doc.body.insertAdjacentHTML('beforeend', MODAL);
    tab.ctx.window.localStorage = profile.local;
    const queue = (snapshots || [await snapshotOf(fullList())]).slice();
    const sent = [], built = [], reviews = [];
    let loads = 0;
    Object.assign(tab.ctx, stakePlan, stakeCardView, {
        FEE_MARGIN, pdexToPlanck, maxNominationsFrom, createStakePicker, payeeOf, Math, Number, parseFloat, BigInt,
        stakingFormatPDEX: (n) => Number(n || 0).toFixed(4), stakingFormatNumber: (n) => String(n), showTxNotice: () => {},
        currentWalletData: data, stakeSelected: new Map(), stakeValidators: [], stakePicker: null, stakeCard: null,
        stakeRefresh: { tracked: () => null, opened: () => {} },   // WP4: nothing tracked (test/stake-states.test.js runs the real one)
        validatorsCache: null, validatorsCacheAt: 0, VALIDATORS_CACHE_TTL: 60_000, stakeQuotaWarned: false,
        loadValidatorsForPicker: async () => {
            loads++;
            const next = queue.length > 1 ? queue.shift() : queue[0];
            if (next instanceof Error) throw next;
            if (next && typeof next.then === 'function') return next;
            tab.ctx.validatorsCache = next;
            return next;
        },
        readStakePayee: async () => payee,
        refreshWalletDashboardFor: () => {},
        globalApi: api, liveRuntimeError: () => null,
        multisigStore: { find: () => multisig },
        multisigUI: { review: async (o) => { reviews.push(o); } },
        showTxStatus: () => ({ stage: 'failed' }),
        postAction: { observe: () => ({ stage: (f) => f, show: (f) => f }) },
        trackSignedTx: (o) => ({ start() {}, buildFailed(e) { built.push(e); }, send: async (tx, who) => { sent.push({ tx, who, action: o.action }); } })
    });
    vm.runInContext(LIFT.map(lift).join(''), tab.ctx);
    const opening = tab.fn('openStakeModal')(keep);
    if (!hold) await opening;
    await flush();
    const q = (s) => doc.querySelector('#stake-modal ' + s);
    const qa = (s) => Array.from(doc.querySelectorAll('#stake-modal ' + s));
    const shown = (el) => { for (let e = el; e; e = e.parentElement) { if (e.hidden || (e.style && e.style.display === 'none')) return false; if (e.tagName === 'DETAILS' && !e.open && el !== e && !el.closest('summary')) return false; } return !!el; };
    const sc = (id) => { const els = qa(`[data-sc="${id}"]`).filter(shown); return els.length ? els.map(e => e.textContent.replace(/\s+/g, ' ').trim()).join(' | ') : ''; };
    const input = () => doc.getElementById('stake-amount-input');
    const primary = () => doc.getElementById('submit-stake-tx-btn');
    const type = async (v) => { const i = input(); i.value = v; i.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true })); await flush(); };
    const click = async (sel) => { const el = q(sel); assert.ok(el, `no ${sel} in the card`); el.click(); await flush(); };
    const errorText = () => { const e = doc.getElementById('stake-modal-error'); return !e || e.style.display === 'none' ? '' : e.textContent; };
    const submit = async () => { await tab.fn('submitStakeTx')(); await flush(); };
    const primaries = () => qa('.validate-primary').filter(shown).length;
    return { tab, doc, q, qa, sc, shown, input, primary, type, click, errorText, submit, primaries, sent, built, reviews, loads: () => loads, profile, close: () => tab.close() };
}

// The words a person reads in the card, with the closed disclosures folded and hidden parts left out.
function visibleWords(c) {
    const body = c.q('.stake-modal-body') || c.doc.getElementById('stake-modal');
    const clone = body.cloneNode(true);
    for (const e of Array.from(clone.querySelectorAll('[hidden], [style*="display: none"], [style*="display:none"], .sr-only'))) e.remove();
    for (const d of Array.from(clone.querySelectorAll('details:not([open])'))) for (const ch of Array.from(d.children)) if (ch.tagName !== 'SUMMARY') ch.remove();
    return (clone.textContent.match(/\S+/g) || []).length;
}
// The text a person reads in the simple view, without the call names and arguments ("Call details").
function readableText(c) {
    const region = c.q('#stake-simple');
    if (!region) return '';
    const clone = region.cloneNode(true);
    for (const e of Array.from(clone.querySelectorAll('.stake-call-details, [hidden]'))) e.remove();
    return clone.textContent.replace(/\s+/g, ' ');
}
// The explanations sit in one closed disclosure; the tests that read them open it. It stays open across a redraw.
const openHow = (c) => { const d = c.q('details.stake-how'); assert.ok(d, 'no How it works'); d.open = true; };
const listed = (c, sel = '.stake-pick-list li[data-addr]') => c.qa(sel).map(li => li.getAttribute('data-addr'));
const signedCalls = (c, i = 0) => { const top = decode(c.sent[i].tx); return name(top) === 'utility.batchAll' ? top.args[0] : [top]; };

const SC32 = 'Chosen by past return, highest first, from validators that are active now, have at least 7 eras of reward history, accept new stake, take 10% commission or less with no recent raise, were not penalised in the last 84 eras, rarely miss blocks, and paid at least three quarters of the typical return. One per operator identity.';
const SC25 = 'Each era the network places your stake behind one or a few of your validators, so your return depends on which. That is why this is a range.';

describe('first-time staker: one field, one button, the automatic choice stated (sections 3.1, 4.1, state 1)', () => {
    test('the title row, the amount and an inactive primary that says why', async () => {
        const c = await card({ data: firstTimer() });
        assert.equal(c.doc.getElementById('stake-title')?.textContent.trim(), 'Stake PDEX', 'SC-01');
        const sw = c.q('#stake-view-switch');
        assert.ok(sw, 'no Advanced switch in the title row');
        assert.equal(sw.textContent.trim(), 'Advanced', 'SC-60');
        assert.equal(sw.getAttribute('title'), 'Choose validators, rewards and amounts yourself');
        assert.equal(sw.getAttribute('aria-pressed'), 'false');
        assert.equal(c.q('#stake-view-simple')?.textContent.trim(), 'Simple', 'SC-60b');
        assert.equal(c.q('#stake-view-simple').getAttribute('aria-pressed'), 'true');
        assert.equal(c.sc('SC-03'), 'Amount to stake (PDEX)');
        assert.equal(c.sc('SC-04'), 'You can stake up to 499.8 PDEX.', 'transferable 500 less the 0.2 PDEX reserve, exact');
        assert.equal(c.q('#stake-max-btn')?.getAttribute('title'), 'Max leaves 1 PDEX that must stay in the account and 0.2 PDEX for network fees.', 'SC-05 as the Max title');
        const fields = c.qa('input, select, textarea').filter(c.shown);
        assert.deepEqual(fields.map(f => f.id), ['stake-amount-input'], 'one required input in the simple view');
        assert.equal(c.input().getAttribute('inputmode'), 'decimal');
        assert.equal(c.primaries(), 1);
        assert.equal(c.primary().textContent.trim(), 'Sign and stake');
        assert.equal(c.primary().disabled, true, 'nothing to sign without an amount');
        assert.equal(c.sc('SC-55a'), 'Enter an amount to continue.');
        assert.equal(c.sc('SC-17'), 'How it works');
        assert.equal(c.sc('SC-12'), '', 'closed at first');
        openHow(c);
        assert.equal(c.sc('SC-12'), 'It starts earning from the next era, the network\'s reward period of about 24 hours.', 'the era length from the chain');
        assert.equal(c.sc('SC-13'), 'Unstaking takes 28 days. It earns nothing while it waits.', 'the unbonding period from the chain');
        assert.equal(c.sc('SC-14'), 'Rewards are added to your stake, so they earn too.');
        assert.equal(c.q('[data-sc="SC-13"]')?.closest('details'), null, 'the waiting time is on screen for a first stake');
        assert.ok(c.q('[data-sc="SC-15"]')?.closest('.ui-panel.is-warn.is-line'), 'the risk (SC-15) is the one amber line');
        assert.equal(c.qa('#stake-simple .ui-panel.is-warn').length, 1);
        c.close();
    });
    test('eight validators chosen by the rule, behind one closed disclosure that states the rule', async () => {
        const c = await card({ data: firstTimer() });
        const d = c.q('details.stake-validators');
        assert.ok(d, 'no validators disclosure');
        assert.equal(d.open, false, 'the disclosure starts closed');
        assert.equal(c.sc('SC-30'), '8 validators chosen for you');
        openHow(c);
        assert.equal(c.sc('SC-31'), 'Validators run the network. Your stake backs them and shares their rewards.');
        d.open = true;
        assert.deepEqual(listed(c), [1, 2, 3, 4, 5, 6, 7, 8].map(V), 'the top eight by past return, in rank order');
        assert.equal(c.q('.stake-pick-list li[data-addr]')?.textContent.replace(/\s+/g, ' ').trim(), 'Validator A, 20.0% a year, 5% commission (the validator\'s cut)', 'SC-33');
        assert.equal(c.sc('SC-36'), `Based on the 28 eras up to era ${ERA - 1}.`);
        assert.equal(c.sc('SC-32'), SC32);
        assert.equal(c.sc('SC-25'), SC25);
        assert.equal(c.sc('SC-35'), 'Change validators');
        assert.equal(c.sc('SC-20'), 'Past return');
        assert.equal(c.sc('SC-21'), '16.5% to 20.0% a year');
        assert.equal(c.sc('SC-22'), 'What these 8 validators paid per PDEX over the last 28 eras, after commission. Past rewards, not a guarantee.');
        c.close();
    });
    test('an amount makes the summary say what is locked and what it earned; the primary is active', async () => {
        const c = await card({ data: firstTimer() });
        await c.type('150');
        openHow(c);
        assert.equal(c.sc('SC-11'), 'You stake 150 PDEX. It is locked while staked.');
        assert.equal(c.sc('SC-23'), 'On 150 PDEX that was about 24.75 to 30 PDEX a year.');
        assert.equal(c.primary().disabled, false);
        assert.equal(c.sc('SC-55a'), '', 'no reason under an active primary');
        assert.equal(c.input().value, '150');
        c.close();
    });
    test('word budget: at most 100 words in the whole card, head and foot included, with the disclosures closed', async () => {
        const c = await card({ data: firstTimer() });
        const empty = visibleWords(c);
        assert.ok(empty > 60 && empty <= 100, `${empty} words before an amount`);
        await c.type('150');
        const typed = visibleWords(c);
        assert.ok(typed > 60 && typed <= 100, `${typed} words with an amount`);
        c.close();
    });
    test('no "bond", "nominate", "APR" or "APY" in what a person reads (call names live in Call details)', async () => {
        for (const data of [firstTimer(), staker()]) {
            const c = await card({ data });
            await c.type('150');
            for (const d of c.qa('details')) d.open = true;
            const text = readableText(c);
            assert.ok(text.length > 200, 'the simple view rendered');
            assert.ok(!/\b(bond\w*|nominat\w*|APR|APY)\b/i.test(text), `a chain word in the simple view: ${(text.match(/\b(bond\w*|nominat\w*|APR|APY)\b/i) || [])[0]}`);
            c.close();
        }
    });
});

describe('the review is the plan, and the plan is what is signed (M2, M6)', () => {
    test('Call details lists the plan lines and the calls; signing sends exactly those calls, the picks in the order shown', async () => {
        const c = await card({ data: firstTimer() });
        await c.type('150');
        const cd = c.q('details.stake-call-details');
        assert.ok(cd, 'no Call details');
        assert.deepEqual(c.qa('.stake-plan-lines li').map(li => li.textContent.trim()), ['Stake 150 PDEX', 'Choose 8 validators'], 'SC-80a, SC-80c');
        assert.deepEqual(c.qa('.stake-calls > li[data-call]').map(li => li.getAttribute('data-call')), ['staking.bond', 'staking.nominate']);
        assert.equal(c.q('.stake-calls')?.getAttribute('data-wrapper'), 'utility.batchAll', 'two calls go in one atomic batchAll');
        const shownTargets = c.qa('.stake-calls > li[data-call="staking.nominate"] [data-addr]').map(e => e.getAttribute('data-addr'));
        assert.deepEqual(shownTargets, listed(c), 'the call details name the validators the list shows');
        await c.submit();
        assert.equal(c.errorText(), '');
        assert.equal(c.sent.length, 1, 'one transaction handed to the watcher');
        assert.equal(name(decode(c.sent[0].tx)), 'utility.batchAll');
        const calls = signedCalls(c);
        assert.deepEqual(calls.map(name), c.qa('.stake-calls > li[data-call]').map(li => li.getAttribute('data-call')), 'the signed calls are the calls the review lists');
        assert.equal(calls[0].args[0].toBigInt(), 150n * PDEX);
        assert.ok(calls[0].args[1].isStaked, 'rewards are added to the stake');
        assert.deepEqual(calls[1].args[0].map(ss58), shownTargets, 'the signed validators are the ones the card shows, in order');
        assert.equal(c.input().value, '150');
        c.close();
    });
    test('a multisig account: the review receives the same batchAll', async () => {
        const c = await card({ data: firstTimer(), multisig: { address: ME, threshold: 2, signatories: [ME, SOMEONE] } });
        await c.type('150');
        await c.submit();
        assert.equal(c.reviews.length, 1);
        const call = api.registry.createType('Call', c.reviews[0].callHex);
        assert.equal(name(call), 'utility.batchAll');
        assert.deepEqual(call.args[0][1].args[0].map(ss58), listed(c));
        c.close();
    });
});

describe('amounts: never rewritten, checked in planck (M3, M4; states 9 to 12)', () => {
    test('Max fills 499.8 only when pressed and states the reserve; renders, blur and a list reload leave the field alone', async () => {
        const c = await card({ data: firstTimer() });
        assert.equal(c.input().value, '');
        assert.equal(c.sc('SC-05'), '', 'SC-05 shows after Max is pressed');
        await c.click('#stake-max-btn');
        assert.equal(c.input().value, '499.8');
        assert.equal(c.sc('SC-05'), 'Max leaves 1 PDEX that must stay in the account and 0.2 PDEX for network fees.');
        assert.equal(c.sc('SC-104'), '', 'Max itself never leaves too little');
        await c.type('12.5000');
        for (const ev of ['blur', 'change', 'focusout']) c.input().dispatchEvent(new c.doc.defaultView.Event(ev, { bubbles: true }));
        await flush();
        assert.equal(c.input().value, '12.5000', 'the typed amount is never reformatted');
        await c.tab.fn('loadStakeChoice')();
        await flush();
        assert.equal(c.input().value, '12.5000', 'a list reload does not touch the field');
        c.close();
    });
    test('over the limit: SC-101, and SC-102 with the exact limit; the field stays; the primary is inactive; SC-102 writes the limit only when pressed', async () => {
        const c = await card({ data: firstTimer() });
        await c.type('499.99');
        assert.equal(c.sc('SC-101'), 'That is more than this account can stake.');
        assert.ok(c.q('[data-sc="SC-101"]')?.closest('.validate-msg.is-error'), 'a red message');
        assert.equal(c.sc('SC-102'), 'Use 499.8 PDEX');
        assert.equal(c.input().value, '499.99');
        assert.equal(c.primary().disabled, true);
        await c.click('[data-sc="SC-102"]');
        assert.equal(c.input().value, '499.8');
        assert.equal(c.sc('SC-101'), '');
        c.close();
    });
    test('payable above Max: the amber SC-104 line, the primary stays active, and it signs as typed', async () => {
        const c = await card({ data: firstTimer() });
        await c.type('499.9');
        assert.equal(c.sc('SC-104'), 'This leaves 0.1 PDEX free. You need free PDEX to pay the fee when you claim rewards or unstake.');
        assert.ok(c.q('[data-sc="SC-104"]')?.closest('.ui-panel.is-warn.is-line'), 'an amber line, not a red message');
        assert.equal(c.primary().disabled, false);
        await c.submit();
        assert.equal(signedCalls(c)[0].args[0].toBigInt(), 499_900_000_000_000n);
        c.close();
    });
    test('below the smallest first stake and not an amount: red messages, the field unchanged', async () => {
        const c = await card({ data: firstTimer() });
        await c.type('50');
        assert.equal(c.sc('SC-105'), 'The smallest first stake is 100 PDEX.');
        assert.equal(c.primary().disabled, true);
        await c.type('1,5');
        assert.equal(c.sc('SC-100'), 'Enter an amount in PDEX, for example 250.');
        assert.equal(c.input().value, '1,5');
        assert.equal(c.primary().disabled, true);
        c.close();
    });
    test('not enough for a first stake (state 9): SC-115 in place of the summary, the field and the primary inactive', async () => {
        const c = await card({ data: firstTimer({ free: 101.02, transferable: 100.02 }) });
        assert.equal(c.sc('SC-115'), 'Staking needs 101.05 PDEX free. This account has 101.02 PDEX. Send PDEX to this account, then open this again.');
        assert.ok(c.q('[data-sc="SC-115"]')?.closest('.ui-panel.is-warn'), 'an amber panel');
        assert.equal(c.q('details.stake-how'), null, 'no explanations');
        assert.equal(c.input().disabled, true);
        assert.equal(c.primaries(), 0, 'no primary in state 9');
        c.close();
    });
    test('a failed signature keeps the card, the amount and the picks', async () => {
        const c = await card({ data: firstTimer() });
        await c.type('150');
        const before = listed(c);
        c.tab.ctx.trackSignedTx = (o) => ({ start() {}, buildFailed() {}, send: async () => { o.onError('Cancelled in the wallet.'); } });
        await c.submit();
        assert.equal(c.errorText(), 'Cancelled in the wallet.');
        assert.equal(c.input().value, '150');
        assert.deepEqual(listed(c), before);
        assert.equal(c.primary().disabled, false, 'the primary is active again');
        c.close();
    });
});

describe('the pool and the list: short, empty, not built yet, failed (states 13; section 4.1)', () => {
    const only = (k) => Object.fromEntries(APRS.map((_, i) => [i + 1, i < k ? {} : { active: false }]));
    test('three eligible: all three, and SC-37 says so', async () => {
        const c = await card({ data: firstTimer(), snapshots: [await snapshotOf(fullList(only(3)))] });
        assert.equal(c.sc('SC-30'), '3 validators chosen for you');
        assert.equal(c.sc('SC-37'), 'Only 3 validators pass every check right now, so 3 were chosen.');
        c.close();
    });
    test('none eligible: SC-38, no pick, the primary inactive with SC-122, "Change validators" offered', async () => {
        const c = await card({ data: firstTimer(), snapshots: [await snapshotOf(fullList(only(0)))] });
        assert.equal(c.sc('SC-38'), 'No validator passes every check right now, so none was chosen for you.');
        await c.type('150');
        assert.equal(c.primary().disabled, true);
        assert.equal(c.sc('SC-122'), 'Validators cannot be chosen right now, so there is nothing to sign yet.');
        assert.ok(c.qa('[data-sc="SC-35"]').filter(c.shown).length >= 1, 'Change validators is offered');
        c.close();
    });
    test('snapshot not built yet: SC-114 and Try again; a first stake cannot be signed', async () => {
        const c = await card({ data: firstTimer(), snapshots: [await snapshotOf(fullList(), { full: false })] });
        assert.equal(c.sc('SC-114'), 'Reward history is still being built, so past returns and some filters are not available yet.');
        assert.equal(c.sc('SC-113'), 'Try again');
        await c.type('150');
        assert.equal(c.primary().disabled, true);
        assert.equal(c.sc('SC-122'), 'Validators cannot be chosen right now, so there is nothing to sign yet.');
        c.close();
    });
    test('list failed: SC-112 and Try again, which loads again and picks', async () => {
        const c = await card({ data: firstTimer(), snapshots: [new Error('down'), await snapshotOf(fullList())] });
        assert.equal(c.sc('SC-112'), 'Could not load the validator list.');
        await c.type('150');
        await c.click('[data-sc="SC-113"]');
        assert.equal(c.sc('SC-112'), '');
        assert.equal(c.sc('SC-30'), '8 validators chosen for you');
        assert.equal(c.input().value, '150', 'Try again keeps the amount');
        assert.equal(c.primary().disabled, false);
        c.close();
    });
    test('an existing staker can still add PDEX while the list is down (the plan has no nominate)', async () => {
        const c = await card({ data: staker(), snapshots: [new Error('down')] });
        await c.type('5');
        assert.equal(c.primary().disabled, false);
        await c.submit();
        assert.deepEqual(signedCalls(c).map(name), ['staking.bondExtra']);
        c.close();
    });
});

describe('the pick is checked again at the press (section 4.2)', () => {
    test('a pick that left the active set since the card opened: nothing is sent, the choice is redone in the open disclosure, SC-39', async () => {
        const first = await snapshotOf(fullList());
        const later = await snapshotOf(fullList({ 3: { active: false } }));
        const c = await card({ data: firstTimer(), snapshots: [first, later] });
        await c.type('150');
        assert.ok(listed(c).includes(V(3)));
        await c.submit();
        assert.equal(c.sent.length, 0, 'nothing was sent with a pick that earns nothing');
        assert.equal(c.sc('SC-39'), 'The validator list changed while this was open. Check the new choice, then sign.');
        assert.equal(c.q('[data-sc="SC-39"]')?.getAttribute('role'), 'status');
        assert.equal(c.q('details.stake-validators')?.open, true, 'the disclosure opens on the new choice');
        assert.ok(!listed(c).includes(V(3)) && listed(c).includes(V(9)), 'the new choice drops the inactive validator');
        await c.submit();
        assert.equal(c.sent.length, 1);
        assert.deepEqual(signedCalls(c)[1].args[0].map(ss58), listed(c));
        c.close();
    });
});

describe('Simple and Advanced share one state (sections 2, 5.1; M5)', () => {
    test('"Change validators" opens Advanced on the search with the amount and the picks; an edit there is "chosen by you"', async () => {
        const c = await card({ data: firstTimer() });
        await c.type('150');
        const d = c.q('details.stake-validators');
        if (d) d.open = true;
        await c.click('[data-sc="SC-35"]');
        assert.equal(c.q('#stake-view-switch')?.getAttribute('aria-pressed'), 'true');
        assert.equal(c.q('#stake-simple')?.hidden, true, 'the simple view is hidden');
        assert.equal(c.doc.activeElement && c.doc.activeElement.id, 'stake-validator-search', 'focus moves to the validator search');
        assert.equal(c.profile.local.getItem('pdex_stake_view_v1'), 'advanced', 'the view is remembered');
        assert.equal(c.input().value, '150');
        const picked = c.qa('#stake-selected-list [data-addr]').map(e => e.getAttribute('data-addr'));
        assert.deepEqual(picked, [1, 2, 3, 4, 5, 6, 7, 8].map(V), 'Advanced shows the automatic picks selected');
        c.q('#stake-selected-list [data-addr="' + V(8) + '"] .stake-val-remove').click();
        await flush();
        await c.click('#stake-view-simple');
        assert.equal(c.q('#stake-simple')?.hidden, false);
        assert.equal(c.sc('SC-30b'), '7 validators chosen by you');
        assert.equal(c.input().value, '150', 'switching never clears the amount');
        await c.submit();
        assert.deepEqual(signedCalls(c)[1].args[0].map(ss58), [1, 2, 3, 4, 5, 6, 7].map(V));
        c.close();
    });
    test('the remembered view opens Advanced; anything else opens Simple', async () => {
        const a = await card({ data: firstTimer(), storage: { pdex_stake_view_v1: 'advanced' } });
        assert.equal(a.q('#stake-view-switch')?.getAttribute('aria-pressed'), 'true');
        assert.equal(a.q('#stake-simple')?.hidden, true);
        a.close();
        const b = await card({ data: firstTimer(), storage: { pdex_stake_view_v1: 'weird' } });
        assert.equal(b.q('#stake-view-switch')?.getAttribute('aria-pressed'), 'false');
        assert.equal(b.q('#stake-simple')?.hidden, false);
        b.close();
    });
});

describe('existing stakers: never re-picked, a replacement only offered (sections 3.3, 4.2; decision Q2; M7, M8)', () => {
    test('all earning: "Your 2 validators", add-only wording, the rewards setting read and stated, and only bondExtra is signed', async () => {
        const c = await card({ data: staker([1, 2]), payee: { kind: 'staked', account: '' } });
        // Amended: a staker's amount is optional (SC-03c), so nothing under the primary asks for one (SC-55b, not SC-55a).
        assert.equal(c.sc('SC-03c'), 'Amount to add (PDEX, optional)');
        assert.equal(c.sc('SC-30c'), 'Your 2 validators');
        openHow(c);
        assert.equal(c.sc('SC-14'), 'Rewards are added to your stake, so they earn too.');
        assert.equal(c.sc('SC-160'), '', 'no replacement offered when all earn');
        assert.equal(c.sc('SC-21'), '19.5% to 20.0% a year', 'the return of the staker\'s own validators');
        assert.equal(c.primary().disabled, true);
        assert.equal(c.sc('SC-55b'), 'Nothing to sign yet. Change the amount, the validators or the rewards.');
        await c.type('5');
        assert.equal(c.sc('SC-11b'), 'You add 5 PDEX to the 200 PDEX you have staked.');
        assert.deepEqual(c.qa('.stake-plan-lines li').map(li => li.textContent.trim()), ['Add 5 PDEX to your stake']);
        assert.equal(c.primary().textContent.trim(), 'Sign and stake');
        await c.submit();
        assert.deepEqual(signedCalls(c).map(name), ['staking.bondExtra'], 'the validators are not re-sent');
        assert.equal(signedCalls(c)[0].args[0].toBigInt(), 5n * PDEX);
        c.close();
    });
    test('the rewards line follows the chain: this account, another account, none, read failed; nothing about rewards is signed', async () => {
        const cases = [[{ kind: 'stash', account: '' }, 'SC-14b', 'Rewards are paid to this account as spendable PDEX.'],
            [{ kind: 'account', account: SOMEONE }, 'SC-14c', `Rewards are paid to another account: ${SOMEONE.slice(0, 6)}...${SOMEONE.slice(-4)}.`],
            [{ kind: 'none', account: '' }, 'SC-14d', 'Rewards are not being paid to any account. Set where they go in Advanced.'],
            ['failed', 'SC-14e', 'Could not read where your rewards go. This action does not change it.']];
        for (const [payee, id, want] of cases) {
            const c = await card({ data: staker([1, 2]), payee });
            if (id !== 'SC-14d') openHow(c);   // paid to no account is a problem, on screen without opening anything
            assert.equal(c.sc(id), want, id);
            await c.type('5');
            await c.submit();
            assert.deepEqual(signedCalls(c).map(name), ['staking.bondExtra'], `${id}: setPayee is never signed from the simple view`);
            c.close();
        }
    });
    test('some not earning: SC-160 and "See a replacement"; adding PDEX before confirming signs no nominate', async () => {
        const c = await card({ data: staker([1, 20]), snapshots: [await snapshotOf([...fullList(), val(20, 18, { active: false, name: 'Validator T' })])] });
        assert.equal(c.sc('SC-160s'), '1 of your 2 validators is not earning for you.', 'one: SC-160s (fidelity review M2)');
        assert.ok(c.q('[data-sc="SC-160s"]')?.closest('.ui-panel.is-warn'), 'an amber panel');
        assert.equal(c.sc('SC-161a'), 'See a replacement');
        assert.equal(c.primaries(), 1);
        assert.equal(c.shown(c.primary()), false, 'nothing to sign: the offer is the one primary');
        await c.type('5');
        assert.equal(c.sc('SC-161a'), 'See a replacement');
        assert.ok(c.q('.stake-unhealthy [data-sc="SC-161a"]')?.classList.contains('validate-secondary'), 'a secondary, not a second primary');
        assert.equal(c.primaries(), 1);
        assert.equal(c.shown(c.primary()), true);
        await c.submit();
        assert.deepEqual(signedCalls(c).map(name), ['staking.bondExtra'], 'no automatic re-pick: nothing changes until the user asks');
        c.close();
    });
    test('the replacement: Kept, Removed with the reason, Added on screen; then exactly that list is signed; "Keep my validators" undoes it', async () => {
        const snap = await snapshotOf([...fullList(), val(20, 18, { active: false, name: 'Validator T' })]);
        const c = await card({ data: staker([1, 20]), snapshots: [snap] });
        await c.click('[data-sc="SC-161a"]');
        assert.deepEqual(listed(c, '[data-group="kept"] li[data-addr]'), [V(1)]);
        assert.deepEqual(listed(c, '[data-group="removed"] li[data-addr]'), [V(20)]);
        assert.equal(c.q('[data-group="removed"] li[data-addr] [data-sc="SC-164a"]')?.textContent.trim(), 'not active this era');
        assert.deepEqual(listed(c, '[data-group="added"] li[data-addr]'), [2, 3, 4, 5, 6, 7, 8].map(V));
        assert.deepEqual(['SC-163a', 'SC-163b', 'SC-163c'].map(c.sc), ['Kept', 'Removed', 'Added']);
        assert.equal(c.sc('SC-30d'), 'Replacement: keep 1, remove 1, add 7', 'fidelity review M3');
        assert.equal(c.sc('SC-03c'), 'Amount to add (PDEX, optional)');
        assert.equal(c.primary().disabled, false, 'the amount is optional once a replacement is shown');
        assert.equal(c.primary().textContent.trim(), 'Sign and update validators', 'SC-51');
        // Amended for S12 B2 (CTO ruling): the review reads from nominateLines(diff) (section 2.4), SC-80d is retired.
        assert.deepEqual(c.qa('.stake-plan-lines li').map(li => li.textContent.trim()), ['Replacement: keep 1, remove 1, add 7', 'This sends your full list of 8 validators in one transaction.']);
        await c.submit();
        assert.deepEqual(signedCalls(c).map(name), ['staking.nominate']);
        assert.deepEqual(signedCalls(c)[0].args[0].map(ss58), [1, 2, 3, 4, 5, 6, 7, 8].map(V), 'kept, then added');
        await c.click('[data-sc="SC-161b"]');
        assert.equal(c.sc('SC-30c'), 'Your 2 validators');
        assert.equal(c.primary().disabled, true, 'back to nothing to sign');
        c.close();
    });
    test('"Change validators" with a keep list opens on the proposal built from it', async () => {
        const snap = await snapshotOf([...fullList(), val(20, 18, { active: false, name: 'Validator T' })]);
        const c = await card({ data: staker([1, 20]), snapshots: [snap], keep: [V(1)] });
        assert.equal(c.sc('SC-30d'), 'Replacement: keep 1, remove 1, add 7', 'fidelity review M3');
        assert.deepEqual(listed(c, '[data-group="kept"] li[data-addr]'), [V(1)]);
        c.close();
    });
    test('a stake that could not be read (leftover c): SC-109b under the inactive primary, nothing signed', async () => {
        const c = await card({ data: staker([1, 2], { totalStaked: 0, activeStaked: 0, ledgerRead: 'failed' }) });
        await c.type('150');
        assert.equal(c.sc('SC-109b'), SC109B, 'fidelity review ruling c');
        assert.equal(c.primary().disabled, true);
        await c.submit();
        assert.equal(c.sent.length + c.built.length + c.reviews.length, 0);
        assert.equal(c.errorText(), SC109B);
        c.close();
    });
    test('staked with no validators (state 8): SC-140, the rule picks, and the primary signs nominate with no amount', async () => {
        const c = await card({ data: staker([]) });
        assert.equal(c.sc('SC-140'), 'Your PDEX is staked but earns nothing yet. No validators are chosen for this account.');
        assert.ok(c.q('[data-sc="SC-140"]')?.closest('.ui-panel.is-warn'));
        assert.equal(c.sc('SC-30'), '8 validators chosen for you');
        assert.equal(c.primary().disabled, false);
        assert.equal(c.primary().textContent.trim(), 'Sign and update validators');
        await c.submit();
        assert.deepEqual(signedCalls(c).map(name), ['staking.nominate']);
        assert.deepEqual(signedCalls(c)[0].args[0].map(ss58), listed(c));
        c.close();
    });
});

describe('one primary per state, gradient, and never green, amber or blue on an action (section 8)', () => {
    test('every simple state shows exactly one .validate-primary, or none where the spec says none', async () => {
        const inactive = Object.fromEntries(APRS.map((_, i) => [i + 1, { active: false }]));
        const states = [
            ['first, empty', { data: firstTimer() }, null, 1],
            ['first, amount', { data: firstTimer() }, '150', 1],
            ['over', { data: firstTimer() }, '499.99', 1],
            ['low reserve', { data: firstTimer() }, '499.9', 1],
            ['cannot stake', { data: firstTimer({ free: 101.02, transferable: 100.02 }) }, null, 0],
            ['none eligible', { data: firstTimer(), snapshots: [await snapshotOf(fullList(inactive))] }, null, 1],
            ['list failed', { data: firstTimer(), snapshots: [new Error('x')] }, null, 1],
            ['existing', { data: staker() }, '5', 1],
            ['unhealthy', { data: staker([1, 20]), snapshots: [await snapshotOf([...fullList(), val(20, 18, { active: false })])] }, null, 1],
            ['staked, none chosen', { data: staker([]) }, null, 1]
        ];
        for (const [label, o, typed, want] of states) {
            const c = await card(o);
            if (typed) await c.type(typed);
            assert.equal(c.primaries(), want, `${label}: ${c.primaries()} primaries`);
            for (const b of c.qa('button').filter(c.shown)) {
                if (b.classList.contains('validate-primary')) continue;
                assert.ok(!/\bis-(positive|wait|info|ok|warn)\b/.test(b.className), `${label}: a coloured action ${b.className}`);
            }
            c.close();
        }
    });
});

describe('the rewards setting is read from the chain (section 3.3)', () => {
    test('readStakePayee: Staking.Payee through payeeOf; a missing entry or a read error is "failed"', async () => {
        const at = SCRIPT.indexOf('function readStakePayee(');
        assert.ok(at !== -1, 'script.js has no readStakePayee: the simple view cannot state the rewards setting');
        const run = async (payee) => {
            const ctx = vm.createContext({ payeeOf, globalApi: { query: { staking: { payee } } } });
            vm.runInContext('async ' + bodyOf(SCRIPT, 'readStakePayee'), ctx);
            return vm.runInContext('readStakePayee', ctx)(ME);
        };
        const some = (v) => async () => ({ isSome: true, unwrap: () => v });
        assert.deepEqual(await run(some({ isStaked: false, isStash: true, isController: false, isAccount: false })), { kind: 'stash', account: '' });
        assert.deepEqual(await run(some({ isStaked: false, isStash: false, isController: false, isAccount: true, asAccount: SOMEONE })), { kind: 'account', account: SOMEONE });
        assert.equal(await run(async () => ({ isSome: false })), 'failed');
        assert.equal(await run(async () => { throw new Error('node gone'); }), 'failed');
    });
});

// ── WP2 review fixes (Opus review of 77fcf6f, FIX FIRST): what is signed is what the card shows ──
const planLines = (c) => c.qa('.stake-plan-lines li').map(li => li.textContent.trim());
const nothingSent = (c) => c.sent.length + c.built.length + c.reviews.length;
const SC39 = 'The validator list changed while this was open. Check the new choice, then sign.';
// Fidelity review 2026-11-24, ruling b: the account (or the plan on screen) changed, not a pick.
const SC39B = 'Your account changed while this was open. Check the amount and the validators, then sign.';
const SC122 = 'Validators cannot be chosen right now, so there is nothing to sign yet.';

describe('the press plans from the data the card was drawn from (WP2 review, item 1; sections 4.2, 9: M2, M6)', () => {
    // After the first stake went through: the eight picks nominated, 150 PDEX staked, less to spend.
    const stakedNow = () => ({ ...staker([1, 2, 3, 4, 5, 6, 7, 8], { totalStaked: 150, activeStaked: 150 }), balance: { free: 501, transferable: 350 } });
    test('a first stake on screen, then the account refreshes to show a stake: nothing is signed, the card is drawn again on the new data with SC-39', async () => {
        const c = await card({ data: firstTimer() });
        await c.type('150');
        assert.deepEqual(planLines(c), ['Stake 150 PDEX', 'Choose 8 validators']);
        assert.equal(c.primary().textContent.trim(), 'Sign and stake');
        c.tab.ctx.currentWalletData = stakedNow();
        await c.submit();
        assert.equal(nothingSent(c), 0, 'the press signed from data the card never showed (bondExtra alone under a card showing bond and nominate)');
        assert.equal(c.sc('SC-39b'), SC39B, 'the account or the plan on screen changed: SC-39b (fidelity review ruling b)');
        assert.equal(c.q('details.stake-validators')?.open, true, 'the card opens on what it now shows');
        assert.equal(c.sc('SC-03c'), 'Amount to add (PDEX, optional)');
        assert.equal(c.sc('SC-30c'), 'Your 8 validators');
        openHow(c);
        assert.equal(c.sc('SC-11b'), 'You add 150 PDEX to the 150 PDEX you have staked.');
        assert.deepEqual(planLines(c), ['Add 150 PDEX to your stake'], 'the review is redrawn on the new data');
        assert.equal(c.input().value, '150', 'the amount is never rewritten (M4)');
        await c.submit();
        assert.deepEqual(signedCalls(c).map(name), ['staking.bondExtra'], 'the next press signs what the card now shows');
        assert.equal(signedCalls(c)[0].args[0].toBigInt(), 150n * PDEX);
        c.close();
    });
    test('validators changed elsewhere while the card is open: adding PDEX signs nothing, the card shows the new set; the next press signs bondExtra alone', async () => {
        const c = await card({ data: staker([1, 2]) });
        await c.type('5');
        assert.deepEqual(planLines(c), ['Add 5 PDEX to your stake']);
        c.tab.ctx.currentWalletData = staker([3, 4]);
        await c.submit();
        assert.equal(nothingSent(c), 0, 'nominate with the old list would silently undo the change made elsewhere');
        assert.equal(c.sc('SC-39b'), SC39B, 'the account or the plan on screen changed: SC-39b (fidelity review ruling b)');
        assert.equal(c.sc('SC-30c'), 'Your 2 validators');
        assert.deepEqual(listed(c), [V(3), V(4)], 'the card lists the validators the account has now');
        assert.deepEqual(planLines(c), ['Add 5 PDEX to your stake']);
        assert.equal(c.input().value, '5');
        await c.submit();
        assert.deepEqual(signedCalls(c).map(name), ['staking.bondExtra'], 'the validators are not re-sent');
        c.close();
    });
    test('Max writes the figure the card states, from the data it was drawn from', async () => {
        const c = await card({ data: firstTimer() });
        assert.equal(c.sc('SC-04'), 'You can stake up to 499.8 PDEX.');
        c.tab.ctx.currentWalletData = firstTimer({ free: 301, transferable: 300 });
        await c.click('#stake-max-btn');
        assert.equal(c.input().value, '499.8', 'Max read the refreshed account, not the one the card shows');
        c.close();
    });
    test('a refresh that changes nothing the plan reads does not stop the press', async () => {
        const c = await card({ data: firstTimer() });
        await c.type('150');
        c.tab.ctx.currentWalletData = JSON.parse(JSON.stringify(firstTimer()));
        await c.submit();
        assert.equal(c.sc('SC-39'), '');
        assert.deepEqual(signedCalls(c).map(name), ['staking.bond', 'staking.nominate']);
        c.close();
    });
});

describe('a plan that changes validators is signed only with its review on screen (WP2 review, item 2; M2, M8)', () => {
    const lists = [
        ['failed', async () => [new Error('down')], false],
        ['not built yet', async () => [await snapshotOf(fullList(), { full: false })], false],
        ['loading', async () => [new Promise(() => {})], true]
    ];
    for (const [label, snaps, hold] of lists) {
        test(`"Change validators" keeping 1 of 3 while the list is ${label}: no review, so the primary is inactive with SC-122 and nothing is signed`, async () => {
            const c = await card({ data: staker([1, 2, 3]), snapshots: await snaps(), keep: [V(1)], hold });
            assert.equal(c.q('.stake-call-details'), null, 'no Call details on screen');
            assert.equal(c.primary().disabled, true, `the primary is active (${c.primary().textContent.trim()}) with no review on screen`);
            assert.equal(c.sc('SC-122'), SC122);
            await c.submit();
            assert.equal(nothingSent(c), 0, 'nominate with the kept validator was signed unseen');
            await c.type('5');
            assert.equal(c.primary().disabled, true, 'adding PDEX with the change still needs the review');
            assert.equal(c.sc('SC-122'), SC122);
            await c.submit();
            assert.equal(nothingSent(c), 0);
            c.close();
        });
    }
});

describe('an account that is only a controller signs nothing from the simple card (WP2 review, item 3; M2, M8)', () => {
    test('no SC-140, no automatic choice, the existing NotStash message under an inactive primary; nothing signed, with or without an amount', async () => {
        const c = await card({ data: staker([], { controller: null }) });
        assert.equal(c.sc('SC-140'), '', 'SC-140 is false here: the stash\'s validators are kept under the stash');
        assert.equal(c.sc('SC-30'), '', 'an automatic choice would replace the stash\'s validators, never shown');
        assert.equal(c.primary().disabled, true);
        const why = c.doc.getElementById('stake-primary-reason');
        assert.equal(why.hidden ? '' : why.textContent, ERROR_COPY['staking.NotStash']);
        await c.submit();
        assert.equal(nothingSent(c), 0, 'nominate from the controller replaced the stash\'s validators');
        assert.equal(c.errorText(), ERROR_COPY['staking.NotStash']);
        await c.type('5');
        assert.equal(c.primary().disabled, true);
        await c.submit();
        assert.equal(nothingSent(c), 0);
        c.close();
    });
});

describe('the gradient primary is set only while the card is open (WP2 review, item 6; section 8)', () => {
    test('closing the card takes it off; a late render on the closed card does not put it back; opening again does', async () => {
        const c = await card({ data: firstTimer() });
        const modal = c.doc.getElementById('stake-modal');
        assert.equal(c.primary().classList.contains('validate-primary'), true);
        // Every way the page closes the card (close button, backdrop, Escape, a transaction handed over) hides it so.
        modal.style.display = 'none';
        await flush();
        assert.equal(c.primary().classList.contains('validate-primary'), false, 'a closed card still carries the gradient primary');
        c.tab.ctx.stakeCard.render();
        await flush();
        assert.equal(c.primary().classList.contains('validate-primary'), false, 'a render after closing put it back');
        await c.tab.fn('openStakeModal')();
        await flush();
        assert.equal(c.primary().classList.contains('validate-primary'), true);
        c.close();
    });
});

// ── WP2 money-path fix (Opus review of fc5a7f0, FIX FIRST): the press is frozen while the list reloads ──
// A list reload at the press (the cache older than 60 s) is a wait with the button still active. What is
// signed is the plan on screen when the wait ends: an edit during it, or a card closed during it, signs
// nothing. The reload is held here by a promise the test resolves.
function later() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
// The press, started and left waiting: { done } settles when submitStakeTx returns (an async function would adopt it).
const pressing = async (c) => { const done = c.tab.fn('submitStakeTx')(); await flush(); return { done }; };
const held = (c) => ({ input: c.input().disabled, max: c.q('#stake-max-btn').disabled, view: c.q('#stake-view-simple').disabled && c.q('#stake-view-switch').disabled, primary: c.primary().disabled,
    simple: c.q('#stake-simple').hasAttribute('inert'), advanced: c.q('.stake-advanced').hasAttribute('inert'), busy: c.q('.stake-modal-body').getAttribute('aria-busy') === 'true' });
const ALL_HELD = { input: true, max: true, view: true, primary: true, simple: true, advanced: true, busy: true };
const NONE_HELD = { input: false, max: false, view: false, primary: false, simple: false, advanced: false, busy: false };

describe('the press is frozen against edits during the recheck (WP2 money path; sections 4.2, 9: M2, M6)', () => {
    test('the card is busy for the whole press: amount, Max, the view switch and the primary inactive, both views inert; released after', async () => {
        const snap = await snapshotOf(fullList());
        const reload = later();
        const c = await card({ data: firstTimer(), snapshots: [snap, reload.promise] });
        await c.type('150');
        assert.deepEqual(held(c), NONE_HELD);
        const { done } = await pressing(c);
        assert.deepEqual(held(c), ALL_HELD, 'the card can be edited while the press waits for the list');
        await c.click('#stake-max-btn');
        assert.equal(c.input().value, '150', 'Max wrote the field during the press');
        reload.resolve(snap);
        await done; await flush();
        assert.deepEqual(signedCalls(c).map(name), ['staking.bond', 'staking.nominate']);
        assert.equal(signedCalls(c)[0].args[0].toBigInt(), 150n * PDEX);
        assert.deepEqual(held(c), NONE_HELD, 'the card stays frozen after the press');
        c.close();
    });
    test('(a) a first-timer types 150, presses, then 300 during the reload: nothing is signed, SC-39, the 300 kept; the next press signs 300', async () => {
        const snap = await snapshotOf(fullList());
        const reload = later();
        const c = await card({ data: firstTimer(), snapshots: [snap, reload.promise] });
        await c.type('150');
        const { done } = await pressing(c);
        await c.type('300');
        assert.deepEqual(planLines(c), ['Stake 300 PDEX', 'Choose 8 validators'], 'the review shows 300');
        reload.resolve(snap);
        await done; await flush();
        assert.equal(nothingSent(c), 0, `signed ${c.sent.length ? signedCalls(c)[0].args[0].toBigInt() / PDEX : 0} PDEX under a review showing 300`);
        assert.equal(c.sc('SC-39b'), SC39B, 'the account or the plan on screen changed: SC-39b (fidelity review ruling b)');
        assert.equal(c.input().value, '300', 'the amount is never rewritten (M4)');
        assert.deepEqual(held(c), NONE_HELD);
        await c.submit();
        assert.deepEqual(signedCalls(c).map(name), ['staking.bond', 'staking.nominate']);
        assert.equal(signedCalls(c)[0].args[0].toBigInt(), 300n * PDEX, 'the signed amount is the one on screen');
        c.close();
    });
    test('a validator removed during the reload (the selection changed under the press): nothing is signed, SC-39', async () => {
        const snap = await snapshotOf(fullList());
        const reload = later();
        const c = await card({ data: firstTimer(), snapshots: [snap, reload.promise] });
        await c.type('150');
        const { done } = await pressing(c);
        // A selection changed under the press (WP4: script.js had a removeStakeValidator that nothing called; deleted).
        c.tab.ctx.stakeSelected.delete(V(8));
        c.tab.fn('renderStakeSelected')();
        await flush();
        reload.resolve(snap);
        await done; await flush();
        assert.equal(nothingSent(c), 0, 'nominate signed with the eight picks while the card shows seven');
        assert.equal(c.sc('SC-39b'), SC39B, 'the account or the plan on screen changed: SC-39b (fidelity review ruling b)');
        c.close();
    });
    test('(b) the card closed and reopened during the reload: nothing is signed, and the fresh card is empty and not busy', async () => {
        const snap = await snapshotOf(fullList());
        const reload = later();
        const c = await card({ data: firstTimer(), snapshots: [snap, reload.promise] });
        await c.type('150');
        const { done } = await pressing(c);
        c.doc.getElementById('stake-modal').style.display = 'none';
        const reopening = c.tab.fn('openStakeModal')();
        await flush();
        assert.equal(c.input().value, '', 'the fresh card has no amount');
        reload.resolve(snap);
        await done; await reopening; await flush();
        assert.equal(nothingSent(c), 0, 'bond and nominate were signed while the fresh card shows an empty amount');
        assert.equal(c.input().value, '');
        assert.deepEqual(held(c), { ...NONE_HELD, primary: true }, 'the fresh card is held by the old press');
        c.close();
    });
    test('the card closed during the reload: nothing is signed', async () => {
        const snap = await snapshotOf(fullList());
        const reload = later();
        const c = await card({ data: firstTimer(), snapshots: [snap, reload.promise] });
        await c.type('150');
        const { done } = await pressing(c);
        c.doc.getElementById('stake-modal').style.display = 'none';
        reload.resolve(snap);
        await done; await flush();
        assert.equal(nothingSent(c), 0, 'signed from a closed card');
        c.close();
    });
});

describe('Advanced with the fallback or a failed list signs a hand selection, as today (WP2 review, section 6 row 13; M2)', () => {
    const lists = [['failed', async () => [new Error('down')]], ['not built yet', async () => [await snapshotOf(fullList(), { full: false })]]];
    for (const [label, snaps] of lists) {
        test(`list ${label}: removing one of three in the Selected box signs nominate in Advanced; the simple view still refuses with SC-122`, async () => {
            const c = await card({ data: staker([1, 2, 3]), snapshots: await snaps() });
            await c.click('#stake-view-switch');
            assert.equal(c.q('#stake-simple')?.hidden, true);
            c.q('#stake-selected-list [data-addr="' + V(3) + '"] .stake-val-remove').click();
            await flush();
            assert.equal(c.primary().disabled, false, `Advanced refuses the hand selection (${c.doc.getElementById('stake-primary-reason').textContent})`);
            await c.click('#stake-view-simple');
            assert.equal(c.primary().disabled, true, 'the simple view signs a change of validators it does not show');
            assert.equal(c.sc('SC-122'), SC122);
            await c.submit();
            assert.equal(nothingSent(c), 0);
            await c.click('#stake-view-switch');
            await c.submit();
            assert.deepEqual(signedCalls(c).map(name), ['staking.nominate'], 'the Selected box on screen is signed');
            assert.deepEqual(signedCalls(c)[0].args[0].map(ss58), [V(1), V(2)]);
            c.close();
        });
    }
});

describe('cross-file promises', () => {
    test('every spec id the view uses exists in STAKE_COPY; no stake card file reads the commission-only estimate (M10)', () => {
        const src = stripComments(readFileSync(new URL('../lib/stake-card-view.js', import.meta.url), 'utf8'));
        const ids = new Set(src.match(/SC-\d+[a-z]?\b/g) || []);
        assert.ok(ids.size > 30, `the view uses ${ids.size} spec ids`);
        for (const id of ids) assert.ok(id in stakePlan.STAKE_COPY, `${id} is not in STAKE_COPY`);
        assert.ok(!/apy\.js|estimatedApy|realApy|currentApy/.test(src), 'lib/stake-card-view.js reads the commission-only estimate');
    });
    test('script.js stays wiring: the stake card body is shorter than before and the file under the ceiling', () => {
        const lines = (SCRIPT.match(/\n/g) || []).length;
        assert.ok(lines < 14697, `script.js has ${lines} lines; WP2 must lower it (14697 before)`);
    });
});

// ── Stake card is released when the wallet never answers (review of 0587514, money path) ──
// The card is held from the start of the recheck. If the wallet popup is closed the request stays pending,
// the promise handed to the transaction flow never settles, and after the 180 s signing cap the flow ends
// the tracking with the "waiting" stage (walletSilent). The card must be usable again then, with the typed
// amount and the picks as they were; a late answer or a second release changes nothing.
// A fake clock stands in for the cap; the fake tracker follows lib/tx-submit.js: start() says "signing",
// the cap says "waiting", send() is the wallet step.
function silentWallet(c, { answers = [] } = {}) {
    const clock = { at: 0, timers: [], set(fn, ms) { this.timers.push({ due: this.at + ms, fn }); },
        advance(ms) { this.at += ms; for (const t of this.timers.filter(x => x.due <= this.at)) { this.timers.splice(this.timers.indexOf(t), 1); t.fn(); } } };
    const stages = [];
    let n = 0;
    c.tab.ctx.trackSignedTx = (o) => ({
        start() { o.onStage('signing', {}); stages.push('signing'); clock.set(() => { stages.push('waiting'); o.onStage('waiting', { walletSilent: true }); }, SIGNING_CAP_MS); },
        buildFailed() {},
        send: (tx, who) => { c.sent.push({ tx, who, action: o.action }); return answers[n++] || new Promise(() => {}); }
    });
    return { clock, stages };
}
const picksOf = (c) => Array.from(c.tab.ctx.stakeSelected.keys()).sort();

describe('the card is released when the wallet never answers (money path: a failed signature keeps the amount and picks)', () => {
    test('the popup is closed, the request stays pending: after the 180 s cap the amount, Max, the view switch and both views are usable again, nothing typed or picked is lost', async () => {
        const c = await card({ data: firstTimer(), snapshots: [await snapshotOf(fullList()), await snapshotOf(fullList())] });
        const { clock } = silentWallet(c);
        await c.type('150');
        const picks = picksOf(c), lines = planLines(c);
        assert.ok(picks.length > 0, 'the card drew its picks');
        const { done } = await pressing(c);
        done.catch(() => {});
        await flush();
        assert.equal(c.sent.length, 1, 'the wallet has the transaction');
        assert.deepEqual(held(c), ALL_HELD, 'held while the wallet decides');
        clock.advance(SIGNING_CAP_MS - 1000); await flush();
        assert.deepEqual(held(c), ALL_HELD, 'released before the cap');
        clock.advance(2000); await flush();
        assert.deepEqual(held(c), NONE_HELD, 'after the cap the amount, Max, the view switch and both views stay inert');
        assert.equal(c.input().value, '150', 'the typed amount is unchanged');
        assert.deepEqual(picksOf(c), picks, 'the picks are unchanged');
        assert.deepEqual(planLines(c), lines, 'the review is unchanged');
        await c.click('#stake-max-btn');
        assert.notEqual(c.input().value, '150', 'Max does nothing after the cap');
        await c.type('200');
        assert.equal(c.input().value, '200');
        await c.click('#stake-view-switch');
        assert.equal(c.q('.stake-advanced').hasAttribute('inert'), false);
        assert.equal(c.q('#stake-view-switch').disabled, false);
        c.close();
    });
    test('a throw inside the recheck after the hold releases the card', async () => {
        const c = await card({ data: firstTimer(), snapshots: [await snapshotOf(fullList()), await snapshotOf(fullList())] });
        silentWallet(c);
        await c.type('150');
        const real = c.tab.ctx.stakeFormPlan;
        let calls = 0;
        c.tab.ctx.stakeFormPlan = (...a) => { if (++calls > 1) throw new Error('boom'); return real(...a); };
        let thrown = null;
        const done = c.tab.fn('submitStakeTx')().catch(e => { thrown = e; });
        await flush(); await done;
        assert.ok(thrown, 'the press ended with the error');
        assert.equal(c.sent.length, 0, 'nothing was signed');
        assert.deepEqual(held(c), NONE_HELD, 'the card stayed held after a throw in the recheck');
        assert.equal(c.input().value, '150');
        c.close();
    });
    test('the release runs once: a stage end and then the settled promise do not release a later press', async () => {
        const c = await card({ data: firstTimer(), snapshots: [await snapshotOf(fullList()), await snapshotOf(fullList())] });
        let answer;
        const first = new Promise(r => { answer = r; });
        const { clock } = silentWallet(c, { answers: [first] });
        await c.type('150');
        const one = await pressing(c);
        clock.advance(SIGNING_CAP_MS + 1); await flush();
        assert.deepEqual(held(c), NONE_HELD, 'released by the end of tracking');
        let end;
        c.tab.ctx.loadValidatorsForPicker = () => new Promise((r) => { end = r; });
        const two = await pressing(c);
        assert.deepEqual(held(c), ALL_HELD, 'a second press holds the card');
        answer(); await one.done; await flush();
        assert.deepEqual(held(c), ALL_HELD, 'the first press released the second one\'s hold');
        c.doc.getElementById('stake-modal').style.display = 'none'; end(null); await two.done;   // the read has a limit now (#293): end the press before the page goes
        c.close();
    });
});

// ── Fidelity review 2026-11-24 (cto-team/plans/2026-11-24-fidelity-review-locks-stake-refresh.md): M2, M3, M4, rulings b and c, S1, S2, S5 ──
const SC14F = 'The rewards change you made in Advanced is signed only from Advanced.';
describe('fidelity review 2026-11-24: the Stake PDEX card', () => {
    test('M2: two of four not earning keeps SC-160 ("are"); one is SC-160s ("is")', async () => {
        const two = await card({ data: staker([1, 2, 20, 21]), snapshots: [await snapshotOf([...fullList(), val(20, 18, { active: false, name: 'Validator T' }), val(21, 18, { active: false, name: 'Validator U' })])] });
        assert.equal(two.sc('SC-160'), '2 of your 4 validators are not earning for you.');
        assert.equal(two.sc('SC-160s'), '');
        two.close();
        const one = await card({ data: staker([1, 2, 3, 20]), snapshots: [await snapshotOf([...fullList(), val(20, 18, { active: false, name: 'Validator T' })])] });
        assert.equal(one.sc('SC-160s'), '1 of your 4 validators is not earning for you.');
        assert.equal(one.sc('SC-160'), '', 'never "1 ... are"');
        one.close();
    });
    test('M3: the replacement headline counts what is added (4 validators become 8: keep 3, remove 1, add 5)', async () => {
        const c = await card({ data: staker([1, 2, 3, 20]), snapshots: [await snapshotOf([...fullList(), val(20, 18, { active: false, name: 'Validator T' })])] });
        await c.click('[data-sc="SC-161a"]');
        assert.equal(listed(c, '[data-group="added"] li[data-addr]').length, 5);
        assert.equal(c.sc('SC-30d'), 'Replacement: keep 3, remove 1, add 5');
        c.close();
    });
    test('M4: a rewards change made in Advanced is stated in Simple with SC-14f (no new accent); going back to the setting read drops it', async () => {
        const c = await card({ data: staker([1, 2]), payee: { kind: 'stash', account: '' } });
        assert.equal(c.sc('SC-14f'), '', 'nothing changed yet');
        await c.click('#stake-view-switch');
        const radio = c.q('#stake-rewards input[name="stake-payee"][value="staked"]');
        assert.ok(radio, 'the Add to my stake radio');
        radio.checked = true;
        radio.dispatchEvent(new c.doc.defaultView.Event('change', { bubbles: true }));
        await flush();
        await c.click('#stake-view-simple');
        openHow(c);
        assert.equal(c.sc('SC-14b'), 'Rewards are paid to this account as spendable PDEX.', 'Simple still states the setting on chain');
        assert.equal(c.sc('SC-14f'), SC14F);
        const line = c.q('[data-sc="SC-14f"]').closest('.ui-panel');
        assert.ok(line && !line.closest('details'), 'on the card, not behind How it works');
        assert.ok(line.classList.contains('is-info') && line.classList.contains('is-line'), 'no new accent');
        await c.click('#stake-view-switch');
        const back = c.q('#stake-rewards input[name="stake-payee"][value="stash"]');
        back.checked = true;
        back.dispatchEvent(new c.doc.defaultView.Event('change', { bubbles: true }));
        await flush();
        await c.click('#stake-view-simple');
        assert.equal(c.q('details.stake-how').open, true, 'left open');
        assert.equal(c.sc('SC-14f'), '', 'the setting read again: no change, no hint');
        c.close();
    });
    test('ruling c: the Advanced figure slot says SC-109c when the stake could not be read', async () => {
        const c = await card({ data: staker([1, 2], { totalStaked: 0, activeStaked: 0, ledgerRead: 'failed' }) });
        await c.click('#stake-view-switch');
        assert.equal(c.doc.getElementById('stake-current')?.textContent.trim(), 'Could not be read');
        c.close();
    });
    test('S1: no SC-04 hint above SC-115 (state 9)', async () => {
        const c = await card({ data: firstTimer({ free: 101.02, transferable: 100.02 }) });
        assert.ok(c.sc('SC-115'));
        assert.equal(c.sc('SC-04'), '', '"You can stake up to" directly above "Staking needs"');
        c.close();
    });
    test('S2: Advanced states the figure once (no SC-04 hint beside "You can stake up to")', async () => {
        const c = await card({ data: firstTimer() });
        assert.equal(c.sc('SC-04'), 'You can stake up to 499.8 PDEX.', 'the simple view keeps it');
        await c.click('#stake-view-switch');
        assert.equal(c.sc('SC-04'), '');
        assert.equal(c.doc.getElementById('stake-max-figure')?.textContent.trim(), '499.8 PDEX');
        c.close();
    });
    test('S5: a list that failed to load in Advanced offers Try again (SC-113), which loads it again', async () => {
        const c = await card({ data: firstTimer(), snapshots: [new Error('down'), await snapshotOf(fullList())] });
        await c.click('#stake-view-switch');
        const list = c.doc.getElementById('stake-validator-list');
        assert.equal(list.querySelector('[data-sc="SC-112"]')?.textContent.trim(), 'Could not load the validator list.');
        const retry = list.querySelector('[data-sc="SC-113"]');
        assert.ok(retry, 'no Try again beside SC-112 in the Advanced list');
        assert.equal(retry.textContent.trim(), 'Try again');
        const before = c.loads();
        retry.click();
        await flush();
        assert.equal(c.loads(), before + 1, 'the list is loaded again');
        c.close();
    });
});
