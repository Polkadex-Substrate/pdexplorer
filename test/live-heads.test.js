// Two blocks can compete for one height (nav pages spec 2026-12-24, WP2, "Competing blocks rule"): one row per height, the
// latest head received wins, an indexed row always replaces a live one, and what a replaced block held goes with it. A
// transfer that is still valid is never lost. The rules are lib/merge-rows.js; the last part runs the real
// subscribeNewBlocks of script.js on a node that answers when the test says so.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import * as M from '../lib/merge-rows.js';
import { readRepo, bodyOf } from './helpers/source.js';

const need = (n) => { assert.equal(typeof M[n], 'function', `lib/merge-rows.js does not export ${n}`); return M[n]; };
const live = (number, hash) => ({ number, hash, unconfirmed: true });
const indexed = (number, hash) => ({ number, hash });
const ids = (rows) => rows.map(r => `${r.number}${r.hash}${r.unconfirmed ? '*' : ''}`);
const tx = (hash, block, blockHash, amount = '1 PDEX') => ({ hash, block, blockHash, from: 'A', to: 'B', amount, unconfirmed: true });
const row = (hash, block, amount = '1 PDEX') => ({ hash, block, from: 'A', to: 'B', amount, eventDerived: true });

describe('upsertLiveBlock', () => {
    test('a second head at a height takes the row of the first', () => {
        assert.deepEqual(ids(need('upsertLiveBlock')([live(7, 'a'), live(6, 'x')], live(7, 'b'), 10)), ['7b*', '6x*']);
    });
    test('an indexed row stays when a live head of its height arrives; an indexed row takes the place of a live one', () => {
        assert.deepEqual(ids(need('upsertLiveBlock')([indexed(7, 'a')], live(7, 'b'), 10)), ['7a']);
        assert.deepEqual(ids(M.upsertLiveBlock([live(7, 'a')], indexed(7, 'b'), 10)), ['7b']);
        assert.deepEqual(ids(M.mergeRows({ local: [live(7, 'a'), live(8, 'c')], snapshot: [indexed(7, 'b')], keyOf: b => b.number, rankOf: M.blockRank, cap: 10 })), ['8c*', '7b']);
    });
    test('newest first whatever the order they arrive in, capped, and the list given is not changed', () => {
        const list = [live(9, 'i'), live(8, 'h')];
        assert.deepEqual(ids(need('upsertLiveBlock')(list, live(7, 'g'), 10)), ['9i*', '8h*', '7g*']);
        assert.deepEqual(ids(M.upsertLiveBlock(list, live(10, 'j'), 2)), ['10j*', '9i*']);
        assert.deepEqual(ids(list), ['9i*', '8h*']);
        assert.deepEqual(M.upsertLiveBlock(undefined, live(1, 'a'), 2).length, 1);
        assert.deepEqual(M.upsertLiveBlock(list, { hash: 'z' }, 2), list, 'a block with no height');
    });
});

describe('dropReplacedTxs', () => {
    test('drops the unconfirmed rows of a hash that lost its height, and nothing else', () => {
        const rows = [tx('t1', 7, 'a'), tx('t2', 7, 'b'), tx('t3', 6, 'x'), row('event-1', 7), { ...tx('t4', 7, undefined) }];
        assert.deepEqual(need('dropReplacedTxs')(rows, [live(7, 'b')]).map(t => t.hash), ['t2', 't3', 'event-1', 't4']);
    });
    test('a height that is not in the list says nothing; an unchanged list is the same array', () => {
        const rows = [tx('t1', 7, 'a')];
        assert.equal(need('dropReplacedTxs')(rows, [live(9, 'z'), { number: 7 }]), rows);
        assert.equal(M.dropReplacedTxs(rows, []), rows);
    });
});

describe('addLiveTxs', () => {
    test('an extrinsic of the lost block that is in the new one keeps its row, under the new block', () => {
        const out = need('addLiveTxs')([tx('t1', 7, 'a'), tx('t0', 6, 'x')], [tx('t1', 8, 'b')], 100);
        assert.deepEqual(out.map(t => [t.hash, t.block, t.blockHash]), [['t1', 8, 'b'], ['t0', 6, 'x']]);
    });
    test('a transfer the indexer already has is not listed twice; two equal transfers of one live block are two rows', () => {
        assert.deepEqual(need('addLiveTxs')([row('event-1', 7)], [tx('t1', 7, 'a')], 100).map(t => t.hash), ['event-1']);
        assert.deepEqual(M.addLiveTxs([], [tx('t1', 7, 'a'), tx('t2', 7, 'a')], 100).map(t => t.hash), ['t2', 't1']);
    });
    test('the cap takes the oldest, and no cap (older pages are being loaded) takes nothing', () => {
        const old = Array.from({ length: 5 }, (_, i) => row('event-' + i, 5 - i, `${i} PDEX`));
        assert.deepEqual(need('addLiveTxs')(old, [tx('t', 9, 'a')], 3).map(t => t.hash), ['t', 'event-0', 'event-1']);
        assert.equal(M.addLiveTxs(old, [tx('t', 9, 'a')], Infinity).length, 6);
    });
});

test('latestHeads: only the last head seen at a height is the latest, and old heights are forgotten', () => {
    const h = need('latestHeads')(2);
    h.seen(7, 'a'); h.seen(7, 'b');
    assert.deepEqual([h.isLatest(7, 'a'), h.isLatest(7, 'b'), h.isLatest(8, 'b')], [false, true, false]);
    h.seen(8, 'c'); h.seen(9, 'd');
    assert.deepEqual([h.isLatest(7, 'b'), h.isLatest(8, 'c'), h.isLatest(9, 'd')], [false, true, true]);
});

describe('script.js: heads as the node reports them', () => {
    const SCRIPT = readRepo('script.js', import.meta.url);
    // blocks: { hash: [transfer ids] }. head(n, hash) reports a head; answer(hash) lets the node answer for its block.
    function world(contents, { blocks = [], transactions = [] } = {}) {
        const waiting = {}, drawn = [], heights = [];
        let onHead;
        const ctx = vm.createContext({
            ...M, seenHead: (n) => heights.push(n), console, Promise, Number, Array, Object, Map, Set, String,
            readEventsAt: async () => [1, 2], readBlockTimestamp: () => 1700000000000, extrinsicOutcomes: (_, n) => Array(n).fill('success'),
            getLiveExtrinsicAmountSummary: (ex) => ({ amount: ex.amount || '1 PDEX', to: 'B', method: 'balances.transfer', numericAmount: 1 }),
            sortTransactions() {}, renderBlocks() { drawn.push('blocks'); }, renderTransactions() {}, renderFullTransactions() {}, renderFullBlocks() {}, liveBadge: () => '',
            document: { querySelector: () => ({ style: { display: 'none' } }) }
        });
        vm.runInContext(`let blocks = ${JSON.stringify(blocks)}, fullBlocks = ${JSON.stringify(blocks)}, transactions = ${JSON.stringify(transactions)}, currentTxSort = { field: null }, olderTxRoom = 0; const TX_ROW_CAP = 2000;
            ${bodyOf(SCRIPT, 'subscribeNewBlocks')}; globalThis.go = subscribeNewBlocks; globalThis.state = () => JSON.stringify({ blocks, fullBlocks, transactions });`, ctx);
        const H = (hash) => ({ toHex: () => hash });
        ctx.go({ rpc: { chain: { subscribeNewHeads: (f) => { onHead = f; }, getBlock: (hash) => new Promise(resolve => { waiting[hash] = () => resolve({ block: { header: { hash: H(hash) }, extrinsics: contents[hash].map(id => ({ hash: H(id), isSigned: true, signer: 'A' })) } }); }) } } });
        const settle = () => new Promise(r => setTimeout(r, 5));
        return {
            heights, head: (n, hash) => onHead({ number: { toNumber: () => n }, hash: H(hash) }),
            answer: async (hash) => { waiting[hash](); await settle(); },
            get rows() { const s = JSON.parse(ctx.state()); return { home: ids(s.blocks), full: ids(s.fullBlocks), txs: s.transactions.map(t => `${t.hash}@${t.block}${t.blockHash || ''}`) }; }
        };
    }
    test('every new head is told to the height of the page (the last block of a signed transaction is read from it)', () => {
        const w = world({ a: [], b: [] }); w.head(7, 'a'); w.head(8, 'b');
        assert.deepEqual(w.heights, [7, 8]);
    });
    test('two heads at one height: one row on both lists, and only the transfers of the one that stands', async () => {
        const w = world({ a: ['t1', 't2'], b: ['t2', 't3'] });
        w.head(7, 'a'); await w.answer('a');
        assert.deepEqual(w.rows, { home: ['7a*'], full: ['7a*'], txs: ['t2@7a', 't1@7a'] });
        w.head(7, 'b'); await w.answer('b');
        assert.deepEqual(w.rows, { home: ['7b*'], full: ['7b*'], txs: ['t3@7b', 't2@7b'] }, 't2 is in both blocks and stays');
    });
    test('the answer for the earlier head comes last: the later head still wins', async () => {
        const w = world({ a: ['t1'], b: ['t2'] });
        w.head(7, 'a'); w.head(7, 'b');
        await w.answer('b'); await w.answer('a');
        assert.deepEqual(w.rows, { home: ['7b*'], full: ['7b*'], txs: ['t2@7b'] });
    });
    test('an indexed row is not replaced by a live head, and the head of another block brings no transfers', async () => {
        const w = world({ b: ['t1'] }, { blocks: [indexed(7, 'a')], transactions: [row('event-1', 7)] });
        w.head(7, 'b'); await w.answer('b');
        assert.deepEqual(w.rows, { home: ['7a'], full: ['7a'], txs: ['event-1@7'] });
    });
    test('an extrinsic moves to the next block: one row, under the block it is in now', async () => {
        const w = world({ a: ['t1'], c: ['t1'] });
        w.head(7, 'a'); await w.answer('a');
        w.head(8, 'c'); await w.answer('c');
        assert.deepEqual(w.rows, { home: ['8c*', '7a*'], full: ['8c*', '7a*'], txs: ['t1@8c'] });
    });
    test('a poll that puts an indexed block in the place of a live one drops the transfers of the lost block (Home and Blocks)', () => {
        for (const fn of ['refreshDashboardLists', 'fetchBlocks']) assert.match(bodyOf(SCRIPT, fn), /mergeRows\(\{[\s\S]*rankOf: blockRank[\s\S]*dropReplacedTxs\(transactions, (blocks|fullBlocks)\)/, fn);
    });
});
