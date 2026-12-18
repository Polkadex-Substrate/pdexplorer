// Payout bot chain adapter (#199). The only file that talks to a node. Everything else (run.js) uses the adapter
// below, which the tests replace with a fake (test/helpers/payout-bot-world.js):
//
//   api            the ApiPromise: queries, consts, tx builders, registry
//   endpoint       the endpoint that answered
//   genesisHash    what the chain reported at connect, 0x hex
//   specVersion, decimals
//   readGenesis()  the genesis hash read again (block 0), compared before every run and after every reconnect
//   paymentInfo(tx, address)   { weight, partialFee (bigint planck) }
//   nextNonce(address)         system.accountNextIndex
//   bestBlock()                the best block number
//   submit(tx, pair, { nonce, mortalBlocks, tip, timeoutMs, onSubmitted })
//                  signs (mortal, the given nonce, the given tip) and waits for a FINALIZED block:
//                  { finalized: true, txHash, blockHash, blockNumber, events } or, when not finalized in time or
//                  dropped from the pool, { finalized: false, txHash }. Throws when the pool refuses it outright.
//   disconnect()
//
// The bot connects only to the endpoints of the config (wss://, or ws:// on loopback when allowed), in order, and
// takes the first that answers within the timeout.

import { ApiPromise, WsProvider } from '@polkadot/api';

const withTimeout = (p, ms, what) => {
    let t;
    return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${what} timed out`)), ms); })]).finally(() => clearTimeout(t));
};

async function connectOne(endpoint, timeoutMs) {
    const provider = new WsProvider(endpoint, 2500, {}, 60_000);
    try {
        await withTimeout(provider.isReady, timeoutMs, 'connect');
        const api = await withTimeout(ApiPromise.create({ provider, noInitWarn: true, throwOnConnect: true }), timeoutMs, 'api');
        return api;
    } catch (e) {
        try { await provider.disconnect(); } catch (_) { /* already closed */ }
        throw e;
    }
}

export async function connectChain(endpoints, { timeoutMs = 20_000, log } = {}) {
    let api = null, endpoint = null;
    for (const url of endpoints) {
        try { api = await connectOne(url, timeoutMs); endpoint = url; break; } catch (e) {
            if (log) log.warn('error', 'An rpc endpoint did not answer.', { endpoint: url, error: String(e && e.message || e) });
        }
    }
    if (!api) throw new Error('no endpoint answered');

    const chain = {
        api,
        endpoint,
        genesisHash: api.genesisHash.toHex(),
        specVersion: api.runtimeVersion.specVersion.toNumber(),
        decimals: (api.registry.chainDecimals || [])[0],
        async readGenesis() { return (await api.rpc.chain.getBlockHash(0)).toHex(); },
        async paymentInfo(tx, address) {
            const info = await tx.paymentInfo(address);
            return { weight: info.weight, partialFee: info.partialFee.toBigInt() };
        },
        async nextNonce(address) { return (await api.rpc.system.accountNextIndex(address)).toNumber(); },
        async bestBlock() { return (await api.rpc.chain.getHeader()).number.toNumber(); },
        submit(tx, pair, { nonce, mortalBlocks = 64, tip = 0, timeoutMs = 600_000, onSubmitted } = {}) {
            return new Promise((resolve, reject) => {
                let unsub = null, done = false, txHash = null;
                const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); try { unsub && unsub(); } catch (_) { /* closed */ } fn(v); };
                const timer = setTimeout(() => finish(resolve, { finalized: false, txHash }), timeoutMs);
                tx.signAndSend(pair, { nonce, era: mortalBlocks, tip }, (result) => {
                    const st = result.status;
                    if (!txHash && result.txHash) { txHash = result.txHash.toHex(); if (onSubmitted) onSubmitted(txHash); }
                    if (st.isFinalized) {
                        const blockHash = st.asFinalized.toHex();
                        api.rpc.chain.getHeader(blockHash)
                            .then(h => h.number.toNumber(), () => null)
                            .then(blockNumber => finish(resolve, { finalized: true, txHash, blockHash, blockNumber, events: result.events }));
                    } else if (st.isDropped || st.isInvalid || st.isUsurped || st.isFinalityTimeout) {
                        finish(resolve, { finalized: false, txHash });
                    }
                }).then(u => { unsub = u; if (done) { try { u(); } catch (_) { /* closed */ } } }, (e) => finish(reject, new Error(String(e && e.message || e))));
            });
        },
        async disconnect() { try { await api.disconnect(); } catch (_) { /* closed */ } }
    };
    return chain;
}
