import {parseWorkspace,workspaceFile,readStorage} from './storage-workspace.js';

const storageKey='pdex.storage.queries.v1';
export function mountStorage(root,{storage,getApi,getSpec,watch,error=()=>null,schedule=setTimeout,cancel=clearTimeout}) {
    const doc=root.ownerDocument;
    function node(tag,text,cls) {
        const element=doc.createElement(tag);
        if (text!=null) element.textContent=text;
        if (cls) element.className=cls;
        return element;
    }
    function button(label,key,click,cls='validate-secondary') {
        const b=node('button',label,cls);
        b.type='button';b.dataset[key]='';b.onclick=click;return b;
    }
    root.innerHTML=`<div class="scale-actions">
        <button type="button" class="validate-secondary" data-pin-query>Pin query</button>
        <button type="button" class="validate-secondary" data-pin-map>Pin map</button>
    </div>
    <details><summary>Raw key and workspace</summary>
        <label class="scale-field">Storage key (hex)<input data-raw-key data-input-kind="text" autocomplete="off" spellcheck="false"></label>
        <label><input type="checkbox" data-decode> Decode as selected item</label>
        <button type="button" class="validate-secondary" data-pin-raw>Pin raw key</button>
        <label class="scale-field">Public queries (JSON)<textarea rows="4" data-file data-input-kind="text" spellcheck="false"></textarea></label>
        <div class="scale-actions">
            <button class="validate-secondary" type="button" data-export>Export</button>
            <button class="validate-secondary" type="button" data-import>Import</button>
        </div>
    </details><p class="ui-caption" role="status">Pins are saved on this browser.</p><div data-pins></div>`;
    const q=s=>root.querySelector(s),message=q('[role=status]'),list=q('[data-pins]');
    const pins=[];
    let closed=false;
    function persist() {
        try {
            if (!pins.length) storage.removeItem(storageKey);
            else storage.setItem(storageKey,workspaceFile(pins.map(p=>p.spec)));
            message.textContent=pins.length?'Saved on this browser.':'No pinned queries.';
        } catch {message.textContent='Storage unavailable. Changes are temporary.';}
    }
    function add(spec,run) {
        const el=node('article',null,'cs-panel glass'),label=node('label','Label','scale-field');
        el.dataset.pin='';
        const title=spec.mode==='raw'?spec.key:spec.pallet+'.'+spec.item+'('+spec.args.join(', ')+')';
        const input=node('input');
        input.dataset.label='';input.dataset.inputKind='text';input.maxLength=80;
        input.value=spec.label;input.placeholder='Optional';
        input.onchange=()=>{spec.label=input.value.trim();persist();};
        label.append(input);
        const status=node('p',spec.at?'At '+spec.at:'Refresh to read finalized state','ui-caption');
        status.setAttribute('role','status');
        const controls=node('div',null,'scale-actions'),results=node('div'),pager=node('div',null,'scale-actions');
        el.append(node('h3',title),label,controls,status,results,pager);
        let serial=0,timer=null,live=false;
        const cursors=[null];
        function stop() {
            serial++;
            if (timer!==null) cancel(timer);
            timer=null;
        }
        const poll=button('Poll every 30s','poll',()=>{
            live=!live;
            poll.textContent=live?'Stop polling':'Poll every 30s';
            if (live) load();
            else {stop();status.textContent='Polling stopped.';}
        });
        async function load(index=0,block) {
            stop();
            const token=serial;
            const api=getApi();
            const current=()=>!closed && token===serial && list.contains(el);
            results.replaceChildren();pager.replaceChildren();
            status.textContent='Reading…';
            try {
                const problem=error();
                if (problem) throw new Error(problem);
                const data=await readStorage(api,spec,{block,cursor:cursors[index]});
                if (!current()) return;
                if (api!==getApi() || api.isConnected===false || error()) throw new Error('Connection changed. Refresh.');
                status.textContent='Block '+data.block;
                if (data.prefix) results.append(node('p','Prefix '+data.prefix));
                if (!data.rows.length) results.append(node('p','No entries.'));
                for (const row of data.rows) {
                    const text=row.missing?'No stored value':row.truncated?'Truncated to 64 KiB.':row.error ||
                        (row.decoded===null ? row.hex : JSON.stringify(row.decoded,null,2));
                    results.append(node('pre',text));
                    const details=node('details');
                    details.append(node('summary','Key and bytes'),node('pre',row.key+'\n'+(row.hex||'')));
                    results.append(details);
                }
                if (index) pager.append(button('Previous','previous',()=>load(index-1,data.block)));
                if (data.next) {
                    cursors[index+1]=data.next;
                    pager.append(button('Next','next',()=>load(index+1,data.block)));
                }
            } catch(e) {if (current()) status.textContent=e.message || 'Read failed. Refresh.';}
            finally {
                if (current() && live && api?.isConnected!==false && !error()) timer=schedule(()=>load(),30000);
            }
        }
        const pin={spec,stop,changed:()=>{
            stop();results.replaceChildren();pager.replaceChildren();
            const api=getApi();
            status.textContent=error() || (!api || api.isConnected===false?'Offline. Reconnect to refresh.':'Connection changed. Refresh.');
            if (live && api && api.isConnected!==false && !error()) load();
        }};
        controls.append(button('Refresh','refresh',()=>load(),'ui-action'));
        if (!spec.at && spec.mode!=='map') controls.append(poll);
        controls.append(button('Remove','remove',()=>{
            stop();el.remove();pins.splice(pins.indexOf(pin),1);persist();
            q('[data-pin-query]').focus();
        }));
        list.append(el);pins.push(pin);
        if (run) { input.focus();load(); }
    }
    function insert(rows,run=false) {
        const file=workspaceFile([...pins.map(pin=>pin.spec),...rows]);
        for (const spec of parseWorkspace(file).slice(pins.length)) add(spec,run);
        persist();
    }
    function handle(fn) {
        return ()=>{try {fn();} catch(e){message.textContent=e instanceof SyntaxError?'Check the workspace JSON.':e.message;}};
    }
    for (const mode of ['query','map','raw']) q('[data-pin-'+mode+']').onclick=handle(()=>{
        const spec={...getSpec(),mode};
        if (mode==='raw') {spec.key=q('[data-raw-key]').value.trim();spec.decode=q('[data-decode]').checked;}
        if (mode==='map') while (spec.args.length && !spec.args.at(-1)) spec.args.pop();
        insert([spec],true);
    });
    q('[data-export]').onclick=handle(()=>{
        const file=q('[data-file]');file.value=workspaceFile(pins.map(p=>p.spec));file.focus();file.select();
    });
    q('[data-import]').onclick=handle(()=>insert(parseWorkspace(q('[data-file]').value)));
    try {
        const raw=storage.getItem(storageKey);
        if (raw) for (const spec of parseWorkspace(raw)) add(spec,false);
    } catch { message.textContent='Saved queries unavailable.'; }
    const unsubscribe=watch?.(()=>pins.forEach(p=>p.changed()));
    return {destroy(){closed=true;unsubscribe?.();for(const p of pins)p.stop();root.replaceChildren();}};
}
export function storageBindings(root,getApi,gate) {
    const field=id=>root.querySelector('#cs-'+id).value;
    return {
        storage:{getItem:k=>localStorage.getItem(k),setItem:(k,v)=>localStorage.setItem(k,v),removeItem:k=>localStorage.removeItem(k)},
        getApi,error:gate.error,
        watch(handler) {
            let api;
            const follow=()=>{
                const current=getApi();
                if (current!==api) {
                    api?.off?.('connected',handler);
                    api=current;
                    api?.on?.('connected',handler);
                }
            };
            follow();
            const stop=gate.subscribe(()=>{follow();handler();});
            return ()=>{stop();api?.off?.('connected',handler);};
        },
        getSpec:()=>({pallet:field('pallet'),item:field('item'),at:field('at').trim(),
            args:Array.from(root.querySelectorAll('.cs-key'),el=>el.value.trim())})
    };
}
