import {maintenanceMotion,verifyMaintenance} from './treasury-maintenance.js';
import {confirmCallReview} from './call-review-view.js';
import {submitReviewedCall} from './reviewed-call-submit.js';
import {addTxResult,clearTxLine,showTxResult} from './sign-wait.js';

export function mountTreasuryMaintenance(root,{getContext,getSigner,watch}){
    const doc=root.ownerDocument;
    root.innerHTML=`<details class="validate-disclosure"><summary>Council controls</summary>
        <div data-treasury-fields>
            <label class="scale-field">Motion<select data-treasury-action>
                <option value="voidSpend">Void spend</option>
                <option value="removeApproval">Remove local approval</option>
                <option value="spendLocal">Propose local spend</option>
            </select></label>
            <label class="scale-field"><span data-treasury-label></span><input data-treasury-id data-input-kind="integer" inputmode="numeric"></label>
            <label class="scale-field">Beneficiary<input data-treasury-beneficiary data-input-kind="address" spellcheck="false"></label>
            <label class="scale-field">Amount (PDEX)<input data-treasury-value data-input-kind="amount" inputmode="decimal"></label>
            <button type="button" class="ui-action" data-treasury-review>Review motion</button>
        </div>
        <p class="ui-caption" data-treasury-status role="status"></p><div data-treasury-confirm></div>
    </details>`;
    const q=k=>root.querySelector('[data-treasury-'+k+']'),panel=root.querySelector('details');
    const action=q('action'),status=q('status'),button=q('review');
    let controller,revision=0;
    function cancel(){
        revision++;controller?.abort();button.disabled=false;clearTxLine(status);
    }
    function reset(){
        cancel();
        const local=action.value==='spendLocal';
        q('beneficiary').parentElement.hidden=q('value').parentElement.hidden=!local;
        q('id').parentElement.hidden=local;
        q('label').textContent=action.value==='voidSpend'?'Spend ID':'Local proposal ID';
        q('id').value=q('value').value=q('beneficiary').value='';
    }
    function showMotion(end,text,model){
        showTxResult(status,end,text);
        addTxResult(status,' ',{label:'View Council motion',href:'/council/motion/'+model.collective.hash});
    }
    async function finish(api,model,outcome,current){
        try{
            await verifyMaintenance(api,model,outcome);
            if(current())showMotion('ok',model.action==='spendLocal'?'Local proposal #'+outcome.localId+' approved.':'Cancellation verified.',model);
        }catch{if(current())showMotion('note','Finalized. Refresh to verify the result.',model);}
    }
    q('fields').oninput=cancel;action.onchange=reset;
    panel.ontoggle=()=>{if(!panel.open)reset();};
    const stop=watch(reset);reset();
    button.onclick=async()=>{
        if(button.disabled)return;
        cancel();
        const start=getContext(),token=revision;
        const current=()=>revision===token&&root.isConnected&&panel.open&&start.api===getContext().api&&
            start.address===getContext().address&&start.revision===getContext().revision;
        const treasury={action:action.value,id:q('id').value.trim(),beneficiary:q('beneficiary').value.trim(),value:q('value').value.trim()};
        controller=new doc.defaultView.AbortController();
        const {signal}=controller;
        let tracking=false,approved;
        button.disabled=true;
        try{
            if(start.error||!start.address||!start.api||start.source==='multisig')throw new Error(start.error||'Connect a Council member.');
            status.textContent='Checking Council and treasury…';
            const built=await maintenanceMotion(start.api,start.address,treasury);
            if(!current())return;
            const signer=await getSigner();
            if(!current())return;
            const result=await submitReviewedCall({getContext:()=>({...getContext(),revision:JSON.stringify([getContext().revision,revision,current()])}),
                origin:{kind:'direct',treasury},signer,signal,callHex:built.model.hexOuter,
                confirm:(model,opts)=>{
                    if(!current())return false;
                    approved=model.treasury;
                    return confirmCallReview(q('confirm'),model,opts);
                },
                show:m=>{
                    if(!current())return;
                    tracking=['broadcast','sent','inBlock'].includes(m.stage);
                    showTxResult(status,m);
                    if(m.execution?.finalized&&m.execution.execution==='queued'){
                        tracking=true;showMotion(m,'Motion queued. Awaiting Council votes.',approved);
                    }else if(m.execution?.finalized&&m.execution.executed){
                        tracking=true;void finish(start.api,approved,m.execution,current);
                    }else if(!tracking&&m.stage!=='signing')button.disabled=false;
                }});
            if(current()&&result.error)showTxResult(status,result.end,result.error);
        }catch(e){if(current())showTxResult(status,null,e.message);}
        finally{if(current()&&!tracking)button.disabled=false;}
    };
    return {destroy(){cancel();stop();root.replaceChildren();}};
}
