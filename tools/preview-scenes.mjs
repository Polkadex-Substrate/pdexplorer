#!/usr/bin/env node
// Static preview scenes for a design round (never shipped, never run by npm test).
//
//   node --experimental-sqlite tools/preview-scenes.mjs --out <dir> [--wp 1] [--scene <id>] [--selftest]
//
// Each scene is ONE self-contained HTML file named  wp<N>-<scene>-<width>.html  (width 1280 and 375, or the scene's own widths; dark
// theme). It holds the branch's REAL index.html shell (sidebar, topbar, the page section), the REAL view
// functions rendered into it in happy-dom, and the REAL styles.css, byte for byte, inside an iframe whose
// width is the scene width, so the stylesheet's media queries answer to 375 px as they would on a phone.
// No JavaScript is needed to see a scene. Inter (latin 300 to 700) and the Boxicons font are inlined as
// data: URIs from node_modules; logo.png as a data: URI. Nothing is fetched at view time.
//
// A palette sheet (wp<N>-palette.html) shows every colour token as a swatch with its name, value and role,
// and a sample of each shared ui-* part, from the same stylesheet.
//
// Later work packages add their scenes to the WORK_PACKAGES table below (a scene is { id, primary, build }; a
// package may name its own file prefix, as R1 does: r1-<scene>-<width>.html; a
// package may bring its own page guard as `check`). WP2: the Validate hub, the dashboard and /validate/keys.
// locks: the Balance breakdown redesign (locks-<scene>-<width>.html), no primary in any scene.
// sections: My Account that updates itself (sections-<scene>-<width>.html, fidelity review 2026-11-24 P1): the REAL frame,
// patches and indicators of lib/wallet-sections.js, the REAL stake and payout parts, told what the core tells them.
// advanced: the Multisig wallets card and the Advanced card (advanced-<scene>-<width>.html and multisig-<scene>-<width>.html,
// spec 2026-11-25-multisig-and-advanced-cards.md T8): the REAL lib/multisig-view.js and lib/wallet-advanced-view.js in the
// sections frame. The page guard of both sets: one visible primary (Send); no primary, gradient or colour written in
// markup inside the two cards or the head; no .staking-download-btn on the page.
// stake: the Stake PDEX card's simple view (stake-simple-<scene>-<width>.html, design 10.3 WP2): the real modal markup
// over the wallet page, the REAL lib/stake-card-view.js over a validator snapshot run through the real loadPickerData.
// Its advanced view (stake-advanced-<scene>-<width>.html, design 10.3 WP3) adds the REAL picker (lib/stake-picker-view.js)
// and a REAL ApiPromise booted from the mainnet 394 metadata, so "Call details" is decoded from a built transaction.
// WP3: the setup wizard, the separate steps, the manage panel (in its own card) and the node guide, driven
// through test/helpers/wp3-world.js; a scene may name an element to scroll to (`scroll`), set on load.
//
// Guards: a file is not written when a scene lacks a required element, when the scene shows the wrong
// number of primary actions, when styles.css is not inlined byte for byte, or when any stylesheet, script,
// font or image reference is not a data: URI. `--selftest` breaks each guard once and renders its message.
//
// The header (fidelity review 5): the shell's Connect Wallet is drawn as the real page draws it, by the one
// rule in lib/ui-parts.js headerLook: "My Account" and the short address when a wallet is connected, an
// outline when none is and the page shows its own primary (the chooser, the connect bar, Check keys), else
// solid. A guard refuses a scene whose header does not follow that rule.
//
// Importable (tests build scenes in-process through sceneWorld); the generator runs only from the command line.
//
// Addresses are synthetic (32 repeated bytes): they belong to no one.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { mountChooser, fakeWallet, acct, addr, tick } from '../test/helpers/chooser-world.js';
import { mountPairingPanel } from '../lib/walletconnect-view.js';
import { rootProps, parseRules } from '../test/helpers/css-rules.js';
import { mountValidatePage, mountKeysPage } from '../lib/validator-status-view.js';
import { validatorStatusModel } from '../lib/validator-status.js';
import { EXPECTED_LAYOUT } from '../lib/session-keys.js';
import { escapeHtml } from '../lib/html-escape.js';
import { headerLook, PAGE_PRIMARY_SELECTOR } from '../lib/ui-parts.js';
import { fakeManageApi } from '../test/helpers/manage-fake-chain.js';
import { buildState, STASH as WP3_STASH } from '../test/helpers/wp3-world.js';
import { unstakePopupView } from '../lib/unstake-popup.js';
import { createCountdownTick } from '../lib/countdown-tick.js';
import { createKnownResults } from '../lib/known-results.js';
import { createPostAction } from '../lib/post-action.js';
import { effectsFor } from '../lib/action-effects.js';
import { createPayoutRefresh } from '../lib/payout-refresh.js';
import { describeAccountLocks } from '../lib/balance-locks.js';
import { mountBalanceLocks } from '../lib/balance-locks-view.js';
import { caughtUp, pollDeadlineMs } from '../lib/freshness.js';
import { createStakeCard } from '../lib/stake-card-view.js';
import { stakeListFailedHtml } from '../lib/stake-plan.js';
import { renderNominationStatus } from '../lib/nomination-status-view.js';
import { mountValidatorAdd } from '../lib/validator-add-view.js';
import { mountStashesPage } from '../lib/stashes-view.js';
import { loadPickerData, createStakePicker } from '../lib/stake-picker-view.js';
import { ApiPromise } from '@polkadot/api';
import { loadFixture } from '../test/helpers/extrinsic-builders.js';
import { mockProvider } from '../test/helpers/mock-provider.js';
import { FEE_MARGIN, feeShortText, feeShortfall } from '../lib/fee-preflight.js';
import { createStakeRefresh, stakeButtonHtml, stakedTileHtml, stakeIntentNoteHtml } from '../lib/stake-refresh.js';
import { mountStakeIntro } from '../lib/stake-intro.js';
import { classifyThrownError } from '../lib/tx-status.js';
import { createWalletSections, actionBarHtml, headHtml } from '../lib/wallet-sections.js';
import { REFRESH_UI } from '../lib/refresh-ui.js';
import { advancedShellHtml, multisigToolsHtml, proxyAddFormHtml, calculatorHtml, bindCalculator, pendingHtml } from '../lib/wallet-advanced-view.js';
import { createMultisigUI } from '../lib/multisig-view.js';
import { createSpendMotionUI } from '../lib/treasury-spend-view.js';
import { createCouncilCandidacyUI } from '../lib/council-candidacy-view.js';
import { buildSpendMotion, decodeSpendMotion } from '../lib/treasury-spend.js';
import { normalizeMultisig } from '../lib/multisig.js';
import { isValidPolkadexAddress } from '../lib/wallet-safety.js';
import { createKeyMulti, sortAddresses, encodeAddress as encodeAddr, decodeAddress as decodeAddr } from '@polkadot/util-crypto';
import { u8aToHex } from '@polkadot/util';

const root = new URL('../', import.meta.url);
const rd = (p, enc = 'utf8') => readFileSync(new URL(p, root), enc);
const b64 = (p) => rd(p, null).toString('base64');
const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : ''; };
const WIDTHS = [1280, 375];

// ── assets, from node_modules ──
const dataFont = (p) => `url(data:font/woff2;base64,${b64(p)}) format('woff2')`;
function interCss() {
    return [300, 400, 500, 600, 700].map(w => `@font-face { font-family: 'Inter'; font-style: normal; font-display: swap; font-weight: ${w}; src: ${dataFont(`node_modules/@fontsource/inter/files/inter-latin-${w}-normal.woff2`)}; }`).join('\n');
}
function boxiconsCss() {
    const css = rd('node_modules/boxicons/css/boxicons.min.css');
    return css.replace(/src:url\(\.\.\/fonts\/boxicons\.eot\);src:[^}]*\}/, `src:${dataFont('node_modules/boxicons/fonts/boxicons.woff2')}}`);
}
const STYLES = rd('styles.css');

// A static page cannot hover or focus: every :hover and :focus-visible rule gets a twin selector with the
// class .pv-hover or .pv-focus, in place (so it stays inside its media query), and a scene sets the class.
function withStateClasses(css) {
    return css.replace(/([^{}@]+)\{([^{}]*)\}/g, (m, sel, body) => {
        if (!/:hover|:focus-visible/.test(sel)) return m;
        const twin = sel.trim().replace(/\s+/g, ' ').split(',').map(x => x.replace(/:hover/g, '.pv-hover').replace(/:focus-visible/g, '.pv-focus')).join(',');
        return `${m}\n${twin}{${body}}`;
    });
}
const STYLES_PV = withStateClasses(STYLES);
// The twins are the only difference from styles.css; taking them out again must give the file back byte for byte.
const stripTwins = (css) => css.replace(/\n[^{}\n]*\.pv-(?:hover|focus)[^{}\n]*\{[^{}]*\}/g, '');
if (stripTwins(STYLES_PV) !== STYLES) throw new Error('internal: the hover and focus twins do not come out cleanly');
const APP_CSS = interCss() + '\n' + STYLES_PV + '\n' + boxiconsCss();
const logoUri = 'data:image/png;base64,' + b64('logo.png');
const qrSrc = rd('node_modules/qrcodejs/qrcode.min.js');

// ── the real shell ── (page: the data-page kept; nav: the sidebar entry shown as active)
function shellHtml(page = 'wallet', nav = '#nav-my-account') {
    const html = rd('index.html');
    const body = html.slice(html.indexOf('<body'), html.lastIndexOf('</body>') + 7).replace(/<script[\s\S]*?<\/script>/g, '');
    const doc = new Window().document;
    doc.body.outerHTML = body;
    const app = doc.querySelector('.app-container');
    for (const sec of Array.from(app.querySelectorAll('.page-section'))) if (sec.getAttribute('data-page') !== page) sec.remove();
    const kept = app.querySelector(`.page-section[data-page="${page}"]`);
    kept.removeAttribute('style');
    for (const n of app.querySelectorAll('.nav-item.active')) n.classList.remove('active');
    const navEl = app.querySelector(nav);
    navEl.hidden = false;
    navEl.classList.add('active');
    for (const m of Array.from(app.querySelectorAll('[id$="-modal"]'))) if (!m.closest('.wallet-picker')) m.remove();
    for (const img of app.querySelectorAll('img[src="logo.png"]')) img.setAttribute('src', logoUri);
    return app.outerHTML;
}
const SHELL = shellHtml();
const VALIDATE_SHELL = shellHtml('validate', '#nav-validate');

// ── WP1 scenes: the wallet connect page ──
const TALISMAN = () => fakeWallet('talisman', [acct(10, 'Main account'), acct(12, 'Staking'), acct(13, 'Savings')]);
const POLKADOT = () => fakeWallet('polkadot-js', [acct(11, 'Polkadot.js account'), acct(14, 'Treasury signer')]);
const fakeT = { after() {} };
const mount = (o) => mountChooser(fakeT, { shell: SHELL, ...o });
const setup = async (o, steps = async () => {}) => {
    const w = mount(o);
    w.window.QRCode = new Function('document', 'window', qrSrc + ';return QRCode;')(w.doc, w.window);   // the real QR drawer reads window.QRCode
    await w.picker.ready;
    await steps(w);
    return w;
};
const pairing = async (w) => {
    w.phone.connect = (panel) => {
        w.phone.connects++;
        mountPairingPanel(panel, { uri: 'wc:7f6e5d4c3b2a19080706050403020100ffeeddccbbaa99887766554433221100@2?relay-protocol=irn&symKey=00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', onMobile: false, clipboard: { writeText: async () => {} }, onCancel() {} });
        return new Promise(() => {});
    };
    w.action('phone').click(); await w.settle();
};
// The real multisig mount needs a store and the network; show what it renders when nothing is saved.
const MS_LINE = '<div class="ms-compact-add"><button type="button" class="wp-link ms-add-link">Add a multisig wallet</button></div>';
const withMs = (w) => { const el = w.q('.ms-stub'); if (el) el.outerHTML = MS_LINE; };

const WALLET_SCENES = [
    { id: 'wallet-none-installed', primary: 1, build: () => setup({ phone: true }, withMs) },
    { id: 'wallet-two-ext-and-phone', primary: 0, build: () => setup({ wallets: [POLKADOT(), TALISMAN()], phone: true }, withMs) },
    { id: 'wallet-ext-shared-accounts', primary: 0, build: () => setup({ wallets: [POLKADOT(), TALISMAN()], phone: true }, async (w) => { w.row('talisman').click(); await w.settle(); w.q('#wallet-picker-back').click(); await w.settle(); withMs(w); }) },
    { id: 'wallet-waiting', primary: 0, build: () => setup({ wallets: [Object.assign(TALISMAN(), { hold: true }), POLKADOT()] }, async (w) => { w.row('talisman').click(); await tick(20); withMs(w); }) },
    { id: 'wallet-problem', primary: 0, build: () => setup({ wallets: [Object.assign(POLKADOT(), { reject: true }), TALISMAN()] }, async (w) => { w.row('polkadot-js').click(); await w.settle(); withMs(w); }) },
    { id: 'wallet-switch-current', widths: [1280, 375, 320], primary: 0, connected: addr(10, 42), need: '.wallet-account-row.is-current', build: () => setup({ wallets: [TALISMAN(), POLKADOT()], current: addr(10, 42), currentSource: 'talisman', lastSource: 'talisman' }, withMs) },
    { id: 'wallet-accounts-five', primary: 0, build: () => setup({ wallets: [fakeWallet('talisman', [acct(10, 'Main account'), acct(12, 'Staking'), acct(13, 'Savings'), acct(15, 'Trading'), acct(16, 'Cold storage')])] }, async (w) => { w.row('talisman').click(); await w.settle(); }) },
    { id: 'wallet-get', primary: 0, build: () => setup({}, async (w) => { w.action('get').click(); await w.settle(); }) },
    { id: 'wallet-get-retried', primary: 1, extra: '.wallet-onboarding-reload', build: () => setup({}, async (w) => { w.action('get').click(); await w.settle(); w.q('.wallet-get-check').click(); await w.settle(); }) },
    { id: 'wallet-pairing', primary: 0, build: () => setup({ wallets: [TALISMAN()], phone: true }, pairing) },
    { id: 'wallet-more-options-open', primary: 0, build: () => setup({ wallets: [POLKADOT(), TALISMAN()], phone: true }, async (w) => { withMs(w); w.q('#wallet-picker-more').open = true; w.q('#wallet-picker-view').open = true; }) },
    { id: 'wallet-row-hover-and-focus', primary: 0, build: () => setup({ wallets: [POLKADOT(), TALISMAN()], phone: true }, async (w) => { w.row('polkadot-js').classList.add('pv-hover'); w.row('talisman').classList.add('pv-focus'); w.action('phone').classList.add('pv-hover'); withMs(w); }) }
];

// ── WP2 scenes: the Validate hub, the dashboard and the keys page (spec section 8) ──
// The real mount functions in the real shell, with the explorer API answered from fixed snapshots.
const vaddr = (n) => addr(n, 88);
const ME = vaddr(31), THEM = vaddr(32), P1 = vaddr(33), P2 = vaddr(34), P3 = vaddr(35);
const PDEX = 10n ** 12n;
const hexRep = (b, n) => b.repeat(n);
const VKEYS = { grandpa: '0x' + hexRep('11', 32), babe: '0x' + hexRep('22', 32), im_online: '0x' + hexRep('33', 32), authority_discovery: '0x' + hexRep('44', 32), mixnet: '0x' + hexRep('55', 32), beefy: '0x02' + hexRep('66', 32) };
const VBLOB = '0x' + Object.values(VKEYS).map(h => h.slice(2)).join('');
const vsnap = (over = {}) => ({
    address: ME, bonded: true, controller: ME, ledger: { total: String(25_000n * PDEX), active: String(25_000n * PDEX) },
    intent: true, prefs: { commission: 50_000_000, blocked: false }, nextKeys: VKEYS, queuedKeys: VKEYS, inQueued: true, inSession: true,
    activeImOnlineKey: VKEYS.im_online, disabled: false, imOnline: true, heartbeat: true, blocks: 2,
    activeEra: 512, currentEra: 512, sessionIndex: 3071, sessionProgress: 0.62, epochDuration: 1200, blockTimeMs: 12000, sessionsPerEra: 6, eraStartSession: 3068,
    exposure: { total: String(184_000n * PDEX), own: String(25_000n * PDEX), nominatorCount: 184, pageCount: 1 }, nextExposure: null,
    points: { points: 4320, rank: 7, of: 22 }, lastEra: { points: 7000, reward: String(37n * PDEX) },
    lastSlashEra: null, incidents: [], identity: { name: 'Example validator', judgements: [] }, proxies: [], bondingDuration: 28, ...over
});
const VPARAMS = { specVersion: 393, layout: { ok: true, bytes: 193, hexLength: 388 }, minValidatorBond: String(10_000n * PDEX), minCommission: 10_000_000, maxValidatorsCount: 50, lowestElectedTotal: String(90_000n * PDEX), medianCommission: 40_000_000 };
const NOT_BONDED = { bonded: false, controller: null, ledger: null, intent: false, prefs: null, nextKeys: null, queuedKeys: null, inQueued: false, inSession: false, exposure: null, points: null, lastEra: null };
const NO_PROXIES = { address: ME, stashes: [], capped: false, partial: false };
const THREE = { address: ME, capped: false, partial: false, stashes: [
    { stash: P1, proxies: [{ type: 'Staking', delay: 0 }], validating: true },
    { stash: P2, proxies: [{ type: 'Staking', delay: 0 }], validating: false },
    { stash: P3, proxies: [{ type: 'Governance', delay: 0 }], validating: null }] };
const httpErr = (status) => Object.assign(new Error('x'), { status });
const keysRows = (other) => EXPECTED_LAYOUT.map((l, i) => ({ name: l.name, typeId: l.typeId, preview: '0x' + String(i + 1).repeat(8) + '...' + String(i + 1).repeat(8), result: other && i === 1 ? 'other' : i === 0 ? 'own' : 'free', owner: other && i === 1 ? THEM : null }));
const never = new Promise(() => {});
// The real help icon markup (script.js helpIcon) and a real manage panel on a fake chain (test/helpers/manage-fake-chain.js).
const helpIcon = (slug, label) => `<a href="/help/${slug}" class="help-inline-icon" title="${escapeHtml(label || '')}" aria-label="${escapeHtml(label || '')}"><i class='bx bx-help-circle'></i></a>`;
const shortAddr = (a) => a.slice(0, 8) + '\u2026' + a.slice(-6);
// o: { account, url (the URL address), state (snapshot over), status (an answer or an Error or 'hang'), proxied, alerts, params, keysAnswer, manage,
//      manageApi (the manage panel's fake chain, default fakeManageApi) }
function vworld(o = {}) {
    const window = new Window({ url: 'https://explorer.test/validate', width: o.width || 1280, settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
    const doc = window.document;
    doc.body.innerHTML = VALIDATE_SHELL;
    for (const img of doc.querySelectorAll('img')) if (!/^data:/.test(img.getAttribute('src') || '')) img.setAttribute('src', logoUri);
    const root = doc.getElementById('validate-root');
    const account = o.account === undefined ? { status: 'connected', address: ME } : o.account;
    const d = {
        account, getAccount: () => account, urlAddress: o.url || '', isSame: (a, b) => a === b,
        fetchJson: async (u) => {
            if (u === '/api/validator/params') return o.params || VPARAMS;
            if (u.startsWith('/api/proxied-stashes/')) return o.proxied || NO_PROXIES;
            if (u === '/api/validator-alerts/status') return { enabled: o.alerts !== false, maxPerEmail: 5 };
            if (u.startsWith('/api/session-keys/check')) return o.keysAnswer;
            const m = /^\/api\/validator\/([^/]+)\/status$/.exec(u);
            if (m) {
                if (o.status === 'hang') return never;
                if (o.status instanceof Error) throw o.status;
                return { ...validatorStatusModel(vsnap({ address: decodeURIComponent(m[1]), ...(o.state || {}) }), VPARAMS), address: decodeURIComponent(m[1]) };
            }
            throw new Error('unexpected ' + u);
        },
        helpIcon, esc: escapeHtml, shortAddr, navigate: () => {}
    };
    if (o.manage) d.manage = { account, getApi: () => (o.manageApi ? o.manageApi() : fakeManageApi(ME, VKEYS)), isMultisig: () => false, revision: () => 'r1', submit: () => {}, fetchJson: d.fetchJson, esc: escapeHtml, helpIcon, shortAddr, isAddress: () => true, isSame: (a, b) => a === b, apiWaitMs: 50 };
    const qa = (sel) => Array.from(doc.querySelectorAll(sel));
    const visible = (el) => !!el && !el.closest('[hidden]');
    return { window, doc, root, d, qa, visible, q: (sel) => doc.querySelector(sel) };
}
const tickv = (ms = 30) => new Promise(r => setTimeout(r, ms));
const hub = (o = {}, steps = async () => {}) => async () => { const w = vworld(o); const p = mountValidatePage(w.root, w.d); await (o.status === 'hang' ? tickv(20) : p); await tickv(o.manage ? 120 : 30); await steps(w); return w; };
const keysPage = (o = {}, steps = async () => {}) => async () => { const w = vworld(o); await mountKeysPage(w.root, w.d); await tickv(20); await steps(w); return w; };
const submitKeys = (value) => async (w) => { w.q('#validate-keys-input').value = value; w.q('#validate-keys-form').dispatchEvent(new w.window.Event('submit', { cancelable: true })); await tickv(30); };
const VALIDATE_SCENES = [
    { id: 'hub-no-wallet', primary: 1, need: '.validate-connect', build: hub({ account: { status: 'none', address: '' } }) },
    { id: 'hub-not-bonded', primary: 1, need: '.validate-path', build: hub({ state: NOT_BONDED }) },
    { id: 'hub-keys-not-validating', primary: 1, need: '.validate-path', build: hub({ state: { intent: false, prefs: null, inQueued: false, inSession: false, exposure: null, points: null } }) },
    { id: 'hub-active', primary: 0, need: '#validate-manage-slot .validate-manage', build: hub({ manage: true }) },
    // The phone view of an own active stash: the compact path, the lookup folded behind its summary (375 only).
    { id: 'hub-active-compact', primary: 0, widths: [375], need: '.validate-lookup-fold', build: hub({ manage: true, width: 375 }) },
    { id: 'hub-waiting', primary: 0, need: '.validate-tiles', build: hub({ state: { inQueued: false, inSession: false, exposure: null, points: null } }) },
    { id: 'hub-disabled-slashed', primary: 0, need: '.validate-tiles', build: hub({ state: { disabled: true, lastSlashEra: 510 } }) },
    { id: 'hub-offline', primary: 0, need: '.validate-tiles', build: hub({ state: { heartbeat: false, blocks: 0, sessionProgress: 0.9, incidents: [{ kind: 'imOnline.SomeOffline' }] } }) },
    { id: 'hub-loading', primary: 0, need: '.validate-skeleton', build: hub({ status: 'hang' }) },
    { id: 'hub-chain-down', primary: 0, need: '.ui-panel.is-warn', build: hub({ status: httpErr(503) }) },
    { id: 'hub-limited', primary: 0, need: '.validate-tiles', build: hub({ state: { exposure: null } }) },
    { id: 'hub-lookup-other', primary: 0, need: '.validate-tiles', build: hub({ url: THEM }) },
    { id: 'hub-lookup-bad-address', primary: 0, need: '.validate-msg.is-error', build: hub({ account: { status: 'none', address: '' }, url: 'e-not-an-address', status: httpErr(400) }) },
    { id: 'hub-proxy-with-three-stashes', primary: 0, need: '.validate-proxied', build: hub({ proxied: THREE }) },
    { id: 'hub-proxy-limited', primary: 0, need: '.validate-proxied', build: hub({ proxied: { ...NO_PROXIES, limited: true, reason: 'SIGNER_INDEX_MISSING' } }) },
    { id: 'keys-empty', primary: 1, need: '#validate-keys-form', build: keysPage({ account: { status: 'none', address: '' } }) },
    { id: 'keys-ok', widths: [1280, 375, 320], primary: 1, need: '.validate-keys-table', build: keysPage({ keysAnswer: { ok: true, conflict: false, bytes: 193, summary: '6 keys, 193 bytes, none registered to another account.', rows: keysRows(false) } }, submitKeys(VBLOB)) },
    { id: 'keys-conflict', widths: [1280, 375, 320], primary: 1, need: '.validate-alert', build: keysPage({ keysAnswer: { ok: true, conflict: true, bytes: 193, summary: `Key 2 (babe) is already registered to ${THEM}. The chain will reject these keys.`, rows: keysRows(true) } }, submitKeys(VBLOB)) },
    { id: 'keys-invalid', primary: 1, need: '#validate-keys-input[aria-invalid="true"]', build: keysPage({}, submitKeys('0x1234')) },
    { id: 'keys-mismatch', primary: 0, need: '.validate-mismatch', build: keysPage({ params: { ...VPARAMS, specVersion: 394, layout: { ok: false } } }) }
];
// The page's own guards: shell, page and the one primary (spec R3 and section 3.3).
function checkValidateScene(w, s, err) {
    if (!w.doc.querySelector('aside.sidebar .nav-item.active#nav-validate')) err.push('no active #nav-validate in the sidebar');
    if (!w.doc.querySelector('.page-section[data-page="validate"] #validate-root .validate-hub')) err.push('no .validate-hub in #validate-root');
    const n = w.qa('.validate-primary').filter(w.visible).length;
    if (n !== s.primary) err.push(`${n} primary actions visible, the spec table wants ${s.primary}`);
    if (s.need && w.qa(s.need).filter(w.visible).length < 1) err.push(`no visible ${s.need}`);
}

// ── WP3 scenes: wizard, separate steps, manage, node guide (spec section 8) ──
// The real mounts in the real shell; the manage panel in its own card, as the hub mounts it (fidelity review 22).
const manageSlot = (p) => {
    p.el.innerHTML = '<div class="validate-hub"><div class="validate-cards"><div id="validate-manage-slot" class="list-container glass validate-manage-card"></div></div></div>';
    return p.doc.getElementById('validate-manage-slot');
};
const wp3 = (state, extra = {}) => async () => {
    const w = await buildState(state, { shell: VALIDATE_SHELL, ...extra });
    w.root = w.doc.getElementById('validate-root');
    w.qa = (sel) => Array.from(w.doc.querySelectorAll(sel));
    w.q = (sel) => w.doc.querySelector(sel);
    w.visible = (el) => !!el && !el.closest('[hidden]');
    return w;
};
const WP3_SCENES = [
    { id: 'wizard-step1', primary: 1, need: '.validate-setup .validate-path.is-compact', build: wp3('wiz-step1') },
    { id: 'wizard-step2', primary: 1, need: '#validate-setup-keys', build: wp3('wiz-step2-parsed') },
    { id: 'wizard-step3', primary: 1, need: '.validate-stash-notes', build: wp3('wiz-step3') },
    { id: 'wizard-step4', primary: 1, need: '#validate-setup-commission', build: wp3('wiz-step4-warn') },
    { id: 'wizard-step5-review', primary: 1, need: '.validate-warnings.ui-panel.is-warn', build: wp3('wiz-review-ack') },
    { id: 'wizard-review-multisig', widths: [1280, 375, 320], primary: 1, need: '.validate-warnings', build: wp3('wiz-review-multisig') },
    { id: 'wizard-signing', primary: 1, need: '[data-setup-action="sign"][disabled]', build: wp3('wiz-signing') },
    { id: 'wizard-done', primary: 1, need: '.ui-panel.is-ok', build: wp3('wiz-result-applied') },
    { id: 'steps-S0', primary: 1, need: '.validate-stepwise-panel', build: wp3('steps-S0') },
    { id: 'steps-S2', primary: 1, need: '#validate-stepwise-status[data-state="S2"]', build: wp3('steps-S2') },
    { id: 'steps-S4', primary: 1, need: '.validate-stepwise-stop', build: wp3('steps-S4-bonded') },
    { id: 'steps-S6', primary: 1, need: '.validate-word.is-error', build: wp3('steps-S6') },
    { id: 'steps-S7', primary: 0, need: '[data-setup-action="step-check"]', build: wp3('steps-S7') },
    { id: 'steps-S8', primary: 0, need: '.validate-alert', build: wp3('steps-S8') },
    { id: 'steps-S9', primary: 1, need: '#validate-stepwise-status.is-warn', build: wp3('steps-S9') },
    { id: 'steps-S10', primary: 1, need: '.validate-stepwise-done', build: wp3('steps-S10') },
    { id: 'manage-idle', primary: 0, need: '#validate-manage-slot .validate-manage-actions', build: wp3('man-idle', { slot: manageSlot }) },
    { id: 'manage-rotate-keys', primary: 1, need: '#validate-manage-keys', build: wp3('man-keys', { slot: manageSlot }) },
    { id: 'manage-stop', primary: 0, need: '.validate-manage-facts', build: wp3('man-chill', { slot: manageSlot }) },   // C-1: signs from a secondary
    { id: 'manage-pending-multisig', primary: 0, need: '.validate-manage-pending', build: wp3('man-ms-pending', { slot: manageSlot }) },
    { id: 'guide-top', primary: 1, need: '.validate-guide .validate-path.is-compact', build: wp3('guide-pending') },
    { id: 'guide-step-commands', primary: 1, need: '[aria-labelledby="node-step-client"] .validate-cmd', scroll: '#node-step-client', build: wp3('guide-published') },
    { id: 'guide-end', primary: 1, need: '.validate-guide-next', scroll: '.validate-guide-next', build: wp3('guide-pending') }
];
function checkWp3Scene(w, s, err) {
    if (!w.doc.querySelector('aside.sidebar .nav-item.active#nav-validate')) err.push('no active #nav-validate in the sidebar');
    if (!w.doc.querySelector('.page-section[data-page="validate"] #validate-root')) err.push('no #validate-root');
    const n = w.qa('.validate-primary').filter(w.visible).length;
    if (n !== s.primary) err.push(`${n} primary actions visible, the spec table wants ${s.primary}`);
    if (s.need && w.qa(s.need).filter(w.visible).length < 1) err.push(`no visible ${s.need}`);
}

// ── the header: the real rule (lib/ui-parts.js headerLook), drawn as script.js refreshConnectWalletButton draws it ──
// WP1 scenes are the chooser (always a page primary); WP2 scenes read the page for a visible primary.
function sceneHeader(w, s, wp) {
    const connected = s.connected || (w.d && w.d.account && w.d.account.status === 'connected' ? w.d.account.address : '');
    const pagePrimary = wp === 1 ? true : w.qa(PAGE_PRIMARY_SELECTOR).filter(w.visible).length > 0;
    return { connected, look: headerLook({ connected: !!connected, pagePrimary }) };
}
function paintHeader(w, s, wp) {
    const { connected, look } = sceneHeader(w, s, wp);
    const btn = w.doc.querySelector('#connect-wallet-btn'), label = w.doc.querySelector('#connect-wallet-label'), sub = w.doc.querySelector('#connect-wallet-sub');
    if (!btn) return;
    btn.classList.toggle('is-connected', look === 'connected');
    btn.classList.toggle('is-outline', look === 'outline');
    if (label) label.textContent = look === 'connected' ? 'My Account' : 'Connect Wallet';
    if (sub) { sub.textContent = look === 'connected' ? shortAddr(connected) : ''; sub.style.display = look === 'connected' ? 'block' : 'none'; }
}
function checkHeader(w, s, wp, err) {
    const btn = w.doc.querySelector('header.topbar #connect-wallet-btn');
    if (!btn) return;
    const { look } = sceneHeader(w, s, wp);
    const drawn = btn.classList.contains('is-connected') ? 'connected' : btn.classList.contains('is-outline') ? 'outline' : 'solid';
    if (drawn !== look) err.push(`the header is drawn ${drawn}, the page rule says ${look}`);
}

// ── R1, post-action refresh (cto-team/plans/2026-11-22-post-action-refresh-ux.md, section 7): the wallet card's
// Unpaid Rewards tile and Pay Out button after a payout. The tile and the button are the REAL markup of
// lib/payout-refresh.js with the REAL known-results store applied; the rest of the card is a fixture copy of
// script.js renderWalletDashboard (it is not importable), with the same classes. Five unpaid entries.
const R1_ENTRIES = [501, 502, 503, 504, 505].map((era, i) => ({ era, validator: vaddr(40 + i), amount: [2.4689, 2.4689, 2.4512, 2.4423, 2.4401][i] }));
const R1_KEY = (e) => `${e.era}:${e.validator}`;
const r1fmt = { pdex: (v) => Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 }), number: (n) => Number(n).toLocaleString('en-US'), short: (a) => shortAddr(a), esc: escapeHtml };
function r1world({ known = [], ageMs = 0, server = R1_ENTRIES } = {}) {
    const window = new Window();
    const doc = window.document;
    doc.body.innerHTML = shellHtml('wallet', '#nav-my-account');
    const clock = () => clock.t;
    clock.t = 10_000_000;
    const store = createKnownResults({ storage: null, now: clock });
    store.add(known.map(k => ({ account: ME, domain: 'rewards.unpaid', op: k.op, key: R1_KEY(R1_ENTRIES[k.i]), block: 4_210_377, txHash: '0x' + '12'.repeat(32) })));
    clock.t += ageMs;
    const core = createPostAction({ effects: effectsFor, known: store, now: clock });
    const wallet = { address: ME, rewards: { claimedTotal: 41.2, unpaidTotal: server.reduce((t, e) => t + e.amount, 0), unpaidCount: server.length, unclaimedFresh: true, unpaidEntries: server } };
    const pr = createPayoutRefresh({ doc, known: store, post: core, data: () => wallet, fmt: r1fmt, now: clock });
    const tile = (label, value, cls = '') => `<div class="staking-summary-card"><div class="label">${label}</div><div class="value${cls}">${value}</div></div>`;
    const btn = (id, icon, title, sub, primary = '') => `<button class="wallet-action-btn${primary}" id="${id}"><i class='bx ${icon}'></i><div><strong>${title}</strong><span>${sub}</span></div></button>`;
    doc.querySelector('#wallet-dashboard').innerHTML = `${headHtml({ address: ME }, { isOwn: true, canSwitch: true }, { esc: escapeHtml })}
        <div class="staking-summary-grid">${tile('Total Balance', '1,204.5521 PDEX', ' accent')}${tile('Total Staked', '1,150.0000 PDEX')}${tile('Claimed Rewards', '41.2000 PDEX')}${pr.tileHtml(wallet)}</div>
        <div id="wallet-actions-slot"><div class="wallet-action-bar" id="wallet-action-bar">${btn('wallet-act-send', 'bx-paper-plane', 'Send PDEX', 'Transfer to any Polkadex address', ' primary')}${btn('wallet-act-stake', 'bx-plus-circle', 'Stake more', 'Add bond &amp; choose validators')}${pr.buttonHtml(wallet)}${btn('wallet-act-unstake', 'bx-minus-circle', 'Unstake', 'Begin the unbonding period')}${btn('wallet-act-identity', 'bx-id-card', 'Set identity', 'Display name, email, twitter')}</div></div>
    </div>`;
    pr.paint({ reason: 'render' });   // as renderWalletDashboard does after its innerHTML
    const qa = (sel) => Array.from(doc.querySelectorAll(sel));
    const visible = (el) => !!el && !el.closest('[hidden]');
    return { window, doc, qa, visible, q: (sel) => doc.querySelector(sel), d: { account: { status: 'connected', address: ME } } };
}
const R1_SCENES = [
    { id: 'rewards-before', primary: 1, need: '#wallet-act-payout:not([aria-disabled])', build: async () => r1world() },
    { id: 'rewards-just-paid', primary: 1, need: '#wallet-act-payout[aria-disabled="true"]', build: async () => r1world({ known: [0, 1, 2, 3, 4].map(i => ({ op: 'remove', i })) }) },
    { id: 'rewards-checking', primary: 1, need: '#wallet-act-payout[aria-describedby="wallet-payout-why"]', build: async () => r1world({ known: [{ op: 'remove', i: 0 }, { op: 'remove', i: 1 }, { op: 'remove', i: 2 }, { op: 'hold', i: 3 }, { op: 'hold', i: 4 }] }) },
    { id: 'rewards-could-not-refresh', primary: 1, need: '#wallet-unpaid-label .ui-chip.is-wait.is-bare', build: async () => r1world({ known: [{ op: 'remove', i: 0 }, { op: 'remove', i: 1 }, { op: 'remove', i: 2 }, { op: 'hold', i: 3 }, { op: 'hold', i: 4 }], ageMs: 181_000 }) },
    { id: 'rewards-one-minute-later', primary: 1, need: '#wallet-act-payout[disabled]', build: async () => r1world({ known: [0, 1, 2, 3, 4].map(i => ({ op: 'remove', i })), ageMs: 60_000, server: [] }) }
];
function checkR1Scene(w, s, err) {
    if (!w.doc.querySelector('aside.sidebar .nav-item.active#nav-my-account')) err.push('no active #nav-my-account in the sidebar');
    if (!w.doc.querySelector('.page-section[data-page="wallet"] #wallet-dashboard #wallet-unpaid-tile')) err.push('no #wallet-unpaid-tile in the wallet dashboard');
    const n = w.qa('.wallet-action-btn.primary').filter(w.visible).length;
    if (n !== s.primary) err.push(`${n} primary actions visible, the spec table wants ${s.primary}`);
    if (s.need && w.qa(s.need).filter(w.visible).length < 1) err.push(`no visible ${s.need}`);
}

// ── Locked balances (cto-team/plans/2026-11-22-locked-balances-redesign.md, section 7): the Balance breakdown on
// My Account, drawn by the REAL lib/balance-locks-view.js from REAL model snapshots (lib/balance-locks.js
// describeAccountLocks), with the REAL post-action core where a scene needs an action. Own account, header
// connected (a looked-up or no-wallet scene says so). No scene shows a primary (spec 2.3).
const LPDEX = 10n ** 12n;
const ls = (v) => v.toString();
const LP = (x) => BigInt(Math.round(x * 1e4)) * 10n ** 8n;
const LNOW = Date.UTC(2026, 10, 22, 12, 0, 0);
const LDAY = 86400000;
const llock = (id, amount) => ({ id, amount: ls(amount), reasons: 'All' });
// A ledger as the chain keeps it: total = active + every unlocking chunk.
const lbond = (total, chunks, over = {}) => ({ bonded: true, total: ls(total), active: ls(total - chunks.reduce((a, c) => a + BigInt(c.value), 0n)), unlocking: '0', chunks,
    currentEra: 120, activeEra: 120, activeEraStart: LNOW, spans: 0, controller: ME, stash: ME, ...over });
function lsnap(over = {}) {
    return { address: ME, now: LNOW, free: ls(20_000n * LPDEX), reserved: '0', frozen: '0', ed: ls(LPDEX), block: 1_000_000, blockMs: 12000, bondingDays: 28, eraMs: LDAY,
        locks: [], freezes: [], holds: [], reserves: [], staking: { bonded: false, total: '0', active: '0', unlocking: '0', chunks: [], currentEra: null, activeEra: null, activeEraStart: null, spans: 0, controller: null, stash: null },
        democracy: null, elections: null, identity: null, proxy: null, pallets: { vesting: false, ormlVesting: false }, ...over };
}
const lmodel = (over, head = 41) => ({ address: ME, ...describeAccountLocks(lsnap(over)), freshness: { v: 1, chainHead: head } });
// The CEO's account as his screenshot shows it: a staking hold and ledger total of 17,348.0818 PDEX, active 17,068.0232,
// one chunk of 280.0586 PDEX unlocking at era 1907 (about 2026-12-16); a 15,000 PDEX council vote and its 13.59 PDEX deposit.
const LHOLD = LP(17348.0818);
const LSTAKE = { holds: [{ id: 'Staking.Staking', amount: ls(LHOLD) }], staking: lbond(LHOLD, [{ value: ls(LP(280.0586)), era: 1907 }], { currentEra: 1883, activeEra: 1883 }) };
const L_CEO = (head) => lmodel({ ...LSTAKE, reserved: ls(LHOLD + LP(13.59)), frozen: ls(15_000n * LPDEX), locks: [llock('phrelect', 15_000n * LPDEX)],
    elections: { voter: { votes: 5, stake: ls(15_000n * LPDEX), deposit: ls(LP(13.59)) }, candidacy: null } }, head);
const L_CEO_AFTER = () => lmodel({ ...LSTAKE, reserved: ls(LHOLD) }, 42);
const L_DEM = (dem, lockAmount, over = {}) => lmodel({ locks: [llock('democrac', lockAmount)], frozen: ls(lockAmount), democracy: { delegating: false, lockingPeriod: 216000, prior: { until: 0, amount: '0' }, ...dem }, ...over });
const L_VOTE = (index, aye, conviction, amount) => ({ index, aye, conviction, balance: ls(amount) });
const L_ORPHAN = (head) => lmodel({ locks: [llock('staking ', 60n * LPDEX)], frozen: ls(60n * LPDEX) }, head);
const L_READY = (over = {}) => lmodel({ holds: [{ id: 'Staking.Staking', amount: ls(1_000n * LPDEX) }], reserved: ls(1_000n * LPDEX),
    staking: lbond(1_000n * LPDEX, [{ value: ls(150n * LPDEX), era: 110 }, { value: ls(LP(280.0586)), era: 144 }], over) });
const L_SCENES_DATA = {
    'ceo-case': [L_CEO()],
    'ready-withdraw': [L_READY()],
    'democracy-unlock-now': [L_DEM({ votes: [L_VOTE(4, false, 'None', 400n * LPDEX)], referenda: { 4: { finished: true, approved: true, end: 900_000 } } }, 400n * LPDEX)],
    'democracy-mixed': [L_DEM({ prior: { until: 1_000_000 + 7200 * 3, amount: ls(300n * LPDEX) }, votes: [L_VOTE(7, true, 'Locked2x', 120n * LPDEX), L_VOTE(9, true, 'None', 200n * LPDEX)],
        referenda: { 7: { finished: true, approved: true, end: 950_000 }, 9: { ongoing: true, end: 1_000_000 + 7200 * 5 } } }, 300n * LPDEX)],
    'democracy-tidy': [L_DEM({ prior: { until: 1_000_000 + 7200 * 9, amount: ls(400n * LPDEX) }, votes: [L_VOTE(4, false, 'None', 100n * LPDEX)], referenda: { 4: { finished: true, approved: true, end: 900_000 } } }, 400n * LPDEX)],
    delegating: [L_DEM({ delegating: true, target: THEM, conviction: 'Locked2x', balance: ls(250n * LPDEX) }, 250n * LPDEX)],
    'leftover-lock': [L_ORPHAN()],
    'old-and-unknown': [lmodel({ locks: [llock('ormlvest', 12n * LPDEX), llock('vesting ', 5n * LPDEX), llock('zzzzzzzz', 3n * LPDEX)], frozen: ls(12n * LPDEX), freezes: [{ id: 'X', amount: ls(LPDEX) }] })],
    'deposits-all': [lmodel({ reserved: ls(20n * LPDEX), holds: ['Preimage.Preimage', 'Council.ProposalSubmission', 'TechnicalCommittee.ProposalSubmission', 'Session.Keys', 'DelegatedStaking.StakingDelegation', 'SafeMode.EnterOrExtend', 'X.Y'].map(id => ({ id, amount: ls(LPDEX) })),
        reserves: [{ id: 'abcdefgh', amount: ls(LPDEX) }], identity: { deposit: ls(LPDEX), subsDeposit: ls(2n * LPDEX), subs: 2 }, proxy: { deposit: ls(LPDEX), count: 1, announcementDeposit: ls(LPDEX) },
        elections: { voter: null, candidacy: { role: 'Member', deposit: ls(LPDEX) } } })],
    vesting: [lmodel({ locks: [llock('vesting ', 500n * LPDEX)], frozen: ls(500n * LPDEX), pallets: { vesting: true } })],
    empty: [lmodel({})],
    'fee-blocked': [lmodel({ free: ls(100n * LPDEX), reserved: ls(50n * LPDEX), frozen: ls(300n * LPDEX), locks: [llock('democrac', 300n * LPDEX)], holds: [{ id: 'Staking.Staking', amount: ls(50n * LPDEX) }],
        staking: lbond(50n * LPDEX, []) })]
};
// A world: the wallet page, the panel mounted with a manual clock and the real core; steps act on it.
async function locksWorld(models, { connected = ME, page = 'wallet', steps = null, api = () => ({}), submit = null, pending = false } = {}) {
    const window = new Window({ url: 'https://explorer.test/wallet' });
    const doc = window.document;
    doc.body.innerHTML = shellHtml('wallet', '#nav-my-account');
    doc.querySelector('#wallet-dashboard').innerHTML = '<div id="wallet-locks-slot"></div>';
    const el = doc.querySelector('#wallet-locks-slot');
    let t = LNOW, seq = 0;   // the scene clock: the snapshots' own day, so a countdown reads as it would
    const timers = new Map();
    const clock = { now: () => t, set: (f, ms) => { const id = ++seq; timers.set(id, { at: t + Math.max(0, Number(ms) || 0), f }); return id; }, clear: (id) => timers.delete(id) };
    const tickTo = async (ms) => { const end = t + ms; for (;;) { const d = [...timers.entries()].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0]; if (!d) break; timers.delete(d[0]); t = d[1].at; d[1].f(); await tick(5); } t = end; };
    const queue = models.slice();
    const fetchJson = async () => { if (pending) return new Promise(() => {}); const m = queue.length > 1 ? queue.shift() : queue[0]; if (m instanceof Error) throw m; return m; };
    const known = createKnownResults({ storage: null, now: clock.now });
    const post = createPostAction({ effects: effectsFor, known, same: (a, b) => a === b, now: clock.now, setTimer: clock.set, clearTimer: clock.clear, caughtUp, deadlineMs: pollDeadlineMs });
    const jobs = [];
    const fakeSubmit = submit || (async (o) => {
        const seen = post.observe({ key: o.action.key, params: o.action.params });
        const show = seen.show((a, st) => ({ stage: st, outcome: { ok: true } }));
        const stage = seen.stage(o.onStage);
        jobs.push({ o, inBlock: async (block) => { show({}, 'inBlock', [{ event: { section: 'system', method: 'ExtrinsicSuccess', data: [] } }], null, { blockNumber: block, txHash: '0x' + 'ab'.repeat(32), address: connected }); stage('inBlock', { stage: 'inBlock', outcome: { ok: true } }); await o.onSuccess(); await tick(5); } });
    });
    const opts = { fetchJson, helpIcon, page, post, unstake: () => page === 'wallet' && connected === ME, openUnstake: () => {},
        now: clock.now, setTimer: clock.set, clearTimer: clock.clear, reducedMotion: () => false,
        actions: { submit: fakeSubmit, connected: () => connected, isSame: (a, b) => a === b, api } };
    const mounting = mountBalanceLocks(el, ME, opts);
    if (!pending) await mounting;
    await tick(5);
    const qa = (sel) => Array.from(doc.querySelectorAll(sel));
    const w = { window, doc, el, qa, remount: () => mountBalanceLocks(el, ME, opts), visible: (x) => !!x && !x.closest('[hidden]'), q: (sel) => doc.querySelector(sel), jobs, tickTo, now: clock.now, d: { account: connected ? { status: 'connected', address: connected } : { status: 'none' } } };
    if (steps) await steps(w);
    return w;
}
// A deliberate confirm: a second after the press that opened the strip (a quicker one is the same gesture and ignored).
const lpress = async (w, sel, confirm = true) => { w.q(sel).click(); await tick(5); const yes = confirm && w.q('.lock-confirm .ui-action'); if (yes) { await w.tickTo(1000); yes.click(); await tick(5); } };
const LOCKS_SCENES = [
    ...Object.entries(L_SCENES_DATA).map(([id, models]) => ({ id, primary: 0, connected: ME, build: () => locksWorld(models) })),
    { id: 'first-load', primary: 0, connected: ME, need: '.lock-skeleton', build: () => locksWorld([L_CEO()], { pending: true }) },
    { id: 'read-failed', primary: 0, connected: ME, need: '.lock-failed', build: () => locksWorld([new Error('down')]) },
    { id: 'looked-up', primary: 0, connected: THEM, need: '.lock-connect', build: () => locksWorld([L_CEO()], { connected: THEM, page: 'account' }) },
    { id: 'no-wallet', primary: 0, need: '.lock-connect', build: () => locksWorld([L_ORPHAN()], { connected: null, page: 'account' }) },
    { id: 'controller-differs', primary: 0, connected: ME, need: '.lock-connect', build: () => locksWorld([L_READY({ controller: THEM })]) },
    { id: 'confirm-open', primary: 0, connected: ME, need: '.lock-confirm', build: () => locksWorld([L_CEO()], { steps: async (w) => { w.q('[data-lock-action="elections-remove"]').click(); await tick(5); } }) },
    { id: 'busy', primary: 0, connected: ME, need: '.ui-action[aria-busy="true"]', build: () => locksWorld([L_CEO()], { submit: () => new Promise(() => {}), steps: (w) => lpress(w, '[data-lock-action="elections-remove"]') }) },
    { id: 'settled', primary: 0, connected: ME, need: '.lock-row.is-settled', build: () => locksWorld([L_CEO(), L_CEO_AFTER()], { steps: async (w) => { await lpress(w, '[data-lock-action="elections-remove"]'); await w.jobs[0].inBlock(42); } }) },
    { id: 'changed-in-place', primary: 0, connected: ME, need: '.lock-row-msg.is-positive', build: () => locksWorld([L_DEM({ votes: [L_VOTE(4, false, 'None', 400n * LPDEX), L_VOTE(7, true, 'Locked2x', 120n * LPDEX)], referenda: { 4: { finished: true, approved: true, end: 900_000 }, 7: { finished: true, approved: true, end: 950_000 } } }, 400n * LPDEX),
        L_DEM({ votes: [L_VOTE(7, true, 'Locked2x', 120n * LPDEX)], referenda: { 7: { finished: true, approved: true, end: 950_000 } } }, 120n * LPDEX, {}), ], { steps: async (w) => { await lpress(w, '[data-lock-action="democracy-unlock"]'); await w.jobs[0].inBlock(42); } }) },
    { id: 'checking', primary: 0, connected: ME, need: '.ui-chip.is-bare', build: () => locksWorld([L_ORPHAN(), lmodel({}, 42)], { api: () => ({ query: { balances: { locks: () => new Promise(() => {}) } } }), steps: async (w) => { await lpress(w, '[data-lock-action="migrate-currency"]'); w.jobs[0].inBlock(42); await tick(10); } }) },
    { id: 'failed', primary: 0, connected: ME, need: '.lock-row-msg[role="alert"]', build: () => locksWorld([L_CEO()], { submit: async (o) => { o.onError('The transaction failed on chain: you have no council vote to remove.'); }, steps: (w) => lpress(w, '[data-lock-action="elections-remove"]') }) },
    { id: 'not-confirmed', primary: 0, connected: ME, need: '.lock-row-msg.is-wait', build: () => locksWorld([L_ORPHAN()], { submit: async (o) => { o.onStage('unconfirmed'); }, steps: (w) => lpress(w, '[data-lock-action="migrate-currency"]') }) },
    { id: 'could-not-refresh', primary: 0, connected: ME, need: '.lock-behind', build: () => locksWorld([L_CEO(), new Error('down')], { steps: async (w) => { await w.remount(); await tick(5); } }) }
].map(s => ({ ...s, widths: [1280, 375] }));
// The scene guard (spec 7): the panel is there, no primary, no table, no chain id outside Details, every button an
// action button (whose 44 px is the stylesheet's, test/lock-rows.test.js), and the scene's own element.
const LOCK_CHAIN_ID = /phrelect|Staking\.Staking|democrac\b|withdrawUnbonded|removeVoter|migrateCurrency|ormlvest|zzzzzzzz|Preimage\.Preimage|\.ProposalSubmission/;
function checkLocksScene(w, s, err) {
    if (!w.doc.querySelector('aside.sidebar .nav-item.active#nav-my-account')) err.push('no active #nav-my-account in the sidebar');
    const panel = w.doc.querySelector('.page-section[data-page="wallet"] #wallet-locks-slot section.balance-locks');
    if (!panel) { err.push('no Balance breakdown panel'); return; }
    const n = w.qa(PAGE_PRIMARY_SELECTOR).filter(w.visible).length;
    if (n !== s.primary) err.push(`${n} primary actions visible, the spec table wants ${s.primary}`);
    if (panel.querySelector('table, [role="table"]')) err.push('a table in the panel');
    const shown = panel.cloneNode(true);
    for (const d of shown.querySelectorAll('details')) d.remove();
    if (LOCK_CHAIN_ID.test(shown.textContent)) err.push(`a chain id outside Details: ${shown.textContent.match(LOCK_CHAIN_ID)[0]}`);
    for (const b of panel.querySelectorAll('button')) if (!b.classList.contains('ui-action') && !b.classList.contains('validate-secondary') && !b.classList.contains('validate-text-btn')) err.push(`a button that is not an action button: ${b.className}`);
    if (s.need && w.qa(s.need).filter(w.visible).length < 1) err.push(`no visible ${s.need}`);
    // Fidelity review L1: one visible action per row while a confirm strip is open. [hidden] only hides what the
    // stylesheet lets it hide: a class with its own display needs a ".class[hidden] { display: none }" rule.
    for (const li of panel.querySelectorAll('li.lock-row')) {
        if (!li.querySelector('.lock-confirm')) continue;
        const n = Array.from(li.querySelectorAll('[data-lock-action]')).filter(b => drawnUnderCss(b)).length;
        if (n !== 1) err.push(`${n} visible [data-lock-action] in the row "${(li.querySelector('.lock-name') || {}).textContent || ''}" while its confirm strip is open`);
    }
}
const DISPLAY = new Map();
for (const r of parseRules(STYLES)) if (!r.media) for (const sel of r.selectors) if (/^\.[\w-]+(\[hidden\])?$/.test(sel) && r.decls.display) DISPLAY.set(sel, r.decls.display);
const hiddenWins = (el) => {
    const cls = Array.from(el.classList || []);
    const shows = cls.some(c => { const d = DISPLAY.get('.' + c); return d && d !== 'none'; });
    return !shows || cls.some(c => DISPLAY.get(`.${c}[hidden]`) === 'none');
};
function drawnUnderCss(el) { for (let e = el; e; e = e.parentElement) if (e.hasAttribute && e.hasAttribute('hidden') && hiddenWins(e)) return false; return true; }

// ── Stake card WP2 (cto-team/plans/2026-11-22-stake-card-simple-and-advanced.md, section 10.3): the simple view of the
// Stake PDEX card open over My Account, own account connected. The card is the REAL lib/stake-card-view.js in the REAL
// modal markup of index.html; the validators are "Validator A" to "Validator L" (and T) at filler addresses.
const STAKE_NET = { minStake: 100, eraDurationMs: 86_400_000, unbondingMs: 28 * 86_400_000 };
const sdur = (ms) => { const h = ms / 3600000; return h < 48 ? (Math.round(h * 10) / 10) + ' hours' : (Math.round(h / 24 * 10) / 10) + ' days'; };
const sval = (n, apr, over = {}) => ({ address: vaddr(40 + n), name: `Validator ${String.fromCharCode(64 + n)}`, active: true, commission: [5, 3, 7, 5, 10, 4, 6, 5, 8, 2, 9, 5][(n - 1) % 12], blocked: false,
    selfStake: 1000 + n, totalStake: 50000, exposurePages: n === 6 ? 2 : 1, exposureNominators: 20, backers: 20, identity: { hasIdentity: false, verified: false, parent: null }, slashEras: [],
    commissionHistory: { raisedRecently: false, pendingRaise: false }, perf: { 28: { status: 'ok', apr, erasUsed: 28, electedEras: 28, missedEras: 0, reliability: 100 } }, ...over });
const SAPR = [19.42, 18.97, 18.61, 18.2, 17.88, 17.5, 17.31, 16.9, 16.4, 15.8, 15.1, 14.6];
const slist = (over = {}) => SAPR.map((apr, i) => sval(i + 1, apr, over[i + 1] || {}));
const STAKE_T = (over = {}) => sval(20, 17.9, { name: 'Validator T', active: false, ...over });
const ssnap = (list, full = true) => loadPickerData(async (url) => (url.endsWith('validator-choice')
    ? (full ? { validators: list, activeEra: 1884, maxNominations: 16, exposurePageSize: 256 } : { status: 'Initializing', validators: [] })
    : { validators: list.map(v => ({ address: v.address, name: v.name, commission: v.commission, totalStake: v.totalStake })), commissionHistoryEra: 1884 }));
const ssnapQ = (list, full, quota) => loadPickerData(async (url) => (url.endsWith('validator-choice')
    ? (full ? { validators: list, activeEra: 1884, maxNominations: quota, exposurePageSize: 256 } : { status: 'Initializing', validators: [] })
    : { validators: list.map(v => ({ address: v.address, name: v.name, commission: v.commission, totalStake: v.totalStake })), commissionHistoryEra: 1884 }));
const sfirst = (balance = { free: 1204.55, transferable: 1203.55 }) => ({ address: ME, balance, staking: { totalStaked: 0, nominating: [], ledgerRead: 'ok', controller: null }, network: STAKE_NET });
const sstaker = (ns, totalStaked = 1150) => ({ address: ME, balance: { free: 1204.55, transferable: 54.55 },
    staking: { totalStaked, nominating: ns.map(n => ({ address: vaddr(40 + n), name: `Validator ${String.fromCharCode(64 + n)}` })), ledgerRead: 'ok', controller: totalStaked > 0 ? ME : null }, network: STAKE_NET });
// One ApiPromise for every advanced scene: Call details decodes what buildStakeTx builds on it.
let stakeApiP = null;
const stakeApi = () => (stakeApiP = stakeApiP || (async () => {
    const fx = loadFixture('metadata-mainnet-394.json');
    const mock = mockProvider({ metadataHex: fx.metadata, specVersion: fx.specVersion, specName: fx.specName, transactionVersion: fx.transactionVersion });
    return ApiPromise.create({ provider: mock.provider, noInitWarn: true });
})());
// S12 B: the stash's Staking.Validators read (rule V6) answers "not validating" (stored size 0) unless a scene says otherwise.
let stakeApiV0P = null;
const stakeApiV0 = () => (stakeApiV0P = stakeApiV0P || (async () => {
    const fx = loadFixture('metadata-mainnet-394.json');
    const mock = mockProvider({ metadataHex: fx.metadata, specVersion: fx.specVersion, specName: fx.specName, transactionVersion: fx.transactionVersion, extra: { state_getStorageSize: () => 0 } });
    return ApiPromise.create({ provider: mock.provider, noInitWarn: true });
})());
// open: what the card is opened with (S12 B: { intent: 'validators', keep }); quota: the chain's nominations quota;
// validating: the stash validates (rule V6, a refused editor).
async function stakeWorld({ data, list = slist(), full = true, payee = { kind: 'staked', account: '' }, typed = '', steps = null, view = 'simple', failed = false, dashboard = null, tracked = null,
    open = null, quota = 16, validating = false, fee = { status: 'ok', fee: 13_012_345_678n } }) {
    const window = new Window({ url: 'https://explorer.test/wallet' });
    const doc = window.document;
    doc.body.innerHTML = shellHtml('wallet', '#nav-my-account');
    doc.querySelector('#wallet-dashboard').innerHTML = dashboard || `<div class="list-container glass"><div class="list-header"><h2><i class='bx bx-wallet'></i> My Account</h2></div></div>`;
    const html = rd('index.html');
    const modal = html.slice(html.indexOf('<div id="stake-modal"'), html.indexOf('<!-- Payout Rewards Modal -->')).replace('style="display: none;', 'style="display: flex;');
    doc.querySelector('.app-container').insertAdjacentHTML('beforeend', modal);
    let selected = [];
    const storage = { getItem: (k) => (k === 'pdex_stake_view_v1' ? view : null), setItem() {} };
    const api = validating ? { query: { staking: { validators: { size: async () => 2 } } } } : open ? await stakeApiV0() : view === 'advanced' ? await stakeApi() : null;
    let picker = null;
    const sel = () => new Map(selected.map(r => [r.address, r]));
    const relist = () => { if (picker) picker.render(doc.getElementById('stake-validator-search').value, sel()); };
    const card = createStakeCard({ root: doc.getElementById('stake-modal'), storage, esc: escapeHtml, short: shortAddr, duration: sdur, same: (a, b) => a === b,
        connected: () => ME, feeFloorPlanck: FEE_MARGIN, quota: () => quota, reload: () => {}, api: () => api, onView: () => relist(),
        estimate: () => (fee === 'waiting' ? new Promise(() => {}) : Promise.resolve(fee)), feeDelayMs: 0,   // the fee line's answer (lib/stake-fee.js), no chain here
        selection: { get: () => selected.slice(), set: (rows) => { selected = rows.map(r => ({ address: r.address, name: r.name })); card && card.render(); } } });
    picker = createStakePicker({ barEl: doc.getElementById('stake-filter-bar'), listEl: doc.getElementById('stake-validator-list'), noteEl: doc.getElementById('stake-spread-note'),
        storage: null, escapeHtml, shortAddress: shortAddr, helpIcon: (slug, label) => `<a href="/help/${slug}" class="help-inline-icon" aria-label="${escapeHtml(label)}"><i class='bx bx-help-circle'></i></a>`,
        onAdd: (a) => { if (!selected.some(r => r.address === a)) { const v = list.find(x => x.address === a); selected.push({ address: a, name: v ? v.name : null }); card.markManual(open ? a : null); relist(); } },
        marks: () => card.marks(), searchEl: doc.getElementById('stake-validator-search'), countEl: doc.getElementById('stake-search-count') });
    doc.getElementById('stake-validator-search').addEventListener('input', () => relist());
    selected = (data.staking.nominating || []).filter(v => !(open && open.keep) || open.keep.includes(v.address)).map(v => ({ address: v.address, name: v.name }));
    card.open({ data, tracked, ...(open || {}) });
    if (data.staking.totalStaked > 0) card.setPayee(payee);
    if (failed) {
        card.setSnapshot(new Error('down'));
        doc.getElementById('stake-validator-list').innerHTML = stakeListFailedHtml();   // the markup script.js loadStakeChoice draws
    } else {
        const snap = await ssnapQ(list, full, quota);
        card.setSnapshot(snap);
        picker.setData(snap);
        relist();
    }
    const qa = (sel) => Array.from(doc.querySelectorAll(sel));
    const w = { window, doc, qa, q: (sel) => doc.querySelector(sel), card, visible: (x) => !!x && !x.closest('[hidden]'), d: { account: { status: 'connected', address: ME } },
        type: (v) => { const i = doc.getElementById('stake-amount-input'); i.value = v; i.dispatchEvent(new window.Event('input', { bubbles: true })); },
        payee: (v) => { const r = doc.querySelector(`#stake-rewards input[value="${v}"]`); r.checked = true; r.dispatchEvent(new window.Event('change', { bubbles: true })); },
        account: (v) => { const i = doc.getElementById('stake-payee-account'); i.value = v; i.dispatchEvent(new window.Event('input', { bubbles: true })); },
        add: (n) => { doc.querySelector(`#stake-validator-list .stake-validator-item[data-addr="${vaddr(40 + n)}"]`).click(); },
        dropOne: () => { selected = selected.slice(0, -1); card.markManual(); },
        search: (v) => { const i = doc.getElementById('stake-validator-search'); i.value = v; i.dispatchEvent(new window.Event('input', { bubbles: true })); },
        press: (sel) => { doc.querySelector(sel).click(); },
        removeRow: (n) => { doc.querySelector(`#stake-selected-list .stake-validator-item[data-addr="${vaddr(40 + n)}"] [data-stake-action="remove"]`).click(); } };
    if (typed) w.type(typed);
    if (steps) await steps(w);
    for (let i = 0; fee !== 'waiting' && i < 50 && doc.querySelector('#stake-fee [data-sc="SC-56a"]'); i++) await wait(0);   // the fee has answered
    return w;
}
// Every scene of the Stake card is drawn at these widths; checked in test/stake-frame.test.js.
const STAKE_WIDTHS = [1280, 768, 375, 320];
const STAKE_SCENES = [
    { id: 'stake-simple-first-empty', primary: 1, build: () => stakeWorld({ data: sfirst() }) },
    { id: 'stake-simple-first-amount', primary: 1, need: '[data-sc="SC-23"]', build: () => stakeWorld({ data: sfirst(), typed: '250' }) },
    { id: 'stake-simple-picks-open', primary: 1, need: 'details.stake-validators[open] .stake-pick-list', build: () => stakeWorld({ data: sfirst(), typed: '250',
        steps: (w) => { w.q('details.stake-validators').open = true; w.q('details.stake-call-details').open = true; } }) },
    { id: 'stake-simple-existing-add', primary: 1, need: '[data-sc="SC-11b"]', build: () => stakeWorld({ data: sstaker([1, 2, 3, 4, 5, 7, 8, 9]), typed: '25' }) },
    { id: 'stake-simple-unhealthy', primary: 1, need: '[data-sc="SC-160s"]', build: () => stakeWorld({ data: sstaker([1, 2, 3, 20]), list: [...slist(), STAKE_T()] }) },
    { id: 'stake-simple-replacement', primary: 1, need: '.stake-proposal [data-group="removed"] .ui-chip', build: () => stakeWorld({ data: sstaker([1, 2, 3, 20]), list: [...slist(), STAKE_T()],
        steps: (w) => w.q('[data-stake-action="replace"]').click() }) },
    { id: 'stake-simple-short-pool', primary: 1, need: '[data-sc="SC-37"]', build: () => stakeWorld({ data: sfirst(), list: slist(Object.fromEntries(SAPR.map((_, i) => [i + 1, i < 3 ? {} : { active: false }]))) }) },
    { id: 'stake-simple-no-data', primary: 1, need: '[data-sc="SC-114"]', build: () => stakeWorld({ data: sfirst(), full: false, typed: '250' }) },
    { id: 'stake-simple-cannot-stake', primary: 0, need: '[data-sc="SC-115"]', build: () => stakeWorld({ data: sfirst({ free: 61.3, transferable: 60.3 }) }) },
    { id: 'stake-simple-over-limit', primary: 1, need: '[data-sc="SC-102"]', build: () => stakeWorld({ data: sfirst(), typed: '1203.55' }) },
    { id: 'stake-simple-low-reserve', primary: 1, need: '[data-sc="SC-104"]', build: () => stakeWorld({ data: sfirst(), typed: '1203.45' }) },
    { id: 'stake-simple-staked-no-validators', primary: 1, need: '[data-sc="SC-140"]', build: () => stakeWorld({ data: sstaker([]) }) },
    { id: 'stake-simple-manual-selection', primary: 1, need: '[data-sc="SC-30b"]', build: () => stakeWorld({ data: sfirst(), typed: '250', steps: (w) => w.dropOne() }) },
    // Designer round 2, P2: the stake could not be read (SC-109b under the primary, SC-109c where the figure goes), the account
    // changed while the card was open (SC-39b, drawn by the real press), a rewards change made in Advanced (SC-14f).
    { id: 'stake-simple-bonded-unknown', primary: 1, need: '[data-sc="SC-109b"]', build: () => stakeWorld({ typed: '150',
        data: { ...sstaker([1, 2], 0), staking: { totalStaked: 0, nominating: [], ledgerRead: 'failed', controller: null } } }) },
    { id: 'stake-simple-account-changed', primary: 1, need: '[data-sc="SC-39b"]', build: () => stakeWorld({ data: sfirst(), typed: '250',
        steps: (w) => { w.card.press(sstaker([1, 2, 3])); } }) },
    { id: 'stake-simple-rewards-pending', primary: 1, need: '[data-sc="SC-14f"]', build: () => stakeWorld({ data: sstaker([1, 2, 3]), payee: { kind: 'stash', account: '' },
        steps: async (w) => { const tick = () => new Promise(r => setTimeout(r, 0)); w.q('#stake-view-switch').click(); await tick(); w.payee('staked'); await tick(); w.q('#stake-view-simple').click(); await tick(); } }) }
].map(s => ({ ...s, connected: ME, widths: STAKE_WIDTHS }));
// WP3 (design 10.3): the advanced view. Chips: Waiting, Blocked, Raised recently, Raising now, Slashed, 100% commission,
// Low return, Many payout pages, No history yet, Same identity, each once in the list.
const CHIP_LIST = () => slist({ 1: { identity: { hasIdentity: true, verified: true, parent: null } }, 2: { identity: { hasIdentity: true, verified: false, parent: vaddr(41) } },
    3: { active: false }, 4: { blocked: true }, 5: { commissionHistory: { raisedRecently: true, pendingRaise: false } }, 7: { commissionHistory: { raisedRecently: false, pendingRaise: true } },
    8: { slashEras: [1850] }, 9: { commission: 100 }, 10: { perf: { 28: { status: 'ok', apr: 4.2, erasUsed: 28, electedEras: 28, missedEras: 0, reliability: 100 } } },
    11: { perf: { 28: { status: 'new', apr: null, erasUsed: 3, electedEras: 3, reliability: 100 } } } });
const showAll = (w) => { w.q('[data-preset="all"]').click(); };
const STAKE_ADV_SCENES = [
    { id: 'stake-advanced-first', primary: 1, need: '[data-sc="SC-74b"]', build: () => stakeWorld({ data: sfirst(), typed: '250', view: 'advanced' }) },
    { id: 'stake-advanced-existing-unchanged', primary: 1, need: '[data-sc="SC-74"]', build: () => stakeWorld({ data: sstaker([1, 2, 3, 4, 5, 7, 8, 9]), view: 'advanced' }) },
    { id: 'stake-advanced-row-chips', primary: 1, need: '#stake-validator-list [data-chip="low"]', build: () => stakeWorld({ data: sfirst(), list: CHIP_LIST(), view: 'advanced', typed: '250',
        steps: (w) => { showAll(w); } }) },
    // The filters are folded away; here a person opened them, and here they leave nothing in the list.
    { id: 'stake-advanced-filters-open', primary: 1, need: 'details.stake-filter-more[open] [data-preset="recommended"]', build: () => stakeWorld({ data: sfirst(), view: 'advanced', typed: '250',
        steps: (w) => { w.q('details.stake-filter-more').open = true; } }), scroll: '#stake-filter-bar' },
    { id: 'stake-advanced-no-match', primary: 1, need: '#stake-validator-list button', build: () => stakeWorld({ data: sfirst(), view: 'advanced', typed: '250',
        steps: (w) => { const i = w.q('[data-f="minSelfStake"]'); i.value = '999999'; i.dispatchEvent(new w.window.Event('input', { bubbles: true })); } }), scroll: '#stake-filter-bar' },
    { id: 'stake-advanced-rewards-other-account', primary: 1, need: '[data-sc="SC-70"]', build: () => stakeWorld({ data: sstaker([1, 2, 3, 4, 5, 7, 8, 9]), view: 'advanced',
        steps: (w) => { w.payee('account'); w.account(THEM); } }) },
    // Drawn while the fee is still asked: a wait here would let the read of Staking.Validators answer, and it fails on this api.
    { id: 'stake-advanced-call-details', primary: 1, need: '#stake-sign details.stake-call-details[open] [data-call="staking.nominate"]', build: () => stakeWorld({ data: sstaker([1, 2, 3, 4, 5, 7, 8, 9]), fee: 'waiting', view: 'advanced', typed: '25',
        steps: (w) => { w.payee('stash'); w.add(10); w.q('#stake-sign details.stake-call-details').open = true; } }), scroll: '#stake-sign' },
    { id: 'stake-advanced-list-failed', primary: 1, need: '#stake-validator-list [data-stake-action="retry"]', build: () => stakeWorld({ data: sstaker([1, 2, 3]), view: 'advanced', failed: true }) },
    { id: 'stake-advanced-confirm-automatic', primary: 1, need: '[data-sc="SC-40"]', build: () => stakeWorld({ data: sstaker([10, 11, 12]), view: 'advanced',
        steps: (w) => { w.q('[data-stake-action="auto"]').click(); } }) }
].map(s => ({ ...s, connected: ME, widths: STAKE_WIDTHS }));   // 320: a check-on-device item of sprint 11 (spec 4.2)
function checkStakeScene(w, s, err) {
    if (!w.doc.querySelector('aside.sidebar .nav-item.active#nav-my-account')) err.push('no active #nav-my-account in the sidebar');
    const modal = w.doc.querySelector('#stake-modal');
    if (!modal || modal.style.display !== 'flex') { err.push('the stake card is not open'); return; }
    const n = w.qa(PAGE_PRIMARY_SELECTOR).filter(w.visible).length;
    if (n !== s.primary) err.push(`${n} primary actions visible, the spec table wants ${s.primary}`);
    for (const b of w.qa('#stake-modal button').filter(w.visible)) if (/\bis-(positive|wait|info|ok|warn)\b/.test(b.className)) err.push(`a coloured action: ${b.className}`);
    for (const c of w.qa('#stake-modal .ui-chip').filter(w.visible)) if (!c.querySelector('.bx') || !c.textContent.trim()) err.push('a chip without an icon and a word');
    if (s.need && w.qa(s.need).filter(w.visible).length < 1) err.push(`no visible ${s.need}`);
}

// WP4 (design 10.3, state rows 14 to 20): signing, failed, My Account after a stake (lib/stake-refresh.js drawing the
// real tiles, button and list in place after a chain read at inclusion), the card reopened while that stake is
// tracked (SC-141), /stake with no wallet (SC-120 above the real chooser) and a read-only account (SC-121). Around the
// real parts, the dashboard is a fixture copy of renderWalletDashboard's markup with the same classes and ids.
const STAKE4_PICKS = [1, 2, 3, 4, 5, 6, 7, 8];
const stake4after = () => ({ address: ME, balance: { free: 954.53, reserved: 250, total: 1204.53, transferable: 953.53, transferableAllowDeath: 954.53 },
    staking: { totalStaked: 250, activeStaked: 250, activeStakedPlanck: String(250n * PDEX), nominating: STAKE4_PICKS.map(n => ({ address: vaddr(40 + n), name: `Validator ${String.fromCharCode(64 + n)}` })), ledgerRead: 'ok', controller: ME },
    network: STAKE_NET, freshness: { v: 1, chainHead: 4_210_370 } });
const s4fmt = { pdex: (v) => Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 }), esc: escapeHtml, short: shortAddr };
function stake4dashboard(data, { readOnly = false } = {}) {
    const btn = (id, icon, title, sub, extra = '') => `<button class="wallet-action-btn${extra}" id="${id}"><i class='bx ${icon}'></i><div><strong>${title}</strong><span>${sub}</span></div></button>`;
    const bar = readOnly
        ? `<div class="wallet-readonly-callout"><div class="wallet-readonly-head"><i class='bx bx-show'></i><div><strong>Read-only mode</strong><p>You're viewing this account in <strong>read-only</strong> mode. To send PDEX, stake, claim rewards, or unbond, connect a Substrate browser extension (Polkadot.js, Talisman, SubWallet) or open this page in a mobile wallet's in-app browser.</p></div></div>${stakeIntentNoteHtml('SC-121', escapeHtml)}</div>`
        : `<div class="wallet-action-bar" id="wallet-action-bar">${btn('wallet-act-send', 'bx-paper-plane', 'Send PDEX', 'Transfer to any Polkadex address', ' primary')}${stakeButtonHtml(data.staking, escapeHtml)}`
            + `${btn('wallet-act-payout', 'bx-gift', 'Pay out rewards', '0 unclaimed entries')}${btn('wallet-act-unstake', 'bx-minus-circle', 'Unstake', 'Begin the unbonding period')}${btn('wallet-act-identity', 'bx-id-card', 'Set identity', 'Display name, email, twitter')}</div>`;
    return `${headHtml({ address: ME }, { isOwn: true, canSwitch: true }, { esc: escapeHtml })}
        <div class="staking-summary-grid"><div class="staking-summary-card"><div class="label">Total Balance</div><div class="value accent" id="wallet-total-value">${s4fmt.pdex(data.balance.total)} PDEX</div><div class="value-usd" data-pdex-amount="${data.balance.total}"></div></div>
        ${stakedTileHtml(data, s4fmt)}<div class="staking-summary-card"><div class="label">Claimed Rewards</div><div class="value">0.0000 PDEX</div></div><div class="staking-summary-card" id="wallet-unpaid-tile"><div class="label" id="wallet-unpaid-label">Unpaid Rewards</div><div class="value" id="wallet-unpaid-value" style="color:var(--brand-primary);">0.0000 PDEX</div></div></div>
    </div>
    <div id="wallet-actions-slot">${bar}</div>`;
}
// My Account as a first-time staker, then the stake of 250 PDEX in block #4,210,377: the REAL stake refresh, told by a
// core stand-in exactly as lib/post-action.js tells it (reload with reason inBlock), reads a fake chain and paints.
async function stake4account({ readOnly = false, after = true } = {}) {
    const window = new Window({ url: 'https://explorer.test/wallet' });
    const doc = window.document;
    doc.body.innerHTML = shellHtml('wallet', '#nav-my-account');
    let data = { ...sfirst(), balance: { free: 1204.55, reserved: 0, total: 1204.55, transferable: 1203.55 }, freshness: { v: 1, chainHead: 4_210_370 } };
    doc.querySelector('#wallet-dashboard').innerHTML = stake4dashboard(data, { readOnly });
    let sub = null;
    const later = stake4after();
    const sr = createStakeRefresh({ doc, post: { subscribe: (d, o) => { sub = o; return () => {}; } }, data: () => data, setData: (d) => { data = d; },
        read: async () => ({ block: 4_210_377, balance: later.balance, staking: { ...later.staking, nominating: later.staking.nominating.map(v => v.address) } }), fmt: s4fmt });
    if (after) await sub.reload({ reason: 'inBlock', info: { key: 'staking.bondNominate' }, block: 4_210_377 });
    const qa = (sel) => Array.from(doc.querySelectorAll(sel));
    return { window, doc, qa, q: (sel) => doc.querySelector(sel), visible: (x) => !!x && !x.closest('[hidden]'), d: { account: { status: 'connected', address: ME } }, data: () => data, sr };
}
// The balance cannot carry the fee: the words of the real check (lib/fee-preflight.js).
const STAKE_SHORT = () => { const fee = 13_012_345_678n; return { status: 'short', fee, text: feeShortText(feeShortfall({ fee, free: 1_005_000_000_000n, ed: 1_000_000_000_000n })), fundAddress: ME }; };
const STAKE4_SCENES = [
    { id: 'stake-signing', primary: 1, need: '#submit-stake-tx-btn[aria-busy="true"]', build: () => stakeWorld({ data: sfirst(), typed: '250',
        steps: (w) => { w.card.recheck(() => new Promise(() => {})); const b = w.q('#submit-stake-tx-btn'); b.setAttribute('aria-busy', 'true'); b.disabled = true; b.textContent = 'Signing\u2026'; } }) },
    { id: 'stake-failed', primary: 1, need: '#stake-modal-error', build: () => stakeWorld({ data: sfirst(), typed: '250',
        steps: (w) => { const e = w.q('#stake-modal-error'); e.textContent = classifyThrownError(new Error('1014: Priority is too low')).text; e.style.display = 'block'; } }) },
    { id: 'account-after-stake-reopened', primary: 1, need: '[data-sc="SC-141"]', build: async () => {
        const a = await stake4account();
        return stakeWorld({ data: a.data(), dashboard: a.q('#wallet-dashboard').innerHTML, tracked: { block: 4_210_377 }, typed: '' });
    } }
].map(s => ({ ...s, connected: ME, widths: STAKE_WIDTHS }));
// WP1a of the redesign (2026-12-24): a declined signature and the fee line's states. On request only (--wp stakefee), for the heap (main).
const STAKE_FEE_SCENES = [
    // Declined in the wallet: the state script.js showStakeError sets for stage 'cancelled'.
    { id: 'stake-declined', primary: 1, need: '#stake-modal-error[role="status"][data-state="note"]', build: () => stakeWorld({ data: sfirst(), typed: '250',
        steps: (w) => { const e = w.q('#stake-modal-error'); e.setAttribute('role', 'status'); e.setAttribute('data-state', 'note'); e.textContent = classifyThrownError(new Error('Cancelled')).text; e.style.display = 'block'; } }) },
    { id: 'stake-fee-waiting', primary: 1, need: '#stake-fee [data-sc="SC-56a"]', build: () => stakeWorld({ data: sfirst(), typed: '250', fee: 'waiting' }) },
    { id: 'stake-fee-unknown', primary: 1, need: '#stake-fee [data-sc="SC-56b"]', build: () => stakeWorld({ data: sfirst(), typed: '250', fee: { status: 'unknown' } }) },
    { id: 'stake-fee-short', primary: 1, need: '#stake-fee [data-stake-action="copy-address"]', build: () => stakeWorld({ data: sstaker(STAKE4_PICKS), typed: '25', fee: STAKE_SHORT() }) }
].map(s => ({ ...s, connected: ME, widths: STAKE_WIDTHS }));
const ACCOUNT4_SCENES = [
    { id: 'account-after-stake', primary: 1, need: '#wallet-staked-value.is-value-changed', build: () => stake4account() },
    { id: 'account-read-only-stake-intent', primary: 0, need: '.wallet-readonly-callout [data-sc="SC-121"]', build: () => stake4account({ readOnly: true, after: false }) }
].map(s => ({ ...s, widths: [1280, 375] }));
function checkAccount4Scene(w, s, err) {
    if (!w.doc.querySelector('aside.sidebar .nav-item.active#nav-my-account')) err.push('no active #nav-my-account in the sidebar');
    if (!w.doc.querySelector('#wallet-dashboard #wallet-staked-value')) err.push('no #wallet-staked-value in the wallet dashboard');
    const n = w.qa('.wallet-action-btn.primary').filter(w.visible).length;
    if (n !== s.primary) err.push(`${n} primary actions visible, the spec table wants ${s.primary}`);
    if (s.need && w.qa(s.need).filter(w.visible).length < 1) err.push(`no visible ${s.need}`);
}
// /stake with no wallet: the REAL lib/stake-intro.js above the REAL chooser.
const stakeNoWallet = () => setup({ phone: true }, async (w) => {
    withMs(w);
    const bond = (n) => async () => BigInt(n) * 10n ** 12n;
    const node = { query: { staking: { minNominatorBond: bond(0), minValidatorBond: bond(100) } }, consts: { staking: { bondingDuration: 28, sessionsPerEra: 6 }, babe: { epochDuration: 1200, expectedBlockTime: 12000 } } };
    mountStakeIntro(w.doc.getElementById('wallet-dashboard'), { load: () => ssnap(slist()), quota: () => 16, api: () => node,
        watch: () => () => {}, same: (a, b) => a === b, duration: sdur, esc: escapeHtml });
    await w.settle();
    if (w.qa('#stake-intent-note [data-fact]:not([hidden])').length !== 3) throw new Error('stake-no-wallet: a fact is missing');
});
const NOWALLET4_SCENES = [
    { id: 'stake-no-wallet', primary: 1, need: '[data-sc="SC-120"]', widths: STAKE_WIDTHS, build: () => stakeNoWallet() }
];

// ── My Account that updates itself (fidelity review 2026-11-24, P1; UX 2026-11-22-post-action-refresh-ux.md, sections 2,
// 3 and 9): the REAL lib/wallet-sections.js frame on the real shell, its REAL patches, indicators and proxy list, the REAL
// stake and payout parts. The core is a stand-in that says to the subscribers exactly what lib/post-action.js says
// (state 'updating' after a behind read, 'could-not-refresh' at the deadline); T1 is run, nothing else is timed. The
// Recent Staking Rewards and Recent Transactions tables and the APR body are fixture copies of script.js's markup.
const SEC_BLOCK = 4_210_377;
const secPayload = (over = {}) => ({ address: ME, identity: 'Unknown',
    balance: { free: 1104.55, reserved: 1150, total: 2254.55, transferable: 1103.55, transferableAllowDeath: 1104.55 },
    staking: { isStaker: true, isNominator: true, totalStaked: 1150, activeStaked: 1150, unlocking: 0, ledgerRead: 'ok', controller: ME, nominating: [1, 2, 3].map(n => ({ address: vaddr(40 + n), name: `Validator ${String.fromCharCode(64 + n)}` })) },
    rewards: { claimedTotal: 41.2, unpaidTotal: 0, unpaidCount: 0, unclaimedFresh: true, unpaidEntries: [], recentClaimed: [{ era: 1882, amount: 1.2311, timestamp: 1763900000000 }, { era: 1881, amount: 1.2290, timestamp: 1763813600000 }] },
    recentTransactions: [{ hash: '0x' + '9a'.repeat(32), block: 4_210_101, from: THEM, to: ME, amount: '120 PDEX', timestamp: 1763900000000, direction: 'Received' }],
    network: { minStake: 100, activeNominators: 312, totalNominators: 401, activeValidators: 48, totalValidators: 61, eraDurationMs: 86_400_000, unbondingMs: 28 * 86_400_000, currentEra: 1883 },
    freshness: { v: 1, chainHead: SEC_BLOCK - 10, indexed: { chain: SEC_BLOCK - 10, rewards: SEC_BLOCK - 10, tx: SEC_BLOCK - 10 }, pending: [] }, ...over });
const secFmt = { ...r1fmt, duration: sdur };
const SEC_PROXIES = [{ delegate: P1, proxyType: 'Staking', delay: 0 }, { delegate: P2, proxyType: 'Governance', delay: 0 }];
// The markup makeTable draws with stacked: true (sprint 11 spec 4.1): .is-stacked, a data-label per body cell, the cell class.
const secTable = (head, rows, cells = []) => `<div class="table-responsive"><table class="data-table is-stacked"><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((c, i) => `<td${cells[i] ? ` class="${cells[i]}"` : ''} data-label="${head[i]}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
// tab: the tab the page is opened on (lib/wallet-tabs.js); Overview without one.
async function sectionsWorld({ steps = null, tab = '' } = {}) {
    const window = new Window({ url: 'https://explorer.test/wallet' + (tab ? '?tab=' + tab : '') });
    const doc = window.document;
    doc.body.innerHTML = shellHtml('wallet', '#nav-my-account');
    let data = secPayload();
    let next = null;
    const timers = [];
    const setTimer = (f, ms) => { const t = { f, ms, live: true }; timers.push(t); return t; };
    const clearTimer = (t) => { if (t) t.live = false; };
    const subs = [];
    const post = { subscribe: (domains, o) => { subs.push({ domains: [].concat(domains), o }); return () => {}; } };
    const store = createKnownResults({ storage: null, now: () => 10_000_000 });
    const sr = createStakeRefresh({ doc, post, data: () => data, setData: (d) => { data = d; }, read: async () => { throw new Error('no chain read in a scene'); }, fmt: secFmt });
    const pr = createPayoutRefresh({ doc, known: store, post, data: () => data, fmt: r1fmt, now: () => 10_000_000 });
    const sections = createWalletSections({ doc, win: window, post, known: store, data: () => data, setData: (d) => { data = d; }, stake: sr, payout: pr, fmt: secFmt,
        fetchWallet: async () => ({ ok: true, status: 200, json: async () => next }), setTimer, clearTimer, now: () => 10_000_000,
        parts: { bar: (d) => actionBarHtml(d, { esc: escapeHtml, stakeable: 1, payoutButton: pr.buttonHtml(d) }) } });
    doc.querySelector('#wallet-dashboard').innerHTML = sections.frameHtml(data, { bar: actionBarHtml(data, { esc: escapeHtml, stakeable: 1, payoutButton: pr.buttonHtml(data) }),
        isOwn: true, canSwitch: true, help: helpIcon('my-account', 'About My Account') });
    // The REAL Security and Multisig tools cards (lib/wallet-advanced-view.js), as script.js renderWalletAdvancedSection draws them for the own wallet.
    doc.getElementById('wallet-advanced-section').innerHTML = advancedShellHtml({ isOwn: true });
    doc.getElementById('wallet-multisig-tools').innerHTML = multisigToolsHtml();
    sections.tabs.drawn(doc.getElementById('wallet-dashboard'));
    doc.getElementById('wallet-proxy-add').innerHTML = proxyAddFormHtml(['Any', 'Governance', 'Staking'], escapeHtml);
    const calc = doc.getElementById('wallet-multisig-calc');
    calc.innerHTML = calculatorHtml();
    bindCalculator(calc, { isValid: isValidPolkadexAddress, keyOf: (a) => u8aToHex(decodeAddr(a)), derive: (lines, n) => encodeAddr(createKeyMulti(sortAddresses(lines, 88), n), 88),
        write: async () => {}, esc: escapeHtml, short: shortAddr, setTimer });
    doc.getElementById('wallet-multisig-pending').innerHTML = pendingHtml([], { esc: escapeHtml, short: shortAddr, number: (n) => Number(n).toLocaleString('en-US') });
    pr.paint({ reason: 'render' });
    doc.getElementById('wallet-recent-rewards-table').innerHTML = secTable(['Era', 'Amount', 'Date'], data.rewards.recentClaimed.map(r => [String(r.era), `<span class="staking-amount">${r1fmt.pdex(r.amount)} PDEX</span>`, '2026-11-23']), ['is-lead', '', 'is-end']);
    doc.getElementById('wallet-recent-tx-table').innerHTML = secTable(['Hash', 'Direction', 'Amount', 'Date'], data.recentTransactions.map(r => [`<a href="#" class="item-link">${shortAddr(r.hash)}</a>`, `<span class="reward-badge claimed">${r.direction}</span>`, escapeHtml(r.amount), '2026-11-23']), ['is-lead', 'is-tag', '', 'is-end']);
    doc.getElementById('wallet-apr-periods').innerHTML = ['7D', '30D', '90D', 'All'].map((l, i) => `<button type="button" class="reward-filter-btn${i === 1 ? ' active' : ''}">${l}</button>`).join('');
    doc.getElementById('wallet-apr-body').innerHTML = '<p class="wallet-earnings"><strong>Average APR, 30d: 17.42%</strong>. 41.2000 PDEX in 28 payouts on 1,150.0000 PDEX bonded.</p>';
    const proxyEl = doc.getElementById('wallet-proxy-list');
    sections.paintProxies(proxyEl, { address: ME, isOwn: true, payload: { proxies: SEC_PROXIES, deposit: 5.02, freshness: data.freshness }, ctx: {} });
    const say = async (domain, state, info = {}) => { for (const x of subs) if (x.domains.includes(domain) && typeof x.o.state === 'function') x.o.state(state, { block: SEC_BLOCK, domains: [domain], gaveUp: state === 'could-not-refresh' ? [domain] : [], ...info }); await tick(5); };
    const t1 = async () => { for (const t of timers.filter(x => x.live && x.ms === REFRESH_UI.showDelayMs)) { t.live = false; t.f(); } await tick(5); };
    const qa = (sel) => Array.from(doc.querySelectorAll(sel));
    const w = { window, doc, qa, q: (sel) => doc.querySelector(sel), visible: (x) => !!x && !x.closest('[hidden]'), d: { account: { status: 'connected', address: ME } },
        sections, store, proxyEl, say, t1, serve: (p) => { next = p; }, data: () => data };
    if (steps) await steps(w);
    return w;
}
const SECTIONS_SCENES = [
    // Each tab as it opens (sprint 11 spec 4.1, 6.3; tabs spec 2026-12-23, section 3), also drawn at 320: Activity with Recent
    // Transactions stacked on a phone, then Overview and Security (Multisig: the advanced and multisig scenes below).
    { id: 'default', primary: 1, need: '#wallet-recent-tx-table table.data-table.is-stacked', widths: [1280, 375, 320], build: () => sectionsWorld({ tab: 'activity' }) },
    { id: 'overview', primary: 1, need: '#wallet-apr-body .wallet-earnings', widths: [1280, 375, 320], build: () => sectionsWorld({}) },
    { id: 'security', primary: 1, need: '#proxy-add-submit', widths: [1280, 375, 320], build: () => sectionsWorld({ tab: 'security' }) },
    // A send of 120 PDEX in block #4,210,377: the chain read has it (Total Balance, washed), the transactions index not yet.
    { id: 'send-included', primary: 1, need: '#wsec-recent-tx .list-header .ui-chip.is-wait', build: () => sectionsWorld({ tab: 'activity', steps: async (w) => {
        const was = w.data();
        w.serve({ ...was, balance: { ...was.balance, free: 984.53, total: 2134.53, transferable: 983.53, transferableAllowDeath: 984.53 },
            freshness: { v: 1, chainHead: SEC_BLOCK, indexed: { chain: SEC_BLOCK, rewards: SEC_BLOCK - 10, tx: SEC_BLOCK - 10 }, pending: [] } });
        await w.sections.refresh(ME);
        await w.say('tx.recent', 'updating');
        await w.t1();
    } }) },
    // The proxy P1 removed in block #4,210,377: its row holds "Removed in block #N" (T3) while the server still lists it.
    { id: 'proxy-removed', primary: 1, need: '#wallet-proxy-list .ui-chip.is-positive', build: () => sectionsWorld({ tab: 'security', steps: async (w) => {
        w.store.add([{ account: ME, domain: 'proxies', op: 'remove', key: `${P1}:Staking:0`, block: SEC_BLOCK, txHash: '0x' + '12'.repeat(32) }]);
        w.sections.paintProxies(w.proxyEl, { address: ME, isOwn: true, payload: { proxies: SEC_PROXIES, deposit: 5.02, freshness: w.data().freshness }, ctx: { reason: 'inBlock', block: SEC_BLOCK } });
        await tick(5);
    } }) },
    // A payout and a send in a block, both indexes behind for longer than T1.
    { id: 'updating', primary: 1, need: '#wallet-claimed-label .ui-chip.is-bare', build: () => sectionsWorld({ tab: 'activity', steps: async (w) => {
        await w.say('tx.recent', 'updating'); await w.say('rewards.claimed', 'updating'); await w.t1();
    } }) },
    // The same, past the 180 s deadline: the core gave up on both indexes.
    { id: 'could-not-refresh', primary: 1, need: '#wsec-recent-tx > .ui-panel.is-warn.is-line', build: () => sectionsWorld({ tab: 'activity', steps: async (w) => {
        await w.say('tx.recent', 'updating'); await w.say('rewards.claimed', 'updating'); await w.t1();
        await w.say('tx.recent', 'could-not-refresh'); await w.say('rewards.claimed', 'could-not-refresh');
    } }) }
].map(s => ({ widths: [1280, 375], ...s, connected: ME }));
// The wallet page's rules (spec 2026-11-25 T8): one visible primary (Send), none in the two cards; no gradient and no
// colour, background or border written in markup in the cards or the head; no .staking-download-btn anywhere on the page.
const INLINE_COLOUR = /(^|;)\s*(color|background|border)/i;
function checkWalletPageRules(w, err) {
    for (const slot of ['#wallet-multisig-slot', '#wallet-multisig-tools', '#wallet-advanced-section']) {
        const el = w.q(slot);
        if (!el) { err.push(`no ${slot}`); continue; }
        if (el.querySelector('.validate-primary, .wallet-action-btn.primary')) err.push(`a primary inside ${slot}`);
        for (const x of Array.from(el.querySelectorAll('[style]'))) if (/gradient/.test(x.getAttribute('style')) || INLINE_COLOUR.test(x.getAttribute('style'))) err.push(`a colour written in markup inside ${slot}: ${x.outerHTML.slice(0, 80)}`);
    }
    const head = w.q('#wsec-head');
    if (head) for (const x of Array.from(head.querySelectorAll('[style]'))) if (INLINE_COLOUR.test(x.getAttribute('style'))) err.push(`a colour written in markup in the head: ${x.outerHTML.slice(0, 80)}`);
    const legacy = w.qa('.staking-download-btn').length;
    if (legacy) err.push(`${legacy} .staking-download-btn on the page`);
}
function checkSectionsScene(w, s, err) {
    if (!w.doc.querySelector('aside.sidebar .nav-item.active#nav-my-account')) err.push('no active #nav-my-account in the sidebar');
    for (const id of ['wsec-head', 'wsec-summary', 'wsec-recent-tx', 'wsec-rewards', 'wallet-apr-card']) if (!w.doc.getElementById(id)) err.push(`no #${id}: not the real frame`);
    const n = w.qa('.wallet-action-btn.primary').filter(w.visible).length;
    if (n !== s.primary) err.push(`${n} primary actions visible, the spec table wants ${s.primary}`);
    for (const n of [].concat(s.need || [])) if (w.qa(n).filter(w.visible).length < 1) err.push(`no visible ${n}`);
    checkWalletPageRules(w, err);
    // U14: one accent per card
    for (const c of ['#wsec-recent-tx', '#wsec-rewards', '#wallet-apr-card']) if (w.q(`${c} .list-header .ui-chip`) && w.q(`${c} > .ui-panel`)) err.push(`${c}: a chip and a line at once`);
}

// ── the Multisig wallets card and the Advanced card (spec 2026-11-25-multisig-and-advanced-cards.md, T8) ──
// The real multisig card is mounted on the frame's slot with a stand-in search (what lib/multisig-discovery.js answers).
const MS_TEAM = () => normalizeMultisig({ signers: [ME, P1, P2], threshold: 2, name: 'Team wallet' });
const MS_TREASURY = () => normalizeMultisig({ signers: [ME, P1, P3], threshold: 2, name: 'Treasury' });
async function advancedWorld({ discover = async () => ({ wallets: [], scannedEvents: 412 }), steps = null } = {}) {
    return sectionsWorld({ tab: 'multisig', steps: async (w) => {
        const api = {};   // one node handle for the card's life (the card ignores a search answered for another one)
        const ui = createMultisigUI({ store: { list: () => [], find: () => null, save: (v) => v }, storage: {}, api: () => api, accounts: async () => [], selected: () => ME, select() {},
            submit: async () => {}, refresh() {}, fetchJson: async () => ({}), discover });
        ui.mountAccounts(w.q('#wallet-multisig-slot'), { address: ME });
        await tick(5);
        if (steps) await steps(w);
        await tick(5);
    } });
}
const ADVANCED_SCENES = [
    { id: 'advanced-default', need: ['#multisig-calc-go.ui-action'], scroll: '#wallet-multisig-tools', build: () => advancedWorld() },
    { id: 'advanced-derived', need: ['#multisig-result .ui-panel.is-ok [data-address]'], scroll: '#wallet-multisig-tools', build: () => advancedWorld({ steps: async (w) => {
        w.q('#multisig-signers').value = [ME, P1, P2].join('\n'); w.q('#multisig-threshold').value = '2'; w.q('#multisig-calc-go').click();
    } }) },
    { id: 'advanced-invalid', need: ['#multisig-signers[aria-invalid="true"]', '#multisig-signers-error .bx-error-circle'], scroll: '#wallet-multisig-tools', build: () => advancedWorld({ steps: async (w) => {
        w.q('#multisig-signers').value = ME; w.q('#multisig-calc-go').click();
    } }) },
    { id: 'multisig-discovering', need: ['.multisig-discover[disabled]', '.multisig-discovery-status .bx-spin'], scroll: '#wallet-multisig-slot', build: () => advancedWorld({ discover: () => new Promise(() => {}) }) },
    { id: 'multisig-found', need: ['.multisig-saved-list [data-multisig]', '.multisig-discovery-status.is-ok'], scroll: '#wallet-multisig-slot', build: () => advancedWorld({ discover: async () => ({ wallets: [MS_TEAM(), MS_TREASURY()], scannedEvents: 412 }) }) },
    { id: 'multisig-none', need: ['.multisig-discovery-status.is-info'], scroll: '#wallet-multisig-slot', build: () => advancedWorld() },
    { id: 'multisig-failed', need: ['.multisig-discovery-status.ui-panel.is-warn:not(.is-line)', '.multisig-discover:not([disabled])'], scroll: '#wallet-multisig-slot',
        build: () => advancedWorld({ discover: async () => { throw Object.assign(new Error('timed out'), { code: 'timeout' }); } }) }
].map(s => ({ ...s, primary: 1, connected: ME, widths: [1280, 375] }));
function checkAdvancedScene(w, s, err) {
    checkSectionsScene(w, s, err);
    if (!w.q('#wallet-multisig-tools .wallet-advanced')) err.push('not the real Multisig tools card');
    if (!w.q('#wallet-multisig-slot .multisig-panel')) err.push('not the real Multisig wallets card');
    if (s.id === 'multisig-found' && w.qa('.multisig-saved-list [data-multisig]').length !== 2) err.push('the found scene does not list two wallets');
}

// ── heads: the page head and tabs of Treasury, Council, Democracy, Active Validators and the Account details
// (plan 2026-11-25-page-header-alignment.md section 5.3). The page is the REAL script.js and index.html (test/helpers/full-page.js,
// one child process per scene, the rendered shell read back), with the REAL stylesheet. Only the chain read behind "Propose a spend"
// is told: the REAL lib/treasury-spend-view.js is mounted on the page's own slot with the seats the scene names.
const HEADS_RUNNER = fileURLToPath(new URL('../test/helpers/full-page.js', import.meta.url));
const HEADS_SETTLE = { setScroll: 0, wait: 150 };
const headsApi = {
    treasury: { '/api/treasury': { proposals: [], approvals: [], allProposals: Array.from({ length: 83 }, (_, i) => ({ index: i, status: 'awarded', value: '0', proposer: ME, beneficiary: P1 })), spendableFunds: 1250, proposalCount: 87, status: 'Synced' } },
    democracy: (status) => ({ '/api/democracy': { referenda: [], publicProposals: [], referendumCount: 1, status, currentBlock: 100, launchPeriod: 50 } }),
    council: { '/api/council': { members: [], runnersUp: [], candidates: [], motions: [], desiredMembers: 3, termDuration: 100, blocksRemaining: 50, pallet: 'elections', collectivePallet: 'council' },
        '/api/technical-committee': { members: [], motions: [], proposalCount: 0, collectivePallet: 'technicalCommittee' } },
    account: { '/api/account/': { account: ME, display: 'Unknown', balanceTotal: 1250.5, balanceFree: 1000, balanceReserved: 0, balanceFrozen: 250.5, roles: 'none', rank: '0', transactions: [], events: [], status: 'Synced' } }
};
async function headsWorld({ path, api, seed = {}, steps = [], seats = undefined, after = null }) {
    const out = execFileSync(process.execPath, [HEADS_RUNNER, JSON.stringify({ path, api, seed, steps: [HEADS_SETTLE, ...steps], dumpHtml: true })], { encoding: 'utf8', maxBuffer: 1 << 26 });
    const line = out.split('\n').find(l => l.startsWith('RESULT '));
    if (!line) throw new Error(`the page ${path} did not report`);
    const r = JSON.parse(line.slice(7));
    if (r.errors && r.errors.length) throw new Error(`the page ${path} threw: ${r.errors[0]}`);
    const window = new Window({ url: 'https://explorer.test/' + path });
    const doc = window.document;
    doc.body.innerHTML = r.appHtml;
    for (const img of doc.querySelectorAll('img[src="logo.png"]')) img.setAttribute('src', logoUri);
    const qa = (sel) => Array.from(doc.querySelectorAll(sel));
    // Drawn: not [hidden] and not inside a closed dialog (display: none), so the closed signing dialogs every page carries
    // (sprint 11 WP1 rows 4 and 7: .validate-primary.is-solid) are not counted as the page's primary.
    const visible = (el) => { if (!el || el.closest('[hidden]')) return false; for (let e = el; e && e.nodeType === 1; e = e.parentElement) if (/display:\s*none/.test(e.getAttribute('style') || '')) return false; return true; };
    const w = { window, doc, qa, q: (sel) => doc.querySelector(sel), visible };
    if (seats) {
        // The page's own action slot, told what the chain says: the real part draws every state.
        const slot = w.q('#treasury-spend-action');
        const api = seats.noApi ? null : { registry: { chainDecimals: [12] } };
        const ui = createSpendMotionUI({ api: () => api, selected: () => seats.selected, isMultisig: () => false, submit: async () => {}, connectPrompt: () => '', document: doc,
            motion: { readSeats: seats.pending ? () => new Promise(() => {}) : async () => ({ pallet: 'council', members: seats.members }), readHead: async () => 1000, build: () => ({}), decode: () => ({}) } });
        ui.mount(slot);
        await tick(5); await tick(5);
    }
    if (after) after(w);
    return w;
}
const HEADS_SCENES = [
    { id: 'treasury-header', connected: ME, widths: [1280, 1000, 375], build: () => headsWorld({ path: 'treasury', api: headsApi.treasury, seats: { selected: ME, members: [P1, P2, P3] } }) },
    { id: 'treasury-header-no-wallet', build: () => headsWorld({ path: 'treasury', api: headsApi.treasury, seats: { selected: null, members: [] } }) },
    { id: 'treasury-header-member', connected: ME, build: () => headsWorld({ path: 'treasury', api: headsApi.treasury, seats: { selected: ME, members: [ME, P1, P2] } }) },
    { id: 'treasury-header-spends-tab', connected: ME, build: () => headsWorld({ path: 'treasury', api: headsApi.treasury, steps: [{ click: '[data-treastab="spends"]' }], seats: { selected: ME, members: [P1, P2, P3] } }) },
    { id: 'treasury-tabs-hover', connected: ME, build: () => headsWorld({ path: 'treasury', api: headsApi.treasury, seats: { selected: ME, members: [P1, P2, P3] },
        after: (w) => { w.q('[data-treastab="spends"]').classList.add('pv-hover'); w.q('[data-treastab="history"]').classList.add('pv-focus'); } }) },
    // Q3 (sprint 11 5.1 row 16): the Council page's Vote is its one primary, the gradient.
    { id: 'council-header', connected: ME, primary: 1, build: () => headsWorld({ path: 'council', api: headsApi.council }) },
    { id: 'council-header-motions', connected: ME, primary: 1, build: () => headsWorld({ path: 'council', api: headsApi.council, steps: [{ click: '[data-tab="council-motions"]' }] }) },
    { id: 'democracy-header', build: () => headsWorld({ path: 'democracy', api: headsApi.democracy('Synced') }) },
    { id: 'democracy-header-referenda', build: () => headsWorld({ path: 'democracy', api: headsApi.democracy('Syncing'), steps: [{ click: '[data-demtab="referenda"]' }] }) },
    { id: 'validators-header', build: () => headsWorld({ path: 'validators', api: {}, seed: { pdex_validate_enabled: '1' } }) },
    { id: 'account-tabs', build: () => headsWorld({ path: 'account/' + ME, api: headsApi.account }) }
].map(s => ({ primary: 0, widths: [1280, 375], ...s }));
function checkHeadsScene(w, s, err) {
    const shown = w.qa('.page-section').filter(p => p.style.display && p.style.display !== 'none');
    if (shown.length !== 1) err.push(`${shown.length} pages on screen, the scene wants 1`);
    const page = shown[0] || w.doc;
    const heads = Array.from(page.querySelectorAll('.list-header')).filter(h => h.classList.contains('ui-page-head'));
    // The Account details head (title and close control) is one row and is not part of this change; its tab row is.
    if (heads.length < 1 && s.id !== 'account-tabs') err.push('the page head is not .list-header.ui-page-head');
    for (const h of heads) if (h.querySelector('[style]')) err.push('a style attribute inside the head: ' + h.querySelector('[style]').outerHTML.slice(0, 80));
    for (const row of Array.from(page.querySelectorAll('.account-tabs'))) {
        if (/margin|padding/.test(row.getAttribute('style') || '')) err.push('inline spacing on a tab row');
        const n = row.querySelectorAll('.account-tab.active').length;
        if (row.querySelector('.account-tab') && n !== 1) err.push(`${n} selected tabs in a tab row`);
    }
    if (w.qa('.validate-primary').filter(w.visible).length > s.primary) err.push('a .validate-primary in a head scene');
    if (w.qa(PAGE_PRIMARY_SELECTOR).filter(w.visible).length !== s.primary) err.push('the scene wants ' + s.primary + ' primary actions');
    if (s.id === 'treasury-tabs-hover' && !(w.q('[data-treastab="spends"].pv-hover') && w.q('[data-treastab="history"].pv-focus'))) err.push('the pointer is not on Spends or the focus not on History');
    if (s.id.startsWith('treasury-header') && !w.q('#treasury-spend-action .ui-action')) err.push('no .ui-action in the Treasury actions row');
    // The CEO report: a hovered inactive tab must keep the colour of the others (the cascade, as the file draws it).
    if (s.id === 'treasury-tabs-hover') {
        const doc = new Window().document;
        doc.head.innerHTML = `<style>${STYLES_PV}</style>`;
        doc.body.innerHTML = w.q('#treasury-content .account-tabs').outerHTML;
        const win = doc.defaultView;
        const colours = Array.from(doc.querySelectorAll('.account-tab:not(.active)')).map(t => win.getComputedStyle(t).color);
        if (new Set(colours).size !== 1) err.push('an inactive tab differs from the other inactive tabs: ' + colours.join(' '));
    }
}

// ── site: the pages and modals of the sprint 11 site sweep, WP1 (cto-team/plans/2026-11-26-sprint11-site-sweep.md,
// section 6.3): the REAL page (index.html and script.js through test/helpers/full-page.js), opened by clicks where the page
// opens a view itself, and the REAL lib views mounted where a view needs a chain. Files site-<scene>-<width>.html.
const SITE_ME = vaddr(31);
const SITE_WALLET = { pdex_wallet_address: SITE_ME, pdex_wallet_source: 'polkadot-js', pdex_tour_seen_v1: '1' };
const SITE_LABELS = { labels: [{ signer: P1, label: 'Exchange wallet', score: 2, viewerVote: 0, reportCount: 0, vetoed: false, createdAt: 1700000000000 }] };
const SITE_COUNCIL = { ...headsApi.council, '/api/council': { ...headsApi.council['/api/council'], members: [{ address: P1, name: 'Alpha', stake: 1200 }], runnersUp: [{ address: P2, name: 'Unknown', stake: 640 }], candidates: [{ address: P3, name: 'Gamma', stake: 0 }] } };
const SITE_REF = { '/api/democracy': { referenda: [{ refIndex: 7, index: 7, status: 'Ongoing', ayes: 1200, nays: 300, turnout: 1500, tallyKnown: 1, end: 400, title: 'Raise the treasury burn' }], publicProposals: [], referendumCount: 8, status: 'Synced', currentBlock: 100, launchPeriod: 50 } };
const SITE_REWARDS = { '/api/staking-rewards/': { address: SITE_ME, identity: 'Alice', summary: { claimedTotal: 12.5, unclaimedTotal: 0, totalRewards: 12.5 }, index: { backfillComplete: true },
    claimed: [{ era: 100, validator: P1, amount: 1.25, blockNumber: 10, timestamp: 1700000000000, claimed: true }, { era: 101, validator: P2, amount: 1.5, blockNumber: 20, timestamp: 1700086400000, claimed: true }], unclaimed: [] } };
const SITE_SEEN = { pdex_tour_seen_v1: '1' };
const SITE_H = '0x' + 'ab'.repeat(32), SITE_NOW = 1790000000000;
const SITE_BLOCKS = { '/api/blocks': { status: 'Synced', blocks: [{ number: 100, hash: SITE_H, timestamp: SITE_NOW, authorAddress: P1, authorName: 'Alpha', extrinsicsCount: 2, eventsCount: 5 }, { number: 99, hash: '0x' + 'cd'.repeat(32), timestamp: SITE_NOW, authorAddress: P2, authorName: '', extrinsicsCount: 1, eventsCount: 3 }] } };
const SITE_SEARCH = { ...SITE_BLOCKS, '/api/transactions': { status: 'Synced', transactions: [] }, '/api/events': { status: 'Synced', events: [] } };
const SITE_VALIDATOR = { '/api/validator/': { address: P1, controller: P2, identity: 'Alpha', history: [{ era: 1, commission: 60, stake: 1000000, timestamp: SITE_NOW }, { era: 2, commission: 5, stake: 1000000, timestamp: SITE_NOW }],
    triggers: [{ era: 1, prevCommission: 5, newCommission: 60, timestamp: SITE_NOW }], nominators: [],
    scorecard: { totalEras: 30, activeEras: 10, activeEraRate: 0.3, avgCommission: 5, minCommission: 1, maxCommission: 60, commissionSpikeCount: 2, estimatedNominatorApy: 10 } } };
const SITE_ANALYTICS = { '/api/analytics/snapshot': { lastSync: SITE_NOW, indexedBlocks: 10, indexedTransactions: 5, validatorCount: 3, totalValidators: 4, nominatorCount: 5, totalNominators: 6, activeEra: 9, totalStaked: 100, totalIssuance: 1000, stakingRatio: 0.1, countsReady: true },
    '/api/analytics/timeseries': { series: { txCount: [], txVolume: [], activeAddresses: [], blocks: [], avgExtrinsics: [], treasuryAwarded: [] } } };
const siteShow = (w, sel, display = 'flex') => { const el = w.q(sel); if (el) el.style.display = display; };
const siteWorld = (o) => headsWorld({ seed: SITE_WALLET, ...o });
const SITE_SCENES = [
    { id: 'modal-withdraw-candidacy', connected: SITE_ME, build: async () => {
        const w = await siteWorld({ path: 'council', api: SITE_COUNCIL });
        const chain = { tx: {}, query: { elections: { members() {}, runnersUp() {}, candidates() {} } }, rpc: { chain: { getBlockHash: async () => '0x' + '22'.repeat(32) } },
            at: async () => ({ query: { elections: { members: async () => [], runnersUp: async () => [], candidates: async () => [[P1, 10], [SITE_ME, 10]] } } }) };
        const ui = createCouncilCandidacyUI({ api: () => chain, selected: () => SITE_ME, isMultisig: () => false, document: w.doc, submit: async () => {}, refresh: () => {}, connectPrompt: () => '' });
        await ui.open(); await tick(10);
        return w;
    } },
    { id: 'modal-propose-spend-review', connected: SITE_ME, build: async () => {
        const w = await siteWorld({ path: 'treasury', api: headsApi.treasury });
        const api = await stakeApi();
        const ui = createSpendMotionUI({ api: () => api, selected: () => SITE_ME, isMultisig: () => false, submit: async () => {}, connectPrompt: () => '', document: w.doc,
            motion: { readSeats: async () => ({ pallet: 'council', members: [SITE_ME, P1, P2, P3, THEM] }), readHead: async () => 1000, build: buildSpendMotion, decode: decodeSpendMotion } });
        await ui.open(); await tick(10);
        w.q('#treasury-spend-beneficiary').value = THEM;
        w.q('#treasury-spend-amount').value = '1500';
        w.q('#treasury-spend-check').click(); await tick(20); await tick(20);
        return w;
    } },
    { id: 'modal-referendum-vote-aye', connected: SITE_ME, build: () => siteWorld({ path: 'democracy', api: SITE_REF, steps: [{ click: '[data-demtab="referenda"]' }, { click: '.referendum-vote-trigger[data-side="aye"]' }] }) },
    { id: 'modal-council-vote', connected: SITE_ME, build: () => siteWorld({ path: 'council', api: SITE_COUNCIL, steps: [{ click: '#council-vote-btn', wait: 200 }] }) },
    { id: 'modal-candidacy', connected: SITE_ME, build: () => siteWorld({ path: 'council', api: SITE_COUNCIL, steps: [{ click: '#council-submit-candidacy-btn' }] }) },
    { id: 'email-alerts-modal', build: () => headsWorld({ path: 'democracy', api: headsApi.democracy('Synced'), seed: { pdex_tour_seen_v1: '1' }, steps: [{ click: '[data-email-subscribe="democracy"]' }] }) },
    { id: 'storage-notice', build: () => headsWorld({ path: '', api: {}, seed: { pdex_tour_seen_v1: '1' }, after: (w) => {
        const html = rd('index.html');
        const a = html.indexOf('<div id="storage-notice-banner"');
        const b = html.indexOf('<div id="tx-status-zone"', a);
        w.q('.app-container').insertAdjacentHTML('beforeend', html.slice(a, b));
        siteShow(w, '#storage-notice-banner', 'block');
    } }) },
    { id: 'rewards-result', build: () => headsWorld({ path: 'staking-rewards/' + SITE_ME, api: SITE_REWARDS, seed: { pdex_tour_seen_v1: '1' } }) },
    { id: 'chain-state-result', build: () => headsWorld({ path: 'chain-state', api: {}, seed: { pdex_tour_seen_v1: '1' }, after: (w) => { const x = w.q('#cs-export'); if (x) x.hidden = false; } }) },
    { id: 'discussions-failed', build: () => headsWorld({ path: 'discussions', api: { '/api/discussions': { error: 'Request failed (503)' } }, seed: { pdex_tour_seen_v1: '1' } }) },
    { id: 'democracy-failed', build: () => headsWorld({ path: 'democracy', api: { '/api/democracy': { error: 'Request failed (503)' } }, seed: { pdex_tour_seen_v1: '1' } }) },
    { id: 'treasury-failed', build: () => headsWorld({ path: 'treasury', api: { '/api/treasury': { error: 'Request failed (503)' } }, seed: { pdex_tour_seen_v1: '1' } }) },
    { id: 'account-labels-signed-out', connected: SITE_ME, build: () => siteWorld({ path: 'account/' + SITE_ME, api: { ...headsApi.account, '/api/labels/': SITE_LABELS }, steps: [{ wait: 300 }] }) },
    { id: 'watchlist-items', build: () => headsWorld({ path: 'watchlist', api: {}, seed: { pdex_tour_seen_v1: '1', pdex_watchlist_v1: JSON.stringify({ ['address:' + SITE_ME]: { kind: 'address', id: SITE_ME, label: 'Alice', addedAt: 1700000000000 }, ['validator:' + P1]: { kind: 'validator', id: P1, label: 'Validator A', addedAt: 1700000500000 } }) } }) },
    { id: 'tx-not-found', build: () => headsWorld({ path: 'tx/123/' + SITE_H, api: { '/api/extrinsic/': { __status: 404, error: 'Extrinsic not found in block' } }, seed: { pdex_tour_seen_v1: '1' } }) },
    // WP3 (spec 6.3): the rest of the site set, the REAL page each time.
    { id: 'validators-syncing', build: () => headsWorld({ path: 'validators', api: { '/api/validators': { status: 'Syncing', validators: [] } }, seed: SITE_SEEN }) },
    { id: 'transactions-failed', build: () => headsWorld({ path: 'transactions', api: { '/api/transactions': { __throw: true } }, seed: SITE_SEEN }) },
    { id: 'blocks-loaded', build: () => headsWorld({ path: 'blocks', api: SITE_BLOCKS, seed: SITE_SEEN }) },
    { id: 'search-nothing-found', build: () => headsWorld({ path: 'search', api: SITE_SEARCH, seed: SITE_SEEN, steps: [{ type: '#inline-search-input', value: 'zzzz' }, { click: '#inline-search-submit-btn' }] }) },
    { id: 'search-deep-failed', build: () => headsWorld({ path: 'search', api: { ...SITE_SEARCH, '/api/search/': { __status: 500, error: 'upstream down' } }, seed: SITE_SEEN,
        steps: [{ type: '#inline-search-input', value: '12345' }, { click: '#inline-search-submit-btn' }, { click: '#deep-search-btn' }, { wait: 50 }] }) },
    { id: 'account-summary', connected: SITE_ME, build: () => siteWorld({ path: 'account/' + SITE_ME, api: { ...headsApi.account, '/api/labels/': SITE_LABELS }, steps: [{ wait: 300 }] }) },
    { id: 'tx-found', build: () => headsWorld({ path: 'tx/100/' + SITE_H, api: { '/api/extrinsic/': { hash: SITE_H, block: 100, correctedFrom: 98, event: 'balances.transfer', from: P1, to: SITE_ME, status: 'success', time: SITE_NOW, extrinsic: {}, events: [], eventTrees: [{ section: 'balances', method: 'Transfer', args: [['from', { k: 'acct', v: P1 }], ['to', { k: 'acct', v: SITE_ME }], ['amount', { k: 'num', v: '1000000000000' }]].map(([name, node]) => ({ name, type: '', node })) }, { section: 'system', method: 'ExtrinsicSuccess', args: [] }], call: { section: 'balances', method: 'transferKeepAlive', args: [['dest', { k: 'acct', v: SITE_ME }], ['value', { k: 'num', v: '1000000000000' }]].map(([name, node]) => ({ name, type: '', node })) } } }, seed: SITE_SEEN }) },
    { id: 'validator-commission-alert', build: () => headsWorld({ path: 'validator/' + P1, api: SITE_VALIDATOR, seed: SITE_SEEN }) },
    { id: 'rewards-empty', build: () => headsWorld({ path: 'staking-rewards/' + SITE_ME, api: { '/api/staking-rewards/': { ...SITE_REWARDS['/api/staking-rewards/'], summary: { claimedTotal: 0, unclaimedTotal: 0, totalRewards: 0 }, claimed: [] } }, seed: SITE_SEEN }) },
    { id: 'thread-composer', connected: SITE_ME, build: () => siteWorld({ path: 'discussions/7', api: { '/api/discussions/7': { thread: { id: 7, kind: 'referendum', title: 'Raise the treasury burn', status: 'open' }, posts: [] } } }) },
    { id: 'analytics', build: () => headsWorld({ path: 'analytics', api: SITE_ANALYTICS, seed: SITE_SEEN }) },
    { id: 'watchlist-empty', build: () => headsWorld({ path: 'watchlist', api: {}, seed: SITE_SEEN }) },
    { id: 'cookies', build: () => headsWorld({ path: 'cookies', api: {}, seed: SITE_SEEN }) },
    { id: 'tour-first-slide', build: () => headsWorld({ path: '?tour=1', api: {}, seed: {}, steps: [{ wait: 1000 }] }) },
    // WP3b (spec 6.3, Q3): the top bar with no wallet, the Send dialog, the Council page head.
    { id: 'topbar-no-wallet', build: () => headsWorld({ path: '', api: {}, seed: SITE_SEEN }) },
    { id: 'modal-send', connected: SITE_ME, build: () => siteWorld({ path: '', api: {}, after: (w) => siteShow(w, '#send-modal') }) },
    { id: 'council-head', connected: SITE_ME, build: () => siteWorld({ path: 'council', api: SITE_COUNCIL }) }
].map(s => ({ widths: [1280, 375], ...s }));
// The part each scene shows (spec 6.3): no legacy class anywhere; at most one primary drawn; the focus drawn, with no
// colour, background or border written in markup inside it (the rest of a page is WP2 and WP3).
const SITE_FOCUS = { 'modal-withdraw-candidacy': '#council-withdraw-modal', 'modal-propose-spend-review': '#treasury-spend-modal', 'modal-referendum-vote-aye': '#referendum-vote-modal',
    'modal-council-vote': '#council-vote-modal', 'modal-candidacy': '#council-candidacy-modal', 'email-alerts-modal': '#email-subscribe-modal', 'storage-notice': '#storage-notice-dismiss',
    'rewards-result': '.staking-toolbar-actions', 'chain-state-result': '#cs-export', 'discussions-failed': '#discussions-content', 'democracy-failed': '#democracy-content',
    'treasury-failed': '#treasury-content', 'account-labels-signed-out': '#account-label-signin', 'watchlist-items': '#watchlist-clear-all', 'tx-not-found': '#tx-recover-btn',
    'validators-syncing': '#validators-table', 'transactions-failed': '#full-transactions-table', 'blocks-loaded': '#full-blocks-table', 'search-nothing-found': '#search-results-container',
    'search-deep-failed': '#search-results-container', 'account-summary': '#account-details-container', 'tx-found': '#tx-details-container', 'validator-commission-alert': '#validator-details-container',
    'rewards-empty': '#staking-rewards-results', 'thread-composer': '#discussions-content', 'analytics': '.page-section[data-page="analytics"]', 'watchlist-empty': '.page-section[data-page="watchlist"]',
    'cookies': '.page-section[data-page="cookies"]', 'tour-first-slide': '#onboarding-tour-modal', 'topbar-no-wallet': 'header.topbar', 'modal-send': '#send-modal', 'council-head': '.council-page-header' };
const siteDrawn = (el) => { for (let e = el; e && e.nodeType === 1; e = e.parentElement) { if (e.hasAttribute('hidden') || /display:\s*none/.test(e.getAttribute('style') || '')) return false; } return true; };
const SITE_COLOUR = /(^|;)\s*(color|background(-color|-image)?|border(?!-radius)(-[a-z]+)*)\s*:/i;
function checkSiteScene(w, s, err) {
    if (w.qa('.staking-download-btn').length) err.push(`${w.qa('.staking-download-btn').length} .staking-download-btn on the page`);
    // A dialog is its own view (spec 1.0): with one open, its primaries are counted, not the page's behind it.
    const view = w.qa('.modal').filter(siteDrawn).pop() || w.doc;
    const prim = Array.from(view.querySelectorAll('.validate-primary, .wallet-option-row.is-primary, .modal-submit-btn')).filter(siteDrawn);
    if (prim.length > 1) err.push(`${prim.length} primaries drawn: ${prim.map(e => e.id || e.className).join(', ')}`);
    const focus = w.q(SITE_FOCUS[s.id]);
    if (!focus || !siteDrawn(focus)) { err.push(`${SITE_FOCUS[s.id]} is not drawn`); return; }
    for (const e of [focus, ...focus.querySelectorAll('[style]')]) if (e.hasAttribute('style') && SITE_COLOUR.test(';' + e.getAttribute('style'))) err.push(`a colour written in markup: <${e.tagName.toLowerCase()} style="${e.getAttribute('style').slice(0, 60)}">`);
}

// ── S12 B (cto-team/plans/2026-11-27-nominate-more-and-my-stashes.md, section 8): "Add or change validators" and the search ──
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const EDIT = { intent: 'validators' };
const STAKER8 = [1, 2, 3, 4, 5, 7, 8, 9];
const NAMED = () => slist({ 2: { name: 'Northwind One' }, 4: { name: 'Northwind Two' }, 6: { name: 'Northwind Three' }, 20: {} });
const WAITING_T = () => [...slist(), STAKE_T()];
const WAITING_NAMED = () => [...slist(), STAKE_T({ name: 'Harbour Light' })];
const BLOCKED_D = () => slist({ 4: { blocked: true, name: 'Stone Bridge' } });
// My Account's "Your validators" card for the owner on a healthy set: the real renderNominationStatus.
async function nominateCardWorld() {
    const window = new Window({ url: 'https://explorer.test/wallet' });
    const doc = window.document;
    doc.body.innerHTML = shellHtml('wallet', '#nav-my-account');
    const targets = STAKER8.map(n => ({ address: vaddr(40 + n), name: `Validator ${String.fromCharCode(64 + n)}`, state: 'active', label: 'Active this era', flags: [], notes: [] }));
    const model = { address: ME, nominating: true, activeEra: 1884, targets, banners: [], earning: true, offline: { source: 'imOnline' } };
    doc.querySelector('#wallet-dashboard').innerHTML = `<div class="list-container glass"><div class="list-header"><h2><i class='bx bx-wallet'></i> My Account</h2></div></div>`
        + renderNominationStatus(model, { helpIcon, canChange: true, quota: 16 });
    const qa = (sel) => Array.from(doc.querySelectorAll(sel));
    return { window, doc, qa, q: (sel) => doc.querySelector(sel), visible: (x) => !!x && !x.closest('[hidden]'), d: { account: { status: 'connected', address: ME } } };
}
const NOMINATE_SCENES = [
    { id: 'nominate-card-entry', primary: 0, page: true, need: '[data-nom-action="edit"]', build: () => nominateCardWorld() },
    { id: 'nominate-simple-entry', primary: 1, need: '#stake-simple [data-stake-action="edit"][data-sc="SC-35"]', build: () => stakeWorld({ data: sstaker(STAKER8) }) },
    { id: 'nominate-editor-unchanged', primary: 1, need: '[data-sc="NM-14"], #stake-primary-reason', build: () => stakeWorld({ data: sstaker(STAKER8), open: EDIT }) },
    { id: 'nominate-editor-added-two', primary: 1, need: '[data-group="added"]', build: () => stakeWorld({ data: sstaker(STAKER8), open: EDIT, steps: async (w) => { w.add(10); w.add(11); await wait(5); } }) },
    { id: 'nominate-editor-keep-remove-add', primary: 1, need: '#stake-removed [data-group="removed"]', build: () => stakeWorld({ data: sstaker(STAKER8), open: EDIT, steps: async (w) => { w.removeRow(3); w.add(10); await wait(5); } }) },
    { id: 'nominate-editor-not-earning', primary: 1, need: '[data-sc="NM-15"]', build: () => stakeWorld({ data: sstaker([1, 2, 3, 20]), list: WAITING_T(), open: EDIT }) },
    { id: 'nominate-editor-full', primary: 1, need: '#stake-capacity [data-sc="SC-108"]', build: () => stakeWorld({ data: sstaker(STAKER8), open: EDIT, quota: 8 }) },
    { id: 'nominate-editor-from-banner', primary: 1, need: '[data-sc="NM-16"]', build: () => stakeWorld({ data: sstaker([1, 2, 3, 20]), list: WAITING_T(), open: { intent: 'validators', keep: [1, 2, 3].map(n => vaddr(40 + n)) } }) },
    { id: 'nominate-editor-list-failed', primary: 1, need: '#stake-validator-list [data-stake-action="retry"]', build: () => stakeWorld({ data: sstaker(STAKER8), open: EDIT, failed: true }) },
    { id: 'nominate-editor-validator-refused', primary: 1, need: '#stake-primary-reason', build: () => stakeWorld({ data: sstaker(STAKER8), open: EDIT, validating: true, steps: async (w) => { w.removeRow(9); await wait(20); } }) },
    { id: 'stake-search-matches', primary: 1, need: '#stake-search-count', build: () => stakeWorld({ data: sfirst(), list: NAMED(), view: 'advanced', typed: '250', steps: async (w) => { w.search('northwind'); await wait(450); } }) },
    { id: 'stake-search-outside-filters', primary: 1, need: '[data-sc="VS-06c"]', build: () => stakeWorld({ data: sfirst(), list: WAITING_NAMED(), view: 'advanced', typed: '250', steps: async (w) => { w.search('harbour'); await wait(450); } }) },
    { id: 'stake-search-no-match', primary: 1, need: '[data-sc="VS-07"]', build: () => stakeWorld({ data: sfirst(), view: 'advanced', typed: '250', steps: async (w) => { w.search('Southwind'); await wait(450); } }) },
    { id: 'stake-search-not-a-validator', primary: 1, need: '[data-sc="VS-08"]', build: () => stakeWorld({ data: sfirst(), view: 'advanced', typed: '250', steps: async (w) => { w.search(vaddr(99)); await wait(450); } }) },
    { id: 'stake-search-blocked-match', primary: 1, need: '#stake-validator-list [data-sc="NM-45"]', build: () => stakeWorld({ data: sfirst(), list: BLOCKED_D(), view: 'advanced', typed: '250', steps: async (w) => { w.search('stone bridge'); await wait(450); } }) },
    { id: 'stake-search-editor-kept-visible', primary: 1, need: '[data-group="kept"]', build: () => stakeWorld({ data: sstaker(STAKER8), open: EDIT, steps: async (w) => { w.removeRow(3); w.add(10); await wait(5); w.search('validator k'); await wait(450); } }) },
    // The search, reached from Simple through "Change validators" (SC-35).
    { id: 'stake-simple-find-entry', primary: 1, need: '#stake-validator-search', build: () => stakeWorld({ data: sfirst(), steps: (w) => w.q('#stake-simple [data-sc="SC-35"]').click() }) }
].map(s => ({ ...s, connected: ME, widths: STAKE_WIDTHS }));
function checkNominateScene(w, s, err) {
    if (!s.page) return checkStakeScene(w, s, err);
    if (!w.doc.querySelector('aside.sidebar .nav-item.active#nav-my-account')) err.push('no active #nav-my-account in the sidebar');
    const n = w.qa(PAGE_PRIMARY_SELECTOR).filter(w.visible).length;
    if (n !== s.primary) err.push(`${n} primary actions visible, the spec table wants ${s.primary}`);
    if (s.need && w.qa(s.need).filter(w.visible).length < 1) err.push(`no visible ${s.need}`);
}

// ── S12 C, E and F (cto-team/plans/2026-11-27-nominate-more-and-my-stashes.md, section 8): the validator page control, the
// editor opened with a pending add, and My stashes with its row actions. The REAL lib/validator-add-view.js, lib/stake-card-view.js
// and lib/stashes-view.js (with the REAL manage panel on a fake chain for the row form) in the real shell.
const S12_STATUS = (over = {}) => ({ ...validatorStatusModel(vsnap({ address: ME, ...over }), VPARAMS) });
async function validatorPageWorld(facts, account = { status: 'connected', address: ME }) {
    const window = new Window({ url: 'https://explorer.test/validator/' + P1 });
    const doc = window.document;
    doc.body.innerHTML = shellHtml('validator-details', '.nav-item[data-target="validators"]');
    doc.getElementById('validator-details-container').innerHTML = `<div class="list-header is-ruled" style="display: flex; justify-content: space-between; align-items: center;">`
        + `<h2 style="font-size: 18px;">Validator history - Harbour Light <button type="button" class="watchlist-star" aria-pressed="false" aria-label="Add to watchlist"><i class='bx bx-star'></i></button> <span id="validator-add-slot" class="validator-add"></span></h2>`
        + `<a href="#" class="close-control" aria-label="Close"><i class='bx bx-x' aria-hidden="true"></i></a></div>`
        + `<div style="padding: 20px;"><div style="margin-bottom: 15px;"><strong>Validator:</strong> Harbour Light</div><div style="margin-bottom: 15px;"><strong style="display: block; margin-bottom: 5px;">Address:</strong><span class="address-cell">${P1}</span></div></div>`;
    await mountValidatorAdd(doc.getElementById('validator-add-slot'), { validator: P1, account: () => account, same: (a, b) => a === b, esc: escapeHtml, returnTo: '/validator/' + P1, read: async () => facts, go: () => {} });
    const qa = (sel) => Array.from(doc.querySelectorAll(sel));
    return { window, doc, qa, q: (sel) => doc.querySelector(sel), visible: (x) => !!x && !x.closest('[hidden]'), d: { account } };
}
const VFACTS = (over = {}) => ({ blocked: false, bonded: true, nominating: [vaddr(41), vaddr(42)], validates: false, quota: 16, ...over });
const SA = vaddr(61), SB = vaddr(62), SC3 = vaddr(63), SD = vaddr(64), SE = vaddr(65), SF = vaddr(66);
const S12_ACCOUNTS = [{ address: ME, name: 'Harbour Main', source: 'talisman' }, { address: SA, name: 'North Stash', source: 'talisman' }, { address: SB, name: 'Savings', source: 'talisman' },
    { address: SC3, name: 'Long Term', source: 'subwallet-js' }, { address: SE, name: 'Spare', source: 'talisman' }];
const schain = (over = {}) => ({ bonded: String(500n * PDEX), unlocking: '0', validatorEntry: true, commission: 0, blocked: false, nominatorEntry: false, targets: [],
    payee: { kind: 'staked', account: '' }, payeeRead: true, nextKeys: '0x8a3f12c4d5e6f708', inSession: true, ...over });
const srow = (stash, kind, ch) => ({ stash, account: stash, via: 'own', controller: stash, failed: false, multisig: false, kind, chain: ch });
const S12_MIXED = () => [srow(ME, 'validator', schain({ bonded: String(90n * PDEX), inSession: false })), srow(SA, 'validator', schain()),
    srow(SB, 'nominator', schain({ validatorEntry: false, nominatorEntry: true, nextKeys: null, inSession: false })), srow(SC3, 'inactive', schain({ validatorEntry: false, nextKeys: null, inSession: false }))];
const S12_FOUR = () => [srow(ME, 'validator', schain({ bonded: String(90n * PDEX), inSession: false })), srow(SA, 'validator', schain()), srow(SB, 'validator', schain()), srow(SC3, 'validator', schain())];
const SPARAMS = { ...VPARAMS, minValidatorBond: String(100n * PDEX), minCommission: 0 };
// The Bond more panel reads the stash's ledger from the fake chain; the row it opens from says 90 PDEX (S12_MIXED), so the ledger agrees.
function rowManageApi() {
    const api = fakeManageApi(ME, VKEYS);
    const n = (v) => ({ toNumber: () => Number(v), toString: () => String(v), toBigInt: () => BigInt(v) });
    const base = api.query.staking.ledger;
    api.query.staking.ledger = async (...a) => { const o = await base(...a); const l = o.unwrap(); return { isSome: true, isNone: false, unwrap: () => ({ ...l, total: n(90n * PDEX), active: n(90n * PDEX) }) }; };
    return api;
}
async function stashesWorld({ rows = S12_MIXED(), active = ME, steps = null, era = { active: 1884, current: 1884 }, consts = { historyDepth: 84, sessionsPerEra: 6 }, now = null } = {}) {
    const window = new Window({ url: 'https://explorer.test/validate/stashes', width: 1280, settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
    const doc = window.document;
    doc.body.innerHTML = VALIDATE_SHELL;
    const root = doc.getElementById('validate-root');
    let act = active;
    const getActive = () => ({ status: 'connected', address: act, source: 'talisman' });
    const fetchJson = async (u) => {
        if (u === '/api/validator/params') return SPARAMS;
        let m;
        if ((m = /^\/api\/validator\/statuses\?addresses=(.*)$/.exec(u))) return { statuses: decodeURIComponent(m[1]).split(',').map(a => ({ ...S12_STATUS({ address: a, inSession: a !== ME, ledger: a === ME ? { total: String(90n * PDEX), active: String(90n * PDEX) } : undefined }), address: a })) };
        if (/staking-status/.test(u)) return { nominating: true, targets: [{ address: vaddr(41), state: 'active', flags: [], label: 'Active', notes: [] }, { address: vaddr(42), state: 'waiting', flags: [], label: 'Waiting', notes: [] }, { address: vaddr(43), state: 'active', flags: ['offline'], label: 'Active', notes: [] }], banners: [], earning: true };
        if (/staking-rewards/.test(u)) return u.includes(SA) ? { unclaimed: [{ era: 1880, amount: 12.4 }, { era: 1881, amount: 6.1 }, { era: 1882, amount: 3 }], summary: { unclaimedTotal: 21.5 } } : { unclaimed: [], summary: { unclaimedTotal: 0 } };
        if (/proxied-stashes/.test(u)) return { stashes: [] };
        throw new Error('unexpected ' + u);
    };
    const d = { account: getActive(), getActive, isSame: (a, b) => a === b, esc: escapeHtml, shortAddr, helpIcon, search: '', replaceShow() {},
        getAccounts: async () => S12_ACCOUNTS, refreshAccounts: async () => S12_ACCOUNTS, waitApi: async () => ({ fake: true }),
        readChain: async () => ({ rows: rows.map(r => ({ ...r })), era, consts }), ...(now ? { now } : {}),
        readQuota: async () => 16, readMinStake: async () => String(10n * PDEX), readFree: async () => ({}), fetchJson, isMultisig: () => false,
        select: (a) => { act = a; }, navigate() {}, copy() {}, openIntent() {}, onActiveChange: () => () => {}, setTimer: (f) => setTimeout(f, 0),
        manageDeps: () => ({ account: getActive(), getApi: () => rowManageApi(), isMultisig: () => false, revision: () => 'r1', submit: () => {}, fetchJson, esc: escapeHtml, helpIcon, shortAddr, isAddress: () => true, isSame: (a, b) => a === b, apiWaitMs: 50 }) };
    await mountStashesPage(root, d);
    await tickv(60);
    const qa = (sel) => Array.from(doc.querySelectorAll(sel));
    const w = { window, doc, root, d, qa, q: (sel) => doc.querySelector(sel), visible: (x) => !!x && !x.closest('[hidden]'),
        press: async (sel) => { doc.querySelector(sel).dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true })); await tickv(150); } };
    if (steps) await steps(w);
    return w;
}
const S12_SCENES = [
    { id: 'nominate-validator-page-add', primary: 0, page: true, need: '[data-validator-add="add"]', build: () => validatorPageWorld(VFACTS()) },
    { id: 'nominate-validator-page-stake-with', primary: 0, page: true, need: '[data-validator-add="stake"]', build: () => validatorPageWorld(VFACTS({ bonded: false, nominating: [] })) },
    { id: 'nominate-validator-page-in-list', primary: 0, page: true, need: '[data-validator-add="edit"]', build: () => validatorPageWorld(VFACTS({ nominating: [vaddr(41), P1] })) },
    { id: 'nominate-validator-page-blocked', primary: 0, page: true, need: '.validator-add .ui-chip.is-neutral', build: () => validatorPageWorld(VFACTS({ blocked: true })) },
    { id: 'nominate-validator-page-no-wallet', primary: 0, page: true, need: '[data-validator-add="connect"]', build: () => validatorPageWorld(VFACTS(), { status: 'none', address: '' }) },
    { id: 'nominate-editor-pending-add', primary: 1, need: '#stake-editor-status[data-sc="NM-43"]', build: () => stakeWorld({ data: sstaker(STAKER8), open: { intent: 'validators', add: vaddr(50) } }) },
    { id: 'nominate-editor-pending-full', primary: 1, need: '#stake-editor-status[data-sc="NM-44"]', build: () => stakeWorld({ data: sstaker(STAKER8), open: { intent: 'validators', add: vaddr(50) }, quota: 8 }) },
    { id: 'nominate-stake-with-picks', primary: 1, need: '#stake-editor-status[data-sc="NM-47"]', build: () => stakeWorld({ data: sfirst(), typed: '250', open: { intent: 'validators', add: vaddr(52) } }) },
    { id: 'stashes-mixed', primary: 0, page: true, need: '.stashes-card', build: () => stashesWorld() },
    { id: 'stashes-four-validators', primary: 0, page: true, need: '.stashes-card .ui-panel.is-warn', build: () => stashesWorld({ rows: S12_FOUR() }) },
    { id: 'stashes-menu-open', primary: 0, page: true, need: '.stashes-menu:not([hidden])', build: () => stashesWorld({ steps: (w) => w.press(`.stashes-card[data-stash="${SA}"] [data-stashes-menu]`) }) },
    { id: 'stashes-row-bond-more', primary: 1, page: true, need: '[data-stashes-manage] #validate-manage-amount', build: () => stashesWorld({ steps: (w) => w.press(`.stashes-card[data-stash="${ME}"] .ui-panel .ui-action`) }) },
    { id: 'stashes-row-other-account', primary: 0, page: true, need: `[data-stashes-switch]`, build: () => stashesWorld({ active: SA }) },
    { id: 'stashes-row-after-switch', primary: 0, page: true, need: '.stashes-card.is-active', build: () => stashesWorld({ active: SA, steps: (w) => w.press(`.stashes-card[data-stash="${ME}"] [data-stashes-switch]`) }) }
].map(s => ({ ...s, connected: ME, widths: [1280, 375, 320] }));
function checkS12Scene(w, s, err) {
    if (!s.page) return checkStakeScene(w, s, err);
    const n = w.qa(PAGE_PRIMARY_SELECTOR).filter(w.visible).length;
    if (n !== s.primary) err.push(`${n} primary actions visible, the spec table wants ${s.primary}`);
    if (s.need && w.qa(s.need).filter(w.visible).length < 1) err.push(`no visible ${s.need}`);
}

// ── Block new nominations (CEO request 2026-11-28; cto-team/plans/2026-11-28-block-new-nominations.md, section 9) ──
// The manage panel in its own card on the wp3 world's fake chain: the grid with the new button, both confirm steps, the
// result, and the commission form without its checkbox. At 375 the grid stays two columns.
const BN_SCENES = [
    { id: 'manage-idle-nominations', primary: 0, need: '#validate-manage-slot [data-manage-action="nominations"]', build: wp3('man-idle', { slot: manageSlot }) },
    { id: 'manage-nominations-stop', primary: 1, need: '.validate-manage-panel .ui-panel.is-warn', build: wp3('man-nominations-stop', { slot: manageSlot }) },
    { id: 'manage-nominations-accept', primary: 1, need: '.validate-manage-panel [data-manage-action="sign"]', build: wp3('man-nominations-accept', { slot: manageSlot }) },
    { id: 'manage-nominations-done', primary: 0, need: '.validate-manage-panel .ui-panel.is-ok', build: wp3('man-nominations-done', { slot: manageSlot }) },
    { id: 'manage-commission-no-checkbox', primary: 1, need: '#validate-manage-commission', build: wp3('man-commission', { slot: manageSlot }) },
    // Package B, status and words: the neutral chip beside the state chip on the dashboard, the My stashes row (with its menu
    // open) and the validator page with the viewer's nomination; the existing blocked scenes (S12, nominate) now neutral.
    { id: 'hub-active-not-taking', primary: 0, hub: true, need: '.validate-head-line .ui-chip.is-neutral', build: hub({ manage: true, manageApi: blockedManageApi, state: { prefs: { commission: 50_000_000, blocked: true } } }) },
    { id: 'stashes-validator-not-taking', primary: 0, page: true, widths: [1280, 375, 320], need: '.stashes-menu:not([hidden]) [data-item="nominations"]',
        build: () => stashesWorld({ rows: [srow(SA, 'validator', schain({ blocked: true })), srow(ME, 'validator', schain({ bonded: String(90n * PDEX), inSession: false }))], active: SA,
            steps: (w) => w.press(`.stashes-card[data-stash="${SA}"] [data-stashes-menu]`) }) },
    { id: 'nominate-validator-page-in-list-not-taking', primary: 0, page: true, widths: [1280, 375, 320], need: '[data-validator-add="edit"] ~ .ui-chip.is-neutral', build: () => validatorPageWorld(VFACTS({ blocked: true, nominating: [vaddr(41), P1] })) }
];
// The manage panel's fake chain with new nominations stopped (the dashboard scene's chain agrees with its status).
function blockedManageApi() {
    const api = fakeManageApi(ME, VKEYS);
    const n = (v) => ({ toNumber: () => Number(v), toString: () => String(v), toBigInt: () => BigInt(v) });
    const size = api.query.staking.validators.size;
    api.query.staking.validators = Object.assign(async () => ({ commission: n(50_000_000), blocked: { isTrue: true } }), { size });
    return api;
}
function checkBnScene(w, s, err) {
    if (s.page) return checkS12Scene(w, s, err);
    if (s.hub) return checkValidateScene(w, s, err);
    return checkWp3Scene(w, s, err);
}

// ── work packages: later rounds add theirs here ──
// countdown: the unstaking and lock countdowns (cto-team/plans/2026-11-29-unstaking-countdown.md sections 8 and 12.8),
// on the locks snapshots' day (LNOW), drawn by the real views. Written on request only (--wp countdown).
const CSTAKE = (chunks, o = {}) => lmodel({ holds: [{ id: 'Staking.Staking', amount: ls(1_000n * LPDEX) }], reserved: ls(1_000n * LPDEX), staking: lbond(1_000n * LPDEX, chunks, o) });
const cchunk = (pdex, era) => ({ value: ls(BigInt(pdex) * LPDEX), era });
const CH = 3600000;
async function popupWorld(chunks, { current = 120, start = LNOW, clock = false } = {}) {
    const window = new Window({ url: 'https://explorer.test/wallet', width: 1280 });
    const doc = window.document;
    doc.body.innerHTML = shellHtml('wallet', '#nav-my-account');
    const page = new Window().document;
    page.body.innerHTML = readFileSync(new URL('index.html', root), 'utf8').replace(/^[\s\S]*<body[^>]*>/, '').replace(/<\/body>[\s\S]*$/, '');
    doc.querySelector('.app-container').insertAdjacentHTML('beforeend', page.getElementById('unstake-modal').outerHTML);
    const fig = (v) => { const b = BigInt(v); const whole = b / LPDEX; const frac = Number(b % LPDEX) / 1e12; return (Number(whole) + frac).toLocaleString('en-US', { maximumFractionDigits: 4 }); };
    const total = chunks.reduce((a, c) => a + BigInt(c.value), 0n);
    doc.getElementById('unstake-modal').style.display = 'flex';
    doc.getElementById('unstake-active').textContent = '850 PDEX';
    doc.getElementById('unstake-unlocking').textContent = `${fig(total)} PDEX`;
    doc.getElementById('unstake-period').textContent = '28 days';
    doc.getElementById('unstake-min-bond').textContent = '10 PDEX';
    const v = unstakePopupView({ controller: ME, chunks, currentEra: current, activeEra: current, activeEraStart: start, eraMs: LDAY }, { now: LNOW, fig, bondingDuration: clock ? 28 : null });
    const list = doc.getElementById('unstake-chunks');
    if (v.listHtml) { list.innerHTML = (clock ? v.clockHtml : '') + v.listHtml; list.hidden = false; }
    // The section 8 scenes draw the list without the clock (as before section 13): no line keyed to a clock not drawn.
    if (!clock) for (const e of Array.from(list.querySelectorAll('[data-cd-key]'))) { e.classList.remove('sr-only'); e.removeAttribute('data-cd-sr'); e.removeAttribute('data-cd-key'); }
    if (v.showWithdraw) { doc.getElementById('unstake-withdrawable').textContent = `${fig(v.withdrawable)} PDEX`; doc.getElementById('unstake-withdrawable-row').style.display = ''; doc.getElementById('submit-withdraw-tx-btn').style.display = ''; }
    const qa = (sel) => Array.from(doc.querySelectorAll(sel));
    return { window, doc, qa, q: (sel) => doc.querySelector(sel), visible: (x) => !!x && !x.closest('[hidden]'), now: () => LNOW, d: { account: { status: 'connected', address: ME } } };
}
const cstashRows = () => S12_MIXED().map((r, i) => (i === 0 ? { ...r, chain: { ...r.chain, unlocking: ls(8n * LPDEX), chunks: [cchunk(5, 1888), cchunk(3, 1886)] } }
    : i === 1 ? { ...r, chain: { ...r.chain, unlocking: ls(20n * LPDEX), chunks: [cchunk(20, 1885)] } } : r));
const CDEM = (dem, amount = 400n * LPDEX) => L_DEM(dem, amount);
const COUNTDOWN_SCENES = [
    { id: 'locks-one-chunk-days', build: () => locksWorld([CSTAKE([cchunk(150, 124)], { activeEraStart: LNOW - 20 * CH })]) },
    { id: 'locks-one-chunk-hours', build: () => locksWorld([CSTAKE([cchunk(150, 121)], { activeEraStart: LNOW - LDAY + 5 * CH + 20 * 60000 })]) },
    { id: 'locks-three-chunks', build: () => locksWorld([CSTAKE([cchunk(150, 121), cchunk(30, 123), cchunk(20, 128)])]) },
    { id: 'locks-waiting', build: () => locksWorld([CSTAKE([cchunk(150, 124)], { activeEraStart: LNOW - 5 * LDAY })]) },
    { id: 'locks-ready-and-pending', build: () => locksWorld([L_READY()]) },
    { id: 'popup-chunks', build: () => popupWorld([cchunk(100, 123), cchunk(50, 121)]) },
    { id: 'popup-ready', build: () => popupWorld([cchunk(150, 118), cchunk(100, 123)]) },
    { id: 'stashes-unlocking', build: () => stashesWorld({ rows: cstashRows(), era: { active: 1884, current: 1884, start: LNOW - 6 * CH }, consts: { historyDepth: 84, sessionsPerEra: 6, eraMs: LDAY }, now: () => LNOW }) },
    { id: 'manage-unbonding', build: wp3('man-unbonding', { slot: manageSlot, now: () => LNOW, api: { ledger: { controller: WP3_STASH, stash: WP3_STASH, active: 400n * LPDEX, total: 550n * LPDEX, unlocking: [{ value: 100n * LPDEX, era: 503 }, { value: 50n * LPDEX, era: 501 }] } } }) },
    { id: 'democracy-conviction', build: () => locksWorld([CDEM({ prior: { until: 1_000_000 + 7200 * 3, amount: ls(400n * LPDEX) }, votes: [L_VOTE(7, true, 'Locked2x', 120n * LPDEX)], referenda: { 7: { finished: true, approved: true, end: 950_000 } } })]) },
    { id: 'democracy-running', build: () => locksWorld([CDEM({ votes: [L_VOTE(9, true, 'Locked1x', 200n * LPDEX)], referenda: { 9: { ongoing: true, end: 1_000_000 + 7200 * 5 } } }, 200n * LPDEX)]) },
    { id: 'democracy-waiting', build: () => locksWorld([CDEM({ votes: [L_VOTE(7, true, 'Locked1x', 120n * LPDEX)], referenda: { 7: { finished: true, approved: true, end: 1_000_000 - 216_000 + 60 } } }, 120n * LPDEX)], { steps: async (w) => { await w.tickTo(30 * 60000); await w.remount(); await tick(5); } }) },
    { id: 'council-bond', build: () => locksWorld([lmodel({ termDuration: 50400, locks: [llock('phrelect', 9n * LPDEX)], reserved: ls(2n * LPDEX), elections: { voter: { votes: 2, stake: ls(9n * LPDEX), deposit: ls(LPDEX) }, candidacy: { role: 'Candidate', deposit: ls(LPDEX) } } })]) },
    { id: 'far-lock', build: () => locksWorld([CDEM({ votes: [L_VOTE(7, true, 'Locked6x', 120n * LPDEX)], referenda: { 7: { finished: true, approved: true, end: 985_600 } } }, 120n * LPDEX)]) }   // 32 periods after block 985 600: 958 days from block 1 000 000
].map(s => ({ ...s, primary: 0, connected: ME, widths: [1280, 375] }));
// clock: the live clock (spec section 13.10, package 3): static frames on the locks snapshots' day, 1280, 375 and 320.
// The views draw the clock; the tick is touched once (its first paint: zero flags, reduced motion) and never runs.
// Written on request only (--wp clock); files countdown-clock-<scene>-<width>.html.
const clockTouch = (reduced = false) => async (w) => {
    const t = createCountdownTick({ doc: w.doc, now: () => (w.now ? w.now() : LNOW), visible: () => true, watch: () => null, reduced: () => reduced, onReduced: () => {}, animate: () => {}, setEvery: () => 0, clearEvery: () => {} });
    t.touch();
    return w;
};
const withTouch = (build, reduced = false) => async () => clockTouch(reduced)(await build());
// The CEO's case (spec 14.3): 11 d 15 h 27 m 36 s left, the clock 11 : 15 : 27 : 36 over "11 days 15 hours".
const KDAYS = (11 * LDAY) + (15 * CH) + (27 * 60000) + 36000;
const CL_DEM = () => L_DEM({ prior: { until: 1_000_000 + 7200 * 3, amount: ls(300n * LPDEX) }, votes: [L_VOTE(7, true, 'Locked1x', 120n * LPDEX), L_VOTE(9, true, 'Locked1x', 200n * LPDEX)],
    referenda: { 7: { finished: true, approved: true, end: 1_000_000 + 7200 * 23 - 216_000 }, 9: { ongoing: true, end: 1_000_000 + 7200 * 5 } } }, 300n * LPDEX);
const CL_FAR = () => L_DEM({ votes: [L_VOTE(7, true, 'Locked6x', 120n * LPDEX)], referenda: { 7: { finished: true, approved: true, end: 985_600 } } }, 120n * LPDEX,
    { termDuration: 50400, locks: [llock('democrac', 120n * LPDEX), llock('phrelect', 9n * LPDEX)], reserved: ls(LPDEX), elections: { voter: { votes: 2, stake: ls(9n * LPDEX), deposit: '0' }, candidacy: { role: 'Candidate', deposit: ls(LPDEX) } } });
const CL_THIRTY = () => L_DEM({ votes: Array.from({ length: 30 }, (_, i) => L_VOTE(100 + i, true, 'Locked1x', BigInt(10 + i) * LPDEX)),
    referenda: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [100 + i, { finished: true, approved: true, end: 1_000_000 - 216_000 + 600 + i * 3517 }])) }, 400n * LPDEX);
const CLOCK_SCENES = [
    { id: 'locks-days', build: withTouch(() => locksWorld([CSTAKE([cchunk(150, 132)], { activeEraStart: LNOW + KDAYS - 12 * LDAY })])) },
    { id: 'locks-under-a-day', build: withTouch(() => locksWorld([CSTAKE([cchunk(150, 121)], { activeEraStart: LNOW + 5 * CH + 20 * 60000 - LDAY })])) },
    { id: 'locks-last-hour', build: withTouch(() => locksWorld([CSTAKE([cchunk(150, 121)], { activeEraStart: LNOW + CH - 1000 - LDAY })])) },
    { id: 'locks-last-minute', build: withTouch(() => locksWorld([CSTAKE([cchunk(150, 121)], { activeEraStart: LNOW + 7000 - LDAY })])) },
    { id: 'locks-waiting', build: withTouch(() => locksWorld([CSTAKE([cchunk(150, 124)], { activeEraStart: LNOW - 5 * LDAY })])) },
    { id: 'locks-ready-and-pending', build: withTouch(() => locksWorld([L_READY()])) },
    { id: 'locks-three-chunks', build: withTouch(() => locksWorld([CSTAKE([cchunk(150, 121), cchunk(30, 123), cchunk(20, 128)])])) },
    { id: 'locks-democracy', build: withTouch(() => locksWorld([CL_DEM()])) },
    { id: 'locks-election-and-far', build: withTouch(() => locksWorld([CL_FAR()])) },
    { id: 'popup-full', build: withTouch(() => popupWorld([cchunk(100, 123), cchunk(50, 121)], { start: LNOW - 6 * CH, clock: true })) },
    { id: 'popup-full-ready-and-pending', build: withTouch(() => popupWorld([cchunk(150, 118), cchunk(100, 123)], { start: LNOW - 6 * CH, clock: true })) },
    { id: 'popup-waiting', build: withTouch(() => popupWorld([cchunk(100, 121)], { start: LNOW - 2 * LDAY, clock: true })) },
    { id: 'stashes-clock', build: withTouch(() => stashesWorld({ rows: cstashRows(), era: { active: 1884, current: 1884, start: LNOW - 6 * CH }, consts: { historyDepth: 84, sessionsPerEra: 6, eraMs: LDAY, bondingDuration: 28 }, now: () => LNOW })) },
    { id: 'reduced-motion', build: withTouch(() => locksWorld([CSTAKE([cchunk(150, 132)], { activeEraStart: LNOW + KDAYS - 12 * LDAY })]), true) },
    { id: 'reduced-motion-popup', build: withTouch(() => popupWorld([cchunk(100, 123), cchunk(50, 121)], { start: LNOW - 6 * CH, clock: true }), true) },
    { id: 'manage-unchanged', build: withTouch(wp3('man-unbonding', { slot: manageSlot, now: () => LNOW, api: { ledger: { controller: WP3_STASH, stash: WP3_STASH, active: 400n * LPDEX, total: 550n * LPDEX, unlocking: [{ value: 100n * LPDEX, era: 503 }, { value: 50n * LPDEX, era: 501 }] } } })) },
    { id: 'thirty-clocks', build: withTouch(() => locksWorld([CL_THIRTY()])) }
].map(s => ({ ...s, primary: 0, connected: ME, widths: [1280, 375, 320] }));
// The clock guard: the countdown guard, and every clock aria-hidden, never a role, a label or a live region of its own.
// The digital clock (spec 14): one .cd-display per clock; the compact clock in its figure with one when-line, never in
// a chip, with no bar; the full clock's bar after the display.
function checkClockScene(w, s, err) {
    checkCountdownScene(w, s, err);
    for (const c of w.qa('[data-cd-clock]')) {
        if (c.getAttribute('aria-hidden') !== 'true') err.push('a clock that is not aria-hidden');
        if (c.hasAttribute('role') || c.hasAttribute('aria-label')) err.push('a clock with a role or a label');
        if (c.hasAttribute('aria-live') && c.getAttribute('aria-live') !== 'off') err.push('a clock with a live region');
        if (c.querySelectorAll(':scope > .cd-display').length !== 1) err.push('a clock without its one display');
        if (c.closest('.ui-chip, a, abbr, .lock-row-top')) err.push('a clock inside a chip, a link or the row head');
        if (c.getAttribute('data-cd-clock') === 'compact') {
            if (c.querySelector('.cd-bar')) err.push('a bar on a compact clock');
            const f = c.closest('.cd-figure');
            if (!f || f.querySelectorAll('.cd-when').length !== 1) err.push('a compact clock without its one when-line');
        } else {
            const bar = c.querySelector('.cd-bar');
            if (bar && (bar.parentElement !== c || !bar.previousElementSibling || !bar.previousElementSibling.classList.contains('cd-display'))) err.push('a full clock bar not right after its display');
        }
    }
}
// The countdown guard: a countdown is drawn, none inside a live region except under aria-live="off", no dash in it.
function checkCountdownScene(w, s, err) {
    const cds = w.qa('[data-cd-eta], .lock-cd, .cd-block');
    if (!cds.length) err.push('no countdown drawn');
    for (const c of cds) {
        if (/[\u2013\u2014]/.test(c.textContent)) err.push(`a dash in a countdown: ${c.textContent.trim()}`);
        const live = c.closest('[aria-live]');
        if (live && live.getAttribute('aria-live') !== 'off') err.push(`a countdown inside a live region: ${c.textContent.trim()}`);
    }
}
const WORK_PACKAGES = { 1: { scenes: WALLET_SCENES, palette: true }, 2: { scenes: VALIDATE_SCENES, check: checkValidateScene }, 3: { scenes: WP3_SCENES, check: checkWp3Scene }, r1: { scenes: R1_SCENES, check: checkR1Scene, prefix: 'r1' }, locks: { scenes: LOCKS_SCENES, check: checkLocksScene, prefix: 'locks' },
    stake: { scenes: STAKE_SCENES.concat(STAKE_ADV_SCENES), check: checkStakeScene, prefix: '' },
    stake4: { scenes: STAKE4_SCENES, check: checkStakeScene, prefix: '' }, stakefee: { scenes: STAKE_FEE_SCENES, check: checkStakeScene, prefix: '' }, account4: { scenes: ACCOUNT4_SCENES, check: checkAccount4Scene, prefix: '' },
    nowallet4: { scenes: NOWALLET4_SCENES, prefix: '' }, sections: { scenes: SECTIONS_SCENES, check: checkSectionsScene, prefix: 'sections' },
    advanced: { scenes: ADVANCED_SCENES, check: checkAdvancedScene, prefix: '' }, heads: { scenes: HEADS_SCENES, check: checkHeadsScene, prefix: 'heads' },
    site: { scenes: SITE_SCENES, check: checkSiteScene, prefix: 'site' }, nominate: { scenes: NOMINATE_SCENES, check: checkNominateScene, prefix: '' },
    s12: { scenes: S12_SCENES, check: checkS12Scene, prefix: '' }, bn: { scenes: BN_SCENES, check: checkBnScene, prefix: 'bn' },
    countdown: { scenes: COUNTDOWN_SCENES, check: checkCountdownScene, prefix: 'countdown' },
    clock: { scenes: CLOCK_SCENES, check: checkClockScene, prefix: 'countdown-clock' } };

// A scene is markup: a radio or checkbox changed after render keeps its old `checked` attribute, so the file would show
// the first choice selected beside the second's field (fidelity review S12). The property becomes the attribute.
export function formStateAsMarkup(doc) {
    for (const i of Array.from(doc.querySelectorAll('input[type="radio"], input[type="checkbox"]'))) {
        if (i.checked) i.setAttribute('checked', ''); else i.removeAttribute('checked');
    }
}

// ── a scene file ──
const Q = (w, sel) => w.qa(sel).filter(w.visible).length;
const wpOf = (s) => (WALLET_SCENES.some(x => x.id === s.id) ? 1 : WP3_SCENES.some(x => x.id === s.id) ? 3 : 2);
// { id: widths } of every scene with the Stake card open, for test/stake-frame.test.js.
export const stakeSceneWidths = () => Object.fromEntries(['stake', 'stake4', 'stakefee', 'nominate'].flatMap(k => WORK_PACKAGES[k].scenes).map(s => [s.id, s.widths]));
// A scene's world, header drawn: for the tests (test/validate-fidelity.test.js) and renderScene.
export async function sceneWorld(wp, id) {
    const s = WORK_PACKAGES[wp].scenes.find(x => x.id === id);
    if (!s) throw new Error(`no scene ${id} in work package ${wp}`);
    const w = await s.build();
    paintHeader(w, s, wp);
    return w;
}
async function renderScene(s, check = null, { paint = true } = {}) {
    const w = await s.build();
    if (paint) paintHeader(w, s, wpOf(s));
    const err = [];
    checkHeader(w, s, wpOf(s), err);
    formStateAsMarkup(w.doc);
    const app = w.doc.querySelector('.app-container');
    if (!app) err.push('no .app-container');
    if (check) {
        if (!w.doc.querySelector('header.topbar .connect-wallet-btn')) err.push('no header.topbar .connect-wallet-btn');
        check(w, s, err);
        if (err.length) throw new Error(`scene "${s.id}": ${err.join('; ')}`);
        return app.outerHTML;
    }
    if (!w.doc.querySelector('aside.sidebar .nav-item.active')) err.push('no aside.sidebar .nav-item.active');
    if (!w.doc.querySelector('header.topbar .connect-wallet-btn')) err.push('no header.topbar .connect-wallet-btn');
    if (!w.doc.querySelector('section.list-container.glass.wallet-picker')) err.push('no section.list-container.glass.wallet-picker');
    if (!w.doc.querySelector('.wallet-ext-tile')) err.push('no .wallet-ext-tile');
    const n = Q(w, '.wallet-picker .is-primary, .wallet-onboarding-reload, .wc-open');
    if (n !== s.primary) err.push(`${n} primary actions visible, the spec table wants ${s.primary}`);
    if (s.need && Q(w, s.need) !== 1) err.push(`${Q(w, s.need)} of ${s.need} visible, the scene needs exactly 1`);
    if (err.length) throw new Error(`scene "${s.id}": ${err.join('; ')}`);
    return app.outerHTML;
}
// scroll: a selector the frame scrolls to once it has loaded (a scene of the middle or the end of a long page).
const frameDoc = (inner, scroll = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style id="app-css">${APP_CSS}</style></head>`
    + `<body${scroll ? ` onload="var e=document.querySelector('${scroll}');if(e)e.scrollIntoView({block:'start'})"` : ''}>${inner}</body></html>`;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const OUTER_CSS = 'html,body{margin:0;height:100%;background:#08080C}body{display:flex;flex-direction:column;align-items:center;font-family:system-ui,sans-serif}iframe{border:0;background:#08080C;flex:1;min-height:640px;width:var(--w);max-width:none}.cap{color:#9CA3AF;font-size:12px;padding:6px}';
function sceneFile(id, inner, width, scroll = '') {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${id} ${width}px dark</title><style>${OUTER_CSS}</style></head><body><div class="cap">${id} - ${width} px - dark</div><iframe title="${id} at ${width} px" style="--w:${width}px" srcdoc="${esc(frameDoc(inner, scroll))}"></iframe></body></html>`;
}

// ── the palette sheet ──
const ROLE_OF = (n) => /violet/.test(n) ? 'structure: steps, "you are here", secondary actions' : /green/.test(n) ? 'good state: active, done, connected, safe' : /amber|warning/.test(n) ? 'attention: waiting, caution, read failure' : /blue/.test(n) ? 'guidance: how-to, timing, why' : /red/.test(n) ? 'failure or loss: failed, blocked, invalid' : /pink/.test(n) ? 'phone wallet tile and border (pink acts)' : '';
const USE_OF = (n) => /-text$/.test(n) ? 'text and glyphs on dark' : /-tint$/.test(n) ? 'chip, tile, marker ring' : /-line$/.test(n) ? '1 px borders' : /-wash$/.test(n) ? 'panel wash (0.06 to 0.08)' : n === '--warning' ? 'the token four older rules read' : 'fills, edges, dots; text only for green, amber, red';
function paletteHtml() {
    const { props } = rootProps(STYLES);
    const names = Object.keys(props).filter(n => /^--(accent-|warning)/.test(n));
    const row = (n) => `<tr><td><span class="pv-sw" style="background:var(${n})"></span></td><td><code>${n}</code></td><td><code>${props[n]}</code></td><td>${ROLE_OF(n)}</td><td>${USE_OF(n)}</td></tr>`;
    const chip = (c, i, t) => `<span class="ui-chip ${c}"><i class='bx ${i}' aria-hidden="true"></i>${t}</span>`;
    const tile = (c, i, extra = '') => `<span class="ui-tile ${c} ${extra}" aria-hidden="true"><i class='bx ${i}'></i></span>`;
    const step = (c, t) => `<span class="ui-step ${c}">${t}</span>`;
    const panel = (c, i, title, text) => `<div class="ui-panel ${c}"><i class='bx ${i}' aria-hidden="true"></i><div class="ui-panel-body">${title ? `<p class="ui-panel-title">${title}</p>` : ''}${text}</div></div>`;
    const body = `<div class="pv-page">
<h1>Colour roles: palette</h1><p class="pv-lead">Pink acts, violet structures, green is good, amber is attention, blue is guidance, red is failure. Every value below is read from the real :root block of styles.css; every sample is the real ui-* class.</p>
<section class="list-container glass ui-hairline pv-card"><h2>Roles</h2><div class="pv-roles">
${[['Pink', 'acts', 'The one primary action; brand emphasis', 'var(--brand-primary)'], ['Violet', 'structures', 'Steps, "you are here", secondary actions', 'var(--accent-violet)'], ['Green', 'is good', 'Active, done, connected, safe', 'var(--accent-green)'], ['Amber', 'is attention', 'Waiting, caution, an explorer-side read failure', 'var(--accent-amber)'], ['Blue', 'is guidance', 'How-to, timing notes, why disclosures', 'var(--accent-blue)'], ['Red', 'is failure', 'Failed, blocked, invalid input', 'var(--accent-red)']].map(([n, v, d, c]) => `<div class="pv-role"><span class="pv-bar" style="background:${c}"></span><strong>${n} ${v}</strong><span>${d}</span></div>`).join('')}
</div></section>
<section class="list-container glass pv-card"><h2>Tokens</h2><div class="pv-scroll"><table class="pv-table"><thead><tr><th></th><th>Token</th><th>Value</th><th>Role</th><th>Use</th></tr></thead><tbody>${names.map(row).join('')}</tbody></table></div></section>
<section class="list-container glass pv-card"><h2>Chip</h2><div class="pv-row">${chip('is-positive', 'bx-check-circle', 'Active')}${chip('is-wait', 'bx-time-five', 'Waiting')}${chip('is-info', 'bx-info-circle', 'Guide')}${chip('is-step', 'bx-right-arrow-alt', 'Next')}${chip('is-error', 'bx-error-circle', 'Failed on chain')}${chip('is-neutral', 'bx-minus-circle', 'Not validating')}</div></section>
<section class="list-container glass pv-card"><h2>Icon tile</h2><div class="pv-row">${tile('is-violet', 'bx-key')}${tile('is-green', 'bx-shield-quarter')}${tile('is-amber', 'bx-show')}${tile('is-blue', 'bx-plus')}${tile('is-pink', 'bx-mobile')}${tile('is-brand', 'bx-wallet')}${tile('is-neutral', 'bx-transfer-alt')}<span class="pv-gap"></span>${tile('is-violet is-sm', 'bx-key')}${tile('is-violet', 'bx-key')}${tile('is-violet is-lg', 'bx-key')}</div></section>
<section class="list-container glass pv-card"><h2>Step marker</h2><div class="pv-row">${step('is-later', '3')} <span>later</span> ${step('is-open', '2')} <span>open</span> ${step('is-current', '2')} <span>current</span> ${step('is-done', "<i class='bx bx-check' aria-hidden='true'></i><span class='sr-only'>done</span>")} <span>done</span></div></section>
<section class="list-container glass pv-card"><h2>Status dot</h2><div class="pv-row"><span><span class="ui-dot is-green"></span> Connected</span><span><span class="ui-dot is-amber"></span> Waiting for your phone</span><span><span class="ui-dot is-red"></span> Offline</span><span><span class="ui-dot is-blue"></span> Note</span></div></section>
<section class="list-container glass pv-card"><h2>Panel: wash and 3 px edge, and the one-line form</h2><div class="pv-stack">
${panel('is-warn', 'bx-error', 'Before you sign', 'Read each line. This moves funds from your account.')}
${panel('is-info', 'bx-info-circle', 'Timing', 'A change takes effect at the next era.')}
${panel('is-error', 'bx-error-circle', 'Blocked', 'This stash is not a validator yet.')}
${panel('is-ok', 'bx-check-circle', 'Done on chain', 'Your keys are registered.')}
${panel('is-warn is-line', 'bx-error', '', 'One-line caution: icon and text only.')}</div></section>
<section class="list-container glass ui-hairline pv-card"><h2>Trust row, hairline, primary</h2><div class="ui-trust"><span class="ui-tile is-green is-sm" aria-hidden="true"><i class='bx bx-shield-quarter'></i></span><p>Never asks for a seed or private key. You sign in your own wallet.</p></div><p style="margin:16px 0 0"><button type="button" class="validate-primary">Connect wallet</button></p></section>
</div>`;
    const css = `.pv-page{max-width:1000px;margin:0 auto;padding:24px;display:flex;flex-direction:column;gap:24px}.pv-lead{color:var(--text-secondary);margin:0}.pv-card{padding:24px}.pv-card h2{margin:0 0 16px;font-size:1.1rem}.pv-row{display:flex;flex-wrap:wrap;gap:16px;align-items:center}.pv-stack{display:flex;flex-direction:column;gap:12px}.pv-roles{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}.pv-role{display:flex;flex-direction:column;gap:4px;font-size:.9rem;color:var(--text-secondary)}.pv-role strong{color:var(--text-primary)}.pv-bar{display:block;height:4px;width:48px;border-radius:2px}.pv-scroll{overflow-x:auto}.pv-table{border-collapse:collapse;width:100%;font-size:.82rem}.pv-table th,.pv-table td{text-align:left;padding:8px;border-bottom:1px solid var(--border-color);vertical-align:middle}.pv-sw{display:block;width:40px;height:24px;border-radius:6px;border:1px solid rgba(255,255,255,.12)}.pv-gap{width:24px}`;
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Colour roles palette</title><style id="app-css">${APP_CSS}</style><style>${css}</style></head><body>${body}</body></html>`;
}

// ── guards on a whole file ──
function checkFile(html, { palette = false } = {}) {
    const err = [];
    const inner = html.replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    if (!inner.includes(STYLES_PV)) err.push('styles.css is not inlined byte for byte (apart from the .pv-hover and .pv-focus twins)');
    if (!/@font-face \{ font-family: 'Inter'[^}]*src: url\(data:/.test(inner)) err.push('no Inter @font-face with a data: source');
    if (!/@font-face\{[^}]*font-family:boxicons[^}]*src:url\(data:/.test(inner)) err.push('no Boxicons @font-face with a data: source');
    if (!palette && !inner.includes('class="app-container"')) err.push('no .app-container');
    const urls = [...inner.matchAll(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/g)].map(m => m[2]).filter(u => !/^data:/.test(u) && !/^#/.test(u));
    const refs = [...inner.matchAll(/<(?:link|script|img|iframe)\b[^>]*\b(?:src|href)=["']([^"']+)["']/g)].map(m => m[1]).filter(u => !/^data:/.test(u));
    for (const u of [...urls, ...refs]) err.push('a stylesheet, script, font or image reference is not a data: URI: ' + u.slice(0, 80));
    if (err.length) throw new Error(err.join('\n'));
}

// ── self-tests: each guard, broken once, must refuse with a readable message ──
async function guardSelfTest() {
    const expectFail = async (name, fn, re) => {
        try { await fn(); } catch (e) { if (re.test(e.message)) { console.log(`guard ok (${name}): ${e.message.split('\n')[0]}`); return; } throw new Error(`guard "${name}" failed with the wrong message: ${e.message}`); }
        throw new Error(`guard "${name}" did not refuse`);
    };
    const one = WALLET_SCENES[1];
    await expectFail('wrong primary count', () => renderScene({ ...one, primary: 2 }), /primary actions visible/);
    await expectFail('missing element', () => renderScene({ ...one, build: async () => { const w = await one.build(); w.doc.querySelector('header.topbar .connect-wallet-btn').remove(); return w; } }), /no header\.topbar \.connect-wallet-btn/);
    const ok = sceneFile(one.id, await renderScene(one), 375);
    checkFile(ok);
    await expectFail('remote font url', async () => checkFile(ok.replace('</style>', '@font-face{src:url(https://x.test/a.woff2)}</style>')), /not a data: URI/);
    await expectFail('remote image', async () => checkFile(ok.replace('srcdoc="', 'srcdoc="&lt;img src=&quot;logo.png&quot;&gt;')), /not a data: URI|byte for byte/);
    await expectFail('styles.css changed', async () => checkFile(ok.replace('.wallet-ext-tile {', '.wallet-ext-tile  {')), /byte for byte/);
    await expectFail('font without data source', async () => checkFile(ok.replace(/@font-face \{ font-family: 'Inter'/g, "@font-face { font-family: 'Other'")), /Inter @font-face/);
    await expectFail('header not drawn by the rule', () => renderScene(one, null, { paint: false }), /the header is drawn solid, the page rule says outline/);
    const hubScene = VALIDATE_SCENES[1];
    await expectFail('hub: two primaries', () => renderScene({ ...hubScene, build: async () => { const w = await hubScene.build(); w.q('.validate-path-link').classList.add('validate-primary'); return w; } }, checkValidateScene), /2 primary actions visible/);
    const wizScene = WP3_SCENES[0];
    await expectFail('wp3: two primaries', () => renderScene({ ...wizScene, build: async () => { const w = await wizScene.build(); w.q('[data-setup-action="check-node"]').classList.add('validate-primary'); return w; } }, checkWp3Scene), /2 primary actions visible/);
    await expectFail('wp3: header solid on a connected wizard', () => renderScene(wizScene, checkWp3Scene, { paint: false }), /the header is drawn solid, the page rule says connected/);
    await expectFail('r1: payout tile missing', () => renderScene({ ...R1_SCENES[0], build: async () => { const w = await R1_SCENES[0].build(); w.q('#wallet-unpaid-tile').remove(); return w; } }, checkR1Scene), /no #wallet-unpaid-tile/);
    const lockScene = LOCKS_SCENES[0];
    await expectFail('locks: a primary in the panel', () => renderScene({ ...lockScene, build: async () => { const w = await lockScene.build(); w.q('.ui-action').classList.add('validate-primary'); return w; } }, checkLocksScene), /1 primary actions visible/);
    await expectFail('locks: a chain id outside Details', () => renderScene({ ...lockScene, build: async () => { const w = await lockScene.build(); w.q('.lock-line').textContent = 'phrelect'; return w; } }, checkLocksScene), /a chain id outside Details: phrelect/);
    const confirmScene = LOCKS_SCENES.find(x => x.id === 'confirm-open');
    await expectFail('locks: the old button drawn beside the strip (L1)', () => renderScene({ ...confirmScene, build: async () => { const w = await confirmScene.build(); w.q('.lock-row-action[hidden]').hidden = false; return w; } }, checkLocksScene), /visible \[data-lock-action\]/);
    const stakeScene = STAKE_SCENES[1];
    await expectFail('stake: two primaries', () => renderScene({ ...stakeScene, build: async () => { const w = await stakeScene.build(); w.q('[data-stake-action="choose"]').classList.add('validate-primary'); return w; } }, checkStakeScene), /2 primary actions visible/);
    await expectFail('hub: nav not active', () => renderScene({ ...hubScene, build: async () => { const w = await hubScene.build(); w.q('#nav-validate').classList.remove('active'); return w; } }, checkValidateScene), /no active #nav-validate/);
}

// ── run ──
async function main() {
    if (args.includes('--selftest')) { await guardSelfTest(); return 0; }
    const out = arg('--out');
    if (!out) { console.error('usage: node --experimental-sqlite tools/preview-scenes.mjs --out <dir> [--wp 1] [--scene <id>] [--selftest]'); return 2; }
    // s12, bn and stakefee are written on request only (--wp s12, --wp bn): test/helpers/phone-width.js parses every scene of a full run
    // in one process, and with the s12 fourteen more it ran out of heap.
    const wps = arg('--wp') ? [arg('--wp')] : Object.keys(WORK_PACKAGES).filter(k => k !== 's12' && k !== 'stakefee' && k !== 'bn' && k !== 'countdown' && k !== 'clock');
    const only = arg('--scene');
    // Each file is checked, then written at once: holding every file (each inlines styles.css and the fonts) until the end ran
    // the whole set out of heap once sprint 11 added its scenes. A refused scene still writes nothing more after it.
    const files = [];
    const out0 = out;
    mkdirSync(out0, { recursive: true });
    const pending = { push: ([name, html]) => { writeFileSync(`${out0}/${name}`, html); files.push(name); } };
    for (const n of wps) {
        const wp = WORK_PACKAGES[n];
        if (!wp) { console.error('no work package ' + n); return 2; }
        for (const s of wp.scenes) {
            if (only && s.id !== only) continue;
            const inner = await renderScene(s, wp.check);
            const ready = (s.widths || WIDTHS).map(width => { const html = sceneFile(s.id, inner, width, s.scroll || ''); checkFile(html); return [`${wp.prefix === '' ? '' : (wp.prefix || 'wp' + n) + '-'}${s.id}-${width}.html`, html]; });
            for (const f of ready) pending.push(f);
        }
        if (wp.palette && !only) { const html = paletteHtml(); checkFile(html, { palette: true }); pending.push([`wp${n}-palette.html`, html]); }
    }
    console.log(`wrote ${files.length} files to ${out}`);
    return 0;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    try { process.exit(await main()); } catch (e) { console.error('REFUSED (the set is incomplete; the scenes before the refused one were written):\n' + e.message); process.exit(1); }
}
