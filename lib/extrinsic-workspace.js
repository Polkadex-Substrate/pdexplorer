import {localize,language} from './parity-language.js';
import { offlineSigner, OFFLINE_EXPIRED } from './offline-signing-view.js';
import { createMetadataHashSource } from './metadata-hash.js';
import { recipient } from './asset-actions.js';
import { mountPure } from './pure-proxy-view.js';
import { signingFields } from './signing-options-view.js';
import { isProxyMaintenance } from './proxy-review.js';
import { signedOriginPolicy } from './runtime-capabilities.js';
import { blake2AsHex } from '@polkadot/util-crypto';
import { mountActivity } from './transaction-activity-view.js';
import { proxyTypesOf } from './validator-delegate.js';
import { confirmCallReview } from './call-review-view.js';
import { submitReviewedCall } from './reviewed-call-submit.js';
import { submitUnsignedCall } from './unsigned-call.js';
import { notConfirmed } from './tx-status.js';
import { shareCall, restoreCall } from './composer-draft.js';

const draftKey = 'pdex.call.v1';
const OFFLINE_PERIOD = '64';   // blocks, about ten minutes, unless a lifetime is chosen

export function renderBatchResults(root, execution) {
    root.replaceChildren();
    if (!execution?.items?.length) return;
    const doc = root.ownerDocument;
    const details = doc.createElement('details'), summary = doc.createElement('summary');
    summary.textContent = 'Call results';
    details.append(summary);
    for (const item of execution.items) {
        const row = doc.createElement('p');
        row.textContent = [item.path, item.name, item.state, item.reason].filter(Boolean).join(' · ');
        details.append(row);
        if (item.state === 'failed') details.open = true;
    }
    root.append(details);
}

function confirmUnsigned(root, { draft, bytes }, { signal }) {
    if (signal.aborted) return Promise.resolve(false);
    const doc = root.ownerDocument, previous = doc.activeElement;
    root.innerHTML = `<section class="call-review">
        <h2 tabindex="-1">Review unsigned call</h2>
        <p>No wallet signature. Check the call and its effects.</p>
        <pre></pre><p>Unsigned extrinsic</p><pre data-unsigned-bytes tabindex="0"></pre>
        <div class="call-review-actions"><button type="button" class="validate-primary">Submit unsigned</button>
        <button type="button" class="validate-secondary" data-unsigned-cancel>Cancel</button></div></section>`;
    root.querySelector('pre').textContent = JSON.stringify(draft, null, 2);
    root.querySelector('[data-unsigned-bytes]').textContent = bytes;
    root.querySelector('h2').focus();
    return new Promise(resolve => {
        const cancel = () => finish(false);
        function finish(ok) {
            signal.removeEventListener('abort', cancel);
            root.replaceChildren();
            if (previous?.isConnected) previous.focus();
            resolve(ok);
        }
        signal.addEventListener('abort', cancel, { once: true });
        root.querySelector('section').onkeydown = e => { if (e.key === 'Escape') cancel(); };
        root.querySelector('[data-unsigned-cancel]').onclick = cancel;
        root.querySelector('.validate-primary').onclick = () => finish(true);
    });
}

export function mountExtrinsicWorkspace(root, { editor, open, getContext, watch, multisigs, getSigner, writeText, locate, getMetadata }) {
    const doc = root.ownerDocument, win = doc.defaultView;
    const t=localize(doc);
    root.innerHTML = `
        <details><summary>Draft and sharing</summary>
            <p class="scale-hint">Saved in this tab. Anyone with a link can read all call arguments.</p>
            <div class="scale-actions">
                <button type="button" class="ui-action" data-save-call>Save draft</button>
                <button type="button" class="ui-action" data-load-call>Load draft</button>
                <button type="button" class="ui-action" data-forget-call>Forget draft</button>
                <button type="button" class="ui-action" data-share-call>Copy call link</button>
            </div>
        </details>
        <div data-pure></div>
        <div data-execution hidden>
            <label class="scale-field">Send as<select data-origin>
                <option value="direct">Connected account</option><option value="proxy">Proxy</option>
                <option value="multisig">Multisig</option><option value="recovered">Recovered account</option><option value="unsigned">Unsigned</option>
            </select></label>
            <div data-proxy-fields hidden>
                <label class="scale-field">Proxy action<select data-proxy-action>
                    <option value="immediate">Execute now</option><option value="announce">Announce call</option>
                    <option value="execute">Execute announced call</option><option value="remove">Withdraw announcement</option>
                    <option value="reject">Reject as account owner</option>
                </select></label>
                <label class="scale-field" hidden>Delegate<input data-delegate data-input-kind="address" autocomplete="off" spellcheck="false"></label>
                <label class="scale-field">Proxied account<input data-real data-input-kind="address" autocomplete="off" spellcheck="false"></label>
                <label class="scale-field">Proxy type<select data-proxy-type></select></label>
            </div>
            <div data-recovered-fields hidden><label class="scale-field">Account to act for<input data-input-kind="address" data-recovered autocomplete="off" spellcheck="false"></label></div>
            <div data-multi-fields hidden>
                <label class="scale-field">Saved multisig<select data-multisig></select></label>
                <label class="scale-field">Action<select data-mode><option value="initiate">Start</option><option value="approve">Approve pending</option></select></label>
            </div>
            <p class="scale-hint" data-authority></p>
            <div data-device-fields>
                <label class="scale-field">Sign with<select data-signing-device>
                    <option value="wallet">Connected wallet</option>
                    <option value="offline">Offline file or QR</option>
                    <option value="hardware">Hardware via extension</option>
                </select></label>
                <label class="scale-field" hidden>Offline signer address<input data-offline-account data-input-kind="address" autocomplete="off"></label>
                <p class="scale-hint" data-device-note hidden></p>
            </div>
            <details data-signing-options></details>
            <div class="scale-actions"><button type="button" class="validate-primary" data-review-call>Review transaction</button></div>
        </div>
        <p role="status" data-call-result></p><div data-batch-result></div><div data-confirm></div><div data-activity></div>`;
    for(const node of root.querySelectorAll('summary,button,option,label')){
        const caption=node.firstChild;
        if(caption?.nodeType!==3)continue;
        const value=t(caption.data);
        if(value!==caption.data){caption.data=value;node.lang=language(doc);}
    }
    const q = selector => root.querySelector(selector);
    const execution = q('[data-execution]'), kind = q('[data-origin]'), proxy = q('[data-proxy-type]');
    const multi = q('[data-multisig]'), button = q('[data-review-call]'), review = q('[data-confirm]');
    const status = q('[data-call-result]'), copy = q('[data-share-call]'), save = q('[data-save-call]');
    const draftSlot = id => draftKey + '.' + id;
    let replacement = null;
    let hex = '', revision = 0, active, destroyed = false, pendingLink = win.location.hash;
    const device=q('[data-signing-device]'),account=q('[data-offline-account]');
    const offline=()=>device.value==='offline'&&kind.value!=='unsigned';
    const context = () => {
        const ctx = {...getContext()};
        if(offline()){ctx.address=account.value.trim();ctx.source='offline';}
        return { ...ctx, revision: JSON.stringify([ctx?.revision, revision]), callHex: hex };
    };
    const advanced = signingFields(q('[data-signing-options]'), context, invalidate);
    const activity = mountActivity(q('[data-activity]'),{getContext:context,locate,select:selectActivity,forgetDraft});
    function forgetDraft(row) {
        const slot = draftSlot(row.id);
        const storage = win.sessionStorage;
        if(storage.getItem(slot) === storage.getItem(draftKey))storage.removeItem(draftKey);
        storage.removeItem(slot);
    }
    function identity() {
        const ctx=context();
        return {genesisHash:ctx.genesisHash,signer:ctx.address || null,kind:ctx.address ? kind.value : 'unsigned',callHash:blake2AsHex(hex)};
    }
    function selectActivity(row,tip) {
        if (active && button.disabled && tip===undefined) throw new Error('Finish the current review first.');
        if (row.stage === 'draft') {
            const fragment=win.sessionStorage.getItem(draftSlot(row.id));
            if (!fragment || blake2AsHex(fragment.split('.').at(-1)) !== row.callHash) throw new Error('Draft unavailable in this tab.');
            restore(fragment);
            return;
        }
        if (!hex || blake2AsHex(hex)!==row.callHash || kind.value!==row.kind) {
            throw new Error('Encode the same call and select the original origin first.');
        }
        if(tip!==undefined && (!/^\d{1,39}$/.test(tip) || BigInt(tip)<=BigInt(row.tip))) throw new Error('Enter a higher tip in planck.');
        invalidate();
        if (tip !== undefined) {
            replacement={row,tip};
            q('[data-signing-options]').hidden = true;
        }
        button.textContent = t(replacement ? 'Review replacement' : 'Review retry');
        button.focus();
    }
    function invalidate() {
        replacement = null;
        revision++;
        active?.abort();
        active = null;
        button.disabled = false;
        button.className = 'validate-primary';
        button.removeAttribute('aria-busy');
        status.textContent = '';
        renderBatchResults(q('[data-batch-result]'), null);
        if (hex && !destroyed) displayOrigin();
    }
    function options(el, entries) {
        el.replaceChildren(...entries.map(([value, name]) => {
            const option = doc.createElement('option');
            option.value = value; option.textContent = name; return option;
        }));
    }
    function displayOrigin() {
        q('[data-device-fields]').hidden=kind.value==='unsigned';
        account.parentElement.hidden=!offline();
        const note=q('[data-device-note]');
        note.hidden=device.value==='wallet';
        note.textContent=offline()?'Use a signer with Polkadex metadata support. Never enter a seed.':'Select a device account in your extension. Check the call and amount on the device.';
        q('[data-signing-options]').hidden = kind.value === 'unsigned';
        q('[data-proxy-fields]').hidden = kind.value !== 'proxy';
        q('[data-recovered-fields]').hidden = kind.value !== 'recovered';
        q('[data-multi-fields]').hidden = kind.value !== 'multisig';
        const action = q('[data-proxy-action]').value;
        q('[data-real]').closest('label').hidden = action === 'reject';
        q('[data-delegate]').closest('label').hidden = action !== 'reject';
        proxy.closest('label').hidden = ['remove','reject'].includes(action);
        const hint = q('[data-authority]');
        button.disabled = false;
        if (kind.value === 'unsigned') {
            hint.textContent = 'Only calls accepted by the runtime can be sent unsigned.';
        } else {
            let call;
            try { call = getContext()?.registry?.createType('Call', hex); }
            catch { /* stale runtime, keep signing disabled */ }
            const policy = signedOriginPolicy(call || {});
            if (call && kind.value === 'proxy' && ['remove','reject'].includes(action)) {
                hint.textContent = 'Check the announcement against this call’s hash.';
            } else if (isProxyMaintenance(call) && kind.value === 'direct') {
                hint.textContent = call.method === 'removeProxies' ? 'Remove every proxy for this account.' : 'Check current proxy and announcement deposits.';
            } else if (!call || policy === 'restricted') {
                hint.textContent = 'Encoding only. This call requires a privileged or unverified origin.';
                button.disabled = true;
            } else if (['multisig', 'proxy'].includes(call.section)) {
                hint.textContent = 'Encode the inner call and select its proxy or multisig here.';
                button.disabled = true;
            } else if (policy === 'member') {
                button.disabled = call.method !== 'vote';
                hint.textContent = button.disabled ? 'Use the dedicated governance review.' : 'Only current collective members can vote.';
            } else hint.textContent = 'Requires a signed origin. Authority is checked during review.';
        }
        button.textContent = t(kind.value === 'unsigned' ? 'Review unsigned call' : 'Review transaction');
    }
    function encoded(value) {
        invalidate();
        hex = value;
        execution.hidden = !hex;
        save.disabled = copy.disabled = !hex;
        if (hex) {
            options(proxy, (proxyTypesOf(getContext()?.api) || []).map(type => [type, type]));
            options(multi, (multisigs() || []).map(m => [m.address, m.name + ' - ' + m.address]));
            displayOrigin();
        }
    }
    function restore(fragment) {
        if (!fragment) throw new Error('No draft saved in this tab.');
        const ctx = getContext();
        if (!ctx?.registry || ctx.error) throw new Error('Wait for the mainnet connection.');
        const draft = restoreCall(ctx, fragment);
        if (!editor.restore(draft)) throw new Error('Reload the current runtime.');
        kind.value = 'direct';
        status.textContent = 'Draft loaded. Check the arguments before encoding.';
    }
    // open: the memory of the forms. Only pure proxy takes it, the workspace has its own (Already pending).
    const pure = mountPure(q('[data-pure]'),{getContext:()=>({...getContext(),open}),getSigner,writeText,use:item=>{
        if (!hex) throw new Error('Encode a call first.');
        kind.value='proxy';
        q('[data-proxy-action]').value='immediate';
        q('[data-real]').value=item.pure;
        proxy.value=item.type;
        invalidate();
        proxy.focus();
    }});
    function refresh() {
        pure.reset();
        advanced.reset();
        invalidate();
        activity.reload();
        if (pendingLink.startsWith('#call=') && getContext()?.registry && !getContext().error) {
            const link = pendingLink; pendingLink = '';
            try { restore(link); } catch (e) { status.textContent = e.message; }
            doc.querySelector('#rt-call-editor')?.scrollIntoView?.();
        }
    }
    function action(el, fn) {
        el.onclick = async () => {
            const start = revision;
            try {
                const message = await fn();
                if (message && start === revision) status.textContent = message;
            } catch (e) { if (!destroyed) status.textContent = e.message; }
        };
    }
    action(save, () => {
        const fragment=shareCall(getContext(),hex);
        win.sessionStorage.setItem(draftKey,fragment);
        const id=activity.store.start({...identity(),stage:'draft'});
        try { win.sessionStorage.setItem(draftSlot(id),fragment); }
        catch(e) { activity.store.remove(id); throw e; }
        return 'Draft saved in this tab.';
    });
    action(q('[data-load-call]'), () => restore(win.sessionStorage.getItem(draftKey)));
    action(q('[data-forget-call]'), () => {
        const storage=win.sessionStorage;
        storage.removeItem(draftKey);
        for(const row of activity.store.list()) {
            if(row.stage==='draft' && storage.getItem(draftSlot(row.id))) {
                forgetDraft(row); activity.store.remove(row.id);
            }
        }
        return 'Saved drafts removed.';
    });
    action(copy, async () => {
        const link = win.location.origin + '/runtime' + shareCall(getContext(), hex);
        if (link.length > 8192) throw new Error('Call too large for a link. Copy the data instead.');
        await (writeText || (value => win.navigator.clipboard.writeText(value)))(link);
        return 'Call link copied.';
    });
    execution.onchange = invalidate;
    account.oninput=()=>{advanced.reset();invalidate();};
    device.onchange=()=>{advanced.reset();activity.reload();};
    q('[data-recovered]').oninput = invalidate;
    q('[data-real]').oninput = invalidate;
    q('[data-delegate]').oninput = invalidate;
    function origin() {
        if (kind.value === 'recovered') return {kind:'recovered',lost:q('[data-recovered]').value.trim()};
        if (kind.value === 'proxy') {
            const mode = q('[data-proxy-action]').value;
            return mode === 'reject' ? { kind:'proxy', mode, real:context().address, delegate:q('[data-delegate]').value.trim() }
                : { kind:'proxy', mode, real:q('[data-real]').value.trim(), type:proxy.value };
        }
        if (kind.value === 'multisig') {
            const multisig = multisigs().find(m => m.address === multi.value);
            if (!multisig) throw new Error('Add a multisig in My Accounts first.');
            return { kind: 'multisig', multisig, mode: q('[data-mode]').value };
        }
        return { kind: 'direct' };
    }
    button.onclick = async () => {
        if (!hex || button.disabled || destroyed) return;
        const replacing=replacement;
        invalidate();
        if (replacing) q('[data-signing-options]').hidden = true;
        const start = context(), token = revision;
        active = new win.AbortController();
        const signal = active.signal;
        const current = () => !destroyed && token === revision && !signal.aborted;
        button.disabled = true;
        button.className = 'ui-action';
        status.textContent = 'Checking call…';
        const signsOffline = offline();
        if (signsOffline) button.setAttribute('aria-busy', 'true');
        let watching = false, id, referenced=false, last;
        const record = changes => {
            if(!id)return;
            try { activity.store.update(id,changes); }
            catch { if(current())status.textContent='Unable to update transaction activity.'; }
        };
        const onReference = ref => {
            activity.store.update(id,{...ref,stage:'submitted'});
            referenced=true;
        };
        const addLink = model => {
            const link = model.links?.find(item => /^\/(tx|block)\//.test(item.href));
            if (!link) return;
            const a = doc.createElement('a');
            a.href = link.href; a.textContent = link.label; status.append(' ', a);
        };
        const show = model => {
            last = model;
            const stageName={broadcast:'submitted',inBlock:'included',finalized:'finalized',failed:'failed',cancelled:'failed',
                waiting:'uncertain',unconfirmed:'uncertain',stalled:'uncertain',processed:'uncertain'}[notConfirmed(model) && referenced ? 'processed' : model.stage];
            if(stageName)record({stage:stageName,execution:model.execution?.execution || (stageName==='failed' && model.blockNumber ? 'failed' : null),
                ...(model.blockNumber ? {block:model.blockNumber} : {}), final:!!(model.execution?.finalized || model.finalized)});
            if (!current()) return;
            watching = ['broadcast', 'inBlock', 'sent'].includes(model.stage);
            button.disabled = watching || model.stage === 'signing';
            button.className = button.disabled ? 'ui-action' : 'validate-primary';
            if (signsOffline && model.stage === 'signing') {
                // Signed already: the tracker starts when the signature is checked.
                review.replaceChildren();
                status.textContent = 'Sending the signed transaction…';
                return;
            }
            if (!button.disabled) button.removeAttribute('aria-busy');
            const stage = { inBlock: 'In block', broadcast: 'Submitted', finalized: 'Finalized', failed: 'Failed', waiting: 'Unconfirmed' };
            status.textContent = [model.stageText || stage[model.stage], model.title, model.body, model.next].filter(Boolean).join(' · ');
            renderBatchResults(q('[data-batch-result]'), model.execution);
            addLink(model);
        };
        try {
            if (!start.api || start.error) throw new Error(start.error || 'Connect to mainnet first.');
            if(kind.value !== 'unsigned' && (!start.address || start.source === 'multisig')) throw new Error('Connect a signing account first.');
            if(offline())recipient(start.address);
            const signing = replacing || kind.value === 'unsigned' ? undefined : advanced.read();
            // Offline signing needs more time than the api's own default may give.
            if (signsOffline && signing) signing.period ||= OFFLINE_PERIOD;
            id=activity.store.start(identity(),{replace:replacing?.row.id});
            if (kind.value === 'unsigned') {
                await submitUnsignedCall({ getContext: context, callHex: hex, signal, show, onReference,
                    confirm: (model, options) => confirmUnsigned(review, model, options) });
            } else {
                const request = origin();
                let metadataHash;
                if(device.value!=='wallet'){
                    metadataHash=await (getMetadata?getMetadata():createMetadataHashSource({getApi:()=>start.api}).get());
                    if(!current())return;
                    if(!metadataHash||!start.api.registry.signedExtensions.includes('CheckMetadataHash'))
                        throw new Error('Metadata signing unavailable for this runtime.');
                }
                let reviewSignal, limit;
                const signer = signsOffline?{signPayload:payload=>offlineSigner(review,start.api.registry,reviewSignal,{limit}).signPayload(payload)}:await getSigner();
                if(device.value==='hardware'&&(typeof signer?.signPayload!=='function'||start.source==='walletconnect'))
                    throw new Error('Use a compatible hardware wallet extension.');
                if (!current() || context().revision !== start.revision || context().api !== start.api) return;
                const result = await submitReviewedCall({ getContext: () => ({ ...context(), signing, ...(metadataHash?{metadataHash}:{}) }), callHex: hex, origin: request,
                    signer, signal, show, onReference, replacement:replacing, signFirst:signsOffline, expiredText:signsOffline?OFFLINE_EXPIRED:undefined,
                    reserve:nonce=>activity.store.reserve(id,nonce), confirm: (model, options) => {
                        reviewSignal=options.signal;limit=options.limit;
                        if(signsOffline&&current())status.textContent='Waiting for the offline signature. Nothing is sent until you choose Verify and submit.';
                        return confirmCallReview(review,model,{...options,offline:signsOffline});
                    } });
                if(result.error && !referenced)record({stage:'failed'});
                if (current() && result.error && !watching) status.textContent = result.error;
                if (current() && result.error && !watching && notConfirmed(last)) addLink(last);   // the person has to look first: the link stays
            }
        } catch (e) {
            record({stage:referenced?'uncertain':'failed'});
            if (current()) status.textContent = e.message;
        } finally {
            if (!current() && !referenced)record({stage:'failed'});
            if (current() && replacing) q('[data-signing-options]').hidden = false;
            if (current() && !watching) {
                button.disabled = false; button.className = 'validate-primary'; button.removeAttribute('aria-busy');
                if (doc.activeElement === doc.body) button.focus();
            }
        }
    };
    const detach = editor.subscribe(encoded), unwatch = watch(refresh);
    encoded(''); refresh();
    return { restore, destroy() {
        if (destroyed) return;
        pure.reset(); activity.destroy(); destroyed = true; invalidate(); unwatch(); detach(); root.replaceChildren();
    } };
}
