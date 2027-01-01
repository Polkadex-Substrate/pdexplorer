import {prepareStaking,verifyStaking,slashWindow} from './staking-maintenance.js';
import {submitReviewedCall} from './reviewed-call-submit.js';
import {addTxResult,clearTxLine,showTxResult} from './sign-wait.js';
import {confirmCallReview} from './call-review-view.js';
import {formatPlanck} from './tx-status.js';

const labels={kick:'Remove nomination',purgeKeys:'Remove session keys',updatePayee:'Migrate legacy payee',
    setController:'Make stash the controller',migrateCurrency:'Migrate bonded lock',reapStash:'Clear dust stash',
    chillOther:'Chill underbonded stash',forceApplyMinCommission:'Apply minimum commission'};

export function mountStakingTools(root,{getContext,getSigner,watch}){
    const doc=root.ownerDocument;
    root.innerHTML=`<details class="preimage-page ui-disclosure" data-stake-panel><summary>Staking maintenance</summary>
        <label class="scale-field">Action<select data-stake-action></select></label>
        <label class="scale-field"><span data-stake-label></span><input data-stake-target data-input-kind="address" spellcheck="false"></label>
        <button type="button" class="ui-action" data-stake-review>Review</button>
    </details>
    <details class="preimage-page ui-disclosure" data-stake-history><summary>Slashes and offences</summary>
        <label class="scale-field">Deferred slash era<input data-stake-era placeholder="Next era" data-input-kind="integer" inputmode="numeric"></label>
        <label class="scale-field">Through block<input data-stake-end placeholder="Latest finalized" data-input-kind="integer" inputmode="numeric"></label>
        <button type="button" class="ui-action" data-stake-load>Load history</button>
        <div data-stake-rows aria-live="polite" style="overflow-wrap:anywhere"></div>
    </details>
    <p class="ui-caption" role="status" data-stake-status></p><div data-stake-confirm></div>`;
    const el=k=>root.querySelector('[data-stake-'+k+']'),rows=el('rows'),status=el('status'),choice=el('action');
    const make=(tag,text)=>{const node=doc.createElement(tag);node.textContent=text;return node;};
    const button=(text,go)=>{const b=make('button',text);b.className='ui-action';b.type='button';b.onclick=go;return b;};
    for(const [key,text] of Object.entries(labels)){
        const option=make('option',text);option.value=key;choice.append(option);
    }
    let revision=0,controller,loading=0,busy=false;
    function cancel(){
        revision++;controller?.abort();clearTxLine(status);busy=false;el('review').disabled=false;
    }
    function change(){
        cancel();el('target').value='';
        el('label').textContent=choice.value==='kick'?'Nominator':'Stash';
        el('target').parentElement.hidden=!['kick','chillOther','forceApplyMinCommission','reapStash'].includes(choice.value);
    }
    function clear(){
        cancel();loading++;rows.replaceChildren();el('load').disabled=false;
    }
    function reset(){clear();choice.selectedIndex=0;change();el('end').value=el('era').value='';}
    const stop=watch(reset);
    choice.onchange=change;el('target').oninput=cancel;
    el('panel').ontoggle=()=>{if(!el('panel').open)change();};
    el('history').ontoggle=()=>{if(!el('history').open)clear();};
    el('era').oninput=el('end').oninput=clear;
    change();

    function showHistory(data){
        const amount=x=>formatPlanck(x,12,12)+' PDEX';
        rows.replaceChildren(make('h4','Deferred · era '+data.era));
        if(!data.deferred.length)rows.append(make('p','No pending slashes for this era.'));
        for(const slash of data.deferred){
            const item=make('details','');
            item.append(make('summary','#'+slash.index+' · '+slash.validator+' · '+amount(slash.own)));
            for(const other of slash.others)item.append(make('p',other.account+' · '+amount(other.amount)));
            item.append(button('Review Council cancellation',()=>review({action:'cancelDeferredSlash',
                era:data.era,index:slash.index,snapshot:JSON.stringify(slash)},el('history'))));
            rows.append(item);
        }
        rows.append(make('h4','Finalized blocks '+data.from+' to '+data.to));
        if(data.missing.length)rows.append(make('p','Unavailable blocks · '+data.missing.join(', ')));
        if(!data.events.length&&data.missing.length<data.to-data.from+1)rows.append(make('p','No events in available blocks.'));
        for(const e of data.events){
            const item=make('details','');
            const title={Slashed:'Slashed',SlashReported:'Reported slash',Offence:'Offence'}[e.kind];
            item.append(make('summary','#'+e.block+' · '+title+(e.observed==null?'':' · observed in era '+e.observed)));
            if(e.account)item.append(make('p',e.account));
            if(e.kind==='Slashed')item.append(make('p',amount(e.amount)));
            if(e.kind==='SlashReported')item.append(make('p','Slash era '+e.era+' · '+Number(e.fraction)/1e7+'%'));
            if(e.kind==='Offence')item.append(make('p','Kind '+e.code+' · slot '+e.slot+' · No account in event.'));
            const link=make('a','View block');link.href='/block/'+e.block;link.className='item-link';item.append(link);
            rows.append(item);
        }
        if(data.from>0)rows.append(button('Earlier blocks',()=>{el('end').value=String(data.from-1);return load();}));
    }
    async function load(){
        clear();
        const token=loading,start=getContext(),current=()=>token===loading&&root.isConnected&&el('history').open&&
            start.api===getContext().api&&start.revision===getContext().revision;
        el('load').disabled=true;rows.textContent='Reading finalized blocks…';
        try{
            if(start.error||!start.api)throw new Error(start.error||'Connect to the network.');
            const data=await slashWindow(start.api,el('era').value.trim(),el('end').value.trim(),current);
            if(current())showHistory(data);
        }catch(e){if(current())rows.textContent=e.message;}
        finally{if(current())el('load').disabled=false;}
    }
    el('load').onclick=load;
    async function review(staking,panel){
        if(busy)return;
        cancel();busy=true;el('review').disabled=true;
        const start=getContext(),token=revision;
        const current=()=>token===revision&&root.isConnected&&panel.open&&getContext().api===start.api&&
            getContext().address===start.address&&getContext().revision===start.revision;
        controller=new doc.defaultView.AbortController();
        const {signal}=controller;
        let approved,tracking=false;
        async function finish(result){
            try{
                await verifyStaking(start.api,approved,result);
                if(current())showTxResult(status,'ok','Staking change verified.');
            }catch{if(current())showTxResult(status,'note','Finalized. Refresh to verify the change.');}
        }
        try{
            if(!start.api||start.error||!start.address||start.source==='multisig')throw new Error(start.error||'Connect a signing account.');
            status.textContent='Checking staking records…';
            const built=await prepareStaking(start.api,start.address,staking);
            if(!current())return;
            const signer=await getSigner();
            if(!current())return;
            const result=await submitReviewedCall({signer,signal,origin:{kind:'direct',staking},callHex:built.model.hexOuter,
                getContext:()=>({...getContext(),revision:JSON.stringify([getContext().revision,revision,current()])}),
                confirm:(model,options)=>{
                    if(!current())return false;
                    approved=model.staking;
                    return confirmCallReview(el('confirm'),model,options);
                },show:m=>{
                    if(!current())return;
                    tracking=['broadcast','sent','inBlock'].includes(m.stage);
                    showTxResult(status,m);
                    if(m.execution?.finalized&&m.execution.execution==='queued'){
                        tracking=true;
                        showTxResult(status,m,'Awaiting votes.');
                        addTxResult(status,{label:'View Council motion',href:'/council/motion/'+approved.collective.hash});
                    }else if(m.execution?.finalized&&m.execution.executed){
                        tracking=true;void finish(m.execution);
                    }else if(!tracking&&m.stage!=='signing'&&m.stage!=='waiting'){
                        busy=false;el('review').disabled=false;
                    }
                }});
            if(current()&&result.error)showTxResult(status,result.end,result.error);
        }catch(e){if(current())showTxResult(status,null,e.message);}
        finally{if(current()&&!tracking){busy=false;el('review').disabled=false;}}
    }
    el('review').onclick=()=>review({action:choice.value,target:el('target').value.trim()},el('panel'));
    return {destroy(){clear();stop();root.replaceChildren();}};
}
export function bindStakingTools(root,getApi,wallet,capability,resolveSigner,scope,open){
    if(!root)return;
    const ui=mountStakingTools(root,{
        getContext:()=>({api:getApi(),address:wallet.connected(),source:wallet.source(),revision:wallet.revision(),open,error:capability.error()}),
        getSigner:async()=>(await resolveSigner(message=>{throw new Error(message);})).signer,
        watch:fn=>{
            const off=wallet.onActiveAccountChange(fn),unsubscribe=capability.subscribe(fn);
            return ()=>{off();unsubscribe();};
        }
    });
    scope.add(()=>ui.destroy());
}
