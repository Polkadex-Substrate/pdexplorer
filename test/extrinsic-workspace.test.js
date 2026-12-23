import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { mountScaleCallWorkspace } from '../lib/scale-call-view.js';
import { mountExtrinsicWorkspace } from '../lib/extrinsic-workspace.js';
import { chainFixture, reviewWorld, addr } from './helpers/call-review-world.js';
import { shareCall } from '../lib/composer-draft.js';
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
    const copied = [];
    const editor = mountScaleCallWorkspace(q('#editor'), { getContext:ctx });
    const mount = () => mountExtrinsicWorkspace(q('#submit'), { editor, getMetadata, getContext:ctx,
        watch:cb => { change = cb; return () => { change = null; }; },
        multisigs: () => [w.multisig], writeText: async text => copied.push(text),
        getSigner:async () => ({ signPayload:async p => {
            signatures++;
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
    return {w, win, q, ctx, field, encode, wait, copied, signatures:()=>signatures,
        change:()=>change?.(), remount:()=>{ui.destroy();ui=mount();},
        close: async () => {ui.destroy();editor.destroy();w.api.query.system.account=undefined;w.drop();await win.happyDOM.close();} };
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

test('an offline exchange shows its real time left and ends with a plain message, nothing sent and a way to start again',async t=>{
    t.mock.timers.enable({apis:['setTimeout','setInterval','Date'],now:7000000});
    const x=setup(async()=>'0x'+'33'.repeat(32));
    const until=async s=>{for(let i=0;i<400&&!x.q(s);i++)await new Promise(r=>setImmediate(r));assert.ok(x.q(s),s);return x.q(s);};
    try{
        x.encode();x.field('[data-signing-device]','offline');
        x.field('[data-offline-account]',x.w.pair.address,'input');
        x.q('[data-review-call]').click();
        const approve=await until('[data-review-confirm]');
        t.mock.timers.tick(30000);
        x.q('.call-review-ack input').click();approve.click();
        await until('[data-offline-request]');
        assert.equal(x.q('[data-offline-time]')?.textContent,'Time left 1:30','reading the review uses the same two minutes');
        t.mock.timers.tick(90000);
        for(let i=0;i<100;i++)await new Promise(r=>setImmediate(r));
        assert.equal(x.q('[data-offline-request]'),null);
        assert.equal(x.q('[data-call-result]').textContent,'Time ran out. Nothing was sent. Start a new review to try again.');
        assert.equal(x.q('[data-review-call]').disabled,false);
        assert.equal(x.w.submitted.length,0);assert.equal(x.signatures(),0);
    }finally{await x.close();}
});
