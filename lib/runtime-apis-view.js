import {runtimeCatalog,runRuntimeQuery,queryLink,loadQuery} from './runtime-apis.js';
import {mountScaleFields} from './scale-params-view.js';
import {scaleType} from './scale-params.js';

const key='pdex.runtime-query.v1';
export function mountRuntimeApis(root,{getApi,write,watch}) {
    const doc=root.ownerDocument,win=doc.defaultView;
    root.innerHTML=`<details><summary>Runtime APIs</summary>
        <label class="scale-field">Block number or hash<input data-api-block data-input-kind="text" placeholder="Latest finalized" autocomplete="off"></label>
        <div class="scale-actions">
            <button class="ui-action" type="button" data-api-load>Load APIs</button>
            <button class="ui-action" type="button" data-api-restore>Restore query</button>
        </div>
        <p class="scale-hint" data-api-snapshot></p>
        <div data-api-form hidden>
            <label class="scale-field">Runtime API<select data-api-group></select></label>
            <label class="scale-field">API method<select data-api-method></select></label>
            <p class="scale-hint" data-api-docs></p>
            <div data-api-fields></div>
            <div class="scale-actions">
                <button class="ui-action" type="button" data-api-run>Run query</button>
                <button class="ui-action" type="button" data-api-save>Save in tab</button>
                <button class="ui-action" type="button" data-api-share>Copy query link</button>
            </div>
            <p class="scale-hint">Links include the block and all inputs.</p>
        </div>
        <p role="status" data-api-status></p><div data-api-output class="call-review"></div>
    </details>`;
    const q=s=>root.querySelector(s),panel=q('details'),at=q('[data-api-block]'),form=q('[data-api-form]');
    const group=q('[data-api-group]'),method=q('[data-api-method]'),fields=q('[data-api-fields]');
    const status=q('[data-api-status]'),snapshot=q('[data-api-snapshot]'),output=q('[data-api-output]');
    const run=q('[data-api-run]'),save=q('[data-api-save]'),share=q('[data-api-share]');
    let generation=0,catalog,editor,loading=false,connecting=false;
    const fresh=token=>generation===token && root.isConnected;
    function clear() {
        generation++;
        status.textContent='';
        output.replaceChildren();
        run.disabled=!editor;
    }
    function reset() {
        editor?.destroy();editor=null;catalog=null;loading=connecting=false;
        form.hidden=true;snapshot.textContent='';clear();
    }
    function options(el,rows) {
        el.replaceChildren(...rows.map(row=>{
            const option=doc.createElement('option');
            option.value=row.name;option.textContent=row.name;return option;
        }));
    }
    const selected=()=>catalog.apis.find(a=>a.name===group.value);
    function render(values) {
        editor?.destroy();editor=null;clear();
        const api=selected(),item=api.methods.find(m=>m.name===method.value);
        share.disabled=save.disabled=true;
        try {
            q('[data-api-docs]').textContent=[api.docs,item.docs,'Returns '+scaleType(catalog.registry,item.output).label].filter(Boolean).join(' · ');
            if (item.error) throw new Error(item.error);
            editor=mountScaleFields(fields,{registry:catalog.registry,fields:item.fields,value:values,onChange:clear});
            run.disabled=share.disabled=save.disabled=false;
        } catch(e) { status.textContent=e.message; }
    }
    function methods(saved) {
        options(method,selected().methods);
        if (saved) method.value=saved.method;
        render(saved?.values);
    }
    async function load(saved) {
        reset();loading=connecting=true;
        const token=generation;
        status.textContent='Reading metadata…';
        try {
            const api=await getApi();
            if (!fresh(token)) return;
            connecting=false;
            const data=await runtimeCatalog(api,at.value.trim());
            if (!fresh(token)) return;
            if (saved) queryLink(data,saved); // validate before mounting external values
            catalog=data;
            snapshot.textContent='Spec '+data.spec+' · '+data.block;
            options(group,data.apis);
            group.value=saved?.api ?? data.apis.find(a=>a.methods.some(m=>!m.error))?.name ?? data.apis[0].name;
            form.hidden=false;
            methods(saved);
        } catch(e) { if (fresh(token)) status.textContent=e.message; }
        finally { if (fresh(token) || catalog) loading=connecting=false; }
    }
    function restore(link) {
        reset();
        try {
            const saved=loadQuery(link);
            at.value=saved.at;
            void load(saved);
        } catch(e) { status.textContent=e.message; }
    }
    function query() {
        return {at:catalog.block,api:group.value,method:method.value,values:editor.value()};
    }
    panel.ontoggle=()=>{if (panel.open && !catalog && !loading && !status.textContent) void load();};
    at.oninput=reset;
    q('[data-api-load]').onclick=()=>load();
    group.onchange=()=>methods();
    method.onchange=()=>render();
    run.onclick=async()=>{
        clear();
        const token=generation;
        run.disabled=true;
        status.textContent='Querying…';
        try {
            const result=await runRuntimeQuery(catalog,query());
            if (!fresh(token)) return;
            status.textContent=result.type;
            const value=doc.createElement('pre'),raw=doc.createElement('details'),label=doc.createElement('summary'),hex=doc.createElement('pre');
            value.textContent=JSON.stringify(result.value,null,2);
            label.textContent='SCALE bytes';hex.textContent=result.hex;
            raw.append(label,hex);output.append(value,raw);
        } catch(e) {
            if (!fresh(token)) return;
            status.textContent=e.message;
            if (e.errors) editor.showErrors(e.errors);
        } finally { if (fresh(token)) run.disabled=false; }
    };
    save.onclick=()=>{
        try {win.sessionStorage.setItem(key,queryLink(catalog,query()));status.textContent='Saved in this tab.';}
        catch(e) {status.textContent=e.message;}
    };
    q('[data-api-restore]').onclick=()=>{
        try {
            const link=win.sessionStorage.getItem(key);
            if (link) restore(link);
            else status.textContent='No query saved in this tab.';
        } catch {status.textContent='Tab storage unavailable.';}
    };
    share.onclick=async()=>{
        const token=generation;
        try {
            const url=win.location.origin+'/runtime'+queryLink(catalog,query());
            await (write?write(url):win.navigator.clipboard.writeText(url));
            if (fresh(token)) status.textContent='Link copied.';
        } catch(e) { if(fresh(token)) status.textContent=e.message; }
    };
    const stop=watch?.(()=>{if (!connecting) reset();});
    if (win.location.hash.startsWith('#api=')) {
        panel.open=true;restore(win.location.hash);
        panel.scrollIntoView?.();
    }
    return ()=>{stop?.();reset();root.replaceChildren();};
}
