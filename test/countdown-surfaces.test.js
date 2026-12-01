// Unstaking countdown on the three surfaces that had only a total (cto-team/plans/2026-11-29-unstaking-countdown.md,
// section 5, T6 and T9 for the popup, My stashes and the validator manage panel): the Unstake popup
// (lib/unstake-popup.js, used by script.js refreshWithdrawableUnbonded), the My stashes row (lib/stashes.js and
// lib/stashes-view.js) and the manage panel (lib/validator-manage-view.js, coarse basis: days only). The same rule as
// the locks: display only; a button comes only from a chain read; no countdown inside a live region. Made-up addresses.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { encodeAddress } from '@polkadot/util-crypto';
import { readUnstakeChunks, unstakePopupView } from '../lib/unstake-popup.js';
import { createCountdownTick } from '../lib/countdown-tick.js';
import { stashRowModel } from '../lib/stashes.js';
import { mountStashesPage } from '../lib/stashes-view.js';
import { escapeHtml } from '../lib/html-escape.js';
import { manageWorld, settle, actionsOf, frozenText, STASH } from './helpers/wp3-world.js';

const PDEX = 10n ** 12n;
const MIN = 60000, H = 60 * MIN, DAY = 24 * H;
const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
const addr = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
const ME = addr(71);
const fig = (v) => (BigInt(v) / PDEX).toString();

// A fake document and the tick on a fake clock.
function page(html = '') {
    const w = new Window({ url: 'https://explorer.test/' });
    w.document.body.innerHTML = html;
    let t = NOW, seq = 0;
    const live = new Map();
    const tick = createCountdownTick({ doc: w.document, now: () => t, visible: () => true, setEvery: (f, ms) => { const id = ++seq; live.set(id, f); return id; }, clearEvery: (id) => live.delete(id) });
    const run = (n, step = MIN) => { for (let i = 0; i < n; i++) { t += step; for (const f of [...live.values()]) f(); } };
    return { w, doc: w.document, tick, live, run, at: (ms) => { t = ms; } };
}
function liveTexts(root) {
    const own = (el) => { const c = el.cloneNode(true); for (const off of c.querySelectorAll('[aria-live="off"]')) off.remove(); return text(c); };
    return Array.from(root.querySelectorAll('[aria-live], [role="status"], [role="alert"]')).filter(e => e.getAttribute('aria-live') !== 'off').map(own);
}

// ── the Unstake popup ──
// The chain as script.js reads it at open: Bonded, Ledger, CurrentEra, ActiveEra (index and start), and the constants.
function popupApi({ chunks, current = 500, active = 500, start = NOW, calls = [] }) {
    const n = (v) => ({ toNumber: () => Number(v), toString: () => String(v) });
    const opt = (v) => ({ isSome: v != null, unwrap: () => v });
    return {
        consts: { staking: { sessionsPerEra: n(6) }, babe: { epochDuration: n(1200), expectedBlockTime: n(12000) } },
        query: { staking: {
            bonded: async (a) => { calls.push('bonded'); return opt(null); },
            ledger: async (c) => { calls.push('ledger'); return opt({ unlocking: chunks.map(c => ({ value: n(c.value), era: n(c.era) })) }); },
            currentEra: async () => { calls.push('currentEra'); return opt(current == null ? null : n(current)); },
            activeEra: async () => { calls.push('activeEra'); return opt({ index: n(active), start: opt(start == null ? null : n(start)) }); }
        } }
    };
}

describe('the Unstake popup: one read at open, the chunk list, the button only from the read', () => {
    test('the read: the controller, the chunks, CurrentEra, ActiveEra and its start, eraMs from the constants; one read of each', async () => {
        const calls = [];
        const r = await readUnstakeChunks(popupApi({ chunks: [{ value: 100n * PDEX, era: 503 }], calls }), ME);
        assert.deepEqual(r, { controller: ME, chunks: [{ value: String(100n * PDEX), era: 503 }], currentEra: 500, activeEra: 500, activeEraStart: NOW, eraMs: DAY });
        assert.deepEqual(calls.sort(), ['activeEra', 'bonded', 'currentEra', 'ledger']);
    });
    test('two pending chunks: the CD-20 lines and the CD-12 total, no withdraw button', async () => {
        const r = await readUnstakeChunks(popupApi({ chunks: [{ value: 100n * PDEX, era: 503 }, { value: 50n * PDEX, era: 501 }] }), ME);
        const v = unstakePopupView(r, { now: NOW, fig });
        assert.equal(v.showWithdraw, false);
        assert.equal(v.withdrawable, '0');
        const p = page(`<div id="list">${v.listHtml}</div>`);
        assert.deepEqual(Array.from(p.doc.querySelectorAll('.cd-block')).map(text), [`50 PDEX: Ready in about 1 day (${day(NOW + DAY)})`, `100 PDEX: Ready in about 3 days (${day(NOW + 3 * DAY)})`, `All 150 PDEX: in about 3 days (${day(NOW + 3 * DAY)}).`]);
    });
    test('T6 popup: ticks past the eta give the waiting words and no button; the read that says withdrawable shows it', async () => {
        const r = await readUnstakeChunks(popupApi({ chunks: [{ value: 100n * PDEX, era: 501 }] }), ME);
        const v = unstakePopupView(r, { now: NOW, fig });
        const p = page(`<div id="m"><div id="list">${v.listHtml}</div><button id="submit-withdraw-tx-btn" style="display:none"></button></div>`);
        p.tick.touch();
        p.run(3 * 24 * 60);
        assert.equal(text(p.doc.querySelector('.cd-block')), '100 PDEX: Any moment now: waiting for the next era');
        assert.equal(p.doc.querySelectorAll('button').length, 1);
        assert.equal(p.doc.getElementById('submit-withdraw-tx-btn').style.display, 'none', 'the tick shows no button');
        const later = unstakePopupView(await readUnstakeChunks(popupApi({ chunks: [{ value: 100n * PDEX, era: 501 }], current: 501, active: 501 }), ME), { now: NOW + 2 * DAY, fig });
        assert.deepEqual([later.showWithdraw, later.withdrawable, later.listHtml], [true, String(100n * PDEX), '']);
    });
    test('no ActiveEra start: the coarse basis (days, CD-03 in the last era); no ledger: null', async () => {
        const v = unstakePopupView(await readUnstakeChunks(popupApi({ chunks: [{ value: 100n * PDEX, era: 501 }], start: null }), ME), { now: NOW, fig });
        assert.match(v.listHtml, /100 PDEX: Ready within about a day/);
        const none = popupApi({ chunks: [] });
        none.query.staking.ledger = async () => ({ isSome: false });
        assert.equal(await readUnstakeChunks(none, ME), null);
    });
});

// ── My stashes ──
const chain = (over = {}) => ({ bonded: String(500n * PDEX), unlocking: '0', validatorEntry: false, commission: null, blocked: false, nominatorEntry: false,
    targets: [], payee: { kind: 'staked', account: '' }, payeeRead: true, nextKeys: null, inSession: false, ...over });
const row = (ch) => ({ stash: ME, account: ME, via: 'own', controller: ME, failed: false, multisig: false, kind: 'inactive', chain: ch });
const ERA = { active: 500, current: 500, start: NOW - 6 * H, eraMs: DAY };

describe('My stashes: the unlocking fact counts down (CD-21)', () => {
    test('with the era read: "{x} PDEX unlocking, next ready in about {left} ({date})", the soonest pending chunk', () => {
        const m = stashRowModel(row(chain({ unlocking: String(8n * PDEX), chunks: [{ value: String(5n * PDEX), era: 504 }, { value: String(3n * PDEX), era: 502 }] })), { active: ME, era: ERA, now: NOW });
        const f = m.facts.find(x => x.id === 'unlocking');
        assert.equal(f.value, `8 PDEX unlocking, next ready in about 1 day 18 hours (${day(NOW + 42 * H)})`);
        assert.equal(f.pending.length, 2, 'the chunks for the expanded lines');
        assert.equal(f.cd.form, 'next');
    });
    test('without the era read, or with every chunk ready: MS-08b as before', () => {
        const ch = chain({ unlocking: String(8n * PDEX), chunks: [{ value: String(8n * PDEX), era: 504 }] });
        assert.equal(stashRowModel(row(ch), { active: ME }).facts.find(x => x.id === 'unlocking').value, '8 PDEX unlocking');
        const ready = chain({ unlocking: String(8n * PDEX), chunks: [{ value: String(8n * PDEX), era: 499 }] });
        assert.equal(stashRowModel(row(ready), { active: ME, era: ERA, now: NOW }).facts.find(x => x.id === 'unlocking').value, '8 PDEX unlocking');
    });
    test('the page: the countdown is aria-live="off" inside the polite #stashes-list; two chunks list CD-20 lines; ticks announce nothing', async () => {
        const p = page('<div id="validate-root"></div>');
        const el = p.doc.getElementById('validate-root');
        const ch = chain({ unlocking: String(8n * PDEX), chunks: [{ value: String(5n * PDEX), era: 504 }, { value: String(3n * PDEX), era: 502 }] });
        const d = {
            account: { status: 'connected', address: ME, source: 'talisman' }, getActive: () => ({ status: 'connected', address: ME, source: 'talisman' }), isSame: (a, b) => a === b, esc: escapeHtml,
            shortAddr: (a) => a.slice(0, 6), helpIcon: () => '', search: '', replaceShow: () => {}, getAccounts: async () => [{ address: ME, name: 'Alpha', source: 'talisman' }],
            refreshAccounts: async () => [], waitApi: async () => ({ fake: true }),
            readChain: async () => ({ rows: [row(ch)], era: { active: 500, current: 500, start: ERA.start }, consts: { historyDepth: 84, sessionsPerEra: 6, bondingDuration: 28, eraMs: DAY } }),
            readQuota: async () => 16, readMinStake: async () => String(10n * PDEX), readFree: async () => ({}),
            fetchJson: async (url) => { if (/staking-rewards/.test(url)) return { unclaimed: [], unclaimedComputing: false, summary: { unclaimedTotal: 0 } }; if (/proxied/.test(url)) return { stashes: [] }; throw new Error('unexpected ' + url); },
            isMultisig: () => false, select: () => {}, navigate: () => {}, copy: () => {}, onActiveChange: () => () => {},
            setTimer: (f) => setTimeout(f, 0), clearTimer: (t) => clearTimeout(t), now: () => NOW, touch: p.tick.touch
        };
        mountStashesPage(el, d);
        for (let i = 0; i < 40; i++) await new Promise(r => setTimeout(r, 0));
        const list = p.doc.getElementById('stashes-list');
        assert.equal(list.getAttribute('aria-live'), 'polite');
        const cd = list.querySelector('[data-cd-form="next"]');
        assert.ok(cd, 'the CD-21 countdown');
        assert.equal(cd.getAttribute('aria-live'), 'off');
        assert.equal(text(cd), `8 PDEX unlocking, next ready in about 1 day 18 hours (${day(NOW + 42 * H)})`);
        const lines = Array.from(list.querySelectorAll('.stashes-chunks .cd-block')).map(text);
        assert.deepEqual(lines, [`3 PDEX: Ready in about 1 day 18 hours (${day(NOW + 42 * H)})`, `5 PDEX: Ready in about 3 days 18 hours (${day(NOW + 90 * H)})`, `All 8 PDEX: in about 3 days 18 hours (${day(NOW + 90 * H)}).`]);
        assert.equal(list.querySelector('.stashes-chunks').closest('[aria-live="off"]') != null, true, 'the lines are quiet too');
        assert.equal(p.live.size, 1, 'the view touched the tick');
        const before = liveTexts(p.doc);
        p.run(120);
        assert.notEqual(text(cd), `8 PDEX unlocking, next ready in about 1 day 18 hours (${day(NOW + 42 * H)})`, 'the tick moved the words');
        assert.deepEqual(liveTexts(p.doc), before, 'no announcement: the polite list changed only inside aria-live="off"');
    });
});

// ── the validator manage panel ──
const ledger = (unlocking, active = 400n * PDEX) => ({ api: { ledger: { controller: STASH, stash: STASH, active, total: active + unlocking.reduce((n, u) => n + u.value, 0n), unlocking } } });
describe('the manage panel: a CD-20 list on the coarse basis (days only)', () => {
    test('the paragraph after "Unbonding: 100 PDEX.", days only; CD-03 in the last era; the total when the etas differ; a plain <p>', async () => {
        const x = await manageWorld({ ...ledger([{ value: 100n * PDEX, era: 520 }, { value: 50n * PDEX, era: 501 }]), now: () => NOW });
        const note = x.el.querySelector('p.validate-unbonding');
        assert.ok(note, 'the new paragraph');
        assert.equal(note.getAttribute('aria-live'), null);
        assert.equal(note.previousElementSibling && text(note.previousElementSibling).endsWith('Unbonding: 150 PDEX.'), true);
        assert.deepEqual(Array.from(note.querySelectorAll('.cd-block')).map(text), [`50 PDEX: Ready within about a day (${day(NOW + DAY)})`, `100 PDEX: Ready in about 20 days (${day(NOW + 20 * DAY)})`, `All 150 PDEX: in about 20 days (${day(NOW + 20 * DAY)}).`]);
        assert.doesNotMatch(text(note), /hour|minute/);
    });
    test('review fix: inside the polite #stashes-list every manage countdown sits under aria-live="off", nearer than any live region', async () => {
        const x = await manageWorld({ ...ledger([{ value: 100n * PDEX, era: 520 }, { value: 50n * PDEX, era: 501 }]), now: () => NOW,
            slot: (p) => { const list = p.el.ownerDocument.createElement('div'); list.id = 'stashes-list'; list.setAttribute('aria-live', 'polite'); p.el.appendChild(list); const m = p.el.ownerDocument.createElement('div'); m.setAttribute('data-stashes-manage', ''); list.appendChild(m); return m; } });
        const etas = Array.from(x.el.querySelectorAll('[data-cd-eta]'));
        assert.ok(etas.length >= 3, 'the panel drew its countdowns');
        for (const e of etas) {
            const near = e.closest('[aria-live]');
            assert.ok(near && near.getAttribute('aria-live') === 'off', 'the nearest live setting above a countdown is off: ' + text(e));
        }
        assert.ok(x.el.closest('#stashes-list'), 'the panel really is inside the polite list');
    });
    test('T6 and T9 manage: ticks past every eta change the words only: the same actions, no live region moved', async () => {
        let touched = 0;
        const x = await manageWorld({ ...ledger([{ value: 100n * PDEX, era: 501 }]), now: () => NOW, touch: () => { touched++; } });
        assert.ok(touched > 0, 'the panel touches the shared tick after it draws');
        // The panel lives in its own window; a tick is pointed at it.
        const tick = createCountdownTick({ doc: x.el.ownerDocument, now: () => NOW + 3 * DAY, visible: () => true, setEvery: (f) => { tick._f = f; return 1; }, clearEvery: () => {} });
        tick.touch();
        const acts = actionsOf(x.el), before = liveTexts(x.el);
        for (let i = 0; i < 50; i++) tick._f();
        assert.equal(text(x.el.querySelector('p.validate-unbonding .cd-block')), '100 PDEX: Any moment now: waiting for the next era');
        assert.deepEqual(actionsOf(x.el), acts, 'the actions list is unchanged by ticks');
        assert.deepEqual(liveTexts(x.el), before);
        await settle();
    });
    test('the frozen state man-unbonding reads the new paragraph (a whole number of days on the fixed world clock)', async () => {
        const x = await manageWorld(ledger([{ value: 100n * PDEX, era: 520 }]));
        assert.equal(frozenText(x.el), 'Manage this validator Bonded: 400 PDEX. Commission: 5%. Rewards: added to the bond. Unbonding: 100 PDEX. 100 PDEX: Ready in about 20 days (2026-12-19) Change commission Stop new nominations Rotate keys Bond more Change where rewards go Rebond Stop validating Unbond or withdraw Identity and proxies Add a staking proxy');
    });
});
