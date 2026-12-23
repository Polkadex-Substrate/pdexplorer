import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Window} from 'happy-dom';
import {loadCodecs,encodeValue,decodeValue,mountCodecs} from '../lib/offline-codecs.js';

test('lookup #3 AccountInfo retains a nested u128 above JS precision and consumes exactly the supplied bytes',async()=>{
    const ctx=await loadCodecs();
    assert.equal(ctx?.spec,394);
    assert.ok(ctx.types.some(t=>t.id==='3'&&t.title.includes('AccountInfo')));
    const account={nonce:7,consumers:0,providers:1,sufficients:0,
        data:{free:'9007199254740993',frozen:'0',reserved:'11',flags:'0'}};
    const got=encodeValue(ctx,'3',JSON.stringify(account));
    assert.equal(got.hex,'0x070000000000000001000000000000000100000000002000'+'00'.repeat(8)+'0b'+'00'.repeat(47));
    const decoded=decodeValue(ctx,'3',got.hex);
    assert.equal(BigInt(JSON.parse(decoded.json).data.free),9007199254740993n);
    assert.equal(encodeValue(ctx,'3',decoded.json).hex,got.hex);
    assert.throws(()=>decodeValue(ctx,'3',got.hex+'00'),/complete|exact|bytes/i);
    assert.throws(()=>decodeValue(ctx,'3',got.hex.slice(0,-2)),/complete|exact|bytes/i);
});
test('arbitrary type strings, unsafe integers, omitted fields, invalid hex and oversized data fail closed',async()=>{
    const ctx=await loadCodecs();
    assert.throws(()=>encodeValue(ctx,'Text','"hello"'),/type/i);
    assert.throws(()=>encodeValue(ctx,'6','9007199254740993'),/quotes|precision/i);
    assert.throws(()=>encodeValue(ctx,'2','256'),/invalid|range/i);
    assert.throws(()=>encodeValue(ctx,'3','{"nonce":2}'),/field|invalid/i);
    assert.throws(()=>decodeValue(ctx,'4','0x01a'),/hex/i);
    assert.throws(()=>decodeValue(ctx,'4','0x'+'ff'.repeat(65537)),/limit|large/i);
    assert.equal(encodeValue(ctx,'4','123').hex,'0x7b000000');
    assert.equal(decodeValue(ctx,'4','0x7b000000').json,'123');
});
test('standard versioned XCM messages and locations work without a mainnet XCM pallet or RPC',async()=>{
    const ctx=await loadCodecs();
    for(const version of [3,4,5]){
        for(const [type,body,suffix] of [['message',[{ClearOrigin:null}],'040a'],['location',{parents:1,interior:'Here'},'0100']]){
            const value=JSON.stringify({['V'+version]:body});
            const encoded=encodeValue(ctx,type,value);
            assert.equal(encoded.hex,'0x0'+version+suffix);
            assert.equal(encodeValue(ctx,type,decodeValue(ctx,type,encoded.hex).json).hex,encoded.hex);
        }
    }
    assert.throws(()=>encodeValue(ctx,'location','{"V8":{"parents":0,"interior":"Here"}}'),/version|invalid/i);
});
test('offline disclosure loads on demand, clears stale conversions and has no send control',async()=>{
    const win=new Window(),root=win.document.body;
    try{
        const close=mountCodecs(root),el=k=>root.querySelector('[data-codec-'+k+']');
        assert.ok(el('panel'));el('panel').open=true;await el('panel').ontoggle();
        el('type').value='location';el('type').onchange();
        el('encode').click();assert.equal(el('hex').value,'0x040100');
        el('hex').value='0x04';el('hex').oninput();assert.equal(el('json').value,'');
        el('decode').click();assert.match(el('status').textContent,/bytes/i);
        assert.equal(root.querySelectorAll('button').length,2);
        close();assert.equal(root.textContent,'');
    }finally{await win.happyDOM.close();}
});
test('primitive inputs cannot silently coerce missing values or false strings',async()=>{
    const ctx=await loadCodecs();
    for(const [type,value] of [['4','null'],['4','""'],['8','"false"'],['4','"  "'],['8','0']]){
        assert.throws(()=>encodeValue(ctx,type,value),/invalid|expected/i,value);
    }
    assert.equal(encodeValue(ctx,'8','false').hex,'0x00');
});
test('finding a primitive by name selects its lookup and clears stale type hints on no match',async()=>{
    const win=new Window(),root=win.document.body;
    try{
        const close=mountCodecs(root),el=k=>root.querySelector('[data-codec-'+k+']');
        el('panel').open=true;await el('panel').ontoggle();
        el('find').value='u128';el('find').oninput();
        assert.equal(el('type').value,'6');
        el('find').value='not-an-available-type';el('find').oninput();
        assert.equal(el('note').textContent,'');
        assert.equal(el('encode').disabled,true);
        close();
    }finally{await win.happyDOM.close();}
});
