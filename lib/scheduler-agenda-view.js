import {agendaPage,dispatchResults} from './scheduler-agenda.js';
import {inspectPreimage} from './preimage-directory.js';

const duration=ms=>ms>=3600000?(ms/3600000).toFixed(1)+' h':Math.max(1,Math.ceil(ms/60000))+' min';
export function mountAgenda(root,{getApi,watch}){
    const doc=root.ownerDocument;
    root.innerHTML=`<details class="preimage-page" data-agenda><summary>Scheduled calls</summary>
        <p data-agenda-time></p>
        <form>
            <label class="scale-field">Block number<input data-agenda-number inputmode="numeric" data-input-kind="integer"></label>
            <div class="scale-actions">
                <button type="submit" class="ui-action" data-agenda-lookup>Look up block</button>
                <button type="button" class="ui-action" data-agenda-reset>All scheduled calls</button>
            </div>
        </form>
        <p role="status" data-agenda-status></p><div data-agenda-rows></div>
        <div class="scale-actions">
            <button type="button" class="ui-action" data-agenda-prev hidden>Previous</button>
            <button type="button" class="ui-action" data-agenda-next hidden>Next</button>
        </div>
    </details>`;
    const panel=root.querySelector('details'),q=k=>root.querySelector('[data-agenda-'+k+']');
    const field=q('number'),status=q('status'),rows=q('rows');
    const node=(tag,text)=>{
        const el=doc.createElement(tag);el.textContent=text;return el;
    };
    const link=(label,path)=>{
        const a=node('a',label);a.href=path;a.className='item-link';return a;
    };
    let revision=0,history=[],disposed=false;
    function reset(){
        revision++;rows.replaceChildren();status.textContent=q('time').textContent='';
        q('prev').hidden=q('next').hidden=true;
    }
    function identity(card,row){
        if(row.referendum!=null)card.append(link('Referendum #'+row.referendum,'/democracy/referendum/'+row.referendum));
        if(row.name)card.append(node('p','Name '+row.name));
    }
    function display(row,api,page,current){
        const card=node('details','');
        const title=row.call||(row.hash?'Preimage':'Unknown call');
        card.append(node('summary','#'+row.block+' · Task '+row.index+' · '+title));
        identity(card,row);
        card.append(node('p','Origin '+row.origin+' · Priority '+row.priority));
        if(row.periodic)card.append(node('p','Every '+row.periodic[0]+' blocks · '+row.periodic[1]+' repeats'));
        if(row.retry)card.append(node('p','Retries remaining '+row.retry.remaining+' of '+row.retry.total+' · Every '+row.retry.period+' blocks'));
        if(row.hex)card.append(node('pre',[JSON.stringify(row.args,null,2),row.hex].filter(Boolean).join('\n')));
        if(row.hash){
            card.append(link('Preimage '+row.hash,'/preimages?hash='+row.hash));
            if(row.length!=null)card.append(node('p',row.length+' bytes'));
            const decode=node('button','Decode preimage'),info=node('pre','');
            decode.type='button';decode.className='ui-action';
            decode.onclick=async()=>{
                decode.disabled=true;info.textContent='Loading…';
                try{
                    const result=await inspectPreimage(api,row.hash,page.hash);
                    if(!current())return;
                    info.textContent=result.call?JSON.stringify(result.call,null,2):'Preimage '+result.state+'.';
                }catch{if(current())info.textContent='Could not verify this preimage.';}
                finally{if(current())decode.disabled=false;}
            };
            card.append(decode,info);
        }
        rows.append(card);
    }
    async function load(options={},stack=[]){
        reset();
        const token=revision,current=()=>!disposed&&panel.open&&token===revision&&root.isConnected;
        if(!current())return;
        try{
            const block=options.block;
            if(block!=null&&(!/^(0|[1-9]\d{0,9})$/.test(block)||Number(block)>4294967295))throw new Error('Enter a valid block number.');
            status.textContent='Loading…';
            const api=await getApi();
            if(!current())return;
            const page=await agendaPage(api,options);
            if(!current())return;
            const {sessionMs,eraMs,election}=page.deadlines;
            q('time').textContent=[sessionMs!=null?'Session estimate '+duration(sessionMs):'',
                eraMs!=null?'Era estimate '+duration(eraMs):'',election?'Election at block '+election:''].filter(Boolean).join(' · ');
            const currentOptions={...options,hash:page.hash};
            history=stack;
            q('prev').hidden=!history.length;q('next').hidden=!page.next;
            q('prev').onclick=()=>load(history.at(-1),history.slice(0,-1));
            q('next').onclick=()=>load(page.next,[...history,currentOptions]);
            status.textContent='Finalized at #'+page.now;
            if(block!=null&&Number(block)<=page.now){
                const result=await dispatchResults(api,block);
                if(!current())return;
                for(const row of result){
                    const card=node('article','');card.dataset.dispatch='';
                    card.append(node('strong','#'+row.block+' · Task '+row.index+' · '+row.result));
                    identity(card,row);rows.append(card);
                }
                if(!result.length)rows.append(node('p','No scheduler results in this block.'));
            }
            for(const row of page.rows)display(row,api,page,current);
            if(!rows.childElementCount)rows.append(node('p',page.next?'No calls on this page.':'No scheduled calls.'));
        }catch(e){if(current())status.textContent=e.message;}
    }
    const start=()=>{field.value='';void load();};
    panel.ontoggle=start;q('reset').onclick=start;field.oninput=reset;
    root.querySelector('form').onsubmit=e=>{e.preventDefault();void load({block:field.value.trim()});};
    const stop=watch?.(start);
    return {destroy(){disposed=true;stop?.();reset();root.replaceChildren();}};
}
