// S12 package D (design cto-team/plans/2026-11-27-nominate-more-and-my-stashes.md, sections 4.3 to 4.7, 5 and 7): the stash
// model behind the read-only "My stashes" page. lib/stashes.js is pure: classification, the eleven ordered warnings with
// one fixing action each, the facts of a row, who may act (active account, another account, proxy, controller,
// multisig), the row menu, filters and counts, and the request plan of one page load (finding O1).
//
// Every account is 32 bytes of one repeated value at prefix 88 and belongs to no one. The validator status model is the
// REAL one (lib/validator-status.js), so no health is derived a second time.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { encodeAddress } from '@polkadot/util-crypto';
import { validatorStatusModel } from '../lib/validator-status.js';
import {
    STASH_COPY, stashCopy, stashKind, parseShow, filterStashes, stashCounts, bondShortfall, stashWarnings, stashRowModel,
    canActNow, rewardsFrom, rowRole, statusRequestPlan, loadBudget, SHOW_KEYS
} from '../lib/stashes.js';

const addr = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
const S1 = addr(71), S2 = addr(72), S3 = addr(73), CTRL = addr(74), PXY = addr(75);
const PDEX = 10n ** 12n;
const isSame = (a, b) => a === b;
const NO_DASH = /[\u2013\u2014]/;

const snap = (over = {}) => ({
    address: S1, bonded: true, controller: S1, ledger: { total: String(500n * PDEX), active: String(500n * PDEX) },
    intent: true, prefs: { commission: 50_000_000, blocked: false },
    nextKeys: { im_online: '0x33' }, queuedKeys: { im_online: '0x33' }, inQueued: true, inSession: true,
    activeImOnlineKey: '0x33', disabled: false, imOnline: true, heartbeat: true, blocks: 2,
    activeEra: 500, currentEra: 500, sessionIndex: 3000, sessionProgress: 0.62, epochDuration: 1200, blockTimeMs: 12000, sessionsPerEra: 6, eraStartSession: 2998,
    exposure: { total: String(90_000n * PDEX), own: String(500n * PDEX), nominatorCount: 300, pageCount: 2 }, nextExposure: null,
    points: { points: 1200, rank: 10, of: 200 }, lastEra: { points: 7000, reward: String(37n * PDEX) },
    lastSlashEra: null, incidents: [], identity: { name: 'Alpha', judgements: [] }, proxies: [], bondingDuration: 28, ...over
});
const params = { minValidatorBond: String(100n * PDEX), minCommission: 30_000_000, maxValidatorsCount: 250, lowestElectedTotal: null, medianCommission: 100_000_000 };
const statusOf = (over = {}) => validatorStatusModel(snap(over), params);

const LIMITS = { minValidatorBond: String(100n * PDEX), minCommission: 0, historyDepth: 84, currentEra: 500, eraSeconds: 86_400, maxNominations: 16 };
const ctx = (over = {}) => ({ active: S1, isSame, limits: { ...LIMITS }, ...over });
const chain = (over = {}) => ({ bonded: String(500n * PDEX), unlocking: '0', validatorEntry: true, commission: 50_000_000, blocked: false, nominatorEntry: false,
    targets: [], payee: { kind: 'staked', account: '' }, payeeRead: true, nextKeys: '0x1111111111111111', inSession: true, ...over });
const validator = (over = {}) => ({ stash: S1, account: S1, name: 'Alpha', source: 'talisman', via: 'own', multisig: false, failed: false, controller: S1, kind: 'validator',
    chain: chain(), status: statusOf(), statusFailed: false, nominator: null, rewards: { state: 'ok', total: '0', count: 0, oldestEra: null }, ...over });
const tgt = (n, state = 'active', flags = []) => ({ address: addr(n), state, flags, label: state, notes: [] });
const nominator = (targets, over = {}) => ({ stash: S2, account: S2, name: 'Beta', source: 'talisman', via: 'own', multisig: false, failed: false, controller: S2, kind: 'nominator',
    chain: chain({ validatorEntry: false, nominatorEntry: true, commission: 0, nextKeys: null, inSession: false, targets: targets.map(t => t.address) }),
    status: null, statusFailed: false, nominator: { nominating: true, targets, banners: [], earning: true }, rewards: { state: 'ok', total: '0', count: 0, oldestEra: null }, ...over });
const inactive = (over = {}) => ({ stash: S3, account: S3, name: 'Gamma', source: 'talisman', via: 'own', multisig: false, failed: false, controller: S3, kind: 'inactive',
    chain: chain({ validatorEntry: false, nominatorEntry: false, nextKeys: null, inSession: false }), status: null, statusFailed: false,
    nominator: { nominating: false, targets: [], banners: [], earning: null }, rewards: { state: 'ok', total: '0', count: 0, oldestEra: null }, ...over });
const ids = (row, c = ctx()) => stashWarnings(row, c).map(w => w.id);

describe('S12 D strings (MS), verbatim', () => {
    const MS = {
        'MS-01': 'My stashes', 'MS-01p': 'Every account in your connected wallet that has bonded PDEX, as a nominator or as a validator.',
        'MS-02a': 'All stashes', 'MS-02b': 'Nominators', 'MS-02c': 'Validators', 'MS-02d': 'Inactive',
        'MS-05': '{a} of {n} active this era', 'MS-05n': 'None chosen',
        'MS-06a': 'Active account', 'MS-06b': 'Multisig', 'MS-06c': 'You are a proxy', 'MS-06d': 'Controller in this wallet',
        'MS-07a': 'Bonded', 'MS-07b': 'Unlocking', 'MS-07c': 'Session keys', 'MS-07d': 'Commission', 'MS-07e': 'Nominators', 'MS-07f': 'Validators', 'MS-07g': 'Rewards go to', 'MS-07h': 'Unclaimed rewards',
        'MS-08a': 'Minimum to validate {min} PDEX', 'MS-08b': '{x} PDEX unlocking', 'MS-08c': 'Not counted: not elected this era', 'MS-08d': '{n} of {max} chosen, {a} active this era',
        'MS-08e': '{x} PDEX over {e} eras', 'MS-08es': '{x} PDEX over 1 era', 'MS-08f': 'None', 'MS-08g': 'Checking', 'MS-08h': 'Could not be read',
        'MS-10': 'Stake PDEX', 'MS-11': 'Set up a validator', 'MS-12': 'New stash',
        'MS-20a': 'This validator is disabled for the rest of this era after an offence.', 'MS-20b': 'This validator was slashed in era {n}.',
        'MS-21': 'No heartbeat and no block from this validator this session.',
        'MS-22': 'Bonded {bonded} PDEX is below the minimum to validate, {min} PDEX. The network can stop this stash validating. Bond {short} PDEX more.',
        'MS-23': 'Setup is not finished: {missing}. This stash cannot be elected yet.', 'MS-23a': 'no session keys are registered', 'MS-23b': 'it is not asking to validate',
        'MS-24': 'Commission {c} is below the network minimum of {min}.', 'MS-25': 'Rewards are not being paid to any account.',
        'MS-26': 'Rewards from era {n} can no longer be claimed after about {t}.',
        'MS-27': 'This PDEX is bonded but earns nothing: no validators are chosen and it is not validating.', 'MS-28': 'Also: {text}',
        'MS-50': 'Switch to this account', 'MS-51': 'Changes are signed by the active account. Switch to {name} to change this stash.',
        'MS-60': 'Choose the account to stake from', 'MS-61': 'Choose the account to set up as a validator',
        'MS-62': 'Every account in this wallet already has bonded PDEX. Add a new account first.',
        'MS-70': 'Connect a wallet to see its stashes.', 'MS-71': 'This account could not be read.', 'MS-72': 'No {kind} among your stashes.',
        'MS-73': '{n} more accounts in this wallet have no bonded PDEX.', 'MS-73s': '1 more account in this wallet has no bonded PDEX.',
        'MS-74': 'None of the {n} accounts in this wallet has bonded PDEX. Stake to earn rewards, or set up a validator.',
        'MS-80': 'Create a new account in your wallet app. The explorer never creates accounts and never sees a seed.',
        'MS-81': 'Send it PDEX. The smallest stake is {minStake} PDEX; to validate it needs {minValidatorBond} PDEX. Add 1 PDEX that must stay in the account and a little for fees.',
        'MS-82': 'Come back here and refresh. The account is then offered under Stake PDEX and Set up a validator.',
        'MS-83a': 'Send PDEX', 'MS-83b': 'Refresh accounts', 'MS-83c': 'Close', 'MS-90': 'My stashes', 'MS-90s': 'Every staking account in your wallet'
    };
    test('every string is exactly the spec text, no more and no fewer', () => {
        assert.deepEqual({ ...STASH_COPY }, MS);
        assert.ok(Object.isFrozen(STASH_COPY));
    });
    test('no em or en dash, no exclamation mark, and stashCopy fills placeholders and refuses an unknown id', () => {
        for (const [id, t] of Object.entries(STASH_COPY)) { assert.ok(!NO_DASH.test(t), id); assert.ok(!t.includes('!'), id); }
        assert.equal(stashCopy('MS-24', { c: '0%', min: '3%' }), 'Commission 0% is below the network minimum of 3%.');
        assert.throws(() => stashCopy('MS-99'));
    });
});

describe('S12 D classification and filters (4.3)', () => {
    test('stashKind: a Validators entry or the session set is a validator, a Nominators entry a nominator, bonded with neither inactive, unbonded no stash', () => {
        assert.equal(stashKind({ bonded: true, validatorEntry: true, inSession: false, nominatorEntry: false }), 'validator');
        assert.equal(stashKind({ bonded: true, validatorEntry: false, inSession: true, nominatorEntry: false }), 'validator');
        assert.equal(stashKind({ bonded: true, validatorEntry: false, inSession: false, nominatorEntry: true }), 'nominator');
        assert.equal(stashKind({ bonded: true, validatorEntry: false, inSession: false, nominatorEntry: false }), 'inactive');
        assert.equal(stashKind({ bonded: false, validatorEntry: true, inSession: true, nominatorEntry: true }), null);
        assert.equal(stashKind({ bonded: true, validatorEntry: null, inSession: false, nominatorEntry: false }), 'inactive');
    });
    test('parseShow reads ?show= and falls back to all for anything else; the keys are the four chips', () => {
        assert.deepEqual(SHOW_KEYS, ['all', 'nominators', 'validators', 'inactive']);
        assert.equal(parseShow('?show=validators'), 'validators');
        assert.equal(parseShow('?x=1&show=inactive'), 'inactive');
        assert.equal(parseShow('?show=<img>'), 'all');
        assert.equal(parseShow(''), 'all');
    });
    test('filters and counts: a failed row counts under All stashes only', () => {
        const rows = [validator(), validator({ stash: addr(80) }), nominator([tgt(1)]), inactive(), { stash: addr(81), account: addr(81), failed: true, kind: null }];
        assert.deepEqual(stashCounts(rows), { all: 5, nominators: 1, validators: 2, inactive: 1 });
        assert.equal(filterStashes(rows, 'validators').length, 2);
        assert.equal(filterStashes(rows, 'nominators').length, 1);
        assert.equal(filterStashes(rows, 'inactive').length, 1);
        assert.equal(filterStashes(rows, 'all').length, 5);
        assert.equal(filterStashes(rows, 'bogus').length, 5);
    });
});

describe('S12 D warnings W1 to W11 (4.5), one row each', () => {
    test('W1 red: disabled this era, then slashed (MS-20a, MS-20b with the era), action See status to the hub', () => {
        const w = stashWarnings(validator({ status: statusOf({ disabled: true }) }), ctx())[0];
        assert.equal(w.id, 'W1'); assert.equal(w.tone, 'error'); assert.equal(w.text, STASH_COPY['MS-20a']);
        assert.deepEqual([w.action.id, w.action.label, w.action.route], ['see-status', 'See status', `/validate/${S1}`]);
        const s = stashWarnings(validator({ status: statusOf({ lastSlashEra: 495 }) }), ctx())[0];
        assert.equal(s.id, 'W1'); assert.equal(s.text, 'This validator was slashed in era 495.');
    });
    test('W2 red: active and offline at the alert point, action Check my node', () => {
        const w = stashWarnings(validator({ status: statusOf({ heartbeat: false, blocks: 0, sessionProgress: 0.9 }) }), ctx())[0];
        assert.equal(w.id, 'W2'); assert.equal(w.tone, 'error'); assert.equal(w.text, STASH_COPY['MS-21']);
        assert.deepEqual([w.action.label, w.action.route], ['Check my node', '/validate/node#node-step-check']);
        assert.deepEqual(ids(validator({ status: statusOf({ heartbeat: false, blocks: 0, sessionProgress: 0.3 }) })), [], 'not seen yet is not offline');
    });
    test('W3 amber: bonded below the live MinValidatorBond, shortfall in planck as a string, action Bond more with the shortfall prefilled', () => {
        const row = validator({ chain: chain({ bonded: String(90n * PDEX) }) });
        const w = stashWarnings(row, ctx())[0];
        assert.equal(w.id, 'W3'); assert.equal(w.tone, 'wait');
        assert.equal(w.text, 'Bonded 90 PDEX is below the minimum to validate, 100 PDEX. The network can stop this stash validating. Bond 10 PDEX more.');
        assert.deepEqual([w.action.label, w.action.form, w.action.prefill], ['Bond more', 'bondExtra', String(10n * PDEX)]);
        assert.equal(w.action.route, `/validate/${S1}#validate-manage-title`);
        assert.deepEqual(ids(validator({ chain: chain({ bonded: String(100n * PDEX) }) })), [], 'at the minimum is fine');
    });
    test('bondShortfall is BigInt arithmetic: exact beyond 2^53, null when not short or either side unknown, no parseFloat', () => {
        assert.equal(bondShortfall('123456789012345678901', '123456789012345678999'), 98n);
        assert.equal(bondShortfall('5', '5'), null);
        assert.equal(bondShortfall('6', '5'), null);
        assert.equal(bondShortfall(null, '5'), null);
        assert.equal(bondShortfall('5', null), null);
        const w = stashWarnings(validator({ chain: chain({ bonded: '123456789012345678901' }) }), ctx({ limits: { ...LIMITS, minValidatorBond: '123456789012345678999' } }))[0];
        assert.equal(w.action.prefill, '98');
    });
    test('W4 amber: no session keys, or keys and not asking to validate; MS-23 names what is missing; action Continue setup', () => {
        const noKeys = statusOf({ nextKeys: null, queuedKeys: null, inQueued: false, inSession: false, exposure: null });
        const a = stashWarnings(validator({ status: noKeys }), ctx())[0];
        assert.equal(a.id, 'W4'); assert.equal(a.text, 'Setup is not finished: no session keys are registered. This stash cannot be elected yet.');
        assert.deepEqual([a.action.label, a.action.route], ['Continue setup', '/validate/setup']);
        const noAsk = statusOf({ intent: false, prefs: null, inQueued: false, inSession: false, exposure: null });
        const b = stashWarnings(validator({ status: noAsk }), ctx())[0];
        assert.equal(b.id, 'W4'); assert.equal(b.text, 'Setup is not finished: it is not asking to validate. This stash cannot be elected yet.');
    });
    test('W5 amber: commission below the live MinCommission, action Set commission opens the commission form', () => {
        const row = validator({ chain: chain({ commission: 0 }) });
        const w = stashWarnings(row, ctx({ limits: { ...LIMITS, minCommission: 30_000_000 } }))[0];
        assert.equal(w.id, 'W5'); assert.equal(w.text, 'Commission 0% is below the network minimum of 3%.');
        assert.deepEqual([w.action.label, w.action.form], ['Set commission', 'commission']);
    });
    test('W6 amber: rewards paid to no account; a validator changes it in the manage form, a nominator in the stake card', () => {
        const none = { kind: 'none', account: '' };
        const v = stashWarnings(validator({ chain: chain({ payee: none }) }), ctx())[0];
        assert.equal(v.id, 'W6'); assert.equal(v.text, STASH_COPY['MS-25']);
        assert.deepEqual([v.action.label, v.action.form], ['Change where rewards go', 'payee']);
        const n = stashWarnings(nominator([tgt(1)], { chain: chain({ validatorEntry: false, nominatorEntry: true, payee: none, targets: [addr(1)] }) }), ctx({ active: S2 }))[0];
        assert.equal(n.id, 'W6'); assert.equal(n.action.route, '/stake'); assert.equal(n.action.intent, 'rewards');
    });
    test('W7 amber: a nominator with no validators chosen, SC-140 text, action Choose validators opens the stake card', () => {
        const w = stashWarnings(nominator([], { nominator: { nominating: true, targets: [], banners: [], earning: false } }), ctx({ active: S2 }))[0];
        assert.equal(w.id, 'W7'); assert.equal(w.tone, 'wait');
        assert.equal(w.text, 'Your PDEX is staked but earns nothing yet. No validators are chosen for this account.');
        assert.deepEqual([w.action.label, w.action.route, w.action.intent], ['Choose validators', '/stake', 'validators']);
    });
    test('W8 amber: some validators not earning, SC-160 and SC-160s, action NM-01 opens the editor', () => {
        const two = nominator([tgt(1), tgt(2, 'waiting'), tgt(3, 'active', ['offline'])]);
        const w = stashWarnings(two, ctx({ active: S2 }))[0];
        assert.equal(w.id, 'W8'); assert.equal(w.text, '2 of your 3 validators are not earning for you.');
        assert.deepEqual([w.action.label, w.action.route, w.action.intent], ['Add or change validators', '/stake', 'validators']);
        const one = stashWarnings(nominator([tgt(1), tgt(2, 'active', ['commission100'])]), ctx({ active: S2 }))[0];
        assert.equal(one.text, '1 of your 2 validators is not earning for you.');
        assert.deepEqual(ids(nominator([tgt(1), tgt(2)]), ctx({ active: S2 })), []);
    });
    test('W9 amber: oldest unclaimed era within 7 eras of HistoryDepth, MS-26 with the time left, action Pay out', () => {
        const near = (oldest) => validator({ rewards: { state: 'ok', total: '12.4', count: 3, oldestEra: oldest } });
        const w = stashWarnings(near(500 - 84 + 6), ctx())[0];   // expires in 6 eras
        assert.equal(w.id, 'W9'); assert.equal(w.text, 'Rewards from era 422 can no longer be claimed after about 6 d.');
        assert.deepEqual([w.action.label, w.action.route, w.action.intent], ['Pay out', '/wallet', 'payout']);
        assert.deepEqual(ids(near(500 - 84 + 8)), [], '8 eras left is not yet');
        assert.deepEqual(ids(near(500 - 84 - 1)), [], 'already gone: nothing to fix');
    });
    test('W10 amber: an inactive stash that earns nothing, MS-27, action Choose validators; it is the fallback, not an extra line', () => {
        const w = stashWarnings(inactive(), ctx({ active: S3 }));
        assert.deepEqual(w.map(x => x.id), ['W10']);
        assert.equal(w[0].text, STASH_COPY['MS-27']);
        assert.equal(w[0].action.label, 'Choose validators');
        assert.deepEqual(ids(inactive({ chain: chain({ validatorEntry: false, nominatorEntry: false, payee: { kind: 'none', account: '' } }) }), ctx({ active: S3 })), ['W6']);
    });
    test('W11: a legacy controller is a chip only, no panel and no action', () => {
        const w = stashWarnings(validator({ controller: CTRL }), ctx());
        assert.deepEqual(w.map(x => x.id), ['W11']);
        assert.equal(w[0].chipOnly, true); assert.equal(w[0].action, null);
        const m = stashRowModel(validator({ controller: CTRL }), ctx());
        assert.equal(m.panel, null); assert.equal(m.fix, null);
        assert.ok(m.chips.some(c => c.word === 'Legacy controller'));
    });
    test('order and precedence: W1, W3, W5, W6, W9 in that order; the first is the panel, the rest are "Also:" lines with the same action', () => {
        const all = validator({ status: statusOf({ disabled: true }), chain: chain({ bonded: String(90n * PDEX), commission: 0, payee: { kind: 'none', account: '' } }),
            rewards: { state: 'ok', total: '1', count: 1, oldestEra: 423 } });
        const c = ctx({ limits: { ...LIMITS, minCommission: 30_000_000 } });
        assert.deepEqual(ids(all, c), ['W1', 'W3', 'W5', 'W6', 'W9']);
        const m = stashRowModel(all, c);
        assert.equal(m.panel.id, 'W1');
        assert.deepEqual(m.also.map(a => a.id), ['W3', 'W5', 'W6', 'W9']);
        assert.equal(m.also[0].text, 'Also: Bonded 90 PDEX is below the minimum to validate, 100 PDEX. The network can stop this stash validating. Bond 10 PDEX more.');
        assert.equal(m.also[0].action.id, 'bond-more');
        const pairs = [
            [validator({ status: statusOf({ heartbeat: false, blocks: 0, sessionProgress: 0.9 }), chain: chain({ bonded: String(90n * PDEX) }) }), ['W2', 'W3']],
            [validator({ chain: chain({ bonded: String(90n * PDEX), commission: 0 }), status: statusOf({ nextKeys: null, queuedKeys: null, inQueued: false, inSession: false, exposure: null }) }), ['W3', 'W4', 'W5']]
        ];
        for (const [row, want] of pairs) assert.deepEqual(ids(row, c), want);
    });
    test('no warning is derived from a missing read: no params, no status, no payee read, no rewards read, no staking-status', () => {
        const low = chain({ bonded: String(1n * PDEX), commission: 0 });
        assert.deepEqual(ids(validator({ chain: low }), ctx({ limits: { ...LIMITS, minValidatorBond: null, minCommission: null } })), [], 'a failed params read gives no W3 or W5');
        assert.deepEqual(ids(validator({ status: null, statusFailed: true })), [], 'a failed status read gives no W1, W2, W4');
        assert.deepEqual(ids(validator({ chain: chain({ payee: null, payeeRead: false }) })), [], 'an unread payee is not "no account"');
        assert.deepEqual(ids(validator({ rewards: { state: 'failed' } })), []);
        assert.deepEqual(ids(validator({ rewards: { state: 'checking' } })), []);
        assert.deepEqual(ids(nominator([tgt(1), tgt(2, 'waiting')], { nominator: null }), ctx({ active: S2 })), []);
        assert.deepEqual(ids(inactive({ nominator: null }), ctx({ active: S3 })), ['W10'], 'W10 needs only the chain read');
    });
    test('rewardsFrom: the staking-rewards body to the row model; computing with nothing yet is "checking", an error is "failed"', () => {
        assert.deepEqual(rewardsFrom(null), { state: 'failed' });
        assert.deepEqual(rewardsFrom({ unclaimed: [], unclaimedComputing: true, summary: {} }), { state: 'checking' });
        assert.deepEqual(rewardsFrom({ unclaimed: [], unclaimedComputing: false, summary: { unclaimedTotal: 0 } }), { state: 'ok', total: '0', count: 0, oldestEra: null });
        const r = rewardsFrom({ unclaimed: [{ era: 430, amount: 4.4 }, { era: 431, amount: 8 }], unclaimedComputing: false, summary: { unclaimedTotal: 12.4 } });
        assert.deepEqual(r, { state: 'ok', total: '12.4', count: 2, oldestEra: 430 });
    });
});

describe('S12 D who can act (4.7) and the row model', () => {
    test('the active account own stash: fixing action live, Active account tag, full menu', () => {
        const m = stashRowModel(validator({ chain: chain({ bonded: String(90n * PDEX) }) }), ctx());
        assert.equal(m.role, 'active'); assert.equal(m.fix.id, 'bond-more'); assert.equal(m.switchTo, null);
        assert.deepEqual(m.tags.map(t => t.id), ['MS-06a']);
    });
    test('another account in the same wallet: the warning still shows, the fixing action is replaced by MS-50 with MS-51, nothing signs', () => {
        const m = stashRowModel(validator({ chain: chain({ bonded: String(90n * PDEX) }) }), ctx({ active: S2 }));
        assert.equal(m.role, 'other'); assert.equal(m.panel.id, 'W3'); assert.equal(m.fix, null);
        assert.equal(m.switchTo.label, 'Switch to this account');
        assert.equal(m.switchTo.line, 'Changes are signed by the active account. Switch to Alpha to change this stash.');
        assert.deepEqual([m.switchTo.address, m.switchTo.source], [S1, 'talisman']);
    });
    test('a stash the active account is a proxy for: Manage when it can act now, otherwise View status; tag MS-06c; no switch', () => {
        const can = stashRowModel(validator({ via: 'proxy', proxies: [{ type: 'Any', delay: 0 }] }), ctx({ active: PXY }));
        assert.equal(can.role, 'proxy'); assert.deepEqual([can.manageLink.label, can.manageLink.route], ['Manage', `/validate/${S1}`]);
        assert.deepEqual(can.tags.map(t => t.id), ['MS-06c']); assert.equal(can.fix, null); assert.equal(can.switchTo, null);
        const delayed = stashRowModel(validator({ via: 'proxy', proxies: [{ type: 'Any', delay: 5 }] }), ctx({ active: PXY }));
        assert.equal(delayed.manageLink.label, 'View status');
        const wrongType = stashRowModel(validator({ via: 'proxy', proxies: [{ type: 'Governance', delay: 0 }] }), ctx({ active: PXY }));
        assert.equal(wrongType.manageLink.label, 'View status');
        assert.equal(canActNow([{ type: 'Any', delay: 0 }]), true); assert.equal(canActNow([]), false);
    });
    test('a stash whose controller is in the wallet: switch to the controller account; once it is active the row is live; tag MS-06d', () => {
        const row = validator({ controller: CTRL, account: CTRL, via: 'controller', source: 'subwallet', chain: chain({ bonded: String(90n * PDEX) }) });
        const other = stashRowModel(row, ctx({ active: S3 }));
        assert.equal(other.role, 'controller'); assert.deepEqual([other.switchTo.address, other.switchTo.source], [CTRL, 'subwallet']);
        assert.ok(other.tags.some(t => t.id === 'MS-06d'));
        const live = stashRowModel(row, ctx({ active: CTRL }));
        assert.equal(live.role, 'active'); assert.equal(live.switchTo, null); assert.ok(live.tags.some(t => t.id === 'MS-06a'));
    });
    test('a multisig stash: tag MS-06b and a Manage link to the hub, never a switch or a live action', () => {
        const m = stashRowModel(validator({ multisig: true, chain: chain({ bonded: String(90n * PDEX) }) }), ctx({ active: S2 }));
        assert.equal(m.role, 'multisig'); assert.equal(m.manageLink.label, 'Manage'); assert.equal(m.fix, null); assert.equal(m.switchTo, null);
        assert.ok(m.tags.some(t => t.id === 'MS-06b'));
    });
    test('chips: a validator shows Validator and the headline pill of the status model; a nominator the MS-05 state; inactive the Inactive chip', () => {
        const v = stashRowModel(validator(), ctx());
        assert.deepEqual(v.chips.slice(0, 2).map(c => c.word), ['Validator', 'Active']);
        const n = stashRowModel(nominator([tgt(1), tgt(2, 'waiting')]), ctx({ active: S2 }));
        assert.equal(n.chips[0].word, 'Nominator'); assert.equal(n.stateText, '1 of 2 active this era');
        assert.equal(stashRowModel(inactive(), ctx({ active: S3 })).chips[0].word, 'Inactive');
        assert.equal(stashRowModel(nominator([]), ctx({ active: S2 })).stateText, 'None chosen');
    });
});

describe('S12 D the row menu (4.6)', () => {
    const idsOf = (m) => m.menu.map(i => i.id);
    test('active validator: the manage items by state, then the links, and Stop validating last under a divider; nothing for a nominator', () => {
        const m = stashRowModel(validator(), ctx());
        assert.deepEqual(idsOf(m), ['commission', 'nominations', 'keys', 'bondExtra', 'payee', 'unbond', 'status', 'account', 'copy', 'chill']);
        assert.equal(m.menu[m.menu.length - 1].divider, true);
        assert.equal(m.menu[0].route, `/validate/${S1}#validate-manage-title`); assert.equal(m.menu[0].form, 'commission');
        const withUnlock = stashRowModel(validator({ chain: chain({ unlocking: String(5n * PDEX) }) }), ctx());
        assert.ok(idsOf(withUnlock).includes('rebond'));
        const n = stashRowModel(nominator([tgt(1)]), ctx({ active: S2 }));
        assert.ok(!idsOf(n).includes('chill'), 'no Stop for a nominator (CEO, 27 Nov, Q3)');
    });
    test('active nominator and inactive: Add or change validators, Stake more, and the rest; inactive can set up a validator', () => {
        assert.deepEqual(idsOf(stashRowModel(nominator([tgt(1)]), ctx({ active: S2 }))), ['edit-validators', 'stake-more', 'change-payee', 'unbond', 'account', 'copy']);
        assert.deepEqual(idsOf(stashRowModel(inactive(), ctx({ active: S3 }))), ['edit-validators', 'stake-more', 'setup', 'unbond', 'account', 'copy']);
        const paid = nominator([tgt(1)], { rewards: { state: 'ok', total: '3', count: 1, oldestEra: 480 } });
        assert.ok(idsOf(stashRowModel(paid, ctx({ active: S2 }))).includes('pay-out'));
    });
    // Block new nominations (CEO request 2026-11-28, spec 3.1): the item after Change commission, labelled by the chain's flag,
    // opening the manage panel on its review; offered exactly where Change commission is.
    test('the active validator row: Stop new nominations after Change commission, Accept new nominations when stopped, data-form nominations', () => {
        const m = stashRowModel(validator(), ctx());
        const it = m.menu.find(i => i.id === 'nominations');
        assert.deepEqual(it, { id: 'nominations', label: 'Stop new nominations', route: `/validate/${S1}#validate-manage-title`, form: 'nominations' });
        assert.equal(m.menu[m.menu.indexOf(it) - 1].id, 'commission');
        const shut = stashRowModel(validator({ chain: chain({ blocked: true }) }), ctx());
        assert.equal(shut.menu.find(i => i.id === 'nominations').label, 'Accept new nominations');
    });
    test('the nominations item goes where Change commission goes: a controller row yes; a leaving, proxy, multisig, other or nominator row no', () => {
        const has = (row, c) => { const ids = idsOf(stashRowModel(row, c)); return [ids.includes('commission'), ids.includes('nominations')]; };
        assert.deepEqual(has(validator({ controller: CTRL, account: CTRL, via: 'controller' }), ctx({ active: CTRL })), [true, true]);
        assert.deepEqual(has(validator({ chain: chain({ validatorEntry: false }) }), ctx()), [false, false]);
        assert.deepEqual(has(validator({ multisig: true }), ctx()), [false, false]);
        assert.deepEqual(has(validator({ via: 'proxy', proxies: [{ type: 'Staking', delay: 0 }] }), ctx()), [false, false]);
        assert.deepEqual(has(validator(), ctx({ active: addr(99) })), [false, false]);
        assert.deepEqual(has(nominator([tgt(1)]), ctx({ active: S2 })), [false, false]);
    });
    test('a menu item the signer cannot make is not offered: a controller that is active gets no stash-only items', () => {
        const row = validator({ controller: CTRL, account: CTRL, via: 'controller' });
        const items = idsOf(stashRowModel(row, ctx({ active: CTRL })));
        assert.ok(items.includes('commission') && !items.includes('keys') && !items.includes('bondExtra'));
    });
    test('an active nominator reached as the controller offers no stake-intent item (S12 review): those flows sign as the stash', () => {
        const row = nominator([tgt(1)], { via: 'controller', account: CTRL, controller: CTRL });
        assert.equal(rowRole(row, ctx({ active: CTRL })), 'active');
        const items = stashRowModel(row, ctx({ active: CTRL })).menu;
        assert.deepEqual(items.map(i => i.id), ['unbond', 'account', 'copy']);
        assert.ok(!items.some(i => i.route === '/stake'), 'no item goes to the stake card');
        assert.ok(idsOf(stashRowModel(nominator([tgt(1)]), ctx({ active: S2 }))).includes('stake-more'), 'the stash itself keeps them');
    });
    test('a row that is not the active account offers no signing item at all, only links and the switch', () => {
        const SAFE = new Set(['status', 'account', 'copy', 'switch']);
        const rows = [validator(), nominator([tgt(1)]), inactive(), validator({ multisig: true }), validator({ via: 'proxy', proxies: [{ type: 'Any', delay: 0 }] }), validator({ controller: CTRL, account: CTRL, via: 'controller' })];
        for (const row of rows) {
            const m = stashRowModel(row, ctx({ active: addr(99) }));
            assert.ok(m.menu.length > 0);
            for (const item of m.menu) { assert.ok(SAFE.has(item.id), `${row.kind} ${row.via}: ${item.id}`); assert.equal(item.form, undefined); }
        }
        assert.ok(idsOf(stashRowModel(validator(), ctx({ active: S2 }))).includes('switch'));
        assert.ok(!idsOf(stashRowModel(validator({ multisig: true }), ctx({ active: S2 }))).includes('switch'));
    });
});

describe('S12 D facts (4.4)', () => {
    const by = (m, id) => m.facts.find(f => f.id === id);
    test('validator: bonded with the live minimum and a Below minimum chip, unlocking only when above zero, keys word and the first 10 hex characters, commission, nominators, payee, unclaimed', () => {
        const m = stashRowModel(validator({ chain: chain({ bonded: String(90n * PDEX), unlocking: String(2n * PDEX) }), rewards: { state: 'ok', total: '12.4', count: 3, oldestEra: 490 } }), ctx());
        assert.deepEqual(m.facts.map(f => f.id), ['bonded', 'unlocking', 'keys', 'commission', 'nominators', 'payee', 'rewards']);
        assert.deepEqual([by(m, 'bonded').value, by(m, 'bonded').sub, by(m, 'bonded').chip.word], ['90 PDEX', 'Minimum to validate 100 PDEX', 'Below minimum']);
        assert.equal(by(m, 'unlocking').value, '2 PDEX unlocking');
        assert.deepEqual([by(m, 'keys').word, by(m, 'keys').hex], ['Match', '0x11111111']);
        assert.equal(by(m, 'commission').value, '5%');
        assert.equal(by(m, 'nominators').value, '300, 2 payout pages');
        assert.equal(by(m, 'payee').value, 'added to the bond');
        assert.equal(by(m, 'rewards').value, '12.4 PDEX over 3 eras');
        const calm = stashRowModel(validator(), ctx());
        assert.ok(!by(calm, 'unlocking')); assert.equal(by(calm, 'bonded').chip, null); assert.equal(by(calm, 'rewards').value, 'None');
    });
    // Not taking new nominators (CEO request 2026-11-28, block new nominations, spec section 4): a neutral row chip after the state chip, never on the Commission fact.
    test('validator not elected: nominators read "Not counted: not elected this era"; not taking new nominators is a row chip, not on Commission; keys fall back to the chain read when status is missing', () => {
        const waiting = statusOf({ inQueued: false, inSession: false, exposure: null });
        const m = stashRowModel(validator({ status: waiting, chain: chain({ blocked: true, inSession: false }) }), ctx());
        assert.equal(by(m, 'nominators').value, STASH_COPY['MS-08c']); assert.equal(by(m, 'commission').chip, null);
        const at = m.chips.findIndex(c => c.kind === 'state');
        assert.deepEqual(m.chips[at + 1], { kind: 'nominations', tone: 'neutral', icon: 'bx-block', word: 'Not taking new nominators',
            title: 'You stopped new nominations. Your current nominators stay and keep earning. Use Accept new nominations to open again.' });
        assert.equal(stashRowModel(validator({ status: waiting }), ctx()).chips.some(c => c.kind === 'nominations'), false, 'open: no chip');
        const noStatus = stashRowModel(validator({ status: null, statusFailed: true }), ctx());
        assert.equal(by(noStatus, 'keys').word, 'Registered'); assert.equal(by(noStatus, 'nominators').value, STASH_COPY['MS-08h']);
        assert.equal(by(stashRowModel(validator({ status: null, chain: chain({ nextKeys: null }) }), ctx()), 'keys').word, 'None');
    });
    test('nominator and inactive: Validators fact from the quota, and Unclaimed in its four states', () => {
        const n = stashRowModel(nominator([tgt(1), tgt(2, 'waiting')]), ctx({ active: S2 }));
        assert.deepEqual(n.facts.map(f => f.id), ['bonded', 'validators', 'payee', 'rewards']);
        assert.equal(by(n, 'validators').value, '2 of 16 chosen, 1 active this era');
        assert.equal(by(stashRowModel(inactive(), ctx({ active: S3 })), 'validators').value, 'None chosen');
        const r = (rewards) => by(stashRowModel(inactive({ rewards }), ctx({ active: S3 })), 'rewards').value;
        assert.equal(r({ state: 'checking' }), 'Checking'); assert.equal(r({ state: 'failed' }), 'Could not be read');
        assert.equal(r({ state: 'ok', total: '1', count: 1, oldestEra: 499 }), '1 PDEX over 1 era'); assert.equal(r({ state: 'ok', total: '0', count: 0, oldestEra: null }), 'None');
    });
    test('the unclaimed figure is the one green of a row, unless the row carries a warning (one accent per row)', () => {
        const rewards = { state: 'ok', total: '12.4', count: 3, oldestEra: 490 };
        assert.equal(by(stashRowModel(validator({ rewards }), ctx()), 'rewards').positive, true);
        assert.equal(by(stashRowModel(validator({ rewards, chain: chain({ bonded: String(90n * PDEX) }) }), ctx()), 'rewards').positive, false);
    });
});

describe('S12 D one page load (O1): which requests, and what the status limiter admits', () => {
    test('statusRequestPlan: status only for validator rows, staking-status only for nominators, rewards for every bonded row, one proxied call; failed rows get none', () => {
        const rows = [validator(), validator({ stash: addr(80), account: addr(80) }), nominator([tgt(1)]), inactive(), { stash: addr(81), account: addr(81), failed: true, kind: null }];
        const p = statusRequestPlan(rows, { proxied: true });
        assert.deepEqual([p.status, p.stakingStatus, p.rewards, p.proxied, p.limited], [2, 1, 4, 1, 3]);
        assert.deepEqual(statusRequestPlan([], { proxied: false }), { status: 0, stakingStatus: 0, rewards: 0, proxied: 0, limited: 0 });
    });
    test('loadBudget: the status limiter is per IP and per worker (60 a minute divided by the workers); the answer says what one worker and an even spread admit', () => {
        assert.deepEqual(loadBudget({ requests: 17, workers: 1 }), { limit: 60, perWorker: 60, fitsOneWorker: true, fitsEvenSpread: true });
        assert.deepEqual(loadBudget({ requests: 17, workers: 4 }), { limit: 60, perWorker: 15, fitsOneWorker: false, fitsEvenSpread: true });
        assert.deepEqual(loadBudget({ requests: 17, workers: 8 }), { limit: 60, perWorker: 7, fitsOneWorker: false, fitsEvenSpread: true });
        assert.equal(loadBudget({ requests: 61, workers: 1 }).fitsOneWorker, false);
    });
});
