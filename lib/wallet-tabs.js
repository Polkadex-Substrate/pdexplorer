// The tabs of My Account (spec cto-team/design/2026-12-23-account-page-spec.md, section 3): Overview, Activity, Multisig
// and Security under the head, the tiles and the action bar. Every panel is drawn once with the page's frame
// (lib/wallet-sections.js) and a tab change only turns `hidden` on and off, so a field keeps its node and its value.
//
// The tab is in the address (?tab=activity, multisig or security; Overview has none), written with replaceState: no
// history entry per tab, and the entry keeps its state (the scroll position). An unknown value, or a tab this account does
// not have, is Overview. Another account's page has Overview and Activity only: the other two act for the owner.
//
// A tab whose parts wait for it (script.js walletTabOpened) starts them the first time it is shown; opened(key) says so.
// Nothing here reads the network. Tested in test/account-tabs.test.js.

import { tabsHtml, revealActiveTab } from './ui-parts.js';

export const WALLET_TABS = Object.freeze([
    Object.freeze({ key: 'overview', label: 'Overview' }), Object.freeze({ key: 'activity', label: 'Activity' }),
    Object.freeze({ key: 'multisig', label: 'Multisig', own: true }), Object.freeze({ key: 'security', label: 'Security', own: true })
]);
export const walletTabsFor = (isOwn) => WALLET_TABS.filter(t => isOwn || !t.own);
const paramsOf = (search) => { try { return new URLSearchParams(search || ''); } catch (e) { return new URLSearchParams(); } };

export function walletTabOf(search, isOwn = true) {
    const q = paramsOf(search);
    const want = q.get('tab') || (q.has('proxy') ? 'security' : '');   // ?proxy=Staking fills the add-proxy form (lib/validator-delegate.js)
    return walletTabsFor(isOwn).some(t => t.key === want) ? want : 'overview';
}
// What /wallet?tab=... hands on when it goes to /wallet/<address>: the connected one, or the one picked there. Nothing from any
// other page (pathname): another wallet chosen on a dashboard starts on Overview.
export function walletEntryQuery(search, pathname = '/wallet') {
    if (!/^\/wallet\/?$/.test(pathname)) return '';
    const from = paramsOf(search), to = new URLSearchParams();
    for (const k of ['tab', 'proxy']) if (from.get(k)) to.set(k, from.get(k));
    const s = String(to);
    return s ? '?' + s : '';
}
// With no wallet connected the picker opens on its own multisig part (the saved wallets and their backup).
export const pickerHash = ({ hash = '', search = '' } = {}) => (paramsOf(search).get('tab') === 'multisig' ? '#multisig' : hash || '');

// count: { total, waiting } of a multisig's pending calls. waiting: how many this browser's signer has not approved yet, null
// when the signer is not known. Only then is something said to wait for the reader; otherwise the calls are only pending.
function countHtml(count) {
    const total = Number(count && count.total) || 0, mine = count && count.waiting != null ? Number(count.waiting) : null;
    if (mine > 0) return ` <span class="ui-chip is-wait wallet-tab-count">${mine}<span class="sr-only"> ${mine === 1 ? 'approval' : 'approvals'} waiting for you</span></span>`;
    return mine === null && total > 0 ? ` <span class="ui-chip is-neutral wallet-tab-count">${total} pending</span>` : '';
}

// panels: { overview, activity, multisig, security }, each the panel's markup.
export function walletTabsHtml(active, panels, { isOwn = false, count = null } = {}) {
    const tabs = walletTabsFor(isOwn);
    return tabsHtml(tabs.map(t => ({ key: t.key, label: t.label + (t.key === 'multisig' ? countHtml(count) : '') })), active, 'data-wallet-tab', { label: 'My Account', ids: 'wallet' })
        + tabs.map(t => `
        <div class="wallet-panel" id="wallet-panel-${t.key}" role="tabpanel" aria-labelledby="wallet-tab-${t.key}"${t.key === active ? '' : ' hidden'}>${panels[t.key] || ''}
        </div>`).join('');
}

// win, doc: the page. onOpen(key): a tab shown for the first time since the frame was drawn.
export function createWalletTabs({ doc, win = null, onOpen = () => {} } = {}) {
    const bound = new WeakSet();
    let seen = new Set();
    const root = () => (doc && typeof doc.getElementById === 'function' ? doc.getElementById('wallet-dashboard') : null);
    const search = () => { try { return win.location.search || ''; } catch (e) { return ''; } };
    const tabsIn = (r) => (r ? Array.from(r.querySelectorAll('[data-wallet-tab]')) : []);
    const current = () => { const t = tabsIn(root()).find(x => x.getAttribute('aria-selected') === 'true'); return t ? t.getAttribute('data-wallet-tab') : null; };

    function address(key) {
        try {
            const u = new win.URL(win.location.href);
            if (key === 'overview') u.searchParams.delete('tab'); else u.searchParams.set('tab', key);
            if (key !== 'security') u.searchParams.delete('proxy');
            win.history.replaceState(win.history.state, '', u.pathname + u.search);   // the #section of a link goes with its tab
        } catch (e) { /* sandboxed: the tab still opens */ }
    }
    function shown(key) {
        if (seen.has(key)) return;
        seen.add(key);
        onOpen(key);
    }
    function show(key, { write = true } = {}) {
        const r = root(), tabs = tabsIn(r);
        if (!tabs.some(t => t.getAttribute('data-wallet-tab') === key)) return false;
        if (current() !== key) {
            for (const t of tabs) {
                const k = t.getAttribute('data-wallet-tab'), on = k === key;
                t.classList.toggle('active', on);
                t.setAttribute('aria-selected', String(on));
                t.setAttribute('tabindex', on ? '0' : '-1');
                const panel = doc.getElementById('wallet-panel-' + k);
                if (panel) panel.hidden = !on;
            }
            revealActiveTab(r);
            if (write) address(key);
        }
        shown(key);
        return true;
    }
    // Before anything scrolls to or focuses el: the tab it is in opens.
    function reveal(el) {
        const panel = el && typeof el.closest === 'function' ? el.closest('.wallet-panel') : null;
        if (panel && panel.hidden) show(panel.id.replace('wallet-panel-', ''));
    }
    function bind(r) {
        if (!r || bound.has(r) || typeof r.addEventListener !== 'function') return;
        bound.add(r);
        r.addEventListener('click', (e) => {
            const at = e.target && typeof e.target.closest === 'function' ? e.target : null;
            const tab = at && at.closest('[data-wallet-tab]');
            if (tab) return void show(tab.getAttribute('data-wallet-tab'));
            const link = at && at.closest('a[href^="#"]');   // a link to a section of this page: the router's handler scrolls next
            if (link) reveal(doc.getElementById(link.getAttribute('href').slice(1)));
        });
        r.addEventListener('keydown', (e) => {
            const tab = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-wallet-tab]') : null;
            if (!tab || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
            const tabs = tabsIn(r), i = tabs.indexOf(tab), n = tabs.length;
            const to = { ArrowRight: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
            if (to === undefined) return;
            e.preventDefault();
            show(tabs[to].getAttribute('data-wallet-tab'));
            tabs[to].focus();
        });
    }
    // A frame was drawn into r: its tab counts as shown (the page mounts that tab's parts itself, through onOpen).
    function drawn(r) {
        bind(r);
        seen = new Set();
        revealActiveTab(r);
        const key = current();
        if (key) shown(key);
    }
    function count(c) {
        const tab = doc && doc.getElementById('wallet-tab-multisig');
        if (!tab) return;
        const html = 'Multisig' + countHtml(c);
        if (tab.innerHTML !== html) tab.innerHTML = html;
    }
    return { from: (isOwn) => walletTabOf(search(), isOwn), reset: () => { seen = new Set(); }, drawn, show, reveal, opened: (key) => seen.has(key) && !!root() && !!doc.getElementById('wallet-panel-' + key), count };
}
