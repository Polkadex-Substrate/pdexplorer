// Amended 2027-01-01 (the account page with balance tiles): the figures at the top are the tiles Total, Reserved or held and
// Locked and the row Free balance, cut after 4 decimals where the old table rounded; "the table" below means them. The
// breakdown has no tiles of its own there any more, so it is read by its rows. Every scenario is the one it was.
// The balance figures at the top of /account/<address> follow the Balance breakdown under it (#283): after an own action
// (or a transfer to the account on screen) total, reserved, frozen and free change in the same paint as the breakdown,
// go back with a replaced block, and never show an older copy or another account's figures.
//
// Real code: fetchAccountDetails and the lines of script.js that build the known-results store, the post-action core and
// the account figures; the breakdown panel; the tracker; the server's amount format; real spec 393 codecs. Fakes: the
// node (one state per block), the server, which reads the same chain at its own head, and the page's other parts.
// Addresses are the public substrate dev accounts.

import { test, describe, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { Window } from 'happy-dom';
import { readRepo, bodyOf, stripComments } from './helpers/source.js';
import { registryFromMetadata, loadFixture } from './helpers/extrinsic-builders.js';
import { harness, READY, IN1, IN2 } from './helpers/tx-harness.js';
import { createPostAction } from '../lib/post-action.js';
import { createKnownResults } from '../lib/known-results.js';
import { effectsFor } from '../lib/action-effects.js';
import { caughtUp, pollDeadlineMs, samePayload } from '../lib/freshness.js';
import { createAccountFigures } from '../lib/account-figures.js';
import * as locksView from '../lib/balance-locks-view.js';
import { readAccountLocks } from '../lib/balance-locks-chain.js';
import { describeAccountLocks } from '../lib/balance-locks.js';
import { escapeHtml } from '../lib/html-escape.js';
import { ME, OTHER, REGISTRY, success } from './helpers/payout-events.js';

import * as pageView from '../lib/account-page-view.js';
import { accountModel, accountSeo } from '../lib/account-page-model.js';
import { accountExtras } from '../lib/account-answer.js';
import { drawTxPage } from '../lib/tx-page-view.js';

const SCRIPT = readRepo('script.js', import.meta.url);
const line = (start) => { const i = SCRIPT.indexOf(start); assert.ok(i >= 0, 'script.js has no line ' + start); return SCRIPT.slice(i, SCRIPT.indexOf('\n', i)); };
const formatPDEX = vm.runInNewContext(`(${bodyOf(readRepo('server.js', import.meta.url), 'formatPDEX')})`);
const flush = async (n = 16) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const json = (x) => JSON.parse(JSON.stringify(x));
const PDEX = 10n ** 12n;
const P = (x) => BigInt(Math.round(x * 1e4)) * 10n ** 8n;
const BLOCK_OF = { '0xb1': 42, '0xb2': 43, '0xb3': 44 };
const num = (n) => ({ toString: () => String(n), toNumber: () => Number(n) });
const registry = registryFromMetadata(loadFixture('metadata-testnet-393.json').metadata);
const T = (pallet, item, v) => {
    const it = registry.metadata.pallets.find(x => x.name.toString() === pallet).storage.unwrap().items.find(i => i.name.toString() === item);
    const name = registry.createLookupType(it.type.isPlain ? it.type.asPlain : it.type.asMap.value);
    return it.modifier.isOptional ? registry.createType(`Option<${name}>`, v) : registry.createType(name, v);
};
const CONSTS = { balances: { existentialDeposit: num(PDEX) }, babe: { expectedBlockTime: num(12000), epochDuration: num(1200) }, staking: { sessionsPerEra: num(6), bondingDuration: num(28) } };

// One account's balance in planck: st(free, reserved, frozen) in PDEX.
const st = (free, reserved, frozen) => ({ free: P(free), reserved: P(reserved), frozen: P(frozen) });
const START = st(900, 500, 60), THEIRS = st(20, 0, 0);
// What the page must show for it: the table's four rows and the breakdown's figures.
const short = (v) => (Number(v) / 1e12).toLocaleString('en-US', { maximumFractionDigits: 4 });
const four = (s) => ({ total: short(s.free + s.reserved), reserved: short(s.reserved), frozen: short(s.frozen), free: short(s.free) });
const shown = (s) => ({ table: four(s), panel: [s.frozen, s.reserved].filter(v => v > 0n).map(v => `${short(v)} PDEX`).sort() });

// states: block -> { address: balance }; a block without an account keeps the one below it.
function world(states = {}) {
    const chain = { 41: { [ME]: START, [OTHER]: THEIRS }, ...states };
    const at = (n, a) => { for (let b = n; b >= 41; b--) if (chain[b] && chain[b][a]) return chain[b][a]; throw new Error('no state'); };
    const view = (n) => ({ consts: CONSTS, tx: {}, query: {
        system: { account: async (a) => T('System', 'Account', { data: at(n, String(a)) }), number: async () => T('System', 'Number', n) },
        balances: {
            locks: async (a) => { const s = at(n, String(a)); return T('Balances', 'Locks', s.frozen ? [{ id: '0x' + Buffer.from('phrelect').toString('hex'), amount: s.frozen, reasons: 'All' }] : []); },
            freezes: async () => T('Balances', 'Freezes', []), reserves: async () => T('Balances', 'Reserves', []), holds: async () => T('Balances', 'Holds', [])
        },
        staking: { bonded: async () => T('Staking', 'Bonded', null), ledger: async () => T('Staking', 'Ledger', null), nominators: async () => T('Staking', 'Nominators', null), currentEra: async () => T('Staking', 'CurrentEra', 900) }
    } });
    const win = new Window({ url: 'https://explorer.test/account/' + ME, settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
    const doc = win.document;
    doc.body.innerHTML = '<div id="account-details-container"></div>';
    const timers = [];
    const node = { gate: null, head: null };
    const srv = { head: 41, reads: 0, locksFail: false, locksGate: null, edit: null };   // the server; edit changes a /locks answer
    const api = {
        genesisHash: { toHex: () => '0x' + '22'.repeat(32) }, consts: CONSTS, tx: {}, query: {},
        rpc: { chain: { getHeader: async () => { if (node.head == null) throw new Error('no head'); return { number: num(node.head), hash: Object.keys(BLOCK_OF).find(k => BLOCK_OF[k] === node.head) }; } } },
        at: async (h) => { if (node.gate) await node.gate; return view(BLOCK_OF[String(h)]); }
    };
    const fetchApiJson = async (url) => {
        const [, a, locks] = /^\/api\/account\/([^/?]+)(\/locks)?/.exec(url), n = srv.head;
        if (!locks) {
            const s = at(n, a), free = formatPDEX(s.free), reserved = formatPDEX(s.reserved);
            const extras = accountExtras({ address: a, data: s, name: 'Unknown' }, { ed: () => PDEX, role: () => ({}), validators: () => ({ validators: [] }), cached: () => null, label: () => null });
            return json({ account: a, display: 'Unknown', ...extras, balanceTotal: free + reserved, balanceFree: free, balanceReserved: reserved, balanceFrozen: formatPDEX(s.frozen), roles: 'User', rank: null, transactions: [], events: [] });
        }
        const { locksGate, locksFail, edit } = srv;
        srv.reads++;
        const model = json({ address: a, ...describeAccountLocks(await readAccountLocks(view(n), a)), freshness: { v: 1, chainHead: n } });
        if (locksGate) await locksGate;
        if (locksFail) throw new Error('no answer');
        return edit ? edit(model) : model;
    };
    const none = () => {};
    const ctx = {
        console: { log: none, warn: none, error: none }, window: win, document: doc, setTimeout: (f, ms) => { const t = { f, ms, live: true }; timers.push(t); return t; }, clearTimeout: (t) => { if (t) t.live = false; },
        globalApi: api, routeGeneration: 0, accountDetailsContainer: doc.getElementById('account-details-container'), isSameAddress: (a, b) => String(a) === String(b), getDiscussSession: () => null,
        createKnownResults, createPostAction, effectsFor, caughtUp, pollDeadlineMs, samePayload, createAccountFigures, ...locksView, ...pageView, accountModel, accountSeo, drawTxPage, accountRead: 0, spaNavDepth: 0, getStoredWallet: () => null, fetchApiJson,
        stakeRefresh: { known: none, fresh: none, forget: none, expect: none }, walletSections: { claimed: none, unclaimed: none, paintClaimed: none, timer: (f, ms) => ctx.setTimeout(f, ms) },
        stakingEscapeHtml: escapeHtml, itemPager: { mount: none, takePlace: () => null }, updateSeoMeta: none, copyBtnHtml: () => '', watchlistStarButton: () => '', tabsHtml: () => '', helpIcon: () => '', lockActionDeps: () => ({}),
        countdownTick: { touch: none }, mountNominationStatus: none, ensureAddressLabel: none, renderAccountLabelEditor: none, copyToClipboard: none, stakingShortAddress: String, shortAddressLink: String, timeAgo: String, statusBadge: String,
        accountTransfers: { open: (a, rows) => ({ rows }) }, transferColumns: () => [], eventColumns: () => [], makeTable: () => ({}), mountAccountLoadOlder: none, formatLocalDateTime: String, renderApiError: (el, e) => { throw e; }
    };
    vm.createContext(ctx);
    vm.runInContext(['let currentWalletData = null;', line('const knownResults = createKnownResults('), line('const postAction = createPostAction('), line('const accountFigures = createAccountFigures('),
        line('function accountPlace(') + bodyOf(SCRIPT, 'accountPlace').split('\n').slice(1).map(l => '\n' + l).join(''), 'async ' + bodyOf(SCRIPT, 'fetchAccountDetails'), 'globalThis.__g = { post: postAction };'].join('\n'), ctx);
    const cell = (name) => doc.querySelector(name === 'free' ? '[data-acct-free]' : `[data-acct-tile="${name === 'frozen' ? 'locked' : name}"] .value`);
    let sent = 0;
    const w = {
        doc, ctx, node, srv, timers, cell,
        // The two of them, as a user reads them.
        now: () => ({ table: Object.fromEntries(['total', 'reserved', 'frozen', 'free'].map(k => [k, cell(k) ? cell(k).textContent.trim().split(' ')[0] : cell('total').textContent === '0 PDEX' ? '0' : null])),   // an empty account has the tile Total only
            panel: Array.from(doc.querySelectorAll('li.lock-row .lock-row-head .lock-amount'), e => e.textContent).sort() }),
        open: async (a = ME) => { ctx.routeGeneration++; const p = ctx.fetchAccountDetails(a); await flush(); await p; },
        // A transfer from ME that is in a block when in() is called.
        send: async () => {
            const h = harness({ action: { id: 'a' + (++sent), key: 'balances.transfer', params: { amount: '1', to: OTHER } }, registry: REGISTRY, core: ctx.__g.post, hash: '0x' + String(sent).repeat(64),
                getHeader: async (b) => ({ number: num(b === undefined ? 99 : BLOCK_OF[b]) }) });
            h.run.start(); await h.run.send(h.tx, ME, {}); await h.emit(READY);
            return { in: async (status) => { await h.emit(status, [success()]); await flush(); }, replaced: async (hash) => { await h.emit({ type: 'Retracted', asRetracted: hash }); await flush(); } };
        },
        // The user comes back to the tab: the breakdown is read again.
        back: async () => { const n = srv.reads; ctx.__g.post.resume(); await flush(); assert.equal(srv.reads, n + 1, 'no read'); },
        // one entry per distinct paint
        watch: async (run) => { const seen = [JSON.stringify(w.now())]; const note = () => { const s = JSON.stringify(w.now()); if (s !== seen.at(-1)) seen.push(s); }; const p = run(); for (let i = 0; i < 60; i++) { await new Promise(r => setImmediate(r)); note(); } await p; note(); return seen.map(s => JSON.parse(s)); }
    };
    return w;
}
const gate = () => { let open; const p = new Promise(r => { open = r; }); return [p, async () => { open(); await flush(); }]; };

beforeEach(() => { mock.timers.enable({ apis: ['setTimeout'] }); });   // the tracker's own caps
afterEach(() => mock.timers.reset());

const AFTER = st(799.9, 510.25, 75.5), NEXT = st(650.1234, 500, 60);

describe('an own action in a block', () => {
    test('the table and the breakdown show the same new figures in one paint; the words beside them stay', async () => {
        const w = world({ 42: { [ME]: AFTER } });
        await w.open();
        assert.deepEqual(w.now(), shown(START));
        const cells = ['total', 'reserved', 'frozen', 'free'].map(w.cell), words = cells.map(c => c.parentElement.querySelector('.ui-caption').textContent);
        const tx = await w.send();
        assert.deepEqual(await w.watch(() => tx.in(IN1)), [shown(START), shown(AFTER)], 'the two did not change together, once');
        assert.deepEqual(['total', 'reserved', 'frozen', 'free'].map(w.cell), cells, 'a cell was replaced');
        assert.deepEqual(cells.map(c => c.parentElement.querySelector('.ui-caption').textContent), words);
        assert.equal(w.cell('frozen').textContent.trim(), '75.5 PDEX');
    });
    test('the page of the account the PDEX goes to', async () => {
        const got = st(120.5, 0, 0), w = world({ 42: { [ME]: AFTER, [OTHER]: got } });
        await w.open(OTHER);
        const tx = await w.send();
        assert.deepEqual(await w.watch(() => tx.in(IN1)), [shown(THEIRS), shown(got)]);
    });
    test('the breakdown is still loading, or could not be read: the table shows the block all the same', async () => {
        for (const how of ['locksGate', 'locksFail']) {
            const w = world({ 42: { [ME]: AFTER } });
            w.srv[how] = how === 'locksGate' ? new Promise(() => {}) : true;
            await w.open();
            assert.deepEqual(w.now().table, four(START));
            await (await w.send()).in(IN1);
            assert.deepEqual(w.now(), shown(AFTER), how);
        }
    });
});

describe('a replaced block', () => {
    test('both go back, and forward again when the action is in its next block', async () => {
        const w = world({ 42: { [ME]: AFTER }, 43: { [ME]: NEXT } });
        await w.open();
        const tx = await w.send();
        await tx.in(IN1);
        assert.deepEqual(w.now(), shown(AFTER));
        assert.deepEqual(await w.watch(() => tx.replaced('0xb1')), [shown(AFTER), shown(START)]);
        await tx.in(IN2);
        assert.deepEqual(w.now(), shown(NEXT));
    });
    test('two actions: the newer one\'s block replaced leaves the first; the older one\'s leaves the newer', async () => {
        for (const [gone, hash, left] of [[1, '0xb2', AFTER], [0, '0xb1', NEXT]]) {
            const w = world({ 42: { [ME]: AFTER }, 43: { [ME]: NEXT } });
            await w.open();
            const txs = [await w.send(), await w.send()];
            await txs[0].in(IN1); await txs[1].in(IN2);
            assert.deepEqual(w.now(), shown(NEXT));
            await txs[gone].replaced(hash);
            assert.deepEqual(w.now(), shown(left));
            await txs[1 - gone].replaced(gone ? '0xb1' : '0xb2');
            assert.deepEqual(w.now(), shown(START), 'both replaced, and a figure stayed');
        }
    });
    test('replaced before the breakdown was ever read: the table goes back to what the page was opened with', async () => {
        const w = world({ 42: { [ME]: AFTER } });
        w.srv.locksGate = new Promise(() => {});
        await w.open();
        const tx = await w.send();
        await tx.in(IN1);
        assert.deepEqual(w.now().table, four(AFTER));
        await tx.replaced('0xb1');
        assert.deepEqual(w.now().table, four(START));
    });
});

describe('the server\'s copies after an action', () => {
    test('an older one does not take the table back; a newer one is drawn', async () => {
        const w = world({ 42: { [ME]: AFTER }, 43: { [ME]: NEXT } });
        await w.open();
        await (await w.send()).in(IN1);
        await w.back();                                     // read at block 41
        assert.deepEqual(w.now(), shown(AFTER));
        w.srv.head = 43;
        await w.back();
        assert.deepEqual(w.now(), shown(NEXT), 'the newer copy was not drawn');
    });
    test('the page\'s first /locks answer, read before the action and here after it', async () => {
        const w = world({ 42: { [ME]: AFTER } });
        const [p, open] = gate(); w.srv.locksGate = p;
        await w.open();
        await (await w.send()).in(IN1);
        await open();
        assert.deepEqual(w.now(), shown(AFTER));
    });
});

describe('a second visit', () => {
    test('the breakdown remembered from before is older than the page\'s own answer: the table keeps that until /locks answers', async () => {
        const w = world({ 43: { [ME]: NEXT }, 44: { [ME]: AFTER } });
        await w.open(); await w.open(OTHER);
        w.srv.head = 43;
        const [p, open] = gate(); w.srv.locksGate = p;
        w.srv.edit = (m) => ({ ...m, balance: { ...m.balance, free: String(P(650)) } });   // told apart from the page's own answer
        await w.open();
        assert.deepEqual(w.now(), { table: four(NEXT), panel: shown(START).panel });
        await open();
        assert.deepEqual(w.now().table, { ...four(NEXT), free: '650' }, 'the /locks answer did not decide');
    });
    test('/locks fails there: the table keeps the page\'s own answer, also after an own action whose block is replaced', async () => {
        const w = world({ 43: { [ME]: NEXT }, 44: { [ME]: AFTER } });
        await w.open(); await w.open(OTHER);
        w.srv.head = 43; w.srv.locksFail = true;
        await w.open();
        assert.deepEqual(w.now().table, four(NEXT));
        const tx = await w.send();
        await tx.in({ type: 'InBlock', asInBlock: '0xb3' });
        assert.deepEqual(w.now(), shown(AFTER));
        await tx.replaced('0xb3');
        assert.deepEqual(w.now().table, four(NEXT), 'the table went back to a copy older than the page\'s own');
    });
    test('the breakdown remembered is an own action\'s block, which the server does not have yet: the table shows it at once', async () => {
        const w = world({ 42: { [ME]: AFTER } });
        await w.open();
        const tx = await w.send();
        await tx.in(IN1);
        await w.open(OTHER);
        const [p, open] = gate(); w.srv.locksGate = p;
        await w.open();
        assert.deepEqual(w.now(), shown(AFTER));
        await open();
        assert.deepEqual(w.now(), shown(AFTER), 'the older /locks answer took it back');
        await tx.replaced('0xb1');
        assert.deepEqual(w.now(), shown(START));
    });
    test('an own action\'s block from minutes ago is not newer than the page\'s own answer: /locks fails, and the table keeps that', async () => {
        const w = world({ 42: { [ME]: AFTER }, 44: { [ME]: NEXT } });
        await w.open();
        await (await w.send()).in(IN1);
        assert.deepEqual(w.now(), shown(AFTER));
        await w.open(OTHER);
        const late = Date.now() + 300000, clock = mock.method(Date, 'now', () => late);
        try {
            w.srv.head = 44; w.srv.locksFail = true;
            const [p, open] = gate(); w.srv.locksGate = p;
            const opened = w.open(); await flush();
            assert.deepEqual(w.now(), { table: four(NEXT), panel: shown(AFTER).panel }, 'before /locks answers');
            await open(); await opened;
            assert.deepEqual(w.now(), { table: four(NEXT), panel: shown(AFTER).panel });
            w.srv.head = 41; w.srv.locksFail = false;            // a server that is still behind: the breakdown decides
            await w.open();
            assert.deepEqual(w.now(), shown(AFTER));
        } finally { clock.mock.restore(); }
    });
    test('both server answers are older than the breakdown remembered: the table follows the breakdown', async () => {
        const w = world({ 43: { [ME]: NEXT } });
        w.srv.head = 43;
        await w.open(); await w.open(OTHER);
        w.srv.head = 41;
        await w.open();
        assert.deepEqual(w.now(), shown(NEXT));
    });
});

// Reviewed (#283): what a remembered breakdown may do to the page's own answer when /locks does not come.
describe('a second visit just after an own action', () => {
    const visit = async (states, now) => {
        const w = world(states);
        await w.open();
        const tx = await w.send();
        await tx.in(IN1);
        await w.open(OTHER);
        Object.assign(w.srv, now);
        return { w, tx };
    };
    test('/locks fails: the table goes back to the page\'s own answer, which may be of a later block', async () => {
        const { w } = await visit({ 42: { [ME]: AFTER }, 44: { [ME]: NEXT } }, { head: 44, locksFail: true });
        await w.open();
        assert.deepEqual(w.now().table, four(NEXT));
        w.srv.locksFail = false;
        await w.back();
        assert.deepEqual(w.now(), shown(NEXT));
    });
    test('the block is replaced before /locks answers: the table shows the page\'s own answer, not the one of the first visit', async () => {
        for (const locksFail of [true, false]) {
            const { w, tx } = await visit({ 42: { [ME]: AFTER }, 44: { [ME]: NEXT } }, { head: 44, locksFail });
            const [p, open] = gate(); if (!locksFail) w.srv.locksGate = p;
            await w.open();
            await tx.replaced('0xb1');
            assert.deepEqual(w.now().table, four(NEXT));
            await open();
            assert.deepEqual(w.now().table, four(NEXT));
        }
    });
    test('a server copy came after the action: it is older than the page\'s own answer like any other', async () => {
        const w = world({ 42: { [ME]: AFTER }, 43: { [ME]: st(700, 500, 60) }, 44: { [ME]: NEXT } });
        await w.open();
        await (await w.send()).in(IN1);
        w.srv.head = 43;
        await w.back();
        await w.open(OTHER);
        w.srv.head = 44; w.srv.locksGate = gate()[0];
        w.open(); await flush();
        assert.deepEqual(w.now().table, four(NEXT));
    });
    test('an action read late, then the newer one\'s block replaced: it is an own action\'s block too', async () => {
        const w = world({ 42: { [ME]: AFTER }, 43: { [ME]: NEXT } });
        await w.open();
        const first = await w.send(), second = await w.send();
        const [p, open] = gate(); w.node.gate = p;
        await first.in(IN1);
        w.node.gate = null;
        await second.in(IN2);
        await open();
        assert.deepEqual(w.now(), shown(NEXT));
        await second.replaced('0xb2');
        assert.deepEqual(w.now(), shown(AFTER));
        await w.open(OTHER);
        w.srv.locksGate = gate()[0];
        w.open(); await flush();
        assert.deepEqual(w.now(), shown(AFTER));
    });
});

describe('answers that say nothing', () => {
    test('/locks fails: the table keeps what it has', async () => {
        const w = world({ 42: { [ME]: AFTER } });
        await w.open();
        await (await w.send()).in(IN1);
        w.srv.locksFail = true;
        await w.back();
        assert.deepEqual(w.now().table, four(AFTER));
        w.srv.head = 41;
        await w.open(OTHER);
        assert.deepEqual(w.now().table, four(THEIRS));
    });
    test('a missing or malformed amount leaves its cell alone; the good ones beside it are drawn', async () => {
        for (const bad of [undefined, null, '', ' ', 'NaN', '-5000000000000', '1.5', '0x10', '1e12', 5e12, {}, [], true]) {
            for (const [key, field] of [['total', 'total'], ['reserved', 'reserved'], ['frozen', 'locked'], ['free', 'free']]) {
                const w = world();
                w.srv.edit = (m) => ({ ...m, balance: { ...m.balance, total: String(P(7)), reserved: String(P(5)), locked: String(P(1)), free: String(P(2)), [field]: bad } });
                await w.open();
                assert.deepEqual(w.now().table, { total: '7', reserved: '5', frozen: '1', free: '2', [key]: four(START)[key] }, `${key}: ${JSON.stringify(bad)}`);
            }
        }
    });
    test('an answer with no balance leaves all four', async () => {
        for (const balance of [undefined, null, {}, 'x']) {
            const w = world();
            w.srv.edit = (m) => ({ ...m, balance });
            await w.open();
            assert.deepEqual(w.now().table, four(START));
        }
    });
    test('a callback that throws is called and never breaks the breakdown', async () => {
        const w = world();
        const el = w.doc.createElement('div'); w.doc.body.appendChild(el);
        const model = json({ address: ME, ...describeAccountLocks({ free: String(P(9)), reserved: '0', frozen: '0', ed: '1' }) });
        let calls = 0;
        await locksView.mountBalanceLocks(el, ME, { fetchJson: async () => model, onModel: () => { calls++; throw new Error('boom'); } });
        assert.equal(calls, 1);
        assert.equal(el.querySelector('[data-lock-figure="total"]').textContent, '9 PDEX');
        assert.equal(el.querySelector('section').hasAttribute('aria-busy'), false);
    });
});

describe('another account opened meanwhile', () => {
    test('late answers for the first one, from the server and from the node, write nothing into the second one\'s table', async () => {
        const w = world({ 42: { [ME]: AFTER } });
        const [p, open] = gate(); w.srv.locksGate = p;
        await w.open();
        const old = w.cell('total').closest('.ui-tiles');
        const [q, answer] = gate(); w.node.gate = q;
        const tx = await w.send();
        await tx.in(IN1);
        w.srv.locksGate = null;
        await w.open(OTHER);
        await answer(); await open(); await flush();
        assert.deepEqual(w.now(), shown(THEIRS));
        assert.ok(!old.isConnected && old !== w.cell('total').closest('.ui-tiles'));
        await tx.replaced('0xb1');
        assert.deepEqual(w.now(), shown(THEIRS));
    });
    test('a panel whose slot shows another account now tells its page nothing', async () => {
        const w = world();
        const el = w.doc.createElement('div'); w.doc.body.appendChild(el);
        const model = (free) => json(describeAccountLocks({ free: String(P(free)), reserved: '0', frozen: '0', ed: '1' }));
        const [p, open] = gate(), told = [];
        const first = locksView.mountBalanceLocks(el, ME, { fetchJson: async () => { await p; return model(1); }, onModel: (m) => told.push(['first', m && m.balance.free]) });
        await locksView.mountBalanceLocks(el, OTHER, { fetchJson: async () => model(2), onModel: (m) => told.push(['second', m && m.balance.free]) });
        await open(); await first;
        assert.deepEqual(told, [['second', String(P(2))]]);
    });
});

describe('the table by itself', () => {
    test('it writes only into the cells it was made for', () => {
        const w = world(), root = w.doc.createElement('div'), free = (el) => el.querySelector('[data-acct-free]');
        const answer = (v) => ({ account: ME, balance: { total: String(P(v)), free: String(P(v)), reserved: '0', locked: '0', transferable: '0' } }), rows = (v) => pageView.accountPageHtml(accountModel(answer(v)), { depth: 0 });
        w.doc.body.innerHTML = rows(3);
        w.doc.body.appendChild(root);
        root.innerHTML = rows(1);
        const draw = pageView.followBalance(root, answer(1)), old = free(root);
        root.innerHTML = rows(2);
        draw({ balance: { free: String(P(7)) } });
        assert.deepEqual([old, free(root), free(w.doc.body)].map(e => e.textContent), ['7 PDEX', '2 PDEX', '3 PDEX']);
    });
});

describe('the amounts', () => {
    // The page as opened (the server's numbers, toFixed(4)), then the /locks answer for the same block drawn over it.
    const both = async (planck, reserved = 0n) => {
        const w = world({ 41: { [ME]: { free: planck, reserved, frozen: planck }, [OTHER]: THEIRS } });
        const [p, open] = gate(); w.srv.locksGate = p;
        await w.open();
        const before = w.now().table;
        await open();
        return [before, w.now().table];
    };
    test('nothing moved: the last decimal does not either', async () => {
        for (const planck of [0n, 1n, 150000000n, 5000350000000n, 49999999n, 50000000n, 50000001n, 1000050000000n, 1000150000000n, 1000250000000n, 123450000000n, 999999950000000n, 9007199254740991n, 1234567890123456n])
            { const [before, after] = await both(planck); assert.deepEqual(after, before, String(planck)); }
    });
    test('nor for a large balance, or a total of two amounts', async () => {
        for (const [free, reserved] of [[3683089550000000n, 3074757200000000n], [3086454078750000000n, 0n], [9007199254740993n, 0n], [19999999000050000000n, 50000000n]])
            { const [before, after] = await both(free, reserved); assert.deepEqual(after, before, String(free)); }
    });
    test('a balance larger than a double holds keeps every digit, cut and never rounded up', async () => {
        for (const [planck, want] of [[1234567890123456789012345n, '1,234,567,890,123.4567'], [99999999999999999999999999n, '99,999,999,999,999.9999'], [98765432109876000649999999n, '98,765,432,109,876.0006'], [98765432109876000650000000n, '98,765,432,109,876.0006'], [20000000000050000000n, '20,000,000']])
            { const [, after] = await both(planck); assert.deepEqual(after, { total: want, reserved: '0', frozen: want, free: want }); }
    });
});

describe('wiring', () => {
    test('the account page hands its table to the panel; My Account hands it nothing', () => {
        const code = stripComments(SCRIPT), calls = code.split('mountBalanceLocks(').slice(1).map(c => c.slice(0, c.indexOf('});')));
        assert.equal(calls.length, 2);
        const [account, wallet] = ['account-locks-slot', 'wallet-locks-slot'].map(id => calls.find(c => c.includes(id)));
        assert.match(account, /onModel:/);
        assert.doesNotMatch(wallet, /onModel/);
    });
});
