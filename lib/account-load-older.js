// The "Load older" bar under the account page's Events and Transfers tables.
//
// The old bar disabled the button for the length of a request and said nothing else, so with a filter set
// (say section "staking", method "Unlocked") the table kept reading "no rows match" while 200 rows quietly
// arrived and none of them matched. This bar says when it is working (disabled, "Loading...", aria-busy),
// says what it did in a live region that stays put ("Loaded 200 older events (400 of 1,462); 3 match your
// filters"), words the filtered-empty table text by how much was actually searched, and offers "Search all":
// keep loading pages until one adds a match, history ends, the user cancels or a page fails.
//
// The filters live in the table (script.js makeTable), which exposes getInfo() and setHooks().
// The address-independent pieces (messages, searchAll) are pure so node can test them.

import { escapeHtml } from './html-escape.js';

const n = v => Number(v).toLocaleString();
const ofTotal = (loaded, total) => total != null ? `${n(loaded)} of ${n(total)}` : n(loaded);
// "1 event", "2 events": the nouns are plain English plurals ("events", "transfers").
const one = (count, noun) => Number(count) === 1 ? noun.replace(/s$/, '') : noun;
const matches = (count, noun) => count === 0 ? 'none match your filters' : count === 1 ? '1 matches your filters' : `${n(count)} match your filters`;

// "Loaded 200 older events (400 of 1,462); 3 match your filters" (the clause only while filters are set).
export function loadedMessage({ added, loaded, total, noun, filtersActive = false, matched = 0 }) {
    const base = `Loaded ${n(added)} older ${one(added, noun)} (${total != null ? ofTotal(loaded, total) : `${n(loaded)} loaded`})`;
    return filtersActive ? `${base}; ${matches(matched, noun)}` : base;
}

// The table's text when filters leave no row: how far it looked, and what to do about it.
export function emptyFilteredMessage({ loaded, total, noun, complete, label = 'Load older', skipped = 0 }) {
    if (complete && skipped) return `No matching ${noun} in the ${n(loaded)} loaded; ${unreadBlocks(skipped)}`;
    return complete ? `No matching ${noun} in all ${n(total ?? loaded)} ${one(total ?? loaded, noun)}` : `No matching ${noun} in the ${n(loaded)} loaded; ${label} to search further`;
}

// A scan that found nothing, with more of the chain below it.
export function scannedMessage({ blocks, noun, label = 'Load older' }) {
    return `No ${noun} in the next ${n(blocks)} ${one(blocks, 'blocks')}. ${label} to keep looking.`;
}

const unreadBlocks = count => `${n(count)} ${one(count, 'blocks')} could not be read`;
// A block the server could not read, passed over.
export function skippedMessage(block) {
    return `Block #${n(block)} could not be read. Skipped.`;
}

// A 429's Retry-After in seconds: 1 to 120, and 30 when it is missing or not a number of seconds.
export function retrySeconds(header) {
    const s = /^\s*\d+\s*$/.test(String(header ?? '')) ? Number(header) : 30;
    return Math.min(120, Math.max(1, s));
}

export function progressMessage({ loaded, total }) {
    return `Searched ${ofTotal(loaded, total)}`;
}

// A page that did not move the cursor on: the next request would return it again, forever.
export function stuckMessage({ loaded, total }) {
    return `The server returned the same page twice; stopped at ${ofTotal(loaded, total)}`;
}

// Fetch pages from `next` until one adds a matching row.
//   fetchPage(cursor) -> { rows, next }      append(page) adds it to the caller's rows and table
//   countMatches() / loaded()                the caller's current numbers      onProgress(loaded)
//   isCancelled()                            checked after each page, so a page already in flight is kept
//   isStale()                                checked when each page lands: the user left the account, so the page
//                                            is dropped (never appended) and the loop stops
// A page whose `next` is the cursor it was fetched with, or any cursor this search already visited, does
// not advance: the server builds `next` from the page's oldest row (<block>:<rowId>, lib/tx-paging.js), so a
// repeated cursor is the same oldest row again, an empty page included. The loop stops with 'stuck' and the
// page is not appended (its rows may be ones already shown); an empty page that does move the cursor is fine.
// Resolves { reason: 'found' | 'end' | 'cancelled' | 'stale' | 'error' | 'stuck', next, error? }; `next` is where to resume.
export async function searchAll({ next, fetchPage, append, countMatches, loaded, onProgress = () => {}, isCancelled = () => false, isStale = () => false }) {
    const start = countMatches();
    const seen = new Set();
    while (next) {
        let page;
        const cursor = next;
        seen.add(cursor);
        try { page = await fetchPage(cursor); } catch (error) { return isStale() ? { reason: 'stale', next } : { reason: 'error', next, error }; }
        if (isStale()) return { reason: 'stale', next };
        if (page && page.next && seen.has(page.next)) return { reason: 'stuck', next: cursor };
        append(page);
        next = page.next;
        onProgress(loaded());
        if (countMatches() > start) return { reason: 'found', next };
        if (!next) return { reason: 'end', next };
        if (isCancelled()) return { reason: 'cancelled', next };
    }
    return { reason: 'end', next };
}

// Appends /api/account/:address/history pages until next is null. Browser only (touches the tab element).
// `fetchJson` is script.js's fetchApiJson; `table` is a makeTable instance.
// Optional, all defaulting to the account page's behaviour (the wallet dashboard's recent transactions reuse this):
//   label         idle button text (default "Load older"), also used in the filtered-empty message
//   pageSize      when set, `&limit=<pageSize>` is added to the history URL
//   mapRow        applied to each fetched row before it joins the table (the wallet tags direction)
//   onAppend      (rows, next) after each page that was appended, so a caller can keep it across a re-render
//   errorMessage  (error) -> text for the red alert (default: the error's own message)
//   doneLink      { href, text } shown after "All N transactions loaded"; the end line takes focus if the button had it
//   controls      id of the table's container, set as the button's aria-controls
// For a list paged by its own route (lib/transactions-older.js), also all optional:
//   fetchPage     (cursor) => { rows, next, scannedBlocks }, in place of the account history request; or { rows: [], next,
//                 skipped } when the block `skipped` was given up on: the bar says so, and does not claim "All" at the end
//   searchAll     false: no Search all button
//   merge         (rows, page rows) => rows, in place of adding every row at the end
//   scan          true: each page is a scan of the chain. A page with nothing new says how many blocks it read; a 429
//                 is a status line and the button waits for Retry-After; the focus is given back without scrolling
// Returns { load, update({ rows, total, ended }) }: load() asks for one page, as the button does, and load({ away: true }) does so
// when the page of the bar was left (the item pager, on a transaction opened from the list): the same request, cursor and
// rows, which go to onAppend. update is for a caller that also refreshes the rows itself.
// `isCurrent()` says whether the page that mounted this bar is still the one on screen (script.js compares a
// route generation). A page that lands after the bar is detached or no longer current is dropped, so a slow
// request never renders into, or keeps fetching for, an account the user has left.
export function mountAccountLoadOlder(tab, { address, list, noun = list, table, rows, next, total, fetchJson, isCurrent = () => true,
    label = 'Load older', pageSize, mapRow = r => r, onAppend = () => {}, errorMessage = e => e.message, doneLink, controls,
    fetchPage: customFetch, searchAll: withSearchAll = true, merge = (shown, page) => shown.concat(page), scan = false }) {
    // Nothing older: no cursor, or the rows on screen already are everything the index counted.
    if (!tab || !next || (total != null && rows.length >= total)) return;
    tab.insertAdjacentHTML('beforeend', `<div class="js-older-bar">
        <span class="js-older-count ui-caption"></span>
        <button type="button" class="glass js-older-btn" data-busy-read${controls ? ` aria-controls="${escapeHtml(controls)}"` : ''}>${escapeHtml(label)}</button>
        <button type="button" class="glass js-older-search" data-busy-read style="display: none;">Search all</button>
        <span class="js-older-done ui-caption" tabindex="-1" style="display: none;"></span>
        <span class="js-older-error ui-field-error" role="alert"></span>
        <span class="js-older-status ui-caption" role="status" aria-live="polite"></span></div>`);
    let freeAt = 0;   // when a refused request may be tried again
    const [count, button, search, done, error, status] = ['count', 'btn', 'search', 'done', 'error', 'status'].map(k => tab.querySelector(`.js-older-${k}`));
    if (!withSearchAll) search.remove();
    let skipped = 0;   // blocks passed over unread
    let busy = false, cancelled = false, searching = false, hadFocus = false;
    const stale = () => tab.isConnected === false || !isCurrent();

    const info = () => table.getInfo ? table.getInfo() : { matched: rows.length, filtersActive: false };
    const setBusy = on => {
        if (on) hadFocus = !!tab.ownerDocument && tab.ownerDocument.activeElement === button;
        busy = on;
        button.disabled = on;
        button.setAttribute('aria-busy', on ? 'true' : 'false');
        button.textContent = on ? 'Loading...' : label;
        search.setAttribute('aria-busy', searching ? 'true' : 'false');
        // A disabled button drops focus in some browsers; give it back so a keyboard user can press again.
        if (!on && hadFocus) focusButton();
    };
    // Focus lost to the disabled button (or still on it); a person who has moved on keeps their place.
    const focusLost = () => { const d = tab.ownerDocument, a = d && d.activeElement; return !a || a === d.body || a === button; };
    const focusButton = () => { if (!scan) button.focus(); else if (focusLost()) button.focus({ preventScroll: true }); };
    const showCount = () => { count.textContent = `Showing ${rows.length.toLocaleString()}` + (total != null ? ` of ${total.toLocaleString()} ${one(total, noun)}` : ''); };
    const showSearch = () => { search.style.display = searching || (next && info().filtersActive) ? 'inline-block' : 'none'; };
    const finishIfDone = () => {
        if (next) return;
        button.style.display = 'none';
        search.style.display = 'none';
        const whole = !skipped || (total != null && rows.length >= total);
        done.textContent = !whole ? `No older ${noun}. ${unreadBlocks(skipped)}.` : `All ${total != null ? n(total) + ' ' : ''}${total != null ? one(total, noun) : noun} loaded`;
        if (doneLink) done.insertAdjacentHTML('beforeend', `. <a href="${escapeHtml(doneLink.href)}" class="item-link is-inline">${escapeHtml(doneLink.text)}</a>`);
        done.style.display = 'inline';
        if (hadFocus && (!scan || focusLost())) done.focus();
        hadFocus = false;
    };
    const fail = e => {
        error.innerHTML = `<i class="bx bx-error-circle ui-hint-icon" aria-hidden="true"></i>${escapeHtml(errorMessage(e))}`;
        button.textContent = 'Retry';
    };
    // Too many requests is not a failure: say when, and hold the button until then.
    const holdOff = e => {
        const s = retrySeconds(e.retryAfter);
        status.textContent = `Too many requests. Try again in ${s} second${s === 1 ? '' : 's'}.`;
        busy = true;
        freeAt = Date.now() + s * 1000;
        button.disabled = true;
        setTimeout(() => {
            if (stale()) return;
            busy = false;
            button.disabled = false;
            button.textContent = 'Retry';
            status.textContent = '';
            if (hadFocus) focusButton();
        }, s * 1000);
    };
    // One fetch + append, shared by the button and Search all. Throws on failure, leaving rows and next alone.
    const fetchPage = customFetch || (async cursor => fetchJson(`/api/account/${encodeURIComponent(address)}/history?list=${encodeURIComponent(list)}&before=${encodeURIComponent(cursor)}${pageSize ? `&limit=${pageSize}` : ''}`));
    const append = page => {
        rows = merge(rows, page.rows.map(mapRow));
        next = page.next;
        table.setData(rows);
        showCount();
        onAppend(rows, next);
    };

    if (table.setHooks) table.setHooks({
        filteredEmpty: () => emptyFilteredMessage({ loaded: rows.length, total, noun, complete: !next, label, skipped }),
        onRender: showSearch
    });

    // One page, by the button or by the item pager (lib/item-pager-view.js), which reads the answer: { reason: 'added',
    // added: rows, ended } or 'end', 'busy', 'limited' (with seconds), 'failed', 'stale'.
    const refused = () => ({ reason: 'limited', seconds: Math.max(1, Math.ceil((freeAt - Date.now()) / 1000)) });
    const loadPage = async ({ away = false } = {}) => {
        const gone = () => { if (away || !stale()) return false; busy = false; return true; };   // the button's own read, left meanwhile
        if (busy) return freeAt > Date.now() ? refused() : { reason: 'busy' };
        if (!next) return { reason: 'end' };
        let result;
        setBusy(true);
        error.innerHTML = '';
        if (scan) status.textContent = '';
        try {
            const cursor = next;
            const page = await fetchPage(cursor);
            if (gone()) return { reason: 'stale' };
            if (page && page.next && page.next === cursor) { setBusy(false); fail(new Error(stuckMessage({ loaded: rows.length, total }))); showSearch(); return { reason: 'failed' }; }
            const before = rows.length;   // now, not at the click: a refresh may have added rows meanwhile
            if (page.skipped !== undefined) skipped++;
            append(page);
            const { matched, filtersActive } = info();
            const added = rows.length - before;
            result = { reason: added || next ? 'added' : 'end', added: rows.slice(before), ended: !next };
            status.textContent = page.skipped !== undefined ? skippedMessage(page.skipped) : scan && !added ? (next ? scannedMessage({ blocks: page.scannedBlocks, noun, label }) : '')
                : loadedMessage({ added, loaded: rows.length, total, noun, filtersActive, matched });
            setBusy(false);
            finishIfDone();
        } catch (e) {
            if (gone()) return { reason: 'stale' };
            setBusy(false);
            if (scan && e.status === 429) { holdOff(e); result = refused(); } else { fail(e); result = e.status === 429 ? { reason: 'limited', seconds: retrySeconds(e.retryAfter) } : { reason: 'failed' }; }
        }
        showSearch();
        return result;
    };
    button.addEventListener('click', () => loadPage());

    search.addEventListener('click', async () => {
        if (searching) { cancelled = true; return; }
        if (busy) return;
        searching = true;
        cancelled = false;
        error.innerHTML = '';
        search.textContent = 'Cancel';
        setBusy(true);
        const out = await searchAll({
            next, fetchPage, append,
            countMatches: () => info().matched,
            loaded: () => rows.length,
            onProgress: loaded => { status.textContent = progressMessage({ loaded, total }); },
            isCancelled: () => cancelled || stale(),
            isStale: stale
        });
        searching = false;
        if (out.reason === 'stale' || stale()) { busy = false; return; }
        search.textContent = 'Search all';
        setBusy(false);
        const { matched } = info();
        if (out.reason === 'found') status.textContent = `Found ${n(matched)} matching ${one(matched, noun)} after searching ${ofTotal(rows.length, total)}`;
        else if (out.reason === 'end') status.textContent = `Searched all ${n(rows.length)} ${one(rows.length, noun)}; ${matches(matched, noun)}`;
        else if (out.reason === 'cancelled') status.textContent = `Search cancelled at ${ofTotal(rows.length, total)}`;
        else if (out.reason === 'stuck') fail(new Error(stuckMessage({ loaded: rows.length, total })));
        else fail(out.error);
        finishIfDone();
        showSearch();
    });

    showCount();
    setBusy(false);
    return {
        load: loadPage,
        update({ rows: list, total: count, ended = false }) {
            rows = list;
            total = count;
            if (!busy) hadFocus = !!tab.ownerDocument && tab.ownerDocument.activeElement === button;
            if (ended && !busy) next = null;
            showCount();
            finishIfDone();
        }
    };
}
