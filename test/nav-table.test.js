// The one table every list uses (nav pages spec 2026-12-24, section 1.3; findings 7, 8, 30 and 32 of the audit): the
// REAL makeTable on a page, driven through its DOM, and the real styles.css read as a cascade at 1280, 375 and 320.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { tableWorld, PAGE, WALLET } from './helpers/table-world.js';
import { RULES, declared, px, undrawn } from './helpers/phone-width.js';
import { runPage, parse, treasuryApi, ACCOUNT } from './helpers/head-page.js';
import { readRepo, stripComments } from './helpers/source.js';

const DAY = 86400000;
const ROWS = [
    { name: 'Bravo', amount: 20, timestamp: 2 * DAY, kind: 'x', href: '/a/b' },
    { name: 'Alpha', amount: 300, timestamp: 3 * DAY, kind: 'y', href: '/a/a' },
    { name: 'Charlie', amount: 1, timestamp: 1 * DAY, kind: 'x', href: '/a/c' }
];
const COLUMNS = [
    { key: 'name', label: 'Name', searchable: true, sort: (a, b) => a.name.localeCompare(b.name), filter: { type: 'text', placeholder: 'Name' }, format: r => `<a class="item-link" href="${r.href}">${r.name}</a>` },
    { key: 'amount', label: 'Amount', sort: (a, b) => a.amount - b.amount },
    { key: 'timestamp', label: 'Date', sort: (a, b) => a.timestamp - b.timestamp, format: r => String(r.timestamp / DAY) },
    { key: 'kind', label: 'Kind', filter: { type: 'select', options: ['x', 'y'] } }
];
const CFG = { rows: ROWS, columns: COLUMNS, summarySuffix: 'transactions', defaultSort: { key: 'amount', dir: 'desc' } };
const MANY = (n) => Array.from({ length: n }, (_, i) => ({ name: 'N' + String(i).padStart(4, '0'), amount: i, timestamp: DAY, kind: 'x', href: '/n/' + i }));
const PAGED = { ...CFG, rows: MANY(2000), defaultSort: { key: 'amount', dir: 'asc' }, pagination: { pageSize: 50, showMoreMax: 200 } };
const world = (config = CFG, where = PAGE) => { const w = tableWorld(where); w.api = w.table(config); return w; };
const heads = (w) => w.qa('thead th').map(th => th.getAttribute('aria-sort'));
const sortSelect = (w) => { const s = w.q('.table-filter-bar .table-sort-select'); assert.ok(s, 'the filter bar has no sort select'); return s; };
// The option the markup marks: happy-dom's own select.value ignores the selected attribute of parsed options.
const chosen = (w) => { const o = sortSelect(w).querySelectorAll('option[selected]'); assert.equal(o.length, 1, 'one option is marked'); return o[0]; };
const sortBtn = (w, key) => { const b = w.q(`th[data-col="${key}"] button.table-sort-btn`); assert.ok(b, `no sort button in the ${key} heading`); return b; };

describe('rows', () => {
    test('stacked is the default: .is-stacked, a data-label on every cell, and the first column leads', () => {
        const w = world();
        assert.ok(w.q('table.data-table').classList.contains('is-stacked'), 'no .is-stacked');
        for (const tr of w.qa('tbody tr')) {
            assert.deepEqual(Array.from(tr.children).map(td => td.getAttribute('data-label')), ['Name', 'Amount', 'Date', 'Kind']);
            assert.deepEqual(Array.from(tr.children).map(td => td.className), ['is-lead', '', '', '']);
        }
    });
    test('a table that names its cells keeps them, and gets no second lead', () => {
        const w = world({ ...CFG, columns: COLUMNS.map((c, i) => ({ ...c, cell: i === 1 ? 'is-lead' : i === 2 ? 'is-end' : undefined })) });
        assert.deepEqual(Array.from(w.q('tbody tr').children).map(td => td.className), ['', 'is-lead', 'is-end', '']);
    });
    test('no table of script.js opts out', () => assert.ok(!/stacked: false/.test(stripComments(readRepo('script.js', import.meta.url)))));
});

describe('the heading cells', () => {
    test('a sortable heading is a button in a th with aria-sort; a heading that cannot sort is words alone', () => {
        const w = world();
        assert.deepEqual(heads(w), ['none', 'descending', 'none', null]);
        const b = sortBtn(w, 'amount');
        assert.equal(b.getAttribute('type'), 'button');
        assert.equal(w.text(b), 'Amount');
        assert.equal(b.querySelector('i.bx').getAttribute('aria-hidden'), 'true');
        assert.equal(w.q('th[data-col="kind"] button'), null);
        assert.equal(w.text(w.q('th[data-col="kind"]')), 'Kind');
    });
    test('the cycle is unchanged: ascending, descending, unsorted; aria-sort, the arrow and the rows agree', () => {
        const w = world();
        const seen = [];
        for (let i = 0; i < 4; i++) { sortBtn(w, 'name').click(); seen.push([w.q('th[data-col="name"]').getAttribute('aria-sort'), w.q('th[data-col="name"] i').className, w.col(0).join()]); }
        assert.deepEqual(seen, [['ascending', 'bx bx-up-arrow-alt', 'Alpha,Bravo,Charlie'], ['descending', 'bx bx-down-arrow-alt', 'Charlie,Bravo,Alpha'],
            ['none', 'bx bx-sort', 'Bravo,Alpha,Charlie'], ['ascending', 'bx bx-up-arrow-alt', 'Alpha,Bravo,Charlie']]);
        assert.equal(w.qa('th.sorted').length, 1);
    });
    test('a click beside the words, on the cell itself, still sorts', () => {
        const w = world();
        w.q('th[data-col="name"]').click();
        assert.deepEqual(w.col(0), ['Alpha', 'Bravo', 'Charlie']);
    });
    test('the pressed heading keeps the keyboard focus', () => {
        const w = world();
        sortBtn(w, 'name').focus();
        sortBtn(w, 'name').click();
        assert.ok(w.doc.activeElement === sortBtn(w, 'name'), 'focus left the heading');
    });
    test('a column title stays on its heading cell, escaped', () => {
        const w = world({ ...CFG, columns: [{ ...COLUMNS[0], title: 'How "it" counts' }, COLUMNS[1]] });
        assert.equal(w.q('th[data-col="name"]').getAttribute('title'), 'How "it" counts');
    });
});

describe('sorting on a phone', () => {
    test('the filter bar ends with a labelled select: one option per sortable column and direction', () => {
        const w = world();
        const bar = w.q('.table-filter-bar');
        assert.ok(bar.lastElementChild.matches('label.table-sort'), bar.lastElementChild.outerHTML);
        assert.equal(w.text(bar.querySelector('.table-sort > .sr-only')), 'Sort by');
        assert.deepEqual(Array.from(sortSelect(w).options).map(o => o.textContent), ['Name, A to Z', 'Name, Z to A', 'Amount, low to high', 'Amount, high to low', 'Date, oldest first', 'Date, newest first']);
    });
    test('choosing an option reorders the rows and marks the heading', () => {
        const w = world();
        assert.equal(chosen(w).value, 'amount:desc');
        w.choose(sortSelect(w), 'timestamp:asc');
        assert.deepEqual(w.col(0), ['Charlie', 'Bravo', 'Alpha']);
        assert.deepEqual(heads(w), ['none', 'none', 'ascending', null]);
        assert.equal(chosen(w).value, 'timestamp:asc');
    });
    test('the select follows the headings, and says so when the rows are in no order', () => {
        const w = world();
        sortBtn(w, 'name').click();
        assert.equal(chosen(w).value, 'name:asc');
        sortBtn(w, 'name').click(); sortBtn(w, 'name').click();
        assert.deepEqual([chosen(w).value, chosen(w).textContent], ['', 'Default order']);
        w.choose(sortSelect(w), 'name:desc');
        assert.deepEqual(w.col(0), ['Charlie', 'Bravo', 'Alpha']);
        assert.equal(sortSelect(w).options.length, 6, 'one option per column and direction once a sort is on');
    });
    test('the select keeps the focus over its own redraw, and a new sort starts at page 1', () => {
        const w = world(PAGED);
        w.qa('.table-pagebtn').find(b => w.text(b) === '3').click();
        sortSelect(w).focus();
        w.choose(sortSelect(w), 'amount:desc');
        assert.ok(w.doc.activeElement === sortSelect(w));
        assert.equal(w.col(0)[0], 'N1999');
    });
    test('a table with no search box and no filter still gets the select on a phone', () => {
        const w = world({ ...CFG, globalSearch: false, columns: COLUMNS.slice(1, 3) });
        assert.equal(sortSelect(w).options.length, 4);
        assert.ok(undrawn(w.q('.table-filter-bar'), 1280), 'an empty bar on a wide screen');
        assert.ok(!undrawn(w.q('.table-filter-bar'), 375));
    });
    test('a column may name its own directions', () => {
        const w = world({ ...CFG, columns: [{ ...COLUMNS[1], sortWords: ['best first', 'worst first'] }] });
        assert.deepEqual(Array.from(sortSelect(w).options).map(o => o.textContent), ['Amount, best first', 'Amount, worst first']);
    });
});

describe('a refresh (setData every 12 s) disturbs nobody', () => {
    test('the filter bar is the same element, so an open select stays open; the new rows are drawn', () => {
        const w = world();
        const kind = w.q('select[data-col="kind"]'), sort = sortSelect(w), search = w.q('.table-global-search');
        for (const el of [kind, sort, search]) {
            el.focus();
            w.api.setData([...ROWS, { name: 'Delta' + Math.random(), amount: 5, timestamp: DAY, kind: 'x', href: '/a/d' }]);
            assert.ok(w.box.contains(el), `${el.className} was replaced by the refresh`);
            assert.ok(w.doc.activeElement === el, `${el.className} lost the focus`);
        }
        assert.equal(w.qa('tbody tr').length, 4);
        assert.equal(w.qa('.table-filter-bar').length, 1);
        assert.equal(w.qa('.table-summary').length, 1);
    });
    test('the kept bar still works once: a filter chosen after ten refreshes', () => {
        const w = world();
        for (let i = 0; i < 10; i++) w.api.setData(ROWS);
        w.choose(w.q('select[data-col="kind"]'), 'y');
        assert.deepEqual(w.col(0), ['Alpha']);
    });
    test('the focus stays on a link in a row, a heading and a page number, and nothing scrolls', () => {
        const w = world(PAGED);
        const scrolls = [];
        const orig = w.win.HTMLElement.prototype.focus;
        w.win.HTMLElement.prototype.focus = function (o) { if (!o || !o.preventScroll) scrolls.push(this.className); return orig.call(this, o); };
        const again = (el, why) => { orig.call(el); const html = el.outerHTML; w.api.setData(MANY(2000)); assert.equal(w.doc.activeElement.outerHTML, html, why); assert.ok(w.doc.activeElement !== w.doc.body, why); };
        again(w.q('tbody a[href="/n/7"]'), 'the link in a row');
        again(sortBtn(w, 'amount'), 'the heading');
        again(w.qa('.table-pagebtn').find(b => w.text(b) === '3'), 'page 3');
        again(w.qa('.table-pagebtn').find(b => /Next/.test(w.text(b))), 'Next');
        assert.deepEqual(scrolls, [], 'a refresh scrolled the page to the focused control');
    });
    test('typing in the search keeps the box focused with the caret where it was', () => {
        const w = world();
        const s = w.q('.table-global-search');
        s.focus(); s.value = 'alp'; s.setSelectionRange(2, 2); w.fire(s, 'input');
        const now = w.doc.activeElement;
        assert.ok(now.classList.contains('table-global-search'), now.outerHTML);
        assert.deepEqual([now.value, now.selectionStart], ['alp', 2]);
        assert.deepEqual(w.col(0), ['Alpha']);
    });
    test('the page being read stays on screen', () => {
        const w = world(PAGED);
        w.qa('.table-pagebtn').find(b => w.text(b) === '3').click();
        w.api.setData(MANY(2001));
        assert.equal(w.col(0)[0], 'N0100');
    });
});

describe('the line of counts', () => {
    test('"Showing 1 to 50 of 2,000 transactions"', () => {
        const w = world(PAGED);
        assert.equal(w.text(w.q('.table-summary')), 'Showing 1 to 50 of 2,000 transactions');
        w.qa('.table-pagebtn').find(b => w.text(b) === '40').click();
        assert.equal(w.text(w.q('.table-summary')), 'Showing 1,951 to 2,000 of 2,000 transactions');
    });
    test('the same words while "Show more" grows the list; the plain count when all rows show', () => {
        const w = world({ ...PAGED, rows: MANY(120) });
        assert.equal(w.text(w.q('.table-summary')), 'Showing 1 to 50 of 120 transactions');
        w.q('.table-showmore-btn').click();
        assert.equal(w.text(w.q('.table-summary')), 'Showing 1 to 100 of 120 transactions');
        assert.equal(w.text(world().q('.table-summary')), '3 transactions');
    });
    test('Clear filters sits at the left of that line, only while a filter is on, and clears all of them', () => {
        const w = world();
        assert.equal(w.q('.table-filter-clear'), null);
        w.choose(w.q('select[data-col="kind"]'), 'x');
        const b = w.q('.table-summary > button.table-filter-clear');
        assert.ok(b, 'Clear filters is not in .table-summary');
        assert.ok(b.parentElement.firstElementChild === b, 'not the first part of the line');
        assert.equal(w.text(b), 'Clear filters');
        assert.equal(w.q('.table-filter-bar .table-filter-clear'), null);
        assert.equal(w.text(w.q('.table-summary')).replace('Clear filters', '').trim(), 'Showing 2 of 3 transactions');
        b.click();
        assert.equal(w.qa('tbody tr').length, 3);
        assert.equal(w.q('.table-filter-clear'), null);
    });
});

describe('paging', () => {
    test('a nav named Pages; the current page says so; Prev and Next are words', () => {
        const w = world(PAGED);
        const nav = w.q('nav.table-pagination');
        assert.ok(nav, 'not a nav');
        assert.equal(nav.getAttribute('aria-label'), 'Pages');
        const labels = () => w.qa('.table-pagebtn').map(w.text);
        assert.deepEqual([labels()[0], labels().at(-1)], ['Prev', 'Next']);
        assert.deepEqual(w.qa('[aria-current="page"]').map(w.text), ['1']);
        assert.ok(w.qa('.table-pagebtn')[0].disabled);
        w.qa('.table-pagebtn').at(-1).click();
        assert.deepEqual(w.qa('[aria-current="page"]').map(w.text), ['2']);
        assert.ok(w.q('[aria-current="page"]').classList.contains('active'));
        assert.equal(w.col(0)[0], 'N0050');
    });
    test('the focus stays in the paging: on the pressed control, or on the page number when it can go no further', () => {
        const w = world({ ...PAGED, rows: MANY(210) });
        const next = () => w.qa('.table-pagebtn').at(-1);
        for (let i = 0; i < 3; i++) { next().focus(); next().click(); assert.ok(w.doc.activeElement === next(), 'press ' + (i + 1)); }
        next().focus(); next().click();
        assert.ok(next().disabled);
        assert.ok(w.doc.activeElement === w.q('[aria-current="page"]'), w.doc.activeElement.outerHTML);
    });
});

describe('the stylesheet, at 1280, 375 and 320', () => {
    const d = (w, sel, prop, width) => { const el = w.q(sel); assert.ok(el, 'no ' + sel); return declared(el, prop, width); };
    const side = (w, sel, width) => {
        const t = (declared(w.q(sel), 'padding', width) || '0').split(/\s+/);
        const long = declared(w.q(sel), 'padding-inline', width);
        return long != null ? long : t.length === 1 ? t[0] : t[1];
    };
    test('no heading rule is pink; the sorted heading is white with a violet arrow', () => {
        const pink = RULES.filter(r => r.selectors.some(s => /\bth\b|table-th/.test(s)) && /--brand-primary|#e6007a|230, 0, 122/i.test(Object.values(r.decls).join(' ')));
        assert.deepEqual(pink.map(r => `styles.css:${r.line} ${r.selectors.join(', ')}`), []);
        const w = world();
        assert.equal(d(w, 'th.sorted', 'color', 1280), 'var(--text-primary)');
        assert.equal(d(w, 'th.sorted i', 'color', 1280), 'var(--accent-violet-text)');
        assert.equal(d(w, '.table-sort-btn', 'color', 1280), 'inherit');
        assert.equal(d(w, '.table-sort-btn', 'background', 1280), 'none');
    });
    test('the filter bar is one grid, so its controls share a width; 40 px high on a desktop', () => {
        const w = world();
        assert.equal(d(w, '.table-filter-bar', 'display', 1280), 'grid');
        assert.equal(d(w, '.table-filter-bar', 'grid-template-columns', 1280), 'repeat(auto-fit, minmax(160px, 1fr))');
        assert.equal(d(w, '.table-filter-bar', 'gap', 1280), '8px');
        for (const s of ['.table-global-search', 'input.table-col-filter', 'select.table-col-filter']) {
            assert.equal(d(w, s, 'min-height', 1280), '40px', s);
            assert.equal(d(w, s, 'width', 1280), '100%', s);
        }
        assert.ok(undrawn(sortSelect(w), 1280), 'the sort select shows on a desktop');
        assert.ok(undrawn(sortSelect(w), 1200));
        assert.equal(undrawn(sortSelect(w), 1199), false, 'the headings are hidden from 641 to 1199 too, so it is how a list is sorted');
    });
    for (const width of [375, 320]) {
        test(`at ${width}: one column of 44 px controls in 16 px text, the sort select drawn`, () => {
            const w = world();
            assert.equal(d(w, '.table-filter-bar', 'grid-template-columns', width), 'minmax(0, 1fr)');
            for (const s of ['.table-global-search', 'input.table-col-filter', 'select.table-col-filter', '.table-sort-select']) {
                assert.equal(d(w, s, 'min-height', width), '44px', s);
                assert.equal(d(w, s, 'font-size', width), '16px', s);
            }
            assert.ok(!undrawn(sortSelect(w), width), 'the sort select is hidden');
        });
        test(`at ${width}: rows stack, and the bar, the counts, the cells and the paging add no side padding to the card's`, () => {
            const w = world({ ...PAGED, columns: COLUMNS });
            assert.equal(d(w, 'thead', 'display', width), 'none');
            assert.equal(d(w, 'tbody tr', 'display', width), 'grid');
            for (const s of ['.table-filter-bar', '.table-summary', 'tbody td', '.table-pagination']) assert.equal(side(w, s, width), '0', s);
        });
        test(`at ${width}: page numbers, Show more and Clear filters are 44 px targets`, () => {
            const w = world(PAGED);
            assert.deepEqual([px(d(w, '.table-pagebtn', 'min-width', width)), px(d(w, '.table-pagebtn', 'min-height', width))], [44, 44]);
            w.choose(w.q('select[data-col="kind"]'), 'x');
            assert.equal(px(d(w, '.table-filter-clear', 'min-height', width)), 44);
            const m = world({ ...PAGED, rows: MANY(120) });
            assert.equal(px(d(m, '.table-showmore-btn', 'min-height', width)), 44);
        });
    }
    test('My Account: no sort control at any width, no bar where there was none, and its own bar as it was', () => {
        const w = world({ ...CFG, globalSearch: false, columns: [COLUMNS[1]] }, WALLET);
        for (const width of [1280, 375, 320]) assert.ok(undrawn(w.q('.table-filter-bar'), width), `an empty bar at ${width}`);
        const f = world({ ...CFG, globalSearch: false }, WALLET);
        f.choose(f.q('select[data-col="kind"]'), 'x');
        assert.ok(f.q('.table-filter-bar > .table-filter-clear'), 'Clear filters left the filter bar on My Account');
        assert.equal(f.text(f.q('.table-summary')), 'Showing 2 of 3 transactions');
        for (const width of [1280, 375, 320]) {
            assert.ok(undrawn(sortSelect(f), width), `the sort select shows at ${width}`);
            assert.equal(d(f, '.table-filter-bar', 'display', width), 'flex', String(width));
            assert.equal(side(f, '.table-filter-bar', width), '20px');
            assert.equal(side(f, '.table-summary', width), '20px');
            assert.equal(d(f, '.table-summary', 'text-align', width), 'right');
            for (const prop of ['min-height', 'width']) assert.equal(d(f, 'select.table-col-filter', prop, width), null, `${prop} at ${width}`);
            assert.equal(d(f, 'select.table-col-filter', 'font-size', width), '0.85rem');
        }
    });
});

describe('the lists on their pages', () => {
    const A = ACCOUNT, now = Date.now();
    const seen = {};
    before(async () => {
        const tx = (i) => ({ hash: '0x' + String(i).padStart(64, '0'), from: A, to: A, amount: `${i} PDEX`, numericAmount: i, block: i, timestamp: now - i * 60000, status: 'success', value: '-' });
        const PAGES = {
            holders: ['#holders-table', { '/api/holders': { status: 'Synced', holders: [{ rank: 1, address: A, name: 'One', balance: 5, share: 1 }] } }],
            validators: ['#validators-table', { '/api/validators': { status: 'Synced', totalCount: 1, validators: [{ address: A, name: 'One', totalStake: 5, commission: 1 }] } }],
            transactions: ['#full-transactions-table', { '/api/transactions': { status: 'Synced', backfillComplete: true, transactions: [tx(1), tx(2)] } }],
            blocks: ['#full-blocks-table', { '/api/blocks': { status: 'Synced', blocks: [{ number: 9, hash: '0x9', timestamp: now, extrinsicsCount: 1, eventsCount: 1 }] } }],
            events: ['#full-events-list', { '/api/events': { status: 'Synced', events: [{ hash: '0xe', block: 9, section: 'balances', method: 'Transfer', signerAddress: A, timestamp: now, status: 'success' }] } }],
            ['account/' + A]: ['#account-tx-table', { '/api/account/': { account: A, display: 'Unknown', balanceTotal: 1, balanceFree: 1, balanceReserved: 0, balanceFrozen: 0, roles: 'none', rank: '0', status: 'Synced',
                transactions: [{ ...tx(1), eventIndex: 1, method: 'balances.Transfer' }], events: [] } }],
            treasury: ['#treasury-proposals-table', treasuryApi({ allProposals: [{ id: 3, status: 'proposed', value: 5, bond: 1, beneficiary: A, proposer: A }] }), [{ click: '[data-treastab="proposals"]' }]]
        };
        for (const [path, [sel, api, steps = []]] of Object.entries(PAGES)) seen[path] = { sel, r: await runPage({ path, api, steps: [{ wait: 150 }, ...steps, { dump: sel }] }) };
    }, { timeout: 400000 });
    test('each is stacked, with a label on every cell, one lead per row and a sort select', () => {
        assert.equal(Object.keys(seen).length, 7);
        for (const [path, { sel, r }] of Object.entries(seen)) {
            const doc = parse(r.dumps[0] || '').document;
            const t = doc.querySelector('table.data-table');
            assert.ok(t && t.classList.contains('is-stacked'), `${path} ${sel}: ${t ? t.className : 'no table'} ${r.errors.join(' | ')}`);
            const rows = Array.from(t.querySelectorAll('tbody tr'));
            assert.ok(rows.length && !t.querySelector('.table-empty-row'), `${path}: no rows`);
            for (const tr of rows) {
                assert.ok(Array.from(tr.children).every(td => td.hasAttribute('data-label')), `${path}: a cell without a label`);
                assert.equal(tr.querySelectorAll('td.is-lead').length, 1, `${path}: the lead cell`);
            }
            assert.ok(doc.querySelector('.table-sort-select option'), `${path}: no sort option`);
        }
    });
    // Amended 2027-01-01 (the account page): the direction is a word in the lead cell; the result chip is the tag.
    test('the direction of an account transfer leads its row and the result is a tag: neither has a name to print above it', () => {
        const doc = parse(seen['account/' + A].r.dumps[0]).document;
        assert.ok(doc.querySelector('.acct-lead').parentElement.classList.contains('is-lead'), doc.querySelector('.acct-lead').parentElement.outerHTML);
        assert.ok(doc.querySelector('tbody td .ui-chip').parentElement.classList.contains('is-tag'));
        assert.ok(doc.querySelector('tbody td').classList.contains('is-lead'));
    });
});
