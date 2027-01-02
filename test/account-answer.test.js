// The exact balance, the role and the source of the name in the answer of /api/account/:address (lib/account-answer.js),
// and the real handler in server.js around them: what is not at hand is left out, no extra read of the node is made,
// and an extra that fails never costs the answer.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import * as realDb from '../db.js';
import { decodeAddress, encodeAddress } from '@polkadot/util-crypto';
import { registryFromMetadata, loadFixture } from './helpers/extrinsic-builders.js';
import { ME, OTHER, V1 } from './helpers/payout-events.js';
import { readRepo, bodyOf } from './helpers/source.js';
import { cursorPage } from '../lib/tx-paging.js';
import { describeAccountLocks } from '../lib/balance-locks.js';
import { createIdentityCache, createIdentityResolver } from '../lib/identity-cache.js';
import { getOnChainIdentity } from '../lib/identity.js';
import { accountExtras } from '../lib/account-answer.js';
import { accountModel } from '../lib/account-page-model.js';

const SERVER = readRepo('server.js', import.meta.url);
const PDEX = 10n ** 12n, ED = PDEX;
const registry = registryFromMetadata(loadFixture('metadata-testnet-393.json').metadata);
const at88 = (a) => encodeAddress(decodeAddress(a), 88);
const ACCOUNT = at88(ME);
// The account of the design: what its four figures are cut from.
const REAL = { free: 279758461234567n, reserved: 17357052891234567n, frozen: 15000n * PDEX };
const REAL_BALANCE = { total: '17636811352469134', free: '279758461234567', reserved: '17357052891234567', locked: '15000000000000000', transferable: '278758461234567' };
const accountInfo = (data) => registry.createType('FrameSystemAccountInfo', { data });
// An account of an older runtime: two lock figures, not one.
const older = (free, reserved, miscFrozen, feeFrozen) => ({ free, reserved, miscFrozen, feeFrozen });

const gone = (x) => new Error('not here: ' + x);
function world({ data = accountInfo(REAL).data, ed = ED, identity = null, identityFails = false, roles = {}, validators = { validators: [], lastSync: 0 }, dbFails = false, given = [], account, store = null, out = console } = {}) {
    const calls = [];
    const read = (name, answer) => async (...args) => { calls.push(name); return answer(...args); };
    const none = { isSome: false, toHuman: () => null };
    const api = {
        consts: { balances: ed === null ? {} : { existentialDeposit: { toString: () => String(ed) } } },
        query: {
            system: { account: account || read('system.account', () => ({ data })) },
            identity: {
                superOf: read('identity.superOf', () => { if (identityFails) throw gone('identity'); return none; }),
                identityOf: read('identity.identityOf', () => (identity ? { isSome: true, toHuman: () => ({ judgements: [], info: { display: { Raw: identity } } }) } : none))
            }
        }
    };
    const handlers = {};
    const overrides = new Map(given);
    const cache = createIdentityCache();
    const start = SERVER.indexOf("\napp.get('/api/account/:address', ") + 1;
    const line = (s) => { const i = SERVER.indexOf(s); assert.ok(i >= 0, 'server.js has no line ' + s); return SERVER.slice(i, SERVER.indexOf('\n', i)); };
    const optional = (name) => { try { return bodyOf(SERVER, name); } catch { return ''; } };
    const ctx = {
        app: { get: (p, fn) => { handlers[p] = fn; } }, requireRpc: () => true, globalApi: api, decodeAddress, encodeAddress, chainSS58: 88, cursorPage, LINKS_STATE: 'links', console: out, accountExtras,
        serverError: (res, err) => { res.failed = err; },
        db: {
            getHolderRank: () => { if (dbFails) throw gone('db'); return 221; }, getTransactionsByAddress: () => [], getEventsByAddress: () => [],
            countTransactionsByAddress: () => 0, countEventsByAddress: () => 0, getSyncState: () => ({ complete: true, backfillComplete: true, status: 'Synced' }),
            getValidators: () => { if (dbFails) throw gone('db'); return validators; }, ...store
        },
        identityCache: cache, DISPLAY_NAME_OVERRIDES: overrides,
        identityResolver: createIdentityResolver({ cache, overrides, readChain: (a, address, hooks) => getOnChainIdentity(a, address, hooks) })
    };
    vm.createContext(ctx);
    vm.runInContext([bodyOf(SERVER, 'isValidAddress'), bodyOf(SERVER, 'normalizeAddress'), bodyOf(SERVER, 'formatPDEX'), bodyOf(SERVER, 'cacheShort'), 'async ' + bodyOf(SERVER, 'getIdentity'),
        bodyOf(SERVER, 'gateAddressParams'), bodyOf(SERVER, 'gateAccountAddress'), line('const ACCOUNT_PAGE ='), SERVER.slice(SERVER.indexOf('const ACCOUNT_LISTS = {'), SERVER.indexOf('\n};', SERVER.indexOf('const ACCOUNT_LISTS = {')) + 3),
        line('const ROLE_RETRY_MS'), optional('roleAtHand'), optional('stakingRoleAtHand'), SERVER.slice(start, SERVER.indexOf('\n});', start) + 4), 'globalThis.__seen = roleSeen;'].join('\n'), ctx);
    for (const [key, value] of Object.entries(roles)) ctx.__seen.set(key, value);
    return {
        calls, ctx,
        get: async (address = ACCOUNT) => {
            const res = { headers: {}, set(k, v) { res.headers[k] = v; return res; }, status(s) { res.code = s; return res; }, json(b) { res.body = JSON.parse(JSON.stringify(b)); return res; } };
            await handlers['/api/account/:address']({ params: { address }, query: {}, path: '/' }, res);
            if (res.failed) throw res.failed;
            return res.body;
        }
    };
}
const kept = (value, ms = 60000) => ({ value, until: Date.now() + ms });
const ROLES = (intent, seats, nominates) => ({ ['staking.validators ' + ACCOUNT]: intent, 'session.validators': seats, ['staking.nominators ' + ACCOUNT]: nominates });

describe('the exact balance', () => {
    test('the account of the design: five planck strings beside the numbers that were there', async () => {
        const a = await world().get();
        assert.deepEqual(a.balance, REAL_BALANCE);
        assert.deepEqual([a.balanceTotal, a.balanceFree, a.balanceReserved, a.balanceFrozen], [17636.811352469133, 279.758461234567, 17357.052891234566, 15000]);
        assert.equal(a.roles, 'User');
    });
    test('digit for digit what /locks says, whatever the account holds', async () => {
        const cases = [[0n, 0n, 0n], [1n, 0n, 0n], [0n, 5n * PDEX, 0n], [ED, 0n, 0n], [5n * PDEX, 0n, 5n * PDEX], [7n * PDEX, 3n * PDEX, 9n * PDEX], [12345678901234567890123n, 9007199254740993n, 99999999999999n], [2n ** 100n + 1n, 2n ** 99n + 3n, 2n ** 98n + 7n]];
        for (const [free, reserved, frozen] of cases) {
            const { balance } = await world({ data: accountInfo({ free, reserved, frozen }).data }).get();
            const locks = JSON.parse(JSON.stringify(describeAccountLocks({ free: String(free), reserved: String(reserved), frozen: String(frozen), ed: String(ED) }))).balance;
            for (const k of ['total', 'free', 'reserved', 'locked', 'transferable']) assert.equal(balance[k], locks[k], `${k} of ${free}, ${reserved}, ${frozen}`);
            assert.equal(BigInt(balance.total), BigInt(balance.free) + BigInt(balance.reserved));
        }
    });
    test('an older runtime: the larger of its two lock figures', async () => {
        assert.equal((await world({ data: older(9n * PDEX, 0n, 2n * PDEX, 4n * PDEX) }).get()).balance.locked, String(4n * PDEX));
    });
    test('a part that cannot be read: no balance, never a zero in its place, and the rest of the answer comes', async () => {
        for (const over of [{ ed: null }, { data: { free: 1n, reserved: 0n } }, { data: { free: 1n, reserved: 0n, miscFrozen: 0n } }, { data: { free: 1n, reserved: 0n, frozen: 'x' } }, { ed: -1n }]) {
            const a = await world(over).get();
            assert.ok(!('balance' in a), JSON.stringify(a.balance));
            assert.equal(a.account, ACCOUNT);
        }
    });
});

describe('the role, from what the server already holds', () => {
    const role = async (over) => { const a = await world(over).get(); return [a.isValidator, a.isNominator, 'isValidator' in a, 'isNominator' in a]; };
    test('read for another page within the last minute: it is said', async () => {
        assert.deepEqual(await role({ roles: ROLES(kept(false), kept(new Set()), kept(true)) }), [false, true, true, true]);
        assert.deepEqual(await role({ roles: ROLES(kept(true), kept(new Set()), kept(false)) }), [true, false, true, true], 'waits for a seat');
        assert.deepEqual(await role({ roles: ROLES(kept(false), kept(new Set([ACCOUNT])), kept(false)) }), [true, false, true, true], 'has a seat');
    });
    test('never read, a read that failed, one that runs, one that is too old: left out', async () => {
        const nothing = [undefined, undefined, false, false];
        assert.deepEqual(await role(), nothing);
        assert.deepEqual(await role({ roles: ROLES(kept(null), kept(null), kept(null)) }), nothing);
        assert.deepEqual(await role({ roles: ROLES({ pending: new Promise(() => {}) }, { pending: new Promise(() => {}) }, { pending: new Promise(() => {}) }) }), nothing);
        assert.deepEqual(await role({ roles: ROLES(kept(true, -1), kept(new Set([ACCOUNT]), -1), kept(true, -1)) }), nothing);
    });
    test('half of it: no seat alone does not say "not a validator"', async () => {
        assert.deepEqual(await role({ roles: { 'session.validators': kept(new Set()) } }), [undefined, undefined, false, false]);
        assert.deepEqual(await role({ roles: ROLES(kept(false), kept(null), kept(null)) }), [undefined, undefined, false, false], 'not standing, but the seats were not read');
        assert.deepEqual(await role({ roles: { 'session.validators': kept(new Set([ACCOUNT])) } }), [true, undefined, true, false]);
    });
    test('the stored list of validators says yes while it is fresh, and never says no', async () => {
        const listed = (address, age) => ({ validators: { validators: [{ address: at88(V1) }, { address }], lastSync: Date.now() - age } });
        assert.deepEqual(await role(listed(ACCOUNT, 60 * 60 * 1000)), [true, undefined, true, false]);
        assert.deepEqual(await role(listed(ACCOUNT, 3 * 60 * 60 * 1000)), [undefined, undefined, false, false]);
        assert.deepEqual(await role(listed(at88(OTHER), 0)), [undefined, undefined, false, false]);
        assert.equal((await role({ ...listed(ACCOUNT, 0), roles: ROLES(kept(false), kept(new Set()), kept(false)) }))[0], false, 'what the chain said a moment ago counts more');
    });
});

describe('where the name comes from', () => {
    const name = async (over) => { const a = await world(over).get(); return [a.display, a.nameSource]; };
    test('the chain, the explorer, nobody, or not known', async () => {
        assert.deepEqual(await name({ identity: 'Bob' }), ['Bob', 'chain']);
        assert.deepEqual(await name(), ['Unknown', 'none']);
        assert.deepEqual(await name({ given: [[ACCOUNT, 'Some Treasury']] }), ['Some Treasury', 'explorer']);
        assert.deepEqual(await name({ identity: 'Bob', given: [[ACCOUNT, 'Some Treasury']] }), ['Bob', 'chain']);
        assert.deepEqual(await name({ identityFails: true }), ['Unknown', undefined]);
        assert.deepEqual(await name({ identityFails: true, given: [[ACCOUNT, 'Some Treasury']] }), ['Some Treasury', 'explorer']);
    });
});

describe('the handler', () => {
    test('the same reads of the node as before: the account and its identity', async () => {
        const w = world({ identity: 'Bob', roles: ROLES(kept(true), kept(new Set()), kept(false)) });
        await w.get();
        assert.deepEqual(w.calls, ['system.account', 'identity.superOf', 'identity.identityOf']);
        w.calls.length = 0;
        await w.get();
        assert.deepEqual(w.calls, ['system.account'], 'the identity is cached');
    });
    test('everything that was in the answer is still there, and the fields stand beside it', async () => {
        const a = await world({ identity: 'Bob', roles: ROLES(kept(true), kept(new Set()), kept(false)) }).get();
        for (const k of ['account', 'display', 'balanceTotal', 'balanceFree', 'balanceReserved', 'balanceFrozen', 'roles', 'rank', 'transactions', 'events', 'provenance', 'index', 'status']) assert.ok(k in a, k);
        for (const k of ['balance', 'isValidator', 'isNominator', 'nameSource']) assert.ok(k in a, k);
        assert.ok(!('nameJudgement' in a), 'the identity cache keeps no judgement, so the answer claims none');
    });
    test('the store fails, or the node goes away while the answer is made: the balances still come', async () => {
        const a = await world({ dbFails: true }).get();
        assert.deepEqual(a.balance, REAL_BALANCE);
        assert.ok(!('isValidator' in a));
        let w;
        w = world({ account: async () => { w.ctx.globalApi = null; return accountInfo(REAL); } });
        const b = await w.get();
        assert.equal(b.balanceReserved, 17357.052891234566);
        assert.ok(!('balance' in b), 'without the minimum balance nobody can say what is transferable');
    });
    test('an address of another network: the answer is about the Polkadex form, and the model says so', async () => {
        const a = await world().get(ME);
        assert.equal(a.account, ACCOUNT);
        const m = accountModel(a, { asked: ME });
        assert.equal(m.address, ACCOUNT);
        assert.match(m.corrected.text, new RegExp(`On Polkadex this account is written ${ACCOUNT}`));
        assert.equal(accountModel(a, { asked: ACCOUNT }).corrected, null);
    });
    test('the answer and the model: the four figures of the design', async () => {
        assert.deepEqual(accountModel(await world().get()).balance.tiles.map(t => t.figure.short), ['17,636.8113', '278.7584', '15,000', '17,357.0528']);
    });
});

describe('the documents', () => {
    test('each place that lists the routes names the new fields', () => {
        for (const f of ['lib/api-reference.js', 'README.md', 'public/llms.txt']) {
            const src = readRepo(f, import.meta.url), at = src.search(/\/api\/account\/:address(?:', summary|` -|` \u2014| -| \u2014)/), entry = src.slice(at, src.indexOf('/api/account/:address/locks', at));
            for (const k of ['balance', 'transferable', 'planck', 'isValidator', 'isNominator', 'nameSource']) assert.ok(entry.includes(k), `${f}: ${k}`);
        }
    });
});

// Over a real database file: a stand-in accepts a list asked for without its size, the database does not.
describe('the activity of the account', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdex-account-answer-'));
    after(() => fs.rmSync(dir, { recursive: true, force: true }));
    realDb.initDb(dir, true, { awaitMigrator: false });
    const FEW = at88(OTHER), rows = (n, who, from) => Array.from({ length: n }, (_, i) => ({ hash: `${who}-${i}`, from: who, to: 'esThird', block: from + i, eventIndex: 1, section: 'balances', method: 'Transfer', signerAddress: who }));
    for (const r of [rows(250, ACCOUNT, 1000), rows(3, FEW, 5000)]) { realDb.insertTransactions(r); realDb.insertEvents(r); }
    const { getTransactionsByAddress, getEventsByAddress, countTransactionsByAddress, countEventsByAddress } = realDb;
    const store = { getTransactionsByAddress, getEventsByAddress, countTransactionsByAddress, countEventsByAddress };
    const shape = (a) => [a.transactions.length, a.events.length, a.index.totals, !!a.index.next.transactions, !!a.index.next.events];

    test('the first page of transfers and events, how many there are, and where the next page starts', async () => {
        const a = await world({ store }).get();
        assert.deepEqual(shape(a), [200, 200, { transactions: 250, events: 250 }, true, true]);
        assert.deepEqual([a.transactions[0].block, a.events[0].block, a.index.truncated], [1249, 1249, true]);
        assert.deepEqual(shape(await world({ store }).get(FEW)), [3, 3, { transactions: 3, events: 3 }, false, false]);
    });
    test('lists that cannot be read: the balance still comes, no count is made up, and the log says why, without the address', async () => {
        const said = [];
        const a = await world({ store: { ...store, getEventsByAddress: () => { throw new Error('database is locked'); } }, out: { ...console, error: (...x) => said.push(x.join(' ')) } }).get();
        assert.deepEqual([a.balance, a.index.totals], [REAL_BALANCE, { transactions: null, events: null }]);
        assert.equal(said.length, 1);
        assert.match(said[0], /\/api\/account.*database is locked/);
        assert.ok(!said[0].includes(ACCOUNT));
    });
});
