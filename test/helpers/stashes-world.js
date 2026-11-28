// A "My stashes" world for the S12 package F and wiring tests (test/stashes-wiring.test.js, test/stashes-actions.test.js):
// the REAL page (lib/stashes-view.js), the REAL model (lib/stashes.js) and the REAL validator status model in happy-dom;
// the chain read, the server and the wallet are faked and recorded, as in test/stashes-view.test.js.
//
// Recorders on top of that world: intents (d.openIntent, the one-shot wallet intent script.js arms before /stake),
// mounts (d.mountManage, the manage panel mount; left out with { realMount: true } so the real one runs).
// Every account is 32 bytes of one repeated value at prefix 88 and belongs to no one.

import { Window } from 'happy-dom';
import { encodeAddress } from '@polkadot/util-crypto';
import { validatorStatusModel } from '../../lib/validator-status.js';
import { mountStashesPage } from '../../lib/stashes-view.js';
import { escapeHtml } from '../../lib/html-escape.js';

export const addr = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
export const S1 = addr(61), S2 = addr(62), S3 = addr(63), S4 = addr(64), S5 = addr(65), V1 = addr(31), V2 = addr(32), V3 = addr(33);
export const PDEX = 10n ** 12n;
export const settle = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)); };
export const txt = (el) => el.textContent.replace(/\s+/g, ' ').trim();

export const ACCOUNTS = [
    { address: S1, name: 'Alpha', source: 'talisman' }, { address: S2, name: 'Beta', source: 'talisman' }, { address: S3, name: 'Gamma', source: 'talisman' },
    { address: S4, name: 'Delta', source: 'subwallet-js' }, { address: S5, name: 'Epsilon', source: 'talisman' }
];
export const chain = (over = {}) => ({ bonded: String(500n * PDEX), unlocking: '0', validatorEntry: true, commission: 50_000_000, blocked: false, nominatorEntry: false,
    targets: [], payee: { kind: 'staked', account: '' }, payeeRead: true, nextKeys: '0x1111111111111111', inSession: true, ...over });
export const crow = (stash, kind, ch, over = {}) => ({ stash, account: stash, via: 'own', controller: stash, failed: false, multisig: false, kind, chain: ch, ...over });
export const ROWS = () => [
    crow(S1, 'validator', chain()),
    crow(S2, 'validator', chain({ bonded: String(90n * PDEX), inSession: false })),
    crow(S3, 'nominator', chain({ validatorEntry: false, nominatorEntry: true, nextKeys: null, inSession: false, targets: [V1, V2, V3] })),
    crow(S4, 'inactive', chain({ validatorEntry: false, nominatorEntry: false, nextKeys: null, inSession: false }))
];
const snap = (over = {}) => ({
    address: S1, bonded: true, controller: S1, ledger: { total: String(500n * PDEX), active: String(500n * PDEX) }, intent: true, prefs: { commission: 50_000_000, blocked: false },
    nextKeys: { im_online: '0x33' }, queuedKeys: { im_online: '0x33' }, inQueued: true, inSession: true, activeImOnlineKey: '0x33', disabled: false, imOnline: true, heartbeat: true, blocks: 2,
    activeEra: 500, currentEra: 500, sessionIndex: 3000, sessionProgress: 0.62, epochDuration: 1200, blockTimeMs: 12000, sessionsPerEra: 6, eraStartSession: 2998,
    exposure: { total: String(90_000n * PDEX), own: String(500n * PDEX), nominatorCount: 300, pageCount: 2 }, nextExposure: null,
    points: { points: 1200, rank: 10, of: 200 }, lastEra: { points: 7000, reward: String(37n * PDEX) }, lastSlashEra: null, incidents: [], identity: null, proxies: [], bondingDuration: 28, ...over
});
export const PARAMS = { specVersion: 394, layout: { ok: true }, minValidatorBond: String(100n * PDEX), minCommission: 0, maxValidatorsCount: 250, lowestElectedTotal: null, medianCommission: 100_000_000 };
export const statusModel = (over = {}) => validatorStatusModel(snap(over), PARAMS);
export const tgt = (a, state = 'active', flags = []) => ({ address: a, state, flags, label: state, notes: [] });
export const NOREWARDS = { unclaimed: [], unclaimedComputing: false, summary: { unclaimedTotal: 0 } };

// over: { rows, accounts, active, fetch: { status(address), staking, rewards, proxied }, search, realMount, d }
export function world(over = {}) {
    const win = new Window({ url: 'https://explorer.test/validate/stashes', settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
    const doc = win.document;
    doc.body.innerHTML = '<div id="validate-root"></div>';
    const el = doc.getElementById('validate-root');
    const w = { win, doc, el, urls: [], navs: [], selects: [], shows: [], copies: [], intents: [], mounts: [], reads: 0 };
    let active = over.active === undefined ? S1 : over.active;
    const accounts = over.accounts || ACCOUNTS;
    const rows = over.rows || ROWS();
    const routes = over.fetch || {};
    const status = (a) => { const f = routes.status ? routes.status(a) : statusModel(); if (f instanceof Error) throw f; return f; };
    w.fetchJson = async (url) => {
        w.urls.push(url);
        if (url === '/api/validator/params') return PARAMS;
        let m;
        if ((m = /^\/api\/validator\/statuses\?addresses=([^&]*)$/.exec(url))) {   // the batch route (finding O1)
            const list = decodeURIComponent(m[1]).split(',');
            return { statuses: list.map(a => { try { return { ...status(a), address: a }; } catch (e) { if (e && e.status === 429) throw e; return { address: a, error: 'unavailable' }; } }) };
        }
        if ((m = /^\/api\/validator\/([^/?]+)\/status/.exec(url))) return status(decodeURIComponent(m[1]));
        if ((m = /^\/api\/account\/([^/?]+)\/staking-status/.exec(url))) {
            const f = routes.staking ? routes.staking(m[1]) : { nominating: true, targets: [tgt(V1), tgt(V2, 'waiting'), tgt(V3, 'active', ['offline'])], banners: [], earning: true };
            if (f instanceof Error) throw f; return f;
        }
        if ((m = /^\/api\/staking-rewards\/([^/?]+)/.exec(url))) { const f = routes.rewards ? routes.rewards(m[1]) : (m[1] === S4 ? { unclaimed: [{ era: 495, amount: 12.4 }], unclaimedComputing: false, summary: { unclaimedTotal: 12.4 } } : NOREWARDS); if (f instanceof Error) throw f; return f; }
        if ((m = /^\/api\/proxied-stashes\/([^/?]+)/.exec(url))) { const f = routes.proxied ? routes.proxied(m[1]) : { stashes: [] }; if (f instanceof Error) throw f; return f; }
        throw new Error('unexpected ' + url);
    };
    w.getActive = () => (active ? { status: 'connected', address: active, source: (accounts.find(a => a.address === active) || {}).source || '' } : { status: 'none', address: '', source: '' });
    const listeners = [];
    w.setActive = (a) => { active = a; for (const cb of listeners) cb({ current: a, previous: '', reason: 'switch-account' }); };
    w.manageDeps = { marker: 'the deps the hub passes (script.js validateSetupDeps(false))', get account() { return w.getActive(); }, getApi: () => null, apiWaitMs: 10, esc: escapeHtml,
        fetchJson: async () => PARAMS, isSame: (a, b) => a === b, shortAddr: (a) => a };
    w.d = {
        account: over.account || w.getActive(), getActive: w.getActive, isSame: (a, b) => a === b, esc: escapeHtml, shortAddr: (a) => `${a.slice(0, 6)}...${a.slice(-4)}`, helpIcon: () => '',
        search: over.search || '', replaceShow: (k) => w.shows.push(k),
        getAccounts: async () => accounts, refreshAccounts: async () => accounts,
        waitApi: async () => ({ fake: true }),
        readChain: async () => { w.reads++; return { rows: rows.map(r => ({ ...r })), era: { active: 500, current: 500 }, consts: { historyDepth: 84, sessionsPerEra: 6, bondingDuration: 28 } }; },
        readQuota: async () => 16, readMinStake: async () => String(10n * PDEX), readFree: async () => ({ [S5]: String(5n * PDEX) }),
        fetchJson: w.fetchJson, isMultisig: () => false,
        select: (a, s) => { w.selects.push([a, s]); active = a; }, navigate: (r) => w.navs.push(r), copy: (t) => w.copies.push(t),
        openIntent: (intent) => w.intents.push(intent),
        manageDeps: () => w.manageDeps,
        onActiveChange: (cb) => { listeners.push(cb); return () => { const i = listeners.indexOf(cb); if (i >= 0) listeners.splice(i, 1); }; },
        setTimer: (f) => setTimeout(f, 0), clearTimer: (t) => clearTimeout(t), now: () => 1_700_000_000_000, ...(over.d || {})
    };
    if (!over.realMount) w.d.mountManage = (slot, deps, opts) => { w.mounts.push({ slot, deps, opts }); slot.innerHTML = '<section class="validate-manage" data-fake-panel>panel</section>'; };
    w.mount = async () => { w.p = mountStashesPage(el, w.d); await settle(); };
    w.q = (s) => el.querySelector(s); w.qa = (s) => Array.from(el.querySelectorAll(s));
    w.card = (a) => el.querySelector(`.stashes-card[data-stash="${a}"]`);
    // A real click on an element: a bubbling MouseEvent, returned so the caller can read defaultPrevented.
    w.press = async (target) => { const ev = new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }); target.dispatchEvent(ev); await settle(); return ev; };
    return w;
}
