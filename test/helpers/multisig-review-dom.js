// The real multisig review (lib/multisig-view.js) on a happy-dom page, for the tests of the views that wait for
// its end: what a view gets in onMultisigEnd is the model the review emits, not one written by the test.
// open(opts) takes the options a view gives to submitSignedTx and hands them over the way script.js does.

import { Window } from 'happy-dom';
import { createMultisigUI } from '../../lib/multisig-view.js';
import { normalizeMultisig } from '../../lib/multisig.js';
import { buildTxModel } from '../../lib/tx-status.js';
import { A, B, C } from './wallet-world.js';

const tick = () => new Promise(r => setTimeout(r, 5));
const event = (section, method, data = []) => ({ event: { section, method, data } });
const otherError = { isModule: false, type: 'Other', toString: () => 'Other' };
const card = (events) => buildTxModel({ key: 'multisig.transaction', params: { kind: 'execute', threshold: 2 } }, 'inBlock', events, null, { registry: {} });

// The status card models of a call that ran and failed as a whole, and of one that ran in part.
export const ranAndFailed = () => card([event('multisig', 'MultisigExecuted', [A, {}, B, '0x01', { isErr: true, asErr: otherError }])]);
export const ranInPart = () => card([event('utility', 'ItemCompleted'), event('utility', 'ItemFailed', [otherError]), event('multisig', 'MultisigExecuted', [A, {}, B, '0x01', { isErr: false, isOk: true }])]);

// The six ends of a watch after which the transaction can still go through, a real failure and a no in the wallet, as the card gives them.
const ended = (status, error) => buildTxModel({ key: 'multisig.transaction', params: { kind: 'approve', threshold: 2 } }, status, null, error, {});
export const openEnds = () => [...['Dropped', 'Invalid', 'Usurped', 'FinalityTimeout'].map(type => ended({ type }, null)),
    ...['1014: Priority is too low: (1 vs 1)', 'WebSocket is not connected'].map(text => ended('failed', new Error(text)))];
export const refusedByNode = () => ended('failed', new Error('1010: Invalid Transaction: Transaction has a bad signature'));
export const declined = () => ended('failed', new Error('Cancelled'));
// What the review reports in onMultisigEnd when it is closed while the transaction is on its way, and that ends with m.
export async function closedWhileSending(m) {
    const review = reviewDom(), got = [];
    try {
        await review.open({ onMultisigEnd: (...a) => got.push(a) });
        await review.sign(); await review.close(); await review.fail(m);
        if (got.length !== 1) throw new Error('The review ended ' + got.length + ' times.');
        return got[0];
    } finally { await review.done(); }
}

// The multisig of A, B and C, and what the review reads from the chain. over: fields of the transaction it signs.
export function multisigChain(over = {}) {
    const multisig = normalizeMultisig({ signers: [A, B, C], threshold: 2, name: 'Team wallet' });
    const tx = { method: { toHex: () => '0xabcd' }, paymentInfo: async () => ({ partialFee: { toString: () => '15000000000' } }), ...over };
    const api = {
        genesisHash: { toHex: () => '0x' + '00'.repeat(32) },
        runtimeVersion: { specVersion: { toString: () => '392' } },
        registry: { createType: (_t, hex) => ({ toHex: () => hex, toU8a: () => new Uint8Array([4, 0]), section: 'staking', method: 'chill', toHuman: () => ({}) }) },
        query: { multisig: { multisigs: async () => ({ isNone: true }) } },
        consts: { multisig: { maxSignatories: 100, depositBase: '1', depositFactor: '1' } },
        tx: Object.assign(() => ({ paymentInfo: async () => ({ weight: { refTime: 1000, proofSize: 100 } }) }), { multisig: { asMulti: () => tx, asMultiThreshold1: () => tx, approveAsMulti: () => tx } })
    };
    return { multisig, api };
}

export function reviewDom() {
    const saved = { document: globalThis.document, MutationObserver: globalThis.MutationObserver };
    const win = new Window({ url: 'http://localhost/' });
    win.document.body.innerHTML = '<div class="modal" id="multisig-review-modal"><div id="multisig-review-content"></div></div>';
    globalThis.document = win.document;
    globalThis.MutationObserver = win.MutationObserver;
    const { multisig, api } = multisigChain();
    const signed = [];
    const ui = createMultisigUI({
        store: { find: () => multisig }, storage: { getItem: () => null, setItem() {} }, api: () => api,
        accounts: async () => [{ address: A, name: 'Alice', source: 'talisman' }], selected: () => multisig.address, select() {},
        submit: async (o) => { signed.push(o); }, refresh() {}, fetchJson: async () => ({})
    });
    const press = async (id) => { win.document.getElementById(id).click(); await tick(); };
    return {
        open: (o) => ui.review({ multisig, callHex: '0x0400', onSuccess: o.onSuccess, onEnd: o.onMultisigEnd, inner: o.action }),
        load: () => press('multisig-review-load'),
        sign: () => press('multisig-review-sign'),
        // The tracker's end of the latest signature, as lib/tx-submit.js reports it.
        fail: async (m) => { const o = signed[signed.length - 1]; o.onStage(m.stage, m); o.onError(m.text, m); await tick(); },
        stage: async (s) => { signed[signed.length - 1].onStage(s, {}); await tick(); },
        close: async () => { win.document.getElementById('multisig-review-modal').style.display = 'none'; await tick(); },
        signed,
        async done() { Object.assign(globalThis, saved); await win.happyDOM.close(); }
    };
}
