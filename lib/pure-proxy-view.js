import {preparePure,pureDefinition,verifyPure} from './pure-proxy.js';
import {confirmCallReview} from './call-review-view.js';
import {submitReviewedCall} from './reviewed-call-submit.js';
import {clearTxLine,showTxResult} from './sign-wait.js';

const key='pdex.pure.v1';
export function mountPure(root,{getContext,getSigner,writeText,use}){
    const doc=root.ownerDocument,win=doc.defaultView;
    root.innerHTML=`<details data-pure-panel><summary>Pure proxies</summary>
        <div data-pure-fields>
            <label class="scale-field">Creation index<input data-pure-index data-input-kind="integer" inputmode="numeric" value="0"></label>
            <button type="button" class="ui-action" data-pure-review>Review creation</button>
            <details><summary>Import public definition</summary>
                <label class="scale-field">Definition (JSON)<textarea data-pure-json data-input-kind="text" spellcheck="false" rows="3"></textarea></label>
                <button type="button" class="ui-action" data-pure-import>Import</button>
            </details>
            <div data-pure-saved hidden>
                <label class="scale-field">Saved on this device<select data-pure-list></select></label>
                <div class="scale-actions">
                    <button type="button" class="ui-action" data-pure-use>Use in composer</button>
                    <button type="button" class="ui-action" data-pure-export>Copy definition</button>
                    <button type="button" class="ui-action" data-pure-retire>Review retirement</button>
                </div>
            </div>
        </div>
        <p class="ui-caption" role="status" data-pure-status></p><div data-pure-confirm></div>
    </details>`;
    const q=name=>root.querySelector('[data-pure-'+name+']');
    const panel=q('panel'),status=q('status'),list=q('list');
    let revision=0,controller;
    const read=()=>{
        const rows=JSON.parse(win.localStorage.getItem(key)||'[]');
        if(!Array.isArray(rows)||rows.length>100)throw new Error('Check saved definitions.');
        return rows.map(v=>pureDefinition(getContext().api,v));
    };
    function load(selected=list.value){
        if(!getContext()?.api)return;
        const items=read();
        list.replaceChildren();
        for(const item of items){
            const opt=doc.createElement('option');
            opt.value=item.pure;opt.textContent=item.pure;list.append(opt);
        }
        if(items.length)list.selectedIndex=Math.max(0,items.findIndex(v=>v.pure===selected));
        q('saved').hidden=!items.length;
    }
    function store(item,remove=false){
        const rows=read().filter(v=>v.pure!==item.pure);
        if(!remove)rows.unshift(item);
        if(rows.length>100)throw new Error('Local proxy list full.');
        win.localStorage.setItem(key,JSON.stringify(rows));
        load(item.pure);
    }
    function selected(){
        const item=read().find(v=>v.pure===list.value);
        if(!item)throw new Error('Select a saved definition.');
        return item;
    }
    function busy(value){q('review').disabled=q('retire').disabled=value;}
    function reset(){
        revision++;controller?.abort();busy(false);clearTxLine(status);
        try{load();}catch{status.textContent='Saved definitions unavailable. Check device storage.';}
    }
    q('fields').oninput=q('fields').onchange=reset;
    panel.ontoggle=()=>{if(!panel.open)reset();};
    q('import').onclick=()=>{
        reset();
        try{
            const text=q('json').value;
            if(text.length>4096)throw new Error('Definition too large.');
            const d=pureDefinition(getContext().api,JSON.parse(text));
            store(d);q('json').value='';status.textContent='Public definition saved.';
        }catch(e){status.textContent=e instanceof SyntaxError?'Check the definition JSON.':e.message;}
    };
    q('export').onclick=async()=>{
        reset();
        try{await writeText(JSON.stringify(selected(),null,2));status.textContent='Public definition copied.';}
        catch{status.textContent='Could not copy the definition.';}
    };
    q('use').onclick=()=>{
        reset();
        try{use(selected());}
        catch(e){status.textContent=e.message;}
    };
    async function finish(api,model,outcome,live){
        try{
            const created=await verifyPure(api,model,outcome);
            if(!live())return;
            if(created){
                q('json').value=JSON.stringify(created);
                try{
                    store(created);q('json').value='';showTxResult(status,'ok','Created and saved. Copy the definition for backup.');
                }catch{
                    q('json').closest('details').open=true;
                    showTxResult(status,'ok','Created. Copy the public definition below before leaving.');
                }
            }else{
                store(model.definition,true);
                showTxResult(status,'ok','Retired. Access removed.');
            }
        }catch(e){if(live())showTxResult(status,'note','Finalized. Check the proxy records and transaction events.');}
    }
    async function review(action){
        if(q('review').disabled)return;
        reset();
        const start=getContext(),token=revision;
        controller=new win.AbortController();
        const signal=controller.signal;
        const live=()=>token===revision&&root.isConnected&&panel.open&&start.api===getContext().api
            &&start.address===getContext().address&&start.revision===getContext().revision;
        let pending=false;
        busy(true);
        try{
            if(!start.api||!start.address||start.error||start.source==='multisig')throw new Error(start.error||'Connect a signing account.');
            const pure=action==='create'?{action,index:q('index').value.trim()}:{action,definition:selected()};
            status.textContent=action==='create'?'Checking deposit…':'Checking balances and delegates…';
            const built=await preparePure(start.api,start.address,pure);
            if(!live())return;
            const signer=await getSigner();
            if(!live())return;
            const result=await submitReviewedCall({getContext:()=>({...getContext(),revision:JSON.stringify([getContext().revision,revision,live()])}),
                origin:{kind:'direct',pure},callHex:built.model.hexOuter,signer,signal,
                confirm:(model,opts)=>confirmCallReview(q('confirm'),model,opts),
                show:m=>{
                    if(!live())return;
                    pending=['broadcast','sent','inBlock'].includes(m.stage);
                    busy(pending||m.stage==='signing');
                    showTxResult(status,m);
                    if(m.execution?.finalized&&m.execution.executed)void finish(start.api,built.model,m.execution,live);
                }});
            if(live()&&result.error)showTxResult(status,result.end,result.error);
        }catch(e){if(live())showTxResult(status,null,e.message);}
        finally{if(live()&&!pending)busy(false);}
    }
    q('review').onclick=()=>review('create');
    q('retire').onclick=()=>review('retire');
    reset();
    return {reset};
}
