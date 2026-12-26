// What the Stake PDEX card signs (lib/stake-plan.js): design
// 2026-11-22-stake-card-simple-and-advanced.md sections 9 and 10.1, CEO
// decisions 2026-11-23 (rewards added to the stake by default, Max leaves 1.2
// PDEX, the stake plan in one atomic utility.batchAll).
//
// Every plan row, every amount code at its boundary in planck, the view
// preference with hostile storage, the builder against a recording fake api
// and against the REAL mainnet 394 metadata (test/fixtures/metadata-mainnet-394.json).
// Accounts are filler bytes at prefix 88 and belong to no one.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { encodeAddress, decodeAddress } from '@polkadot/util-crypto';
import { ApiPromise } from '@polkadot/api';
import { loadFixture } from './helpers/extrinsic-builders.js';
import { mockProvider } from './helpers/mock-provider.js';
import { planStakeCalls, buildStakeTx, stakeCalls, stakeAmountCheck, stakeAmountMessage, planProblemMessage, stakeMaxPlanck,
    parseAmountPlanck, planckToPdexText, pdexNumberToPlanck, transferablePlanckOf, loadStakeView, saveStakeView, STAKE_VIEW_KEY,
    STAKE_COPY, stakeCopy, STAKE_FEE_RESERVE_PLANCK, payeeArg, stakeFormPlan } from '../lib/stake-plan.js';

// The card passes the SS58 88 check (lib/wallet-safety.js); with no check a rewards account is refused (stake WP4, WP3 review
// item 2), so the rows below that are about the plan, not the check, pass one that accepts any non-empty text.
const anyAddress = (a) => !!a;
const addr = (n, prefix = 88) => encodeAddress(new Uint8Array(32).fill(n), prefix);
const [A, B, C, D, ME, OTHER] = [11, 12, 13, 14, 1, 2].map(n => addr(n));
const PDEX = 10n ** 12n;
const kinds = (plan) => plan.calls.map(c => c.kind);

describe('planStakeCalls: one call per change, in the order bond or bondExtra, setPayee, nominate', () => {
    test('first stake: bond with rewards added to the stake, then nominate', () => {
        const p = planStakeCalls({ hasBond: false, amountPlanck: 150n * PDEX, targets: [A, B] });
        assert.deepEqual(p.calls, [
            { kind: 'bond', args: { value: (150n * PDEX).toString(), payee: { kind: 'staked' } } },
            { kind: 'nominate', args: { targets: [A, B] } }
        ]);
        assert.deepEqual(p.lines, [{ id: 'SC-80a', params: { amount: '150' } }, { id: 'SC-80c', params: { n: 2 } }]);
        assert.equal(p.primary, 'SC-50');
        assert.deepEqual(p.problems, []);
    });
    test('first stake with a chosen destination bonds with it; no separate setPayee', () => {
        const p = planStakeCalls({ hasBond: false, amountPlanck: 150n * PDEX, targets: [A], payee: { kind: 'account', account: OTHER }, isAddress: anyAddress });
        assert.deepEqual(kinds(p), ['bond', 'nominate']);
        assert.deepEqual(p.calls[0].args.payee, { kind: 'account', account: OTHER });
    });
    test('WP3: a first stake that sends rewards elsewhere says so in the review (SC-80e after SC-80a); the default does not', () => {
        const p = planStakeCalls({ hasBond: false, amountPlanck: 150n * PDEX, targets: [A], payee: { kind: 'stash' } });
        assert.deepEqual(p.lines.map(l => l.id), ['SC-80a', 'SC-80e', 'SC-80c']);
        assert.deepEqual(p.lines[1].params, { destination: 'this account' });
        assert.deepEqual(planStakeCalls({ hasBond: false, amountPlanck: 150n * PDEX, targets: [A], payee: { kind: 'staked' } }).lines.map(l => l.id), ['SC-80a', 'SC-80c']);
        assert.deepEqual(planStakeCalls({ hasBond: false, amountPlanck: 150n * PDEX, targets: [A] }).lines.map(l => l.id), ['SC-80a', 'SC-80c']);
    });
    test('WP3: a rewards account that is not a valid address plans nothing (payee-invalid, SC-71)', () => {
        const isAddress = (a) => a === OTHER;
        for (const account of ['', 'nope', ME + 'x']) {
            const first = planStakeCalls({ hasBond: false, amountPlanck: 150n * PDEX, targets: [A], payee: { kind: 'account', account }, isAddress });
            assert.deepEqual(first.calls, []);
            assert.ok(first.problems.includes('payee-invalid'), account);
            const set = planStakeCalls({ hasBond: true, currentTargets: [A], targets: [A], currentPayee: { kind: 'staked' }, payee: { kind: 'account', account }, isAddress });
            assert.deepEqual(set.calls, []);
            assert.equal(planProblemMessage(set), 'Enter a valid Polkadex address.');
        }
        assert.deepEqual(kinds(planStakeCalls({ hasBond: true, currentTargets: [A], targets: [A], currentPayee: { kind: 'staked' }, payee: { kind: 'account', account: OTHER }, isAddress })), ['setPayee']);
        // The default check refuses an empty account, so payeeArg is never reached with one.
        assert.ok(planStakeCalls({ hasBond: true, currentTargets: [A], targets: [A], currentPayee: { kind: 'staked' }, payee: { kind: 'account', account: '' } }).problems.includes('payee-invalid'));
    });
    test('WP3: a change of destination over a setting that could not be read plans nothing (payee-unknown, SC-14e)', () => {
        for (const currentPayee of [null, undefined, 'failed']) {
            const p = planStakeCalls({ hasBond: true, amountPlanck: PDEX, currentTargets: [A], targets: [A], currentPayee, payee: { kind: 'stash' } });
            assert.deepEqual(p.calls, [], String(currentPayee));
            assert.equal(planProblemMessage(p), 'Could not read where your rewards go. This action does not change it.');
            assert.deepEqual(kinds(planStakeCalls({ hasBond: true, amountPlanck: PDEX, currentTargets: [A], targets: [A], currentPayee, payee: 'current' })), ['bondExtra'], 'leaving it alone still signs');
        }
        // A known setting the card cannot offer (Controller, None) is known: a change from it is planned.
        assert.deepEqual(kinds(planStakeCalls({ hasBond: true, currentTargets: [A], targets: [A], currentPayee: { kind: 'none', account: '' }, payee: { kind: 'staked' } })), ['setPayee']);
    });
    test('WP3: stakeFormPlan passes the current setting and the address check through to the plan', () => {
        const data = { address: ME, balance: { free: 1000, transferable: 500 }, staking: { totalStaked: 200, nominating: [{ address: A }], ledgerRead: 'ok', controller: ME }, network: { minStake: 100 } };
        const base = { typed: '', targets: [A], connected: ME };
        assert.deepEqual(kinds(stakeFormPlan(data, { ...base, payee: { kind: 'stash' }, currentPayee: { kind: 'stash' } }).plan), []);
        assert.deepEqual(kinds(stakeFormPlan(data, { ...base, payee: { kind: 'stash' }, currentPayee: { kind: 'staked' } }).plan), ['setPayee']);
        assert.equal(stakeFormPlan(data, { ...base, payee: { kind: 'stash' } }).message, 'Could not read where your rewards go. This action does not change it.');
        assert.equal(stakeFormPlan(data, { ...base, payee: { kind: 'account', account: 'x' }, currentPayee: { kind: 'staked' }, isAddress: () => false }).message, 'Enter a valid Polkadex address.');
    });
    test('add more: bondExtra only; the existing nominations are not re-sent, whatever the selection order', () => {
        const p = planStakeCalls({ hasBond: true, amountPlanck: 5n * PDEX, currentTargets: [A, B, C], targets: [C, A, B] });
        assert.deepEqual(p.calls, [{ kind: 'bondExtra', args: { value: (5n * PDEX).toString() } }]);
        assert.deepEqual(p.lines, [{ id: 'SC-80b', params: { amount: '5' } }]);
        assert.equal(p.primary, 'SC-50');
    });
    test('add more with the selection in another SS58 encoding: the comparator decides, nothing is re-sent', () => {
        const same = (x, y) => Buffer.from(decodeAddress(x)).equals(Buffer.from(decodeAddress(y)));
        assert.deepEqual(kinds(planStakeCalls({ hasBond: true, amountPlanck: 1n, currentTargets: [addr(11, 42)], targets: [A], same })), ['bondExtra']);
        assert.deepEqual(kinds(planStakeCalls({ hasBond: true, amountPlanck: 1n, currentTargets: [addr(11, 42)], targets: [A] })), ['bondExtra', 'nominate'], 'the default comparator is strict');
    });
    test('change validators: nominate only, the new list in the selection order', () => {
        const p = planStakeCalls({ hasBond: true, amountPlanck: null, currentTargets: [A, B], targets: [B, C] });
        assert.deepEqual(p.calls, [{ kind: 'nominate', args: { targets: [B, C] } }]);
        assert.deepEqual(p.lines, [{ id: 'SC-80d', params: { n: 2 } }]);
        assert.equal(p.primary, 'SC-51');
    });
    test('change rewards destination: setPayee only; an unchanged destination is never re-sent', () => {
        const p = planStakeCalls({ hasBond: true, currentTargets: [A], targets: [A], currentPayee: { kind: 'staked' }, payee: { kind: 'stash' } });
        assert.deepEqual(p.calls, [{ kind: 'setPayee', args: { payee: { kind: 'stash' } } }]);
        assert.equal(p.primary, 'SC-52');
        assert.deepEqual(planStakeCalls({ hasBond: true, currentTargets: [A], targets: [A], currentPayee: { kind: 'stash' }, payee: 'stash' }).calls, []);
        assert.deepEqual(planStakeCalls({ hasBond: true, currentTargets: [A], targets: [A], currentPayee: { kind: 'account', account: OTHER }, payee: { kind: 'account', account: OTHER }, isAddress: anyAddress }).calls, []);
        assert.deepEqual(kinds(planStakeCalls({ hasBond: true, currentTargets: [A], targets: [A], currentPayee: { kind: 'account', account: OTHER }, payee: { kind: 'account', account: ME }, isAddress: anyAddress })), ['setPayee']);
        assert.deepEqual(planStakeCalls({ hasBond: true, currentTargets: [A], targets: [A], currentPayee: { kind: 'staked' }, payee: 'current' }).calls, []);
    });
    test('combined: each pair and all three, in order', () => {
        const base = { hasBond: true, currentTargets: [A], currentPayee: { kind: 'staked' } };
        const ROWS = [
            [{ amountPlanck: PDEX, payee: 'stash', targets: [A] }, ['bondExtra', 'setPayee'], 'SC-50'],
            [{ amountPlanck: PDEX, targets: [B] }, ['bondExtra', 'nominate'], 'SC-50'],
            [{ payee: 'stash', targets: [B] }, ['setPayee', 'nominate'], 'SC-53'],
            [{ amountPlanck: PDEX, payee: 'stash', targets: [B, C] }, ['bondExtra', 'setPayee', 'nominate'], 'SC-50']
        ];
        for (const [over, want, primary] of ROWS) {
            const p = planStakeCalls({ ...base, ...over });
            assert.deepEqual(kinds(p), want, want.join(' + '));
            assert.equal(p.primary, primary, want.join(' + '));
            assert.equal(p.lines.length, want.length);
        }
    });
    test('nothing changed: no calls, no primary, no problem', () => {
        const p = planStakeCalls({ hasBond: true, amountPlanck: 0n, currentTargets: [A, B], targets: [B, A] });
        assert.deepEqual(p, { calls: [], lines: [], primary: null, problems: [] });
        assert.equal(planProblemMessage(p), 'Nothing to sign yet. Change the amount, the validators or the rewards.');
    });
    test('staked with no validators: choosing some is a nominate; adding PDEX with none chosen is refused', () => {
        const p = planStakeCalls({ hasBond: true, currentTargets: [], targets: [A, B] });
        assert.deepEqual(kinds(p), ['nominate']);
        assert.deepEqual(p.lines, [{ id: 'SC-80c', params: { n: 2 } }]);
        assert.equal(p.primary, 'SC-51');
        const more = planStakeCalls({ hasBond: true, amountPlanck: PDEX, currentTargets: [], targets: [] });
        assert.deepEqual(more.calls, [], 'more PDEX behind no validator earns nothing: not signed');
        assert.deepEqual(more.problems, ['no-validators']);
    });
    test('a first stake needs an amount and validators; any problem empties the calls', () => {
        const noAmount = planStakeCalls({ hasBond: false, amountPlanck: null, targets: [A] });
        assert.deepEqual(noAmount.calls, []);
        assert.deepEqual(noAmount.problems, ['amount-required']);
        assert.equal(planProblemMessage(noAmount), 'Enter an amount to stake.');
        const noTargets = planStakeCalls({ hasBond: false, amountPlanck: 150n * PDEX, targets: [] });
        assert.deepEqual(noTargets.calls, [], 'a bond with no nominate is never planned');
        assert.equal(planProblemMessage(noTargets), 'Choose at least one validator.');
        const tooMany = planStakeCalls({ hasBond: false, amountPlanck: PDEX, targets: [A, B, C], maxTargets: 2 });
        assert.deepEqual(tooMany.calls, []);
        assert.equal(planProblemMessage(tooMany, { maxTargets: 2 }), 'You can choose up to 2 validators. Remove one to add another.');
        const emptied = planStakeCalls({ hasBond: true, currentTargets: [A], targets: [] });
        assert.deepEqual(emptied.problems, ['no-validators'], 'an empty nominate is never planned');
    });
    test('a duplicate in the selection is sent once', () => {
        assert.deepEqual(planStakeCalls({ hasBond: false, amountPlanck: PDEX, targets: [A, A, B] }).calls[1].args.targets, [A, B]);
    });
});

describe('stakeAmountCheck: every code at its boundary, in planck', () => {
    // Transferable 100 PDEX and 7 planck; reserve 0.2; fee floor 0.05; minimum 50.
    const T = 100n * PDEX + 7n;
    const RES = STAKE_FEE_RESERVE_PLANCK, FLOOR = 5n * 10n ** 10n, MIN = 50n * PDEX;
    const chk = (typed, o = {}) => stakeAmountCheck({ typed, transferablePlanck: T, feeReservePlanck: RES, feeFloorPlanck: FLOOR, minStakePlanck: MIN, hasBond: false, ...o });
    test('the reserve is 0.2 PDEX, so Max leaves 1.2 PDEX free with the 1 PDEX transferable already keeps', () => {
        assert.equal(RES, 200_000_000_000n);
        assert.equal(stakeMaxPlanck({ transferablePlanck: T }), T - RES);
        assert.equal(planckToPdexText(stakeMaxPlanck({ transferablePlanck: T })), '99.800000000007');
        assert.equal(stakeMaxPlanck({ transferablePlanck: RES - 1n }), 0n);
        assert.equal(stakeMaxPlanck({ transferablePlanck: 0n }), 0n);
    });
    const ROWS = [
        ['', {}, 'empty', null],
        ['   ', {}, 'empty', null],
        ['abc', {}, 'invalid', null],
        ['1,5', {}, 'invalid', null],
        ['1e5', {}, 'invalid', null],
        ['-1', {}, 'invalid', null],
        ['+1', {}, 'invalid', null],
        ['0x10', {}, 'invalid', null],
        ['1.0000000000001', {}, 'invalid', null],
        ['0', {}, 'invalid', 0n],
        ['0', { hasBond: true, optional: true }, 'empty', 0n],
        ['0.000', { hasBond: true, optional: true }, 'empty', 0n],
        ['99.800000000007', {}, 'ok', T - RES],
        ['99.800000000008', {}, 'low-reserve', T - RES + 1n],
        ['99.950000000007', {}, 'low-reserve', T - FLOOR],
        ['99.950000000008', {}, 'over', T - FLOOR + 1n],
        ['100.000000000007', {}, 'over', T],
        ['49.999999999999', {}, 'below-min', MIN - 1n],
        ['50', {}, 'ok', MIN],
        ['1', { hasBond: true }, 'ok', PDEX],
        ['.5', { hasBond: true }, 'ok', PDEX / 2n],
        [' 7.25 ', { hasBond: true }, 'ok', 7_250_000_000_000n]
    ];
    for (const [typed, o, code, planck] of ROWS) {
        test(`${JSON.stringify(typed)}${o.hasBond ? ' (has a stake)' : ''}: ${code}`, () => {
            const r = chk(typed, o);
            assert.equal(r.code, code);
            assert.equal(r.planck, planck);
            assert.equal(r.maxPlanck, T - RES);
            if (planck != null) assert.equal(r.leftPlanck, T > planck ? T - planck : 0n);
            for (const [k, v] of Object.entries(r)) if (k !== 'code') assert.notEqual(typeof v, 'string', `${k}: the check never hands back a corrected amount`);
        });
    }
    test('over beats below-min; the fee floor counts only for over', () => {
        assert.equal(stakeAmountCheck({ typed: '10', transferablePlanck: 10n * PDEX, feeFloorPlanck: 1n, minStakePlanck: 50n * PDEX }).code, 'over');
        assert.equal(stakeAmountCheck({ typed: '10', transferablePlanck: 10n * PDEX, minStakePlanck: 0n }).code, 'low-reserve');
    });
    test('messages: the spec strings, with exact figures; low-reserve and an optional empty amount are not errors here', () => {
        assert.equal(stakeAmountMessage(chk('abc')), 'Enter an amount in PDEX, for example 250.');
        assert.equal(stakeAmountMessage(chk('100')), 'That is more than this account can stake. The most is 99.800000000007 PDEX.');
        assert.equal(stakeAmountMessage(chk('49')), 'The smallest first stake is 50 PDEX.');
        assert.equal(stakeAmountMessage(chk('')), 'Enter an amount to stake.');
        assert.equal(stakeAmountMessage(chk('', { hasBond: true, optional: true }), { optional: true }), null);
        assert.equal(stakeAmountMessage(chk('99.9')), null);
        assert.equal(stakeAmountMessage(chk('60')), null);
    });
    test('the amber notice for low-reserve (SC-104) is the spec text with the exact amount left', () => {
        const r = chk('99.9');
        assert.equal(r.code, 'low-reserve');
        assert.equal(stakeCopy('SC-104', { left: planckToPdexText(r.leftPlanck) }),
            'This leaves 0.100000000007 PDEX free. You need free PDEX to pay the fee when you claim rewards or unstake.');
    });
});

describe('planck helpers', () => {
    test('parseAmountPlanck: plain decimals up to 12 places, nothing else', () => {
        assert.equal(parseAmountPlanck('1.5'), 1_500_000_000_000n);
        assert.equal(parseAmountPlanck('340282366920938463463.374607431768'), 340282366920938463463374607431768n);
        assert.equal(parseAmountPlanck('1.'), null);
        assert.equal(parseAmountPlanck('1.1234567890123'), null);
    });
    test('pdexNumberToPlanck: down for a balance, up for a minimum, at the micro-PDEX', () => {
        assert.equal(pdexNumberToPlanck(100.5), 100_500_000_000_000n);
        assert.equal(pdexNumberToPlanck(0.3), 300_000_000_000n);
        assert.equal(pdexNumberToPlanck(1.0000004), 1_000_000_000_000n);
        assert.equal(pdexNumberToPlanck(1.0000004, 'ceil'), 1_000_001_000_000n);
        assert.equal(pdexNumberToPlanck(100, 'ceil'), 100n * PDEX);
        for (const bad of [null, undefined, NaN, -1, 0, 'x']) assert.equal(pdexNumberToPlanck(bad), 0n);
        assert.equal(transferablePlanckOf({ transferable: 12.25 }), 12_250_000_000_000n);
        assert.equal(transferablePlanckOf(null), 0n);
        assert.equal(transferablePlanckOf({}), 0n);
    });
});

describe('the view preference: simple unless the store says advanced, never throws', () => {
    test('values, a missing store and a hostile one', () => {
        const m = new Map();
        const store = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
        assert.equal(STAKE_VIEW_KEY, 'pdex_stake_view_v1');
        assert.equal(loadStakeView(store), 'simple');
        assert.equal(saveStakeView(store, 'advanced'), true);
        assert.equal(loadStakeView(store), 'advanced');
        assert.equal(saveStakeView(store, 'anything'), true);
        assert.equal(m.get(STAKE_VIEW_KEY), 'simple');
        for (const v of ['ADVANCED', 'advanced ', '{}', '1']) { m.set(STAKE_VIEW_KEY, v); assert.equal(loadStakeView(store), 'simple', v); }
        assert.equal(loadStakeView(null), 'simple');
        assert.equal(saveStakeView(null, 'advanced'), false);
        const hostile = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('quota'); } };
        assert.equal(loadStakeView(hostile), 'simple');
        assert.equal(saveStakeView(hostile, 'advanced'), false);
        assert.deepEqual([...m.keys()], [STAKE_VIEW_KEY], 'nothing else is stored');
    });
});

describe('copy', () => {
    test('SC-03b (Amount to add) is retired: no stake card renders it', () => {
        assert.equal(Object.hasOwn(STAKE_COPY, 'SC-03b'), false);
    });

    test('the strings WP1 and WP2 use, as the spec writes them; no dashes, no exclamation marks', () => {
        // WP3 (the advanced view) adds SC-02, SC-40 to SC-43, SC-61 to SC-76, the SC-78 and SC-79 parts and SC-90 to SC-94.
        // WP4 (states) adds SC-120, SC-121, SC-141, and SC-150 and SC-151 with their lines (s).
        // Changing validators without staking more adds SC-04b and SC-81, SC-81b, SC-82 (verbatim in test/stake-card-validators.test.js).
        assert.deepEqual(Object.keys(STAKE_COPY), ['SC-01', 'SC-02', 'SC-03', 'SC-03c', 'SC-04', 'SC-04b', 'SC-05', 'SC-11', 'SC-11b', 'SC-12', 'SC-13',
            'SC-14', 'SC-14b', 'SC-14c', 'SC-14d', 'SC-14e', 'SC-14f', 'SC-15', 'SC-16', 'SC-16b', 'SC-17', 'SC-20', 'SC-21', 'SC-21b', 'SC-22', 'SC-22b', 'SC-23', 'SC-24a', 'SC-24b', 'SC-25',
            'SC-30', 'SC-30b', 'SC-30s', 'SC-30bs', 'SC-30c', 'SC-30cs', 'SC-30d', 'SC-31', 'SC-32', 'SC-33', 'SC-35', 'SC-36', 'SC-37', 'SC-38', 'SC-39', 'SC-39b', 'SC-40', 'SC-41', 'SC-42', 'SC-43',
            'SC-50', 'SC-51', 'SC-52', 'SC-53', 'SC-55a', 'SC-55b', 'SC-56', 'SC-56a', 'SC-56b', 'SC-57', 'SC-60', 'SC-60b', 'SC-60t', 'SC-61', 'SC-62', 'SC-63', 'SC-64', 'SC-65', 'SC-66', 'SC-67', 'SC-68',
            'SC-69', 'SC-70', 'SC-71', 'SC-73', 'SC-74', 'SC-74b', 'SC-75', 'SC-76', 'SC-78a', 'SC-78b', 'SC-78c', 'SC-78d', 'SC-78e', 'SC-79a', 'SC-79b', 'SC-79c',
            'SC-80a', 'SC-80b', 'SC-80c', 'SC-80d', 'SC-80e', 'SC-81', 'SC-81b', 'SC-82', 'SC-90', 'SC-91', 'SC-92', 'SC-93', 'SC-94', 'SC-95',
            'SC-100', 'SC-101', 'SC-101b', 'SC-102', 'SC-104', 'SC-105', 'SC-106', 'SC-107', 'SC-108', 'SC-109', 'SC-109b', 'SC-109c', 'SC-110', 'SC-111', 'SC-112', 'SC-113', 'SC-114', 'SC-115', 'SC-116',
            'SC-120', 'SC-121', 'SC-122', 'SC-123', 'SC-130', 'SC-131', 'SC-132', 'SC-133', 'SC-134', 'SC-140', 'SC-141', 'SC-150', 'SC-150s', 'SC-151', 'SC-151s', 'SC-160', 'SC-160s', 'SC-161a', 'SC-161b', 'SC-163a', 'SC-163b', 'SC-163c',
            'SC-164a', 'SC-164b', 'SC-164c', 'SC-164d', 'SC-164e', 'SC-164f',
            // S12 package A (design 2026-11-27-nominate-more-and-my-stashes.md, section 3; verbatim in test/stake-nominate-diff.test.js).
            'NM-01', 'NM-02', 'NM-03', 'NM-04', 'NM-05', 'NM-05s', 'NM-07', 'NM-08', 'NM-09a', 'NM-09b', 'NM-09c', 'NM-11', 'NM-11s', 'NM-13', 'NM-14', 'NM-15', 'NM-16', 'NM-17', 'NM-18', 'NM-19', 'NM-20', 'NM-20f', 'NM-21', 'NM-21l', 'NM-30', 'NM-30s', 'NM-31', 'NM-40', 'NM-41', 'NM-42', 'NM-43', 'NM-44', 'NM-45', 'NM-46', 'NM-47', 'NM-47b', 'NM-48', 'NM-49',
            // S12 package B, the search (section 3.1; verbatim in test/stake-search.test.js).
            'VS-01', 'VS-02', 'VS-03', 'VS-03s', 'VS-04', 'VS-04s', 'VS-04o', 'VS-05', 'VS-06', 'VS-06c', 'VS-07', 'VS-08', 'VS-09']);
        assert.equal(stakeCopy('SC-123', { min: '100' }), 'Smallest stake: 100 PDEX');   // /stake with no wallet
        assert.equal(stakeCopy('SC-32'), 'Chosen by past return, highest first, from validators that are active now, have at least 7 eras of reward history, accept new stake, take 10% commission or less with no recent raise, were not penalised in the last 84 eras, rarely miss blocks, and paid at least three quarters of the typical return. One per operator identity.');
        assert.equal(stakeCopy('SC-115', { need: '101.05', have: '101.02' }), 'Staking needs 101.05 PDEX free. This account has 101.02 PDEX. Send PDEX to this account, then open this again.');
        // The simple view of 2026-12-24: what is on screen, and what sits behind How it works.
        const simple = {
            'SC-13': 'Unstaking takes {unbonding}. It earns nothing while it waits.',
            'SC-15': 'If a validator you chose is penalised, part of your stake can be cut, even while unstaking.',
            'SC-16': 'The network applies a penalty {defer} eras after the offence, so stake that is unstaking is still at risk.',
            'SC-16b': 'The automatic choice skips validators penalised in the last 84 eras.', 'SC-17': 'How it works',
            'SC-22b': 'Last 28 eras, after commission. Not a guarantee.', 'SC-30c': 'Your {n} validators', 'SC-30cs': 'Your 1 validator', 'SC-35': 'Change validators',
            'SC-60': 'Advanced', 'SC-60b': 'Simple', 'SC-101': 'That is more than this account can stake.', 'SC-101b': 'The most is {max} PDEX.', 'SC-102': 'Use {max} PDEX'
        };
        assert.deepEqual(Object.fromEntries(Object.keys(simple).map(k => [k, STAKE_COPY[k]])), simple);
        assert.deepEqual(['SC-164a', 'SC-164b', 'SC-164c', 'SC-164d', 'SC-164e', 'SC-164f'].map(k => STAKE_COPY[k]),
            ['not active this era', '100% commission', 'not accepting stake', 'no reward history', 'low return', 'penalised recently'], 'in the order of UNHEALTHY');
        assert.equal(stakeCopy('SC-05', { reserve: '0.2' }), 'Max leaves 1 PDEX that must stay in the account and 0.2 PDEX for network fees.');
        assert.equal(stakeCopy('SC-50'), 'Sign and stake');
        // WP3, verbatim from section 7.
        const wp3 = {
            'SC-02': 'Change only what you want. The review lists exactly what you will sign.',
            'SC-40': 'This replaces your own selection of {n} validators with {m} chosen for you.',
            'SC-41': 'Replace my selection', 'SC-42': 'Keep my selection', 'SC-43': 'Use the automatic choice',
            'SC-56': 'Network fee: about {fee} PDEX', 'SC-56a': 'Network fee: estimating',
            'SC-56b': 'Network fee could not be read. Your wallet shows it before you approve.', 'SC-116': 'Copy address',
            'SC-61': 'Amount', 'SC-62': 'Rewards', 'SC-63': 'Validators', 'SC-64': 'What you will sign', 'SC-65': 'Where rewards go',
            'SC-66': 'Add to my stake, so they earn too', 'SC-67': 'Pay to this account as spendable PDEX', 'SC-68': 'Pay to another account',
            'SC-69': 'Rewards account', 'SC-70': 'Rewards will go to an account that is not this one. Check that you control it.',
            'SC-71': 'Enter a valid Polkadex address.', 'SC-73': 'All validators', 'SC-74': 'Your selection, {n} of {max}', 'SC-74b': 'Chosen for you, {n} of {max}', 'SC-75': 'Remove all',
            'SC-76': 'No validators selected. Add from the list, or use the automatic choice.',
            'SC-78a': '{x}% a year', 'SC-78b': 'No history yet', 'SC-78c': '{y}% commission', 'SC-78d': 'own stake {z} PDEX', 'SC-78e': '{n} stakers',
            'SC-79a': 'Past return over', 'SC-79b': 'Highest past return', 'SC-79c': 'Filters, {k} on', 'SC-57': 'Review what you will sign',
            'SC-90': '{k} of your {n} validators are not active this era and earn nothing until they are elected.',
            'SC-91': '{k} have no reward history yet and are not in the past return figure.',
            'SC-92': '{name} paid well below the typical validator over the last 28 eras.',
            'SC-93': '{name} does not accept new stake. The network will most likely reject this, and the fee is still charged.',
            'SC-94': 'Paid less than three quarters of the typical validator, usually because a lot of PDEX is already staked with it.'
        };
        for (const [k, v] of Object.entries(wp3)) assert.equal(STAKE_COPY[k], v, k);
        for (const t of Object.values(STAKE_COPY)) assert.ok(!/[\u2013\u2014!]/.test(t), t);
        assert.ok(Object.isFrozen(STAKE_COPY));
        assert.throws(() => stakeCopy('SC-999'));
    });
});

// A fake api that records what is built: one object per call, so the test can
// compare the built calls with the plan call for call and argument for argument.
function recordingApi({ batchAll = true, bondArgs = 2 } = {}) {
    const mk = (section, method) => Object.assign((...args) => ({ section, method, args }), { meta: { args: Array.from({ length: method === 'bond' ? bondArgs : 1 }) } });
    const utility = { forceBatch: mk('utility', 'forceBatch'), batch: mk('utility', 'batch') };
    if (batchAll) utility.batchAll = mk('utility', 'batchAll');
    return { tx: { utility, staking: { bond: mk('staking', 'bond'), bondExtra: mk('staking', 'bondExtra'), setPayee: mk('staking', 'setPayee'), nominate: mk('staking', 'nominate') } } };
}

describe('buildStakeTx: the plan, built call for call (M6), atomic when more than one (F1)', () => {
    test('two or more calls go in utility.batchAll, never forceBatch, and equal the plan', () => {
        const plan = planStakeCalls({ hasBond: true, amountPlanck: 3n * PDEX, currentTargets: [A], targets: [B, C], currentPayee: { kind: 'staked' }, payee: { kind: 'account', account: OTHER }, isAddress: anyAddress });
        const tx = buildStakeTx(recordingApi(), plan, { stash: ME });
        assert.equal(`${tx.section}.${tx.method}`, 'utility.batchAll');
        assert.deepEqual(tx.args[0], [
            { section: 'staking', method: 'bondExtra', args: [(3n * PDEX).toString()] },
            { section: 'staking', method: 'setPayee', args: [{ Account: OTHER }] },
            { section: 'staking', method: 'nominate', args: [[B, C]] }
        ]);
    });
    test('first stake: batchAll of bond (value, Staked) and nominate; a legacy 3-argument bond gets the stash as controller', () => {
        const plan = planStakeCalls({ hasBond: false, amountPlanck: 150n * PDEX, targets: [A, B] });
        const tx = buildStakeTx(recordingApi(), plan, { stash: ME });
        assert.equal(`${tx.section}.${tx.method}`, 'utility.batchAll');
        assert.deepEqual(tx.args[0], [{ section: 'staking', method: 'bond', args: [(150n * PDEX).toString(), 'Staked'] }, { section: 'staking', method: 'nominate', args: [[A, B]] }]);
        const legacy = buildStakeTx(recordingApi({ bondArgs: 3 }), plan, { stash: ME });
        assert.deepEqual(legacy.args[0][0].args, [ME, (150n * PDEX).toString(), 'Staked']);
    });
    test('one call is sent bare', () => {
        const tx = buildStakeTx(recordingApi(), planStakeCalls({ hasBond: true, amountPlanck: PDEX, currentTargets: [A], targets: [A] }), { stash: ME });
        assert.deepEqual(tx, { section: 'staking', method: 'bondExtra', args: [PDEX.toString()] });
    });
    test('a runtime without batchAll is refused, even when forceBatch exists; an empty plan is refused', () => {
        const plan = planStakeCalls({ hasBond: false, amountPlanck: 150n * PDEX, targets: [A] });
        assert.throws(() => buildStakeTx(recordingApi({ batchAll: false }), plan, { stash: ME }), /no utility\.batchAll/);
        assert.throws(() => buildStakeTx(recordingApi(), { calls: [] }, { stash: ME }), /Nothing to sign yet/);
    });
    test('payeeArg: the RewardDestination shapes; an account destination needs the address', () => {
        assert.equal(payeeArg({ kind: 'staked' }), 'Staked');
        assert.equal(payeeArg('stash'), 'Stash');
        assert.deepEqual(payeeArg({ kind: 'account', account: OTHER }), { Account: OTHER });
        assert.throws(() => payeeArg({ kind: 'account' }));
        assert.throws(() => payeeArg({ kind: 'controller' }));
    });
});

describe('the plan encodes against the real mainnet 394 metadata', () => {
    let api;
    const decode = (tx) => api.registry.createType('Call', tx.method.toHex());
    const name = (c) => `${c.section}.${c.method}`;
    const ss58 = (x) => encodeAddress(decodeAddress(x.toString()), 88);
    before(async () => {
        const fx = loadFixture('metadata-mainnet-394.json');
        const mock = mockProvider({ metadataHex: fx.metadata, specVersion: fx.specVersion, specName: fx.specName, transactionVersion: fx.transactionVersion });
        api = await ApiPromise.create({ provider: mock.provider, noInitWarn: true });
    });
    after(async () => { await api?.disconnect(); });

    test('the runtime has what the plan needs, and the plan\'s wrapper is the atomic one: batchAll(calls), bond(value, payee), bondExtra(maxAdditional), nominate(targets), setPayee(payee)', () => {
        const args = (p, m) => api.tx[p][m].meta.args.map(a => `${a.name}:${a.type}`);
        assert.deepEqual(args('utility', 'batchAll'), ['calls:Vec<Call>']);
        assert.deepEqual(args('staking', 'bond'), ['value:Compact<u128>', 'payee:PalletStakingRewardDestination']);
        assert.deepEqual(args('staking', 'bondExtra'), ['maxAdditional:Compact<u128>']);
        assert.deepEqual(args('staking', 'nominate'), ['targets:Vec<MultiAddress>']);
        assert.deepEqual(args('staking', 'setPayee'), ['payee:PalletStakingRewardDestination']);
        // The pallet's own words for batch_all: atomic, everything rolls back if one call fails.
        const docs = api.tx.utility.batchAll.meta.docs.map(d => d.toString()).join(' ');
        assert.match(docs, /atomically execute them/);
        assert.match(docs, /The whole transaction will rollback and fail if any of the calls failed/);
        const wrapper = decode(buildStakeTx(api, planStakeCalls({ hasBond: false, amountPlanck: 150n * PDEX, targets: [A] }), { stash: ME }));
        assert.equal(name(wrapper), 'utility.batchAll');
        assert.equal(wrapper.toU8a()[0], decode(api.tx.utility.batchAll([])).toU8a()[0], 'the utility pallet index');
        assert.equal(wrapper.toU8a()[1], decode(api.tx.utility.batchAll([])).toU8a()[1], 'the batch_all call index');
    });
    test('first stake: utility.batchAll[staking.bond(150 PDEX, Staked), staking.nominate([A, B])]', () => {
        const plan = planStakeCalls({ hasBond: false, amountPlanck: 150n * PDEX, targets: [A, B] });
        const c = decode(buildStakeTx(api, plan, { stash: ME }));
        assert.equal(name(c), 'utility.batchAll');
        const [bond, nom] = c.args[0];
        assert.equal(name(bond), 'staking.bond');
        assert.equal(bond.args[0].toBigInt(), 150n * PDEX);
        assert.ok(bond.args[1].isStaked);
        assert.equal(name(nom), 'staking.nominate');
        assert.deepEqual(nom.args[0].map(t => ss58(t)), [A, B]);
        assert.equal(c.args[0].length, plan.calls.length, 'call for call');
    });
    test('add more: a bare staking.bondExtra, no nominate', () => {
        const c = decode(buildStakeTx(api, planStakeCalls({ hasBond: true, amountPlanck: 5n * PDEX, currentTargets: [A, B], targets: [B, A] }), { stash: ME }));
        assert.equal(name(c), 'staking.bondExtra');
        assert.equal(c.args[0].toBigInt(), 5n * PDEX);
    });
    test('change validators, change rewards, and all three together', () => {
        const nom = decode(buildStakeTx(api, planStakeCalls({ hasBond: true, currentTargets: [A], targets: [C, D] }), { stash: ME }));
        assert.equal(name(nom), 'staking.nominate');
        assert.deepEqual(nom.args[0].map(t => ss58(t)), [C, D]);
        const pay = decode(buildStakeTx(api, planStakeCalls({ hasBond: true, currentTargets: [A], targets: [A], currentPayee: { kind: 'staked' }, payee: { kind: 'account', account: OTHER }, isAddress: anyAddress }), { stash: ME }));
        assert.equal(name(pay), 'staking.setPayee');
        assert.ok(pay.args[0].isAccount);
        assert.equal(ss58(pay.args[0].asAccount), OTHER);
        const all = decode(buildStakeTx(api, planStakeCalls({ hasBond: true, amountPlanck: PDEX, currentTargets: [A], targets: [B], currentPayee: { kind: 'staked' }, payee: 'stash' }), { stash: ME }));
        assert.equal(name(all), 'utility.batchAll');
        assert.deepEqual(all.args[0].map(name), ['staking.bondExtra', 'staking.setPayee', 'staking.nominate']);
        assert.ok(all.args[0][1].args[0].isStash);
    });
    test('stakeCalls builds through the decorated extrinsics: each re-encodes to the same bytes', () => {
        const plan = planStakeCalls({ hasBond: false, amountPlanck: 150n * PDEX, targets: [A] });
        const built = stakeCalls(api, plan, { stash: ME });
        assert.equal(built.length, 2);
        for (const tx of built) assert.equal(api.registry.createType('Call', tx.method.toHex()).toHex(), tx.method.toHex());
    });
});

// Regression guard: plan params feed what is signed, so they stay ungrouped. The display layer groups its own copy.
describe('planStakeCalls: plan params stay ungrouped at 1000 PDEX or more (regression guard)', () => {
    const PLANCK = 1203n * PDEX + 450000000000n; // 1203.45 PDEX
    test('SC-80a fresh bond: amount is 1203.45 with no comma, and the bond call carries the exact planck value', () => {
        const plan = planStakeCalls({ hasBond: false, amountPlanck: PLANCK, targets: [A] });
        const line = plan.lines.find(l => l.id === 'SC-80a');
        assert.equal(line.params.amount, '1203.45', 'SC-80a plan param must not be grouped');
        assert.equal(plan.calls[0].args.value, '1203450000000000');
        const tx = buildStakeTx(recordingApi(), plan, { stash: ME });
        assert.equal(tx.args[0][0].args[0], '1203450000000000');
    });
    test('SC-80b bondExtra: amount is 1203.45 with no comma, and the bondExtra call carries the exact planck value', () => {
        const plan = planStakeCalls({ hasBond: true, amountPlanck: PLANCK, currentTargets: [A], targets: [A] });
        const line = plan.lines.find(l => l.id === 'SC-80b');
        assert.equal(line.params.amount, '1203.45', 'SC-80b plan param must not be grouped');
        assert.equal(plan.calls[0].args.value, '1203450000000000');
        const tx = buildStakeTx(recordingApi(), plan, { stash: ME });
        assert.equal(tx.args[0], '1203450000000000');
    });
});
