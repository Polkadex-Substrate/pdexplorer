// The WP3 snapshot (test/snapshots/wp3-frozen-text.json) was re-baselined for the unstaking countdown only (CEO request
// 2026-11-29: "Can you add a countdown timer for it?"; cto-team/plans/2026-11-29-unstaking-countdown.md section 9).
// This file proves it: with man-unbonding's old text put back the snapshot is byte for byte the one at f622d7e, the 83
// other states and the 247 table strings did not move, and the one changed entry gained exactly the countdown
// paragraph (its fields and actions unchanged). The hashes were taken from the snapshot at f622d7e.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const SNAP = JSON.parse(readFileSync(new URL('./snapshots/wp3-frozen-text.json', import.meta.url), 'utf8'));
const sha = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex');

const BEFORE_ALL = 'c615ced0f6be4922f3d3404aa92f1c755337660ef108bb17adf9f9e7c65d1a8e';
const BEFORE_OTHER_STATES = '29449aa1222e77fe7f92f626ef8f5967396f53425dcc6870fd55443d865eb35b';
const BEFORE_TABLES = '8f20a7fc9fd6024985fb5aa79983648e1a66ae9e57be9990c94f03d2f055403d';
const BEFORE_UNBONDING = 'b6b0039e09e489a73940f6bc7c0205bdc0cf5b855d680a61b9010c625cb1314f';
const OLD = 'Manage this validator Bonded: 400 PDEX. Commission: 5%. Rewards: added to the bond. Unbonding: 100 PDEX. Change commission Stop new nominations Rotate keys Bond more Change where rewards go Rebond Stop validating Unbond or withdraw Identity and proxies Add a staking proxy';
const ADDED = '100 PDEX: Ready in about 20 days (2026-12-19) ';

describe('the WP3 snapshot was re-baselined for the unstaking countdown only (CEO request 2026-11-29)', () => {
    test('with man-unbonding put back it is the snapshot of f622d7e, byte for byte and in the same order', () => {
        const back = { tables: SNAP.tables, states: { ...SNAP.states, 'man-unbonding': { ...SNAP.states['man-unbonding'], text: OLD } } };
        assert.equal(sha(back), BEFORE_ALL);
        assert.equal(sha(back.states['man-unbonding']), BEFORE_UNBONDING);
    });
    test('the 83 other states and the 247 table strings did not move', () => {
        const others = Object.fromEntries(Object.entries(SNAP.states).filter(([k]) => k !== 'man-unbonding'));
        assert.equal(Object.keys(others).length, 83);
        assert.equal(sha(others), BEFORE_OTHER_STATES, 'a state outside the request changed');
        assert.equal(Object.keys(SNAP.tables).length, 247);
        assert.equal(sha(SNAP.tables), BEFORE_TABLES, 'a table string changed');
    });
    test('man-unbonding gained exactly the countdown paragraph after "Unbonding: 100 PDEX."; fields and actions unchanged; man-rebond untouched', () => {
        const s = SNAP.states['man-unbonding'];
        assert.equal(s.text, OLD.replace('Unbonding: 100 PDEX. ', `Unbonding: 100 PDEX. ${ADDED}`));
        assert.deepEqual(s.fields, []);
        assert.deepEqual(s.actions, ['commission', 'nominations', 'keys', 'bondExtra', 'payee', 'rebond', 'chill']);
        assert.doesNotMatch(SNAP.states['man-rebond'].text, /Ready in about/);
    });
});
