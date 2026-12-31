import {reviewAttempt,allowSign,signingIn} from './close-control.js';
import {PAYOUT_CHECK_MS,CHECK_LATE_TEXT,withinTime, clearTxLine, showTxResult} from './sign-wait.js';
import {accountLinks,usernameState,prepareLinks,verifyLinks} from './identity-links.js';
import {submitReviewedCall} from './reviewed-call-submit.js';
import {confirmCallReview} from './call-review-view.js';
import {formatPlanck} from './tx-status.js';

const labels={add:'Add',rename:'Rename',replace:'Replace',remove:'Remove',quit:'Leave parent account',
    accept:'Accept username',primary:'Make primary',unbind:'Start unbinding',removeName:'Remove username'};
export function mountLinks(root,{getContext,getSigner,current}){
    const doc=root.ownerDocument;
    root.innerHTML=`<details class="validate-disclosure" data-links-panel>
        <summary>Sub-accounts and usernames</summary>
        <div data-links-controls hidden>
            <div data-links-subs>
                <p data-links-info></p>
                <label class="scale-field">Sub-account action<select data-links-action></select></label>
                <label class="scale-field">Linked account<select data-links-sub></select></label>
                <label class="scale-field">New account<input data-links-target data-input-kind="address"></label>
                <label class="scale-field">Label<input data-links-label data-input-kind="text"></label>
                <button type="button" data-links-review class="ui-action">Review sub-account</button>
            </div>
            <div data-links-names>
                <p data-links-primary></p><div data-links-pending></div>
                <button type="button" class="ui-action" data-links-more>Check more pending names</button>
                <label class="scale-field">Username<input data-links-name data-input-kind="text" autocomplete="off"></label>
                <button type="button" class="ui-action" data-links-check>Check username</button>
                <div data-links-options hidden>
                    <label class="scale-field">Username action<select data-links-choice></select></label>
                    <button type="button" class="ui-action" data-links-username-review hidden>Review username</button>
                </div>
            </div>
        </div>
        <p class="ui-caption" data-links-status role="status"></p><div data-links-output></div>
    </details>`;
    const q=k=>root.querySelector('[data-links-'+k+']');
    const panel=q('panel'),status=q('status'),action=q('action'),name=q('name');
    let version=0,controller,next,closed=false,attempt=null;
    const live=v=>!closed&&current()&&panel.open&&version===v;
    function reset(){
        controller?.abort();version++;attempt?.stop();
        allowSign(q('review'),true);allowSign(q('username-review'),true);
        clearTxLine(status);
    }
    function options(select,items){
        select.replaceChildren();
        for(const [value,label] of items){
            const opt=doc.createElement('option');
            opt.value=value;opt.textContent=label;select.append(opt);
        }
        if(items.length)select.selectedIndex=0;
    }
    function fields(){
        const a=action.value;
        q('sub').parentNode.hidden=!['rename','remove','replace'].includes(a);
        q('target').parentNode.hidden=!['add','replace'].includes(a);
        q('label').parentNode.hidden=!['add','replace','rename'].includes(a);
    }
    function hideNames(){
        q('options').hidden=q('username-review').hidden=true;
    }
    async function check(){
        reset();hideNames();
        const token=version,{api,address}=getContext();
        try{
            const record=await usernameState(api,address,name.value.trim());
            if(!live(token))return;
            const parts=[];
            if(record.owner)parts.push('Owner '+record.owner);
            if(record.until!=null)parts.push('Removable from block '+record.until);
            if(!record.actions.length)parts.push('No available action for this account.');
            status.textContent=parts.join(' · ');
            options(q('choice'),record.actions.map(k=>[k,labels[k]]));
            if(record.actions.length)q('options').hidden=q('username-review').hidden=false;
        }catch(e){if(live(token))status.textContent=e.message;}
    }
    async function load(cursor){
        reset();hideNames();
        const token=version,{api,address}=getContext();
        if(!cursor)q('controls').hidden=true;
        status.textContent='Checking linked accounts…';
        try {
            const data=await accountLinks(api,address,cursor);
            if(!live(token))return;
            const actions=data.registered?['add',...(data.subs.length?['rename','replace','remove']:[])]:[];
            if(data.parent)actions.push('quit');
            options(action,actions.map(k=>[k,labels[k]]));
            options(q('sub'),data.subs.map(s=>[s.sub,s.label+' · '+s.sub]));
            q('subs').hidden=!actions.length;
            q('info').textContent=data.parent?'Parent '+data.parent:'Reserved '+formatPlanck(data.held,12,12)+' PDEX';
            q('names').hidden=!data.available;
            q('primary').textContent=data.primary?'Primary · '+data.primary:'No primary username.';
            if(!cursor)q('pending').replaceChildren();
            for(const row of data.pending){
                const b=doc.createElement('button');
                b.type='button';b.className='ui-action';b.textContent='Pending · '+row.name+' · block '+row.expiration;
                b.onclick=()=>{name.value=row.name;void check();};q('pending').append(b);
            }
            next=data.next;q('more').hidden=!next;
            fields();q('controls').hidden=false;
            status.textContent=actions.length?'':'Register an identity to add sub-accounts.';
        }catch(e){if(live(token))status.textContent=e.message;}
    }
    async function review(isName){
        if(signingIn(root))return;
        reset();
        const token=version,start=getContext(),button=q(isName?'username-review':'review');
        const links=isName?{action:q('choice').value,name:name.value.trim()}:
            {action:action.value,sub:q('sub').value,target:q('target').value,label:q('label').value};
        const active=()=>live(token)&&start.address===getContext().address&&start.api===getContext().api&&start.revision===getContext().revision;
        controller=new doc.defaultView.AbortController();
        const signal=controller.signal;
        let pending=false;
        try{await reviewAttempt(button,async(reading,sending,mine)=>{
            attempt=mine;
            if(!active()||start.error||!start.address||start.source==='multisig')throw new Error('Connect the signing account.');
            const built=await withinTime(prepareLinks(start.api,start.address,links),PAYOUT_CHECK_MS);
            if(!active()||!mine.wanted())return;
            mine.wallet();
            const signer=await getSigner(mine.wanted);
            if(!active()||!mine.wanted())return;
            mine.review();
            const result=await submitReviewedCall({callHex:built.model.hexOuter,origin:{kind:'direct',links},
                getContext:()=>({...getContext(),revision:JSON.stringify([getContext().revision,version,active()])}),signer:mine.gate(signer),signal,
                confirm:reading((model,opts)=>confirmCallReview(q('output'),model,opts)),show:sending(m=>{
                    if(!active())return;
                    pending=['broadcast','sent','inBlock'].includes(m.stage);
                    showTxResult(status,m);
                    if(m.execution?.finalized&&m.execution.executed){
                        q('controls').hidden=true;
                        void verifyLinks(start.api,built.model,m.execution).then(()=>{
                            if(active())showTxResult(status,'ok','Verified at finality. Reopen to refresh.');
                        }).catch(e=>{if(active())showTxResult(status,'note',e.message);});
                    }
                })});
            if(active()&&result.error)showTxResult(status,result.end,result.error);
            if(active()&&pending)allowSign(button,false);
        },{say:text=>showTxResult(status,'note',text),cancel:reset});}catch(e){if(active())showTxResult(status,e.timedOut?'note':null,e.timedOut?CHECK_LATE_TEXT:e.message);}
    }
    q('controls').oninput=q('controls').onchange=e=>{reset();fields();if(e.target===name)hideNames();};
    q('check').onclick=check;
    q('more').onclick=()=>load(next);
    q('review').onclick=()=>review(false);
    q('username-review').onclick=()=>review(true);
    panel.ontoggle=()=>{if(panel.open)void load();else reset();};
    return {destroy(){closed=true;reset();}};
}
