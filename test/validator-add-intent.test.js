// S12 package C (design cto-team/plans/2026-11-27-nominate-more-and-my-stashes.md, 2.5; CEO decision Q2 of 27 Nov): "Add to my
// validators" on a validator's page. The control (lib/validator-add-view.js) never signs: it carries a one-shot wallet intent
// ({ kind: 'validators', add }) to My Account, where the stake card opens with that validator put in:
//   - staking, room left: the validators editor with it in Added and NM-43; full: nothing added, NM-44; already there: NM-46;
//   - no stake (or a stake with no validators): Advanced with the automatic picks plus this validator (NM-47); not twice when the
//     rule already picked it; when the rule's picks fill the quota, the last of them (lowest past return) gives way (NM-47b);
//   - the list could not load: NM-48, and the add applies once "Try again" loads it.
// The card runs as in test/stake-card-validators.test.js: the modal from index.html, openStakeModal, submitStakeTx and the picker
// glue lifted from script.js, a REAL ApiPromise on the mainnet 394 metadata, a recorder for the watcher. The call is the same
// staking.nominate(targets) from planStakeCalls and buildStakeTx. Filler addresses at prefix 88; invented names.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { encodeAddress, decodeAddress } from '@polkadot/util-crypto';
import { ApiPromise } from '@polkadot/api';
import { makeProfile, openTab, fakeExtension, A as ME } from './helpers/wallet-world.js';
import { bodyOf, stripComments } from './helpers/source.js';
import { loadFixture } from './helpers/extrinsic-builders.js';
import { mockProvider } from './helpers/mock-provider.js';
import * as stakePlan from '../lib/stake-plan.js';
import * as stakeCardView from '../lib/stake-card-view.js';
import { FEE_MARGIN } from '../lib/fee-preflight.js';
import { pdexToPlanck } from '../lib/wallet-safety.js';
import { createStakePicker, loadPickerData, maxNominationsFrom } from '../lib/stake-picker-view.js';
import { payeeOf } from '../lib/validator-manage.js';
import { runWalletIntent } from '../lib/wallet-intent.js';
import { escapeHtml } from '../lib/html-escape.js';

// Loaded softly, so that before the module exists each test fails on its own assertion rather than the whole file on an import.
let AV = {};
try { AV = await import('../lib/validator-add-view.js'); } catch (e) { AV = {}; }
const { validatorAddState, validatorAddHtml, mountValidatorAdd, readValidatorAddFacts, ADD_STATES } = AV;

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
    'getStakeableBalance', 'batchTx', 'buildBondOrExtra', 'formatDuration', 'maybeRunWalletEntryIntent'];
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
        trackSignedTx: (o) => ({ start() {}, buildFailed() {}, send: async (tx, who) => { sent.push({ tx, who, action: o.action }); } }),
        runWalletIntent, openPayoutModal: () => {}, openUnstakeModal: () => {}, stakeIntentNoteHtml: () => ''
    });
    vm.runInContext(LIFT.map(lift).join(''), tab.ctx);
    if (open !== null) { await tab.fn('openStakeModal')(open); await flush(); }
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
    const status = () => { const s = doc.getElementById('stake-editor-status'); return s ? s.textContent.trim() : ''; };
    return { status, tab, doc, q, qa, sc, shown, ev, input, primary, type, click, errorText, submit, primaries, lines, selected, removed, group, row, removeRow, putBack,
        addFromList, reason, signed, sent, profile, close: () => tab.close() };
}


const ADD = (n) => ({ intent: 'validators', add: V(n) });
const txt = (el) => el.textContent.replace(/\s+/g, ' ').trim();

describe('C: the control on a validator\'s page, one per state of 2.5 (seven rows)', () => {
    const acc = (a) => ({ status: 'connected', address: a, source: 'polkadot-js' });
    const facts = (over = {}) => ({ blocked: false, bonded: true, nominating: [V(1), V(2)], validates: false, quota: 16, ...over });
    const state = (o) => validatorAddState({ validator: V(5), same: (a, b) => a === b, ...o });
    test('the seven states', () => {
        assert.deepEqual(ADD_STATES, ['no-wallet', 'no-stake', 'add', 'full', 'in-list', 'blocked', 'none']);
        assert.equal(state({ account: { status: 'none', address: '' }, facts: facts() }), 'no-wallet');
        assert.equal(state({ account: acc(ME), facts: facts({ bonded: false, nominating: [] }) }), 'no-stake');
        assert.equal(state({ account: acc(ME), facts: facts({ nominating: [] }) }), 'no-stake', 'a stake with no validators (state 8) is offered the same card');
        assert.equal(state({ account: acc(ME), facts: facts() }), 'add');
        assert.equal(state({ account: acc(ME), facts: facts({ quota: 2 }) }), 'full');
        assert.equal(state({ account: acc(ME), facts: facts({ nominating: [V(1), V(5)] }) }), 'in-list');
        assert.equal(state({ account: acc(ME), facts: facts({ blocked: true }) }), 'blocked');
        assert.equal(state({ account: { status: 'none', address: '' }, facts: facts({ blocked: true }) }), 'blocked', 'no wallet: still says it takes no new stake');
        assert.equal(state({ account: acc(V(5)), facts: facts() }), 'none', 'the connected account is this validator');
        assert.equal(state({ account: acc(ME), facts: facts({ validates: true }) }), 'none', 'the connected account validates (V6)');
        assert.equal(state({ account: acc(ME), facts: facts({ validates: null }) }), 'none', 'unknown is treated as validating');
        assert.equal(state({ account: acc(ME), facts: null }), 'none', 'the facts could not be read');
        assert.equal(state({ account: acc(ME), facts: facts(), readOnly: true }), 'none', 'a read-only page');
    });
    test('what each state draws: words, icons, roles; no button for a blocked validator; nothing for none', () => {
        const html = (st) => { const w = new Window(); w.document.body.innerHTML = validatorAddHtml(st, { esc: escapeHtml, returnTo: '/validator/' + V(5) }); return w.document.body; };
        let b = html('no-wallet');
        let a = b.querySelector('.ui-action');
        assert.equal(txt(a), SC['NM-41']); assert.ok(a.querySelector('i.bx-plus-circle'));
        assert.equal(a.getAttribute('href'), '/wallet?returnTo=' + encodeURIComponent('/validator/' + V(5)));
        b = html('no-stake'); a = b.querySelector('button.ui-action'); assert.equal(txt(a), SC['NM-41']); assert.equal(a.getAttribute('data-validator-add'), 'stake');
        for (const st of ['add', 'full']) { b = html(st); a = b.querySelector('button.ui-action'); assert.equal(txt(a), SC['NM-40']); assert.ok(a.querySelector('i.bx-plus-circle')); }
        b = html('in-list');
        const chip = b.querySelector('.ui-chip.is-positive');
        assert.ok(chip && chip.querySelector('i.bx-check')); assert.equal(txt(chip), SC['NM-42']);
        assert.equal(txt(b.querySelector('[data-validator-add="edit"]')), SC['NM-01']);
        b = html('blocked');
        assert.equal(b.querySelectorAll('button, a').length, 0, 'no button');
        // CEO request 2026-11-28, block new nominations, spec section 4: neutral, never red; the nominator sentence NM-45 unchanged.
        const bl = b.querySelector('.ui-chip.is-neutral');
        assert.ok(bl && bl.querySelector('i.bx-block')); assert.equal(txt(bl), 'Not taking new nominators');
        assert.equal(bl.getAttribute('title'), 'This validator chose to stop taking new nominators. Its current nominators stay and keep earning.');
        assert.equal(b.querySelectorAll('.ui-chip.is-error').length, 0);
        assert.match(txt(b), new RegExp(SC['NM-45'].replace('.', '\\.')));
        assert.equal(html('none').innerHTML, '');
        assert.equal(b.querySelectorAll('.validate-primary').length, 0);
    });
    test('in your list on a stopped validator: the in-list chip and Edit, then the neutral chip and "Your nomination stays and keeps earning."', async () => {
        const w = new Window();
        w.document.body.innerHTML = validatorAddHtml('in-list', { esc: escapeHtml, returnTo: '/', blocked: true });
        const b = w.document.body;
        const order = Array.from(b.children).map(e => e.matches('[data-validator-add="edit"]') ? 'edit' : e.matches('.ui-chip.is-positive') ? 'in-list' : e.matches('.ui-chip.is-neutral') ? 'not-taking' : e.className);
        assert.deepEqual(order, ['in-list', 'edit', 'not-taking', 'ui-caption']);
        assert.ok(b.querySelector('.ui-chip.is-neutral i.bx-block'));
        assert.equal(txt(b.querySelector('.ui-caption')), 'Not taking new nominators. Your nomination stays and keeps earning.');
        w.document.body.innerHTML = validatorAddHtml('in-list', { esc: escapeHtml, returnTo: '/' });
        assert.equal(w.document.body.querySelectorAll('.ui-chip.is-neutral').length, 0, 'open: the in-list chip only');
        const w2 = new Window({ url: 'https://explorer.test/validator/' + V(5) });
        const el = w2.document.createElement('span'); w2.document.body.appendChild(el);
        await mountValidatorAdd(el, { validator: V(5), account: () => acc(ME), same: (x, y) => x === y, esc: escapeHtml, read: async () => facts({ blocked: true, nominating: [V(5)] }), go: () => {}, returnTo: '/' });
        assert.ok(el.querySelector('[data-validator-add="edit"]') && el.querySelector('.ui-chip.is-neutral'), 'the mount passes the flag');
    });
    test('pressing it never signs: it hands the intent over (add for a new one, none for one already in the list); no wallet goes to connect', async () => {
        const run = async (fx, account) => {
            const w = new Window({ url: 'https://explorer.test/validator/' + V(5) });
            const el = w.document.createElement('span'); w.document.body.appendChild(el);
            const went = [];
            await mountValidatorAdd(el, { validator: V(5), account: () => account, same: (x, y) => x === y, esc: escapeHtml, read: async () => fx, go: (i) => went.push(i), returnTo: '/validator/' + V(5) });
            return { el, went };
        };
        let r = await run(facts(), acc(ME));
        r.el.querySelector('[data-validator-add="add"]').click();
        assert.deepEqual(r.went, [{ kind: 'validators', add: V(5) }]);
        r = await run(facts({ nominating: [] }), acc(ME));
        r.el.querySelector('[data-validator-add="stake"]').click();
        assert.deepEqual(r.went, [{ kind: 'validators', add: V(5) }]);
        r = await run(facts({ nominating: [V(5)] }), acc(ME));
        r.el.querySelector('[data-validator-add="edit"]').click();
        assert.deepEqual(r.went, [{ kind: 'validators' }]);
        r = await run(facts({ blocked: true }), acc(ME));
        assert.equal(r.el.querySelectorAll('button').length, 0);
        r = await run(facts(), { status: 'none', address: '' });
        assert.ok(r.el.querySelector('a[href^="/wallet?returnTo="]'));
        assert.deepEqual(r.went, []);
    });
    test('readValidatorAddFacts reads the chain for the viewer and the validator (blocked, bonded, its list, whether it validates, the quota)', async () => {
        const opt = (v) => (v == null ? { isSome: false, isNone: true } : { isSome: true, isNone: false, unwrap: () => v });
        const validators = async (a) => ({ commission: 0, blocked: { isTrue: a === V(5) } });
        validators.size = async (a) => (a === V(9) ? 5 : 0);
        const api = { query: { staking: { validators, bonded: async (a) => opt(a === ME ? ME : null), nominators: async (a) => opt(a === ME ? { targets: [V(1), V(2)] } : null), minNominatorBond: async () => 0 } },
            call: { stakingApi: { nominationsQuota: async () => 16 } } };
        assert.deepEqual(await readValidatorAddFacts(api, ME, V(5)), { blocked: true, bonded: true, nominating: [V(1), V(2)], validates: false, quota: 16 });
        assert.deepEqual(await readValidatorAddFacts(api, V(9), V(6)), { blocked: false, bonded: false, nominating: [], validates: true, quota: 16 });
        assert.deepEqual(await readValidatorAddFacts(api, null, V(6)), { blocked: false, bonded: false, nominating: [], validates: null, quota: null }, 'no wallet: only the validator is read');
    });
});

describe('C: the stake card opened with add (staking)', () => {
    test('room left: the editor with the validator in Added, NM-43 as a status line, NM-11s, and the call keeps the list then adds it', async () => {
        const c = await card({ data: staker([1, 2]), open: ADD(5) });
        assert.ok(c.q('#stake-title').textContent.trim().startsWith('Your validators'), 'the editor');
        assert.deepEqual(c.group('kept'), [V(1), V(2)]);
        assert.deepEqual(c.group('added'), [V(5)]);
        assert.equal(c.q('#stake-editor-status').getAttribute('role'), 'status');
        assert.match(c.status(), /^Validator E was added to your list\. Review and sign to make it count\./);
        assert.ok(c.q('#stake-editor-status .ui-panel.is-info.is-line i.bx-info-circle'), 'NM-43 is an info line');
        assert.deepEqual(c.lines(), ['Add 1 validator. You keep all 2 you have.', 'This sends your full list of 3 validators in one transaction.']);
        await c.submit();
        assert.deepEqual(c.signed().map(name), ['staking.nominate']);
        assert.deepEqual(c.signed()[0].args[0].map(ss58), [V(1), V(2), V(5)]);
        c.close();
    });
    test('already one of them: NM-46, nothing added, nothing to sign', async () => {
        const c = await card({ data: staker([1, 5]), open: ADD(5) });
        assert.equal(c.status(), 'Validator E is already one of your validators.');
        assert.ok(c.q('#stake-editor-status .ui-panel.is-info.is-line i.bx-info-circle'), 'NM-46 is an info line');
        assert.deepEqual(c.selected(), [V(1), V(5)]);
        assert.equal(c.primary().disabled, true);
        assert.equal(c.reason(), SC['NM-14']);
        c.close();
    });
    test('the list is full: nothing added, nothing dropped to make room, NM-44 as an amber line', async () => {
        const c = await card({ data: staker([1, 2, 3]), snapshots: [await snapshotOf(fullList(), { quota: 3 })], open: ADD(5) });
        assert.equal(c.status(), 'Validator E is not added: your list is full. Remove one to add it.');
        const panel = c.q('#stake-editor-status .ui-panel');
        assert.ok(panel && panel.classList.contains('is-warn') && panel.classList.contains('is-line'), 'an amber line panel (below a limit)');
        assert.ok(panel.querySelector('i.bx-error'), 'with the warn icon, as the other warn lines');
        assert.equal(c.q('#stake-editor-status').getAttribute('role'), 'status');
        assert.equal(c.q('#stake-editor-status').tagName, 'DIV', 'a block that can hold the line panel, which is a paragraph');
        assert.equal(c.q('#stake-validator-search').value, V(5), 'FS5: the address is in the search field, so the list shows the validator first');
        assert.equal(c.qa('#stake-validator-list .stake-validator-item')[0].getAttribute('data-addr'), V(5));
        assert.deepEqual(c.selected(), [V(1), V(2), V(3)]);
        assert.equal(c.primary().disabled, true);
        c.close();
    });
    test('the list could not load: NM-48; Try again loads it and the validator is then added', async () => {
        const c = await card({ data: staker([1, 2]), snapshots: [new Error('down'), await snapshotOf(fullList())], open: ADD(5) });
        assert.match(c.status(), /^The validator list could not be loaded, so \S+ was not added\.$/);
        assert.ok(c.q('#stake-editor-status .ui-panel.is-warn.is-line i.bx-error'), 'NM-48 is an amber line');
        assert.deepEqual(c.selected(), [V(1), V(2)]);
        await c.click('[data-stake-action="retry"]');
        assert.deepEqual(c.group('added'), [V(5)]);
        assert.match(c.status(), /^Validator E was added to your list\./);
        c.close();
    });
});

describe('C: a validator to add that is not in the list says so (S12 review, NM-49)', () => {
    const NM49 = /^\S+ is not added: it is not in the list of validators you can choose from\.$/;
    test('staking: NM-49 as an amber line, nothing added, nothing to sign', async () => {
        const c = await card({ data: staker([1, 2]), open: { intent: 'validators', add: V(30) } });
        assert.match(c.status(), NM49);
        assert.equal(c.q('#stake-editor-status').getAttribute('data-sc'), 'NM-49');
        assert.ok(c.q('#stake-editor-status .ui-panel.is-warn.is-line i.bx-error'));
        assert.deepEqual(c.selected(), [V(1), V(2)]);
        assert.equal(c.primary().disabled, true);
        c.close();
    });
    test('no stake: NM-49 too, and the rule\'s picks are untouched', async () => {
        const c = await card({ data: firstTimer(), open: { intent: 'validators', add: V(30) } });
        assert.match(c.status(), NM49);
        assert.equal(c.selected().length, 8, 'the rule\'s eight and no more');
        assert.ok(!c.selected().includes(V(30)));
        c.close();
    });
});

describe('C: the stake card opened with add (no stake, decision Q2)', () => {
    test('the automatic picks plus this validator, in Advanced for this opening only, NM-47', async () => {
        const c = await card({ data: firstTimer(), snapshots: [await snapshotOf(withT())], open: ADD(20), view: 'simple' });
        assert.equal(c.shown(c.q('#stake-simple')), false, 'Advanced');
        assert.equal(c.profile.local.getItem('pdex_stake_view_v1'), 'simple', 'the remembered view is untouched');
        const sel = c.selected();
        assert.equal(sel.length, 9, 'the rule\'s eight and this one');
        assert.equal(sel[sel.length - 1], V(20));
        assert.equal(c.status(), 'Validator T was added to the validators chosen for you.');
        assert.ok(c.q('#stake-editor-status .ui-panel.is-info.is-line i.bx-info-circle'), 'NM-47 is an info line');
        c.close();
    });
    test('the rule already picked it: nothing added twice and no NM-47', async () => {
        const c = await card({ data: firstTimer(), open: ADD(1) });
        const sel = c.selected();
        assert.equal(sel.filter(a => a === V(1)).length, 1);
        assert.equal(sel.length, 8);
        assert.equal(c.status(), '');
        c.close();
    });
    test('the rule\'s picks fill the quota: the last of them (lowest past return) gives way, and NM-47b says which', async () => {
        const c = await card({ data: firstTimer(), snapshots: [await snapshotOf(fullList(), { quota: 8 })], open: ADD(12) });
        const sel = c.selected();
        assert.equal(sel.length, 8, 'never over the quota');
        assert.ok(sel.includes(V(12)));
        const m = /^Validator L was added in place of (Validator [A-K]), the last of the validators chosen for you\.$/.exec(c.status());
        assert.ok(m, c.status());
        const gone = V(m[1].charCodeAt(m[1].length - 1) - 64);
        assert.ok(!sel.includes(gone), 'the one named is the one that gave way');
        assert.equal(gone, V(8), 'the lowest past return of the eight');
        c.close();
    });
});

describe('C: the intent reaches the card once', () => {
    test('maybeRunWalletEntryIntent with { kind: validators, add } opens the editor with it added; a repaint does not open it again', async () => {
        const c = await card({ data: staker([1, 2]), open: null });
        c.doc.body.insertAdjacentHTML('beforeend', '<button id="wallet-act-stake">Stake</button>');
        c.tab.fn(`walletEntryIntent = { kind: 'validators', add: '${V(5)}' }`);
        c.tab.fn('maybeRunWalletEntryIntent')();
        await flush();
        assert.equal(c.doc.getElementById('stake-modal').style.display, 'flex');
        assert.deepEqual(c.group('added'), [V(5)]);
        assert.equal(c.tab.fn('walletEntryIntent'), null, 'consumed');
        c.doc.getElementById('stake-modal').style.display = 'none';
        c.tab.fn('maybeRunWalletEntryIntent')();
        await flush();
        assert.equal(c.doc.getElementById('stake-modal').style.display, 'none', 'not opened again');
        c.close();
    });
    test('script.js mounts the control in the validator header, after the watchlist star, and hands its intent to openWalletIntent', () => {
        const code = stripComments(SCRIPT);
        const body = bodyOf(code, 'fetchValidatorDetails');
        const star = body.indexOf("watchlistStarButton('validator'"), slot = body.indexOf('id="validator-add-slot"');
        assert.ok(star > 0 && slot > star, 'the slot follows the star');
        const heading = body.slice(body.indexOf('<h2', star - 400), body.indexOf('</h2>', star));
        assert.ok(!heading.includes('validator-add-slot'), 'the control is not inside the h2 (S12 review)');
        assert.ok(slot > body.indexOf('</h2>', star), 'the slot sits after the heading');
        assert.match(body, /mountValidatorAddControl\(data\);/);
        assert.match(bodyOf(code, 'mountValidatorAddControl'), /go: \(i\) => openWalletIntent\(i\)/);
    });
});
