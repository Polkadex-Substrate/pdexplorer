// S12 package D (design 2026-11-27-nominate-more-and-my-stashes.md, section 4.2): the one batched chain read behind
// "My stashes". lib/stashes-chain.js reads every account of the wallet with the multi queries (Staking.Bonded, Ledger,
// Validators, Nominators, Payee, Session.NextKeys) and maps each answer back to the right account when some accounts
// are not bonded. The values are REAL codecs from the mainnet 394 metadata (Option<AccountId32>, the ledger, the
// nominations, RewardDestination, the session keys); only the storage lookup is faked. Addresses are filler bytes at
// prefix 88 and belong to no one.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { encodeAddress } from '@polkadot/util-crypto';
import { registryFromMetadata, loadFixture } from './helpers/extrinsic-builders.js';
import { readStashChain } from '../lib/stashes-chain.js';

const addr = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
const A = addr(11), B = addr(12), C = addr(13), D = addr(14), X = addr(15), P = addr(16), V1 = addr(21), V2 = addr(22);
const PDEX = 10n ** 12n;
const KEYS = { grandpa: '0x' + '11'.repeat(32), babe: '0x' + '22'.repeat(32), imOnline: '0x' + '33'.repeat(32), authorityDiscovery: '0x' + '44'.repeat(32), mixnet: '0x' + '55'.repeat(32), beefy: '0x02' + '66'.repeat(32) };
let reg;
before(() => { reg = registryFromMetadata(loadFixture('metadata-mainnet-394.json').metadata); });

const optAcc = (a) => reg.createType('Option<AccountId32>', a ?? null);
const ledgerOf = (stash, active, unlocking = []) => reg.createType('Option<PalletStakingStakingLedger>', { stash, total: String(BigInt(active) + unlocking.reduce((n, u) => n + BigInt(u.value), 0n)), active: String(active),
    unlocking: unlocking.map(u => ({ value: String(u.value), era: u.era })), legacyClaimedRewards: [] });
const noLedger = () => reg.createType('Option<PalletStakingStakingLedger>', null);
const noms = (targets) => reg.createType('Option<PalletStakingNominations>', { targets, submittedIn: 3, suppressed: false });
const noNoms = () => reg.createType('Option<PalletStakingNominations>', null);
const payeeOf = (v) => reg.createType('Option<RewardDestination>', v);
const prefs = (commission, blocked = false) => reg.createType('PalletStakingValidatorPrefs', { commission, blocked });
const keys = () => reg.createType('Option<NodePolkadexRuntimeSessionKeys>', KEYS);
const noKeys = () => reg.createType('Option<NodePolkadexRuntimeSessionKeys>', null);
const num = (v) => reg.createType('u32', v);

// The chain: tables by key; every multi records the keys it was asked for.
function fakeApi(w = {}) {
    const calls = [];
    const t = { bonded: new Map(), ledger: new Map(), validators: new Map(), size: new Map(), nominators: new Map(), payee: new Map(), nextKeys: new Map(), session: [], ...w };
    const multi = (name, table, empty, fail = false) => async (list) => { calls.push([name, list.map(String)]); if (fail) throw new Error(`${name} failed`); return list.map(k => (table.has(String(k)) ? table.get(String(k)) : empty())); };
    const validators = async () => { throw new Error('single reads are not used'); };
    validators.multi = multi('validators', t.validators, () => prefs(0));
    validators.size = async (s) => { calls.push(['size', [String(s)]]); if (t.sizeFails) throw new Error('size failed'); return num(t.size.get(String(s)) || 0); };
    const api = {
        calls,
        consts: { staking: { historyDepth: num(84), sessionsPerEra: num(6), bondingDuration: num(28) } },
        query: {
            staking: {
                bonded: Object.assign(async () => { throw new Error('single'); }, { multi: multi('bonded', t.bonded, () => optAcc(null), t.bondedFails) }),
                ledger: Object.assign(async () => { throw new Error('single'); }, { multi: multi('ledger', t.ledger, noLedger) }),
                nominators: Object.assign(async () => { throw new Error('single'); }, { multi: multi('nominators', t.nominators, noNoms) }),
                payee: Object.assign(async () => { throw new Error('single'); }, { multi: multi('payee', t.payee, () => payeeOf(null), t.payeeFails) }),
                validators,
                activeEra: async () => ({ isSome: true, unwrap: () => ({ index: num(500) }) }),
                currentEra: async () => ({ isSome: true, unwrap: () => num(500) })
            },
            session: {
                nextKeys: Object.assign(async () => { throw new Error('single'); }, { multi: multi('nextKeys', t.nextKeys, noKeys) }),
                validators: async () => t.session.map(String)
            }
        }
    };
    return api;
}
const asked = (api, name) => api.calls.filter(c => c[0] === name).flatMap(c => c[1]);

describe('S12 D the batched chain read (4.2)', () => {
    function world() {
        return fakeApi({
            bonded: new Map([[A, optAcc(A)], [C, optAcc(C)], [X, optAcc(D)], [P, optAcc(P)]]),
            ledger: new Map([[A, ledgerOf(A, 500n * PDEX, [{ value: 2n * PDEX, era: 520 }, { value: 1n * PDEX, era: 521 }])], [C, ledgerOf(C, 40n * PDEX)], [D, ledgerOf(X, 90n * PDEX)], [P, ledgerOf(P, 7n * PDEX)]]),
            validators: new Map([[A, prefs(50_000_000, true)]]), size: new Map([[A, 6]]),
            nominators: new Map([[C, noms([V1, V2])]]),
            payee: new Map([[A, payeeOf('Staked')], [C, payeeOf({ Account: B })], [X, payeeOf('None')], [P, payeeOf('Stash')]]),
            nextKeys: new Map([[A, keys()]]),
            session: [A]
        });
    }
    test('maps each answer to the right account when B is not bonded: A validator, C nominator, X held through its controller D', async () => {
        const api = world();
        const r = await readStashChain(api, { accounts: [A, B, C, D] });
        assert.deepEqual(r.rows.map(x => [x.stash, x.via, x.kind, x.account]), [[A, 'own', 'validator', A], [C, 'own', 'nominator', C], [X, 'controller', 'inactive', D]]);
        const a = r.rows[0], c = r.rows[1], x = r.rows[2];
        assert.equal(a.chain.bonded, String(500n * PDEX)); assert.equal(a.chain.unlocking, String(3n * PDEX));
        assert.equal(a.chain.validatorEntry, true); assert.equal(a.chain.commission, 50_000_000); assert.equal(a.chain.blocked, true);
        assert.equal(a.chain.inSession, true); assert.equal(a.chain.nextKeys.slice(0, 12), '0x1111111111'); assert.deepEqual(a.chain.payee, { kind: 'staked', account: '' });
        assert.equal(a.controller, A);
        assert.deepEqual(c.chain.targets, [V1, V2]); assert.equal(c.chain.nominatorEntry, true); assert.equal(c.chain.validatorEntry, false);
        assert.deepEqual(c.chain.payee, { kind: 'account', account: B }); assert.equal(c.chain.nextKeys, null);
        assert.equal(x.controller, D); assert.equal(x.chain.bonded, String(90n * PDEX)); assert.deepEqual(x.chain.payee, { kind: 'none', account: '' });
    });
    test('the accounts that are not bonded appear in no per-stash read; only A, C and X are asked for prefs, nominations, payee and keys', async () => {
        const api = world();
        await readStashChain(api, { accounts: [A, B, C, D] });
        for (const name of ['validators', 'nominators', 'payee', 'nextKeys', 'size']) assert.deepEqual(asked(api, name).sort(), [A, C, X].sort(), name);
        assert.ok(!asked(api, 'validators').includes(B));
        assert.deepEqual(asked(api, 'bonded'), [A, B, C, D]);
    });
    test('era and the constants come back with the rows: active and current era, HistoryDepth, sessions per era, bonding duration', async () => {
        const r = await readStashChain(world(), { accounts: [A] });
        assert.deepEqual(r.era, { active: 500, current: 500, start: null });   // no era start in this fake: null (unstaking countdown T11)
        assert.deepEqual(r.consts, { historyDepth: 84, sessionsPerEra: 6, bondingDuration: 28, eraMs: null });   // no babe constants here: null
    });
    // Unstaking countdown (cto-team/plans/2026-11-29-unstaking-countdown.md, T11): the chunks are kept, the era start comes
    // from the ActiveEra value already read, and the era length from the constants (no extra chain read).
    test('countdown T11: chunks per stash, the active era start and eraMs from api.consts, on the 394 codecs', async () => {
        const api = world();
        const START = Date.UTC(2026, 10, 29, 6, 0, 0);
        api.query.staking.activeEra = async () => reg.createType('Option<PalletStakingActiveEraInfo>', { index: 500, start: START });
        api.consts.babe = { epochDuration: reg.createType('u64', 1200), expectedBlockTime: reg.createType('u64', 12000) };
        const before = api.calls.length;
        const r = await readStashChain(api, { accounts: [A] });
        assert.deepEqual(r.rows[0].chain.chunks, [{ value: String(2n * PDEX), era: 520 }, { value: String(1n * PDEX), era: 521 }]);
        assert.equal(r.rows[0].chain.unlocking, String(3n * PDEX), 'the sum stays');
        assert.deepEqual(r.era, { active: 500, current: 500, start: START });
        assert.equal(r.consts.eraMs, 6 * 1200 * 12000);
        assert.deepEqual([...new Set(api.calls.slice(before).map(c => c[0]))].sort(), ['bonded', 'ledger', 'nextKeys', 'nominators', 'payee', 'size', 'validators'], 'no new read');
    });
    test('a proxied stash is a row with its proxies (via proxy); an own stash is not turned into a proxy row; an unbonded proxied account is no row', async () => {
        const api = world();
        const r = await readStashChain(api, { accounts: [A], proxied: [{ stash: P, proxies: [{ type: 'Any', delay: 0 }] }, { stash: A, proxies: [{ type: 'Any', delay: 0 }] }, { stash: B, proxies: [] }] });
        assert.deepEqual(r.rows.map(x => [x.stash, x.via]), [[A, 'own'], [P, 'proxy']]);
        assert.deepEqual(r.rows[1].proxies, [{ type: 'Any', delay: 0 }]);
        assert.ok(!asked(api, 'validators').includes(B));
    });
    test('no accounts: no read at all', async () => {
        const api = world();
        const r = await readStashChain(api, { accounts: [] });
        assert.deepEqual(r.rows, []); assert.equal(api.calls.length, 0);
    });
    test('a Staking.Bonded read that fails fails the whole read: the chain is not reachable, no rows are guessed', async () => {
        await assert.rejects(readStashChain(fakeApi({ bondedFails: true }), { accounts: [A, B] }), /bonded failed/);
    });
    test('one row that cannot be read (bonded, but its ledger is missing) is a failed row; the others are unaffected', async () => {
        const api = fakeApi({ bonded: new Map([[A, optAcc(A)], [C, optAcc(C)]]), ledger: new Map([[A, ledgerOf(A, 5n * PDEX)]]) });
        const r = await readStashChain(api, { accounts: [A, C] });
        assert.deepEqual(r.rows.map(x => [x.stash, x.failed]), [[A, false], [C, true]]);
        assert.equal(r.rows[1].kind, null);
    });
    test('a failed size read leaves validatorEntry unknown (null) and a failed payee read leaves payeeRead false: nothing is guessed', async () => {
        const api = fakeApi({ bonded: new Map([[A, optAcc(A)]]), ledger: new Map([[A, ledgerOf(A, 5n * PDEX)]]), sizeFails: true, payeeFails: true });
        const r = await readStashChain(api, { accounts: [A] });
        assert.equal(r.rows[0].chain.validatorEntry, null);
        assert.equal(r.rows[0].chain.payeeRead, false); assert.equal(r.rows[0].chain.payee, null);
        assert.equal(r.rows[0].kind, 'inactive');
    });
});
