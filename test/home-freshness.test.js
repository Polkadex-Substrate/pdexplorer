// Home marks network figures that are not current (#282): the Cached chip on Average APY, over the era and stakers strip
// and beside Network information, when /api/network-info answers with old figures or cannot be read.
import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { runPage, parse, INDEX_HTML } from './helpers/head-page.js';

const mod = await import('../lib/home-freshness.js').then(m => ({ ...m }), () => ({}));
const need = (n) => { assert.equal(typeof mod[n], 'function', n + ' is not exported'); return mod[n]; };

const NOW = Date.now(), MIN = 60000, HOUR = 60 * MIN;
const info = { activeEra: 1914, validators: { active: 200, total: 301 }, nominators: { active: 1468, total: 2371 }, maxActiveStake: 216465, avgValidatorCommission: 50, minStake: 1, averageStake: 2, avgStakePerAccount: 3, totalBondingPercent: 28, totalUnbonding: 4, lastEraRewardsTotal: 5 };
const answer = (over) => ({ '/api/network-info': { status: 'Synced', lastSync: NOW, networkInfo: info, ...over } });
const failed = { '/api/network-info': { __throw: true } };
const snapshot = JSON.stringify({ savedAt: NOW - 3 * 24 * HOUR, currentEra: 1900, validatorsActive: 199, validatorsTotal: 300, nominatorsActive: 1400, nominatorsTotal: 2300, maxActiveStakePdex: 200000, avgApyPercent: 10 });
const seeded = { pdex_home_snapshot: snapshot };

const SCENES = {
    error: { api: answer({ status: 'Error', error: 'Internal error.' }) },
    good: { api: answer({}) },
    goodOverSnapshot: { api: answer({}), seed: seeded },
    staleFresh: { api: answer({ status: 'Stale', lastSync: NOW - 7 * MIN }) },
    staleOld: { api: answer({ status: 'Stale', lastSync: NOW - 3 * HOUR }) },
    // The answer's own Date header is the clock: an hour-old lastSync beside an hour-old Date is current.
    serverClock: { api: answer({ lastSync: NOW - HOUR, __headers: { date: new Date(NOW - HOUR + MIN).toUTCString() } }) },
    // A copy kept on the way for half an hour: its Date is as old as it is, Age says so.
    keptCopy: { api: answer({ lastSync: NOW - 31 * MIN, __headers: { date: new Date(NOW - 30 * MIN).toUTCString(), age: '1800' } }) },
    waiting: { api: { '/api/network-info': { __hang: true } }, seed: seeded },
    noFigures: { api: answer({ networkInfo: null }), seed: seeded },
    failedSeeded: { api: failed, seed: seeded },
    failedNothing: { api: failed },
    errorNoFigures: { api: answer({ status: 'Error', error: 'Internal error.', networkInfo: null }), seed: seeded },
    oldOverSnapshot: { api: answer({ status: 'Error', error: 'Internal error.' }), seed: seeded }
};
const P = {};
before(async () => {
    const jobs = Object.entries(SCENES);
    const steps = [{ wait: 200 }, { dump: '.page-section[data-page="home"]' }, { js: 'localStorage.getItem("pdex_home_snapshot")' }];
    await Promise.all([0, 1].map(async () => {
        while (jobs.length) { const [k, s] = jobs.shift(); P[k] = await runPage({ path: '', ...s, steps, seed: { pdex_tour_seen_v1: '1', ...s.seed } }); }
    }));
}, { timeout: 400000 });

const CHIP = '.ui-chip.is-wait';
// Which of the three groups carry the chip on a drawn Home.
function marks(d) {
    const apy = d.getElementById('home-avg-apy').closest('.stat-card').querySelector('h3');
    const strip = d.querySelector('[aria-label="Era and stakers"]').previousElementSibling;
    const network = d.querySelector('.network-details-section h2');
    const has = (e) => !!e && !e.closest('[hidden]') && Array.from(e.querySelectorAll(CHIP)).some(c => c.textContent.trim() === 'Cached' && c.querySelector('.bx-time-five'));
    return { apy: has(apy), strip: has(strip), network: has(network) };
}
const page = (k) => { assert.ok(P[k].dumps[0], `${k}: ${P[k].errors.join(' | ')}`); return parse(P[k].dumps[0]).document; };
const ALL = { apy: true, strip: true, network: true }, NONE = { apy: false, strip: false, network: false };

describe('which figures are marked', () => {
    test('an error answer that still has figures marks all three groups, one chip each', () => {
        const d = page('error');
        assert.equal(d.getElementById('network-current-era').textContent, '1914');
        assert.deepEqual(marks(d), ALL);
        assert.equal(d.querySelectorAll(CHIP).length, 3);
    });
    test('a good answer marks none, also over figures of the last visit', () => {
        for (const k of ['good', 'goodOverSnapshot']) {
            assert.deepEqual(marks(page(k)), NONE, k);
            assert.equal(page(k).querySelectorAll('.ui-chip.is-wait').length, 0, k);
        }
    });
    test('Stale with a fresh lastSync is normal; with one hours old the figures are marked', () => {
        assert.deepEqual(marks(page('staleFresh')), NONE);
        assert.deepEqual(marks(page('staleOld')), ALL);
    });
    test("the age is measured by the answer's Date header, not the visitor's clock", () => {
        assert.deepEqual(marks(page('serverClock')), NONE);
    });
    test('a copy kept on the way is as old as its Age says', () => {
        assert.deepEqual(marks(page('keptCopy')), ALL);
    });
    test('while the answer is awaited, Average APY of the last visit is marked and the page does not move', () => {
        const d = page('waiting');
        assert.equal(d.getElementById('home-avg-apy').textContent, '10.00%');
        assert.deepEqual(marks(d), { apy: true, strip: false, network: false });
    });
    test('an answer without figures and without an error leaves the marks of the last visit alone', () => {
        assert.deepEqual(marks(page('noFigures')), { apy: true, strip: false, network: false });
    });
    test('a failed read marks what is on screen from the last visit, and not the dashes of Network information', () => {
        for (const k of ['failedSeeded', 'errorNoFigures']) assert.deepEqual(marks(page(k)), { apy: true, strip: true, network: false }, k);
    });
    test('a failed read with nothing from the last visit marks nothing', () => {
        assert.deepEqual(marks(page('failedNothing')), NONE);
    });
});

describe('the last-visit snapshot', () => {
    test('an old answer does not renew it; a good one does', () => {
        assert.equal(P.oldOverSnapshot.dumps[1], snapshot);
        assert.equal(JSON.parse(P.goodOverSnapshot.dumps[1]).currentEra, 1914);
        assert.equal(P.error.dumps[1], null);
    });
});

describe('lib/home-freshness.js', () => {
    test('isOld: an error, or a lastSync more than 20 minutes before now', () => {
        const isOld = need('isOld'), now = 1e12;
        assert.equal(isOld({ error: 'x' }, now), true);
        assert.equal(isOld({ status: 'Error' }, now), true);
        assert.equal(isOld({ lastSync: now - 20 * MIN - 1 }, now), true);
        for (const d of [null, undefined, {}, { status: 'Stale' }, { lastSync: now - 20 * MIN }, { lastSync: now + HOUR }, { lastSync: 0 }, { lastSync: -1 }, { lastSync: '1' }, { lastSync: NaN }, { lastSync: null }]) {
            assert.equal(isOld(d, now), false, JSON.stringify(d));
        }
    });
    test('answerNow: the Date header when it parses, else the clock here', () => {
        const answerNow = need('answerNow'), date = 'Sat, 26 Dec 2026 10:00:00 GMT';
        assert.equal(answerNow({ headers: new Map([['date', date]]) }), Date.parse(date));
        assert.equal(answerNow({ headers: new Map([['date', date], ['age', '90']]) }), Date.parse(date) + 90000);
        for (const age of ['', 'x', '-5', 'Infinity']) assert.equal(answerNow({ headers: new Map([['date', date], ['age', age]]) }), Date.parse(date), age);
        for (const r of [undefined, {}, { headers: new Map() }, { headers: new Map([['date', 'soon']]) }]) {
            const a = Date.now(), t = answerNow(r);
            assert.ok(t >= a && t <= Date.now());
        }
    });
    test('markHome: marks come and go, and only the groups named change', () => {
        const markHome = need('markHome'), d = parse(INDEX_HTML).document, esc = (s) => String(s);
        assert.deepEqual(marks(d), NONE);
        markHome(d, esc, ALL);
        markHome(d, esc, ALL);
        assert.deepEqual([marks(d), d.querySelectorAll(CHIP).length], [ALL, 3]);
        markHome(d, esc, { apy: false });
        assert.deepEqual(marks(d), { apy: false, strip: true, network: true });
        markHome(d, esc, NONE);
        assert.deepEqual([marks(d), d.querySelectorAll(CHIP).length], [NONE, 0]);
    });
});
