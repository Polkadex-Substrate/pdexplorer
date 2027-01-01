// The card a /tx/<block>/<hash> link shows when there is no such transaction, and the search it offers: the real page.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { runPage } from './helpers/head-page.js';

const H = '0x' + 'cd'.repeat(32);
const BOX = '#tx-details-container', BTN = '#tx-recover-btn';
const docOf = (html) => { const w = new Window(); w.document.body.innerHTML = html || ''; return w.document; };
const text = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : null);
const NOT_FOUND = { __status: 404, error: 'Extrinsic not found in block' };
const searched = (answer, steps = []) => ({ path: 'tx/100/' + H, api: { '/api/extrinsic-by-hash/': answer, '/api/extrinsic/': NOT_FOUND }, steps: [{ dump: BOX }, { focus: BTN }, { click: BTN }, { dump: BOX }, { active: true }, ...steps] });
const card = (html) => {
    const d = docOf(html), b = d.querySelector(BTN), s = d.querySelector('#tx-recover-status'), l = d.querySelector('a.validate-secondary');
    const lines = Array.from(d.querySelectorAll('p.ui-lede:not([role])')).map(text);
    return { head: text(d.querySelector('h1')), title: text(d.querySelector('h2')), body: lines[0], warning: lines[1], lines: lines.length, button: text(b), link: text(l), status: text(s), role: s && s.getAttribute('role'),
        disabled: !!b && b.hasAttribute('disabled'), busy: b && b.getAttribute('aria-busy') };
};

describe('the card', () => {
    const P = {};
    before(async () => {
        const scenes = {
            bad: { path: 'tx/123/not-a-hash', steps: [{ dump: BOX }, { click: BTN }] },
            event: { path: 'tx/123/event-0xabc-4', steps: [{ dump: BOX }, { click: BTN }] },
            serverBad: { path: 'tx/100/' + H, api: { '/api/extrinsic/': { __status: 400, error: 'Reworded.', code: 'INVALID_HASH' } }, steps: [{ dump: BOX }] },
            miss: searched({ found: false, txHash: H, scanned: 200, fromBlock: 900, toBlock: 701 }),
            part: searched({ found: false, txHash: H, scanned: 1997, unread: 3, fromBlock: 9000, toBlock: 8990 }),
            hang: searched({ __hang: true }),
            found: searched({ __hang: false, found: true, block: 98, txHash: H, scanned: 8 }),
            html429: searched({ __status: 429, __html: '<html><head><title>429</title></head><body>Too Many Requests nginx</body></html>' }),
            json429: searched({ __status: 429, error: 'Slow down please.' }),
            bare429: searched({ __status: 429 }),
            broken: searched({ __status: 500, error: 'Internal error.' })
        };
        const queue = Object.entries(scenes);
        await Promise.all([0, 1, 2].map(async () => { while (queue.length) { const [k, s] = queue.shift(); P[k] = await runPage(s); } }));
    }, { timeout: 300000 });
    const at = (k, i = 0) => card(P[k].dumps[i]);

    test('each of the cases says that not found is not failed', () => {
        for (const k of ['bad', 'event', 'serverBad', 'miss']) { const c = at(k); assert.deepEqual([c.head, c.warning, c.lines], ['Transaction not found', 'Not found does not mean failed. Check the account before you send again.', 2], k); }
    });
    test('not a hash: what one looks like, one way on, no second search link', () => {
        const c = at('bad');
        assert.deepEqual([c.title, c.body, c.button, c.link], ['Not a transaction hash', 'A transaction hash has 64 characters (0 to 9, a to f), with or without 0x. Check the link.', 'Search for it', null]);
        assert.equal(P.bad.final.path, '/search?q=not-a-hash');
        assert.equal(c.role, 'status');
    });
    test('an event id: its block', () => {
        const c = at('event');
        assert.deepEqual([c.title, c.body, c.button], ['An event, not a transaction', 'Events are listed in their block.', 'View block #123']);
        assert.equal(P.event.final.path, '/block/123');
    });
    test('the server says it is not a hash: told by the code, not the wording', () => assert.equal(at('serverBad').title, 'Not a transaction hash'));
    test('not in the block', () => {
        const c = at('miss');
        assert.deepEqual([c.title, c.body, c.button, c.link, c.status], ['Not in block #100', 'This hash is not in block #100 or the two blocks either side. The link may be old.', 'Search recent blocks', 'Search for this hash', '']);
    });
    test('searching: Searching…, disabled, busy', () => {
        const c = at('hang', 1);
        assert.deepEqual([c.button, c.disabled, c.busy, c.status], ['Searching…', true, 'true', '']);
    });
    test('a miss says how far it looked and what to try; the button is ready again with the focus', () => {
        const c = at('miss', 1);
        assert.deepEqual([c.status, c.button, c.disabled, c.busy], ['Not in the last 200 blocks. Search for this hash also checks block hashes and loaded transfers.', 'Search recent blocks', false, 'false']);
        assert.equal(P.miss.dumps[2], 'BUTTON.ui-action');
    });
    test('a miss with blocks that could not be read says so', () => assert.equal(at('part', 1).status, 'Not in 1,997 of the last 2,000 blocks; the others could not be read. Search for this hash also checks block hashes and loaded transfers.'));
    test('found: the page moves to the right block', () => assert.equal(P.found.final.path, `/tx/98/${H}`));
    test('429: a page, a bare JSON and a JSON with its own words', () => {
        assert.equal(at('html429', 1).status, 'Too many requests. Wait a minute, then try again.');
        assert.equal(at('bare429', 1).status, 'Too many requests. Wait a minute, then try again.');
        assert.equal(at('json429', 1).status, 'Slow down please.');
    });
    test('anything else: Search failed. Try again.', () => assert.equal(at('broken', 1).status, 'Search failed. Try again.'));
});
