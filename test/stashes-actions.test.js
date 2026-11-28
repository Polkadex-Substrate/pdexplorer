// S12 package F (design cto-team/plans/2026-11-27-nominate-more-and-my-stashes.md, 4.6 and 4.7; section 7 F): the row menu of
// "My stashes" opens the existing flows. A validator item opens the existing manage panel inside the expanded row
// (mountValidatorManage with the deps the hub passes and the new start option), one row at a time; nominator items, Pay out and
// Unbond or withdraw go through the one-shot wallet intent to the stake card, the Pay Out modal and the Unstake modal; "Switch
// to this account" selects and opens nothing. A row that is not the active account's never mounts the panel. No nominator Stop
// (CEO Q3): no item, string or call for it. Nothing here signs; the flows that open sign as they always did.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, crow, chain, S1, S2, S3, S4, txt, settle } from './helpers/stashes-world.js';

const openMenu = async (w, stash) => { const b = w.card(stash).querySelector('[data-stashes-menu]'); await w.press(b); return w.card(stash).querySelector('.stashes-menu'); };
const item = (menu, label) => Array.from(menu.querySelectorAll('[role="menuitem"]')).find(i => txt(i) === label);
const choose = async (w, stash, label) => { const m = await openMenu(w, stash); const i = item(m, label); assert.ok(i, `no menu item "${label}"`); return w.press(i); };

describe('S12 F validator items open the manage panel inside the row', () => {
    test('Change commission: the panel mounts in the row on that form, with the hub\'s deps and the row\'s status model; the menu closes', async () => {
        const w = world({ active: S1 });
        await w.mount();
        const ev = await choose(w, S1, 'Change commission');
        assert.equal(ev.defaultPrevented, true, 'the router does not also follow the link');
        assert.equal(w.mounts.length, 1);
        const m = w.mounts[0];
        assert.ok(w.card(S1).contains(m.slot));
        assert.equal(m.deps, w.manageDeps);
        assert.deepEqual([m.opts.stash, m.opts.start], [S1, 'commission']);
        assert.ok(m.opts.model && Array.isArray(m.opts.model.rows));
        const btn = w.card(S1).querySelector('[data-stashes-menu]');
        assert.equal(btn.getAttribute('aria-expanded'), 'false');
        assert.equal(w.card(S1).querySelector('.stashes-menu').hidden, true);
    });
    test('Bond more, Change where rewards go and Stop validating each open their own form', async () => {
        for (const [label, form] of [['Bond more', 'bondExtra'], ['Change where rewards go', 'payee'], ['Stop validating', 'chill']]) {
            const w = world({ active: S1 });
            await w.mount();
            await choose(w, S1, label);
            assert.deepEqual(w.mounts.map(m => [m.opts.stash, m.opts.start]), [[S1, form]], label);
        }
    });
    test('one panel at a time: a second item replaces the first; switching account closes it', async () => {
        const w = world({ active: S1 });
        await w.mount();
        await choose(w, S1, 'Change commission');
        await choose(w, S1, 'Change where rewards go');
        assert.equal(w.qa('[data-stashes-manage]').length, 1, 'one panel on the page');
        assert.equal(w.mounts[1].opts.start, 'payee');
        assert.equal(w.mounts[1].slot, w.mounts[0].slot, 'the same place in the row');
        w.card(S2).querySelector('[data-stashes-switch]').click(); await settle();
        assert.equal(w.qa('[data-stashes-manage] [data-fake-panel]').length, 0, 'a switch changes who signs: the open form is closed');
    });
    test('when the panel is done after a change, the page reads the rows again (the post-action read)', async () => {
        const w = world({ active: S1 });
        await w.mount();
        await choose(w, S1, 'Change commission');
        assert.equal(w.reads, 1);
        await w.mounts[0].opts.refresh();
        await settle();
        assert.equal(w.reads, 2);
        assert.equal(w.qa('[data-stashes-manage]').length, 0);
    });
});

describe('S12 F who can act (4.7)', () => {
    test('a row that is not the active account\'s never mounts the panel, even from a forged form link', async () => {
        const w = world({ active: S1 });
        await w.mount();
        const m = await openMenu(w, S2);
        assert.deepEqual(Array.from(m.querySelectorAll('[role="menuitem"]')).map(txt), ['View status', 'View account', 'Copy address', 'Switch to this account']);
        assert.equal(m.querySelectorAll('[data-form], [data-intent]').length, 0, 'no flow items for another account');
        w.card(S2).insertAdjacentHTML('beforeend', '<a href="/validate" data-form="commission" id="forged">x</a>');
        const ev = await w.press(w.doc.getElementById('forged'));
        assert.deepEqual(w.mounts, []);
        assert.equal(ev.defaultPrevented, false);
    });
    test('Switch to this account (menu): select once with the row\'s address and source; the row takes focus; nothing opens by itself', async () => {
        const w = world({ active: S1 });
        await w.mount();
        await choose(w, S4, 'Switch to this account');
        assert.deepEqual(w.selects, [[S4, 'subwallet-js']]);
        assert.equal(w.doc.activeElement, w.card(S4));
        assert.deepEqual([w.mounts, w.intents, w.navs], [[], [], []]);
        const m = await openMenu(w, S4);
        assert.ok(item(m, 'Add or change validators'), 'its own items are live now');
    });
});

describe('S12 F nominator, Pay out and Unbond items go through the wallet intent', () => {
    test('nominator: Add or change validators, Change where rewards go; Stake more stays a link to the stake card', async () => {
        const w = world({ active: S3 });
        await w.mount();
        await choose(w, S3, 'Add or change validators');
        await choose(w, S3, 'Change where rewards go');
        assert.deepEqual(w.intents, [{ kind: 'validators' }, { kind: 'rewards' }]);
        const m = await openMenu(w, S3);
        const more = item(m, 'Stake more');
        assert.equal(more.getAttribute('href'), '/stake');
        assert.equal(more.getAttribute('data-intent'), null);
        assert.equal(Array.from(m.querySelectorAll('[role="menuitem"]')).some(i => /^Stop/.test(txt(i))), false, 'no nominator Stop (Q3)');
    });
    test('Pay out rewards opens the Pay Out modal; Unbond or withdraw the Unstake modal', async () => {
        const w = world({ active: S4 });
        await w.mount();
        await choose(w, S4, 'Pay out rewards');
        await choose(w, S4, 'Unbond or withdraw');
        assert.deepEqual(w.intents, [{ kind: 'payout' }, { kind: 'unstake' }]);
        assert.deepEqual(w.mounts, []);
    });
    test('a validator row\'s Unbond or withdraw is the same Unstake intent, not a manage form', async () => {
        const w = world({ active: S1, rows: [crow(S1, 'validator', chain())] });
        await w.mount();
        await choose(w, S1, 'Unbond or withdraw');
        assert.deepEqual(w.intents, [{ kind: 'unstake' }]);
        assert.deepEqual(w.mounts, []);
    });
});
