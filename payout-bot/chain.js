// Payout bot chain adapter (#199). The only file that talks to a node. Everything else (run.js) uses the adapter
// below, which the tests replace with a fake (test/helpers/payout-bot-world.js):
//
//   api            the ApiPromise: queries, consts, tx builders, registry
//   endpoint       the host (and port) of the endpoint that answered; never its userinfo, path or query
//   genesisHash    what the chain reported at connect, 0x hex
//   specVersion, decimals, ss58
//   epoch()        how many times the provider has reconnected since the first connection. run.js reads the
//                  genesis again whenever this changes, before it uses any read.
//   readGenesis()  the genesis hash read again (block 0), compared before every run and after every reconnect
//   paymentInfo(tx, address)   { weight, partialFee (bigint planck) }
//   nextNonce(address)         system.accountNextIndex
//   bestBlock()                the best block number
//   sign(tx, pair, { nonce, mortalBlocks, tip })
//                  signs with signAsync (mortal, the given nonce and tip) and sends nothing:
//                  { tx, txHash, pendingUntilBlock } where pendingUntilBlock is the death block of the era it was
//                  signed with. Throws when the signed transaction is not mortal.
//   send(signed, { timeoutMs, onSubmitted })
//                  sends a signed transaction and waits for a FINALIZED block:
//                  { finalized: true, txHash, blockHash, blockNumber, events }, or { finalized: false, rejected: true,
//                  txHash, error } when the node refused it as invalid (it can never be included), or
//                  { finalized: false, txHash } when it was not finalized in time or left the pool for another reason.
//                  Throws when the connection broke while sending (the transaction may still be in a pool).
//   disconnect()
//
// The bot connects only to the endpoints of the config (wss://, or ws:// on loopback when allowed), in order, and
// takes the first that answers within the timeout.

import { ApiPromise, WsProvider } from '@polkadot/api';
import { endpointHost, scrubEndpoints } from './config.js';

export const NOT_MORTAL_TEXT = 'Refusing to send: the signed transaction is not mortal.';

const withTimeout = (p, ms, what) => {
    let t;
    return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${what} timed out`)), ms); })]).finally(() => clearTimeout(t));
};

// Opens one endpoint (the normalised href). Returns { api, provider }.
async function connectOne(href, timeoutMs) {
    const provider = new WsProvider(href, 2500, {}, 60_000);
    try {
        await withTimeout(provider.isReady, timeoutMs, 'connect');
        const api = await withTimeout(ApiPromise.create({ provider, noInitWarn: true, throwOnConnect: true }), timeoutMs, 'api');
        return { api, provider };
    } catch (e) {
        try { await provider.disconnect(); } catch (_) { /* already closed */ }
        throw e;
    }
}

/**
 * Signs with signAsync and checks the result is mortal. `readBest` is called after signing: the era's death is
 * taken at that block, which is at or after the block the era was anchored to, so the result is never earlier than
 * the real death block (at worst one period later). Nothing is sent.
 */
export async function signMortal(tx, pair, { nonce, mortalBlocks = 64, tip = 0 } = {}, readBest) {
    const signed = await tx.signAsync(pair, { nonce, era: mortalBlocks, tip });
    const era = signed && signed.era;
    if (!era || !era.isMortalEra) throw new Error(NOT_MORTAL_TEXT);
    const best = await readBest();
    const pendingUntilBlock = Number(era.asMortalEra.death(best));
    if (!Number.isInteger(pendingUntilBlock) || pendingUntilBlock <= 0) throw new Error(NOT_MORTAL_TEXT);
    return { tx: signed, txHash: signed.hash.toHex(), pendingUntilBlock };
}

// The node answered that the transaction is invalid (code 1010, "Invalid Transaction"): it can never be included.
// 1012 (temporarily banned), 1013 (already imported) and 1014 (priority too low) are not definite: a copy of it, or
// an earlier transaction with the same nonce, may still be in a pool.
const definitelyRejected = (message) => /^\s*1010\b/.test(String(message)) || /\bInvalid Transaction\b/.test(String(message));

export async function connectChain(endpoints, { timeoutMs = 20_000, log, open = connectOne } = {}) {
    let opened = null, endpoint = null;
    for (const url of endpoints) {
        let href;
        try { href = new URL(url).href; } catch (e) { continue; }
        try { opened = await open(href, timeoutMs); endpoint = endpointHost(href); break; } catch (e) {
            if (log) log.warn('error', 'An rpc endpoint did not answer.', { endpoint: endpointHost(href), error: scrubEndpoints(String(e && e.message || e)) });
        }
    }
    if (!opened) throw new Error('no endpoint answered');
    const { api, provider } = opened;

    let reconnects = 0;
    if (provider && typeof provider.on === 'function') provider.on('connected', () => { reconnects++; });

    const bestBlock = async () => (await api.rpc.chain.getHeader()).number.toNumber();
    const chain = {
        api,
        endpoint,
        genesisHash: api.genesisHash.toHex(),
        specVersion: api.runtimeVersion.specVersion.toNumber(),
        decimals: (api.registry.chainDecimals || [])[0],
        ss58: api.registry.chainSS58,
        epoch: () => reconnects,
        async readGenesis() { return (await api.rpc.chain.getBlockHash(0)).toHex(); },
        async paymentInfo(tx, address) {
            const info = await tx.paymentInfo(address);
            return { weight: info.weight, partialFee: info.partialFee.toBigInt() };
        },
        async nextNonce(address) { return (await api.rpc.system.accountNextIndex(address)).toNumber(); },
        bestBlock,
        sign(tx, pair, options = {}) { return signMortal(tx, pair, options, bestBlock); },
        send(signed, { timeoutMs = 600_000, onSubmitted } = {}) {
            const tx = signed.tx;
            return new Promise((resolve, reject) => {
                let unsub = null, done = false, told = false;
                const txHash = signed.txHash;
                const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); try { unsub && unsub(); } catch (_) { /* closed */ } fn(v); };
                const timer = setTimeout(() => finish(resolve, { finalized: false, txHash }), timeoutMs);
                tx.send((result) => {
                    const st = result.status;
                    if (!told) { told = true; if (onSubmitted) onSubmitted(txHash); }
                    if (st.isFinalized) {
                        const blockHash = st.asFinalized.toHex();
                        api.rpc.chain.getHeader(blockHash)
                            .then(h => h.number.toNumber(), () => null)
                            .then(blockNumber => finish(resolve, { finalized: true, txHash, blockHash, blockNumber, events: result.events }));
                    } else if (st.isInvalid) {
                        finish(resolve, { finalized: false, rejected: true, txHash, error: 'Invalid' });
                    } else if (st.isDropped || st.isUsurped || st.isFinalityTimeout) {
                        finish(resolve, { finalized: false, txHash });
                    }
                }).then(u => { unsub = u; if (done) { try { u(); } catch (_) { /* closed */ } } }, (e) => {
                    const message = scrubEndpoints(String(e && e.message || e));
                    if (definitelyRejected(message)) finish(resolve, { finalized: false, rejected: true, txHash, error: message });
                    else finish(reject, new Error(message));
                });
            });
        },
        async disconnect() { try { await api.disconnect(); } catch (_) { /* closed */ } }
    };
    return chain;
}
