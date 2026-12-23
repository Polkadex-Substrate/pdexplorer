import { mountCollectivePanel } from './collective-proposal-view.js';
import { mountProposalPanel } from './public-proposal-view.js';
import { preimagePage, inspectPreimage, reviewPreimage, agendaLinks } from './preimage-directory.js';
import { sameAccount } from './multisig.js';
import { mountScaleCallWorkspace } from './scale-call-view.js';
import { networkFromGenesis } from './fixture-name.js';
import { formatPlanck } from './tx-status.js';

const labels = {note:'Note preimage',unnote:'Remove preimage',update:'Update legacy record'};
const href = hash => '/preimages?hash='+encodeURIComponent(hash);
const amount = raw => formatPlanck(raw,12,12)+' PDEX';

export async function mountPreimages(root,{getContext,search,send,waitApi,getSigner,watch}) {
    const doc=root.ownerDocument;
    function node(tag,text,cls) {
        const el=doc.createElement(tag);
        if (text!=null) el.textContent=text;
        if (cls) el.className=cls;
        return el;
    }
    function link(title,path) {
        const a=node('a',title,'item-link');a.href=path;return a;
    }
    function button(title,key,click) {
        const b=node('button',title,'ui-action');b.type='button';b.dataset[key]='';b.onclick=click;return b;
    }
    const panel=node('section',null,'list-container glass preimage-page');
    panel.innerHTML=`<header class="ui-page-head"><div class="ui-page-head-title"><h2>Preimages</h2></div></header>
        <div class="ui-page-body">
            <form action="/preimages"><label class="scale-field">Preimage hash<input name="hash" autocomplete="off" data-input-kind="text"></label>
                <button class="ui-action" type="submit">Find</button> <a class="item-link" href="/preimages">Browse all</a></form>
            <details><summary>Scheduled calls</summary>
                <label class="scale-field">Block number<input data-block inputmode="numeric" data-input-kind="integer"></label>
                <button type="button" class="ui-action" data-agenda>Check schedule</button><div data-schedule role="status"></div>
            </details>
            <details data-compose><summary>Note a preimage</summary>
                <details><summary>Compose a call</summary><div data-composer></div><button type="button" class="ui-action" data-use>Use encoded call</button></details>
                <label class="scale-field">Raw hex<textarea rows="4" data-bytes data-input-kind="text" spellcheck="false"></textarea></label>
                <button type="button" class="ui-action" data-note>Review preimage</button>
            </details>
            <div data-public-proposal></div>
            <div data-collective></div>
            <div data-review></div><p role="status" data-message></p>
            <div data-list></div><div class="scale-actions" data-pages></div>
        </div>`;
    root.replaceChildren(panel);
    const q=s=>panel.querySelector(s), list=q('[data-list]'), pages=q('[data-pages]'), message=q('[data-message]');
    const params=new URLSearchParams(search), hash=params.get('hash')?.trim();
    q('[name=hash]').value=hash || '';
    const output=q('[data-review]'), bytes=q('[data-bytes]');
    let version=0, request=0;
    const valid=()=>root.contains(panel);
    function clear() { version++;output.replaceChildren();message.textContent=''; }
    panel.addEventListener('input',clear);
    const api=waitApi ? await waitApi() : getContext().api;
    if (!valid()) return;
    const error=getContext().error;
    if (!api || error) { message.textContent=error || 'Mainnet unavailable. Reload to retry.';return; }
    const options={getContext,getSigner,watch,composed:()=>q('[data-scale-output]')?.value || bytes.value.trim()};
    const useStored=mountProposalPanel(q('[data-public-proposal]'),options);
    mountCollectivePanel(q('[data-collective]'),{...options,body:params.get('motion')});
    if (params.get('propose')==='1') {
        q('[data-proposal-form]').open=true;
        q('[data-proposal-form]').scrollIntoView?.();
    }
    function describe(parent,record) {
        const status=record.requested?'Requested ('+record.requests+')':'Unrequested';
        parent.append(node('p',status+' · '+(record.length==null?'Awaiting bytes':record.length+' bytes')));
        if (record.owner) parent.append(node('span','Owner '),link(record.owner,'/account/'+encodeURIComponent(record.owner)));
        if (record.deposit!=null) parent.append(node('p','Legacy deposit: '+amount(record.deposit)));
    }
    function data(parent,call,hex) {
        parent.append(node('p',call?call.section+'.'+call.method:'Opaque data or unknown call metadata'));
        const details=node('details');
        details.append(node('summary','Call data'),node('pre',(call?JSON.stringify(call.args,null,2)+'\n':'')+hex));
        parent.append(details);
    }
    async function review(action) {
        clear();
        const token=version, value=bytes.value.trim();
        const current=()=>{
            if (!valid() || token!==version || value!==bytes.value.trim() || getContext().api!==api) throw new Error('Details changed. Review again.');
        };
        try {
            current();
            const r=await reviewPreimage(getContext,{action,hash,hex:value});
            current();
            const m=r.model;
            output.append(node('h3',labels[action]),node('p',m.hash),node('p',m.address));
            if (m.record) describe(output,m.record);
            if (action==='note') {
                output.append(node('p',m.length+' bytes · Public on chain'));
                // The spec 394 mainnet preimage pallet uses unit consideration.
                const known = networkFromGenesis(String(api.genesisHash))==='mainnet' && Number(api.runtimeVersion.specVersion)===394;
                output.append(node('p',known ? 'Deposit: none' : 'Deposit: unknown on this runtime'));
                data(output,m.call,m.hex);
            }
            output.append(node('p','Estimated fee: '+amount(m.fee)));
            const confirm=button('Sign and submit','confirm',async()=>{
                if (confirm.disabled) return;
                confirm.disabled=true;
                try {
                    current();await r.buildTx(api);current();
                    await send({label:labels[action],button:confirm,expectedWallet:m.address,expectedRevision:r.revision,
                        buildTx:async network=>{current();const tx=await r.buildTx(network);current();return tx;},
                        beforeBroadcast:async signed=>{current();await r.beforeBroadcast(signed);current();},
                        busyText:'Signing…',idleText:'Sign and submit',
                        onError:text=>{if (valid() && token===version) message.textContent=text;},
                        onSuccess:()=>{
                            if (!valid() || token!==version) return;
                            clear();list.replaceChildren();pages.replaceChildren();
                            message.append(link('Check on-chain status',href(m.hash)));
                        }},{action,hash:m.hash});
                } catch(e) { if (valid() && token===version) message.textContent=e.message; }
            });
            output.append(confirm);confirm.focus();
        } catch(e) { if (valid() && token===version) message.textContent=e.message; }
    }
    mountScaleCallWorkspace(q('[data-composer]'),{getContext:()=>({
        registry:api.registry,metadata:api.runtimeMetadata,genesisHash:String(api.genesisHash),
        specVersion:String(api.runtimeVersion.specVersion),transactionVersion:String(api.runtimeVersion.transactionVersion),
        error:getContext().error
    })});
    q('[data-use]').onclick=()=>{
        clear();const raw=q('[data-scale-output]').value;
        if (!raw) {message.textContent='Encode a call first.';return;}
        bytes.value=raw;bytes.focus();
    };
    q('[data-note]').onclick=()=>review('note');
    q('[data-agenda]').onclick=async()=>{
        const field=q('[data-block]'), result=q('[data-schedule]'), value=field.value;
        result.textContent='Loading…';
        try {
            const entries=await agendaLinks(api,value);
            if (!valid() || value!==field.value) return;
            result.textContent=entries.length?'':'No scheduled preimage lookups.';
            for (const row of entries) result.append(link('#'+row.block+'-'+row.index+' · '+row.hash,href(row.hash)));
        } catch(e) { if (valid() && value===field.value) result.textContent=e.message; }
    };
    q('[data-block]').oninput=()=>{q('[data-schedule]').textContent='';};
    const cursors=[{}];
    let block;
    async function load(index) {
        const serial=++request;
        clear();list.replaceChildren();pages.replaceChildren();message.textContent='Loading…';
        try {
            if (getContext().error) throw new Error(getContext().error);
            const detail=!!hash;
            const result=detail ? await inspectPreimage(api,hash) : await preimagePage(api,{...cursors[index],block});
            if (!valid() || serial!==request) return;
            if (getContext().error || getContext().api!==api) throw new Error('Connection changed. Reload the page.');
            message.textContent='';
            if (detail) {
                const r=result.record;
                list.append(node('h3',result.hash));
                if (r) describe(list,r);
                if (result.state==='requested') q('[data-compose]').open=true;
                if (result.hex) data(list,result.call,result.hex);
                else list.append(node('p',{missing:'No record.',requested:'Requested. Bytes not supplied.',unavailable:'Stored bytes unavailable.'}[result.state]));
                if (result.call) list.append(button('Propose this call','proposeStored',()=>useStored(result.hex)));
                const account=getContext().address;
                if (r?.owner && account && !r.requested && sameAccount(r.owner,account) && api.tx.preimage?.unnotePreimage) {
                    list.append(button('Review removal','unnote',()=>review('unnote')));
                }
                if (r?.source==='statusFor' && api.tx.preimage?.ensureUpdated) list.append(button('Review update','update',()=>review('update')));
                return;
            }
            block=result.block;
            list.append(node('h3',result.source==='statusFor'?'Legacy records':'Current records'));
            for (const r of result.rows) {
                const row=node('article');
                row.append(link(r.hash,href(r.hash)));
                describe(row,r);list.append(row);
            }
            if (!result.rows.length) list.append(node('p','No records.'));
            if (index) pages.append(button('Previous','previous',()=>load(index-1)));
            if (result.next) {
                cursors[index+1]=result.next;
                pages.append(button('Next','next',()=>load(index+1)));
            }
            if (index) {list.tabIndex=-1;list.focus();}
        } catch(e) {
            if (!valid() || serial!==request) return;
            message.textContent=e.message;
            pages.append(button('Retry','retry',()=>{block=null;return load(0);}));
        }
    }
    await load(0);
}
