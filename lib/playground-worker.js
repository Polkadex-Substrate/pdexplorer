import {runSnippet} from './playground-vm.js';

let started=false,pending;
self.onmessage=async({data})=>{
    if(data.kind==='reply'){
        if(pending){
            const task=pending;pending=null;
            if(data.error)task.reject(new Error(data.error));else task.resolve(data.value);
        }
        return;
    }
    if(started||data.kind!=='run')return;
    started=true;
    try{
        const lines=await runSnippet(data.source,args=>new Promise((resolve,reject)=>{
            pending={resolve,reject};
            self.postMessage({kind:'read',args});
        }));
        self.postMessage({kind:'done',lines});
    }catch(e){self.postMessage({kind:'error',error:e.message?.slice(0,240)||'Execution stopped.'});}
};
