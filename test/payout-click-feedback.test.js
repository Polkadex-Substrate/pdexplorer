// A click on Sign and pay out always answers (cto-team/design/payout-click-feedback-spec.md). CEO report, 2026-12-22:
// the review was on screen, the button enabled, and a click showed nothing: the chain read before signing, or the wallet
// extension, never answered, the button looked idle and every later click was ignored.
//
// The real openPayoutModal, openValidatorPayoutModal, submitPayoutTx, submitSignedTx and resolveWalletSigner are lifted
// from script.js into a vm on index.html's own body (happy-dom), with the real wallet session, wallet sources, payout
// sequence and signing tracker (lib/tx-submit.js). Fakes: the chain (the test holds Staking.Bonded), the wallets (the test
// holds enable() and the signature) and the clock (setTimeout is mocked inside each test and reset there). Nothing is
// signed: a "signature request" is a call of the fake transaction's signAsync, a "send" a call of its send().
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { bodyOf } from './helpers/source.js';
import { escapeHtml } from '../lib/html-escape.js';
import { payoutSignSet } from '../lib/payout-refresh.js';
import * as split from '../lib/payout-split.js';
import * as VP from '../lib/validator-payout.js';
import { createWalletSession } from '../lib/wallet-session.js';
import { createSourceRegistry, signingKeys, findSigner } from '../lib/wallet-sources.js';
import { trackSignedTx, WALLET_CHANGED_STALE } from '../lib/tx-submit.js';
import { buildTxModel, BUTTON_STAGE_TEXT } from '../lib/tx-status.js';

const load = async (p) => { try { return await import(p); } catch (e) { if (e && e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; } };
const signWait = await load('../lib/sign-wait.js');
const need = (n) => { assert.ok(signWait[n], `lib/sign-wait.js has no ${n}`); return signWait[n]; };
const SCRIPT = readFileSync(new URL('../script.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const BODY = HTML.slice(HTML.indexOf('<body'), HTML.lastIndexOf('</body>') + 7).replace(/^<body[^>]*>/, '').replace(/<\/body>$/, '').replace(/<script[\s\S]*?<\/script>/g, '');
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setImmediate(r)); };
const lift = (name) => (SCRIPT.includes(`async function ${name}(`) ? 'async ' : '') + bodyOf(SCRIPT, name) + '\n';
const defer = () => { const d = {}; d.promise = new Promise((res, rej) => { d.resolve = res; d.reject = rej; }); return d; };

const ME = 'espMeSigner1111111111111111111111111111111111111';
const OTHER = 'espOtherSigner222222222222222222222222222222222222';
const VAL = 'espValidatorStash33333333333333333333333333333333';
const IDLE = 'Sign and pay out';
const CHECKING = 'Checking…', OPEN_WALLET = 'Open your wallet…';
const BONDED_FAILED = split.PAYOUT_SPLIT_TEXT.bondedReadFailed;
const SILENT = 'Your wallet did not answer. Open the wallet extension, unlock it, then try again. Nothing was sent.';
const CHANGED = 'Your connected account changed. Check the details and sign again.';
const some = (v) => ({ isSome: true, isNone: false, unwrap: () => v });

function world(t, { mode = 'validator', source = 'polkadot-js', extra = [], multisig = false } = {}) {
    const st = { bonded: null, callable: null, bondedReads: 0, enable: null, enables: [], signs: [], sends: 0, reviews: [], notices: [], cards: [] };
    const weighable = (n) => ({
        method: { toHex: () => '0x00' }, encodedLength: 60 * n,
        paymentInfo: async () => ({ weight: { refTime: 10n * BigInt(n), proofSize: 10n * BigInt(n) }, partialFee: 5_600_000_000n }),
        signAsync: (address) => { const d = defer(); st.signs.push({ address, ...d }); return d.promise.then(() => ({ send: async () => { st.sends++; return () => {}; } })); }
    });
    const api = {
        registry: {}, on() {}, off() {},
        consts: { system: { blockWeights: { perClass: { normal: { maxExtrinsic: { refTime: 10n ** 9n, proofSize: 10n ** 9n } } } }, blockLength: { max: { normal: 5_000_000n } } }, staking: { historyDepth: 84 } },
        tx: { staking: { payoutStakersByPage: () => weighable(1), payoutStakers: () => weighable(1) }, utility: { forceBatch: (c) => weighable(c.length) } },
        rpc: { chain: { getHeader: async () => ({ number: { toNumber: () => 9 } }) } },
        query: { staking: { currentEra: async () => some('1295'), claimedRewards: async () => [], erasStakersOverview: async () => some({ pageCount: 1 }),
            bonded: (v) => { st.bondedReads++; return st.bonded ? st.bonded.promise.then(() => some(v)) : Promise.resolve(some(v)); } } }
    };
    // Every wallet: enable() is answered at once, or held by the test (st.enable), then lists both accounts.
    const wallet = (key, held) => ({ enable: () => { st.enables.push(key);
        const ext = { accounts: { get: async () => (held === 'empty' ? [] : [{ address: ME }, { address: OTHER }]) }, signer: { key } };
        return st.enable && held !== false ? st.enable.promise.then(() => ext) : Promise.resolve(ext); } });
    const providers = { [source]: wallet(source, source === 'walletconnect' ? false : extra.length ? 'empty' : true) };
    for (const key of extra) providers[key] = wallet(key, true);
    const mem = new Map();
    const storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: (k) => { mem.delete(k); } };
    const same = (a, b) => String(a) === String(b);
    const session = createWalletSession({ storage, toAddress: (a) => a, isSame: same, isValid: () => true, revokeDiscuss: () => {}, onChange: () => {} });
    session.select(ME, source);
    const sources = createSourceRegistry({ getInjected: () => providers });
    const win = new Window({ url: 'https://explorer.test/validator/' + VAL, settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
    const doc = win.document;
    doc.body.innerHTML = BODY;
    const own = [{ era: 1293, validator: VAL, amount: 1.5 }, { era: 1294, validator: VAL, amount: 1.5 }];
    const ctx = vm.createContext({
        window: win, document: doc, console, setTimeout: (...a) => setTimeout(...a), clearTimeout: (...a) => clearTimeout(...a),
        Promise, Map, Set, Array, Object, Number, String, BigInt, JSON, Math, Error, Date,
        walletSession: session, walletSources: sources, signingKeys, findSigner, allInjected: () => providers,
        getStoredWallet: () => session.connected(), isSameAddress: same, isMobileDevice: () => false,
        liveRuntimeError: () => null, capabilitySession: { error: () => null, signingCheck: () => () => true }, assertCallableTransaction: async () => { if (st.callable) await st.callable.promise; },
        multisigStore: { find: () => (multisig ? { address: ME, name: 'Team' } : null) }, multisigUI: { review: async (o) => { st.reviews.push(o); } },
        postAction: { observe: () => ({ show: (f) => f, stage: (f) => f }) }, trackSignedTx, WALLET_CHANGED_STALE,
        showTxStatus: (...a) => { const m = buildTxModel(...a); st.cards.push(m); return m; }, showTxNotice: (m) => st.notices.push(m),
        stakingEscapeHtml: escapeHtml, stakingFormatPDEX: (n) => Number(n || 0).toFixed(4), stakingFormatNumber: (n) => String(n), stakingShortAddress: (a) => String(a).slice(0, 8),
        payoutSignerName: (a) => (a === ME ? 'Me' : 'Other'), payoutSignSet, globalApi: api, currentWalletData: { address: ME },
        payoutRefresh: { model: () => ({ button: 'enabled', payable: own, payableTotal: 3 }), signable: () => own, modalLine: () => {}, paint: () => {},
            rowsHtml: (es) => es.map(e => `<div class="payout-entry" data-key="${e.era}:${e.validator}">Era ${e.era}</div>`).join('') },
        ...split, ...VP, ...signWait
    });
    vm.runInContext(['const PAYOUT_BATCH_MAX = 30;', 'let payoutRun = null;',
        ...['openValidatorPayoutModal', 'openPayoutModal', 'submitPayoutTx', 'batchTx', 'buildPayoutCall', 'payoutWeigher', 'resolveWalletSigner', 'submitSignedTx'].map(lift)].join('\n'), ctx);
    const btn = doc.getElementById('submit-payout-tx-btn'), modal = doc.getElementById('payout-modal'), note = doc.getElementById('payout-modal-error');
    btn.addEventListener('click', () => { ctx.submitPayoutTx(); });
    const view = { validator: VAL, name: 'Alice', eras: 2, total: 3, entries: [{ era: 1293, page: 0, stakers: 3, amount: 1.5, validator: VAL }, { era: 1294, page: 0, stakers: 3, amount: 1.5, validator: VAL }], paid: () => {}, nothingLeft: () => {} };
    return { st, ctx, doc, session, modal, sources,
        open: async () => { if (mode === 'validator') ctx.openValidatorPayoutModal(view); else ctx.openPayoutModal(); await flush(); },
        click: () => btn.click(),
        // A click that reaches the handler whatever the button says (a second listener, a key held down).
        force: async () => { ctx.submitPayoutTx(); await flush(); },
        close: () => { modal.style.display = 'none'; },
        after: async (ms) => { t.mock.timers.tick(ms); await flush(); },
        button: () => ({ disabled: btn.disabled, busy: btn.getAttribute('aria-busy'), text: norm(btn.textContent) }),
        text: () => norm(note.textContent), state: () => note.getAttribute('data-state'),
        async end() { for (const d of [st.bonded, st.enable, st.callable]) if (d) d.resolve(); await flush(); await win.happyDOM.close(); } };
}
const busy = (text) => ({ disabled: true, busy: 'true', text });
const idle = { disabled: false, busy: null, text: IDLE };
// One test: the clock is mocked in it, and the clock, the window and every held promise are released in it.
const scene = (name, opts, fn) => test(name, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const w = world(t, opts);
    try { await fn(w); } finally { await w.end(); t.mock.timers.reset(); }
});

for (const mode of ['validator', 'own']) {
    describe(`${mode === 'own' ? 'own-account' : 'validator'} Pay out: the click answers`, () => {
        scene('the chain read never settles: Checking at once, later clicks ignored, 15 s later a readable failure and a usable button', { mode }, async (w) => {
            await w.open();
            assert.deepEqual(w.button(), idle);
            const reads = w.st.bondedReads;
            w.st.bonded = defer();
            w.click();
            assert.deepEqual(w.button(), busy(CHECKING), 'the click left the button idle');
            await flush();
            assert.deepEqual(w.button(), busy(CHECKING));
            await w.force();
            assert.equal(w.st.bondedReads, reads + 1, 'a click during the check started another one');
            await w.after(14_999);
            assert.deepEqual(w.button(), busy(CHECKING), 'the check was cut before 15 s');
            await w.after(1);
            assert.equal(w.text(), BONDED_FAILED);
            assert.equal(w.state(), 'error');
            assert.deepEqual(w.button(), idle, 'the button is not usable again');
            w.st.bonded.resolve();   // the chain answers after the limit
            await flush();
            assert.deepEqual([w.st.enables.length, w.st.signs.length, w.st.sends], [0, 0, 0], 'a late chain answer went on to the wallet');
            assert.equal(w.text(), BONDED_FAILED);
            w.st.bonded = null;
            w.click(); await flush();   // checks again and offers the part
            assert.match(w.text(), /^This signature pays out 2 /);
            assert.deepEqual(w.button(), idle);
        });
        scene('the chain read fails: the button comes back with the reason', { mode }, async (w) => {
            await w.open();
            w.st.bonded = defer();
            w.click();
            assert.deepEqual(w.button(), busy(CHECKING));
            w.st.bonded.reject(new Error('rpc down'));
            await flush();
            assert.equal(w.text(), BONDED_FAILED);
            assert.deepEqual(w.button(), idle);
        });
        scene('the wallet never answers: Open your wallet, 60 s later the reason; an approval after that signs nothing, and the next try works', { mode }, async (w) => {
            await w.open();
            w.st.enable = defer();
            w.click(); await flush();
            assert.deepEqual(w.button(), busy(OPEN_WALLET), 'nothing says the wallet is waited for');
            await w.force();
            assert.equal(w.st.enables.length, 1);
            await w.after(59_999);
            assert.deepEqual(w.button(), busy(OPEN_WALLET), 'the wallet wait was cut before 60 s');
            await w.after(1);
            assert.equal(w.text(), SILENT);
            assert.equal(w.state(), 'error');
            assert.deepEqual(w.button(), idle);
            w.st.enable.resolve();
            await flush();
            assert.deepEqual([w.st.signs.length, w.st.sends], [0, 0], 'a late wallet answer became a signature request');
            assert.equal(w.text(), SILENT);
            w.click(); await flush();
            assert.deepEqual(w.button(), idle);
            w.click(); await flush();
            assert.equal(w.st.signs.length, 1, 'the next try does not reach the wallet');
            assert.equal(w.st.enables.length, 1, 'the wallet was asked for access twice');
        });
        scene('the wallet answers: the tracker takes the button over, one signature request whatever is clicked, one send', { mode }, async (w) => {
            await w.open();
            w.st.enable = defer();
            w.click(); await flush();
            assert.deepEqual(w.button(), busy(OPEN_WALLET));
            w.st.enable.resolve(); await flush();
            assert.deepEqual(w.button(), busy(norm(BUTTON_STAGE_TEXT.signing)));
            await w.force(); await w.force();
            assert.equal(w.st.signs.length, 1);
            await w.after(61_000);   // the limits do not run on once the wallet has the request
            assert.deepEqual(w.button(), busy(norm(BUTTON_STAGE_TEXT.signing)));
            w.st.signs[0].resolve(); await flush();
            assert.equal(w.st.sends, 1);
        });
        scene('closed during Checking: the wallet is never asked; reopening works at once', { mode }, async (w) => {
            await w.open();
            w.st.bonded = defer();
            w.click(); await flush();
            assert.deepEqual(w.button(), busy(CHECKING));
            w.close();
            const first = w.st.bonded;
            w.st.bonded = null;
            await w.open();
            assert.deepEqual(w.button(), idle, 'the reopened modal kept the old attempt\'s button');
            const review = w.text();
            first.resolve(); await flush();
            assert.deepEqual([w.st.enables.length, w.st.signs.length], [0, 0], 'a closed attempt went on to the wallet');
            assert.equal(w.text(), review);
            assert.deepEqual(w.button(), idle);
            w.click(); await flush();
            assert.equal(w.st.signs.length, 1);
        });
        scene('closed during Checking and left closed: nothing is asked', { mode }, async (w) => {
            await w.open();
            w.st.bonded = defer();
            w.click(); await flush();
            assert.deepEqual(w.button(), busy(CHECKING));
            w.close();
            w.st.bonded.resolve(); await flush();
            assert.deepEqual([w.st.enables.length, w.st.signs.length], [0, 0]);
            assert.notEqual(vm.runInContext('payoutRun.seq.view().phase', w.ctx), 'signing', 'the ended attempt still counts as signing');
        });
        scene('closed during Open your wallet, then reopened: the old answer signs nothing; a new click is one signature request', { mode }, async (w) => {
            await w.open();
            w.st.enable = defer();
            w.click(); await flush();
            assert.deepEqual(w.button(), busy(OPEN_WALLET));
            w.close();
            await w.open();
            assert.deepEqual(w.button(), idle);
            w.click(); await flush();
            assert.deepEqual(w.button(), busy(OPEN_WALLET));
            w.st.enable.resolve(); await flush();
            assert.equal(w.st.signs.length, 1, 'the closed attempt and the new one both asked, or neither');
            assert.equal(w.st.enables.length, 1);
        });
        scene('closed during Open your wallet and left closed: the answer signs nothing and the attempt is over', { mode }, async (w) => {
            await w.open();
            w.st.enable = defer();
            w.click(); await flush();
            assert.deepEqual(w.button(), busy(OPEN_WALLET));
            w.close();
            w.st.enable.resolve(); await flush();
            assert.deepEqual([w.st.signs.length, w.st.sends], [0, 0]);
            assert.notEqual(vm.runInContext('payoutRun.seq.view().phase', w.ctx), 'signing');
        });
        scene('the account changes during Checking: nothing is asked of the new account, and the modal says why', { mode }, async (w) => {
            await w.open();
            w.st.bonded = defer();
            w.click(); await flush();
            assert.deepEqual(w.button(), busy(CHECKING));
            w.session.select(OTHER, 'polkadot-js');
            w.ctx.currentWalletData = { address: OTHER };
            w.st.bonded.resolve(); await flush();
            assert.deepEqual([w.st.enables.length, w.st.signs.length], [0, 0], 'the new account was asked to sign the old review');
            assert.match(w.text(), /^Your connected account changed\. Check the details and sign again\. This signature pays out 2 /);
            assert.deepEqual(w.button(), idle);
        });
        scene('the account changes away and back during Checking: the request is out of date, nothing is asked', { mode }, async (w) => {
            await w.open();
            w.st.bonded = defer();
            w.click(); await flush();
            assert.deepEqual(w.button(), busy(CHECKING));
            w.session.select(OTHER, 'polkadot-js'); w.session.select(ME, 'polkadot-js');
            w.st.bonded.resolve(); await flush();
            assert.deepEqual([w.st.enables.length, w.st.signs.length], [0, 0]);
        });
        scene('the account changes during Open your wallet: the answer signs nothing', { mode }, async (w) => {
            await w.open();
            w.st.enable = defer();
            w.click(); await flush();
            assert.deepEqual(w.button(), busy(OPEN_WALLET));
            w.session.select(OTHER, 'polkadot-js');
            w.st.enable.resolve(); await flush();
            assert.deepEqual([w.st.signs.length, w.st.sends], [0, 0]);
            assert.equal(w.state(), 'error');
            assert.deepEqual(w.button(), idle);
        });
        scene('a click after the account changed checks again and says why', { mode }, async (w) => {
            await w.open();
            w.session.select(OTHER, 'polkadot-js');
            w.ctx.currentWalletData = { address: OTHER };
            w.click(); await flush();
            assert.equal(w.st.signs.length, 0);
            assert.ok(w.text().startsWith(CHANGED + ' This signature pays out 2 '), w.text());
            assert.equal(w.state(), 'note');
            w.click(); await flush();
            assert.deepEqual(w.st.signs.map(s => s.address), [OTHER]);
            assert.ok(!w.text().includes(CHANGED), 'the reason stayed after the new click');
        });
        scene('WalletConnect: the phone has its own 3 minutes; the 60 s limit does not cut it', { mode, source: 'walletconnect' }, async (w) => {
            await w.open();
            w.st.bonded = defer();
            w.click();
            assert.deepEqual(w.button(), busy(CHECKING));
            w.st.bonded.resolve(); await flush();
            assert.equal(w.st.signs.length, 1, 'the phone was not asked');
            await w.after(120_000);
            assert.deepEqual(w.button(), busy(norm(BUTTON_STAGE_TEXT.signing)));
            assert.notEqual(w.text(), SILENT);
            w.st.signs[0].resolve(); await flush();
            assert.equal(w.st.sends, 1, 'an approval on the phone after 2 minutes was thrown away');
        });
        scene('a multisig: the review opens once and the button is given back', { mode, multisig: true }, async (w) => {
            await w.open();
            w.st.bonded = defer();
            w.click();
            assert.deepEqual(w.button(), busy(CHECKING));
            w.st.bonded.resolve(); await flush();
            assert.equal(w.st.reviews.length, 1);
            assert.deepEqual(w.button(), idle);
        });
        scene('a multisig closed during Checking: no review opens', { mode, multisig: true }, async (w) => {
            await w.open();
            w.st.bonded = defer();
            w.click();
            assert.deepEqual(w.button(), busy(CHECKING));
            w.close();
            w.st.bonded.resolve(); await flush();
            assert.equal(w.st.reviews.length, 0);
        });
        scene('a multisig closed while its call is being checked: no review opens over the page', { mode, multisig: true }, async (w) => {
            await w.open();
            w.st.callable = defer();
            w.click(); await flush();
            assert.deepEqual(w.button(), busy(CHECKING));
            w.close();
            w.st.callable.resolve(); await flush();
            assert.equal(w.st.reviews.length, 0);
            assert.notEqual(vm.runInContext('payoutRun.seq.view().phase', w.ctx), 'signing');
        });
    });
}

describe('validator Pay out: the account is gone', () => {
    scene('disconnected before the click: the modal says why instead of nothing', {}, async (w) => {
        await w.open();
        w.session.disconnect();
        w.click(); await flush();
        assert.equal(w.text(), CHANGED);
        assert.equal(w.st.signs.length, 0);
    });
});

describe('the wallet limit is in resolveWalletSigner, so every signed action has it', () => {
    scene('another action with a silent wallet: the same words after 60 s, and a late approval signs nothing', {}, async (w) => {
        w.st.enable = defer();
        const errors = [];
        const done = w.ctx.submitSignedTx({ buildTx: (api) => api.tx.staking.payoutStakers(), label: 'Transfer', action: { key: 'balances.transfer' }, onError: (m) => errors.push(m) });
        await flush();
        assert.equal(w.st.enables.length, 1);
        await w.after(60_000);
        assert.deepEqual(errors, [SILENT]);
        await done;
        w.st.enable.resolve(); await flush();
        assert.deepEqual([w.st.signs.length, w.st.sends], [0, 0]);
    });
    scene('after the limit no other wallet is asked: the late answer of the first does not open a second popup', { extra: ['talisman'] }, async (w) => {
        w.session.rememberSource('talisman');
        w.st.enable = defer();
        const errors = [];
        const done = w.ctx.submitSignedTx({ buildTx: (api) => api.tx.staking.payoutStakers(), label: 'Transfer', action: { key: 'balances.transfer' }, onError: (m) => errors.push(m) });
        await flush();
        assert.deepEqual(w.st.enables, ['polkadot-js']);
        await w.after(60_000);
        assert.deepEqual(errors, [SILENT]);
        await done;
        w.st.enable.resolve(); await flush();
        assert.deepEqual(w.st.enables, ['polkadot-js'], 'a second wallet was asked after the attempt ended');
    });
});

describe('lib/sign-wait.js withinTime', () => {
    test('an answer in time is passed on and the timer is cleared; a failure too', async (t) => {
        const withinTime = need('withinTime');
        t.mock.timers.enable({ apis: ['setTimeout'] });
        try {
            assert.equal(await withinTime(Promise.resolve(7), 50), 7);
            await assert.rejects(withinTime(Promise.reject(new Error('no')), 50), (e) => e.message === 'no' && !e.timedOut);
            const slow = withinTime(new Promise(() => {}), 50);
            t.mock.timers.tick(50);
            await assert.rejects(slow, (e) => e.timedOut === true);
        } finally { t.mock.timers.reset(); }
    });
    test('a page that slept (its timers suspended): an answer past the limit is late even if the timer has not run', async (t) => {
        const withinTime = need('withinTime');
        t.mock.timers.enable({ apis: ['setTimeout'] });
        try {
            let now = 1000;
            const d = defer();
            const p = withinTime(d.promise, 50, () => now);
            now = 1051;
            d.resolve('late');
            await assert.rejects(p, (e) => e.timedOut === true);
        } finally { t.mock.timers.reset(); }
    });
});

describe('the validator modal\'s layout (spec 8)', () => {
    scene('Signed by and the fee are captions, and the blue panel has space under it', {}, async (w) => {
        await w.open();
        for (const id of ['payout-vp-signer', 'payout-vp-fee']) {
            const p = w.doc.getElementById(id);
            assert.ok(p.classList.contains('ui-caption'), `#${id} is not caption size`);
            assert.equal(p.getAttribute('style'), null);
        }
        const rule = /^#payout-vp-guide \{ margin-bottom: (\d+)px; \}$/m.exec(CSS);
        assert.ok(rule && Number(rule[1]) >= 12, 'the panel touches the paragraph under it');
    });
});
