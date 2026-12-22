// Regression tests for lib/rpc-errors.js.
//
// These exist because of real, permanent data loss. Three governance blocks
// (472,223 / 473,207 / 473,599) reached attempts=10 and were retired forever
// with last_error "Cannot read properties of null (reading 'rpc')" — a node
// disconnect, not a bad block. Every one of those ten attempts should have
// been free.
//
// The two directions that matter:
//   false negative — a transport error not recognised → attempts burn → a
//                    perfectly good block is abandoned (the outage above)
//   false positive — a genuine decode failure treated as transport → the block
//                    is retried forever and never surfaces as Degraded
// The exact strings observed in production are asserted verbatim.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as rpcErrors from '../lib/rpc-errors.js';
import { isRpcUnavailableError, rpcUnavailableLikePatterns, RPC_UNAVAILABLE_PATTERNS } from '../lib/rpc-errors.js';

describe('isRpcUnavailableError — errors observed in production', () => {
    const transport = [
        "Cannot read properties of null (reading 'rpc')",
        'rpc not ready (disconnected mid-fetch)',
        'WebSocket is not connected',
        'disconnected from wss://rpc.polkadex.ee',
        'connection dropped',
        'socket hang up',
        'connect ECONNREFUSED 127.0.0.1:9944',
        'read ECONNRESET',
        'connect ETIMEDOUT',
        'getaddrinfo ENOTFOUND node.internal',
        'ENOTFOUND node.internal',
        'getaddrinfo EAI_AGAIN node.internal',
        "Hostname/IP does not match certificate's altnames: Host: node.internal. is not in the cert's altnames: DNS:other.internal"
    ];

    for (const message of transport) {
        test(`treats as transport: ${message}`, () => {
            assert.equal(isRpcUnavailableError(new Error(message)), true);
        });
    }

    test('matches case-insensitively', () => {
        // Substrate, the ws library and Node all capitalise differently.
        assert.equal(isRpcUnavailableError(new Error('RPC NOT READY')), true);
        assert.equal(isRpcUnavailableError(new Error('websocket is not connected')), true);
    });

    test('accepts a bare string as well as an Error', () => {
        assert.equal(isRpcUnavailableError('socket hang up'), true);
    });
});

describe('isRpcUnavailableError — must NOT swallow real data errors', () => {
    const dataErrors = [
        'Unable to decode Vec<EventRecord>: createType(Vec<EventRecord>):: Struct: failed on args',
        'createType(Header):: Expected 32 bytes',
        'Unknown pallet ocex',
        'Block not found',
        'Verification Error: Runtime error',
        'wasm trap: unreachable',
        'Module error: StorageNotFound'
    ];

    for (const message of dataErrors) {
        test(`treats as a data problem: ${message.slice(0, 44)}`, () => {
            // If any of these were classified as transport, the block would be
            // retried indefinitely and never reported as Degraded.
            assert.equal(isRpcUnavailableError(new Error(message)), false);
        });
    }

    test('null, undefined and empty are not transport errors', () => {
        assert.equal(isRpcUnavailableError(null), false);
        assert.equal(isRpcUnavailableError(undefined), false);
        assert.equal(isRpcUnavailableError(''), false);
        assert.equal(isRpcUnavailableError(new Error('')), false);
    });
});

describe('rpcUnavailableLikePatterns — the retro-active rescue query', () => {
    test('wraps every pattern for SQL LIKE', () => {
        const patterns = rpcUnavailableLikePatterns();
        assert.equal(patterns.length, RPC_UNAVAILABLE_PATTERNS.length);
        for (const p of patterns) {
            assert.ok(p.startsWith('%') && p.endsWith('%'), `${p} is not LIKE-wrapped`);
        }
    });

    test('the pattern that would have rescued the three lost blocks is present', () => {
        assert.ok(rpcUnavailableLikePatterns().includes("%reading 'rpc'%"));
    });

    test('patterns are lowercase, matching the lowercasing in isRpcUnavailableError', () => {
        // A mixed-case pattern would work in isRpcUnavailableError (which
        // lowercases the message) but silently fail against last_error rows
        // compared with LOWER() in SQL.
        for (const p of RPC_UNAVAILABLE_PATTERNS) {
            assert.equal(p, p.toLowerCase(), `${p} must be lowercase`);
        }
    });
});

describe('a decode error is about the block, whatever words its text holds', () => {
    test('createType and "Unable to decode" texts are never transport errors', () => {
        for (const m of ['createType(Lookup26):: Enum(socket hang up)', "Unable to decode storage system.events:: rpc not ready"]) assert.equal(isRpcUnavailableError(new Error(m)), false, m);
    });
    test('the provider timeout is one', () => {
        assert.equal(isRpcUnavailableError(new Error('No response received from RPC endpoint in 60s')), true);
    });
    test('shortErrorMessage: one line, no bytes, no endpoint, host, address or credentials', () => {
        assert.equal(typeof rpcErrors.shortErrorMessage, 'function');
        const cases = ['disconnected from wss://u:pw@node.internal:9944/key: 1006:: Abnormal Closure', 'connect ECONNREFUSED 10.1.2.3:9944', 'connect ECONNREFUSED ::1:9944', 'getaddrinfo ENOTFOUND node.internal'];
        for (const c of cases) {
            const out = rpcErrors.shortErrorMessage(new Error(c));
            assert.doesNotMatch(out, /node\.internal|pw@|9944|10\.1|::1|wss:/, out);
            assert.equal(isRpcUnavailableError(out), isRpcUnavailableError(c), 'the class of the error was lost with the host');
        }
        assert.ok(rpcErrors.shortErrorMessage(new Error('a\n  b 0x' + 'ab'.repeat(40) + 'x'.repeat(500))).length <= 201);
    });
    test('shortErrorMessage: host names of a failed lookup and of a certificate, with or without a dot', () => {
        const tls = "Hostname/IP does not match certificate's altnames: ";
        const cases = [`${tls}Host: node.internal. is not in the cert's altnames: DNS:other.internal, DNS:*.wild.internal`, `${tls}Host: nodebox. is not in the cert's altnames: DNS:otherbox`,
            `${tls}IP: 10.1.2.3 is not in the cert's list: 10.1.2.4`, 'getaddrinfo ENOTFOUND nodebox', 'getaddrinfo EAI_AGAIN nodebox', 'getaddrinfo EAI_AGAIN node.internal:9944'];
        for (const c of cases) {
            const out = rpcErrors.shortErrorMessage(new Error(c));
            assert.doesNotMatch(out, /internal|nodebox|otherbox|10\.1|9944/, out);
            assert.equal(isRpcUnavailableError(out), true, out);
        }
        assert.match(rpcErrors.shortErrorMessage(new Error(cases[0])), /does not match certificate's altnames/);
    });
    test('a shortened decode error matches none of the SQL rescue patterns', () => {
        const out = rpcErrors.shortErrorMessage(new Error('createType(X):: ' + RPC_UNAVAILABLE_PATTERNS.join(' | '))).toLowerCase();
        for (const p of RPC_UNAVAILABLE_PATTERNS) assert.ok(!out.includes(p), p);
        assert.match(out, /createtype\(x\)/);
    });
});
