// The stored copy of the transactions with no known result (lib/open-result-store.js) and the memory that uses it
// (lib/open-result.js): a reload or a second tab finds them, for 30 minutes at most; what a page has once read it keeps until the
// final chain or its time ends it, also when the copy goes; and what the storage holds is never trusted. A "page" here is a new memory on the same storage. No network, nothing is signed.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { encodeAddress } from '@polkadot/util-crypto';
import { createOpenResults, createOpenList, openCopy, OR_COPY, UNKNOWN_MS } from '../lib/open-result.js';
import { createUnknownResults, unknownText } from '../lib/restake.js';
import { isPositiveNumberInput, pdexToPlanck } from '../lib/wallet-safety.js';
import { readRepo } from './helpers/source.js';

// Before the file exists every test fails by itself, with this reason.
const lib = await import('../lib/open-result-store.js').catch((e) => { if (e && e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; });
const createOpenStore = (o) => { assert.equal(typeof lib.createOpenStore, 'function', 'lib/open-result-store.js keeps no copy yet'); return lib.createOpenStore(o); };
const KEY = 'pdex_open_results', MIN = 60_000, T0 = new Date(2026, 11, 30, 14, 25, 10).getTime();
const who = (fill) => encodeAddress(new Uint8Array(32).fill(fill), 88);
const ME = who(1), OTHER = who(2), X = who(7), Y = who(9);
const HASH = '0x' + 'ab'.repeat(32), CHAIN = '0x' + '11'.repeat(32), CHAIN2 = '0x' + '22'.repeat(32);
const num = (n) => ({ toString: () => String(n) });
const signed = (nonce = 7) => ({ isSigned: true, nonce: num(nonce), hash: HASH, signature: '0xsecret', era: { isMortalEra: true, asMortalEra: { period: num(32), phase: num(0), birth: () => num(992), death: () => num(1024) } } });
const immortal = () => ({ ...signed(), era: { isMortalEra: false } });

const PAY = { action: 'Transfer', amount: '25', to: X }, UNSTAKE = { action: 'Unstake', amount: '50' }, STAKE = { action: 'Stake', amount: '10' }, SECOND = { action: 'Second', n: 4 };

// One browser: a storage and a clock. page(): a new memory on it.
function browser() {
    const b = { now: T0, m: new Map(), writes: 0, gets: 0, genesis: CHAIN, final: { height: 1001, nonce: 7 }, pages: [] };
    b.rows = () => JSON.parse(b.m.get(KEY) || '[]');
    b.set = (rows) => b.m.set(KEY, typeof rows === 'string' ? rows : JSON.stringify(rows));
    b.page = ({ store = true, storage = null, genesis = () => b.genesis } = {}) => {
        const p = { height: 1000, reads: 0, lookups: 0, refreshed: 0, found: { found: false, fromBlock: 1100, toBlock: 901 } };
        const area = { getItem: (k) => { b.gets++; return b.m.has(k) ? b.m.get(k) : null; }, setItem: (k, v) => { b.writes++; b.m.set(k, String(v)); }, removeItem: (k) => { b.writes++; b.m.delete(k); } };
        p.store = store ? createOpenStore({ storage: () => storage || area, now: () => b.now, genesis }) : null;
        p.open = createOpenResults({ now: () => b.now, height: () => p.height, read: async () => { p.reads++; return b.final; }, lookup: async () => { p.lookups++; return p.found; }, ...(p.store ? { store: p.store } : {}) });
        p.again = createUnknownResults({ now: () => b.now, list: p.open.list('ledger') });
        p.hand = async (group, what, { bytes = signed(), address = ME, over } = {}) => { const once = p.open.attempt({ group, address, what, over }), x = once.wrap({}); await x.beforeBroadcast(bytes); return { entry: once.entry, ...x }; };
        p.mine = (group) => p.open.list(group).entries();
        return p;
    };
    return b;
}
const FACTS = ['address', 'after', 'at', 'block', 'genesis', 'group', 'hash', 'id', 'kind', 'nonce', 'v', 'what'];

describe('what is stored', () => {
    test('exactly the listed fields, for every group and kind; no signature, no bytes, no word of the page', async () => {
        const b = browser(), p = b.page();
        const pay = await p.hand('send', { ...PAY, note: 'x' }); await p.hand('ledger', UNSTAKE); await p.hand('second:4', SECOND);
        pay.onStage('failed', { key: 'pool.Dropped' });
        const rows = b.rows();
        for (const r of rows) assert.deepEqual(Object.keys(r).sort(), FACTS);
        assert.deepEqual(rows.map(({ id, ...r }) => r), [
            { group: 'send', what: PAY }, { group: 'ledger', what: UNSTAKE }, { group: 'second:4', what: SECOND }
        ].map(r => ({ v: 1, genesis: CHAIN, address: ME, kind: 'sent', at: T0, nonce: 7, hash: HASH, block: 1024, after: 992, ...r })));
        assert.equal(new Set(rows.map(r => r.id)).size, 3);
        assert.doesNotMatch(b.m.get(KEY), /secret|note|failed|proven|landed|read/);
        assert.deepEqual([...b.m.keys()], [KEY]);
    });
    test('Stake again: its action and its amount as digits, without the read', () => {
        const b = browser(), p = b.page();
        p.again.begin(ME, { block: 5, chunks: [] }, 1234_500000000000n).handed(signed());
        assert.deepEqual(b.rows()[0].what, { action: 'Stake again', amount: '1234.5' }); assert.deepEqual(Object.keys(b.rows()[0]).sort(), FACTS);
    });
    test('a multisig approval and a review are stored too', () => {
        const b = browser(), p = b.page();
        p.open.attempt({ group: 'ledger', address: ME, what: STAKE }).wrap({}).onMultisigEnd('approved');
        p.open.attempt({ group: 'send', address: ME, what: PAY }).wrap({}).onMultisigEnd('closed', { text: 'x' });
        assert.deepEqual(b.rows().map(r => [r.kind, r.nonce, r.at]), [['proposal', null, T0], ['review', null, T0]]);
        const q = b.page(); assert.deepEqual([q.mine('ledger')[0].kind, q.mine('send')[0].kind], ['proposal', 'review']);
        assert.match(q.open.text(q.mine('ledger')[0]), /approval for the stake of 10 PDEX is recorded/);
    });
    test('before the network: the copy is there when the hand over returns; an attempt that is refused stores nothing', async () => {
        const b = browser(), p = b.page(), once = p.open.attempt({ group: 'send', address: ME, what: PAY });
        assert.equal(b.m.size, 0);
        await once.wrap({}).beforeBroadcast(signed()); assert.equal(b.rows().length, 1);
        await assert.rejects(p.hand('send', PAY)); assert.equal(b.rows().length, 1);
        await assert.rejects(p.open.attempt({ group: 'send', address: ME, what: { ...PAY, to: Y }, over: [once.entry] }).wrap({ beforeBroadcast: async () => { throw new Error('no'); } }).beforeBroadcast(signed()));
        assert.equal(b.rows().length, 1);
    });
});

describe('every amount the forms hand over has a copy', () => {
    const forms = ['+5', ' +5 ', '5', '5.0', '0005', '+0005.000', '5.' + '0'.repeat(60), '0'.repeat(60) + '5', '+' + '0'.repeat(60) + '5.' + '0'.repeat(60)];
    test('a sign, leading zeros and any number of decimals: the same payment is refused after a reload', async () => {
        for (const amount of forms) {
            assert.equal(pdexToPlanck(amount), '5000000000000', amount); assert.equal(isPositiveNumberInput(amount), true, amount);
            const b = browser(); await b.page().hand('send', { ...PAY, amount }); assert.equal(b.rows().length, 1, 'no copy of ' + amount);
            const q = b.page(); assert.deepEqual((await q.open.state(ME, 'send', { ...PAY, amount: '5' })).map(r => r.press), ['refuse'], amount);
            await assert.rejects(q.hand('send', { ...PAY, amount: '5.00' }), /not sent/, amount);
            assert.deepEqual((await q.open.state(ME, 'send', { ...PAY, amount: '6' })).map(r => r.press), ['ask'], amount);
            const l = browser(); await l.page().hand('ledger', { ...UNSTAKE, amount }); await assert.rejects(l.page().hand('ledger', STAKE), /not sent/, amount);
        }
    });
    test('a small part is kept exactly, and the biggest balance the chain can hold too', async () => {
        for (const amount of ['0.' + '0'.repeat(11) + '1' + '9'.repeat(40), '+' + (2n ** 128n / 10n ** 12n) + '.' + '9'.repeat(40)]) {
            const b = browser(); await b.page().hand('send', { ...PAY, amount }); assert.equal(pdexToPlanck(b.rows()[0].what.amount), pdexToPlanck(amount));
        }
    });
    test('a typed plus sign is the same amount on one page too', async () => {
        const p = browser().page(); await p.hand('send', { ...PAY, amount: '+5' });
        assert.deepEqual([...await p.open.state(ME, 'send', { ...PAY, amount: '5' }), ...await p.open.state(ME, 'send', { ...PAY, amount: '6' })].map(r => r.press), ['refuse', 'ask']);
    });
});

describe('a new page finds them', () => {
    test('the same payment is refused, another one is a question, the ledger and the proposal refuse, Stake again too', async () => {
        const b = browser(), p = b.page(); await p.hand('send', PAY); await p.hand('ledger', UNSTAKE); await p.hand('second:4', SECOND);
        const q = b.page();
        const press = async (group, what) => (await q.open.state(ME, group, what)).map(r => r.press);
        assert.deepEqual([await press('send', { ...PAY, amount: '25.0' }), await press('send', { ...PAY, to: Y }), await press('ledger', STAKE), await press('second:4', SECOND), await press('second:5', { action: 'Second', n: 5 })], [['refuse'], ['ask'], ['refuse'], ['refuse'], []]);
        await assert.rejects(b.page().hand('send', PAY), /Another transfer.*not sent/); await assert.rejects(b.page().hand('ledger', STAKE), /not sent/); await assert.rejects(b.page().hand('second:4', SECOND), /not sent/);
        assert.equal(q.again.pending(ME), true);
        assert.throws(() => q.again.begin(ME, null, 1n).handed(signed()), /An earlier unstake of 50 PDEX/);
        assert.equal(b.rows().length, 3, 'a refused one is not stored');
    });
    test('the words after a reload: a failure one node reported is not repeated, there is no card any more', async () => {
        const b = browser(), p = b.page(); (await p.hand('send', PAY)).onStage('failed', { key: 'pool.Dropped' }); (await p.hand('ledger', UNSTAKE)).onStage('failed', { key: 'pool.Invalid' });
        const q = b.page(), text = (g) => q.open.text(q.mine(g)[0]);
        assert.match(text('send'), /^You sent 25 PDEX to .* at 14:25 and the result is not known yet/); assert.match(text('ledger'), /^An earlier unstake of 50 PDEX, sent at 14:25, has no known result yet/);
    });
    test('Stake again comes back with its name and its amount, and its last block', async () => {
        const b = browser(); b.page().again.begin(ME, null, 1234_500000000000n).handed(signed());
        const q = b.page(), [r] = await q.open.state(ME, 'ledger');
        assert.equal(q.open.text(r.entry, r), 'An earlier Stake again of 1,234.5 PDEX, sent at 14:25, has no known result yet. It can still go through. ' + openCopy('OR-12', { block: '1,024', minutes: '5 minutes' }));
        assert.match(unknownText(q.again.info(ME)), /^An earlier Stake again of 1,234\.5 PDEX/);
        // A read of the page is no proof for it: only the final chain ends it.
        assert.equal(q.again.pending(ME, { stash: ME, block: 9e9, chunks: [], active: '9' }), true);
    });
    test('the final chain ends it: gone, used with a fresh read, landed', async () => {
        const b = browser(), p = b.page(); await p.hand('ledger', UNSTAKE); await p.hand('second:4', SECOND);
        let q = b.page(); b.final = { height: 1024, nonce: 7 };
        assert.deepEqual((await q.open.state(ME, 'ledger')).map(r => r.state), ['gone']); assert.equal(b.rows().length, 1);
        assert.deepEqual((await q.open.state(ME, 'second:4')).map(r => r.state), ['gone']); assert.equal(b.m.has(KEY), false, 'an empty list leaves no key');
        b.final = { height: 1001, nonce: 7 }; await b.page().hand('ledger', UNSTAKE); await b.page().hand('send', PAY);
        q = b.page(); b.final = { height: 1002, nonce: 8 }; const rows = await q.open.state(ME, 'ledger', STAKE);
        assert.deepEqual(rows.map(r => [r.state, r.press]), [['used', 'refuse']]); assert.equal(b.rows().length, 2, 'it stays until the amounts were read');
        q.open.finish(rows); assert.deepEqual(b.rows().map(r => r.group), ['send']); assert.deepEqual(q.mine('ledger'), []);
        q.found = { found: true, block: 1002 };
        assert.deepEqual((await q.open.state(ME, 'send', PAY)).map(r => [r.state, r.block, r.press]), [['landed', 1002, 'ask']]);
        assert.equal(b.rows().length, 1, 'the same payment is still a question');
        const after = b.page(); after.found = q.found; assert.deepEqual((await after.open.state(ME, 'send', PAY)).map(r => r.press), ['ask'], 'and after one more reload');
    });
    test('nothing stored: no chain read, no search, no write', async () => {
        const b = browser(), q = b.page(); assert.deepEqual(await q.open.state(ME, 'send', PAY), []); q.store.prune();
        assert.deepEqual([q.reads, q.lookups, b.writes], [0, 0, 0]);
    });
});

describe('30 minutes', () => {
    test('29:59 holds, 30:00 is gone and removed, whatever else it says', async () => {
        for (const [group, what, bytes] of [['send', PAY, signed()], ['ledger', UNSTAKE, signed()], ['ledger', UNSTAKE, immortal()], ['second:4', SECOND, signed()]]) {
            const b = browser(), p = b.page(); await p.hand(group, what, { bytes });
            const known = b.page(); assert.equal(known.mine(group).length, 1);
            b.now = T0 + 30 * MIN - 1000; assert.equal(b.page().mine(group).length, 1); assert.equal(b.rows().length, 1);
            // The chain stands still: the height never moves, the copy ends by the clock all the same.
            b.now = T0 + 30 * MIN; assert.equal(b.page().mine(group).length, 0); assert.equal(b.m.has(KEY), false);
            assert.equal(known.mine(group).length, bytes.era.isMortalEra ? 1 : 0, 'a page that read it keeps one with a last block; without one the time ends it');
            assert.equal(p.mine(group).length, 1, 'the page that sent it has its own rules');
            b.final = { height: 1024, nonce: 7 }; const rows = await known.open.state(ME, group); known.open.finish(rows);
            if (group !== 'send') assert.equal(known.mine(group).length, 0, 'the final chain ends it');
        }
    });
    test('one without a last block or a number that a page read ends in its memory 30 minutes after it was sent, also when its copy went', async () => {
        const kinds = { immortal: (p) => p.hand('ledger', UNSTAKE, { bytes: immortal() }), unread: (p) => p.hand('ledger', UNSTAKE, { bytes: null }),
            approval: (p) => p.open.attempt({ group: 'ledger', address: ME, what: UNSTAKE }).wrap({}).onMultisigEnd('approved') };
        for (const [name, make] of Object.entries(kinds)) for (const gone of [false, true]) {
            const b = browser(); await make(b.page()); b.now += 10 * MIN; const q = b.page(); assert.equal(q.mine('ledger').length, 1, name); if (gone) b.m.clear();
            b.now = T0 + 30 * MIN - 1; assert.equal(q.mine('ledger').length, 1, name); b.now++; assert.equal(q.mine('ledger').length, 0, name); assert.equal(b.m.has(KEY), false);
        }
    });
    test('a used one without a last block stays past its time, until the amounts are read', async () => {
        const b = browser(); await b.page().hand('ledger', UNSTAKE, { bytes: immortal() }); const q = b.page(); b.final = { height: 1002, nonce: 8 };
        const rows = await q.open.state(ME, 'ledger'); assert.deepEqual(rows.map(r => r.state), ['used']); b.now = T0 + 31 * MIN;
        assert.equal(q.mine('ledger').length, 1); q.open.finish(rows); assert.equal(q.mine('ledger').length, 0);
    });
    test('what the final chain proved on this page stays until the amounts are read, also past the 30 minutes', async () => {
        const b = browser(); await b.page().hand('ledger', UNSTAKE); const q = b.page(); b.final = { height: 1002, nonce: 8 };
        const rows = await q.open.state(ME, 'ledger'); b.now = T0 + 31 * MIN;
        assert.equal(q.mine('ledger').length, 1); q.open.finish(rows); assert.equal(q.mine('ledger').length, 0);
    });
    test('a clock set back: up to a minute it holds, more and it is ignored and removed', async () => {
        const b = browser(); await b.page().hand('send', PAY);
        b.now = T0 - MIN; assert.equal(b.page().mine('send').length, 1);
        b.now = T0 - MIN - 1; assert.equal(b.page().mine('send').length, 0); assert.equal(b.m.has(KEY), false);
    });
    test('prune, when the network is known, takes old ones of every chain out', async () => {
        const b = browser(); await b.page().hand('send', PAY); b.genesis = CHAIN2; await b.page().hand('send', PAY);
        b.now = T0 + 30 * MIN; b.page().store.prune(); assert.equal(b.m.has(KEY), false);
    });
});

describe('the end of an entry removes its copy', () => {
    test('a known result; a late word does not write it again; out of its block again it is stored again', async () => {
        const b = browser(), p = b.page(), tx = await p.hand('send', PAY), at = b.rows()[0].at;
        b.now += 5000; tx.onStage('waiting', {}); assert.equal(b.rows().length, 1);
        tx.onStage('inBlock', {}); assert.equal(b.m.has(KEY), false);
        tx.onStage('broadcast', {}); assert.deepEqual(b.rows().map(r => r.at), [at], 'the time it was sent stays');
        tx.onStage('finalized', {}); assert.equal(b.m.has(KEY), false);
        const two = await p.hand('ledger', UNSTAKE); b.final = { height: 1024, nonce: 7 }; await p.open.state(ME, 'ledger');
        const writes = b.writes; two.onStage('broadcast', {}); two.onStage('failed', { key: 'pool.Dropped' }); assert.deepEqual([b.m.has(KEY), b.writes], [false, writes]);
    });
    test('Stake again: its own ends do the same', () => {
        const b = browser(), p = b.page(), one = p.again.begin(ME, null, 1n); one.handed(signed()); assert.equal(b.rows().length, 1);
        one.stage('unconfirmed'); assert.equal(b.rows().length, 1); one.stage('finalized'); assert.equal(b.m.has(KEY), false);
        p.again.mark(ME, null, { planck: 1n, kind: 'proposal' }); assert.equal(b.rows()[0].kind, 'proposal');
    });
    test('only its own copy goes', async () => {
        const b = browser(), p = b.page(), tx = await p.hand('send', PAY); await p.hand('ledger', UNSTAKE); await b.page().hand('send', PAY, { address: OTHER });
        tx.onStage('finalized', {}); assert.deepEqual(b.rows().map(r => [r.group, r.address]), [['ledger', ME], ['send', OTHER]]);
    });
});

describe('two tabs', () => {
    test('found at the hand over without an event', async () => {
        const b = browser(), one = b.page(), two = b.page(), late = two.open.attempt({ group: 'ledger', address: ME, what: STAKE });
        assert.deepEqual(two.mine('ledger'), []); await one.hand('ledger', UNSTAKE);
        await assert.rejects(late.wrap({}).beforeBroadcast(signed(8)), /Another unstake.*not sent/); assert.equal(b.rows().length, 1);
    });
    test('the copy is gone, whatever the reason: every page keeps what it knows, says nothing new, and does not write it again', async () => {
        const tooMany = (b) => b.set(Array.from({ length: 20 }, (_, i) => ({ v: 1, id: 'newerrow' + i, genesis: CHAIN, group: 'send', address: OTHER, what: { ...PAY, to: Y }, kind: 'sent', at: T0 + i, nonce: 7, hash: HASH, block: 1056, after: 992 })));
        for (const lose of [(b) => b.m.clear(), (b) => b.set('{not json'), tooMany]) {
            const b = browser(), one = b.page(), two = b.page(); await one.hand('send', PAY); await one.hand('ledger', UNSTAKE); await one.hand('second:4', SECOND);
            const texts = (p) => ['send', 'ledger', 'second:4'].map(g => p.mine(g).filter(x => x.address === ME).map(x => p.open.text(x))), said = texts(two);
            assert.match(said[1][0], /^An earlier unstake of 50 PDEX, sent at 14:25, has no known result yet/);
            lose(b);
            for (const p of [one, two]) {
                assert.deepEqual(texts(p), said); await assert.rejects(p.hand('ledger', STAKE), /Another unstake.*not sent/); await assert.rejects(p.hand('send', PAY), /not sent/); await assert.rejects(p.hand('second:4', SECOND), /not sent/);
                assert.deepEqual((await p.open.state(ME, 'ledger', STAKE)).map(r => [r.state, r.press]), [['open', 'refuse']]); assert.equal(p.mine('ledger')[0].proven, undefined);
            }
            assert.equal(b.rows().filter(r => r.address === ME).length, 0, 'not written again');
        }
    });
    test('then the final chain ends it: gone, used with a fresh read, landed', async () => {
        const b = browser(), one = b.page(), two = b.page(), three = b.page(); await one.hand('ledger', UNSTAKE); await one.hand('send', PAY); for (const p of [two, three]) { p.mine('ledger'); p.mine('send'); } b.m.clear();
        b.final = { height: 1002, nonce: 8 }; const rows = await two.open.state(ME, 'ledger', STAKE); assert.deepEqual(rows.map(r => [r.state, r.press, r.checked]), [['used', 'refuse', true]]); assert.equal(two.reads, 1, 'the chain was asked');
        assert.equal(two.open.text(rows[0].entry, { ...rows[0], pressed: true }), openCopy('OR-14', { thing: 'unstake of 50 PDEX' }) + ' Nothing was signed now.');
        assert.match(two.open.text(rows[0].entry, { ...rows[0], fresh: false }), /could not be read again\. Reload the page/);
        two.open.finish(rows); await two.hand('ledger', STAKE); assert.deepEqual(b.rows().map(r => r.group), ['ledger']);
        two.found = { found: true, block: 1002 }; assert.deepEqual((await two.open.state(ME, 'send', PAY)).map(r => [r.state, r.press]), [['landed', 'ask']]);
        b.final = { height: 1024, nonce: 7 }; assert.equal((await three.open.state(ME, 'ledger')).find(r => r.entry.what.action === 'Unstake').state, 'gone');
    });
    test('the other tab has its result: here the final chain is asked, and an id this page has ended never comes back', async () => {
        const b = browser(), one = b.page(), two = b.page(), tx = await one.hand('ledger', UNSTAKE), stored = b.m.get(KEY); two.mine('ledger');
        tx.onStage('finalized', {}); assert.equal(b.m.has(KEY), false); assert.equal(two.mine('ledger').length, 1); await assert.rejects(two.hand('ledger', STAKE), /not sent/);
        b.final = { height: 1002, nonce: 8 }; two.open.finish(await two.open.state(ME, 'ledger')); assert.equal(two.mine('ledger').length, 0);
        b.m.set(KEY, stored); assert.equal(two.mine('ledger').length, 0); assert.equal(one.mine('ledger').length, 0);
    });
    test('the other tab puts it back, out of its block again: one entry here, and the final chain ends it with every copy', async () => {
        const b = browser(), one = b.page(), two = b.page(), tx = await one.hand('ledger', UNSTAKE); two.mine('ledger');
        tx.onStage('inBlock', {}); assert.equal(two.mine('ledger').length, 1); tx.onStage('broadcast', {});
        assert.equal(b.rows().length, 1); assert.equal(two.mine('ledger').length, 1, 'the same transaction counts once'); await assert.rejects(two.hand('ledger', STAKE), /not sent/);
        b.final = { height: 1024, nonce: 7 }; assert.deepEqual((await two.open.state(ME, 'ledger')).map(r => r.state), ['gone']); assert.equal(b.m.has(KEY), false); assert.equal(two.mine('ledger').length, 0);
    });
    test('a write keeps what the other tab wrote', async () => {
        const b = browser(), one = b.page(), two = b.page(); await one.hand('send', PAY); await two.hand('ledger', UNSTAKE); await one.hand('second:4', SECOND);
        assert.deepEqual(b.rows().map(r => r.group), ['send', 'ledger', 'second:4']);
    });
});

describe('the storage is not trusted', () => {
    const good = (over = {}) => ({ v: 1, id: 'good0001', genesis: CHAIN, group: 'send', address: ME, what: PAY, kind: 'sent', at: T0, nonce: 7, hash: HASH, block: 1056, after: 992, ...over });
    test('one good entry is read; damaged JSON and other shapes are nothing, and a write works after them', async () => {
        const b = browser(); b.set([good()]); assert.equal(b.page().mine('send').length, 1);
        for (const bad of ['{not json', '', 'null', '7', '"x"', '{"a":1}', '[null, 7, "x", [], {}]']) {
            b.set(bad); const p = b.page(); assert.deepEqual(p.mine('send'), [], bad); await p.hand('send', PAY); assert.equal(b.rows().length, 1, bad);
        }
    });
    test('one bad field: that entry is skipped, the good ones are read', () => {
        const evil = '<img src=x onerror=alert(1)>', bad = [
            { v: 2 }, { id: evil }, { id: '' }, { id: 7 }, { genesis: evil }, { group: evil }, { group: 'second:x' }, { group: 'ledger' }, { group: 'second:4' }, { address: evil }, { address: '' }, { address: ME + evil }, { address: 'a'.repeat(5000) }, { address: [ME] },
            { kind: evil }, { kind: 'x' }, { at: '1' }, { at: null }, { at: NaN }, { at: T0 + 0.5 }, { nonce: -1 }, { nonce: '7' }, { nonce: 2 ** 60 }, { hash: evil }, { hash: '0x12' }, { hash: HASH + '0' }, { block: 1.5 }, { block: '1056' }, { after: evil },
            { nonce: null }, { hash: null }, { what: null }, { what: [] }, { what: { ...PAY, action: evil } }, { what: { ...PAY, action: 'constructor' } }, { what: { ...PAY, action: 'Stake' } }, { what: { ...PAY, to: evil } }, { what: { action: 'Transfer', amount: '25' } },
            { what: { action: 'Transfer', to: X } }, { what: { ...PAY, amount: evil } }, { what: { ...PAY, amount: '1.2.3' } }, { what: { ...PAY, amount: '-1' } }, { what: { ...PAY, amount: 25 } }, { what: { ...PAY, amount: '1e9' } }, { what: { ...PAY, amount: '.' } }, { what: { ...PAY, amount: '1'.repeat(500) } },
            { what: { ...PAY, planck: evil } }, { what: { ...PAY, n: 4 } }, { group: 'second:4', what: { action: 'Second', n: 5 } }, { group: 'second:4', what: { action: 'Second', n: '4' } }, { group: 'ledger', what: { ...STAKE, to: X } }];
        for (const [i, over] of bad.entries()) {
            const b = browser(); b.set([good({ id: 'badentry' + i, ...over }), good()]); const p = b.page();
            assert.equal(p.mine('send').length, 1, JSON.stringify(over)); assert.equal(p.mine('ledger').length + p.mine('second:4').length + p.mine('second:5').length, 0, JSON.stringify(over));
        }
    });
    test('what more an entry says is not taken over: failed, proven, landed, words', async () => {
        const b = browser(); b.set([good({ group: 'ledger', what: UNSTAKE, failed: true, proven: true, landed: 5, until: 1, ended: true, words: 'x', __proto__: 1 })]);
        const p = b.page(), [x] = p.mine('ledger'); assert.deepEqual(Object.keys(x).sort(), ['address', 'after', 'at', 'block', 'hash', 'kind', 'nonce', 'what']);
        assert.deepEqual((await p.open.state(ME, 'ledger')).map(r => r.state), ['open']);
    });
    test('unknown fields of an entry are not given out and are gone after the next write', async () => {
        const b = browser(); b.set([good({ signature: '0xsecret', failed: true, note: 'x', what: { ...PAY, memo: 'secret' } })]); const p = b.page();
        assert.deepEqual(p.store.read('send').rows, [good()]); await p.hand('ledger', UNSTAKE); assert.deepEqual(b.rows()[0], good()); assert.doesNotMatch(b.m.get(KEY), /secret|note|failed/);
    });
    test('an entry of a chain that is no hash is taken out', () => {
        for (const genesis of ['x', '', null, 7, CHAIN + '0', '<img>']) { const b = browser(); b.set([good({ id: 'badentry', genesis }), good()]); b.page().store.prune(); assert.deepEqual(b.rows(), [good()], String(genesis)); }
    });
    test('equal ids count once, in the store and after the next write', async () => {
        const b = browser(); b.set([good(), good({ what: { ...PAY, amount: '9' } }), good({ id: 'good0002' })]); const p = b.page();
        assert.deepEqual(p.store.read('send').rows.map(r => [r.id, r.what.amount]), [['good0001', '25'], ['good0002', '25']]); p.store.prune(); assert.equal(b.rows().length, 2);
    });
    test('put() of an entry that is over, or from the future, stores nothing', () => {
        const b = browser(), p = b.page(), put = (at) => p.store.put('send', { address: ME, what: PAY, kind: 'sent', at, nonce: 7, hash: HASH, block: 1056, after: 992 });
        for (const at of [T0 - 30 * MIN, T0 - 60 * MIN, T0 + MIN + 1]) { assert.equal(put(at), null); assert.equal(b.m.has(KEY), false); }
        assert.equal(typeof put(T0 - 30 * MIN + 1), 'string'); assert.equal(b.rows().length, 1);
    });
    test('an amount without digits before or after the point, in planck, and an unknown one of the ledger', () => {
        const b = browser(); b.set([good({ id: 'aaaaaaa1', what: { ...PAY, amount: '.5' } }), good({ id: 'aaaaaaa2', what: { ...PAY, amount: '5.' } }), good({ id: 'aaaaaaa3', what: { ...PAY, planck: '25000000000000' } }), good({ id: 'aaaaaaa4', group: 'ledger', what: { action: 'Stake again' } })]);
        const p = b.page(); assert.equal(p.mine('send').length, 3); assert.match(p.open.text(p.mine('ledger')[0]), /^An earlier Stake again, sent at/);
    });
    test('the same id twice is one entry; the newest 20 are kept', async () => {
        const b = browser(); b.set([good(), good()]); assert.equal(b.page().mine('send').length, 1);
        b.set(Array.from({ length: 30 }, (_, i) => good({ id: 'manyrows' + i, at: T0 - i * 1000 }))); const p = b.page(); assert.equal(p.mine('send').length, 20);
        b.now += 10; await p.hand('ledger', UNSTAKE); const rows = b.rows(); assert.equal(rows.length, 20); assert.ok(rows.some(r => r.group === 'ledger')); assert.equal(Math.min(...rows.map(r => r.at)), T0 - 18_000);
    });
    test('transactions of forms and the others do not push each other out: the newest 20 of each are kept', async () => {
        const call = (i) => 'call:0x' + String(i).padStart(64, '0'), DONE = { action: 'Call' };
        const b = browser(), p = b.page(); await p.hand('send', PAY);
        for (let i = 0; i < 25; i++) { b.now += 1000; await p.hand(call(i), DONE); }
        const groups = () => b.rows().map(r => r.group);
        assert.deepEqual(groups(), ['send', ...Array.from({ length: 20 }, (_, i) => call(i + 5))]);
        const late = b.page(); assert.equal(late.mine('send').length, 1); await assert.rejects(late.hand('send', PAY), /not sent/);
        for (let i = 0; i < 25; i++) { b.now += 1000; await p.hand('second:' + i, { action: 'Second', n: i }); }
        assert.deepEqual(groups(), [...Array.from({ length: 20 }, (_, i) => call(i + 5)), ...Array.from({ length: 20 }, (_, i) => 'second:' + (i + 5))]);
        // What another page left behind is cut in the same way when it is read.
        const mixed = (n, group, what, id) => Array.from({ length: n }, (_, i) => good({ id: id + i, group: group(i), what, at: T0 - i * 1000 }));
        b.now = T0; b.set([...mixed(22, call, DONE, 'callrow-'), ...mixed(3, () => 'send', PAY, 'sendrow-')]); const q = b.page(); q.store.prune();
        assert.equal(b.rows().length, 23); assert.equal(q.mine('send').length, 3); assert.equal(q.mine(call(19)).length, 1); assert.equal(q.mine(call(20)).length, 0);
    });
    test('no storage, one that is refused, throws on read or on write, or is full: as without a store, no error', async () => {
        const no = () => { throw new Error('QuotaExceededError'); };
        const areas = { read: { getItem: no, setItem: no, removeItem: no }, write: { getItem: () => null, setItem: no, removeItem: no }, empty: {} };
        for (const [name, storage] of Object.entries(areas)) {
            const b = browser(), p = b.page({ storage }), tx = await p.hand('send', PAY); p.store.prune();
            assert.equal(p.mine('send').length, 1, name); await assert.rejects(p.hand('send', PAY), /not sent/); tx.onStage('finalized', {}); assert.equal(p.mine('send').length, 0, name);
        }
        for (const storage of [() => null, no, null]) { const store = createOpenStore({ storage, genesis: () => CHAIN }), open = createOpenResults({ store, read: async () => null }); await open.attempt({ group: 'send', address: ME, what: PAY }).wrap({}).beforeBroadcast(signed()); assert.equal(open.list('send').entries().length, 1); }
    });
    test('a copy that cannot be removed does not come back on the page that ended it', async () => {
        const b = browser(); let full = false; const storage = { getItem: (k) => b.m.get(k) ?? null, setItem: (k, v) => { if (full) throw new Error('x'); b.m.set(k, v); }, removeItem: () => { throw new Error('x'); } };
        const p = b.page({ storage }), tx = await p.hand('send', PAY); full = true; tx.onStage('finalized', {});
        assert.deepEqual([b.rows().length, p.mine('send').length], [1, 0]);
    });
    test('a read that fails for a moment does not end what the page already knows', async () => {
        const b = browser(); await b.page().hand('ledger', UNSTAKE); let bad = false;
        const p = b.page({ storage: { getItem: (k) => { if (bad) throw new Error('x'); return b.m.get(k) ?? null; }, setItem() {}, removeItem() {} } });
        assert.equal(p.mine('ledger').length, 1); bad = true; assert.equal(p.mine('ledger')[0].proven, undefined);
    });
});

describe('the network', () => {
    test('another chain: not shown, not removed; back on it, it is there; the same for the page that sent it', async () => {
        const b = browser(), sent = b.page(); await sent.hand('ledger', UNSTAKE); const p = b.page(); assert.equal(p.mine('ledger').length, 1);
        b.genesis = CHAIN2; assert.equal(p.mine('ledger').length, 0); assert.equal(sent.mine('ledger').length, 0);
        // The final chain of the other network says nothing about it.
        b.final = { height: 9000, nonce: 0 }; assert.deepEqual([await p.open.state(ME, 'ledger'), await sent.open.state(ME, 'ledger')], [[], []]); assert.equal(b.page().mine('ledger').length, 0); await b.page().hand('ledger', STAKE);
        assert.deepEqual(b.rows().map(r => r.genesis), [CHAIN, CHAIN2]); b.genesis = CHAIN; assert.equal(p.mine('ledger').length, 1); assert.equal(p.mine('ledger')[0].proven, undefined); assert.equal(sent.mine('ledger').length, 1);
    });
    test('another chain, and the copy went or the storage cannot be read: not counted there, still counted here', async () => {
        const b = browser(); let bad = false; const storage = { getItem: (k) => { if (bad) throw new Error('x'); return b.m.get(k) ?? null; }, setItem: (k, v) => b.m.set(k, v), removeItem: (k) => b.m.delete(k) };
        await b.page().hand('ledger', UNSTAKE); const p = b.page({ storage }); assert.equal(p.mine('ledger').length, 1); b.m.clear();
        for (bad of [false, true]) { b.genesis = CHAIN2; assert.equal(p.mine('ledger').length, 0); b.genesis = CHAIN; assert.equal(p.mine('ledger').length, 1); }
    });
    test('unknown: nothing is restored, removed or stored; known: it is found', async () => {
        for (const genesis of [null, undefined, '', 'x']) {
            const b = browser(); await b.page().hand('send', PAY); const kept = b.m.get(KEY); b.genesis = genesis; b.now = T0 + 31 * MIN;
            const p = b.page(); p.store.prune(); assert.deepEqual(p.mine('send'), []); await p.hand('ledger', STAKE); assert.equal(b.m.get(KEY), kept);
            b.now = T0; b.genesis = CHAIN; assert.equal(p.mine('send').length, 1);
        }
        const b = browser(); await b.page().hand('send', PAY); assert.equal(b.page({ genesis: () => { throw new Error('x'); } }).mine('send').length, 0);
    });
});

describe('the rest', () => {
    test('with and without the store: the same answers, the same words, the same callbacks', async () => {
        const run = async (store) => {
            const b = browser(), p = b.page({ store }), said = [], once = p.open.attempt({ group: 'send', address: ME, what: PAY }), bytes = Object.freeze(signed());
            const x = once.wrap({ beforeBroadcast: async (s) => { said.push(s === bytes); }, onStage: (n) => said.push(n) });
            await x.beforeBroadcast(bytes); x.onStage('waiting', {}); const rows = await p.open.state(ME, 'send', PAY);
            said.push(rows.map(({ entry, ...r }) => [r, p.open.text(entry, r), Object.keys(entry).sort()])); x.onStage('finalized', {}); said.push(p.mine('send').length, p.reads);
            return JSON.stringify(said);
        };
        assert.equal(await run(true), await run(false));
        assert.equal(createOpenList({ now: () => 0 }).entries().length, 0);
    });
    test('the life of the copy is that of an entry nobody can read', () => { assert.equal(lib.KEEP_MS, UNKNOWN_MS); assert.equal(lib.STORE_KEY, KEY); });
    test('without a known end: the note says from when a reload ends the wait', () => {
        assert.equal(OR_COPY['OR-12b'], 'This page could not read when this ends, so it waits until the chain shows the result. From 30 minutes after it was sent, a reload of the page ends the wait, not the transaction: look at it first.');
    });
    test('no storage event: a page looks at the storage when it needs the entries', () => {
        assert.deepEqual(Object.keys(createOpenStore()).filter(k => /change|listen/i.test(k)), []);
        for (const f of ['lib/open-result-store.js', 'lib/open-result.js']) assert.doesNotMatch(readRepo(f, import.meta.url), /onChange|listen\b/, f);
        assert.doesNotMatch(readRepo('script.js', import.meta.url), /openStore\.onChange|createOpenStore\([^\n]*addEventListener/);
    });
    test('the module imports nothing, touches no page, sets no timer, and is on the MONEY list', () => {
        const code = readRepo('lib/open-result-store.js', import.meta.url);
        assert.doesNotMatch(code, /^\s*(import|export .* from)\b/m); assert.doesNotMatch(code, /\b(document|window|localStorage|sessionStorage|fetch|setTimeout|setInterval)\b[.(]/);
        assert.match(readRepo('AGENTS.md', import.meta.url), /`lib\/open-result-store\.js`/);
        for (const f of ['lib/open-result.js', 'lib/restake.js']) assert.doesNotMatch(readRepo(f, import.meta.url), /a reload loses it/, f);
    });
});
