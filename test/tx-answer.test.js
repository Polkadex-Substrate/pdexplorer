// The fields finalized, errors and names of /api/extrinsic/:block/:txHash
// (lib/tx-answer.js), and the real handler in server.js around them: what is not
// at hand is left out, and no field costs a call to the node.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { finalityOf, errorsOf, addressesIn, namesOf, answerExtras, FINALIZED_KEY, VERIFIED_KEY, FINALIZED_FRESH_MS, NAMES_MAX } from '../lib/tx-answer.js';
import { createIdentityCache } from '../lib/identity-cache.js';
import { callToTree, eventToTree } from '../lib/call-tree.js';
import { txModel } from '../lib/tx-page-model.js';
import { readRepo, bodyOf } from './helpers/source.js';
import { registry, ex, event, moduleError, moved, ran, itemFailed, stopped, proxied, multisigRan, eventsOf, ALICE, BOB, CAROL, TREASURY, PDEX, HASH } from './helpers/tx-answers.js';

const NOW = 1_000_000_000;
const at = (value, age = 0) => ({ value, updatedAt: NOW - age });

describe('finalized', () => {
    const of = (over) => finalityOf({ block: 100, blockHash: '0xaa', finalized: at(120), verified: at(120), storedHash: '0xaa', now: NOW, ...over });
    test('true: compared with the finalized chain, and it is this block', () => {
        assert.equal(of({}), true);
        assert.equal(of({ finalized: null, verified: at(100, 1e9) }), true, 'what is final stays final, however old the mark');
    });
    test('a replaced block that a link names by its hash is never called final', () => {
        assert.equal(of({ storedHash: '0xbb' }), undefined);
        assert.equal(of({ storedHash: undefined }), undefined);
    });
    test('false only above a height read a moment ago', () => {
        const above = (age) => of({ block: 121, finalized: at(120, age) });
        assert.equal(above(0), false);
        assert.equal(above(FINALIZED_FRESH_MS), false);
        assert.equal(above(FINALIZED_FRESH_MS + 1), undefined);
        assert.equal(above(-1), undefined, 'a clock that went back');
    });
    test('nothing is said between the two marks, or without them', () => {
        assert.equal(of({ block: 119, verified: at(110) }), undefined);
        assert.equal(of({ block: 120, verified: at(110) }), undefined, 'the finalized block itself is not "not final"');
        assert.equal(of({ finalized: null, verified: null }), undefined);
        assert.equal(of({ block: null }), undefined);
    });
});

describe('errors', () => {
    test('each failure with its place, the name on the chain and the first sentence of its documentation', () => {
        const bad = moduleError('balances', 'InsufficientBalance');
        const events = [stopped(1, bad), itemFailed({ Token: 'FundsUnavailable' }), proxied({ Err: { Arithmetic: 'Overflow' } }), multisigRan({ Err: bad }),
            event('council', 'Executed', '0x' + '11'.repeat(32), { Err: 'BadOrigin' }), event('technicalCommittee', 'MemberExecuted', '0x' + '11'.repeat(32), { Err: bad }), event('system', 'ExtrinsicFailed', bad, {})];
        const docs = 'Balance too low to send value.';
        assert.deepEqual(errorsOf(events), [
            { at: 0, event: 'utility.BatchInterrupted', error: 'balances.InsufficientBalance', docs },
            { at: 1, event: 'utility.ItemFailed', error: 'token.FundsUnavailable' },
            { at: 2, event: 'proxy.ProxyExecuted', error: 'arithmetic.Overflow' },
            { at: 3, event: 'multisig.MultisigExecuted', error: 'balances.InsufficientBalance', docs },
            { at: 4, event: 'council.Executed', error: 'system.BadOrigin' },
            { at: 5, event: 'technicalCommittee.MemberExecuted', error: 'balances.InsufficientBalance', docs },
            { at: 6, event: 'system.ExtrinsicFailed', error: 'balances.InsufficientBalance', docs }
        ]);
    });
    test('none when nothing failed, and none for an error the metadata does not name', () => {
        assert.equal(errorsOf([proxied(), ran(), moved(ALICE, BOB, 1n), event('utility', 'IfElseFallbackCalled', 'BadOrigin')]), undefined);
        assert.equal(errorsOf([event('system', 'ExtrinsicFailed', { Module: { index: 250, error: '0x00000000' } }, {})]), undefined);
    });
});

describe('names', () => {
    test('only names of the chain that the cache holds, for addresses in the answer', () => {
        const cache = createIdentityCache();
        cache.set(ALICE, 'Alice <b>'); cache.set(BOB, 'Unknown'); cache.set(CAROL, 'Label of the site', { negative: true }); cache.set(TREASURY, 'Not in this answer');
        const call = callToTree(registry.createType('Call', ex.utility.batch([ex.balances.transferKeepAlive(BOB, 1n), ex.balances.transferKeepAlive(CAROL, 1n)]).toHex()));
        const list = addressesIn([call, eventToTree(moved(ALICE, BOB, 1n))]);
        assert.deepEqual(list, [BOB, CAROL, ALICE]);
        assert.deepEqual(namesOf(list, (a) => cache.getEntry(a)), { [ALICE]: 'Alice <b>' });
        assert.equal(namesOf([BOB], (a) => cache.getEntry(a)), undefined);
    });
    test('has a limit', () => {
        const trees = Array.from({ length: NAMES_MAX + 20 }, (_, i) => ({ args: [{ node: { k: 'acct', v: `a${i}` } }] }));
        let asked = 0;
        assert.equal(Object.keys(namesOf(addressesIn(trees), (a) => { asked++; return { status: 'found', value: a }; })).length, NAMES_MAX);
        assert.equal(asked, NAMES_MAX);
    });
});

test('a part that throws is left out, and the others stay', () => {
    const boom = () => { throw new Error('locked'); };
    const got = answerExtras({ block: 1, blockHash: '0xaa', from: ALICE, call: null, eventTrees: [], events: [] }, { kv: boom, hashAt: boom, cached: () => ({ status: 'found', value: 'A' }), now: () => NOW });
    assert.deepEqual(got, { names: { [ALICE]: 'A' } });
});

describe('the handler of /api/extrinsic/:block/:txHash', () => {
    const SERVER = readRepo('server.js', import.meta.url);
    const start = SERVER.indexOf("\napp.get('/api/extrinsic/:block/:txHash'") + 1;
    const source = SERVER.slice(start, SERVER.indexOf('\n});', start) + 4);
    // call, events: of the chain. Everything that reads the node is counted.
    async function get({ call, events, signer = ALICE, kv = {}, stored = '0xaa', names = {} }) {
        const calls = [];
        let handler;
        const block = { block: { header: {}, extrinsics: [] } };
        const extrinsic = { method: registry.createType('Call', call.toHex()), isSigned: !!signer, signer, toHuman: () => ({ nonce: '7' }) };
        const ctx = {
            app: { get: (_, fn) => { handler = fn; } }, requireRpc: () => true, serverError: (res, err) => { throw err; }, normalizeExtrinsicHash: (h) => h,
            findExtrinsicInBlock: async () => { calls.push('block'); return { extIndex: 2, targetExt: extrinsic, signedBlock: block, blockHash: '0xaa', blockNumber: 100 }; },
            getEventsAtBlock: async () => { calls.push('events'); return events.map(e => ({ event: e, phase: { isApplyExtrinsic: true, asApplyExtrinsic: { toNumber: () => 2 } }, toHuman: () => ({ event: e.toHuman() }) })); },
            getBlockTimestamp: () => 5, getExtrinsicAmountSummary: () => ({ to: BOB, amount: '1 PDEX' }), callToTree, eventToTree,
            assetMetaFor: async () => undefined, answerExtras, identityCache: { getEntry: (a) => (names[a] ? { status: 'found', value: names[a] } : undefined) },
            db: { getKv: (k) => kv[k] || null, getBlockHashesRange: (a) => (stored ? [{ number: a, hash: stored }] : []) }
        };
        vm.createContext(ctx);
        vm.runInContext(`${bodyOf(SERVER, 'cacheShort')}\n${bodyOf(SERVER, 'getExtrinsicStatus')}\n${source}`, ctx);
        const res = { headers: {}, set(k, v) { res.headers[k] = v; return res; }, status() { return res; }, json(b) { res.body = JSON.parse(JSON.stringify(b)); } };
        await handler({ params: { block: '100', txHash: HASH } }, res);
        return { ...res, calls };
    }
    const call = ex.balances.transferKeepAlive(BOB, PDEX);
    test('a failed transfer: the three fields, all earlier ones, and only the two reads it always made', async () => {
        const r = await get({ call, events: eventsOf([], { error: moduleError('balances', 'InsufficientBalance') }), names: { [BOB]: 'Bob' }, kv: { [VERIFIED_KEY]: { value: 100 } } });
        assert.deepEqual(Object.keys(r.body), ['hash', 'block', 'correctedFrom', 'time', 'event', 'from', 'to', 'amount', 'status', 'extrinsic', 'events', 'finalized', 'errors', 'names', 'call', 'eventTrees']);
        assert.equal(r.body.finalized, true);
        assert.equal(r.body.eventTrees[r.body.errors[0].at].method, 'ExtrinsicFailed');
        assert.deepEqual(r.body.names, { [BOB]: 'Bob' });
        assert.deepEqual(r.calls, ['block', 'events']);
        const m = txModel(r.body);
        assert.deepEqual([m.title, m.panel.chainError, m.rows.find(x => x.id === 'to').value.name], ['Transfer of 1 PDEX failed', 'balances.InsufficientBalance', 'Bob']);
    });
    test('nothing at hand: none of the three fields, and the answer comes all the same', async () => {
        const r = await get({ call, events: eventsOf([moved(ALICE, BOB, PDEX)]), stored: null });
        for (const k of ['finalized', 'errors', 'names']) assert.ok(!(k in r.body), k);
        assert.equal(r.body.status, 'success');
    });
    test('not final yet is never cached; final keeps the short caching', async () => {
        const events = eventsOf([moved(ALICE, BOB, PDEX)]);
        const young = await get({ call, events, kv: { [FINALIZED_KEY]: { value: 99, updatedAt: Date.now() } } });
        assert.deepEqual([young.body.finalized, young.headers['Cache-Control']], [false, 'no-store']);
        const final = await get({ call, events, kv: { [VERIFIED_KEY]: { value: 100 } } });
        assert.match(final.headers['Cache-Control'], /^public, max-age=5,/);
    });
    test('the sweep that reads the finalized head anyway stores it for every worker', () => {
        const sweep = bodyOf(SERVER, 'reorgSweep');
        assert.ok(sweep.includes('db.setKv(FINALIZED_KEY, { value: finalizedNumber, updatedAt: Date.now() })'));
        assert.equal(sweep.match(/getFinalizedHead/g).length, 1);
    });
});
