import {holdReviewed} from './close-control.js';
import {sameAccount} from './multisig.js';
import {prepareLifecycle,verifyLifecycle} from './asset-lifecycle.js';
import {submitReviewedCall} from './reviewed-call-submit.js';
import {clearTxLine,showTxResult} from './sign-wait.js';
import {confirmCallReview} from './call-review-view.js';

const labels={freeze:'Freeze account',block:'Block account',thaw:'Thaw account',
    freezeAsset:'Freeze asset',thawAsset:'Thaw asset',setMinBalance:'Change minimum',
    startDestroy:'Start destruction',destroyAccounts:'Remove accounts',destroyApprovals:'Remove approvals',finishDestroy:'Finish destruction'};

export function mountLifecycle(root,{pallet,id},{getContext,getSigner,watch}){
    const doc=root.ownerDocument;
    root.innerHTML=`<details data-asset-lifecycle><summary>Asset controls</summary>
        <p data-lifecycle-progress></p>
        <div data-lifecycle-controls hidden>
            <div data-action-fields>
                <label class="scale-field">Control<select data-lifecycle-action></select></label>
                <label class="scale-field">Asset account<input data-lifecycle-target data-input-kind="address" spellcheck="false"></label>
                <label class="scale-field">New minimum (raw units)<input data-lifecycle-minimum data-input-kind="integer" inputmode="numeric"></label>
                <span data-lifecycle-impact></span>
                <button type="button" class="ui-action" data-lifecycle-review>Review</button>
            </div>
        </div>
        <button type="button" class="ui-action" data-lifecycle-refresh>Refresh</button>
        <p class="ui-caption" role="status" data-lifecycle-status></p><div data-lifecycle-confirm></div>
    </details>`;
    const q=k=>root.querySelector('[data-lifecycle-'+k+']'),panel=root.querySelector('details');
    const status=q('status'),button=q('review'),select=q('action'),controls=q('controls');
    let revision=0,controller,limit;
    function cancel(){
        revision++;controller?.abort();clearTxLine(status);button.disabled=false;
    }
    function update(){
        cancel();
        const action=select.value;
        q('target').value=q('minimum').value='';
        q('target').parentElement.hidden=!['freeze','block','thaw'].includes(action);
        q('minimum').parentElement.hidden=action!=='setMinBalance';
        q('impact').textContent=action==='startDestroy'?'Irreversible. All balances and approvals will be removed.':
            action==='destroyAccounts'||action==='destroyApprovals'?'Up to '+limit+' per transaction.':'';
    }
    async function reload(message=''){
        cancel();select.replaceChildren();controls.hidden=true;q('progress').textContent='';
        q('target').value=q('minimum').value='';
        const token=revision;
        if(!panel.open||!root.isConnected)return;
        const {api,address,error,source}=getContext();
        try{
            if(error||!address||!api||source==='multisig')throw new Error(error||'Connect a signing account.');
            status.textContent='Checking asset…';
            const record=await api.query[pallet].asset(id);
            if(token!==revision)return;
            if(!record.isSome)throw new Error('Asset unavailable.');
            const a=record.unwrap(),state=String(a.status),actions=[];
            const matches=role=>sameAccount(address,String(a[role]));
            limit=String(api.consts[pallet].removeItemsLimit);
            if(state==='Destroying'){
                q('progress').textContent='Destroying · '+a.accounts+' accounts · '+a.approvals+' approvals';
                if(Number(a.accounts))actions.push('destroyAccounts');
                if(Number(a.approvals))actions.push('destroyApprovals');
                if(!actions.length)actions.push('finishDestroy');
            }else if(['Live','Frozen'].includes(state)){
                if(matches('freezer')){
                    actions.push('freeze','block');
                    if(state==='Live')actions.push('freezeAsset');
                }
                if(matches('admin')){
                    actions.push('thaw');
                    if(state==='Frozen')actions.push('thawAsset');
                }
                if(matches('owner')){
                    if(!(a.isSufficient?.isTrue??a.isSufficient))actions.push('setMinBalance');
                    actions.push('startDestroy');
                }
            }
            for(const key of actions){
                const opt=doc.createElement('option');opt.value=key;opt.textContent=labels[key];select.append(opt);
            }
            controls.hidden=!actions.length;update();
            if(message)showTxResult(status,'ok',message);
            else status.textContent=actions.length?'':'No controls for this account.';
        }catch(e){if(token===revision)status.textContent=e.message;}
    }
    async function finish(api,model,execution,current){
        try{
            const state=await verifyLifecycle(api,model,execution);
            if(!current())return;
            if(state.destroyed){
                controls.hidden=true;q('progress').textContent='';showTxResult(status,'ok','Finalized. Asset destroyed.');
            }else{
                const result=state.account|| (model.minimumAfter!=null?'Minimum '+state.minimum+' raw':state.status);
                await reload('Finalized. '+result+'.');
            }
        }catch{if(current()){controls.hidden=true;showTxResult(status,'note','Finalized. Refresh to check the asset.');}}
    }
    select.onchange=update;
    q('target').oninput=q('minimum').oninput=cancel;
    panel.ontoggle=q('refresh').onclick=()=>reload();
    watch?.(()=>reload());
    button.onclick=async()=>{
        if(button.disabled||controls.hidden)return;
        cancel();
        const start=getContext(),token=revision;
        const current=()=>token===revision&&root.isConnected&&panel.open&&getContext().api===start.api&&
            getContext().address===start.address&&getContext().revision===start.revision;
        const lifecycle={pallet,id,action:select.value,target:q('target').value.trim(),minimum:q('minimum').value.trim()};
        controller=new doc.defaultView.AbortController();
        const {signal}=controller;
        let tracking=false,approved;
        button.disabled=true;
        try{await holdReviewed(root,async(reading,sending)=>{
            if(start.error||!start.address||start.source==='multisig')throw new Error(start.error||'Connect a signing account.');
            status.textContent='Checking authority…';
            const built=await prepareLifecycle(start.api,start.address,lifecycle);
            if(!current())return;
            const signer=await getSigner();
            if(!current())return;
            const result=await submitReviewedCall({getContext:()=>({...getContext(),revision:JSON.stringify([getContext().revision,revision,current()])}),
                origin:{kind:'direct',lifecycle},signer,signal,callHex:built.model.hexOuter,
                confirm:reading((model,opts)=>{
                    if(!current())return false;
                    approved=model.lifecycle;
                    return confirmCallReview(q('confirm'),model,opts);
                }),
                show:sending(m=>{
                    if(!current())return;
                    tracking=['broadcast','sent','inBlock'].includes(m.stage);
                    showTxResult(status,m);
                    if(m.execution?.finalized&&m.execution.executed){
                        tracking=true;void finish(start.api,approved,m.execution,current);
                    }else if(!tracking&&m.stage!=='signing')button.disabled=false;
                })});
            if(current()&&result.error)showTxResult(status,result.end,result.error);
        },signal);}catch(e){if(current())showTxResult(status,null,e.message);}
        finally{if(current()&&!tracking)button.disabled=false;}
    };
}
