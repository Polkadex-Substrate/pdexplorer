// Countdown timers on the Balance breakdown (CEO requests 2026-11-29: "Can you add a countdown timer for it?" and
// "add the timer for other types of locks also"; cto-team/plans/2026-11-29-unstaking-countdown.md, section 7 T5 to
// T7 and T9, section 12.7 T14 to T19).
//
// The real model (lib/balance-locks.js describeAccountLocks, lib/lock-actions.js), the real rows (lib/lock-rows.js)
// and the real panel (lib/balance-locks-view.js) in happy-dom, with the one shared tick (lib/countdown-tick.js)
// driven by a fake clock and fake interval functions. The rule under test: a countdown is display only. Reaching
// zero shows the waiting words; no button, chip role or row follows from it, and nothing is read (R6). Only a chain
// re-read flips a row. Addresses are made-up.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { describeAccountLocks } from '../lib/balance-locks.js';
import { readAccountLocks } from '../lib/balance-locks-chain.js';
import { democracyActions } from '../lib/lock-actions.js';
import { mountBalanceLocks, renderBalanceLocks } from '../lib/balance-locks-view.js';
import { lockDisplay } from '../lib/lock-rows.js';
import { createCountdownTick } from '../lib/countdown-tick.js';
import { CD_COPY } from '../lib/countdown-text.js';
import { registryFromMetadata, loadFixture } from './helpers/extrinsic-builders.js';

const PDEX = 10n ** 12n;
const s = (v) => v.toString();
const MIN = 60000, H = 60 * MIN, DAY = 24 * H;
const NOW = Date.UTC(2026, 10, 22, 12, 0, 0);
const BLOCK = 1_000_000, BMS = 12000, PERIOD = 216000, TERM = 50400;
const ME = 'esm9mgCefMrQ2EbGGyMNXGAFA3vnRGDid7GheURpcFRTjyokX';
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
// What a screen reader reads (moved for the live clock, spec 13.8: a chip also holds the aria-hidden clock's characters).
const spoken = (el) => { if (!el) return ''; const c = el.cloneNode(true); for (const h of c.querySelectorAll('[aria-hidden="true"]')) h.remove(); return text(c); };
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)); };

function snap(over = {}) {
    return {
        address: ME, now: NOW, free: s(20_000n * PDEX), reserved: '0', frozen: '0', ed: s(PDEX),
        block: BLOCK, blockMs: BMS, bondingDays: 28, eraMs: DAY, termDuration: TERM,
        locks: [], freezes: [], holds: [], reserves: [],
        staking: { bonded: false, total: '0', active: '0', unlocking: '0', chunks: [], currentEra: null, activeEra: null, activeEraStart: null, spans: 0, controller: null, stash: null },
        democracy: null, elections: null, identity: null, proxy: null, pallets: { vesting: false, ormlVesting: false }, ...over
    };
}
const lock = (id, amount) => ({ id, amount: s(amount), reasons: 'All' });
const model = (over, head = 41) => ({ address: ME, ...describeAccountLocks(snap(over)), freshness: { v: 1, chainHead: head } });
const bonded = (total, chunks, o = {}) => ({ bonded: true, total: s(total), active: s(total - chunks.reduce((a, c) => a + BigInt(c.value), 0n)), unlocking: '0', chunks,
    currentEra: 120, activeEra: 120, activeEraStart: NOW, spans: 0, controller: ME, stash: ME, ...o });
// 1,000 PDEX staked with one chunk of 150 PDEX at era `era`; the era start sets its eta.
const STAKE = (era, o = {}) => ({ holds: [{ id: 'Staking.Staking', amount: s(1_000n * PDEX) }], reserved: s(1_000n * PDEX), staking: bonded(1_000n * PDEX, [{ value: s(150n * PDEX), era }], o) });
const dem = (votes, referenda, prior = { until: 0, amount: '0' }, extra = {}) => ({ locks: [lock('democrac', 40n * PDEX)], frozen: s(40n * PDEX),
    democracy: { delegating: false, lockingPeriod: PERIOD, votes, referenda, prior, ...extra } });
const vote = (index, aye, conviction, amount) => ({ index, aye, conviction, balance: s(amount) });
const etaAt = (block) => NOW + (block - BLOCK) * BMS;
const rows = (m, now = NOW) => lockDisplay(m, { canSign: true, connected: ME, now }).groups.flatMap(g => g.rows);
const kid = (r, kind) => (r.children || []).find(c => c.kindId === kind);

// A page with the panel, the shared tick and one fake clock for both.
async function world(models) {
    const w = new Window({ url: 'https://explorer.test/wallet' });
    const doc = w.document;
    doc.body.innerHTML = '<main><div id="slot"></div></main>';
    const el = doc.getElementById('slot');
    let t = NOW, seq = 0, shown = true;
    const timers = new Map(), live = new Map();
    const queue = models.slice();
    const calls = { fetch: 0, api: 0, submit: 0 };
    const fetchJson = async () => { calls.fetch++; const m = queue.length > 1 ? queue.shift() : queue[0]; return m; };
    const api = () => new Proxy({}, { get: () => { calls.api++; throw new Error('no chain read from a countdown'); } });
    const tick = createCountdownTick({ doc, now: () => t, visible: () => shown,
        setEvery: (f, ms) => { const id = ++seq; live.set(id, { f, ms }); return id; }, clearEvery: (id) => live.delete(id) });
    const opts = { fetchJson, helpIcon: () => '', page: 'wallet', now: () => t, setTimer: (f, ms) => { const id = ++seq; timers.set(id, { f, at: t + ms }); return id; },
        clearTimer: (id) => timers.delete(id), reducedMotion: () => true, touch: tick.touch,
        actions: { submit: async () => { calls.submit++; }, connected: () => ME, isSame: (a, b) => a === b, api } };
    await mountBalanceLocks(el, ME, opts);
    await flush();
    const run = (n, step = MIN) => { for (let i = 0; i < n; i++) { t += step; for (const x of [...live.values()]) x.f(); } };
    const reread = async () => { await mountBalanceLocks(el, ME, opts); await flush(); };
    const fire = async () => { for (const [id, x] of [...timers.entries()].sort((a, b) => a[1].at - b[1].at)) { if (x.at <= t) { timers.delete(id); x.f(); } } await flush(); };
    return { w, doc, el, calls, live, run, reread, fire, at: (ms) => { t = ms; }, now: () => t, hide: () => { shown = false; doc.dispatchEvent(new w.Event('visibilitychange')); } };
}
const rowEl = (doc, name) => Array.from(doc.querySelectorAll('li.lock-row')).find(li => text(li.querySelector('.lock-name')) === name) || null;
const actionsIn = (doc) => Array.from(doc.querySelectorAll('[data-lock-action]')).map(b => `${b.getAttribute('data-lock-action')}:${b.getAttribute('data-ref') || ''}`);
// The words of every live region and status, the parts marked aria-live="off" left out: what a tick may not change.
function liveTexts(doc) {
    const own = (el) => { const c = el.cloneNode(true); for (const off of c.querySelectorAll('[aria-live="off"]')) off.remove(); return text(c); };
    return Array.from(doc.querySelectorAll('[aria-live], [role="status"], [role="alert"]')).filter(e => e.getAttribute('aria-live') !== 'off').map(own);
}

describe('T5 zero before the era: the waiting words, still amber, no button', () => {
    test('an eta in the past while CurrentEra < era: CD-13, chip CD-05, role wait, no withdraw button', () => {
        const m = model(STAKE(124, { activeEraStart: NOW - 5 * DAY }));   // eta = start + 4 eras = a day ago
        const r = rows(m).find(x => x.kindId === 'K03');
        assert.ok(r, 'the Unstaking row');
        assert.equal(r.line, CD_COPY['CD-13']);
        assert.deepEqual([r.chip.role, r.chip.icon, r.chip.word], ['wait', 'bx-time-five', 'Any moment now']);
        const doc = new Window().document;
        doc.body.innerHTML = renderBalanceLocks(m, { helpIcon: () => '', canSign: true, connected: ME, page: 'wallet', now: NOW });
        const li = rowEl(doc, 'Unstaking');
        assert.equal(text(li.querySelector('.lock-line')), 'You can withdraw it here any moment now: waiting for the next era. Use Reload this section to check.');
        assert.equal(text(li.querySelector('.ui-chip')), 'Any moment now');
        assert.ok(li.querySelector('.ui-chip').classList.contains('is-wait'));
        assert.equal(doc.querySelectorAll('[data-lock-action="withdraw"]').length, 0);
    });
});

describe('T6 the timer never shows the button; T7 the chain may release early', () => {
    test('locks: ticks far past the eta change words only; a re-read with CurrentEra >= era brings K02 and B1', async () => {
        const x = await world([model(STAKE(124, { activeEraStart: NOW - 4 * DAY + 2 * H })), model(STAKE(124, { currentEra: 124, activeEra: 124, activeEraStart: NOW + 3 * H }))]);
        const li = () => rowEl(x.doc, 'Unstaking');
        assert.equal(text(li().querySelector('.lock-line')), `You can withdraw it here in about 2 hours (${day(NOW + 2 * H)}).`);
        assert.equal(x.live.size, 1, 'the view touched the tick: one interval');
        const reads = x.calls.fetch;
        x.run(200);
        assert.equal(text(li().querySelector('.lock-line')), CD_COPY['CD-13']);
        assert.equal(spoken(li().querySelector('.ui-chip')), 'Any moment now');
        assert.ok(li().querySelector('.ui-chip').classList.contains('is-wait'), 'the chip stays amber');
        assert.equal(x.doc.querySelectorAll('[data-lock-action="withdraw"]').length, 0, 'no withdraw button from the timer');
        assert.equal(rowEl(x.doc, 'Finished unstaking'), null, 'no K02 row from the timer');
        assert.deepEqual([x.calls.fetch - reads, x.calls.api, x.calls.submit], [0, 0, 0], 'no read, no chain call, no submit across 200 ticks (R6)');
        await x.reread();
        assert.ok(rowEl(x.doc, 'Finished unstaking'), 'the chain flips the row');
        assert.equal(x.doc.querySelectorAll('[data-lock-action="withdraw"]').length, 1, 'B1 from the read');
    });
    test('T7 early release: a read with CurrentEra at the era flips the row while the eta is still ahead', () => {
        const m = model(STAKE(124, { currentEra: 124, activeEra: 123, activeEraStart: NOW }));   // eta would be a day ahead
        const all = rows(m);
        assert.ok(all.find(r => r.kindId === 'K02'), 'K02');
        assert.equal(all.find(r => r.kindId === 'K03'), undefined, 'no Unstaking row left');
        assert.equal(all.find(r => r.kindId === 'K02').action.id, 'B1');
    });
});

describe('the K03 line as countdowns (spec 2.5, 2.6)', () => {
    test('one chunk: CD-10; several: CD-11 parts, one per block, and the CD-12 total when the etas differ', () => {
        const one = rows(model(STAKE(124, { activeEraStart: NOW - 20 * H }))).find(r => r.kindId === 'K03');
        assert.equal(one.line, `You can withdraw it here in about 3 days 4 hours (${day(NOW + 3 * DAY + 4 * H)}).`);
        const three = model({ holds: [{ id: 'Staking.Staking', amount: s(1_000n * PDEX) }], reserved: s(1_000n * PDEX),
            staking: bonded(1_000n * PDEX, [{ value: s(150n * PDEX), era: 121 }, { value: s(30n * PDEX), era: 123 }, { value: s(20n * PDEX), era: 128 }]) });
        const r = rows(three).find(x => x.kindId === 'K03');
        assert.equal(r.line, `150 PDEX in about 1 day (${day(NOW + DAY)}); 30 PDEX in about 3 days (${day(NOW + 3 * DAY)}); 20 PDEX in about 8 days (${day(NOW + 8 * DAY)}). All 200 PDEX: in about 8 days (${day(NOW + 8 * DAY)}).`);
        const doc = new Window().document;
        doc.body.innerHTML = renderBalanceLocks(three, { helpIcon: () => '', canSign: true, connected: ME, page: 'wallet', now: NOW });
        const p = rowEl(doc, 'Unstaking').querySelector('.lock-line');
        assert.equal(p.querySelectorAll('.cd-block').length, 4, 'three parts and the total, each a block');
        assert.equal(text(p), r.line);
        assert.equal(p.querySelectorAll('[data-cd-eta]').length, 4);
        const same = rows(model({ holds: [{ id: 'Staking.Staking', amount: s(1_000n * PDEX) }], reserved: s(1_000n * PDEX), staking: bonded(1_000n * PDEX, [{ value: s(150n * PDEX), era: 123 }, { value: s(30n * PDEX), era: 123 }]) })).find(x => x.kindId === 'K03');
        assert.doesNotMatch(same.line, /All /, 'equal etas: no total line');
    });
    test('no era length: CD-06 and CD-15, no countdown element', () => {
        const m = model({ ...STAKE(124), eraMs: null });
        const r = rows(m).find(x => x.kindId === 'K03');
        assert.equal(r.line, 'Ready when the chain reaches era 124.');
        const doc = new Window().document;
        doc.body.innerHTML = renderBalanceLocks(m, { helpIcon: () => '', canSign: true, connected: ME, page: 'wallet', now: NOW });
        assert.equal(rowEl(doc, 'Unstaking').querySelectorAll('[data-cd-eta]').length, 0);
    });
});

describe('T9 no chatter: ticks are silent; one CD-30 on the flip', () => {
    test('ticks change no live region; the K03 to K02 flip says CD-30 once; the waiting state says nothing; the next read repeats nothing', async () => {
        const x = await world([model(STAKE(124, { activeEraStart: NOW - 4 * DAY + 2 * H })), model(STAKE(124, { activeEraStart: NOW - 4 * DAY + 2 * H })),
            model(STAKE(124, { currentEra: 124, activeEra: 124, activeEraStart: NOW })), model(STAKE(124, { currentEra: 124, activeEra: 124, activeEraStart: NOW }))]);
        const msg = () => x.doc.querySelector('.lock-actions-msg');
        const before = liveTexts(x.doc);
        x.run(300);
        assert.deepEqual(liveTexts(x.doc), before, 'a tick changes no live region, status or alert');
        assert.equal(x.doc.querySelectorAll('[role="timer"]').length, 0);
        for (const e of x.doc.querySelectorAll('[data-cd-eta]')) assert.equal(e.closest('[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"]'), null, 'no countdown inside a live region');
        await x.reread();
        assert.equal(msg().textContent, '', 'the waiting state is not announced');
        await x.reread();
        assert.equal(msg().textContent, '150 PDEX finished unstaking and is ready to withdraw.');
        msg().textContent = '';
        x.run(60);
        await x.fire();
        await x.reread();
        assert.equal(msg().textContent, '', 'not repeated on the next read');
    });
});

describe('T14 democracy D5, D3, D6, D7: one extra sentence, the rest as before', () => {
    test('D5 (prior only): cd = CL-01 at now + (until - block) x 12 000; line, chip and eta unchanged', () => {
        const r = rows(model(dem([], {}, { until: BLOCK + 7200, amount: s(40n * PDEX) }))).find(x => x.kindId === 'K06');
        assert.deepEqual(r.cd, { eta: etaAt(BLOCK + 7200), basis: 'blocks', form: 'left', vars: {} });
        assert.equal(r.line, 'Locked by your democracy votes. It can be unlocked here after that date.');
        assert.deepEqual([r.chip.role, r.chip.icon, r.chip.word, r.eta], ['wait', 'bx-time-five', `Until about ${day(etaAt(BLOCK + 7200))}`, etaAt(BLOCK + 7200)]);
        assert.deepEqual(kid(r, 'D6').cd, { eta: etaAt(BLOCK + 7200), basis: 'blocks', form: 'left', vars: {} });
    });
    test('D7: the held vote ends at the referendum end + periods x 216 000 (Locked1x, Locked6x)', () => {
        for (const [conv, periods] of [['Locked1x', 1], ['Locked6x', 32]]) {
            const r = rows(model(dem([vote(7, true, conv, 10n * PDEX)], { 7: { finished: true, approved: true, end: 950_000 } }))).find(x => x.kindId === 'K06');
            const c = kid(r, 'D7');
            assert.ok(c, `a D7 child for ${conv}`);
            assert.deepEqual(c.cd, { eta: etaAt(950_000 + periods * PERIOD), basis: 'blocks', form: 'left', vars: {} }, conv);
            assert.equal(c.line, '10 PDEX, referendum #7. Your side won with conviction. Remove this vote after its own lock ends; removing it earlier frees nothing.');
        }
    });
    test('D3: removable votes and a lock that stays: CL-01 at the lock end', () => {
        const r = rows(model(dem([vote(4, false, 'None', 10n * PDEX)], { 4: { finished: true, approved: true, end: 900_000 } }, { until: BLOCK + 7200, amount: s(40n * PDEX) }))).find(x => x.kindId === 'K06');
        assert.equal(r.action.id, 'B4');
        assert.deepEqual(r.cd, { eta: etaAt(BLOCK + 7200), basis: 'blocks', form: 'left', vars: {} });
        assert.match(r.line, /^Finished votes can be removed now\. That frees nothing yet: the lock stays until about 2026-11-2\d\.$/);
    });
    test('D4, D1 and D2 carry no timer', () => {
        const d4 = rows(model({ locks: [lock('democrac', 10n * PDEX)], frozen: s(10n * PDEX), democracy: { delegating: false, lockingPeriod: undefined, votes: [vote(7, true, 'Locked6x', 10n * PDEX)], referenda: { 7: { finished: true, approved: true, end: 900_000 } }, prior: { until: 0, amount: '0' } } })).find(x => x.kindId === 'K06');
        assert.equal(d4.chip.word, 'End date unknown');
        assert.equal(d4.cd, null);
        assert.equal(kid(d4, 'D7').cd, null, 'a held vote with no end: no timer');
        const d1 = rows(model({ locks: [lock('democrac', 30n * PDEX)], democracy: { delegating: true, target: ME, conviction: 'Locked1x', balance: s(30n * PDEX), prior: { until: 0, amount: '0' }, lockingPeriod: PERIOD } })).find(x => x.kindId === 'K06');
        assert.equal(d1.cd, null);
        const d2 = rows(model(dem([], {}, { until: BLOCK - 1, amount: s(40n * PDEX) }))).find(x => x.kindId === 'K06');
        assert.equal(d2.chip.word, 'Can unlock now');
        assert.equal(d2.cd, null);
    });
    test('the rendered row: the existing line, then the sentence in its own .lock-cd element; children the same', () => {
        const m = model(dem([vote(7, true, 'Locked1x', 10n * PDEX)], { 7: { finished: true, approved: true, end: 950_000 } }, { until: BLOCK + 7200, amount: s(40n * PDEX) }));
        const doc = new Window().document;
        doc.body.innerHTML = renderBalanceLocks(m, { helpIcon: () => '', canSign: true, connected: ME, page: 'wallet', now: NOW });
        const li = rowEl(doc, 'Democracy votes');
        const cds = Array.from(li.querySelectorAll('.lock-line > .lock-cd[data-cd-eta]'));
        assert.ok(cds.length >= 3, 'the row and its D6 and D7 children');
        assert.equal(cds[0].getAttribute('data-cd-basis'), 'blocks');
        const d7 = etaAt(950_000 + PERIOD);
        // Package 4 (spec 14.3): beyond a week the clock's days, floored from S = ceil(left / 1000).
        assert.ok(cds.some(e => text(e) === `About ${Math.floor(Math.ceil((d7 - NOW) / 1000) / 86400)} days left (${day(d7)}).`), 'D7: days only beyond a week');
    });
});

describe('T15 a running referendum (D8): its end, then its conviction', () => {
    const at = { block: BLOCK, blockMs: BMS, now: NOW };
    test('periods and extraDays on each cancel entry (additive): None and split 0; Locked1x 30; Locked6x 960; unreadable period null', () => {
        const run = (conviction, lockingPeriod = PERIOD) => democracyActions({ delegating: false, lockingPeriod, prior: { until: 0, amount: '0' },
            votes: [vote(9, true, conviction, 15n * PDEX)], referenda: { 9: { ongoing: true, end: 1_050_000 } } }, { ...at, lockAmount: s(15n * PDEX) }).cancel[0];
        assert.deepEqual(run('None'), { index: 9, end: 1_050_000, eta: etaAt(1_050_000), periods: 0, extraDays: 0 });
        assert.deepEqual([run('Locked1x').periods, run('Locked1x').extraDays], [1, 30]);
        assert.deepEqual([run('Locked6x').periods, run('Locked6x').extraDays], [32, 960]);
        assert.deepEqual([run('Locked1x', null).periods, run('Locked1x', null).extraDays], [1, null]);
        const split = democracyActions({ delegating: false, lockingPeriod: PERIOD, prior: { until: 0, amount: '0' }, votes: [{ index: 9, aye: null, conviction: 'None', balance: s(15n * PDEX) }],
            referenda: { 9: { ongoing: true, end: 1_050_000 } } }, { ...at, lockAmount: s(15n * PDEX) }).cancel[0];
        assert.deepEqual([split.periods, split.extraDays], [0, 0]);
    });
    test('D8 child: CL-03 alone without conviction; CL-03 + CL-05 with; CL-06 when the period is unreadable; D5 says CL-02 only with a running conviction vote', () => {
        const end = etaAt(1_050_000);
        const view = (conviction, lockingPeriod = PERIOD) => {
            const m = model({ locks: [lock('democrac', 15n * PDEX)], frozen: s(15n * PDEX), democracy: { delegating: false, lockingPeriod, prior: { until: 0, amount: '0' },
                votes: [vote(9, true, conviction, 15n * PDEX)], referenda: { 9: { ongoing: true, end: 1_050_000 } } } });
            const doc = new Window().document;
            doc.body.innerHTML = renderBalanceLocks(m, { helpIcon: () => '', canSign: true, connected: ME, page: 'wallet', now: NOW });
            const li = rowEl(doc, 'Democracy votes');
            return { row: text(li.querySelector('.lock-row-main > .lock-line .lock-cd')), d8: text(li.querySelector('.lock-child .lock-cd')), b5: !!li.querySelector('[data-lock-action="democracy-cancel"]') };
        };
        const left = '6 days 22 hours';   // 50 000 blocks of 12 s (6 d 22 h 40 m): under a week, so days and hours, floored (spec 14.3)
        const none = view('None');
        assert.equal(none.d8, `It ends in about ${left} (${day(end)}).`);
        assert.equal(none.row, `About ${left} left (${day(end)}).`);
        assert.ok(none.b5, 'B5 stays');
        const one = view('Locked1x');
        assert.equal(one.d8, `It ends in about ${left} (${day(end)}). If your side wins, your vote then stays locked about 30 days more.`);
        assert.equal(one.row, `About ${left} left at the earliest (${day(end)}): a winning vote with conviction stays locked longer.`);
        assert.equal(view('Locked6x').d8, `It ends in about ${left} (${day(end)}). If your side wins, your vote then stays locked about 960 days more.`);
        assert.equal(view('Locked1x', null).d8, `It ends in about ${left} (${day(end)}). If your side wins, your vote then stays locked for its conviction period.`);
    });
});

describe('T16 the next council election (K28, K29)', () => {
    const candidate = (block, role = 'Candidate', o = {}) => model({ block, elections: { voter: null, candidacy: { role, deposit: s(PDEX) } }, reserved: s(PDEX), ...o });
    test('election.block: just before, exactly on (the NEXT multiple) and just after a multiple of 50 400', () => {
        assert.deepEqual(candidate(20 * TERM - 1).election, { block: 20 * TERM, eta: NOW + BMS });
        assert.equal(candidate(20 * TERM).election.block, 21 * TERM);
        assert.equal(candidate(20 * TERM + 1).election.block, 21 * TERM);
        assert.equal(candidate(20 * TERM + 1, 'Member').election.block, 21 * TERM, 'a member bond: the same election');
    });
    test('absent without a candidacy or seat bond, and when TermDuration or the block is unreadable', () => {
        assert.equal(model({ locks: [lock('phrelect', PDEX)], elections: { voter: { votes: 1, stake: s(PDEX), deposit: '0' }, candidacy: null } }).election, null);
        assert.equal(candidate(BLOCK, 'Candidate', { termDuration: null }).election, null);
        assert.equal(candidate(null).election, null);
    });
    test('K28 and K29 rows carry CL-30; K09 carries the static CL-50 with no data-cd-eta', () => {
        const m = model({ block: 20 * TERM - 300, locks: [lock('phrelect', 9n * PDEX)], reserved: s(2n * PDEX),
            elections: { voter: { votes: 2, stake: s(9n * PDEX), deposit: '0' }, candidacy: { role: 'Candidate', deposit: s(PDEX) } } });
        const k28 = rows(m).find(r => r.kindId === 'K28');
        assert.deepEqual(k28.cd, { eta: NOW + 300 * BMS, basis: 'blocks', form: 'election', vars: {} });
        assert.equal(k28.line, 'Bond for standing as a council candidate. Returns if you withdraw before the election. A candidate who loses the election loses this bond.');
        const doc = new Window().document;
        doc.body.innerHTML = renderBalanceLocks(m, { helpIcon: () => '', canSign: true, connected: ME, page: 'wallet', now: NOW });
        assert.equal(text(rowEl(doc, 'Council candidacy bond').querySelector('.lock-cd')), `The next council election is in about 1 hour (${day(NOW + H)}).`);
        const k09 = rowEl(doc, 'Council vote');
        assert.equal(text(k09.querySelector('.lock-line > .lock-cd')), 'No end date: it stays for as long as your vote stands, also across elections.');
        assert.equal(k09.querySelectorAll('[data-cd-eta]').length, 0);
        const member = rows(model({ block: 20 * TERM - 300, elections: { voter: null, candidacy: { role: 'RunnerUp', deposit: s(PDEX) } }, reserved: s(PDEX) })).find(r => r.kindId === 'K29');
        assert.equal(member.cd.form, 'election');
    });
    test('the 394 metadata: elections.termDuration is 50 400 and there is no Vesting pallet (K11 cannot occur on 394)', () => {
        const reg = registryFromMetadata(loadFixture('metadata-mainnet-394.json').metadata);
        const pallets = reg.metadata.pallets;
        const el = pallets.find(p => p.name.toString() === 'Elections');
        const term = el.constants.find(c => c.name.toString() === 'TermDuration');
        assert.equal(reg.createType('u32', term.value).toNumber(), 50400);
        assert.equal(pallets.some(p => p.name.toString() === 'Vesting'), false);
    });
    test('readAccountLocks takes the term from the elections constant (no chain read)', async () => {
        const n = (v) => ({ toString: () => String(v) });
        const api = { consts: { balances: { existentialDeposit: n(PDEX) }, babe: { expectedBlockTime: n(BMS), epochDuration: n(1200) }, staking: { sessionsPerEra: n(6), bondingDuration: n(28) }, elections: { termDuration: n(TERM) } },
            tx: {}, query: { system: { account: async () => ({ data: { free: n(PDEX), reserved: n(0), frozen: n(0) } }), number: async () => n(BLOCK) } } };
        const snapshot = await readAccountLocks(api, ME);
        assert.equal(snapshot.termDuration, TERM);
        delete api.consts.elections;
        assert.equal((await readAccountLocks(api, ME)).termDuration, null);
    });
});

describe('T17 zero never acts (democracy and council)', () => {
    const DEM = () => model({ locks: [lock('democrac', 40n * PDEX)], frozen: s(40n * PDEX), block: BLOCK, reserved: s(PDEX),
        elections: { voter: null, candidacy: { role: 'Candidate', deposit: s(PDEX) } },
        democracy: { delegating: false, lockingPeriod: PERIOD, prior: { until: BLOCK + 3600, amount: s(40n * PDEX) },
            votes: [vote(7, true, 'Locked1x', 10n * PDEX), vote(9, true, 'Locked1x', 15n * PDEX)], referenda: { 7: { finished: true, approved: true, end: 950_000 }, 9: { ongoing: true, end: BLOCK + 1800 } } } });
    const UNLOCK = () => model({ locks: [lock('democrac', 40n * PDEX)], frozen: s(40n * PDEX), reserved: s(PDEX), elections: { voter: null, candidacy: { role: 'Candidate', deposit: s(PDEX) } },
        democracy: { delegating: false, lockingPeriod: PERIOD, prior: { until: BLOCK - 1, amount: s(40n * PDEX) }, votes: [], referenda: {} } });
    test('100 ticks far past every eta: waiting words, CD-05 chips, role wait, the same actions in the same order; a read with d.unlock brings D2 and its button', async () => {
        const x = await world([DEM(), UNLOCK()]);
        const li = () => rowEl(x.doc, 'Democracy votes');
        const acts = actionsIn(x.doc);
        assert.ok(acts.includes('democracy-cancel:9'), 'B5 before');
        const reads = x.calls.fetch;
        x.at(NOW + 400 * DAY);
        x.run(100);
        for (const e of li().querySelectorAll('.lock-cd')) assert.match(text(e), /any moment now/i, text(e));
        assert.equal(text(li().querySelector('.lock-row-main > .lock-line .lock-cd')), CD_COPY['CL-04']);
        assert.equal(text(li().querySelector('.lock-child[data-lock-key="democrac:cancel:9"] .lock-cd')), 'It is due to end any moment now: waiting for the chain. If your side wins, your vote then stays locked about 30 days more.');
        assert.equal(text(rowEl(x.doc, 'Council candidacy bond').querySelector('.lock-cd')), CD_COPY['CL-31']);
        for (const chip of li().querySelectorAll('.ui-chip')) { assert.equal(spoken(chip), 'Any moment now'); assert.ok(chip.classList.contains('is-wait')); }
        assert.deepEqual(actionsIn(x.doc), acts, 'no B2, B3 or B4 appears; B5 stays');
        assert.deepEqual([x.calls.fetch - reads, x.calls.api, x.calls.submit], [0, 0, 0], 'no read and no chain call across the ticks (R6)');
        await x.reread();
        assert.equal(text(li().querySelector('.lock-row-top .ui-chip')), 'Can unlock now');
        assert.ok(actionsIn(x.doc).includes('democracy-unlock:'), 'the unlock button, from the read');
    });
    test('mutation: a hidden tab clears the interval; nothing is written while hidden', async () => {
        const x = await world([DEM()]);
        const t0 = text(rowEl(x.doc, 'Council candidacy bond').querySelector('.lock-cd'));
        x.hide();
        assert.equal(x.live.size, 0);
        x.at(NOW + 400 * DAY);
        x.run(5);
        assert.equal(text(rowEl(x.doc, 'Council candidacy bond').querySelector('.lock-cd')), t0);
    });
});

describe('T18 kinds without an end: no timer', () => {
    const DEP = (holds) => ({ holds: holds.map(id => ({ id, amount: s(PDEX) })), reserved: s(BigInt(holds.length) * PDEX) });
    const cases = {
        K01: { holds: [{ id: 'Staking.Staking', amount: s(50n * PDEX) }], reserved: s(50n * PDEX), staking: bonded(50n * PDEX, []) },
        K02: STAKE(110),
        K04: { locks: [lock('staking ', 60n * PDEX)], frozen: s(60n * PDEX) },
        K05: { holds: [{ id: 'Staking.Staking', amount: s(PDEX) }], reserved: s(PDEX) },
        K10: { reserved: s(PDEX), elections: { voter: { votes: 1, stake: '0', deposit: s(PDEX) }, candidacy: null } },
        K11: { locks: [lock('vesting ', PDEX)], pallets: { vesting: true } },
        K12: { locks: [lock('vesting ', PDEX)] },
        K13: { locks: [lock('ormlvest', PDEX)] },
        K14: { locks: [lock('zzzzzzzz', PDEX)] },
        K15: { freezes: [{ id: 'X', amount: s(PDEX) }] },
        K16: DEP(['Preimage.Preimage']), K17: DEP(['Council.ProposalSubmission']), K18: DEP(['TechnicalCommittee.ProposalSubmission']), K19: DEP(['Session.Keys']),
        K20: DEP(['DelegatedStaking.StakingDelegation']), K21: DEP(['SafeMode.EnterOrExtend']), K22: DEP(['X.Y']),
        K23: { reserves: [{ id: 'abcdefgh', amount: s(PDEX) }], reserved: s(PDEX) },
        K24: { identity: { deposit: s(PDEX), subsDeposit: '0', subs: 0 }, reserved: s(PDEX) },
        K25: { identity: { deposit: '0', subsDeposit: s(PDEX), subs: 2 }, reserved: s(PDEX) },
        K26: { proxy: { deposit: s(PDEX), count: 1, announcementDeposit: '0' }, reserved: s(PDEX) },
        K27: { proxy: { deposit: '0', count: 0, announcementDeposit: s(PDEX) }, reserved: s(PDEX) },
        K30: { reserved: s(PDEX) }
    };
    for (const [kind, over] of Object.entries(cases)) {
        test(`${kind}: cd null and no [data-cd-eta] in its row`, () => {
            const m = model(over);
            const r = rows(m).find(x => x.kindId === kind);
            assert.ok(r, `a ${kind} row`);
            assert.equal(r.cd, null);
            const doc = new Window().document;
            doc.body.innerHTML = renderBalanceLocks(m, { helpIcon: () => '', canSign: true, connected: ME, page: 'wallet', now: NOW });
            const li = Array.from(doc.querySelectorAll('li.lock-row')).find(x => x.getAttribute('data-lock-key') === r.key);
            assert.equal(li.querySelectorAll('[data-cd-eta]').length, 0);
        });
    }
});

describe('T19 screen readers (democracy)', () => {
    const WAIT = () => model(dem([], {}, { until: BLOCK + 300, amount: s(40n * PDEX) }));
    const FREE = () => model(dem([], {}, { until: BLOCK - 1, amount: s(40n * PDEX) }));
    test('ticks change no live region; CL-60 exactly once on the flip to D2; none on entering the waiting state', async () => {
        const x = await world([WAIT(), WAIT(), FREE(), FREE()]);
        const msg = () => x.doc.querySelector('.lock-actions-msg');
        const before = liveTexts(x.doc);
        x.run(70);
        assert.equal(text(rowEl(x.doc, 'Democracy votes').querySelector('.lock-row-main > .lock-line .lock-cd')), CD_COPY['CL-04'], 'waiting');
        assert.deepEqual(liveTexts(x.doc), before);
        await x.reread();
        assert.equal(msg().textContent, '', 'the waiting state is not announced');
        await x.reread();
        assert.equal(msg().textContent, 'Voted PDEX can now be unlocked.');
        msg().textContent = '';
        x.run(60);
        await x.fire();
        await x.reread();
        assert.equal(msg().textContent, '', 'once only');
    });
});
