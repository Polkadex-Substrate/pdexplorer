// Stop new nominations, a first-class validator action (CEO request 2026-11-28, block new nominations: "give an option
// for validators to stop taking new nominators"; cto-team/plans/2026-11-28-block-new-nominations.md, sections 5 and 7).
//
// The WP3 snapshot (test/snapshots/wp3-frozen-text.json) was re-baselined for this request only. This file proves it:
// (1) the snapshot with the listed edits reversed (test/helpers/wp3-rebaselines.js) is byte for byte the snapshot of
//     f1f2231, the 70 other states and the 221 other table strings are untouched, and every listed entry changed and,
//     reversed, hashes to its entry before;
// (2) the new table strings are the spec's section 5 wording, verbatim, and the four new states are there.
// The hashes were taken from the snapshot at f1f2231.
//
// Synthetic accounts only (the wp3 world's repeated-byte addresses).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { BLOCK_NOMINATIONS, beforeBlockNominations } from './helpers/wp3-rebaselines.js';

const SNAP = JSON.parse(readFileSync(new URL('./snapshots/wp3-frozen-text.json', import.meta.url), 'utf8'));
const sha = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex');

// The whole snapshot at f1f2231, and the parts of it this request does not touch.
const BEFORE_ALL = '776a391da214d26d1f694d0b8f437997db10ed2041d67d74fddeeb3df771e1e6';
const BEFORE_OTHER_STATES = '2ac3433165685b7e6b7b2b5435979b72373bb1178869f69b7eecf4c7f913c0b6';
const BEFORE_OTHER_TABLES = 'daf0a4d2a0a2ef1d3d057882140c4486e806f349823679d3bf0813d1014c88cd';
// Each changed state before the re-baseline.
const BEFORE = {
    'man-idle': 'f38d7377be1daca6d06f982a8cf3725d74e41781591750daddd06ce919d51ae1',
    'man-offline': '3007b6da205c6856595d39de340d3ee020ad0897a198c6f3ed830a71af5f0266',
    'man-unbonding': 'cfbcb65293a80d9db39a63b41cac00da72b74f156cc1cedae66941b6399ec3b6',
    'man-legacy': 'd3e139596023663e9f3d9dde239b98bd45e817156345d8c62086745e22193bb3',
    'man-proxy': '77c39aebe3b6f4a7932d4c6dfd23166556e3d2b81ae298652549230ab642ebff',
    'man-proxy-delay': '33e9cc3cfa45a7870c01dee52676b298cd5e92407978d7c8b3e4bd91c4a423e0',
    'man-ms-pending': '9193f2be82a2cfd1509e094d723498d2277e24c9ea4bcb47785736f70fab6615',
    'man-commission': '7ef356fde1914b714b770fee556073b1277b96c0d5f573b3e5a71164bc39fa74',
    'man-commission-error': 'e17339d55b39573ba9b0229a787307d7febb72b962f02483ac63a41aebc70f8b',
    'man-commission-100': '5f879c98bbcb89fb1bc3c1a0cd56a6051098e71cc366d6feab9b2fecf1cbea3e'
};
// Expected NOT to move (spec section 7: the world default is blocked false).
const UNMOVED = ['man-commission-review', 'man-result-done', 'man-sign-error', 'man-proxy-review'];

// Section 5, verbatim: the strings lib/validator-manage.js exports.
const SPEC = {
    'BN-01': 'Stop new nominations',
    'BN-02': 'Accept new nominations',
    'BN-07': ', not taking new nominators',
    'BN-08': 'Not taking new nominators.',
    'BN-10': 'From the block this is confirmed in, nobody new can nominate this validator.',
    'BN-11': 'Nominators who already nominate you stay and keep earning. They can keep you when they change their validators.',
    'BN-12': 'Commission stays {x}. This signs your current commission again; nothing else changes.',
    'BN-14': 'A nominator who leaves cannot come back while this is on, so your backing can only fall. If it falls far enough, the validator can lose its place in the active set. You can accept new nominations again at any time.',
    'BN-20': 'From the block this is confirmed in, anyone can nominate this validator again.',
    'BN-21': 'Your current nominators are not affected.',
    'BN-30': 'New nominations are stopped. Current nominators stay and keep earning. Commission is still {x}.',
    'BN-31': 'This validator accepts new nominations again. Commission is still {x}.',
    'BN-32': 'New nominations stopped.',
    'BN-33': 'New nominations accepted again.',
    'BN-34': 'Stop new nominations (commission stays {x})',
    'BN-35': 'Accept new nominations (commission stays {x})',
    'BN-40': 'New nominations are already stopped for this validator. Nothing to sign.',
    'BN-41': 'This validator already accepts new nominations. Nothing to sign.',
    'BN-42': 'The minimum commission on Polkadex is now {min} and yours is {x}. The chain refuses this until your commission is at least {min}. Change commission first.',
    'BN-43': 'The chain now requires at least {min} PDEX bonded to change this setting, and this stash has {a} PDEX bonded. Use Bond more to add {d} PDEX first.',
    'BN-44': 'Your commission or your nominations setting changed since you reviewed this: commission is now {x} and new nominations are {stopped or accepted}. Start again.',
    'BN-45': 'The explorer could not read this validator\'s commission from the chain. Nothing was signed. Try again.',
    'BN-50': 'Changing commission does not change who can nominate you.'
};

describe('the WP3 snapshot was re-baselined for block new nominations only (CEO request 2026-11-28)', () => {
    test('with the listed edits reversed it is the snapshot of f1f2231, byte for byte and in the same order', () => {
        assert.equal(sha(beforeBlockNominations(SNAP)), BEFORE_ALL);
    });
    test('the 70 other states and the 221 other table strings did not move', () => {
        const B = BLOCK_NOMINATIONS;
        const states = Object.fromEntries(Object.entries(SNAP.states).filter(([k]) => !(k in B.changedStates) && !B.addedStates.includes(k)));
        assert.equal(Object.keys(states).length, 70);
        assert.equal(sha(states), BEFORE_OTHER_STATES, 'a state outside the request changed');
        const tables = Object.fromEntries(Object.entries(SNAP.tables).filter(([k]) => !(k in B.changedTables) && !B.addedTablePrefixes.some(p => k.startsWith(p))));
        assert.equal(Object.keys(tables).length, 221);
        assert.equal(sha(tables), BEFORE_OTHER_TABLES, 'a table string outside the request changed');
        for (const id of UNMOVED) assert.ok(id in states, `${id} is among the untouched states`);
    });
    test('every listed state changed, and with its edits reversed it is the entry before', () => {
        const bad = [];
        const back = beforeBlockNominations(SNAP).states;
        for (const [id, before] of Object.entries(BEFORE)) {
            if (sha(SNAP.states[id]) === before) bad.push(`${id}: unchanged, so it should not be listed`);
            if (sha(back[id]) !== before) bad.push(`${id}: more changed than ${BLOCK_NOMINATIONS.changedStates[id].join(' and ')}`);
        }
        assert.deepEqual(Object.keys(BEFORE).sort(), Object.keys(BLOCK_NOMINATIONS.changedStates).sort());
        assert.deepEqual(bad, []);
    });
    test('the tables: BLOCKED_NOTE removed, the new last sentence of FULL_COMMISSION_TEXT, the KIND_CALLS entry and the BN strings added', () => {
        assert.equal('manage.BLOCKED_NOTE' in SNAP.tables, false);
        assert.equal(SNAP.tables['manage.FULL_COMMISSION_TEXT'], 'At 100% your nominators earn nothing and the explorer flags your validator to them. To stop new nominations instead, use Stop new nominations.');
        assert.deepEqual([SNAP.tables['manage.KIND_CALLS.nominations[0]'], SNAP.tables['manage.KIND_CALLS.nominations[1]']], ['Staking', 'validate']);
        const added = Object.fromEntries(Object.entries(SNAP.tables).filter(([k]) => k.startsWith('manage.NOMINATIONS_TEXT.')).map(([k, v]) => [k.slice('manage.NOMINATIONS_TEXT.'.length), v]));
        assert.deepEqual(added, SPEC, 'the section 5 strings, verbatim');
    });
    test('the four new manage states are in the snapshot, after the existing ones', () => {
        const ids = Object.keys(SNAP.states);
        assert.deepEqual(ids.slice(-4), BLOCK_NOMINATIONS.addedStates);
        assert.deepEqual(SNAP.states['man-nominations-already'].actions, ['done']);
        assert.deepEqual(SNAP.states['man-nominations-stop'].actions, ['cancel', 'sign']);
        assert.deepEqual(SNAP.states['man-nominations-accept'].actions, ['cancel', 'sign']);
    });
});
