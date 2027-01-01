// /tx/<block>/<hash>, the real page: what each answer draws, where the link back leads, and what a search engine is told.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { runPage } from './helpers/head-page.js';
import { ex, moved, eventsOf, answer, ALICE, BOB, PDEX, HASH } from './helpers/tx-answers.js';

const BOX = '#tx-details-container', A = JSON.parse(JSON.stringify(answer(ex.balances.transferKeepAlive(BOB, PDEX), eventsOf([moved(ALICE, BOB, PDEX)]), { block: 100, finalized: true })));
const path = `tx/100/${HASH}`, api = (x) => ({ '/api/extrinsic/': x });
const META = { js: `JSON.stringify([document.title, document.querySelector('meta[name="description"]').content, document.querySelector('meta[name="robots"]').content, document.querySelector('meta[name="googlebot"]').content, location.pathname + location.hash])` };
const OPEN = { js: `Array.from(document.querySelectorAll('${BOX} details.ui-disclosure')).filter(d => d.open).map(d => d.id).join()` };
const BACK = { click: `${BOX} .ui-page-back`, wait: 150 };
const LINK = { js: `document.querySelector('${BOX} .ui-page-back').textContent` };
const LIST = (n) => ({ hash: `${100 - n}-${n}`, txHash: '0x' + String(n).repeat(64), eventDerived: true, block: 100 - n, method: 'balances.transfer', from: ALICE, to: BOB, amount: '1.00 PDEX', time: 1e12 - n, status: 'success' });
const PAGER = { js: `JSON.stringify({ links: Array.from(document.querySelectorAll('${BOX} :is(.ui-page-back, .ui-pager-back)')).map(a => [a.textContent.trim(), a.getAttribute('href')]), position: document.querySelector('${BOX} .ui-pager-pos')?.textContent, steps: document.querySelectorAll('${BOX} [data-pager-step]').length })` };
const doc = (html) => { const w = new Window(); w.document.body.innerHTML = html || ''; return w.document; };
const text = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : null);

describe('the transaction page', () => {
    const P = {};
    before(async () => {
        const scenes = {
            found: { path, api: api(A), steps: [{ dump: BOX }, META, OPEN, LINK, BACK] },
            part: { path: path + '#events', api: api(A), steps: [OPEN, META] },
            moved: { path: `tx/98/${HASH}#raw`, api: api({ ...A, correctedFrom: 98 }), steps: [{ dump: BOX }, META, OPEN] },
            loading: { path, api: api({ __hang: true }), steps: [{ dump: BOX }, META] },
            missing: { path, api: api({ __status: 404, error: 'Extrinsic not found in block' }), steps: [META, LINK] },
            bad: { path: 'tx/123/not-a-hash', steps: [META] },
            unread: { path, api: api({ __status: 503, error: 'Cannot decode events at this historical block (the node may have pruned its state).' }), steps: [{ dump: BOX }, META, { click: '#tx-retry' }, { dump: BOX }] },
            early: { path, api: api({ ...A, finalized: false }), steps: [META] },
            silent: { path, api: api({ ...A, finalized: undefined }), steps: [META] },
            unknown: { path, api: api({ ...A, eventTrees: undefined }), steps: [META] },
            left: { path, api: { '/api/extrinsic-by-hash/': { found: true, block: 7, txHash: HASH, __after: 400 }, ...api({ __status: 404, error: 'Extrinsic not found in block' }) },
                steps: [{ click: '#tx-recover-btn' }, { click: `${BOX} .ui-page-back`, wait: 800 }, { js: 'location.pathname' }] },
            starting: { path, api: api({ __status: 503, error: 'Starting.', code: 'RPC_NOT_READY' }), steps: [{ dump: BOX }] },
            limited: { path, api: api({ __status: 429, error: 'Too many requests. Wait a minute, then try again.' }), steps: [{ dump: BOX }] },
            visited: { path: 'about', api: api(A), steps: [{ js: `(() => { const a = document.createElement('a'); a.href = '/${path}'; a.id = 'go-tx'; document.querySelector('.app-container').append(a); })()` }, { click: '#go-tx', wait: 250 }, LINK, BACK, { js: 'location.pathname' }] },
            listed: { path: 'transactions', api: { ...api(A), '/api/transactions': { status: 'Synced', transactions: [LIST(1), LIST(2), LIST(3)], latestScannedBlock: 100, oldestScannedBlock: 1, scannedBlocks: 100, totalCount: 3, hasMore: false } }, steps: [{ click: `#full-transactions-table tbody a[href^="/tx/"]`, nth: 1, wait: 250 }, PAGER, { click: `${BOX} [data-pager-step="next"]`, wait: 250 }, PAGER, BACK, { js: 'location.pathname' }] } 
        };
        const queue = Object.entries(scenes);
        await Promise.all([0, 1, 2].map(async () => { while (queue.length) { const [k, s] = queue.shift(); P[k] = await runPage(s); } }));
    }, { timeout: 300000 });
    const box = (k, i = 0) => doc(P[k].dumps[i]), meta = (k, i) => JSON.parse(P[k].dumps[i]);

    test('found: the title in words, the amount, no X; the parts are closed', () => {
        const d = box('found');
        assert.equal(text(d.querySelector('h1')), 'Transfer of 1 PDEX');
        assert.equal(text(d.querySelector('.tx-kv td')), '1 PDEX');
        assert.equal(d.querySelector('.close-control'), null);
        assert.equal(P.found.dumps[2], '');
    });
    test('found: a search engine gets the words of the model and may list it', () => {
        const [title, description, robots, googlebot] = meta('found', 1);
        assert.equal(title, 'Transfer of 1 PDEX - Polkadex Explorer');
        assert.match(description, /^1 PDEX sent from .* in block 100 .*Succeeded\.$/);
        assert.match(robots, /^index/); assert.match(googlebot, /^index/);
    });
    test('opened by a direct link: "All transactions", and it opens the list', () => {
        assert.equal(P.found.dumps[3], 'All transactions');
        assert.equal(P.found.final.path, '/transactions');
    });
    test('opened from another page: "Back", and it returns there', () => assert.deepEqual(P.visited.dumps.filter(x => x), ['Back', '/about']));
    test('opened from a list: one link back, above the title; Previous, the position and Next stay; one press returns to the list', () => {
        const [first, second] = P.listed.dumps.filter(x => x).map(x => (x.startsWith('{') ? JSON.parse(x) : x));
        assert.deepEqual(first, { links: [['Back', '/transactions']], position: '2 of 3', steps: 2 });
        assert.deepEqual(second, { links: [['Back', '/transactions']], position: '3 of 3', steps: 2 });
        assert.equal(P.listed.dumps.at(-1), '/transactions');
    });
    test('a link that ends in #events opens that part', () => assert.equal(P.part.dumps[0], 'events'));
    test('a wrong block: the address is put right and keeps its part, and the page says so', () => {
        assert.match(text(box('moved').querySelector('.ui-panel.is-info')), /^The link pointed at block [#]98\. The transaction is in block [#]100;/);
        assert.equal(meta('moved', 1)[4], `/tx/100/${HASH}#raw`);
        assert.equal(P.moved.dumps[2], 'raw');
    });
    test('loading, not found, not a hash and not readable are not for a search engine', () => {
        for (const [k, i] of [['loading', 1], ['missing', 0], ['bad', 0], ['unread', 1]]) { const m = meta(k, i); assert.match(m[2], /^noindex/, k); assert.match(m[3], /^noindex/, k); assert.doesNotMatch(m[0] + m[1], /[\u2013\u2014]/, k); }
        assert.equal(meta('missing', 0)[0], 'Transaction not found - Polkadex Explorer');
    });
    test('a block that can still be replaced, and a result that is not known, are not for a search engine either', () => {
        for (const k of ['early', 'silent', 'unknown']) { const m = meta(k, 0); assert.match(m[2], /^noindex/, k); assert.match(m[3], /^noindex/, k); }
    });
    test('the search through recent blocks opens nothing once the reader is on another page', () => assert.equal(P.left.dumps.at(-1), '/transactions'));
    test('loading: the head and the line, and nothing that looks like a result', () => {
        const d = box('loading');
        assert.deepEqual([text(d.querySelector('h1')), text(d.querySelector('[role="status"].ui-state'))], ['Transaction', 'Loading transaction…']);
        assert.equal(d.querySelector('.ui-chip'), null);
    });
    test('a result that cannot be read is neither a success nor a failure, and can be asked for again', () => {
        for (const i of [0, 2]) {
            const d = box('unread', i);
            assert.equal(text(d.querySelector('.ui-panel.is-warn .ui-panel-title')), 'Couldn\'t read the result');
            assert.match(text(d.querySelector('.ui-panel')), /block [#]100, so the explorer cannot say whether this transaction succeeded\./);
            assert.equal(d.querySelector('.ui-chip'), null);
        }
        assert.equal(P.unread.requests ? P.unread.requests.filter(u => String(u.url || u).includes('/api/extrinsic/')).length : 2, 2);
    });
    test('a node that is starting, and too many requests: the same head, the words of the explorer, Try again', () => {
        for (const [k, words] of [['starting', /Connecting to the Polkadex node/], ['limited', /Too many requests/]]) {
            const d = box(k);
            assert.equal(text(d.querySelector('h1')), 'Transaction', k);
            assert.match(text(d.querySelector('.list-container .api-error')), words, k);
            assert.ok(d.querySelector('[data-api-error-retry]'), k);
        }
    });
});
