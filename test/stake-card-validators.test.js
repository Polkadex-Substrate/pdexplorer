// "Add or change validators": the stake card opened as the validators editor (design
// 2026-11-27-nominate-more-and-my-stashes.md, sections 2.1 to 2.4 and 2.6; CEO decisions Q1 of 27 Nov). Money path:
// the selection that is signed starts differently (every current validator kept; the banner's removals shown).
//
// Everything runs the REAL page code, as test/stake-card-advanced.test.js does: the modal markup sliced out of
// index.html, the REAL openStakeModal, submitStakeTx, the picker glue and submitSignedTx lifted from script.js into a
// wallet-world tab, the view lib/stake-card-view.js over the real lib/stake-picker-view.js, lib/stake-pick.js and
// lib/stake-plan.js. globalApi is a REAL ApiPromise booted from the mainnet 394 metadata; only the transaction watcher
// is a recorder. The call stays staking.nominate(targets) built by planStakeCalls and buildStakeTx.
//
// Strings by spec id, verbatim (data-sc). Addresses are filler bytes at prefix 88; the names are "Validator A" to
// "Validator T". None belongs to anyone.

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
const SC = stakePlan.STAKE_COPY;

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
    // Staking.Validators for the stash reads as absent (stored size 0): the stash does not validate (rule V6 passes).
    const mock = mockProvider({ metadataHex: fx.metadata, specVersion: fx.specVersion, specName: fx.specName, transactionVersion: fx.transactionVersion,
        extra: { state_getStorageSize: () => 0 } });
    api = await ApiPromise.create({ provider: mock.provider, noInitWarn: true });
});
after(async () => { await api?.disconnect(); });

const decode = (tx) => api.registry.createType('Call', tx.method.toHex());
const name = (c) => `${c.section}.${c.method}`;
const ss58 = (x) => encodeAddress(decodeAddress(x.toString()), 88);

const ERA = 500;
const APRS = [20, 19.5, 19, 18.5, 18, 17.5, 17, 16.5, 16, 15.5, 15, 14.5];
function val(n, apr, over = {}) {
    return { address: V(n), name: `Validator ${LETTER(n)}`, active: true, commission: 5, blocked: false, selfStake: 1000, totalStake: 50000,
        exposurePages: 1, exposureNominators: 20, backers: 20, identity: { hasIdentity: false, verified: false, parent: null }, slashEras: [],
        commissionHistory: { raisedRecently: false, pendingRaise: false },
        perf: { 28: { status: 'ok', apr, erasUsed: 28, electedEras: 28, missedEras: 0, reliability: 100 } }, ...over };
}
const fullList = () => APRS.map((apr, i) => val(i + 1, apr));
// Validator T (20): waiting this era, so not earning for the stakers behind it (SC-164a).
const withT = () => [...fullList(), val(20, 18, { active: false })];
async function snapshotOf(list, { full = true, quota = 16 } = {}) {
    return loadPickerData(async (url) => (url.endsWith('validator-choice')
        ? (full ? { validators: list, activeEra: ERA, maxNominations: quota, exposurePageSize: 256 } : { status: 'Initializing', validators: [] })
        : { validators: list.map(v => ({ address: v.address, name: v.name, commission: v.commission, totalStake: v.totalStake })), commissionHistoryEra: ERA }));
}
const NETWORK = { minStake: 100, eraDurationMs: 86_400_000, unbondingMs: 28 * 86_400_000 };
const firstTimer = () => ({ address: ME, balance: { free: 501, transferable: 500 },
    staking: { totalStaked: 0, activeStaked: 0, nominating: [], ledgerRead: 'ok', controller: null }, network: NETWORK });
const staker = (nominating = [1, 2]) => ({ address: ME, balance: { free: 1000, transferable: 500 },
    staking: { totalStaked: 200, activeStaked: 200, nominating: nominating.map(n => ({ address: V(n), name: `Validator ${LETTER(n)}` })), ledgerRead: 'ok', controller: ME },
    network: NETWORK });
const EDIT = { intent: 'validators' };

// One open card. open: what openStakeModal is called with (the editor: { intent: 'validators', keep, add }).
async function card({ data, snapshots, open, view = 'simple', payee = { kind: 'staked', account: '' } }) {
    const ext = fakeExtension('polkadot-js', [{ address: ME, name: 'One' }]);
    const profile = makeProfile({ extensions: [ext] });
    profile.local.setItem('pdex_wallet_address', ME);
    profile.local.setItem('pdex_wallet_source', 'polkadot-js');
    if (view) profile.local.setItem('pdex_stake_view_v1', view);
    const tab = openTab(profile, { path: '/wallet/' + data.address });
    const doc = tab.root.ownerDocument;
    doc.body.insertAdjacentHTML('beforeend', MODAL);
    tab.ctx.window.localStorage = profile.local;
    const queue = (snapshots || [await snapshotOf(fullList())]).slice();
    const sent = [];
    Object.assign(tab.ctx, stakePlan, stakeCardView, {
        FEE_MARGIN, pdexToPlanck, maxNominationsFrom, createStakePicker, payeeOf, Math, Number, parseFloat, BigInt,
        stakingFormatPDEX: (n) => Number(n || 0).toFixed(4), stakingFormatNumber: (n) => String(n), showTxNotice: () => {},
        currentWalletData: data, stakeSelected: new Map(), stakeValidators: [], stakePicker: null, stakeCard: null,
        stakeRefresh: { tracked: () => null, opened: () => {} },
        validatorsCache: null, validatorsCacheAt: 0, VALIDATORS_CACHE_TTL: 60_000, stakeQuotaWarned: false,
        loadValidatorsForPicker: async () => {
            const next = queue.length > 1 ? queue.shift() : queue[0];
            if (next instanceof Error) throw next;
            tab.ctx.validatorsCache = next;
            return next;
        },
        readStakePayee: async () => payee,
        refreshWalletDashboardFor: () => {},
        globalApi: api, liveRuntimeError: () => null,
        multisigStore: { find: () => null },
        multisigUI: { review: async () => {} },
        showTxStatus: () => ({ stage: 'failed' }),
        postAction: { observe: () => ({ stage: (f) => f, show: (f) => f }) },
        trackSignedTx: (o) => ({ start() {}, buildFailed() {}, send: async (tx, who) => { sent.push({ tx, who, action: o.action }); } })
    });
    vm.runInContext(LIFT.map(lift).join(''), tab.ctx);
    await tab.fn('openStakeModal')(open);
    await flush();
    const q = (s) => doc.querySelector('#stake-modal ' + s);
    const qa = (s) => Array.from(doc.querySelectorAll('#stake-modal ' + s));
    const shown = (el) => { for (let e = el; e; e = e.parentElement) { if (e.hidden || (e.style && e.style.display === 'none')) return false; if (e.tagName === 'DETAILS' && !e.open && el !== e && !el.closest('summary')) return false; } return !!el; };
    const sc = (id) => { const els = qa(`[data-sc="${id}"]`).filter(shown); return els.length ? els.map(e => e.textContent.replace(/\s+/g, ' ').trim()).join(' | ') : ''; };
    const input = () => doc.getElementById('stake-amount-input');
    const primary = () => doc.getElementById('submit-stake-tx-btn');
    const ev = (el, type) => el.dispatchEvent(new doc.defaultView.Event(type, { bubbles: true }));
    const type = async (v) => { const i = input(); i.value = v; ev(i, 'input'); await flush(); };
    const click = async (sel) => { const el = q(sel); assert.ok(el, `no ${sel} in the card`); el.click(); await flush(); };
    const errorText = () => { const e = doc.getElementById('stake-modal-error'); return !e || e.style.display === 'none' ? '' : e.textContent; };
    const submit = async () => { await tab.fn('submitStakeTx')(); await flush(); };
    const primaries = () => qa('.validate-primary').filter(shown).length;
    const lines = () => qa('#stake-sign .stake-plan-lines li').filter(shown).map(li => li.textContent.trim());
    const addrs = (sel) => qa(sel).map(e => e.getAttribute('data-addr'));
    // The selection that is signed: the rows of "Your validators" (Kept and Added once the groups show).
    const selected = () => addrs('#stake-selected-list .stake-validator-item[data-addr]');
    const removed = () => addrs('#stake-removed [data-group="removed"] .stake-validator-item[data-addr]');
    const group = (g) => addrs(`#stake-selected-list [data-group="${g}"] .stake-validator-item[data-addr]`);
    const row = (a) => q(`#stake-selected-list .stake-validator-item[data-addr="${a}"]`);
    const removeRow = async (a) => { const b = q(`#stake-selected-list .stake-validator-item[data-addr="${a}"] [data-stake-action="remove"]`); assert.ok(b, `no Remove for ${a}`); b.click(); await flush(); };
    const putBack = async (a) => { const b = q(`#stake-removed .stake-validator-item[data-addr="${a}"] [data-stake-action="put-back"]`); assert.ok(b, `no Put back for ${a}`); b.click(); await flush(); };
    const addFromList = async (a) => { const r = q(`#stake-validator-list .stake-validator-item[data-addr="${a}"]`); assert.ok(r, `no list row ${a}`); r.click(); await flush(); };
    const reason = () => { const r = doc.getElementById('stake-primary-reason'); return r && !r.hidden ? r.textContent : ''; };
    const signed = (i = 0) => { const top = decode(sent[i].tx); return name(top) === 'utility.batchAll' ? top.args[0] : [top]; };
    return { tab, doc, q, qa, sc, shown, ev, input, primary, type, click, errorText, submit, primaries, lines, selected, removed, group, row, removeRow, putBack,
        addFromList, reason, signed, sent, profile, close: () => tab.close() };
}

describe('the editor opens on the staker\'s own list (2.2)', () => {
    test('the intent opens the editor whatever the remembered view is, and does not write it', async () => {
        for (const view of ['simple', 'advanced']) {
            const c = await card({ data: staker([1, 2, 3]), open: EDIT, view });
            assert.ok(c.q('#stake-title').textContent.trim().startsWith('Your validators'), 'NM-02 in the title');
            assert.equal(c.sc('NM-03'), SC['NM-03']);
            assert.equal(c.sc('SC-02'), '', 'the plain Advanced lede is not shown');
            assert.equal(c.shown(c.q('#stake-view-switch')), false, 'no Advanced switch: there is nothing simpler to switch to');
            assert.equal(c.shown(c.q('#stake-simple')), false, 'the Advanced layout');
            assert.equal(c.profile.local.getItem('pdex_stake_view_v1'), view, 'the remembered view is untouched');
            c.close();
        }
    });
    test('every current validator in on-chain order, the count against the quota, room left, the rule, one primary', async () => {
        const c = await card({ data: staker([3, 1, 2]), open: EDIT });
        assert.deepEqual(c.selected(), [V(3), V(1), V(2)], 'all present before any press, in on-chain order');
        assert.equal(c.sc('NM-04'), 'Your validators, 3 of 16');
        assert.equal(c.sc('NM-05'), 'You can add 13 more.');
        assert.equal(c.row(V(1)).querySelector('[data-sc="NM-08"]').textContent.trim(), 'Active this era', 'a healthy row carries words, no colour');
        assert.equal(c.row(V(1)).querySelector('.ui-chip'), null);
        const rm = c.row(V(1)).querySelector('[data-stake-action="remove"]');
        assert.equal(rm.textContent.trim(), 'Remove');
        assert.equal(rm.getAttribute('data-sc'), 'NM-09a');
        assert.equal(c.qa('#stake-selected-list [data-group]').length, 0, 'one list before any change: no groups');
        assert.equal(c.sc('NM-07'), SC['NM-07']);
        assert.equal(c.sc('NM-18'), SC['NM-18']);
        assert.equal(c.primaries(), 1, 'one gradient button');
        assert.equal(c.primary().disabled, true);
        assert.equal(c.reason(), SC['NM-14'], 'nothing changed');
        assert.equal(c.primary().textContent.trim(), 'Sign and update validators');
        assert.equal(c.qa('[data-stake-action="auto"]').filter(c.shown).length, 0, 'no automatic choice offered in the editor');
        c.close();
    });
    test('the amount and rewards sit in the closed optional block (NM-17); an amount already typed opens it', async () => {
        const c = await card({ data: staker([1, 2]), open: EDIT });
        const opt = c.q('details#stake-optional');
        assert.ok(opt, 'the optional block');
        assert.equal(opt.querySelector('summary').textContent.trim(), SC['NM-17']);
        assert.equal(opt.open, false);
        assert.ok(opt.contains(c.input()), 'the amount is inside it');
        assert.ok(opt.contains(c.q('#stake-rewards')), 'the rewards are inside it');
        await c.type('5');
        assert.equal(opt.open, true, 'opened by an amount');
        c.close();
        const plain = await card({ data: staker([1, 2]), view: 'advanced' });
        assert.equal(plain.q('details#stake-optional').contains(plain.input()), false, 'plain Advanced keeps the amount where it was');
        assert.equal(plain.shown(plain.q('details#stake-optional')), false);
        plain.close();
    });
});

describe('not earning: keep everything, flag, one press (Q1, V2)', () => {
    test('a waiting validator stays kept with its amber reason; NM-15 moves exactly the ones not earning to Removed', async () => {
        const c = await card({ data: staker([1, 20, 2]), snapshots: [await snapshotOf(withT())], open: EDIT });
        assert.deepEqual(c.selected(), [V(1), V(20), V(2)], 'nothing removed on open');
        const chip = c.row(V(20)).querySelector('.ui-chip.is-wait[data-sc="SC-164a"]');
        assert.ok(chip, 'the reason as an amber chip');
        assert.equal(chip.textContent.trim(), 'not active this era');
        assert.equal(c.sc('SC-160s'), '1 of your 3 validators is not earning for you.');
        assert.ok(c.q('[data-sc="SC-160s"]').closest('.ui-panel.is-warn'));
        const b = c.q('[data-stake-action="drop-unhealthy"]');
        assert.equal(b.textContent.trim(), 'Remove the ones not earning');
        assert.equal(b.getAttribute('data-sc'), 'NM-15');
        assert.ok(b.classList.contains('validate-secondary'));
        await c.click('[data-stake-action="drop-unhealthy"]');
        assert.deepEqual(c.group('kept'), [V(1), V(2)]);
        assert.deepEqual(c.group('added'), []);
        assert.deepEqual(c.removed(), [V(20)]);
        assert.ok(c.q(`#stake-removed [data-addr="${V(20)}"] [data-sc="SC-164a"]`), 'a removed row keeps its reason');
        assert.equal(c.sc('SC-160s'), '', 'the panel goes once they are removed');
        assert.deepEqual(c.lines(), ['Replacement: keep 2, remove 1, add 0', 'This sends your full list of 2 validators in one transaction.']);
        await c.submit();
        assert.deepEqual(c.signed().map(name), ['staking.nominate']);
        assert.deepEqual(c.signed()[0].args[0].map(ss58), [V(1), V(2)]);
        c.close();
    });
    test('no panel when every validator earns, and none when health is not known (snapshot not full)', async () => {
        const healthy = await card({ data: staker([1, 2]), open: EDIT });
        assert.equal(healthy.qa('[data-stake-action="drop-unhealthy"]').length, 0);
        healthy.close();
        const thin = await card({ data: staker([1, 20]), snapshots: [await snapshotOf(withT(), { full: false })], open: EDIT });
        assert.equal(thin.qa('[data-stake-action="drop-unhealthy"]').length, 0, 'nothing is called unhealthy without the facts');
        assert.deepEqual(thin.selected(), [V(1), V(20)]);
        thin.close();
    });
});

describe('Kept, Added, Removed: the review says keep, remove, add before signing (V1, V4, V5)', () => {
    test('groups appear after the first change and equal the plan\'s diff; the call sends kept in on-chain order, then added', async () => {
        const c = await card({ data: staker([1, 2, 3]), open: EDIT });
        await c.removeRow(V(2));
        await c.addFromList(V(6));
        await c.addFromList(V(5));
        assert.deepEqual(c.group('kept'), [V(1), V(3)]);
        assert.deepEqual(c.group('added'), [V(6), V(5)], 'in the order added');
        assert.deepEqual(c.removed(), [V(2)]);
        assert.deepEqual(['SC-163a', 'SC-163c', 'SC-163b'].map(id => c.sc(id)), ['Kept', 'Added', 'Removed']);
        const plan = c.tab.ctx.stakeCard.model().form.plan;
        assert.deepEqual({ kept: c.group('kept'), added: c.group('added'), removed: c.removed() }, { kept: plan.diff.kept, added: plan.diff.added, removed: plan.diff.removed });
        assert.deepEqual(c.lines(), ['Replacement: keep 2, remove 1, add 2', 'This sends your full list of 4 validators in one transaction.']);
        assert.equal(c.sc('NM-19'), 'Keep 2, remove 1, add 2');
        assert.equal(c.sc('NM-04'), 'Your validators, 4 of 16');
        await c.submit();
        assert.deepEqual(c.signed()[0].args[0].map(ss58), [V(1), V(3), V(6), V(5)]);
        c.close();
    });
    test('added only: NM-11 and NM-13, the status line after an add, SC-51', async () => {
        const c = await card({ data: staker([1, 2]), open: EDIT });
        await c.addFromList(V(5));
        assert.equal(c.q('#stake-editor-status').getAttribute('role'), 'status');
        assert.equal(c.q('#stake-editor-status').textContent.trim(), 'Validator E was added to your list. Review and sign to make it count. You can add 13 more.');
        assert.deepEqual(c.lines(), ['Add 1 validator. You keep all 2 you have.', 'This sends your full list of 3 validators in one transaction.']);
        await c.addFromList(V(6));
        assert.deepEqual(c.lines(), ['Add 2 validators. You keep all 2 you have.', 'This sends your full list of 4 validators in one transaction.']);
        assert.equal(c.primary().textContent.trim(), 'Sign and update validators');
        assert.equal(c.primary().disabled, false);
        await c.submit();
        assert.deepEqual(c.signed().map(name), ['staking.nominate']);
        assert.deepEqual(c.signed()[0].args[0].map(ss58), [V(1), V(2), V(5), V(6)]);
        c.close();
    });
    test('Remove then Put back: the list is as it was, in on-chain order, and nothing is signed (NM-14)', async () => {
        const c = await card({ data: staker([1, 2, 3]), open: EDIT });
        await c.removeRow(V(1));
        assert.deepEqual(c.removed(), [V(1)]);
        const pb = c.q(`#stake-removed [data-addr="${V(1)}"] [data-stake-action="put-back"]`);
        assert.equal(pb.textContent.trim(), 'Put back');
        assert.equal(pb.getAttribute('data-sc'), 'NM-09b');
        await c.putBack(V(1));
        assert.deepEqual(c.selected(), [V(1), V(2), V(3)]);
        assert.equal(c.qa('#stake-selected-list [data-group]').length, 0, 'back to one list');
        assert.equal(c.primary().disabled, true);
        assert.equal(c.reason(), SC['NM-14']);
        await c.submit();
        assert.equal(c.sent.length, 0);
        c.close();
    });
    test('at the quota an add shows SC-108 and the list is unchanged; the capacity line says it is full', async () => {
        const c = await card({ data: staker([1, 2, 3]), snapshots: [await snapshotOf(fullList(), { quota: 3 })], open: EDIT });
        assert.equal(c.sc('NM-05'), '');
        assert.equal(c.sc('SC-108'), 'You can choose up to 3 validators. Remove one to add another.');
        await c.addFromList(V(5));
        assert.equal(c.errorText(), 'You can choose up to 3 validators. Remove one to add another.');
        assert.deepEqual(c.selected(), [V(1), V(2), V(3)]);
        c.close();
    });
    test('removing every validator leaves SC-107; the amount field is untouched by every action', async () => {
        const c = await card({ data: staker([1, 2]), open: EDIT });
        await c.type('7');
        await c.removeRow(V(1));
        await c.putBack(V(1));
        await c.addFromList(V(5));
        await c.removeRow(V(5));
        assert.equal(c.input().value, '7');
        await c.type('');
        await c.removeRow(V(1));
        await c.removeRow(V(2));
        assert.equal(c.reason(), SC['SC-107']);
        assert.equal(c.input().value, '');
        c.close();
    });
});

describe('from a banner: the dropped ones are shown, never removed silently (E2, V2, finding F2)', () => {
    test('the editor with a keep list: Kept, and the rest in Removed with the reason and NM-16, each with Put back', async () => {
        const c = await card({ data: staker([1, 20, 2]), snapshots: [await snapshotOf(withT())], open: { intent: 'validators', keep: [V(1), V(2)] } });
        assert.deepEqual(c.group('kept'), [V(1), V(2)]);
        assert.deepEqual(c.removed(), [V(20)]);
        assert.equal(c.sc('NM-16'), SC['NM-16']);
        assert.ok(c.q(`#stake-removed [data-addr="${V(20)}"] [data-sc="SC-164a"]`));
        assert.deepEqual(c.lines(), ['Replacement: keep 2, remove 1, add 0', 'This sends your full list of 2 validators in one transaction.']);
        await c.putBack(V(20));
        assert.deepEqual(c.selected(), [V(1), V(20), V(2)], 'put back in its on-chain place');
        assert.equal(c.reason(), SC['NM-14']);
        c.close();
    });
    test('plain Advanced with a keep list shows the dropped ones too (F2)', async () => {
        const c = await card({ data: staker([1, 2, 3]), open: [V(1), V(2)], view: 'advanced' });
        assert.deepEqual(c.selected(), [V(1), V(2)]);
        assert.deepEqual(c.removed(), [V(3)]);
        assert.equal(c.sc('NM-16'), SC['NM-16']);
        await c.putBack(V(3));
        assert.deepEqual(c.selected(), [V(1), V(2), V(3)]);
        c.close();
    });
});

describe('the list could not load (2.6 states)', () => {
    test('a removal can be planned and signed; an add cannot (no list to add from)', async () => {
        const c = await card({ data: staker([1, 2, 3]), snapshots: [new Error('down')], open: EDIT });
        assert.deepEqual(c.selected(), [V(1), V(2), V(3)], 'the rows from the wallet payload');
        assert.equal(c.qa('#stake-validator-list .stake-val-add').length, 0);
        await c.removeRow(V(3));
        assert.equal(c.primary().disabled, false);
        assert.deepEqual(c.lines(), ['Replacement: keep 2, remove 1, add 0', 'This sends your full list of 2 validators in one transaction.']);
        await c.submit();
        assert.deepEqual(c.signed()[0].args[0].map(ss58), [V(1), V(2)]);
        c.close();
    });
});

describe('the search in the editor (2.7 FS7)', () => {
    test('a query that matches none of the user\'s validators leaves Kept, Added and Removed whole', async () => {
        const c = await card({ data: staker([1, 2, 3]), open: EDIT });
        await c.removeRow(V(2));
        await c.addFromList(V(5));
        const s = c.q('#stake-validator-search');
        s.value = 'validator k';
        c.ev(s, 'input');
        await flush();
        assert.deepEqual(c.group('kept'), [V(1), V(3)]);
        assert.deepEqual(c.group('added'), [V(5)]);
        assert.deepEqual(c.removed(), [V(2)]);
        assert.deepEqual(c.qa('#stake-validator-list .stake-validator-item[data-addr]').map(e => e.getAttribute('data-addr')), [V(11)]);
        c.close();
    });
});

describe('Simple: one way in for an existing staker (E3)', () => {
    test('SC-35 under the summary, outside the disclosure, once: it opens the editor for an existing staker, the search for a first stake', async () => {
        const c = await card({ data: staker([1, 2]) });
        const b = c.q('#stake-simple [data-stake-action="edit"]');
        assert.ok(b && c.shown(b), 'visible without opening anything');
        assert.equal(b.closest('details'), null);
        assert.equal(b.textContent.trim(), 'Change validators');
        assert.equal(b.getAttribute('data-sc'), 'SC-35');
        assert.ok(b.classList.contains('validate-secondary'));
        assert.ok(b.querySelector('.bx-edit-alt'));
        assert.equal(c.qa('[data-sc="SC-35"]').length, 1, 'one label for one thing');
        assert.equal(c.qa('[data-sc="NM-01"], [data-stake-action="choose"]').length, 0);
        c.close();
        const f = await card({ data: firstTimer() });
        assert.equal(f.qa('[data-sc="SC-35"]').length, 1);
        assert.equal(f.qa('[data-stake-action="edit"]').length, 0);
        f.close();
    });
    test('pressing it opens the editor in place, the amount kept, the remembered view not written', async () => {
        const c = await card({ data: staker([1, 2]) });
        await c.type('4');
        await c.click('#stake-simple [data-stake-action="edit"]');
        assert.ok(c.q('#stake-title').textContent.trim().startsWith('Your validators'));
        assert.deepEqual(c.selected(), [V(1), V(2)]);
        assert.equal(c.input().value, '4');
        assert.equal(c.profile.local.getItem('pdex_stake_view_v1'), 'simple');
        c.close();
    });
    test('a plain opening after the editor is the plain card again', async () => {
        const c = await card({ data: staker([1, 2]), open: EDIT });
        await c.removeRow(V(2));
        await c.tab.fn('openStakeModal')();
        await flush();
        assert.ok(c.q('#stake-title').textContent.trim().startsWith('Stake PDEX'));
        assert.equal(c.shown(c.q('#stake-view-switch')), true);
        assert.deepEqual(c.qa('#stake-selected-list .stake-validator-item[data-addr]').map(e => e.getAttribute('data-addr')), [V(1), V(2)], 'a hand-made change is not kept after close');
        c.close();
    });
});

// S12 wiring (the merge bug, design 4.5 W6, W7, W10): "My stashes" opens the card through a one-shot wallet intent. A row with
// rewards paid to no account opens it on Rewards; a stash with no validators opens the plain card (state 8), not an empty editor.
describe('S12 wiring: the card opened by an intent from My stashes', () => {
    test('intent rewards: the Advanced layout for this opening only, not the editor, focus on the rewards choice', async () => {
        const c = await card({ data: staker([1, 2]), open: { intent: 'rewards' }, view: 'simple' });
        assert.equal(c.shown(c.q('#stake-simple')), false, 'the Advanced layout');
        assert.ok(!c.q('#stake-title').textContent.trim().startsWith('Your validators'), 'not the validators editor');
        assert.equal(c.profile.local.getItem('pdex_stake_view_v1'), 'simple', 'the remembered view is untouched');
        const a = c.doc.activeElement;
        assert.ok(a && a.name === 'stake-payee' && c.q('#stake-rewards').contains(a), 'focus is on the rewards choice');
        c.close();
    });
    test('intent validators for a stake with no validators (state 8) opens the plain card, not an empty editor', async () => {
        const c = await card({ data: staker([]), open: EDIT, view: 'simple' });
        assert.ok(!c.q('#stake-title').textContent.trim().startsWith('Your validators'), 'not the editor');
        assert.equal(c.sc('NM-03'), '');
        c.close();
    });
});

// Changing validators without staking more. A staker changed validators with Max in the amount, and one utility.batchAll
// signed bondExtra with nominate, so the free PDEX was staked too. A staker's amount is optional and says how to keep the
// stake as it is (SC-03c, SC-04b); What you will sign says when the plan also adds PDEX, with the unstaking time (SC-81 or
// SC-81b, then SC-82), and only for bondExtra; Max is written into the field only by Max and by SC-102.
describe('a staker who changes validators is told when the same signature also stakes PDEX', () => {
    const kinds = (c) => { const f = c.tab.ctx.stakeCard.model().form; return f.plan && !f.message ? f.plan.calls.map(x => x.kind) : []; };
    const stakesMore = (c) => ['SC-81', 'SC-81b', 'SC-82'].map(id => c.sc(id)).filter(Boolean).join(' ');
    const optional = (c) => [c.sc('SC-03c'), c.sc('SC-04b')];
    const OPTIONAL = ['Amount to add (PDEX, optional)', 'Leave it empty to keep your stake as it is and only change validators.'];

    test('the amount is optional for a staker in Simple, Advanced and the editor, and says how to keep the stake as it is (in Simple under How it works)', async () => {
        const c = await card({ data: staker([1, 2]) });
        assert.deepEqual(optional(c), [OPTIONAL[0], ''], 'Simple: the label says optional');
        c.q('details.stake-how').open = true;
        assert.deepEqual(optional(c), OPTIONAL, 'Simple, How it works open');
        assert.equal(c.sc('SC-04'), 'You can stake up to 499.8 PDEX.', 'the figure stays');
        assert.equal(c.reason(), SC['SC-55b'], 'nothing asks for an amount (SC-55a)');
        await c.click('#stake-view-switch');
        assert.deepEqual(optional(c), OPTIONAL, 'Advanced');
        await c.click('#stake-view-simple');
        await c.click('#stake-simple [data-stake-action="edit"]');
        c.q('details#stake-optional').open = true;
        assert.deepEqual(optional(c), OPTIONAL, 'the editor');
        c.close();
        const f = await card({ data: firstTimer() });
        assert.deepEqual([f.sc('SC-03'), f.sc('SC-04b')], ['Amount to stake (PDEX)', ''], 'a first stake needs its amount');
        assert.equal(f.reason(), SC['SC-55a']);
        f.close();
    });
    test('a new staker: bond and nominate, and no such line', async () => {
        const c = await card({ data: firstTimer(), view: 'advanced' });
        await c.type('150');
        assert.deepEqual(kinds(c), ['bond', 'nominate']);
        assert.deepEqual(c.lines(), ['Stake 150 PDEX', 'Choose 8 validators']);
        assert.equal(stakesMore(c), '');
        await c.submit();
        assert.deepEqual(c.signed().map(name), ['staking.bond', 'staking.nominate']);
        c.close();
    });
    test('a staker who changes validators with the amount empty: nominate alone, and no such line', async () => {
        const c = await card({ data: staker([1, 2, 3]), open: EDIT });
        await c.removeRow(V(2));
        await c.addFromList(V(5));
        assert.deepEqual(kinds(c), ['nominate']);
        assert.deepEqual(c.lines(), ['Replacement: keep 2, remove 1, add 1', 'This sends your full list of 3 validators in one transaction.']);
        assert.equal(stakesMore(c), '');
        await c.submit();
        assert.deepEqual(c.signed().map(name), ['staking.nominate']);
        c.close();
    });
    test('the same change with Max in the amount: bondExtra and nominate in one batchAll, and the review says it also stakes that PDEX', async () => {
        const c = await card({ data: staker([1, 2, 3]), open: EDIT });
        await c.removeRow(V(2));
        await c.addFromList(V(5));
        await c.click('#stake-max-btn');
        assert.deepEqual(kinds(c), ['bondExtra', 'nominate']);
        assert.equal(c.lines()[0], 'Add 499.8 PDEX to your stake');
        assert.equal(stakesMore(c), 'This also stakes 499.8 PDEX from your free balance. Unstaking takes 28 days.', 'the chain\'s 28 eras of 24 hours');
        assert.ok(c.q('#stake-sign [data-sc="SC-81"]')?.closest('.ui-panel.is-warn.is-line'), 'an amber line in What you will sign');
        await c.type('5');
        assert.equal(stakesMore(c), 'This also stakes 5 PDEX from your free balance. Unstaking takes 28 days.', 'the amount the plan signs');
        await c.submit();
        assert.equal(name(decode(c.sent[0].tx)), 'utility.batchAll');
        assert.deepEqual(c.signed().map(name), ['staking.bondExtra', 'staking.nominate']);
        assert.equal(c.signed()[0].args[0].toBigInt(), 5n * stakePlan.PLANCK_PER_PDEX);
        c.close();
    });
    test('adding PDEX alone says it without "also", and the line goes when the amount is cleared', async () => {
        const c = await card({ data: staker([1, 2]), view: 'advanced' });
        await c.type('5');
        assert.deepEqual(kinds(c), ['bondExtra']);
        assert.deepEqual(c.lines(), ['Add 5 PDEX to your stake']);
        assert.equal(stakesMore(c), 'This stakes 5 PDEX from your free balance. Unstaking takes 28 days.');
        await c.type('');
        assert.deepEqual(kinds(c), []);
        assert.equal(stakesMore(c), '');
        c.close();
    });
    test('Max is written into the field only by Max and by SC-102: no other press, redraw, reload or opening fills it', async () => {
        const c = await card({ data: staker([1, 20]), snapshots: [await snapshotOf(withT())] });
        const empty = (step) => assert.equal(c.input().value, '', step);
        empty('on open');
        for (const [step, sel] of [['See a replacement', '[data-sc="SC-161a"]'], ['Keep my validators', '[data-sc="SC-161b"]'], ['Advanced', '#stake-view-switch'],
            ['Use the automatic choice', '[data-stake-action="auto"]'], ['Replace my selection', '[data-stake-action="auto-replace"]'], ['Simple', '#stake-view-simple'],
            ['the editor', '#stake-simple [data-stake-action="edit"]'], ['Remove the ones not earning', '[data-stake-action="drop-unhealthy"]']]) {
            await c.click(sel);
            empty(step);
        }
        await c.putBack(V(20));
        await c.addFromList(V(5));
        await c.removeRow(V(5));
        empty('editing the list');
        await c.tab.fn('loadStakeChoice')();
        await flush();
        empty('a list reload');
        c.tab.ctx.stakeCard.refreshed(staker([1, 2]));
        await flush();
        empty('the account refreshed under the card');
        await c.submit();
        empty('a press that signs nothing');
        assert.equal(c.sent.length, 0);
        await c.tab.fn('openStakeModal')(EDIT);
        await flush();
        empty('opened again');
        await c.click('#stake-max-btn');
        assert.equal(c.input().value, '499.8', 'Max');
        await c.type('600');
        assert.equal(c.sc('SC-102'), 'Use 499.8 PDEX');
        assert.equal(c.input().value, '600', 'the offer alone writes nothing');
        await c.click('[data-sc="SC-102"]');
        assert.equal(c.input().value, '499.8', 'SC-102');
        c.close();
    });
});
