// Which indexer errors mean "the node was unavailable" rather than "this
// block is bad"?
//
// This distinction cost real data. The scanners record a scan failure in their
// catch block and bump an attempt counter; at SCAN_MAX_ATTEMPTS (10) a block is
// abandoned permanently. But a chain RPC disconnect throws in exactly the same
// place as a genuinely undecodable block — so ten unlucky disconnects retired
// three governance blocks forever (472,223 / 473,207 / 473,599, June 2026),
// with last_error values of "rpc not ready (disconnected mid-fetch)" and
// "Cannot read properties of null (reading 'rpc')".
//
// A node being down says nothing about a block. Those attempts must not count.

export const RPC_UNAVAILABLE_PATTERNS = [
    'rpc not ready',
    "reading 'rpc'",            // TypeError: Cannot read properties of null (reading 'rpc')
    'websocket is not connected',
    'no response received from rpc endpoint',   // the provider's own timeout
    'disconnected from',
    'connection dropped',
    'socket hang up',
    'econnrefused',
    'econnreset',
    'etimedout',
    ' enotfound',               // the name lookup failed; the space keeps "StorageNotFound" out
    ' eai_again',
    "match certificate's altnames"              // another server answered under the node's name
];

const textOf = (err) => String(err && err.message ? err.message : (err == null ? '' : err));

// The library's own words for bytes it could not read. Such an error is about the block, even when the text it quotes
// happens to hold one of the words above; taken for an outage, the block would be retried for ever.
const DECODE_ERROR = /\bcreateType\(|\bunable to decode\b|decoded input doesn't match/i;

// True when the error describes the transport, not the data.
export function isRpcUnavailableError(err) {
    // lib/extrinsic-decode.js quotes the first decode error in front of what then went wrong; the latter decides.
    if (err && err.blockDecodeError) return isRpcUnavailableError(err.cause);
    const msg = ` ${textOf(err).toLowerCase()}`;    // a pattern may start with a space
    if (DECODE_ERROR.test(msg)) return false;
    return RPC_UNAVAILABLE_PATTERNS.some(p => msg.includes(p));
}

// SQL LIKE patterns for retro-actively rescuing rows that were abandoned for
// transport reasons before the fix above existed.
export function rpcUnavailableLikePatterns() {
    return RPC_UNAVAILABLE_PATTERNS.map(p => `%${p}%`);
}

// One short line for a log or for scan_failures.last_error: no byte dumps (the library packs whole blocks into its
// messages), and no endpoint, host, address or credentials. In a decode error the transport words are taken out, so
// that the SQL rescue above, which sees only this text, cannot take the block for an outage.
export function shortErrorMessage(err) {
    let msg = textOf(err)
        .replace(/\b(?:wss?|https?):\/\/\S+/gi, '(endpoint)')
        .replace(/(match certificate's altnames): [\s\S]*/i, '$1 (hosts)')
        .replace(/\b(ENOTFOUND|EAI_AGAIN) \S+/g, '$1 (address)')
        .replace(/\b(E[A-Z_]{4,}) \S*[.:]\S*/g, '$1 (address)')
        .replace(/0x[0-9a-f]{8,}/gi, '0x…')
        .replace(/\s+/g, ' ').trim();
    if (DECODE_ERROR.test(msg)) {
        for (const p of RPC_UNAVAILABLE_PATTERNS) {
            for (let i; (i = msg.toLowerCase().indexOf(p)) !== -1;) msg = `${msg.slice(0, i)}(transport words)${msg.slice(i + p.length)}`;
        }
    }
    return msg.length > 200 ? msg.slice(0, 200) + '…' : msg;
}
