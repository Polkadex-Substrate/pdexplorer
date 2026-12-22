import { TypeRegistry, Metadata } from '@polkadot/types';
import fixture from '../test/fixtures/metadata-mainnet-394.json';
import { mountScaleCallWorkspace } from '../lib/scale-call-view.js';
import { mountRawDecoder } from '../lib/raw-decoder-view.js';
import { mountExtrinsicWorkspace } from '../lib/extrinsic-workspace.js';
import { confirmCallReview } from '../lib/call-review-view.js';

const registry = new TypeRegistry();
registry.setMetadata(new Metadata(registry, fixture.metadata));
let context = { registry, metadata: registry.metadata, genesisHash: fixture.genesisHash, specVersion: fixture.specVersion, transactionVersion: fixture.transactionVersion };
let tick, abort, model;
const copied = [];
mountRawDecoder(document.getElementById('raw'), {
    getApi: () => ({ registry, runtimeVersion: context, genesisHash: context.genesisHash }),
    watch: () => () => {}, download: () => {}
});
const editor = mountScaleCallWorkspace(document.getElementById('editor'), {
    getContext: () => context,
    writeText: async text => { copied.push(text); },
    watch: fn => { tick = fn; return () => { tick = null; }; }
});
mountExtrinsicWorkspace(document.getElementById('submit'), {
    editor, getContext: () => context, multisigs: () => [],
    watch: () => () => {}, writeText: async text => { copied.push(text); }
});
document.getElementById('open-review').addEventListener('click', () => {
    abort?.abort(); abort = new AbortController();
    document.getElementById('decision').textContent = '';
    confirmCallReview(document.getElementById('review'), model, { signal: abort.signal }).then(answer => {
        document.getElementById('decision').textContent = answer ? 'approved' : 'declined';
    });
});
window.parity = {
    // The runner supplies models from the real submission service backed by
    // an in-memory RPC fixture. This page has no wallet, key or RPC connection.
    setReview: value => { model = value; },
    invalidateReview: () => abort?.abort(),
    changeRuntime: () => { context = { ...context, specVersion: context.specVersion + 1 }; tick?.(); },
    decode: hex => { const call = registry.createType('Call', hex); return { section: call.section, method: call.method, argument: call.args[0].toHex() }; },
    copied
};

if (location.search === '?recovery') {
    const { mountRecovery } = await import('../lib/recovery-view.js');
    const root = document.querySelector('main');
    const api = {genesisHash:fixture.genesisHash, consts:{recovery:{maxFriends:9,configDepositBase:'5000000000000',friendDepositFactor:'500000000000'}},
        query:{recovery:{recoverable:async()=>({isNone:true}),activeRecoveries:{entries:async()=>[]}}}};
    mountRecovery(root,{getContext:()=>({api}),watch:()=>()=>{}});
}

if (location.search === '?contacts') {
    const { createContacts } = await import('../lib/private-contacts.js');
    const { mountContacts, pickContact } = await import('../lib/private-contacts-view.js');
    const { startInputActionsObserver } = await import('../lib/input-actions.js');
    const book = createContacts(localStorage);
    document.querySelector('main').innerHTML = `<h1>Watchlist</h1>
        <div id="contacts" data-private-contacts></div>
        <label class="scale-field">Recipient<input data-input-kind="address" id="send-to-input"></label>`;
    mountContacts(document.getElementById('contacts'), { book, download: () => {} });
    startInputActionsObserver(document, { pick: () => pickContact(document, book) });
}
