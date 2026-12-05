// The live clock on its surfaces (cto-team/plans/2026-11-29-unstaking-countdown.md section 13, T26, T27 and T32): the
// real locks panel (lib/balance-locks-view.js), the Unstake popup view (lib/unstake-popup.js) and the My stashes page
// (lib/stashes-view.js) in happy-dom, driven by the real tick (lib/countdown-tick.js) on a fake clock. The rule under
// test: the clock is a second, visual reading of an eta already on the page. At zero it hides and the waiting words
// show; it never brings a button, a positive chip or a row, and it says nothing to a screen reader. Made-up addresses.
// Package 4 (section 14) moved T26 and T32: the clock and its when-line form one figure on a line of its own (hidden as a
// whole at zero), outside the chip, which is sr-only while the clock runs; the compact clock has no bar.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { encodeAddress } from '@polkadot/util-crypto';
import { describeAccountLocks } from '../lib/balance-locks.js';
import { mountBalanceLocks } from '../lib/balance-locks-view.js';
import { createCountdownTick } from '../lib/countdown-tick.js';
import { CD_COPY, countdownText, readCd } from '../lib/countdown-text.js';
import { unstakePopupView } from '../lib/unstake-popup.js';
import { mountStashesPage } from '../lib/stashes-view.js';
import { escapeHtml } from '../lib/html-escape.js';
import { manageWorld, frozenText, STASH } from './helpers/wp3-world.js';
import { readFileSync } from 'node:fs';
import { parseRules } from './helpers/css-rules.js';

const PDEX = 10n ** 12n;
const s = (v) => v.toString();
const S = 1000, MIN = 60000, H = 60 * MIN, DAY = 24 * H;
const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);
const BMS = 12000, PERIOD = 216000, TERM = 50400;
const ME = 'esm9mgCefMrQ2EbGGyMNXGAFA3vnRGDid7GheURpcFRTjyokX';
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
// What a screen reader reads: the text with every aria-hidden part left out.
const spoken = (el) => { if (!el) return ''; const c = el.cloneNode(true); for (const h of c.querySelectorAll('[aria-hidden="true"]')) h.remove(); return text(c); };
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)); };
const fig = (v) => (BigInt(v) / PDEX).toString();

function snap(over = {}) {
    return {
        address: ME, now: NOW, free: s(20_000n * PDEX), reserved: '0', frozen: '0', ed: s(PDEX),
        block: 1_000_000, blockMs: BMS, bondingDays: 28, eraMs: DAY, termDuration: TERM,
        locks: [], freezes: [], holds: [], reserves: [],
        staking: { bonded: false, total: '0', active: '0', unlocking: '0', chunks: [], currentEra: null, activeEra: null, activeEraStart: null, spans: 0, controller: null, stash: null },
        democracy: null, elections: null, identity: null, proxy: null, pallets: { vesting: false, ormlVesting: false }, ...over
    };
}
const model = (over, head = 41) => ({ address: ME, ...describeAccountLocks(snap(over)), freshness: { v: 1, chainHead: head } });
const bonded = (total, chunks, o = {}) => ({ bonded: true, total: s(total), active: s(total - chunks.reduce((a, c) => a + BigInt(c.value), 0n)), unlocking: '0', chunks,
    currentEra: 120, activeEra: 120, activeEraStart: NOW, spans: 0, controller: ME, stash: ME, ...o });
// One account with an unstaking chunk, an earlier democracy vote lock, a council candidacy and a council vote. `soon`:
// every eta within 200 s of NOW; otherwise days away.
function account({ soon = false, staking = {}, ...over } = {}) {
    const B = soon ? 20 * TERM - 10 : 20 * TERM - 7200;
    return model({
        block: B, holds: [{ id: 'Staking.Staking', amount: s(1_000n * PDEX) }], reserved: s(1_001n * PDEX),
        staking: bonded(1_000n * PDEX, [{ value: s(150n * PDEX), era: soon ? 121 : 124 }], { activeEraStart: soon ? NOW - DAY + 100 * S : NOW, ...staking }),
        locks: [{ id: 'democrac', amount: s(40n * PDEX), reasons: 'All' }, { id: 'phrelect', amount: s(9n * PDEX), reasons: 'All' }], frozen: s(40n * PDEX),
        democracy: { delegating: false, lockingPeriod: PERIOD, votes: [], referenda: {}, prior: { until: B + (soon ? 5 : 7200 * 3), amount: s(40n * PDEX) } },
        elections: { voter: { votes: 2, stake: s(9n * PDEX), deposit: '0' }, candidacy: { role: 'Candidate', deposit: s(PDEX) } }, ...over
    });
}

// The panel, the tick and one fake clock for both.
async function locks(models) {
    const w = new Window({ url: 'https://explorer.test/wallet' });
    const doc = w.document;
    doc.body.innerHTML = '<main><div id="slot"></div></main>';
    const el = doc.getElementById('slot');
    let t = NOW, seq = 0;
    const live = new Map(), queue = models.slice(), calls = { fetch: 0, api: 0 };
    const fetchJson = async () => { calls.fetch++; return queue.length > 1 ? queue.shift() : queue[0]; };
    const tick = createCountdownTick({ doc, now: () => t, visible: () => true, watch: () => null, reduced: () => false, onReduced: () => {}, animate: () => {},
        setEvery: (f, ms) => { const id = ++seq; live.set(id, { f, ms }); return id; }, clearEvery: (id) => live.delete(id) });
    const opts = { fetchJson, helpIcon: () => '', page: 'wallet', now: () => t, setTimer: () => 0, clearTimer: () => {}, reducedMotion: () => true, touch: tick.touch,
        actions: { submit: async () => {}, connected: () => ME, isSame: (a, b) => a === b, api: () => new Proxy({}, { get: () => { calls.api++; throw new Error('no chain read'); } }) } };
    await mountBalanceLocks(el, ME, opts);
    await flush();
    return { w, doc, el, calls, live, run: (n, step = S) => { for (let i = 0; i < n; i++) { t += step; for (const x of [...live.values()]) x.f(); } },
        reread: async () => { await mountBalanceLocks(el, ME, opts); await flush(); }, now: () => t };
}
const rowEl = (doc, name) => Array.from(doc.querySelectorAll('li.lock-row')).find(li => text(li.querySelector('.lock-name')) === name) || null;
const actionsIn = (doc) => Array.from(doc.querySelectorAll('[data-lock-action]')).map(b => `${b.getAttribute('data-lock-action')}:${b.getAttribute('data-ref') || ''}`);
function liveTexts(root) {
    const own = (el) => { const c = el.cloneNode(true); for (const off of c.querySelectorAll('[aria-live="off"]')) off.remove(); return text(c); };
    return Array.from(root.querySelectorAll('[aria-live], [role="status"], [role="alert"]')).filter(e => e.getAttribute('aria-live') !== 'off').map(own);
}

// The Unstake popup as script.js fills it: the clock, then the list, in #unstake-chunks.
function popup(chunks, { start = NOW - DAY + 100 * S, current = 120 } = {}) {
    const w = new Window({ url: 'https://explorer.test/wallet' });
    const v = unstakePopupView({ controller: ME, chunks, currentEra: current, activeEra: current, activeEraStart: start, eraMs: DAY }, { now: NOW, fig, bondingDuration: 28 });
    w.document.body.innerHTML = `<div id="unstake-modal"><p id="unstake-chunks">${v.clockHtml}${v.listHtml}</p><div id="unstake-withdrawable-row" style="display:none"></div>`
        + '<button type="button" id="submit-withdraw-tx-btn" style="display:none">Withdraw unbonded funds</button></div>';
    let t = NOW, f = null;
    const tick = createCountdownTick({ doc: w.document, now: () => t, visible: () => true, watch: () => null, reduced: () => false, onReduced: () => {}, animate: () => {}, setEvery: (g) => { f = g; return 1; }, clearEvery: () => {} });
    tick.touch();
    return { w, doc: w.document, v, run: (n) => { for (let i = 0; i < n; i++) { t += S; if (f) f(); } } };
}

// The My stashes page with one own stash unlocking.
const addr = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
const OWN = addr(71);
async function stashes({ start = NOW - DAY + 100 * S, chunks = [{ value: String(5n * PDEX), era: 501 }] } = {}) {
    const w = new Window({ url: 'https://explorer.test/' });
    w.document.body.innerHTML = '<div id="validate-root"></div>';
    let t = NOW, seq = 0;
    const live = new Map();
    const tick = createCountdownTick({ doc: w.document, now: () => t, visible: () => true, watch: () => null, reduced: () => false, onReduced: () => {}, animate: () => {},
        setEvery: (f, ms) => { const id = ++seq; live.set(id, f); return id; }, clearEvery: (id) => live.delete(id) });
    const total = chunks.reduce((a, c) => a + BigInt(c.value), 0n);
    const ch = { bonded: String(500n * PDEX), unlocking: String(total), chunks, validatorEntry: false, commission: null, blocked: false, nominatorEntry: false,
        targets: [], payee: { kind: 'staked', account: '' }, payeeRead: true, nextKeys: null, inSession: false };
    const row = { stash: OWN, account: OWN, via: 'own', controller: OWN, failed: false, multisig: false, kind: 'inactive', chain: ch };
    const d = {
        account: { status: 'connected', address: OWN, source: 'talisman' }, getActive: () => ({ status: 'connected', address: OWN, source: 'talisman' }), isSame: (a, b) => a === b, esc: escapeHtml,
        shortAddr: (a) => a.slice(0, 6), helpIcon: () => '', search: '', replaceShow: () => {}, getAccounts: async () => [{ address: OWN, name: 'Alpha', source: 'talisman' }],
        refreshAccounts: async () => [], waitApi: async () => ({ fake: true }),
        readChain: async () => ({ rows: [row], era: { active: 500, current: 500, start }, consts: { historyDepth: 84, sessionsPerEra: 6, bondingDuration: 28, eraMs: DAY } }),
        readQuota: async () => 16, readMinStake: async () => String(10n * PDEX), readFree: async () => ({}),
        fetchJson: async (url) => { if (/staking-rewards/.test(url)) return { unclaimed: [], unclaimedComputing: false, summary: { unclaimedTotal: 0 } }; if (/proxied/.test(url)) return { stashes: [] }; throw new Error('unexpected ' + url); },
        isMultisig: () => false, select: () => {}, navigate: () => {}, copy: () => {}, onActiveChange: () => () => {},
        setTimer: (f) => setTimeout(f, 0), clearTimer: (x) => clearTimeout(x), now: () => t, touch: tick.touch
    };
    mountStashesPage(w.document.getElementById('validate-root'), d);
    for (let i = 0; i < 40; i++) await new Promise(r => setTimeout(r, 0));
    return { w, doc: w.document, run: (n) => { for (let i = 0; i < n; i++) { t += S; for (const f of [...live.values()]) f(); } } };
}

describe('T26 no button from the clock', () => {
    test('locks: 200 one-second paints past every eta: every clock hidden, the waiting words, the same actions, no positive chip; only a re-read brings the ready row, which has no clock', async () => {
        const x = await locks([account({ soon: true }), account({ soon: true, staking: { currentEra: 121, activeEra: 121, activeEraStart: NOW + 100 * S } })]);
        // Moved for package 4 (14.4, 14.10): at zero the clock's figure (clock and when-line) is hidden as a whole, and
        // the chip (sr-only while the clock ran) is visible again with the waiting word.
        const figures = Array.from(x.doc.querySelectorAll('.cd-figure'));
        assert.ok(figures.length >= 3, `${figures.length} clocks: unstaking, the earlier vote lock, the election`);
        assert.ok(figures.every(c => !c.hasAttribute('hidden')));
        const acts = actionsIn(x.doc);
        const reads = x.calls.fetch;
        x.run(200);
        assert.ok(figures.every(c => c.hasAttribute('hidden')), 'every clock hidden at zero');
        const u = rowEl(x.doc, 'Unstaking');
        assert.equal(spoken(u.querySelector('.ui-chip')), CD_COPY['CD-05']);
        assert.ok(!u.querySelector('.ui-chip').classList.contains('sr-only'), 'the waiting word is visible again');
        assert.equal(text(u.querySelector('.lock-line')), CD_COPY['CD-13']);
        assert.equal(text(rowEl(x.doc, 'Council candidacy bond').querySelector('.lock-cd')), CD_COPY['CL-31']);
        assert.deepEqual(actionsIn(x.doc), acts, 'the same actions in the same order');
        assert.equal(x.doc.querySelectorAll('.ui-chip.is-positive').length, 0, 'no positive chip from a timer');
        assert.equal(x.doc.querySelectorAll('[data-lock-action="withdraw"]').length, 0);
        assert.deepEqual([x.calls.fetch - reads, x.calls.api], [0, 0], 'nothing read at zero');
        await x.reread();
        const ready = rowEl(x.doc, 'Finished unstaking');
        assert.ok(ready && ready.querySelector('[data-lock-action="withdraw"]'), 'the read brings K02 and B1');
        assert.equal(ready.querySelectorAll('[data-cd-clock]').length, 0, 'a ready row has no clock');
    });
    test('popup: past the eta the clock hides, the list says CD-04, the withdraw row and button stay hidden', () => {
        const p = popup([{ value: String(100n * PDEX), era: 121 }]);
        const c = p.doc.querySelector('.cd-clock--full');
        assert.ok(c && !c.hasAttribute('hidden'));
        p.run(200);
        assert.ok(c.hasAttribute('hidden'));
        assert.equal(text(p.doc.querySelector('.cd-block')), `100 PDEX: ${CD_COPY['CD-04']}`);
        assert.equal(p.doc.getElementById('unstake-withdrawable-row').style.display, 'none');
        assert.equal(p.doc.getElementById('submit-withdraw-tx-btn').style.display, 'none');
        assert.equal(p.doc.querySelectorAll('button').length, 1);
    });
    test('stash row: past the eta the clock hides and CD-21 says any moment now; no button appears', async () => {
        const x = await stashes();
        // Moved for package 4: the figure (clock and CW-08) is what hides at zero.
        const c = x.doc.querySelector('#stashes-list .cd-figure');
        assert.ok(c && !c.hasAttribute('hidden') && c.querySelector('[data-cd-clock]'), 'the stash clock');
        const buttons = x.doc.querySelectorAll('button').length;
        x.run(200);
        assert.ok(c.hasAttribute('hidden'));
        assert.match(text(x.doc.querySelector('[data-cd-form="next"]')), /PDEX unlocking, next any moment now/);
        assert.equal(x.doc.querySelectorAll('button').length, buttons);
    });
});

describe('T27 hidden from screen readers', () => {
    const checkClocks = (doc) => {
        const clocks = Array.from(doc.querySelectorAll('[data-cd-clock]'));
        assert.ok(clocks.length > 0);
        for (const c of clocks) {
            assert.equal(c.getAttribute('aria-hidden'), 'true');
            assert.equal(c.getAttribute('role'), null);
            assert.ok(c.getAttribute('aria-live') == null || c.getAttribute('aria-live') === 'off');
            assert.equal(c.getAttribute('aria-label'), null);
            const scope = c.closest('li, article, #unstake-chunks');
            const eta = c.getAttribute('data-cd-eta');
            const twin = Array.from(scope.querySelectorAll(`.cd-text[data-cd-eta="${eta}"]`)).find(e => !e.closest('[aria-hidden="true"]'));
            assert.ok(twin, `a sentence for the same eta beside the clock: ${text(scope).slice(0, 60)}`);
            assert.equal(text(twin), countdownText(readCd((n) => twin.getAttribute(n)), NOW), 'the formatter\'s sentence');
            const chip = c.closest('.ui-chip');
            if (chip) assert.ok(chip.querySelector('.cd-text.sr-only[data-cd-sr]'), 'the chip keeps its word as sr-only');
        }
    };
    test('locks: every clock aria-hidden with its sentence beside it; 120 paints change the spoken text at most twice and no live region', async () => {
        const x = await locks([account()]);
        checkClocks(x.doc);
        const panel = x.doc.querySelector('section.balance-locks');
        const live = liveTexts(x.doc);
        let said = spoken(panel), changes = 0;
        for (let i = 0; i < 120; i++) { x.run(1); const now = spoken(panel); if (now !== said) { changes++; said = now; } }
        assert.ok(changes <= 2, `${changes} changes of the spoken text`);
        assert.deepEqual(liveTexts(x.doc), live, 'no live region moved');
    });
    test('popup and stash row: the same contract; the stash clock is aria-live="off" inside the polite list', async () => {
        const p = popup([{ value: String(100n * PDEX), era: 124 }, { value: String(50n * PDEX), era: 126 }], { start: NOW });
        checkClocks(p.doc);
        const x = await stashes({ start: NOW, chunks: [{ value: String(5n * PDEX), era: 503 }] });
        const c = x.doc.querySelector('#stashes-list [data-cd-clock]');
        assert.equal(c.getAttribute('aria-live'), 'off');
        const before = liveTexts(x.doc);
        x.run(120);
        assert.deepEqual(liveTexts(x.doc), before);
    });
});

describe('T32 placement', () => {
    // Moved for package 4 (14.2, 14.7): the K03 chip is sr-only (data-cd-host, its word data-cd-sr="host" and keyed) and
    // holds no clock; the figure sits under the row top. K28: the figure in the line, then the CL-30 sentence, sr-only
    // and keyed; its compact clock keeps data-cd-start and draws no bar. A clock only in a figure.
    test('K03: the hidden chip word and the figure under the head; K28: the figure in front of CL-30; K09: none', async () => {
        const x = await locks([account()]);
        const row = rowEl(x.doc, 'Unstaking');
        const chip = row.querySelector('.ui-chip');
        assert.ok(chip.classList.contains('is-wait') && chip.classList.contains('sr-only') && chip.hasAttribute('data-cd-host'));
        assert.equal(chip.querySelectorAll('[data-cd-clock]').length, 0, 'no clock in the chip');
        const word = chip.querySelector('.cd-text[data-cd-sr="host"]');
        assert.equal(text(word), `Until about ${day(NOW + 4 * DAY)}`);
        const fig = row.querySelector('.lock-row-main > .lock-row-top + .cd-figure');
        assert.ok(fig && fig.querySelector('.cd-clock.cd-clock--compact'), 'the figure right under the row top');
        assert.equal(word.getAttribute('data-cd-key'), fig.querySelector('[data-cd-clock]').getAttribute('data-cd-key'));
        const k28 = rowEl(x.doc, 'Council candidacy bond');
        const f = k28.querySelector('.lock-line > .cd-figure');
        assert.ok(f, 'K28 clock');
        const c = f.querySelector('[data-cd-clock]');
        assert.ok(f.nextElementSibling.classList.contains('lock-cd') && f.nextElementSibling.classList.contains('sr-only'));
        assert.match(text(f.nextElementSibling), /^The next council election is in about /);
        assert.equal(f.nextElementSibling.getAttribute('data-cd-key'), c.getAttribute('data-cd-key'));
        assert.equal(c.querySelector('.cd-bar'), null, 'no bar on a compact clock');
        assert.ok(c.hasAttribute('data-cd-start'), 'from the last election block');
        assert.equal(rowEl(x.doc, 'Council vote').querySelectorAll('[data-cd-clock]').length, 0, 'K09 has none');
        assert.equal(x.doc.querySelectorAll('.lock-row-main > .cd-figure > [data-cd-clock], .lock-child > .cd-figure > [data-cd-clock], .lock-line > .cd-figure > [data-cd-clock]').length, x.doc.querySelectorAll('[data-cd-clock]').length, 'a clock only in a figure under a head or in a line');
    });
    test('an eras chunk and a chunk with no eta have no clock', async () => {
        const eras = await locks([account({ staking: { activeEraStart: null } })]);
        assert.equal(rowEl(eras.doc, 'Unstaking').querySelectorAll('[data-cd-clock]').length, 0);
        const none = await locks([account({ eraMs: null })]);
        assert.equal(rowEl(none.doc, 'Unstaking').querySelectorAll('[data-cd-clock]').length, 0);
    });
    test('the manage panel has no clock and its frozen text is as before the package', async () => {
        const PD = 10n ** 12n;
        const m = await manageWorld({ api: { ledger: { controller: STASH, stash: STASH, active: 400n * PD, total: 500n * PD, unlocking: [{ value: 100n * PD, era: 520 }] } } });
        assert.equal(m.el.querySelectorAll('[data-cd-clock]').length, 0);
        assert.equal(frozenText(m.el), 'Manage this validator Bonded: 400 PDEX. Commission: 5%. Rewards: added to the bond. Unbonding: 100 PDEX. 100 PDEX: Ready in about 20 days (2026-12-19) Change commission Stop new nominations Rotate keys Bond more Change where rewards go Rebond Stop validating Unbond or withdraw Identity and proxies Add a staking proxy');
    });
    test('the popup: exactly one full clock, for the soonest chunk, with CK-10, CK-11 and CK-12; the list below unchanged', () => {
        const p = popup([{ value: String(100n * PDEX), era: 124 }, { value: String(50n * PDEX), era: 122 }], { start: NOW });
        const list = p.doc.getElementById('unstake-chunks');
        assert.equal(list.querySelectorAll('.cd-clock--full').length, 1);
        assert.equal(list.querySelectorAll('[data-cd-clock]').length, 1);
        const c = list.querySelector('.cd-clock--full');
        assert.equal(c.getAttribute('data-cd-eta'), String(NOW + 2 * DAY), 'the soonest');
        assert.equal(text(list.querySelector('.cd-panel-head')), '50 PDEX ready in about');
        assert.deepEqual(Array.from(list.querySelectorAll('.cd-panel-cap')).map(text), [`Estimated for ${day(NOW + 2 * DAY)}, from era timing.`, 'About 92% of the 28-day unstaking period has passed.']);
        assert.ok(c.compareDocumentPosition(list.querySelector('.cd-block')) & 4, 'the list follows the clock');
        assert.deepEqual(Array.from(list.querySelectorAll('.cd-block')).map(text), [`50 PDEX: Ready in about 2 days (${day(NOW + 2 * DAY)})`, `100 PDEX: Ready in about 4 days (${day(NOW + 4 * DAY)})`, `All 150 PDEX: in about 4 days (${day(NOW + 4 * DAY)}).`]);
    });
});

// Fix 4, moved for package 4 (14.2 point 8, 14.8): the figure (clock and CW-08) and the CD-21 fact share one span; the
// fact is the sr-only screen reader text. The figure is a block of its own at every width, so the 375 rule is gone.
describe('T32 stash row: the clock sits with CD-21', () => {
    test('the figure and the CD-21 sentence share one span, which is a single item of the bonded column', async () => {
        const x = await stashes();
        const fig = x.doc.querySelector('#stashes-list .cd-figure');
        const next = x.doc.querySelector('#stashes-list [data-cd-form="next"]');
        assert.ok(fig && fig.querySelector('[data-cd-clock]') && next);
        const wrap = fig.parentElement;
        assert.equal(next.parentElement, wrap, 'same parent');
        assert.ok(fig.compareDocumentPosition(next) & 4, 'the figure, then the fact');
        assert.ok(next.classList.contains('sr-only') && next.hasAttribute('data-cd-sr'));
        assert.equal(wrap.tagName, 'SPAN');
        assert.ok(wrap.classList.contains('stashes-unlock'));
        assert.ok(wrap.parentElement.classList.contains('stashes-bonded'));
    });
    test('the stylesheet lets that span flow inline; no rule places a clock by width any more', () => {
        const rules = parseRules(readFileSync(new URL('../styles.css', import.meta.url), 'utf8'));
        const span = rules.filter(r => r.selectors.includes('.stashes-unlock'));
        assert.ok(span.every(r => !r.decls.display || r.decls.display === 'inline'));
        assert.equal(rules.filter(r => r.selectors.some(x => /> \.cd-clock\b/.test(x))).length, 0);
        assert.equal(rules.filter(r => /max-width:\s*375px/.test(r.media) && r.selectors.some(x => /\.cd-/.test(x))).length, 0);
    });
});
