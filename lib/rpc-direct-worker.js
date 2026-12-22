import {directRpc} from './rpc-direct.js';

const rpc=directRpc(url=>new WebSocket(url),data=>self.postMessage(data));
self.onmessage=({data})=>{
    try{
        if(data.action==='open')rpc.open(data.url,data.developer);
        else if(data.action==='call')rpc.call(data.method,data.values);
        else if(data.action==='stop')rpc.stop();
        else rpc.close();
    }catch(e){
        rpc.close();
        self.postMessage({state:'offline',error:e.message});
    }
};
