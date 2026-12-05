// /validate/stashes, "My stashes" (spec cto-team/plans/2026-11-27-nominate-more-and-my-stashes.md, section 4): every account of the
// connected wallet that has bonded PDEX (plus the stashes it is a proxy for and the stashes it controls), as cards with the
// facts polkadot.js shows plus health, one warning panel per row with its one fixing action, filters kept in the URL and
// the three create entries. The page itself signs nothing. A fixing action is a link to an existing flow, and one delegated
// handler (lib/stashes-actions.js) opens it in place: a manage form mounts the existing manage panel inside the row with the
// deps the hub passes (d.manageDeps(), script.js validateSetupDeps(false)); a stake card, Pay Out or Unstake goes through the
// one-shot wallet intent (d.openIntent). The existing flow signs, for the active account only. "Switch to this account" asks
// the session to select an account and opens nothing by itself.
//
// Reads (design 4.2): one batched chain read in the browser (lib/stashes-chain.js) for every account; then per row
// the routes: the validator status of the validator rows in batches of 16 (GET /api/validator/statuses, one request on the
// status limiter per batch, finding O1; a 429 stops the rest, which read "Could not be read"), the staking status of
// nominators, the unclaimed rewards of every bonded row. An account that is not bonded is never a row and is never in a
// request URL. Tested in test/stashes-view.test.js.
//
// d: { account, getActive(), isSame, esc, shortAddr, search (location.search), replaceShow(key), getAccounts(), refreshAccounts(),
//      waitApi(), readChain(api, opts), readQuota(api), readMinStake(api), readFree(api, addresses), fetchJson, isMultisig(a),
//      select(address, source), navigate(route), copy(text), onActiveChange(cb), setTimer, clearTimer,
//      openIntent({ kind }), manageDeps(), mountManage (tests only; else lib/validator-manage-view.js mountValidatorManage) }

import { icon, chipHtml, panelHtml, stateHtml, tabRowScroll } from './ui-parts.js';
import { stashRowModel, stashCopy, STASH_COPY, SHOW_KEYS, parseShow, filterStashes, stashCounts, rewardsFrom, rowRole } from './stashes.js';
import { handleStashAction } from './stashes-actions.js';
import { mountValidatorManage } from './validator-manage-view.js';
import { readStashChain } from './stashes-chain.js';
import { chipFor } from './validator-status-view.js';
import { restoringNoteHtml } from './wallet-aware.js';
import { tileHtml, buildCreateWalletLineHtml, filterAccounts, SEARCH_THRESHOLD } from './wallet-picker.js';
import { readNominationsQuota } from './stake-choice-sync.js';
import { enhanceInputActions } from './input-actions.js';
import { cdHtml, chunkListHtml, figureHtml } from './countdown-text.js';
import { formatPlanck } from './call-args-format.js';
import { FALLBACK_SESSION_SECONDS } from './validator-status.js';

const current = new WeakMap();
const DOWN_TEXT = 'The explorer cannot reach the chain right now. Your validator is not affected.';
const FILTERS = [['all', 'MS-02a', 'bx-layer'], ['nominators', 'MS-02b', 'bx-group'], ['validators', 'MS-02c', 'bx-server'], ['inactive', 'MS-02d', 'bx-minus-circle']];
const KIND_WORD = { nominators: 'nominators', validators: 'validators', inactive: 'inactive stashes' };
const REWARD_POLLS = 6, REWARD_POLL_MS = 4000;
const STATUS_BATCH = 16;   // lib/validator-status-api.js MAX_STATUS_BATCH
const enc = encodeURIComponent;
const soft = (p) => Promise.resolve(p).then((v) => v, () => null);

export async function mountStashesPage(el, d) {
    if (!el) return;
    const token = {};
    current.set(el, token);
    const live = () => current.get(el) === token;
    const esc = d.esc, doc = el.ownerDocument;
    const same = typeof d.isSame === 'function' ? d.isSame : (a, b) => a === b;
    const short = typeof d.shortAddr === 'function' ? d.shortAddr : (a) => `${String(a).slice(0, 8)}...${String(a).slice(-6)}`;
    const timer = typeof d.setTimer === 'function' ? d.setTimer : null;   // the page's clock (script.js passes walletSections.timer); without one the rewards are read once
    const readQuota = d.readQuota || ((api) => readNominationsQuota(api, { warn: () => {} }));
    const readMinStake = d.readMinStake || (async (api) => String((await api.query.staking.minNominatorBond()).toString()));
    const readFree = d.readFree || (async (api, list) => { const r = await api.query.system.account.multi(list); const m = {}; list.forEach((a, i) => { m[a] = String(r[i].data.free.toString()); }); return m; });
    const q = (s) => el.querySelector(s);
    const act = () => (typeof d.getActive === 'function' ? d.getActive() : d.account) || { status: 'none', address: '' };
    const first = d.account || act();

    // ── the head: one gradient tile, the title and purpose, the create entries (when a wallet is connected) ──
    const create = (kind, label) => `<button type="button" class="ui-action" data-stashes-create="${kind}">${icon('bx-plus')}${esc(label)}</button>`;
    const head = (connected) => '<section class="list-container glass ui-hairline validate-header stashes-head" aria-labelledby="stashes-title"><div class="validate-header-top">'
        + `<div class="validate-header-text"><span class="ui-tile is-brand" aria-hidden="true">${icon('bx-layer')}</span><div><h2 id="stashes-title" tabindex="-1">${esc(STASH_COPY['MS-01'])}</h2>`
        + `<p class="validate-purpose">${esc(STASH_COPY['MS-01p'])}</p></div></div>`
        + (connected ? `<div class="stashes-create">${create('stake', STASH_COPY['MS-10'])}${create('validator', STASH_COPY['MS-11'])}${create('new', STASH_COPY['MS-12'])}</div>` : '')
        + '</div></section>';
    const open = (connected) => `<div class="validate-hub stashes-page">${head(connected)}`;

    if (first.status !== 'connected' || !first.address) {
        const restoring = first.status === 'restoring';
        el.innerHTML = open(false) + (restoring ? restoringNoteHtml()
            : '<div class="validate-connect"><span class="ui-tile is-violet" aria-hidden="true">' + icon('bx-user-check') + `</span><p>${esc(STASH_COPY['MS-70'])}</p>`
            + '<a href="/wallet?returnTo=%2Fvalidate%2Fstashes" class="validate-primary" data-spa-link="true">Connect wallet</a></div>') + '</div>';
        if (typeof d.onActiveChange === 'function') { const un = d.onActiveChange((c) => { if (!live()) { un(); return; } if (c && c.current) { un(); mountStashesPage(el, { ...d, account: act() }); } }); }
        return;
    }

    el.innerHTML = open(true) + '<div id="stashes-filters-slot"></div><div id="stashes-search-slot"></div><div id="stashes-list" class="stashes-list" aria-live="polite"></div>'
        + '<div id="stashes-foot-slot"></div><div id="stashes-dialog-slot"></div></div>';

    let show = parseShow(d.search || ''), query = '', accounts = [], rows = [], limits = null, era = null, loadId = 0, detailId = 0, searchBuilt = false, api = null;
    let expanded = null;   // the stash whose row holds the manage panel (one at a time); its card is not repainted under it
    const pending = new Set();   // stash ids whose card waits for focus to leave it

    const now = () => (typeof d.now === 'function' ? d.now() : Date.now());
    const ctx = () => ({ active: act().address || '', isSame: same, limits, era, now: now() });
    // The countdown (spec 2026-11-29 sections 5 and 6): #stashes-list is aria-live="polite", so every countdown in it is
    // aria-live="off", or a tick would be read out every minute. The shared tick (d.touch) rewrites its words only.
    const quiet = ' aria-live="off"';
    const fig = (v) => { try { return formatPlanck(BigInt(String(v))) ?? '0'; } catch (e) { return '0'; } };
    // The live clock (spec 13.1 and 14.2): the figure (the compact clock, aria-live="off", and the CW-08 when-line), then
    // the CD-21 fact as the screen reader's text (sr-only, keyed to the clock); data-cd-start from eta - bondingDuration
    // x eraMs when both constants were read. With no clock, the CD-21 fact as before. The expanded chunk list keeps words.
    const unlockingHtml = (u, stash) => {
        if (!u.cd) return `<span class="stashes-sub ui-caption">${esc(u.value)}</span>`;
        const lines = u.pending.length >= 2 ? `<span class="stashes-sub ui-caption stashes-chunks"${quiet}>${chunkListHtml(u.pending, { now: now(), fig, eraMs: u.eraMs })}</span>` : '';
        const bd = era ? Number(era.bondingDuration) : 0, ms = era ? Number(era.eraMs) : 0;
        const start = bd > 0 && ms > 0 && u.cd.eta != null ? Number(u.cd.eta) - bd * ms : null;
        const key = `stash:${stash}`, figure = figureHtml(u.cd, now(), { key, start, attrs: quiet });
        return `<span class="stashes-unlock">${figure}${cdHtml(u.cd, now(), figure ? { cls: 'stashes-sub ui-caption', attrs: quiet, key, sr: true } : { cls: 'stashes-sub ui-caption', attrs: quiet })}</span>` + lines;
    };
    const touch = () => { if (typeof d.touch === 'function') d.touch(); };
    const own = () => rows.filter(r => r.via === 'own');
    const unbonded = () => accounts.filter(a => !own().some(r => same(r.account, a.address)));

    // ── cards ──
    const chipOf = (c) => (c.kind === 'kind' ? chipHtml(c.cls, c.icon, c.word, esc) : (() => { const k = chipFor(c.id || 'access', c.word, c.tone); return chipHtml(k.cls, c.icon || k.icon, c.word, esc, c.title || ''); })());
    const tagOf = (t) => chipHtml(t.id === 'MS-06b' ? 'is-neutral' : 'is-step', { 'MS-06a': 'bx-user-check', 'MS-06b': 'bx-group', 'MS-06c': 'bx-link', 'MS-06d': 'bx-transfer-alt' }[t.id], t.label, esc);
    const flowAttrs = (a) => `${a.form ? ` data-form="${esc(a.form)}"` : ''}${a.prefill ? ` data-prefill="${esc(a.prefill)}"` : ''}${a.intent ? ` data-intent="${esc(a.intent)}"` : ''}`;
    const actionHtml = (a) => `<a class="ui-action" href="${esc(a.route)}" data-spa-link="true" data-action="${esc(a.id)}"${flowAttrs(a)}>${icon('bx-chevron-right')}${esc(a.label)}</a>`;
    const switchBtn = (s, cls = 'validate-secondary') => `<button type="button" class="${cls}" data-stashes-switch data-address="${esc(s.address)}" data-source="${esc(s.source)}">${icon('bx-transfer-alt')}${esc(s.label)}</button>`;
    const menuHtml = (m, name, i) => {
        const items = m.menu.map((it) => {
            const sep = it.divider ? ' is-divided' : '';
            if (it.copy) return `<li role="none"><button type="button" role="menuitem" class="stashes-menu-item${sep}" data-stashes-copy="${esc(it.copy)}">${esc(it.label)}</button></li>`;
            if (it.id === 'switch') return `<li role="none"><button type="button" role="menuitem" class="stashes-menu-item${sep}" data-stashes-switch-menu data-address="${esc(it.address)}" data-source="${esc(it.source)}">${esc(it.label)}</button></li>`;
            return `<li role="none"><a role="menuitem" class="stashes-menu-item${sep}" href="${esc(it.route)}" data-spa-link="true" data-item="${esc(it.id)}"${m.role === 'active' ? flowAttrs(it) : ''}>${esc(it.label)}</a></li>`;
        }).join('');
        return `<div class="stashes-menu-wrap"><button type="button" class="stashes-menu-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="stashes-menu-${i}" aria-label="More for ${esc(name)}" data-stashes-menu>${icon('bx-dots-vertical-rounded')}</button>`
            + `<ul class="stashes-menu" id="stashes-menu-${i}" role="menu" hidden>${items}</ul></div>`;
    };
    const factHtml = (f) => {
        let v;
        if (f.id === 'keys') v = chipHtml(chipFor('keys', f.word, f.tone).cls, chipFor('keys', f.word, f.tone).icon, f.word, esc) + (f.hex ? ` <span class="mono ui-code">${esc(f.hex)}</span>` : '');
        else v = `<span${f.positive ? ' class="ui-positive"' : ''}>${esc(f.value)}</span>` + (f.chip ? ` ${chipHtml(chipFor(f.id, f.chip.word, f.chip.tone).cls, chipFor(f.id, f.chip.word, f.chip.tone).icon, f.chip.word, esc)}` : '');
        return `<div class="stashes-fact"><dt>${esc(f.label)}</dt><dd data-fact="${esc(f.id)}">${v}</dd></div>`;
    };
    function cardHtml(row, i) {
        const id = `stash-name-${i}`;
        const acc = accounts.find(a => same(a.address, row.account)) || {};
        const tile = tileHtml(row.source || acc.source || '', esc);
        const name = row.name || acc.name || short(row.account || row.stash);
        const who = (n, a, tags = '') => `<div class="stashes-id">${tile}<div class="stashes-who"><h3 class="stashes-name" id="${id}">${esc(n)}</h3><p class="stashes-addr"><span class="mono" title="${esc(a)}">${esc(short(a))}</span>${tags}</p></div></div>`;
        if (row.loading) return `<article class="list-container glass stashes-card is-loading" data-stash="${esc(row.stash)}" tabindex="-1" aria-labelledby="${id}"><div class="stashes-top">${who(name, row.stash)}</div>${stateHtml('loading', 'Reading the chain', { esc })}</article>`;
        const m = stashRowModel(row, ctx());
        if (m.failed) return `<article class="list-container glass stashes-card is-failed" data-stash="${esc(row.stash)}" tabindex="-1" aria-labelledby="${id}"><div class="stashes-top">${who(name, row.stash)}</div>`
            + `<p class="stashes-failed">${esc(STASH_COPY['MS-71'])}</p><button type="button" class="validate-secondary" data-stashes-retry>${icon('bx-refresh')}Try again</button></article>`;
        const bonded = m.facts.find(f => f.id === 'bonded'), unlocking = m.facts.find(f => f.id === 'unlocking');
        const grid = m.facts.filter(f => f.id !== 'bonded' && f.id !== 'unlocking');
        const topAction = m.manageLink ? `<a class="validate-secondary" href="${esc(m.manageLink.route)}" data-spa-link="true">${esc(m.manageLink.label)}</a>`
            : m.switchTo && !m.panel ? switchBtn(m.switchTo) : '';
        const line = m.switchTo && !m.panel ? `<p class="stashes-switch-line ui-caption">${esc(m.switchTo.line)}</p>` : '';
        let panel = '';
        if (m.panel) {
            const err = m.panel.tone === 'error';
            const tail = m.fix ? actionHtml(m.fix) : m.switchTo ? `<p class="stashes-switch-line ui-caption">${esc(m.switchTo.line)}</p>${switchBtn(m.switchTo)}` : '';
            panel = panelHtml(err ? 'is-error' : 'is-warn', err ? 'bx-error-circle' : 'bx-error', `<p>${esc(m.panel.text)}</p>${tail}`, { tag: 'div' })
                + m.also.map(a => `<p class="stashes-also"><a class="item-link" href="${esc(a.action.route)}" data-spa-link="true"${m.fix ? flowAttrs(a.action) : ''}>${esc(a.text)}</a></p>`).join('');
        }
        return `<article class="list-container glass stashes-card${m.role === 'active' ? ' is-active' : ''}" data-stash="${esc(row.stash)}" tabindex="-1" aria-labelledby="${id}">`
            + `<div class="stashes-top">${who(m.name, row.stash, m.tags.map(tagOf).join(''))}`
            + `<div class="stashes-chips">${m.chips.map(chipOf).join('')}${m.stateText ? `<span class="stashes-state">${esc(m.stateText)}</span>` : ''}</div>`
            + `<div class="stashes-bonded" data-fact="bonded"><span class="stashes-label">${esc(bonded.label)}</span> <span class="stashes-value">${esc(bonded.value)}</span>`
            + (bonded.chip ? ` ${chipHtml(chipFor('stake', bonded.chip.word, bonded.chip.tone).cls, chipFor('stake', bonded.chip.word, bonded.chip.tone).icon, bonded.chip.word, esc)}` : '')
            + (bonded.sub ? `<span class="stashes-sub ui-caption">${esc(bonded.sub)}</span>` : '') + (unlocking ? unlockingHtml(unlocking, row.stash) : '') + '</div>'
            + `<div class="stashes-actions">${topAction}${menuHtml(m, m.name, i)}</div></div>${line}`
            + `<dl class="stashes-facts">${grid.map(factHtml).join('')}</dl>${panel}</article>`;
    }

    // ── slots ──
    const listEl = () => q('#stashes-list');
    function paintFilters() {
        const slot = q('#stashes-filters-slot');
        if (!slot) return;
        if (!rows.length) { slot.innerHTML = ''; return; }
        const counts = stashCounts(rows);
        slot.innerHTML = '<div class="stashes-filters" role="group" aria-label="Filter stashes">' + FILTERS.map(([key, id, ico]) =>
            `<button type="button" class="ui-chip stashes-chip" data-show="${key}" aria-pressed="${show === key}">${icon(ico)}${esc(STASH_COPY[id])} <span class="stashes-count">${counts[key]}</span></button>`).join('') + '</div>';
    }
    function paintSearch() {
        const slot = q('#stashes-search-slot');
        if (!slot) return;
        if (rows.length <= SEARCH_THRESHOLD) { slot.innerHTML = ''; searchBuilt = false; return; }
        if (searchBuilt) return;
        slot.innerHTML = '<div class="stashes-search"><label class="stashes-label" for="stashes-search">Find a stash</label>'
            + '<input id="stashes-search" type="search" data-input-kind="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Search by name or address" aria-describedby="stashes-search-count">'
            + '<p id="stashes-search-count" class="ui-caption" role="status" aria-live="polite"></p></div>';
        searchBuilt = true;
        const input = q('#stashes-search');
        enhanceInputActions(slot);
        input.addEventListener('input', () => { query = input.value; paintList(); });
    }
    function visibleRows() {
        let list = filterStashes(rows, show);
        if (query.trim()) {
            const keep = filterAccounts(list.map(r => ({ address: r.stash, name: r.name || (accounts.find(a => same(a.address, r.account)) || {}).name || '' })), query, same).map(a => a.address);
            list = list.filter(r => keep.includes(r.stash));
        }
        return list;
    }
    function paintFoot() {
        const slot = q('#stashes-foot-slot');
        if (!slot) return;
        const n = rows.length ? unbonded().length : 0;
        slot.innerHTML = n ? `<p class="stashes-foot ui-caption">${esc(n === 1 ? STASH_COPY['MS-73s'] : stashCopy('MS-73', { n }))}</p>` : '';
    }
    function paintList() {
        const list = listEl();
        if (!list) return;
        expanded = null;   // a repaint of the list closes an open panel (no half-filled form survives, 4.6)
        if (!rows.length) { list.innerHTML = ''; return; }
        const vis = visibleRows();
        if (rows.every(r => r.loading)) { list.innerHTML = rows.map(cardHtml).join(''); return; }
        if (!vis.length && !query.trim()) {
            list.innerHTML = `<div class="stashes-filter-empty ui-empty"><p>${esc(stashCopy('MS-72', { kind: KIND_WORD[show] || show }))}</p><button type="button" class="validate-text-btn" data-stashes-show-all>Show all</button></div>`;
        } else list.innerHTML = vis.map((r) => cardHtml(r, rows.indexOf(r))).join('');
        const count = q('#stashes-search-count');
        if (count) count.textContent = query.trim() ? (vis.length === 1 ? '1 stash matches' : vis.length ? `${vis.length} stashes match` : 'No stashes match') : '';
        touch();
    }
    function paintCard(row) {
        const list = listEl();
        const cur = list && list.querySelector(`[data-stash="${CSS_ESC(row.stash)}"]`);
        if (!cur || expanded === row.stash) return;
        const doPaint = () => { const again = listEl() && listEl().querySelector(`[data-stash="${CSS_ESC(row.stash)}"]`); if (!again) return; const t = doc.createElement('div'); t.innerHTML = cardHtml(row, rows.indexOf(row)); again.replaceWith(t.firstElementChild); touch(); };
        const a = doc.activeElement;
        if (a && a !== doc.body && cur.contains(a)) { if (!pending.has(row.stash)) { pending.add(row.stash); cur.addEventListener('focusout', () => { pending.delete(row.stash); doPaint(); }, { once: true }); } return; }
        doPaint();
        paintFilters();
    }
    const CSS_ESC = (s) => String(s).replace(/"/g, '\\"');
    function paintAll() { paintFilters(); paintSearch(); paintList(); paintFoot(); }
    function emptyState() {
        const list = listEl();
        list.innerHTML = `<div class="ui-empty stashes-empty"><p>${esc(stashCopy('MS-74', { n: accounts.length }))}</p><div class="stashes-empty-actions">`
            + `<button type="button" class="validate-primary" data-stashes-create="stake">${esc(STASH_COPY['MS-10'])}</button>`
            + `<button type="button" class="ui-action" data-stashes-create="validator">${icon('bx-plus')}${esc(STASH_COPY['MS-11'])}</button>`
            + `<button type="button" class="validate-text-btn" data-stashes-create="new">${esc(STASH_COPY['MS-12'])}</button></div></div>`;
    }

    // ── the reads ──
    const pool = async (items, n, fn) => { let i = 0; await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]); })); };
    async function loadRewards(r, mine) {
        for (let k = 0; k < REWARD_POLLS; k++) {
            let body;
            try { body = await d.fetchJson(`/api/staking-rewards/${enc(r.stash)}`); } catch (e) { if (live() && mine()) { r.rewards = { state: 'failed' }; paintCard(r); } return; }
            if (!live() || !mine()) return;
            r.rewards = rewardsFrom(body);
            paintCard(r);
            if (r.rewards.state !== 'checking') return;
            if (!timer) return;
            await new Promise((res) => timer(res, REWARD_POLL_MS));
            if (!live() || !mine()) return;
        }
        r.rewards = { state: 'failed' }; paintCard(r);
    }
    async function loadDetails() {
        const id = ++detailId, mine = () => detailId === id;
        let limited = false;
        const real = rows.filter(r => !r.failed && !r.loading);
        const one = (kind, path, set, fail) => async (r) => {
            if (limited) { fail(r); if (live() && mine()) paintCard(r); return; }
            try { set(r, await d.fetchJson(path(r.stash))); } catch (e) { fail(r); if (e && e.status === 429) limited = true; }
            if (live() && mine()) paintCard(r);
        };
        // The validator rows, 16 to a request (O1): the answer is in the order asked, one { address, error } per failed read.
        const statuses = async (list) => {
            for (let i = 0; i < list.length; i += STATUS_BATCH) {
                const chunk = list.slice(i, i + STATUS_BATCH);
                if (!limited) {
                    try {
                        const body = await d.fetchJson(`/api/validator/statuses?addresses=${chunk.map(r => enc(r.stash)).join(',')}`);
                        const got = body && Array.isArray(body.statuses) ? body.statuses : [];
                        chunk.forEach((r, k) => { const b = got.find(x => x && same(x.address, r.stash)) || got[k]; if (b && !b.error && same(b.address, r.stash)) r.status = b; else r.statusFailed = true; });
                    } catch (e) { chunk.forEach(r => { r.statusFailed = true; }); if (e && e.status === 429) limited = true; }
                } else chunk.forEach(r => { r.statusFailed = true; });
                if (live() && mine()) chunk.forEach(paintCard);
            }
        };
        await Promise.all([
            statuses(real.filter(r => r.kind === 'validator')),
            pool(real.filter(r => r.kind === 'nominator'), 2, one('staking', (s) => `/api/account/${enc(s)}/staking-status`, (r, b) => { r.nominator = b; }, (r) => { r.nominatorFailed = true; })),
            pool(real, 3, (r) => loadRewards(r, mine))
        ]);
    }
    async function load() {
        const id = ++loadId;
        const fresh = () => live() && loadId === id;
        const a0 = act();
        let list = null;
        try { list = await d.getAccounts(); } catch (e) { list = null; }
        if (!fresh()) return;
        accounts = (Array.isArray(list) && list.length ? list : [{ address: a0.address, name: '', source: a0.source || '' }])
            .filter((a, i, all) => all.findIndex(b => same(b.address, a.address)) === i);
        if (!accounts.some(a => same(a.address, a0.address))) accounts.unshift({ address: a0.address, name: '', source: a0.source || '' });   // a multisig or a typed address is not in any extension
        rows = accounts.map(a => ({ stash: a.address, account: a.address, name: a.name || '', source: a.source || '', loading: true }));
        paintFilters(); paintSearch(); paintList(); paintFoot();
        const proxiedP = soft(d.fetchJson(`/api/proxied-stashes/${enc(a0.address)}`));
        const paramsP = soft(d.fetchJson('/api/validator/params'));
        let chain, params, proxied;
        try {
            api = await d.waitApi();
            if (!api) throw new Error('no chain connection');
            const [pb, pr] = await Promise.all([proxiedP, paramsP]);
            params = pr; proxied = pb && Array.isArray(pb.stashes) ? pb.stashes : [];
            chain = await d.readChain(api, { accounts: accounts.map(a => a.address), proxied, isSame: same });
        } catch (e) {
            if (!fresh()) return;
            rows = []; paintFilters(); paintSearch(); paintFoot();
            listEl().innerHTML = `<section class="stashes-down"><div class="ui-panel is-warn">${icon('bx-error')}<div class="ui-panel-body"><p class="ui-panel-title">${esc(DOWN_TEXT)}</p>`
                + `<button type="button" class="validate-secondary" data-validate-action="retry">Retry</button></div></div></section>`;
            return;
        }
        if (!fresh()) return;
        const quota = await soft(readQuota(api));
        if (!fresh()) return;
        const sps = chain.consts && chain.consts.sessionsPerEra;
        limits = { minValidatorBond: params ? params.minValidatorBond ?? null : null, minCommission: params ? params.minCommission ?? null : null,
            historyDepth: chain.consts ? chain.consts.historyDepth : null, currentEra: chain.era ? chain.era.current : null,
            eraSeconds: sps ? sps * FALLBACK_SESSION_SECONDS : null, maxNominations: quota };
        era = chain.era ? { active: chain.era.active ?? null, current: chain.era.current ?? null, start: chain.era.start ?? null, eraMs: chain.consts ? chain.consts.eraMs ?? null : null, bondingDuration: chain.consts ? chain.consts.bondingDuration ?? null : null } : null;
        rows = (chain.rows || []).map(r => {
            const acc = accounts.find(a => same(a.address, r.account)) || {};
            return { ...r, name: acc.name || '', source: acc.source || '', multisig: !!(typeof d.isMultisig === 'function' && d.isMultisig(r.stash)),
                status: null, statusFailed: false, nominator: null, nominatorFailed: false, rewards: { state: 'checking' } };
        });
        if (!rows.length) { paintFilters(); paintSearch(); paintFoot(); emptyState(); return; }
        paintAll();
        loadDetails().catch(() => {});
    }

    // ── what the page does: filters, switch, menu, dialogs ──
    function setShow(key) {
        if (!SHOW_KEYS.includes(key)) return;
        show = key;
        paintFilters(); paintList();
        if (typeof d.replaceShow === 'function') d.replaceShow(key);
        const row = q('.stashes-filters'), btn = row && row.querySelector(`[data-show="${key}"]`);
        if (row && btn) { const l = tabRowScroll({ tabLeft: btn.offsetLeft, tabWidth: btn.offsetWidth, viewLeft: row.scrollLeft, viewWidth: row.clientWidth }); if (l !== row.scrollLeft) row.scrollLeft = l; }
    }
    function switchTo(address, source) {
        if (typeof d.select === 'function') d.select(address, source || '');
        paintAll();
        const card = listEl().querySelector(`[data-stash="${CSS_ESC(address)}"]`);
        if (card && typeof card.focus === 'function') card.focus();
    }
    function closeMenus(except) { for (const b of el.querySelectorAll('[data-stashes-menu][aria-expanded="true"]')) { if (b === except) continue; b.setAttribute('aria-expanded', 'false'); const u = b.nextElementSibling; if (u) u.hidden = true; } }
    let dialog = null;
    function openDialog({ title, body, opener }) {
        closeDialog(false);
        const slot = q('#stashes-dialog-slot');
        const wrap = doc.createElement('div');
        wrap.className = 'confirm-dialog-backdrop stashes-dialog-backdrop';
        wrap.innerHTML = `<div class="stashes-dialog" role="dialog" aria-modal="true" aria-labelledby="stashes-dialog-title"><h3 id="stashes-dialog-title" tabindex="-1">${esc(title)}</h3>${body}`
            + `<div class="stashes-dialog-actions"><button type="button" class="validate-secondary" data-stashes-close>${esc(STASH_COPY['MS-83c'])}</button></div></div>`;
        slot.appendChild(wrap);
        const box = wrap.querySelector('.stashes-dialog');
        dialog = { wrap, opener: opener || doc.activeElement };
        box.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') { e.stopPropagation(); closeDialog(true); return; }
            if (e.key !== 'Tab') return;
            const f = Array.from(box.querySelectorAll('button, a[href]')).filter(x => !x.disabled);
            if (!f.length) return;
            const i = f.indexOf(doc.activeElement);
            if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
        });
        wrap.addEventListener('click', (e) => { if (e.target === wrap) closeDialog(true); });
        const h = box.querySelector('h3'); if (h && typeof h.focus === 'function') h.focus();
        return box;
    }
    function closeDialog(restore) {
        if (!dialog) return;
        const { wrap, opener } = dialog; dialog = null;
        wrap.remove();
        if (restore && opener && typeof opener.focus === 'function' && opener.isConnected !== false) opener.focus();
    }
    async function openChooser(kind, opener) {
        const target = kind === 'stake' ? 'stake' : 'validate/setup';
        const a = act().address;
        if (!own().some(r => same(r.account, a))) { if (typeof d.navigate === 'function') d.navigate(target); return; }
        const free = unbonded();
        const title = STASH_COPY[kind === 'stake' ? 'MS-60' : 'MS-61'];
        if (!free.length) {
            const box = openDialog({ title, opener, body: `<p>${esc(STASH_COPY['MS-62'])}</p><p><button type="button" class="validate-text-btn" data-stashes-create-new>${esc(STASH_COPY['MS-12'])}</button></p>` });
            return box;
        }
        const box = openDialog({ title, opener, body: '<ul class="stashes-picks">' + free.map(x => `<li><button type="button" class="stashes-pick" data-stashes-pick="${esc(x.address)}" data-source="${esc(x.source || '')}" data-target="${target}">`
            + `${tileHtml(x.source || '', esc)}<span class="stashes-pick-main"><span class="stashes-pick-name">${esc(x.name || short(x.address))}</span><span class="mono ui-caption">${esc(short(x.address))}</span></span>`
            + `<span class="stashes-pick-free ui-caption" data-free="${esc(x.address)}"></span></button></li>`).join('') + '</ul>' });
        const balances = api ? await soft(readFree(api, free.map(x => x.address))) : null;
        if (balances) for (const x of free) { const s = box.querySelector(`[data-free="${CSS_ESC(x.address)}"]`); const v = balances[x.address]; if (s && v != null) s.textContent = `${formatPlanck(String(v)) ?? '0'} PDEX`; }
    }
    async function openNewStash(opener) {
        const [min, p] = [api ? await soft(readMinStake(api)) : null, limits && limits.minValidatorBond];
        const fmt = (v) => (v == null ? 'unknown' : formatPlanck(String(v)) ?? 'unknown');
        openDialog({ title: STASH_COPY['MS-12'], opener, body: '<ol class="stashes-steps">'
            + `<li><p>${esc(STASH_COPY['MS-80'])}</p>${buildCreateWalletLineHtml()}</li>`
            + `<li><p>${esc(stashCopy('MS-81', { minStake: fmt(min), minValidatorBond: fmt(p) }))}</p><a class="validate-secondary" href="/wallet" data-spa-link="true" data-stashes-send>${esc(STASH_COPY['MS-83a'])}</a></li>`
            + `<li><p>${esc(STASH_COPY['MS-82'])}</p><button type="button" class="validate-secondary" data-stashes-refresh>${icon('bx-refresh')}${esc(STASH_COPY['MS-83b'])}</button></li></ol>` });
    }

    el.addEventListener('click', async (e) => {
        if (!live()) return;
        const t = e.target && e.target.closest ? e.target : null;
        if (!t) return;
        if (handleStashAction(e, { manage: openManage, intent: typeof d.openIntent === 'function' ? (i) => d.openIntent(i) : null })) { closeMenus(null); return; }
        let b;
        if ((b = t.closest('[data-show]')) && b.closest('.stashes-filters')) return setShow(b.getAttribute('data-show'));
        if (t.closest('[data-stashes-show-all]')) return setShow('all');
        if ((b = t.closest('[data-stashes-switch], [data-stashes-switch-menu]'))) return switchTo(b.getAttribute('data-address'), b.getAttribute('data-source'));
        if ((b = t.closest('[data-stashes-create]'))) return openChooser2(b.getAttribute('data-stashes-create'), b);
        if (t.closest('[data-stashes-create-new]')) { const o = dialog && dialog.opener; closeDialog(false); return openNewStash(o); }
        if (t.closest('[data-stashes-close]')) return closeDialog(true);
        if ((b = t.closest('[data-stashes-pick]'))) { const addr = b.getAttribute('data-stashes-pick'), src = b.getAttribute('data-source'), target = b.getAttribute('data-target'); closeDialog(false); if (typeof d.select === 'function') d.select(addr, src || ''); if (typeof d.navigate === 'function') d.navigate(target); return; }
        if (t.closest('[data-stashes-refresh]')) { try { const l = await d.refreshAccounts(); if (!live()) return; if (Array.isArray(l) && l.length) accounts = l; } catch (err) { /* keep the list */ } return load(); }
        if (t.closest('[data-stashes-retry], [data-validate-action="retry"]')) return load();
        if ((b = t.closest('[data-stashes-copy]'))) { if (typeof d.copy === 'function') d.copy(b.getAttribute('data-stashes-copy')); closeMenus(null); return; }
        if ((b = t.closest('[data-stashes-menu]'))) { const u = b.nextElementSibling, openNow = b.getAttribute('aria-expanded') !== 'true'; closeMenus(b); b.setAttribute('aria-expanded', String(openNow)); if (u) u.hidden = !openNow; return; }
        closeMenus(null);
    });
    el.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        const b = el.querySelector('[data-stashes-menu][aria-expanded="true"]');
        if (b) { closeMenus(null); if (typeof b.focus === 'function') b.focus(); }
    });
    const openChooser2 = (kind, opener) => (kind === 'new' ? openNewStash(opener) : openChooser(kind, opener));

    // A manage form (4.5, 4.6): the existing panel inside the row, on that form; only for the active account's own row.
    function openManage(a) {
        const deps = typeof d.manageDeps === 'function' ? d.manageDeps() : null;
        const row = rows.find(r => r.stash === a.stash);
        if (!deps || !row || row.loading || row.failed || rowRole(row, ctx()) !== 'active') return false;
        const card = listEl() && listEl().querySelector(`[data-stash="${CSS_ESC(row.stash)}"]`);
        if (!card) return false;
        for (const other of listEl().querySelectorAll('[data-stashes-manage]')) if (!card.contains(other)) other.remove();   // one row expanded at a time
        let slot = card.querySelector('[data-stashes-manage]');
        if (!slot) { slot = doc.createElement('div'); slot.className = 'stashes-manage ui-ruled-top'; slot.setAttribute('data-stashes-manage', ''); card.appendChild(slot); }
        expanded = row.stash;
        const mount = typeof d.mountManage === 'function' ? d.mountManage : mountValidatorManage;
        Promise.resolve(mount(slot, deps, { stash: row.stash, model: row.status || {}, start: a.form, prefill: a.prefill, refresh: () => { expanded = null; return load(); } })).catch(() => {});
        return true;
    }

    if (typeof d.onActiveChange === 'function') {
        const un = d.onActiveChange((c) => {
            if (!live()) { un(); return; }
            if (!c || !c.current || c.reason === 'connect') { un(); mountStashesPage(el, { ...d, account: act() }); return; }
            paintAll();
        });
    }
    await load();
}
