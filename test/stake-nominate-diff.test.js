// S12 package A (design 2026-11-27-nominate-more-and-my-stashes.md, sections 2.3, 2.4, 3, 7 and finding F1): what a
// nominate changes (nominationDiff), the review lines picked by it (nominateLines), the diff on the plan, the refusal of a
// nominate from a stash that validates (rule V6), the chain's quota, the singular SC-30s and SC-30bs (finding F3) and the
// NM strings verbatim. The calls are byte for byte what they were before: every plan below that signs is compared with
// the literal calls the plan built before this package. Accounts are filler bytes and belong to no one.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { encodeAddress } from '@polkadot/util-crypto';
import * as plan from '../lib/stake-plan.js';
import { successCopy } from '../lib/tx-status.js';
import { sameKey } from '../lib/stake-pick.js';

const { planStakeCalls, planProblemMessage, stakeFormPlan, buildStakeTx, stakeCopy, STAKE_COPY } = plan;
const addr = (n, prefix = 88) => encodeAddress(new Uint8Array(32).fill(n), prefix);
const [A, B, C, D, E, ME] = [11, 12, 13, 14, 15, 1].map(n => addr(n));
const PDEX = 10n ** 12n;
const SC109B = 'The explorer cannot confirm yet what this account has staked, so nothing is signed from here. Close this card and open it again in a minute.';
const NM21 = 'This account is a validator. Choosing validators from it would stop it validating, so it is not done here.';
const diffOf = (cur, next, same) => plan.nominationDiff(cur, next, same);

describe('nomination results describe the signed change', () => {
    const result = params => successCopy('staking.bondNominate', params).body;
    const paramsFor = (currentTargets, targets, options = {}) =>
        plan.stakeResultParams(planStakeCalls({ hasBond: true, currentTargets, targets, same: sameKey, ...options }));
    test('one addition counts the same address once and keeps addresses out of the result', () => {
        const params = paramsFor([A, B], [addr(11, 42), C, B, C]);
        assert.deepEqual(params.nomination, { kept: 2, removed: 0, added: 1 });
        assert.equal(result(params), stakeCopy('NM-30s', { n: 3 }));
    });
    test('two additions show the new total alongside a rewards change', () => {
        const params = paramsFor([A], [A, B, C], { currentPayee: { kind: 'staked' }, payee: 'stash' });
        assert.equal(result(params), stakeCopy('NM-30', { a: 2, n: 3 }) + ' Rewards now go to: this account.');
    });
    test('removals and replacement report all three counts, including zero', () => {
        assert.equal(result(paramsFor([A, B, C], [B])), stakeCopy('NM-31', { k: 1, r: 2, a: 0 }));
        assert.equal(result(paramsFor([A, B], [C, D])), stakeCopy('NM-31', { k: 0, r: 2, a: 2 }));
    });
    test('first selections, old results and inconsistent counts retain the total only', () => {
        const fallback = stakeCopy('SC-132', { n: 2 });
        assert.equal(result(paramsFor([], [A, B])), fallback);
        for (const nomination of [undefined, {}, { kept: 1, removed: 1, added: 2 },
            { kept: 0, removed: 0, added: 2 }, { kept: 2, removed: 0, added: 0 },
            { kept: 1, removed: -1, added: 1 }, { kept: 1.5, removed: 1, added: 0.5 }]) {
            assert.equal(result({ n: 2, first: false, nomination }), fallback);
        }
    });
});

describe('nominationDiff: kept in the on-chain order, removed, added in the order added (rule V1)', () => {
    test('add only', () => {
        assert.deepEqual(diffOf([A, B], [A, B, C, D]), { kept: [A, B], removed: [], added: [C, D] });
    });
    test('remove only', () => {
        assert.deepEqual(diffOf([A, B, C], [A, C]), { kept: [A, C], removed: [B], added: [] });
    });
    test('both: kept keep the on-chain order whatever the selection order, added keep the order they were added', () => {
        assert.deepEqual(diffOf([A, B, C], [D, C, A, E]), { kept: [A, C], removed: [B], added: [D, E] });
        assert.deepEqual(diffOf([A, B, C], [E, D, C, A]), { kept: [A, C], removed: [B], added: [E, D] });
    });
    test('reorder only is no change', () => {
        assert.deepEqual(diffOf([A, B, C], [C, A, B]), { kept: [A, B, C], removed: [], added: [] });
    });
    test('duplicates count once, in either list', () => {
        assert.deepEqual(diffOf([A, B, A], [B, C, C, B]), { kept: [B], removed: [A], added: [C] });
    });
    test('differently encoded addresses: the comparator decides, and a kept one stays in its on-chain encoding', () => {
        const a42 = addr(11, 42), c0 = addr(13, 0);
        assert.deepEqual(diffOf([a42, B], [A, B, C, c0], sameKey), { kept: [a42, B], removed: [], added: [C] });
        assert.deepEqual(diffOf([a42, B], [A, B], (x, y) => x === y), { kept: [B], removed: [a42], added: [A] }, 'a strict comparator sees two accounts');
    });
    test('nothing on either side', () => {
        assert.deepEqual(diffOf([], [A]), { kept: [], removed: [], added: [A] });
        assert.deepEqual(diffOf([A], []), { kept: [], removed: [A], added: [] });
        assert.deepEqual(diffOf(undefined, undefined), { kept: [], removed: [], added: [] });
    });
});

describe('the diff on the plan; the calls exactly as before', () => {
    test('a selection that is the current list plus additions sends kept in on-chain order then added in add order', () => {
        const p = planStakeCalls({ hasBond: true, currentTargets: [A, B, C], targets: [A, B, C, E, D], same: sameKey });
        assert.deepEqual(p.calls, [{ kind: 'nominate', args: { targets: [A, B, C, E, D] } }]);
        assert.deepEqual(p.calls[0].args.targets, p.diff.kept.concat(p.diff.added));
        assert.deepEqual(p.diff, { kept: [A, B, C], removed: [], added: [E, D] });
    });
    test('remove and add: the call is the selection as before, the diff names all three groups', () => {
        const p = planStakeCalls({ hasBond: true, currentTargets: [A, B], targets: [B, C], same: sameKey });
        assert.deepEqual(p.calls, [{ kind: 'nominate', args: { targets: [B, C] } }]);
        assert.equal(p.primary, 'SC-51');
        assert.deepEqual(p.diff, { kept: [B], removed: [A], added: [C] });
    });
    test('with PDEX added and the rewards changed: the same three calls as before, the diff only about the validators', () => {
        const p = planStakeCalls({ hasBond: true, amountPlanck: 5n * PDEX, currentTargets: [A], targets: [A, B], currentPayee: { kind: 'staked' }, payee: 'stash', same: sameKey });
        assert.deepEqual(p.calls, [
            { kind: 'bondExtra', args: { value: (5n * PDEX).toString() } },
            { kind: 'setPayee', args: { payee: { kind: 'stash' } } },
            { kind: 'nominate', args: { targets: [A, B] } }
        ]);
        assert.deepEqual(p.diff, { kept: [A], removed: [], added: [B] });
    });
    test('a first stake: everything is added', () => {
        const p = planStakeCalls({ hasBond: false, amountPlanck: 150n * PDEX, targets: [A, B], same: sameKey });
        assert.deepEqual(p.calls.map(c => c.kind), ['bond', 'nominate']);
        assert.deepEqual(p.diff, { kept: [], removed: [], added: [A, B] });
    });
    test('an unchanged set (reordered, or in another encoding) plans nothing and has no diff', () => {
        const p = planStakeCalls({ hasBond: true, currentTargets: [addr(11, 42), B], targets: [B, A], same: sameKey });
        assert.deepEqual(p.calls, []);
        assert.equal(p.diff, undefined);
        const q = planStakeCalls({ hasBond: true, amountPlanck: 2n * PDEX, currentTargets: [A, B], targets: [B, A], same: sameKey });
        assert.deepEqual(q.calls, [{ kind: 'bondExtra', args: { value: (2n * PDEX).toString() } }]);
        assert.equal(q.diff, undefined, 'adding PDEX alone sends no validators');
    });
});

describe('nominateLines: the review lines picked by the diff (section 2.4)', () => {
    const ids = (lines) => lines.map(l => l.id);
    const text = (lines) => lines.map(l => stakeCopy(l.id, l.params));
    test('added only, several: NM-11 then NM-13', () => {
        const lines = plan.nominateLines(diffOf([A, B, C], [A, B, C, D, E]));
        assert.deepEqual(lines, [{ id: 'NM-11', params: { a: 2, k: 3 } }, { id: 'NM-13', params: { n: 5 } }]);
        assert.deepEqual(text(lines), ['Add 2 validators. You keep all 3 you have.', 'This sends your full list of 5 validators in one transaction.']);
    });
    test('added only, one: the singular NM-11s', () => {
        const lines = plan.nominateLines(diffOf([A, B], [A, B, C]));
        assert.deepEqual(ids(lines), ['NM-11s', 'NM-13']);
        assert.deepEqual(text(lines), ['Add 1 validator. You keep all 2 you have.', 'This sends your full list of 3 validators in one transaction.']);
    });
    test('removed only: SC-30d then NM-13', () => {
        const lines = plan.nominateLines(diffOf([A, B, C], [A, C]));
        assert.deepEqual(lines, [{ id: 'SC-30d', params: { k: 2, r: 1, a: 0 } }, { id: 'NM-13', params: { n: 2 } }]);
        assert.deepEqual(text(lines), ['Replacement: keep 2, remove 1, add 0', 'This sends your full list of 2 validators in one transaction.']);
    });
    test('removed and added: SC-30d then NM-13', () => {
        assert.deepEqual(plan.nominateLines(diffOf([A, B], [B, C, D])), [{ id: 'SC-30d', params: { k: 1, r: 1, a: 2 } }, { id: 'NM-13', params: { n: 3 } }]);
    });
    test('no validators before (a first stake, or a stake with none, state 8): SC-80c as before', () => {
        assert.deepEqual(plan.nominateLines(diffOf([], [A, B])), [{ id: 'SC-80c', params: { n: 2 } }]);
    });
    test('the lines of a plan\'s own diff', () => {
        const p = planStakeCalls({ hasBond: true, currentTargets: [A, B], targets: [A, B, C], same: sameKey });
        assert.deepEqual(ids(plan.nominateLines(p.diff)), ['NM-11s', 'NM-13']);
    });
});

describe('the singular summaries (finding F3)', () => {
    test('SC-30s and SC-30bs, verbatim', () => {
        assert.equal(stakeCopy('SC-30s'), '1 validator chosen for you');
        assert.equal(stakeCopy('SC-30bs'), '1 validator chosen by you');
    });
});

describe('the most validators is the chain\'s quota (rule V3), whatever it is', () => {
    const many = (n) => Array.from({ length: n }, (_, i) => addr(100 + i));
    test('one over the quota is refused with SC-108 and nothing is built', () => {
        for (const quota of [3, 16, 24]) {
            const p = planStakeCalls({ hasBond: true, currentTargets: many(quota), targets: many(quota + 1), maxTargets: quota, same: sameKey });
            assert.deepEqual(p.problems, ['too-many'], `quota ${quota}`);
            assert.deepEqual(p.calls, []);
            assert.equal(planProblemMessage(p, { maxTargets: quota }), `You can choose up to ${quota} validators. Remove one to add another.`);
            assert.throws(() => buildStakeTx(recorder().api, p));
        }
    });
    test('up to the quota is planned', () => {
        const p = planStakeCalls({ hasBond: true, currentTargets: many(20), targets: many(24), maxTargets: 24, same: sameKey });
        assert.deepEqual(p.problems, []);
        assert.equal(p.calls[0].args.targets.length, 24);
    });
});

// A fake api that records what is built, call by call.
function recorder({ size } = {}) {
    const made = [];
    const rec = (name) => (...args) => { const c = { name, args }; made.push(c); return c; };
    const validators = async () => ({});
    if (size !== undefined) validators.size = async (who) => { made.push({ name: 'size', args: [who] }); if (size instanceof Error) throw size; return { toString: () => String(size) }; };
    const api = { tx: { staking: { bond: Object.assign(rec('staking.bond'), { meta: { args: [1, 2] } }), bondExtra: rec('staking.bondExtra'), setPayee: rec('staking.setPayee'), nominate: rec('staking.nominate'), chill: rec('staking.chill'), unbond: rec('staking.unbond') },
        utility: { batchAll: rec('utility.batchAll') } }, query: { staking: { validators } } };
    return { api, made };
}

describe('rule V6: no nominate from a stash that validates (finding F1)', () => {
    const changing = { hasBond: true, currentTargets: [A, B], targets: [A, B, C], same: sameKey };
    test('validating: true refuses with problem "validating", empty calls and NM-21', () => {
        const p = planStakeCalls({ ...changing, validating: true });
        assert.deepEqual(p.problems, ['validating']);
        assert.deepEqual(p.calls, []);
        assert.deepEqual(p.lines, []);
        assert.equal(p.primary, null);
        assert.equal(planProblemMessage(p), NM21);
        assert.throws(() => buildStakeTx(recorder().api, p), 'nothing to build');
    });
    test('validating: null (the read failed) refuses with SC-109b', () => {
        const p = planStakeCalls({ ...changing, validating: null });
        assert.deepEqual(p.calls, []);
        assert.equal(p.problems.length, 1);
        assert.equal(planProblemMessage(p), SC109B);
    });
    test('validating: false, or not asked, plans exactly the calls of before', () => {
        for (const validating of [false, undefined]) {
            const p = planStakeCalls({ ...changing, validating });
            assert.deepEqual(p.calls, [{ kind: 'nominate', args: { targets: [A, B, C] } }], String(validating));
            assert.deepEqual(p.problems, []);
        }
    });
    test('a staked account with no validators (state 8) that validates: the rule\'s picks are refused too', () => {
        const p = planStakeCalls({ hasBond: true, currentTargets: [], targets: [A, B], same: sameKey, validating: true });
        assert.deepEqual(p.calls, []);
        assert.equal(planProblemMessage(p), NM21);
    });
    test('with PDEX added in the same plan: the whole plan is refused, nothing of it is signed', () => {
        const p = planStakeCalls({ ...changing, amountPlanck: 5n * PDEX, validating: true });
        assert.deepEqual(p.calls, []);
        assert.equal(planProblemMessage(p), NM21);
    });
    test('a plan without nominate is not refused: adding PDEX alone to a validator\'s bond is planned as before', () => {
        const p = planStakeCalls({ hasBond: true, amountPlanck: 5n * PDEX, currentTargets: [], targets: [], same: sameKey, validating: true });
        assert.deepEqual(p.problems, ['no-validators'], 'as before: the card needs a validator selection');
        const q = planStakeCalls({ hasBond: true, amountPlanck: 5n * PDEX, currentTargets: [A], targets: [A], same: sameKey, validating: true });
        assert.deepEqual(q.calls, [{ kind: 'bondExtra', args: { value: (5n * PDEX).toString() } }]);
    });
    test('the card\'s form plan carries it: stakeFormPlan passes validating through', () => {
        const data = { address: ME, balance: { free: 1000, transferable: 500 }, network: { minStake: 100 },
            staking: { totalStaked: 200, activeStaked: 200, ledgerRead: 'ok', controller: ME, nominating: [{ address: A }, { address: B }] } };
        const base = { targets: [A, B, C], connected: ME, same: sameKey };
        const refused = stakeFormPlan(data, { ...base, validating: true });
        assert.equal(refused.message, NM21);
        assert.equal(refused.kind, 'plan');
        assert.deepEqual(refused.plan.calls, []);
        assert.equal(stakeFormPlan(data, { ...base, validating: null }).message, SC109B);
        const ok = stakeFormPlan(data, { ...base, validating: false });
        assert.equal(ok.message, null);
        assert.deepEqual(ok.plan.calls, [{ kind: 'nominate', args: { targets: [A, B, C] } }]);
    });
    test('built calls equal the plan (recording api)', () => {
        const p = planStakeCalls({ ...changing, amountPlanck: 5n * PDEX, validating: false });
        const { api, made } = recorder();
        buildStakeTx(api, p);
        assert.deepEqual(made.map(c => c.name), ['staking.bondExtra', 'staking.nominate', 'utility.batchAll']);
        assert.deepEqual(made[1].args, [[A, B, C]]);
        assert.deepEqual(made[0].args, [(5n * PDEX).toString()]);
    });
});

describe('readStashValidating: Staking.Validators for the stash, fresh, by its stored size', () => {
    test('present, absent, failed, unanswerable', async () => {
        const read = plan.readStashValidating;
        let r = recorder({ size: 0 });
        assert.equal(await read(r.api, ME), false);
        assert.deepEqual(r.made, [{ name: 'size', args: [ME] }]);
        assert.equal(await read(recorder({ size: 2 }).api, ME), true);
        assert.equal(await read(recorder({ size: new Error('rpc down') }).api, ME), null);
        assert.equal(await read(recorder().api, ME), null, 'no size() to ask');
        assert.equal(await read(null, ME), null, 'no api');
        assert.equal(await read({ query: {} }, ME), null);
    });
});

// Section 3, verbatim (all in STAKE_COPY).
const NM = {
    'NM-01': 'Add or change validators',
    'NM-02': 'Your validators',
    'NM-03': 'Add validators, remove some, or both. The review shows what stays, what goes and what is new before you sign.',
    'NM-04': 'Your validators, {n} of {max}',
    'NM-05': 'You can add {m} more.',
    'NM-05s': 'You can add 1 more.',
    'NM-07': 'The network keeps one list of validators for each account. Adding one sends your whole list again: the ones you keep and the new ones. Nothing changes for the ones you keep.',
    'NM-08': 'Active this era',
    'NM-09a': 'Remove',
    'NM-09b': 'Put back',
    'NM-09c': 'Add {name} to your validators',
    'NM-11': 'Add {a} validators. You keep all {k} you have.',
    'NM-11s': 'Add 1 validator. You keep all {k} you have.',
    'NM-13': 'This sends your full list of {n} validators in one transaction.',
    'NM-14': 'Nothing to sign yet. Add or remove a validator.',
    'NM-15': 'Remove the ones not earning',
    'NM-16': 'Removed because they are not earning for you. Put any of them back to keep it.',
    'NM-17': 'Also add PDEX or change where rewards go',
    'NM-18': 'Changes count from the next election, at the start of the next era. Until then your stake stays with your current validators.',
    'NM-19': 'Keep {k}, remove {r}, add {a}',
    'NM-20': '{n} of {max} chosen. You can add {m} more.',
    'NM-20f': '{n} of {max} chosen. That is the most the network allows.',
    'NM-21': 'This account is a validator. Choosing validators from it would stop it validating, so it is not done here.',
    'NM-21l': "To add PDEX to this validator's bond, use Bond more on your validator page.",
    'NM-30': '{a} validators added. You now have {n}.',
    'NM-30s': '1 validator added. You now have {n}.',
    'NM-31': 'Your validators were updated: {k} kept, {r} removed, {a} added.',
    'NM-40': 'Add to my validators',
    'NM-41': 'Stake with this validator',
    'NM-42': 'One of your validators',
    'NM-43': '{name} was added to your list. Review and sign to make it count.',
    'NM-44': '{name} is not added: your list is full. Remove one to add it.',
    'NM-45': 'This validator does not accept new stake.',
    'NM-46': '{name} is already one of your validators.',
    'NM-47': '{name} was added to the validators chosen for you.',
    'NM-47b': '{name} was added in place of {other}, the last of the validators chosen for you.',
    'NM-48': 'The validator list could not be loaded, so {name} was not added.',
    'NM-49': '{name} is not added: it is not in the list of validators you can choose from.'
};
describe('the NM strings (section 3)', () => {
    test('every one exists, verbatim', () => {
        for (const [k, v] of Object.entries(NM)) assert.equal(STAKE_COPY[k], v, k);
    });
    test('no em or en dash, no exclamation mark, no literal 16, and "nominate" never (rule V9)', () => {
        const nm = Object.keys(STAKE_COPY).filter(k => k.startsWith('NM-'));
        assert.deepEqual(nm, Object.keys(NM), 'exactly the ids of section 3');
        for (const k of nm) {
            const t = STAKE_COPY[k];
            assert.ok(!/[\u2013\u2014]/.test(t), `${k}: a dash`);
            assert.ok(!t.includes('!'), `${k}: an exclamation mark`);
            assert.ok(!/\b16\b/.test(t), `${k}: a literal 16`);
            assert.ok(!/nominat/i.test(t), `${k}: says nominate`);
        }
    });
});
