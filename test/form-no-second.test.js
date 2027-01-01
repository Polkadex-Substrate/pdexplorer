// The 15 forms on lib/reviewed-call-submit.js do not sign the same transaction again while an earlier one of it has no known
// result (design of 31 Dec 2026). The same transaction: the same account and byte for byte the same outer call. The real
// submission and tracker on the mainnet metadata, the real memory with its stored copy, and the 15 real view modules. The
// clock, the final chain and every word of the network are the test's own; nothing leaves this process.
import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { ReplaySubject, throwError } from 'rxjs';
import { Window } from 'happy-dom';
import { decodeAddress, encodeAddress, blake2AsHex } from '@polkadot/util-crypto';
import { u8aToHex } from '@polkadot/util';
import { submitReviewedCall } from '../lib/reviewed-call-submit.js';
import { REVIEW_CHANGED } from '../lib/call-review.js';
import { createOpenResults, UNKNOWN_MS } from '../lib/open-result.js';
import { createOpenStore, STORE_KEY } from '../lib/open-result-store.js';
import { showTxResult } from '../lib/sign-wait.js';
import { SIGNING_CAP_MS } from '../lib/tx-status.js';
import { HELP_TOPICS } from '../lib/help-topics.js';
import { chainFixture, reviewWorld, addr } from './helpers/call-review-world.js';
import { readRepo } from './helpers/source.js';
import { INDEX_HTML } from './helpers/head-page.js';
register('./helpers/form-results-hooks.mjs', import.meta.url);
const { FORMS, REVIEWED, mountForm } = await import('./helpers/form-results-world.js');
const { mountExtrinsicWorkspace } = await import('../lib/extrinsic-workspace.js'), { mountScaleCallWorkspace } = await import('../lib/scale-call-view.js');

let chain, metadata;   // metadata: its bytes, encoded once; every check of a review asks for them
const benches = [], windows = [];
before(async () => { chain = await chainFixture(); metadata = chain.runtimeMetadata.toU8a(); });
afterEach(() => { for (const b of benches.splice(0)) { b.w.api.query.system.account = undefined; b.w.drop(); } });
after(async () => { for (const win of windows) await win.happyDOM.close(); await chain?.disconnect(); });

const T0 = new Date(2026, 11, 31, 14, 25, 10).getTime();
const same = (a, b) => u8aToHex(decodeAddress(a)) === u8aToHex(decodeAddress(b));
// Waits for a state, however slow the machine is.
async function until(ok, what) { for (let i = 0; i < 6000; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 2)); } assert.fail('never came: ' + (typeof what === 'function' ? what() : what)); }
const memoryStorage = () => { const m = new Map(); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };

// One page: the chain, the clock and the wallet of the test, and the memory with its copy in `storage`.
function bench({ storage = memoryStorage(), memory = true } = {}) {
    const w = reviewWorld(chain), genesis = w.api.genesisHash.toHex();
    w.api.runtimeMetadata = new Proxy(chain.runtimeMetadata, { get: (real, k) => (k === 'toU8a' ? () => metadata : typeof real[k] === 'function' ? real[k].bind(real) : real[k]) });
    const b = { w, storage, now: T0, height: () => w.state.height, final: { height: 250, nonce: 5 }, found: { found: false, fromBlock: 250, toBlock: 51 }, reads: 0, lookups: [], asked: 0, reviews: 0, sent: [], signedWith: [] };
    b.open = memory ? createOpenResults({ same, now: () => b.now, height: () => b.height(),
        read: async () => { b.reads++; return typeof b.final === 'function' ? b.final() : b.final; }, lookup: async (h) => { b.lookups.push(h); return typeof b.found === 'function' ? b.found() : b.found; },
        store: createOpenStore({ storage: () => storage, now: () => b.now, genesis: () => genesis }) }) : null;
    // The node takes every transaction and says only what the test says.
    w.api.rpc.author.submitAndWatchExtrinsic = (ext) => {
        w.submitted.push(ext.toHex());
        if (b.door) return throwError(() => new Error(b.door));
        const words = new ReplaySubject(), say = (s) => words.next(w.api.registry.createType('ExtrinsicStatus', s));
        say('Ready'); b.sent.push({ hash: ext.hash.toHex(), say });
        return words;
    };
    // What the wallet is asked to sign: the options of signAsync and the payload.
    const make = w.api.tx, tx = (call) => { const t = make(call), sign = t.signAsync.bind(t); t.signAsync = (who, o) => { b.signedWith.push([who, Object.entries(o).filter(([k]) => k !== 'signer').map(([k, v]) => [k, String(v)])]); return sign(who, o); }; return t; };
    w.api.tx = Object.assign(tx, make);
    b.signer = { signPayload: async (p) => { b.asked++; b.signedWith.push(p); if (b.no) throw new Error('Cancelled'); return { id: 0, signature: w.api.registry.createType('ExtrinsicPayload', p, { version: p.version }).sign(w.pair).signature }; } };
    b.context = () => ({ ...w.context(), ...(b.open ? { open: b.open } : {}) });
    b.models = [];
    b.press = (over = {}) => submitReviewedCall({ getContext: b.context, callHex: w.callHex, origin: { kind: 'direct' }, signer: b.signer, confirm: async () => { b.reviews++; return true; }, show: (m) => b.models.push(m), ...over });
    // An attempt that reached the network and ended without a result: one node dropped it.
    b.openEnd = async (over) => { const r = await b.press(over); assert.equal(r.error, null); await b.word('Dropped'); return b.sent.at(-1).hash; };
    b.word = async (s, i = -1) => { const n = b.models.length; b.sent.at(i).say(s); await until(() => b.models.length > n, 'a word of the tracker: ' + JSON.stringify(s)); };
    b.counts = () => [b.reviews, b.asked, w.submitted.length];
    benches.push(b);
    return b;
}
const line = (r) => { const win = new Window(); windows.push(win); const p = win.document.createElement('p'); p.setAttribute('role', 'status'); showTxResult(p, r.end, r.error); return p; };
const links = (el) => [...el.querySelectorAll('a')].map(a => [a.getAttribute('href'), a.textContent]);
// The look costs nothing that was typed: the link opens a new tab, and its name says so.
const newTab = (el) => { for (const a of el.querySelectorAll('a')) assert.deepEqual(['target', 'rel', 'aria-label'].map(k => a.getAttribute(k)), ['_blank', 'noopener', a.textContent + ' (opens in a new tab)']); };
function isNote(r, href, label) {
    const el = line(r);
    assert.equal(el.getAttribute('data-state'), 'note'); assert.equal(el.querySelectorAll('i.bx-info-circle').length, 1);
    assert.deepEqual(links(el), [[href, label]]); newTab(el);
}
const SENT = 'You already sent exactly this at 14:25', AGAIN = 'Press the button again to send another one.', NONE = 'Nothing was signed now.';
const OPEN = SENT + ' and the result is not known yet. It can still go through, so it is not sent a second time.';
const OVER = `${SENT}. It is over: it went through, or it can no longer go through. Look at your account first. ${NONE} ${AGAIN}`;

describe('the press when an earlier one of the same transaction is there', () => {
    test('nothing known yet: signs nothing, asks nobody, and says why with a link to look it up', async () => {
        const b = bench(), hash = await b.openEnd(), shown = b.models.length;
        for (let i = 1; i < 4; i++) {
            const r = await b.press();
            assert.equal(r.error, `${OPEN} This can take until block 320, about 14 minutes at most. Press the button again to check. ${NONE}`);
            isNote(r, '/search?q=' + hash, 'Look up the transaction');
            assert.equal(r.review, undefined);
            assert.deepEqual([b.counts(), b.reads, b.models.length], [[1, 1, 1], i, shown], 'every press looks again, and only that');
        }
    });
    test('the check got no answer: the same, and it says so', async () => {
        const b = bench(), hash = await b.openEnd();
        b.final = () => { throw new Error('No answer'); };
        const r = await b.press();
        assert.equal(r.error, `${OPEN} This can take until block 320, about 13 minutes at most. The check did not get an answer from the chain. Try again in a moment. ${NONE}`);
        isNote(r, '/search?q=' + hash, 'Look up the transaction');
        assert.deepEqual(b.counts(), [1, 1, 1]);
    });
    test('its end could not be read: the words for that', async () => {
        const b = bench(); b.height = () => null;
        await b.openEnd();
        const r = await b.press();
        assert.ok(r.error.startsWith(OPEN + ' This page could not read when this ends, so it waits until the chain shows the result.'), r.error);
        assert.ok(r.error.endsWith(NONE)); assert.doesNotMatch(r.error, /at block/);
        assert.deepEqual(b.counts(), [1, 1, 1]);
    });
    test('in a block: signs nothing, once, with a link to its page; the next press goes on', async () => {
        const b = bench(), hash = await b.openEnd();
        b.final = { height: 260, nonce: 6 }; b.found = { found: true, block: 1258 };
        const r = await b.press();
        assert.equal(r.error, `${SENT}. It is in block 1,258. Its page shows whether it succeeded. ${NONE} ${AGAIN}`);
        isNote(r, `/tx/1258/${hash}`, 'View transaction');
        assert.deepEqual([b.counts(), b.lookups], [[1, 1, 1], [hash]]);
        const reads = b.reads, next = await b.press();
        assert.equal(next.error, null); assert.deepEqual([b.counts(), b.reads], [[2, 2, 2], reads]);
    });
    test('over and not found, by its number or by its last block: signs nothing, once; the next press goes on', async () => {
        for (const [final, found] of [[{ height: 260, nonce: 6 }, { found: false, fromBlock: 260, toBlock: 61 }], [{ height: 400, nonce: 5 }, { found: false, fromBlock: 460, toBlock: 261 }],
            [{ height: 400, nonce: 5 }, () => { throw new Error('No answer'); }], [{ height: 400, nonce: 0 }, { found: false, fromBlock: 400, toBlock: 201 }]]) {
            const b = bench(); await b.openEnd();
            Object.assign(b, { final, found });
            const r = await b.press();
            assert.equal(r.error, OVER, JSON.stringify([final, found]));
            isNote(r, '/account/' + b.w.pair.address, 'Your account');
            assert.deepEqual(b.counts(), [1, 1, 1]);
            assert.equal((await b.press()).error, null); assert.deepEqual(b.counts(), [2, 2, 2]);
        }
    });
    test('proven gone, every possible block was searched: the review opens at once', async () => {
        const b = bench(); await b.openEnd();
        b.final = { height: 400, nonce: 5 }; b.found = { found: false, fromBlock: 400, toBlock: 201 };
        assert.equal((await b.press()).error, null);
        assert.deepEqual(b.counts(), [2, 2, 2]);
    });
    test('the edges of the full search: one possible block that was not searched, at either end, and it is over, not gone', async () => {
        for (const [low, high, gone] of [[0, 0, true], [1, 0, false], [0, 1, false]]) {
            const b = bench(); await b.openEnd();
            const { block, after } = JSON.parse(b.storage.m.get(STORE_KEY))[0];   // it can be in a block from after + 1 to block - 1
            b.final = { height: 400, nonce: 5 }; b.found = { found: false, fromBlock: block - 1 - high, toBlock: after + low };
            const r = await b.press();
            assert.equal(r.error, gone ? null : OVER, JSON.stringify([low, high])); assert.deepEqual(b.counts(), gone ? [2, 2, 2] : [1, 1, 1], JSON.stringify([low, high]));
        }
    });
    test('two earlier ones: the one that can still go through is told first, then the one in a block, then the one that is over', async () => {
        const one = bench(); await one.openEnd();
        const row = JSON.parse(one.storage.m.get(STORE_KEY))[0], H = (c) => '0x' + c.repeat(64), storage = memoryStorage();
        storage.setItem(STORE_KEY, JSON.stringify([5, 6, 7].map(nonce => ({ ...row, id: 'earlier-' + nonce, nonce, hash: H(String(nonce)) }))));
        const b = bench({ storage }), link = async (words) => { const r = await b.press(); assert.ok(r.error.includes(words), r.error); assert.deepEqual(b.counts(), [0, 0, 0]); return links(line(r))[0][0]; };
        b.final = { height: 260, nonce: 7 }; b.found = () => (b.lookups.at(-1) === H('6') ? { found: true, block: 258 } : { found: false, fromBlock: 260, toBlock: 61 });
        assert.equal(await link(OPEN), '/search?q=' + H('7'));
        b.final = { height: 260, nonce: 8 };
        assert.equal(await link('It is in block 258.'), '/tx/258/' + H('6'));
        assert.equal(await link('It is over'), '/account/' + b.w.pair.address);
        assert.equal(await link('It is over'), '/account/' + b.w.pair.address);
        assert.equal((await b.press()).error, null); assert.deepEqual(b.counts(), [1, 1, 1]);
    });
    test('30 minutes end the look at one that was found and never told', async () => {
        const b = bench(); await b.openEnd(); b.height = () => 250;
        b.final = { height: 260, nonce: 6 };
        const group = 'call:' + blake2AsHex(b.w.callHex);
        assert.deepEqual((await b.open.state(b.w.pair.address, group)).map(r => [r.state, r.press]), [['used', 'refuse']]);
        b.now += UNKNOWN_MS; assert.equal(b.open.list(group).entries().length, 0);
    });
});

describe('what counts as the same', () => {
    test('another amount and another account go on without a read; the same account in another format is the same', async () => {
        const b = bench(); await b.openEnd();
        const more = b.w.api.tx.balances.transferKeepAlive(addr(4), '9007199254740994').method.toHex();
        assert.equal((await b.press({ callHex: more })).error, null);
        assert.deepEqual([b.counts(), b.reads], [[2, 2, 2], 0]);
        const group = 'call:' + blake2AsHex(b.w.callHex), prefix42 = encodeAddress(decodeAddress(b.w.pair.address), 42);
        assert.equal((await b.open.state(prefix42, group)).length, 1); assert.equal((await b.open.state(addr(9), group)).length, 0);
    });
    test('a proxy and a multisig count by the outer call and the account that signs', async () => {
        for (const kind of ['proxy', 'multisig']) {
            const b = bench(); b.w.state.proxies = [{ delegate: b.w.pair.address, proxyType: 'Any', delay: '0' }];
            const origin = kind === 'proxy' ? { kind, real: addr(5), type: 'Any' } : { kind, multisig: b.w.multisig };
            await b.openEnd({ origin });
            const held = await b.press({ origin });
            assert.ok(held.error.startsWith(OPEN), kind + ': ' + held.error); assert.deepEqual(b.counts(), [1, 1, 1], kind);
            assert.equal((await b.press()).error, null, kind + ': the inner call alone is another transaction'); assert.deepEqual(b.counts(), [2, 2, 2], kind);
        }
    });
});

describe('the hand over', () => {
    test('two attempts at the same moment: one reaches the network, the other one says that it was not sent', async () => {
        const b = bench(); let ready = 0, go;
        const both = new Promise(r => { go = r; }), confirm = async () => { b.reviews++; if (++ready === 2) go(); await both; return true; };
        const [one, two] = await Promise.all([b.press({ confirm }), b.press({ confirm })]);
        assert.equal(b.asked, 2); assert.equal(b.w.submitted.length, 1);
        const errors = [one.error, two.error].filter(Boolean);
        assert.deepEqual(errors, ['Another copy of this transaction from this account was handed to the network a moment ago. This one was not sent. Your signature was not used.']);
        const el = line(one.error ? one : two);
        assert.equal(el.getAttribute('data-state'), 'note', 'nothing failed'); assert.equal(el.querySelectorAll('i.bx-info-circle').length, 1); assert.equal(el.querySelectorAll('i').length, 1);
        assert.equal(el.textContent, errors[0]); assert.deepEqual(links(el), []);
        assert.ok((await b.press()).error.startsWith(OPEN), 'the one that was sent is still remembered');
    });
    test('a memory that refuses stops the sending, whatever it says', async () => {
        const b = bench(), attempt = b.open.attempt;
        b.open = { ...b.open, attempt: (o) => { const once = attempt(o); return { entry: once.entry, wrap: (g) => { const x = once.wrap(g); return { ...x, beforeBroadcast: async (s) => { await x.beforeBroadcast(s); throw Object.assign(new Error('Stop.'), { preflight: true }); } }; } }; } };
        const r = await b.press();
        assert.match(r.error, /^Stop\./); assert.deepEqual([b.asked, b.w.submitted.length], [1, 0]);
        assert.equal(line(r).getAttribute('data-state'), 'error', 'only the refusal of two at once is a note');
    });
    test('a check that refuses after the signature stays an error', async () => {
        const b = bench(), sign = b.signer.signPayload;
        const r = await b.press({ signer: { signPayload: async (p) => { const x = await sign(p); b.w.state.nonce = '6'; return x; } } });
        assert.ok(r.error); assert.equal(b.w.submitted.length, 0); assert.equal(line(r).getAttribute('data-state'), 'error');
    });
    test('the tracker stops waiting for a silent wallet: the review closes too, and a late signature sends nothing', async (t) => {
        const b = bench(); let signal, entered, reply;
        const started = new Promise(r => { entered = r; }), late = new Promise(r => { reply = r; });
        t.mock.timers.enable({ apis: ['setTimeout'] });
        try {
            const done = b.press({ timeoutMs: 2 * SIGNING_CAP_MS, confirm: async (review, o) => { signal = o.signal; return true; }, signer: { signPayload: async (p) => { entered(); await late; return b.signer.signPayload(p); } } });
            await started; assert.equal(signal.aborted, false);
            t.mock.timers.tick(SIGNING_CAP_MS);
            assert.equal(b.models.at(-1).stage, 'waiting'); assert.equal(signal.aborted, true);
            reply(); await done; assert.equal(b.w.submitted.length, 0); assert.equal(b.storage.m.size, 0);
        } finally { t.mock.timers.reset(); }
    });
    test('an attempt that ends before it leaves nothing behind: declined, review closed, a check that refused, the wallet too late', async () => {
        const b = bench(), clean = () => { assert.equal(b.storage.m.size, 0); assert.equal(b.w.submitted.length, 0); };
        b.no = true; assert.ok((await b.press()).error); clean(); b.no = false;
        assert.match((await b.press({ confirm: async () => false })).error, /nothing was sent/i); clean();
        const sign = b.signer.signPayload;
        assert.ok((await b.press({ signer: { signPayload: async (p) => { const r = await sign(p); b.w.state.nonce = '6'; return r; } } })).error); clean(); b.w.state.nonce = '5';
        assert.ok((await b.press({ timeoutMs: 150, signer: { signPayload: () => new Promise(() => {}) } })).error); clean();
        assert.equal((await b.press()).error, null); assert.deepEqual([b.reads, b.w.submitted.length], [0, 1]);
    });
    test('refused at the door, and a result in a block: a known end holds nothing back', async () => {
        const b = bench(); b.door = '1010: Invalid Transaction: Inability to pay some fees';
        assert.ok((await b.press()).error); assert.equal(b.storage.m.size, 0); b.door = null;
        for (const status of ['InBlock', 'Finalized']) {
            assert.equal((await b.press()).error, null, status); assert.equal(b.storage.m.size, 1, status);
            await b.word({ [status]: '0x' + '42'.repeat(32) });
            await until(() => b.storage.m.size === 0, 'the end after ' + status);
        }
        assert.equal(b.reads, 0);
    });
    test('a late word of the tracker does not bring back one that was answered', async () => {
        const b = bench(); await b.press();
        b.final = { height: 260, nonce: 6 };
        assert.equal((await b.press()).error, OVER);
        await b.word('Dropped');
        assert.equal(b.storage.m.size, 0); const reads = b.reads;
        assert.equal((await b.press()).error, null); assert.deepEqual([b.reads, b.w.submitted.length], [reads, 2]);
    });
    test('no earlier one: no read, no search; and what is signed and sent is the same with and without the memory', async () => {
        const [a, b] = [bench(), bench({ memory: false })];
        for (const x of [a, b]) { assert.equal((await x.press()).error, null); assert.equal(x.w.submitted.length, 1); }
        assert.deepEqual([a.reads, a.lookups], [0, []]);
        assert.equal(a.signedWith.length, 2); assert.deepEqual(a.signedWith, b.signedWith);
        const bytes = (x) => { const e = x.w.api.registry.createType('Extrinsic', x.w.submitted[0]); return [e.method.toHex(), e.era.toHex(), String(e.nonce), String(e.tip), e.signer.toString()]; };
        assert.deepEqual(bytes(a), bytes(b));
    });
});

describe('the check before the review', () => {
    test('another wallet, another node or a close during it: today\'s words, nothing signed, and the news is told at the next press', async () => {
        for (const how of ['wallet', 'node', 'close']) {
            const b = bench(), hash = await b.openEnd(), stop = new AbortController(), api = b.w.api; let other = false;
            b.final = { height: 260, nonce: 6 };
            b.found = () => { if (how === 'wallet') b.w.state.revision++; if (how === 'node') other = true; if (how === 'close') stop.abort(); return { found: true, block: 258 }; };
            const r = await b.press({ signal: stop.signal, getContext: () => ({ ...b.context(), api: other ? {} : api }) });
            assert.equal(r.error, REVIEW_CHANGED, how); assert.deepEqual(b.counts(), [1, 1, 1], how);
            const told = await b.press();
            assert.match(told.error, /It is in block 258\./, how); isNote(told, `/tx/258/${hash}`, 'View transaction');
        }
    });
});

describe('a reload and a second tab', () => {
    test('held back there too, with the words and the link; at most 30 minutes', async () => {
        const one = bench(), hash = await one.openEnd(), rows = JSON.parse(one.storage.m.get(STORE_KEY));
        assert.deepEqual(rows.map(r => [r.group, r.what]), [['call:' + blake2AsHex(one.w.callHex), { action: 'Call' }]]);
        assert.equal(one.storage.m.get(STORE_KEY).includes(one.w.callHex.slice(2)), false, 'never the call itself');
        const two = bench({ storage: one.storage }), r = await two.press();
        assert.ok(r.error.startsWith(OPEN)); isNote(r, '/search?q=' + hash, 'Look up the transaction'); assert.deepEqual(two.counts(), [0, 0, 0]);
        const three = bench({ storage: one.storage }); three.now += 30 * 60_000;
        assert.equal((await three.press()).error, null); assert.deepEqual([three.reads, three.counts()], [0, [1, 1, 1]]);
    });
    test('sent in the other tab while this one asked its wallet: this one is not sent', async () => {
        const one = bench(), two = bench({ storage: one.storage });
        const r = await one.press({ confirm: async () => { await two.openEnd(); return true; } });
        assert.match(r.error, /^Another copy of this transaction/); assert.deepEqual([one.w.submitted.length, two.w.submitted.length], [0, 1]);
    });
    test('damaged or foreign groups are nothing; a good one beside them counts', async () => {
        const good = bench(); await good.openEnd();
        const row = JSON.parse(good.storage.m.get(STORE_KEY))[0], H = row.group.slice(5);
        const bad = [{ group: 'call:' }, { group: 'call:0x12' }, { group: H }, { group: 'call:' + H.slice(2) }, { group: row.group + '0' }, { group: ' ' + row.group }, { group: 'CALL:' + H }, { group: 'call:<img src=x>' }, { group: null },
            { group: 'send' }, { group: 'ledger' }, { group: 'second:4' }, { what: { action: 'Transfer' } }, { what: { action: 'Call', amount: '1' } }, { what: { action: 'Call', to: row.address } }, { what: { action: 'Call', n: 1 } }, { what: { action: 'Call', planck: '1' } }, { what: null }, { what: {} }];
        for (const [i, change] of bad.entries()) {
            const s = memoryStorage(); s.setItem(STORE_KEY, JSON.stringify([{ ...row, id: 'badrow-' + i, ...change }]));
            const b = bench({ storage: s }); assert.equal((await b.press()).error, null, JSON.stringify(change)); assert.equal(b.reads, 0, JSON.stringify(change));
            assert.doesNotMatch(s.m.get(STORE_KEY), /badrow/, 'taken out of the storage: ' + JSON.stringify(change));
        }
        const s = memoryStorage(); s.setItem(STORE_KEY, JSON.stringify([...bad.map((c, i) => ({ ...row, id: 'badrow-' + i, ...c })), row]));
        assert.ok((await bench({ storage: s }).press()).error.startsWith(OPEN));
    });
});

describe('the memory', () => {
    test('a call group takes exactly { action: Call }, and only a call group does', () => {
        const { open, w } = bench(), group = 'call:' + blake2AsHex(w.callHex), address = w.pair.address;
        assert.ok(open.attempt({ group, address, what: { action: 'Call' } }));
        for (const o of [{ group: 'call:0x12', what: { action: 'Call' } }, { group: 'send', what: { action: 'Call' } }, { group: 'ledger', what: { action: 'Call' } }, { group, what: { action: 'Stake' } }]) assert.throws(() => open.attempt({ address, ...o }), /An attempt needs/, JSON.stringify(o));
    });
});

for (const form of FORMS) test(`${form.name}: the same press again after an open end does not ask the wallet, the line is a note with the link, and what was typed stays`, async () => {
    const b = bench(), win = new Window({ url: 'https://example.org/', settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true, handleDisabledFileLoadingAsSuccess: true } });
    windows.push(win);
    if (form.page) win.document.body.innerHTML = INDEX_HTML.split('<body')[1].split('</body>')[0].replace(/^[^>]*>/, '');
    let tries = 0, done = 0;
    // The real submission on the chain of the bench. The account, the wallet and the memory are the ones of the form.
    const submit = async (o) => {
        tries++;
        const context = () => { const { api, ...rest } = o.getContext(); return { ...b.w.context(), revision: rest.revision, error: rest.error, open: rest.open }; };
        try { return await submitReviewedCall({ ...o, getContext: context, callHex: b.w.callHex, origin: { kind: 'direct' }, confirm: async () => { b.reviews++; return await o.confirm(REVIEWED, {}) === true; }, show: (m) => { b.models.push(m); return o.show(m); } }); } finally { done++; }
    };
    const x = await mountForm(form, win, {}, { open: b.open, signer: b.signer, submit });
    const typed = () => [...x.root.querySelectorAll('input,textarea,select')].map(el => el.value).join('|');
    const press = async () => { const n = done; x.q(form.press).disabled = false; x.q(form.press).click(); await x.until(() => done > n); };
    await press();
    assert.equal(b.w.submitted.length, 1, x.line().textContent);
    await b.word('Dropped');
    await x.until(() => /^.{0,2}Not confirmed/.test(x.line().textContent));
    const before = typed(), hash = b.sent[0].hash;
    await press();
    await x.until(() => x.line().textContent.includes(SENT));
    assert.deepEqual([tries, b.counts()], [2, [1, 1, 1]]);
    assert.equal(x.line().getAttribute('data-state'), 'note'); assert.equal(x.line().querySelectorAll('i.bx-info-circle').length, 1);
    assert.deepEqual(links(x.line()), [['/search?q=' + hash, 'Look up the transaction']]); newTab(x.line());
    assert.equal(typed(), before);
    await x.until(() => !x.q(form.press).disabled);
    b.final = { height: 260, nonce: 6 }; await press(); await x.until(() => x.line().textContent.includes('It is over'));
    assert.deepEqual(links(x.line()).map(l => l[1]), ['Your account']); newTab(x.line());
    await press(); assert.deepEqual(b.counts(), [2, 2, 2], 'the press after it goes on');
});

describe('the pages', () => {
    const SCRIPT = readRepo('script.js', import.meta.url), WORKSPACE = readRepo('lib/extrinsic-workspace.js', import.meta.url);
    test('every page with one of the forms gives the memory to it', () => {
        const from = (start, end) => { const at = SCRIPT.indexOf(start); assert.ok(at >= 0, start); return SCRIPT.slice(at, SCRIPT.indexOf(end, at)); };
        for (const [start, end] of [["mountAssetDirectory(document.getElementById('asset-directory')", 'multisigs:'], ["mainTarget === 'preimages' || mainTarget === 'bounties'", 'send:'], ['await mountIdentityEditor(modal, {', 'getSigner:'], ['mountTreasuryMaintenance(root, {', 'getSigner:']])
            assert.match(from(start, end), /getContext: \(\) => \(\{[^;]*\bopen: ?openResults\b/, start);
        assert.match(SCRIPT, /bindStakingTools\([^\n]*pageScope, openResults\);/); assert.match(SCRIPT, /bind\(root, address,[^\n]*pageScope, openResults\);/);
        for (const file of ['account-indices', 'recovery', 'staking-maintenance']) assert.match(readRepo(`lib/${file}-view.js`, import.meta.url), /export function bind\w+\([^)]*,scope,open\)\{?[\s\S]*getContext:[\s\S]*?revision:wallet\.revision\(\),open,/, file);
        const at = SCRIPT.indexOf('mountExtrinsicWorkspace('), call = SCRIPT.slice(at, SCRIPT.indexOf('watch:', at));
        assert.match(call, /open: openResults, getContext:/, 'only pure proxy in the call workspace takes it'); assert.equal(call.split('openResults').length, 2);
        assert.match(WORKSPACE, /mountPure\(q\('\[data-pure\]'\),\{getContext:\(\)=>\(\{\.\.\.getContext\(\),open\}\),/);
    });
    test('the call workspace itself does not use it: it signs as before, and its own memory answers the second press', async () => {
        const b = bench(), win = new Window({ url: 'https://example.org/runtime' }), doc = win.document, touched = []; windows.push(win);
        doc.body.innerHTML = '<div id="editor"></div><div id="submit"></div>';
        const q = (s) => doc.querySelector(s), open = new Proxy({}, { get: (t, k) => { touched.push(String(k)); return undefined; } });
        const ctx = () => ({ ...b.w.context(), registry: b.w.api.registry, metadata: chain.runtimeMetadata, specVersion: 394, transactionVersion: 3, genesisHash: b.w.api.genesisHash.toHex(), source: 'x' });
        const editor = mountScaleCallWorkspace(q('#editor'), { getContext: ctx });
        const ui = mountExtrinsicWorkspace(q('#submit'), { editor, open, getContext: ctx, watch: () => () => {}, multisigs: () => [], writeText: async () => {}, getSigner: async () => b.signer });
        const set = (s, v, type = 'change') => { const el = q(s); el.value = v; el.dispatchEvent(new win.Event(type, { bubbles: true })); };
        set('[data-scale-pallet]', 'System'); set('[data-scale-method]', 'remark'); set('[data-scale-path="args.remark"]', '0x1234', 'input'); q('[data-scale-encode]').click();
        q('[data-review-call]').click();
        await until(() => q('[data-review-confirm]'), () => 'the review: ' + q('#submit').textContent);
        q('.call-review input[type=checkbox]').click(); q('[data-review-confirm]').click();
        await until(() => b.w.submitted.length === 1, () => 'sent: ' + q('#submit').textContent);
        b.sent[0].say('Dropped');
        await until(() => !q('[data-review-call]').disabled, 'the button works again');
        q('[data-review-call]').click();
        await until(() => /Already pending/.test(doc.body.textContent), () => 'its own words: ' + doc.body.innerHTML.slice(-1500));
        assert.equal(b.w.submitted.length, 1);
        assert.deepEqual(touched, []);
        ui.destroy(); editor.destroy();
    });
    test('the Cookie and Storage Notice and the help page say it', () => {
        const row = INDEX_HTML.split('\n').find(l => l.includes('<code>pdex_open_results</code>'));
        assert.match(row, /, or a transaction from a form \(asset, bounty, proposal, proxy and others\), that you sent in the last 30 minutes and whose result was not known yet: /);
        assert.match(row, /Of a form transaction only a fingerprint is kept in place of what it was\. No signature\./); assert.match(row, /A transfer or a form transaction can stay for the full 30 minutes/);
        const topic = JSON.stringify(HELP_TOPICS), item = topic.slice(topic.indexOf('<li><b>Not confirmed</b>'));
        assert.match(item.slice(0, item.indexOf('</li>')), /Send, Stake and the forms do not send the same thing again until the result is known\./);
    });
});
