import {holdReviewed} from './close-control.js';
import {childPage,childAction,childChoices,verifyChild} from './child-bounty.js';
import {assetAddress} from './asset-directory.js';
import {formatPlanck} from './tx-status.js';
import {confirmCallReview} from './call-review-view.js';
import {submitReviewedCall} from './reviewed-call-submit.js';
import {clearTxLine,showTxResult} from './sign-wait.js';

const amount=n=>formatPlanck(n,12,12)+' PDEX';
const labels={add:'Add child bounty',propose:'Nominate curator',accept:'Accept role',unassign:'Unassign curator',
    award:'Award',claim:'Claim payout',close:'Close child bounty'};
export function mountChildren(root,parent,{getContext,getSigner,watch}){
    const doc=root.ownerDocument;
    root.innerHTML=`<details data-children><summary>Child bounties</summary>
        <p data-child-parent></p>
        <div data-child-records hidden>
            <label class="scale-field">Child bounty<select data-child-id></select></label>
            <div data-child-info></div>
            <div data-child-fields hidden>
                <label class="scale-field">Child action<select data-child-action></select></label>
                <label class="scale-field">Child value (PDEX)<input data-child-value data-input-kind="amount" inputmode="decimal"></label>
                <label class="scale-field">Child description<textarea data-child-description data-input-kind="text" rows="2"></textarea></label>
                <label class="scale-field"><span data-child-label></span><input data-child-target data-input-kind="address" spellcheck="false"></label>
                <label class="scale-field">Child fee (PDEX)<input data-child-fee data-input-kind="amount" inputmode="decimal"></label>
                <button type="button" class="ui-action" data-child-review>Review</button>
            </div>
        </div>
        <button type="button" class="ui-action" data-child-refresh>Refresh</button>
        <p class="ui-caption" role="status" data-child-status></p><div data-child-confirm></div>
    </details>`;
    const panel=root.querySelector('details'),q=k=>root.querySelector('[data-child-'+k+']');
    const id=q('id'),action=q('action'),status=q('status'),button=q('review');
    const option=(select,value,label)=>{
        const el=doc.createElement('option');el.value=value;el.textContent=label;select.append(el);
    };
    let revision=0,controller,page,address;
    function cancel(){
        revision++;controller?.abort();button.disabled=false;clearTxLine(status);
    }
    function fields(){
        cancel();
        for(const [key,show] of Object.entries({target:['propose','award'].includes(action.value),
            value:action.value==='add',description:action.value==='add',fee:action.value==='propose'})){
            q(key).parentElement.hidden=!show;q(key).value='';
        }
        q('label').textContent=action.value==='award'?'Child beneficiary':'Child curator';
    }
    function choose(){
        const row=page.rows.find(v=>String(v.id)===id.value),info=q('info');
        info.replaceChildren();action.replaceChildren();
        const line=text=>{const el=doc.createElement('p');el.textContent=text;info.append(el);};
        if(row){
            line(row.description);
            line('Balance '+amount(row.funds)+' · Fee '+amount(row.fee)+' · Deposit '+amount(row.deposit));
            if(row.curator)line('Curator '+row.curator);
            if(row.beneficiary)line('Beneficiary '+row.beneficiary);
            if(row.unlockAt!=null)line('Claim from block '+row.unlockAt);
        }
        if(address)for(const key of childChoices(page.parent,row,address,page.height,page.limit))option(action,key,labels[key]);
        q('fields').hidden=!action.options.length;
        fields();
    }
    async function load(message=''){
        cancel();id.replaceChildren();action.replaceChildren();q('records').hidden=true;q('parent').textContent='';
        const token=revision;
        if(!panel.open||!root.isConnected)return;
        const start=getContext();
        try{
            if(start.error)throw new Error(start.error);
            status.textContent='Loading…';
            const result=await childPage(start.api,parent);
            if(token!==revision)return;
            page=result;
            address=start.address&&start.source!=='multisig'?assetAddress(start.address):null;
            q('parent').textContent='Parent balance '+amount(page.parent.funds)+' · Child fees '+amount(page.parent.fees);
            for(const row of page.rows)option(id,String(row.id),'#'+row.id+' · '+amount(row.value)+' · '+row.status.replace(/([a-z])([A-Z])/g,'$1 $2'));
            if(address&&childChoices(page.parent,null,address,page.height,page.limit).includes('add'))option(id,'new','New child bounty');
            q('records').hidden=!id.options.length;
            if(id.options.length)choose();
            if(message)showTxResult(status,'ok',message);
            else status.textContent=id.options.length?'':'No child bounties.';
        }catch(e){if(token===revision)status.textContent=e.message;}
    }
    id.onchange=choose;action.onchange=fields;q('fields').oninput=cancel;
    panel.ontoggle=q('refresh').onclick=()=>load();
    watch?.(()=>load());
    async function finish(api,m,outcome,current){
        try{
            await verifyChild(api,m,outcome);
            if(current())await load('Finalized. Parent and child verified.');
        }catch{if(current()){q('records').hidden=true;showTxResult(status,'note','Finalized. Refresh to verify both bounties.');}}
    }
    button.onclick=async()=>{
        if(button.disabled||q('fields').hidden)return;
        cancel();
        const start=getContext(),token=revision;
        const current=()=>token===revision&&root.isConnected&&panel.open&&start.api===getContext().api&&
            start.address===getContext().address&&start.revision===getContext().revision;
        const child={action:action.value,parent,id:id.value};
        for(const k of ['target','value','description','fee'])child[k]=q(k).value.trim();
        controller=new doc.defaultView.AbortController();
        const {signal}=controller;
        let tracking=false,approved;
        button.disabled=true;
        try{await holdReviewed(root,async(reading,sending)=>{
            if(start.error||!address||start.source==='multisig')throw new Error(start.error||'Connect a signing account.');
            status.textContent='Checking both bounties…';
            const built=await childAction(start.api,start.address,child);
            if(!current())return;
            const signer=await getSigner();
            if(!current())return;
            const result=await submitReviewedCall({getContext:()=>({...getContext(),revision:JSON.stringify([getContext().revision,revision,current()])}),
                origin:{kind:'direct',child},callHex:built.model.hexOuter,signal,signer,
                confirm:reading((model,opts)=>{
                    if(!current())return false;
                    approved=model.child;return confirmCallReview(q('confirm'),model,opts);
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
