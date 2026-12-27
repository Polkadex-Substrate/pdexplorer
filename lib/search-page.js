// The /search page. The address is the state: /search?q=... is read on every visit, and a late answer never draws over a
// newer query or another page.
import { icon, stateHtml } from './ui-parts.js';
import { plural, timeAgo } from './relative-time.js';

export const SEARCH_MAX = 128;            // the server's limit
export const SEARCH_WAIT_MS = 20000;
const LOOSE_HASH = /^[0-9a-fA-F]{64}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;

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

export function networkResultHtml(data, E) {
    const link = (address) => `<a href="/account/${E(encodeURIComponent(address))}" class="item-link mono">${E(address)}</a>`;
    let html = '';
    if (data.type === 'block') {
        const block = data.data;
        const author = String(block.authorAddress || 'System');
        html = `<h3 class="ui-section-title ui-ruled" tabindex="-1">Block found on the network</h3>`
            + `<p class="ui-lede">Block ${E(block.number)}</p>`
            + `<p class="ui-lede">Hash <span class="mono">${E(block.hash)}</span></p>`
            + `<p class="ui-lede">Author ${author === 'System' ? 'System' : link(author)}</p>`
            + `<p class="ui-lede">${E(plural(Number(block.extrinsicsCount) || 0, 'extrinsic'))}, ${E(plural(Number(block.eventsCount) || 0, 'event'))}</p>`
            + `<a href="/block/${E(encodeURIComponent(block.number))}" class="validate-primary">View block</a>`;
    } else if (data.type === 'account') {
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

const LOCAL_NOTE = 'This search covers the recent blocks, transactions and events loaded in your browser. ';

// deps: doc, win, navigate, routeGeneration, esc, load(force) -> false when a list could not be read,
// lists() -> { blocks, transactions, events, loaded } (loaded: each was read at least once),
// makeTable, addressLink, isAddress, toAddress, fetch, waitMs.
export function createSearchPage(deps) {
    const { doc, win, esc: E, waitMs = SEARCH_WAIT_MS } = deps;
    const byId = (id) => doc.getElementById(id);
    const guard = createGuard(deps.routeGeneration);
    let current = '', forceNext = false;

    const state = (kind, text) => stateHtml(kind, text, { esc: E });
    const message = (kind, text, lede = '') => `<div${kind === 'empty' ? ' role="status"' : ''}>${state(kind, text)}${lede ? `<p class="ui-lede">${E(lede)}</p>` : ''}</div>`;

    // The focus is only placed when the pressed button lost it: never taken from a field the reader went to meanwhile.
    function placeFocus(el, options) {
        const on = doc.activeElement;
        if (!on || on === doc.body || on.id === 'deep-search-btn') el.focus(options);
    }

    // One pink action: 'form' is Search, 'network' the button under the results, 'result' a control inside them.
    function setMain(mode) {
        for (const [id, main] of [['inline-search-submit-btn', 'form'], ['deep-search-btn', 'network']]) {
            const button = byId(id);
            button.classList.toggle('validate-primary', mode === main);
            button.classList.toggle('validate-secondary', mode !== main);
        }
    }
    // footer: null (hidden), 'search', 'again' or 'busy'.
    function draw(html, { main = 'form', footer = null } = {}) {
        byId('search-results-container').innerHTML = html;
        byId('search-footer').hidden = !footer;
        const button = byId('deep-search-btn');
        button.innerHTML = footer === 'again' ? icon('bx-refresh') + 'Try again' : icon('bx-globe') + 'Search the network';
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
                { key: 'hash', label: 'Tx hash', searchable: true, format: r => r.block
                    ? `<a href="/tx/${E(r.block)}/${E(r.hash)}" class="item-link mono">${short(r.hash)}…</a>`
                    : `<span class="mono">${short(r.hash)}…</span>` },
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
            transactions: transactions.filter(t => is(t.hash) || is(t.from) || is(t.to)),
            events: events.filter(e => is(e.hash) || is(e.txHash) || is(e.signerAddress) || is(e.block))
        };
    }

    // fresh: the lists were read just now, or are the ones the page keeps up to date.
    function drawQuick(q, fresh) {
        const { value, kind } = classifyQuery(q);
        const found = matches(value);
        const total = found.blocks.length + found.transactions.length + found.events.length;
        const retry = (cls) => `<button type="button" class="${cls}" id="search-retry-btn">${icon('bx-refresh')}Try again</button>`;
        if (total) {
            const list = tables(found);
            draw(`<p class="ui-caption" role="status">${E(plural(total, 'result'))} for <span id="search-query-display" class="ui-strong">${E(q)}</span></p>`
                + list.map(t => `<h3 class="search-result-heading">${t.title} <span class="search-result-count">${t.rows.length}</span></h3><div id="${t.id}"></div>`).join('')
                + (found.loaded && fresh ? '<p class="ui-caption">From recent activity only. Older items are on the block and account pages.</p>'
                    : `<p class="ui-caption" role="status">Some recent lists did not load. Results may be missing.</p>${retry('validate-secondary')}`));
            for (const t of list) deps.makeTable({ container: byId(t.id), rows: t.rows, columns: t.columns, defaultSort: { key: t.sortKey, dir: 'desc' },
                globalSearch: false, pagination: { pageSize: 25, showMoreMax: 100 }, emptyMessage: 'No matching rows.' });
        } else if (!found.loaded || !fresh) {
            const network = kind !== 'other';
            draw((found.loaded ? message('wait', 'Recent activity could not be read again.', `Nothing matches ${q} in what was loaded before.`)
                : message('wait', 'Recent activity is not loaded yet.', `Nothing was checked for ${q}, so this is not a result.`))
                + retry(network ? 'validate-secondary' : 'validate-primary'), network ? { main: 'network', footer: 'search' } : { main: 'result' });
        } else if (kind !== 'other') {
            draw(message('empty', `Nothing recent matches ${q}.`, LOCAL_NOTE + (kind === 'number'
                ? 'The network search finds any block by its number.'
                : 'The network search can check if this is a block hash. It cannot find a transaction by its hash.')), { main: 'network', footer: 'search' });
        } else {
            drawUnsearchable(q);
        }
        const again = byId('search-retry-btn');
        if (again) again.addEventListener('click', () => run(current, true));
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
        drawQuick(q, fresh);
        if (retried) placeFocus(byId('search-retry-btn') || byId('inline-search-input'), { preventScroll: true });
    }

    async function searchNetwork() {
        const q = current;
        if (!q) return;
        const live = guard();
        const button = byId('deep-search-btn');
        const held = doc.activeElement === button;
        draw(state('loading', 'Searching the network…'), { main: 'network', footer: 'busy' });
        const { value, kind } = classifyQuery(q);
        const ask = async () => {
            const response = await deps.fetch(`/api/search/${encodeURIComponent(value)}`);
            const data = response.ok ? await response.json() : null;
            return { is: networkState(response.status, data), data };
        };
        const answer = await within(ask().catch(() => ({ is: 'failed' })), waitMs, { is: 'failed' });
        if (!live()) return;
        const again = { main: 'network', footer: 'again' };
        if (answer.is === 'block' || answer.is === 'account') {
            draw(networkResultHtml(answer.data, E), { main: 'result' });
            placeFocus(byId('search-results-container').querySelector('h3'), { preventScroll: true });
            byId('search-results-container').querySelector('a.validate-primary').scrollIntoView?.({ block: 'nearest' });
        } else if (answer.is === 'none') {
            draw(kind === 'number'
                ? message('empty', `No block ${q} on the network.`, 'The chain has not reached this number, or it is mistyped.')
                : message('empty', 'No block has this hash.', 'If it is a transaction hash, it is not in the recent transactions loaded here, and a transaction cannot be found by its hash alone. Open it from its block or from the sender\'s account page.'));
            placeFocus(byId('inline-search-input'));   // scrolls to the field if it is out of view
        } else if (answer.is === 'invalid') {
            drawUnsearchable(q);
        } else {
            draw(answer.is === 'busy' ? message('wait', 'Too many searches. Try again in a minute.')
                : message('failed', 'The network search did not answer.', 'The node may be busy. Your query is kept.'), again);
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
    byId('deep-search-btn').addEventListener('click', searchNetwork);

    return { visit };
}
