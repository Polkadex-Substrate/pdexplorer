import {snippetRead} from './playground-bridge.js';
import {shareCall} from './composer-draft.js';

const examples=new Map([
    ['Storage','console.log(await api.query("system", "number"));'],
    ['Constant','console.log(await api.constant("balances", "existentialDeposit"));'],
    ['Runtime version','const version = await api.runtime("core", "version");\nconsole.log(version.specVersion);'],
    ['Extrinsic draft','const hex = await api.encode("System", "remark", {\n  remark: {mode: "text", value: "Hello"}\n});\nconsole.log(hex);'],
    ['Finalized heads','console.log(await api.heads(2));']
]);
const key='pdexplorer:js:v1';
const valid=item=>Array.isArray(item)&&item.length===2&&typeof item[0]==='string'&&item[0].length>0&&item[0].length<=48&&
    typeof item[1]==='string'&&item[1].length<=16384;
function startWorker(){return new Worker(new URL('./playground-worker.js',import.meta.url),{type:'module'});}
export function mountPlayground(root,{getApi,getRuntime,watch,openDraft,create=startWorker}){
    const doc=root.ownerDocument,win=doc.defaultView;
    root.innerHTML=`<details class="preimage-page" data-play-panel><summary>JavaScript playground</summary>
        <p>Public mainnet reads and unsigned drafts. Keep secrets out of snippets.</p>
        <label class="scale-field">Example or saved snippet<select data-play-examples></select></label>
        <label class="scale-field">JavaScript<textarea data-play-code data-input-kind="code" rows="7" maxlength="16384" spellcheck="false" autocomplete="off"></textarea></label>
        <div class="cs-actions">
            <button class="ui-action" type="button" data-play-run>Run</button>
            <button class="ui-action" type="button" data-play-stop hidden>Stop</button>
        </div>
        <p role="status" data-play-status></p>
        <pre data-play-output style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:18rem;overflow:auto"></pre>
        <button type="button" class="ui-action" data-play-draft hidden>Open unsigned draft</button>
        <details><summary>Save or import</summary>
            <label class="scale-field">Snippet name<input data-play-name data-input-kind="text" maxlength="48" autocomplete="off"></label>
            <button class="ui-action" type="button" data-play-save>Save on device</button>
            <button class="ui-action" type="button" data-play-delete hidden>Delete saved snippet</button>
            <button class="ui-action" type="button" data-play-export>Export JS</button>
            <label class="scale-field">Import JS<input type="file" data-play-file accept=".js,.txt"></label>
        </details>
        <details><summary>API and limits</summary>
            <p>Use await and console.log. Up to 8 calls, 3 heads per subscription, 25 seconds and 40 output lines.</p>
            <p>Query system.number, staking.activeEra or session.currentIndex. Constants include balances.existentialDeposit and staking.bondingDuration. Use core.version for runtime data.</p>
        </details>
    </details>`;
    const el=k=>root.querySelector('[data-play-'+k+']'),choice=el('examples'),source=el('code'),status=el('status');
    const name=el('name'),panel=el('panel'),saved=new Map();
    let revision=0,worker,abort,timer,fragment,disposed=false;
    try{
        const items=JSON.parse(win.localStorage.getItem(key)||'[]');
        if(Array.isArray(items))for(const item of items.slice(0,20))if(valid(item))saved.set(...item);
    }catch{}
    function menu(value){
        choice.replaceChildren();
        for(const [list,prefix] of [[examples,''],[saved,'user:']])for(const title of list.keys()){
            const opt=doc.createElement('option');opt.value=prefix+title;opt.textContent=prefix?'Saved · '+title:title;
            choice.append(opt);
        }
        choice.value=value;el('delete').hidden=!value.startsWith('user:');
    }
    function end(){
        revision++;clearTimeout(timer);worker?.terminate();worker=null;abort?.abort();abort=null;
        el('run').disabled=false;el('stop').hidden=true;
    }
    function reset(message=''){
        end();fragment=null;el('draft').hidden=true;el('output').textContent='';status.textContent=message;
    }
    function select(){
        reset();
        const user=choice.value.startsWith('user:');
        name.value=user?choice.value.slice(5):'';
        source.value=user?saved.get(name.value):examples.get(choice.value);
        el('delete').hidden=!user;
    }
    menu('Storage');select();
    choice.onchange=select;source.oninput=()=>reset();
    function persist(remove){
        const title=remove?choice.value.slice(5):name.value.trim();
        if(!valid([title,source.value])||!source.value.trim()){status.textContent='Enter a name and snippet.';return;}
        const next=new Map(saved);
        if(remove)next.delete(title);else next.set(title,source.value);
        if(next.size>20){status.textContent='Delete a snippet first. Limit 20.';return;}
        try{win.localStorage.setItem(key,JSON.stringify([...next]));}
        catch{status.textContent='Device storage unavailable. Export instead.';return;}
        saved.clear();for(const item of next)saved.set(...item);
        menu(remove?'Storage':'user:'+title);select();status.textContent=remove?'Deleted.':'Saved on this device.';
    }
    el('save').onclick=()=>persist(false);el('delete').onclick=()=>persist(true);
    el('file').onchange=async()=>{
        const file=el('file').files?.[0];el('file').value='';
        if(!file)return;
        reset();const token=revision;
        if(file.size>16384){status.textContent='File too large. Limit 16 KiB.';return;}
        try{
            const text=await file.text();
            if(token!==revision)return;
            name.value='';choice.selectedIndex=-1;el('delete').hidden=true;source.value=text;
            status.textContent='Imported. Review before running.';
        }catch{if(token===revision)status.textContent='Could not read file.';}
    };
    el('export').onclick=()=>{
        const link=doc.createElement('a');
        link.download='snippet.js';link.href=win.URL.createObjectURL(new win.Blob([source.value],{type:'text/plain'}));
        link.click();win.setTimeout(()=>win.URL.revokeObjectURL(link.href),1000);
    };
    el('draft').onclick=()=>{
        if(!fragment)return;
        try{openDraft(fragment);}catch{reset('Runtime changed. Run again.');}
    };
    el('run').onclick=()=>{
        reset();
        const token=revision,api=getApi(),current=()=>!disposed&&token===revision&&panel.open&&root.isConnected;
        abort=new win.AbortController();
        const signal=abort.signal;
        let count=0,draft,reading=false;
        el('run').disabled=true;el('stop').hidden=false;status.textContent='Running…';
        timer=setTimeout(()=>reset('Execution limit reached.'),25000);
        try{
            worker=create();
            worker.onerror=()=>{if(current())reset('Worker unavailable. Try again.');};
            worker.onmessage=async({data})=>{
                if(!current())return;
                if(data.kind==='read'){
                    if(reading||++count>8){reset('Request limit reached.');return;}
                    reading=true;
                    try{
                        if(!api||api!==getApi())throw new Error('Connect to mainnet.');
                        const value=await snippetRead(api,data.args,{signal,draft:hex=>{draft=shareCall(getRuntime(),hex);}});
                        if(current())worker.postMessage({kind:'reply',value});
                    }catch{if(current())worker.postMessage({kind:'reply',error:'Read or encoding unavailable.'});}
                    finally{reading=false;}
                }else if(data.kind==='done'&&!reading&&Array.isArray(data.lines)){
                    end();fragment=draft;el('draft').hidden=!fragment;
                    el('output').textContent=data.lines.slice(0,40).join('\n').slice(0,8232);
                    status.textContent='Finished.';
                }else reset(data.error||'Run failed.');
            };
            worker.postMessage({kind:'run',source:source.value});
        }catch{reset('Worker unavailable. Try again.');}
    };
    el('stop').onclick=()=>reset('Stopped.');
    panel.ontoggle=()=>{if(!panel.open)reset();};
    const off=watch(()=>reset());
    return ()=>{if(disposed)return;disposed=true;panel.ontoggle=null;off();reset();root.replaceChildren();};
}
