import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { addr } from './helpers/call-review-world.js';
import { createMultisigStore } from '../lib/multisig.js';
import { createMultisigUI } from '../lib/multisig-view.js';
import { backupWallets } from '../lib/multisig-backup.js';
for (const compact of [true,false]) test('wallet backup and import preview, compact='+compact, async()=>{
    const win=new Window({url:'https://example.org', width:320});
    try{
        const root=win.document.body, q=s=>root.querySelector(s),storage=win.localStorage;
        const store=createMultisigStore(storage);
        const wallet=store.save({name:'Local',threshold:2,signers:[addr(1),addr(2)]});
        const files=[];
        const ui=createMultisigUI({store,storage,api:()=>null,selected:()=>addr(1),download:(...args)=>files.push(args)});
        ui.mountAccounts(root,{compact,open:true});
        assert.ok(q('[data-ms-backup]'),'backup disclosure');
        assert.ok(q('.multisig-import'),'manual import remains available');
        q('[data-ms-export]').click();
        assert.equal(files[0][1],backupWallets(storage));
        const json=JSON.parse(files[0][1]);json.wallets[0].name='Team';
        const input=q('[data-ms-import]');
        Object.defineProperty(input,'files',{value:[{size:500,text:async()=>JSON.stringify(json)}]});
        await input.onchange();
        assert.match(q('[data-ms-preview]').textContent,/Local.*Team/);
        assert.equal(store.find(wallet.address).name,'Local');
        const replace=q('[data-ms-preview] input[type=checkbox]');
        assert.equal(replace.checked,false);replace.click();
        q('[data-ms-apply]').click();
        assert.equal(store.find(wallet.address).name,'Team');
    } finally { await win.happyDOM.close(); }
});
// Reset says "My Account, Back up or restore wallets": it is there also while the connected account is a multisig.
test('My Account of a multisig has the backup too, and the backup holds no call data', async()=>{
    const win=new Window({url:'https://example.org', width:320});
    try{
        const root=win.document.body, q=s=>root.querySelector(s),storage=win.localStorage;
        const store=createMultisigStore(storage);
        const wallet=store.save({name:'Local',threshold:2,signers:[addr(1),addr(2)]});
        storage.setItem('pdex_multisig_call:x','{"hex":"0x0400"}');
        const files=[];
        const ui=createMultisigUI({store,storage,api:()=>null,selected:()=>wallet.address,download:(...args)=>files.push(args)});
        await ui.mountPending(root,wallet);
        assert.ok(q('[data-ms-backup]'),'no backup on the multisig page');
        assert.equal(q('[data-ms-backup] summary').textContent,'Back up or restore wallets');
        q('[data-ms-export]').click();
        assert.equal(files.length,1);
        assert.equal(files[0][1],backupWallets(storage));
        assert.doesNotMatch(files[0][1],/0x0400|call/i);
    } finally { await win.happyDOM.close(); }
});
