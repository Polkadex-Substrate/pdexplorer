import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { of, throwError } from 'rxjs';
import { mountScaleCallWorkspace } from '../lib/scale-call-view.js';
import { mountExtrinsicWorkspace } from '../lib/extrinsic-workspace.js';
import { chainFixture, reviewWorld, addr } from './helpers/call-review-world.js';
import { shareCall } from '../lib/composer-draft.js';
import { createActivity } from '../lib/transaction-activity.js';
let chain;
before(async () => { chain = await chainFixture(); });
after(async () => { await chain.disconnect(); });
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
function setup(getMetadata) {
    const w = reviewWorld(chain);
    const win = new Window({ url:'https://example.org/runtime?secret=private', width:320 });
    const doc = win.document;
    doc.body.innerHTML = '<div id="editor"></div><div id="submit"></div>';
    const q = s => doc.querySelector(s);
    const ctx = () => ({ ...w.context(), registry:w.api.registry, metadata:w.api.runtimeMetadata,
        specVersion:394, transactionVersion:3, genesisHash:w.api.genesisHash.toHex(), source:'private-source' });
    let change, signatures = 0;
    const x = {};
    const copied = [];
    const editor = mountScaleCallWorkspace(q('#editor'), { getContext:ctx });
    const mount = () => mountExtrinsicWorkspace(q('#submit'), { editor, getMetadata, getContext:ctx,
        watch:cb => { change = cb; return () => { change = null; }; },
        multisigs: () => [w.multisig], writeText: async text => copied.push(text),
        getSigner:async () => ({ signPayload:async p => {
            signatures++;
            if(x.fail)throw x.fail;
            return { id:0, signature:w.api.registry.createType('ExtrinsicPayload',p,{version:p.version}).sign(w.pair).signature };
        } }) });
    let ui = mount();
    const field = (s, value, type='change') => {
        const el = q(s); assert.ok(el,s); el.value = value;
        el.dispatchEvent(new win.Event(type,{bubbles:true}));
    };
    const encode = () => {
        field('[data-scale-pallet]', 'System'); field('[data-scale-method]','remark');
        field('[data-scale-path="args.remark"]','0x1234','input');
        q('[data-scale-encode]').click();
        assert.ok(q('[data-scale-output]').value);
    };
    const wait = async s => {
        for (let i=0;i<80 && !q(s);i++) await tick();
        assert.ok(q(s),s+' missing: '+q('#submit').textContent); return q(s);
    };
    return Object.assign(x,{w, win, q, ctx, field, encode, wait, copied, signatures:()=>signatures,
        change:()=>change?.(), remount:()=>{ui.destroy();ui=mount();},
        close: async () => {ui.destroy();editor.destroy();w.api.query.system.account=undefined;w.drop();await win.happyDOM.close();} });
}
for (const kind of ['direct','proxy','multisig']) test(kind+' uses exact shared review, with no signature on cancel',async () => {
    const x=setup();
    try {
        x.encode();
        x.field('[data-origin]',kind);
        if(kind==='proxy') {
            x.w.state.proxies=[{delegate:x.w.pair.address,proxyType:'Any',delay:'0'}];
            x.field('[data-real]',addr(5),'input'); x.field('[data-proxy-type]','Any');
        }
        if(kind==='multisig') x.field('[data-multisig]',x.w.multisig.address);
        x.q('[data-review-call]').click();
        const inner = await x.wait('[data-review-inner]');
        assert.equal(inner.value,x.q('[data-scale-output]').value);
        assert.equal(x.q('.call-review dd').textContent,kind);
        assert.equal(x.q('[data-review-confirm]').disabled,true);
        x.q('[data-review-cancel]').click(); await tick();
        assert.equal(x.signatures(),0);
        assert.equal(x.w.submitted.length,0);
        assert.equal(x.q('[data-scale-path="args.remark"]').value,'0x1234');
    } finally {await x.close();}
});
test('one confirmed action submits once, through the resolved wallet',async () => {
    const x=setup();
    try {
        x.encode(); const button=x.q('[data-review-call]'); assert.ok(button); button.click(); button.click();
        await x.wait('[data-review-confirm]');
        x.q('.call-review input[type=checkbox]').click(); x.q('[data-review-confirm]').click();
        for(let i=0;i<80 && !x.w.submitted.length;i++) await tick();
        assert.equal(x.signatures(),1); assert.equal(x.w.submitted.length,1);
    } finally {await x.close();}
});
for(const cause of ['account','edit','origin','leave']) test('review cancelled on '+cause, async () => {
    const x=setup();
    try {
        x.encode(); const button=x.q('[data-review-call]'); assert.ok(button); button.click();
        await x.wait('[data-review-confirm]');
        if(cause==='account'){x.w.state.revision+=2;x.change();}
        if(cause==='edit') x.field('[data-scale-path="args.remark"]','0xab','input');
        if(cause==='origin') x.field('[data-origin]','unsigned');
        if(cause==='leave') x.remount();
        await tick();
        assert.equal(x.q('[data-review-confirm]'),null);
        assert.equal(x.signatures(),0); assert.equal(x.w.submitted.length,0);
    } finally {await x.close();}
});
test('explicit save and call-only link restore editable fields without wallet state or automatic execution',async () => {
    const x=setup();
    try {
        x.encode(); assert.ok(x.q('[data-save-call]')); x.q('[data-save-call]').click();
        x.q('[data-share-call]').click(); await tick();
        const link=new URL(x.copied[0]);
        assert.equal(link.pathname,'/runtime'); assert.equal(link.search,'');
        assert.ok(!link.href.includes('private')); assert.ok(!link.href.includes(x.w.pair.address));
        x.field('[data-scale-path="args.remark"]','0xab','input');
        x.q('[data-load-call]').click();
        assert.equal(x.q('[data-scale-path="args.remark"]').value,'0x1234');
        x.win.location.hash=shareCall(x.ctx(),x.w.callHex); x.remount();
        assert.equal(x.q('[data-scale-path="args.value"]').value,'9007199254740993');
        assert.equal(x.q('[data-scale-output]').value,'');
        assert.equal(x.signatures(),0); assert.equal(x.w.submitted.length,0);
    } finally {await x.close();}
});
test('unsigned mode needs explicit confirmation and never requests wallet signing',async () => {
    const x=setup();
    try {
        x.w.api.at=async()=>({query:x.w.api.query,runtimeVersion:x.w.api.runtimeVersion,call:{taggedTransactionQueue:{validateTransaction:async()=>({isOk:true})}}});
        x.w.state.address=null;
        x.encode(); x.field('[data-origin]','unsigned'); x.q('[data-review-call]').focus(); x.q('[data-review-call]').click();
        const cancel=await x.wait('[data-unsigned-cancel]');
        assert.match(x.q('#submit').textContent,/remark/);
        cancel.click();await tick();
        assert.ok(x.win.document.activeElement === x.q('[data-review-call]'));
        assert.equal(x.signatures(),0); assert.equal(x.w.submitted.length,0);
    } finally {await x.close();}
});

test('an encoded root-only call explains the restriction before wallet access', async () => {
    const x = setup();
    try {
        x.field('[data-scale-pallet]', 'System');
        x.field('[data-scale-method]', 'set_code');
        x.field('[data-scale-path="args.code"]', '0x1234', 'input');
        x.q('[data-scale-encode]').click();
        assert.ok(x.q('[data-scale-output]').value);
        assert.equal(x.q('[data-review-call]').disabled, true);
        assert.match(x.q('[data-authority]').textContent, /privileged or unverified/i);
        x.field('[data-origin]', 'proxy');
        assert.equal(x.q('[data-review-call]').disabled, true);
    } finally { await x.close(); }
});

test('transaction activity stores only references and supports explicit draft restore and forgetting',async()=>{
    const x=setup();
    try {
        x.encode();
        const hex=x.q('[data-scale-output]').value;
        x.q('[data-save-call]').click(); await tick();
        assert.ok(x.q('[data-activity-list]'));
        assert.match(x.q('[data-activity-list]').textContent,/Draft/);
        assert.ok(!x.win.localStorage.getItem('pdex.activity.v1').includes(hex));
        x.field('[data-scale-path="args.remark"]','0xab','input');
        x.q('[data-activity-restore]').click();
        assert.equal(x.q('[data-scale-path="args.remark"]').value,'0x1234');
        assert.equal(x.signatures(),0);
        x.q('[data-activity-forget]').click();
        assert.equal(x.q('[data-activity-restore]'),null);
    } finally {await x.close();}
});
test('signing, cancellation and explicit retry return to review without opening the wallet',async()=>{
    const x=setup();
    try {
        x.encode(); x.q('[data-review-call]').click();
        await x.wait('[data-review-confirm]');
        assert.match(x.q('[data-activity-list]').textContent,/Awaiting signature/);
        x.q('[data-review-cancel]').click(); await tick();
        assert.match(x.q('[data-activity-list]').textContent,/Cancelled|Failed/);
        x.q('[data-activity-retry]').click();await tick();
        assert.equal(x.signatures(),0);
        assert.equal(x.w.submitted.length,0);
        assert.ok(x.q('[data-scale-output]').value);
    } finally {await x.close();}
});
test('a real mock submission appears with its hash and survives a remount without another wallet request',async()=>{
    const x=setup();
    try {
        x.encode(); x.q('[data-review-call]').click();
        await x.wait('[data-review-confirm]');
        x.q('.call-review input[type=checkbox]').click(); x.q('[data-review-confirm]').click();
        for(let i=0;i<80 && !x.w.submitted.length;i++) await tick();
        const hash=x.w.api.registry.createType('Extrinsic',x.w.submitted[0]).hash.toHex();
        assert.ok(x.q('[data-activity-list]'));
        assert.ok(x.q('[data-activity-list]').textContent.includes(hash));
        assert.ok(!x.win.localStorage.getItem('pdex.activity.v1').includes(x.w.submitted[0]));
        x.remount(); await tick();
        assert.ok(x.q('[data-activity-list]').textContent.includes(hash));
        assert.equal(x.signatures(),1);
        assert.equal(x.w.submitted.length,1);
    } finally {await x.close();}
});
for(const [type,words] of [['Dropped',/One node dropped/],[{Usurped:'0x'+'11'.repeat(32)},/One node replaced/]]) test('a transaction one node gave up can still go through ('+String(words)+'): its activity is uncertain, offers a check and no retry',async()=>{
    const x=setup();
    try {
        const status=type=>x.w.api.registry.createType('ExtrinsicStatus',type);
        x.w.api.rpc.author.submitAndWatchExtrinsic=ext=>{x.w.submitted.push(ext.toHex());return of(status('Ready'),status(type));};
        x.encode(); x.q('[data-review-call]').click();
        await x.wait('[data-review-confirm]');
        x.q('.call-review input[type=checkbox]').click(); x.q('[data-review-confirm]').click();
        for(let i=0;i<80 && !words.test(x.q('#submit').textContent);i++) await tick();
        assert.match(x.q('#submit').textContent,new RegExp('Not confirmed · .*'+words.source));
        assert.match(x.q('[data-activity-list]').textContent,/Uncertain/);
        assert.doesNotMatch(x.q('[data-activity-list]').textContent,/Failed/);
        assert.ok(x.q('[data-activity-refresh]'));
        assert.equal(x.q('[data-activity-retry]'),null);
    } finally {await x.close();}
});
test('the node refused it because one with the same number is pending: the words that stay have the heading',async()=>{
    const x=setup();
    try {
        x.w.api.rpc.author.submitAndWatchExtrinsic=ext=>{x.w.submitted.push(ext.toHex());return throwError(()=>new Error('1014: Priority is too low: (1 vs 1)'));};
        x.encode(); x.q('[data-review-call]').click();
        await x.wait('[data-review-confirm]');
        x.q('.call-review input[type=checkbox]').click(); x.q('[data-review-confirm]').click();
        for(let i=0;i<80 && !/Uncertain/.test(x.q('[data-activity-list]').textContent);i++) await tick();
        for(let i=0;i<80 && !/Not confirmed\. /.test(x.q('#submit').textContent);i++) await tick();
        assert.match(x.q('#submit').textContent,/Not confirmed\. The node did not take this transaction/);
        assert.equal(x.w.submitted.length,1);
    } finally {await x.close();}
});
test('one node gave it up before the sending returned: the words that stay keep the link to look it up',async()=>{
    const x=setup();
    try {
        const {api}=x.w, original=api.tx, status=t=>api.registry.createType('ExtrinsicStatus',t), txHash={toHex:()=>'0x'+'22'.repeat(32)};
        const text=()=>x.q('#submit').textContent, until=async ok=>{for(let i=0;i<200 && !ok();i++)await tick();assert.ok(ok(),text());};
        let shown='';
        api.tx=Object.assign(call=>Object.assign(original(call),{send:async got=>{
            const read=api.rpc.chain.getHeader; let block=false;
            api.rpc.chain.getHeader=async()=>{const h=await read();setTimeout(()=>{block=true;},0);return h;};
            got({status:status('Ready'),events:[],txHash}); await until(()=>block);   // the block it was sent at is known
            got({status:status('Dropped'),events:[],txHash}); await until(()=>/Not confirmed · /.test(text()));
            shown=text();
            return ()=>{};
        }}),original);
        x.encode(); x.q('[data-review-call]').click();
        await x.wait('[data-review-confirm]');
        x.q('.call-review input[type=checkbox]').click(); x.q('[data-review-confirm]').click();
        await until(()=>/Not confirmed\. /.test(text()));
        assert.match(shown,/Look up the transaction/);
        const line=[...x.q('#submit').querySelectorAll('[role="status"]')].find(e=>/^Not confirmed\. /.test(e.textContent)), links=[...line.querySelectorAll('a')];
        assert.deepEqual(links.map(a=>[a.textContent,a.getAttribute('href')]),[['Look up the transaction','/tx/256/0x'+'22'.repeat(32)]]);
    } finally {await x.close();}
});
test('a failure in a block is recorded as one',async()=>{
    const x=setup();
    try {
        const {api}=x.w, original=api.tx, row=()=>JSON.parse(x.win.localStorage.getItem('pdex.activity.v1')||'[{}]')[0];
        const dispatchError=api.registry.createType('DispatchError','CannotLookup');
        api.tx=Object.assign(call=>Object.assign(original(call),{send:async got=>{
            got({status:api.registry.createType('ExtrinsicStatus',{InBlock:'0x'+'11'.repeat(32)}),events:[],dispatchError,txHash:{toHex:()=>'0x'+'22'.repeat(32)}});
            return ()=>{};
        }}),original);
        x.encode(); x.q('[data-review-call]').click();
        await x.wait('[data-review-confirm]');
        x.q('.call-review input[type=checkbox]').click(); x.q('[data-review-confirm]').click();
        for(let i=0;i<80 && row().stage!=='failed';i++) await tick();
        assert.deepEqual([row().stage,row().execution],['failed','failed'],x.q('#submit').textContent);
    } finally {await x.close();}
});
test('an end before anything was sent is never recorded as uncertain, also for a moment',async()=>{
    const x=setup();
    try {
        x.fail=new Error('WebSocket is not connected');
        const stages=[], store=x.win.Storage.prototype, set=store.setItem;
        store.setItem=function(k,v){for(const m of String(v).matchAll(/"stage":"(\w+)"/g))stages.push(m[1]);return set.call(this,k,v);};
        x.encode(); x.q('[data-review-call]').click();
        await x.wait('[data-review-confirm]');
        x.q('.call-review input[type=checkbox]').click(); x.q('[data-review-confirm]').click();
        for(let i=0;i<80 && !/Failed/.test(x.q('[data-activity-list]').textContent);i++) await tick();
        assert.match(x.q('[data-activity-list]').textContent,/Failed/);
        assert.ok(stages.includes('signing') && !stages.includes('uncertain'),stages.join());
        assert.equal(x.w.submitted.length,0);
        assert.ok(x.q('[data-activity-retry]'));
    } finally {await x.close();}
});
test('multiple tab drafts restore after remount, and forgetting one removes its data',async()=>{
    const x=setup();
    try{
        x.encode();
        x.q('[data-save-call]').click();await tick();
        x.field('[data-scale-path="args.remark"]','0xaaaa','input');
        x.q('[data-scale-encode]').click();
        x.q('[data-save-call]').click();await tick();
        x.remount();
        const rows=()=>[...x.win.document.querySelectorAll('[data-activity-restore]')];
        assert.equal(rows().length,2);
        rows()[1].click();await tick();
        assert.equal(x.q('[data-scale-path="args.remark"]').value,'0x1234');
        x.q('[data-activity-forget]').click();
        assert.equal(rows().length,1);
        assert.ok(!Object.values(x.win.sessionStorage).some(v=>String(v).endsWith('aaaa')));
    }finally{await x.close();}
});
test('the pending transaction can enter explicit replacement review while its watcher stays active',async()=>{
    const x=setup();
    try {
        x.encode();x.q('[data-review-call]').click();
        await x.wait('[data-review-confirm]');
        x.q('.call-review input[type=checkbox]').click();x.q('[data-review-confirm]').click();
        await x.wait('[data-activity-replace]');
        await tick();
        const field=x.q('[data-activity-list] input');
        field.value='100';
        x.q('[data-activity-replace]').click();
        assert.equal(x.q('[data-review-call]').textContent,'Review replacement',x.q('[data-activity-message]').textContent);
        assert.ok(x.q('[data-signing-options]').hidden,'Replacement uses the pending nonce and its own tip');
        assert.equal(x.signatures(),1);assert.equal(x.w.submitted.length,1);
    }finally{await x.close();}
});
test('delayed proxy review shows the hash, delay and reserve, and changing actions cancels review',async()=>{
    const x=setup();
    try{
        x.encode(); x.field('[data-origin]','proxy');
        x.w.state.proxies=[{delegate:x.w.pair.address,proxyType:'Any',delay:12}];
        x.w.api.query.proxy.announcements=async()=>[[],0];
        x.field('[data-real]',addr(5),'input'); x.field('[data-proxy-type]','Any');
        x.field('[data-proxy-action]','announce');
        x.q('[data-review-call]').click(); await x.wait('[data-review-inner]');
        const review=x.q('.call-review').textContent;
        assert.match(review,/12 blocks/); assert.match(review,/4\.59 PDEX/);
        assert.match(review,/Call hash0x[0-9a-f]{64}/);
        assert.doesNotMatch(review,/Multisig approval deposit/);
        x.field('[data-proxy-action]','reject');
        assert.equal(x.q('.call-review'),null);
        assert.equal(x.q('[data-delegate]').closest('label').hidden,false);
        assert.equal(x.signatures(),0);
    } finally {await x.close();}
});
test('remove all proxies needs an extra acknowledgement before the wallet opens',async()=>{
    const x=setup();
    try{
        x.w.state.proxies=[{delegate:addr(7),proxyType:'Any',delay:0}];
        x.field('[data-scale-pallet]','Proxy');x.field('[data-scale-method]','remove_proxies');
        x.q('[data-scale-encode]').click();
        assert.equal(x.q('[data-review-call]').disabled,false);
        x.q('[data-review-call]').click(); await x.wait('[data-review-inner]');
        x.q('.call-review-ack input').click();
        assert.equal(x.q('[data-review-confirm]').disabled,true);
        x.q('[data-remove-proxies-ack]').click();
        assert.equal(x.q('[data-review-confirm]').disabled,false);
        x.q('[data-review-cancel]').click();
        assert.equal(x.signatures(),0);
    } finally {await x.close();}
});
test('recovered origin shows signer and lost account with the exact wrapper',async()=>{
    const x=setup();
    try{
        const lost=addr(9);
        x.w.api.query.recovery={proxy:async()=>({isSome:true,unwrap:()=>lost})};
        x.encode();x.field('[data-origin]','recovered');
        x.field('[data-recovered]',lost,'input');
        x.q('[data-review-call]').click();
        const review=await x.wait('.call-review');
        assert.ok(review.textContent.includes(lost));
        assert.ok(review.textContent.includes(x.w.pair.address));
        assert.equal(x.w.api.registry.createType('Call',x.q('[data-review-outer]').value).method,'asRecovered');
        x.field('[data-recovered]',addr(8),'input');
        assert.equal(x.q('.call-review'),null);assert.equal(x.signatures(),0);
    }finally{await x.close();}
});

test('advanced options are private, editable and reset on account changes',async()=>{
    const x=setup();
    try {
        x.encode();
        const details=x.q('[data-signing-options]');
        assert.ok(details); assert.equal(details.open,false);
        details.open=true;
        details.dispatchEvent(new x.win.Event('toggle'));
        await tick();
        assert.match(details.textContent,/Next nonce: 5/);
        x.field('[data-sign-tip]','0.000000000007','input');
        x.field('[data-sign-period]','128');
        x.q('[data-review-call]').click();
        const form=await x.wait('.call-review');
        assert.match(form.textContent,/0.000000000007 PDEX/);
        assert.match(form.textContent,/0.00000000013 PDEX/);
        assert.match(form.textContent,/Valid before block384/);
        x.field('[data-sign-tip]','0.0000000000001','input');
        assert.equal(x.q('.call-review'),null);
        x.q('[data-review-call]').click(); await tick();
        assert.match(x.q('[data-call-result]').textContent,/12 decimal/);
        x.change();
        assert.equal(x.q('[data-sign-tip]').value,'');
        x.field('[data-origin]','unsigned');
        assert.ok(details.hidden);
        assert.equal(x.signatures(),0);
    } finally { await x.close(); }
});

test('pure proxy creation opens a separate direct review and cancels on wallet change',async()=>{
    const x=setup();
    try{
        const panel=x.q('[data-pure-panel]');
        assert.ok(panel);
        panel.open=true;
        x.q('[data-pure-review]').click();
        const form=await x.wait('.call-review');
        assert.match(form.textContent,/Create pure proxy/);
        assert.match(form.textContent,/2.61 PDEX/);
        x.change();
        assert.equal(x.q('.call-review'),null);
        assert.equal(x.signatures(),0);
    }finally{await x.close();}
});

test('offline mode needs an explicit account and metadata support, with no wallet fallback',async()=>{
    const x=setup(async()=>null);
    try{
        x.encode();x.field('[data-signing-device]','offline');
        x.field('[data-offline-account]',addr(8),'input');
        await x.q('[data-review-call]').onclick();
        assert.match(x.q('[data-call-result]').textContent,/metadata/i);
        assert.equal(x.signatures(),0);assert.equal(x.w.submitted.length,0);
        x.field('[data-signing-device]','hardware');
        await x.q('[data-review-call]').onclick();
        assert.match(x.q('[data-call-result]').textContent,/metadata/i);
        assert.equal(x.signatures(),0);
    }finally{await x.close();}
});
test('offline export follows review and closes on an account change, before any signature',async()=>{
    const x=setup(async()=>'0x'+'33'.repeat(32));
    try{
        x.encode();x.field('[data-signing-device]','offline');
        x.field('[data-offline-account]',x.w.pair.address,'input');
        x.q('[data-review-call]').click();
        const approve=await x.wait('[data-review-confirm]');
        assert.match(approve.textContent,/offline/i);
        x.q('.call-review-ack input').click();approve.click();
        const request=await x.wait('[data-offline-request]');
        assert.equal(JSON.parse(request.textContent).payload.method,x.q('[data-scale-output]').value);
        x.w.state.revision++;x.change();await tick();
        assert.equal(x.q('[data-offline-request]'),null);
        assert.equal(x.signatures(),0);assert.equal(x.w.submitted.length,0);
    }finally{await x.close();}
});
test('offline signing uses its own account for nonce hints, disconnect removes every reply action',async()=>{
    const x=setup(async()=>'0x'+'33'.repeat(32));
    try{
        x.encode();x.field('[data-signing-device]','offline');
        x.field('[data-offline-account]',addr(8),'input');
        let checked;
        const next=x.w.api.rpc.system.accountNextIndex;
        x.w.api.rpc.system.accountNextIndex=async address=>{checked=address;return next(address);};
        const details=x.q('[data-signing-options]');
        details.open=true;await details.ontoggle();
        assert.equal(checked,addr(8));
        x.q('[data-review-call]').click();
        const approve=await x.wait('[data-review-confirm]');
        x.q('.call-review-ack input').click();approve.click();
        await x.wait('[data-offline-submit]');
        x.w.drop();await tick();
        assert.equal(x.q('[data-offline-submit]'),null);
        assert.equal(x.w.submitted.length,0);
    }finally{await x.close();}
});
test('Spanish labels survive send-as changes without changing the origin or signing',async()=>{
    const x=setup();
    try{
        x.win.localStorage.setItem('pdex_display_v1','{"language":"es"}');
        x.remount();x.encode();
        for(const [kind,label] of [['unsigned','Revisar llamada sin firma'],['direct','Revisar transacción']]){
            x.field('[data-origin]',kind);
            assert.equal(x.q('[data-origin]').value,kind);
            assert.equal(x.q('[data-review-call]').textContent,label);
        }
        assert.equal(x.signatures(),0);
    }finally{await x.close();}
});

const EXPIRED='Time ran out. Nothing was sent. Start a new review to try again.';
const WAITING='Waiting for the offline signature. Nothing is sent until you choose Verify and submit.';
const settle=async(n=100)=>{for(let i=0;i<n;i++)await new Promise(r=>setImmediate(r));};
const eventually=async(ok,what)=>{for(let i=0;i<500&&!ok();i++)await new Promise(r=>setTimeout(r,10));assert.ok(ok(),what);};
async function offlineReview(x,confirm=true){
    const until=async s=>{for(let i=0;i<400&&!x.q(s);i++)await new Promise(r=>setImmediate(r));assert.ok(x.q(s),s+' missing: '+x.q('[data-call-result]').textContent);return x.q(s);};
    x.encode();x.field('[data-signing-device]','offline');
    x.field('[data-offline-account]',x.w.pair.address,'input');
    x.q('[data-review-call]').click();
    const approve=await until('[data-review-confirm]');
    const sign=()=>{
        const p=JSON.parse(x.q('[data-offline-request]').textContent).payload;
        x.q('[data-offline-reply]').value=x.w.api.registry.createType('ExtrinsicPayload',p,{version:p.version}).sign(x.w.pair).signature;
        x.q('[data-offline-submit]').click();
    };
    const go=async()=>{x.q('.call-review-ack input').click();approve.click();return until('[data-offline-request]');};
    if(confirm)await go();
    return {until,sign,go};
}
const rows=x=>JSON.parse(x.win.localStorage.getItem('pdex.activity.v1')||'[]');
const ready=x=>{
    const b=x.q('[data-review-call]');
    assert.equal(b.disabled,false);assert.equal(b.className,'validate-primary');assert.equal(b.getAttribute('aria-busy'),null);
};
test('an offline exchange shows its real time left and ends with a plain message, nothing sent and a way to start again',async t=>{
    t.mock.timers.enable({apis:['setTimeout','setInterval','Date'],now:7000000});
    const x=setup(async()=>'0x'+'33'.repeat(32));
    try{
        const o=await offlineReview(x,false);
        t.mock.timers.tick(30000);
        await o.go();
        assert.equal(x.q('[data-offline-time]')?.textContent,'About 11 min left. Ends at block 314.','reading the review uses the same time');
        t.mock.timers.tick(120000);await settle();
        assert.ok(x.q('[data-offline-request]'),'two minutes no longer end it');
        x.w.head(314);await settle();
        assert.equal(x.q('[data-offline-request]'),null);
        assert.equal(x.q('[data-call-result]').textContent,EXPIRED);
        ready(x);
        assert.equal(x.w.submitted.length,0);assert.equal(x.signatures(),0);
    }finally{await x.close();}
});
test('offline signing uses 64 blocks when the lifetime is blank, a chosen lifetime wins, and the wallet path sets none',async()=>{
    for(const [mode,period,want] of [['offline','',64],['offline','256',256],['wallet','',undefined]]){
        const x=setup(async()=>'0x'+'33'.repeat(32)),info=x.w.api.derive.tx.signingInfo,seen=[];
        x.w.api.derive.tx.signingInfo=(address,nonce,era)=>{seen.push(era);return info(address,nonce,era);};
        try{
            x.encode();x.field('[data-signing-device]',mode);
            if(mode==='offline')x.field('[data-offline-account]',x.w.pair.address,'input');
            x.q('[data-sign-period]').value=period;
            x.q('[data-review-call]').click();await x.wait('[data-review-confirm]');
            assert.equal(seen.at(-1),want,mode+' '+period);
            x.q('[data-review-cancel]').click();await tick();
        }finally{await x.close();}
    }
});
test('a wallet or a hardware extension keeps its own path: tracker first, no new block subscription, no offline time',async()=>{
    for(const mode of ['wallet','hardware']){
        const x=setup(async()=>'0x'+'33'.repeat(32));
        try{
            x.encode();x.field('[data-signing-device]',mode);
            x.q('[data-review-call]').click();const approve=await x.wait('[data-review-confirm]');
            assert.equal(x.w.headWatches(),0,mode);
            assert.match(x.q('[data-call-result]').textContent,/wallet/i,mode+': the tracker already runs');
            assert.doesNotMatch(x.q('.call-review').textContent,/Offline signing/,mode);
            x.q('.call-review-ack input').click();approve.click();await eventually(()=>x.w.submitted.length,mode);
            assert.equal(x.signatures(),1,mode);assert.equal(x.w.submitted.length,1,mode);assert.equal(x.w.headWatches(),0,mode);
        }finally{await x.close();}
    }
});
test('the page says it waits for the offline signature, then that it sends, and gives the button back',async()=>{
    const x=setup(async()=>'0x'+'33'.repeat(32)),said=[];
    const seen=new x.win.MutationObserver(()=>said.push(x.q('[data-call-result]').textContent));
    try{
        const o=await offlineReview(x,false),b=x.q('[data-review-call]');
        seen.observe(x.q('[data-call-result]'),{childList:true,characterData:true,subtree:true});
        const waiting=()=>{
            assert.equal(x.q('[data-call-result]').textContent,WAITING);assert.equal(b.disabled,true);
            assert.equal(b.className,'ui-action');assert.equal(b.getAttribute('aria-busy'),'true');
        };
        waiting();await o.go();waiting();
        o.sign();await eventually(()=>/^Sent to the network/.test(x.q('[data-call-result]').textContent),'sent');
        assert.equal(x.w.submitted.length,1);assert.equal(x.signatures(),0);
        assert.ok(said.includes('Sending the signed transaction…'),said.join(' | '));
        assert.ok(!said.some(s=>/wallet/i.test(s)),said.join(' | '));
        assert.equal(x.q('[data-offline-submit]'),null);
        assert.match(x.q('[data-call-result]').textContent,/^Sent to the network/);assert.equal(b.disabled,true,'watched until it is in a block');
        x.w.state.revision++;x.change();await settle();ready(x);
    }finally{seen.disconnect();await x.close();}
    for(const end of ['cancel','review','expiry','refused','disconnect']){
        const y=setup(async()=>'0x'+'33'.repeat(32));
        try{
            const o=await offlineReview(y,end!=='review');
            assert.equal(y.q('[data-review-call]').getAttribute('aria-busy'),'true');
            if(end==='cancel')y.q('[data-offline-cancel]').click();
            if(end==='review')y.q('[data-review-cancel]').click();
            if(end==='expiry')y.w.head(314);
            if(end==='refused'){y.w.state.nonce='6';o.sign();}
            if(end==='disconnect')y.w.drop();
            await settle();ready(y);
            assert.match(y.q('[data-call-result]').textContent,{cancel:/^Offline signing cancelled\. Nothing was sent\.$/,review:/^Transaction review cancelled\. Nothing was signed\.$/,
                expiry:/^Time ran out\./,refused:/^The signer nonce changed\. Something changed after you signed\. Nothing was sent\./,disconnect:/^The connection to the node dropped\. Nothing was sent\./}[end]);
            assert.equal(y.w.submitted.length,0,end);
            assert.equal(rows(y)[0].stage,'failed',end);
        }finally{await y.close();}
    }
});
test('the activity row is signing while the offline signature is awaited, and the same call cannot be reviewed twice',async()=>{
    const x=setup(async()=>'0x'+'33'.repeat(32));
    try{
        await offlineReview(x);assert.equal(x.q('[data-review-call]').getAttribute('aria-busy'),'true');
        assert.equal(rows(x)[0].stage,'signing');assert.equal(rows(x)[0].nonce,'5');
        const store=createActivity(x.win.localStorage),{genesisHash,signer,callHash,kind}=rows(x)[0];
        assert.throws(()=>store.start({genesisHash,signer,callHash,kind}),/Already pending/);
        x.w.head(314);await settle();assert.equal(rows(x)[0].stage,'failed');
    }finally{await x.close();}
});
test('the offline review states its end block, its time and that the tab must stay open',async()=>{
    for(const [period,time,hint] of [['','11 min',false],['32','5 min',true]]){
        const x=setup(async()=>'0x'+'33'.repeat(32));
        try{
            x.encode();x.field('[data-signing-device]','offline');x.field('[data-offline-account]',x.w.pair.address,'input');
            x.q('[data-sign-period]').value=period;
            x.q('[data-review-call]').click();await x.wait('[data-review-confirm]');
            const text=x.q('.call-review').textContent;
            assert.ok(text.includes('Offline signing must finish before block '+(period?282:314)+', in about '+time+'. The last 6 blocks are kept for sending.'),text.slice(-600));
            assert.ok(text.includes('Keep this tab open and connected. Closing it or losing the connection ends the review.'));
            assert.equal(text.includes('For more time, cancel and choose a longer lifetime under signing options.'),hint);
            assert.equal(text.includes('The fee could not be estimated.'),false);
            x.q('[data-review-cancel]').click();await tick();
        }finally{await x.close();}
    }
});

// A replacement in the workspace: only a block says anything about the older one.
const replacing=async(x,answer)=>{
    const {w}=x, rows=()=>JSON.parse(x.win.localStorage.getItem('pdex.activity.v1')||'[]');
    const until=async(ok,what)=>{for(let i=0;i<200 && !ok();i++)await tick();assert.ok(ok(),what+': '+x.q('#submit').textContent);};
    const go=async()=>{x.q('[data-review-call]').click();await x.wait('[data-review-confirm]');x.q('.call-review input[type=checkbox]').click();x.q('[data-review-confirm]').click();};
    x.encode();await go();await until(()=>w.submitted.length===1&&rows()[0].stage==='submitted','the older one was sent');
    const older=rows()[0], sent=w.api.registry.createType('Extrinsic',w.submitted[0]);
    w.api.rpc.author.pendingExtrinsics=async()=>[{isSigned:true,signer:w.pair.address,nonce:older.nonce,tip:older.tip,hash:older.txHash,method:sent.method}];
    await x.wait('[data-activity-replace]');await tick();
    x.q('[data-activity-list] input').value='100';x.q('[data-activity-replace]').click();
    assert.equal(x.q('[data-review-call]').textContent,'Review replacement',x.q('[data-activity-message]').textContent);
    answer?.();await go();
    const newer=()=>rows().find(r=>r.replaces===older.id);
    await until(()=>newer()&&['failed','included'].includes(newer().stage),'the newer one ended');
    return {newer:newer(),older:rows().find(r=>r.id===older.id)};
};
for(const [name,fail] of [['declined in the wallet',x=>{x.fail=new Error('Cancelled');}],
    ['refused before the sending',x=>{x.fail=new Error('Some words of a wallet');}],
    ['refused by the node',x=>{x.w.api.rpc.author.submitAndWatchExtrinsic=ext=>{x.w.submitted.push(ext.toHex());return throwError(()=>new Error('1010: Invalid Transaction: Transaction has a bad signature'));};}]])
    test('a replacement '+name+' says nothing about the older one, which can still go through',async()=>{
        const x=setup();
        try {
            const {newer,older}=await replacing(x,()=>fail(x));
            assert.deepEqual([newer.stage,newer.execution],['failed',null]);
            assert.ok(['submitted','uncertain'].includes(older.stage),older.stage);
        } finally {await x.close();}
    });
test('a replacement whose failure came with a final block settles the older one, also when only the node says so (dispatchError)',async()=>{
    const x=setup();
    try {
        const {newer,older}=await replacing(x,()=>{
            const {api}=x.w, original=api.tx, dispatchError=api.registry.createType('DispatchError','CannotLookup');
            api.tx=Object.assign(call=>Object.assign(original(call),{send:async got=>{
                got({status:api.registry.createType('ExtrinsicStatus',{Finalized:'0x'+'11'.repeat(32)}),events:[],dispatchError,txHash:{toHex:()=>'0x'+'22'.repeat(32)}});
                return ()=>{};
            }}),original);
        });
        assert.deepEqual([newer.stage,newer.execution],['failed','failed']);
        assert.equal(older.stage,'replaced');
    } finally {await x.close();}
});
test('a replacement that failed in a block that is not final: the older one is not settled yet',async()=>{
    const x=setup();
    try {
        const {newer,older}=await replacing(x,()=>{
            const {api}=x.w, original=api.tx, dispatchError=api.registry.createType('DispatchError','CannotLookup');
            api.tx=Object.assign(call=>Object.assign(original(call),{send:async got=>{
                got({status:api.registry.createType('ExtrinsicStatus',{InBlock:'0x'+'11'.repeat(32)}),events:[],dispatchError,txHash:{toHex:()=>'0x'+'22'.repeat(32)}});
                return ()=>{};
            }}),original);
        });
        assert.deepEqual([newer.stage,newer.execution],['included','failed']);
        assert.equal(older.stage,'submitted');
        assert.ok(x.q('[data-activity-refresh]'));
    } finally {await x.close();}
});
