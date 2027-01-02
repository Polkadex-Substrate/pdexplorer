// The /search page. The address is the state: /search?q=... is read on every visit, and a late answer never draws over a
// newer query or another page.
import { icon, stateHtml } from './ui-parts.js';
import { plural, timeAgo } from './relative-time.js';
import { transferTxHash, transferHashLink } from './tx-list.js';

export const SEARCH_MAX = 128;            // the server's limit
export const SEARCH_WAIT_MS = 20000;
const LOOSE_HASH = /^[0-9a-fA-F]{64}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const noSuchBlock = (kind, value) => kind === 'number' && BigInt(value) > 4294967295n;   // a block number has 32 bits

// Trimmed, at most SEARCH_MAX, and always text that encodeURIComponent accepts (no half of a surrogate pair).
export function capQuery(raw) {
    const whole = String(raw ?? '').trim().replace(/\p{Surrogate}/gu, '\uFFFD');
    return whole.slice(0, SEARCH_MAX).replace(/[\uD800-\uDBFF]$/, '').trim();
}
// The one address form. The apostrophe is written as the browser writes it, so the same query is the same address.
export function searchTarget(query) { return 'search?q=' + encodeURIComponent(capQuery(query)).replace(/'/g, '%27'); }

// What is matched and sent to the network, and whether the network search can take it.
export function classifyQuery(q) {
    const value = LOOSE_HASH.test(q) ? '0x' + q : q.replace(/^0X/, '0x');
    const kind = /^\d+$/.test(value) ? 'number' : HASH.test(value) ? 'hash' : 'other';
    return { value, kind };
}

// The answer of /api/search as a state of the page.
export function networkState(status, data) {
    if (status === 404) return 'none';
    if (status === 400) return 'invalid';
    if (status === 429) return 'busy';
    if (status >= 200 && status < 300 && data && data.data && (data.type === 'block' || data.type === 'account')) return data.type;
    return 'failed';
}

// The answer of /api/extrinsic-by-hash: the transaction, how many blocks were read without it and how many could not be, or why nothing is known.
export function scanState(status, data) {
    if (status === 429) return { is: 'busy' };
    if (status < 200 || status >= 300 || !data) return { is: 'failed' };
    if (data.found && Number.isFinite(data.block) && HASH.test(data.txHash)) return { is: 'tx', data };
    return data.found === false ? { is: 'none', scanned: Number(data.scanned) || 0, unread: Number(data.unread) || 0, indexed: data.indexed } : { is: 'failed' };
}

// Both answers about a hash as one. A part that did not answer is never read as "not found".
function bothAnswers(block, scan) {
    if (block.is === 'block') return block;
    if (scan.is === 'tx') return scan;
    if (block.is === 'account') return block;
    const gap = ['busy', 'failed', 'invalid'].map(is => [block, scan].find(a => a.is === is)).find(Boolean);
    return gap ? { is: gap.is, text: gap.text } : { is: 'none', scanned: scan.scanned, unread: scan.unread, indexed: scan.indexed };
}

// What the search knows of older transactions (indexed in the answer of /api/extrinsic-by-hash), as text. whole: there is no
// such transaction at all. Only the server's complete says so, and only when the newest blocks were read too (unread 0).
// null: the search looks at the newest blocks only. ways: where else the page can send the reader.
export function olderTransactions(indexed, unread = 0, ways = 'from its block or from the sender\'s account page') {
    const { from, to, complete } = indexed || {};
    if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
    if (complete === true) return unread ? { whole: false, text: '' } : { whole: true, text: `No transaction with this hash from block ${from.toLocaleString('en-US')} to ${to.toLocaleString('en-US')}. Check that you copied the right hash.` };
    return { whole: false, text: from > 1 ? `The explorer is still adding older transactions to the search. Try again later, or open it ${ways}.`
        : `Some older blocks are missing in the search, so the transaction can be in one of them. Open it ${ways}.` };
}

// What was checked for a hash. since: the time of the oldest transfer loaded here, or 0. unread: the blocks that could not be read.
export function checkedText(since, scanned, unread = 0, indexed = null) {
    const older = olderTransactions(indexed, unread);
    if (older && older.whole) return `${older.text} A transaction sent in the last minute may not be in a block yet. Check the account before you send again.`;
    const day = since ? new Date(since).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
    const loaded = day ? `the transfers loaded here (back to ${day})` : 'the transfers loaded here';
    const newest = unread ? `${scanned.toLocaleString('en-US')} of the newest ${plural(scanned + unread, 'block')}` : scanned ? `the newest ${plural(scanned, 'block')}` : 'the newest blocks';
    const gap = unread ? ` ${plural(unread, 'block')} could not be read, so the transaction can be in ${unread === 1 ? 'it' : 'one of them'}. Try again in a minute.` : '';
    return `Checked: block hashes, ${loaded} and ${newest}.${gap}${older ? older.text && ' ' + older.text : ' An older transaction opens from its block or from the sender\'s account page.'}`;
}

export function createGuard(route) {
    let count = 0;
    return () => {
        const mine = ++count, page = route();
        return () => mine === count && page === route();
    };
}

// The answer, or `late` when it takes longer than the wait.
function within(promise, ms, late) {
    let timer;
    return Promise.race([promise, new Promise(resolve => { timer = setTimeout(resolve, ms, late); })]).finally(() => clearTimeout(timer));
}

// The card of an account the network knows. A block or a transaction is opened instead.
export function networkResultHtml(data, E) {
    let html = '';
    if (data.type === 'account') {
        const account = data.data;
        const address = String(account.address || '');
        const known = account.name && account.name !== 'Unknown';
        html = `<h3 class="ui-section-title ui-ruled" tabindex="-1">Account found on the network</h3>`
            + `<p class="ui-lede">Address <span class="mono">${E(address)}</span></p>`
            + (known ? `<p class="ui-lede">Identity: ${E(account.name)}</p>` : '')
            + `<a href="/account/${E(encodeURIComponent(address))}" class="validate-primary">View account</a>`;
    }
    return html;
}

// deps: doc, win, navigate, routeGeneration, esc, load(force) -> false when a list could not be read,
// lists() -> { blocks, transactions, events, loaded } (loaded: each was read at least once),
// makeTable, addressLink, isAddress, toAddress, fetch(path, { signal }), onLeave(f) (f runs once the page is left), waitMs.
export function createSearchPage(deps) {
    const { doc, win, esc: E, waitMs = SEARCH_WAIT_MS } = deps;
    const byId = (id) => doc.getElementById(id);
    const guard = createGuard(deps.routeGeneration);
    let current = '', forceNext = false, complete = true;   // complete: every recent list was read for the query shown

    const state = (kind, text) => stateHtml(kind, text, { esc: E });
    const message = (kind, text, lede = '') => `<div${kind === 'empty' ? ' role="status"' : ''}>${state(kind, text)}${lede ? `<p class="ui-lede">${E(lede)}</p>` : ''}</div>`;

    // The focus is only placed when the pressed button lost it: never taken from a field the reader went to meanwhile.
    function placeFocus(el, options) {
        const on = doc.activeElement;
        if (!on || on === doc.body || on.id === 'deep-search-btn') el.focus(options);
    }

    // One pink action: 'form' is Search, 'network' the Try again under the results, 'result' a control inside them.
    function setMain(mode) {
        for (const [id, main] of [['inline-search-submit-btn', 'form'], ['deep-search-btn', 'network']]) {
            const button = byId(id);
            button.classList.toggle('validate-primary', mode === main);
            button.classList.toggle('validate-secondary', mode !== main);
        }
    }
    // footer: null (hidden), 'again' (Try again) or 'busy' (the same button while it works).
    function draw(html, { main = 'form', footer = null } = {}) {
        byId('search-results-container').innerHTML = html;
        byId('search-footer').hidden = !footer;
        const button = byId('deep-search-btn');
        button.innerHTML = icon('bx-refresh') + 'Try again';
        button.disabled = footer === 'busy';
        if (footer === 'busy') button.setAttribute('aria-busy', 'true'); else button.removeAttribute('aria-busy');
        setMain(main);
    }

    function empty() {
        current = '';
        const field = byId('inline-search-input');
        field.value = '';
        draw('<p class="ui-lede">Recent blocks, transactions and events are searched first. An account address opens its account page.</p>'
            + '<p class="ui-caption">Press <kbd>Enter</kbd> to search.</p>');
        field.focus({ preventScroll: true });
    }

    function tables(found) {
        const short = (hash) => E(String(hash).slice(0, 18));
        const when = { key: 'timestamp', label: 'Time', format: r => E(r.timestamp ? timeAgo(r.timestamp) : '-') };
        const blockLink = r => r.block ? `<a href="/block/${E(r.block)}" class="item-link">${E(r.block)}</a>` : '-';
        const byNumber = (key) => (a, b) => (Number(a[key]) || 0) - (Number(b[key]) || 0);
        return [
            { id: 'search-blocks-table', title: 'Matching blocks', rows: found.blocks, sortKey: 'number', columns: [
                { key: 'number', label: 'Block', searchable: true, sort: byNumber('number'), format: r => `<a href="/block/${E(r.number)}" class="item-link">${E(r.number)}</a>` },
                { key: 'hash', label: 'Hash', searchable: true, format: r => `<a href="/block/${E(r.hash)}" class="item-link mono">${short(r.hash)}…</a>` },
                { key: 'extrinsicsCount', label: 'Extrinsics', sort: byNumber('extrinsicsCount') },
                { key: 'eventsCount', label: 'Events', sort: byNumber('eventsCount') },
                when] },
            { id: 'search-tx-table', title: 'Matching transactions', rows: found.transactions, sortKey: 'block', columns: [
                { key: 'hash', label: 'Tx hash', searchable: true, search: transferTxHash, format: r => r.block ? transferHashLink(r, 'item-link mono') : '-' },
                { key: 'from', label: 'From', searchable: true, format: r => deps.addressLink(r.from) },
                { key: 'to', label: 'To', searchable: true, format: r => deps.addressLink(r.to) },
                { key: 'numericAmount', label: 'Amount (PDEX)', sort: byNumber('numericAmount'), format: r => E(r.amount != null ? r.amount : r.numericAmount) },
                { key: 'block', label: 'Block', sort: byNumber('block'), format: blockLink },
                when] },
            { id: 'search-events-table', title: 'Matching events', rows: found.events, sortKey: 'block', columns: [
                { key: 'section', label: 'Event', searchable: true, format: r => `<strong>${E(r.section)}</strong>.${E(r.method)}` },
                { key: 'block', label: 'Block', sort: byNumber('block'), format: blockLink },
                { key: 'signerAddress', label: 'Signer', searchable: true, format: r => (r.signerName && r.signerName !== 'Unknown') ? E(r.signerName) : deps.addressLink(r.signerAddress) },
                when] }
        ].filter(t => t.rows.length);
    }

    function matches(value) {
        const want = value.toLowerCase();
        const is = (v) => String(v ?? '').toLowerCase() === want;
        const { blocks, transactions, events, loaded } = deps.lists();
        return {
            loaded,
            blocks: blocks.filter(b => is(b.number) || is(b.hash)),
            transactions: transactions.filter(t => is(t.hash) || is(transferTxHash(t)) || is(t.from) || is(t.to)),
            events: events.filter(e => is(e.hash) || is(e.txHash) || is(e.signerAddress) || is(e.block))
        };
    }

    const retryButton = (cls) => `<button type="button" class="${cls}" id="search-retry-btn">${icon('bx-refresh')}Try again</button>`;
    const bindRetry = () => byId('search-retry-btn')?.addEventListener('click', () => run(current, true));
    // Nothing matched in lists that could not all be read: that is not a result.
    function drawUnread(q) {
        const { loaded } = deps.lists();
        draw((loaded ? message('wait', 'Recent activity could not be read again.', `Nothing matches ${q} in what was loaded before.`)
            : message('wait', 'Recent activity is not loaded yet.', `The recent lists were not checked for ${q}, so this is not a result.`))
            + retryButton('validate-primary'), { main: 'result' });
        bindRetry();
    }

    // What the recent lists hold. True when nothing matched a number or a hash: the network is asked next.
    // fresh: the lists were read just now, or are the ones the page keeps up to date.
    function drawQuick(q, fresh) {
        const { value, kind } = classifyQuery(q);
        const found = matches(value);
        const total = found.blocks.length + found.transactions.length + found.events.length;
        complete = found.loaded && fresh;
        if (!total) {
            if (kind !== 'other') return true;
            if (complete) drawUnsearchable(q); else drawUnread(q);
            return false;
        }
        const list = tables(found);
        // A transaction known only by its events still has its page.
        const event = kind === 'hash' && !found.blocks.length && !found.transactions.length && found.events.find(e => e.block && String(e.txHash).toLowerCase() === value.toLowerCase());
        draw(`<p class="ui-caption" role="status">${E(plural(total, 'result'))} for <span id="search-query-display" class="ui-strong">${E(q)}</span></p>`
            + (event ? `<a href="/tx/${E(encodeURIComponent(event.block))}/${E(encodeURIComponent(event.txHash))}" class="validate-primary">View transaction</a>` : '')
            + list.map(t => `<h3 class="search-result-heading">${t.title} <span class="search-result-count">${t.rows.length}</span></h3><div id="${t.id}"></div>`).join('')
            + (complete ? '<p class="ui-caption">From recent activity only. Older items are on the block and account pages.</p>'
                : `<p class="ui-caption" role="status">Some recent lists did not load. Results may be missing.</p>${retryButton('validate-secondary')}`), { main: event ? 'result' : 'form' });
        for (const t of list) deps.makeTable({ container: byId(t.id), rows: t.rows, columns: t.columns, defaultSort: { key: t.sortKey, dir: 'desc' },
            globalSearch: false, pagination: { pageSize: 25, showMoreMax: 100 }, emptyMessage: 'No matching rows.' });
        bindRetry();
        return false;
    }

    function drawUnsearchable(q) {
        draw(message('empty', `Nothing recent matches ${q}.`, 'Search takes a block number, a hash (0x and 64 characters) or an account address. Names and parts of a hash are not searched.')
            + '<div class="search-links"><a href="/blocks" class="validate-secondary">Browse blocks</a><a href="/transactions" class="validate-secondary">Browse transactions</a></div>');
    }

    async function run(q, force) {
        const live = guard();
        const retried = doc.activeElement?.id === 'search-retry-btn';
        draw(state('loading', 'Searching recent blocks, transactions and events…'));
        await null;                  // visit() runs inside the router: a redirect has to wait until it is done
        if (!live()) return;
        // An account address has its own page. It takes the place of the search entry, so Back does not bounce.
        if (deps.isAddress(q)) { deps.navigate(`/account/${encodeURIComponent(deps.toAddress(q))}`, { replace: true }); return; }
        let fresh = false;
        try { fresh = await within(deps.load(force), waitMs, false) !== false; } catch (e) { /* not fresh */ }
        if (!live()) return;
        if (drawQuick(q, fresh)) await searchNetwork(false, live);
        if (retried && live()) placeFocus(byId('search-retry-btn') || byId(byId('search-footer').hidden ? 'inline-search-input' : 'deep-search-btn'), { preventScroll: true });
    }

    // One question to the server, with the time limit. An answer that cannot be read is a failure. A refusal (429) says itself
    // how long to wait: its text goes along.
    const ask = (path, read, signal) => within(Promise.resolve()
        .then(() => deps.fetch(path, { signal }))
        .then(async response => {
            if (response.status !== 429) return read(response.status, response.ok ? await response.json() : null);
            const refusal = await response.json().catch(() => null);
            return { ...read(429, null), text: refusal && typeof refusal.error === 'string' ? refusal.error : '' };
        })
        .catch(() => ({ is: 'failed' })), waitMs, { is: 'failed' });

    // The first answer that finds something, or both together.
    function lookUp(value, kind, signal) {
        if (noSuchBlock(kind, value)) return { is: 'none' };
        const id = encodeURIComponent(value);
        const block = ask(`/api/search/${id}`, (status, data) => {
            const is = networkState(status, data);
            return { is: is === 'block' && !Number.isFinite(data.data.number) ? 'failed' : is, data };
        }, signal);
        if (kind !== 'hash') return block;
        const scan = ask(`/api/extrinsic-by-hash/${id}`, scanState, signal);
        const hit = (answer, is) => answer.then(a => a.is === is ? a : new Promise(() => {}));
        return Promise.race([hit(block, 'block'), hit(scan, 'tx'), Promise.all([block, scan]).then(([a, b]) => bothAnswers(a, b))]);
    }

    // pressed: the reader pressed Try again, so the button stays while it works and the focus follows the answer.
    async function searchNetwork(pressed, live = guard()) {
        const q = current;
        if (!q) return;
        const button = byId('deep-search-btn');
        const held = pressed && doc.activeElement === button;
        draw(state('loading', 'Searching the network…'), pressed ? { main: 'network', footer: 'busy' } : {});
        const { value, kind } = classifyQuery(q);
        // Its requests end with the answer, the time limit or the page (a new query is a new visit): the server stops reading then.
        const requests = new AbortController();
        deps.onLeave(() => requests.abort());
        const answer = await lookUp(value, kind, requests.signal);
        requests.abort();
        if (!live()) return;
        // The page found takes the place of the search entry, so Back leads to the page before the search.
        if (answer.is === 'block') deps.navigate(`/block/${encodeURIComponent(answer.data.data.number)}`, { replace: true });
        else if (answer.is === 'tx') deps.navigate(`/tx/${encodeURIComponent(answer.data.block)}/${encodeURIComponent(answer.data.txHash)}`, { replace: true });
        else if (answer.is === 'account') {
            draw(networkResultHtml(answer.data, E), { main: 'result' });
            if (pressed) placeFocus(byId('search-results-container').querySelector('h3'), { preventScroll: true });
            byId('search-results-container').querySelector('a.validate-primary').scrollIntoView?.({ block: 'nearest' });
        } else if (!complete && answer.is !== 'busy' && !noSuchBlock(kind, value)) {
            drawUnread(q);
        } else if (answer.is === 'none') {
            if (kind === 'number') draw(message('empty', `No block ${q} on the network.`, 'The chain has not reached this number, or it is mistyped.'));
            else {
                const times = deps.lists().transactions.map(t => new Date(t.timestamp).getTime()).filter(time => time > 0);
                draw(message('empty', 'Nothing found for this hash.', checkedText(times.reduce((a, b) => Math.min(a, b), times[0] || 0), answer.scanned, answer.unread, answer.indexed)), answer.unread ? { main: 'network', footer: 'again' } : {});
            }
            if (held && answer.unread) placeFocus(button, { preventScroll: true });
            else if (pressed) placeFocus(byId('inline-search-input'));   // scrolls to the field if it is out of view
        } else if (answer.is === 'invalid') {
            drawUnsearchable(q);
        } else {
            draw(answer.is === 'busy' ? message('wait', answer.text || 'Too many searches. Try again in a minute.')
                : message('failed', 'The network search did not answer.', 'The node may be busy. Your query is kept.'), { main: 'network', footer: 'again' });
            if (held) placeFocus(button, { preventScroll: true });
        }
    }

    // The router's call for /search.
    function visit() {
        const force = forceNext;
        forceNext = false;
        const raw = new URLSearchParams(win.location.search).get('q');
        const q = capQuery(raw);
        const replace = (path) => win.history.replaceState(win.history.state, '', path);
        if (!q) {
            if (raw !== null) replace('/search');
            guard();
            empty();
            return;
        }
        if (q !== raw.trim()) replace('/' + searchTarget(q));
        current = q;
        byId('inline-search-input').value = q;
        byId('search-input').value = q;
        run(q, force);
    }

    // Enter in either field. False when there is nothing to search.
    function openQuery(typed) {
        const q = capQuery(typed);
        if (!q) return false;
        const target = searchTarget(q);
        forceNext = win.location.pathname + win.location.search === '/' + target;
        deps.navigate(target);
        return true;
    }

    byId('search-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') openQuery(e.target.value); });
    byId('search-form').addEventListener('submit', (e) => {
        e.preventDefault();
        if (!openQuery(byId('inline-search-input').value)) byId('inline-search-input').focus();
    });
    byId('deep-search-btn').addEventListener('click', () => searchNetwork(true));

    return { visit };
}
