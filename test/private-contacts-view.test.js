import test from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { encodeAddress } from '@polkadot/util-crypto';
import { readFileSync } from 'node:fs';
import { startInputActionsObserver, enhanceInputActions } from '../lib/input-actions.js';
import { createContacts } from '../lib/private-contacts.js';
import { mountContacts, pickContact } from '../lib/private-contacts-view.js';
const address = n => encodeAddress(new Uint8Array(32).fill(n),88);
const first = {name:'Private <em>A</em>',address:address(1),group:'Office',notes:'Private note',tags:['friend']};
function setup() {
    const win = new Window({url:'https://example.org/watchlist'}),doc=win.document;
    doc.body.innerHTML='<div id="book"></div><div id="recipient"></div>';
    const book=createContacts(win.localStorage),q=s=>doc.querySelector(s),downloads=[];
    const mount=()=>mountContacts(q('#book'),{book,download:(...args)=>downloads.push(args)});
    const change=(s,text)=>{const el=q(s);assert.ok(el,s);el.value=text;el.dispatchEvent(new win.Event('input',{bubbles:true}));};
    const observer=startInputActionsObserver(doc, {pick:()=>pickContact(doc,book)});
    return {win,doc,q,book,mount,change,downloads,close:async()=>{observer.disconnect();await win.happyDOM.close();}};
}
test('private contact panel supports create, edit, filter, backup and confirmed removal',async()=>{
    const x=setup();
    try {
        x.mount();
        assert.ok(x.q('[data-contact-add]'));
        x.q('[data-contact-add]').click();
        for(const [key,value] of Object.entries(first))x.change('[name="'+key+'"]',String(value));
        x.q('[data-contact-save]').click();
        assert.deepEqual(x.book.list(),[first]);
        assert.equal(x.q('#book em'),null);
        x.change('[data-contact-filter]','friend');
        assert.ok(x.q('[data-contact-edit]'));
        x.change('[data-contact-filter]','absent');
        assert.equal(x.q('[data-contact-edit]'),null);
        x.change('[data-contact-filter]','Office');
        x.q('[data-contact-edit]').click();
        x.change('[name="name"]','New name');
        x.q('[data-contact-save]').click();
        assert.equal(x.book.list()[0].name,'New name');
        x.q('[data-contact-export]').click();
        assert.equal(JSON.parse(x.downloads[0][1]).contacts[0].name,'New name');
        x.q('[data-contact-forget]').click();
        assert.equal(x.book.list().length,1);
        x.q('[data-contact-confirm]').click();
        assert.equal(x.book.list().length,0);
    } finally {await x.close();}
});
test('backup preview shows differences and never writes on file selection',async()=>{
    const x=setup();
    try {
        x.book.save(first); const raw=x.book.backup();x.book.save({...first,name:'Local'},first.address);
        x.mount();
        const file=x.q('[data-contact-import]');
        assert.ok(file);
        Object.defineProperty(file,'files',{value:[new x.win.File([raw],'backup.json')]});
        file.dispatchEvent(new x.win.Event('change',{bubbles:true}));
        await new Promise(resolve=>setImmediate(resolve));
        assert.match(x.q('[data-contact-preview]').textContent,/Local/);
        assert.match(x.q('[data-contact-preview]').textContent,/Private/);
        assert.doesNotMatch(x.q('[data-contact-preview]').textContent, /"address":/);
        assert.equal(x.book.list()[0].name,'Local');
        assert.equal(x.q('[data-contact-policy]').value,'keep');
        x.q('[data-contact-policy]').value='replace';
        x.q('[data-contact-apply]').click();
        assert.equal(x.book.list()[0].name,first.name);
    } finally {await x.close();}
});
for(const id of ['send-to-input','proxy-add-delegate','ms-add-signers','stake-payee-account','treasury-spend-beneficiary']){
    test('full mainnet address only reaches '+id,async()=>{
        const x=setup();
        try {
            x.book.save(first);
            const multi=id==='ms-add-signers',root=x.q('#recipient');
            root.innerHTML=multi?'<textarea id="ms-add-signers" data-input-kind="address-list"></textarea>':'<input id="'+id+'" data-input-kind="address">';
            enhanceInputActions(root);
            const field=x.q('#'+id),values=[];
            if(multi)field.value=address(2);
            field.oninput=()=>values.push(field.value);
            assert.ok(x.q('.ia-contacts'));
            x.q('.ia-contacts').click();
            const choice=x.q('[data-contact-choice]');
            assert.ok(choice);
            assert.ok(choice.textContent.includes(first.address));
            assert.match(choice.textContent,/Polkadex mainnet/);
            assert.ok(!x.q('dialog').textContent.includes(first.notes));
            choice.click();
            await new Promise(resolve=>setImmediate(resolve));
            assert.deepEqual(values,[multi?address(2)+'\n'+first.address:first.address]);
            assert.equal(x.q('dialog'),null);
            assert.ok(!root.innerHTML.includes('Private'));
        } finally {await x.close();}
    });
}
test('production watchlist, transfer, proxy, signer, staking and governance inputs use the shared controls',()=>{
    const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
    const script=read('script.js');
    assert.match(script,/mountContacts\(/);
    assert.match(script,/pickContact\(document/);
    for(const [file,id] of [['index.html','send-to-input'],['index.html','treasury-spend-beneficiary'],
        ['lib/multisig-view.js','ms-add-signers'],['lib/stake-advanced-view.js','stake-payee-account'],['lib/wallet-advanced-view.js','proxy-add-delegate']]){
        assert.ok(new RegExp('id="'+id+'"[^>]*data-input-kind="address').test(read(file)),id);
    }
});

test('the contact picker keeps Tab and Escape out of an underlying transfer dialog',async()=>{
    const x=setup();
    try {
        x.book.save(first);
        let stolen=0;
        x.doc.addEventListener('keydown',()=>stolen++);
        const result=pickContact(x.doc,x.book);
        for(const key of ['Tab','Escape']) x.q('dialog input').dispatchEvent(new x.win.KeyboardEvent('keydown',{key,bubbles:true}));
        x.q('[data-close]')?.click();
        assert.equal(await result,null);
        assert.equal(stolen,0);
    } finally { await x.close(); }
});
test('changing the recipient before the picker returns preserves the newer address',async()=>{
    const x=setup();
    try {
        x.book.save(first);
        const root=x.q('#recipient');
        root.innerHTML='<input data-input-kind="address">';
        enhanceInputActions(root);
        x.q('.ia-contacts').click();
        const target=x.q('#recipient input');target.value=address(3);
        x.q('[data-contact-choice]').click();
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(target.value,address(3));
    } finally {await x.close();}
});

test('a contact removed in another tab cannot be inserted from an old picker',async()=>{
    const x=setup();
    try {
        x.book.save(first);
        const result=pickContact(x.doc,x.book);
        x.book.forget(first.address);
        x.q('[data-contact-choice]').click();
        x.q('[data-close]')?.click();
        assert.equal(await result,null);
    } finally {await x.close();}
});