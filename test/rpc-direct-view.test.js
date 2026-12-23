import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Window} from 'happy-dom';
import {mountDirectRpc} from '../lib/rpc-direct-view.js';
import {catalog} from '../lib/rpc-direct.js';
import {MAINNET_GENESIS_HASH as genesis} from '../lib/payout-bot-config.js';

test('connect only on request, isolate the selected network, cap history and destroy stale workers',async()=>{
    const win=new Window(),root=win.document.body,workers=[];
    const worker=()=>{
        const w={sent:[],postMessage(data){this.sent.push(data);},terminate(){this.dead=true;},send(data){this.onmessage?.({data});}};
        workers.push(w);return w;
    };
    try{
        const dispose=mountDirectRpc(root,worker);
        const el=k=>root.querySelector('[data-direct-'+k+']');
        assert.ok(el('url'));el('panel').open=true;
        assert.equal(workers.length,0);
        el('connect').click();
        const w=workers[0];assert.equal(w.sent[0].developer,false);
        const advertised=['chain_getBlockHash','system_health','author_insertKey'];
        w.send({state:'ready',network:'Polkadex mainnet',genesis,methods:catalog(advertised),advertised});
        assert.match(el('network').textContent,/mainnet/);
        assert.equal(el('method').options.length,2);
        el('method').value='chain_getBlockHash';el('method').dispatchEvent(new win.Event('change'));
        const field=el('fields').querySelector('input');
        field.value='-1';el('run').click();assert.equal(w.sent.length,1);assert.match(el('status').textContent,/valid/);
        field.value='7';el('run').click();assert.deepEqual(w.sent.at(-1).values,['7']);
        for(let i=0;i<25;i++)w.send({state:'ready',method:'chain_getBlockHash',result:'<b>'+i+'</b>'});
        assert.equal(el('history').children.length,20);
        assert.equal(el('history').querySelector('b'),null);
        el('url').value='wss://dev.example/';el('url').dispatchEvent(new win.Event('input'));
        assert.ok(w.dead);assert.equal(el('history').textContent,'');
        w.send({state:'live',method:'heads',result:'old'});
        assert.equal(el('history').textContent,'');
        el('dev').checked=true;el('connect').click();assert.equal(workers[1].sent[0].developer,true);
        dispose();assert.ok(workers[1].dead);assert.equal(root.textContent,'');
    }finally{await win.happyDOM.close();}
});

test('diagnostics open only on the verified endpoint and stop when direct connection changes',async()=>{
    const win=new Window(),root=win.document.body,workers=[];
    const create=()=>{
        const w={sent:[],postMessage(data){this.sent.push(data);},terminate(){this.dead=true;},send(data){this.onmessage?.({data});}};
        workers.push(w);return w;
    };
    const dispose=mountDirectRpc(root,create);
    try{
        const el=k=>root.querySelector('[data-direct-'+k+']');
        el('panel').open=true;el('url').value='wss://node.example/ws';el('connect').click();
        assert.equal(el('diagnostics')?.childElementCount??0,0);
        workers[0].send({state:'ready',network:'Polkadex mainnet',genesis,methods:catalog(['system_health']),advertised:['system_health']});
        const panel=el('diagnostics')?.querySelector('details');
        assert.ok(panel);assert.equal(workers.length,1);
        panel.open=true;panel.ontoggle();assert.equal(workers.length,3);
        for(const w of workers.slice(1))assert.equal(w.sent[0].url,'wss://node.example/ws');
        el('close').click();
        assert.ok(workers.every(w=>w.dead));assert.equal(el('diagnostics').textContent,'');
    }finally{dispose();await win.happyDOM.close();}
});
