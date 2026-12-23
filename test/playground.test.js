import {test,after,before} from 'node:test';
import assert from 'node:assert/strict';
import {parseNginx,locationsIn,render} from './helpers/nginx-blocks.js';
import {runSnippet} from '../lib/playground-vm.js';
import {snippetRead} from '../lib/playground-bridge.js';
import {chainFixture} from './helpers/call-review-world.js';
import {readFileSync} from 'node:fs';
let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>{await chain.disconnect();});

test('separate JS VM has no app, wallet, host storage, workers or network, even between runs',async()=>{
    const code='globalThis.marker=12; console.log([typeof document,typeof indexedDB,typeof localStorage,typeof injectedWeb3,typeof WebSocket,typeof fetch,typeof process,typeof postMessage,typeof Worker,typeof api.sign]);';
    assert.deepEqual(await runSnippet(code),[JSON.stringify(Array(10).fill('undefined'))]);
    assert.deepEqual(await runSnippet('console.log(typeof marker, 2+2);'),['undefined 4']);
});
test('await plain results only, report syntax errors, cap requests, loops, text and jobs',async()=>{
    const requests=[];
    const read=async req=>{requests.push(req);return {height:37};};
    assert.deepEqual(await runSnippet('const x = await api.query("system","number"); console.log(x.height+1);',read),['38']);
    assert.deepEqual(requests,[['query','system','number']]);
    await assert.rejects(runSnippet('const ='),/syntax|invalid/i);
    await assert.rejects(runSnippet('for(;;){}'),/limit|interrupted/i);
    await assert.rejects(runSnippet('while(true)await Promise.resolve(1)'),/limit|interrupted/i);
    await assert.rejects(runSnippet('await new Promise(()=>{})'),/pending|settle/i);
    await assert.rejects(runSnippet('for(let n=0;n<9;n++)await api.query("system","number")',read),/limit/i);
    await assert.rejects(runSnippet('console.log("b".repeat(20000))'),/limit/i);
});
test('bridge accepts bounded public reads and unsigned drafts only, using spec 394 codecs',async()=>{
    const api={isConnected:true,registry:chain.registry,genesisHash:chain.genesisHash,consts:chain.consts,
        query:{system:{number:async()=>({toJSON:()=>22})}},rpc:{chain:{getFinalizedHead:async()=>chain.genesisHash},state:{call:async()=>chain.runtimeVersion.toHex()}}};
    const draft=[];
    const read=q=>snippetRead(api,q,{draft:hex=>draft.push(hex)});
    assert.equal(await read(['query','system','number']),22);
    assert.ok(await read(['constant','balances','existentialDeposit']));
    assert.equal((await read(['runtime','core','version'])).specVersion,394);
    const hex=await read(['encode','System','remark',{remark:{mode:'hex',value:'0x0102'}}]);
    assert.equal(hex,chain.tx.system.remark('0x0102').method.toHex());assert.deepEqual(draft,[hex]);
    for(const req of [['sign'],['send'],['runtime','sessionKeys','generateSessionKeys'],['query','__proto__','toString'],
        ['query','system','number',{}],['subscribe','all'],['query','system','account','not-an-address']])
        await assert.rejects(read(req),/unsupported|invalid|limit/i);
    api.isConnected=false;await assert.rejects(read(['query','system','number']),/mainnet/i);
});
test('head sampling is bounded and releases even a subscription that resolves after cancellation',async()=>{
    let notify,finish,removed=0;
    const api={isConnected:true,genesisHash:chain.genesisHash,rpc:{chain:{subscribeFinalizedHeads:cb=>{
        notify=cb;return new Promise(resolve=>{finish=()=>resolve(()=>removed++);});
    }}}};
    const controller=new AbortController();
    const request=()=>snippetRead(api,['heads',2],{signal:controller.signal});
    const pending=request();assert.equal(typeof notify,'function');
    notify({number:44,hash:'0x44'});notify({number:45,hash:'0x45'});finish();
    assert.equal((await pending).length,2);await new Promise(resolve=>setImmediate(resolve));assert.equal(removed,1);
    const late=request();controller.abort();finish();
    await assert.rejects(late,/stop|abort/i);
    await new Promise(resolve=>setImmediate(resolve));assert.equal(removed,2);
    await assert.rejects(snippetRead(api,['heads',5]),/limit/i);
});
test('the VM worker alone compiles embedded wasm with no connections on either server',()=>{
    const config=readFileSync('nginx.conf','utf8');
    const blocks=parseNginx(config).filter(n=>n.words[0]==='server')
        .flatMap(s=>locationsIn(s,p=>p.includes('/assets/playground-worker-'))).map(n=>[null,render(n)]);
    assert.equal(blocks.length,2);
    for(const [,block] of blocks){
        assert.match(block,/Content-Security-Policy "default-src 'none'; script-src 'wasm-unsafe-eval'; connect-src 'none'; base-uri 'none'; frame-ancestors 'none'"/);
        assert.match(block,/try_files \$uri =404;/);
    }
});
test('Core version uses a fixed read at the finalized head without requiring a decorated Core interface',async()=>{
    const version=chain.runtimeVersion,at='0x'+'12'.repeat(32);
    const api={isConnected:true,registry:chain.registry,genesisHash:chain.genesisHash,
        rpc:{chain:{getFinalizedHead:async()=>at},state:{call:async(...args)=>{
            assert.deepEqual(args,['Core_version','0x',at]);return version.toHex();
        }}}};
    assert.equal((await snippetRead(api,['runtime','core','version'])).specVersion,394);
});

test('only an explicit user action hands a verified mainnet draft to the existing editor',async()=>{
    const {Window}=await import('happy-dom');
    const {mountPlayground}=await import('../lib/playground-view.js');
    const {restoreCall}=await import('../lib/composer-draft.js');
    const win=new Window(),root=win.document.body,ctx={registry:chain.registry,genesisHash:String(chain.genesisHash),specVersion:'394',transactionVersion:'3'};
    const api={registry:chain.registry,genesisHash:chain.genesisHash,isConnected:true};
    let opened;
    const worker={postMessage(){},terminate(){}};
    const dispose=mountPlayground(root,{getRuntime:()=>ctx,getApi:()=>api,create:()=>worker,watch:()=>()=>{},openDraft:v=>{opened=v;}});
    try{
        const el=k=>root.querySelector('[data-play-'+k+']');
        el('panel').open=true;el('run').click();
        await worker.onmessage({data:{kind:'read',args:['encode','System','remark',{remark:{mode:'text',value:'Hello'}}]}});
        await worker.onmessage({data:{kind:'done',lines:['Encoded']}});
        assert.equal(opened,undefined);assert.equal(el('draft').hidden,false);
        el('draft').click();assert.equal(restoreCall(ctx,opened).method,'remark');
    }finally{dispose();await win.happyDOM.close();}
});
