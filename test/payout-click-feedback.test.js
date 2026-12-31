// A click on Sign and pay out always answers (cto-team/design/payout-click-feedback-spec.md). CEO report, 2026-12-22:
// the review was on screen, the button enabled, and a click showed nothing: the chain read before signing, or the wallet
// extension, never answered, the button looked idle and every later click was ignored.
//
// The real openPayoutModal, openValidatorPayoutModal, submitPayoutTx, submitSignedTx and resolveWalletSigner are lifted
// from script.js into a vm on index.html's own body (happy-dom), with the real wallet session, wallet sources, payout
// sequence and signing tracker (lib/tx-submit.js). Fakes: the chain (the test holds Staking.Bonded), the wallets (the test
// holds enable() and the signature) and the clock (setTimeout is mocked inside each test and reset there). Nothing is
// signed: a "signature request" is a call of the fake wallet's signPayload, a "send" a call of the transaction's send().
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { bodyOf } from './helpers/source.js';
import { escapeHtml } from '../lib/html-escape.js';
import { payoutSignSet, createPayoutRefresh } from '../lib/payout-refresh.js';
import { createKnownResults } from '../lib/known-results.js';
import * as split from '../lib/payout-split.js';
import * as VP from '../lib/validator-payout.js';
import { closeSigningModals } from '../lib/wallet-aware.js';
import { createWalletSession } from '../lib/wallet-session.js';
import { createSourceRegistry, signingKeys, findSigner } from '../lib/wallet-sources.js';
import { trackSignedTx, WALLET_CHANGED_STALE } from '../lib/tx-submit.js';
import { buildTxModel, BUTTON_STAGE_TEXT, notConfirmed } from '../lib/tx-status.js';
import { createMultisigUI } from '../lib/multisig-view.js';
import { declined, openEnds, refusedByNode } from './helpers/multisig-review-dom.js';
import { normalizeMultisig } from '../lib/multisig.js';
import { A, B, C } from './helpers/wallet-world.js';

const load = async (p) => { try { return await import(p); } catch (e) { if (e && e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; } };
const signWait = await load('../lib/sign-wait.js');
const payoutReviewLib = await load('../lib/payout-review.js');   // how a multisig review shows on the button that opened it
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
// A time limit caused it: the advice also covers a connection that is dead.
const BONDED_LATE = 'Could not check that these rewards can still be paid. Nothing was sent. Try again; if it happens again, reload the page.';
const READ_LATE = 'Could not check which rewards are already paid. Nothing was sent. Try again; if it happens again, reload the page.';
const SILENT = 'Your wallet did not answer. Open and unlock it, then try again. If it still does not answer, reload the page. Nothing was sent.';
// An unexpected error (a bug, not a refusal): it never claims more than is known.
const THREW = 'Something went wrong before your wallet was asked to sign. Try again; if it happens again, reload the page.';
const THREW_LATER = 'Part 1 of 1 was not confirmed in a block. Check your recent transactions, then open Pay out again.';
const CHANGED = 'Your connected account changed. Check the details and sign again.';
const some = (v) => ({ isSome: true, isNone: false, unwrap: () => v });

function world(t, { mode = 'validator', source = 'polkadot-js', extra = [], multisig = false, entry = false, parts = 1 } = {}) {
    const st = { claimed: new Set(), nonce: null, claims: null, weigh: null, bonded: null, callable: null, bondedReads: 0, enable: null, enables: [], signs: [], sends: 0, reviews: [], notices: [], cards: [] };
    const weighable = (n) => ({
        method: { toHex: () => '0x00' }, encodedLength: 60 * n,
        paymentInfo: async () => { if (st.weigh) await st.weigh.promise; return { weight: { refTime: (parts > 1 ? 500_000_000n : 10n) * BigInt(n), proofSize: 10n * BigInt(n) }, partialFee: 5_600_000_000n }; },
        // Like the api: the nonce is read from the chain (st.nonce holds it), and only then is the wallet's signer asked.
        signAsync: async (address, { signer }) => {
            if (st.nonce) await st.nonce.promise;
            await signer.signPayload({ address });
            return { send: async (onStatus) => { st.sends++; onStatus({ status: { type: 'Broadcast' } }); return () => {}; } };
        }
    });
    const api = {
        registry: {}, on() {}, off() {},
        consts: { system: { blockWeights: { perClass: { normal: { maxExtrinsic: { refTime: 10n ** 9n, proofSize: 10n ** 9n } } } }, blockLength: { max: { normal: 5_000_000n } } }, staking: { historyDepth: 84 } },
        tx: { staking: { payoutStakersByPage: () => weighable(1), payoutStakers: () => weighable(1) }, utility: { forceBatch: (c) => weighable(c.length) } },
        rpc: { chain: { getHeader: async () => ({ number: { toNumber: () => 9 } }) } },
        query: { staking: { currentEra: async () => some('1295'), claimedRewards: async (era) => { if (st.claims) await st.claims.promise; return st.claimed.has(Number(era)) ? [0] : []; }, erasStakersOverview: async () => some({ pageCount: 1 }),
            bonded: (v) => { st.bondedReads++; return st.bonded ? st.bonded.promise.then(() => some(v)) : Promise.resolve(some(v)); } } }
    };
    // Every wallet: enable() is answered at once, or held by the test (st.enable), then lists both accounts.
    const wallet = (key, held) => ({ enable: () => { st.enables.push(key);
        const ext = { accounts: { get: async () => (held === 'empty' ? [] : [{ address: ME }, { address: OTHER }]) }, signer: { signPayload: ({ address }) => { const d = defer(); st.signs.push({ address, ...d }); return d.promise.then(() => ({ id: 1, signature: '0x00' })); } } };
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
        // Like the real review (lib/multisig-view.js): it hides every other modal and shows its own.
        multisigStore: { find: () => (multisig ? { address: ME, name: 'Team' } : null) }, multisigUI: { review: async (o) => { if (st.reviewThrows) throw new Error('no review'); st.reviews.push(o); for (const el of doc.querySelectorAll('.modal')) el.style.display = 'none'; doc.getElementById('multisig-review-modal').style.display = 'flex'; } },
        postAction: { observe: () => ({ show: (f) => f, stage: (f) => f }) }, trackSignedTx, WALLET_CHANGED_STALE,
        showTxStatus: (...a) => { const m = buildTxModel(...a); st.cards.push(m); return m; }, showTxNotice: (m) => st.notices.push(m),
        stakingEscapeHtml: escapeHtml, stakingFormatPDEX: (n) => Number(n || 0).toFixed(4), stakingFormatNumber: (n) => String(n), stakingShortAddress: (a) => String(a).slice(0, 8),
        payoutSignerName: (a) => (a === ME ? 'Me' : 'Other'), payoutSignSet, globalApi: api, currentWalletData: { address: ME },
        payoutRefresh: { model: () => ({ button: 'enabled', payable: own, payableTotal: 3 }), signable: () => own, modalLine: () => {}, paint: () => {},
            rowsHtml: (es) => es.map(e => `<div class="payout-entry" data-key="${e.era}:${e.validator}">Era ${e.era}</div>`).join('') },
        closeSigningModals, releasePageCharts: () => {}, stopCouncilPolling: () => {}, democracyView: { stop: () => {} }, govDetailPage: { stop: () => {} }, pageScope: { leave: () => {} }, routeGeneration: 0,
        validatorPayoutSlot: null, ...split, ...VP, ...signWait, ...payoutReviewLib, notConfirmed
    });
    // entry: the button the click comes from is the real one (the wallet tile, or the validator page's row), through the
    // script's own wiring, with the real modules behind it.
    if (entry) {
        delete ctx.payoutRefresh; delete ctx.validatorPayoutSlot;
        const pageScope = [];
        Object.assign(ctx, { createPayoutRefresh, knownResults: createKnownResults({ storage: null }), postAction: { ...ctx.postAction, subscribe() {} }, walletSections: { timer() {} }, refreshWalletDashboardFor: async () => null,
            currentWalletData: { address: ME, freshness: null, rewards: { unpaidEntries: own, unpaidCount: 2, unpaidTotal: 3, unclaimedFresh: true } },
            pageScope: { add: (f) => pageScope.push(f), leave: () => { for (const f of pageScope.splice(0)) f(); } }, encodeURIComponent, startValidatorPayoutLive: () => {},
            fetchApiJson: async () => ({ validator: ctx.pageOf, bonded: true, fresh: true, reason: null, eras: st.route.length, pages: st.route.length, total: 1.5 * st.route.length, oldestEra: 1293, expiresInEras: 80, truncated: false, entries: st.route.map(era => ({ era, page: 0, stakers: 3, amount: 1.5 })) }) });
        st.route = [1293, 1294]; ctx.pageOf = VAL;
        doc.body.insertAdjacentHTML('beforeend', '<div id="entry-page"></div>');
    }
    // What routeTo does before it looks at the new page: every navigation (a link, Back) goes through it.
    const route = bodyOf(SCRIPT, 'routeTo'), cut = route.indexOf("if (!target) target = 'home';");
    assert.ok(cut > 0, 'the start of routeTo changed');
    const line = (start) => { const i = SCRIPT.indexOf(start); return i < 0 ? '' : SCRIPT.slice(i, SCRIPT.indexOf('\n', i)); };
    vm.runInContext(['const PAYOUT_BATCH_MAX = 30;', 'let payoutRun = null;', line('const payoutReview = createPayoutReview('), bodyOf(SCRIPT, 'validatorPayoutBusy'),
        ...(entry ? [line('const payoutRefresh = createPayoutRefresh('), 'var validatorPayoutSlot = null;', lift('mountValidatorPayout')] : []),
        ...['openValidatorPayoutModal', 'openPayoutModal', 'submitPayoutTx', 'batchTx', 'buildPayoutCall', 'payoutWeigher', 'resolveWalletSigner', 'submitSignedTx', ...['leavePayoutModal', 'paintPayoutEntry', 'focusPayoutEntry', 'dialogOpen', 'reopenAfterReview'].filter(n => SCRIPT.includes(`function ${n}(`))].map(lift),
        route.slice(0, cut) + '}'].join('\n'), ctx);
    const btn = doc.getElementById('submit-payout-tx-btn'), modal = doc.getElementById('payout-modal'), note = doc.getElementById('payout-modal-error');
    btn.addEventListener('click', () => { ctx.submitPayoutTx(); });
    const view = { validator: VAL, name: 'Alice', eras: 2, total: 3, entries: [{ era: 1293, page: 0, stakers: 3, amount: 1.5, validator: VAL }, { era: 1294, page: 0, stakers: 3, amount: 1.5, validator: VAL }], paid: () => {}, nothingLeft: () => {} };
    return { st, ctx, doc, session, modal, sources,
        open: async () => { if (mode === 'validator') ctx.openValidatorPayoutModal(view); else ctx.openPayoutModal(); await flush(); },
        click: () => btn.click(),
        // A click that reaches the handler whatever the button says (a second listener, a key held down).
        force: async () => { const errs = []; Promise.resolve(ctx.submitPayoutTx()).catch((e) => errs.push(e)); await flush(); if (errs.length) st.unhandled = errs[0]; },
        close: () => { modal.style.display = 'none'; },
        leave: () => ctx.routeTo('blocks'),
        shown: () => modal.style.display !== 'none',
        // The entry (entry: true): the page is drawn, the button is clicked, and what the button says.
        page: async (o = {}) => { const el = doc.getElementById('entry-page');
            if (mode === 'own') el.innerHTML = '<div id="wallet-dashboard">' + vm.runInContext('payoutRefresh.buttonHtml(currentWalletData)', ctx) + '</div>';
            else { ctx.pageOf = o.validator || VAL; el.innerHTML = `<div id="validator-payout-action" data-validator="${ctx.pageOf}"></div>`; ctx.mountValidatorPayout({ address: ctx.pageOf, identity: 'Alice' }); }
            await flush(); },
        entry: () => doc.getElementById(mode === 'own' ? 'wallet-act-payout' : 'validator-payout-btn'),
        press: async () => { if (mode === 'own') ctx.openPayoutModal(); else doc.getElementById('validator-payout-btn').click(); await flush(); },
        chip: () => { const c = Array.from(doc.querySelectorAll('#entry-page .ui-chip.is-wait')).find(x => /signers/.test(x.textContent)); return c ? { text: norm(c.textContent), icon: !!c.querySelector('.bx-time-five') } : null; },
        phase: () => vm.runInContext('payoutRun.seq.view().phase', ctx), rowBusy: () => vm.runInContext('validatorPayoutBusy()', ctx),
        // How the review ended, in the order lib/multisig-view.js does it.
        endReview: async (outcome, text = '') => { const o = st.reviews[st.reviews.length - 1], m = doc.getElementById('multisig-review-modal');
            if (outcome === 'closed') m.style.display = 'none';
            assert.equal(typeof o.onEnd, 'function', 'the review was opened without onEnd: nobody hears how it ended');
            o.onEnd(outcome, { stage: outcome, text }); m.style.display = 'none';
            if (outcome === 'executed') o.onSuccess();
            await flush(); },
        after: async (ms) => { t.mock.timers.tick(ms); await flush(); },
        button: () => ({ disabled: btn.disabled, busy: btn.getAttribute('aria-busy'), text: norm(btn.textContent) }),
        text: () => norm(note.textContent), state: () => note.getAttribute('data-state'),
        async end() { for (const d of [st.nonce, st.claims, st.weigh, st.bonded, st.enable, st.callable]) if (d) d.resolve(); await flush(); await win.happyDOM.close(); } };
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
            assert.equal(w.text(), BONDED_LATE);
            assert.equal(w.state(), 'error');
            assert.deepEqual(w.button(), idle, 'the button is not usable again');
            w.st.bonded.resolve();   // the chain answers after the limit
            await flush();
            assert.deepEqual([w.st.enables.length, w.st.signs.length, w.st.sends], [0, 0, 0], 'a late chain answer went on to the wallet');
            assert.equal(w.text(), BONDED_LATE);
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
        scene('the page is left during Checking: the modal closes, nothing is asked; coming back works', { mode }, async (w) => {
            await w.open();
            w.st.bonded = defer();
            w.click(); await flush();
            assert.deepEqual(w.button(), busy(CHECKING));
            w.leave();
            assert.equal(w.shown(), false, 'the modal stayed open over the next page');
            assert.deepEqual(w.button(), idle, 'the attempt still holds the button');
            w.st.bonded.resolve(); await flush();
            assert.deepEqual([w.st.enables.length, w.st.signs.length], [0, 0], 'the wallet opened for a page that was left');
            assert.notEqual(vm.runInContext('payoutRun.seq.view().phase', w.ctx), 'signing');
            w.st.bonded = null;
            await w.open();
            w.click(); await flush();
            assert.equal(w.st.signs.length, 1);
        });
        scene('the page is left during Open your wallet: the modal closes and the answer signs nothing', { mode }, async (w) => {
            await w.open();
            w.st.enable = defer();
            w.click(); await flush();
            assert.deepEqual(w.button(), busy(OPEN_WALLET));
            w.leave();
            assert.equal(w.shown(), false, 'the modal stayed open over the next page');
            w.st.enable.resolve(); await flush();
            assert.deepEqual([w.st.signs.length, w.st.sends, w.st.cards.length], [0, 0, 0]);
            assert.notEqual(vm.runInContext('payoutRun.seq.view().phase', w.ctx), 'signing');
        });
        // The tracker has the button, the wallet has no request yet: the api is still reading the chain.
        for (const [what, over] of [['the modal closes', (w) => w.close()], ['the page is left', (w) => w.leave()],
            ['the account changes', (w) => w.session.select(OTHER, 'polkadot-js')], ['the account changes away and back', (w) => { w.session.select(OTHER, 'polkadot-js'); w.session.select(ME, 'polkadot-js'); }],
            ['3 minutes pass', (w) => w.after(180_000)]]) {
            scene(`${what} while the chain is read for the request: a late answer asks the wallet for nothing`, { mode }, async (w) => {
                await w.open();
                w.st.nonce = defer();
                w.click(); await flush();
                assert.deepEqual(w.button(), busy(norm(BUTTON_STAGE_TEXT.signing)));
                assert.equal(w.st.signs.length, 0);
                await over(w);
                w.st.nonce.resolve(); await flush();
                assert.deepEqual([w.st.signs.length, w.st.sends], [0, 0], 'a late chain answer became a signature request');
                assert.deepEqual(w.button(), idle);
                assert.notEqual(vm.runInContext('payoutRun.seq.view().phase', w.ctx), 'signing');
            });
        }
        scene('closed and reopened while the wallet has the request: no second request, and the first is still sent once', { mode }, async (w) => {
            await w.open();
            w.click(); await flush();
            assert.equal(w.st.signs.length, 1);
            w.close();
            await w.open();
            assert.deepEqual(w.button(), busy(norm(BUTTON_STAGE_TEXT.signing)));
            await w.force();
            assert.deepEqual(w.button(), busy(norm(BUTTON_STAGE_TEXT.signing)), 'a second attempt took the button');
            assert.equal(w.st.signs.length, 1, 'a second request while one is open');
            w.st.signs[0].resolve(); await flush();
            assert.deepEqual([w.st.signs.length, w.st.sends], [1, 1]);
        });
        scene('the page is left while the wallet has the request: the tracker and its card go on, one send', { mode }, async (w) => {
            await w.open();
            w.click(); await flush();
            assert.equal(w.st.signs.length, 1);
            const cards = w.st.cards.map(c => c.stage);
            w.leave(); await flush();
            assert.equal(w.shown(), false, 'the modal stayed open over the next page');
            assert.deepEqual(w.st.cards.map(c => c.stage), cards, 'leaving changed the status card');
            assert.deepEqual(w.button(), busy(norm(BUTTON_STAGE_TEXT.signing)), 'leaving took the button from the tracker');
            w.st.signs[0].resolve(); await flush();
            assert.deepEqual([w.st.signs.length, w.st.sends], [1, 1]);
            assert.ok(w.st.cards.length > cards.length, 'the status card stopped following');
        });
        for (const [held, late] of [['claims', READ_LATE], ['bonded', BONDED_LATE], ['weigh', READ_LATE]]) {
            scene(`the check on opening never settles (${held}): 15 s later the reason and a usable button, on a retry too; a late answer repaints nothing`, { mode }, async (w) => {
                const first = w.st[held] = defer();
                await w.open();
                assert.equal(w.button().disabled, true);
                await w.after(14_999);
                assert.equal(w.button().disabled, true, 'the check was cut before 15 s');
                await w.after(1);
                assert.equal(w.text(), late);
                assert.equal(w.state(), 'error');
                assert.deepEqual(w.button(), idle, 'the button is not usable again');
                const second = w.st[held] = defer();
                w.click(); await flush();
                assert.match(w.text(), /^Checking /);
                first.resolve(); await flush();
                assert.match(w.text(), /^Checking /, 'the old check painted over the new one');
                assert.equal(w.button().disabled, true, 'the old check enabled the button of the new one');
                await w.after(15_000);
                assert.equal(w.text(), late);
                assert.deepEqual(w.button(), idle);
                w.st[held] = null;
                w.click(); await flush();
                const review = w.text();
                assert.match(review, /^This signature pays out 2 /);
                second.resolve(); await flush();
                assert.equal(w.text(), review);
                assert.deepEqual(w.button(), idle);
                assert.deepEqual([w.st.enables.length, w.st.signs.length], [0, 0], 'a check asked the wallet');
                w.click(); await flush();
                assert.equal(w.st.signs.length, 1);
            });
        }
        scene('the check on opening: 15 s for all its reads together, not for each', { mode }, async (w) => {
            const claims = w.st.claims = defer();
            w.st.bonded = defer();
            await w.open();
            await w.after(10_000);
            claims.resolve(); await flush();
            await w.after(4_999);
            assert.equal(w.button().disabled, true);
            await w.after(1);
            assert.equal(w.text(), BONDED_LATE);
            assert.deepEqual(w.button(), idle);
        });
        scene('the check on opening fails at once: the existing words, a usable button', { mode }, async (w) => {
            w.st.bonded = defer();
            await w.open();
            w.st.bonded.reject(new Error('rpc down')); await flush();
            assert.equal(w.text(), BONDED_FAILED);
            assert.deepEqual(w.button(), idle);
        });
        scene('the account is disconnected during Checking: the reason alone, not a part that did not go through', { mode }, async (w) => {
            await w.open();
            w.st.bonded = defer();
            w.click(); await flush();
            assert.deepEqual(w.button(), busy(CHECKING));
            w.session.disconnect();
            if (mode === 'own') w.ctx.currentWalletData = null;
            w.st.bonded.resolve(); await flush();
            assert.equal(w.text(), CHANGED);
            assert.equal(w.state(), 'error');
            assert.deepEqual([w.st.enables.length, w.st.signs.length], [0, 0]);
            assert.deepEqual(w.button(), idle);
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
        // Outside submitSignedTx's own guards: nothing there may leave the sequence in 'signing'.
        for (const [what, words, breakIt] of [
            ['before the wallet is asked', THREW, (w) => { const c = w.ctx.capabilitySession, was = c.signingCheck; c.signingCheck = () => { throw new TypeError('x is not a function'); }; return () => { c.signingCheck = was; }; }],
            ['as the tracker is set up', THREW_LATER, (w) => { const p = w.ctx.postAction, was = p.observe; p.observe = () => { throw new TypeError('x is not a function'); }; return () => { p.observe = was; }; }],
            ['while the tracker holds the button', THREW_LATER, (w) => { const was = w.ctx.trackSignedTx; w.ctx.trackSignedTx = (o) => { const boom = () => { throw new TypeError('x is not a function'); }; return { ...was(o), send: async () => boom(), buildFailed: boom }; }; return () => { w.ctx.trackSignedTx = was; }; }]]) {
            scene(`an unexpected error ${what}: a readable reason, a usable button, and the next try signs`, { mode }, async (w) => {
                await w.open();
                const mend = breakIt(w);
                await w.force();
                assert.notEqual(vm.runInContext('payoutRun.seq.view().phase', w.ctx), 'signing', 'the sequence is stuck in signing');
                assert.equal(w.st.unhandled, undefined, 'the error went nowhere');
                assert.equal(w.text(), words);
                assert.equal(w.state(), words === THREW ? 'error' : 'note', 'after the wallet may have been asked nobody knows: not red');
                assert.deepEqual(w.button(), idle, 'the button is not usable again');
                assert.deepEqual([w.st.signs.length, w.st.sends], [0, 0]);
                mend();
                w.click(); await flush();
                assert.match(w.text(), /^This signature pays out 2 /);
                w.click(); await flush();
                assert.equal(w.st.signs.length, 1, 'the next try does not reach the wallet');
            });
        }
        scene('a multisig: the review opens once and the button is given back', { mode, multisig: true }, async (w) => {
            await w.open();
            w.st.bonded = defer();
            w.click();
            assert.deepEqual(w.button(), busy(CHECKING));
            w.st.bonded.resolve(); await flush();
            assert.equal(w.st.reviews.length, 1);
            assert.deepEqual(w.button(), idle);
            await w.endReview('closed');
            assert.notEqual(w.phase(), 'signing', 'the closed review still counts as signing');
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

// Small fixes A (cto-team/design/2026-12-23-small-fixes-spec.md): the review hides the payout modal, so the button that
// opened it (the wallet tile, the validator page's row) says what the review is doing and is given back when it ends.
const IN_REVIEW = 'In review…', AWAITING = 'Awaiting signers', REVIEW_CLOSED = 'Review closed. Nothing was paid.';
const OTHER_VAL = 'espOtherValidator44444444444444444444444444444444';
for (const mode of ['validator', 'own']) {
    const opts = { mode, multisig: true, entry: true };
    const label = (w) => norm(mode === 'own' ? w.entry().querySelector('strong').textContent : w.entry().textContent);
    const restLabel = mode === 'own' ? 'Pay out rewards' : 'Pay out';
    const off = (w) => (mode === 'own' ? w.entry().getAttribute('aria-disabled') === 'true' : w.entry().disabled);
    const inReview = (w) => { assert.equal(label(w), IN_REVIEW); assert.equal(off(w), true, 'the entry is not disabled'); assert.equal(w.entry().getAttribute('aria-busy'), 'true'); };
    const rest = (w) => { assert.equal(label(w), restLabel); assert.equal(off(w), false, 'the entry stayed disabled'); assert.equal(w.entry().disabled, false); assert.equal(w.entry().hasAttribute('aria-busy'), false); };
    const review = async (w) => { await w.page(); await w.press(); assert.equal(w.shown(), true, 'the entry did not open the payout modal'); w.click(); await flush(); assert.equal(w.st.reviews.length, 1); assert.equal(w.shown(), false); };

    describe(`${mode === 'own' ? 'own-account' : 'validator'} Pay out from a multisig: the button that opened the review`, () => {
        scene('click: one review, the entry is disabled and says In review; a second click opens nothing', opts, async (w) => {
            await w.page(); rest(w);
            await w.press();
            w.click(); w.click(); await w.force();
            assert.equal(w.st.reviews.length, 1);
            inReview(w);
            assert.equal(w.rowBusy(), true);
            await w.press();
            if (mode === 'validator') w.ctx.openValidatorPayoutModal({ validator: VAL, name: 'Alice', eras: 1, total: 1, entries: [{ era: 1293, page: 0, validator: VAL }] });
            await flush();
            assert.equal(w.shown(), false, 'a second click opened the payout modal over the review');
            await w.force();
            assert.equal(w.st.reviews.length, 1);
            await w.page();   // drawn again meanwhile (a dashboard refresh): still in review
            inReview(w);
            assert.equal(w.st.notices.length, 0);
        });
        scene('closed: the entry is given back with focus, the sequence stopped, the notice says nothing was paid', opts, async (w) => {
            await review(w);
            await w.endReview('closed');
            rest(w);
            assert.ok(w.doc.activeElement === w.entry(), 'the entry did not take focus');
            assert.equal(w.phase(), 'stopped');
            assert.equal(w.rowBusy(), false);
            assert.deepEqual(w.st.notices, [REVIEW_CLOSED]);
            assert.equal(w.chip(), null);
            await w.press(); w.click(); await flush();
            assert.equal(w.st.reviews.length, 2, 'the next try does not reach the review');
        });
        scene('closed after a submission that was not confirmed: the notice does not claim nothing was paid', opts, async (w) => {
            await review(w);
            await w.endReview('closed', 'Submission is not confirmed. Check its status and refresh pending transactions before signing again.');
            rest(w);
            assert.deepEqual(w.st.notices, ['Submission is not confirmed. Check its status and refresh pending transactions before signing again.']);
        });
        scene('replaced by another review: given back; focus is not pulled behind the dialog that is open', opts, async (w) => {
            await review(w);
            assert.equal(typeof w.st.reviews[0].onEnd, 'function', 'the review was opened without onEnd');
            w.st.reviews[0].onEnd('closed', { stage: 'closed', text: '' });   // the review modal is still open, for the new review
            await flush();
            rest(w);
            assert.equal(w.rowBusy(), false);
            assert.ok(w.doc.activeElement !== w.entry());
            assert.deepEqual(w.st.notices, [REVIEW_CLOSED]);
        });
        scene('approved: idle with the Awaiting signers chip, no text, no next part', { ...opts, parts: 2 }, async (w) => {
            await review(w);
            await w.endReview('approved', 'Approval submitted; waiting for the other signers.');
            rest(w);
            assert.deepEqual(w.chip(), { text: AWAITING, icon: true });
            assert.equal(w.phase(), 'stopped');
            assert.equal(w.rowBusy(), false);
            assert.equal(w.shown(), false, 'a next part was offered');
            assert.equal(w.st.reviews.length, 1);
            assert.deepEqual(w.st.notices, []);
            await w.page();
            assert.deepEqual(w.chip(), { text: AWAITING, icon: true }, 'the chip went with a repaint');
        });
        scene('the chip belongs to its account', opts, async (w) => {
            await review(w);
            await w.endReview('approved');
            assert.ok(w.chip());
            w.session.select(OTHER, 'polkadot-js');
            w.ctx.currentWalletData = { ...w.ctx.currentWalletData, address: OTHER };
            await w.page();
            assert.equal(w.chip(), null, 'another account shows the chip');
        });
        scene('the chip goes when what was approved is no longer unpaid', opts, async (w) => {
            await review(w);
            await w.endReview('approved');
            assert.ok(w.chip());
            const later = 1295;
            w.st.route = [later];
            w.ctx.currentWalletData = { ...w.ctx.currentWalletData, rewards: { unpaidEntries: [{ era: later, validator: VAL, amount: 1 }], unpaidCount: 1, unpaidTotal: 1, unclaimedFresh: true } };
            await w.page();
            rest(w);
            assert.equal(w.chip(), null);
        });
        scene('executed with a part left: that part is paid, the modal reopens on part 2 with focus on Sign and pay out', { ...opts, parts: 2 }, async (w) => {
            await review(w);
            w.st.claimed.add(1293);
            await w.endReview('executed');
            rest(w);
            assert.equal(w.chip(), null);
            assert.equal(w.shown(), true, 'part 2 is not offered');
            assert.match(w.text(), /^Pay out part 2 of 2\. This signature pays out 1 /);
            assert.ok(w.doc.activeElement === w.doc.getElementById('submit-payout-tx-btn'), 'focus is not on Sign and pay out');
            assert.deepEqual(w.st.notices, []);
            w.click(); await flush();
            assert.equal(w.st.reviews.length, 2);
            inReview(w);
            await w.endReview('approved');
            assert.ok(w.chip());
        });
        scene('executed clears the chip of an earlier approval; the last part leaves the modal closed', opts, async (w) => {
            await review(w);
            await w.endReview('approved');
            assert.ok(w.chip());
            await w.press(); w.click(); await flush();
            assert.equal(w.chip(), null, 'In review and Awaiting signers at once');
            w.st.claimed.add(1293).add(1294);
            await w.endReview('executed');
            assert.equal(w.chip(), null);
            assert.equal(w.shown(), false);
            assert.equal(w.rowBusy(), false);
            if (mode === 'own') rest(w); else assert.equal(w.entry(), null, 'the paid pages are still offered');
        });
        scene('executed, but another dialog or another account is there now: the payout modal does not open over it', { ...opts, parts: 2 }, async (w) => {
            await review(w);
            w.st.claims = defer();
            w.st.claimed.add(1293);
            await w.endReview('executed');
            w.doc.getElementById('send-modal').style.display = 'flex';
            w.st.claims.resolve(); await flush();
            assert.equal(w.shown(), false);
            assert.equal(w.rowBusy(), false);
        });
        scene('the page is left in review: released without a word, and a late end says nothing', opts, async (w) => {
            await review(w);
            w.leave(); await flush();
            assert.equal(w.rowBusy(), false, 'the next validator page would not refresh');
            assert.equal(w.doc.getElementById('multisig-review-modal').style.display, 'none', 'the review stayed over the next page');
            await w.endReview('closed');
            assert.deepEqual(w.st.notices, []);
            await w.page();
            rest(w);
            await w.press();
            assert.equal(w.shown(), true, 'coming back does not work');
        });
        scene('the page is left while the signer transaction is on its way, then the approval lands: the chip is there on return', opts, async (w) => {
            await review(w);
            w.leave(); await flush();
            await w.endReview('approved');
            assert.deepEqual(w.st.notices, []);
            await w.page();
            assert.deepEqual(w.chip(), { text: AWAITING, icon: true });
        });
        scene('the page is left while it is on its way, then it runs: no modal opens over the next page', { ...opts, parts: 2 }, async (w) => {
            await review(w);
            w.leave(); await flush();
            w.st.claimed.add(1293);
            await w.endReview('executed');
            assert.equal(w.shown(), false);
            assert.equal(w.rowBusy(), false);
        });
        scene('the account changes in review: given back, no focus for the other account, nothing signed', opts, async (w) => {
            await review(w);
            w.session.select(OTHER, 'polkadot-js');
            if (mode === 'own') w.ctx.currentWalletData = null;   // what onWalletChanged does before it closes the modals
            await w.endReview('closed');
            assert.equal(w.rowBusy(), false);
            rest(w);
            assert.ok(w.doc.activeElement !== w.entry());
            assert.deepEqual([w.st.enables.length, w.st.signs.length], [0, 0]);
        });
        scene('the account changes while the approval is on its way: the new account can pay out at once, and the chip stays with the old one', opts, async (w) => {
            await review(w);
            w.doc.getElementById('multisig-review-modal').style.display = 'none';
            w.session.select(OTHER, 'polkadot-js');
            w.ctx.currentWalletData = { ...w.ctx.currentWalletData, address: OTHER };
            await w.page();
            rest(w);
            await w.press();
            assert.equal(w.shown(), true, 'the click of the new account does nothing');
            const first = w.st.reviews[0];
            assert.equal(typeof first.onEnd, 'function');
            first.onEnd('approved', { stage: 'approved', text: '' });
            await flush();
            assert.equal(w.shown(), true);
            assert.equal(w.chip(), null);
        });
        scene('the review cannot open: the entry is not left disabled', opts, async (w) => {
            await w.page(); await w.press();
            w.st.reviewThrows = true;
            w.click(); await flush();
            rest(w);
            assert.equal(w.phase(), 'stopped');
            assert.equal(w.shown(), true);
            assert.equal(w.state(), 'error', 'the payout modal does not say why');
            assert.deepEqual(w.button(), idle);
            w.close();
            assert.equal(w.rowBusy(), false);
        });
    });
}
// The same with the real review (lib/multisig-view.js): only the signer transaction is a stand-in, told each way
// lib/tx-submit.js can end one.
const NOT_CONFIRMED = 'Submission is not confirmed. Check its status and refresh pending transactions before signing again.';
const NOTHING_PAID = 'Review closed. Nothing was paid.';
const SOME_PAID = 'Some rewards were paid. Check the status card.';
const ev = (section, method, data = []) => ({ event: { section, method, data } });
const RAN = ev('multisig', 'MultisigExecuted', [A, {}, B, '0x01', { isErr: false, isOk: true }]);
const PARTLY = [ev('staking', 'PayoutStarted', [1293, VAL]), ev('utility', 'ItemCompleted'), ev('utility', 'ItemFailed', [{ isModule: false, toString: () => 'Other' }]), RAN];
const TERMINAL = {
    failed: { notice: NOTHING_PAID, then: 'onError' }, cancelled: { notice: NOTHING_PAID, then: 'onError' },
    waiting: { notice: NOT_CONFIRMED }, stalled: { notice: NOT_CONFIRMED }, unconfirmed: { notice: NOT_CONFIRMED },
    processed: { notice: NOT_CONFIRMED }, unverified: { notice: NOT_CONFIRMED },
    confirmed: { then: 'onSuccess' }, finalized: { then: 'onSuccess' }
};
function realReview(w) {
    const multisig = normalizeMultisig({ signers: [A, B, C], threshold: 2, name: 'Team' });
    const tx = { method: { toHex: () => '0xabcd' }, paymentInfo: async () => ({ partialFee: { toString: () => '15000000000' } }) };
    const api = {
        genesisHash: { toHex: () => '0x' + '00'.repeat(32) }, runtimeVersion: { specVersion: { toString: () => '392' } },
        registry: { createType: (_t, hex) => ({ toHex: () => hex, toU8a: () => new Uint8Array([0]), section: 'utility', method: 'forceBatch', toHuman: () => ({}) }) },
        query: { multisig: { multisigs: async () => ({ isNone: true }) } }, consts: { multisig: { maxSignatories: 100, depositBase: '1', depositFactor: '1' } }
    };
    api.tx = Object.assign(() => ({ paymentInfo: async () => ({ weight: { refTime: 1000, proofSize: 100 } }) }), { multisig: { asMulti: () => tx, asMultiThreshold1: () => tx, approveAsMulti: () => tx } });
    const submits = [], modal = w.doc.getElementById('multisig-review-modal');
    const saved = { document: globalThis.document, MutationObserver: globalThis.MutationObserver };
    let watch = null;
    globalThis.document = w.doc;
    globalThis.MutationObserver = class { constructor(cb) { this.cb = cb; } observe() { watch = this; } disconnect() { if (watch === this) watch = null; } };
    const ui = createMultisigUI({ store: { find: () => multisig }, storage: { getItem: () => null, setItem() {} }, api: () => api, accounts: async () => [{ address: A, name: 'Alice', source: 'talisman' }],
        selected: () => multisig.address, select() {}, submit: async (o) => { submits.push(o); }, refresh() {}, fetchJson: async () => ({}) });
    w.ctx.multisigUI = { review: (o) => { w.st.reviews.push(o); return ui.review({ ...o, multisig, callHex: '0x0400' }); } };
    return { submits, modal, restore: () => Object.assign(globalThis, saved),
        sign: async () => { const b = w.doc.getElementById('multisig-review-sign'); assert.ok(b && !b.disabled, 'the review cannot be signed: ' + norm(modal.textContent)); b.click(); await flush(); },
        close: async () => { modal.style.display = 'none'; if (watch) watch.cb(); await flush(); },
        // What lib/tx-submit.js does at the end of a transaction: the stage, then onError or onSuccess.
        finish: async (stage, then, model = { stage }) => { const o = submits[submits.length - 1]; o.onStage(stage, model); if (then) o[then](model.text || 'It ended.', model); await flush(); } };
}
test('TERMINAL names every end lib/tx-submit.js can report', () => {
    const src = readFileSync(new URL('../lib/tx-submit.js', import.meta.url), 'utf8');
    const card = readFileSync(new URL('../lib/tx-status-card.js', import.meta.url), 'utf8');
    const shown = new Set([...src.matchAll(/show\(action, '(\w+)'/g), ...src.matchAll(/stage\('(\w+)'/g)].map(m => m[1]));
    for (const on of ['signing', 'broadcast', 'inBlock', 'resent']) assert.ok(shown.delete(on), on);
    shown.add('cancelled');   // failed(m) passes the model's own stage: a declined signature
    assert.deepEqual([...shown].sort(), Object.keys(TERMINAL).sort());
    const finished = /const FINISHED = new Set\(\[([^\]]*)\]/.exec(card)[1].match(/\w+/g).filter(s => s !== 'notice');
    assert.deepEqual(finished.sort(), Object.keys(TERMINAL).sort(), 'the status card knows another end');
});
for (const mode of ['validator', 'own']) {
    const opts = { mode, multisig: true, entry: true };
    const off = (w) => (mode === 'own' ? w.entry().getAttribute('aria-disabled') === 'true' : w.entry().disabled);
    const real = (name, fn) => scene(name, opts, async (w) => {
        const r = realReview(w);
        try {
            await w.page(); await w.press(); w.click(); await flush();
            assert.equal(w.st.reviews.length, 1);
            assert.equal(off(w), true);
            await r.sign();
            assert.equal(r.submits.length, 1);
            await fn(w, r);
        } finally { r.restore(); }
    });
    const released = (w) => {
        assert.equal(w.rowBusy(), false, 'the page still thinks a payout is in flight');
        assert.ok(w.entry(), 'the entry is gone');
        assert.equal(off(w), false, 'the entry is still disabled');
        assert.doesNotMatch(w.entry().textContent, /In review/);
    };
    // The next try: only what the chain says is unpaid now.
    const freshNext = async (w) => {
        await w.press();
        assert.equal(w.shown(), true);
        assert.match(w.text(), /This signature pays out 1 /, 'the part was not read from the chain again');
        w.click(); await flush();
        assert.equal(w.st.reviews.length, 2);
    };
    describe(`${mode === 'own' ? 'own-account' : 'validator'} Pay out from a multisig, the real review: every end gives the entry back`, () => {
        for (const [stage, { notice, then }] of Object.entries(TERMINAL)) for (const first of [true, false]) real(`${stage}, the review closed ${first ? 'while it was on its way' : 'afterwards'}`, async (w, r) => {
            if (first) { await r.close(); assert.equal(off(w), true, 'given back while the transaction is on its way'); }
            if (stage === 'finalized') await r.finish('inBlock', 'onSuccess', { stage: 'inBlock', outcome: { approvalRecorded: true } });
            await r.finish(stage, stage === 'finalized' ? null : then);
            if (!first) await r.close();
            released(w);
            assert.deepEqual(w.st.notices, notice ? [notice] : []);
            if (notice !== NOT_CONFIRMED) return;
            assert.equal(r.submits.length, 1, 'something was sent again');
            w.st.claimed.add(1293);   // it did land, partly
            await freshNext(w);
        });
        for (const m of [...openEnds(), refusedByNode(), declined()]) for (const first of [true, false]) real(`${m.key}, the review closed ${first ? 'while it was on its way' : 'afterwards'}`, async (w, r) => {
            const open = m.stage === 'failed' && m.tone === 'neutral';
            if (first) await r.close();
            await r.finish('failed', 'onError', m);
            if (!first) await r.close();
            released(w);
            assert.deepEqual(w.st.notices, [open ? NOT_CONFIRMED : NOTHING_PAID]);
            assert.equal(r.submits.length, 1, 'something was sent again');
        });
        for (const first of [true, false]) real(`it ran, one reward paid and one not, the review ${first ? 'closed before' : 'still open'}: said so, and the next part is read from the chain`, async (w, r) => {
            if (first) await r.close();
            w.st.claimed.add(1293);
            await r.finish('failed', 'onError', buildTxModel({ key: 'multisig.transaction', params: { kind: 'execute', threshold: 2 } }, 'inBlock', PARTLY, null, { registry: {} }));
            released(w);
            assert.equal(r.modal.style.display, 'none');
            assert.deepEqual(w.st.notices, [SOME_PAID]);
            assert.equal(r.submits.length, 1);
            await freshNext(w);
        });
    });
}

describe('validator Pay out from a multisig', () => {
    scene('executed: view.paid once, with the part that ran', { mode: 'validator', multisig: true, parts: 2 }, async (w) => {
        const paid = [];
        w.ctx.openValidatorPayoutModal({ validator: VAL, name: 'Alice', eras: 2, total: 3, entries: [1293, 1294].map(era => ({ era, page: 0, stakers: 3, amount: 1.5, validator: VAL })), paid: (p) => paid.push(p.map(e => e.era)), nothingLeft() {} });
        await flush();
        w.click(); await flush();
        w.st.claimed.add(1293);
        await w.endReview('executed');
        assert.deepEqual(JSON.parse(JSON.stringify(paid)), [[1293]]);
    });
    scene('the chip does not outlive its validator', { mode: 'validator', multisig: true, entry: true }, async (w) => {
        await w.page(); await w.press(); w.click(); await flush();
        await w.endReview('approved');
        assert.ok(w.chip());
        await w.page({ validator: OTHER_VAL });
        assert.ok(w.entry());
        assert.equal(w.chip(), null, 'another validator shows the chip');
        await w.page();
        assert.ok(w.chip());
    });
});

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
        w.st.enable.resolve(); await flush();
        await done;
        assert.deepEqual([w.st.signs.length, w.st.sends], [0, 0]);
    });
    scene('another action whose chain read before the request never answers: after the tracker gave up the wallet is not asked', {}, async (w) => {
        w.st.nonce = defer();
        w.ctx.submitSignedTx({ buildTx: (api) => api.tx.staking.payoutStakers(), label: 'Transfer', action: { key: 'balances.transfer' }, onError: () => {} });
        await flush();
        await w.after(180_000);
        w.st.nonce.resolve();
        await flush();
        assert.deepEqual([w.st.signs.length, w.st.sends], [0, 0]);
    });
    scene('another action: the wallet signs, one request and one send', {}, async (w) => {
        w.ctx.submitSignedTx({ buildTx: (api) => api.tx.staking.payoutStakers(), label: 'Transfer', action: { key: 'balances.transfer' }, onError: () => {} });
        await flush();
        w.st.signs[0].resolve(); await flush();
        assert.deepEqual([w.st.signs.length, w.st.sends], [1, 1]);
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

describe('lib/sign-wait.js gatedSigner', () => {
    test('passes payload, answer, this and update on; has only the ways to sign the wallet has; a refusal never reaches it', async () => {
        const gatedSigner = need('gatedSigner');
        const seen = [];
        const wallet = { async signPayload(p) { seen.push([this === wallet, p]); return { id: 7 }; }, update(id, s) { seen.push([this === wallet, id, s]); } };
        let why = null;
        const g = gatedSigner(wallet, () => why);
        assert.deepEqual(Object.keys(g).sort(), ['signPayload', 'update']);
        assert.deepEqual(await g.signPayload('p'), { id: 7 });
        g.update(7, 's');
        why = 'Over.';
        await assert.rejects(g.signPayload('q'), (e) => e.message === 'Over.' && e.preflight === true);
        assert.deepEqual(seen, [[true, 'p'], [true, 7, 's']]);
        assert.deepEqual(Object.keys(gatedSigner({ signRaw() {} }, () => null)), ['signRaw']);
    });
});

describe('the payout modal\'s line is announced', () => {
    test('#payout-modal-error is a live region (role="status")', () => {
        const tag = /<div id="payout-modal-error"[^>]*>/.exec(HTML)[0];
        assert.match(tag, / role="status"/);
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
