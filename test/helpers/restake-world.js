// The chain, the wallet and the page for the Stake again tests (issue #338). The dialog is index.html's own markup, the
// close wiring and the signing attempt are the real ones (lib/close-control.js), and the submit and open functions are
// lifted from script.js; only the chain and the end of submitSignedTx are fakes. Made-up addresses.
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { encodeAddress } from '@polkadot/util-crypto';
import { INDEX_HTML } from './head-page.js';
import { bodyOf, readRepo } from './source.js';
import * as closeControl from '../../lib/close-control.js';
import * as signWait from '../../lib/sign-wait.js';
import * as restake from '../../lib/restake.js';
import { createRestakeDialog } from '../../lib/restake-view.js';
import { escapeHtml } from '../../lib/html-escape.js';

export const PDEX = 10n ** 12n;
export const DAY = 86400000;
export const NOW = Date.UTC(2026, 11, 29, 12, 0, 0);
export const addr = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
export const ME = addr(7), CONTROLLER = addr(8), STASH = addr(9), V1 = addr(21), V2 = addr(22), V3 = addr(23);
const num = (v) => ({ toNumber: () => Number(v), toString: () => String(v) });
const opt = (v) => ({ isSome: v != null, isNone: v == null, unwrap: () => v });

// The default account: 1,000 staked, 200 finished at era 500, 200 ready in 12 eras, 300 (the newest) in 27.
export const CHUNKS = Object.freeze([{ value: 200n * PDEX, era: 500 }, { value: 200n * PDEX, era: 512 }, { value: 300n * PDEX, era: 527 }]);
export const chainOf = (over = {}) => ({ block: 900, active: 1000n * PDEX, chunks: CHUNKS.map(c => ({ ...c })), era: 500, targets: [V1, V2], validating: 0,
    controller: ME, account: ME, stash: ME, minNominatorBond: 100n * PDEX, ed: PDEX, bondingDuration: 28, fail: null, wait: null, ...over });

// The api over a chain object that a test may change between two reads. chain.fail: the storage item whose read fails.
// fees: gets the call and the arguments of every transaction whose fee was asked for.
export function fakeApi(chain, calls = [], fees = []) {
    const read = (name, f) => async (...a) => {
        calls.push(name);
        if (chain.wait) await chain.wait.promise;
        if (chain.fail === name) throw new Error('no answer');
        return f(...a);
    };
    const tx = (method) => (...args) => ({ call: method, args: args.map(String), method: { toHex: () => method }, paymentInfo: async () => { fees.push([method, ...args.map(String)]); return { partialFee: 2_100_000_000n }; } });
    return {
        consts: { staking: { sessionsPerEra: num(6), bondingDuration: num(chain.bondingDuration) }, babe: { epochDuration: num(1200), expectedBlockTime: num(12000) },
            balances: { existentialDeposit: num(chain.ed) } },
        query: {
            system: { number: read('number', () => num(chain.block)), account: async () => ({ data: { free: num(50n * PDEX), reserved: num(0), frozen: num(0), feeFrozen: num(0), miscFrozen: num(0) } }) },
            staking: {
                bonded: read('bonded', (a) => opt(a === chain.stash && chain.controller ? { toString: () => chain.controller } : null)),
                ledger: read('ledger', (a) => opt(chain.active == null || a !== (chain.controller || chain.account) ? null
                    : { stash: { toString: () => chain.stash }, active: num(chain.active), unlocking: chain.chunks.map(c => ({ value: num(c.value), era: num(c.era) })) })),
                currentEra: read('currentEra', () => opt(num(chain.era))),
                activeEra: read('activeEra', () => opt({ index: num(chain.era), start: opt(num(NOW)) })),
                nominators: read('nominators', (a) => opt(a === chain.stash && chain.targets ? { targets: chain.targets.map(t => ({ toString: () => t })) } : null)),
                validators: { size: read('validators', (a) => num(a === chain.stash ? chain.validating : 0)) },
                minNominatorBond: read('minNominatorBond', () => num(chain.minNominatorBond))
            }
        },
        tx: { staking: { rebond: tx('staking.rebond') } }
    };
}

const SCRIPT = readRepo('script.js', new URL('../x', import.meta.url));
const lift = (name) => (SCRIPT.includes(`async function ${name}(`) ? 'async ' : '') + bodyOf(SCRIPT, name);
const BODY = INDEX_HTML.slice(INDEX_HTML.indexOf('<body'), INDEX_HTML.lastIndexOf('</body>') + 7).replace(/^<body[^>]*>/, '').replace(/<\/body>$/, '').replace(/<script[\s\S]*?<\/script>/g, '');
export const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 1)); };
export const defer = () => { const d = {}; d.promise = new Promise((y, n) => { d.resolve = y; d.reject = n; }); return d; };
export const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');

const open = new Set();
export const closeWorlds = async () => { for (const w of open) { open.delete(w); await w.happyDOM.close(); } };
export async function dialogWorld({ chain = {}, connected = ME, account = ME, multisig = false, onContinue, data = {} } = {}) {
    const win = new Window({ url: 'https://explorer.test/wallet/' + account, settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } }), doc = win.document;
    open.add(win);
    doc.body.innerHTML = BODY;
    const w = { win, doc, chain: chainOf({ account, ...chain }), calls: [], jobs: [], looked: [], notices: [], questions: [], answer: true, connected, revision: 1, tracked: null, staked: 0, timers: [], cards: [], fees: [], now: NOW };
    w.unknown = restake.createUnknownResults?.({ now: () => w.now });
    w.api = fakeApi(w.chain, w.calls, w.fees);
    w.data = { address: account, staking: { ledgerRead: 'ok', ...data } };
    const scope = {
        document: doc, console, ...closeControl, ...signWait, ...restake, stakingEscapeHtml: escapeHtml, stakingShortAddress: (a) => String(a).slice(0, 6),
        formatDuration: (ms) => `${Math.round(ms / DAY)} days`, isSameAddress: (a, b) => a === b, openNote() {}, openPress: async () => undefined, closeOpenQuestion() {}, openNotes: { settle: async () => '' }, getStoredWallet: () => w.connected,
        get currentWalletData() { return w.data; }, get globalApi() { return w.api; }, stakeRefresh: { tracked: () => w.tracked, opened: () => { w.settling = true; } },
        walletSession: { revision: () => w.revision }, multisigStore: { find: () => (multisig ? { address: account } : null) }, countdownTick: { touch() {} },
        restakeUnknown: w.unknown,
        openStakeModal: (o) => { w.staked++; w.again = (o && o.again) || null; w.hiddenAtStake = w.root.style.display === 'none'; }, showTxNotice: (m) => w.notices.push(m), navigator: { clipboard: { writeText: async () => {} } },
        // The dialog's real parts, with this test's clock and no debounce. onContinue is script.js's own unless a test gives one.
        createRestakeDialog: (o) => createRestakeDialog({ ...o, now: () => w.now, onLook: (which) => w.looked.push(which), feeDelayMs: 0, setTimer: (f, ms) => w.timers.push({ f, ms }), clearTimer() {}, ...(onContinue === undefined ? {} : { onContinue: onContinue || null }), ...(w.checkMs ? { checkMs: w.checkMs } : {}) }),
        // The end of submitSignedTx as a dialog sees it: the wallet is asked, then the tracker has the button.
        submitSignedTx: async (o) => {
            const job = { o, tx: null, button: o.button };
            w.jobs.push(job);
            o.wait.wallet();
            if (w.signer) await w.signer.promise;
            if (!o.wait.start()) { job.stopped = true; return; }
            if (multisig) { job.tx = o.buildTx(w.api); return; }   // the review has it: no tracker, and nothing marks this button busy
            const only = { onError: o.wait.only(o.onError), onSuccess: o.wait.only(o.onSuccess) };
            o.button.disabled = true; o.button.setAttribute('aria-busy', 'true');
            o.onStage('signing', {});
            job.tx = o.buildTx(w.api);
            const free = () => { o.button.disabled = false; o.button.removeAttribute('aria-busy'); o.button.textContent = o.idleText; };
            job.sent = () => o.onStage('broadcast', {});
            job.stage = async (s, m = {}) => { free(); o.onStage(s, { stage: s, ...m }); await flush(); };
            job.inBlock = async () => { free(); o.onStage('inBlock', { stage: 'inBlock' }); only.onSuccess(); await flush(); };
            job.fail = async (m) => { free(); o.onStage(m.stage, m); only.onError(m.text, m); await flush(); };
        }
    };
    const env = new Proxy(scope, { has: (t, k) => typeof k === 'string' && !['restakeDialog', 'openRestakeModal', 'submitRestakeTx', 'restakeDialogView'].includes(k), get: (t, k) => (k === Symbol.unscopables ? undefined : k in t ? t[k] : globalThis[k]) });
    const make = (names) => new Function('env', `with (env) { return (function () { let restakeDialog = null;\n${names.map(lift).join('\n')}\nreturn { ${names.join(', ')} }; })(); }`)(env);
    w.run = SCRIPT.includes('function submitRestakeTx(') ? make(['restakeDialogView', 'openRestakeModal', 'submitRestakeTx']) : { openRestakeModal() {}, restakeDialogView: () => createRestakeDialog({}) };
    w.root = doc.getElementById('restake-modal') || doc.createElement('div');
    w.el = (id) => doc.getElementById(id);
    w.shown = (id) => { for (let e = w.el(id); e; e = e.parentElement) { if (e.hidden || (e.style && e.style.display === 'none')) return false; if (e === w.root) return true; } return false; };
    w.say = (id) => text(w.el(id));
    closeControl.wireCloseControls(doc, { getDepth: () => 0, setDepth() {}, back() {}, navigate() {}, notice: (m) => w.notices.push(m), confirmFn: () => { w.questions.push(1); return w.answer; } });
    const x = w.el('close-restake-modal');
    if (x) x.addEventListener('click', () => { w.root.style.display = 'none'; });
    const sign = w.el('submit-restake-tx-btn');
    if (sign && w.run.submitRestakeTx) sign.addEventListener('click', closeControl.holdingDialog(w.root, w.run.submitRestakeTx, () => w.run.restakeDialogView().settled()));
    w.open = async (o) => { assert.ok(w.el('restake-modal'), 'index.html has the Stake again dialog'); w.run.openRestakeModal(o); await flush(); };
    w.type = (v) => { const i = w.el('restake-amount-input'); i.value = v; i.dispatchEvent(new win.Event('input', { bubbles: true })); };
    w.tick = (on) => { const c = w.el('restake-ready-input'); c.checked = on; c.dispatchEvent(new win.Event('change', { bubbles: true })); };
    w.click = async (id) => { w.el(id).click(); await flush(); };
    w.sign = () => w.click('submit-restake-tx-btn');
    w.poll = async () => { const t = w.timers.splice(0); for (const x of t) x.f(); await flush(); };
    return w;
}
