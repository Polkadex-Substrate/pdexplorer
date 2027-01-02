// lib/tx-page-view.js: the transaction page as markup, from the real model (lib/tx-page-model.js) over real calls and events.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { txModel } from '../lib/tx-page-model.js';
import * as view from '../lib/tx-page-view.js';
import { pageBackHtml } from '../lib/close-control.js';
import { readRepo } from './helpers/source.js';
import { ex, event, moved, ran, itemFailed, stopped, batchDone, eventsOf, answer, ALICE, BOB, CAROL, PDEX, HASH } from './helpers/tx-answers.js';

const send = (to, planck) => ex.balances.transferKeepAlive(to, planck);
const SHORT = { Token: 'FundsUnavailable' };
const text = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : null);
const boxOf = (html) => { const d = new Window().document; d.body.innerHTML = '<div id="box"></div>'; const b = d.getElementById('box'); b.innerHTML = html; return b; };
const json = (v) => `<span class="json-string">${JSON.stringify(v).length}</span>`;
const page = (a, depth = 0) => boxOf(view.txPageHtml(txModel(a), { answer: a, json, time: (ms) => `at ${ms}`, depth }));
const paid = (over = {}) => answer(send(BOB, PDEX), eventsOf([moved(ALICE, BOB, PDEX)]), over);
const batchOf = (n) => answer(ex.utility.batch(Array.from({ length: n }, () => send(BOB, PDEX))), eventsOf([...Array.from({ length: n }, () => [moved(ALICE, BOB, PDEX), ran()]).flat(), batchDone()]));
const rows = (b) => Array.from(b.querySelectorAll('table.tx-kv tr')).map(r => [text(r.querySelector('th')), text(r.querySelector('td'))]);

describe('the link back', () => {
    const states = {
        loading: (depth) => view.txLoadingHtml({ hash: HASH, block: 100, depth }),
        found: (depth) => view.txPageHtml(txModel(paid()), { answer: paid(), json, time: String, depth }),
        failed: (depth) => { const a = answer(send(BOB, PDEX), eventsOf([], { error: SHORT })); return view.txPageHtml(txModel(a), { answer: a, json, time: String, depth }); },
        unread: (depth) => view.txFailedHtml({ hash: HASH, block: 100, depth, unread: true }),
        error: (depth) => view.txFailedHtml({ hash: HASH, block: 100, depth, unread: false }),
        ...Object.fromEntries([['not found', HASH, false], ['event id', 'event-0xabc-4', true], ['no hash', 'nope', true]].map(([k, hash, badHash]) => [k, (depth) => view.txNotFoundHtml({ hash, block: 100, badHash, depth })]))
    };
    for (const [name, draw] of Object.entries(states)) {
        test(`${name}: first on the page, above the title, the only one, no X`, () => {
            const b = boxOf(draw(2)), links = b.querySelectorAll('.ui-page-back');
            assert.equal(links.length, 1);
            assert.equal(b.firstElementChild, links[0]);
            assert.equal(text(links[0]), 'Back');
            assert.ok(links[0].querySelector('.bx[aria-hidden="true"]'));
            assert.equal(links[0].getAttribute('data-close-detail'), 'transactions');
            assert.equal(b.querySelectorAll('.close-control').length, 0);
            assert.equal(b.querySelectorAll('h1').length, 1);
            assert.equal(b.querySelectorAll('[style]').length, 0, 'an inline style');
            assert.ok(b.querySelector('[data-tx-said][role="status"]'));
        });
        test(`${name}: opened by a direct link it names the list it opens`, () => {
            const l = boxOf(draw(0)).querySelector('.ui-page-back');
            assert.deepEqual([text(l), l.getAttribute('href')], ['All transactions', '/transactions']);
        });
    }
    test('the page as it is served has it too, before any script has run: the loading state of a direct link', () => {
        const served = /id="tx-details-container">([\s\S]*?)\n {12}<\/div>/.exec(readRepo('index.html', import.meta.url))[1].replace(/<\/div>\s*$/, '').trim();
        assert.equal(served, view.txLoadingHtml({ depth: 0 }));
    });
    test('a list takes it over: its address, and its name when there is no page to go back to', () => {
        const of = (depth, left) => { const l = boxOf(pageBackHtml({ parent: 'transactions', text: 'All transactions', depth, list: { href: '/wallet', text: 'My "tx"', left } })).firstElementChild; return [text(l), l.getAttribute('href'), l.hasAttribute('data-close-detail'), l.hasAttribute('data-pager-back')]; };
        assert.deepEqual(of(1, false), ['Back', '/wallet', false, true]);
        assert.deepEqual(of(1, true), ['My "tx"', '/wallet', false, true]);
        assert.deepEqual(of(0, false), ['My "tx"', '/wallet', false, true]);
    });
});

describe('a transfer', () => {
    test('the head: the title in words, both chips, the time of the reader and the block', () => {
        const b = page(paid({ finalized: true }));
        assert.equal(text(b.querySelector('h1')), 'Transfer of 1 PDEX');
        assert.deepEqual(Array.from(b.querySelectorAll('.ui-page-head .ui-chip')).map(c => [text(c), c.className, c.querySelector('.bx').className]), [['Succeeded', 'ui-chip is-positive', 'bx bx-check'], ['Final', 'ui-chip is-neutral', 'bx bx-lock-alt']]);
        assert.match(text(b.querySelector('.ui-page-head-meta')), /^at \d+Block [\d,]+$/);
        assert.equal(b.querySelector('.ui-panel'), null);
    });
    test('the list: row headers, exact figures, whole addresses', () => {
        const b = page(paid());
        assert.deepEqual(rows(b).slice(0, 5).map(r => r[0]), ['Amount moved', 'From', 'To', 'Network fee', 'Sender paid in total']);
        assert.equal(rows(b)[0][1], '1 PDEX');
        assert.equal(rows(b)[1][1], ALICE);
        assert.equal(rows(b)[4][1], '1.015008157 PDEXAmount moved plus network fee.');
        assert.ok(Array.from(b.querySelectorAll('.tx-kv th')).every(h => h.getAttribute('scope') === 'row'));
    });
    test('each copy button names what it copies and holds the whole value', () => {
        const b = page(paid());
        assert.deepEqual(Array.from(b.querySelectorAll('.js-copy-address')).map(c => [c.getAttribute('aria-label'), c.closest('[data-copy]').getAttribute('data-copy')]).slice(0, 4),
            [['Copy sender address', ALICE], ['Copy recipient address', BOB], ['Copy transaction hash', HASH], ['Copy transaction hash', HASH]]);
    });
    test('a failure: the red panel is first in the card, with the reason, the fee and the chain error; no success chip', () => {
        const b = page(answer(send(BOB, PDEX), eventsOf([], { error: SHORT }))), p = b.querySelector('.list-container .ui-panel');
        assert.ok(p.classList.contains('is-error'));
        assert.equal(text(p.querySelector('.ui-panel-title')), 'Failed. The 1 PDEX was not sent.');
        assert.match(text(p), /network fee of 0\.015008157 PDEX\. ?Chain error: token\.FundsUnavailable$/);
        assert.equal(b.querySelector('.is-positive'), null);
        assert.equal(rows(b)[0][0], 'Amount requested');
        assert.ok(p.compareDocumentPosition(b.querySelector('table')) & 4);
    });
    test('not final yet: the amber chip and its line; nothing is said when the answer does not say', () => {
        const b = page(paid({ finalized: false }));
        assert.equal(text(b.querySelector('.ui-page-head .is-wait')), 'Not final yet');
        assert.equal(text(b.querySelector('.tx-final')), 'A block is usually final within a minute. Until then it can still be replaced. Reload the page to check.');
        const silent = page(paid({ finalized: undefined }));
        assert.equal(silent.querySelectorAll('.ui-page-head .ui-chip').length, 1);
        assert.equal(silent.querySelector('.tx-final'), null);
    });
    test('the address was corrected: a blue line', () => {
        const a = paid(), b = page({ ...a, correctedFrom: a.block - 1 });
        assert.match(text(b.querySelector('.ui-panel.is-info.is-line')), /^The link pointed at block #.* the address was corrected\.$/);
    });
});

describe('text somebody else chose', () => {
    const EVIL = '<img src=x onerror=alert(1)>"\'&';
    test('a name stands above its address, escaped, never instead of it; in a call the address stays beside it', () => {
        const a = { ...answer(ex.staking.nominate([BOB, CAROL]), eventsOf([])), names: { [ALICE]: EVIL, [BOB]: EVIL } }, b = page(a);
        assert.equal(b.querySelectorAll('img').length, 0);
        const name = b.querySelector('bdi.tx-name');
        assert.equal(name.textContent, EVIL);
        assert.equal(text(name.parentNode.querySelector('a.address-cell')), ALICE);
        const asked = Array.from(b.querySelectorAll('[aria-labelledby="tx-asked"] a')).map(text);
        assert.equal(asked[0], `${EVIL} (${BOB.slice(0, 6)}…${BOB.slice(-5)})`);
    });
    test('a name in a call cannot turn the reading direction of the address beside it', () => {
        const a = { ...answer(ex.staking.nominate([BOB]), eventsOf([])), names: { [BOB]: 'Nor\u202ema\u2069l' } };
        assert.equal(text(page(a).querySelector('[aria-labelledby="tx-asked"] a')), `Normal (${BOB.slice(0, 6)}…${BOB.slice(-5)})`);
    });
    test('every text of a model is escaped, whatever its kind', () => {
        const row = (kind, value) => ({ id: kind, label: EVIL, kind, value, note: EVIL, copy: { text: EVIL, label: EVIL } });
        const list = [row('amount', { text: EVIL }), row('address', { address: EVIL, name: EVIL }), row('hash', { full: EVIL + 'x', short: EVIL }), row('action', { title: EVIL, sentence: EVIL }), row('text', EVIL), row('block', { number: EVIL, text: EVIL })];
        const chip = { text: EVIL, tone: 'red', icon: 'x' };
        const act = (n) => ({ n, label: EVIL, chip, value: { title: EVIL, amount: null, from: { address: EVIL, name: EVIL }, to: { address: EVIL, name: EVIL } }, note: EVIL, reason: EVIL, chainError: EVIL });
        const m = { title: EVIL, chip, finality: { chip, line: EVIL }, meta: { time: 1, block: 1, blockText: EVIL }, correction: EVIL, panel: { tone: 'neutral', title: EVIL, sentences: [EVIL], chainError: EVIL },
            rows: list, technical: list, batch: { total: 2, rows: [act(1), act(2)] }, showCall: false, eventCount: null };
        const b = boxOf(view.txPageHtml(m, { answer: {}, json: () => '', time: () => EVIL, depth: 0 }));
        assert.equal(b.querySelectorAll('img, [onerror]').length, 0);
        for (const html of [view.txLoadingHtml({ hash: EVIL, block: EVIL, depth: 0 }), view.txFailedHtml({ hash: EVIL, block: EVIL, depth: 0, unread: true }), view.txNotFoundHtml({ hash: EVIL, block: EVIL, badHash: true, depth: 0 }), view.txNotFoundHtml({ hash: EVIL, block: EVIL, badHash: false, depth: 0 })])
            assert.equal(boxOf(html).querySelectorAll('img, [onerror]').length, 0);
    });
});

describe('the parts for an expert', () => {
    test('three closed parts with their ids, complete in the page so that its search finds them', () => {
        const a = paid(), b = page(a), d = Array.from(b.querySelectorAll('details.ui-disclosure'));
        assert.deepEqual(d.map(x => [x.id, x.hasAttribute('open'), text(x.querySelector('summary'))]), [['call', false, 'Call and arguments'], ['events', false, `Events (${a.eventTrees.length})`], ['raw', false, 'Raw data (JSON)']]);
        assert.match(text(d[0]), /balances\.transferKeepAlive.*Raw JSON/);
        for (const t of a.eventTrees) assert.ok(text(d[1]).includes(`${t.section}.${t.method}`), t.method);
        assert.ok(d[2].querySelector('.json-container .json-string'));
    });
    test('the call is open only when it is more than a plain transfer', () => {
        assert.equal(page(paid()).querySelector('#tx-asked'), null);
        assert.equal(text(page(answer(ex.staking.nominate([BOB]), eventsOf([]))).querySelector('#tx-asked')), 'What was requested');
    });
    test('events that are not at hand are said so, never counted as 0', () => {
        const b = page({ ...paid(), eventTrees: undefined });
        assert.equal(text(b.querySelector('#events summary')), 'Events');
        assert.match(text(b.querySelector('#events')), /not at hand/);
    });
    test('shownAnchor opens the part a link names, but not on a page that is not on screen', () => {
        const d = new Window().document;
        d.body.innerHTML = '<div class="page-section" style="display: none"><details id="events"></details></div><div class="page-section" style="display: block"><details id="raw"></details></div>';
        assert.equal(view.shownAnchor(d, 'events'), null);
        assert.equal(d.getElementById('events').open, false);
        assert.equal(view.shownAnchor(d, 'raw').open, true);
        for (const x of ['', 'nothing']) assert.equal(view.shownAnchor(d, x), null);
    });
});

describe('a batch', () => {
    const stoppedAt = () => answer(ex.utility.batch([send(BOB, PDEX), send(CAROL, 1n)]), eventsOf([moved(ALICE, BOB, PDEX), ran(), stopped(1, SHORT)]));
    test('one row per action with its result; the one that failed was not sent', () => {
        const b = page(stoppedAt()), r = rows(b);
        assert.deepEqual(r.slice(0, 2), [['Action 1', `RanTransfer of 1 PDEXto${BOB}`], ['Action 2', `FailedTransfer of 0.000000000001 PDEXto${CAROL}Not sent.`]]);
        assert.ok(b.querySelector('.ui-panel.is-warn'));
        assert.equal(b.querySelector('tr .js-copy-address').getAttribute('aria-label'), 'Copy recipient address of action 1');
        assert.equal(b.querySelector('.ui-page-head .is-positive'), null);
    });
    test('more than one failed: each row gives its own reason', () => {
        const b = page(answer(ex.utility.forceBatch([send(BOB, PDEX), send(CAROL, 1n)]), eventsOf([itemFailed(SHORT), itemFailed(SHORT), event('utility', 'BatchCompletedWithErrors')])));
        for (const r of rows(b).slice(0, 2)) assert.match(r[1], /Not enough transferable PDEX.*Chain error: token\.FundsUnavailable$/);
    });
    test('10 actions are all shown; of 24 the first 10, and a button that stays and keeps the focus', () => {
        assert.equal(page(batchOf(10)).querySelector('[data-tx-all]'), null);
        const b = page(batchOf(24)), btn = b.querySelector('[data-tx-all]'), rest = b.querySelector('#tx-rest'), before = b.querySelectorAll('tr').length;
        view.wireTxPage(b, { write: async () => {} });
        assert.deepEqual([text(btn), btn.getAttribute('aria-expanded'), btn.getAttribute('aria-controls'), rest.hidden, rest.querySelectorAll('tr').length], ['Show all 24 actions', 'false', 'tx-rest', true, 14]);
        btn.focus(); btn.click();
        assert.deepEqual([text(btn), btn.getAttribute('aria-expanded'), rest.hidden, b.ownerDocument.activeElement === btn], ['Show only the first 10 actions', 'true', false, true]);
        assert.equal(b.querySelectorAll('tr').length, before);
        btn.click();
        assert.deepEqual([text(btn), rest.hidden], ['Show all 24 actions', true]);
    });
});

describe('copying', () => {
    const press = async (write) => {
        const b = page(paid()), said = b.querySelector('[data-tx-said]'), log = [], back = [];
        view.wireTxPage(b, { write, wait: (fn) => back.push(fn) });
        new (b.ownerDocument.defaultView.MutationObserver)(() => log.push(said.textContent)).observe(said, { childList: true });
        const btn = b.querySelector('.js-copy-address');
        btn.click();
        for (let i = 0; i < 20; i++) await Promise.resolve();
        return { said, btn, back };
    };
    test('the whole value goes to the clipboard; "Copied" is said once, in the status line, and the button keeps its name', async () => {
        const got = [], { said, btn, back } = await press(async (t) => { got.push(t); });
        assert.deepEqual(got, [ALICE]);
        assert.equal(said.textContent, 'Copied');
        assert.equal(btn.getAttribute('aria-label'), 'Copy sender address');
        assert.ok(btn.querySelector('.bx-check'));
        back.forEach(fn => fn());
        assert.ok(btn.querySelector('.bx-copy'));
    });
    test('a clipboard that refuses is never "Copied"', async () => {
        const { said, btn } = await press(async () => { throw new Error('no'); });
        assert.equal(said.textContent, 'Could not copy. Select the text and copy it.');
        assert.equal(btn.querySelector('.bx-check'), null);
    });
});

describe('a new state keeps the focus', () => {
    test('on the link back; from a button that is gone to the title; nowhere when the focus was elsewhere', () => {
        const b = boxOf(view.txFailedHtml({ hash: HASH, block: 1, depth: 1, unread: true })), d = b.ownerDocument, next = view.txLoadingHtml({ hash: HASH, block: 1, depth: 1 });
        b.querySelector('#tx-retry').focus();
        view.drawTxPage(b, next);
        assert.equal(d.activeElement, b.querySelector('h1'));
        b.querySelector('.ui-page-back').focus();
        view.drawTxPage(b, next);
        assert.equal(d.activeElement, b.querySelector('.ui-page-back'));
        d.activeElement.blur();
        view.drawTxPage(b, next);
        assert.equal(d.activeElement, d.body);
    });
});

test('not found, searching: the line names the block before the page moves', async () => {
    const b = boxOf(view.txNotFoundHtml({ hash: HASH, block: 100, badHash: false, depth: 0 })), went = [];
    view.wireTxNotFound(b, { hash: HASH, block: 100, badHash: false, go: (p) => went.push([p, text(b.querySelector('#tx-recover-status'))]), find: async () => ({ found: true, block: 1234, txHash: HASH }) });
    b.querySelector('#tx-recover-btn').click();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    assert.deepEqual(went, [['tx/1234/' + HASH, 'Found in block #1,234. Opening…']]);
});

test('not found, searching: a reader who has gone to another page stays there, whatever the search answers', async () => {
    const b = boxOf(view.txNotFoundHtml({ hash: HASH, block: 100, badHash: false, depth: 0 })), went = [];
    let here = true, done;
    view.wireTxNotFound(b, { hash: HASH, block: 100, badHash: false, go: (p) => went.push(p), stillHere: () => here, find: () => new Promise((ok) => { done = ok; }) });
    b.querySelector('#tx-recover-btn').click();
    here = false;
    done({ found: true, block: 1234, txHash: HASH });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    assert.deepEqual(went, []);
});

test('not found, searching: what a miss says, with and without the table of all transactions', async () => {
    const say = async (answer) => {
        const b = boxOf(view.txNotFoundHtml({ hash: HASH, block: 100, badHash: false, depth: 0 }));
        view.wireTxNotFound(b, { hash: HASH, block: 100, badHash: false, go: () => assert.fail('it stays'), find: async () => ({ found: false, scanned: 200, unread: 0, ...answer }) });
        const btn = b.querySelector('#tx-recover-btn'), word = text(btn);
        btn.click();
        for (let i = 0; i < 20; i++) await Promise.resolve();
        assert.deepEqual([word, text(btn), btn.disabled], ['Find its block', 'Find its block', false]);
        return text(b.querySelector('#tx-recover-status'));
    };
    assert.equal(await say({}), 'Not in the last 200 blocks. Search for this hash also checks block hashes and loaded transfers.');
    assert.equal(await say({ indexed: { from: 1, to: 13803248, complete: true } }), 'No transaction with this hash from block 1 to 13,803,248. Check that you copied the right hash.');
    assert.equal(await say({ indexed: { from: 9000000, to: 13803248, complete: false } }), 'Not in the last 200 blocks. The explorer is still adding older transactions to the search. Try again later, or open it from its block or from the sender\'s account page.');
    assert.equal(await say({ scanned: 198, unread: 2, indexed: { from: 1, to: 13803248, complete: true } }), 'Not in 198 of the last 200 blocks; the others could not be read. Try again in a minute.');
});

test('no pink, no em or en dash and no request in the page; its styles use tokens only', () => {
    const src = readRepo('lib/tx-page-view.js', import.meta.url), css = readRepo('styles.css', import.meta.url);
    assert.doesNotMatch(src, /[\u2013\u2014]|fetch\(|Date\.now|brand-|validate-primary/);
    const own = css.match(/^.*(?:\.tx-|\.ui-page-back).*$/gm).join('\n');
    assert.ok(own.length > 500);
    assert.doesNotMatch(own, /#[0-9a-f]{3,8}\b(?![-\w])[^{]*;|gradient|text-shadow|transition: all/i);
});
