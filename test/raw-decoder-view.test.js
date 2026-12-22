import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { bodyOf } from './helpers/source.js';
import { loadFixture, registryFromMetadata } from './helpers/extrinsic-builders.js';
import { decoderPageHtml, mountRawDecoder } from '../lib/raw-decoder-view.js';
const fixture = loadFixture('metadata-mainnet-394.json');
const registry = registryFromMetadata(fixture.metadata);
const api = { genesisHash:fixture.genesisHash,runtimeVersion:fixture,registry };
function setup() {
    const win = new Window({url:'https://example.org/decode'});
    const doc = win.document;
    doc.body.innerHTML='<div id="raw"></div>';
    const q = s=>doc.querySelector(s);
    let tick, source=api;
    const downloads=[];
    const ui=mountRawDecoder(q('#raw'),{getApi:()=>source, watch:fn=>{tick=fn;return ()=>{tick=null;};},
        download:(...a)=>downloads.push(a)});
    const field=(s,v,ev='input')=>{const el=q(s);assert.ok(el,s);el.value=v;el.dispatchEvent(new win.Event(ev,{bubbles:true}));};
    const run=async()=>{q('[data-raw-run]').click();await new Promise(resolve=>setImmediate(resolve));};
    return {win,doc,q,downloads,field,run,tick:()=>tick?.(), api:value=>{source=value;},
        close:async()=>{ui.destroy();assert.equal(tick,null);await win.happyDOM.close();}};
}
test('explicit type, malformed input, focus, exact downloads and stale results',async()=>{
    const x=setup();
    try {
        x.field('[data-raw-kind]','call','change');
        x.field('[data-raw-input]','0x00');
        await x.run();
        assert.ok(x.q('[data-raw-status]').textContent);
        assert.equal(x.q('[data-raw-edit]'),null);
        x.field('[data-raw-input]','0x0000081234');
        await x.run();
        assert.equal(x.q('[data-raw-output] h3').textContent,'System.remark');
        assert.ok(x.doc.activeElement===x.q('[data-raw-output] h3'));
        assert.match(x.q('[data-raw-edit]').href,/\/runtime#call=v1/);
        x.q('[data-raw-json]').click(); x.q('[data-raw-hex]').click();
        assert.equal(JSON.parse(x.downloads[0][1]).runtime.specVersion,394);
        assert.equal(x.downloads[1][1],'0x0000081234');
        x.tick(); assert.equal(x.q('[data-raw-edit]'),null);
        await x.run();
        x.field('[data-raw-input]','0x00');
        assert.equal(x.q('[data-raw-output]').textContent,'');
    } finally {await x.close();}
});
test('late archive reads cannot repopulate edited results',async()=>{
    const x=setup();
    try{
        let resume;
        x.api({...api,rpc:{chain:{getBlockHash:async()=>fixture.blockHash},
            state:{getMetadata:()=>new Promise(r=>{resume=r;}),getRuntimeVersion:async()=>fixture}}});
        x.field('[data-raw-source]','archive','change');
        x.field('[data-raw-block]','123');
        x.field('[data-raw-kind]','call','change');
        x.field('[data-raw-input]','0x0000081234');
        await x.run();
        x.field('[data-raw-input]','0x00');
        resume({toHex:()=>fixture.metadata});
        await new Promise(r=>setImmediate(r));
        assert.equal(x.q('[data-raw-edit]'),null);
        assert.equal(x.q('[data-raw-run]').disabled,false);
    } finally {await x.close();}
});
test('production Decode page keeps block controls and cleans up the raw panel',async()=>{
    const win=new Window({url:'https://example.org/decode'});
    win.document.body.innerHTML='<main id="decode-page-content"></main>';
    const clean=[];
    const context=vm.createContext({document:win.document,window:win,URLSearchParams,globalApi:api,
        stakingEscapeHtml:s=>s,downloadStakingBlob:()=>{},decoderPageHtml,mountRawDecoder,pageScope:{add:fn=>clean.push(fn)},
        capabilitySession:{error:()=>null,subscribe:()=>()=>{}}});
    const script=readFileSync(new URL('../script.js',import.meta.url),'utf8');
    vm.runInContext('async '+bodyOf(script,'renderDecodePage'),context);
    try{
        await context.renderDecodePage();
        assert.ok(win.document.getElementById('dec-run'));
        assert.ok(win.document.querySelector('[data-raw-input]'));
        clean.forEach(fn=>fn());
        assert.equal(win.document.querySelector('[data-raw-input]'),null);
    } finally {await win.happyDOM.close();}
});
