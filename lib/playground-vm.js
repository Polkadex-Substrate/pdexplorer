import {newQuickJSWASMModuleFromVariant} from 'quickjs-emscripten-core';
import variant from '@jitl/quickjs-singlefile-cjs-release-sync';

// Only these two string channels cross the guest boundary. Guest functions,
// objects and promises never become host callbacks or signing capabilities.
const initialize=`(()=>{
    const send=globalThis.__request,print=globalThis.__print;
    delete globalThis.__request;delete globalThis.__print;
    const callbacks=new Map();
    let sequence=0;
    const call=(kind,...args)=>new Promise((resolve,reject)=>{
        const id=++sequence;
        callbacks.set(id,{resolve,reject});
        send(JSON.stringify([id,[kind,...args]]));
    });
    globalThis.api=Object.freeze(Object.fromEntries(['query','constant','runtime','encode','heads'].map(k=>[k,(...a)=>call(k,...a)])));
    globalThis.console=Object.freeze({log:(...args)=>print(args.map(x=>typeof x==='object'?JSON.stringify(x):String(x)).join(' '))});
    return (text)=>{
        const [id,ok,value]=JSON.parse(text),pair=callbacks.get(id);
        callbacks.delete(id);
        if(ok)pair.resolve(value);else pair.reject(new Error(value));
    };
})()`;

export async function runSnippet(source,read){
    if(typeof source!=='string'||!source.trim()||source.length>16384)throw new Error('Use 1 to 16384 characters.');
    const module=await newQuickJSWASMModuleFromVariant(variant),runtime=module.newRuntime();
    runtime.setMemoryLimit(8*1024*1024);
    runtime.setMaxStackSize(256*1024);
    // 1.2 s is not a hard limit: the interrupt handler runs between VM steps and
    // cannot stop a backtracking regex. The real bound is the 25 s worker
    // terminate in playground-view.js.
    let deadline=Date.now()+1200,interrupts=0;
    runtime.setInterruptHandler(()=>Date.now()>deadline||++interrupts>500);
    const vm=runtime.newContext(),queue=[],lines=[];
    let count=0,size=0,violation=false,main,settle;
    const limit=()=>new Error('Execution or output limit reached.');
    function handle(result){
        if(result.error){result.error.dispose();throw new Error('Syntax or execution limit error. Check your snippet.');}
        return result.value;
    }
    function bind(name,fn){
        const value=vm.newFunction(name,arg=>{
            if(violation)return;
            if(!arg||vm.typeof(arg)!=='string'){violation=true;return;}
            try{fn(vm.getString(arg));}catch{violation=true;}
        });
        vm.setProp(vm.global,name,value);value.dispose();
    }
    try{
        bind('__print',s=>{
            size+=s.length;
            if(size>8192||lines.length>=40)throw limit();
            lines.push(s);
        });
        bind('__request',s=>{
            if(++count>8||s.length>16384)throw limit();
            const [id,args]=JSON.parse(s);
            if(!Number.isInteger(id)||!Array.isArray(args))throw limit();
            queue.push({id,args});
        });
        settle=handle(vm.evalCode(initialize));
        main=handle(vm.evalCode('(async()=>{"use strict";\n'+source+'\n})()','snippet.js',{type:'global'}));
        for(let step=0;step<128;step++){
            if(violation)throw limit();
            if(runtime.hasPendingJob()){
                const jobs=runtime.executePendingJobs(1);
                if(jobs.error){jobs.error.dispose();throw limit();}
                continue;
            }
            if(queue.length){
                const {id,args}=queue.shift(),before=Date.now();
                let text;
                try{text=JSON.stringify([id,true,await read(args)]);}
                catch(e){text=JSON.stringify([id,false,String(e.message||'Read failed.').slice(0,180)]);}
                deadline+=Date.now()-before;
                if(text.length>32768)throw limit();
                const value=vm.newString(text);
                try{handle(vm.callFunction(settle,vm.undefined,value)).dispose();}
                finally{value.dispose();}
                continue;
            }
            const state=vm.getPromiseState(main);
            if(state.type==='pending')throw new Error('Pending promise. Await a supported read.');
            if(state.type==='rejected'){
                state.error.dispose();
                throw new Error('Snippet failed or reached its limit. Check the code and API arguments.');
            }
            if(!state.notAPromise)state.value.dispose();
            return lines;
        }
        throw limit();
    }finally{main?.dispose();settle?.dispose();vm.dispose();runtime.dispose();}
}
