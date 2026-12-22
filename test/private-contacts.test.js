import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeAddress } from '@polkadot/util-crypto';
import { createContacts, contactAddress } from '../lib/private-contacts.js';
const addr = (n, prefix = 88) => encodeAddress(new Uint8Array(32).fill(n), prefix);
const one = {name:'Alice',address:addr(1),group:'Nominators',tags:['work','Office'],notes:'Meet next Friday'};
const two = {name:'Bob',address:addr(2)};
function setup() {
    const values = new Map();
    const storage = {getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
    return {book:createContacts(storage), values,storage};
}
test('canonical identity across SS58 networks without silently changing the destination',()=>{
    const {book}=setup();
    book.save(one);
    assert.equal(contactAddress(addr(1,42)),addr(1));
    assert.deepEqual(book.find(addr(1,0)),one);
    assert.throws(()=>book.save({...two,address:addr(1,42)}),/already/i);
    assert.throws(()=>book.save({...two,address:addr(2,42)}),/Polkadex/);
    assert.throws(()=>contactAddress('0x'+'ff'.repeat(20)));
    assert.deepEqual(book.list(),[one]);
});
test('names, groups, tags and notes persist privately through edits and deletion',()=>{
    const {book,values,storage}=setup();
    book.save(one); book.save(two);
    const fresh=createContacts(storage);
    fresh.save({...one,name:'Alice II',tags:['work','Work',' work '],address:addr(3)},one.address);
    assert.equal(book.find(addr(1)),null);
    assert.deepEqual(book.find(addr(3)).tags,['work']);
    assert.throws(()=>book.save({...two,address:addr(3)},two.address));
    assert.equal(book.list().length,2);
    book.forget(addr(3));
    book.forget(addr(2));
    assert.deepEqual(fresh.list(),[]);
    assert.equal(values.size,0);
});
test('versioned backup previews before import, retains conflicts by default and explicitly replaces',()=>{
    const a=setup().book,b=setup().book;
    a.save(one); a.save(two);
    b.save({...one,name:'local'});
    const json=a.backup(), data=JSON.parse(json);
    assert.equal(data.schemaVersion,1);
    assert.equal(data.network,'mainnet');
    assert.ok(data.genesisHash.startsWith('0x3920'));
    const preview=b.preview(json);
    assert.deepEqual(preview.rows.map(r=>r.state),['conflict','new']);
    assert.equal(b.list().length,1);
    b.apply(preview);
    assert.equal(b.find(one.address).name,'local');
    assert.ok(b.find(two.address));
    const again=b.preview(json);
    assert.deepEqual(again.rows.map(r=>r.state),['conflict','same']);
    b.apply(again,'replace');
    assert.deepEqual(b.find(one.address),one);
});
test('stale previews, duplicates, wrong chain, unknown fields and invalid rows fail atomically',()=>{
    const {book}=setup();
    book.save(one);
    const valid=JSON.parse(book.backup());
    const preview=book.preview(book.backup());
    book.save(two);
    assert.throws(()=>book.apply(preview,'replace'),/preview/i);
    for(const bad of [{schemaVersion:2},{genesisHash:'0x00'},{network:'testnet'},{contacts:[one,one]},
        {contacts:[one,{...two,address:addr(1,2)}]},{contacts:[one,{...two,address:'bad'}]},
        {contacts:[{...one,secret:'x'}]},{contacts:[{...one,notes:'x'.repeat(5000)}]},
        {contacts:[{...one,tags:'bad'}]},{contacts:[{...one,name:'   '}]}])
        assert.throws(()=>book.preview(JSON.stringify({...valid,...bad})));
    assert.equal(book.list().length,2);
});
test('unreadable or blocked storage never looks like a successful save',()=>{
    const {book,values,storage}=setup();
    book.save(one);
    const key=[...values.keys()][0];
    values.set(key,'bad data');
    assert.throws(()=>book.save(two));
    assert.equal(values.get(key),'bad data');
    values.clear();
    storage.setItem=()=>{throw new Error('QuotaExceededError');};
    assert.throws(()=>book.save(two),/storage|save/i);
    assert.equal(book.list().length,0);
});
