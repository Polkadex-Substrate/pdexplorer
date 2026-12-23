import {mountDiagnostics} from './node-diagnostics.js';
import {endpoint,params} from './rpc-direct.js';

function startWorker(){
    return new Worker(new URL('./rpc-direct-worker.js',import.meta.url),{type:'module'});
}
// Live updates are drawn at most this often; the newest one always wins.
const LIVE_MS=250;
export function mountDirectRpc(root,create=startWorker){
    const doc=root.ownerDocument;
    root.innerHTML=`<details class="preimage-page" data-direct-panel>
        <summary>Direct node connection</summary>
        <p>Read only. The node sees your IP and queries. Wallet and explorer data stay separate.</p>
        <label class="scale-field">WebSocket endpoint<input data-direct-url data-input-kind="code" value="wss://rpc.polkadex.ee" autocomplete="off" spellcheck="false"></label>
        <label><input type="checkbox" data-direct-dev> Allow a developer network</label>
        <div class="cs-actions">
            <button class="ui-action" type="button" data-direct-connect>Connect</button>
            <button class="ui-action" type="button" data-direct-close hidden>Disconnect</button>
        </div>
        <div data-direct-network style="overflow-wrap:anywhere"></div>
        <div data-direct-diagnostics></div>
        <div data-direct-controls hidden>
            <label class="scale-field">Node method<select data-direct-method></select></label>
            <div data-direct-fields></div>
            <div class="cs-actions">
                <button class="ui-action" type="button" data-direct-run>Call node</button>
                <button class="ui-action" type="button" data-direct-stop hidden>Stop</button>
            </div>
            <details><summary>Advertised methods</summary><pre data-direct-advertised style="white-space:pre-wrap;overflow-wrap:anywhere"></pre></details>
        </div>
        <p role="status" data-direct-status></p>
        <div data-direct-history></div>
    </details>`;
    const el=k=>root.querySelector('[data-direct-'+k+']');
    const panel=el('panel'),url=el('url'),choice=el('method'),run=el('run'),fields=el('fields');
    const status=el('status'),history=el('history'),connect=el('connect');
    const make=(tag,text)=>{const n=doc.createElement(tag);n.textContent=text;return n;};
    let worker,diagnostics,connectedUrl,methods=[],state='offline',latest,timer;
    function display(next){
        state=next;
        const busy=state==='live'||state==='waiting';
        connect.hidden=state!=='offline';
        el('close').hidden=!connect.hidden;
        el('controls').hidden=!methods.length||connect.hidden;
        choice.disabled=busy;run.disabled=busy;
        el('stop').hidden=!busy;
        for(const field of fields.querySelectorAll('input'))field.disabled=busy;
    }
    function reset(message=''){
        clearTimeout(timer);timer=latest=null;
        diagnostics?.();diagnostics=null;
        const old=worker;worker=null;old?.terminate();
        methods=[];history.replaceChildren();choice.replaceChildren();fields.replaceChildren();
        el('network').replaceChildren();el('advertised').textContent='';
        display('offline');status.textContent=message;
    }
    function change(){
        const m=methods.find(x=>x.name===choice.value);
        fields.replaceChildren();status.textContent='';
        if(!m)return;
        for(const name of m.fields){
            const label=doc.createElement('label');
            label.className='scale-field';
            label.innerHTML=name==='Block number?'||name==='Count'
                ?'<input data-input-kind="integer" inputmode="numeric">'
                :name==='Storage keys'?'<input data-input-kind="code" placeholder="0x…, 0x…">':'<input data-input-kind="hex">';
            const input=label.firstElementChild;
            input.autocomplete='off';input.spellcheck=false;
            label.prepend(name.replace('?',' (optional)'));fields.append(label);
        }
        run.textContent=m.stop?'Subscribe':'Call node';
    }
    function paint(){
        timer=null;
        if(!latest)return;
        const data=latest;latest=null;draw(data);
        timer=setTimeout(paint,LIVE_MS);
    }
    function flush(){
        const data=latest;
        clearTimeout(timer);timer=latest=null;
        if(data)draw(data);
    }
    function receive(data){
        if(data.state==='offline'){reset(data.error||'Disconnected.');return;}
        if(data.state==='live'&&Object.hasOwn(data,'result')){
            latest=data;
            if(!timer)paint();
            return;
        }
        flush();draw(data);
    }
    function draw(data){
        if(data.network){
            methods=data.methods;
            diagnostics=mountDiagnostics(el('diagnostics'),{create,url:connectedUrl,genesis:data.genesis});
            el('network').replaceChildren(make('strong',data.network+' · direct'),make('p',data.genesis));
            el('advertised').textContent=data.advertised.join('\n');
            for(const {name} of methods)choice.append(make('option',name));
            change();
        }
        if(Object.hasOwn(data,'result')){
            const item=make('details',''),result=JSON.stringify(data.result,null,2);
            item.append(make('summary',data.method+' · '+new Date().toLocaleTimeString()));
            const value=make('pre',result.length>16384?result.slice(0,16384)+'… (truncated)':result);
            value.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere';
            item.append(value);
            item.open=data.state!=='live';
            history.prepend(item);
            while(history.children.length>20)history.lastElementChild.remove();
        }
        display(data.state);
        status.textContent=data.rejected?'Read unavailable. Check permissions or try another block.':!methods.length?'No compatible read methods.':data.state==='live'?'Subscribed · up to 4 updates a second':'Connected';
    }
    connect.onclick=()=>{
        reset();
        try{
            const address=endpoint(url.value.trim());connectedUrl=address;
            const client=worker=create();
            client.onmessage=e=>{if(worker===client)receive(e.data);};
            client.onerror=()=>{if(worker===client)reset('Connection unavailable. Reconnect.');};
            connect.textContent='Reconnect';
            display('connecting');status.textContent='Checking genesis…';
            client.postMessage({action:'open',url:address,developer:el('dev').checked});
        }catch(e){reset(e.message);}
    };
    el('url').oninput=el('dev').onchange=()=>reset();
    el('close').onclick=()=>reset('Disconnected.');
    el('stop').onclick=()=>{
        if(!worker)return;
        flush();
        el('stop').hidden=true;status.textContent='Stopping…';
        worker.postMessage({action:'stop'});
    };
    choice.onchange=change;
    run.onclick=()=>{
        if(state!=='ready')return;
        const method=choice.value,values=Array.from(fields.querySelectorAll('input'),v=>v.value);
        try{
            params(method,values);
            worker.postMessage({action:'call',method,values});
            display('waiting');status.textContent='Waiting for node…';
        }catch(e){status.textContent=e.message;}
    };
    panel.ontoggle=()=>{if(!panel.open)reset();};
    let disposed=false;
    return ()=>{if(disposed)return;disposed=true;panel.ontoggle=null;reset();root.replaceChildren();};
}
