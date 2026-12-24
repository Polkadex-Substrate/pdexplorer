// Navigation pages WP3, governance (spec cto-team/design/2026-12-24-nav-pages-spec.md, "WP3 Governance and developer pages"):
// Democracy, Council, Treasury, Calendar and Discussions, on the real page (test/helpers/full-page.js) and the real
// stylesheet read as a cascade. Bounties and Preimages are in bounty.test.js and preimage-directory.test.js.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { runPage, parse, ACCOUNT, councilApi, democracyApi, treasuryApi } from './helpers/head-page.js';
import { declared, px } from './helpers/phone-width.js';
import { checkHead, dashes, tilesOf, text } from './helpers/nav-page.js';
import * as LINKS from '../lib/discussion-links.js';

const RAW = 'democracy.externalProposeMajority';
const THREADS = [
    { id: 'external-0x01', kind: 'external', title: RAW, status: 'closed', postCount: 2, closedReason: 'External proposal is no longer queued.' },
    { id: 'proposal-1', kind: 'proposal', title: '<img src=x onerror=alert(1)>', status: 'open', postCount: 0 },
    { id: 'referendum-4', kind: 'referendum', title: 'Referendum #4', status: 'closed', postCount: 1, closedReason: 'Referendum passed.' }
];
const DAY = 86400000;
const EVENTS = [
    { id: 't85', kind: 'treasury', title: 'Treasury Proposal #85', status: 'approved', startTime: Date.now(), endTime: null, isActive: true, link: '/treasury?proposal=85' },
    { id: 'm7', kind: 'motion', title: 'Council Motion #7', status: null, startTime: null, endTime: Date.now() - DAY, isActive: false, link: '/council/motion/7' }
];
const dem = democracyApi({ referendumCount: 42, publicPropCount: 9, activeReferenda: 1, activeProposals: 0, currentBlock: 10, launchPeriod: 50 });
const council = (blocksRemaining = 7500) => { const a = councilApi(); a['/api/council'].blocksRemaining = blocksRemaining; a['/api/council'].termDuration = 50400;
    const m = { hash: '0x' + '1a'.repeat(32), index: null, motionIndex: null, threshold: null, ayes: null, nays: null };   // values the index does not have
    a['/api/council'].motions = [{ ...m, threshold: 2, ayes: [], nays: [], end: 9 }]; a['/api/council'].motionHistory = [{ ...m, status: 'executed', resolvedBlock: 5 }];
    a['/api/technical-committee'].proposalCount = null;
    return a; };
const treasury = treasuryApi({ spendableFunds: 2619064.7089, spendPeriod: 100, blocksRemaining: 10, allProposals: [
    { id: 1, status: 'proposed', value: 5, bond: null, beneficiary: null, proposer: ACCOUNT }, { id: 2, status: 'approved', value: null, beneficiary: ACCOUNT },
    { id: 3, status: 'awarded', value: 5, beneficiary: ACCOUNT }, { id: 4, status: 'rejected', value: 5, beneficiary: null }] });
const page = (p) => `.page-section[data-page="${p}"]`;
const P = {};
const at = (key, i = -1) => { const h = P[key].dumps.at(i); assert.ok(h, `${key}: nothing on screen: ${P[key].errors.join(' | ')}`); return parse(h).document.querySelector('.page-section'); };

before(async () => {
    const load = async (key, path, api, steps, more = {}) => { P[key] = await runPage({ path, api, steps, seed: { pdex_tour_seen_v1: '1' }, ...more }); };
    const show = (p) => ({ dump: page(p) });
    await Promise.all([
        load('democracy', 'democracy', dem, [{ wait: 150 }, show('democracy')]),
        load('council', 'council', council(), [{ wait: 150 }, show('council'), { click: '[data-tab="council-motions"]' }, show('council')])
    ]);
    await Promise.all([
        load('treasury', 'treasury', treasury, [{ wait: 150 }, show('treasury'), { click: '[data-treastab="proposals"]' }, show('treasury'), { click: '[data-treastab="approved"]' }, show('treasury'), { click: '[data-treastab="history"]' }, show('treasury')]),
        load('calendar', 'calendar', { '/api/governance/calendar': { events: EVENTS } }, [{ wait: 150 }, show('calendar'), { click: '[data-cal-view="list"]' }, show('calendar'), { click: '[data-email-subscribe="calendar"]' }, { dump: '#email-subscribe-modal' }])
    ]);
    await Promise.all([
        load('discussions', 'discussions', { '/api/discussions': { threads: THREADS } }, [{ wait: 150 }, show('discussions'), { type: '.table-global-search', value: 'external propose majority', input: true, wait: 400 }, show('discussions')]),
        load('thread', 'discussions/external-0x01', { '/api/discussions/external-0x01': { thread: THREADS[0], posts: [] } }, [{ wait: 150 }, show('discussions')])
    ]);
}, { timeout: 300000 });

describe('one head per page, above the card, and no dash in what is read', () => {
    for (const [key, title, meta] of [['democracy', 'Democracy', null], ['council', 'Council', null], ['treasury', 'Treasury', null],
        ['calendar', 'Governance calendar', 'Referenda, treasury proposals and council motions with their dates.'],
        ['discussions', 'Discussions', 'One thread per proposal, motion and referendum.']]) {
        test(`${key}: h1.ui-page-title "${title}" is the first block, outside every card`, () => { checkHead(at(key, 0), title, meta); });
        test(`${key}: no em or en dash, on any tab`, () => { P[key].dumps.forEach((h, i) => assert.deepEqual(dashes(parse(h).document.body), [], `${key}, view ${i}`)); });
    }
});

describe('tiles', () => {
    test('Democracy: five, no accent, sentence case', () => {
        assert.deepEqual(tilesOf(at('democracy')), [['Referenda', '42'], ['Public proposals', '9'], ['Active referenda', '1'], ['Active proposals', '0'], ['Launch period elapsed', '20%']]);
    });
    test('Treasury: five, the balance in whole PDEX with the exact figure in its title', () => {
        const root = at('treasury', 0);
        assert.deepEqual(tilesOf(root), [['Treasury balance', '2,619,065 PDEX'], ['Open proposals', '1'], ['Approved, awaiting payout', '1'], ['Paid out', '1'], ['Rejected', '1']]);
        assert.equal(root.querySelector('.ui-tiles .value [title]').getAttribute('title'), '2,619,064.7089 PDEX');
    });
    test('Council: three on Members, three on Motions, two and three on Technical Committee; no inline style', () => {
        const root = at('council');
        const grids = Array.from(root.querySelectorAll('.staking-summary-grid'));
        assert.deepEqual(grids.map(g => [g.classList.contains('ui-tiles'), g.dataset.tiles, g.children.length]), [[true, '3', 3], [true, '3', 3], [true, '2', 2], [true, '3', 3]]);
        for (const g of grids) assert.equal(g.outerHTML.includes('style='), false, g.outerHTML.slice(0, 200));
        assert.deepEqual(tilesOf(root.querySelector('#council-members')), [['Seats', '0/3'], ['Runners up', '0'], ['Candidates', '0']]);
        assert.ok(!root.querySelector('.ui-tiles .accent'));
    });
    test('Council: the term is beside its ring, "1 day 1 hr", in 12 px or more', () => {
        const card = at('council').querySelector('#council-members .council-term-card');
        assert.ok(card && !card.closest('.ui-tiles'));
        assert.equal(text(card.querySelector('.label')), 'Term progress');
        assert.equal(text(card.querySelector('#council-term-remaining')), '1 day 1 hr');
        assert.ok(card.querySelector('#council-term-progress #council-progress-arc'));
        const pct = card.querySelector('#council-progress-pct');
        assert.equal(pct.hasAttribute('style'), false);
        assert.ok(px(declared(pct, 'font-size', 375)) >= 12);
    });
});

describe('Council actions', () => {
    test('Vote is first and the one primary; the other two are secondary', () => {
        const row = at('council').querySelector('.ui-page-head-actions');
        assert.deepEqual(Array.from(row.children).map(b => [b.id, text(b), b.classList.contains('validate-primary') ? 'primary' : b.classList.contains('ui-action') ? 'action' : '']),
            [['council-vote-btn', 'Vote', 'primary'], ['council-submit-candidacy-btn', 'Submit candidacy', 'action'], ['council-withdraw-btn', 'Withdraw candidacy', 'action']]);
    });
    test('a primary drawn after the page was routed turns Connect Wallet into an outline', async () => {
        const btn = '#connect-wallet-btn', outline = (h) => parse(h).document.querySelector(btn).classList.contains('is-outline');
        const r = await runPage({ path: 'email/preferences?token=t', seed: { pdex_tour_seen_v1: '1' }, api: { '/api/email/preferences': { email: 'a***@x.test', status: 'confirmed', preferences: {}, events: {} } },
            steps: [{ wait: 200 }, { dump: '#email-prefs-content' }, { dump: btn }, { go: '/council', wait: 150 }, { dump: btn }, { go: '/holders', wait: 150 }, { dump: btn }] });
        assert.match(r.dumps[0], /validate-primary/, r.errors.join(' | '));
        assert.deepEqual(r.dumps.slice(1).map(outline), [true, true, false]);
    });
});

describe('Calendar', () => {
    test('the action keeps its hook, opens the email dialog and is not inside the title', () => {
        const head = at('calendar', 0).querySelector('.ui-page-head');
        const b = head.querySelector('.ui-page-head-actions > button.ui-action[data-email-subscribe="calendar"]');
        assert.equal(text(b), 'Get email alerts');
        assert.ok(head.querySelector('.ui-page-head-title .help-inline-icon'), 'the help icon stays with the title');
        assert.equal(head.querySelectorAll('button a').length, 0);
        assert.match(P.calendar.dumps[2], /email-subscribe/);
    });
    test('at 375 the action has a row of its own', () => {
        const head = at('calendar', 0).querySelector('.ui-page-head');
        for (const w of [375, 320]) {
            assert.equal(declared(head, 'grid-template-columns', w), 'minmax(0, 1fr)');
            assert.equal(declared(head.querySelector('.ui-page-head-actions'), 'grid-row', w), 'auto');
        }
    });
    test('the page adds no padding of its own, the filters and views stay, day labels are 12 px and a week fits the phone', () => {
        const root = at('calendar', 0), stack = root.querySelector('#calendar-page-content');
        assert.ok(stack.classList.contains('ui-page-stack'));
        for (const w of [1280, 375]) assert.equal(declared(stack, 'padding', w), '0');
        assert.deepEqual(Array.from(root.querySelectorAll('[data-cal-filter]')).map(b => b.dataset.calFilter), ['all', 'referendum', 'motion', 'treasury']);
        assert.equal(root.querySelectorAll('.calendar-cell').length, 42);
        const dot = root.querySelector('.calendar-dot.kind-treasury');
        assert.equal(text(dot), '#85');
        for (const w of [1280, 700, 375]) assert.ok(px(declared(dot, 'font-size', w)) >= 12, String(w));
        assert.equal(declared(root.querySelector('.calendar-grid'), 'grid-template-columns', 375), 'repeat(7, minmax(0, 1fr))');
        assert.equal(at('calendar', 1).querySelectorAll('tbody tr').length, 2, 'the list view');
    });
});

describe('Discussions', () => {
    test('one card: no intro card, no second heading', () => {
        const root = at('discussions', 0);
        assert.equal(root.querySelectorAll('.list-container').length, 1);
        assert.equal(root.querySelectorAll('h1, h2').length, 1);
        assert.equal(root.querySelectorAll('#discussions-content > [style]').length, 0);
    });
    test('status chips: Closed is neutral with a lock, Open is green with a bubble; no red tint', () => {
        const root = at('discussions', 0);
        assert.equal(root.querySelectorAll('.reward-badge').length, 0);
        const chip = (word) => Array.from(root.querySelectorAll('.ui-chip')).find(c => text(c) === word);
        assert.ok(chip('Closed').matches('.is-neutral') && chip('Closed').querySelector('.bx-lock-alt'));
        assert.ok(chip('Open').matches('.is-positive') && chip('Open').querySelector('.bx-message-dots'));
        const t = at('thread');
        assert.equal(t.querySelectorAll('.reward-badge').length, 0);
        assert.ok(t.querySelector('.ui-chip.is-neutral .bx-lock-alt'));
    });
    test('threadTitleText: a bare call name reads as words; every other title is untouched', () => {
        const f = LINKS.threadTitleText;
        assert.equal(typeof f, 'function', 'lib/discussion-links.js does not export threadTitleText');
        const cases = { [RAW]: 'Democracy: external propose majority', 'technicalCommittee.setMembers': 'Technical committee: set members', 'utility.batch_all': 'Utility: batch all',
            'Referendum #4': 'Referendum #4', 'Fix x.y now': 'Fix x.y now', 'v1.2': 'v1.2', '<b>a.b</b>': '<b>a.b</b>' };
        for (const [title, want] of Object.entries(cases)) { const row = Object.freeze({ id: 'x', title }); assert.equal(f(row), want); }
        assert.equal(f({ id: 'motion-1', title: '' }), 'motion-1');
        assert.equal(f(null), '');
    });
    test('the call name is only shown differently: the link, the stored title and the escaping stay', () => {
        const links = Object.fromEntries(Array.from(at('discussions', 0).querySelectorAll('tbody a.item-link')).map(a => [a.getAttribute('href'), a]));
        const a = links['/discussions/external-0x01'];
        assert.equal(text(a), 'Democracy: external propose majority');
        assert.equal(a.getAttribute('title'), RAW);
        const evil = links['/discussions/proposal-1'];
        assert.equal(text(evil), THREADS[1].title);
        assert.equal(evil.children.length, 0, 'a title is text');
        assert.equal(evil.hasAttribute('title'), false);
        const h = at('thread').querySelector('h2');
        assert.ok(text(h).startsWith('Democracy: external propose majority'), text(h));
        assert.ok(h.outerHTML.includes(`title="${RAW}"`));
    });
    test('a search for the words on screen finds the thread', () => {
        const rows = Array.from(at('discussions', 1).querySelectorAll('tbody a.item-link')).map(text);
        assert.deepEqual(rows, ['Democracy: external propose majority']);
    });
});
