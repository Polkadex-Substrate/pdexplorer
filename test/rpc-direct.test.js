import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseNginx,locationsIn,render} from './helpers/nginx-blocks.js';
import {readFileSync} from 'node:fs';
import {MAINNET_GENESIS_HASH as genesis} from '../lib/payout-bot-config.js';
import {endpoint,catalog,params,directRpc} from '../lib/rpc-direct.js';

const url='wss://node.example/ws';
const names=['chain_getHeader','chain_getBlockHash','chain_subscribeFinalizedHeads','chain_unsubscribeFinalizedHeads',
    'state_subscribeStorage','state_unsubscribeStorage','system_health','author_submitExtrinsic','system_addReservedPeer','author_insertKey','constructor'];
test('explicit encrypted endpoints only, no credentials, query tokens or fragments',()=>{
    assert.equal(endpoint(url),url);
    for(const value of ['ws://example','https://example','wss://user:key@example','wss://example?key=test','wss://example#x',''])
        assert.throws(()=>endpoint(value),/wss/i);
});
test('discover typed read calls and complete subscription pairs only',()=>{
    const methods=catalog(names);
    assert.deepEqual(methods.map(m=>m.name).sort(),['chain_getBlockHash','chain_getHeader','chain_subscribeFinalizedHeads','state_subscribeStorage','system_health']);
    assert.deepEqual(catalog(['state_subscribeStorage']),[]);
    assert.deepEqual(params('chain_getBlockHash',['4294967295']),[4294967295]);
    assert.deepEqual(params('chain_getHeader',['']),[]);
    assert.deepEqual(params('state_subscribeStorage',['0xab, 0xcd']),[['0xab','0xcd']]);
    for(const [method,values] of [['chain_getHeader',['0xabc']],['chain_getBlockHash',['4294967296']],
        ['state_subscribeStorage',['']],['state_subscribeStorage',['0x1']],['system_health',['unexpected']],
        ['author_submitExtrinsic',[]],['constructor',[]]])assert.throws(()=>params(method,values));
});
function setup(){
    const sockets=[],out=[];
    function connect(address){
        const sent=[];
        const sock={address,sent,send:v=>sent.push(JSON.parse(v)),close(){this.closed=true;},
            recv(msg){this.onmessage?.({data:JSON.stringify({jsonrpc:'2.0',...msg})});},
            reply(result){this.recv({id:sent.at(-1).id,result});}};
        sockets.push(sock);return sock;
    }
    const rpc=directRpc(connect,data=>out.push(data));
    function open(dev=false){
        rpc.open(url,dev);
        const s=sockets.at(-1);assert.ok(s);
        s.onopen();return s;
    }
    function ready(){
        const s=open();s.reply(genesis);s.reply({methods:names});return s;
    }
    return {rpc,out,open,ready};
}
test('verify genesis before discovery, require an explicit and separate developer network',()=>{
    const {rpc,open,out}=setup();
    try{
        const wrong='0x'+'01'.repeat(32),s=open();
        assert.equal(s.sent[0].method,'chain_getBlockHash');assert.deepEqual(s.sent[0].params,[0]);
        s.reply(wrong);assert.ok(s.closed);assert.match(out.at(-1).error,/genesis/i);
        const dev=open(true);dev.reply(wrong);assert.equal(dev.sent.at(-1).method,'rpc_methods');
        dev.reply({methods:names});assert.equal(out.at(-1).network,'Developer');assert.equal(out.at(-1).genesis,wrong);
        const malformed=open(true);malformed.reply('garbage');assert.ok(malformed.closed);
    }finally{rpc.close();}
});
test('match notification method and id, unsubscribe once, ignore old sockets after reconnect',()=>{
    const {rpc,ready,out}=setup();
    try{
        const s=ready();assert.equal(out.at(-1).network,'Polkadex mainnet');
        rpc.call('chain_subscribeFinalizedHeads',[]);s.reply(0);
        const push=(id,n,method='chain_finalizedHead')=>s.recv({method,params:{subscription:id,result:{number:n}}});
        push(0,1);push(1,2);push(0,3,'state_storage');
        assert.deepEqual(out.filter(x=>x.result).map(x=>x.result.number),[1]);
        rpc.stop();assert.equal(s.sent.at(-1).method,'chain_unsubscribeFinalizedHeads');assert.deepEqual(s.sent.at(-1).params,[0]);
        push(0,4);s.reply(true);assert.equal(out.filter(x=>x.result).length,1);
        const other=ready();assert.ok(s.closed);
        const count=out.length;push(0,5);s.onclose?.();assert.equal(out.length,count);
        rpc.call('system_health',[]);other.reply({peers:3});assert.equal(out.at(-1).result.peers,3);
    }finally{rpc.close();}
});
test('fail closed on unauthorized requests, early stop and oversized node messages',()=>{
    const {rpc,ready,out}=setup();
    try{
        let s=ready();
        for(const name of ['author_insertKey','state_getStorage','system_addReservedPeer'])
            assert.throws(()=>rpc.call(name,[]),/available|unsupported/i);
        assert.equal(s.sent.length,2);
        rpc.call('chain_subscribeFinalizedHeads',[]);rpc.stop();assert.ok(s.closed);
        s=ready();rpc.call('system_health',[]);
        s.onmessage({data:'a'.repeat(300000)});assert.ok(s.closed);assert.match(out.at(-1).error,/large/i);
    }finally{rpc.close();}
});
test('only the isolated worker gets secure websocket access in both deployment blocks',()=>{
    const conf=readFileSync('nginx.conf','utf8');
    const blocks=parseNginx(conf).filter(n=>n.words[0]==='server')
        .flatMap(s=>locationsIn(s,p=>p.includes('/assets/rpc-direct-worker-'))).map(n=>[null,render(n)]);
    assert.equal(blocks.length,2);
    for(const [,block] of blocks){
        assert.match(block,/Content-Security-Policy "default-src 'none'; connect-src wss:; base-uri 'none'; frame-ancestors 'none'"/);
        assert.match(block,/try_files \$uri =404;/);
    }
    assert.equal((conf.match(/connect-src 'self' wss:\/\/rpc\.polkadex\.ee wss:\/\/relay\.walletconnect\.org;/g)||[]).length,2);
});
test('a restricted read leaves the verified connection ready for other public diagnostics',()=>{
    const {rpc,ready,out}=setup();
    try{
        const s=ready();
        rpc.call('system_health',[]);
        s.recv({id:s.sent.at(-1).id,error:{code:-32601,message:'restricted'}});
        assert.equal(out.at(-1).rejected,true);assert.equal(out.at(-1).state,'ready');
        assert.equal(out.at(-1).method,'system_health');
        rpc.call('chain_getHeader',[]);assert.equal(s.sent.at(-1).method,'chain_getHeader');
    }finally{rpc.close();}
});
