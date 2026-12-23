import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Window} from 'happy-dom';
import {mountPlayground} from '../lib/playground-view.js';
import {MAINNET_GENESIS_HASH} from '../lib/payout-bot-config.js';

function setup(){
    const win=new Window(),root=win.document.body,workers=[];
    let reset,opened;
    const api={isConnected:true,genesisHash:MAINNET_GENESIS_HASH,query:{system:{number:async()=>({toJSON:()=>44})}}};
    function create(){
        const w={sent:[],postMessage(m){this.sent.push(m);},terminate(){this.dead=true;},
            send(data){return this.onmessage?.({data});}};
        workers.push(w);return w;
    }
    const opts={create,getApi:()=>api,watch:fn=>{reset=fn;return ()=>{};},openDraft:d=>{opened=d;}};
    const dispose=mountPlayground(root,opts);
    const el=k=>root.querySelector('[data-play-'+k+']');
    return {win,root,workers,el,opts,dispose,reset:()=>reset(),opened:()=>opened};
}
test('explicit run, stop, account reset and route cleanup discard old output and any draft',async()=>{
    const w=setup(),{win,el,workers}=w;
    try{
        assert.ok(el('panel'));el('panel').open=true;
        assert.equal(workers.length,0);el('run').click();
        const worker=workers[0];assert.equal(worker.sent[0].kind,'run');
        await worker.send({kind:'read',args:['query','system','number']});
        assert.equal(worker.sent.at(-1).value,44);
        el('stop').click();assert.ok(worker.dead);
        await worker.send({kind:'done',lines:['late']});assert.equal(el('output').textContent,'');
        el('run').click();w.reset();assert.ok(workers[1].dead);
        el('run').click();await workers[2].send({kind:'done',lines:['<b>safe</b>'],draft:'0x00'});
        assert.equal(el('output').querySelector('b'),null);assert.equal(el('output').textContent,'<b>safe</b>');
        assert.equal(el('draft').hidden,true);assert.equal(w.opened(),undefined);
        el('run').click();w.dispose();assert.ok(workers[3].dead);assert.equal(w.root.textContent,'');
    }finally{await win.happyDOM.close();}
});
test('named snippets round trip locally without autorun, and imports reject oversize files',async()=>{
    const w=setup(),{win,el,workers}=w;
    try{
        assert.ok(el('panel'));el('panel').open=true;
        el('name').value='Height';el('code').value='console.log(123)';el('save').click();
        w.dispose();
        const dispose=mountPlayground(w.root,w.opts);
        el('panel').open=true;el('examples').value='user:Height';el('examples').dispatchEvent(new win.Event('change'));
        assert.equal(el('code').value,'console.log(123)');assert.equal(workers.length,0);
        Object.defineProperty(el('file'),'files',{value:[new win.File(['a'.repeat(20000)],'test.js')]});
        await el('file').onchange();assert.match(el('status').textContent,/large|limit/i);
        assert.equal(el('code').value,'console.log(123)');assert.equal(workers.length,0);
        dispose();
    }finally{await win.happyDOM.close();}
});
test('a worker still running after 25 seconds is terminated',async t=>{
    // The VM's own time check cannot interrupt a backtracking regex, so this
    // terminate is what really bounds a run.
    t.mock.timers.enable({apis:['setTimeout']});
    const w=setup(),{win,el,workers}=w;
    try{
        el('panel').open=true;el('run').click();
        t.mock.timers.tick(24999);assert.equal(workers[0].dead,undefined);
        t.mock.timers.tick(1);assert.equal(workers[0].dead,true);
        assert.equal(el('status').textContent,'Execution limit reached.');
        assert.equal(el('run').disabled,false);
    }finally{w.dispose();await win.happyDOM.close();}
});
