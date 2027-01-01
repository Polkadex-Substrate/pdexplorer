// The shared parts of the navigation pages (spec 2026-12-24, sections 0, 1.2, 1.4 and 1.5): tiles, disclosures, chips,
// the copy button, phone targets, one pink per view, the footer and the page frame. Pages are the real script.js and
// index.html; the look is the real styles.css read as a cascade at 1280, 375 and 320. My Account must not change.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { encodeAddress } from '@polkadot/util-crypto';
import * as UI from '../lib/ui-parts.js';
import { RULES, STYLES, declared, declsAt, px } from './helpers/phone-width.js';
import { runPage, parse, accountApi, councilApi, treasuryApi, ACCOUNT, INDEX_HTML } from './helpers/head-page.js';

const need = (n) => { assert.equal(typeof UI[n], 'function', `lib/ui-parts.js does not export ${n}`); return UI[n]; };
const el = (html, sel) => { const e = parse(html).document.querySelector(sel); assert.ok(e, 'no ' + sel); return e; };
const page = (inner, cls = '') => `<div class="${cls} page-section"><div class="list-container glass">${inner}</div></div>`;
const wallet = (inner) => `<div class="wallet-page page-section" data-page="wallet"><div id="wallet-dashboard"><div class="list-container glass">${inner}</div></div></div>`;
const text = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : null);
const WIDTHS = [1280, 375, 320], PHONES = [375, 320];
const COUNCIL = encodeAddress(new Uint8Array(32).fill(9), 88);

describe('section 0: a place for the next two packages', () => {
    test('styles.css ends with the two markers, WP2 then WP3', () => {
        const at = ['/* nav WP2 */', '/* nav WP3 */'].map(m => { assert.equal(STYLES.split(m).length, 2, `${m}: ${STYLES.split(m).length - 1} times`); return STYLES.indexOf(m); });
        assert.ok(at[0] < at[1]);
    });
});

describe('1.2 tiles', () => {
    const grid = (n, where = page) => where(`<div class="staking-summary-grid ui-tiles" data-tiles="${n}">` + '<div class="staking-summary-card"><div class="label">Total staked</div><div class="value">1</div></div>'.repeat(n) + '</div>');
    const cols = (n, w) => { const v = declared(el(grid(n), '.ui-tiles'), 'grid-template-columns', w); const m = /^repeat\((\d), minmax\(0, 1fr\)\)$/.exec(v); return m ? Number(m[1]) : v; };
    test('columns at 1200 and up: 2, 3, 4, 5, 3 and 4 for 2, 3, 4, 5, 6 and 8 tiles', () => {
        for (const w of [1200, 1280]) assert.deepEqual([2, 3, 4, 5, 6, 8].map(n => cols(n, w)), [2, 3, 4, 5, 3, 4], String(w));
    });
    test('columns from 641 to 1199: 2, 3, 2, 3, 3 and 2', () => {
        for (const w of [641, 1199]) assert.deepEqual([2, 3, 4, 5, 6, 8].map(n => cols(n, w)), [2, 3, 2, 3, 3, 2], String(w));
    });
    test('no inset of its own at any width', () => {
        for (const w of WIDTHS) { const g = el(grid(4), '.ui-tiles'); assert.deepEqual([declared(g, 'padding', w), declared(g, 'gap', w), declared(g, 'border', w)], ['0', '12px', '0'], String(w)); }
    });
    for (const w of PHONES) test(`at ${w}: one column, and each tile a 44 px row with the name at the left and the figure at the right`, () => {
        assert.equal(cols(4, w), 'minmax(0, 1fr)');
        const c = el(grid(4), '.staking-summary-card');
        assert.equal(declared(c, 'display', w), 'grid');
        assert.equal(declared(c, 'grid-template-columns', w), 'minmax(0, 1fr) minmax(0, auto)');
        assert.equal(declared(c, 'min-height', w), '44px');
        assert.equal(declared(c.querySelector('.value'), 'text-align', w), 'right');
        assert.equal(declared(c.querySelector('.value'), 'margin-top', w), '0');
    });
    test('a figure stays on one line, in figures of one width', () => {
        const v = el(grid(4), '.value');
        for (const w of WIDTHS) assert.deepEqual(['white-space', 'overflow', 'text-overflow', 'font-variant-numeric'].map(p => declared(v, p, w)), ['nowrap', 'hidden', 'ellipsis', 'tabular-nums']);
    });
    test('a grid without the class is as it was (validator page, My Account)', () => {
        const g = el(page('<div class="staking-summary-grid"><div class="staking-summary-card"><div class="value">1</div></div></div>'), '.staking-summary-grid');
        assert.equal(declared(g, 'padding', 1280), '22px 24px');
        assert.equal(declared(g.querySelector('.value'), 'white-space', 1280), null);
        const mine = el(wallet('<div class="staking-summary-grid"></div>'), '.staking-summary-grid');
        assert.deepEqual([declared(mine, 'padding', 1280), declared(mine, 'gap', 1280), declared(mine, 'padding', 375)], ['24px', '12px', '16px 0']);
    });
    test('tileAmount: whole PDEX from 1,000 up with the exact figure in the title; small amounts keep their decimals', () => {
        const f = (n) => { const e = parse(need('tileAmount')(n)).document.body.firstElementChild; return e ? [text(e), e.getAttribute('title')] : need('tileAmount')(n); };
        assert.deepEqual(f(24719478.8539), ['24,719,479 PDEX', '24,719,478.8539 PDEX']);
        assert.deepEqual(f(1000.5), ['1,001 PDEX', '1,000.5 PDEX']);
        assert.deepEqual(f(1000), ['1,000 PDEX', null]);
        assert.deepEqual(f(999.5), ['999.5 PDEX', null]);
        assert.deepEqual(f(0.12345678), ['0.1235 PDEX', '0.12345678 PDEX']);
        assert.deepEqual(f(0), ['0 PDEX', null]);
        assert.deepEqual(f('6,943,752.1264'), ['6,943,752 PDEX', '6,943,752.1264 PDEX']);
        for (const v of [null, undefined, NaN, 'soon', '']) assert.equal(need('tileAmount')(v), '-', String(v));
        for (const n of [999.99999, 1000.4, 5e6 + 0.25]) assert.ok(!/\./.test(f(n)[0]), f(n)[0]);
        assert.ok(parse(need('tileAmount')(5)).document.querySelector('.unit'), 'the unit is quiet');
    });
});

describe('1.4 disclosures', () => {
    const DET = '<details open><summary>Slashes and offences</summary><p>None.</p></details>';
    const rows = [['a plain details on a page', page(DET)], ['.ui-disclosure', page(DET.replace('<details', '<details class="ui-disclosure"'))]];
    for (const [name, html] of rows) test(`${name}: a rule above, a 44 px row, a violet marker, and room around the body`, () => {
        for (const w of WIDTHS) {
            const s = el(html, 'summary'), d = el(html, 'details');
            assert.equal(declared(d, 'border-top', w), '1px solid var(--border-color)');
            assert.equal(declared(d, 'padding', w), '0 0 16px', 'the open body');
            assert.deepEqual([declared(s, 'min-height', w), declared(s, 'font-size', w), declared(s, 'font-weight', w), declared(s, 'margin-bottom', w)], ['44px', '0.9rem', '600', '4px']);
        }
        const marker = RULES.filter(r => r.selectors.some(x => /::marker$/.test(x) && el(html, 'summary').matches(x.replace('::marker', ''))));
        assert.ok(marker.some(r => r.decls.color === 'var(--accent-violet-text)'), 'no violet marker');
    });
    test('closed, it has no body to pad', () => assert.equal(declared(el(page(DET.replace(' open', '')), 'details'), 'padding', 1280), '0'));
    test('a details with a class of its own, and one on My Account, are left alone', () => {
        assert.notEqual(declared(el(page('<details class="motion-details"><summary>x</summary></details>'), 'summary'), 'min-height', 1280), '44px');
        assert.equal(declared(el(wallet(DET), 'summary'), 'min-height', 1280), null);
        assert.equal(declared(el(wallet(DET), 'details'), 'border-top', 1280), null);
    });
});

describe('1.4 chips and badges', () => {
    let live, cached;
    before(async () => {
        const block = { number: 5, hash: '0xabc', extrinsicsCount: 1, timestamp: Date.now() - 60500, unconfirmed: true };
        const tx = { hash: 'event-1', from: ACCOUNT, to: ACCOUNT, amount: '1 PDEX', block: 5, timestamp: Date.now() - 3600500, unconfirmed: true };
        live = await runPage({ path: '', api: { '/api/blocks': { status: 'Synced', blocks: [block] }, '/api/transactions': { status: 'Synced', transactions: [tx] } }, steps: [{ wait: 200 }, { dump: '#blocks-list' }, { dump: '#transactions-list' }, { dump: '.sidebar' }] });
        cached = await runPage({ path: '', seed: { pdex_home_snapshot: JSON.stringify({ savedAt: Date.now(), totalIssuancePdex: 24719478, inStakePdex: 6943752 }) }, steps: [{ wait: 100 }, { dump: '.stats-grid' }] });
    }, { timeout: 200000 });
    const chip = (root, cls, icon, word) => Array.from(root.querySelectorAll('.ui-chip')).filter(c => c.classList.contains(cls) && c.querySelector('i.' + icon) && text(c) === word);
    test('a row seen live: a green chip with the broadcast icon, the word Live and the reason as its tooltip', () => {
        for (const [i, what] of [[0, 'block'], [1, 'transaction']]) {
            const d = parse(live.dumps[i] || '').document;
            const [c] = chip(d, 'is-positive', 'bx-broadcast', 'Live');
            assert.ok(c, `${what}: ${d.body.innerHTML.slice(0, 900)}`);
            assert.match(c.getAttribute('title'), /^Seen live over the node connection\. Not yet confirmed by the indexer/);
            assert.equal(d.querySelector('.live-badge, .badge'), null);
        }
    });
    test('the ages beside them read "1 min ago" and "1 hr ago"', () => {
        assert.match(text(parse(live.dumps[0]).document.querySelector('.item-time')), /^1 min ago$/);
        assert.match(text(parse(live.dumps[1]).document.querySelector('.item-time')), /^1 hr ago \/ Block 5$/);
    });
    test('a figure from the last visit: an amber chip with the clock and the word Cached, on both cards', () => {
        const d = parse(cached.dumps[0]).document;
        assert.equal(chip(d, 'is-wait', 'bx-time-five', 'Cached').length, 2, d.body.innerHTML.slice(0, 1500));
        assert.equal(d.querySelector('.badge'), null);
    });
    test('the old badge rules are gone from the stylesheet', () => assert.deepEqual(RULES.filter(r => r.selectors.some(s => /\.live-badge|\.badge\.small/.test(s))).map(r => r.line), []));
    test('the sidebar has one chip, "New" on Stake PDEX in violet, at the end of its row, and no pink badge', () => {
        for (const d of [parse(INDEX_HTML).document, parse(live.dumps[2]).document]) {
            const bar = d.querySelector('.sidebar');
            assert.equal(bar.querySelectorAll('.badge').length, 0);
            const c = bar.querySelectorAll('.ui-chip');
            assert.equal(c.length, 1);
            assert.ok(c[0].classList.contains('is-step') && c[0].closest('#nav-stake'));
            assert.equal(text(c[0]), 'New');
            assert.equal(declared(c[0], 'margin-left', 1280), 'auto');
        }
    });
});

describe('1.4 small text and colours', () => {
    test('a unit and a second line in a cell are never under 12 px', () => {
        assert.equal(declsAt('.unit', 1280)['font-size'], 'max(0.85em, 0.75rem)');
        for (const w of WIDTHS) assert.equal(declared(el(page('<table class="data-table"><tbody><tr><td><small>x</small></td></tr></tbody></table>'), 'small'), 'font-size', w), '0.75rem');
    });
    test('a field hint is grey, not green; the footer rule is a thin neutral line', () => {
        assert.equal(declared(el('<label class="cs-field"><span>At block <em>optional</em></span></label>', 'em'), 'color', 1280), 'var(--text-secondary)');
        const f = parse(INDEX_HTML).document.querySelector('.site-footer');
        for (const w of WIDTHS) assert.equal(declared(f, 'border-top', w), '1px solid var(--border-color)');
    });
});

describe('1.4 targets of 44 by 44 at 640 and below', () => {
    const IA = '<span class="ia-wrap"><input data-ia="both"><span class="ia-actions"><button class="ia-btn ia-paste"><i class="bx"></i></button></span></span>';
    const box = (html, sel, w) => { const e = el(html, sel); return [px(declared(e, 'min-width', w)) || px(declared(e, 'width', w)), px(declared(e, 'min-height', w)) || px(declared(e, 'height', w))]; };
    const TARGETS = { '.ia-btn': IA, '.reward-filter-btn': '<div class="reward-filter"><button class="reward-filter-btn active">All</button></div>', '.pill': '<button class="pill">List</button>',
        '.pill[data-cal-month-nav]': '<button class="pill" data-cal-month-nav="1"></button>', '.table-showmore-btn': '<button class="table-showmore-btn">Show 50 more</button>' };
    for (const [sel, html] of Object.entries(TARGETS)) test(sel, () => {
        for (const w of PHONES) assert.deepEqual(box(page(html), sel, w), [44, 44], `${sel} at ${w}`);
        assert.notEqual(box(page(html), sel, 1280)[1], 44, 'the desktop size changed');
    });
    test('text in a field never runs under its paste and clear buttons', () => {
        for (const w of PHONES) {
            assert.ok(px(declared(el(page(IA), 'input'), 'padding-right', w)) >= 2 * 44 + 6);
            assert.ok(px(declared(el(page(IA.replace('"both"', '"compact"')), 'input'), 'padding-right', w)) >= 44 + 6);
            assert.ok(px(declared(el(page(IA.replace('ia-wrap', 'ia-wrap ia-with-contacts')), 'input'), 'padding-right', w)) >= 3 * 44 + 6);
        }
    });
    test('a help icon keeps its size and has a 44 px hit area around it', () => {
        const i = el(page('<a class="help-inline-icon" href="/help/x"><i class="bx"></i></a>'), 'a');
        for (const w of WIDTHS) assert.deepEqual([declared(i, 'width', w), declared(i, 'height', w)], ['18px', '18px']);
        assert.equal(declared(i, 'position', 375), 'relative');
        const after = declsAt('.help-inline-icon::after', 375);
        assert.deepEqual([after.content, after.position, after.inset], ['""', 'absolute', '-13px']);
        assert.equal(declsAt('.help-inline-icon::after', 1280).content, undefined, 'on a desktop it would cover the control beside it');
    });
    test('My Account keeps its own sizes', () => {
        for (const [sel, html] of Object.entries(TARGETS)) for (const w of PHONES) assert.notDeepEqual(box(wallet(html), sel, w), [44, 44], `${sel} at ${w}`);
    });
});

describe('1.4 the copy button', () => {
    const P = {};
    before(async () => {
        const seat = { address: COUNCIL, name: 'Seat', stake: 5 };
        const val = { address: ACCOUNT, controller: COUNCIL, identity: 'One', history: [], eras: [], scorecard: null, commission: 1 };
        const click = (root) => [{ wait: 200 }, { dump: root }, { focus: `${root} .js-copy-address` }, { click: `${root} .js-copy-address` }, { wait: 30 }, { dump: root }, { click: `${root} .js-copy-address`, wait: 1700 }, { dump: root }];
        const council = councilApi(); council['/api/council'].members = [seat];
        P.account = await runPage({ path: 'account/' + ACCOUNT, clipboard: true, api: accountApi(), steps: click('#account-details-container') });
        P.validator = await runPage({ path: 'validator/' + ACCOUNT, clipboard: true, api: { '/api/validator/': val }, steps: click('#validator-details-container') });
        P.council = await runPage({ path: 'council', clipboard: true, api: council, steps: click('#council-members-list') });
    }, { timeout: 300000 });
    test('copyBtnHtml(label): the icon alone, named for a screen reader', () => {
        assert.equal(need('copyBtnHtml')('Copy address'), '<button type="button" class="ui-icon-btn js-copy-address" aria-label="Copy address"><i class="bx bx-copy" aria-hidden="true"></i></button>');
        assert.equal(need('copyBtnHtml')(), need('copyBtnHtml')('Copy address'));
        assert.ok(need('copyBtnHtml')('Copy "x"').includes('aria-label="Copy &quot;x&quot;"'));
    });
    test('32 px square, 44 on a phone, neutral', () => {
        const b = el(page(need('copyBtnHtml')('Copy address')), 'button');
        assert.deepEqual([declared(b, 'width', 1280), declared(b, 'height', 1280)], ['32px', '32px']);
        for (const w of PHONES) assert.deepEqual([declared(b, 'width', w), declared(b, 'height', w)], ['44px', '44px']);
        assert.equal(declared(b, 'color', 1280), 'var(--text-secondary)');
    });
    for (const [name, count] of [['account', 1], ['validator', 2], ['council', 1]]) {
        test(`${name}: the word Copy is gone; the button is the icon`, () => {
            const bs = Array.from(parse(P[name].dumps[0] || '').document.querySelectorAll('.js-copy-address'));
            assert.equal(bs.length, count, P[name].errors.join(' | '));
            for (const b of bs) assert.equal(b.outerHTML, need('copyBtnHtml')('Copy address'));
        });
        test(`${name}: a press shows a check and says Copied, then the icon comes back, however often it is pressed`, () => {
            const b = parse(P[name].dumps[1]).document.querySelector('.js-copy-address');
            // Amended 2027-01-01: the account page says it in its status line, once, and the button keeps its name.
            if (name === 'account') assert.equal(parse(P[name].dumps[1]).document.querySelector('[data-acct-said][role="status"]').textContent, 'Copied');
            else assert.equal(b.getAttribute('aria-label'), 'Copied');
            assert.ok(b.querySelector('i.bx.bx-check') && !b.querySelector('.bx-copy'), b.outerHTML);
            const back = parse(P[name].dumps[2]).document.querySelector('.js-copy-address');
            assert.equal(back.outerHTML, need('copyBtnHtml')('Copy address'));
        });
    }
});

describe('1.4 one pink per view', () => {
    const doc = (html) => parse(html).document;
    const sec = (inner, style = '') => `<div class="page-section"${style}>${inner}</div>`;
    const PRIMARY = '<button class="validate-primary">Vote</button>';
    test('pageHasPrimary: a primary on the page shown counts; one that is hidden, in a dialog or on another page does not', () => {
        const f = need('pageHasPrimary');
        assert.equal(f(doc(sec(PRIMARY))), true);
        assert.equal(f(doc(sec('<div class="wallet-option-row is-primary"></div>'))), true);
        assert.equal(f(doc(sec('x', ' style="display: none;"') + sec(PRIMARY))), true);
        assert.equal(f(doc(sec(PRIMARY, ' style="display: none;"') + sec('x'))), false);
        assert.equal(f(doc(sec(`<div hidden>${PRIMARY}</div>`))), false);
        assert.equal(f(doc(sec(PRIMARY.replace('class', 'hidden class')))), false);
        assert.equal(f(doc(sec(`<div class="ui-modal">${PRIMARY}</div>`))), false);
        assert.equal(f(doc(sec(`<div hidden>${PRIMARY}</div>${PRIMARY}`))), true, 'the first one is hidden, the second is not');
        assert.equal(f(doc('<p>no page</p>')), false);
    });
    test('the header button steps back on a page with its own primary and comes back on the next page', async () => {
        const btn = '#connect-wallet-btn';
        const r = await runPage({ path: 'council', api: { ...councilApi(), ...treasuryApi() }, steps: [{ wait: 100 }, { dump: btn }, { go: '/holders' }, { dump: btn }, { go: '/staking-rewards' }, { dump: btn }, { go: '/' }, { dump: btn }] });
        const outline = r.dumps.map(h => parse(h).document.querySelector(btn).classList.contains('is-outline'));
        assert.deepEqual(outline, [true, false, true, false], 'council, holders, staking rewards, home: ' + r.errors.join(' | '));
    });
    test('with a wallet connected the button is never an outline', async () => {
        const r = await runPage({ path: 'council', seed: { pdex_wallet_address: ACCOUNT }, api: councilApi(), steps: [{ wait: 100 }, { dump: '#connect-wallet-btn' }] });
        assert.ok(!parse(r.dumps[0]).document.querySelector('button').classList.contains('is-outline'));
    });
});

describe('1.4 the frame of a page', () => {
    const frame = (sel) => { const e = parse(INDEX_HTML).document.querySelector(sel); assert.ok(e, sel); return (p, w) => declared(e, p, w); };
    test('every page: 32 px around and 24 between blocks; 16 and 16 at 640 and below', () => {
        for (const p of ['home', 'holders', 'council', 'chain-state', 'validate', 'price']) {
            const f = frame(`.page-section[data-page="${p}"]`);
            assert.deepEqual([f('padding', 1280), f('gap', 1280)], ['32px', '24px'], p);
            for (const w of [640, ...PHONES]) assert.deepEqual([f('padding', w), f('gap', w)], ['16px', '16px'], `${p} at ${w}`);
        }
    });
    test('My Account: its padding and gap are the ones it had', () => {
        const f = frame('.page-section[data-page="wallet"]');
        assert.equal(f('gap', 1280), '20px');
        for (const w of PHONES) assert.deepEqual([f('padding', w), f('padding-left', w), f('gap', w)], ['32px', '16px', '20px'], String(w));
    });
    test('an empty notice zone takes no room on Home', () => {
        assert.equal(declared(parse('<div id="governance-notice-zone"></div>').document.querySelector('div'), 'display', 1280), 'none');
        assert.notEqual(declared(parse('<div id="governance-notice-zone"><p>x</p></div>').document.querySelector('div'), 'display', 1280), 'none');
    });
    test('a developer card has the corners and the padding of every other card', () => {
        const c = el('<div class="cs-panel glass"></div>', '.cs-panel');
        assert.deepEqual([declared(c, 'border-radius', 1280), declared(c, 'padding', 1280)], ['var(--radius-md)', '24px']);
        for (const w of PHONES) assert.equal(declared(c, 'padding', w), '16px');
        assert.deepEqual(RULES.filter(r => /max-height/.test(r.media) && r.selectors.includes('.cs-panel')).map(r => r.line), [], 'a short window shrinks the padding');
    });
    test('no list card takes its own padding away: at 375 the rows of Events would touch its edge', () => {
        for (const c of parse(INDEX_HTML).document.querySelectorAll('.page-section > .list-container.glass')) assert.ok(!/padding:\s*0/.test(c.getAttribute('style') || ''), c.parentElement.className);
    });
    test('from 601 to 640 a card pads its sides too, so stacked rows never touch its edge; My Account is left alone', () => {
        const c = '<div class="list-container glass"></div>';
        assert.equal(declared(el(`<div class="page-section">${c}</div>`, '.glass'), 'padding', 620), '16px');
        assert.equal(declared(el(`<div class="page-section">${c}</div>`, '.glass'), 'padding', 660), '0');
        assert.equal(declared(el(`<div class="wallet-page page-section">${c}</div>`, '.glass'), 'padding', 620), '0');
    });
});
