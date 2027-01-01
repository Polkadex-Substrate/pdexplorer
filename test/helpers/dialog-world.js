// The dialogs that sign (Stake, Send, Unstake, Identity) for tests: the functions, the click wiring, the close wiring and the
// start of routeTo are the real ones of script.js, run on index.html's own markup with the real tracker (lib/tx-submit.js);
// only the chain and the wallet are fakes. real: resolveWalletSigner is the real one too, over a wallet that answers when told.
// review: the account is a multisig and its review is the real one (lib/multisig-view.js), which reads the global document.
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { encodeAddress } from '@polkadot/util-crypto';
import { INDEX_HTML } from './head-page.js';
import { bodyOf, readRepo } from './source.js';
import { reviewWorld, addr } from './call-review-world.js';
import * as closeControl from '../../lib/close-control.js';
import * as signWait from '../../lib/sign-wait.js';
import { createConfirmDialog } from '../../lib/confirm-dialog.js';
import { findSigner } from '../../lib/wallet-sources.js';
import { closeSigningModals, createRouteScope } from '../../lib/wallet-aware.js';
import { trackSignedTx } from '../../lib/tx-submit.js';
import * as txStatus from '../../lib/tx-status.js';
import { mountIdentityEditor } from '../../lib/identity-editor-view.js';
import { questionWorld } from './sign-question-world.js';
import { createMultisigUI } from '../../lib/multisig-view.js';
import { multisigChain } from './multisig-review-dom.js';
import { A } from './wallet-world.js';

const SCRIPT = readRepo('script.js', new URL('../x', import.meta.url));
export const ME = encodeAddress(new Uint8Array(32).fill(7), 88);
const BODY = INDEX_HTML.slice(INDEX_HTML.indexOf('<body'), INDEX_HTML.lastIndexOf('</body>') + 7).replace(/^<body[^>]*>/, '').replace(/<\/body>$/, '').replace(/<script[\s\S]*?<\/script>/g, '');
export const settings = { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true };
export const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 1)); };
export const defer = () => { const d = {}; d.promise = new Promise((y, n) => { d.resolve = y; d.reject = n; }); return d; };
const lift = (name) => (SCRIPT.includes(`async function ${name}(`) ? 'async ' : '') + bodyOf(SCRIPT, name);

const FNS = ['openStakeModal', 'openSendModal', 'openUnstakeModal', 'openIdentityModal', 'submitStakeTx', 'submitSendTx', 'submitUnstakeTx',
    'submitCouncilCandidacy', 'submitCouncilVote', 'submitWithdrawUnbonded', 'submitSetIdentity', 'submitClearIdentity', 'submitSignedTx', 'leavePayoutModal', 'wireIdentityModalHandlers', 'wireWalletStakingModals', 'updateSendSignGate',
    'showSendError', 'clearSendError', 'showIdentityError', 'hideIdentityError', 'showStakeError', 'clearStakeError', 'decodeUnstakeError'];
const LETS = 'let routeGeneration = 0, payoutRun = null, stakeSelected = new Map(), sendValidRecipient, sendLastFeePDEX = null, sendFeeEstimateFailed = false, sendFeeDebounce = null, unstakeFullUnbondIntent = false, unstakeMaxPlanck = null, withdrawControllerAddress = null;';

const open = new Set();   // each window holds the whole page: a file with many tests closes them after each one
const page = { document: globalThis.document, MutationObserver: globalThis.MutationObserver };
export const closeWorlds = async () => { Object.assign(globalThis, page); for (const w of open) { open.delete(w); await w.happyDOM.close(); } };
export function world({ real = false, review = false } = {}) {
    const win = new Window({ url: 'https://explorer.test/wallet/' + ME, settings }), doc = win.document;
    open.add(win);
    doc.body.innerHTML = BODY;
    const w = { win, doc, signers: [], signs: [], spans: null, recheck: null, trackers: [], mount: null, errors: [], multisig: null, reviews: [], letGo: 0,
        cards: [], withdrawn: [], requests: [], gap: null, callable: null, sends: [], revision: 1 };
    const tx = { method: { toHex: () => (review ? '0x0400' : '0x00') }, nonce: { toNumber: () => 1 }, 
        signAsync: async (who, o) => { if (w.gap) await w.gap.promise; if (real) return o.signer.signPayload({}); const d = defer(); w.signs.push(d); return d.promise; } };
    const api = { registry: {}, on() {}, off() {}, rpc: { chain: { getHeader: async () => ({ number: { toNumber: () => 5 } }) } },
        tx: { staking: { withdrawUnbonded: (n) => { w.withdrawn.push(n); return tx; }, chill: () => tx, unbond: () => tx }, identity: { clearIdentity: () => tx } },
        query: { staking: { slashingSpans: () => (w.spans ? w.spans.promise : Promise.resolve({ isSome: false })) } } };
    if (review) {
        const chain = multisigChain({ signAsync: tx.signAsync, nonce: tx.nonce });
        Object.assign(globalThis, { document: doc, MutationObserver: win.MutationObserver });
        Object.assign(api, { genesisHash: chain.api.genesisHash, runtimeVersion: chain.api.runtimeVersion, registry: chain.api.registry, consts: chain.api.consts,
            query: { ...api.query, ...chain.api.query }, tx: Object.assign(chain.api.tx, api.tx) });
        w.multisig = chain.multisig;
        w.accounts = async () => [{ address: A, name: 'Alice', source: 'x' }];
        w.ui = createMultisigUI({ store: { find: () => w.multisig }, storage: { getItem: () => null, setItem() {} }, api: () => api, accounts: () => w.accounts(), selected: () => w.multisig.address,
            select() {}, submit: (o) => w.run.submitSignedTx(o), refresh() {}, fetchJson: async () => ({}), canAskWallets: () => !!w.askWallets, askWallets: (s) => w.askWallets(s) });
    }
    w.question = questionWorld({ doc, notice: (m) => w.errors.push(m) });
    const release = Object.assign(() => {}, { stage() {} });
    api.query.elections = { candidates: async () => [] };
    api.tx.elections = { submitCandidacy: () => tx, vote: () => tx };
    const scope = {
        candidacyModal: doc.getElementById('council-candidacy-modal'), voteModal: doc.getElementById('council-vote-modal'),
        councilPalletName: 'elections', councilVoteSelected: new Map([[ME, true]]),
        ...closeControl, ...signWait, notConfirmed: txStatus.notConfirmed, createConfirmDialog, findSigner, closeSigningModals, trackSignedTx: (o) => { const t = trackSignedTx(o); w.trackers.push(t); return t; }, window: win, document: doc, console: { ...console, warn() {}, log() {} }, globalApi: api, pageScope: createRouteScope(),
        currentWalletData: { address: ME, identity: 'Unknown', balance: {}, staking: { activeStaked: 100, totalStaked: 0, nominating: [] }, network: { minStake: 1 } },
        getStoredWallet: () => ME, isSameAddress: (a, b) => a === b, history: win.history, legacyGovRedirect: () => null, ...w.question.names, closeOpenQuestion: () => { if (w.closeOpenQuestion) w.closeOpenQuestion(); },
        openPress: (o) => (w.openPress ? w.openPress(o) : undefined), openNote: (o) => { if (w.openNote) w.openNote(o); },   // earlier transactions with no known result (lib/open-result-view.js)
        democracyView: { stop() {} }, govDetailPage: { stop() {} }, IDENTITY_FIELD_KEYS: ['display'],
        stakeCard: { press: (d) => ({ data: d }), planOptions: () => ({}), render() {}, letGo() { w.letGo++; }, recheck: async () => { if (w.recheck) await w.recheck.promise; return release; } },
        stakeCardView: () => ({ open: () => 1, setPayee() {} }), stakeRefresh: { tracked() {}, opened() {} }, loadStakeChoice: async () => {},
        stakeFormPlan: () => ({ plan: { primary: 'SC-1' } }), stakeCopy: () => 'Sign', stakeResultParams: () => ({}), buildStakeTx: () => tx, buildCheckedUnbondTx: () => tx, buildTransferTx: () => tx,
        signerRoles: () => ({ controllerDiffers: false }), isPositiveNumberInput: (s) => Number(s) > 0, refreshWithdrawableUnbonded: async () => {}, pdexToPlanck: (s) => s, stakingFormatPDEX: String,
        sendRecipientProblem: () => null, sendableBalance: () => 100, getExistentialDepositPDEX: () => 0,
        multisigStore: { find: () => w.multisig }, multisigUI: { generation: () => w.ui?.generation?.(), review: async (o) => { w.reviews.push(o); if (w.ui) await w.ui.review(o); } }, capabilitySession: { signingCheck: () => () => true, error: () => null },
        walletSession: { signingCheck: () => () => true, revision: () => w.revision, source: () => 'x', lastSource: () => 'x' }, liveRuntimeError: () => null, assertCallableTransaction: async () => { if (w.callable) await w.callable.promise; },
        allInjected: () => ({ x: {} }), signingKeys: () => ['x'], walletSources: { enabledKeys: () => ['x'], read: () => { const d = defer(); w.signers.push(d); return d.promise; },
            signer: () => ({ signPayload: () => { const d = defer(); w.requests.push(d); return d.promise; } }) },
        resolveWalletSigner: (fail) => { const d = defer(); w.signers.push({ ...d, fail }); return d.promise; },
        postAction: { observe: () => ({ stage: (f) => f, show: (f) => f }) }, showTxStatus: (a, stage, events, failure, extra) => { if (w.showTxStatus) return w.showTxStatus(a, stage, events, failure, extra); const text = failure ? String(failure.message || failure) : 'said'; w.cards.push(text); return { stage: typeof stage === 'string' ? stage : 'broadcast', text }; }, showTxNotice: (m) => w.errors.push(m),
        mountIdentityEditor: async (modal, o) => { w.editorAsks = o; if (w.mount) await w.mount.promise; return { hasIdentity: true, destroy() {}, save: () => ({ buildTx: () => tx, revision: 1 }) }; }
    };
    // What routeTo does before it looks at the new page: every navigation (a link, Back) goes through it.
    const route = bodyOf(SCRIPT, 'routeTo'), cut = route.indexOf('let mainTarget = target;');
    assert.ok(cut > 0, 'the start of routeTo changed');
    const at = SCRIPT.indexOf('wireCloseControls(document, {'), closing = SCRIPT.slice(at, SCRIPT.indexOf('\n});', at) + 4);
    const council = ['submit-candidacy-tx-btn', 'submit-vote-tx-btn'].map(id => {
        const begin = SCRIPT.indexOf("if (document.getElementById('" + id + "')) {");
        assert.ok(begin > 0);
        return SCRIPT.slice(begin, SCRIPT.indexOf('\n}', begin) + 2);
    }).join('\n');
    const fns = real ? [...FNS, 'resolveWalletSigner'] : FNS;
    const own = new Set([...fns, 'spaNavDepth', 'routeTo', ...LETS.match(/(?<=(let|,) )\w+/g)]);
    const env = new Proxy(scope, { has: (t, k) => typeof k === 'string' && !own.has(k), get: (t, k) => (k === Symbol.unscopables ? undefined : k in t ? t[k] : k in globalThis ? globalThis[k] : () => undefined) });
    const run = new Function('env', `with (env) { return (function () { ${LETS} let spaNavDepth = 0;\n${fns.map(lift).join('\n')}\n${route.slice(0, cut)} }\nwireWalletStakingModals(); wireIdentityModalHandlers(); ${council}\n${closing}\nreturn { takeSubmits: (f) => { submitSignedTx = async (o) => f(o); }, fullUnstake: () => { unstakeFullUnbondIntent = true; unstakeMaxPlanck = '100'; }, setPayoutRun: (r) => { payoutRun = r; }, setController: (a) => { withdrawControllerAddress = a; }, ${FNS.join(', ')}, routeTo, feeFails: (v) => { sendFeeEstimateFailed = v; updateSendSignGate(); } }; })(); }`)(env);
    const el = (id) => doc.getElementById(id), shown = (id) => !!el(id).style.display && el(id).style.display !== 'none';
    return Object.assign(w, { api, tx, run, el, shown, press: (id) => { el(id).disabled = false; el(id).click(); }, leave: () => run.routeTo('blocks'),
        answer: async (i = w.signers.length - 1) => { w.signers[i].resolve(real ? { status: 'ok', accounts: [{ address: review ? A : ME }] } : { account: { address: ME }, signer: {} }); await flush(); } });
}

export const type = (w, id, v) => { w.el(id).value = v; };
const openUnstake = async (w) => { w.run.openUnstakeModal(); type(w, 'unstake-amount-input', '10'); };
export const ACTIONS = {
    Send: { modal: 'send-modal', button: 'submit-send-tx-btn', open: async (w) => { w.run.openSendModal(); type(w, 'send-to-input', 'x'); type(w, 'send-amount-input', '5'); } },
    Unstake: { modal: 'unstake-modal', button: 'submit-unstake-tx-btn', open: openUnstake },
    Withdraw: { modal: 'unstake-modal', button: 'submit-withdraw-tx-btn', open: openUnstake },
    'Save identity': { modal: 'identity-modal', button: 'submit-identity-tx-btn', open: (w) => w.run.openIdentityModal() },
    'Clear identity': { modal: 'identity-modal', button: 'clear-identity-tx-btn', open: (w) => w.run.openIdentityModal() },
    Stake: { modal: 'stake-modal', button: 'submit-stake-tx-btn', open: (w) => w.run.openStakeModal() }
};

const some = (v) => ({ isSome: true, isNone: false, unwrap: () => v }), none = { isSome: false, isNone: true };
// The real editor of the Identity dialog on the real metadata: its three panels sign with their own review.
export async function identityDialog(chain) {
    const w = reviewWorld(chain), { api, state } = w, win = new Window({ url: 'https://explorer.test/', settings }), doc = win.document;
    doc.body.innerHTML = BODY;
    const modal = doc.getElementById('identity-modal'), info = api.tx.identity.setIdentity({ display: { Raw: 'Team' } }).method.args[0];
    api.query.identity = { identityOf: async () => some({ info, deposit: '1', judgements: [] }), superOf: async () => none,
        registrars: async () => [some({ account: addr(7), fee: '5', fields: '3' })] };
    modal.style.display = 'flex';
    const asked = [];
    const editor = await mountIdentityEditor(modal, { getContext: w.context, getSigner: () => { const d = defer(); asked.push(d); return d.promise; } });
    const until = async (f, what) => { for (let i = 0; i < 100 && !f(); i++) await new Promise(r => setTimeout(r, 10)); assert.ok(f(), what + ': ' + modal.querySelector('[data-judgement-status]').textContent); };
    const notices = [], confirm = createConfirmDialog(doc);
    closeControl.wireCloseControls(doc, { getDepth: () => 0, setDepth() {}, back() {}, navigate() {}, confirmFn: confirm, notice: (m) => notices.push(m) });
    doc.getElementById('close-identity-modal').addEventListener('click', () => { modal.style.display = 'none'; });
    const signs = [], signer = { signPayload: () => { const d = defer(); signs.push(d); return d.promise; } };
    return { modal, doc, notices, asked, api, pair: w.pair, drop: w.drop, until, signs, signer, q: (s) => modal.querySelector(s), close: async () => { editor.destroy(); await win.happyDOM.close(); } };
}
