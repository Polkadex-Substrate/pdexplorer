// #197 "Set up automatic payouts" guide, the pure parts (spec cto-team/design/payouts-197-199-spec.md, sections 1 and 3):
// the config builder (shared contract with the payout bot, #199), the stash parser, the fee address check, the chain notes.
// Every address is 32 bytes of one repeated value and belongs to no one.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { encodeAddress } from '@polkadot/util-crypto';
import { buildBotConfigText, MAX_STASHES } from '../lib/payout-bot-config.js';
import { parseStashes, feeAddressState, guideModel, checkNotes, readStashChecks, PAYOUT_BOT_REPO_URL } from '../lib/payout-guide.js';
import { FEATURE_FLAGS } from '../lib/wallet-links.js';
import { validateSitemapRoutes } from '../lib/validate-gate.js';

const addr = (n, prefix = 88) => encodeAddress(new Uint8Array(32).fill(n), prefix);
const A1 = addr(1), A2 = addr(2), A3 = addr(3), FEE = addr(9);
const FIXTURE = readFileSync(new URL('./fixtures/payout-bot.config.example.json', import.meta.url), 'utf8');
const src = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('1: the config builder (shared contract, spec section 1)', () => {
    test('the two example stashes and an empty fee address give the shared fixture byte for byte', () => {
        assert.equal(A1, 'eskni91Xv3Ps6BkNmJoQnBq3VtJDbnxGT2VRkpUnx5Yp6Va4Z');
        assert.equal(A2, 'eskp2V5rTkRXGpBBV35ue1Dzbtu8QG2riA3FsfycBLfbwxd89');
        assert.equal(buildBotConfigText([A1, A2], ''), FIXTURE);
    });
    test('the text is 2-space JSON, rpc on one line, one trailing newline, keys in the contract order', () => {
        const t = buildBotConfigText([A1, A2], '');
        assert.ok(t.endsWith('}\n') && !t.endsWith('\n\n'));
        assert.match(t, /\n  "rpc": \["wss:\/\/rpc\.polkadex\.ee"\],\n/);
        assert.deepEqual(Object.keys(JSON.parse(t)), ['configVersion', 'network', 'genesisHash', 'rpc', 'allowLocalWs', 'mode', 'validators', 'dryRun', 'feeAddress',
            'keyFile', 'keyPasswordFile', 'keyEnv', 'minFreeBalance', 'maxFeePerDay', 'maxCallsPerRun', 'checkEveryMinutes', 'statusFile', 'healthPort', 'logLevel']);
    });
    test('a valid fee address lands in feeAddress, nothing else changes', () => {
        const a = JSON.parse(buildBotConfigText([A1], FEE)), b = JSON.parse(buildBotConfigText([A1], ''));
        assert.equal(a.feeAddress, FEE);
        assert.deepEqual({ ...a, feeAddress: '' }, b);
    });
    test('mode is always "list" and dryRun is always true, whatever the input', () => {
        for (const [v, f] of [[[A1], ''], [[A1, A2, A3], FEE], [[], ''], [[A1], 'x']]) {
            const o = JSON.parse(buildBotConfigText(v, f));
            assert.equal(o.mode, 'list');
            assert.strictEqual(o.dryRun, true);
        }
    });
    test('the builder module has no imports and no dash characters, and the cap is 256', () => {
        const s = src('../lib/payout-bot-config.js');
        assert.doesNotMatch(s, /^\s*import\s/m);
        assert.doesNotMatch(s, /[\u2013\u2014]/);
        assert.equal(MAX_STASHES, 256);
    });
});

describe('2: parsing the stashes', () => {
    test('newlines, commas, spaces and tabs all split entries; order is wallet first, then typed', () => {
        const r = parseStashes({ wallet: [A3], text: `${A1}\n${A2},  \t` });
        assert.deepEqual(r.entries.map(e => e.address), [A3, A1, A2]);
        const r2 = parseStashes({ wallet: [], text: `${A1},${A2} ${A3}\t${FEE}\n${addr(4)}` });
        assert.equal(r2.entries.length, 5);
        assert.deepEqual(r2.invalid, []);
    });
    test('a prefix 42 form is converted, kept, and reported', () => {
        const other = addr(1, 42);
        assert.notEqual(other, A1);
        const r = parseStashes({ wallet: [], text: other });
        assert.deepEqual(r.entries.map(e => e.address), [A1]);
        assert.deepEqual(r.converted, [{ from: other, address: A1 }]);
        assert.deepEqual(r.invalid, []);
    });
    test('duplicates are removed by public key and counted (same key in another prefix counts)', () => {
        const r = parseStashes({ wallet: [A1], text: `${A1} ${A2} ${addr(1, 42)} ${A2}` });
        assert.deepEqual(r.entries.map(e => e.address), [A1, A2]);
        assert.equal(r.duplicates, 3);
        assert.deepEqual(r.converted, []);
    });
    test('an invalid entry is reported with its first 12 characters and left out', () => {
        const r = parseStashes({ wallet: [], text: `${A1} not-an-address-at-all 0x${'01'.repeat(32)}` });
        assert.deepEqual(r.entries.map(e => e.address), [A1]);
        assert.equal(r.invalid.length, 2);
        assert.equal(r.invalid[0].text, 'Not a valid Polkadex address: not-an-addre...');
        assert.equal(r.invalid[1].text, 'Not a valid Polkadex address: 0x0101010101...');
    });
    test('empty and blank input give nothing, no tooMany', () => {
        const r = parseStashes({ wallet: [], text: ' \n,, \t' });
        assert.deepEqual(r.entries, []);
        assert.equal(r.tooMany, false);
    });
    test('256 stashes are fine, 257 disable the file', () => {
        const many = (n) => Array.from({ length: n }, (_, i) => encodeAddress(Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? (i >> 8) + 1 : j === 1 ? i & 255 : 7)), 88));
        const ok = guideModel({ wallet: [], text: many(256).join('\n'), fee: '' });
        assert.equal(ok.tooMany, false);
        assert.equal(JSON.parse(ok.fileText).validators.length, 256);
        const bad = guideModel({ wallet: [], text: many(257).join('\n'), fee: '' });
        assert.equal(bad.tooMany, true);
        assert.equal(bad.fileText, null);
        assert.equal(bad.ready, false);
    });
});

describe('3: the fee address', () => {
    const entries = [{ address: A1 }, { address: A2 }];
    test('empty is fine and stays empty', () => {
        assert.deepEqual(feeAddressState('  ', entries), { address: '', problem: null, text: '' });
    });
    test('a valid Polkadex address is kept', () => {
        const r = feeAddressState(` ${FEE} `, entries);
        assert.equal(r.address, FEE);
        assert.equal(r.problem, null);
    });
    test('an invalid one is refused with the spec text and feeAddress stays ""', () => {
        const r = feeAddressState('nope', entries);
        assert.equal(r.address, '');
        assert.equal(r.problem, 'invalid');
        assert.equal(r.text, 'Not a valid Polkadex address.');
        assert.equal(feeAddressState(`0x${'09'.repeat(32)}`, entries).problem, 'invalid');
    });
    test('a listed stash is refused, also in another prefix', () => {
        for (const v of [A2, addr(2, 42)]) {
            const r = feeAddressState(v, entries);
            assert.equal(r.address, '');
            assert.equal(r.problem, 'stash');
            assert.equal(r.text, 'The fee account must not be one of your stashes. Create a separate account.');
        }
    });
    test('another network is converted to the Polkadex form', () => {
        const r = feeAddressState(addr(9, 42), entries);
        assert.equal(r.address, FEE);
        assert.equal(r.problem, null);
    });
});

describe('4: the model and its file', () => {
    test('nothing typed: no file, not ready, no count line', () => {
        const m = guideModel({ wallet: [], text: '', fee: '' });
        assert.equal(m.fileText, null);
        assert.equal(m.ready, false);
        assert.equal(m.countLine, '');
    });
    test('one and many stashes: singular and plural count lines', () => {
        assert.equal(guideModel({ wallet: [], text: A1, fee: '' }).countLine, '1 stash in the file.');
        assert.equal(guideModel({ wallet: [], text: `${A1} ${A2}`, fee: '' }).countLine, '2 stashes in the file.');
    });
    test('duplicates line: singular and plural', () => {
        assert.equal(guideModel({ wallet: [], text: `${A1} ${A1}`, fee: '' }).duplicatesLine, '1 duplicate removed.');
        assert.equal(guideModel({ wallet: [], text: `${A1} ${A1} ${A1}`, fee: '' }).duplicatesLine, '2 duplicates removed.');
        assert.equal(guideModel({ wallet: [], text: A1, fee: '' }).duplicatesLine, '');
    });
    test('the file holds the stashes in the shown order and the valid fee address', () => {
        const m = guideModel({ wallet: [A3], text: `${A2} ${A1}`, fee: FEE });
        const o = JSON.parse(m.fileText);
        assert.deepEqual(o.validators, [A3, A2, A1]);
        assert.equal(o.feeAddress, FEE);
        assert.equal(m.ready, true);
    });
    test('a bad fee address does not block the file and is left out of it', () => {
        for (const f of ['nope', A1]) {
            const m = guideModel({ wallet: [], text: A1, fee: f });
            assert.equal(JSON.parse(m.fileText).feeAddress, '');
            assert.equal(m.ready, true);
            assert.ok(m.fee.problem);
        }
    });
    test('the example input of the contract is the fixture again through the model', () => {
        assert.equal(guideModel({ wallet: [], text: `${A1}\n${A2}`, fee: '' }).fileText, FIXTURE);
    });
    test('every state yields dryRun true', () => {
        const states = [['', ''], [A1, ''], [`${A1} junk`, FEE], [addr(1, 42), 'x'], ['', FEE]];
        for (const [t, f] of states) {
            const m = guideModel({ wallet: [], text: t, fee: f });
            if (m.fileText) assert.strictEqual(JSON.parse(m.fileText).dryRun, true);
        }
    });
});

describe('5: the chain notes and the one read', () => {
    test('not bonded: the amber chip and the sentence; bonded and validating: nothing', () => {
        assert.deepEqual(checkNotes({ bonded: false, validating: null }), { chip: 'Not bonded', note: 'This stash is not bonded, so the chain cannot pay its rewards. The bot will skip it.', tone: 'wait' });
        assert.deepEqual(checkNotes({ bonded: true, validating: true }), { chip: null, note: null, tone: null });
        assert.equal(checkNotes(undefined).note, null);
    });
    test('bonded but not validating: the blue note, no chip', () => {
        assert.deepEqual(checkNotes({ bonded: true, validating: false }), { chip: null, note: 'Not validating now. The bot still pays rewards from eras when it was elected.', tone: 'info' });
    });
    const some = (v) => ({ isSome: v != null, unwrap: () => v });
    const fakeApi = ({ bonded, sizes, boom = false }) => ({ query: { staking: {
        bonded: { multi: async (list) => { if (boom) throw new Error('down'); return list.map(a => some(bonded[a] || null)); } },
        validators: { size: async (a) => ({ toNumber: () => sizes[a] || 0 }) } } } });
    test('readStashChecks: one bonded.multi, then the validator entry of the bonded ones', async () => {
        const calls = [];
        const api = fakeApi({ bonded: { [A1]: A1, [A2]: A2 }, sizes: { [A1]: 12 } });
        const wrap = { query: { staking: { bonded: { multi: async (l) => { calls.push(['bonded', l]); return api.query.staking.bonded.multi(l); } }, validators: api.query.staking.validators } } };
        const r = await readStashChecks(wrap, [A1, A2, A3]);
        assert.deepEqual(calls, [['bonded', [A1, A2, A3]]]);
        assert.deepEqual(r, { [A1]: { bonded: true, validating: true }, [A2]: { bonded: true, validating: false }, [A3]: { bonded: false, validating: null } });
    });
    test('readStashChecks: a failed read is null, never a guess', async () => {
        assert.equal(await readStashChecks(fakeApi({ bonded: {}, sizes: {}, boom: true }), [A1]), null);
        assert.equal(await readStashChecks(null, [A1]), null);
    });
});

describe('6: constants and the flag', () => {
    test('the repository URL is a constant for the bot commands', () => {
        assert.match(PAYOUT_BOT_REPO_URL, /^https:\/\/github\.com\/.+\.git$/);
    });
    test('FEATURE_FLAGS.payoutGuide exists and is off by default', () => {
        assert.ok('payoutGuide' in FEATURE_FLAGS);
        assert.strictEqual(FEATURE_FLAGS.payoutGuide, false);
    });
    test('the sitemap lists /validate/payouts only with the flag on', () => {
        const off = validateSitemapRoutes(true, [], { payoutGuide: false }).map(r => r.path);
        const none = validateSitemapRoutes(true, []).map(r => r.path);
        const on = validateSitemapRoutes(true, [], { payoutGuide: true }).map(r => r.path);
        assert.ok(!off.includes('/validate/payouts') && !none.includes('/validate/payouts'));
        assert.ok(on.includes('/validate/payouts'));
        assert.deepEqual(validateSitemapRoutes(false, [], { payoutGuide: true }), []);
        assert.deepEqual(off, none, 'the default is the real flag, which is off');
        const server = src('../server.js');
        assert.match(server, /validateSitemapRoutes\(FEATURE_FLAGS\.validate, HELP_TOPICS\)/, 'server.js is unchanged: the gate reads the flag itself');
    });
    test('no dash characters in the new lib files', () => {
        for (const f of ['payout-bot-config.js', 'payout-guide.js', 'payout-guide-view.js']) assert.doesNotMatch(src('../lib/' + f), /[\u2013\u2014]/, f);
    });
});
