// S12 wiring (the merge bug): the fixing actions of "My stashes" (design cto-team/plans/2026-11-27-nominate-more-and-my-stashes.md,
// 4.5 and 4.7) were plain links carrying data-intent, data-form and data-prefill that nothing read, so "Add or change validators"
// only went to /stake and "Bond more" only to the hub. One delegated click handler (lib/stashes-actions.js) now opens the flow
// each action names, and these tests PRESS the rendered links and look at what opened:
//   - data-intent: the one-shot wallet intent (script.js arms it, /stake carries it to My Account, lib/wallet-intent.js opens the
//     validators editor, the stake card on Rewards, or the existing Pay Out modal),
//   - data-form: the existing manage panel (lib/validator-manage-view.js mountValidatorManage) inside the row, opened on that
//     form, Bond more with the shortfall as the amount.
// Nothing signs here; the flows that open sign as they always did.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, crow, chain, ROWS, S1, S2, S3, S4, PDEX, txt, settle } from './helpers/stashes-world.js';
// Loaded softly, so that before the modules exist each test fails on its own assertion rather than the whole file on an import.
const soft = async (p) => { try { return await import(p); } catch (e) { return {}; } };
const { handleStashAction, stashActionOf } = await soft('../lib/stashes-actions.js');
const { runWalletIntent, WALLET_INTENTS } = await soft('../lib/wallet-intent.js');
import { readRepo, stripComments, bodyOf } from './helpers/source.js';

const SCRIPT = stripComments(readRepo('script.js', import.meta.url));
const panelAction = (w, a) => w.card(a).querySelector('.ui-panel .ui-action');

describe('S12 wiring: a fixing action with an intent opens its flow through the wallet intent', () => {
    test('W8: "Add or change validators" on a nominator row opens the validators editor; the link does not navigate by itself', async () => {
        const w = world({ active: S3 });
        await w.mount();
        const a = panelAction(w, S3);
        assert.equal(txt(a), 'Add or change validators');
        const ev = await w.press(a);
        assert.deepEqual(w.intents, [{ kind: 'validators' }]);
        assert.equal(ev.defaultPrevented, true, 'the SPA router must not also follow the link');
        assert.deepEqual(w.navs, []);
        assert.deepEqual(w.mounts, []);
    });
    test('W10: "Choose validators" on an inactive row opens the stake card through the same intent', async () => {
        const w = world({ active: S4 });
        await w.mount();
        const a = panelAction(w, S4);
        assert.equal(txt(a), 'Choose validators');
        await w.press(a);
        assert.deepEqual(w.intents, [{ kind: 'validators' }]);
    });
    test('W6 on a nominator: "Change where rewards go" opens the stake card on Rewards', async () => {
        const w = world({ active: S3, rows: [crow(S3, 'nominator', chain({ validatorEntry: false, nominatorEntry: true, nextKeys: null, inSession: false, payee: { kind: 'none' } }))],
            fetch: { staking: () => ({ nominating: true, targets: [], banners: [], earning: true }) } });
        await w.mount();
        const a = panelAction(w, S3);
        assert.equal(txt(a), 'Change where rewards go');
        await w.press(a);
        assert.deepEqual(w.intents, [{ kind: 'rewards' }]);
    });
    test('W9 as an "Also" line: the link opens the existing Pay Out modal through the intent', async () => {
        const w = world({ active: S3, fetch: { rewards: (a) => (a === S3 ? { unclaimed: [{ era: 419, amount: 3 }], unclaimedComputing: false, summary: { unclaimedTotal: 3 } } : { unclaimed: [], summary: { unclaimedTotal: 0 } }) } });
        await w.mount();
        const also = w.card(S3).querySelector('.stashes-also a');
        assert.ok(also, 'the further warning is a link');
        assert.match(txt(also), /^Also: Rewards from era 419 can no longer be claimed/);
        const ev = await w.press(also);
        assert.deepEqual(w.intents, [{ kind: 'payout' }]);
        assert.equal(ev.defaultPrevented, true);
    });
});

describe('S12 wiring: a fixing action with a form opens the manage panel inside the row', () => {
    test('W3: "Bond more" mounts the manage panel in that card, on Bond more, the shortfall as the amount, with the deps the hub passes', async () => {
        const w = world({ active: S2 });
        await w.mount();
        const a = panelAction(w, S2);
        assert.equal(txt(a), 'Bond more');
        const ev = await w.press(a);
        assert.equal(ev.defaultPrevented, true);
        assert.equal(w.mounts.length, 1);
        const m = w.mounts[0];
        assert.ok(w.card(S2).contains(m.slot), 'the panel is mounted inside the row');
        assert.equal(m.deps, w.manageDeps, 'the same deps object the hub passes');
        assert.deepEqual([m.opts.stash, m.opts.start, m.opts.prefill], [S2, 'bondExtra', String(10n * PDEX)]);
        assert.equal(m.opts.model.state, w.mounts[0].opts.model.state);
        assert.ok(m.opts.model && Array.isArray(m.opts.model.rows), 'the row\'s status model, as the hub passes its own');
        assert.ok(w.card(S2).querySelector('[data-fake-panel]'), 'what the mount drew is in the row');
        assert.deepEqual(w.intents, []); assert.deepEqual(w.navs, []);
    });
    test('W6 on a validator: "Change where rewards go" opens the payee form in the row', async () => {
        const w = world({ active: S1, rows: [crow(S1, 'validator', chain({ payee: { kind: 'none' } }))] });
        await w.mount();
        await w.press(panelAction(w, S1));
        assert.equal(w.mounts.length, 1);
        assert.deepEqual([w.mounts[0].opts.stash, w.mounts[0].opts.start, w.mounts[0].opts.prefill ?? null], [S1, 'payee', null]);
    });
    // Block new nominations (CEO request 2026-11-28, spec 3.1): the row menu item opens the panel on its review.
    test('the row menu\'s Stop new nominations item carries data-form="nominations" and mounts the panel in that row on it', async () => {
        const w = world({ active: S1, rows: [crow(S1, 'validator', chain())] });
        await w.mount();
        const item = w.card(S1).querySelector('.stashes-menu [data-item="nominations"]');
        assert.ok(item, 'the menu item');
        assert.equal(txt(item), 'Stop new nominations');
        assert.equal(item.getAttribute('data-form'), 'nominations');
        assert.equal(item.getAttribute('href'), `/validate/${S1}#validate-manage-title`);
        const ev = await w.press(item);
        assert.equal(ev.defaultPrevented, true);
        assert.equal(w.mounts.length, 1);
        assert.ok(w.card(S1).contains(w.mounts[0].slot));
        assert.deepEqual([w.mounts[0].opts.stash, w.mounts[0].opts.start], [S1, 'nominations']);
    });
    test('a stopped validator row: the item reads Accept new nominations', async () => {
        const w = world({ active: S1, rows: [crow(S1, 'validator', chain({ blocked: true }))] });
        await w.mount();
        assert.equal(txt(w.card(S1).querySelector('.stashes-menu [data-item="nominations"]')), 'Accept new nominations');
    });
    test('the real manage panel (no spy) is what mounts in the row', async () => {
        const w = world({ active: S2, realMount: true });
        await w.mount();
        await w.press(panelAction(w, S2));
        await settle(60);
        const box = w.card(S2).querySelector('.validate-manage');
        assert.ok(box, 'lib/validator-manage-view.js drew its section inside the row');
        assert.match(txt(box), /Manage this validator/);
    });
    test('without manage deps (an older caller) the link is left to the router: nothing is prevented', async () => {
        const w = world({ active: S2, d: { manageDeps: undefined } });
        await w.mount();
        const ev = await w.press(panelAction(w, S2));
        assert.equal(ev.defaultPrevented, false);
        assert.deepEqual(w.mounts, []);
    });
});

describe('S12 wiring: lib/stashes-actions.js and lib/wallet-intent.js', () => {
    test('stashActionOf reads the action, the intent, the form, the shortfall and the row\'s stash', async () => {
        const w = world({ active: S2 });
        await w.mount();
        assert.deepEqual(stashActionOf(panelAction(w, S2)), { id: 'bond-more', intent: null, form: 'bondExtra', prefill: String(10n * PDEX), route: `/validate/${S2}#validate-manage-title`, stash: S2 });
        assert.equal(stashActionOf(w.card(S1)), null, 'an element with neither intent nor form is not an action');
    });
    test('handleStashAction ignores an intent it does not know (the link is left alone)', () => {
        const calls = [];
        const el = { getAttribute: (k) => ({ 'data-intent': 'send', href: '/x' })[k] ?? null, closest: (s) => (s.includes('data-intent') ? el : null) };
        const ev = { target: el, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
        assert.equal(handleStashAction(ev, { intent: (i) => calls.push(i), manage: () => calls.push('m') }), false);
        assert.equal(ev.defaultPrevented, false);
        assert.deepEqual(calls, []);
    });
    test('runWalletIntent opens the editor, the card on Rewards, Pay Out or Unstake, only from a live button', () => {
        const run = (intent, buttons) => {
            const out = [];
            const done = runWalletIntent(intent, { button: (id) => (id in buttons ? buttons[id] : null), openStake: (o) => out.push(['stake', o]), openPayout: () => out.push(['payout']), openUnstake: () => out.push(['unstake']) });
            return { done, out };
        };
        const live = { 'wallet-act-stake': { disabled: false }, 'wallet-act-payout': { disabled: false }, 'wallet-act-unstake': { disabled: false } };
        assert.deepEqual(run({ kind: 'validators' }, live).out, [['stake', { intent: 'validators' }]]);
        assert.deepEqual(run({ kind: 'validators', add: S1 }, live).out, [['stake', { intent: 'validators', add: S1 }]]);
        assert.deepEqual(run({ kind: 'rewards' }, live).out, [['stake', { intent: 'rewards' }]]);
        assert.deepEqual(run({ kind: 'payout' }, live).out, [['payout']]);
        assert.deepEqual(run({ kind: 'unstake' }, live).out, [['unstake']]);
        assert.deepEqual(run({ kind: 'validators' }, { 'wallet-act-stake': { disabled: true } }).out, [], 'a blocked action bar opens nothing');
        assert.deepEqual(run({ kind: 'payout' }, {}).out, [], 'a view-only dashboard has no button');
        assert.equal(run('stake', live).done, false, 'a string intent is left to the existing code');
        assert.deepEqual(WALLET_INTENTS, ['validators', 'rewards', 'payout', 'unstake']);
    });
});

describe('S12 wiring: script.js carries the intent to My Account once', () => {
    test('openWalletIntent arms the intent and goes to /stake; the stake branch hands it over and clears the armed one', () => {
        const navs = [];
        const make = new Function('navigateTo', `let armedWalletIntent = null;\n${bodyOf(SCRIPT, 'openWalletIntent')}\nreturn { open: openWalletIntent, armed: () => armedWalletIntent };`);
        const h = make((r) => navs.push(r));
        h.open({ kind: 'validators' });
        assert.deepEqual(navs, ['stake']);
        assert.deepEqual(h.armed(), { kind: 'validators' });
        const routeTo = bodyOf(SCRIPT, 'routeTo');
        const at = routeTo.indexOf("target === 'stake'");
        const branch = routeTo.slice(at, routeTo.indexOf('} else if', at));
        assert.match(branch, /walletEntryIntent = 'stake';\s*if \(armedWalletIntent\) \{ walletEntryIntent = armedWalletIntent; armedWalletIntent = null; \}/);
    });
    test('maybeRunWalletEntryIntent runs an object intent once through runWalletIntent; a repaint does not run it again', () => {
        const opened = [];
        const doc = { getElementById: (id) => (id === 'wallet-act-stake' ? { disabled: false } : null), querySelector: () => null };
        const make = new Function('document', 'openStakeModal', 'openPayoutModal', 'openUnstakeModal', 'runWalletIntent', 'initial',
            `let walletEntryIntent = initial;\n${bodyOf(SCRIPT, 'maybeRunWalletEntryIntent')}\nreturn { run: maybeRunWalletEntryIntent, armed: () => walletEntryIntent };`);
        const h = make(doc, (o) => opened.push(o), () => opened.push('payout'), () => opened.push('unstake'), runWalletIntent, { kind: 'validators' });
        h.run(); h.run();
        assert.deepEqual(opened, [{ intent: 'validators' }]);
        assert.equal(h.armed(), null);
    });
    test('the stashes deps give the page openIntent and the manage deps the hub uses', () => {
        const deps = bodyOf(SCRIPT, 'stashesDeps');
        assert.match(deps, /openIntent: \(i\) => openWalletIntent\(i\)/);
        assert.match(deps, /manageDeps: \(\) => validateSetupDeps\(false\)/);
    });
});

describe('S12 wiring: the rows still render the same links (no regression in what is drawn)', () => {
    test('every fixing action on the page is still one .ui-action link with its route', async () => {
        const w = world({ active: S2, rows: ROWS() });
        await w.mount();
        const a = panelAction(w, S2);
        assert.equal(a.tagName, 'A');
        assert.equal(a.getAttribute('href'), `/validate/${S2}#validate-manage-title`);
        assert.equal(a.getAttribute('data-spa-link'), 'true');
    });
});

describe('S12 review: the stashes-row-bond-more preview scene is consistent', () => {
    test('the Bond more panel says 90 PDEX bonded, as the row it was opened from does', async () => {
        const w = await (await import('../tools/preview-scenes.mjs')).sceneWorld('s12', 'stashes-row-bond-more');
        const panel = w.q('[data-stashes-manage]');
        assert.ok(panel, 'the manage panel is open');
        const t = panel.textContent.replace(/\s+/g, ' ');
        assert.match(t, /Bonded: 90 PDEX\./, 'the panel and the row agree');
        const bonded = w.qa('.stashes-card.is-active .stashes-bonded[data-fact="bonded"]').map(f => f.textContent.replace(/\s+/g, ' ')).join(' | ');
        assert.match(bonded, /Bonded 90 PDEX/, 'the row says 90 PDEX');
    });
});
