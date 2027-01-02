// Signing in with a wallet: the real handlers of /api/auth in server.js over a real database file, with signatures of a
// test key. No transaction is made, and nothing leaves this process.
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { cryptoWaitReady, decodeAddress, encodeAddress, randomAsHex, signatureVerify, sr25519PairFromSeed, sr25519Sign } from '@polkadot/util-crypto';
import { stringToU8a, u8aToHex, u8aWrapBytes } from '@polkadot/util';
import * as db from '../db.js';
import { checkWindow } from '../lib/rate-limit.js';
import { readRepo, bodyOf } from './helpers/source.js';

const SERVER = readRepo('server.js', import.meta.url), MINUTE = 60 * 1000;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdex-login-'));
let raw, routes, auth, ME, OTHER;
const keyOf = (n) => { const pair = sr25519PairFromSeed(new Uint8Array(32).fill(n)); return { pair, address: encodeAddress(pair.publicKey, 88) }; };
const signature = (who, message, wrapped = false) => u8aToHex(sr25519Sign(wrapped ? u8aWrapBytes(message) : stringToU8a(message), who.pair));

before(async () => {
    await cryptoWaitReady();
    db.initDb(dir, true);   // this process makes the tables itself: there is no indexer to wait for
    raw = new DatabaseSync(path.join(dir, 'explorer.db'));   // a second connection, to move a row into the past
    [ME, OTHER] = [keyOf(1), keyOf(2)];
    const line = (s) => { const i = SERVER.indexOf(s); assert.ok(i >= 0, 'server.js has no line ' + s); return SERVER.slice(i, SERVER.indexOf('\n', i)); };
    const route = (p) => { const i = SERVER.indexOf(`\napp.post('${p}', `) + 1; assert.ok(i > 0, p); return SERVER.slice(i, SERVER.indexOf('\n});', i) + 4); };
    routes = {};
    const ctx = vm.createContext({ app: { post: (p, fn) => { routes[p] = fn; } }, db, checkWindow, clientIp: () => '192.0.2.1', AUTH_RATE_LIMIT_PER_MIN: 1000, chainSS58: 88,
        decodeAddress, encodeAddress, randomAsHex, signatureVerify, u8aWrapBytes });
    vm.runInContext([line('const AUTH_SESSION_TTL ='), line('const AUTH_CHALLENGE_TTL ='), ...['isValidAddress', 'normalizeAddress', 'challengeMessage', 'getAuthAddress', 'authRateGate'].map(n => bodyOf(SERVER, n)),
        ...['/api/auth/challenge', '/api/auth/verify', '/api/auth/logout'].map(route), 'globalThis.__auth = getAuthAddress;'].join('\n'), ctx);
    auth = ctx.__auth;
});
after(() => { raw.close(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* best effort */ } });
beforeEach(() => { raw.exec('DELETE FROM auth_challenges; DELETE FROM auth_sessions;'); });

const post = (p, body, headers = {}) => {
    const res = { code: 200, set() { return res; }, status(c) { res.code = c; return res; }, json(b) { res.body = JSON.parse(JSON.stringify(b)); return res; } };
    routes[p]({ body, headers }, res);
    return res;
};
const challenge = (who = ME) => post('/api/auth/challenge', { address: who.address }).body.message;
const verify = (sig, who = ME) => post('/api/auth/verify', { address: who.address, signature: sig });
const bearer = (token) => auth({ headers: { authorization: `Bearer ${token}` } });
const sessions = () => raw.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n;
const older = (ms) => raw.prepare('UPDATE auth_challenges SET created_at = ?').run(Date.now() - ms);

describe('signing in', () => {
    test('a signature of the message opens a session for that account, plain or as a wallet wraps it', () => {
        for (const wrapped of [false, true]) {
            const answer = verify(signature(ME, challenge(), wrapped));
            assert.equal(answer.code, 200);
            assert.equal(answer.body.address, ME.address);
            assert.equal(bearer(answer.body.token), ME.address);
        }
    });
    test('a signature opens one session: the same one again is refused', () => {
        const sig = signature(ME, challenge());
        assert.equal(verify(sig).code, 200);
        const again = verify(sig);
        assert.equal(again.code, 400);
        assert.equal(again.body.token, undefined);
        assert.equal(sessions(), 1);
    });
    test('a message is good for ten minutes, and not longer', () => {
        const late = signature(ME, challenge());
        older(10 * MINUTE + 1000);
        const refused = verify(late);
        assert.equal(refused.code, 400);
        assert.match(refused.body.error, /expired/);
        assert.equal(sessions(), 0);
        const inTime = signature(ME, challenge());
        older(9 * MINUTE);
        assert.equal(verify(inTime).code, 200);
    });
    test('each message is a new one and names the account: a signature of an earlier message, or of another account\'s, opens nothing', () => {
        const earlier = challenge(), now = challenge();
        assert.notEqual(now, earlier);
        assert.ok(now.includes(ME.address));
        assert.equal(verify(signature(ME, earlier)).code, 401);
        const theirs = challenge(OTHER);
        challenge();
        assert.equal(verify(signature(ME, theirs)).code, 401);
        assert.equal(sessions(), 0);
    });
    test('an address in the form of another network is the same account', () => {
        const foreign = { ...ME, address: encodeAddress(ME.pair.publicKey, 42) };
        const answer = verify(signature(ME, challenge(foreign)), foreign);
        assert.equal(answer.code, 200);
        assert.equal(answer.body.address, ME.address);
        assert.equal(bearer(answer.body.token), ME.address);
    });
    test('the signature of another account is refused, and the message cannot be tried a second time', () => {
        const message = challenge();
        assert.equal(verify(signature(OTHER, message)).code, 401);
        assert.equal(verify(signature(ME, message)).code, 400);
        assert.equal(sessions(), 0);
    });
});

describe('a session', () => {
    const open = (who = ME) => verify(signature(who, challenge(who)), who).body.token;
    test('belongs to the account that signed, also beside another one', () => {
        const [mine, theirs] = [open(), open(OTHER)];
        assert.deepEqual([bearer(mine), bearer(theirs)], [ME.address, OTHER.address]);
    });
    test('a token nobody was given, and no token, are nobody', () => {
        const token = open();
        const unknown = [randomAsHex(24), token.slice(0, -1), token + '0', token.toUpperCase(), '', ' '];
        for (const t of unknown) assert.equal(bearer(t), null, JSON.stringify(t));
        assert.equal(auth({ headers: {} }), null);
        assert.equal(auth({ headers: { authorization: token } }), null, 'without the word Bearer');
        assert.equal(bearer(token), ME.address);
    });
    test('lasts seven days, and the answer says so', () => {
        const from = Date.now(), answer = verify(signature(ME, challenge())), until = raw.prepare('SELECT expires_at AS t FROM auth_sessions').get().t;
        const week = 7 * 24 * 60 * MINUTE;
        assert.equal(answer.body.expiresIn, week);
        assert.ok(until >= from + week && until <= Date.now() + week);
    });
    test('ends after its time: it is nobody then, and its row is gone', () => {
        const token = open();
        raw.prepare('UPDATE auth_sessions SET expires_at = ?').run(Date.now() + MINUTE);
        assert.equal(db.getSession(token).address, ME.address);
        raw.prepare('UPDATE auth_sessions SET expires_at = ?').run(Date.now() - 1);
        assert.equal(bearer(token), null);
        assert.equal(db.getSession(token), null);
        assert.equal(sessions(), 0);
    });
    test('signing out ends that session only', () => {
        const [one, two] = [open(), open()];
        assert.deepEqual(post('/api/auth/logout', {}, { authorization: `Bearer ${one}` }).body, { ok: true });
        assert.deepEqual([bearer(one), bearer(two)], [null, ME.address]);
    });
});
