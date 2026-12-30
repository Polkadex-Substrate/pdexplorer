// The fee and the deposits in the question before signing: read after it opened, never in the way of an answer.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import * as q from '../lib/sign-question.js';
const money = await import('../lib/sign-question-money.js').catch(() => ({}));

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
const late = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const P = 10n ** 12n, READING = 'Network fee: estimating', UNREAD = 'Network fee could not be read. Your wallet shows it before you approve.';
function world(over = {}) {
    const doc = new Window().document, w = { doc, node: { id: 1 }, estimates: [], session: 'r1', page: 0 };
    w.ask = q.createSignQuestion({ doc, page: () => w.page, wallet: () => w.session, notice() {}, api: () => w.node,
        estimate: (node, tx, who, o) => { const x = late(); w.estimates.push({ node, tx, who, o, ...x }); return x.promise; }, ...over });
    w.lines = () => Array.from(doc.querySelectorAll('[role="alertdialog"] p'), (p) => p.textContent);
    w.last = () => w.lines().at(-1);
    w.press = async (which) => { doc.querySelector(`[data-confirm="${which}"]`).click(); await flush(); };
    return w;
}
const Q = { title: 'T?', confirmLabel: 'Go', lines: ['One.'] };
const opts = { fee: () => ({ tx: 1 }), payer: 'me' };

describe('the fee line', () => {
    test('the question is there at once; the line reads, then fills in, politely, and moves no focus', async () => {
        const w = world(), answer = w.ask(Q, opts);
        assert.deepEqual(w.lines(), ['One.', READING]);
        await flush();
        assert.deepEqual([w.estimates[0].tx, w.estimates[0].who], [{ tx: 1 }, 'me']);
        const p = Array.from(w.doc.querySelectorAll('[role="alertdialog"] p')).at(-1), focus = w.doc.activeElement;
        assert.equal(p.getAttribute('aria-live'), 'polite');
        w.estimates[0].resolve({ status: 'ok', fee: 2_100_000_000n }); await flush();
        assert.equal(p.textContent, 'Network fee: about 0.0021 PDEX');
        assert.equal(w.doc.activeElement, focus);
        await w.press('confirm'); assert.equal(await answer, true);
    });
    test('unread, thrown, no connection, a builder that throws, a changed connection: the same words as in Stake', async () => {
        for (const end of [(w) => w.estimates[0].resolve({ status: 'unknown' }), (w) => w.estimates[0].resolve(Promise.reject(new Error('x'))), (w) => { w.node = { id: 2 }; w.estimates[0].resolve({ status: 'ok', fee: 1n }); }]) {
            const w = world(); w.ask(Q, opts); await flush(); end(w); await flush();
            assert.equal(w.last(), UNREAD);
        }
        const a = world(); a.node = null; a.ask(Q, opts); await flush(); assert.equal(a.last(), UNREAD);
        const b = world(); b.ask(Q, { ...opts, fee() { throw new Error('no pallet'); } }); await flush(); assert.equal(b.last(), UNREAD);
    });
    test('too little PDEX: the words of the fee check, and the buttons still work', async () => {
        const w = world(), answer = w.ask(Q, opts); await flush();
        w.estimates[0].resolve({ status: 'short', fee: 1n, text: 'Not enough PDEX.', fundAddress: 'me' }); await flush();
        assert.equal(w.last(), 'Not enough PDEX.');
        await w.press('confirm'); assert.equal(await answer, true);
    });
    test('it never ends: a time limit; and the answer is not waited for', async () => {
        const w = world({ timeoutMs: 5 }); w.ask(Q, opts);
        await new Promise((r) => setTimeout(r, 30)); await flush();
        assert.equal(w.last(), UNREAD);
        const x = world(), answer = x.ask(Q, opts); await x.press('confirm');
        assert.equal(await answer, true);
    });
    test('a late answer writes into no other question', async () => {
        const w = world(); w.ask(Q, opts); await flush(); await w.press('cancel');
        w.ask({ ...Q, lines: ['Two.'] }, opts); await flush();
        w.estimates[0].resolve({ status: 'ok', fee: P }); await flush();
        assert.deepEqual(w.lines(), ['Two.', READING]);
    });
    test('a multisig: who pays, no figure, nothing asked', async () => {
        const w = world({ multisig: (a) => a === 'me' }); w.ask(Q, opts); await flush();
        assert.deepEqual([w.last(), w.estimates.length], ['The signer pays the fee and any refundable multisig deposit.', 0]);
    });
    test('a line read from the chain: today\'s words until it is known, and when it is not', async () => {
        for (const [read, want] of [[async () => 'Known.', 'Known.'], [async () => null, 'Today.'], [async () => { throw new Error('x'); }, 'Today.']]) {
            const w = world(); w.ask({ ...Q, lines: [{ text: 'Today.', read }] }, opts);
            assert.equal(w.lines()[0], 'Today.');
            await flush(); assert.equal(w.lines()[0], want);
        }
    });
});

describe('the deposits', () => {
    const some = (v) => ({ isSome: true, unwrap: () => v }), none = { isSome: false };
    const api = (reg, subs) => ({ query: { identity: { identityOf: async () => reg, subsOf: async () => subs } } });
    const line = async (reg, subs) => { const l = q.clearIdentityQuestion({ address: 'me' }).lines[1]; assert.equal(l.text, 'Your identity deposit and any sub-account deposits are returned in the same transaction.'); return l.read(api(reg, subs)); };
    test('clear identity: both figures from the chain, or nothing', async () => {
        const reg = { deposit: 20n * P, judgements: [[0, { isFeePaid: false }]] };
        assert.equal(await line(some(reg), [0n, []]), '20 PDEX is returned in the same transaction: your identity deposit.');
        assert.equal(await line(some([reg, null]), [5n * P, ['a']]), '25 PDEX is returned in the same transaction: your identity deposit of 20 PDEX and 5 PDEX for your sub-accounts.');
        assert.equal(await line(none, [0n, []]), null);
        assert.equal(await line(some({ deposit: P, judgements: [[0, { isFeePaid: true }]] }), [0n, []]), null, 'a paid judgement comes back too: no figure');
    });
    test('remove proxy: read from the chain when the question opens; a figure only when the stored deposit is the expected one', async () => {
        const LINE = 'The deposit for this proxy is returned.', asked = [];
        const chain = (n, stored, consts = { proxy: { proxyDepositBase: 20n * P, proxyDepositFactor: 3n * P } }) => ({ consts,
            query: { proxy: { proxies: async (who) => { asked.push(who); return [Array(n).fill({}), stored]; } } } });
        const line = q.removeProxyQuestion({ address: 'a', type: 'Staking', delay: 0, owner: 'me' }).lines[1];
        assert.equal(line.text, LINE);
        assert.equal(await line.read(chain(1, 23n * P)), '23 PDEX of your proxy deposit is returned in the same transaction.');
        assert.equal(await line.read(chain(3, 29n * P)), '3 PDEX of your proxy deposit is returned in the same transaction.');
        assert.deepEqual(asked, ['me', 'me']);
        for (const bad of [chain(3, 28n * P), chain(0, 0n), chain(1, undefined), chain(1, '1.5'), chain(1, 23n * P, {})]) assert.equal(await line.read(bad), null);
        assert.equal(q.removeProxyQuestion({ address: 'a', type: 'Staking', delay: 0 }).lines[1], LINE);
    });
});

describe('how a motion closes', () => {
    const m = (ayes, nays, end = 100) => ({ ayes: 'abcdefg'.slice(0, ayes).split(''), nays: 'hijklmn'.slice(0, nays).split(''), threshold: 4, end });
    const SEATS = 'abhijkl'.split('');   // the live reads: the seats and the prime member are addresses
    const o = (motion, { prime = null, currentBlock = 50, members = SEATS, same } = {}) => money.motionOutcome({ motion, members, prime, same, currentBlock });
    test('decided by the votes, whatever the block', () => {
        assert.equal(o(m(4, 0)), 'passed');
        assert.equal(o(m(0, 4)), 'failed');
        assert.equal(o(m(3, 3)), null);
    });
    test('after the end the prime member\'s Aye counts for who did not vote; no majority and no such Aye fails', () => {
        assert.equal(o(m(2, 1), { prime: 'a', currentBlock: 100 }), 'passed');
        assert.equal(o(m(2, 1), { prime: 'h', currentBlock: 100 }), 'failed');
        assert.equal(o(m(2, 1), { prime: 'l', currentBlock: 100 }), 'failed');
        assert.equal(o(m(2, 1), { currentBlock: 100 }), 'failed');
        assert.equal(o(m(2, 1), { prime: 'a', currentBlock: 99 }), null);
        assert.equal(o({ ...m(4, 0), threshold: 5 }, { currentBlock: 100 }), null, 'a majority short of the threshold depends on the runtime');
    });
    test('prime unknown, no seats, or no votes read: not sure', () => {
        assert.equal(money.motionOutcome({ motion: m(2, 1), members: SEATS, currentBlock: 100 }), null);
        assert.equal(money.motionOutcome({ motion: m(4, 0), members: SEATS, currentBlock: 100 }), 'passed', 'decided by the votes alone');
        assert.equal(o(m(4, 0), { members: [] }), null);
        assert.equal(o({ threshold: 4 }), null);
        assert.equal(o(null), null);
    });
    test('the prime member is the same account in another address form', () => {
        assert.equal(o(m(2, 1), { prime: 'A', same: (x, y) => x.toLowerCase() === y.toLowerCase(), currentBlock: 100 }), 'passed');
    });
    test('the words', () => {
        const l = (x) => q.motionCloseQuestion({ body: 'council', idx: 1, ...x }).lines;
        assert.deepEqual(l({ outcome: 'passed' }).slice(1), ['It passed. The proposed call runs at once and you pay the fee for running it.']);
        assert.deepEqual(l({ outcome: 'failed' }).slice(1), ['It did not pass. Nothing runs, and the network fee is returned in the same transaction.']);
        assert.equal(l({}).length, 3);
        for (const outcome of ['passed', 'failed', null]) for (const x of l({ outcome, multisig: true })) assert.doesNotMatch(x, /fee/);
        for (const x of q.motionVoteQuestion({ body: 'council', idx: 1, aye: true, multisig: true }).lines) assert.doesNotMatch(x, /fee/);
    });
});
