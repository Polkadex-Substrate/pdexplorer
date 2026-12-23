import {TypeRegistry} from '@polkadot/types';
import {MAINNET_GENESIS_HASH} from './payout-bot-config.js';

const isHash=v=>typeof v==='string'&&/^0x[0-9a-f]{64}$/i.test(v);
let registry;
export function headerId(h){
    if(![h?.parentHash,h?.stateRoot,h?.extrinsicsRoot].every(isHash)||!/^0x[0-9a-f]{1,8}$/i.test(h.number)||
        !Array.isArray(h.digest?.logs)||h.digest.logs.some(x=>typeof x!=='string'||!/^0x([0-9a-f]{2})+$/i.test(x)))
        throw new Error('Invalid header.');
    registry??=new TypeRegistry();
    const header=registry.createType('Header',h);
    if(header.digest.logs.length!==h.digest.logs.length||
        header.digest.logs.some((item,i)=>item.toHex()!==h.digest.logs[i].toLowerCase()))throw new Error('Unsupported digest.');
    return header.hash.toHex();
}
export function rankBranches(seen,canonical,finalized){
    return seen.map(row=>{
        const hash=canonical.get(row.height);
        const final=finalized!=null&&row.height<=finalized;
        const status=!hash?'Unknown':row.hash===hash?(final?'Finalized':'Canonical'):(final?'Orphaned':'Competing');
        return {...row,status};
    });
}

// The stream and the snapshot each verify the selected genesis independently.
// Keep only observations from this session, including competing same-height tips.
export function observeNode({create,url,genesis,render,doc=globalThis.document}){
    const state={requests:0,notifications:0,latency:null,errors:[],rows:[],stream:'Connecting',best:null,finalized:null};
    const workers=[],seen=new Map();
    let stopped=false,timer,pending,resample,due=0;
    const publish=()=>{if(!stopped)render({...state});};
    function stop(){
        if(stopped)return;
        stopped=true;clearTimeout(timer);doc?.removeEventListener('visibilitychange',schedule);
        for(const w of workers)w.terminate();
        pending?.(null);pending=null;
    }
    // The next sample, if one is waiting. A hidden tab holds it; showing the tab
    // runs it at once when it is overdue, and otherwise keeps the usual pace.
    function schedule(){
        clearTimeout(timer);
        if(stopped||!resample||doc?.hidden)return;
        timer=setTimeout(()=>{
            const next=resample;resample=null;
            next().catch(()=>fail('Snapshot unavailable. Reopen diagnostics.'));
        },Math.max(0,due-Date.now()));
    }
    function fail(message){if(!stopped){stop();render({error:message});}}
    function remember(h,expected){
        const hash=headerId(h),height=Number(h.number);
        if(expected&&hash!==expected)throw new Error('Header changed.');
        const row={height,hash};
        seen.set(hash,row);
        while(seen.size>12)seen.delete(seen.keys().next().value);
        return row;
    }
    function channel(stream){
        const w=create();workers.push(w);
        const unavailable=()=>{
            if(stopped)return;
            if(!stream)return fail('Connection lost. Reopen diagnostics.');
            w.terminate();state.stream='Unavailable';publish();
        };
        w.onerror=unavailable;
        w.onmessage=({data})=>{
            if(stopped)return;
            if(data.state==='offline')return unavailable();
            if(data.network){
                if(data.genesis!==genesis)return fail('Node genesis changed. Reconnect.');
                const names=new Set(data.methods.map(m=>m.name));
                if(stream){
                    if(!names.has('chain_subscribeAllHeads'))return unavailable();
                    w.postMessage({action:'call',method:'chain_subscribeAllHeads',values:[]});
                }else void sample(w,names).catch(()=>fail('Snapshot unavailable. Reopen diagnostics.'));
            }else if(stream){
                if(data.state!=='live')return unavailable();
                state.stream='Live';
                if(Object.hasOwn(data,'result')){
                    state.notifications++;
                    try{remember(data.result);}catch{return unavailable();}
                }
                publish();
            }else if(pending){
                const done=pending;pending=null;done(data);
            }
        };
        w.postMessage({action:'open',url,developer:genesis!==MAINNET_GENESIS_HASH});
    }
    async function sample(w,names){
        if(stopped)return;
        const errors=new Set();
        async function read(method,values=[]){
            if(stopped)return null;
            if(!names.has(method)){errors.add(method);return null;}
            const start=performance.now();
            const result=await new Promise(resolve=>{
                state.requests++;pending=resolve;
                w.postMessage({action:'call',method,values});
            });
            if(!result||result.method!==method||result.rejected||result.result==null){
                errors.add(method);return null;
            }
            state.latency=Math.round(performance.now()-start);
            return result.result;
        }
        async function getHead(hash){
            const header=await read('chain_getHeader',hash?[hash]:[]);
            try{return remember(header,hash);}catch{errors.add('chain_getHeader');return null;}
        }
        if(!Object.hasOwn(state,'name')){
            state.name=await read('system_name');
            state.properties=await read('system_properties');
        }
        const health=await read('system_health'),best=await getHead();
        const finalHash=await read('chain_getFinalizedHead');
        const finalized=isHash(finalHash)?await getHead(finalHash.toLowerCase()):null;
        const recent=Array.from(seen.values()).sort((a,b)=>b.height-a.height);
        const canonical=new Map();
        for(const height of new Set(recent.map(x=>x.height))){
            const hash=await read('chain_getBlockHash',[String(height)]);
            if(isHash(hash))canonical.set(height,hash.toLowerCase());
        }
        if(stopped)return;
        const consistent=finalized&&canonical.get(finalized.height)===finalized.hash;
        if(finalized&&!consistent)errors.add('Finalized hash mismatch or unavailable');
        Object.assign(state,{best,finalized,health,errors:[...errors],
            rows:rankBranches(recent,canonical,consistent?finalized.height:null)});
        publish();
        resample=()=>sample(w,names);due=Date.now()+12000;schedule();
    }
    doc?.addEventListener('visibilitychange',schedule);
    try{channel(true);channel(false);}catch{fail('Diagnostics unavailable.');}
    return stop;
}

export function mountDiagnostics(root,{observe=observeNode,...options}){
    const doc=root.ownerDocument;
    const make=(tag,v)=>{const n=doc.createElement(tag);n.textContent=v;return n;};
    const panel=make('details',''),body=make('div','');
    panel.append(make('summary','Node diagnostics'),body);root.replaceChildren(panel);
    body.style.overflowWrap='anywhere';
    let stop;
    function render(s){
        if(s.error){body.textContent=s.error;return;}
        const unavailable='Unavailable';
        const title=(name,h)=>name+' · '+(h?'#'+h.height+' · '+h.hash:unavailable);
        const health=Number.isInteger(s.health?.peers)?s.health.peers+' peers · '+
            (s.health.isSyncing===true?'Syncing':s.health.isSyncing===false?'Not syncing':unavailable):unavailable;
        body.replaceChildren(make('p',typeof s.name==='string'?s.name:'Node'),
            make('p',title('Best',s.best)),make('p',title('Finalized',s.finalized)),make('p',health),
            make('p','Last round trip · '+(s.latency==null?unavailable:s.latency+' ms')),
            make('p',s.requests+' diagnostic reads · '+s.notifications+' head updates · '+s.stream),
            make('p','Latest 12 observed headers · refreshes every 12 seconds'));
        for(const row of s.rows)body.append(make('p','#'+row.height+' · '+row.status+' · '+row.hash));
        if(s.errors.length)body.append(make('p','Unavailable · '+s.errors.join(', ')));
        if(s.properties)body.append(make('p','Properties · '+JSON.stringify(s.properties).slice(0,1024)));
    }
    panel.ontoggle=()=>{
        if(!panel.open){stop?.();stop=null;body.replaceChildren();}
        else if(!stop){body.textContent='Checking node…';stop=observe({...options,doc,render});}
    };
    return ()=>{panel.ontoggle=null;stop?.();root.replaceChildren();};
}
