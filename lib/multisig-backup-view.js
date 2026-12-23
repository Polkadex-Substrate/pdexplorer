import { backupWallets, previewWallets, applyWallets } from './multisig-backup.js';

export function mountWalletBackup(root,{storage,download,current,reload}) {
    const doc=root.ownerDocument, box=doc.createElement('details');
    box.className='validate-disclosure';
    box.dataset.msBackup='';
    box.innerHTML=`<summary>Back up or restore wallets</summary><div class="ui-form">
        <p class="ui-caption">Includes wallet names and signer addresses. Keep the file private.</p>
        <button type="button" data-ms-export class="validate-secondary">Export wallets</button>
        <div class="ui-field"><label class="ui-field-label" for="ms-import-file">Restore JSON</label>
            <input class="ui-input" id="ms-import-file" type="file" data-ms-import accept=".json"></div>
        <p role="status"></p><div class="ui-form" data-ms-preview></div></div>`;
    root.append(box);
    const q=s=>box.querySelector(s);
    const input=q('[data-ms-import]'), preview=q('[data-ms-preview]'), status=q('[role=status]');
    const active=()=>current() && box.isConnected;
    let revision=0;
    q('[data-ms-export]').onclick=()=>{
        if(!active())return;
        try { download('polkadex-multisigs.json',backupWallets(storage),'application/json'); }
        catch(e){ status.textContent=e.message; }
    };
    input.onchange=async()=>{
        const start=++revision,file=input.files?.[0];
        preview.replaceChildren();status.textContent='';
        if(!file)return;
        try {
            if(file.size>2_000_000)throw new Error('Choose a backup under 2 MB.');
            const text=await file.text();
            if(!active() || start!==revision)return;
            const plan=previewWallets(storage,text);
            const conflicts=new Map();
            for(const {wallet,localName,status:state} of plan.rows) {
                const item=doc.createElement('div');
                item.className='multisig-address';
                if(state==='conflict'){
                    const label=doc.createElement('label');
                    label.innerHTML='<input type="checkbox">';
                    label.append(doc.createTextNode('Replace '+localName+' with '+wallet.name));
                    conflicts.set(wallet.address,label.querySelector('input'));
                    item.append(label);
                } else item.textContent=(state==='new'?'Add ':'Already saved: ')+wallet.name;
                const address=doc.createElement('p');address.textContent=wallet.address;
                item.append(address);preview.append(item);
            }
            const count=plan.rows.filter(r=>r.status==='new').length;
            status.textContent=count+' new, '+conflicts.size+' name conflicts.';
            if(!count && !conflicts.size)return;
            const apply=doc.createElement('button');
            apply.type='button';apply.className='ui-action';apply.dataset.msApply='';
            apply.textContent='Save wallets';
            apply.onclick=()=>{
                if(!active() || start!==revision)return;
                try{
                    applyWallets(storage,plan,[...conflicts].filter(([,check])=>check.checked).map(([a])=>a));
                    reload();
                }catch(e){status.textContent=e.message;}
            };
            preview.append(apply);
        }catch(e){if(active() && start===revision)status.textContent=e.message;}
    };
}

import { makeDraft, openDraft } from './multisig-draft.js';

export function mountDraftTools(root,{wallet,download,review,getApi,current}) {
    const field=root.querySelector('.multisig-new-call'), button=root.querySelector('.multisig-new');
    const panel=root.ownerDocument.createElement('div');
    panel.className='ui-form';
    panel.innerHTML=`<p class="ui-caption">Drafts include all signer addresses and call details.</p>
        <button type="button" class="validate-secondary" data-draft-save>Export draft</button>
        <div class="ui-field"><label class="ui-field-label" for="ms-draft-file">Open draft</label>
            <input class="ui-input" id="ms-draft-file" type="file" accept=".json" data-draft-open></div>
        <p role="status" data-draft-status class="multisig-address"></p>`;
    button.after(panel);
    const file=panel.querySelector('[data-draft-open]'), status=panel.querySelector('[data-draft-status]');
    let revision=0, loaded;
    const reset=()=>{
        revision++; loaded=null; status.textContent='';
        button.textContent='Review transaction'; button.disabled=false;
    };
    field.addEventListener('input',()=>{reset();file.value='';});
    async function run(action) {
        const api=getApi(), start=++revision;
        const active=()=>start===revision && panel.isConnected && current() && getApi()===api;
        button.disabled=true;
        try {
            if(!api)throw new Error('Connect to mainnet first.');
            await action(api,active);
        } catch(e) {
            if(active())status.textContent=e.message;
        } finally { if(start===revision)button.disabled=false; }
    }
    panel.querySelector('[data-draft-save]').onclick=()=>run(async(api,active)=>{
        const text=await makeDraft(api,wallet,field.value.trim());
        if(active())download('polkadex-multisig-draft.json',text,'application/json');
    });
    file.onchange=()=>{
        reset();
        const selected=file.files?.[0];
        if(!selected)return;
        field.value='';
        return run(async(api,active)=>{
            if(selected.size>300000)throw new Error('Choose a draft under 300 KB.');
            const text=await selected.text();
            const draft=await openDraft(api,wallet,text);
            if(!active())return;
            loaded=text;
            field.value=draft.callHex;
            status.textContent=draft.call.pallet+'.'+draft.call.method+' - '+draft.callHash+
                (draft.pending?' - pending at '+draft.pending.height+':'+draft.pending.index+' - paid by '+draft.pending.depositor:'');
            button.textContent=draft.pending?'Review approval':'Review transaction';
        });
    };
    button.onclick=()=>{
        if(!loaded)return review({multisig:wallet,callHex:field.value.trim()});
        return run(async(api,active)=>{
            const draft=await openDraft(api,wallet,loaded);
            if(active() && draft.callHex===field.value.trim())await review({multisig:wallet,mode:draft.mode,
                callHex:draft.callHex,callHash:draft.callHash,draft});
        });
    };
}
