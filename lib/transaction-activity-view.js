import { publicAccount } from './call-review.js';
import { createActivity, observeActivity } from './transaction-activity.js';

const labels = { draft:'Draft', signing:'Awaiting signature', submitted:'Submitted', included:'Included',
    finalized:'Finalized', failed:'Failed', uncertain:'Uncertain', replaced:'Replaced' };
const execution = { announced:'Call announced', cancelled:'Announcement cancelled', approved:'Multisig approval only', executed:'Call executed', failed:'Dispatch failed', unverified:'Execution unverified' };
const recoverable = row => row.txHash && ['submitted','included','uncertain'].includes(row.stage);
export function mountActivity(root,{getContext,locate,select,forgetDraft}) {
    const doc=root.ownerDocument, win=doc.defaultView;
    root.innerHTML = `<details class="validate-disclosure tx-activity">
        <summary>Transaction activity</summary>
        <p class="scale-hint">References on this device. Check uncertain results before retrying.</p>
        <p role="status" data-activity-message></p>
        <div data-activity-list></div>
    </details>`;
    const list=root.querySelector('[data-activity-list]'), message=root.querySelector('[data-activity-message]');
    const store=createActivity({getItem:k=>win.localStorage.getItem(k),setItem:(k,v)=>win.localStorage.setItem(k,v),
        removeItem:k=>win.localStorage.removeItem(k)});
    let destroyed=false, running=false, generation=0, unsubscribe;
    const node=(tag,text,cls)=>{const e=doc.createElement(tag);e.textContent=text;if(cls)e.className=cls;return e;};
    function button(label,key,fn) {
        const b=node('button',label,'ui-action'); b.type='button'; b.setAttribute('data-activity-'+key,'');
        b.onclick=()=>{
            message.textContent='';
            try { fn(); } catch(e) { message.textContent=e.message; }
        };
        return b;
    }
    function visible() {
        const ctx=getContext();
        const account=ctx?.address ? publicAccount(ctx.address) : null;
        return store.list().filter(r=>r.genesisHash===ctx?.genesisHash && (!r.signer || r.signer===account));
    }
    async function refresh(rows) {
        if(running || destroyed || !rows.length) return;
        const start=generation,ctx=getContext();
        if(!ctx?.api || ctx.error)return;
        running=true;
        try {
            for(const row of rows) {
                if(destroyed || generation!==start) return;
                try {
                    const result=await observeActivity(ctx.api,row,locate);
                    if(!destroyed && start===generation && getContext().api===ctx.api) store.update(row.id,result);
                } catch {
                    if(!destroyed && start===generation) message.textContent='Could not verify the transaction. Check again later.';
                }
            }
        } finally {running=false;}
    }
    function draw() {
        if (destroyed) return;
        list.replaceChildren();
        let rows;
        try { rows=visible(); }
        catch { message.textContent='Cannot read local activity. Check browser storage.'; return; }
        if(!rows.length) list.textContent='No activity for this account.';
        for(const row of rows) {
            const card=node('section','','tx-activity-entry');
            const state=row.kind==='unsigned' && row.stage==='signing' ? 'Checking unsigned call' : labels[row.stage];
            card.append(node('h3',[state,execution[row.execution]].filter(Boolean).join(' · ')),
                node('p',['Polkadex mainnet',row.kind,row.nonce!==null?'Nonce '+row.nonce:''].filter(Boolean).join(' · ')));
            if(row.signer)card.append(node('p',row.signer));
            const ref=node(row.txHash && row.block?'a':'p',row.txHash || row.callHash);
            if(ref.tagName==='A') {ref.href='/tx/'+row.block+'/'+row.txHash;ref.className='item-link';}
            card.append(ref);
            const controls=node('div','','scale-actions');
            if(recoverable(row))controls.append(button('Check status','refresh',()=>refresh([row])));
            if(row.stage==='draft')controls.append(button('Load draft','restore',()=>select(row)));
            if(row.stage==='failed')controls.append(button('Review retry','retry',()=>select(row)));
            if(row.signer && row.txHash && row.nonce!==null && ['submitted','uncertain'].includes(row.stage)) {
                const details=node('details',''),label=node('label','New tip in planck','scale-field');
                label.innerHTML = '<span>New tip in planck</span><input type="text" inputmode="numeric" autocomplete="off" data-input-kind="integer">';
                const input=label.querySelector('input');
                details.append(node('summary','Replace pending transaction'),
                    node('p','Same call and nonce. Current tip: '+row.tip+' planck.'), label,
                    button('Prepare replacement','replace',()=>select(row,input.value.trim())));
                card.append(details);
            }
            if(row.stage!=='signing')controls.append(button('Forget','forget',()=>{
                if (row.stage === 'draft') forgetDraft(row);
                store.remove(row.id);
                message.textContent='Local reference removed. Pending transactions can still execute.';
            }));
            card.append(controls);list.append(card);
        }
    }
    function stopFollowing() {
        unsubscribe?.();
        unsubscribe=undefined;
    }
    // Resume observation by hash only. One block read covers every tracked
    // reference. A miss never authorizes signing or a retry.
    async function follow(pending) {
        const start=generation, {api,error}=getContext();
        const chain=api?.rpc?.chain;
        if(!pending.length || error || !chain?.subscribeFinalizedHeads) return;
        const current=()=>!destroyed && start===generation && getContext()?.api===api;
        const ids=new Set(pending.map(row=>row.id));
        let remaining=200;
        const onHead=async header=>{
            if(!current())return;
            try {
                const rows=visible().filter(r=>ids.has(r.id) && recoverable(r));
                if(!rows.length || --remaining<0){stopFollowing();return;}
                const {block}=await chain.getBlock(header.hash);
                if(!current())return;
                const hashes=new Set(block.extrinsics.map(tx=>String(tx.hash)));
                for(const row of rows) {
                    if(!hashes.has(row.txHash))continue;
                    const next=await observeActivity(api,{...row,block:Number(header.number)});
                    if(current())store.update(row.id,next);
                }
                if(current() && !visible().some(r=>ids.has(r.id) && recoverable(r)))stopFollowing();
            } catch { if(current())message.textContent='Could not confirm the latest block. Check status again.'; }
        };
        try {
            const off=await chain.subscribeFinalizedHeads(onHead);
            if(current())unsubscribe=off;else off();
        } catch { if(current())message.textContent='Live updates unavailable. Use Check status.'; }
    }
    function reload() {
        generation++;
        stopFollowing();
        draw();
        try {
            const pending=visible().filter(recoverable);
            void follow(pending);
            void refresh(pending.slice(0,5));
        } catch { /* draw reports blocked storage */ }
    }
    const stop=store.subscribe(draw);
    const changed=event=>{if(event.key==='pdex.activity.v1'||!event.key)draw();};
    win.addEventListener('storage',changed);
    draw();
    return {store,reload,destroy(){destroyed=true;stopFollowing();stop();win.removeEventListener('storage',changed);}};
}
