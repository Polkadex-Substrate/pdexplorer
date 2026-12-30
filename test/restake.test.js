// Stake again while unbonding (issue #338), the rules of lib/restake.js: the chain read, how rebond takes the chunks, the
// amount, the states, the call and what counts as a change. All amounts are planck as BigInt. No network.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ApiPromise } from '@polkadot/api';
import { loadFixture } from './helpers/extrinsic-builders.js';
import { mockProvider } from './helpers/mock-provider.js';
import { rebondCheck } from '../lib/validator-manage.js';
import { buildCheckedUnbondTx } from '../lib/validator-manage-chain.js';
import { planStakeCalls, buildStakeTx, planFullUnbond, stakeCopy, planckToPdexText } from '../lib/stake-plan.js';
import { buildTxModel, successCopy } from '../lib/tx-status.js';
import { effectsFor } from '../lib/action-effects.js';
import { RESTAKE_COPY, restakeCopy, readRestake, restakeTotals, restakeLimit, restakeSplit, restakeCheck, restakeNominate, restakeState, restakePlan,
    buildRestakeTx, restakeChanged, restakeParams, restakeFailure } from '../lib/restake.js';
import { PDEX, ME, CONTROLLER, STASH, V1, V2, V3, NOW, DAY, addr, chainOf, fakeApi, CHUNKS } from './helpers/restake-world.js';

const same = (a, b) => a === b;
const readOf = (over = {}, address = ME) => readRestake(fakeApi(chainOf(over)), address);
const plain = (over = {}) => ({ address: ME, block: 900, stash: ME, controller: ME, controllerDiffers: false, controllerOnly: false, active: (1000n * PDEX).toString(),
    chunks: CHUNKS.map(c => ({ value: c.value.toString(), era: c.era })), currentEra: 500, activeEra: 500, activeEraStart: NOW, eraMs: DAY, bondingDuration: 28,
    targets: [V1, V2], validating: false, minNominatorBond: (100n * PDEX).toString(), ed: PDEX.toString(), ...over });
const chunks = (...list) => list.map(([value, era]) => ({ value: String(value), era }));

// StakingLedger::rebond of polkadot-sdk stable2512-3 written out: from the last chunk to the first, finished or not, and a
// value above the total is capped. NoUnlockChunk without chunks, InsufficientBond under the existential deposit.
function palletRebond(ledger, value, ed) {
    const l = { active: BigInt(ledger.active), unlocking: ledger.chunks.map(c => ({ value: BigInt(c.value), era: c.era })) };
    if (!l.unlocking.length) return { error: 'NoUnlockChunk' };
    let done = 0n;
    while (l.unlocking.length) {
        const last = l.unlocking[l.unlocking.length - 1];
        if (done + last.value <= value) { done += last.value; l.active += last.value; l.unlocking.pop(); } else {
            const diff = value - done;
            done += diff; l.active += diff; last.value -= diff;
        }
        if (done >= value) break;
    }
    return l.active < BigInt(ed) ? { error: 'InsufficientBond' } : { ...l, rebonded: done };
}

describe('the chain read', () => {
    test('one read of each item: the ledger as it stands, the choice of the stash, the limits of the chain', async () => {
        const calls = [];
        const r = await readRestake(fakeApi(chainOf(), calls), ME);
        assert.deepEqual(r, plain());
        assert.deepEqual([...calls].sort(), [...new Set(calls)].sort(), 'nothing is read twice');
        assert.equal(calls[0], 'number', 'the block comes first, so the figures are never older than it says');
    });
    test('no ledger is null; a failed read of the ledger, the era, the choice or the block is an error, never a zero', async () => {
        assert.equal(await readOf({ active: null }), null);
        for (const fail of ['number', 'bonded', 'ledger', 'currentEra', 'nominators']) await assert.rejects(readOf({ fail }), undefined, fail);
    });
    test('validating that cannot be read is unknown, not "no"; the smallest nomination that cannot be read is unknown', async () => {
        assert.equal((await readOf({ fail: 'validators' })).validating, null);
        assert.equal((await readOf({ validating: 40 })).validating, true);
        assert.equal((await readOf({ fail: 'minNominatorBond' })).minNominatorBond, null);
    });
    test('a separate controller, seen from both sides', async () => {
        const stash = await readOf({ controller: CONTROLLER });
        assert.deepEqual([stash.controllerDiffers, stash.controllerOnly, stash.controller], [true, false, CONTROLLER]);
        const own = await readRestake(fakeApi(chainOf({ account: CONTROLLER, controller: CONTROLLER, stash: STASH })), CONTROLLER);
        assert.deepEqual([own.controllerDiffers, own.controllerOnly, own.stash], [false, true, STASH]);
        assert.deepEqual(own.targets, [V1, V2], 'the choice is read by the stash');
    });
});

describe('which amounts come back', () => {
    const cases = [['one chunk', chunks([50n * PDEX, 520])], ['three, one finished', plain().chunks], ['all finished', chunks([5n, 400], [7n * PDEX, 450])], ['32 chunks', Array.from({ length: 32 }, (_, i) => ({ value: String(BigInt(i + 1) * PDEX + 1n), era: 490 + i }))]];
    for (const [name, list] of cases) test(`${name}: the split is the ledger after the pallet's rebond`, () => {
        const read = plain({ chunks: list }), total = list.reduce((a, c) => a + BigInt(c.value), 0n);
        const newest = BigInt(list[list.length - 1].value);
        for (const v of [1n, newest - 1n, newest, newest + 1n, total - 1n, total, total + 5n]) {
            if (v <= 0n) continue;
            const s = restakeSplit(read, v), l = palletRebond(read, v, read.ed);
            assert.equal(s.active, l.active, `active for ${v}`);
            assert.deepEqual(s.rows.map(r => r.stays).filter(x => x > 0n).reverse(), l.unlocking.map(u => u.value).filter(x => x > 0n), `chunks for ${v}`);
            assert.equal(s.rows.reduce((a, r) => a + r.back, 0n), l.rebonded);
        }
    });
    test('newest first, and a finished chunk is reached only past everything that still unbonds', () => {
        const s = restakeSplit(plain(), 350n * PDEX);
        assert.deepEqual(s.rows.map(r => [r.era, r.back / PDEX, r.stays / PDEX, r.ready]), [[527, 300n, 0n, false], [512, 50n, 150n, false], [500, 0n, 200n, true]]);
        assert.deepEqual([s.active, s.unstaking, s.ready], [1350n * PDEX, 150n * PDEX, 200n * PDEX]);
        assert.equal(restakeSplit(plain(), 500n * PDEX).ready, 200n * PDEX);
        assert.equal(restakeSplit(plain(), 500n * PDEX + 1n).ready, 200n * PDEX - 1n);
    });
    test('the limit: what still unbonds, and the finished part only when asked for; only finished chunks: all of it', () => {
        assert.deepEqual(restakeTotals(plain()), { pending: 500n * PDEX, ready: 200n * PDEX, total: 700n * PDEX, count: 2, onlyReady: false });
        assert.equal(restakeLimit(plain(), false), 500n * PDEX);
        assert.equal(restakeLimit(plain(), true), 700n * PDEX);
        const done = plain({ currentEra: 600 });
        assert.equal(restakeTotals(done).onlyReady, true);
        assert.equal(restakeLimit(done, false), 700n * PDEX);
    });
});

describe('the amount', () => {
    const check = (typed, over = {}, includeReady = false) => restakeCheck(typed, { read: plain(over), includeReady });
    test('part, all, one planck and twelve decimals; the number is the exact planck', () => {
        for (const [typed, planck] of [['350', 350n * PDEX], ['500', 500n * PDEX], ['0.000000000001', 1n], ['1.000000000001', PDEX + 1n], [' 7.5 ', 75n * PDEX / 10n]]) {
            assert.deepEqual(check(typed), { ok: true, planck, id: null, text: null, fix: null }, typed);
        }
    });
    test('one message per limit, and a fix where one tap helps', () => {
        for (const [typed, id] of [['', 'RS-60'], ['0', 'RS-60'], ['0.0', 'RS-60'], ['abc', 'RS-61'], ['-5', 'RS-61'], ['1e3', 'RS-61'], ['1,000', 'RS-61'], ['1.0000000000001', 'RS-61']]) {
            const c = check(typed);
            assert.deepEqual([c.ok, c.id, c.text, c.fix], [false, id, RESTAKE_COPY[id], null], typed || 'empty');
        }
        const over = check('500.000000000001');
        assert.deepEqual([over.ok, over.id, over.text], [false, 'RS-62', 'That is more than is unstaking. The most is 500 PDEX.']);
        assert.deepEqual(over.fix, { planck: 500n * PDEX, text: 'Use 500 PDEX' });
        assert.equal(check('700').ok, false);
        assert.deepEqual([check('700', {}, true).ok, check('700.1', {}, true).fix.planck], [true, 700n * PDEX]);
    });
    test('the stake after it must reach the existential deposit', () => {
        const low = check('0.4', { active: '0' });
        assert.deepEqual([low.ok, low.id, low.text], [false, 'RS-64', 'The stake after this must be at least 1 PDEX. Enter 1 PDEX or more.']);
        assert.equal(check('1', { active: '0' }).ok, true);
        const never = check('0.4', { active: '0', chunks: chunks([PDEX / 2n, 520]) });
        assert.equal(never.ok, false);
        assert.equal(never.text, 'The stake after this must be at least 1 PDEX.', 'no amount helps, so none is named');
    });
    test('Max of a u128 sized total goes through the field and back without losing a planck', () => {
        const huge = 2n ** 128n - 1n - 1000n * PDEX, c = chunks([huge - 3n, 510], [3n, 520]);
        const read = plain({ chunks: c });
        const typed = planckToPdexText(restakeLimit(read, false));
        assert.deepEqual(restakeCheck(typed, { read, includeReady: false }), { ok: true, planck: huge, id: null, text: null, fix: null });
        assert.equal(restakePlan(huge).calls[0].args.value, huge.toString());
    });
    test('it says yes exactly when the manage panel\'s rebondCheck does (all chunks allowed)', () => {
        for (const active of ['0', '1', (PDEX - 1n).toString(), (1000n * PDEX).toString()]) for (const list of [plain().chunks, chunks([1n, 520]), chunks([PDEX, 300]), chunks([PDEX / 2n, 510], [PDEX / 2n, 520])]) {
            const read = plain({ active, chunks: list }), total = list.reduce((a, c) => a + BigInt(c.value), 0n);
            for (const v of [0n, 1n, PDEX / 2n, PDEX - 1n, PDEX, total - 1n, total, total + 1n]) {
                if (v < 0n) continue;
                const mine = restakeCheck(planckToPdexText(v), { read, includeReady: true }).ok;
                assert.equal(mine, rebondCheck(v, { state: { active, unlocking: list, ed: read.ed } }).ok, `${v} on ${active}`);
            }
        }
    });
    test('choosing validators needs the smallest nomination after it, with the amount that reaches it when there is one', () => {
        const read = plain({ active: '0', targets: [] }), limit = restakeLimit(read, false);
        assert.equal(restakeNominate(read, 100n * PDEX, limit).ok, true);
        const fix = restakeNominate(read, 60n * PDEX, limit);
        assert.deepEqual([fix.ok, fix.id, fix.text, fix.fix], [false, 'RS-35', 'After this 60 PDEX would be staked. Choosing validators needs at least 100 PDEX.', { planck: 100n * PDEX, text: 'Use 100 PDEX' }]);
        const poor = plain({ active: '0', targets: [], chunks: chunks([60n * PDEX, 520]) });
        const none = restakeNominate(poor, 10n * PDEX, restakeLimit(poor, false));
        assert.deepEqual([none.ok, none.id, none.fix], [false, 'RS-37', null]);
        assert.match(none.text, /^Even with all of it you would have 60 PDEX staked, below the 100 PDEX needed/);
        assert.equal(restakeNominate(plain({ minNominatorBond: null }), PDEX, limit).ok, false, 'an unread minimum is not a yes');
    });
});

describe('the states', () => {
    const state = (over, o = {}) => restakeState(over === null ? null : plain(over), { address: ME, connected: ME, same, tracked: null, unsettled: false, ...o });
    test('who may sign what', () => {
        assert.deepEqual(state({}), { id: 'nominating', signable: true });
        assert.deepEqual(state({ targets: [] }), { id: 'not-nominating', signable: true });
        assert.deepEqual(state({ controllerOnly: true, stash: STASH }), { id: 'nominating', signable: true });
        for (const [over, id] of [[{ controllerDiffers: true, controller: CONTROLLER }, 'controller'], [{ validating: true }, 'validator'], [{ validating: null }, 'validating-unknown'], [{ chunks: [] }, 'none'], [null, 'none']]) {
            assert.deepEqual(state(over), { id, signable: false }, id);
        }
        assert.deepEqual(state({}, { connected: V3 }), { id: 'connect', signable: false });
        assert.deepEqual(state({}, { connected: null }), { id: 'connect', signable: false });
    });
    test('an own action the read has not reached holds everything back, and so does an unsettled bond', () => {
        assert.deepEqual(state({}, { tracked: { block: 901 } }), { id: 'tracked', signable: false });
        assert.deepEqual(state({}, { tracked: { block: 900 } }), { id: 'nominating', signable: true });
        assert.deepEqual(state({}, { unsettled: true }), { id: 'unsettled', signable: false });
        assert.deepEqual(state(null, { tracked: { block: 901 } }), { id: 'tracked', signable: false }, 'a ledger that is not there yet is no "nothing"');
    });
});

describe('what changed since the dialog opened', () => {
    const changed = (over) => restakeChanged(plain(), over === null ? null : plain(over));
    test('nothing, also when only the clock moved or the choice came back in another order', () => {
        for (const over of [{}, { block: 950 }, { currentEra: 501, activeEra: 501, activeEraStart: NOW + DAY }, { targets: [V2, V1] }]) assert.equal(changed(over), null);
    });
    test('each change has its words, and the ledger comes first', () => {
        const c = plain().chunks;
        for (const [over, id] of [[{ active: '1' }, 'RS-90'], [{ chunks: c.slice(1) }, 'RS-90'], [{ chunks: [...c, { value: '1', era: 528 }] }, 'RS-90'],
            [{ chunks: c.map((x, i) => (i ? x : { ...x, era: 499 })) }, 'RS-90'], [{ controller: CONTROLLER, controllerDiffers: true }, 'RS-90'], [null, 'RS-90'],
            [{ currentEra: 512 }, 'RS-91'], [{ targets: [] }, 'RS-92'], [{ targets: [V1, V3] }, 'RS-92'], [{ targets: [V1] }, 'RS-92'], [{ validating: true }, 'RS-93'],
            [{ validating: true, active: '1' }, 'RS-93'], [{ active: '1', targets: [] }, 'RS-90'], [{ ed: '5' }, 'RS-90']]) assert.equal(changed(over), id, JSON.stringify(over));
        assert.equal(restakeChanged(plain({ targets: [] }), plain()), 'RS-92');
    });
});

describe('the call', () => {
    let api;
    before(async () => {
        const fx = loadFixture('metadata-mainnet-394.json');
        const mock = mockProvider({ metadataHex: fx.metadata, specVersion: fx.specVersion, specName: fx.specName, transactionVersion: fx.transactionVersion });
        api = await ApiPromise.create({ provider: mock.provider, noInitWarn: true });
    });
    after(async () => { await api?.disconnect(); });
    const [A, B, C] = [1, 2, 3].map(addr);
    const hex = (tx) => tx.method.toHex();

    test('a bare staking.rebond with the exact planck, on the real mainnet metadata', () => {
        assert.deepEqual(restakePlan(350n * PDEX + 1n), { calls: [{ kind: 'rebond', args: { value: '350000000000001' } }] });
        const tx = buildRestakeTx(api, restakePlan(350n * PDEX));
        assert.equal(hex(tx), '0x09130f00e0abb9523e01');
        const c = api.registry.createType('Call', hex(tx));
        assert.deepEqual([c.section, c.method, c.args[0].toBigInt()], ['staking', 'rebond', 350n * PDEX]);
        assert.throws(() => buildRestakeTx({ tx: { staking: {} } }, restakePlan(1n)), /not available/);
        for (const bad of [0n, -1n]) assert.throws(() => restakePlan(bad));
    });
    test('today\'s Stake and Unstake sign the same bytes as before', async () => {
        const two = '0800' + '01'.repeat(32) + '00' + '02'.repeat(32);
        assert.equal(hex(buildStakeTx(api, planStakeCalls({ hasBond: false, amountPlanck: 150n * PDEX, targets: [A, B] }), { stash: ME })), '0x01020809000b0060b7986c88000905' + two);
        assert.equal(hex(buildStakeTx(api, planStakeCalls({ hasBond: true, amountPlanck: 5n * PDEX, currentTargets: [A, B], targets: [A, B] }), { stash: ME })), '0x09010b005039278c04');
        assert.equal(hex(buildStakeTx(api, planStakeCalls({ hasBond: true, currentTargets: [A], targets: [B, C] }), { stash: ME })), '0x09050800' + '02'.repeat(32) + '00' + '03'.repeat(32));
        assert.equal(hex(buildStakeTx(api, planFullUnbond(String(850n * PDEX + 7n)))), '0x010208090609020f07200f0c120503');
        const chain = fakeApi(chainOf()), staking = { ...chain.query.staking, minValidatorBond: async () => 0 };
        const total = 1700n * PDEX, ledger = staking.ledger;
        staking.ledger = async (a) => { const l = await ledger(a), u = l.unwrap(); return { ...l, unwrap: () => ({ ...u, total }) }; };
        const partial = await buildCheckedUnbondTx({ query: { staking }, consts: { ...chain.consts, staking: { ...chain.consts.staking, maxUnlockingChunks: 32 } }, tx: api.tx }, { signer: ME, value: 12n * PDEX + 1n });
        assert.equal(hex(partial), '0x09020b01c0bcf7e90a');
    });
    test('the pallet\'s two refusals in our words, only for a call that ran; the rest as the tracker says it', () => {
        const at = api.registry.metadata.pallets.find(p => String(p.name) === 'Staking').index;
        const model = (name) => buildTxModel({ key: 'staking.bondNominate', params: { first: false }, label: 'Stake again' }, { type: 'InBlock' }, [],
            api.registry.createType('DispatchError', { Module: { index: at, error: new Uint8Array([api.errors.staking[name].meta.index.toNumber(), 0, 0, 0]) } }), { blockNumber: 5, txHash: '0xabcd', registry: api.registry });
        assert.equal(restakeFailure(model('NoUnlockChunk'), { sent: true }), RESTAKE_COPY['RS-80']);
        assert.equal(restakeFailure(model('InsufficientBond'), { sent: true }), RESTAKE_COPY['RS-81']);
        const other = model('NotController');
        assert.equal(restakeFailure(other, { sent: true }), other.text);
        assert.equal(restakeFailure({ key: 'staking.InsufficientBond', text: 'The node refused it.' }, { sent: false }), 'The node refused it.', 'no fee was charged for a call that never ran');
    });
});

describe('the status card says only what is true', () => {
    test('still nominating: the amount and the unchanged validators; without validators: no promise of rewards', () => {
        const yes = successCopy('staking.bondNominate', restakeParams({ nominating: true, planck: 1350n * PDEX, eraText: '1 day' }));
        assert.equal(yes.body, '1,350 PDEX added to your stake. Your validators are unchanged.');
        assert.match(yes.next, /next era/);
        assert.deepEqual(restakeParams({ nominating: false, planck: PDEX, eraText: '1 day' }), { first: false });
        const no = successCopy('staking.bondNominate', restakeParams({ nominating: false, planck: PDEX, eraText: '1 day' }));
        assert.deepEqual([no.title, no.body, no.next || ''], ['Staking updated', '', '']);
    });
});

describe('after it', () => {
    test('the action refreshes the balance, the ledger, the choice, the breakdown rows and the list of transactions', () => {
        for (const nominating of [true, false]) {
            const domains = JSON.stringify(effectsFor({ key: 'staking.bondNominate', params: restakeParams({ nominating, planck: PDEX, eraText: null }) || {}, stage: 'inBlock', outcome: { ok: true }, events: [], address: ME, signer: ME }));
            for (const d of ['balance', 'staking.ledger', 'staking.nominations', 'locks', 'tx.recent']) assert.ok(domains.includes(`"${d}"`), d);
        }
    });
});

describe('the words', () => {
    const flat = Object.entries(RESTAKE_COPY).flatMap(([id, t]) => (Array.isArray(t) ? t.map(x => [id, x]) : [[id, t]]));
    test('every text of the design that this part shows, plain hyphens only and no dashes', () => {
        for (const id of ['B10', 'RS-01', 'RS-02', 'RS-03', 'RS-10', 'RS-11', 'RS-11n', 'RS-12', 'RS-13', 'RS-14', 'RS-14a', 'RS-14b', 'RS-14c', 'RS-15', 'RS-16', 'RS-16b', 'RS-17', 'RS-18', 'RS-18b', 'RS-21', 'RS-22', 'RS-23', 'RS-24',
            'RS-30', 'RS-31', 'RS-32', 'RS-35', 'RS-36', 'RS-37', 'RS-40', 'RS-41', 'RS-42', 'RS-43', 'RS-50', 'RS-51', 'RS-52', 'RS-53', 'RS-54', 'RS-60', 'RS-61', 'RS-62', 'RS-63', 'RS-64', 'RS-70', 'RS-71', 'RS-72', 'RS-73', 'RS-74',
            'RS-80', 'RS-81', 'RS-90', 'RS-91', 'RS-92', 'RS-93', 'RS-94', 'RS-94b', 'RS-95', 'RS-95b', 'RS-95c', 'RS-97', 'RS-97b', 'RS-56', 'RS-56c', 'RS-57', 'RS-90c', 'RS-91c', 'RS-92c']) assert.ok(RESTAKE_COPY[id], id);
        assert.ok(flat.length > 50);
        for (const [id, t] of flat) assert.doesNotMatch(t, /[\u2012-\u2015]| - /, id);
    });
    test('every gap is filled or it is an error; one and two are said right', () => {
        assert.equal(restakeCopy('RS-11n', { n: 1 }), '(1 amount)');
        assert.equal(restakeCopy('RS-11n', { n: 2 }), '(2 amounts)');
        assert.equal(restakeCopy('RS-30', { n: 1 }), 'Your 1 validator stays as it is.');
        assert.equal(restakeCopy('RS-30', { n: 8 }), 'Your 8 validators stay as they are.');
        assert.throws(() => restakeCopy('RS-18', {}), /wait/);
        assert.throws(() => restakeCopy('RS-999'), /RS-999/);
    });
    test('the shared line for an own action that is not read yet still exists', () => assert.match(stakeCopy('SC-141', { n: 5 }), /block #5/));
});
