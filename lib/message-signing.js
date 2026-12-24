import {hexToU8a,stringToU8a,u8aToHex} from '@polkadot/util';
import {rawMessage,normaliseSignature} from './walletconnect-signer.js';
import {sourceLabel} from './wallet-sources.js';
import {sameAccount} from './multisig.js';

function bytes(format,text) {
    if (format==='hex') {
        if (!/^0x(?:[\da-fA-F]{2})+$/.test(text)) throw new Error('Enter complete hex bytes starting with 0x.');
        return text.toLowerCase();
    }
    if (format!=='text' || !text || /[\ud800-\udfff]/u.test(text)) throw new Error('Enter a valid text message.');
    return u8aToHex(stringToU8a(text));
}

export function messageDraft({address,source,origin,revision,genesis},format,text) {
    if (!address || !source || ['multisig','proxy'].includes(source)) throw new Error('Connect a signing wallet.');
    const data=bytes(format,text);
    return Object.freeze({address,source,origin,revision,genesis,format,text,data,wrapped:u8aToHex(rawMessage(data))});
}

// The generic verifier may accept either representation. Require a second,
// exact verification before reporting which bytes the wallet signed.
export function verifyMessage(data,signature,address) {
    const raw=bytes('hex',data);
    for (const [encoding,message] of [['raw',hexToU8a(raw)],['wrapped',rawMessage(raw)]]) {
        try {
            normaliseSignature(signature,{message,address,exact:true});
            return encoding;
        } catch { /* try the other explicit representation */ }
    }
    throw new Error('Signature does not match these bytes and account.');
}

export async function signMessage({draft,getContext,resolve}) {
    const check=()=>{
        const current=getContext();
        if (!current || ['address','source','revision','origin','genesis'].some(k=>current[k]!==draft[k])) {
            throw new Error('Account or message changed. Review again.');
        }
    };
    check();
    const {signer,account,key,rejected}=await resolve(draft);
    check();
    if (rejected) throw new Error('Wallet access declined.');
    if (key!==draft.source || !account || !sameAccount(account.address,draft.address) || typeof signer?.signRaw!=='function') {
        throw new Error('Message signing unavailable. Choose another wallet or account.');
    }
    const {signature}=await signer.signRaw({address:account.address,type:'bytes',data:draft.data});
    check();
    const encoding=verifyMessage(draft.data,signature,draft.address);
    const {address,origin,source,format,data}=draft;
    return Object.freeze({address,origin,source,format,data,signature,encoding,signedBytes:encoding==='raw'?data:draft.wrapped});
}

export function mountMessageSigning(root,{getContext,watch,resolve,save}) {
    const doc=root.ownerDocument;
    root.innerHTML=`<h2 class="ui-section-title">Sign message</h2>
        <p class="ui-section-caption">Verify locally. Signing shares the message with your wallet.</p>
        <label class="scale-field">Input format<select data-message-format><option value="text">Text (UTF-8)</option><option value="hex">Hex bytes</option></select></label>
        <label class="scale-field">Message to sign<textarea data-input-kind="code" data-message rows="3" autocomplete="off" spellcheck="false"></textarea></label>
        <button class="ui-action" type="button" data-preview-message>Review message</button>
        <div data-message-review class="call-review"></div><p role="status" data-message-status></p>`;
    const q=s=>root.querySelector(s),input=q('[data-message]'),format=q('[data-message-format]');
    const preview=q('[data-preview-message]'),review=q('[data-message-review]'),status=q('[data-message-status]');
    let generation=0;
    function clear() {
        generation++;
        preview.hidden=false;
        review.replaceChildren();
        status.textContent='';
    }
    function show(label,value) {
        const title=doc.createElement('strong'),item=doc.createElement('pre');
        title.textContent=label;item.textContent=value;review.append(title,item);
    }
    function button(text,key,click) {
        const b=doc.createElement('button');
        b.type='button';b.className='ui-action';b.textContent=text;b.dataset[key]='';b.onclick=click;
        review.append(b);return b;
    }
    input.oninput=format.onchange=clear;
    const cancel=()=>{clear();preview.focus();};
    review.onkeydown=e=>{if(e.key==='Escape') cancel();};
    preview.onclick=()=>{
        clear();
        const token=generation;
        const current=()=>generation===token && root.isConnected;
        const context=()=>current()?getContext():null;
        let draft;
        try { draft=messageDraft(context(),format.value,input.value); }
        catch(e) {status.textContent=e.message;return;}
        preview.hidden=true;
        show(sourceLabel(draft.source)+' · '+draft.origin,draft.address);
        show('Message bytes',draft.data);
        if (draft.wrapped!==draft.data) show('If your wallet adds <Bytes>',draft.wrapped);
        if (draft.format==='text') show('Exact text',JSON.stringify(draft.text));
        status.textContent='Only sign messages you trust. A signature can grant access.';
        const confirm=button('Sign message','signMessage',async()=>{
            if (confirm.disabled || !current()) return;
            confirm.disabled=true;
            status.textContent='Check your wallet.';
            try {
                const result=await signMessage({draft,getContext:context,resolve});
                if (!current()) return;
                review.replaceChildren();
                show('Verified account',result.address);
                show(result.encoding==='wrapped'?'Signed bytes · <Bytes> wrapped':'Signed bytes · raw',result.signedBytes);
                show('Signature',result.signature);
                button('Export JSON','saveSignature',()=>save(result)).focus();
                button('Clear','clearSignature',()=>{input.value='';cancel();});
                status.textContent='Verified locally. Export includes the message bytes.';
            } catch(e) {
                if (!current()) return;
                cancel();
                status.textContent=e.message || 'Signing declined.';
            }
        });
        button('Cancel','cancelMessage',cancel);
        confirm.focus();
    };
    const stop=watch(clear);
    return ()=>{stop();clear();root.replaceChildren();};
}
