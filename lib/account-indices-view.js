import {sameAccount} from './multisig.js';
import {indexInfo,indexPage,prepareIndex,verifyIndex} from './account-indices.js';
import {confirmCallReview} from './call-review-view.js';
import {submitReviewedCall} from './reviewed-call-submit.js';
import {clearTxLine,showTxResult} from './sign-wait.js';
import {formatPlanck} from './tx-status.js';

export function mountIndices(root,{getContext,getSigner,watch}){
    const doc=root.ownerDocument;
    root.innerHTML=`<details class="validate-disclosure" data-indices><summary>Account indices</summary><div class="ui-form">
        <div class="wallet-index-owned" data-index-owned></div>
        <span class="ui-caption" data-index-scan role="status"></span>
        <button type="button" class="validate-secondary" data-index-more hidden>Check more</button>
        <form class="ui-form" data-index-lookup>
            <div class="ui-field"><label class="ui-field-label" for="index-number">Account index</label>
                <input class="ui-input" id="index-number" data-index-number data-input-kind="integer" inputmode="numeric"></div>
            <button class="validate-secondary" type="submit">Look up</button>
        </form>
        <p class="multisig-address" data-index-info></p>
        <div class="ui-form" data-index-controls hidden>
            <div class="ui-field"><label class="ui-field-label" for="index-action">Action</label>
                <select class="ui-input" id="index-action" data-index-action></select></div>
            <div class="ui-field" data-index-recipient hidden><label class="ui-field-label" for="index-target">Recipient address or index</label>
                <input class="ui-input" id="index-target" data-index-target data-input-kind="address" spellcheck="false"></div>
            <button type="button" class="ui-action" data-index-review>Review</button>
        </div>
        <p class="ui-caption" role="status" data-index-status></p><div data-index-confirm></div></div>
    </details>`;
    const panel=root.querySelector('[data-indices]'),q=k=>root.querySelector('[data-index-'+k+']');
    const number=q('number'),action=q('action'),status=q('status'),review=q('review');
    let version=0,generation=0,next,controller,disposed=false;
    function cancel(){
        version++;controller?.abort();review.disabled=false;clearTxLine(status);
    }
    function clear(){
        cancel();q('controls').hidden=true;action.replaceChildren();q('info').textContent='';q('target').value='';
    }
    async function scan(cursor){
        const token=++generation;
        q('more').hidden=true;q('scan').textContent='Checking ownership…';
        const {api,address,error}=getContext();
        try{
            if(error)throw new Error(error);
            const page=await indexPage(api,address,cursor);
            if(token!==generation)return;
            for(const row of page.rows){
                const button=doc.createElement('button');
                button.type='button';button.dataset.ownedIndex=row.index;button.className='validate-secondary';
                button.textContent='#'+row.index+' · '+formatPlanck(row.amount,12,12)+' PDEX';
                button.onclick=()=>{number.value=String(row.index);lookup();};
                q('owned').append(button);
            }
            next=page.next;q('more').hidden=!next;
            q('scan').textContent=next?'More indices to check.':q('owned').childElementCount?'':'No indices owned.';
        }catch{if(token===generation)q('scan').textContent='Ownership list unavailable. Look up an index.';}
    }
    function refresh(){
        generation++;q('owned').replaceChildren();q('scan').textContent='';q('more').hidden=true;
        if(panel.open&&!disposed)void scan();
    }
    function reset(){clear();number.value='';refresh();}
    function choose(){cancel();q('recipient').hidden=action.value!=='transfer';}
    async function lookup(){
        clear();
        const token=version,{api,address,error}=getContext();
        try{
            if(error)throw new Error(error);
            status.textContent='Checking index…';
            const row=await indexInfo(api,number.value.trim());
            if(token!==version)return;
            const mine=row.owner&&sameAccount(row.owner,address);
            q('info').textContent='#'+row.index+' · '+row.encoded+' · '+(row.owner||'Available')+
                (row.owner?' · '+formatPlanck(row.amount,12,12)+' PDEX reserved':'')+(row.permanent?' · Permanent':'');
            const options=!row.owner?{claim:'Claim'}:!mine||row.permanent?{}:
                {transfer:'Transfer with deposit',free:'Release index',freeze:'Freeze permanently',
                    ...(String(api.consts.indices.deposit)!==row.amount?{adjust:'Update deposit'}:{})};
            for(const [value,label] of Object.entries(options)){
                const opt=doc.createElement('option');opt.value=value;opt.textContent=label;action.append(opt);
            }
            q('controls').hidden=!action.options.length;
            choose();
            if(q('controls').hidden)status.textContent=row.permanent?'Permanently assigned.':'Already assigned to another account.';
        }catch(e){if(token===version)status.textContent=e.message;}
    }
    async function finish(api,approved,execution,live){
        try{
            await verifyIndex(api,approved,execution);
            if(live()){clear();refresh();showTxResult(status,'ok','Finalized. Index verified.');}
        }catch{if(live())showTxResult(status,'note','Finalized. Check index ownership again.');}
    }
    review.onclick=async()=>{
        if(review.disabled)return;
        cancel();
        const token=version,start=getContext(),indices={action:action.value,index:number.value.trim(),target:q('target').value};
        const live=()=>version===token&&panel.open&&root.isConnected&&getContext().api===start.api&&
            getContext().address===start.address&&getContext().revision===start.revision;
        controller=new doc.defaultView.AbortController();
        const {signal}=controller;
        let pending=false,approved;
        review.disabled=true;
        try{
            if(start.error||!start.address||start.source==='multisig')throw new Error(start.error||'Connect a signing account.');
            status.textContent='Checking deposit and fee…';
            const built=await prepareIndex(start.api,start.address,indices);
            if(!live())return;
            const signer=await getSigner();
            if(!live())return;
            const result=await submitReviewedCall({getContext:()=>({...getContext(),revision:JSON.stringify([getContext().revision,version,live()])}),
                signer,origin:{kind:'direct',indices},callHex:built.model.hexOuter,signal,
                confirm:(model,opts)=>{
                    if(!live())return false;
                    approved=model.indices;
                    return confirmCallReview(q('confirm'),model,opts);
                },
                show:m=>{
                    if(!live())return;
                    pending=['broadcast','sent','inBlock'].includes(m.stage);
                    showTxResult(status,m);
                    if(m.execution?.executed&&m.execution.finalized)void finish(start.api,approved,m.execution,live);
                    else if(!pending&&m.stage!=='signing')review.disabled=false;
                }});
            if(live()&&result.error)showTxResult(status,result.end,result.error);
        }catch(e){if(live())showTxResult(status,null,e.message);}
        finally{if(live()&&!pending)review.disabled=false;}
    };
    q('lookup').onsubmit=e=>{e.preventDefault();void lookup();};
    number.oninput=clear;action.onchange=choose;q('target').oninput=cancel;
    q('more').onclick=()=>scan(next);
    // The opening event can arrive after the first keyboard lookup.
    panel.ontoggle=()=>{if(panel.open)refresh();else reset();};
    const stop=watch(reset);
    return {destroy(){disposed=true;stop();reset();root.replaceChildren();}};
}
export function bindWalletIndices(root,owner,getApi,wallet,capability,resolveSigner,scope,open) {
    if (!root) return;
    const controller=mountIndices(root,{
        getContext:()=>{
            const address=wallet.connected();
            return {api:getApi(),address,source:wallet.source(),revision:wallet.revision(),open,
                error:capability.error() || (!sameAccount(address,owner)?'Refresh this account.':null)};
        },
        getSigner:async()=>(await resolveSigner(message=>{throw new Error(message);})).signer,
        watch:refresh=>{
            const offWallet=wallet.onActiveAccountChange(refresh);
            const offRuntime=capability.subscribe(refresh);
            return ()=>{offWallet();offRuntime();};
        }
    });
    scope.add(()=>controller.destroy());
}
