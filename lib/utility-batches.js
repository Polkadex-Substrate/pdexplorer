import { decodeDispatchError } from './tx-status.js';

export function batchMode(method) {
    switch (method) {
        case 'batch': return 'Stops on the first error. Earlier calls can take effect.';
        case 'batch_all': case 'batchAll': return 'Rolls back this batch if a call returns an error.';
        case 'force_batch': case 'forceBatch': return 'Continues after errors. Check each result.';
        default: return '';
    }
}

function quote(info) {
    const fee = String(info?.partialFee);
    const refTime = String(info?.weight?.refTime), proofSize = String(info?.weight?.proofSize);
    if (![fee, refTime, proofSize].every(n => /^\d+$/.test(n))) throw new Error('Could not estimate batch fees and weight.');
    return { fee, weight:{refTime,proofSize} };
}

// Only after the shared signed-origin policy and depth checks have passed.
// Quotes for children are standalone comparisons, never a sum of fees.
export async function estimateBatch(api, call, account, total, check) {
    const pending = [];
    function describe(value, path) {
        const row = { path, method:value.method, name:value.section + '.' + value.method };
        if (path) pending.push({ row, value });
        if (value.section === 'utility' && batchMode(value.method)) {
            if (!value.args[0].length) throw new Error('Add at least one call to each batch.');
            row.children = Array.from(value.args[0], (child,i) => describe(child, path ? path + '.' + (i+1) : String(i+1)));
        }
        return row;
    }
    const root = describe(call, '');
    async function worker() {
        while (pending.length) {
            check();
            const {row, value} = pending.shift();
            const info = await api.tx(value).paymentInfo(account);
            Object.assign(row, quote(info));
        }
    }
    await Promise.all(Array.from({ length: Math.min(pending.length,4) },worker));
    check();
    return Object.assign(root, quote(total));
}

// Utility emits a child's events before its parent's ItemCompleted. Consume
// in call order and never infer an item's success from an outer success.
export function batchItems(batch, events, registry) {
    const stream = events.filter(e => String(e.section) === 'utility');
    const items = [];
    let pos = 0, complete = true, failed = false;
    const peek = () => String(stream[pos]?.method);
    function walk(group) {
        let partial = false, stopped = false, directError = false;
        for (const [index, child] of group.children.entries()) {
            const item = {path:child.path,name:child.name,state:'unverified'};
            items.push(item);
            if (stopped) { item.state = 'skipped'; continue; }
            let innerFailed = false;
            if (child.children) {
                innerFailed = walk(child);
                if (!complete) return false;
            }
            const next = stream[pos], method = peek();
            if (method === 'ItemCompleted') item.state = innerFailed ? 'partial' : 'completed';
            else if ((method === 'ItemFailed' && group.method === 'forceBatch') ||
                (method === 'BatchInterrupted' && group.method === 'batch' && Number(next.data?.[0]) === index)) {
                stopped = method === 'BatchInterrupted';
                item.state = 'failed'; failed = partial = directError = true;
                item.reason = decodeDispatchError(next.data?.[stopped ? 1 : 0], registry)?.text || 'Dispatch failed.';
            } else { complete = false; return false; }
            pos++;
            partial ||= innerFailed;
        }
        if (!stopped) {
            if (peek() !== (directError ? 'BatchCompletedWithErrors' : 'BatchCompleted')) complete = false;
            else pos++;
        }
        return partial;
    }
    walk(batch);
    complete &&= pos === stream.length;
    failed ||= stream.some(e => ['BatchInterrupted','ItemFailed','BatchCompletedWithErrors'].includes(String(e.method)));
    // Ambiguous nesting, rolled-back events or missing records prevent
    // attributing events to individual items with confidence.
    if (!complete && batch.method === 'batch' && !batch.children.some(c => c.children) &&
        stream.length === 1 && String(stream[0].method) === 'BatchInterrupted') {
        const index = Number(stream[0].data?.[0]);
        if (Number.isInteger(index) && index >= 0 && index < batch.children.length) {
            const reason = decodeDispatchError(stream[0].data?.[1], registry)?.text || 'Dispatch failed.';
            return { complete, failed, items:batch.children.map(({path,name},i)=>({
                path, name, state:i < index ? 'unverified' : i === index ? 'failed' : 'skipped', reason:i === index ? reason : null
            })) };
        }
    }
    if (!complete) return { complete, failed, items:[] };
    return { complete, failed, items };
}
