// My Account as the browser runs it, for the tabs (spec cto-team/design/2026-12-23-account-page-spec.md, section 3): the
// page's own functions lifted from script.js (entry, load, frame, sections, forms, multisig, proxies, router clicks) over
// happy-dom, with the real modules they import. Only the network, the wallet, the clock and the dialogs are stand-ins.
// Every address is a test account (32 repeated bytes).
import { shownAnchor } from '../../lib/tx-page-view.js';
import vm from 'node:vm';
import { Window } from 'happy-dom';
import { readRepo, bodyOf } from './source.js';
import { addr, memStorage } from './wallet-world.js';
import { fakeApi, locksModel, walletOf, rewardsOf, earnings } from './account-page-world.js';
import { createPostAction } from '../../lib/post-action.js';
import { createKnownResults } from '../../lib/known-results.js';
import { effectsFor } from '../../lib/action-effects.js';
import { caughtUp, pollDeadlineMs, samePayload } from '../../lib/freshness.js';
import * as payoutRefresh from '../../lib/payout-refresh.js';
import * as stakeRefresh from '../../lib/stake-refresh.js';
import * as sections from '../../lib/wallet-sections.js';
import * as advanced from '../../lib/wallet-advanced-view.js';
import * as uiParts from '../../lib/ui-parts.js';
import { runWalletIntent } from '../../lib/wallet-intent.js';
import { createMultisigStore, normalizeMultisig } from '../../lib/multisig.js';
import { createMultisigUI } from '../../lib/multisig-view.js';
import { bindWalletRecovery } from '../../lib/recovery-view.js';
import { bindWalletIndices } from '../../lib/account-indices-view.js';
import { walletValidatorCard, proxyPrefill } from '../../lib/validator-delegate.js';
import { renderBalanceLocks } from '../../lib/balance-locks-view.js';
import { mountNominationStatus } from '../../lib/nomination-status-view.js';
import { createScrollMemory } from '../../lib/scroll-reset.js';
import { safeReturnPath } from '../../lib/safe-return.js';
import { escapeHtml } from '../../lib/html-escape.js';
import * as walletAware from '../../lib/wallet-aware.js';

export const SCRIPT = readRepo('../script.js', import.meta.url);
export const ME = addr(9), OTHER = addr(11), VAL = addr(41), S2 = addr(12), S3 = addr(13);
export const MULTI = normalizeMultisig({ name: 'Team', signers: [ME, S2, S3], threshold: 2 });
const soft = await import('../../lib/wallet-tabs.js').then(m => ({ ...m }), () => ({}));   // the module this story adds
const line = (start) => { const i = SCRIPT.indexOf(start); return i < 0 ? '' : SCRIPT.slice(i, SCRIPT.indexOf('\n', i)); };
const lift = (name) => { const at = SCRIPT.indexOf(`function ${name}(`); if (at < 0) return ''; return (SCRIPT.slice(Math.max(0, at - 6), at) === 'async ' ? 'async ' : '') + bodyOf(SCRIPT, name); };
const between = (a, b) => { const i = SCRIPT.indexOf(a); return i < 0 ? '' : SCRIPT.slice(i, SCRIPT.indexOf(b, i) + b.length); };
export const flush = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
export const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);

export const staker = (over = {}) => walletOf({ staking: { ...walletOf().staking, isValidator: false, isNominator: true, nominating: [{ address: VAL, name: 'Val One' }] },
    rewards: { claimedTotal: 30, unpaidTotal: 3, unpaidCount: 1, unclaimedFresh: true, unpaidEntries: [{ era: 900, validator: VAL, amount: 3 }], recentClaimed: [{ era: 899, amount: 1.5, timestamp: 5 }] },
    recentTransactions: [{ hash: '0x' + 'aa'.repeat(32), block: 5, from: OTHER, to: ME, amount: '3 PDEX', timestamp: 9 }], ...over });

// start: the address the page is opened at. wallet: the served copy of /api/wallet. connected, injected: the session.
// accounts: what the wallets connected this visit hold. proxies: what /api/proxies lists (an Error: it fails).
// saved: multisigs in this browser. pending: what /api/multisigs answers, chainPending: what the chain holds for a saved one.
export async function tabsPage({ start = `/wallet/${ME}`, wallet = staker(), rewards = rewardsOf(), connected = ME, injected = true, saved = [], pending = [], chainPending = 0, accounts = [], proxies = [],
    api = 'up', cached = null, validates = false, hold = false } = {}) {
    const win = new Window({ url: 'https://explorer.test' + start, width: 1280, settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
    const doc = win.document;
    doc.body.innerHTML = '<div class="dashboard"><div class="wallet-page page-section" data-page="wallet"><div id="wallet-dashboard"></div></div></div>';
    const srv = { wallet, rewards, pending, chainPending, connected, injected, revision: 1, api: null, fail: null, gate: null, head: 41 };
    const log = { urls: [], discover: 0, opened: [], routes: [], scrolled: [], picker: [], reviews: [], pendingReads: 0, timers: [], replaced: [], pushed: 0, dialogs: [] };
    const chain = fakeApi();
    chain.query.multisig = { multisigs: { entries: async () => { log.pendingReads++; return Array.from({ length: srv.chainPending }, (_, i) => [{ args: [MULTI.address, { toHex: () => '0x' + String(i + 1).repeat(64) }] },
        { isSome: true, unwrap: () => ({ when: { height: { toNumber: () => 100 + i, toString: () => String(100 + i) }, index: { toNumber: () => 1, toString: () => '1' } }, deposit: { toString: () => '1000000000000' }, depositor: { toString: () => ME }, approvals: [{ toString: () => ME }] }) }]); } } };
    chain.runtimeVersion = { specVersion: { toString: () => '394' } };
    const genesis = String(chain.genesisHash);
    chain.genesisHash = { toHex: () => genesis, toString: () => genesis };
    const storage = memStorage();
    const store = createMultisigStore(storage);
    for (const m of saved) store.save(m);
    if (cached) storage.setItem('pdex_wallet_dashboard:' + ME, JSON.stringify({ savedAt: Date.now() - 60000, wallet: cached, price: { history: [{ timestamp: 1, price: 1 }], configured: true }, rewards }));
    const json = (body) => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) });
    const fetch = async (url) => {
        url = String(url); log.urls.push(url);
        if (srv.fail && url.startsWith('/api/wallet/')) return { ok: false, status: 500, json: async () => ({ error: srv.fail }) };
        if (url.startsWith('/api/wallet/')) { if (srv.gate) await srv.gate; return json({ ...srv.wallet, address: decodeURIComponent(url.slice(12)), freshness: { v: 1, chainHead: srv.head, indexed: { chain: srv.head, rewards: srv.head, tx: srv.head }, pending: [] } }); }
        if (url.startsWith('/api/staking-rewards/')) return json(srv.rewards);
        if (url.startsWith('/api/proxies/')) { if (proxies instanceof Error) throw proxies; return json({ proxies, deposit: 0 }); }
        if (url.startsWith('/api/proxy-types')) return json({ types: ['Any', 'Staking'] });
        if (url.startsWith('/api/multisigs/')) return json({ pending: srv.pending });
        if (url.startsWith('/api/account/')) return json({ nominating: true, targets: [{ address: VAL, name: 'Val One', label: 'Earning', flags: [], notes: [] }], banners: [] });
        return json({ history: [], configured: true });
    };
    win.scrollTo = (...a) => log.scrolled.push(a); win.scrollBy = () => {};
    win.Element.prototype.scrollIntoView = function () { log.scrolled.push({ id: this.id, hidden: !!this.closest('[hidden]') }); };
    const push = win.history.pushState.bind(win.history), rep = win.history.replaceState.bind(win.history);
    win.history.pushState = (...a) => { log.pushed++; return push(...a); };
    win.history.replaceState = (...a) => { log.replaced.push(a); return rep(...a); };
    const listeners = new Set();
    const session = { revision: () => srv.revision, connected: () => srv.connected, source: () => 'polkadot-js', onActiveAccountChange: (f) => { listeners.add(f); return () => listeners.delete(f); },
        getActiveAccount: () => ({ status: srv.connected ? 'connected' : 'disconnected', address: srv.connected }), signingCheck: () => () => true, select: (a) => { srv.connected = a; srv.revision++; }, lastSource: () => null, syncExternal: () => null };
    const scope = new Set();
    const ctx = {
        console: { log() {}, warn() {}, error() {} }, Promise, Object, JSON, Array, Map, Set, WeakMap, WeakSet, String, Number, Math, Date, Error, URL, URLSearchParams, encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN, queueMicrotask,
        window: win, document: doc, location: win.location, history: win.history, localStorage: storage, navigator: { clipboard: { writeText: async () => {} } }, confirm: () => true, fetch, FormData: win.FormData,
        setTimeout: (f, ms) => { const t = { f, ms, live: true }; log.timers.push(t); return t; }, clearTimeout: (t) => { if (t) t.live = false; },
        createKnownResults, createPostAction, effectsFor, caughtUp, pollDeadlineMs, samePayload, ...payoutRefresh, ...stakeRefresh, ...sections, ...advanced, ...uiParts, ...walletAware, ...earnings, ...soft,
        createMultisigUI: (deps) => createMultisigUI({ ...deps, discover: async () => { log.discover++; return { wallets: [MULTI], scannedEvents: 10 }; } }),
        multisigStore: store, runWalletIntent, bindWalletRecovery, bindWalletIndices, openResults: {}, walletValidatorCard, proxyPrefill, createScrollMemory, safeReturnPath, mountNominationStatus,
        POLKADEX_SS58: 88, VALIDATE_ON: true, isSameAddress: (a, b) => a === b, isValidPolkadexAddress: (a) => /^e/.test(String(a)) && String(a).length > 40, toPolkadexAddress: (a) => a,
        openNote() {}, openPress: async () => undefined, closeOpenQuestion() {}, openNotes: { settle: async () => '' }, openStore: { prune() {} }, getStoredWallet: () => srv.connected, hasInjectedWalletNow: () => srv.injected, walletSession: session, capabilitySession: { error: () => null, subscribe: () => () => {}, adopt() {} },
        setNodeConnectedStatus() {}, runLiveRuntimeCheck() {}, watchRuntimeVersion() {}, fetchNetworkStats() {}, subscribeNewBlocks() {}, runAssetFeeSelfCheck() {}, councilPollTimer: null, democracyView: { active: () => false }, spendMotionUI: { refresh() {} }, refreshWithdrawableUnbonded() {},
        resolveWalletSigner: async () => { throw new Error('no wallet in tests'); }, getInjectedAccounts: async () => [], canAskWalletsForSigners: () => false, askWalletsForSigners: async () => [], walletSources: { enabledKeys: () => (accounts.length ? ['polkadot-js'] : []), accounts: async (keys) => (keys.length ? accounts.map(a => ({ address: a })) : []) }, submitSignedTx: async () => {},
        validatorCallGuard: async () => [], validatorCallNote: async () => '', downloadStakingBlob() {},
        readWalletValidator: async () => (validates ? { validating: true, hasKeys: true, address: ME } : { validating: false, hasKeys: false, address: ME }), readStakeFigures: async () => { throw new Error('no chain read'); },
        stakingFormatPDEX: (v) => Number(v || 0).toFixed(4), stakingFormatNumber: (n) => (n == null ? '-' : String(n)), stakingShortAddress: (x) => String(x).slice(0, 6) + '...', stakingEscapeHtml: escapeHtml, formatDuration: (ms) => `${ms / 3600000}h`, formatLocalDate: (x) => `D${x}`,
        looksLikeTxHash: () => true, helpIcon: () => '', rewardHistoryLinkHtml: (a) => `<a href="/staking-rewards/${a}" class="item-link wallet-history-link">Full reward history</a>`, renderUsdSubscript: (n) => `$${Number(n || 0).toFixed(2)}`,
        getStakeableBalance: (d) => Number(((d && d.balance) || {}).transferable || 0), getDiscussSession: () => null, payoutReview: { look: () => null }, lockActionDeps: () => ({}),
        makeTable: (c) => { c.container.innerHTML = `<p>TABLE ${c.summarySuffix} ${c.rows.length}</p>`; return { getState: () => ({}) }; },
        mountWalletRecentTx: ({ data, buildTable }) => buildTable(data.recentTransactions || []),
        shownAnchor,
        mountBalanceLocks: (el) => { if (el) el.innerHTML = renderBalanceLocks(locksModel(), { helpIcon: () => '', canSign: true, connected: ME, isSame: (a, b) => a === b, page: 'wallet', unstake: true }) + '<a id="k26" href="#wallet-advanced-section" class="item-link">Manage proxies</a>'; },
        fetchApiJson: async (u) => (await fetch(u)).json(), renderApiError: (el, e) => { el.textContent = 'ERR ' + e.message; },
        buildViewOnlyCallout: () => '<div class="wallet-readonly-callout">READ-ONLY</div>', bindViewOnlyCalloutHandlers() {}, scheduleWalletSigningRechecks() {}, walletViewingSlotHtml: () => '',
        renderWalletLoading: (root) => { root.innerHTML = '<p id="wallet-loading">Loading</p>'; return () => {}; }, mountWalletPicker: (root, o) => { log.picker.push(o); root.innerHTML = '<p id="picker">Choose</p>'; }, markWalletChooserOpen() {}, isMobileDevice: () => false, closeControlHtml: () => '', renderMobileWalletCards: () => '', walletConnectController: () => false, tryAutoSelectFirstWallet() {},
        updateSeoMeta: (r, o) => log.routes.push([r, o && o.canonicalPath]), setRouteJsonLd() {}, buildWalletConnectJsonLd: () => ({}),
        safeSetItem: (k, v) => { storage.setItem(k, v); return true; }, evictExpiredWalletCaches() {},
        chainDelegate: (d) => d, ss58PrefixOf: () => 88, proxyTypesOf: () => ['Any'], proxyDelegateProblem: () => null, renderRecipientRefusal() {},
        u8aToHex: String, decodeAddress: (a) => a, encodeAddress: (a) => a, createKeyMulti: () => ME, sortAddresses: (a) => a,
        openSendModal: () => log.opened.push('send'), openStakeModal: (o) => log.opened.push('stake' + (o && o.intent ? ':' + o.intent : '')), openPayoutModal: () => log.opened.push('payout'), openUnstakeModal: () => log.opened.push('unstake'), openIdentityModal: () => log.opened.push('identity'),
        openWalletPicker: () => ctx.navigateTo('wallet?switch=1'), disconnectWallet: () => { srv.connected = null; srv.revision++; for (const f of [...listeners]) f(); ctx.navigateTo('wallet'); },
        pageScope: { add: (f) => { scope.add(f); return f; }, leave: () => { for (const f of scope) f(); scope.clear(); } }, releaseChart() {}, newChartSlot: () => ({}), drawChart: () => log.dialogs.push('chart'), walletPriceSlot: {}, walletPriceChartConfig: () => ({}), Chart: function Chart() {}
    };
    vm.createContext(ctx);
    const names = ['renderWalletDashboard', 'bindWalletActionHandlers', 'buildWalletActionBarMarkup', 'mountWalletNominations', 'mountWalletRewardsTable', 'mountWalletTxTable', 'walletRefreshFailed', 'refreshWalletDashboardFor', 'fetchWalletDashboard',
        'repaintWalletPriceCard', 'renderWalletPriceChart', 'invalidateWalletFetch', 'isWalletRoute', 'renderWalletAdvancedSection', 'renderProxyList', 'renderAddProxyForm', 'renderMultisigCalculator', 'renderMultisigPending', 'refreshWalletMultisigs', 'walletTabOpened', 'mountWalletSecurity',
        'adoptChainApi', 'initWalletPage', 'openWalletIntent', 'renderWalletConnectPanel', 'maybeRunWalletEntryIntent', 'multisigUIDeps', 'selectWallet', 'connectWallet', 'readSafeReturnTo', 'computeWalletApr', 'renderWalletAprCard', 'navigateTo', 'bootSeoRouter', 'readRouteFromLocation', 'safeRouteToken', 'readWalletCache', 'writeWalletCache',
        'describeAge', 'showWalletStaleBanner', 'clearWalletStaleBanner', 'disableWalletActions', 'clearWalletActionBlock', 'applyWalletActionBlock'];
    vm.runInContext([
        'let globalApi = null, chainApiAdopted = false, currentWalletData = null, stakeCard = null, cachedProxyTypes = null, walletAprData = null, walletAprDays = 30, walletValidates = null, walletFetchGen = 0, spaNavDepth = 0, routeGeneration = 0, walletEntryIntent = null, armedWalletIntent = null, walletActionsBlockedReason = null;',
        'const walletRecentStore = { address: null, rows: [], next: null };',
        between('const WALLET_APR_PERIODS = [', '];'), between('const WALLET_ACTION_IDS = [', '];'), line('const WALLET_STALE_BANNER_ID = '), line('const WALLET_CACHE_KEY_PREFIX = '), line('const WALLET_CACHE_MAX_AGE_MS = '),
        line('const scrollMemory = createScrollMemory('), line('const knownResults = createKnownResults('), line('const postAction = createPostAction('), line('const payoutRefresh = createPayoutRefresh('), line('const stakeRefresh = createStakeRefresh('),
        line('const walletSections = createWalletSections('), line('const multisigUI = createMultisigUI('),
        ...names.map(lift),
        // the router's part for this page: every navigation is a new entry of the wallet page, or another page over it
        `function routeTo(target) { routeGeneration++; pageScope.leave(); target = String(target).split(/[?#]/)[0]; if (target === 'stake') { walletEntryIntent = 'stake'; if (armedWalletIntent) { walletEntryIntent = armedWalletIntent; armedWalletIntent = null; } initWalletPage(null); }
            else if (target === 'wallet') initWalletPage(null); else if (target.startsWith('wallet/')) initWalletPage(target.slice(7)); else walletEntryIntent = null; }`,
        `globalThis.__g = { api: (a) => { globalApi = a; }, data: () => currentWalletData, boot: () => { bootSeoRouter(); routeTo(readRouteFromLocation()); }, sections: walletSections, ui: multisigUI };`
    ].join('\n'), ctx);
    const q = (s) => doc.querySelector(s), qa = (s) => Array.from(doc.querySelectorAll(s));
    let open;
    if (hold) srv.gate = new Promise(r => { open = r; });
    if (api === 'up') ctx.__g.api(chain);
    ctx.__g.boot();
    await flush();
    const p = {
        win, doc, q, qa, ctx, srv, log, storage, store, g: ctx.__g, chain,
        tabs: () => qa('#wallet-dashboard [role="tab"]'),
        tab: (name) => qa('#wallet-dashboard [role="tab"]').find(t => new RegExp('^' + name, 'i').test(txt(t))),
        selected: () => { const s = qa('#wallet-dashboard [role="tab"][aria-selected="true"]'); return s.length === 1 ? txt(s[0]).split(' ')[0] : `${s.length} selected`; },
        shown: () => qa('#wallet-dashboard [role="tabpanel"]').filter(e => !e.hidden),
        panelOf: (sel) => { const el = q(sel), pn = el && el.closest('[role="tabpanel"]'); return pn ? txt(doc.getElementById(pn.getAttribute('aria-labelledby'))).split(' ')[0] : el ? 'above' : 'missing'; },
        pick: async (name) => { const t = p.tab(name); if (!t) throw new Error('no tab ' + name); t.click(); await flush(); },
        key: async (key, over = {}) => { const e = new win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...over }); doc.activeElement.dispatchEvent(e); await flush(); return e; },
        url: () => win.location.pathname + win.location.search + win.location.hash,
        release: async () => { srv.gate = null; open(); await flush(); },
        refresh: async (quiet = false) => { ctx.refreshWalletDashboardFor(srv.connected, quiet); await flush(); },
        nodeUp: async () => { ctx.adoptChainApi(chain); await flush(); },
        go: async (target) => { ctx.navigateTo(target); await flush(); },
        close: async () => { ctx.pageScope.leave(); await win.happyDOM.close(); }
    };
    return p;
}
