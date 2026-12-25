// The validator page's Payouts row refreshes itself while the page is open and the tab is visible
// (follow-up to #198, #206 and cto-team/design/payouts-row-compact-spec.md).
//
//   lib/validator-payout.js  slot.refresh(): a quiet re-read of the unpaid route (and, when due or when the unpaid
//                            answer changed, the page's #198 payouts field); the row is repainted in place only when its
//                            markup changed; nothing is read or painted while the payout modal is open or a payout is in
//                            flight. createValidatorPayoutRefresh(): the clock, every VALIDATOR_PAYOUT_REFRESH_MS while
//                            the tab is visible, paused while hidden, backoff on 429 (Retry-After) and on errors.
//   lib/payout-health.js     every cadence, as a named constant in one place.
//   script.js                startValidatorPayoutLive (the page scope stops it), validatorPayoutBusy, and
//                            fetchApiJson's Retry-After.
//
// Cadences are read from the exported constants, never written here as numbers.
import * as UI from '../lib/ui-parts.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { escapeHtml } from '../lib/html-escape.js';
import { bodyOf, stripComments } from './helpers/source.js';
import * as PH from '../lib/payout-health.js';
import * as VP from '../lib/validator-payout.js';
import { VALIDATOR_UNPAID_PER_MIN } from '../lib/validator-payout-api.js';

const SCRIPT = readFileSync(new URL('../script.js', import.meta.url), 'utf8');
const CODE = stripComments(SCRIPT);
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const flush = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r)); };
const pdex = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
const fn = (name) => { assert.equal(typeof VP[name], 'function', `lib/validator-payout.js does not export ${name}()`); return VP[name]; };
const constant = (name) => { assert.ok(Number.isFinite(PH[name]) && PH[name] > 0, `lib/payout-health.js does not export ${name}`); return PH[name]; };

const ALICE = 'espAliceValidatorStash1111111111111111111111111111';
const BOB = 'espBobSigner22222222222222222222222222222222222222';
const route = (eras = [1291, 1292, 1293, 1294], over = {}) => {
    const entries = eras.map(era => ({ era, page: 0, stakers: 10, amount: 100 }));
    return { validator: ALICE, bonded: true, fresh: true, reason: null, activeEra: 1295, indexedEra: 1294, eras: eras.length, pages: eras.length,
        total: eras.length * 100, totalPlanck: String(eras.length * 100) + '000000000000', oldestEra: eras.length ? eras[0] : null, expiresInEras: eras.length ? eras[0] + 85 - 1295 : null,
        truncated: false, entries, ...over };
};
const health = (l, u = 0, o = null) => PH.payoutsView({ l, p: 20, u, o }, { currentEra: 1295, fresh: true });

// A page with the slot, a stub route and a stub #198 read. answers: what the route gives next (a value, an Error, or a
// function returning a promise).
function world({ first = route(), busy = () => false, h = health(1, 4, 1291) } = {}) {
    const win = new Window({ url: 'https://explorer.test/validator/' + ALICE });
    const doc = win.document;
    doc.body.innerHTML = `<div id="validator-payout-action" data-validator="${ALICE}"></div>`;
    const reads = [], healthReads = [], opened = [];
    let next = first, nextHealth = h;
    const give = (v) => (typeof v === 'function' ? v() : v instanceof Error ? Promise.reject(v) : Promise.resolve(v));
    const slot = fn('createValidatorPayoutSlot')({ el: () => doc.getElementById('validator-payout-action'), validator: ALICE, name: 'Alice', returnTo: '/validator/' + ALICE,
        esc: escapeHtml, pdex, health: h, account: () => ({ address: BOB, source: 'polkadot-js', status: 'connected' }), open: (v) => opened.push(v),
        read: (a) => { reads.push(a); return give(next); }, readHealth: (a) => { healthReads.push(a); return give(nextHealth); }, busy: () => busy() });
    const el = () => doc.getElementById('validator-payout-action');
    // A mark on the painted row: a repaint replaces the element, so the mark goes.
    const mark = () => el().querySelector('.payouts-row').setAttribute('data-mark', 'kept');
    const marked = () => !!el().querySelector('.payouts-row[data-mark="kept"]');
    const refresh = (o) => { assert.equal(typeof slot.refresh, 'function', 'the slot has no refresh()'); return slot.refresh(o); };
    return { doc, slot, refresh, reads, healthReads, opened, el, mark, marked, words: () => norm(el().textContent),
        set: (v) => { next = v; }, setHealth: (v) => { nextHealth = v; } };
}

describe('the cadences are named constants in lib/payout-health.js', () => {
    test('VALIDATOR_PAYOUT_REFRESH_MS, VALIDATOR_PAYOUT_HEALTH_REFRESH_MS and VALIDATOR_PAYOUT_BACKOFF_MAX_MS', () => {
        const every = constant('VALIDATOR_PAYOUT_REFRESH_MS');
        assert.ok(constant('VALIDATOR_PAYOUT_HEALTH_REFRESH_MS') >= every, 'the #198 field is read no more often than the row');
        assert.ok(constant('VALIDATOR_PAYOUT_BACKOFF_MAX_MS') >= 2 * every, 'a backoff is longer than the cadence');
        constant('PAYOUT_RECOUNT_MAX_PER_CYCLE');
    });
    test('one open page stays well under the route\'s limit (at most a quarter of it, per minute)', () => {
        const perMinute = 60_000 / constant('VALIDATOR_PAYOUT_REFRESH_MS');
        assert.ok(perMinute <= VALIDATOR_UNPAID_PER_MIN / 4, `${perMinute} reads a minute against a limit of ${VALIDATOR_UNPAID_PER_MIN}`);
    });
    test('lib/validator-payout.js stays import-free and holds no copy of the cadences', () => {
        const src = readFileSync(new URL('../lib/validator-payout.js', import.meta.url), 'utf8');
        assert.ok(!/^\s*import\s/m.test(src));
        assert.ok(!/REFRESH_MS\s*=/.test(src), 'a cadence is defined outside lib/payout-health.js');
    });
});

describe('slot.refresh(): a quiet re-read, repainted in place only when the row changed', () => {
    test('the same answer: one read, no repaint, no Checking flash', async () => {
        const w = world();
        w.slot.load();
        await flush();
        assert.match(w.words(), /^Payouts 4 eras unpaid 400\.0000 PDEX waiting Pay out /);
        w.mark();
        let release;
        w.set(() => new Promise(r => { release = () => r(route()); }));
        const p = w.refresh();
        await flush();
        assert.ok(w.marked(), 'the row was repainted (a Checking state?) while the read was in flight');
        assert.ok(!/Checking/.test(w.words()));
        release();
        const r = await p;
        assert.equal(w.reads.length, 2);
        assert.ok(w.marked(), 'the same row was painted again');
        assert.equal(r && r.ok, true);
        assert.equal(r && r.painted, false);
    });
    test('a payout elsewhere: the row is repainted with the new count, and Pay out opens with the new entries', async () => {
        const w = world({ h: health(3, 4, 1291) });
        w.slot.load();
        await flush();
        assert.match(w.words(), /^Payouts 4 eras unpaid/);
        w.mark();
        w.set(route([1293, 1294]));
        const r = await w.refresh();
        assert.equal(r.painted, true);
        assert.ok(!w.marked());
        assert.match(w.words(), /^Payouts 2 eras unpaid 200\.0000 PDEX waiting Pay out/);
        w.doc.getElementById('validator-payout-btn').click();
        assert.deepEqual(w.opened[0].entries.map(e => e.era), [1293, 1294]);
    });
    test('every era paid: the row says Nothing waiting, with the #198 field read again because the answer changed', async () => {
        const w = world({ h: health(3, 4, 1291) });
        w.slot.load();
        await flush();
        w.set(route([]));
        w.setHealth(health(2));
        await w.refresh();
        assert.equal(w.healthReads.length, 1, 'the unpaid answer changed: the #198 field is read too');
        assert.equal(w.words(), 'Payouts Pays in about 2 eras Nothing waiting');
    });
    test('the #198 field is read only when asked (due) or when the unpaid answer changed', async () => {
        const w = world({ first: route([]), h: health(1) });
        w.slot.load();
        await flush();
        assert.equal(w.words(), 'Payouts Pays within 1 era Nothing waiting');
        await w.refresh();
        assert.equal(w.healthReads.length, 0);
        w.setHealth(health(9));
        await w.refresh({ health: true });
        assert.equal(w.healthReads.length, 1);
        assert.equal(w.words(), 'Payouts Pays in about 9 eras Nothing waiting');
        assert.equal(w.reads.length, 3);
    });
    test('while the payout modal is open or a payout is in flight: nothing is read and nothing is painted', async () => {
        let busy = false;
        const w = world({ busy: () => busy });
        w.slot.load();
        await flush();
        w.mark();
        busy = true;
        w.set(route([1294]));
        const r = await w.refresh();
        assert.equal(w.reads.length, 1, 'read while busy');
        assert.ok(w.marked());
        assert.equal(r.ok, true, 'busy is not a failure');
        // Busy starts while the read is in flight: its answer is not painted.
        busy = false;
        let release;
        w.set(() => new Promise(res => { release = () => res(route([1294])); }));
        const p = w.refresh();
        await flush();
        busy = true;
        release();
        await p;
        assert.ok(w.marked(), 'painted while the modal was open');
        busy = false;
        w.set(route([1294]));
        await w.refresh();
        assert.match(w.words(), /1 era unpaid/);
    });
    test('a failed or limited read keeps the row as it is and reports the failure (for the backoff)', async () => {
        const w = world();
        w.slot.load();
        await flush();
        w.mark();
        const limited = Object.assign(new Error('Too many requests'), { status: 429, retryAfter: '60' });
        w.set(limited);
        const r = await w.refresh();
        assert.equal(r.ok, false);
        assert.equal(r.error, limited);
        assert.ok(w.marked(), 'a failed refresh repainted the row');
        assert.ok(!/Could not load/.test(w.words()));
    });
    test('a refresh recovers a failed first read', async () => {
        const w = world({ first: new Error('down') });
        w.slot.load();
        await flush();
        assert.match(w.words(), /Could not load/);
        w.set(route());
        const r = await w.refresh();
        assert.equal(r.painted, true);
        assert.match(w.words(), /^Payouts 4 eras unpaid 400\.0000 PDEX waiting Pay out /);
        assert.ok(!/Could not load/.test(w.words()));
    });
    test('a disposed slot reads nothing and says so (the clock stops); an answer for another validator is dropped', async () => {
        const w = world();
        w.slot.load();
        await flush();
        w.mark();
        w.set(route([1294], { validator: BOB }));
        await w.refresh();
        assert.ok(w.marked(), 'another validator\'s answer was painted');
        w.slot.dispose();
        const r = await w.refresh();
        assert.equal(r.disposed, true);
        assert.equal(w.reads.length, 2);
    });
    test('pages this visit paid stay hidden after a refresh that still lists them', async () => {
        const w = world();
        w.slot.load();
        await flush();
        w.set(route());
        await w.slot.paid([{ era: 1291, page: 0, validator: ALICE }]);
        await w.refresh();
        assert.match(w.words(), /3 eras unpaid/);
    });
});

// A fake clock: timers fire only when the test says so.
function clock() {
    let t = 0, id = 0;
    const timers = new Map();
    return {
        now: () => t,
        setTimer: (f, ms) => { const k = ++id; timers.set(k, { f, at: t + ms, ms }); return k; },
        clearTimer: (k) => { timers.delete(k); },
        pending: () => Array.from(timers.values()),
        // Moves time to the next timer and fires it.
        async next() {
            const list = Array.from(timers.entries()).sort((a, b) => a[1].at - b[1].at);
            if (!list.length) return false;
            const [k, x] = list[0];
            timers.delete(k);
            t = Math.max(t, x.at);
            x.f();
            await flush();
            return true;
        },
        advance(ms) { t += ms; }
    };
}
function scheduler({ results = () => ({ ok: true }), visible = () => true } = {}) {
    const c = clock();
    const calls = [];
    const watchers = new Set();
    const every = constant('VALIDATOR_PAYOUT_REFRESH_MS');
    const s = fn('createValidatorPayoutRefresh')({
        refresh: (o) => { calls.push({ at: c.now(), ...(o || {}) }); return Promise.resolve(results(calls.length)); },
        every, healthEvery: constant('VALIDATOR_PAYOUT_HEALTH_REFRESH_MS'), maxBackoff: constant('VALIDATOR_PAYOUT_BACKOFF_MAX_MS'),
        visible: () => visible(), watchVisibility: (cb) => { watchers.add(cb); return () => watchers.delete(cb); },
        setTimer: c.setTimer, clearTimer: c.clearTimer, now: c.now
    });
    return { c, s, calls, watchers, every, fire: () => { for (const cb of Array.from(watchers)) cb(); } };
}

describe('createValidatorPayoutRefresh(): the clock', () => {
    test('one read every VALIDATOR_PAYOUT_REFRESH_MS while visible, never two at once', async () => {
        const { c, s, calls, every } = scheduler();
        s.start();
        assert.deepEqual(c.pending().map(p => p.ms), [every], 'the page open read is the slot\'s own; the clock starts one cadence later');
        for (let i = 0; i < 4; i++) await c.next();
        assert.deepEqual(calls.map(x => x.at), [every, 2 * every, 3 * every, 4 * every]);
        assert.equal(c.pending().length, 1);
    });
    test('the #198 field is asked for once VALIDATOR_PAYOUT_HEALTH_REFRESH_MS has passed', async () => {
        const { c, s, calls } = scheduler();
        const healthEvery = constant('VALIDATOR_PAYOUT_HEALTH_REFRESH_MS');
        s.start();
        while (c.now() < 3 * healthEvery) await c.next();
        const due = calls.filter(x => x.health).map(x => x.at);
        assert.ok(due.length >= 2, `asked ${due.length} times`);
        for (let i = 1; i < due.length; i++) assert.ok(due[i] - due[i - 1] >= healthEvery);
        assert.ok(due[0] >= healthEvery);
    });
    test('paused while the tab is hidden; on return it resumes, never sooner than the cadence', async () => {
        let shown = true;
        const { c, s, calls, every, fire } = scheduler({ visible: () => shown });
        s.start();
        await c.next();
        assert.equal(calls.length, 1);
        shown = false;
        fire();
        await c.next();
        assert.equal(calls.length, 1, 'read while hidden');
        assert.equal(c.pending().length, 0, 'a hidden tab keeps no clock running');
        c.advance(10 * every);
        shown = true;
        fire();
        assert.equal(c.pending().length, 1);
        await c.next();
        assert.equal(calls.length, 2);
        fire();
        fire();
        assert.equal(c.pending().length, 1, 'visibility events never stack timers');
        const t = c.now();
        await c.next();
        assert.ok(c.now() - t >= every, 'resumed sooner than the cadence');
    });
    test('429: waits at least Retry-After and at least twice the cadence; errors back off and are capped; success resets', async () => {
        const every = constant('VALIDATOR_PAYOUT_REFRESH_MS');
        const max = constant('VALIDATOR_PAYOUT_BACKOFF_MAX_MS');
        const retryAfterS = Math.ceil((3 * every) / 1000);
        const plan = [
            { ok: false, error: Object.assign(new Error('limited'), { status: 429, retryAfter: String(retryAfterS) }) },
            { ok: false, error: new Error('down') }, { ok: false, error: new Error('down') }, { ok: false, error: new Error('down') },
            { ok: false, error: new Error('down') }, { ok: false, error: new Error('down') }, { ok: false, error: new Error('down') },
            { ok: true }, { ok: true }
        ];
        const { c, s, calls } = scheduler({ results: (n) => plan[n - 1] || { ok: true } });
        s.start();
        const gaps = [];
        for (let i = 0; i < plan.length; i++) { const t = c.now(); await c.next(); gaps.push(c.now() - t); }
        assert.equal(calls.length, plan.length);
        // gaps[i] is the wait before read i + 1; the wait after read 1 (the 429) is gaps[1].
        assert.ok(gaps[1] >= retryAfterS * 1000, 'Retry-After not respected');
        assert.ok(gaps[1] >= 2 * every);
        assert.ok(gaps[2] > every && gaps[3] >= gaps[2], 'errors back off');
        assert.ok(gaps.every(g => g <= Math.max(max, retryAfterS * 1000)), 'over the cap');
        assert.ok(gaps.slice(2, 8).some(g => g === max), 'the cap is reached');
        assert.equal(gaps[8], every, 'a success resets the cadence');
    });
    test('stop(): no timer, no read, the visibility listener is released; a disposed slot stops the clock', async () => {
        const { c, s, calls, watchers, fire } = scheduler();
        s.start();
        assert.equal(watchers.size, 1);
        s.stop();
        assert.equal(c.pending().length, 0);
        assert.equal(watchers.size, 0);
        fire();
        assert.equal(c.pending().length, 0);
        const d = scheduler({ results: () => ({ ok: true, disposed: true }) });
        d.s.start();
        await d.c.next();
        assert.equal(d.calls.length, 1);
        assert.equal(d.c.pending().length, 0, 'the clock kept running for a disposed slot');
        assert.equal(d.watchers.size, 0);
        assert.equal(calls.length, 0);
    });
    test('a stop while a read is in flight schedules nothing after it', async () => {
        const c = clock();
        let release;
        const s = fn('createValidatorPayoutRefresh')({ refresh: () => new Promise(r => { release = () => r({ ok: true }); }), every: constant('VALIDATOR_PAYOUT_REFRESH_MS'),
            visible: () => true, watchVisibility: () => () => {}, setTimer: c.setTimer, clearTimer: c.clearTimer, now: c.now });
        s.start();
        await c.next();
        s.stop();
        release();
        await flush();
        assert.equal(c.pending().length, 0);
    });
});

describe('script.js glue', () => {
    test('imports: the cadences from lib/payout-health.js, the clock from lib/validator-payout.js', () => {
        const imp = (mod) => (CODE.match(new RegExp(`import \\{([^}]*)\\} from '\\./lib/${mod}\\.js'`)) || [])[1] || '';
        for (const k of ['VALIDATOR_PAYOUT_REFRESH_MS', 'VALIDATOR_PAYOUT_HEALTH_REFRESH_MS', 'VALIDATOR_PAYOUT_BACKOFF_MAX_MS']) assert.match(imp('payout-health'), new RegExp(`\\b${k}\\b`));
        assert.match(imp('validator-payout'), /\bcreateValidatorPayoutRefresh\b/);
    });
    test('mountValidatorPayout hands the slot the busy guard and the #198 read, then starts the live refresh', () => {
        const body = bodyOf(CODE, 'mountValidatorPayout');
        assert.match(body, /busy: \(\) => validatorPayoutBusy\(\)/);
        assert.match(body, /readHealth: /);
        assert.match(body, /startValidatorPayoutLive\(slot\)/);
        assertNoTimers(body);
    });
    function assertNoTimers(src) { assert.ok(!/\bset(Timeout|Interval)\b/.test(src), 'a bare timer in the glue'); }

    // startValidatorPayoutLive and validatorPayoutBusy, lifted into a vm with stubs.
    function lifted({ visibility = 'visible', modal = 'none', run = null } = {}) {
        const win = new Window({ url: 'https://explorer.test/validator/' + ALICE });
        const doc = win.document;
        doc.body.innerHTML = `<div id="payout-modal" style="display: ${modal};"></div>`;
        Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => visibility });
        const made = [], scoped = [];
        const ctx = vm.createContext({ document: doc, payoutRun: run, pageScope: { add: (f) => scoped.push(f) },
            VALIDATOR_PAYOUT_REFRESH_MS: PH.VALIDATOR_PAYOUT_REFRESH_MS, VALIDATOR_PAYOUT_HEALTH_REFRESH_MS: PH.VALIDATOR_PAYOUT_HEALTH_REFRESH_MS, VALIDATOR_PAYOUT_BACKOFF_MAX_MS: PH.VALIDATOR_PAYOUT_BACKOFF_MAX_MS,
            createValidatorPayoutRefresh: (o) => { const h = { o, started: 0, stopped: 0, start() { h.started++; }, stop() { h.stopped++; } }; made.push(h); return h; } });
        vm.runInContext([bodyOf(SCRIPT, 'startValidatorPayoutLive'), bodyOf(SCRIPT, 'validatorPayoutBusy'), 'globalThis.__live = startValidatorPayoutLive; globalThis.__busy = validatorPayoutBusy;'].join('\n'), ctx);
        return { ctx, doc, made, scoped, setVisibility: (v) => { visibility = v; } };
    }
    test('startValidatorPayoutLive: the constants, the visible tab, the visibility event, and the page scope stops it', () => {
        assertNoTimers(bodyOf(CODE, 'startValidatorPayoutLive'));
        const L = lifted();
        const refreshed = [];
        L.ctx.__live({ refresh: (o) => { refreshed.push(o); return Promise.resolve({ ok: true }); } });
        assert.equal(L.made.length, 1);
        const o = L.made[0].o;
        assert.equal(o.every, PH.VALIDATOR_PAYOUT_REFRESH_MS);
        assert.equal(o.healthEvery, PH.VALIDATOR_PAYOUT_HEALTH_REFRESH_MS);
        assert.equal(o.maxBackoff, PH.VALIDATOR_PAYOUT_BACKOFF_MAX_MS);
        assert.equal(L.made[0].started, 1);
        o.refresh({ health: true });
        assert.deepEqual(refreshed, [{ health: true }]);
        assert.equal(o.visible(), true);
        L.setVisibility('hidden');
        assert.equal(o.visible(), false);
        let seen = 0;
        const un = o.watchVisibility(() => { seen++; });
        L.doc.dispatchEvent(new L.doc.defaultView.Event('visibilitychange'));
        assert.equal(seen, 1);
        un();
        L.doc.dispatchEvent(new L.doc.defaultView.Event('visibilitychange'));
        assert.equal(seen, 1, 'the listener outlived the page');
        assert.ok(L.scoped.length >= 1);
        L.scoped.forEach(f => f());
        assert.equal(L.made[0].stopped, 1, 'leaving the page does not stop the clock');
    });
    test('validatorPayoutBusy: the payout modal open, or a payout signing in flight', () => {
        assert.equal(lifted().ctx.__busy(), false);
        assert.equal(lifted({ modal: 'flex' }).ctx.__busy(), true, 'the modal is open');
        assert.equal(lifted({ run: { seq: { view: () => ({ phase: 'signing' }) } } }).ctx.__busy(), true, 'a payout is in flight');
        assert.equal(lifted({ run: { seq: { view: () => ({ phase: 'finished' }) } } }).ctx.__busy(), false);
    });
    test('fetchApiJson keeps the Retry-After of a refused request on the error', async () => {
        const ctx = vm.createContext({ fetch: async () => ({ ok: false, status: 429, headers: { get: (k) => (/^retry-after$/i.test(k) ? '60' : null) } }),
            parseJsonResponse: async () => ({ error: 'Too many requests for unpaid payouts. Try again in a minute.' }), Error });
        vm.runInContext('async ' + bodyOf(SCRIPT, 'fetchApiJson') + '\nglobalThis.__f = fetchApiJson;', ctx);
        await assert.rejects(() => ctx.__f('/api/validator/x/unpaid-payouts'), (e) => e.status === 429 && String(e.retryAfter) === '60');
    });
    test('the R6 guards: the only timer is the injected clock of lib/validator-payout.js, on the allow list', () => {
        const src = readFileSync(new URL('../lib/validator-payout.js', import.meta.url), 'utf8');
        const lines = src.split('\n').filter(l => !/^\s*(\/\/|\*)/.test(l) && /\bset(Timeout|Interval)\b/.test(l));
        assert.equal(lines.length, 1, lines.join('\n'));
        assert.ok(!/setInterval/.test(lines[0]), 'a fixed interval: the clock is a chain of timeouts so it can back off');
    });
});

describe('review fixes: the late page answer, the skipped health read, focus, and the health cadence', () => {
    const PAGE_A = 'espAliceValidatorStash1111111111111111111111111111';
    const PAGE_B = 'espBobValidatorStash333333333333333333333333333333';
    const pageData = (address) => ({ address, controller: BOB, identity: 'Unknown', triggers: [], scorecard: null, history: [], payouts: health(1) });

    // fetchValidatorDetails and the mount of the row, lifted into a vm: the real slot and clock on a fake timer.
    function page() {
        const win = new Window({ url: 'https://explorer.test/validator/' + PAGE_A });
        const doc = win.document;
        doc.body.innerHTML = '<div id="validator-details-container"></div>';
        Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => 'visible' });
        const listeners = [];
        const add = doc.addEventListener.bind(doc);
        doc.addEventListener = (type, cb, ...rest) => { if (type === 'visibilitychange') listeners.push(cb); return add(type, cb, ...rest); };
        const c = clock();
        const answers = new Map();
        const errors = [], mounted = [];
        const ctx = vm.createContext({ console, Promise, Math, encodeURIComponent, Error, document: doc,
            fetchApiJson: (url) => {
                if (url.endsWith('/unpaid-payouts')) return Promise.resolve(route([]));
                return new Promise((resolve, reject) => answers.set(url.split('/').pop(), { resolve, reject }));
            },
            releaseChart() {}, validatorChartSlot: {}, updateSeoMeta() {}, renderKey: (d) => JSON.stringify(d), stakingEscapeHtml: escapeHtml, stakingFormatPDEX: pdex,
            stakingShortAddress: (a) => a.slice(0, 8), payoutLineHtml: PH.payoutLineHtml, copyBtnHtml: UI.copyBtnHtml, formatNominatorApy: () => null, watchlistStarButton: () => '', renderValidatorScorecard: () => '',
            mountValidatorManageLink: (d) => mounted.push(d.address), stateLine: () => '', mountValidatorAddControl() {}, renderValidatorChart() {}, copyToClipboard() {},
            renderApiError: (el, e) => { errors.push(e.message); el.textContent = 'ERR ' + e.message; },
            walletSession: { getActiveAccount: () => null, onActiveAccountChange: () => () => {} }, isSameAddress: (a, b) => a === b, openValidatorPayoutModal() {}, payoutRun: null,
            pageScope: { add() {} }, payoutReview: { look: () => null, row: () => null }, createValidatorPayoutSlot: VP.createValidatorPayoutSlot,
            createValidatorPayoutRefresh: (o) => VP.createValidatorPayoutRefresh({ ...o, setTimer: c.setTimer, clearTimer: c.clearTimer, now: c.now }),
            VALIDATOR_PAYOUT_REFRESH_MS: PH.VALIDATOR_PAYOUT_REFRESH_MS, VALIDATOR_PAYOUT_HEALTH_REFRESH_MS: PH.VALIDATOR_PAYOUT_HEALTH_REFRESH_MS, VALIDATOR_PAYOUT_BACKOFF_MAX_MS: PH.VALIDATOR_PAYOUT_BACKOFF_MAX_MS });
        vm.runInContext(['let routeGeneration = 0;', 'const itemPager = { mount() {} };', 'let validatorPayoutSlot = null;', 'async ' + bodyOf(SCRIPT, 'fetchValidatorDetails'),
            bodyOf(SCRIPT, 'mountValidatorPayout'), bodyOf(SCRIPT, 'startValidatorPayoutLive'), bodyOf(SCRIPT, 'validatorPayoutBusy'),
            'globalThis.__open = fetchValidatorDetails; globalThis.__navigate = () => { routeGeneration++; };'].join('\n'), ctx);
        const open = (a) => { ctx.__navigate(); return ctx.__open(a); };
        return { doc, open, navigate: () => ctx.__navigate(), answers, errors, mounted, listeners, c, container: () => doc.getElementById('validator-details-container') };
    }

    test('an answer in time mounts the row and starts the clock (the harness)', async () => {
        const p = page();
        const a = p.open(PAGE_A);
        p.answers.get(PAGE_A).resolve(pageData(PAGE_A));
        await a;
        await flush();
        assert.deepEqual(p.mounted, [PAGE_A]);
        assert.equal(p.c.pending().length, 1);
        assert.equal(p.listeners.length, 1);
    });
    test('a slow answer for A after navigation to B mounts nothing and starts no timer', async () => {
        const p = page();
        const a = p.open(PAGE_A);
        const b = p.open(PAGE_B);
        p.answers.get(PAGE_A).resolve(pageData(PAGE_A));
        await a;
        await flush();
        assert.deepEqual(p.mounted, []);
        assert.equal(p.c.pending().length, 0, 'a live timer was started for a page that is gone');
        assert.equal(p.listeners.length, 0, 'a visibility listener was added for a page that is gone');
        assert.equal(p.doc.getElementById('validator-payout-action'), null);
        p.answers.get(PAGE_B).resolve(pageData(PAGE_B));
        await b;
        await flush();
        assert.deepEqual(p.mounted, [PAGE_B]);
        assert.equal(p.c.pending().length, 1);
    });
    test('a slow answer after leaving the validator pages mounts nothing, and a late failure draws no error', async () => {
        const p = page();
        const a = p.open(PAGE_A);
        p.navigate();
        p.answers.get(PAGE_A).resolve(pageData(PAGE_A));
        await a;
        await flush();
        assert.deepEqual(p.mounted, []);
        assert.equal(p.c.pending().length, 0);
        const b = p.open(PAGE_B);
        p.navigate();
        p.answers.get(PAGE_B).reject(new Error('down'));
        await b;
        assert.deepEqual(p.errors, []);
    });

    test('a tick skipped (modal open or signing) keeps the #198 read due', async () => {
        const healthEvery = constant('VALIDATOR_PAYOUT_HEALTH_REFRESH_MS');
        let skipped = 0;
        let sched;
        sched = scheduler({ results: (n) => {
            if (sched.calls[n - 1].health && skipped < 2) { skipped++; return { ok: true, painted: false, skipped: true }; }
            return { ok: true };
        } });
        const { c, s, calls } = sched;
        s.start();
        while (c.now() < healthEvery) await c.next();
        await c.next();
        await c.next();
        await c.next();
        const first = calls.findIndex(x => x.health);
        assert.deepEqual(calls.slice(first, first + 4).map(x => x.health), [true, true, true, false]);
    });
    test('slot.refresh() says it skipped while busy', async () => {
        let busy = false;
        const w = world({ busy: () => busy });
        w.slot.load();
        await flush();
        busy = true;
        assert.equal((await w.refresh({ health: true })).skipped, true);
    });

    test('a repaint keeps keyboard focus on the Pay out button', async () => {
        const w = world({ h: health(3, 4, 1291) });
        w.slot.load();
        await flush();
        const before = w.doc.getElementById('validator-payout-btn');
        before.focus();
        assert.ok(w.doc.activeElement === before);
        w.set(route([1293, 1294]));
        assert.equal((await w.refresh()).painted, true);
        const after = w.doc.getElementById('validator-payout-btn');
        assert.ok(after !== before);
        assert.ok(w.doc.activeElement === after, 'focus was lost by the repaint');
    });
    test('a repaint does not take focus the button did not have', async () => {
        const w = world({ h: health(3, 4, 1291) });
        w.slot.load();
        await flush();
        const other = w.doc.createElement('input');
        w.doc.body.appendChild(other);
        other.focus();
        w.set(route([1293, 1294]));
        await w.refresh();
        assert.ok(w.doc.activeElement === other);
    });

    test('the #198 field (a chain reading route) is re-read at most every five minutes', () => {
        assert.ok(constant('VALIDATOR_PAYOUT_HEALTH_REFRESH_MS') >= 300_000);
    });
});
