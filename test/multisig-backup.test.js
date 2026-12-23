import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeAddress } from '@polkadot/util-crypto';
import { createMultisigStore, normalizeMultisig, MULTISIG_STORAGE_KEY } from '../lib/multisig.js';
import { KNOWN_GENESIS } from '../lib/fixture-name.js';
import { backupWallets, previewWallets, applyWallets } from '../lib/multisig-backup.js';

const genesis=Object.keys(KNOWN_GENESIS).find(k=>KNOWN_GENESIS[k]==='mainnet');
const addr=n=>encodeAddress(new Uint8Array(32).fill(n),88);
const team=n=>normalizeMultisig({threshold:2,signers:[addr(n+1),addr(n)],name:'Team '+n});
function setup(){
    let value=null,writes=0;
    const storage={getItem:key=>{assert.equal(key,MULTISIG_STORAGE_KEY);return value;},
        setItem(key,text){assert.equal(key,MULTISIG_STORAGE_KEY);writes++;value=text;}};
    return {storage,store:createMultisigStore(storage),writes:()=>writes};
}
test('versioned backup round trips only public fields, with canonical signers and a mainnet identity',()=>{
    const w=setup();
    w.store.save({...team(2),seed:'private',signers:[addr(3),addr(2)]});
    const json=backupWallets(w.storage);
    assert.deepEqual(JSON.parse(json),{schemaVersion:1,kind:'multisig-wallets',genesisHash:genesis,wallets:[team(2)]});
    const other=setup(), plan=previewWallets(other.storage,json);
    assert.equal(plan.rows[0].status,'new');
    assert.equal(other.writes(),0);
    applyWallets(other.storage,plan);
    assert.deepEqual(other.store.list(),[team(2)]);
});
test('preview deduplicates saved wallets and requires an explicit choice to replace a name',()=>{
    const w=setup(), source=setup();
    w.store.save(team(1));w.store.save(team(2));w.store.save(team(3));
    source.store.save(team(1));source.store.save({...team(2),name:'Shared'});source.store.save(team(4));
    const preview=()=>previewWallets(w.storage,backupWallets(source.storage));
    const plan=preview();
    assert.deepEqual(plan.rows.map(r=>r.status),['duplicate','conflict','new']);
    applyWallets(w.storage,plan);
    assert.deepEqual(w.store.list(),[team(1),team(2),team(3),team(4)]);
    assert.equal(w.writes(),4);
    applyWallets(w.storage,preview(),[team(2).address]);
    assert.equal(w.store.find(team(2).address).name,'Shared');
});
test('reject wrong chain, malformed, duplicate, altered or non-canonical definitions before any write',()=>{
    const w=setup();w.store.save(team(1));
    const json=backupWallets(w.storage);
    for(const change of [x=>x.schemaVersion=2,x=>x.kind='other',x=>x.genesisHash='testnet',x=>x.wallets.push(team(1)),
        x=>x.wallets[0].address=addr(9),x=>x.wallets[0].threshold=1,x=>x.wallets[0].signers.reverse(),
        x=>x.wallets[0].mnemonic='unexpected',x=>x.wallets[0].name='X'.repeat(81),x=>x.wallets[0].address='']){
        const item=JSON.parse(json);change(item);
        assert.throws(()=>previewWallets(w.storage,JSON.stringify(item)));
    }
    assert.equal(w.writes(),1);
});
test('stale previews, unreadable storage and write failure never overwrite the saved list',()=>{
    const w=setup(),other=setup();other.store.save(team(2));
    const json=backupWallets(other.storage);
    const plan=previewWallets(w.storage,json);
    w.store.save(team(1));
    assert.throws(()=>applyWallets(w.storage,plan),/changed/i);
    const latest=previewWallets(w.storage,json);
    w.storage.setItem=()=>{throw new Error('quota');};
    assert.throws(()=>applyWallets(w.storage,latest),/save/i);
    assert.deepEqual(w.store.list(),[team(1)]);
    w.storage.getItem=()=>'{';
    assert.throws(()=>previewWallets(w.storage,json),/storage|unreadable/i);
});
