// Countdown, package 2 (cto-team/plans/2026-11-29-unstaking-countdown.md section 12.6): the proxy announcement deposit
// (K27). A proxy that announced a call can execute it at the announcement's height + the proxy's delay. The locks read
// keeps the announcement list (Proxy.Announcements already read for the deposit) and reads Proxy.Proxies(real) once per
// distinct real (at most 32) for the delay, the longest when there are several entries; any read that fails gives no
// timer, never a guess. CL-42 comes only from a read. K17 and K18 (motion deposits) are dropped: mainnet 394 has no
// CostOf entry in Council or TechnicalCommittee (state_getKeysPaged, 2026-11-30), so nothing on chain to count down.
// Same rules as package 1: display only, no read at zero. Addresses are made-up.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { describeAccountLocks } from '../lib/balance-locks.js';
import { readAccountLocks } from '../lib/balance-locks-chain.js';
import { lockDisplay } from '../lib/lock-rows.js';
import { mountBalanceLocks, renderBalanceLocks } from '../lib/balance-locks-view.js';
import { createCountdownTick } from '../lib/countdown-tick.js';
import { CD_COPY, countdownText } from '../lib/countdown-text.js';

const PDEX = 10n ** 12n;
const s = (v) => v.toString();
const MIN = 60000, H = 60 * MIN;
const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);
const BLOCK = 2_000_000, BMS = 12000;
const ME = 'esm9mgCefMrQ2EbGGyMNXGAFA3vnRGDid7GheURpcFRTjyokX';
const R1 = 'esmY9ZU5xPLb8urxWNBq89tPvEAG3CZm4KboeysfVgQuEw1io';
const R2 = 'esoBQPjDMDp6dWZWzFmJ5grTsXGU7vqXCxBTqdmhsqwKgBXK7';
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');

function snap(proxy) {
    return { address: ME, now: NOW, free: s(100n * PDEX), reserved: s(PDEX), frozen: '0', ed: s(PDEX), block: BLOCK, blockMs: BMS, bondingDays: 28, eraMs: 86400000, termDuration: 50400,
        locks: [], freezes: [], holds: [], reserves: [],
        staking: { bonded: false, total: '0', active: '0', unlocking: '0', chunks: [], currentEra: null, activeEra: null, activeEraStart: null, spans: 0, controller: null, stash: null },
        democracy: null, elections: null, identity: null, proxy, pallets: { vesting: false, ormlVesting: false } };
}
const model = (proxy) => ({ address: ME, ...describeAccountLocks(snap(proxy)), freshness: { v: 1, chainHead: 1 } });
const P = (announcements) => ({ deposit: '0', count: 0, announcementDeposit: s(PDEX), announcements });
const k27 = (m) => lockDisplay(m, { canSign: true, connected: ME, now: NOW }).groups.flatMap(g => g.rows).find(r => r.kindId === 'K27');

// A chain with Proxy.Announcements for ME and Proxy.Proxies per real; records every read.
function fakeApi({ anns = [], proxies = {}, failProxies = false, noAnnouncements = false } = {}) {
    const calls = [];
    const n = (v) => ({ toString: () => String(v), toNumber: () => Number(v) });
    return {
        calls,
        consts: { balances: { existentialDeposit: n(PDEX) }, babe: { expectedBlockTime: n(BMS), epochDuration: n(1200) }, staking: { sessionsPerEra: n(6), bondingDuration: n(28) } },
        tx: {},
        query: {
            system: { account: async () => ({ data: { free: n(PDEX), reserved: n(PDEX), frozen: n(0) } }), number: async () => n(BLOCK) },
            proxy: {
                proxies: async (who) => {
                    calls.push(['proxies', String(who)]);
                    if (String(who) === ME) return [[], n(0)];
                    if (failProxies) throw new Error('proxies failed');
                    return [(proxies[String(who)] || []).map(p => ({ delegate: { toString: () => p.delegate }, proxyType: { toString: () => p.type || 'Any' }, delay: n(p.delay) })), n(PDEX)];
                },
                ...(noAnnouncements ? {} : { announcements: async (who) => { calls.push(['announcements', String(who)]); return [anns.map(a => ({ real: { toString: () => a.real }, callHash: { toHex: () => '0x' + '11'.repeat(32) }, height: n(a.height) })), n(PDEX)]; } })
            }
        }
    };
}

describe('the read: the announcement list and each real\'s delay for this proxy (the longest)', () => {
    test('two announcements under R1 and one under R2: one Proxies read per distinct real; the longest delay of the entries for this proxy', async () => {
        const api = fakeApi({ anns: [{ real: R1, height: BLOCK - 100 }, { real: R1, height: BLOCK - 10 }, { real: R2, height: BLOCK - 5000 }],
            proxies: { [R1]: [{ delegate: ME, delay: 300 }, { delegate: ME, delay: 600, type: 'Staking' }, { delegate: R2, delay: 9000 }], [R2]: [{ delegate: ME, delay: 1000 }] } });
        const snapshot = await readAccountLocks(api, ME);
        assert.deepEqual(snapshot.proxy.announcements, [{ real: R1, height: BLOCK - 100, delay: 600 }, { real: R1, height: BLOCK - 10, delay: 600 }, { real: R2, height: BLOCK - 5000, delay: 1000 }]);
        assert.deepEqual(api.calls.filter(c => c[0] === 'proxies' && c[1] !== ME).map(c => c[1]).sort(), [R1, R2].sort());
        assert.equal(snapshot.proxy.announcementDeposit, s(PDEX), 'the deposit as before');
    });
    test('a Proxies read that fails, or a real with no entry for this proxy: delay null (no timer); no announcements: an empty list', async () => {
        const failed = await readAccountLocks(fakeApi({ anns: [{ real: R1, height: BLOCK - 100 }], failProxies: true }), ME);
        assert.deepEqual(failed.proxy.announcements, [{ real: R1, height: BLOCK - 100, delay: null }]);
        const none = await readAccountLocks(fakeApi({ anns: [{ real: R1, height: BLOCK - 100 }], proxies: { [R1]: [{ delegate: R2, delay: 50 }] } }), ME);
        assert.deepEqual(none.proxy.announcements, [{ real: R1, height: BLOCK - 100, delay: null }]);
        const empty = await readAccountLocks(fakeApi({ anns: [] }), ME);
        assert.deepEqual(empty.proxy.announcements, []);
    });
    test('at most 32 distinct reals are read', async () => {
        const reals = Array.from({ length: 40 }, (_, i) => `real-${i}`);
        const api = fakeApi({ anns: reals.map((real, i) => ({ real, height: BLOCK - i })), proxies: Object.fromEntries(reals.map(r => [r, [{ delegate: ME, delay: 10 }]])) });
        const snapshot = await readAccountLocks(api, ME);
        assert.equal(api.calls.filter(c => c[0] === 'proxies' && c[1] !== ME).length, 32);
        assert.equal(snapshot.proxy.announcements.filter(a => a.delay == null).length, 8, 'the rest have no timer');
    });
});

describe('the model and the K27 row', () => {
    test('model.announce: the next executable block after this one, its eta, and how many are executable now', () => {
        const m = model(P([{ real: R1, height: BLOCK - 100, delay: 600 }, { real: R1, height: BLOCK - 10, delay: 600 }, { real: R2, height: BLOCK - 5000, delay: 1000 }, { real: R2, height: BLOCK, delay: null }]));
        assert.deepEqual(m.announce, { next: { block: BLOCK + 500, eta: NOW + 500 * BMS }, ready: 1 });
        assert.equal(model(P([])).announce, null);
        assert.equal(model({ deposit: '0', count: 0, announcementDeposit: s(PDEX) }).announce, null, 'the list not read: no timer');
    });
    test('K27: cd CL-40 for the next call; CL-42 only for calls a read shows executable; the line unchanged', () => {
        const m = model(P([{ real: R1, height: BLOCK - 100, delay: 600 }, { real: R2, height: BLOCK - 5000, delay: 1000 }, { real: R2, height: BLOCK - 9000, delay: 1000 }]));
        const r = k27(m);
        assert.deepEqual(r.cd, { eta: NOW + 500 * BMS, basis: 'blocks', form: 'announce', vars: {} });
        assert.equal(r.note, '2 announced calls can be executed now from a wallet app.');
        assert.equal(r.line, 'Deposit for announced proxy calls. Returns when the call is executed or the announcement is removed.');
        assert.equal(r.action, null, 'no button on the explorer');
        const doc = new Window().document;
        doc.body.innerHTML = renderBalanceLocks(m, { helpIcon: () => '', canSign: true, connected: ME, page: 'wallet', now: NOW });
        const li = doc.querySelector(`li[data-lock-key="${r.key}"]`);
        const cds = Array.from(li.querySelectorAll('.lock-line > .lock-cd')).map(text);
        assert.deepEqual(cds, ['2 announced calls can be executed now from a wallet app.', `The next announced call can be executed in about 1 hour 40 minutes (${day(NOW + 100 * MIN)}).`]);
        // Moved for the live clock (spec 13.8): the aria-hidden clock in front of CL-40 carries data-cd-eta too; one sentence ticks.
        assert.equal(li.querySelectorAll('.cd-text[data-cd-eta]').length, 1, 'CL-42 is static');
        const one = k27(model(P([{ real: R1, height: BLOCK - 900, delay: 600 }])));
        assert.deepEqual([one.cd, one.note], [null, '1 announced call can be executed now from a wallet app.']);
        const unknown = k27(model(P([{ real: R1, height: BLOCK - 100, delay: null }])));
        assert.deepEqual([unknown.cd, unknown.note], [null, null]);
    });
    test('the CL-40 to CL-42 strings, verbatim, no dash', () => {
        assert.equal(CD_COPY['CL-40'], 'The next announced call can be executed in about {left} ({date}).');
        assert.equal(CD_COPY['CL-41'], 'An announced call can be executed any moment now: waiting for the chain.');
        assert.equal(CD_COPY['CL-42'], '{n} announced {calls} can be executed now from a wallet app.');
        for (const id of ['CL-40', 'CL-41', 'CL-42']) assert.doesNotMatch(CD_COPY[id], /[\u2013\u2014]/);
        assert.equal(countdownText({ eta: NOW + 8 * 86400000, basis: 'blocks', form: 'announce' }, NOW), `The next announced call can be executed in about 8 days (${day(NOW + 8 * 86400000)}).`);
    });
});

describe('zero never acts (K27)', () => {
    test('ticks past the eta: CL-41, no button, no read, no live region moved; only a read brings CL-42', async () => {
        const w = new Window({ url: 'https://explorer.test/wallet' });
        const doc = w.document;
        doc.body.innerHTML = '<div id="slot"></div>';
        let t = NOW, seq = 0;
        const live = new Map();
        const queue = [model(P([{ real: R1, height: BLOCK - 100, delay: 600 }])), model(P([{ real: R1, height: BLOCK - 100, delay: 600 }]))];
        let reads = 0;
        const tick = createCountdownTick({ doc, now: () => t, visible: () => true, setEvery: (f) => { const id = ++seq; live.set(id, f); return id; }, clearEvery: (id) => live.delete(id) });
        const opts = { fetchJson: async () => { reads++; return queue.length > 1 ? queue.shift() : queue[0]; }, helpIcon: () => '', page: 'wallet', now: () => t, setTimer: () => 0, clearTimer: () => {}, reducedMotion: () => true, touch: tick.touch,
            actions: { submit: async () => {}, connected: () => ME, isSame: (a, b) => a === b, api: () => { throw new Error('no chain read from a countdown'); } } };
        await mountBalanceLocks(doc.getElementById('slot'), ME, opts);
        for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r));
        const before = reads, buttons = doc.querySelectorAll('button').length, status = text(doc.querySelector('.lock-actions-msg'));
        for (let i = 0; i < 200; i++) { t += MIN; for (const f of [...live.values()]) f(); }
        const li = Array.from(doc.querySelectorAll('li.lock-row')).find(x => text(x.querySelector('.lock-name')) === 'Proxy announcement deposit');
        assert.equal(text(li.querySelector('.lock-cd')), CD_COPY['CL-41']);
        assert.doesNotMatch(text(li), /can be executed now/, 'CL-42 never from the timer');
        assert.deepEqual([reads - before, doc.querySelectorAll('button').length, text(doc.querySelector('.lock-actions-msg'))], [0, buttons, status]);
    });
});
