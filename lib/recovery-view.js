import { mountAttempts } from './recovery-attempt-view.js';
import { sameAccount } from './multisig.js';
import { readRecovery,prepareRecovery,verifyRecovery } from './recovery-config.js';
import { confirmCallReview } from './call-review-view.js';
import { submitReviewedCall } from './reviewed-call-submit.js';
import {clearTxLine,showTxResult} from './sign-wait.js';
import { formatPlanck } from './tx-status.js';

let guardianId=0;   // each guardian field's own id, for its label
export function mountRecovery(root,{getContext,getSigner,watch}) {
    const doc=root.ownerDocument;
    root.innerHTML=`<details class="validate-disclosure"><summary>Account recovery</summary><div class="ui-form">
        <div class="ui-form" data-settings></div><button type="button" class="validate-secondary" data-refresh-recovery>Refresh recovery</button>
        <p role="status" class="ui-caption multisig-address"></p><div data-confirm></div><div data-attempts></div></div></details>`;
    const q=s=>root.querySelector(s);
    const box=q('details'),settings=q('[data-settings]'),status=q('[role=status]'),review=q('[data-confirm]');
    const resetAttempts=mountAttempts(q('[data-attempts]'),{getContext,getSigner});
    let generation=0,active,destroyed=false,loaded=false;
    function reset(){
        generation++;
        active?.abort();
        active=null;
        clearTxLine(status);
    }
    function load(){
        reset();resetAttempts();settings.replaceChildren();loaded=false;
        if(destroyed||!box.open)return;
        const start=getContext(),token=generation;
        if(start.error){status.textContent=start.error;return;}
        loaded=true;
        status.textContent='Checking recovery…';
        readRecovery(start.api,start.address).then(state=>{
            if(token!==generation)return;
            status.textContent='';
            render(state,start);
        }).catch(e=>{if(token===generation)status.textContent=e.message;});
    }
    function render(state,start){
        const {config,max,active:attempts}=state;
        if(config){
            const line=doc.createElement('p');
            line.textContent=config.threshold+' of '+config.friends.length+' guardians, '+config.delayPeriod+' blocks. Reserved: '+formatPlanck(config.deposit,12,12)+' PDEX.';
            settings.append(line);
            for(const address of config.friends){
                const p=doc.createElement('p');p.className='multisig-address';p.textContent=address;settings.append(p);
            }
            if(attempts.length){
                const notice=doc.createElement('p');notice.className='multisig-address';
                notice.textContent='Close active attempts before removal. Rescuers: '+attempts.join(', ');settings.append(notice);
            }
            const field=doc.createElement('div');field.className='ui-field';
            field.innerHTML=`<label class="ui-field-label" for="recovery-action">Action</label>
                <select class="ui-input" id="recovery-action" data-recovery-action><option value="adjust">Recalculate deposit</option>
                <option value="remove">Remove recovery</option></select>`;
            settings.append(field);
            const adjust=field.querySelector('[value=adjust]');
            adjust.disabled=!start.api.tx.recovery.pokeDeposit;
            field.querySelector('[value=remove]').disabled=!!attempts.length;
            if(adjust.disabled)q('[data-recovery-action]').value='remove';
        }else{
            settings.innerHTML=`<p class="ui-caption">Choose trusted accounts to help you regain access.</p>
                <div class="ui-form" data-guardians></div><button type="button" class="validate-secondary" data-add-guardian>Add guardian</button>
                <div class="ui-field"><label class="ui-field-label" for="recovery-approvals">Approvals needed</label>
                    <input class="ui-input" id="recovery-approvals" data-input-kind="integer" inputmode="numeric" data-approvals></div>
                <div class="ui-field"><label class="ui-field-label" for="recovery-delay">Delay in blocks</label>
                    <input class="ui-input" id="recovery-delay" data-input-kind="integer" inputmode="numeric" data-delay></div>`;
            const list=q('[data-guardians]'),add=q('[data-add-guardian]');
            const update=()=>{
                Array.from(list.children).forEach((row,i)=>{
                    row.querySelector('label').textContent='Guardian '+(i+1);
                    row.querySelector('[data-remove-guardian]').hidden=list.children.length===1;
                });
                add.disabled=list.children.length>=max;
            };
            const insert=()=>{
                const row=doc.createElement('div');
                const id='recovery-guardian-'+(++guardianId);
                row.className='ui-form';
                row.innerHTML=`<div class="ui-field"><label class="ui-field-label" for="${id}"></label>
                    <input class="ui-input" id="${id}" data-guardian data-input-kind="address" autocomplete="off" spellcheck="false"></div>
                    <button type="button" class="validate-secondary" data-remove-guardian>Remove guardian</button>`;
                row.querySelector('[data-remove-guardian]').onclick=()=>{reset();row.remove();update();add.focus();};
                list.append(row);update();return row.querySelector('input');
            };
            insert();add.onclick=()=>{reset();insert().focus();};
        }
        const button=doc.createElement('button');
        button.type='button';button.className='ui-action';button.dataset.recoveryReview='';
        button.textContent='Review recovery';settings.append(button);
        const edited=()=>{
            reset();
            button.disabled=!!config && q('[data-recovery-action]').selectedOptions[0]?.disabled;
        };
        settings.oninput=settings.onchange=edited;
        button.onclick=async()=>{
            reset();button.disabled=true;
            const token=generation;
            active=new AbortController();
            const signal=active.signal;
            const current=()=>{
                const ctx=getContext();
                return token===generation && root.isConnected && ctx.api===start.api && ctx.address===start.address &&
                    ctx.revision===start.revision && !ctx.error && !signal.aborted;
            };
            const request=config ? {action:q('[data-recovery-action]').value} : {action:'create',
                friends:Array.from(settings.querySelectorAll('[data-guardian]'),el=>el.value.trim()),
                threshold:q('[data-approvals]').value.trim(),delay:q('[data-delay]').value.trim()};
            let approved,submitted=false;
            const show=model=>{
                if(!current())return;
                submitted=['sent','broadcast','inBlock','finalized'].includes(model.stage);
                showTxResult(status,model);
                if(model.stage==='finalized' && model.execution?.executed && approved){
                    const unknown=()=>{if(current())showTxResult(status,'note','Finalized. Refresh to verify recovery settings.');};
                    verifyRecovery(start.api,start.address,approved).then(ok=>{
                        if(!current())return;
                        if(!ok)return unknown();
                        settings.replaceChildren();
                        showTxResult(status,'ok','Recovery settings verified. Refresh to view.');
                    }).catch(unknown);
                }
            };
            try{
                if(!current())throw new Error('Account changed. Refresh recovery.');
                status.textContent='Checking recovery…';
                const {model}=await prepareRecovery(start.api,start.address,request);
                if(!current())return;
                if(JSON.stringify(config)!==JSON.stringify(model.before))throw new Error('Settings changed. Refresh recovery.');
                const signer=await getSigner();
                if(!current())return;
                const result=await submitReviewedCall({getContext,callHex:model.hex,origin:{kind:'direct',recovery:request},signer,signal,show,
                    confirm:(m,options)=>{
                        if(!current() || JSON.stringify(model)!==JSON.stringify(m.recovery))throw new Error('Settings changed. Refresh recovery.');
                        approved=m.recovery;return confirmCallReview(review,m,options);
                    }});
                if(current() && result.error)showTxResult(status,result.end,result.error);
            }catch(e){if(token===generation)showTxResult(status,null,e.message);}
            finally{if(token===generation && !submitted)button.disabled=false;}
        };
    }
    box.ontoggle=()=>{if(!box.open||!loaded)load();};
    q('[data-refresh-recovery]').onclick=load;
    const stop=watch(load);
    return {destroy(){destroyed=true;stop();resetAttempts();reset();root.replaceChildren();}};
}

export function bindWalletRecovery(root,owner,getApi,wallet,capability,resolveSigner,scope,open) {
    if (!root) return;
    const controller=mountRecovery(root,{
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
