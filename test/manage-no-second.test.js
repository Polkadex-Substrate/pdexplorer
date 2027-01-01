// Manage this validator: "Bond more" and "Rebond" add up when they are sent twice, so both ask the memory of Send, Stake and
// Unstake first (lib/validator-manage-view.js over lib/open-result-view.js). The real panel, memory, checks and words; the
// chain and the wallet are fakes. Nothing is sent.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { encodeAddress } from '@polkadot/util-crypto';
import { mountValidatorManage } from '../lib/validator-manage-view.js';
import { createOpenResults } from '../lib/open-result.js';
import { createOpenStore } from '../lib/open-result-store.js';
import { createOpenNotes } from '../lib/open-result-view.js';
import { ACCOUNT_CHANGED_TEXT, CHECK_LATE_TEXT, SIGN_THREW_TEXT } from '../lib/sign-wait.js';
import { normalizeMultisig } from '../lib/multisig.js';
import { escapeHtml } from '../lib/html-escape.js';
import { fakeManageApi } from './helpers/manage-fake-chain.js';
import { world, closeWorlds, defer, ME as PAGE_ME } from './helpers/dialog-world.js';
import { bodyOf, readRepo } from './helpers/source.js';

const SCRIPT = readRepo('script.js', import.meta.url);
const who = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
const ME = who(7), PROXY = who(125), PDEX = 10n ** 12n, HASH = '0x' + 'ab'.repeat(32), CHAIN = '0x' + '01'.repeat(32);
const MS = normalizeMultisig({ signers: [who(141), who(142), who(143)], threshold: 2, name: 'Validator stash' });
const KEYS = { grandpa: '0x' + '11'.repeat(32), babe: '0x' + '22'.repeat(32), im_online: '0x' + '33'.repeat(32), authority_discovery: '0x' + '44'.repeat(32), mixnet: '0x' + '55'.repeat(32), beefy: '0x02' + '66'.repeat(32) };
const num = (n) => ({ toString: () => String(n), toNumber: () => Number(n), toBigInt: () => BigInt(n) });
const some = (v) => ({ isSome: true, isNone: false, unwrap: () => v });
const signed = { isSigned: true, nonce: num(7), hash: HASH, era: { isMortalEra: true, asMortalEra: { period: num(32), phase: num(0), birth: () => num(992), death: () => num(1024) } } };
const PARAMS = { specVersion: 393, minCommission: 0, medianCommission: 50_000_000, epochDuration: 1200, blockTimeMs: 12000, activeEra: 1210, currentEra: 1210, sessionsPerEra: 6 };
const MODEL = { state: 'active', rows: [], era: { active: 1210, current: 1210, endsIn: 3600 }, session: { index: 3000, progress: 0.5, nextIn: 3600 } };
const KINDS = [['bondExtra', 'Stake', 'stake'], ['rebond', 'Stake again', 'Stake again']];
const wins = [], pages = [];
afterEach(async () => { for (const w of wins.splice(0)) await w.happyDOM.close(); for (const w of pages.splice(0)) for (const x of w.trackers) x.stopWaiting(); await closeWorlds(); });
// Waits for a state, however slow the machine is.
async function until(ok, what) { for (let i = 0; i < 3000; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 5)); } assert.fail('never came: ' + what); }
const memory = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } }; };

// The panel of one visit. as: who is connected, 'stash', 'multisig' or 'proxy'. storage: what a reload leaves.
async function setup({ as = 'stash', storage = memory(), ask = true, doc = null, over = {} } = {}) {
    if (!doc) { const win = new Window({ url: 'http://localhost/validate' }); wins.push(win); doc = win.document; }
    const el = doc.createElement('div'); doc.body.appendChild(el);
    const stash = as === 'multisig' ? MS.address : ME, signer = as === 'proxy' ? PROXY : stash;
    const c = { height: 1000, nonce: 7, reads: 0, gate: null, active: 48_000n, chain: 0, broken: false, revision: 'r1', node: {}, page: 1, asked: [] };
    const api = fakeManageApi(stash, KEYS);
    api.query.staking.ledger = async () => { c.chain++; if (c.chainGate) await c.chainGate.promise; if (c.broken) throw new Error('no answer'); return some({ stash, total: num(48_500n * PDEX), active: num(c.active * PDEX), unlocking: [{ value: num(500n * PDEX), era: num(1230) }] }); };
    api.query.multisig = { multisigs: Object.assign(async () => ({ isNone: true }), { entries: async () => [] }) };
    if (as === 'proxy') api.query.proxy.proxies = async () => [[{ delegate: PROXY, proxyType: { toString: () => 'Staking' }, delay: num(0) }], num(0)];
    const open = createOpenResults({ height: () => c.height, read: async () => { c.reads++; if (c.gate) await c.gate.promise; return { height: c.height, nonce: c.nonce }; },
        store: createOpenStore({ storage: () => storage, genesis: () => CHAIN }) });
    const notes = createOpenNotes({ doc, results: open, revision: () => c.revision, node: () => c.node, page: () => c.page, refresh: async () => false });   // the wallet page is not loaded here
    const submits = [];
    const d = { account: { status: 'connected', address: signer }, getApi: () => api, isMultisig: (a) => a === MS.address, findMultisig: (a) => (a === MS.address ? MS : null), fetchJson: async () => PARAMS,
        esc: escapeHtml, shortAddr: (a) => a.slice(0, 8), isAddress: () => true, isSame: (a, b) => a === b, revision: () => c.revision, submit: (o) => { submits.push(o); }, apiWaitMs: 50,
        ...(ask ? { openPress: (o) => { c.asked.push(o); return (c.pressed = notes.press(o)); } } : {}), ...over };
    await mountValidatorManage(el, d, { stash, model: MODEL });
    const q = (s) => el.querySelector(s), press = (a) => { const b = q(`[data-manage-action="${a}"]`); assert.ok(b, 'no button ' + a); b.focus(); b.click(); return b; };
    const line = () => q('#validate-manage-sign-msg');
    const t = { c, el, doc, open, notes, submits, q, press, line, stash, signer, api, d,
        // To the review of an amount. As a person does it: the menu, the form, the amount, Review.
        review: async (kind, amount = '100') => {
            press(kind); await until(() => q('#validate-manage-amount'), 'the form');
            const f = q('#validate-manage-amount'); f.value = amount; f.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true }));
            press('review'); await until(() => q('[data-manage-action="sign"]'), 'the review');
        },
        sign: async (kind, amount) => { await t.review(kind, amount); return press('sign'); },
        // What submitSignedTx does with an attempt (script.js): its callbacks, wrapped; then the hand over.
        hand: async (o = submits.at(-1)) => { const x = o.once ? o.once.wrap({ onStage: o.onStage, onMultisigEnd: o.onMultisigEnd }) : o; if (x.beforeBroadcast) await x.beforeBroadcast(signed); return x; },
        // An earlier one of a dialog of the wallet page.
        earlier: async (action, amount = '50') => { const x = open.attempt({ group: 'ledger', address: signer, what: { action, amount } }).wrap({}); await x.beforeBroadcast(signed); return x; },
        refused: () => until(() => line() && /Nothing was signed now/.test(line().textContent), 'the refusal') };
    return t;
}

describe('held back', () => {
    for (const [kind, own] of KINDS) for (const [before, said] of [['Stake', 'stake'], ['Unstake', 'unstake'], ['Stake again', 'Stake again']]) {
        test(`${kind} while an earlier ${before} has no known result: a note with the way to look, nothing signed`, async () => {
            const t = await setup(); await t.earlier(before); const b = await t.sign(kind); await t.refused();
            assert.equal(t.submits.length, 0);
            assert.match(t.line().textContent, new RegExp(`An earlier ${said} of 50 PDEX, sent at \\d\\d:\\d\\d, has no known result yet\\. It can still go through\\. This can take until block 1,024`));
            assert.deepEqual([t.line().getAttribute('data-state'), t.line().getAttribute('aria-live')], ['note', 'polite'], 'a note, not an error');
            assert.ok(t.line().querySelector('.bx-info-circle[aria-hidden="true"]'), 'an icon, not only a colour');
            const a = t.line().querySelector('a');
            assert.deepEqual([a.getAttribute('href'), a.target, a.rel, a.textContent, a.getAttribute('aria-label')], [`/account/${ME}?tab=events`, '_blank', 'noopener', 'Show my account\'s events', 'Show my account\'s events (opens in a new tab)']);
            await until(() => !b.disabled, 'the button is free'); assert.deepEqual([b.textContent, b.hasAttribute('aria-busy'), t.doc.activeElement === b], ['Sign and submit', false, true]);
            t.press('back'); assert.equal(t.q('#validate-manage-amount').value, '100', 'what was typed stays');
            assert.deepEqual([t.c.asked[0].group, t.c.asked[0].address, t.c.asked[0].what], ['ledger', ME, { action: own, amount: '100' }]);
        });
    }
    for (const [kind, action] of KINDS) {
        test(`${kind}: by itself, and it holds back Stake, Unstake and Stake again; free again once its result is known`, async () => {
            const t = await setup(); await t.sign(kind, '100.000000000001'); await until(() => t.submits.length === 1, 'signed');
            assert.equal(t.c.reads, 0, 'nothing earlier: no chain read');
            const x = await t.hand(); assert.deepEqual(t.open.list('ledger').entries().map(e => [e.address, e.what, e.kind]), [[ME, { action, amount: '100.000000000001' }, 'sent']]);
            t.press('sign'); await t.refused(); assert.equal(t.submits.length, 1);
            for (const other of ['Stake', 'Unstake', 'Stake again']) assert.equal(await t.notes.press({ group: 'ledger', address: ME, what: { action: other, amount: '1' } }), null, other);
            x.onStage('finalized', {}); t.press('sign'); await until(() => t.submits.length === 2, 'signed again'); assert.equal(t.line().textContent, '');
        });
        test(`${kind}: after a reload`, async () => {
            const storage = memory(), t = await setup({ storage }); await t.sign(kind); await until(() => t.submits.length === 1, 'signed'); await t.hand();
            const u = await setup({ storage }); await u.sign(kind, '5'); await u.refused();
            assert.equal(u.submits.length, 0); assert.match(u.line().textContent, /of 100 PDEX, sent at/);
        });
        test(`${kind}: two requests open at once, the second one is not handed over`, async () => {
            const t = await setup(); await t.sign(kind); await until(() => t.submits.length === 1, 'the first'); t.press('sign'); await until(() => t.submits.length === 2, 'the second');
            await t.hand(t.submits[0]); await assert.rejects(t.hand(t.submits[1]), /handed to the network a moment ago\. This one was not sent/);
        });
    }
});

describe('not asked', () => {
    test('commission, nominations, rewards, stop: the request goes out in the same turn, without an attempt', async () => {
        for (const kind of ['commission', 'nominations', 'payee', 'chill']) {
            const t = await setup(); await t.earlier('Stake'); t.press(kind);
            if (kind === 'commission' || kind === 'payee') {
                await until(() => t.q('[data-manage-action="review"]'), 'the form');
                if (kind === 'commission') { const f = t.q('#validate-manage-commission'); f.value = '7'; f.dispatchEvent(new t.doc.defaultView.Event('input', { bubbles: true })); }
                else { const r = t.q('input[value="stash"]'); r.checked = true; r.dispatchEvent(new t.doc.defaultView.Event('change', { bubbles: true })); }
                t.press('review');
            }
            await until(() => t.q('[data-manage-action="sign"]'), 'the review of ' + kind); t.press('sign');
            assert.deepEqual([t.submits.length, 'once' in t.submits[0], t.c.asked.length], [1, false, 0], kind);
        }
    });
    test('without the dependency both work as before', async () => {
        for (const [kind] of KINDS) { const t = await setup({ ask: false }); await t.sign(kind); assert.deepEqual([t.submits.length, 'once' in t.submits[0]], [1, false]); }
    });
    test('what is built and how it is asked for is the same with and without the memory', async () => {
        for (const [kind] of KINDS) {
            const told = [];
            for (const ask of [true, false]) {
                const t = await setup({ ask }); await t.sign(kind); await until(() => t.submits.length === 1, 'signed');
                const { once, button, buildTx, ...o } = t.submits[0]; told.push([JSON.stringify(o), (await buildTx(t.api)).toHex()]);
            }
            assert.deepEqual(told[0], told[1]);
        }
    });
});

describe('who signs', () => {
    test('a multisig stash: a recorded approval holds the next one back, with the way to the pending changes', async () => {
        const t = await setup({ as: 'multisig' }); await t.sign('bondExtra'); await until(() => t.submits.length === 1, 'the review opens');
        (await t.hand()).onMultisigEnd('approved', {}); await until(() => /Approval recorded/.test(t.el.textContent), 'the panel says so');
        assert.deepEqual(t.open.list('ledger').entries().filter(x => x.kind === 'proposal').map(x => [x.address, x.what.action]), [[MS.address, 'Stake']]);
    });
    test('a multisig stash: refused while an approval is recorded', async () => {
        const t = await setup({ as: 'multisig' }); t.open.attempt({ group: 'ledger', address: MS.address, what: { action: 'Stake', amount: '100' } }).wrap({}).onMultisigEnd('approved', {});
        await t.sign('rebond'); await t.refused();
        assert.equal(t.submits.length, 0); assert.match(t.line().textContent, /Your approval for the stake of 100 PDEX is recorded/);
        assert.equal(t.line().querySelector('a').getAttribute('href'), `/wallet/${MS.address}?tab=multisig`);
    });
    test('a proxy: the account is the one that signs', async () => {
        const t = await setup({ as: 'proxy' }); await t.sign('bondExtra'); await until(() => t.submits.length === 1, 'signed'); await t.hand();
        assert.deepEqual(t.open.list('ledger').entries().map(x => x.address), [PROXY]);
        t.press('sign'); await t.refused(); assert.equal(t.submits.length, 1); assert.equal(t.line().querySelector('a').getAttribute('href'), `/account/${PROXY}?tab=events`);
    });
});

describe('during the check', () => {
    const held = async () => { const t = await setup(); await t.earlier('Unstake'); t.c.gate = defer(); const b = await t.sign('bondExtra'); await until(() => t.c.reads === 1, 'the check'); return { t, b }; };
    test('the button is held and says what it does; a second press does nothing', async () => {
        const { t, b } = await held();
        assert.deepEqual([b.disabled, b.getAttribute('aria-busy'), b.textContent.trim()], [true, 'true', 'Checking…']);
        b.click(); t.c.gate.resolve(); await t.refused(); assert.deepEqual([t.c.reads, t.submits.length], [1, 0]);
    });
    for (const [name, act, after] of [
        ['Back', (t) => t.press('back'), (t) => t.q('#validate-manage-msg').textContent === ''],
        ['Back and Review again', async (t) => { t.press('back'); t.press('review'); await until(() => t.q('[data-manage-action="sign"]'), 'the review'); }, (t) => t.line().textContent === ''],
        ['another action', async (t) => { t.press('back'); t.press('cancel'); t.press('payee'); await until(() => t.q('fieldset'), 'the other form'); }, (t) => t.q('#validate-manage-msg').textContent === ''],
        ['the panel is gone', (t) => t.el.remove(), () => true],
        ['another page', (t) => { t.c.page = 2; }, (t) => t.line().textContent === ''],
        ['another wallet', (t) => { t.c.revision = 'r2'; }, (t) => t.line().textContent === ACCOUNT_CHANGED_TEXT && t.line().getAttribute('data-state') === 'note'],
        ['another node', (t) => { t.c.node = {}; }, (t) => t.line().textContent === CHECK_LATE_TEXT && t.line().getAttribute('data-state') === 'note']
    ]) test(name + ' stops it: nothing is signed', async () => {
        const { t } = await held(); let over = false; const pressed = t.c.pressed; await act(t); pressed.then(() => { over = true; }); t.c.gate.resolve();
        await until(() => over, 'the end of the check'); await until(() => after(t), 'the words after: ' + name);
        assert.deepEqual([t.submits.length, t.c.asked.length, await pressed], [0, 1, null]);
    });
    // In these the earlier one turns out to be over and did not go through, so only the stop keeps this press from signing.
    const over = async (t, pressed) => { t.c.height = 1024; t.c.gate.resolve(); assert.equal(await pressed, null, 'no attempt'); };
    test('the panel is gone, or Manage is read again and is at a new review: nothing is signed, also when nothing else holds it back', async () => {
        { const { t } = await held(); const pressed = t.c.pressed; t.el.remove(); await over(t, pressed); assert.equal(t.submits.length, 0); }
        const { t } = await held(), pressed = t.c.pressed; await mountValidatorManage(t.el, t.d, { stash: t.stash, model: MODEL }); await over(t, pressed); assert.equal(t.submits.length, 0);
    });
    test('the panel reads the chain again after a change that came through, and is at a new review: the old check signs nothing', async () => {
        const t = await setup(); await t.sign('bondExtra'); await until(() => t.submits.length === 1, 'the first'); await t.hand();
        t.press('back'); t.press('review'); await until(() => t.q('[data-manage-action="sign"]'), 'the review'); t.c.gate = defer(); t.press('sign'); await until(() => t.c.reads === 1, 'the check'); const pressed = t.c.pressed;
        await t.submits[0].onSuccess(); t.press('back'); const reads = t.c.chain; t.press('cancel'); await until(() => t.c.chain > reads && t.q('[data-manage-action="bondExtra"]'), 'the menu, read again');
        await t.review('bondExtra', '100'); await over(t, pressed); assert.deepEqual([t.submits.length, t.line().textContent], [1, '']);
    });
    test('the result of the one before comes during the check: its panel stays, and nothing is signed a second time', async () => {
        for (const settled of [true, false]) {
            const t = await setup(); await t.sign('bondExtra'); await until(() => t.submits.length === 1, 'the first'); const x = await t.hand();
            t.c.gate = defer(); t.press('sign'); await until(() => t.c.reads === 1, 'the check'); const pressed = t.c.pressed;
            await t.submits[0].onSuccess(); await until(() => t.q('[data-manage-action="done"]'), 'the result'); const shown = t.el.textContent;
            if (settled) x.onStage('finalized', {}); else t.c.nonce = 8;
            t.c.gate.resolve(); assert.equal(await pressed, null); await until(() => t.el.textContent === shown, 'the result is still there');
            assert.deepEqual([t.submits.length, t.q('#validate-manage-amount')], [1, null], settled ? 'settled' : 'the stake moved');
        }
    });
    test('a close while the chain is read again: what was read is not used, and the earlier one still holds the next press back', async () => {
        const t = await setup(); await t.earlier('Unstake'); await t.review('bondExtra'); t.c.nonce = 8; t.c.active = 47_950n; t.c.chainGate = defer(); const reads = t.c.chain; t.press('sign');
        await until(() => t.c.chain > reads, 'the chain is read again'); const pressed = t.c.pressed; t.press('back'); t.press('cancel'); t.c.chainGate.resolve(); assert.equal(await pressed, null);
        assert.equal(t.open.list('ledger').entries().length, 1, 'the person was not told, so it is not over'); t.press('bondExtra'); await until(() => t.q('#validate-manage-amount'), 'the form');
        assert.match(t.el.textContent, /Bonded: 48,000 PDEX/); assert.equal(t.submits.length, 0);
    });
    test('an unexpected error: it says so, the button is free, nothing is signed', async () => {
        const t = await setup({ over: { openPress: async () => { throw new Error('x'); } } }), said = console.error; console.error = () => {};
        try { const b = await t.sign('bondExtra'); await until(() => t.line().textContent === SIGN_THREW_TEXT, 'the words'); assert.deepEqual([t.submits.length, b.disabled, b.textContent], [0, false, 'Sign and submit']); } finally { console.error = said; }
    });
});

describe('the stake moved', () => {
    test('the chain is read again and the form shows the new amounts with what was typed; the next press signs', async () => {
        const t = await setup(); await t.earlier('Unstake'); await t.review('bondExtra'); t.c.nonce = 8; t.c.active = 47_950n; const reads = t.c.chain; t.press('sign');
        await until(() => t.q('#validate-manage-amount'), 'the form'); const m = t.q('#validate-manage-msg');
        assert.match(m.textContent, /An earlier unstake of 50 PDEX is settled.*The amounts here were read from the chain again\. Check them before you sign\. Nothing was signed now\./);
        assert.ok(t.c.chain > reads, 'the chain was read'); assert.deepEqual([t.submits.length, t.q('#validate-manage-amount').value, m.getAttribute('data-state'), m.querySelector('a')], [0, '100', 'note', null]);
        assert.match(t.el.textContent, /Bonded: 47,950 PDEX/);
        t.press('review'); await until(() => t.q('[data-manage-action="sign"]'), 'the review'); t.press('sign'); await until(() => t.submits.length === 1, 'signed');
    });
    test('a late result of the one before, once the form is back: the form and what was typed stay', async () => {
        const t = await setup(); await t.sign('bondExtra'); await until(() => t.submits.length === 1, 'the first'); await t.hand();
        t.c.nonce = 8; t.press('sign'); await until(() => t.q('#validate-manage-amount'), 'the form'); await t.submits[0].onSuccess();
        await until(() => /went through/.test(t.el.textContent), 'the line about it'); assert.equal(t.q('#validate-manage-amount').value, '100'); assert.equal(t.q('[data-manage-action="done"]'), null);
    });
    test('it could not be read again: OR-14b, nothing signed, also at the next press; once it can be read, the form', async () => {
        const t = await setup(); await t.earlier('Unstake'); await t.review('rebond'); t.c.nonce = 8; t.c.broken = true;
        for (let i = 0; i < 2; i++) { const b = t.press('sign'); await until(() => !b.disabled && /could not be read again/.test(t.line().textContent), 'the words'); assert.match(t.line().textContent, /Nothing can be signed until then\.$/); }
        t.c.broken = false; t.press('sign'); await until(() => t.q('#validate-manage-amount'), 'the form'); assert.equal(t.submits.length, 0);
    });
});

describe('the page', () => {
    test('with the real submitSignedTx: signed, handed over, and the next press is refused', async () => {
        const w = world(); pages.push(w); assert.equal(PAGE_ME, ME);
        const t = await setup({ doc: w.doc, over: { submit: (o) => w.run.submitSignedTx({ ...o, buildTx: () => w.tx }) } });
        await t.sign('bondExtra'); await until(() => w.signers.length === 1, 'the wallet'); await w.answer(); await until(() => w.signs.length === 1, 'the signature');
        let sent = false; w.signs[0].resolve({ ...signed, send: async () => { sent = true; return () => {}; } }); await until(() => sent, 'the network');
        assert.deepEqual(t.open.list('ledger').entries().map(x => x.what), [{ action: 'Stake', amount: '100' }]);
        assert.equal(await t.notes.press({ group: 'ledger', address: ME, what: { action: 'Unstake', amount: '5' } }), null, 'an Unstake is held back');
    });
    test('script.js gives Manage the question of the dialogs; a wallet page of this account is read again too while it is on screen', async () => {
        const body = bodyOf(SCRIPT, 'validateSetupDeps');
        for (const [data, own, page, want, asked, route = 'wallet'] of [[null, true, false, true, 0], [{ address: 'B' }, true, false, true, 0], [{ address: 'A' }, true, true, true, 1], [{ address: 'A' }, true, false, false, 1], [{ address: 'A' }, false, true, false, 1],
            [{ address: 'A' }, true, false, true, 0, 'validate/A'], [{ address: 'A' }, false, true, false, 0, 'validate/stashes']]) {
            let got = null, reads = 0;
            const names = { readRouteFromLocation: () => route, isWalletRoute: (r) => /^(wallet|stake)/.test(r), currentWalletData: data, isSameAddress: (a, b) => a === b, readStakeAgain: async () => { reads++; return page; }, openPress: (o) => { got = o; return 'attempt'; }, walletSession: { getActiveAccount: () => null } };
            const env = new Proxy(names, { has: (x, k) => typeof k === 'string', get: (x, k) => (k === Symbol.unscopables ? undefined : k in x ? x[k] : globalThis[k]) });
            const d = new Function('env', `with (env) { return (${body})(false); }`)(env);
            assert.equal(d.openPress({ group: 'ledger', refresh: async () => own }), 'attempt');
            assert.deepEqual([got.group, await got.refresh('A'), reads, got.form('A')], ['ledger', want, asked, !asked], 'form: only the amounts of Manage were read');
        }
    });
});
