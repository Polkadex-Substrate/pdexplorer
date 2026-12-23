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

test('a fast subscription is drawn at most four times a second and always ends on the latest value',async t=>{
    const win=new Window(),root=win.document.body;let w;
    const dispose=mountDirectRpc(root,()=>(w={sent:[],postMessage(d){this.sent.push(d);},terminate(){this.dead=true;},send(data){this.onmessage?.({data});}}));
    t.mock.timers.enable({apis:['setTimeout']});
    const el=k=>root.querySelector('[data-direct-'+k+']');
    const rows=()=>[...el('history').querySelectorAll('pre')].map(x=>JSON.parse(x.textContent));
    const live=result=>w.send({state:'live',method:'chain_subscribeNewHeads',result});
    const open=()=>{
        el('panel').open=true;el('connect').click();
        const advertised=['chain_subscribeNewHeads','chain_unsubscribeNewHeads'];
        w.send({state:'ready',network:'Polkadex mainnet',genesis,methods:catalog(advertised),advertised});
        el('run').click();w.send({state:'live',method:'chain_subscribeNewHeads'});
    };
    try{
        open();
        live(1);assert.deepEqual(rows(),[1],'the first value shows at once');
        for(let i=2;i<=100;i++)live(i);
        assert.deepEqual(rows(),[1]);
        t.mock.timers.tick(250);assert.deepEqual(rows(),[100,1],'then only the latest');
        for(let i=101;i<=200;i++){live(i);t.mock.timers.tick(10);}
        assert.ok(rows().length<=2+5,rows().length+' drawn in one more second');
        t.mock.timers.tick(250);assert.equal(rows()[0],200);
        t.mock.timers.tick(1000);live(201);assert.equal(rows()[0],201,'a slow stream is not delayed');
        live(202);el('stop').click();
        assert.equal(rows()[0],202,'stopping keeps the latest value');
        assert.equal(el('status').textContent,'Stopping…');
        w.send({state:'ready'});assert.equal(el('status').textContent,'Connected');
        el('run').click();w.send({state:'live',method:'chain_subscribeNewHeads'});
        t.mock.timers.tick(1000);live(300);live(301);
        w.send({state:'ready',method:'x',rejected:true});
        assert.equal(rows()[0],301,'another reply does not overtake the latest value');
        assert.match(el('status').textContent,/^Read unavailable/);
        t.mock.timers.tick(1000);assert.match(el('status').textContent,/^Read unavailable/,'no late redraw');
        el('run').click();w.send({state:'live',method:'chain_subscribeNewHeads'});live(400);live(401);
        el('close').click();t.mock.timers.tick(1000);
        assert.deepEqual(rows(),[]);assert.equal(el('status').textContent,'Disconnected.');
        open();live(1);live(2);dispose();t.mock.timers.tick(1000);
        assert.equal(root.textContent,'');
    }finally{dispose();t.mock.timers.reset();await win.happyDOM.close();}
});
