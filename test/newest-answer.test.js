// The Events page never goes back to an older answer (#285): the keeper (lib/newest-answer.js), then the real page. Its polls
// are the page's own, every 12 s, and the requests of the box.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { newestAnswers } from '../lib/newest-answer.js';
import { runPage, parse } from './helpers/head-page.js';

describe('newestAnswers', () => {
    const at = (asOf, id) => ({ asOf, id });
    test('an older answer gives the kept one back, a newer one replaces it, an equal one is the one just received', () => {
        const k = newestAnswers();
        assert.equal(k.take(true, at(20, 'a')).id, 'a');
        assert.equal(k.take(true, at(10, 'b')).id, 'a');
        assert.equal(k.take(true, at(20, 'c')).id, 'c');
        assert.equal(k.take(true, at(30, 'd')).id, 'd');
        assert.equal(k.take(true, at(29, 'e')).id, 'd');
    });
    test('an answer without a usable asOf is taken as it is, and does not hold back the next one', () => {
        for (const asOf of [undefined, null, NaN, Infinity, '5', '50']) {
            const k = newestAnswers();
            k.take(true, at(20, 'a'));
            assert.equal(k.take(true, at(asOf, 'b')).id, 'b', String(asOf));
            assert.equal(k.take(true, at(10, 'c')).id, 'c', String(asOf));
        }
    });
    test('two questions are never compared, and two keepers share nothing', () => {
        const k = newestAnswers();
        k.take(true, at(20, 'on'));
        assert.equal(k.take(false, at(10, 'off')).id, 'off');
        assert.equal(k.take(true, at(15, 'late')).id, 'on');
        assert.equal(k.take(false, at(5, 'late')).id, 'off');
        assert.equal(newestAnswers().take(true, at(1, 'new page')).id, 'new page');
    });
});

const answer = (asOf, ...methods) => ({ status: 'Synced', ...(asOf === undefined ? {} : { asOf }),
    events: methods.map((method, i) => ({ hash: '0x' + method + i, block: 900 - i, section: 'balances', method, timestamp: Date.now() - 65000, status: 'success' })) });
const PAGE = '.page-section[data-page="events"]', POLL = { wait: 12100 }, DUMP = { dump: PAGE }, BOX = { click: '#events-routine', wait: 150 };
const SEEN = ['Deposit', 'Withdraw', 'Reserved', 'Endowed', 'Slashed'];
const SCENES = {
    polls: { api: { '/api/events': { __seq: [answer(2000, 'Deposit', 'Withdraw'), answer(1000, 'Reserved'), answer(3000, 'Endowed')] } }, steps: [{ wait: 150 }, DUMP, POLL, DUMP, POLL, DUMP] },
    box: { api: { '/api/events?routine=0': { __seq: [answer(2000, 'Deposit'), answer(1000, 'Reserved'), answer(3000, 'Endowed')] },
        '/api/events': { __seq: [answer(9000, 'Slashed'), answer(8000, 'Withdraw')] } },
    steps: [{ wait: 150 }, DUMP, BOX, DUMP, BOX, DUMP, BOX, DUMP, BOX, DUMP, BOX, DUMP] },
    plain: { api: { '/api/events?routine=0': { __seq: [answer(undefined, 'Deposit'), answer(undefined, 'Reserved')] }, '/api/events': answer(undefined, 'Slashed') },
        steps: [{ wait: 150 }, DUMP, BOX, DUMP, BOX, DUMP] }
};
const R = {};
before(async () => {
    await Promise.all(Object.entries(SCENES).map(async ([k, s]) => {
        const r = await runPage({ path: 'events', seed: { pdex_tour_seen_v1: '1' }, ...s });
        R[k] = { errors: r.errors, shown: r.dumps.map(d => { const t = parse(d || '').document.body.querySelector('tbody')?.textContent || ''; return SEEN.filter(m => t.includes(m)); }) };
    }));
}, { timeout: 100000 });

describe('the Events page', () => {
    test('a poll that brings an older answer leaves the newer rows; a newer one is drawn', () => {
        assert.deepEqual(R.polls.errors, []);
        assert.deepEqual(R.polls.shown, [['Deposit', 'Withdraw'], ['Deposit', 'Withdraw'], ['Endowed']]);
    });
    test('the box back and forth: each question keeps its own newest, and the two are not compared', () => {
        assert.deepEqual(R.box.errors, []);
        assert.deepEqual(R.box.shown, [['Deposit'], ['Slashed'], ['Deposit'], ['Slashed'], ['Endowed'], ['Slashed']]);
    });
    test('answers without asOf are drawn as before', () => {
        assert.deepEqual(R.plain.errors, []);
        assert.deepEqual(R.plain.shown, [['Deposit'], ['Slashed'], ['Reserved']]);
    });
});
