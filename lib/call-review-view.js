import { batchMode } from './utility-batches.js';
import { formatPlanck } from './tx-status.js';

let nextId = 0;
const activeReviews = new WeakMap();
// Inline, keyboard-accessible review. The future workspace owns the route,
// supplies the root and aborts it when its account/draft/connection changes.
export function confirmCallReview(root, review, { signal } = {}) {
    if (signal?.aborted) return Promise.resolve(false);
    activeReviews.get(root)?.();
    const doc = root.ownerDocument, win = doc.defaultView, previous = doc.activeElement;
    const events = new win.AbortController();
    const make = (tag, text, cls) => { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; if (cls) el.className = cls; return el; };
    const form = make('form', undefined, 'call-review');
    const heading = make('h2', 'Review transaction'); heading.id = 'call-review-' + (++nextId); heading.tabIndex = -1;
    form.setAttribute('aria-labelledby', heading.id); form.append(heading);
    const list = make('dl'); form.append(list);
    const row = (label, value) => list.append(make('dt', label), make('dd', String(value)));
    row('Origin', review.kind); row('Signer and fee payer', review.signer); row('Execution account', review.executionAccount);
    if (review.replaces) {
        row('Replaces pending transaction', review.replaces);
        form.append(make('p','Same nonce, higher tip. Only one transaction can use this nonce.'));
    }
    row('Estimated network fee', formatPlanck(review.fee, 12, 12) + ' PDEX');
    row('Multisig approval deposit', formatPlanck(review.deposit, 12, 12) + ' PDEX');
    row('Tip', formatPlanck(review.tip, 12, 12) + ' PDEX');
    row('Nonce', review.nonce); row('Era', review.era); row('Valid before block', review.validUntil);
    row('Genesis hash', review.payload.genesisHash); row('Runtime spec', BigInt(review.payload.specVersion).toString());
    row('Transaction version', BigInt(review.payload.transactionVersion).toString());
    row('Metadata fingerprint', review.metadataFingerprint);
    row('Signing metadata hash', review.payload.metadataHash || 'Not requested');
    form.append(make('p', review.requirements, 'ui-caption'), make('p', review.depositNote, 'ui-caption'));
    if (review.intent === 'approve') form.append(make('p', 'This is an approval. The underlying multisig call will not execute until enough signers approve.', 'ui-caption'));
    if (review.batch) {
        const weight = value => 'Ref time ' + value.refTime + ' · Proof size ' + value.proofSize;
        row('Total transaction weight', weight(review.batch.weight));
        form.append(make('p', batchMode(review.batch.method)));
        const estimates = make('details');
        estimates.append(make('summary', 'Fees and weights by call'),
            make('p', 'Standalone estimates in PDEX. Check the submitted transaction fee above.'));
        function add(group) {
            for (const item of group.children) {
                estimates.append(make('p', item.path + ' · ' + item.name + ' · ' + formatPlanck(item.fee,12,12)
                    + ' PDEX · ' + weight(item.weight)));
                if (item.children) { estimates.append(make('p', batchMode(item.method))); add(item); }
            }
        }
        add(review.batch); form.append(estimates);
    }
    const decoded = make('pre', JSON.stringify(review.call, null, 2)); decoded.setAttribute('aria-label', 'Decoded nested call'); form.append(decoded);
    for (const [name, title, bytes] of [['inner','Reviewed call bytes',review.callHex],['outer','Submitted wrapper bytes',review.outerHex]]) {
        const label = make('label', title, 'ui-field');
        const value = make('textarea', undefined, 'ui-input'); value.readOnly = true; value.rows = 3; value.value = bytes;
        value.setAttribute('data-review-' + name, ''); label.append(value); form.append(label);
    }
    const ack = make('label', undefined, 'call-review-ack'), check = make('input'); check.type = 'checkbox';
    ack.append(check, doc.createTextNode('I reviewed the accounts, call, fee and deposit requirements.'));
    const actions = make('div', undefined, 'call-review-actions'), yes = make('button', 'Approve and open wallet', 'validate-primary'), no = make('button', 'Cancel', 'validate-secondary');
    yes.type = 'submit'; yes.disabled = true; yes.dataset.reviewConfirm = '';
    no.type = 'button'; no.dataset.reviewCancel = ''; actions.append(yes, no); form.append(ack, actions);
    root.replaceChildren(form); heading.focus();
    return new Promise(resolve => {
        let done = false;
        const finish = answer => {
            if (done) return; done = true; events.abort(); signal?.removeEventListener('abort', abort);
            activeReviews.delete(root); root.replaceChildren(); if (previous?.isConnected) previous.focus(); resolve(answer);
        };
        const abort = () => finish(false), on = (el, event, fn) => el.addEventListener(event, fn, { signal: events.signal });
        on(check, 'change', () => { yes.disabled = !check.checked; });
        on(form, 'submit', e => { e.preventDefault(); if (check.checked) finish(true); });
        on(no, 'click', abort);
        on(root, 'keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); } });
        activeReviews.set(root, abort);
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort();
    });
}
