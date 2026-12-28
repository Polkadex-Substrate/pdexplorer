// The /search page: the query in the address is searched, every state is honest, and a late answer draws nothing.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { decodeAddress, encodeAddress } from '@polkadot/util-crypto';
import { runPage, parse } from './helpers/head-page.js';
import { readRepo } from './helpers/source.js';
import { createSearchPage, capQuery, searchTarget, classifyQuery, networkState } from '../lib/search-page.js';
import { escapeHtml } from '../lib/html-escape.js';

const ADDR = 'esoEt6uZ9vs23yW8aqTACLf1tViGpSLZKnhPXt5Nq7vQwHGew';
const HASH = '0x' + 'ab'.repeat(32);
const BAD = '<img src=x onerror=alert(1)>';
const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));

describe('the query and the answer', () => {
    test('a query is trimmed, capped at 128 and never ends in half a pair', () => {
        assert.equal(capQuery('  12  '), '12');
        assert.equal(capQuery(null), '');
        assert.equal(capQuery('a'.repeat(200)).length, 128);
        const split = capQuery('a'.repeat(127) + '\u{1F600}');
        assert.equal(split, 'a'.repeat(127));
        assert.doesNotThrow(() => searchTarget('x\uD800y'));
        assert.equal(searchTarget("a'b c"), 'search?q=a%27b%20c');
    });
    test('64 hex characters get 0x; only numbers and hashes go to the network', () => {
        assert.deepEqual(classifyQuery('ab'.repeat(32)), { value: HASH, kind: 'hash' });
        assert.deepEqual(classifyQuery('0X' + 'ab'.repeat(32)), { value: HASH, kind: 'hash' });
        assert.equal(classifyQuery('12').kind, 'number');
        assert.equal(classifyQuery('0xab').kind, 'other');
    });
    test('statuses', () => {
        assert.deepEqual([404, 400, 429, 500, 503].map(s => networkState(s)), ['none', 'invalid', 'busy', 'failed', 'failed']);
        assert.equal(networkState(200, {}), 'failed');
        assert.equal(networkState(200, { type: 'block', data: {} }), 'block');
    });
});

// The module over the real markup of index.html, with the lists and the network answers in the test's hands.
function rig({ url = 'search', loaded = true, blocks = [], fetch, waitMs = 1000, load } = {}) {
    const html = readRepo('index.html', import.meta.url);
    const at = html.indexOf('<div class="search-page page-section"');
    const win = new Window({ url: 'http://localhost/' + url });
    const doc = win.document;
    doc.body.innerHTML = '<input id="search-input">' + html.slice(at, html.indexOf('<!-- Account Details Page -->', at));
    const t = { win, doc, generation: 0, went: [], loads: [], data: { blocks, transactions: [], events: [], loaded } };
    t.page = createSearchPage({
        doc, win, esc: escapeHtml, waitMs, routeGeneration: () => t.generation, navigate: (to, o) => t.went.push([to, o]),
        load: load || (async (force) => { t.loads.push(force); }), lists: () => t.data, makeTable: () => {}, addressLink: (a) => escapeHtml(a),
        isAddress: (v) => v === ADDR, toAddress: (v) => v, fetch: fetch || (async () => ({ ok: false, status: 404 }))
    });
    t.open = async (to) => { if (to !== undefined) win.history.pushState(null, '', '/' + to); t.generation++; t.page.visit(); await tick(5); };
    t.$ = (s) => doc.querySelector(s);
    t.box = () => t.$('#search-results-container').textContent.replace(/\s+/g, ' ').trim();
    t.network = async () => { t.$('#deep-search-btn').click(); await tick(10); };
    t.pink = () => Array.from(doc.querySelectorAll('.search-page .validate-primary')).filter(e => !e.closest('[hidden]')).map(e => e.id || e.textContent);
    return t;
}
const answer = (status, data) => async () => ({ ok: status < 400, status, json: async () => data });

describe('the states', () => {
    test('nothing found: a number can go to the network, a name cannot', async () => {
        const t = rig({ url: 'search?q=12345' });
        await t.open();
        assert.match(t.box(), /Nothing recent matches 12345\./);
        assert.equal(t.$('#search-footer').hidden, false);
        assert.deepEqual(t.pink(), ['deep-search-btn']);
        await t.open('search?q=zzzz');
        assert.match(t.box(), /Names and parts of a hash are not searched\./);
        assert.equal(t.$('#search-footer').hidden, true);
        assert.deepEqual(t.pink(), ['inline-search-submit-btn']);
    });
    test('results: counted, the query named, one pink button', async () => {
        const t = rig({ url: 'search?q=7', blocks: [{ number: 7, hash: HASH }] });
        await t.open();
        assert.match(t.box(), /^1 result for 7/);
        const named = t.$('#search-query-display');
        assert.ok(named.classList.contains('ui-strong') && !named.hasAttribute('style'));
        assert.deepEqual(t.pink(), ['inline-search-submit-btn']);
        assert.equal(t.$('#search-retry-btn'), null);
    });
    test('lists that did not load never say that nothing matches', async () => {
        for (const q of ['12345', 'zzzz']) {
            const t = rig({ url: 'search?q=' + q, loaded: false });
            await t.open();
            assert.match(t.box(), /Recent activity is not loaded yet\./);
            assert.doesNotMatch(t.box(), /matches/);
            assert.equal(t.pink().length, 1);
            t.data.loaded = true;
            t.$('#search-retry-btn').click();
            await tick(5);
            assert.deepEqual(t.loads, [false, true]);
            assert.match(t.box(), /Nothing recent matches/);
        }
    });
    test('some lists missing with matches, and a list read that hangs', async () => {
        const t = rig({ url: 'search?q=7', loaded: false, blocks: [{ number: 7, hash: HASH }] });
        await t.open();
        assert.match(t.box(), /Some recent lists did not load\. Results may be missing\./);
        assert.deepEqual(t.pink(), ['inline-search-submit-btn']);
        const slow = rig({ url: 'search?q=8', loaded: false, waitMs: 20, load: () => new Promise(() => {}) });
        await slow.open();
        await tick(40);
        assert.match(slow.box(), /Recent activity is not loaded yet\./);
    });
    test('lists read before but not again: the old ones are named, never a plain "nothing matches"', async () => {
        for (const load of [async () => false, () => new Promise(() => {}), async () => { throw new Error('x'); }]) {
            const t = rig({ url: 'search?q=12345', load, waitMs: 20 });
            await t.open();
            await tick(30);
            assert.match(t.box(), /could not be read again\. ?Nothing matches 12345 in what was loaded before\./);
            assert.deepEqual(t.pink(), ['deep-search-btn']);
            t.$('#search-retry-btn').focus();
            t.$('#search-retry-btn').click();
            await tick(40);
            assert.equal(t.doc.activeElement.id, 'search-retry-btn');   // the redraw keeps the focus
        }
        const some = rig({ url: 'search?q=7', load: async () => false, blocks: [{ number: 7, hash: HASH }] });
        await some.open();
        assert.match(some.box(), /Results may be missing\./);
    });
    test('matching ignores case, and markup in the query stays text above results', async () => {
        const LOUD = '0x' + 'AB'.repeat(32);
        for (const [typed, listed] of [[LOUD, HASH], [HASH, LOUD]]) {
            const t = rig({ url: 'search?q=' + typed, blocks: [{ number: 7, hash: listed }] });
            await t.open();
            assert.match(t.box(), /^1 result for/);
        }
        const t = rig({ url: 'search?q=' + encodeURIComponent(BAD), blocks: [{ number: 7, hash: BAD }] });
        await t.open();
        assert.equal(t.$('#search-query-display').textContent, BAD);
        assert.equal(t.$('#search-results-container img'), null);
    });
    test('a failed network search keeps the focus on its button', async () => {
        const t = rig({ url: 'search?q=5', fetch: answer(503) });
        await t.open();
        t.$('#deep-search-btn').focus();
        t.$('#deep-search-btn').click();
        t.$('#deep-search-btn').disabled = false;
        t.$('#deep-search-btn').blur();   // a browser takes the focus from a disabled button
        assert.equal(t.doc.activeElement, t.doc.body);
        await tick(10);
        assert.equal(t.doc.activeElement.id, 'deep-search-btn');
        t.$('#deep-search-btn').click();
        t.$('#search-input').focus();     // the reader went on to the top bar: it keeps the focus
        await tick(10);
        assert.match(t.box(), /did not answer/);
        assert.equal(t.doc.activeElement.id, 'search-input');
    });
    const failures = [
        ['404 for a number', '5', answer(404), /No block 5 on the network\./, 'inline-search-submit-btn'],
        ['404 for a hash', HASH, answer(404), /No block has this hash\./, 'inline-search-submit-btn'],
        ['400', '5', answer(400), /Names and parts of a hash/, 'inline-search-submit-btn'],
        ['429', '5', answer(429), /Too many searches\. Try again in a minute\./, 'deep-search-btn'],
        ['503', '5', answer(503, { error: 'secret upstream' }), /did not answer/, 'deep-search-btn'],
        ['not JSON', '5', async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('<'); } }), /did not answer/, 'deep-search-btn'],
        ['offline', '5', async () => { throw new TypeError('Failed to fetch'); }, /did not answer/, 'deep-search-btn'],
        ['no answer in time', '5', () => new Promise(() => {}), /did not answer/, 'deep-search-btn']
    ];
    for (const [name, q, fetch, words, pink] of failures) {
        test(`network: ${name}`, async () => {
            const t = rig({ url: 'search?q=' + q, fetch, waitMs: 20 });
            await t.open();
            await t.network();
            await tick(30);
            assert.match(t.box(), words);
            assert.doesNotMatch(t.box(), /secret/);
            assert.deepEqual(t.pink(), [pink]);
            assert.equal(t.$('#deep-search-btn').hasAttribute('aria-busy'), false);
        });
    }
    test('network: a block and an account, their text escaped, the link pink and the heading focused', async () => {
        const block = rig({ url: 'search?q=' + 'ab'.repeat(32), fetch: answer(200, { type: 'block', data: { number: 9, hash: BAD, authorAddress: BAD, extrinsicsCount: 1, eventsCount: 2 } }) });
        await block.open();
        await block.network();
        assert.equal(block.$('#search-results-container img'), null);
        assert.match(block.box(), /Block found on the network.*1 extrinsic, 2 events.*View block/);
        assert.deepEqual(block.pink(), ['View block']);
        assert.equal(block.doc.activeElement.tagName, 'H3');
        assert.equal(block.$('#search-footer').hidden, true);
        const account = rig({ url: 'search?q=5', fetch: answer(200, { type: 'account', data: { address: ADDR, name: BAD, balance: 1 } }) });
        await account.open();
        await account.network();
        assert.equal(account.$('#search-results-container img'), null);
        assert.ok(account.box().includes('Identity: ' + BAD));
        assert.equal(account.$('#search-results-container a.validate-primary').getAttribute('href'), '/account/' + ADDR);
        assert.deepEqual(account.pink(), ['View account']);
    });
    test('the busy button, and a late answer for an earlier query or another page draws nothing', async () => {
        for (const leave of [async (t) => t.open('search?q=zzzz'), async (t) => { t.generation++; }]) {
            let finish;
            const t = rig({ url: 'search?q=5', fetch: () => new Promise(r => { finish = r; }) });
            await t.open();
            await t.network();
            assert.match(t.box(), /Searching the network…/);
            assert.equal(t.$('#deep-search-btn').disabled, true);
            assert.equal(t.$('#deep-search-btn').getAttribute('aria-busy'), 'true');
            assert.deepEqual(t.pink(), ['deep-search-btn']);
            await leave(t);
            const before = t.box();
            finish({ ok: false, status: 404 });
            await tick(5);
            assert.equal(t.box(), before);
        }
        // The same page, a newer search: the first answer comes last.
        const answers = [];
        const held = rig({ url: 'search?q=5', load: () => new Promise(r => answers.push(r)) });
        held.page.visit();
        await tick(5);
        held.win.history.pushState(null, '', '/search?q=6');
        held.page.visit();
        await tick(5);
        answers[0]();
        await tick(5);
        assert.match(held.box(), /^Searching recent/);
        answers[1]();
        await tick(5);
        assert.match(held.box(), /Nothing recent matches 6\./);
        let release;
        const t = rig({ url: 'search?q=5', load: () => new Promise(r => { release = r; }) });
        await t.open();
        const old = release;
        await t.open('search?q=6');
        release();
        await tick(5);
        old();
        await tick(5);
        assert.match(t.box(), /Nothing recent matches 6\./);
    });
    test('an address is not searched: it takes the place of the search entry', async () => {
        const t = rig({ url: 'search?q=' + ADDR });
        await t.open();
        assert.deepEqual(t.went, [['/account/' + ADDR, { replace: true }]]);
        assert.deepEqual(t.loads, []);
    });
    test('the page form and the top bar submit the same address; blank only focuses the field', async () => {
        const t = rig();
        await t.open();
        assert.deepEqual(t.pink(), ['inline-search-submit-btn']);
        t.$('#inline-search-input').value = '   ';
        t.$('#inline-search-submit-btn').click();
        assert.deepEqual(t.went, []);
        t.$('#inline-search-input').value = ' a b ';
        t.$('#inline-search-submit-btn').click();
        t.$('#search-input').value = '12';
        t.$('#search-input').dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'Enter' }));
        assert.deepEqual(t.went.map(w => w[0]), ['search?q=a%20b', 'search?q=12']);
    });
});

// The whole explorer: the address, the history and the lists.
const BLOCK = (n) => ({ number: n, hash: '0x' + String(n).padStart(64, '0'), extrinsicsCount: 1, eventsCount: 1, timestamp: 1700000000000, authorAddress: ADDR });
const API = { '/api/blocks': { blocks: [BLOCK(100), BLOCK(101)], status: 'Synced' }, '/api/transactions': { transactions: [], status: 'Synced' }, '/api/events': { events: [], status: 'Synced' } };
const OTHER_FORM = encodeAddress(decodeAddress(ADDR), 42);   // the same account as other networks write it
const BOX = { dump: '#search-results-container' };
const at = (expr) => ({ js: expr });
const enter = (q) => [{ type: '#search-input', value: q }, { js: "document.getElementById('search-input').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter' }))", wait: 100 }];
const PAGES = {
    load: { path: 'search?q=100', steps: [BOX, at("[document.getElementById('search-input').value, document.getElementById('inline-search-input').value, history.length, document.querySelector('link[rel=canonical]').getAttribute('href'), document.querySelector('meta[name=robots]').getAttribute('content'), Array.from(document.querySelectorAll('.search-page h1')).length]")] },
    back: { path: 'search?q=100', steps: [...enter('101'), BOX, { back: true, wait: 100 }, BOX, at('location.search')] },
    again: { path: 'search?q=100', steps: [at('history.length'), ...enter('100'), at('history.length')] },
    blank: { path: 'search?q=%20%20', steps: [BOX, at('location.pathname + location.search')] },
    address: { path: 'blocks', steps: [...enter(ADDR), at('[location.pathname + location.search, history.length]'), { back: true, wait: 100 }, at('location.pathname + location.search')] },
    markup: { path: 'search?q=' + encodeURIComponent(BAD), steps: [BOX, at("document.querySelectorAll('.search-page img').length")] },
    odd: { path: 'search?q=%E0%A4%A', steps: [BOX] },
    event: { path: 'search?q=77', api: { '/api/events': { events: [{ hash: '77-1', block: 77, section: 'balances', method: 'Transfer', signerAddress: ADDR, signerName: 'Unknown', timestamp: 1700000000000 }], status: 'Synced' } }, steps: [BOX] },
    unread: { path: 'search?q=12345', api: { '/api/blocks': { __status: 503, error: 'x' } }, steps: [BOX] },
    failedAgain: { path: 'search?q=12345', steps: [BOX, at("(window.fetch = globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); }, 1)"), ...enter('12345'), BOX] },
    prefix: { path: 'search?q=' + OTHER_FORM, steps: [at('location.pathname')] },
    wallet: { path: 'search?q=12345', steps: [{ type: '#inline-search-input', value: 'typed' }, { storage: { pdex_wallet_address: ADDR }, wait: 100 }, at("document.getElementById('inline-search-input').value")] },
    long: { path: 'search?q=' + 'a'.repeat(200), steps: [at('location.search.length')] }
};
const R = {};
before(async () => {
    const queue = Object.entries(PAGES);
    await Promise.all([0, 1, 2].map(async () => {
        while (queue.length) {
            const [k, s] = queue.shift();
            R[k] = await runPage({ seed: { pdex_tour_seen_v1: '1' }, ...s, api: { ...API, ...s.api } });
        }
    }));
}, { timeout: 200000 });
const words = (d) => parse(d || '').document.body.textContent.replace(/\s+/g, ' ').trim();
const values = (k) => R[k].dumps.filter(d => !(typeof d === 'string' && d.startsWith('<')) && d !== true);
const boxes = (k) => R[k].dumps.filter(d => typeof d === 'string' && d.startsWith('<')).map(words);

describe('/search in the explorer', () => {
    test('no page threw', () => { for (const k of Object.keys(PAGES)) assert.deepEqual(R[k].errors, [], k); });
    test('?q= runs the search on load, adds no entry, stays out of search engines, one h1', () => {
        assert.match(boxes('load')[0], /^1 result for 100/);
        assert.deepEqual(values('load')[0], ['100', '100', 1, 'https://explorer.polkadex.ee/search', 'noindex, nofollow', 1]);
    });
    test('Back restores the earlier query', () => {
        assert.match(boxes('back')[0], /^1 result for 101/);
        assert.match(boxes('back')[1], /^1 result for 100/);
        assert.equal(values('back').at(-1), '?q=100');
    });
    test('the same query again adds no entry and reads the lists afresh', () => {
        const [first, second] = values('again');
        assert.equal(first, second);
        assert.ok(R.again.fetched.filter(u => u.includes('/api/blocks')).length >= 2);
    });
    test('a blank q is the empty form at /search', () => {
        assert.match(boxes('blank')[0], /Press Enter to search\./);
        assert.equal(values('blank')[0], '/search');
    });
    test('an address replaces the search entry, so Back leaves in one step', () => {
        assert.deepEqual(values('address')[0], ['/account/' + ADDR, 2]);
        assert.equal(values('address')[1], '/blocks');
    });
    test('events are searched, and an unread list or a failed new read says so', () => {
        assert.match(boxes('event')[0], /^1 result for 77\s*Matching events/);
        assert.match(boxes('unread')[0], /Recent activity is not loaded yet\./);
        assert.match(boxes('failedAgain')[0], /Nothing recent matches 12345\./);
        assert.match(boxes('failedAgain')[1], /Recent activity could not be read again\./);
    });
    test('an address of another prefix opens the page of the Polkadex form', () => assert.equal(values('prefix')[0], '/account/' + ADDR));
    test('a wallet change leaves the search and the typed text alone', () => assert.equal(values('wallet')[0], 'typed'));
    test('markup, a broken percent sequence and a long q', () => {
        assert.ok(boxes('markup')[0].includes(BAD));
        assert.equal(values('markup')[0], 0);
        assert.match(boxes('odd')[0], /Nothing recent matches/);
        assert.equal(values('long')[0], '?q='.length + 128);
    });
});
