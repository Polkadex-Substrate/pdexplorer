// Stake again with validators, in one transaction (issue 338): the dialog hands the amount to the Stake card, and the card
// signs utility.batchAll([staking.rebond(value), staking.nominate(targets)]).
//
// The page code is the real one: both dialogs' markup from index.html, openRestakeModal, openStakeModal, submitStakeTx and
// submitSignedTx lifted from script.js, the two views, and the call bytes of the mainnet 394 metadata. The chain's storage
// answers and the wallet are fakes. Addresses are filler bytes at prefix 88 and belong to no one.
import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { encodeAddress, decodeAddress } from '@polkadot/util-crypto';
import { ApiPromise } from '@polkadot/api';
import { makeProfile, openTab, fakeExtension, A as ME } from './helpers/wallet-world.js';
import { bodyOf, readRepo } from './helpers/source.js';
import { loadFixture } from './helpers/extrinsic-builders.js';
import { mockProvider } from './helpers/mock-provider.js';
import { fakeApi, chainOf, PDEX, defer, text } from './helpers/restake-world.js';
import { stakeCallsToday } from './helpers/stake-calls-today.js';
import * as stakePlan from '../lib/stake-plan.js';
import * as stakeCardView from '../lib/stake-card-view.js';
import * as restake from '../lib/restake.js';
import { createRestakeDialog } from '../lib/restake-view.js';
import { CHECK_LATE_TEXT, ACCOUNT_CHANGED_TEXT } from '../lib/sign-wait.js';
import { holdingDialog, switchDialog } from '../lib/close-control.js';
import { FEE_MARGIN } from '../lib/fee-preflight.js';
import { pdexToPlanck } from '../lib/wallet-safety.js';
import { createStakePicker, loadPickerData, maxNominationsFrom } from '../lib/stake-picker-view.js';
import { payeeOf } from '../lib/validator-manage.js';
import { HELP_TOPICS } from '../lib/help-topics.js';

const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const SCRIPT = read('script.js'), HTML = read('index.html');
const cut = (id) => { const at = HTML.indexOf(`<div id="${id}"`); return HTML.slice(at, HTML.indexOf('<!--', at)); };
const V = (n) => encodeAddress(new Uint8Array(32).fill(40 + n), 88);
const T = (id, p) => restake.restakeCopy(id, p);
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setTimeout(r, 1)); };
const LIFT = ['openStakeModal', 'loadStakeChoice', 'stakeCardView', 'submitStakeTx', 'fillStakeMax', 'submitSignedTx', 'showStakeError', 'clearStakeError',
    'stakeMaxNominations', 'renderStakeSelected', 'renderStakeValidatorList', 'stakePickerView', 'addStakeValidator', 'getStakeableBalance', 'batchTx',
    'formatDuration', 'restakeDialogView', 'openRestakeModal', 'submitRestakeTx'];
const lift = (name) => (SCRIPT.includes(`async function ${name}(`) ? 'async ' : '') + bodyOf(SCRIPT, name) + '\n';

let real;
before(async () => {
    const fx = loadFixture('metadata-mainnet-394.json');
    const mock = mockProvider({ metadataHex: fx.metadata, specVersion: fx.specVersion, specName: fx.specName, transactionVersion: fx.transactionVersion });
    real = await ApiPromise.create({ provider: mock.provider, noInitWarn: true });
});
after(async () => { await real?.disconnect(); });
const tabs = new Set();
afterEach(() => { for (const t of tabs) t.close(); tabs.clear(); });

const callsOf = (hex) => { const c = real.registry.createType('Call', hex), n = (x) => `${x.section}.${x.method}`;
    return n(c) === 'utility.batchAll' ? ['utility.batchAll', ...c.args[0].map(x => [n(x), JSON.parse(JSON.stringify(x.args.map(a => a.toHuman())))])] : [n(c)]; };
const APRS = [20, 19.5, 19, 18.5, 18, 17.5, 17, 16.5, 16, 15.5];
const listOf = (over = {}) => APRS.map((apr, i) => ({ address: V(i + 1), name: `Validator ${i + 1}`, active: true, commission: 5, blocked: false, selfStake: 1000, totalStake: 50000,
    exposurePages: 1, exposureNominators: 20, backers: 20, identity: { hasIdentity: false, verified: false, parent: null }, slashEras: [],
    commissionHistory: { raisedRecently: false, pendingRaise: false }, perf: { 28: { status: 'ok', apr, erasUsed: 28, electedEras: 28, missedEras: 0, reliability: 100 } }, ...(over[i + 1] || {}) }));
const snapshotOf = (list) => loadPickerData(async (url) => (url.endsWith('validator-choice') ? { validators: list, activeEra: 500, maxNominations: 16, exposurePageSize: 256 }
    : { validators: list.map(v => ({ address: v.address, name: v.name, commission: v.commission, totalStake: v.totalStake })), commissionHistoryEra: 500 }));
const NETWORK = { minStake: 100, eraDurationMs: 86_400_000, unbondingMs: 28 * 86_400_000 };

// Unstaked in full: 200 finished, 200 and 300 still unstaking, no validators.
async function page({ chain = {}, data = {}, staking = {}, view = 'simple', snapshot = null, multisig = false } = {}) {
    const profile = makeProfile({ extensions: [fakeExtension('polkadot-js', [{ address: ME, name: 'One' }])] });
    profile.local.setItem('pdex_wallet_address', ME); profile.local.setItem('pdex_wallet_source', 'polkadot-js');
    profile.local.setItem(stakePlan.STAKE_VIEW_KEY, view);
    const tab = openTab(profile, { path: '/wallet/' + ME }), doc = tab.root.ownerDocument;
    tabs.add(tab);
    doc.body.insertAdjacentHTML('beforeend', cut('stake-modal') + cut('restake-modal'));
    tab.ctx.window.localStorage = profile.local;
    const snap = snapshot || await snapshotOf(listOf());
    const w = { tab, doc, chain: chainOf({ account: ME, stash: ME, controller: ME, active: 0n, targets: null, ...chain }), sent: [], tracks: [], fees: [], calls: [], connected: ME, bump: false, tracked: null, session: undefined, reviews: [], now: Date.now() };
    w.unknown = restake.createUnknownResults?.({ now: () => w.now });
    const fake = fakeApi(w.chain, w.calls);
    w.api = { ...fake, tx: real.tx, registry: real.registry, consts: { ...fake.consts, staking: { ...real.consts.staking, ...fake.consts.staking } } };
    w.data = { address: ME, balance: { free: 51, transferable: 50 }, network: NETWORK, ...data,
        staking: { totalStaked: 700, activeStaked: 0, activeStakedPlanck: '0', nominating: [], ledgerRead: 'ok', controller: ME, ...staking } };
    Object.assign(tab.ctx, stakePlan, stakeCardView, restake, {
        FEE_MARGIN, pdexToPlanck, maxNominationsFrom, createStakePicker, payeeOf, Math, Number, parseFloat, BigInt, switchDialog,
        createStakeCard: (o) => stakeCardView.createStakeCard({ ...o, connected: () => w.connected, revision: () => (w.bump ? -1 : o.revision()), feeDelayMs: 0, estimate: async (node, x) => { w.fees.push(x.build(node).method.toHex()); return { status: 'ok', fee: 2_100_000_000n }; }, ...(w.checkMs ? { checkMs: w.checkMs } : {}) }),
        createRestakeDialog: (o) => createRestakeDialog({ ...o, connected: () => w.connected, feeDelayMs: 0, setTimer() {}, clearTimer() {}, estimate: async () => ({ status: 'ok', fee: 1n }) }),
        stakingFormatPDEX: String, stakingFormatNumber: String, showTxNotice() {}, currentWalletData: w.data, stakeSelected: new Map(), stakeValidators: [], stakePicker: null, stakeCard: null, restakeDialog: null,
        stakeRefresh: { tracked: () => w.tracked, opened() {} }, countdownTick: { touch() {} },
        validatorsCache: null, validatorsCacheAt: 0, VALIDATORS_CACHE_TTL: 60_000, stakeQuotaWarned: false,
        loadValidatorsForPicker: async () => w.nextSnap || snap, readStakePayee: async () => ({ kind: 'staked', account: '' }), refreshWalletDashboardFor() {},
        globalApi: w.api, liveRuntimeError: () => null, multisigStore: { find: (a) => (multisig && a === ME ? { address: ME, threshold: 2, signatories: [V(31), V(32)] } : null) }, multisigUI: { review: async (o) => { w.reviews.push(o); } },
        openNote() {}, openPress: async () => undefined, closeOpenQuestion() {}, openNotes: { settle: async () => '' }, restakeUnknown: w.unknown, showTxStatus: () => ({ stage: 'failed' }),
        postAction: { observe: () => ({ stage: (f) => f, show: (f) => f }) },
        trackSignedTx: (o) => { w.tracks.push(o); return { start() {}, buildFailed() {}, send: async (tx, who, signer, opts) => { o.beforeBroadcast = opts.beforeBroadcast; w.sent.push({ hex: tx.method.toHex(), who, action: o.action }); } }; }
    });
    vm.runInContext(LIFT.map(lift).join(''), tab.ctx);
    w.el = (id) => doc.getElementById(id);
    // As script.js wires the dialog's sign button.
    const hold = holdingDialog(w.el('restake-modal'), (e, h) => tab.fn('submitRestakeTx')(e, h), () => tab.fn('restakeDialogView')().settled());
    w.el('submit-restake-tx-btn').addEventListener('click', hold);
    w.card = w.el('stake-modal'); w.dialog = w.el('restake-modal');
    w.shown = (el) => { for (let e = el; e; e = e.parentElement) if (e.hidden || (e.style && e.style.display === 'none')) return false; return !!el; };
    w.primary = () => w.el('submit-stake-tx-btn');
    w.can = () => w.shown(w.primary()) && !w.primary().disabled;
    w.top = () => (w.shown(w.el('stake-again')) ? text(w.el('stake-again')) : '');
    w.reason = () => (w.shown(w.el('stake-primary-reason')) ? text(w.el('stake-primary-reason')) : '');
    w.click = async (x) => { const e = typeof x === 'string' ? w.el(x) : x; assert.ok(e, `no ${x}`); e.click(); await flush(); };
    w.back = () => w.click(w.card.querySelector('[data-stake-action="again-back"]'));
    w.press = async () => { await tab.fn('submitStakeTx')(); await flush(); };
    w.restake = async (o) => { tab.fn('openRestakeModal')(o); await flush(); };
    w.type = async (v) => { const i = w.el('restake-amount-input'); i.value = v; i.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true })); await flush(); };
    w.stake = async (o) => { await tab.fn('openStakeModal')(o); await flush(); };
    // Through the dialog, as a person gets there.
    w.over = async (amount = '350', o = undefined) => { await w.restake(o); await w.type(amount); await w.click('restake-continue-btn'); return w; };
    return w;
}
const signed = (w, value, targets) => {
    assert.equal(w.sent.length, 1);
    const want = real.tx.utility.batchAll([real.tx.staking.rebond(value), real.tx.staking.nominate(targets)]).method.toHex();
    assert.equal(w.sent[0].hex, want);
    assert.deepEqual(callsOf(want).map(c => (Array.isArray(c) ? c[0] : c)), ['utility.batchAll', 'staking.rebond', 'staking.nominate']);
};
const picks = [1, 2, 3, 4, 5, 6, 7, 8].map(V);

describe('the plan', () => {
    const plan = (o = {}) => stakePlan.planStakeCalls({ hasBond: true, rebondPlanck: 350n * PDEX, targets: [V(1), V(2)], validating: false, ...o });
    const refused = (o, problem) => { const p = plan(o); assert.deepEqual([p.calls, p.lines, p.primary], [[], [], null], JSON.stringify(o, (k, v) => String(v))); assert.ok(p.problems.includes(problem), `${problem} in ${p.problems}`); assert.ok(stakePlan.planProblemMessage(p, { maxTargets: 16 })); };
    test('without rebondPlanck every plan and every call is byte for byte as before', () => {
        assert.deepEqual(stakeCallsToday(real), JSON.parse(read('test/snapshots/stake-calls-today.json')));
    });
    test('rebond first, then nominate, in one batchAll, with its own review line and button', () => {
        const p = plan();
        assert.deepEqual(p.calls, [{ kind: 'rebond', args: { value: '350000000000000' } }, { kind: 'nominate', args: { targets: [V(1), V(2)] } }]);
        assert.deepEqual(p.lines.map(l => stakePlan.stakeCopy(l.id, l.params)), ['Stake again 350 PDEX', 'Choose 2 validators']);
        assert.equal(stakePlan.stakeCopy(p.primary), T('RS-50'));
        assert.equal(stakePlan.buildStakeTx(real, p).method.toHex(), real.tx.utility.batchAll([real.tx.staking.rebond(350n * PDEX), real.tx.staking.nominate([V(1), V(2)])]).method.toHex());
        assert.deepEqual(stakePlan.stakeResultParams(p, { eraText: '1 day' }), { amount: '350', n: 2, destination: null, first: false, eraText: '1 day' });
        assert.equal(plan({ rebondPlanck: 123456789012345678901n }).calls[0].args.value, '123456789012345678901', 'exact');
    });
    test('a missing or zero amount signs nothing, not even the nomination', () => { for (const v of [null, 0n, 0, '', -1n, 'x']) refused({ rebondPlanck: v }, 'rebond-amount'); });
    test('never with bond, bondExtra, setPayee, or over validators there are', () => {
        for (const o of [{ amountPlanck: 1n }, { hasBond: false }, { payee: 'stash', currentPayee: { kind: 'staked' } }, { currentTargets: [V(3)] }, { currentTargets: [V(1), V(2)] }]) refused(o, 'rebond-alone');
        refused({ hasBond: null }, 'bonded-unknown');
    });
    test('never for a validator, one that was not read, another signer, no validators or too many', () => {
        for (const [o, id] of [[{ validating: true }, 'validating'], [{ validating: null }, 'validating-unknown'], [{ validating: undefined }, 'validating-unknown'],
            [{ controllerDiffers: true }, 'not-controller'], [{ stashDiffers: true }, 'not-stash'], [{ targets: [] }, 'no-validators'], [{ maxTargets: 1 }, 'too-many']]) refused(o, id);
    });
});

describe('from the dialog to the card and back', () => {
    test('Continue to validators signs nothing and opens the card on the amount, with its own choice of validators', async () => {
        const w = await (await page()).over();
        assert.deepEqual([w.shown(w.dialog), w.shown(w.card), w.sent.length], [false, true, 0]);
        assert.match(w.top(), /350 PDEX will be staked again in the same transaction\./);
        assert.ok(w.top().includes('Back to the amount'));
        assert.equal(w.shown(w.el('stake-amount-input')), false, 'no second amount');
        assert.equal(w.shown(w.el('stake-tracked').querySelector('p')), false);
        assert.ok(!text(w.card.querySelector('#stake-simple')).includes('Your PDEX is staked but'), 'the dialog has said why');
        const lines = [...w.card.querySelectorAll('.stake-plan-lines li')].map(text);
        assert.deepEqual(lines, ['Stake again 350 PDEX', 'Choose 8 validators']);
        assert.deepEqual([text(w.primary()), w.can(), w.card.querySelectorAll('.validate-primary').length], ['Sign and stake again', true, 1]);
        assert.equal(w.doc.activeElement.id, 'stake-title');
    });
    test('the press signs batchAll([rebond, nominate]) once, and the fee was asked for that batch', async () => {
        const w = await (await page()).over();
        assert.match(text(w.el('stake-fee')), /0\.0021 PDEX/);
        await w.press();
        signed(w, 350n * PDEX, picks);
        assert.equal(w.fees.at(-1), w.sent[0].hex);
        assert.equal(w.sent[0].action.key, 'staking.bondNominate');
        const p = w.sent[0].action.params;
        assert.deepEqual([p.amount, p.n, p.first, p.eraText], ['350', 8, false, '24 hours']);
    });
    test('Advanced: no amount and no rewards choice; the validators chosen there are the ones signed', async () => {
        const w = await (await page({ view: 'advanced' })).over();
        assert.deepEqual([w.shown(w.el('stake-amount-input')), w.shown(w.el('stake-rewards')), w.shown(w.el('stake-validator-search'))], [false, false, true]);
        await w.click('stake-clear-btn');
        assert.equal(w.can(), false);
        w.tab.fn('addStakeValidator')(V(9)); await flush();
        assert.deepEqual([...w.el('stake-sign').querySelectorAll('li')].map(text).slice(0, 2), ['Stake again 350 PDEX', 'Choose 1 validators']);
        await w.press();
        signed(w, 350n * PDEX, [V(9)]);
    });
    test('Back to the amount keeps it, with the finished PDEX still asked for when it was', async () => {
        const w = await (await page()).over('350');
        await w.back();
        assert.deepEqual([w.shown(w.card), w.shown(w.dialog), w.el('restake-amount-input').value, w.el('restake-ready-input').checked, w.sent.length], [false, true, '350', false, 0]);
        assert.equal(w.el('restake-continue-btn').disabled, false);
        const x = await (await page()).over('650', { ready: true });
        await x.back();
        assert.deepEqual([x.el('restake-amount-input').value, x.el('restake-ready-input').checked], ['650', true]);
        await x.click('restake-continue-btn'); await x.press();
        signed(x, 650n * PDEX, picks);
    });
    test('the title says Stake again here, and Stake PDEX on a normal opening', async () => {
        const w = await (await page()).over();
        assert.equal(text(w.el('stake-title-text')), 'Stake again');
        w.card.style.display = 'none';
        await w.stake();
        assert.equal(text(w.el('stake-title-text')), 'Stake PDEX');
    });
    test('the card signs for the wallet and the session it was checked for', async () => {
        const w = await (await page()).over(), got = [];
        w.tab.ctx.submitSignedTx = async (o) => { got.push(o); };
        await w.press();
        const session = vm.runInContext('walletSession.revision()', w.tab.ctx);
        assert.ok(session != null);
        assert.deepEqual([got.length, got[0].expectedWallet, got[0].expectedRevision], [1, ME, session]);
        w.card.style.display = 'none';
        await w.stake(); await w.press();
        assert.deepEqual([got.length, got[1].expectedWallet, got[1].expectedRevision], [2, undefined, undefined], 'a normal Stake as before');
    });
    test('an account that only controls another stash is refused here too', async () => {
        const w = await page();
        const read = await restake.readRestake(w.api, ME);
        await w.stake({ again: { planck: 350n * PDEX, address: ME, read: { ...read, stash: V(30), controllerOnly: true } } });
        assert.deepEqual([w.can(), w.reason()], [false, stakePlan.planProblemMessage({ problems: ['not-controller'] })]);
        await w.press();
        assert.equal(w.sent.length, 0);
    });
    test('opened the normal way afterwards, nothing is carried over', async () => {
        const w = await (await page()).over();
        w.card.style.display = 'none';
        await w.stake();
        assert.equal(w.top(), '');
        assert.equal(w.shown(w.el('stake-amount-input')), true);
        assert.equal(text(w.primary()), 'Sign and update validators');
        await w.press();
        assert.deepEqual(callsOf(w.sent[0].hex), ['staking.nominate']);
        await w.restake();
        assert.equal(w.el('restake-amount-input').value, '');
    });
    test('the minimum is checked against what is staked after it, and again on the read at the press', async () => {
        const read = async (w) => restake.readRestake(w.api, ME);
        const w = await page();
        await w.stake({ again: { planck: 60n * PDEX, address: ME, read: await read(w) } });
        assert.deepEqual([w.can(), w.reason()], [false, T('RS-35', { after: 60, min: 100 })]);
        await w.press();
        const x = await page({ chain: { active: 40n * PDEX }, staking: { activeStaked: 40 } });
        await x.stake({ again: { planck: 60n * PDEX, address: ME, read: await read(x) } });
        assert.equal(x.can(), true, '40 staked and 60 back is the minimum');
        x.chain.minNominatorBond = 101n * PDEX;
        await x.press();
        assert.deepEqual([w.sent.length, x.sent.length, x.can(), x.reason()], [0, 0, false, T('RS-35', { after: 100, min: 101 })]);
        const y = await page();
        await y.stake({ again: { planck: 350n * PDEX, address: ME, read: { ...(await read(y)), minNominatorBond: null } } });
        assert.deepEqual([y.can(), y.reason()], [false, stakePlan.STAKE_NOT_LOADED]);
    });
    test('an amount that is missing, or of another account, signs nothing and never becomes a plain nomination', async () => {
        for (const bad of [{ planck: 0n }, { planck: null }, { address: V(30) }, { read: null }]) {
            const w = await page();
            await w.stake({ again: { planck: 350n * PDEX, address: ME, read: await restake.readRestake(w.api, ME), ...bad } });
            assert.equal(w.can(), false);
            assert.ok(w.reason());
            await w.press();
            assert.equal(w.sent.length, 0);
        }
    });
});

describe('what changed between opening and signing', () => {
    const FIGURES = 'Your staking figures changed since this opened. Go back to the amount and check it. Nothing was sent.';
    const VALIDATORS = 'Your validators changed since this opened. Go back to the amount and check it. Nothing was sent.';
    const cases = {
        'the stake changed': [(w) => { w.chain.active = 1n * PDEX; }, () => FIGURES],
        'one amount is gone': [(w) => { w.chain.chunks.pop(); }, () => FIGURES],
        'part of it finished': [(w) => { w.chain.era = 512; }, () => 'Part of this PDEX finished unstaking since this opened. Go back to the amount and check it. Nothing was sent.'],
        'validators appeared': [(w) => { w.chain.targets = [V(9)]; }, () => VALIDATORS],
        'it started validating': [(w) => { w.chain.validating = 40; }, () => 'This account started validating since this opened. Nothing was sent.']
    };
    for (const [name, [change, says]] of Object.entries(cases)) test(`${name}: nothing is signed, it says so, and the way on is back to the amount`, async () => {
        const w = await (await page()).over();
        change(w);
        await w.press();
        assert.deepEqual([w.sent.length, w.can(), w.reason()], [0, false, says()]);
        await w.press();
        assert.equal(w.sent.length, 0, 'a second press neither');
        await w.back();
        assert.equal(w.shown(w.dialog), true);
        assert.equal(w.el('restake-amount-input').value, '350');
        assert.equal(w.el('restake-ready-input').checked, false, 'finished PDEX is never taken without being asked for');
    });
    test('the wallet, its session or the node changes while the chain is read, or the card is closed: nothing is signed', async () => {
        const cases = [[(w) => { w.connected = V(30); }, null], [(w) => { w.bump = true; }, ACCOUNT_CHANGED_TEXT], [(w) => { w.tab.ctx.globalApi = { ...w.api }; }, CHECK_LATE_TEXT],
            [(w) => { w.card.style.display = 'none'; }, null], [(w) => w.stake(), null]];
        for (const [change, says] of cases) {
            const w = await (await page()).over();
            w.chain.wait = defer();
            const p = w.press();
            await flush();
            assert.equal(w.can(), false, 'held while it reads');
            const more = change(w), wait = w.chain.wait;
            w.chain.wait = null; wait.resolve();
            await more; await p; await flush();
            assert.equal(w.sent.length, 0, String(change));
            if (says) { assert.equal(w.reason(), says); assert.equal(w.top().includes('350'), true); }
        }
    });
    test('a read that fails, or is older than the account\'s own last action, signs nothing and can be tried again', async () => {
        const w = await (await page()).over();
        w.chain.fail = 'ledger';
        await w.press();
        assert.deepEqual([w.sent.length, w.reason(), w.can()], [0, CHECK_LATE_TEXT, true]);
        w.chain.fail = null;
        await w.press();
        signed(w, 350n * PDEX, picks);
        const x = await page();
        await x.restake(); await x.type('350'); x.tracked = { block: 901 };
        await x.stake({ again: { planck: 350n * PDEX, address: ME, read: await restake.readRestake(x.api, ME) } });
        await x.press();
        assert.deepEqual([x.sent.length, x.reason()], [0, CHECK_LATE_TEXT]);
    });
    test('new page data with validators in it: the card never replaces them', async () => {
        const w = await (await page()).over();
        w.tab.ctx.currentWalletData = { ...w.data, staking: { ...w.data.staking, nominating: [{ address: V(9), name: 'Validator 9' }] } };
        await w.press();
        assert.deepEqual([w.sent.length, w.can(), w.reason()], [0, false, VALIDATORS]);
    });
    test('a pick of the rule that closed to new stake is replaced on screen first, as in the card today', async () => {
        const w = await (await page()).over();
        w.nextSnap = await snapshotOf(listOf({ 1: { blocked: true } }));
        await w.press();
        assert.equal(w.sent.length, 0);
        assert.equal(w.can(), true);
        await w.press();
        signed(w, 350n * PDEX, [2, 3, 4, 5, 6, 7, 8, 9].map(V));
    });
});

describe('results', () => {
    const sentOnce = async () => { const w = await (await page()).over(); await w.press(); assert.equal(w.sent.length, 1); return { w, o: w.tracks[0] }; };
    test('declined is neutral and keeps everything', async () => {
        const { w, o } = await sentOnce();
        o.onStage('cancelled', {}); o.onError('Cancelled. Nothing was sent.', { stage: 'cancelled' }); await flush();
        assert.equal(w.el('stake-modal-error').getAttribute('role'), 'status');
        assert.deepEqual([w.shown(w.card), w.can(), w.top().includes('350')], [true, true, true]);
    });
    test('refused by the chain after it was sent: the plain words, in the card', async () => {
        const { w, o } = await sentOnce();
        o.onStage('broadcast', {}); o.onStage('failed', {}); o.onError('raw', { stage: 'failed', key: 'staking.NoUnlockChunk' }); await flush();
        assert.equal(text(w.el('stake-modal-error')), T('RS-80'));
        assert.equal(w.shown(w.card), true);
    });
    test('an unknown result closes the card and cannot be sent again from it', async () => {
        for (const end of [(o) => o.onStage('unverified', {}), (o) => o.onError('No connection.', { stage: 'failed', key: 'net.lost' })]) {
            const { w, o } = await sentOnce();
            o.onStage('broadcast', {}); end(o); await flush();
            assert.equal(w.shown(w.card), false);
            await w.press();
            assert.equal(w.sent.length, 1);
        }
    });
    test('and not from a new hand over either, until the result is known', async () => {
        const WAIT = /^An earlier Stake again has no known result yet\. If it went through, the Unstaking amount on My Account has gone down\. You can send another one after \d\d:\d\d, or as soon as the result is known\.$/;
        const { w, o } = await sentOnce();
        const read = await restake.readRestake(w.api, ME), hand = async () => { await w.stake({ again: { planck: 350n * PDEX, address: ME, read } }); };
        o.onStage('broadcast', {}); o.onStage('stalled', {}); await flush();
        await hand();
        assert.equal(w.can(), false); assert.match(w.reason(), WAIT);
        assert.equal(text(w.el('stake-again').querySelector('[data-stake-action="again-look"]')), 'Show my account\'s events');
        await w.press();
        assert.equal(w.sent.length, 1);
        await w.restake();
        assert.match(text(w.el('restake-status')).replace(/ ?Show my account's events$/, ''), WAIT, 'one memory for both dialogs');
        o.onStage('failed', { key: 'staking.NoUnlockChunk' });
        await hand();
        assert.equal(w.can(), true);
    });
    test('its own one, just sent, is not an earlier one; once its result is lost it is', async () => {
        const { w, o } = await sentOnce();
        o.beforeBroadcast({}); o.onStage('broadcast', {}); await flush();
        const again = () => w.tab.fn('stakeCardView')().refreshed(w.data);
        again(); await flush();
        assert.doesNotMatch(w.reason(), /no known result/);
        assert.equal(w.el('stake-again').querySelector('[data-stake-action="again-look"]'), null);
        o.onStage('stalled', {}); await flush();
        w.card.style.display = 'flex'; again(); await flush();
        assert.match(w.reason(), /no known result/);
    });
    test('from the hand over on the dialog cannot send either', async () => {
        const { w, o } = await sentOnce();
        assert.equal(typeof o.beforeBroadcast, 'function', 'nothing marks the hand over');
        o.beforeBroadcast({});
        await w.restake();
        assert.equal(w.shown(w.el('restake-form')), false);
    });
    test('a card that was already open when the result was lost signs nothing', async () => {
        const w = await (await page()).over();
        w.unknown.mark(ME, await restake.readRestake(w.api, ME));
        await w.press();
        assert.deepEqual([w.sent.length, w.can()], [0, false]);
    });
    test('success closes the card', async () => {
        const { w, o } = await sentOnce();
        o.onStage('inBlock', {}); o.onSuccess(); await flush();
        assert.equal(w.shown(w.card), false);
    });
    test('the help article says the validators can be chosen in the same flow', () => {
        assert.match(JSON.stringify(HELP_TOPICS), /choose them in the same flow/);
    });
});

// The real multisig branch of submitSignedTx: the review is where the transaction is signed, so what it gets is what counts.
describe('a multisig account', () => {
    const proposed = async (o = {}) => {
        const w = await page({ multisig: true, ...o });
        await w.restake(); await w.type('350');
        if (w.shown(w.el('restake-bare-btn'))) await w.click('restake-bare-btn');
        await w.click('submit-restake-tx-btn');
        assert.deepEqual([w.reviews.length, w.sent.length, w.tracks.length], [1, 0, 0]);
        return { w, review: w.reviews[0] };
    };
    const nominating = { chain: { targets: [V(1)], active: 100n * PDEX } };
    test('the review gets the exact bytes of the bare rebond, with and without validators', async () => {
        for (const o of [{}, nominating]) {
            const { review } = await proposed(o);
            assert.equal(review.callHex, restake.buildRestakeTx(real, restake.restakePlan(350n * PDEX)).method.toHex());
            assert.equal(review.callHex, real.tx.staking.rebond('350000000000000').method.toHex());
            assert.deepEqual([review.multisig.address, review.inner.key, review.inner.label], [ME, 'staking.bondNominate', 'Stake again']);
        }
    });
    test('the card says what a multisig does instead, without a proposal that is not in sight', async () => {
        const w = await page({ multisig: true });
        await w.stake({ again: { planck: 350n * PDEX, address: ME, read: await restake.readRestake(w.api, ME) } });
        assert.equal(w.can(), false);
        assert.equal(w.reason(), 'A multisig cannot do both in one proposal. Stake again without validators first, then choose validators in a second proposal after the first has run.');
    });
    test('a hand over is refused for a multisig at the press too', () => {
        assert.match(readRepo('lib/restake-view.js', import.meta.url), /restake-continue-btn' && onContinue && !multisig\(\) && c\.ok/);
    });
    test('approved: the dialog is gone, and a second proposal is held back', async () => {
        const { w, review } = await proposed();
        review.onEnd('approved', { text: 'Approval submitted; waiting for the other signers.' }); await flush();
        assert.equal(w.shown(w.dialog), false);
        await w.restake();
        assert.equal(w.shown(w.el('restake-form')), false);
        assert.match(text(w.el('restake-status')), /^A Stake again proposal of this multisig is recorded and can still run\./);
    });
    test('closed with nothing sent, or run and failed as a whole: the dialog and its amount stay, and it can be proposed again', async () => {
        for (const ranFailed of [false, true]) {
            const { w, review } = await proposed();
            review.onEnd('closed', { text: '', ranFailed }); await flush();
            assert.deepEqual([w.shown(w.dialog), w.el('restake-amount-input').value, w.shown(w.el('submit-restake-tx-btn')), w.el('submit-restake-tx-btn').disabled], [true, '350', true, false]);
            await w.click('submit-restake-tx-btn');
            assert.equal(w.reviews.length, 2);
        }
    });
    test('closed with a text: nobody knows, so it is gone and a new one waits', async () => {
        const { w, review } = await proposed();
        review.onEnd('closed', { text: 'Not confirmed.' }); await flush();
        assert.equal(w.shown(w.dialog), false);
        await w.restake();
        assert.equal(w.shown(w.el('restake-form')), false);
        assert.ok(text(w.el('restake-status')).startsWith(T('RS-95c')));
    });
    test('executed: without validators it says that nothing is earned yet, with validators it closes', async () => {
        for (const [o, open] of [[{}, true], [nominating, false]]) {
            const { w, review } = await proposed(o);
            review.onEnd('executed', { text: '' }); review.onSuccess(); await flush();
            assert.equal(w.shown(w.dialog), open);
            if (open) assert.ok(text(w.dialog).includes(T('RS-73', { amount: 350 })));
        }
    });
    test('the Stake card refuses the hand over: nothing can be signed or proposed', async () => {
        const w = await page({ multisig: true });
        await w.stake({ again: { planck: 350n * PDEX, address: ME, read: await restake.readRestake(w.api, ME) } });
        assert.deepEqual([w.can(), w.reason()], [false, T('RS-56c')]);
        await w.press();
        assert.deepEqual([w.reviews.length, w.sent.length], [0, 0]);
    });
});
