import {stringCamelCase} from '@polkadot/util';
import {scaleCalls} from './scale-params.js';
import {dispatchState} from './runtime-dispatch.js';

const sections=['AssetConversion','PoolAssets','Ismp','IsmpGrandpa','IsmpParams','HyperFungibleToken',
    'SafeMode','TxPause','MultiBlockMigrations','Mixnet','Beefy'];
export function customCatalog(registry){
    const lookup=registry.lookup;
    const type=id=>lookup.getTypeDef(id).type;
    const fields=list=>list.map(f=>f.name+' · '+type(f.type)).join('\n');
    const calls=scaleCalls(registry);
    return sections.flatMap(name=>{
        const pallet=registry.metadata.pallets.find(p=>String(p.name)===name);
        if(!pallet)return [];
        const section=stringCamelCase(name);
        const storage=pallet.storage.isNone?[]:pallet.storage.unwrap().items.map(item=>{
            const key=String(item.name),t=item.type;
            return {name:key,fields:t.isPlain?type(t.asPlain):type(t.asMap.key)+' → '+type(t.asMap.value),
                href:'/chain-state?'+new URLSearchParams({pallet:section,item:stringCamelCase(key)})};
        });
        const events=pallet.events.isNone?[]:lookup.getSiType(pallet.events.unwrap().type).def.asVariant.variants.map(v=>{
            const args=v.fields.map((f,i)=>({name:f.name.isSome?String(f.name.unwrap()):String(i),type:Number(f.type)}));
            return {name:String(v.name),fields:fields(args),keys:args.map(f=>f.name)};
        });
        return [{name,section,storage,events,calls:calls.filter(c=>c.pallet===name)
            .map(c=>({name:c.method,index:c.index,fields:fields(c.fields)}))}];
    });
}

// Metadata supplies layouts only. Origin hints are scoped to the audited spec.
export function describeOrigin(p,m,spec){
    if(Number(spec)!==394)return 'Origin unverified';
    if(p==='PoolAssets'){
        if(m==='create')return 'Asset conversion account only';
        if(m.startsWith('force_'))return 'Root';
        return 'Signed · asset role checks apply';
    }
    if(p==='SafeMode'){
        if(['enter','extend'].includes(m))return 'Public entry disabled';
        if(m==='release_deposit')return 'Signed · release conditions apply';
        return 'Root';
    }
    if(p==='Ismp'&&m==='handle_unsigned')return 'Unsigned · runtime validation required';
    if(p==='HyperFungibleToken'&&m==='send'||p==='Ismp'&&m==='fund_message'||p==='AssetConversion')return 'Signed';
    if(['TxPause','MultiBlockMigrations','IsmpGrandpa','IsmpParams','HyperFungibleToken','Ismp'].includes(p))return 'Root';
    if(p==='Mixnet'||p==='Beefy'&&m.endsWith('_unsigned'))return 'Unsigned · runtime validation required';
    if(p==='Beefy'&&m==='set_new_genesis')return 'Root';
    if(p==='Beefy')return 'Signed · proof required';
    return 'Origin unverified';
}

export function eventRows(registry,records,pallet,event){
    const group=customCatalog(registry).find(p=>p.name===pallet);
    const variant=group?.events.find(v=>v.name===event);
    if(!variant)throw new Error('Event unavailable in this block.');
    return records.filter(r=>r.event.section===group.section&&r.event.method===event).map(({event:{data}})=>{
        if(data.length!==variant.keys.length)throw new Error('Event fields changed.');
        return Object.fromEntries(variant.keys.map((name,i)=>[name,typeof data[i]?.toBigInt==='function'?data[i].toString():data[i]?.toJSON?data[i].toJSON():data[i]]));
    });
}

export function mountRuntimeTools(root,{getApi,editor,watch}){
    root.innerHTML=`<details class="preimage-page" data-tools-panel>
        <summary>Polkadex pallets</summary>
        <label class="scale-field">Runtime pallet<select data-tools-pallet></select></label>
        <p data-tools-hint></p>
        <label class="scale-field">Runtime call<select data-tools-call></select></label>
        <p data-tools-origin></p>
        <button type="button" class="ui-action" data-tools-compose>Open in composer</button>
        <details><summary>Call fields</summary><pre data-tools-fields></pre></details>
        <details><summary>Storage</summary><div data-tools-storage></div></details>
        <label class="scale-field">Runtime event<select data-tools-event></select></label>
        <details><summary>Event fields</summary><pre data-tools-schema></pre></details>
        <button type="button" class="ui-action" data-tools-read>Check latest finalized block</button>
        <p role="status" data-tools-status></p><pre data-tools-rows></pre>
    </details>`;
    const doc=root.ownerDocument,el=k=>root.querySelector('[data-tools-'+k+']');
    const panel=el('panel'),pallet=el('pallet'),method=el('call'),event=el('event'),read=el('read');
    const compose=el('compose'),status=el('status'),rows=el('rows');
    let api,catalog=[],rev=0,closed=false;
    const selected=()=>catalog.find(v=>v.name===pallet.value);
    function reset(){
        rev++;status.textContent=rows.textContent='';read.disabled=!selected();
    }
    function options(select,list){
        select.replaceChildren();
        for(const {name} of list){
            const opt=doc.createElement('option');opt.value=opt.textContent=name;select.append(opt);
        }
        select.disabled=!list.length;
    }
    function details(){
        reset();
        const p=selected(),call=p?.calls.find(x=>x.name===method.value);
        compose.disabled=!call;
        el('origin').textContent=call?describeOrigin(p.name,call.name,api.runtimeVersion.specVersion)+' · encoding only here':'';
        el('fields').textContent=call?.fields||'No arguments';
        el('schema').textContent=p?.events.find(v=>v.name===event.value)?.fields||'No fields';
    }
    function choose(){
        const p=selected(),hint=el('hint'),storage=el('storage');
        hint.replaceChildren();storage.replaceChildren();
        options(method,p?.calls||[]);options(event,p?.events||[]);
        event.parentElement.hidden=!p?.events.length;
        el('schema').parentElement.hidden=!p?.events.length;
        if(p){
            const bridge=/^Ismp|^HyperFungibleToken/.test(p.name);
            const pool=['AssetConversion','PoolAssets'].includes(p.name);
            if(bridge||pool){
                const link=doc.createElement('a');link.className='item-link';
                link.href='https://swap.polkadex.ee/'+(p.name==='PoolAssets'?'#/pool':'');
                link.textContent=bridge?'Bridge in Polkapool':p.name==='PoolAssets'?'Pools in Polkapool':'Swap in Polkapool';
                hint.append(bridge?'Raw units. Source events do not prove destination settlement. ':'Raw token units. ',link);
            }
            for(const item of p.storage){
                const a=doc.createElement('a');a.href=item.href;a.className='item-link';a.textContent=item.name;
                const line=doc.createElement('p');line.append(a,' · '+item.fields);storage.append(line);
            }
        }
        details();
    }
    function load(){
        reset();catalog=[];api=null;
        if(panel.open){
            try{api=getApi();if(api)catalog=customCatalog(api.registry);}catch{api=null;}
        }
        options(pallet,catalog);choose();
        if(panel.open&&!catalog.length)status.textContent='Verified runtime unavailable.';
    }
    panel.ontoggle=load;pallet.onchange=choose;method.onchange=event.onchange=details;
    compose.onclick=()=>{
        if(!api||api!==getApi()){load();return;}
        if(!editor.restore({pallet:pallet.value,method:method.value})){status.textContent='Reload the runtime.';return;}
        editor.focus?.();
    };
    read.onclick=async()=>{
        reset();
        const p=selected(),name=method.value,variant=event.value,client=api,id=rev;
        const stale=()=>closed||id!==rev||client!==getApi();
        if(!p||!client||stale())return;
        read.disabled=true;status.textContent='Reading…';
        try{
            const hash=await client.rpc.chain.getFinalizedHead();
            if(stale())return;
            const [at,head]=await Promise.all([client.at(hash),client.rpc.chain.getHeader(hash)]);
            if(stale())return;
            const [state,records]=await Promise.all([dispatchState(at.query,head.number,[[p.name,name]]),
                variant?at.query.system.events():[]]);
            if(stale())return;
            const values=variant?eventRows(at.registry,records,p.name,variant):[];
            const flags=[state.migration?'Migration in progress':'',state.safe?'Safe mode through #'+state.until:'',
                state.paused.length?'Call paused':''].filter(Boolean);
            status.textContent=['#'+head.number,...flags,variant?values.length+' matching events':'No event variants'].join(' · ');
            if(values.length){
                const text=JSON.stringify(values,null,2);
                rows.textContent=text.length<=65536?text:'Result too large. Inspect block #'+head.number+'.';
            }
        }catch{if(!stale())status.textContent='Block or runtime unavailable. Try again.';}
        finally{if(!stale())read.disabled=false;}
    };
    const off=watch?.(load);
    return ()=>{if(closed)return;closed=true;panel.ontoggle=null;off?.();root.replaceChildren();};
}
