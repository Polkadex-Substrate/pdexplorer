// The dialogs that sign (Stake, Send, Unstake, Identity) go with the page they were opened on, except while a request is with
// the wallet or a transaction is on its way. The functions, the click wiring and the start of routeTo are the real ones of
// script.js, run on index.html's own markup with the real tracker (lib/tx-submit.js); only the chain and the wallet are fakes.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Subject } from 'rxjs';
import { Window } from 'happy-dom';
import { encodeAddress } from '@polkadot/util-crypto';
import { runPage, parse, INDEX_HTML } from './helpers/head-page.js';
import { bodyOf, readRepo } from './helpers/source.js';
import { chainFixture, reviewWorld, addr } from './helpers/call-review-world.js';
import * as closeControl from '../lib/close-control.js';
import { closeSigningModals, createRouteScope } from '../lib/wallet-aware.js';
import { trackSignedTx } from '../lib/tx-submit.js';
import { SIGNING_CAP_MS } from '../lib/tx-status.js';
import { mountIdentityEditor } from '../lib/identity-editor-view.js';
import { questionWorld } from './helpers/sign-question-world.js';

const SCRIPT = readRepo('script.js', import.meta.url), ME = encodeAddress(new Uint8Array(32).fill(7), 88);
const BODY = INDEX_HTML.slice(INDEX_HTML.indexOf('<body'), INDEX_HTML.lastIndexOf('</body>') + 7).replace(/^<body[^>]*>/, '').replace(/<\/body>$/, '').replace(/<script[\s\S]*?<\/script>/g, '');
const settings = { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true };
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 1)); };
const defer = () => { const d = {}; d.promise = new Promise((y, n) => { d.resolve = y; d.reject = n; }); return d; };
const lift = (name) => (SCRIPT.includes(`async function ${name}(`) ? 'async ' : '') + bodyOf(SCRIPT, name);

const FNS = ['openStakeModal', 'openSendModal', 'openUnstakeModal', 'openIdentityModal', 'submitStakeTx', 'submitSendTx', 'submitUnstakeTx',
    'submitWithdrawUnbonded', 'submitSetIdentity', 'submitClearIdentity', 'submitSignedTx', 'leavePayoutModal', 'wireIdentityModalHandlers', 'wireWalletStakingModals'];
const LETS = 'let routeGeneration = 0, payoutRun = null, stakeSelected = new Map(), sendValidRecipient, sendLastFeePDEX = null, sendFeeEstimateFailed = false, sendFeeDebounce = null, unstakeFullUnbondIntent = false, unstakeMaxPlanck = null, withdrawControllerAddress = null;';

function world() {
    const win = new Window({ url: 'https://explorer.test/wallet/' + ME, settings }), doc = win.document;
    doc.body.innerHTML = BODY;
    const w = { win, doc, signers: [], signs: [], spans: null, recheck: null, trackers: [], mount: null, errors: [], multisig: null, reviews: [] };
    const tx = { method: { toHex: () => '0x00' }, nonce: { toNumber: () => 1 }, signAsync: () => { const d = defer(); w.signs.push(d); return d.promise; } };
    const api = { registry: {}, on() {}, off() {}, rpc: { chain: { getHeader: async () => ({ number: { toNumber: () => 5 } }) } },
        tx: { staking: { withdrawUnbonded: () => tx, chill: () => tx, unbond: () => tx }, identity: { clearIdentity: () => tx } },
        query: { staking: { slashingSpans: () => (w.spans ? w.spans.promise : Promise.resolve({ isSome: false })) } } };
    w.question = questionWorld({ doc, notice: (m) => w.errors.push(m) });
    const release = Object.assign(() => {}, { stage() {} });
    const scope = {
        ...closeControl, closeSigningModals, trackSignedTx: (o) => { const t = trackSignedTx(o); w.trackers.push(t); return t; }, window: win, document: doc, console: { ...console, warn() {}, log() {} }, globalApi: api, pageScope: createRouteScope(),
        currentWalletData: { address: ME, identity: 'Unknown', balance: {}, staking: { activeStaked: 100, totalStaked: 0, nominating: [] }, network: { minStake: 1 } },
        getStoredWallet: () => ME, isSameAddress: (a, b) => a === b, history: win.history, legacyGovRedirect: () => null, ...w.question.names,
        democracyView: { stop() {} }, govDetailPage: { stop() {} }, IDENTITY_FIELD_KEYS: ['display'],
        stakeCard: { press: (d) => ({ data: d }), planOptions: () => ({}), render() {}, recheck: async () => { if (w.recheck) await w.recheck.promise; return release; } },
        stakeCardView: () => ({ open: () => 1, setPayee() {} }), stakeRefresh: { tracked() {}, opened() {} }, loadStakeChoice: async () => {},
        stakeFormPlan: () => ({ plan: { primary: 'SC-1' } }), stakeCopy: () => 'Sign', stakeResultParams: () => ({}), buildStakeTx: () => tx, buildCheckedUnbondTx: () => tx, buildTransferTx: () => tx,
        signerRoles: () => ({ controllerDiffers: false }), isPositiveNumberInput: (s) => Number(s) > 0, refreshWithdrawableUnbonded: async () => {}, pdexToPlanck: (s) => s, stakingFormatPDEX: String,
        sendRecipientProblem: () => null, sendableBalance: () => 100, getExistentialDepositPDEX: () => 0,
        multisigStore: { find: () => w.multisig }, multisigUI: { review: async (o) => { w.reviews.push(o); } }, capabilitySession: { signingCheck: () => () => true, error: () => null },
        walletSession: { signingCheck: () => () => true, revision: () => 1, source: () => 'x' }, liveRuntimeError: () => null, assertCallableTransaction: async () => {},
        resolveWalletSigner: (fail) => { const d = defer(); w.signers.push({ ...d, fail }); return d.promise; },
        postAction: { observe: () => ({ stage: (f) => f, show: (f) => f }) }, showTxStatus: (a, stage) => ({ stage: typeof stage === 'string' ? stage : 'broadcast', text: 'said' }), showTxNotice: (m) => w.errors.push(m),
        mountIdentityEditor: async () => { if (w.mount) await w.mount.promise; return { hasIdentity: true, destroy() {}, save: () => ({ buildTx: () => tx, revision: 1 }) }; }
    };
    // What routeTo does before it looks at the new page: every navigation (a link, Back) goes through it.
    const route = bodyOf(SCRIPT, 'routeTo'), cut = route.indexOf('let mainTarget = target;');
    assert.ok(cut > 0, 'the start of routeTo changed');
    const own = new Set([...FNS, 'routeTo', ...LETS.match(/(?<=(let|,) )\w+/g)]);
    const env = new Proxy(scope, { has: (t, k) => typeof k === 'string' && !own.has(k), get: (t, k) => (k === Symbol.unscopables ? undefined : k in t ? t[k] : k in globalThis ? globalThis[k] : () => undefined) });
    const run = new Function('env', `with (env) { return (function () { ${LETS}\n${FNS.map(lift).join('\n')}\n${route.slice(0, cut)} }\nwireWalletStakingModals(); wireIdentityModalHandlers();\nreturn { ${FNS.join(', ')}, routeTo }; })(); }`)(env);
    const el = (id) => doc.getElementById(id), shown = (id) => !!el(id).style.display && el(id).style.display !== 'none';
    return Object.assign(w, { run, el, shown, press: (id) => { el(id).disabled = false; el(id).click(); }, leave: () => run.routeTo('blocks'),
        answer: async (i = w.signers.length - 1) => { w.signers[i].resolve({ account: { address: ME }, signer: {} }); await flush(); } });
}

const type = (w, id, v) => { w.el(id).value = v; };
const openUnstake = async (w) => { w.run.openUnstakeModal(); type(w, 'unstake-amount-input', '10'); };
const ACTIONS = {
    Send: { modal: 'send-modal', button: 'submit-send-tx-btn', open: async (w) => { w.run.openSendModal(); type(w, 'send-to-input', 'x'); type(w, 'send-amount-input', '5'); } },
    Unstake: { modal: 'unstake-modal', button: 'submit-unstake-tx-btn', open: openUnstake },
    Withdraw: { modal: 'unstake-modal', button: 'submit-withdraw-tx-btn', open: openUnstake },
    'Save identity': { modal: 'identity-modal', button: 'submit-identity-tx-btn', open: (w) => w.run.openIdentityModal() },
    'Clear identity': { modal: 'identity-modal', button: 'clear-identity-tx-btn', open: (w) => w.run.openIdentityModal() },
    Stake: { modal: 'stake-modal', button: 'submit-stake-tx-btn', open: (w) => w.run.openStakeModal() }
};
// One click, up to the moment the wallet is asked for the account.
async function clicked(a) {
    const w = world();
    await a.open(w); await flush();
    assert.equal(w.shown(a.modal), true, 'the dialog did not open: ' + w.errors.join());
    w.press(a.button); await flush();
    if (w.question.yes()) await flush();   // Clear identity asks first
    assert.deepEqual(w.question.asked, [], 'the browser was asked');
    assert.equal(w.signers.length, 1, 'the click did not reach the wallet: ' + w.doc.querySelector(`#${a.modal} [id$=error]`)?.textContent);
    return w;
}

for (const [name, a] of Object.entries(ACTIONS)) describe(name, () => {
    test('closes with its page', async () => {
        const w = world();
        await a.open(w); await flush();
        assert.equal(w.shown(a.modal), true);
        w.leave();
        assert.equal(w.shown(a.modal), false);
    });
    test('stays while the wallet is asked for the account, while it signs and while the transaction is sent; the wallet is asked once', async () => {
        const w = await clicked(a);
        assert.equal(w.el(a.button).getAttribute('aria-busy'), null, 'this is not the moment before the tracker');
        w.leave();
        assert.equal(w.shown(a.modal), true, 'closed while the wallet is asked for the account');
        await w.answer();
        assert.equal(w.el(a.button).getAttribute('aria-busy'), 'true');
        w.leave();
        assert.equal(w.shown(a.modal), true, 'closed while the wallet signs');
        const status = [];
        w.signs[0].resolve({ send: async (cb) => { status.push(cb); return () => {}; }, nonce: { toNumber: () => 1 } }); await flush();
        status[0]({ status: { isBroadcast: true, type: 'Broadcast', isReady: true }, events: [] }); await flush();
        w.leave();
        assert.equal(w.shown(a.modal), true, 'closed while it is sent');
        assert.deepEqual([w.signers.length, w.signs.length, status.length], [1, 1, 1]);
        w.trackers[0].stopWaiting(); await flush();   // not in a block in time: the status card has it from here
        w.leave();
        assert.equal(w.shown(a.modal), false);
    });
    test('a cancelled signature: it closes at the next navigation', async () => {
        const w = await clicked(a);
        await w.answer(); w.leave();
        w.signs[0].reject(new Error('Cancelled')); await flush();
        assert.equal(w.shown(a.modal), true, 'the reason is still to be read');
        w.leave();
        assert.equal(w.shown(a.modal), false);
    });
    test('refused before the wallet signs, or an unexpected error: it closes at the next navigation', async () => {
        for (const end of [(s) => { s.fail('Refused.'); s.resolve(undefined); }, (s) => { s.reject(new Error('unexpected')); }]) {
            const w = await clicked(a), lost = (e) => assert.equal(e.message, 'unexpected');
            process.once('unhandledRejection', lost);
            w.leave();
            assert.equal(w.shown(a.modal), true);
            end(w.signers[0]); await flush();
            process.removeListener('unhandledRejection', lost);
            w.leave();
            assert.equal(w.shown(a.modal), false);
        }
    });
    test('a wallet that never answers: once the wait is given up it closes at the next navigation', async () => {
        const w = await clicked(a), real = globalThis.setTimeout, caps = [];
        globalThis.setTimeout = (f, ms, ...rest) => (ms === SIGNING_CAP_MS ? (caps.push(f), 0) : real(f, ms, ...rest));
        try { await w.answer(); } finally { globalThis.setTimeout = real; }
        w.leave();
        assert.deepEqual([w.shown(a.modal), caps.length, w.signs.length], [true, 1, 1]);
        caps[0](); await flush();   // the signature request itself is still unanswered
        w.leave();
        assert.equal(w.shown(a.modal), false);
    });
});

describe('waits before the wallet is asked', () => {
    for (const [name, key] of [['Withdraw', 'spans'], ['Stake', 'recheck']]) test(`${name}: the chain is still being read`, async () => {
        const a = ACTIONS[name], w = world();
        w[key] = defer();
        await a.open(w); w.press(a.button); await flush();
        assert.equal(w.signers.length, 0);
        w.leave();
        assert.equal(w.shown(a.modal), true);
        w[key].resolve({ isSome: false }); await flush();
        assert.equal(w.signers.length, 1);
    });
    test('a form that is refused holds nothing', async () => {
        const w = world();
        await ACTIONS.Send.open(w); type(w, 'send-amount-input', '0');
        w.press('submit-send-tx-btn'); await flush();
        assert.equal(w.signers.length, 0);
        w.leave();
        assert.equal(w.shown('send-modal'), false);
    });
    test('Unstake and Withdraw together: the end of one does not let go of the other', async () => {
        for (const first of [0, 1]) {
            const w = await clicked(ACTIONS.Unstake);
            w.press('submit-withdraw-tx-btn'); await flush();
            assert.equal(w.signers.length, 2);
            w.signers[first].resolve(undefined); await flush();
            w.leave();
            assert.equal(w.shown('unstake-modal'), true);
            w.signers[1 - first].resolve(undefined); await flush();
            w.leave();
            assert.equal(w.shown('unstake-modal'), false);
        }
    });
    test('a multisig account: the dialog stays until the review opens, and holds nothing after it', async () => {
        const w = world();
        w.multisig = { address: ME };
        await ACTIONS.Send.open(w); w.press('submit-send-tx-btn');
        w.leave();
        assert.equal(w.shown('send-modal'), true);
        await flush();
        assert.deepEqual([w.reviews.length, w.signers.length], [1, 0]);
        w.leave();
        assert.equal(w.shown('send-modal'), false);
    });
});

describe('what a navigation leaves alone', () => {
    test('a dialog opened after it, also when another one closed with it', async () => {
        const w = world();
        await ACTIONS.Unstake.open(w);
        w.leave();
        await ACTIONS.Stake.open(w); await flush();
        assert.deepEqual([w.shown('unstake-modal'), w.shown('stake-modal')], [false, true]);
    });
    test('an identity that is still loading does not bring its dialog back', async () => {
        const w = world();
        w.mount = defer();
        const opening = w.run.openIdentityModal();
        w.leave();
        assert.equal(w.shown('identity-modal'), false);
        w.mount.resolve(); await opening; await flush();
        assert.equal(w.shown('identity-modal'), false);
    });
    test('Pay out closes on every navigation, also while it signs, as before', () => {
        const w = world();
        w.el('payout-modal').style.display = 'flex';
        w.el('submit-payout-tx-btn').setAttribute('aria-busy', 'true');
        w.leave();
        assert.equal(w.shown('payout-modal'), false);
    });
});

describe('the actions with their own review in the Identity dialog', () => {
    let chain;
    before(async () => { chain = await chainFixture(); });
    after(() => chain.disconnect());
    const some = (v) => ({ isSome: true, isNone: false, unwrap: () => v }), none = { isSome: false, isNone: true };
    async function dialog() {
        const w = reviewWorld(chain), { api, state } = w, win = new Window({ url: 'https://explorer.test/', settings }), doc = win.document;
        doc.body.innerHTML = BODY;
        const modal = doc.getElementById('identity-modal'), info = api.tx.identity.setIdentity({ display: { Raw: 'Team' } }).method.args[0];
        api.query.identity = { identityOf: async () => some({ info, deposit: '1', judgements: [] }), superOf: async () => none,
            registrars: async () => [some({ account: addr(7), fee: '5', fields: '3' })] };
        modal.style.display = 'flex';
        const asked = [];
        const editor = await mountIdentityEditor(modal, { getContext: w.context, getSigner: () => { const d = defer(); asked.push(d); return d.promise; } });
        const until = async (f, what) => { for (let i = 0; i < 100 && !f(); i++) await new Promise(r => setTimeout(r, 10)); assert.ok(f(), what + ': ' + modal.querySelector('[data-judgement-status]').textContent); };
        const signs = [], signer = { signPayload: () => { const d = defer(); signs.push(d); return d.promise; } };
        return { modal, asked, api, pair: w.pair, drop: w.drop, until, signs, signer, q: (s) => modal.querySelector(s), close: async () => { editor.destroy(); await win.happyDOM.close(); } };
    }
    test('a judgement: held while the wallet is asked and signs, not while the review waits for the reader', async () => {
        const x = await dialog();
        try {
            x.q('[data-judgement-review]').click();
            await x.until(() => x.asked.length, 'the wallet was not asked');
            assert.equal(closeControl.leaveDialog(x.modal), false, 'closed while the wallet is asked for the account');
            x.asked[0].resolve(x.signer);
            await x.until(() => x.q('.call-review'), 'no review');
            x.q('.call-review-ack input').click(); x.q('[data-review-confirm]').click();
            await x.until(() => x.signs.length, 'the wallet was not asked to sign');
            assert.equal(closeControl.leaveDialog(x.modal), false, 'closed while the wallet signs');
            x.signs[0].reject(new Error('Cancelled')); await flush();
            assert.equal(closeControl.leaveDialog(x.modal), true);
        } finally { await x.close(); }
    });
    test('a sub-account or username change: held from the click, let go when it fails', async () => {
        const x = await dialog(), reads = [];
        try {
            x.api.query.identity.subsOf = () => { const d = defer(); reads.push(d); return d.promise; };
            x.q('[data-links-panel]').open = true; await flush();
            x.q('[data-links-action]').innerHTML = '<option value="add" selected>Add</option>';   // the list that a finished load gives
            x.q('[data-links-target]').value = addr(8); x.q('[data-links-label]').value = 'Desk';
            const before = reads.length;
            x.q('[data-links-review]').disabled = false; x.q('[data-links-review]').click();
            await x.until(() => reads.length > before, 'the click did not reach the chain');
            assert.equal(closeControl.leaveDialog(x.modal), false);
            reads.forEach(d => d.reject(new Error('No answer'))); await flush();
            assert.equal(closeControl.leaveDialog(x.modal), true);
        } finally { await x.close(); }
    });
    // Nothing leaves this process: the api's only submission endpoint is replaced by a stream that the test drives.
    for (const [end, status] of [['is in a block', { InBlock: '0x' + '11'.repeat(32) }], ['is refused by the network', 'Invalid']]) {
        test(`a judgement on its way: held after the wallet signed, until it ${end}`, async () => {
            const x = await dialog(), sent = new Subject(), type = (v) => x.api.registry.createType('ExtrinsicStatus', v);
            const line = () => x.q('[data-judgement-status]').textContent;
            let subscribed = false;
            x.api.rpc.author.submitAndWatchExtrinsic = () => { subscribed = true; return sent; };
            try {
                x.q('[data-judgement-review]').click();
                await x.until(() => x.asked.length, 'the wallet was not asked');
                x.asked[0].resolve({ signPayload: async (p) => ({ id: 1, signature: x.api.registry.createType('ExtrinsicPayload', p, { version: p.version }).sign(x.pair).signature }) });
                await x.until(() => x.q('.call-review'), 'no review');
                x.q('.call-review-ack input').click(); x.q('[data-review-confirm]').click();
                await x.until(() => subscribed, 'nothing was submitted');
                const signing = line();
                sent.next(type('Ready'));
                await x.until(() => line() !== signing, 'the status did not follow');
                await flush();
                assert.equal(closeControl.leaveDialog(x.modal), false, 'closed while the transaction is on its way: ' + line());
                const waiting = line();
                sent.next(type(status));
                await x.until(() => line() !== waiting, 'the end was not shown');
                await flush();
                assert.equal(closeControl.leaveDialog(x.modal), true, 'still held: ' + line());
            } finally { await x.close(); x.drop(); }
        });
    }
    test('a review that only waits for the reader closes', async () => {
        const x = await dialog();
        try {
            x.q('[data-judgement-review]').click();
            await x.until(() => x.asked.length, 'the wallet was not asked');
            x.asked[0].resolve(x.signer);
            await x.until(() => x.q('.call-review'), 'no review');
            assert.equal(closeControl.leaveDialog(x.modal), true);
            await flush();
            assert.equal(x.signs.length, 0);
        } finally { await x.close(); }
    });
});

describe('the whole page', () => {
    const seed = { pdex_tour_seen_v1: '1', pdex_wallet_address: ME, pdex_wallet_source: 'polkadot-js', pdex_wallet_last_source: 'polkadot-js' };
    const mine = { address: ME, identity: 'Unknown', balance: { free: 500, reserved: 0, total: 500, transferable: 499, transferableAllowDeath: 500 },
        staking: { totalStaked: 200, activeStaked: 200, activeStakedPlanck: '200000000000000', nominating: [], ledgerRead: 'ok' }, rewards: {}, network: {}, recentTransactions: [] };
    const page = (steps) => runPage({ path: 'blocks', seed, wallets: { 'polkadot-js': [ME] }, api: { '/api/wallet/': mine }, steps });
    const open = (html) => { const e = parse(html).document.body.firstElementChild; return !!e.style.display && e.style.display !== 'none'; };
    test('Back closes Unstake and Identity; a link that opens Stake opens it', async () => {
        const p = await page([{ wait: 100 }, { go: '/wallet/' + ME, wait: 400 }, { click: '#wallet-act-unstake' }, { dump: '#unstake-modal' }, { back: true, wait: 200 }, { dump: '#unstake-modal' },
            { go: '/wallet/' + ME, wait: 400 }, { click: '#wallet-act-identity' }, { dump: '#identity-modal' }, { go: '/stake', wait: 500 }, { dump: '#identity-modal' }, { dump: '#stake-modal' }]);
        assert.deepEqual(p.dumps.map(open), [true, false, true, false, true], p.errors.join(' | '));
    });
});
