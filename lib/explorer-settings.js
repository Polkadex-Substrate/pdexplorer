import {TypeRegistry} from '@polkadot/types';
import {hexToU8a,u8aToHex} from '@polkadot/util';
import {sha256AsU8a} from '@polkadot/util-crypto';
import {deriveExtensionOverrides} from './tx-extensions.js';
import {MAINNET_GENESIS_HASH} from './payout-bot-config.js';
import {PDEX_METADATA_HASH_INPUTS} from './metadata-hash.js';
import {loadCodecs} from './offline-codecs.js';
import {endpoint,params} from './rpc-direct.js';

const digest='5b8017cde655c4fcc64cd63f76ff4e3915e0ae1491327ed34deed467f32b860a';
export async function snapshot(){
    const {default:f}=await import('../test/fixtures/metadata-mainnet-394.json',{with:{type:'json'}});
    const {network,genesisHash,endpoint,fetchedAt,blockNumber,blockHash,specName,specVersion,transactionVersion,metadata}=f;
    const metadataSha256=u8aToHex(sha256AsU8a(hexToU8a(metadata))).slice(2);
    if(metadataSha256!==digest||genesisHash!==MAINNET_GENESIS_HASH||specVersion!==394||transactionVersion!==3)
        throw new Error('Metadata verification failed.');
    const {decimals:tokenDecimals,tokenSymbol,base58Prefix:ss58Format}=PDEX_METADATA_HASH_INPUTS;
    return {network,genesisHash,endpoint,fetchedAt,blockNumber,blockHash,specName,specVersion,transactionVersion,
        tokenDecimals,tokenSymbol,ss58Format,metadataSha256,metadata};
}

export async function updateMetadata({current,sources}){
    const {api,address,revision,source}=current();
    if(!source||!address||!api)throw new Error('Connect an extension on mainnet.');
    const f=await snapshot();
    function verify(){
        const now=current();
        if(now.api!==api||now.source!==source||now.revision!==revision||now.address!==address)
            throw new Error('Wallet changed. Try again.');
        if(api.isConnected===false||api.genesisHash?.toHex()!==f.genesisHash||
            Number(api.runtimeVersion?.specVersion)!==f.specVersion||
            Number(api.runtimeVersion?.transactionVersion)!==f.transactionVersion)
            throw new Error('Mainnet runtime mismatch. Refresh first.');
    }
    verify();
    const raw=await api.rpc.state.getMetadata.raw();
    if(raw!==f.metadata)throw new Error('Metadata changed. Update unavailable.');
    const {registry}=await loadCodecs();
    const {overrides,assetConversionType}=deriveExtensionOverrides(registry);
    if(!assetConversionType)throw new Error('Unsupported metadata.');
    verify();
    const {accounts}=await sources.read(source);
    verify();
    if(!accounts.some(x=>x.address===address))throw new Error('Reconnect the selected account.');
    const provider=sources.metadata(source);
    if(typeof provider?.provide!=='function')throw new Error('Wallet does not support metadata updates.');
    const {genesisHash,specVersion,tokenDecimals,tokenSymbol,ss58Format,metadata:rawMetadata}=f;
    const accepted=await provider.provide({chain:'Polkadex',chainType:'substrate',icon:'polkadex',
        genesisHash,specVersion,tokenDecimals,tokenSymbol,ss58Format,rawMetadata,
        types:{TAssetConversion:assetConversionType},userExtensions:overrides});
    if(accepted!==true)throw new Error('Wallet declined the update.');
    return 'accepted';
}

export function preferences(storage){
    const key='pdex_display_v1';
    const clean=v=>({address:v?.address==='full'?'full':'short',icon:v?.icon==='dots'?'dots':'none',...(v?.language==='es'?{language:'es'}:{})});
    return {
        read(){try{return clean(JSON.parse(storage.getItem(key)));}catch{return clean();}},
        save(value){storage.setItem(key,JSON.stringify(clean(value)));},
        reset(){storage.removeItem(key);}
    };
}
export function paintAccount(root,address,source,pref){
    root.replaceChildren();
    if(!address)return;
    if(pref.icon==='dots'){
        const svg=name=>root.ownerDocument.createElementNS('http://www.w3.org/2000/svg',name);
        const icon=svg('svg'),seed=sha256AsU8a(address);
        icon.setAttribute('aria-hidden','true');icon.setAttribute('width','25');icon.setAttribute('height','25');
        for(let i=0;i<25;i++){
            const dot=svg('circle');
            dot.setAttribute('cx',String(2.5+i%5*5));dot.setAttribute('cy',String(2.5+Math.floor(i/5)*5));
            dot.setAttribute('r',seed[i]%2?'2':'1');dot.setAttribute('fill','currentColor');
            dot.setAttribute('opacity',String(0.35+(seed[i]%4)/5));icon.append(dot);
        }
        root.append(icon,' ');
    }
    const display=pref.address==='full'||address.length<18?address:address.slice(0,8)+'…'+address.slice(-6);
    root.append(display+(source?' ('+source+')':''));
}


const primitive=/^(?:bool|[ui](?:8|16|32|64|128|256)|H256|AccountId32)$/;
const record=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
export function parseOverrides(text){
    const invalid=()=>{throw new Error('Invalid version, types or read definition.');};
    if(typeof text!=='string'||text.length>16384)invalid();
    let cfg;
    try{cfg=JSON.parse(text);}catch{invalid();}
    if(!record(cfg,['version','specVersion','types','rpc'])||cfg.version!==1||
        !Number.isSafeInteger(cfg.specVersion)||cfg.specVersion<1)invalid();
    const {types,rpc}=cfg;
    if(!types||typeof types!=='object'||Array.isArray(types)||Object.keys(types).length>16)invalid();
    for(const [name,def] of Object.entries(types)){
        if(!/^Local[A-Z][A-Za-z0-9]{0,32}$/.test(name))invalid();
        if(typeof def==='string'){
            if(!primitive.test(def))invalid();
        }else{
            if(!def||typeof def!=='object'||Array.isArray(def)||!Object.keys(def).length||Object.keys(def).length>16)invalid();
            for(const [k,v] of Object.entries(def)){
                if(!/^[a-z][a-zA-Z0-9]{0,31}$/.test(k)||k in Object.prototype||k==='prototype'||typeof v!=='string'||!primitive.test(v))invalid();
            }
        }
    }
    if(!record(rpc,['method','params','name','result'])||typeof rpc.name!=='string'||!/^\w{1,48}$/.test(rpc.name)||
        typeof rpc.result!=='string'||!Object.hasOwn(types,rpc.result)||
        !['state_getStorage','state_getStorageHash','chain_getBlockHash'].includes(rpc.method)||
        !Array.isArray(rpc.params)||rpc.params.some(x=>typeof x!=='string'))invalid();
    params(rpc.method,rpc.params);
    return cfg;
}
const directWorker=()=>new Worker(new URL('./rpc-direct-worker.js',import.meta.url),{type:'module'});
export function queryOverride(address,text,show,create=directWorker){
    const {types,specVersion,rpc}=parseOverrides(text);
    const url=endpoint(address),registry=new TypeRegistry();
    registry.register(types);
    const worker=create();
    let active=true,checked=false;
    function stop(){if(active){active=false;worker.terminate();}}
    function finish(value){if(active){stop();show(value);}}
    worker.onerror=()=>finish('Connection unavailable.');
    worker.onmessage=({data})=>{
        if(!active)return;
        if(data.network==='Polkadex mainnet'){
            worker.postMessage({action:'call',method:'state_getRuntimeVersion',values:[]});return;
        }
        if(data.rejected||data.state!=='ready'||!Object.hasOwn(data,'result'))return finish('Read unavailable. Check the endpoint.');
        if(!checked){
            if(data.result?.specVersion!==specVersion)return finish('Runtime version mismatch.');
            checked=true;
            worker.postMessage({action:'call',method:rpc.method,values:rpc.params});return;
        }
        try{
            if(typeof data.result!=='string'||data.result.length>4098||!/^0x(?:[0-9a-f]{2})+$/i.test(data.result))throw Error();
            const value=registry.createType(rpc.result,hexToU8a(data.result));
            if(u8aToHex(value.toU8a())!==data.result.toLowerCase())throw Error();
            finish(rpc.name+' · '+JSON.stringify(value.toJSON()));
        }catch{finish('Result does not match the local type.');}
    };
    worker.postMessage({action:'open',url,developer:false});
    return stop;
}

export function mountSettings(root,{storage,current,sources,refresh}){
    root.innerHTML=`<details class="preimage-page" data-settings-panel>
        <summary>Settings · Polkadex mainnet</summary>
        <label class="scale-field">Call and review language<select data-settings-language>
            <option value="en" lang="en">English</option><option value="es" lang="es">Español</option></select></label>
        <label class="scale-field">Account menu address<select data-settings-address>
            <option value="short">Short</option><option value="full">Full</option></select></label>
        <label class="scale-field">Identicon<select data-settings-icon>
            <option value="none">Off</option><option value="dots">Dots</option></select></label>
        <a class="item-link" data-settings-export download="polkadex-display.json">Export display settings</a>
        <button type="button" class="ui-action" data-settings-reset>Reset display</button>
        <p role="status" data-settings-status></p>
        <details data-settings-meta><summary>Metadata</summary>
            <p data-settings-info></p>
            <a class="item-link" data-settings-snapshot hidden>Download metadata and network JSON</a>
            <button type="button" class="ui-action" data-settings-update disabled>Update connected extension</button>
            <p role="status" data-settings-wallet></p>
        </details>
        <details data-settings-dev><summary>Developer overrides</summary>
            <p>Isolated mainnet read. The node sees your IP and query. Settings stay off the signing path.</p>
            <label class="scale-field">Node endpoint<input data-settings-url data-input-kind="code" value="wss://rpc.polkadex.ee" autocomplete="off"></label>
            <label class="scale-field">Read definition (JSON)<textarea data-settings-json rows="9" data-input-kind="code" spellcheck="false" autocomplete="off" maxlength="16384"></textarea></label>
            <button type="button" class="ui-action" data-settings-run>Run read</button>
            <button type="button" class="ui-action" data-settings-stop hidden>Cancel</button>
            <p role="status" data-settings-result></p>
        </details>
    </details>`;
    const el=k=>root.querySelector('[data-settings-'+k+']');
    const pref=preferences(storage),status=el('status'),meta=el('meta'),button=el('update'),info=el('info');
    const link=el('snapshot'),dev=el('dev'),result=el('result'),editor=el('json'),run=el('run'),stop=el('stop');
    let url,disposed=false,cancel;
    function sync(){
        const v=pref.read();
        el('language').value=v.language||'en';el('address').value=v.address;el('icon').value=v.icon;
        el('export').href='data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(v));
    }
    function save(reset){
        try{
            if(reset)pref.reset();
            else pref.save({language:el('language').value,address:el('address').value,icon:el('icon').value});
            refresh();status.textContent=reset?'Display reset.':'Saved on this device.';
        }catch{status.textContent='Could not save on this device.';}
        sync();
    }
    sync();el('language').onchange=el('address').onchange=el('icon').onchange=()=>save(false);el('reset').onclick=()=>save(true);
    meta.ontoggle=async()=>{
        if(!meta.open||url)return;
        info.textContent='Verifying snapshot…';
        try{
            const data=await snapshot();
            if(disposed||url)return;
            info.textContent='Spec '+data.specVersion+' · block '+data.blockNumber+' · '+data.endpoint+
                ' · PDEX (12 decimals) · SS58 88 · Genesis '+data.genesisHash+' · SHA-256 '+data.metadataSha256;
            url=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}));
            link.href=url;link.download='polkadex-'+data.specVersion+'.json';link.hidden=false;button.disabled=false;
        }catch{info.textContent='Metadata unavailable.';}
    };
    const wallet=el('wallet');
    button.onclick=async()=>{
        button.disabled=true;wallet.textContent='Checking wallet and runtime…';
        try{
            await updateMetadata({sources,current:()=>disposed?{}:current()});
            wallet.textContent='Extension accepted the update.';
        }catch(e){
            wallet.textContent=/^(Connect an extension|Wallet |Reconnect the selected|Metadata |Mainnet runtime|Unsupported metadata)/.test(e.message)?e.message:'Update unavailable or declined.';
        }finally{button.disabled=false;}
    };
    editor.value=JSON.stringify({version:1,specVersion:394,types:{LocalBlock:'H256'},
        rpc:{name:'genesis',method:'chain_getBlockHash',params:['0'],result:'LocalBlock'}},null,2);
    function reset(){cancel?.();cancel=null;result.textContent='';run.disabled=false;stop.hidden=true;}
    editor.oninput=el('url').oninput=stop.onclick=reset;
    dev.ontoggle=()=>{if(!dev.open)reset();};
    const panel=el('panel');
    panel.ontoggle=()=>{if(!panel.open)reset();};
    run.onclick=()=>{
        reset();run.disabled=true;stop.hidden=false;result.textContent='Checking node…';
        try{
            cancel=queryOverride(el('url').value.trim(),editor.value,value=>{reset();result.textContent=value;});
        }catch(e){reset();result.textContent=e.message;}
    };
    return ()=>{
        if(disposed)return;
        disposed=true;panel.ontoggle=meta.ontoggle=dev.ontoggle=null;reset();
        if(url)URL.revokeObjectURL(url);
        root.replaceChildren();
    };
}
