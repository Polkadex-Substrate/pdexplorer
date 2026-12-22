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

if (location.search === '?identity') {
    const {mountIdentityEditor} = await import('../lib/identity-editor-view.js');
    const modal = document.getElementById('identity-fixture').content.querySelector('#identity-modal');
    document.querySelector('main').replaceChildren(modal);
    modal.style.display='flex';
    const address=registry.createType('AccountId',new Uint8Array(32).fill(8)).toString();
    const api={registry,query:{identity:{identityOf:async()=>({isNone:true}),registrars:async()=>[]}},
        consts:{identity:{basicDeposit:'15630000000000',byteDeposit:'60000000000'}},
        tx:{identity:{setIdentity:input=>({method:{args:[registry.createType('PalletIdentityLegacyIdentityInfo',input)]}})}}};
    await mountIdentityEditor(modal,{getContext:()=>({api,address})});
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
