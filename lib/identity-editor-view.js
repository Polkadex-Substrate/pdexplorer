import { reviewAttempt, allowSign, signingIn } from './close-control.js';
import { PAYOUT_CHECK_MS, CHECK_LATE_TEXT, withinTime, clearTxLine, showTxResult } from './sign-wait.js';
import { mountLinks } from './identity-links-view.js';
import { identityKeys,decisions,encodeIdentity,readIdentity,prepareJudgement,checkIdentityBalance } from './identity-editor.js';
import { sameAccount } from './multisig.js';
import { formatPlanck } from './tx-status.js';
import { submitReviewedCall } from './reviewed-call-submit.js';
import { confirmCallReview } from './call-review-view.js';

const pdex=n=>formatPlanck(n,12,12)+' PDEX';
const numberFieldNames=['display','legal','web','riot','email','pgpFingerprint','image','twitter'];
const labels={request:'Request judgement',cancel:'Cancel request',fee:'Set fee',account:'Change registrar account',fields:'Set fields',judge:'Provide judgement'};
const fieldNames=mask=>numberFieldNames.filter((k,i)=>BigInt(mask)&(1n<<BigInt(i))).join(', ')||'None';

export async function mountIdentityEditor(root,{getContext,getSigner,valid=()=>true}) {
    const doc=root.ownerDocument, q=s=>root.querySelector(s), start=getContext();
    const {api,address}=start;
    let live=true,active,version=0,attempt=null;
    const current=()=>{
        const ctx=getContext();
        return live && valid() && root.isConnected && root.style.display!=='none' && !ctx.error && ctx.api===api &&
            ctx.revision===start.revision && sameAccount(ctx.address,address);
    };
    for(const input of root.querySelectorAll('input'))input.value='';
    for(const el of root.querySelectorAll('select,[data-identity-extra],[data-registrar-info],[data-judgement-confirm],[data-judgement-status]'))el.replaceChildren();
    for(const button of root.querySelectorAll('[data-judgement-review],[data-add-extra]')){
        button.disabled=true;button.onclick=null;
    }
    for(const detail of root.querySelectorAll('details'))detail.open=false;
    const [snapshot,parent]=await Promise.all([readIdentity(api,address),api.query.identity.superOf?.(address)]);
    const stale=()=>{throw new Error('Identity or account changed. Reopen the dialog.');};
    if(!current())stale();
    const control=k=>q('#identity-'+k);
    for(const k of [...identityKeys,'pgpFingerprint'])control(k).value=snapshot.inputs[k];
    const list=q('[data-identity-extra]'),deposit=q('#identity-modal-deposit');
    list.replaceChildren();
    function add([key,value],index) {
        const row=doc.createElement('div');
        row.innerHTML=`<label class="scale-field">Key<input data-input-kind="text" autocomplete="off"></label>
            <label class="scale-field">Value<input data-input-kind="text" autocomplete="off"></label>
            <button type="button" class="ui-action">Remove field</button>`;
        const [k,v]=row.querySelectorAll('input');k.value=key;v.value=value;
        row.originalIndex=index;
        row.querySelector('button').onclick=()=>{row.remove();estimate();q('[data-add-extra]').focus();};
        list.append(row);return k;
    }
    snapshot.inputs.additional.forEach(add);
    q('[data-add-extra]').disabled=false;
    q('[data-add-extra]').onclick=()=>{add(['',''],-1).focus();estimate();};
    function values(){
        const input=Object.fromEntries([...identityKeys,'pgpFingerprint'].map(k=>[k,control(k).value]));
        if(input.twitter!==snapshot.inputs.twitter)input.twitter=input.twitter.trim().replace(/^@+/,'');
        input.additional=Array.from(list.children,row=>{
            const [a,b]=row.querySelectorAll('input');
            return [a.value,b.value,row.originalIndex];
        });
        return input;
    }
    function estimate(){
        try{deposit.textContent='Deposit after saving: '+pdex(encodeIdentity(api,snapshot,values()).deposit);}
        catch(e){deposit.textContent=e.message;}
    }
    const reg=q('[data-registrar]'),action=q('[data-judgement-action]'),button=q('[data-judgement-review]');
    const info=q('[data-registrar-info]'),status=q('[data-judgement-status]'),decision=q('[data-decision]');
    const selected=()=>snapshot.registrars.find(r=>r.index===Number(reg.value));
    const options=(el,rows)=>el.replaceChildren(...rows.map(([id,label])=>{
        const opt=doc.createElement('option');opt.value=id;opt.textContent=label;return opt;
    }));
    options(reg,snapshot.registrars.map(r=>[r.index,'#'+r.index+' '+r.account]));
    options(decision,decisions.map(d=>[d,d]));
    function invalidate(){version++;active?.abort();active=null;attempt?.stop();clearTxLine(status);allowSign(button,!!action.value);}
    function fields(){
        invalidate();
        for(const [key,modes] of [['fee',['fee']],['fields',['fields']],['address',['account','judge']]])
            q('[data-registrar-'+key+']').closest('label').hidden=!modes.includes(action.value);
        decision.closest('label').hidden=action.value!=='judge';
    }
    function render(){
        const r=selected(),modes=[];
        if(r){
            info.textContent=r.account+' · '+pdex(r.fee)+' · '+r.status+' · Fields: '+fieldNames(r.fields)+' ('+r.fields+')';
            if(snapshot.info && r.status!=='Erroneous')modes.push(r.status==='FeePaid'?'cancel':'request');
            if(sameAccount(address,r.account))modes.push('fee','fields','account','judge');
            q('[data-registrar-fee]').value=r.fee;
            q('[data-registrar-fields]').value=r.fields;
            q('[data-registrar-address]').value='';
            if(!modes.length)info.textContent+=snapshot.info?' · Contact this registrar.':' · Save an identity first.';
        }else info.textContent='No registrars available.';
        options(action,modes.map(k=>[k,labels[k]]));fields();
    }
    reg.onchange=render;action.onchange=fields;
    const changed=event=>{
        if(event.target.closest('[data-judgement-confirm],[data-identity-links]'))return;
        invalidate();estimate();
    };
    root.addEventListener('input',changed);
    estimate();render();
    button.onclick=async()=>{
        if(signingIn(button))return;
        invalidate();
        const token=version,request={index:Number(reg.value),action:action.value,judgement:decision.value};
        for(const key of ['fee','fields','address'])request[key]=q('[data-registrar-'+key+']').value.trim();
        const valid=()=>current() && version===token;
        active=new AbortController();
        const signal=active.signal;
        try{await reviewAttempt(button,async(reading,sending,mine)=>{
            attempt=mine;
            if(!valid())stale();
            const {model}=await withinTime(prepareJudgement(api,address,request),PAYOUT_CHECK_MS);
            if(!mine.wanted())return;
            if(!valid() || JSON.stringify(model.registrar)!==JSON.stringify(selected()))stale();
            mine.wallet();
            const signer=await getSigner(mine.wanted);
            if(!valid() || !mine.wanted())return;
            mine.review();
            const result=await submitReviewedCall({getContext,signer:mine.gate(signer),signal,callHex:model.hex,origin:{kind:'direct',judgement:request},
                confirm:reading((review,options)=>{
                    if(!valid() || JSON.stringify(review.judgement)!==JSON.stringify(model))stale();
                    return confirmCallReview(q('[data-judgement-confirm]'),review,options);
                }),show:sending(m=>{if(valid())showTxResult(status,m);})});
            if(valid() && result.error)showTxResult(status,result.end,result.error);
        },{say:text=>showTxResult(status,'note',text),cancel:invalidate});}catch(e){if(token===version)showTxResult(status,e.timedOut?'note':null,e.timedOut?CHECK_LATE_TEXT:e.message);}
    };
    function save(){
        if(!current())stale();
        const input=values();
        if(!identityKeys.some(k=>input[k].trim()) && !input.additional.length && !input.pgpFingerprint)throw new Error('Fill at least one identity field.');
        if(input.web && input.web!==snapshot.inputs.web && !/^https?:\/\//i.test(input.web))throw new Error('Website should start with http:// or https://');
        if(input.email && input.email!==snapshot.inputs.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email))throw new Error('Check your email address.');
        const reviewed=encodeIdentity(api,snapshot,input);
        const unchanged=()=>current() && JSON.stringify(values())===JSON.stringify(input);
        const buildTx=async network=>{
            if(network!==api || !unchanged())stale();
            const fresh=await readIdentity(api,address);
            if(fresh.info?.toHex()!==snapshot.info?.toHex() || fresh.deposit!==snapshot.deposit ||
                JSON.stringify(fresh.registrars)!==JSON.stringify(snapshot.registrars))stale();
            const update=encodeIdentity(api,fresh,input);
            if(update.hex!==reviewed.hex || update.deposit!==reviewed.deposit)stale();
            const delta=BigInt(update.deposit)-BigInt(snapshot.deposit);
            await checkIdentityBalance(api,address,update.tx,delta>0n?delta:0n);
            if(!unchanged())stale();
            return update.tx;
        };
        return {display:input.display || null,buildTx,revision:start.revision,
            beforeBroadcast:async signed=>{
                const tx=await buildTx(api);
                if(signed.method.toHex()!==tx.method.toHex())stale();
            }};
    }
    const host=q('[data-identity-links]');
    const links=host && mountLinks(host,{getContext,getSigner,current});
    const destroy=()=>{links?.destroy();live=false;observer.disconnect();invalidate();root.removeEventListener('input',changed);};
    const observer=new doc.defaultView.MutationObserver(()=>{if(root.style.display==='none')destroy();});
    observer.observe(root,{attributes:true,attributeFilter:['style']});
    return {save,estimate,destroy,hasIdentity:!!snapshot.info,hasParent:!!parent?.isSome};
}
