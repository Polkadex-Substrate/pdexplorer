// An error before the hand over to the network sent nothing (docs/UX-RULES.md 4: an error says what happened, whether money
// moved, and what to do). A lost connection, a time limit or a wallet that calls its metadata outdated must then not get the
// card of a transaction that can still go through. lib/sign-wait.js handOver tells the two apart: reached when beforeBroadcast
// has finished. The tracker (lib/tx-submit.js), the model and submitSignedTx are the real ones.

import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as signWait from '../lib/sign-wait.js';
import { buildTxModel, notConfirmed } from '../lib/tx-status.js';
import { trackSignedTx } from '../lib/tx-submit.js';
import { createOpenResults } from '../lib/open-result.js';
import { stepOutcome } from '../lib/validator-setup-steps.js';
import { world, closeWorlds, ACTIONS, flush, defer } from './helpers/dialog-world.js';

const need = (n) => { assert.equal(typeof signWait[n], 'function', `lib/sign-wait.js has no ${n}`); return signWait[n]; };
const LOST = 'The connection or your wallet did not answer in time. Nothing was sent and no fee was charged. Press the button again when you are ready.';
const TAIL = 'Nothing was sent and no fee was charged.';
const ME = 'e' + 'x'.repeat(47), A = { id: 't', key: 'balances.transfer', label: 'Transfer', params: { amount: '25' } };
const HASH = '0x' + 'ab'.repeat(32);

describe('notSentYet: the words of an error before the hand over', () => {
    for (const text of ['WebSocket is not connected', 'Request timed out', 'disconnected from wss://node: 1006:: Abnormal Closure', 'timeout'])
        test(`"${text}": nothing was sent, press again`, () => assert.deepEqual(need('notSentYet')(new Error(text)), { preflight: true, message: LOST }));
    test('an engine error whose text names a socket', () =>
        assert.deepEqual(need('notSentYet')(new TypeError("Cannot read properties of undefined (reading 'socket')")), { preflight: true, message: LOST }));
    test('the pattern of a pending transaction: the words of the wallet, then that nothing was sent', () => {
        const f = need('notSentYet');
        assert.deepEqual(f(new Error('Unable to sign: metadata is outdated')), { preflight: true, message: `Unable to sign: metadata is outdated. ${TAIL}` });
        assert.deepEqual(f(new Error('Your metadata is outdated!')), { preflight: true, message: `Your metadata is outdated! ${TAIL}` });
        assert.deepEqual(f(new Error(`The review is outdated. ${TAIL}`)), { preflight: true, message: `The review is outdated. ${TAIL}` }, 'not said twice');
        const engine = f(new TypeError('outdated of undefined'));
        assert.equal(engine.preflight, true);
        assert.ok(engine.message.endsWith(TAIL) && !/undefined/.test(engine.message), engine.message);
    });
    test('everything else goes on as it is, the same object', () => {
        const f = need('notSentYet');
        for (const e of [new Error('Cancelled'), new Error('Rejected by user'), new Error('1010: Invalid Transaction: bad signature'), new Error('Some words'), new TypeError('x is undefined'),
            { preflight: true, message: 'The request timed out.' }, Object.assign(new Error('socket'), { preflight: true }), 'timed out', { isModule: true, asModule: {} }, null, undefined]) assert.equal(f(e), e);
    });
});

// The real tracker with the wrap in front, as submitSignedTx gives them to it.
function sending({ sign = async () => null, send = async () => () => {}, before } = {}) {
    const log = [], cards = [], errors = [], options = [];
    const show = (...a) => { const m = buildTxModel(...a); cards.push(m); return m; };
    const signed = { nonce: 1, send: async (f) => { log.push('send'); return send(f); } };
    const tx = { signAsync: async (who, o) => { log.push('sign'); options.push([who, Object.keys(o).sort()]); await sign(); return signed; }, signAndSend: async () => { log.push('signAndSend'); } };
    const api = { registry: {}, on() {}, off() {}, rpc: { chain: { getHeader: async () => ({ number: { toNumber: () => 99 } }) } } };
    const over = need('handOver')({ show, beforeBroadcast: before && (async (s) => { log.push(['before', s === signed]); await before(s); }) });
    const run = trackSignedTx({ api, action: A, show: over.show, onError: (text, m) => errors.push([text, m]) });
    run.start();
    const go = run.send(tx, ME, {}, { stillValid: () => true, beforeBroadcast: over.beforeBroadcast });
    return { log, cards, errors, options, over, run, go };
}
const thrower = (e) => async () => { throw e; };

describe('through the real tracker', () => {
    for (const [name, text, said] of [['a lost connection', 'WebSocket is not connected', LOST], ['a time limit of the wallet', 'Request timed out', LOST],
        ['outdated metadata', 'Unable to sign: metadata is outdated', `Unable to sign: metadata is outdated. ${TAIL}`]]) {
        test(`${name} while the wallet signs: Failed, true words, no links, nothing sent`, async () => {
            const s = sending({ sign: thrower(new Error(text)) }); await s.go;
            const m = s.cards.at(-1);
            assert.deepEqual([m.stage, m.stageText, m.tone, m.key, m.body, m.links, m.code], ['failed', 'Failed', 'error', 'preflight', said, [], null]);
            assert.equal(notConfirmed(m), false);
            assert.deepEqual([s.errors.length, s.errors[0][0], s.log], [1, said, ['sign']]);
        });
        test(`${name} at or after the hand over stays Not confirmed`, async () => {
            const s = sending({ send: thrower(new Error(text)) }); await s.go;
            assert.deepEqual([s.cards.at(-1).stageText, notConfirmed(s.errors[0][1]), s.log], ['Not confirmed', true, ['sign', 'send']]);
        });
    }
    test('without a check of its own the same bytes go the same way, once', async () => {
        const s = sending(); await s.go;
        assert.deepEqual([s.log, s.errors], [['sign', 'send'], []]);
        assert.deepEqual(s.options, [[ME, ['allowCallDataAlteration', 'signer', 'withSignedTransaction']]]);
    });
    test('the check of the caller runs first, on the signed transaction, and its refusal stops the sending in its own words', async () => {
        const ok = sending({ before: async () => {} }); await ok.go;
        assert.deepEqual(ok.log, ['sign', ['before', true], 'send']);
        const no = sending({ before: thrower(Object.assign(new Error('Another transfer was handed over: timed out.'), { preflight: true })) }); await no.go;
        assert.deepEqual([no.log, no.errors[0][0]], [['sign', ['before', true]], 'Another transfer was handed over: timed out.']);
        const late = sending({ before: thrower(new Error('Request timed out')) }); await late.go;
        assert.deepEqual([late.log.includes('send'), late.errors[0][0]], [false, LOST]);
    });
    test('declined and a bad signature are said as before', async () => {
        const no = sending({ sign: thrower(new Error('Cancelled')) }); await no.go;
        assert.equal(no.cards.at(-1).stage, 'cancelled');
        const bad = sending({ sign: thrower(new Error('bad signature')) }); await bad.go;
        assert.equal(bad.cards.at(-1).key, 'pool.BadProof');
    });
    test('a status after the hand over is passed on with everything the card needs', () => {
        const got = [], over = need('handOver')({ show: (...a) => got.push(a) }), extra = { txHash: HASH };
        over.show(A, { type: 'Dropped' }, null, null, extra);
        assert.deepEqual(got, [[A, { type: 'Dropped' }, null, null, extra]]);
    });
});

describe('submitSignedTx is wired so (script.js)', () => {
    afterEach(closeWorlds);
    const send = async (w) => { await ACTIONS.Send.open(w); w.press('submit-send-tx-btn'); await flush(); await w.answer(); };
    test('Send, the wallet loses the connection: the card and the dialog say that nothing was sent', async () => {
        const w = world(); await send(w);
        w.signs[0].reject(new Error('WebSocket is not connected')); await flush();
        assert.equal(w.cards.at(-1), LOST);
        assert.equal(w.el('send-modal-error').textContent, LOST);
    });
    test('Send, the connection is lost at the hand over: the words of the open end stay', async () => {
        const w = world(); await send(w);
        w.signs[0].resolve({ nonce: 1, send: thrower(new Error('WebSocket is not connected')) }); await flush();
        assert.equal(w.cards.at(-1), 'WebSocket is not connected');
    });
    test('building the call loses the connection: the same true words, and the wallet is not asked', async () => {
        const w = world(); w.callable = defer(); await send(w);
        w.callable.reject(new Error('WebSocket is not connected')); await flush();
        assert.deepEqual([w.cards.at(-1), w.signs.length], [LOST, 0]);
    });
});

describe('who reads the key of the end', () => {
    const before = () => buildTxModel(A, 'failed', null, need('notSentYet')(new Error('WebSocket is not connected')), {});
    test('the memory of open transactions keeps nothing', async () => {
        const open = createOpenResults({ read: async () => ({ height: 1, nonce: 0 }) });
        const one = open.attempt({ group: 'ledger', address: ME, what: { action: 'Unstake', amount: '5' } }), w = one.wrap({});
        w.onStage('signing'); w.onStage('failed', before());
        assert.deepEqual(await open.state(ME, 'ledger'), []);
    });
    test('the setup step can be pressed again, it does not wait for a verdict', () => {
        assert.equal(stepOutcome('error', before(), { sent: false }), 'refused');
    });
});
