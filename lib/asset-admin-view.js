import {holdReviewed} from './close-control.js';
import {prepareAdmin,verifyAdmin} from './asset-admin.js';
import {assetAmount} from './asset-directory.js';
import {sameAccount} from './multisig.js';
import {submitReviewedCall} from './reviewed-call-submit.js';
import {addTxResult,clearTxLine,showTxResult} from './sign-wait.js';
import {confirmCallReview} from './call-review-view.js';
import {formatPlanck} from './tx-status.js';

const choices={
    create:['Create',['id','admin','minimum']],
    setMetadata:['Set metadata',['name','symbol','decimals']],
    clearMetadata:['Clear metadata',[]],
    setTeam:['Change team',['issuer','admin','freezer']],
    transferOwnership:['Transfer ownership',['owner']],
    mint:['Mint',['target','amount']],
    burn:['Burn',['target','amount']]
};
export function mountAssetAdmin(root,row,{getContext,getSigner,watch}){
    const doc=root.ownerDocument;
    root.innerHTML=`<details data-asset-admin>
        <summary>${row?'Manage asset':'Create asset'}</summary>
        <div data-action-fields>
            <label class="scale-field">Manage<select name="operation"></select></label>
            <label class="scale-field">Asset ID<input name="id" data-input-kind="integer" inputmode="numeric"></label>
            <label class="scale-field">Minimum balance (raw units)<input name="minimum" data-input-kind="integer" inputmode="numeric"></label>
            <label class="scale-field">New owner<input name="owner" data-input-kind="address" spellcheck="false"></label>
            <label class="scale-field">Issuer<input name="issuer" data-input-kind="address" spellcheck="false"></label>
            <label class="scale-field">${row?'Administrator':'Administrator, issuer and freezer'}<input name="admin" data-input-kind="address" spellcheck="false"></label>
            <label class="scale-field">Freezer<input name="freezer" data-input-kind="address" spellcheck="false"></label>
            <label class="scale-field">Name<input name="name" data-input-kind="text"></label>
            <label class="scale-field">Symbol<input name="symbol" data-input-kind="text"></label>
            <label class="scale-field">Decimals<input name="decimals" data-input-kind="integer" inputmode="numeric"></label>
            <label class="scale-field"><span data-target-label></span><input name="target" data-input-kind="address" spellcheck="false"></label>
            <label class="scale-field"><span data-amount-label></span><input name="amount" data-input-kind="amount" inputmode="decimal"></label>
            <span data-creation-deposit></span>
            <button class="ui-action" type="button" data-admin-review>Review</button>
        </div>
        <p class="ui-caption" role="status" data-admin-status></p><div data-admin-confirm></div>
    </details>`;
    const q=s=>root.querySelector(s),field=k=>q('[name="'+k+'"]'),panel=q('details'),operation=field('operation');
    const button=q('[data-admin-review]'),status=q('[data-admin-status]'),fields=q('[data-action-fields]');
    let version=0,controller;
    function cancel(){
        version++;controller?.abort();button.disabled=false;clearTxLine(status);
    }
    function select(){
        cancel();
        const names=choices[operation.value]?.[1]||[];
        for(const el of fields.querySelectorAll('input')){
            el.parentElement.hidden=!names.includes(el.name);
            el.value='';
        }
        q('[data-amount-label]').textContent=(operation.value==='burn'?'Burn amount':'Mint amount')+(row?.decimals===null?' (raw units)':'');
        q('[data-target-label]').textContent=operation.value==='burn'?'Debit account':'Beneficiary';
        if(operation.value==='setTeam')for(const k of names)field(k).value=row.team[k];
        if(operation.value==='setMetadata'){
            for(const k of names)field(k).value=row[k]??'';
        }
    }
    function reset(){
        const {address,api}=getContext();
        operation.replaceChildren();
        const actions=[];
        if(!row){
            actions.push('create');
            const deposit=api?.consts?.assets?.assetDeposit;
            q('[data-creation-deposit]').textContent=deposit?'Deposit: '+formatPlanck(String(deposit),12,12)+' PDEX':'';
        }else if(address&&row.status==='Live'){
            if(sameAccount(address,row.team.owner)){
                actions.push('setMetadata');
                if(row.decimals!==null)actions.push('clearMetadata');
                actions.push('setTeam','transferOwnership');
            }
            if(sameAccount(address,row.team.issuer))actions.push('mint');
            if(sameAccount(address,row.team.admin))actions.push('burn');
        }
        for(const action of actions){
            const opt=doc.createElement('option');opt.value=action;opt.textContent=choices[action][0];operation.append(opt);
        }
        root.hidden=!actions.length;
        operation.parentElement.hidden=!row;
        select();
    }
    fields.oninput=cancel;
    operation.onchange=select;
    panel.ontoggle=()=>{if(!panel.open)cancel();};
    watch?.(reset);reset();
    async function finish(api,m,outcome,current){
        try{
            const state=await verifyAdmin(api,m,outcome);
            if(!current())return;
            showTxResult(status,'ok',m.target?'Finalized. Supply '+assetAmount(state.supply,m.decimals)+' · Balance '+assetAmount(state.balance,m.decimals):'Finalized. Asset verified.');
        }catch{if(current())showTxResult(status,'note','Finalized. Check the asset again.');}
        if(current()){
            addTxResult(status,' ',{label:'View updated asset',
                href:'/assets?'+(m.pallet==='poolAssets'?'pool=1&':'')+'id='+m.id+(m.target?'&account='+encodeURIComponent(m.target):'')});
            button.disabled=true;
        }
    }
    button.onclick=async()=>{
        if(button.disabled)return;
        cancel();
        const token=version,start=getContext(),action=operation.value;
        const current=()=>token===version&&root.isConnected&&panel.open&&getContext().api===start.api&&
            getContext().address===start.address&&getContext().revision===start.revision;
        controller=new doc.defaultView.AbortController();
        const {signal}=controller;
        button.disabled=true;
        let tracking=false,approved;
        try{await holdReviewed(root,async(reading,sending)=>{
            if(start.error||!start.api||!start.address||start.source==='multisig')throw new Error(start.error||'Connect a signing account.');
            const admin={pallet:row?.pallet||'assets',id:row?.id,decimals:row?.decimals,action};
            for(const k of choices[action][1])admin[k]=field(k).value.trim();
            status.textContent='Checking permissions and deposit…';
            const built=await prepareAdmin(start.api,start.address,admin);
            if(!current())return;
            const signer=await getSigner();
            if(!current())return;
            const result=await submitReviewedCall({getContext:()=>({...getContext(),revision:JSON.stringify([getContext().revision,version,current()])}),
                signer,signal,origin:{kind:'direct',admin},callHex:built.model.hexOuter,
                confirm:reading((model,opts)=>{
                    if(!current())return false;
                    approved=model.admin;return confirmCallReview(q('[data-admin-confirm]'),model,opts);
                }),
                show:sending(m=>{
                    if(!current())return;
                    tracking=['broadcast','sent','inBlock'].includes(m.stage);
                    showTxResult(status,m);
                    if(m.execution?.executed&&m.execution.finalized){
                        tracking=true;void finish(start.api,approved,m.execution,current);
                    }else if(!tracking&&m.stage!=='signing')button.disabled=false;
                })});
            if(current()&&result.error)showTxResult(status,result.end,result.error);
        },signal);}catch(e){if(current())showTxResult(status,null,e.message);}
        finally{if(current()&&!tracking)button.disabled=false;}
    };
}
