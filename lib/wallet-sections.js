// My Account in sections (sprint R3 of design cto-team/plans/2026-11-22-post-action-refresh-design.md, section 6; UX spec
// 2026-11-22-post-action-refresh-ux.md, rules U2 to U5 and section 9). DOM-light: markup builders, and patches that touch
// only the nodes whose data changed.
//
// renderWalletDashboard paints the FRAME once per account and entry (frameHtml): every section has a stable container,
//   wsec-head (the name, #wallet-head-name), wsec-summary (the tiles), wallet-actions-slot (the action bar), then the
//   tabs (lib/wallet-tabs.js): wallet-locks-slot, wallet-nominations-slot, wallet-apr-card, wallet-validator-slot in
//   Overview (and wallet-public-section on another account's page); wsec-rewards, wsec-recent-tx in Activity; wallet-multisig-slot, wallet-multisig-tools in Multisig;
//   wallet-advanced-section in Security.
// draw(root, data, opts) paints it, and every later copy for the same account, wallet session and page entry goes into the
//   frame on screen: the name, the tiles and the action bar follow the new copy at once, and no form is rebuilt, so typed
//   input stays and no figure is kept back for it. A new session or entry draws a new frame.
// After an action the page is not drawn again: refresh(address) reads /api/wallet once (no snapshot paint, no frame) and
// patches each section from the new copy, and a section whose data did not change is not touched at all. The stake
// figures and the payout part keep their own rules: the copy goes through the stake part (adopt, overlay, paint; a chain
// read newer than the copy keeps its figures) and the payout part (paint). A copy older than the one already drawn (a
// node behind) is not drawn. The locks panel, the multisig and validator cards and the price chart follow on their own.
//
// The name follows the block (UX section 9, identity: SET): an IdentitySet or IdentityCleared for this account records
// the name in the known results (lib/action-effects.js), and it is drawn at once and kept over any server copy that has
// not indexed that block. A replaced block withdraws it, and the server's name comes back.
//
// The proxy list (UX section 9, proxies): a row the block proves removed shows "Removed in block #N" (S5) for T3, then
// leaves, and stays out until the server's chain read has that block. The add-proxy form is never repainted.
//
// The action bar has one delegated listener on the dashboard (bindWalletActions), bound once, so a patched bar never
// binds twice; a closed (disabled) button opens nothing.
//
// Fidelity review 2026-11-24 (cto-team/plans/2026-11-24-fidelity-review-locks-stake-refresh.md, area 3; UX section 9,
// CATCH-UP): what the server catches up with later says so. Recent Transactions (tx.recent), Recent Staking Rewards and
// the rewards line (rewards.claimed) carry S1 "Updating" in the card header after T1, kept at least T2; when the core gives
// up, the chip goes and S11 with "Reload this section" (S12) is the card's first line. The Claimed Rewards tile carries
// the bare S1 mark in its label row, and S14 "May be behind" at the deadline. A later copy that has the block takes
// them off, drawn or not. A proxy change included in this tab is announced (A1g); another tab's is not.

//
// Claimed Rewards follows the block (lib/account-figures.js): what a transaction's own Rewarded events paid this account is
// added to the server's total until the rewards index has that block (its watermark, or a row of that block in the copy),
// never twice; a replaced block takes it off. In memory only. No "Updating" while the tile shows it.

import { stakeButtonHtml, stakedTileHtml, pdexOf } from './stake-refresh.js';
import { LEDGER_UNSETTLED } from './stake-plan.js';
import { caughtUp, samePayload } from './freshness.js';
import { chipHtml, icon } from './ui-parts.js';
import { say, REFRESH_UI, STRINGS } from './refresh-ui.js';
import { createRefreshIndicator, announcer } from './gov-post-action.js';
import { createWalletTabs, walletTabsHtml } from './wallet-tabs.js';

export const IDENTITY_KEY = 'name';
export const proxyKey = (delegate, type, delay) => `${delegate}:${type}:${delay}`;   // one row: the same delegate and type can be set at two delays
const FIELD = /^(INPUT|TEXTAREA|SELECT)$/;
const SEND_CLOSED = 'No transferable balance available.';
// The one sentence on the closed signing buttons after a failed balances read (script.js, three places; review R1).
export const WALLET_ACTIONS_CLOSED = 'Balances could not be refreshed. Reload before sending or staking.';
// The CATCH-UP cards and the domain each one waits for; name is the {Section name} of A3 to A5 (the rewards card is named by
// its title: "Average APR" for a nominator, "Validator earnings" for a validator).
const aprName = (doc) => { const el = doc && doc.getElementById('wallet-apr-title'); return (el && el.textContent.trim()) || 'Staking earnings'; };
export const CATCH_UP_CARDS = Object.freeze([
    Object.freeze({ page: 'wallet-tx', name: 'Recent transactions', domain: 'tx.recent', hosts: Object.freeze({ header: '#wsec-recent-tx .list-header h2', card: '#wsec-recent-tx' }) }),
    Object.freeze({ page: 'wallet-rewards', name: 'Recent staking rewards', domain: 'rewards.claimed', hosts: Object.freeze({ header: '#wsec-rewards .list-header h2', card: '#wsec-rewards' }) }),
    Object.freeze({ page: 'wallet-apr', name: aprName, domain: 'rewards.claimed', hosts: Object.freeze({ header: '#wallet-apr-card .list-header h2', card: '#wallet-apr-card' }) })
]);
const UNSTAKE_CLOSED = 'No active bond to unstake.';
const json = (v) => { try { return JSON.stringify(v === undefined ? null : v); } catch (e) { return String(v); } };

// ── the page does not jump (U3): the first section still on screen keeps its place across a patch ──
function anchorOf(root) {
    if (!root || !root.children) return null;
    for (const el of Array.from(root.children).flatMap(c => (c.classList && c.classList.contains('wallet-panel') ? Array.from(c.children) : [c]))) {   // in the open tab: its own sections
        let r = null;
        try { r = el.getBoundingClientRect(); } catch (e) { r = null; }
        if (r && r.bottom > 0) return el;
    }
    return null;
}
export function keepScroll(fn, { win = null, root = null } = {}) {
    const anchor = anchorOf(root);
    const top = () => { try { return anchor.getBoundingClientRect().top; } catch (e) { return null; } };
    const before = anchor ? top() : null;
    const out = fn();
    if (before != null && win && typeof win.scrollBy === 'function') {
        const after = top();
        if (after != null && after !== before) win.scrollBy(0, after - before);   // Safari has no overflow-anchor
    }
    return out;
}

// One section's markup. Equal markup: nothing is touched ('same'). A section holding the focused field waits until that
// field loses focus ('deferred', U4, U5). Otherwise only this section is replaced ('replaced').
export function patchSection(el, html, { doc = el && el.ownerDocument, win = doc && doc.defaultView, root = null } = {}) {
    if (!el) return 'none';
    if (doc && typeof doc.createElement === 'function') {
        const probe = doc.createElement('div');
        probe.innerHTML = html;
        if (probe.innerHTML === el.innerHTML) return 'same';
    }
    const active = doc && doc.activeElement;
    if (active && active !== el && typeof el.contains === 'function' && el.contains(active) && FIELD.test(active.tagName || '')) {
        el._wsecPending = html;
        if (!el._wsecWaiting && typeof el.addEventListener === 'function') {
            el._wsecWaiting = true;
            const later = () => Promise.resolve().then(() => {
                const a = doc.activeElement;
                if (a && el.contains(a) && FIELD.test(a.tagName || '')) return;   // still typing in this section
                el.removeEventListener('focusout', later);
                el._wsecWaiting = false;
                const h = el._wsecPending;
                el._wsecPending = undefined;
                if (h !== undefined) patchSection(el, h, { doc, win, root });
            });
            el.addEventListener('focusout', later);
        }
        return 'deferred';
    }
    el._wsecPending = undefined;
    keepScroll(() => { el.innerHTML = html; }, { win, root: root || (doc && typeof doc.getElementById === 'function' ? doc.getElementById('wallet-dashboard') : null) });
    return 'replaced';
}

// ── the action bar ──
const bound = new WeakMap();
export function bindWalletActions(root, handlers) {
    if (!root || typeof root.addEventListener !== 'function') return false;
    const first = !bound.has(root);
    bound.set(root, handlers || {});
    if (!first) return false;
    root.addEventListener('click', (e) => {
        const btn = e.target && typeof e.target.closest === 'function' ? e.target.closest('button.wallet-action-btn[id], button#wallet-act-identity') : null;
        if (!btn || btn.disabled || !root.contains(btn)) return;
        const h = (bound.get(root) || {})[btn.id];
        if (typeof h === 'function') h(e);
    });
    return true;
}

// The one copy of the action bar. Unstake is closed while the bonded state is unsettled (the stake card's rule).
export function actionBarHtml(data, { esc, stakeable = 0, payoutButton = '' } = {}) {
    const staking = (data && data.staking) || {};
    const unstake = Number(staking.activeStaked || 0) > 0 && staking.ledgerRead !== LEDGER_UNSETTLED;
    return `<div class="wallet-action-bar" id="wallet-action-bar">
        <button class="wallet-action-btn primary" id="wallet-act-send"${stakeable > 0 ? '' : ` disabled title="${SEND_CLOSED}"`}>
            <i class='bx bx-paper-plane'></i>
            <div><strong>Send PDEX</strong><span>Transfer to any Polkadex address</span></div>
        </button>
        ${stakeButtonHtml(staking, esc)}
        ${payoutButton}
        <button class="wallet-action-btn" id="wallet-act-unstake"${unstake ? '' : ` disabled title="${UNSTAKE_CLOSED}"`}>
            <i class='bx bx-minus-circle'></i>
            <div><strong>Unstake</strong><span>Begin the unbonding period</span></div>
        </button>
    </div>`;
}

// Update identity sits in the head, not in the bar, and follows the bar: shown while the bar is, hidden with the read-only
// callout. A new copy re-opens it, as it re-opens the bar's buttons; a page blocked for stale balances closes both again.
const identityWord = (d) => (d && d.identity && d.identity !== 'Unknown' ? 'Update identity' : 'Set identity');
export function syncIdentityButton(doc, d) {
    const b = doc && typeof doc.getElementById === 'function' ? doc.getElementById('wallet-act-identity') : null;
    if (!b) return;
    b.hidden = !doc.getElementById('wallet-action-bar');
    for (const a of ['disabled', 'title']) if (b.hasAttribute(a)) b.removeAttribute(a);
    const word = b.querySelector('span');
    if (word && word.textContent !== identityWord(d)) word.textContent = identityWord(d);
}

// The bar follows new markup button by button: the nodes stay (focus stays, U4), only the attributes and words that
// differ change. A different set of buttons, or the read-only callout, is swapped whole.
const BAR_ATTRS = ['disabled', 'title', 'aria-disabled', 'aria-describedby'];
export function syncActionBar(slot, html, { doc = slot && slot.ownerDocument, win = null, root = null } = {}) {
    if (!slot || !doc || typeof doc.createElement !== 'function') return 'none';
    const box = doc.createElement('div');
    box.innerHTML = html;
    const want = box.querySelector('#wallet-action-bar');
    const have = slot.querySelector('#wallet-action-bar');
    const shape = (bar) => Array.from(bar.children).map(c => `${c.tagName}#${c.id}`).join(',');
    if (!want || !have || shape(want) !== shape(have)) return patchSection(slot, html, { doc, win, root }) === 'same' ? 'same' : 'replaced';
    let changed = false;
    Array.from(want.children).forEach((w, i) => {
        const h = have.children[i];
        if (w.tagName !== 'BUTTON') {
            if (h.textContent !== w.textContent) { h.textContent = w.textContent; changed = true; }
            return;
        }
        for (const a of BAR_ATTRS) {
            const v = w.getAttribute(a);
            if (v == null) { if (h.hasAttribute(a)) { h.removeAttribute(a); changed = true; } }
            else if (h.getAttribute(a) !== v) { h.setAttribute(a, v); changed = true; }
        }
        const wi = w.querySelector('div'), hi = h.querySelector('div');
        if (wi && hi && wi.innerHTML !== hi.innerHTML) { hi.innerHTML = wi.innerHTML; changed = true; }
    });
    return changed ? 'synced' : 'same';
}

// ── markup of the other sections ──
// The My Account head (phone-width spec 2.1): the name row, drawn as the head of every page (the h1, outside the card), then a
// card with the address in full (it wraps) and Copy address beside it. The copy button sits outside .list-header. Exported so the preview tool draws the real head.
export function headHtml(data, c = {}, { esc, name = null } = {}) {
    return `<div id="wsec-head">
            <div class="list-header ui-page-head wallet-head">
                <div class="ui-page-head-title"><h1 class="ui-page-title"><span id="wallet-head-name">${name ? esc(name) : 'My Account'}</span></h1>${c.help || ''}</div>
                <div class="ui-page-head-actions wallet-head-actions">
                    ${c.historyLink || ''}
                    ${c.isOwn ? `<button type="button" id="wallet-act-identity" class="validate-secondary"${/id="wallet-action-bar"/.test(c.bar || '') ? '' : ' hidden'}>${icon('bx-id-card')}<span>${identityWord(data)}</span></button>` : ''}
                    <button type="button" id="wallet-switch-btn" class="validate-secondary"${c.canSwitch ? '' : ' hidden'}>${icon('bx-transfer-alt')}Switch wallet</button>
                    ${c.isOwn ? `<button type="button" id="wallet-disconnect-btn" class="validate-secondary">${icon('bx-log-out')}Disconnect</button>` : ''}
                </div>
            </div>
            <div class="list-container glass">
            <div class="wallet-head-address">
                <div id="wallet-viewing-slot" data-address="${esc(data.address)}">${c.viewing || ''}</div>
                <div class="wallet-head-addr-row" data-address="${esc(data.address)}">
                    <a href="/account/${encodeURIComponent(data.address)}" class="item-link wallet-head-addr">${esc(data.address)}</a>
                    <button type="button" id="wallet-head-copy" class="validate-secondary wallet-head-copy">${icon('bx-copy')}<span class="wallet-head-copy-word">Copy address</span></button>
                </div>
                <a href="/assets?account=${encodeURIComponent(data.address)}" class="item-link wallet-assets-link">View assets</a>
            </div>`;
}

// Copy address: text only. write(text) may return a promise or throw; on success the word reads "Copied" for 1500 ms (the icon
// node is kept) and the polite region says "Address copied" once; on failure nothing changes (the full address stays on screen).
export const HEAD_COPY = Object.freeze({ rest: 'Copy address', done: 'Copied', said: 'Address copied', holdMs: 1500 });
export function bindHeadCopy(btn, { write, setTimer = null, announce = () => {} } = {}) {
    if (!btn) return;
    btn.addEventListener('click', () => {
        const holder = btn.closest('[data-address]');
        const address = holder && holder.getAttribute('data-address');
        if (!address) return;
        const word = btn.querySelector('.wallet-head-copy-word');
        const ok = () => {
            if (word) word.textContent = HEAD_COPY.done;
            announce(HEAD_COPY.said);
            const back = () => { if (word) word.textContent = HEAD_COPY.rest; };
            if (typeof setTimer === 'function') setTimer(back, HEAD_COPY.holdMs); else back();   // no page clock: no hold
        };
        let r;
        try { r = write(address); } catch (e) { return; }
        if (r && typeof r.then === 'function') r.then(ok, () => {}); else ok();
    });
}

// The write for Copy address: the clipboard API, else a selected hidden textarea; rejects when neither works. Text only.
export function clipboardWrite({ doc, nav = null } = {}) {
    return (text) => {
        const n = nav || (typeof navigator !== 'undefined' ? navigator : null);
        if (n && n.clipboard && typeof n.clipboard.writeText === 'function') return n.clipboard.writeText(text);
        return new Promise((resolve, reject) => {
            let ta = null;
            try {
                ta = doc.createElement('textarea');   // input-actions: exempt (a hidden helper that holds the address for one copy, never shown or edited)
                ta.value = text; ta.setAttribute('readonly', ''); ta.setAttribute('style', 'position:fixed;opacity:0');
                doc.body.appendChild(ta);
                ta.select();
                if (doc.execCommand && doc.execCommand('copy')) resolve(); else reject(new Error('copy refused'));
            } catch (e) { reject(e); } finally { if (ta && ta.parentNode) ta.parentNode.removeChild(ta); }
        });
    };
}

// The Validator card (lib/validator-delegate.js walletValidatorCard) with its title as the other cards have it, an h2.
const cardTitle = (html) => String(html || '').replace(/<h3>([^<]*)<\/h3>/, '<h2>$1</h2>');

// settling: Map of proxyKey -> block for rows proven removed and holding their settle word (S5).
export function proxyListHtml(payload, { isOwn = false, settling = null, esc, short, number, pdex } = {}) {
    const list = Array.isArray(payload && payload.proxies) ? payload.proxies : [];
    if (!list.length) return `<p class="ui-empty">No proxies yet.${isOwn ? ' Add one below.' : ''}</p>`;
    const rows = list.map(p => {
        const block = settling ? settling.get(proxyKey(p.delegate, p.proxyType, p.delay)) : undefined;
        const end = block != null ? chipHtml('is-positive', 'bx-check', say('S5', { n: block }), esc)
            : isOwn ? `<button type="button" class="ui-action proxy-remove-btn" data-delegate="${esc(p.delegate)}" data-proxy-type="${esc(p.proxyType)}" data-delay="${p.delay}">${icon('bx-user-minus')}Remove proxy</button>` : '';   // review R7
        return `<tr>
            <td class="proxy-cell-delegate"><a href="/account/${encodeURIComponent(p.delegate)}" class="item-link address-cell">${esc(short(p.delegate))}</a></td>
            <td class="proxy-cell-type"><span class="proxy-label">Type</span><code>${esc(p.proxyType)}</code></td>
            <td class="proxy-cell-delay"><span class="proxy-label">Delay</span>${number(p.delay)} blocks</td>
            <td class="proxy-cell-action">${end}</td>
        </tr>`;
    }).join('');
    return `
            <div class="proxy-deposit">Deposit reserved: ${pdex(payload.deposit)} PDEX</div>
            <div class="table-responsive"><table class="data-table proxy-table">
                <thead><tr><th>Delegate</th><th>Type</th><th class="proxy-cell-delay">Delay</th><th></th></tr></thead>
                <tbody>${rows}</tbody>
            </table></div>`;
}

//   doc, win             the page                post, known   the post-action core and the known-results store
//   data()/setData(d)    the payload the page shows       fetchWallet(address) -> Response of /api/wallet
//   refetch(address)     the page's guarded quiet re-read (refreshWalletDashboardFor(address, true))
//   stake, payout        the stake part (adopt, overlay, paint) and the payout part (tileHtml, paint)
//   fmt { pdex, number, esc, short }        multisigName(address)
//   parts { route(), session(): the page entry and the wallet session a frame belongs to; opened(tab): a tab shown for the first time; bar(d), gen(), ok(), failed(address, msg), block(), cache(address, payload), nominations(address), rewards(d), tx(d), apr(address) }
//   setTimer, clearTimer, now     the page's clock (the settle hold, T1, T2); without setTimer no mark is drawn
export function createWalletSections({ doc, win = null, post = null, known = null, same = (a, b) => a === b, data, setData, fetchWallet = null, refetch = null,
    stake = null, payout = null, fmt, multisigName = () => null, setTimer = null, clearTimer = null, now = Date.now, parts = {} } = {}) {
    const sameAccount = (a, b) => { if (a == null || b == null) return false; try { return a === b || !!same(a, b); } catch (e) { return false; } };
    const call = (f, ...a) => { try { return typeof f === 'function' ? f(...a) : undefined; } catch (e) { return undefined; } };
    const announce = doc ? announcer(doc, now) : () => {};   // the shared polite region (#post-action-live)
    const tabs = createWalletTabs({ doc, win, onOpen: (key) => call(parts.opened, key) });
    let server = null;   // { address, identity }: the name as the server last served it (what a withdrawal goes back to)
    let drawn = null;    // { address, head }: the newest server copy drawn for this account
    const inflight = new Map();
    const settling = new Map();   // `${address}|${delegate}:${type}:${delay}` -> block
    const lastProxies = new WeakMap();
    const watchers = new Map();

    function nameOf(d) {
        if (!d) return null;
        if (d.identity && d.identity !== 'Unknown') return d.identity;
        return call(multisigName, d.address) || null;
    }
    // The name a block proved, while the server copy has not indexed that block (undefined: none).
    function provenName(d) {
        if (!known || typeof known.list !== 'function' || !d || !d.address) return undefined;
        let list = [];
        try { list = known.list('identity', d.address).filter(e => e.op === 'set' && e.key === IDENTITY_KEY); } catch (e) { return undefined; }
        if (!list.length) return undefined;
        const e = list.reduce((a, b) => (b.savedAt > a.savedAt ? b : a));
        if (e.block != null && caughtUp('identity', d.freshness, e.block)) return undefined;
        return e.value == null ? null : String(e.value);
    }
    // The rewards blocks proved for an account (claimed()), over a server copy that has not indexed them. claimedServed
    // keeps the server's own total beside the sum, so the sum is made anew from every copy.
    const PROVEN_MS = 600_000;   // no overlay outlives this (as lib/known-results.js)
    let proven = [];   // { address, run, block, planck, at }
    const provenFor = (address) => proven.filter(e => sameAccount(e.address, address) && now() - e.at < PROVEN_MS);
    // The served total has the block: the index is past it, or lists it (claimedBlocks, #280; a kept copy or an older
    // server has only the newest rows). A newer listed block proves nothing: the index can still miss an older one.
    const listed = (d, block) => {
        const { claimedBlocks, recentClaimed } = d.rewards || {};
        return (Array.isArray(claimedBlocks) && claimedBlocks.includes(block))
            || (recentClaimed || []).some(r => r && r.block != null && Number(r.block) === block);
    };
    function oldListing(d, prior) {
        if (!listed(d, prior.block)) return false;
        const rows = (d.rewards.recentClaimed || []).filter(r => r && Number(r.block) === prior.block);
        // Recent rows may be truncated. Prefer an exact block identity when available.
        if (prior.hash && rows.some(r => r.blockHash)) return rows.some(r => r.blockHash === prior.hash);
        if (rows.length && prior.eras?.length && rows.every(r => r.era != null))
            return rows.some(r => prior.eras.includes(Number(r.era)));
        return true;
    }
    const servedClaimed = (d) => { const r = (d && d.rewards) || {}; return r.claimedServed !== undefined ? r.claimedServed : r.claimedTotal; };
    function withClaimed(d) {
        if (!d || !d.rewards) return d;
        // A resubmitted payout can still appear under its old height while the index repairs that row.
        // Only explicit rows count for an old height: an index watermark cannot prove it is still present.
        const add = provenFor(d.address).filter(e => !e.retracted && !caughtUp('rewards.claimed', d.freshness, e.block)
            && !listed(d, e.block) && !e.previous.some(p => oldListing(d, p)));
        if (!add.length && d.rewards.claimedServed === undefined) return d;
        const { claimedServed, ...rest } = d.rewards;
        const served = servedClaimed(d);
        return { ...d, rewards: add.length ? { ...rest, claimedTotal: Number(served || 0) + pdexOf(add.reduce((a, e) => a + e.planck, 0n)), claimedServed: served } : { ...rest, claimedTotal: served } };
    }
    function paintClaimed() {
        const d = data(), next = withClaimed(d);
        if (next !== d) setData(next);
        if (next) { claimedText(next); paintTile(); }
    }
    function claimed(e) {
        const prior = provenFor(e.address).find(x => x.run === e.run);
        const previous = prior ? [...prior.previous, { block: prior.block, hash: prior.hash, eras: prior.eras }]
            .filter(p => p.block !== e.block) : [];
        proven = proven.filter(x => now() - x.at < PROVEN_MS && x !== prior);
        proven.push({ ...e, previous, at: now() });
    }
    function unclaimed(run) {
        const removed = proven.filter(e => e.run === run && !e.retracted);
        if (!removed.length) return;
        for (const e of removed) e.retracted = true;
        paintClaimed();
    }
    const headOf = (d) => (d && d.freshness && Number.isFinite(d.freshness.chainHead) ? d.freshness.chainHead : null);
    // A server copy as the page draws it: the proven name over it. Remembers the served name and the copy's head: a
    // frame (the whole dashboard drawn from this copy) sets it, a snapshot frame (live false) is no evidence, a patch raises it.
    function overlay(d, { frame = false, live = true } = {}) {
        if (!d || !d.address) return d;
        server = { address: d.address, identity: d.identity };
        const head = headOf(d);
        if (frame || !drawn || !sameAccount(drawn.address, d.address)) drawn = { address: d.address, head: live ? head : null };
        else if (head != null && (drawn.head == null || head > drawn.head)) drawn.head = head;
        const v = provenName(d);
        return withClaimed(v === undefined ? d : { ...d, identity: v === null ? 'Unknown' : v });
    }

    function frameHtml(data, c = {}) {
        const { pdex, esc } = fmt;
        const name = nameOf(data), isOwn = !!c.isOwn;
        const balance = data.balance || {}, rewards = data.rewards || {};
        return `
        ${headHtml(data, c, { esc, name })}
            <div class="staking-summary-grid" id="wsec-summary">
                <div class="staking-summary-card">
                    <div class="label">Total Balance</div>
                    <div class="value accent" id="wallet-total-value">${pdex(balance.total)} PDEX</div>
                    <div class="value-usd" data-pdex-amount="${balance.total}">${c.usd || ''}</div>
                </div>
                ${stakedTileHtml(data, { pdex, esc })}
                <div class="staking-summary-card"><div class="label" id="wallet-claimed-label">Claimed Rewards</div><div class="value" id="wallet-claimed-value">${pdex(rewards.claimedTotal)} PDEX</div></div>
                ${payout ? payout.tileHtml(data) : ''}
            </div>
            </div>
        </div>
        ${c.bar != null ? `<div id="wallet-actions-slot">${c.bar}</div>` : ''}
        ${walletTabsHtml(tabs.from(isOwn), {
        overview: `
            <div id="wallet-locks-slot"></div>
            <div id="wallet-nominations-slot"></div>
            <div class="list-container glass" id="wallet-apr-card">
                <div class="list-header">
                    <h2>${icon('bx-line-chart')} <span id="wallet-apr-title">Average APR</span></h2>
                    <div class="reward-filter" id="wallet-apr-periods"></div>
                </div>
                <div id="wallet-apr-body"></div>
            </div>
            <div id="wallet-validator-slot"></div>
            ${isOwn ? '' : '<div id="wallet-public-section" hidden></div>'}
            <p class="wallet-more"><a href="/price" class="item-link">PDEX price</a> <a href="/validators" class="item-link">Network staking</a></p>`,
        activity: `
            <div class="list-container glass" id="wsec-rewards">
                <div class="list-header"><h2>Recent Staking Rewards</h2><a href="/staking-rewards/${encodeURIComponent(data.address)}" class="item-link is-inline" style="font-size:0.78rem;">View all</a></div>
                <div id="wallet-recent-rewards-table"></div>
            </div>
            <div class="list-container glass" id="wsec-recent-tx">
                <div class="list-header"><h2>Recent Transactions</h2><a href="/account/${encodeURIComponent(data.address)}" class="item-link is-inline" style="font-size:0.78rem;">View all on the account page</a></div>
                <div id="wallet-recent-tx-table"></div>
            </div>`,
        multisig: '<div id="wallet-multisig-slot"></div><div id="wallet-multisig-tools"></div>',
        security: '<div id="wallet-advanced-section"></div>'
    }, { isOwn, count: pendingOf(data.address) })}`;
    }

    // A multisig's pending calls, as a page read or a list drawn last said: the count on the Multisig tab.
    let pending = null;   // { address, count: { total, waiting } }, lib/wallet-tabs.js
    // One page entry of one wallet session: what a frame, and a form in it, is good for.
    const frameKey = (d, isOwn) => json([call(parts.route), call(parts.session), d.address, !!isOwn]);
    // The page's payload d drawn, as a new frame or into the one on screen (c.prev: the payload that one shows). c.bar: the
    // action bar (or the read-only callout) as it should be now. Returns { isNew, barNew }: what the caller has to bind.
    function draw(root, d, c = {}) {
        const key = frameKey(d, c.isOwn);
        const keep = root._walletFrame === key && !!byId('wallet-panel-overview') && !!c.prev && sameAccount(c.prev.address, d.address);
        if (!keep) {
            tabs.reset();
            pending = null;   // a new frame counts again from its own reads
            root.innerHTML = frameHtml(d, c);
            root._walletFrame = key;
            return { isNew: true, barNew: true };
        }
        let bar = 'none';
        keepScroll(() => {
            figures(d);
            const slot = byId('wallet-actions-slot');
            if (slot && c.bar != null) { bar = syncActionBar(slot, c.bar, { doc, win, root }); syncIdentityButton(doc, d); }
        }, { win, root });
        return { isNew: false, barNew: bar === 'replaced' };
    }
    const pendingOf = (address) => (pending && sameAccount(pending.address, address) ? pending.count : null);
    function waiting(address, count) {
        pending = { address, count };
        const d = data();
        if (d && d.address) tabs.count(pendingOf(d.address));
    }

    function wash(el) {
        el.classList.remove('is-value-changed');
        void el.offsetWidth;   // restart the one-shot wash (T5)
        el.classList.add('is-value-changed');
    }
    const byId = (id) => (doc && typeof doc.getElementById === 'function' ? doc.getElementById(id) : null);
    function paintHead(d) {
        const el = byId('wallet-head-name');
        const text = nameOf(d) || 'My Account';
        if (el && el.textContent !== text) el.textContent = text;
    }
    function paintBar(d, root) {
        const slot = byId('wallet-actions-slot');
        if (!slot || !slot.querySelector('#wallet-action-bar') || typeof parts.bar !== 'function') return;   // the read-only callout is not ours
        syncActionBar(slot, call(parts.bar, d), { doc, win, root });
        syncIdentityButton(doc, d);
        call(parts.block);   // a page blocked for stale balances stays blocked
    }
    const validators = (d) => json(((d && d.staking && d.staking.nominating) || []).map(v => (v && v.address) || v));
    const txOf = (d) => json([d.recentTransactions || [], d.recentTransactionsTotal, d.recentTransactionsNext]);
    // The name and the tiles (the payout part paints its own).
    function figures(next) {
        paintHead(next);
        if (stake && typeof stake.paint === 'function') call(() => stake.paint(next));
        // A copy that settles the bonded state takes the stake part's mark off, as a freshly drawn tile would; an unsettled one keeps it.
        const mark = byId('wallet-staked-label') && byId('wallet-staked-label').querySelector('.ui-chip');
        if (mark && !(next.staking && next.staking.ledgerRead === LEDGER_UNSETTLED)) mark.remove();
        claimedText(next);
    }
    function claimedText(next) {
        const el = byId('wallet-claimed-value');
        const ct = `${fmt.pdex((next.rewards || {}).claimedTotal)} PDEX`;
        if (el && el.textContent !== ct) { el.textContent = ct; wash(el); }
    }
    // Each section from the new copy; a section whose data is unchanged is not touched.
    function patch(prev, next) {
        const root = byId('wallet-dashboard');
        keepScroll(() => {
            figures(next);
            paintBar(next, root);
            if (payout && json(prev.rewards) !== json(next.rewards)) call(() => payout.paint({ reason: 'poll' }));
            if (validators(prev) !== validators(next)) call(parts.nominations, next.address);
            if (json((prev.rewards || {}).recentClaimed) !== json((next.rewards || {}).recentClaimed)) call(parts.rewards, next);
            if (txOf(prev) !== txOf(next)) call(parts.tx, next);
            if (servedClaimed(prev) !== servedClaimed(next)) call(parts.apr, next.address);
        }, { win, root });
    }

    // One read of /api/wallet for the account on screen; resolves to the copy's freshness (the core polls on it).
    async function run(address) {
        const d0 = data();
        if (!d0 || !sameAccount(d0.address, address) || typeof fetchWallet !== 'function') return null;
        const gen = call(parts.gen);
        const still = () => call(parts.gen) === gen && !!data() && sameAccount(data().address, address);
        let payload;
        try {
            const r = await fetchWallet(address);
            const body = r && typeof r.json === 'function' ? await r.json().catch(() => ({})) : r;
            if ((r && r.ok === false) || !body || body.error) throw new Error((body && body.error) || ('Request failed (' + (r && r.status) + ')'));
            payload = body;
        } catch (e) {
            if (still()) call(parts.failed, address, e && e.message ? e.message : String(e));
            return null;
        }
        if (!still()) return null;   // another account, a navigation or a switch since: nothing of this copy is drawn (U13)
        const f = payload.freshness || null;
        if (older(payload)) return f;   // a node behind the copy drawn: not drawn, so a block (and its banner) stays
        call(parts.ok);
        const prev = data();
        const copy = overlay(payload);
        if (stake && typeof stake.adopt === 'function' && call(() => stake.adopt(copy))) {
            patch(prev, data());
        } else {
            const next = stake && typeof stake.overlay === 'function' ? stake.overlay(copy) : copy;
            if (samePayload(prev, next)) prev.freshness = next.freshness;
            else { setData(next); patch(prev, next); }
        }
        call(parts.cache, address, payload);
        caughtUpWith(payload);   // a copy that has the block: a mark or line left behind goes (an equal copy draws nothing)
        return f;
    }
    // A copy whose chain head is below the one drawn for its account (a node behind): the page keeps what it drew.
    function older(d) {
        const head = headOf(d);
        return head != null && !!drawn && !!d && sameAccount(drawn.address, d.address) && drawn.head != null && head < drawn.head;
    }
    function refresh(address) {
        const k = String(address);
        if (inflight.has(k)) return inflight.get(k);
        const p = run(address).then((f) => f, () => null);
        inflight.set(k, p);
        p.then(() => inflight.delete(k));
        return p;
    }

    // The name and the identity button at once from the store (a block in, a reorg, a failure); a poll also re-reads.
    function repaintIdentity(d) {
        const served = server && sameAccount(server.address, d.address) ? { ...d, identity: server.identity } : d;
        const next = overlay(served);
        if (next.identity === d.identity) return;
        setData(next);
        paintHead(next);
        paintBar(next, byId('wallet-dashboard'));
    }
    // The store changed (a block in, a withdrawal, another tab): the name follows at once, even while a read is in flight.
    if (known && typeof known.onChange === 'function') call(() => known.onChange(() => { const d = data(); if (d && d.address) repaintIdentity(d); }));
    if (post && typeof post.subscribe === 'function') {
        post.subscribe(['identity'], {
            account: () => { const d = data(); return d ? d.address : null; },
            reload: (ctx = {}) => {
                const d = data();
                if (!d || !d.address || ctx.reason === 'account') return null;
                repaintIdentity(d);
                if (!ctx.poll || typeof refetch !== 'function') return null;
                return Promise.resolve(call(refetch, d.address)).then((f) => (f == null ? null : f), () => null);
            }
        });
    }

    // ── the proxy list ──
    const matches = (key, p) => { const [d, type, delay] = String(key).split(':'); return type === String(p.proxyType) && delay === String(p.delay) && sameAccount(d, p.delegate); };
    function paintProxies(el, o) {
        if (!el) return 'none';
        lastProxies.set(el, o);
        const list = Array.isArray(o.payload && o.payload.proxies) ? o.payload.proxies : [];
        let gone = [];
        try { gone = known && typeof known.list === 'function' ? known.list('proxies', o.address).filter(e => e.op === 'remove') : []; } catch (e) { gone = []; }
        gone = gone.filter(e => !(e.block != null && caughtUp('proxies', o.payload && o.payload.freshness, e.block)));   // the server's chain read has it: its list is the truth
        const ctx = o.ctx || {};
        const show = new Map();
        const rows = list.filter(p => {
            if (!gone.some(e => matches(e.key, p))) return true;
            const k = `${o.address}|${proxyKey(p.delegate, p.proxyType, p.delay)}`;
            if (ctx.reason === 'inBlock' && ctx.block != null && !settling.has(k)) {
                settling.set(k, ctx.block);
                if (typeof setTimer === 'function') setTimer(() => { settling.delete(k); const last = lastProxies.get(el); if (last && el.isConnected !== false) paintProxies(el, { ...last, ctx: {} }); }, REFRESH_UI.settleHoldMs);
            }
            if (!settling.has(k)) return false;
            show.set(proxyKey(p.delegate, p.proxyType, p.delay), settling.get(k));
            return true;
        });
        const out = patchSection(el, proxyListHtml({ ...o.payload, proxies: rows }, { isOwn: o.isOwn, settling: show, ...fmt }), { doc, win });
        if (out === 'replaced') call(o.bind, el);
        // A1g in the tab that signed, when its action changed the list (UX section 4; review R6); never for another tab.
        if (out === 'replaced' && ctx.origin !== 'other-tab' && (ctx.reason === 'inBlock' || ctx.poll)) announce(say('A1g', { 'Section name': 'Proxies' }));
        return out;
    }
    // An error drawn in the list's place: a settle hold that ends later draws nothing over it.
    function forgetProxies(el) { if (el) lastProxies.delete(el); }
    // A component of the page that re-reads itself for one domain while its node is on screen (one per domain).
    function watch(domain, el, address, reload) {
        const key = String(domain);
        call(watchers.get(key));
        if (!post || typeof post.subscribe !== 'function') return () => {};
        const alive = () => { const e = typeof el === 'function' ? el() : el; return !!e && e.isConnected !== false; };
        let off = null;
        const stop = () => { call(off); if (watchers.get(key) === stop) watchers.delete(key); };
        off = post.subscribe([domain], {
            account: () => (alive() ? address : null),
            reload: (ctx = {}) => { if (!alive()) { stop(); return null; } return ctx.reason === 'account' ? null : reload(ctx); }
        });
        watchers.set(key, stop);
        return stop;
    }

    // ── CATCH-UP marks (review area 3; UX sections 2 and 9) ──
    const timer = (f, ms) => (typeof setTimer === 'function' ? setTimer(f, ms) : null);
    const untimer = (t) => { if (t == null || typeof clearTimer !== 'function') return; try { clearTimer(t); } catch (e) { /* gone */ } };
    // One read of /api/wallet, shared with every other part's read in flight (refresh is deduplicated per account).
    const reread = () => { const d = data(); return d && d.address ? refresh(d.address) : null; };
    const onScreen = (sel) => () => { const d = data(); return d && d.address && doc && doc.querySelector(sel) ? d.address : null; };
    const cards = !doc ? [] : CATCH_UP_CARDS.map(c => ({ c, ind: createRefreshIndicator({ doc, page: c.page, name: typeof c.name === 'function' ? () => c.name(doc) : c.name, hosts: c.hosts, account: onScreen(c.hosts.card), same: sameAccount,
        check: caughtUp, reload: reread, now, setTimer: timer, clearTimer: untimer, announce }) }));
    // The Claimed Rewards tile: the bare S1 mark after T1 (kept T2), S14 at the deadline, in its label row.
    const tile = { st: 'current', shownAt: null, t1: null, t2: null, block: null, owner: null };
    function resetTile() { untimer(tile.t1); untimer(tile.t2); Object.assign(tile, { st: 'current', shownAt: null, t1: null, t2: null, block: null, owner: null }); }
    function paintTile() {
        const label = byId('wallet-claimed-label');
        if (!label) return;
        const d = data();
        if (tile.owner != null && !(d && sameAccount(d.address, tile.owner))) resetTile();
        const want = tile.st === 'cnr' ? ['bx-error', STRINGS.S14] : (((tile.st === 'updating' && tile.shownAt != null) || tile.t2 != null) && !(d && provenFor(d.address).some(e => e.block >= tile.block))) ? ['bx-loader-alt bx-spin', STRINGS.S1] : null;
        const mark = label.querySelector('.ui-chip');
        if (mark && (!want || mark.textContent.trim() !== want[1])) mark.remove();
        if (want && !label.querySelector('.ui-chip')) label.insertAdjacentHTML('beforeend', chipHtml('is-wait is-bare', want[0], want[1], fmt.esc));
    }
    function tileState(s, info = {}) {
        const owner = (data() || {}).address || null;
        if (s === 'updating') {
            if (tile.st === 'updating') return;
            untimer(tile.t1);
            Object.assign(tile, { st: 'updating', block: info.block, owner, t1: null });
            tile.t1 = timer(() => { tile.t1 = null; if (tile.st === 'updating') { tile.shownAt = now(); paintTile(); } }, REFRESH_UI.showDelayMs);
            return;
        }
        if (s === 'current') {
            untimer(tile.t1);
            const was = tile.shownAt;
            Object.assign(tile, { st: 'current', shownAt: null, t1: null, block: null });
            const left = was == null ? 0 : REFRESH_UI.minVisibleMs - (now() - was);
            if (left > 0) { untimer(tile.t2); tile.t2 = timer(() => { tile.t2 = null; paintTile(); }, left); }
            paintTile();
            return;
        }
        if (s === 'could-not-refresh') {
            untimer(tile.t1); untimer(tile.t2);
            Object.assign(tile, { st: 'cnr', shownAt: null, t1: null, t2: null, block: info.block, owner });
            paintTile();
        }
    }
    // A later copy that has the block: a card or the tile left behind is current again.
    function caughtUpWith(d) {
        if (!d || !d.freshness) return;
        for (const { c, ind } of cards) if (ind.state() === 'cnr' && ind.block() != null && caughtUp(c.domain, d.freshness, ind.block())) ind.set('current');
        if (tile.st === 'cnr' && tile.block != null && caughtUp('rewards.claimed', d.freshness, tile.block)) tileState('current');
    }
    if (post && typeof post.subscribe === 'function' && doc) {
        for (const domain of ['tx.recent', 'rewards.claimed']) {
            const mine = cards.filter(x => x.c.domain === domain);
            post.subscribe([domain], {
                account: () => { const d = data(); return d && d.address && mine.some(x => doc.querySelector(x.c.hosts.card)) ? d.address : null; },
                reload: (ctx = {}) => {
                    if (ctx.reason === 'account') { for (const x of mine) { x.ind.reset(); x.ind.paint(); } if (domain === 'rewards.claimed') { resetTile(); paintTile(); } return null; }
                    return ctx.poll ? reread() : null;   // the core's poll reads; a plain repaint never does
                },
                state: (s, info = {}) => {
                    for (const x of mine) if (doc.querySelector(x.c.hosts.card)) x.ind.set(s, info);
                    if (domain === 'rewards.claimed') tileState(s, info);
                }
            });
        }
    }

    // The head's Copy address button, bound after each frame paint (renderWalletDashboard).
    const bindHead = () => bindHeadCopy(doc && doc.getElementById('wallet-head-copy'), { write: clipboardWrite({ doc, nav: win && win.navigator }), setTimer, announce });
    return { claimed, unclaimed, paintClaimed, overlay, older, name: nameOf, frameHtml, draw, tabs, waiting, cardTitle, refresh, paintProxies, forgetProxies, watch, bindHead, announce, timer: setTimer };
}
