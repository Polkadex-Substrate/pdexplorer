// My Account drawn from the real render functions with test data (spec cto-team/design/2026-12-23-account-page-spec.md):
// the frame, the action bar, the balance breakdown, the multisig card with an incomplete search, the Validator card, the
// Advanced card with recovery and indices mounted, and the APR card lifted from script.js. Nothing reaches a network.
// Every address is synthetic (32 repeated bytes).
import vm from 'node:vm';
import { Window } from 'happy-dom';
import { escapeHtml } from '../../lib/html-escape.js';
import { createWalletSections, actionBarHtml } from '../../lib/wallet-sections.js';
import { createPayoutRefresh } from '../../lib/payout-refresh.js';
import { createKnownResults } from '../../lib/known-results.js';
import { renderBalanceLocks } from '../../lib/balance-locks-view.js';
import { describeAccountLocks } from '../../lib/balance-locks.js';
import * as advanced from '../../lib/wallet-advanced-view.js';
import { mountRecovery } from '../../lib/recovery-view.js';
import { mountIndices } from '../../lib/account-indices-view.js';
import { createMultisigStore } from '../../lib/multisig.js';
import { createMultisigUI } from '../../lib/multisig-view.js';
import { walletValidatorCard } from '../../lib/validator-delegate.js';
import { KNOWN_GENESIS } from '../../lib/fixture-name.js';
import { addr, memStorage } from './wallet-world.js';
import { readRepo, bodyOf } from './source.js';

const { advancedShellHtml, proxyAddFormHtml, calculatorHtml, pendingHtml, multisigToolsHtml = () => '' } = advanced;
const SCRIPT = readRepo('../script.js', import.meta.url);
export const earnings = await import('../../lib/validator-earnings.js').then(m => ({ ...m }), () => ({}));
export const ME = addr(9), VAL = addr(41);
export const DAY = 86400000, NOW = Date.now();
const PDEX = 10n ** 12n;
const short = (a) => { const s = String(a || ''); return s.length > 16 ? `${s.slice(0, 6)}…${s.slice(-6)}` : s; };
export const fmt = { pdex: (v) => Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 }), number: (n) => Number(n).toLocaleString('en-US'),
    esc: escapeHtml, short, duration: (ms) => `${Math.round(ms / 3600000)} hours` };
const helpIcon = (slug, label) => `<a href="/help/${slug}" class="help-inline-icon" title="${escapeHtml(label || '')}" aria-label="${escapeHtml(label || '')}"><i class="bx bx-help-circle"></i></a>`;

export const rows = (n, over = {}) => Array.from({ length: n }, (_, i) => ({ era: 900 - i, amount: 1.5, validator: ME, timestamp: NOW - (i + 1) * DAY, status: 'claimed', ...over }));
export const rewardsOf = (over = {}) => ({ address: ME, claimed: rows(20), unclaimed: [], apr: { bondedAmount: 200, apr30d: 453.38, apr90d: 453.38, aprAll: 453.38 }, ...over });
export const walletOf = (over = {}) => ({ address: ME, identity: 'Test Node',
    balance: { free: 60, reserved: 240, total: 300, transferable: 59, transferableAllowDeath: 60 },
    staking: { isStaker: true, isValidator: true, isNominator: false, totalStaked: 220, activeStaked: 200, unlocking: 20, ledgerRead: 'ok', nominating: [] },
    rewards: { claimedTotal: 30, unpaidTotal: 0, unpaidCount: 0, unclaimedFresh: true, unpaidEntries: [], recentClaimed: rows(5) }, recentTransactions: [],
    network: { minStake: 100, activeNominators: 1500, totalNominators: 2300, activeValidators: 200, totalValidators: 300, eraDurationMs: DAY, unbondingMs: 28 * DAY, currentEra: 901 }, ...over });
export const locksModel = () => ({ address: ME, ...describeAccountLocks({
    free: String(60n * PDEX), reserved: String(240n * PDEX), frozen: '0', ed: String(PDEX), block: 1_000_000, blockMs: 12000, bondingDays: 28, locks: [], freezes: [],
    holds: [{ id: 'Staking.Staking', amount: String(220n * PDEX) }], reserves: [], staking: { bonded: true, total: String(220n * PDEX), active: String(200n * PDEX), unlocking: String(20n * PDEX) },
    democracy: null, elections: null, identity: { deposit: String(20n * PDEX) }, proxy: null, pallets: { vesting: false, ormlVesting: false } }) });

const some = (v) => ({ isSome: true, isNone: false, unwrap: () => v }), none = { isSome: false, isNone: true };
export function fakeApi() {
    const accounts = Object.assign(async (n) => (n === 42 ? some([ME, String(PDEX), false]) : none), { entriesPaged: async () => [[{ args: [42] }, some([ME, String(PDEX), false])]] });
    const query = { indices: { accounts }, recovery: { recoverable: async () => none, activeRecoveries: { entries: async () => [] } } };
    return { genesisHash: Object.keys(KNOWN_GENESIS).find(k => KNOWN_GENESIS[k] === 'mainnet'), registry: { createType: () => ({ toHex: () => '0x01a8' }) }, query, tx: { recovery: {} },
        at: async () => ({ query }), rpc: { chain: { getFinalizedHead: async () => '0x' + 'ab'.repeat(32) } },
        consts: { indices: { deposit: String(PDEX) }, recovery: { maxFriends: 9, configDepositBase: '5000000000000', friendDepositFactor: '500000000000' } } };
}

// The APR card, the real function over the page. validates: what the chain read said (null: not known).
export function paintApr(doc, { wallet, rewards, days = 30, validates = null }) {
    const ctx = { document: doc, Object, Array, Number, Math, Date, String, parseInt, walletAprData: rewards, walletAprDays: days, currentWalletData: wallet, walletValidates: validates, isSameAddress: (a, b) => a === b,
        stakingEscapeHtml: escapeHtml, stakingFormatPDEX: fmt.pdex, stakingFormatNumber: fmt.number, ...earnings };
    vm.createContext(ctx);
    const at = SCRIPT.indexOf('const WALLET_APR_PERIODS = [');
    vm.runInContext([SCRIPT.slice(at, SCRIPT.indexOf('];', at) + 2), bodyOf(SCRIPT, 'computeWalletApr'), bodyOf(SCRIPT, 'renderWalletAprCard'), 'renderWalletAprCard();'].join('\n'), ctx);
}
// The APR tile of /staking-rewards.
export function stakingAprTile(data) {
    const ctx = { Object, Array, Number, Math, Date, String, isSameAddress: (a, b) => a === b, stakingEscapeHtml: escapeHtml, stakingFormatPDEX: fmt.pdex, stakingFormatNumber: fmt.number, ...earnings };
    vm.createContext(ctx);
    vm.runInContext(bodyOf(SCRIPT, 'renderStakingAprCard') + '\nglobalThis.__f = renderStakingAprCard;', ctx);
    return ctx.__f(data.apr, data);
}

export const flush = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };

export async function accountPage({ wallet = walletOf(), rewards = rewardsOf(), validator = { validating: true, hasKeys: true }, isOwn = true, bar = true, days = 30, mount = true, tab = '' } = {}) {
    const win = new Window({ url: 'https://explorer.test/wallet' + (tab ? '?tab=' + tab : ''), settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
    const doc = win.document;
    doc.body.innerHTML = '<div class="dashboard"><div class="wallet-page page-section" data-page="wallet"><div id="wallet-dashboard"></div></div></div>';
    const root = doc.getElementById('wallet-dashboard'), get = (id) => doc.getElementById(id);
    let data = wallet;
    const post = { subscribe: () => () => {} }, known = createKnownResults({ storage: null });
    const payout = createPayoutRefresh({ doc, known, post, data: () => data, fmt });
    const barHtml = (d) => actionBarHtml(d, { esc: escapeHtml, stakeable: 1, payoutButton: payout.buttonHtml(d) });
    let serve = null;
    const sections = createWalletSections({ doc, win, post, known, data: () => data, setData: (d) => { data = d; }, fmt, payout, fetchWallet: async () => ({ ok: true, json: async () => serve }), parts: { bar: barHtml } });
    root.innerHTML = sections.frameHtml(wallet, { isOwn, canSwitch: true, help: helpIcon('switching-wallets', 'About the wallet dashboard'), historyLink: `<a href="/staking-rewards/${ME}" class="item-link wallet-history-link">Full reward history</a>`,
        usd: '$60.00', viewing: '', bar: isOwn ? (bar ? barHtml(wallet) : '<div class="wallet-readonly-callout">Read only</div>') : null });
    payout.paint({ reason: 'render' });
    get('wallet-locks-slot').innerHTML = renderBalanceLocks(locksModel(), { helpIcon, canSign: true, connected: ME, isSame: (a, b) => a === b, page: 'wallet', unstake: true, now: NOW });
    get('wallet-recent-rewards-table').innerHTML = `<div class="table-responsive"><table class="data-table is-stacked"><tbody>${wallet.rewards.recentClaimed.map(r => `<tr><td class="is-lead" data-label="Era">${r.era}</td><td data-label="Amount">${fmt.pdex(r.amount)} PDEX</td></tr>`).join('')}</tbody></table></div>`;
    get('wallet-recent-tx-table').innerHTML = '<p class="ui-empty">No recent transactions.</p>';
    const storage = memStorage(), store = createMultisigStore(storage), files = [];
    const ui = createMultisigUI({ store, storage, api: () => ({}), selected: () => ME, fetchJson: async () => ({}), download: (...a) => files.push(a),
        discover: async () => ({ wallets: [], scannedEvents: 1000, limited: true }) });
    if (isOwn) ui.mountAccounts(get('wallet-multisig-slot'), { address: ME, relatedOnly: true });
    if (isOwn && validator) get('wallet-validator-slot').innerHTML = walletValidatorCard(validator, escapeHtml);
    if (get('wallet-advanced-section')) get('wallet-advanced-section').innerHTML = advancedShellHtml({ isOwn });
    if (get('wallet-multisig-tools')) get('wallet-multisig-tools').innerHTML = multisigToolsHtml();
    if (get('wallet-proxy-list')) get('wallet-proxy-list').innerHTML = '<p class="ui-empty">No proxies yet.</p>';
    if (get('wallet-proxy-add')) get('wallet-proxy-add').innerHTML = proxyAddFormHtml(['Any', 'Staking'], escapeHtml);
    if (get('wallet-multisig-calc')) get('wallet-multisig-calc').innerHTML = calculatorHtml();
    if (get('wallet-multisig-pending')) get('wallet-multisig-pending').innerHTML = pendingHtml([], fmt);
    const api = fakeApi(), mounted = [];
    if (isOwn && mount) for (const [id, bind] of [['wallet-recovery', mountRecovery], ['wallet-indices', mountIndices]])
        mounted.push(bind(get(id), { getContext: () => ({ api, address: ME, revision: 0 }), getSigner: async () => { throw new Error('no wallet'); }, watch: () => () => {} }));
    paintApr(doc, { wallet, rewards, days });
    await flush();
    const open = async (sel) => { const d = doc.querySelector(sel); d.open = true; d.dispatchEvent(new win.Event('toggle')); await flush(); return d; };
    return { win, doc, root, q: (s) => doc.querySelector(s), qa: (s) => Array.from(doc.querySelectorAll(s)), sections, storage, files, open,
        serve: (d) => { serve = d; return sections.refresh(ME); }, close: async () => { for (const m of mounted) m.destroy(); await win.happyDOM.close(); } };
}
