// Finding a validator: the search field of the stake window (design 2026-11-27-nominate-more-and-my-stashes.md,
// section 2.7, strings 3.1; CEO request 3 of 27 Nov).
//
// Two layers, both through the real code:
//   pure     lib/stake-filters.js searchValidators and searchGroups (rules FS1 to FS5), with the page's own
//            address comparison (lib/stake-pick.js sameKey) and whole-address reader (addressKey)
//   picker   the real lib/stake-picker-view.js createStakePicker on a happy-dom document: the two groups, the
//            count line (FS, "Live count"), the empty states (FS9), the keyboard (Escape, Enter) and rule V7
//            (a validator that does not accept new stake is never offered for adding, in either group).
// The modules are read as namespaces so each test fails on its own before the code exists.
//
// Addresses are filler bytes; the names are invented. None belongs to anyone.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { encodeAddress, decodeAddress } from '@polkadot/util-crypto';
import { u8aToHex } from '@polkadot/util';
import * as F from '../lib/stake-filters.js';
import * as P from '../lib/stake-picker-view.js';
import * as K from '../lib/stake-pick.js';
import { STAKE_COPY, stakeCopy } from '../lib/stake-plan.js';
import { escapeHtml } from '../lib/html-escape.js';

const addr = (n, prefix = 88) => encodeAddress(new Uint8Array(32).fill(n), prefix);
const perf = (apr) => ({ 28: { status: 'ok', apr, erasUsed: 28, electedEras: 28, missedEras: 0, reliability: 100 } });
function val(n, name, over = {}) {
    return { address: addr(n), name, active: true, commission: 5, blocked: false, selfStake: 1000, totalStake: 50000, exposurePages: 1, exposureNominators: 20,
        backers: 20, identity: { hasIdentity: false, verified: false, parent: null }, slashEras: [], commissionHistory: { raisedRecently: false, pendingRaise: false },
        perf: perf(20 - n / 10), ...over };
}
const LIST = () => [
    val(41, 'Parent / Sub'),
    val(42, 'Élan Nodes'),
    val(43, 'Unknown'),
    val(44, 'Waiting Node', { active: false }),
    val(45, 'Blocked Node', { blocked: true }),
    val(46, 'Parent / Other')
];
const OPTS = () => ({ same: K.sameKey, toKey: K.addressKey });
const names = (list) => list.map(v => v.name);
const found = (q, list = LIST()) => { const r = F.searchValidators(list, q, OPTS()); return r ? names(r.matches) : null; };

describe('what a query matches (FS1, FS2)', () => {
    test('every word must be found, in any order; case and accents are folded', () => {
        assert.deepEqual(found('elan'), ['Élan Nodes']);
        assert.deepEqual(found('NODES ÉLAN'), ['Élan Nodes']);
        assert.deepEqual(found('elan sub'), [], 'one word missing: no match');
    });
    test('"sub", "parent", "parent/sub", "Parent / Sub" and "sub parent" each find "Parent / Sub"', () => {
        for (const q of ['sub', 'parent/sub', 'Parent / Sub', 'sub parent', 'parent   sub']) assert.deepEqual(found(q), ['Parent / Sub'], q);
        assert.deepEqual(found('parent'), ['Parent / Sub', 'Parent / Other']);
    });
    test('"unknown" never finds a validator whose name is the placeholder "Unknown"', () => {
        assert.deepEqual(found('unknown'), []);
        assert.deepEqual(found('Unknown'), []);
    });
    test('a partial address at the start, the middle or the end, in any case', () => {
        const a = addr(42);
        const parts = [a.slice(0, 12), a.slice(20, 32), a.slice(-12)];
        for (const p of parts) assert.equal(LIST().filter(v => v.address.toLowerCase().includes(p.toLowerCase())).length, 1, `precondition: ${p} is unique`);
        for (const p of parts) {
            assert.deepEqual(found(p), ['Élan Nodes'], p);
            assert.deepEqual(found(p.toUpperCase()), ['Élan Nodes'], `${p} upper case`);
            assert.deepEqual(found(p.toLowerCase()), ['Élan Nodes'], `${p} lower case`);
        }
    });
    test('the short form the site prints: start...end, with three dots or the ellipsis character', () => {
        const a = addr(44);
        assert.deepEqual(found(`${a.slice(0, 6)}...${a.slice(-4)}`), ['Waiting Node']);
        assert.deepEqual(found(`${a.slice(0, 6)}…${a.slice(-4)}`), ['Waiting Node']);
        assert.deepEqual(found(`${a.slice(0, 6)}...${addr(41).slice(-4)}`), [], 'the start of one and the end of another is no match');
    });
    test('a whole address in another network format, or the 0x public key, finds the validator with the same key', () => {
        const generic = addr(46, 42);
        assert.notEqual(generic, addr(46));
        assert.deepEqual(found(generic), ['Parent / Other']);
        const hex = u8aToHex(decodeAddress(addr(46)));
        assert.deepEqual(found(hex), ['Parent / Other']);
        const r = F.searchValidators(LIST(), generic, OPTS());
        assert.equal(r.whole, true);
        const none = F.searchValidators(LIST(), addr(99), OPTS());
        assert.equal(none.whole, true, 'a valid address that is no validator is still a whole address (VS-08)');
        assert.deepEqual(none.matches, []);
    });
    test('a word of one or two characters matches only the start of a name word, and never an address (S12 review)', () => {
        const list = [val(51, 'Validator T'), val(52, 'Validator X'), val(53, 'Tango Nodes'), val(54, 'Alpha Net'), val(55, 'Delta/Omega')];
        assert.deepEqual(found('validator t', list), ['Validator T'], 'not every "Validator X" (the t of validaTor)');
        assert.deepEqual(found('t', list), ['Validator T', 'Tango Nodes']);
        assert.deepEqual(found('no', list), ['Tango Nodes'], 'start of "Nodes", not the middle of anything');
        assert.deepEqual(found('om', list), ['Delta/Omega'], 'words split on anything that is not a letter or a digit');
        assert.deepEqual(found('ph', list), [], 'the middle of "Alpha" is not a start');
        assert.deepEqual(found('lph', list), ['Alpha Net'], 'three characters match anywhere in a name, as before');
        const digitPair = (n) => { const a = addr(n); for (let i = 0; i < a.length - 1; i++) if (/\d/.test(a.slice(i, i + 2))) return a.slice(i, i + 2); return null; };
        for (const n of [51, 52, 53, 54, 55]) {
            const two = digitPair(n);
            assert.ok(two, `precondition: ${n} has two characters with a digit`);
            assert.deepEqual(found(two, list), [], `"${two}" is part of an address, and two characters never match an address`);
        }
        assert.deepEqual(found('d', list), ['Delta/Omega'], 'one character: the start of a name word only');
    });
    test('a blank query is no search', () => {
        for (const q of ['', '   ', null, undefined]) assert.equal(F.searchValidators(LIST(), q, OPTS()), null, String(q));
    });
    test('matchesSearch stays exported and is built on the same matcher', () => {
        assert.equal(F.matchesSearch(val(41, 'Parent / Sub'), 'sub parent'), true);
        assert.equal(F.matchesSearch(val(43, 'Unknown'), 'unknown'), false);
        assert.equal(F.matchesSearch(val(43, 'Unknown'), ''), true);
    });
});

describe('two groups: inside and outside the filters (FS3 to FS5)', () => {
    const DEF = () => F.sanitizeFilters(null);
    test('the matches the filters hide are a second group, not "no match"', () => {
        const g = F.searchGroups(LIST(), DEF(), {}, 'node', OPTS());
        assert.deepEqual(names(g.inside), ['Élan Nodes']);
        assert.deepEqual(names(g.outside).sort(), ['Blocked Node', 'Waiting Node']);
        assert.equal(g.total, 3);
        const all = F.searchGroups(LIST(), F.sanitizeFilters({ ...DEF(), status: 'all', notBlocked: false }), {}, 'node', OPTS());
        assert.deepEqual(names(all.outside), [], 'a filter change moves rows between the groups');
        assert.equal(all.inside.length, 3);
    });
    test('the second group only from two typed characters, or for a whole address', () => {
        const one = F.searchGroups(LIST(), DEF(), {}, 'w', OPTS());
        assert.deepEqual(names(one.outside), [], 'one character: no second group');
        const two = F.searchGroups(LIST(), DEF(), {}, 'wa', OPTS());
        assert.deepEqual(names(two.outside), ['Waiting Node']);
        const whole = F.searchGroups(LIST(), DEF(), {}, addr(44), OPTS());
        assert.deepEqual(names(whole.outside), ['Waiting Node']);
        assert.equal(whole.whole, true);
    });
    test('inside each group the chosen sort; a whole-address match first', () => {
        const byName = F.sanitizeFilters({ ...DEF(), sort: 'name' });
        assert.deepEqual(names(F.searchGroups(LIST(), byName, {}, 'parent', OPTS()).inside), ['Parent / Other', 'Parent / Sub']);
        const byApr = F.sanitizeFilters({ ...DEF(), sort: 'apr' });
        assert.deepEqual(names(F.searchGroups(LIST(), byApr, {}, 'parent', OPTS()).inside), ['Parent / Sub', 'Parent / Other'], 'higher past return first');
        const list = [...LIST(), val(47, 'Shadow', { perf: perf(99) })];
        assert.deepEqual(names(F.searchGroups(list, byApr, {}, addr(47), OPTS()).inside), ['Shadow']);
    });
    test('filterCounts gives the same numbers with and without search text (S5)', () => {
        const without = F.filterCounts(LIST(), DEF(), {});
        const withText = F.filterCounts(LIST(), DEF(), { search: 'parent' });
        assert.deepEqual(withText, without);
        assert.equal(without.shown, 4);
        assert.equal(F.applyFilters(LIST(), DEF(), { search: 'parent' }).length, 4, 'the filters alone decide applyFilters');
    });
    test('a blank query gives no groups', () => {
        assert.equal(F.searchGroups(LIST(), DEF(), {}, '  ', OPTS()), null);
    });
});

describe('the strings of section 3.1, verbatim', () => {
    const VS = {
        'VS-01': 'Find a validator',
        'VS-02': 'Search by name or address',
        'VS-03': '{n} validators match',
        'VS-03s': '1 validator matches',
        'VS-04': '{h} of them are outside your filters.',
        'VS-04s': '1 of them is outside your filters.',
        'VS-04o': 'It is outside your filters.',
        'VS-05': 'No validators match',
        'VS-06': 'Outside your filters, {h}',
        'VS-06c': 'These match your search but not the filters you set. Read the notes on each before you add it.',
        'VS-07': 'No validator matches "{q}". Check the spelling, or paste the full address.',
        'VS-08': 'This address is not a validator on Polkadex.',
        'VS-09': 'Clear search'
    };
    test('each VS id is in STAKE_COPY with its exact words, no dash, no exclamation mark', () => {
        for (const [id, text] of Object.entries(VS)) {
            assert.equal(STAKE_COPY[id], text, id);
            assert.ok(!/[\u2013\u2014!]/.test(STAKE_COPY[id]), `${id} has a dash or an exclamation mark`);
        }
    });
    test('the composed count lines read as the spec writes them', () => {
        assert.equal(P.searchCountText({ total: 12, outside: 0 }), '12 validators match');
        assert.equal(P.searchCountText({ total: 3, outside: 1 }), '3 validators match. 1 of them is outside your filters.');
        assert.equal(P.searchCountText({ total: 5, outside: 2 }), '5 validators match. 2 of them are outside your filters.');
        assert.equal(P.searchCountText({ total: 1, outside: 1 }), '1 validator matches. It is outside your filters.');
        assert.equal(P.searchCountText({ total: 1, outside: 0 }), '1 validator matches');
        assert.equal(P.searchCountText({ total: 0, outside: 0 }), 'No validators match');
    });
});

// ── the real picker on a happy-dom page ──
function page({ list = LIST(), selected = new Map(), quota = null } = {}) {
    const win = new Window({ url: 'https://explorer.test/wallet' });
    const doc = win.document;
    doc.body.innerHTML = '<div id="outer"><label for="s">Find a validator</label><input type="search" id="s"><p id="c" role="status" aria-live="polite"></p>'
        + '<div id="bar"></div><div id="list"></div><div id="note"></div></div>';
    const $ = (id) => doc.getElementById(id);
    const timers = [];
    const added = [];
    const stopped = [];
    doc.addEventListener('keydown', (e) => stopped.push(e.key));   // the dialog's Escape handler sits on the document (script.js)
    const p = P.createStakePicker({ barEl: $('bar'), listEl: $('list'), noteEl: $('note'), searchEl: $('s'), countEl: $('c'), storage: null,
        escapeHtml, shortAddress: (a) => String(a).slice(0, 6) + '...' + String(a).slice(-4), helpIcon: () => '',
        onAdd: (a) => { added.push(a); if (quota == null || selected.size < quota) selected.set(a, { address: a }); },
        setTimer: (f, ms) => { const t = { f, ms, live: true }; timers.push(t); return t; }, clearTimer: (t) => { if (t) t.live = false; } });
    p.setData({ validators: list, meta: { full: true, activeEra: 500 } });
    // script.js wires the field this way (loadStakeChoice): every keystroke redraws the list.
    $('s').addEventListener('input', () => p.render($('s').value, selected));
    p.render('', selected);
    const type = (v) => { $('s').value = v; $('s').dispatchEvent(new win.Event('input', { bubbles: true })); };
    const tick = () => { const live = timers.filter(t => t.live); live.forEach(t => { t.live = false; t.f(); }); return live; };
    const key = (k) => { const e = new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }); $('s').dispatchEvent(e); return e; };
    const rows = (sel = '') => Array.from($('list').querySelectorAll(`${sel} .stake-validator-item[data-addr]`.trim())).map(e => e.getAttribute('data-addr'));
    return { win, doc, $, p, type, tick, key, timers, added, stopped, rows, selected, close: () => win.happyDOM.abort() };
}

describe('the picker: groups, count line, empty states, keyboard (2.7)', () => {
    test('a waiting validator the default filters hide is found under VS-06 with VS-06c, as an h5 inside the list', () => {
        const t = page();
        t.type('waiting');
        const h = t.$('list').querySelector('h5[data-sc="VS-06"]');
        assert.ok(h, 'the second group has its heading');
        assert.equal(h.textContent.trim(), 'Outside your filters, 1');
        assert.equal(t.$('list').querySelector('[data-sc="VS-06c"]').textContent.trim(), STAKE_COPY['VS-06c']);
        assert.ok(t.$('list').querySelector('[data-sc="VS-06c"]').closest('.ui-panel.is-info'), 'the caption is blue guidance');
        assert.deepEqual(t.rows(), [addr(44)]);
        assert.ok(t.$('list').querySelector(`[data-addr="${addr(44)}"] [data-chip="waiting"]`), 'the row carries its existing chip: the reason it was hidden');
        t.close();
    });
    test('no second-group heading when every match passes the filters', () => {
        const t = page();
        t.type('elan');
        assert.equal(t.$('list').querySelector('[data-sc="VS-06"]'), null);
        assert.deepEqual(t.rows(), [addr(42)]);
        t.close();
    });
    test('the count line is a status written 400 ms after the last keystroke, once, in the composed words', () => {
        const t = page();
        assert.equal(t.$('c').getAttribute('role'), 'status');
        t.type('n');
        t.type('no');
        t.type('nod');
        assert.equal(t.$('c').textContent, '', 'nothing is written while typing');
        assert.equal(t.timers.filter(x => x.live).length, 1, 'one pending write for the burst, not one per letter');
        assert.ok(t.timers.every(x => x.ms === 400));
        t.tick();
        assert.equal(t.$('c').textContent, '3 validators match. 2 of them are outside your filters.');
        t.type('waiting');
        t.tick();
        assert.equal(t.$('c').textContent, '1 validator matches. It is outside your filters.');
        t.type('zzzz');
        t.tick();
        assert.equal(t.$('c').textContent, 'No validators match');
        t.type('');
        assert.equal(t.$('c').textContent, '', 'empty field, empty count line, at once');
        assert.equal(t.timers.filter(x => x.live).length, 0);
        t.close();
    });
    test('VS-07 renders the query as text and cuts a long one; VS-08 for a valid address that is no validator', () => {
        const t = page();
        t.type('<img src=x>');
        const empty = t.$('list').querySelector('.stake-empty [data-sc="VS-07"]');
        assert.ok(empty, 'VS-07 in the list area');
        assert.equal(empty.textContent, stakeCopy('VS-07', { q: '<img src=x>' }));
        assert.equal(t.$('list').querySelector('img'), null, 'no element made from the query');
        assert.ok(t.$('list').querySelector('.stake-empty .bx-search'), 'the neutral search icon');
        const long = 'q'.repeat(60);
        t.type(long);
        const text = t.$('list').querySelector('[data-sc="VS-07"]').textContent;
        assert.ok(text.includes('q'.repeat(40)) && !text.includes('q'.repeat(41)), text);
        t.type(addr(99));
        assert.equal(t.$('list').querySelector('[data-sc="VS-08"]').textContent, STAKE_COPY['VS-08']);
        assert.equal(t.$('list').querySelector('[data-sc="VS-07"]'), null);
        t.close();
    });
    test('VS-09 empties the field, puts focus in it, and the list resets', () => {
        const t = page();
        t.type('zzzz');
        const b = t.$('list').querySelector('button[data-sc="VS-09"]');
        assert.ok(b, 'Clear search under the empty state');
        assert.equal(b.textContent.trim(), 'Clear search');
        b.click();
        assert.equal(t.$('s').value, '');
        assert.equal(t.doc.activeElement, t.$('s'));
        assert.equal(t.rows().length, 4, 'back to the filtered list');
        t.close();
    });
    test('the filter message stays as it is for an empty field', () => {
        const t = page({ list: [val(44, 'Waiting Node', { active: false })] });
        assert.match(t.$('list').textContent, /No validator matches these filters\. Loosen one, or press Show all\./);
        t.close();
    });
    test('Escape with text clears it and is stopped before the dialog; Escape in an empty field reaches the dialog', () => {
        const t = page();
        t.type('parent');
        const e = t.key('Escape');
        assert.equal(t.$('s').value, '');
        assert.equal(e.defaultPrevented, true);
        assert.deepEqual(t.stopped, [], 'the dialog never saw this Escape');
        assert.equal(t.rows().length, 4);
        t.key('Escape');
        assert.deepEqual(t.stopped, ['Escape'], 'an empty field lets Escape close the card as today');
        t.close();
    });
    test('Enter never adds a validator and never submits', () => {
        const t = page();
        t.type('elan');
        const e = t.key('Enter');
        assert.equal(e.defaultPrevented, true);
        assert.deepEqual(t.added, []);
        t.close();
    });
    test('rule V7: a blocked match has no add button and is not pressable, in either group, and shows NM-45', () => {
        const t = page();
        t.type('blocked');
        const row = t.$('list').querySelector(`[data-addr="${addr(45)}"]`);
        assert.ok(row && row.closest('#list').querySelector('[data-sc="VS-06"]'), 'outside the filters by default');
        assert.equal(row.querySelector('.stake-val-add'), null);
        assert.equal(row.querySelector('[data-sc="NM-45"]').textContent.trim(), STAKE_COPY['NM-45']);
        row.click();
        assert.deepEqual(t.added, []);
        t.$('bar').querySelector('[data-preset="all"]').click();
        t.type('blocked');
        const inside = t.$('list').querySelector(`[data-addr="${addr(45)}"]`);
        assert.equal(t.$('list').querySelector('[data-sc="VS-06"]'), null, 'with Show all it is inside');
        assert.equal(inside.querySelector('.stake-val-add'), null);
        inside.click();
        assert.deepEqual(t.added, []);
        t.close();
    });
    test('the add button names the validator (NM-09c); a selected match shows as added', () => {
        const sel = new Map([[addr(42), { address: addr(42) }]]);
        const t = page({ selected: sel });
        t.type('node');
        const b = t.$('list').querySelector(`[data-addr="${addr(46)}"] .stake-val-add`);
        assert.equal(b, null, 'Parent / Other has no "node": not in the results');
        t.type('parent');
        assert.equal(t.$('list').querySelector(`[data-addr="${addr(46)}"] .stake-val-add`).getAttribute('aria-label'), 'Add Parent / Other to your validators');
        t.type('elan');
        assert.equal(t.$('list').querySelector(`[data-addr="${addr(42)}"] .stake-val-add`).disabled, true);
        t.close();
    });
    test('adding from the second group goes through onAdd like any add', () => {
        const t = page();
        t.type('waiting');
        t.$('list').querySelector(`[data-addr="${addr(44)}"] .stake-val-add`).click();
        assert.deepEqual(t.added, [addr(44)]);
        t.close();
    });
});
