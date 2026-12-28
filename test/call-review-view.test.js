import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { readFileSync } from 'node:fs';
import { confirmCallReview } from '../lib/call-review-view.js';
const review = { kind:'multisig', intent:'approve', signer:'Signer address', executionAccount:'Multisig address', fee:'123', feeAsset:'PDEX', deposit:'14000000000000',
    depositNote:'Additional call deposits are not estimated.', requirements:'Signed execution account', nonce:'5',era:'0x0500',validUntil:'320',tip:'0',
    callHex:'0x0102',outerHex:'0x0304',call:{section:'balances',method:'transfer',args:[{value:'9007199254740993'}]},
    metadataFingerprint:'metadata',payload:{genesisHash:'genesis',specVersion:'0x18a',transactionVersion:'0x03',metadataHash:null} };
async function world() {
    const win=new Window({width:320});win.document.body.innerHTML='<button id="start">Review</button><div id="root"></div>';
    const start=win.document.getElementById('start');start.focus();const root=win.document.getElementById('root'),abort=new AbortController();
    const decision=confirmCallReview(root,review,{signal:abort.signal});return {win,root,abort,decision,start,close:async()=>{abort.abort();await win.happyDOM.close();}};
}
test('review exposes exact nested call, both accounts, fees, deposit limits and payload identity as text',async()=>{
    const w=await world();try{
        for(const text of ['Signer address','Multisig address','0.000000000123 PDEX','14 PDEX','9007199254740993','320','genesis','Additional call deposits']) assert.ok(w.root.textContent.includes(text),text);
        assert.equal(w.root.querySelector('[data-review-inner]').value,review.callHex);
        assert.equal(w.root.querySelector('[data-review-outer]').value,review.outerHex);
        assert.match(w.root.textContent,/approval.*not.*execut/i);
    }finally{await w.close();}
});
test('confirmation requires acknowledgement, keyboard submission resolves once and restores focus',async()=>{
    const w=await world();try{
        const submit=w.root.querySelector('[data-review-confirm]');assert.ok(submit);assert.equal(submit.disabled,true);
        const check=w.root.querySelector('input[type=checkbox]');assert.ok(check);check.checked=true;check.dispatchEvent(new w.win.Event('change',{bubbles:true}));
        assert.equal(submit.disabled,false);w.root.querySelector('form').dispatchEvent(new w.win.Event('submit',{cancelable:true,bubbles:true}));
        assert.equal(await w.decision,true);assert.equal(w.root.children.length,0);assert.equal(w.win.document.activeElement,w.start);
    }finally{await w.close();}
});
test('Escape, cancel and invalidation all decline without retaining actionable controls',async()=>{
    for(const action of ['escape','cancel','abort']){
        const w=await world();try{
            assert.ok(w.root.querySelector('form'));
            if(action==='escape')w.root.dispatchEvent(new w.win.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
            if(action==='cancel')w.root.querySelector('[data-review-cancel]').click();
            if(action==='abort')w.abort.abort();
            assert.equal(await w.decision,false);assert.equal(w.root.children.length,0);
        }finally{await w.close();}
    }
});
test('untrusted call text cannot create HTML and narrow layout keeps full bytes reachable',async()=>{
    const w=await world();try{
        w.abort.abort();const abort=new AbortController();
        const promise=confirmCallReview(w.root,{...review,requirements:'<img src=x onerror=alert(1)>'},{signal:abort.signal});
        assert.equal(w.root.querySelector('img'),null);assert.ok(w.root.textContent.includes('<img'));
        const style=w.win.document.createElement('style');style.textContent=readFileSync(new URL('../styles.css',import.meta.url),'utf8');w.win.document.head.append(style);
        const input=w.root.querySelector('[data-review-inner]');assert.equal(w.win.getComputedStyle(input).maxWidth,'100%');
        abort.abort();assert.equal(await promise,false);
    }finally{await w.close();}
});

test('opening another review in the same panel cancels the older decision', async () => {
    const w = await world(); const next = new AbortController();
    try {
        const decision = confirmCallReview(w.root, review, { signal: next.signal });
        const settled = await Promise.race([w.decision, new Promise(resolve => setTimeout(() => resolve('pending'), 20))]);
        assert.equal(settled, false, 'the old approval cannot survive a replacement');
        next.abort(); assert.equal(await decision, false);
    } finally { next.abort(); await w.close(); }
});

test('direct payment review avoids irrelevant multisig deposits and retains the deposit warning',async()=>{
    const w=await world();
    try {
        w.abort.abort();
        const stop=new AbortController();
        confirmCallReview(w.root,{...review,kind:'direct',intent:'execute',deposit:'0',
            depositNote:'The shown deposit is the signer’s multisig approval deposit.'},{signal:stop.signal});
        assert.doesNotMatch(w.root.textContent,/multisig approval deposit/i);
        assert.match(w.root.textContent,/additional call deposits/i);
        stop.abort();
    } finally {await w.close();}
});
test('leaving a page removes even an acknowledged review before history restoration',async()=>{
    const w=await world();
    try{
        const box=w.root.querySelector('input[type=checkbox]');box.checked=true;
        box.dispatchEvent(new w.win.Event('change',{bubbles:true}));
        assert.equal(w.root.querySelector('[data-review-confirm]').disabled,false);
        w.win.dispatchEvent(new w.win.Event('pagehide'));
        assert.equal(w.root.children.length,0);
        assert.equal(await w.decision,false);
        assert.equal(w.win.document.activeElement,w.start);
    }finally{await w.close();}
});

test('review acknowledgement and additional risks use the shared checkbox target', async () => {
    const w = await world();
    try {
        const decision = confirmCallReview(w.root, { ...review, staking: { action: 'purgeKeys' } }, { signal: w.abort.signal });
        assert.equal(w.root.querySelectorAll('label.ui-check.call-review-ack input[type=checkbox]').length, 2);
        const [check, risk] = w.root.querySelectorAll('input[type=checkbox]');
        check.click();
        assert.equal(w.root.querySelector('[data-review-confirm]').disabled, true);
        risk.click();
        assert.equal(w.root.querySelector('[data-review-confirm]').disabled, false);
        w.abort.abort();
        assert.equal(await decision, false);
    } finally { await w.close(); }
});

test('phone reviews provide full width actions and a 44px acknowledgement target', async () => {
    const w = await world();
    try {
        const style = w.win.document.createElement('style');
        style.textContent = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
        w.win.document.head.append(style);
        const css = selector => w.win.getComputedStyle(w.root.querySelector(selector));
        assert.equal(css('[data-review-confirm]').width, '100%');
        assert.equal(css('[data-review-cancel]').width, '100%');
        assert.equal(css('.call-review-ack').minHeight, '44px');
    } finally { await w.close(); }
});
