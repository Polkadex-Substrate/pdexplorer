import {checkDispatch} from './runtime-dispatch.js';
import { createCapabilitySession } from './runtime-capabilities.js';
import { REVIEW_CHANGED, reviewedCallOutcome, runtimeReviewKey } from './call-review.js';
import { readCallDraft } from './composer-draft.js';
import { stageOf } from './tx-status.js';

// Metadata alone does not identify unsigned origins. Only a successful External
// validation by TaggedTransactionQueue allows the explicitly reviewed bytes.
export async function submitUnsignedCall({ getContext, callHex, confirm, show, signal, onReference = () => {}, timeoutMs = 120000 }) {
    const start = getContext(), api = start.api, registry = api.registry;
    const gate = createCapabilitySession();
    gate.adopt({ genesisHash: api.genesisHash, runtimeMetadata: api.runtimeMetadata,
        runtimeVersion: api.runtimeVersion, isConnected: api.isConnected });
    if (gate.error()) throw new Error(gate.error());
    const runtime = runtimeReviewKey(api);
    const draft = readCallDraft(registry, callHex);
    const tx = api.tx(registry.createType('Call', callHex)), bytes = tx.toHex();
    let closed = false, off, timer, attempted = false;
    const control = new AbortController();
    let rejectPending;
    const interrupted = new Promise((_, reject) => { rejectPending = reject; });
    const within = work => Promise.race([work, interrupted]);
    function cancel() {
        rejectPending(new Error(REVIEW_CHANGED));
        destroy();
    }
    function destroy() {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        api.off?.('disconnected', disconnect);
        control.abort();
        off?.();
    }
    function disconnect(reason) {
        rejectPending(new Error(reason === 'timeout' ? 'Unsigned request timed out.' : REVIEW_CHANGED));
        if (attempted) show({ stage: 'waiting', body: 'Tracking stopped. Check the transaction before retrying.' });
        destroy();
    }
    function check() {
        const now = getContext();
        if (closed || signal?.aborted || now.error || now.api !== api || api.isConnected === false ||
            now.revision !== start.revision || api.registry !== registry || runtimeReviewKey(api) !== runtime ||
            tx.isSigned || tx.toHex() !== bytes || tx.method.toHex() !== callHex) throw new Error(REVIEW_CHANGED);
    }
    async function validate() {
        check();
        const {hash,number} = await api.rpc.chain.getHeader();
        check();
        const at = await api.at?.(hash);
        check();
        if (String(at?.runtimeVersion?.specVersion) !== String(api.runtimeVersion.specVersion) ||
            String(at?.runtimeVersion?.transactionVersion) !== String(api.runtimeVersion.transactionVersion)) throw new Error(REVIEW_CHANGED);
        await checkDispatch(registry,at.query,number,[tx.method]);
        check();
        const result = await at?.call?.taggedTransactionQueue?.validateTransaction?.('External', bytes, hash);
        check();
        if (result?.isOk !== true) throw new Error('The runtime did not accept this unsigned call.');
        return Number(number);
    }
    const handle = ({ status, events, dispatchError }) => {
        if (closed) return;
        if (status?.type === 'FinalityTimeout') { disconnect('timeout'); return; }
        const stage = stageOf(status);
        const execution = reviewedCallOutcome({ kind: 'unsigned', batches: 0 }, stage, events, registry);
        if (dispatchError) Object.assign(execution, { executed: false, execution: 'failed', outer: 'failed' });
        const failed = stage === 'failed' || execution.execution === 'failed';
        // One node gave it up, another may still hold it: not a failure (docs/UX-RULES.md 3).
        const open = !dispatchError && ['Dropped', 'Invalid', 'Usurped'].includes(status?.type);
        show({ stage: open ? 'waiting' : failed ? 'failed' : stage, execution, body: open ? 'Not confirmed. One node gave it up, another may still hold it. Check before you send it again.' : failed ? 'Unsigned transaction failed.'
            : execution.executed ? 'Call dispatch succeeded.' : execution.included ? 'Execution unverified.' : 'Waiting for inclusion.' });
        if (failed || ['finalized','unconfirmed','stalled'].includes(stage)) destroy();
    };
    api.on('disconnected', disconnect);
    signal?.addEventListener('abort', cancel, { once: true });
    try {
        timer = setTimeout(() => disconnect('timeout'), timeoutMs);
        await within(validate());
        check();
        if (await within(confirm({ draft, callHex, bytes }, { signal: control.signal })) !== true) throw new Error('Unsigned review cancelled.');
        const block = await within(validate());
        check();
        onReference({txHash:tx.hash.toHex(),block});
        attempted = true;
        show({ stage: 'broadcast', body: 'Submitting unsigned transaction.' });
        await within(Promise.resolve(tx.send(handle)).then(unsubscribe => {
            if (closed) unsubscribe?.();
            else off = unsubscribe;
        }));
        return { destroy };
    } catch (error) {
        destroy();
        if (attempted) throw new Error('Submission uncertain. Check the transaction before retrying.');
        throw error;
    }
}
