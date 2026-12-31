import { REVIEW_CHANGED } from './call-review.js';

// The wait for an offline signature (Runtime & RPC, Offline file or QR). It is
// bounded by the transaction's own expiry: the chain's height decides, never
// the clock. Blocks kept back at the end of the lifetime:
const MARGIN_BLOCKS = 6;   // from the end of the wait to the expiry, for sending
const FLOOR_BLOCKS = 2;    // nothing is broadcast this close to the expiry
const MIN_BLOCKS = 10;     // a wait shorter than this is not worth starting
const BLOCK_MS = 12000, NODE_MS = 10000;

const TOO_SHORT = 'This lifetime is too short for offline signing. Choose a longer lifetime and review again. Nothing was signed.';
const NO_HEADS = 'This node does not report new blocks. Try another node. Nothing was signed.';
const DROPPED = 'The connection to the node dropped. Nothing was sent. Start a new review.';
const SILENT = 'The node did not answer. Nothing was sent. Start a new review.';
const NONCE_MOVED = 'The signer nonce changed. Review again; nothing was sent.';

const heightOf = header => Number(BigInt(String(header.number)));

// check() throws when the review is out of date. within(ms, promise) rejects
// with cause 'deadline'. onEnd closes the review and the panel. The first
// reason to end wins, and nothing opens the wait again.
export function offlineWait({ api, address, check, within, expiredText, onEnd }) {
    let limit = null, bound = null, last = null, reason = null, closed = false, reading = false, signed = false, unsubscribe, opened, fail;
    const listeners = new Set();
    const ended = new Promise((_, reject) => { fail = reject; });
    ended.catch(() => {});
    const ready = new Promise(resolve => { opened = resolve; });

    function end(error) {
        if (reason || closed) return;
        reason = error; fail(error); onEnd();
    }
    const expired = () => new Error(expiredText, { cause: 'deadline' });
    // One light read per block, one at a time. A failed read is no evidence;
    // every gate reads the nonce again and refuses when it cannot.
    async function readNonce(nonce) {
        if (nonce == null || reading) return;
        reading = true;
        try {
            const next = await within(NODE_MS, api.rpc.system.accountNextIndex(address));
            if (BigInt(String(next)) !== BigInt(nonce)) end(new Error(NONCE_MOVED));
        } catch { /* the gates decide */ } finally { reading = false; }
    }
    function onHead(header, nonce) {
        if (closed || reason) return;
        const height = heightOf(header);
        if (!Number.isSafeInteger(height)) return;
        try { check(); } catch (error) { return end(error); }
        limit.head = height; limit.headAt = Date.now();
        for (const listener of [...listeners]) listener(height);
        if (height >= bound) return end(expired());
        readNonce(nonce);
    }
    function close() {
        closed = true;
        const off = unsubscribe; unsubscribe = null; listeners.clear();
        try { off?.(); } catch { /* a dead link may refuse */ }
    }
    return {
        ended, ready, end, close,
        get reason() { return reason; },
        dropped() { end(new Error(DROPPED)); },
        // Opens the wait at the height just read. nonce is the account's next
        // nonce while nothing else was sent, or null for a replacement.
        async open({ death, height, nonce }) {
            const cutoff = death - MARGIN_BLOCKS;
            bound = cutoff; last = death;
            limit = { death, cutoff, head: height, headAt: Date.now(), blockMs: BLOCK_MS, replied: false,
                onHead: listener => { listeners.add(listener); return () => listeners.delete(listener); } };
            if (cutoff - height < MIN_BLOCKS) throw new Error(TOO_SHORT);
            try {
                // A subscription that starts after the wait ended is closed at once.
                await within(NODE_MS, Promise.resolve(api.rpc.chain.subscribeNewHeads(header => onHead(header, nonce)))
                    .then(off => { if (closed) off(); else unsubscribe = off; }));
            } catch { throw reason || new Error(NO_HEADS); }
            if (reason) throw reason;
            if (cutoff - limit.head < MIN_BLOCKS) throw new Error(TOO_SHORT);
            opened();
            return limit;
        },
        // Only a backstop for a subscription that goes silent: twice the nominal time.
        backstop: promise => within(2 * (limit.cutoff - limit.head) * BLOCK_MS, promise)
            .catch(error => { throw error.cause === 'deadline' ? expired() : error; }),
        // The chain reads at a gate are the node's time, not the person's.
        gate: (ms, promise) => within(ms, promise)
            .catch(error => { throw error.cause === 'deadline' && error.message !== expiredText ? new Error(SILENT) : error; }),
        // Every height read at a gate is judged here as well.
        checkHeight(height) { if (bound !== null && height >= bound) throw expired(); },
        replied() { signed = true; },
        // The signature is checked: the blocks kept back are for sending now.
        sending() { bound = last - FLOOR_BLOCKS; },
        // The text for a run that ended before any broadcast was attempted.
        text(message, cause) {
            if (reason) ({ message, cause } = reason);
            if (cause === 'deadline') return expiredText + (signed || limit?.replied
                ? ' Destroy the old signed response. It stays valid until block ' + last + '.' : '');
            if (message === SILENT || cause === 'silent') return SILENT + (signed ? ' Destroy the old signed response. It stays valid until block ' + last + '.' : '');
            if (!signed) return message;
            // Said below once, and a new review is needed: not the button again (lib/sign-wait.js, NO_ANSWER_TEXT).
            const why = message === REVIEW_CHANGED ? '' : message.replace(/ (?:Review again; nothing was sent|Nothing was sent(?: and no fee was charged)?|Press the button again when you are ready|Start a new review)\./g, '') + ' ';
            return why + 'Something changed after you signed. Nothing was sent. Start a new review and sign the new request. '
                + 'Destroy the old signed response: it stays valid until block ' + last + '.';
        }
    };
}
