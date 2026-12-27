import {exportRequest,verifyResponse,qrFrames,qrImage,responseQr,aboutTime} from './offline-signing.js';

export const OFFLINE_EXPIRED='Time ran out. Nothing was sent. Start a new review to try again.';
const STALE_MS=60000;

async function readResponse(win,file){
    if(file.size>4000000)throw new Error('Choose a smaller file.');
    if(!['image/png','image/jpeg','image/webp'].includes(file.type)){
        if(file.size>300000)throw new Error('Choose a signed response file.');
        return file.text();
    }
    const {default:scan}=await import('jsqr');
    const bitmap=await win.createImageBitmap(file);
    try{
        if(bitmap.width*bitmap.height>8000000)throw new Error('Crop the QR image first.');
        const canvas=win.document.createElement('canvas');
        canvas.width=bitmap.width;canvas.height=bitmap.height;
        const ctx=canvas.getContext('2d');
        ctx.drawImage(bitmap,0,0);
        return responseQr(scan(ctx.getImageData(0,0,canvas.width,canvas.height).data,canvas.width,canvas.height));
    }finally{bitmap.close();}
}

// limit comes from the submission service (lib/offline-signing-wait.js): the block
// that ends the wait and the newest head. The panel only shows it; the service
// decides by block height and aborts the signal.
export function offlineSigner(root,registry,signal,{limit,drawQr=qrImage}={}){
    const doc=root.ownerDocument,win=doc.defaultView;
    return {signPayload(payload){
        const request=exportRequest(registry,payload);
        if(signal.aborted)throw new Error('Review cancelled.');
        root.innerHTML=`<section class="call-review offline-panel">
            <h3>Sign offline</h3>
            <p role="timer" data-offline-time></p>
            <button type="button" class="ui-action" data-offline-download>Save request</button>
            <details><summary>Request JSON</summary><pre data-offline-request tabindex="0" class="offline-request"></pre></details>
            <label class="scale-field">Signature or signed transaction<textarea data-offline-reply data-input-kind="code" rows="3" maxlength="300000" autocomplete="off" spellcheck="false"></textarea></label>
            <label class="scale-field">Response file or QR image<input type="file" data-offline-file accept=".json,.txt,image/png,image/jpeg,image/webp"></label>
            <p role="status" data-offline-status></p>
            <div class="call-review-actions">
                <button class="validate-primary" type="button" data-offline-submit>Verify and submit</button>
                <button class="validate-secondary" type="button" data-offline-cancel>Cancel</button>
            </div>
            <details data-offline-qr><summary>Show QR · sr25519</summary>
                <img data-offline-image alt="Signing request" class="offline-qr">
                <p data-offline-position></p>
                <button class="validate-secondary" type="button" data-offline-next hidden>Next frame</button>
            </details>
        </section>`;
        const panel=root.firstElementChild;
        const el=k=>root.querySelector('[data-offline-'+k+']'),reply=el('reply'),status=el('status');
        const json=JSON.stringify(request,null,2);
        el('request').textContent=json;el('download').focus();
        return new Promise((resolve,reject)=>{
            let frames,index=0,drawing=0,closed=false,expired=false,edit=0,clock,unwatch;
            const finish=signature=>{
                if(closed)return;
                closed=true;clearInterval(clock);unwatch?.();signal.removeEventListener('abort',cancel);
                if(!signature){panel.remove();reject(new Error('Offline signing cancelled. Nothing was sent.'));return;}
                // The service checks the chain now and aborts the signal when it is done.
                disable('download','next','reply','file','submit','cancel');
                el('time').hidden=true;status.textContent='Checking the signature and the chain…';
                signal.addEventListener('abort',()=>panel.remove(),{once:true});
                resolve({id:1,signature});
            };
            const disable=(...names)=>{for(const k of names)el(k).disabled=true;};
            const loaded=()=>{if(limit)limit.replied=Boolean(reply.value.trim());};
            const cancel=()=>finish(null);
            signal.addEventListener('abort',cancel,{once:true});
            el('cancel').onclick=cancel;
            el('download').onclick=()=>{
                const a=doc.createElement('a');
                a.href=win.URL.createObjectURL(new win.Blob([json],{type:'application/json'}));
                a.download='polkadex-request.json';a.click();win.setTimeout(()=>win.URL.revokeObjectURL(a.href),1000);
            };
            const display=async()=>{
                if(closed||!el('qr').open)return;
                const token=++drawing,at=index,image=el('image'),position=el('position'),next=el('next');
                const stale=()=>closed||token!==drawing;
                if(!image.src)position.textContent='Loading QR…';
                try{
                    frames??=qrFrames(registry,payload);
                    const code=await drawQr(frames[at]);
                    if(stale())return;
                    image.src=code.createDataURL(5,20);image.hidden=false;
                    position.textContent='Frame '+(at+1)+' of '+frames.length;
                    next.hidden=frames.length<2;
                }catch{
                    if(stale())return;
                    image.hidden=next.hidden=true;position.textContent='QR unavailable. Use the request file.';
                }
            };
            el('qr').ontoggle=display;
            el('next').onclick=()=>{index=(index+1)%frames.length;display();};
            reply.oninput=()=>{edit++;status.textContent='';loaded();};
            el('file').onchange=async()=>{
                const file=el('file').files?.[0];el('file').value='';
                if(!file)return;
                const token=++edit;reply.value='';loaded();status.textContent='Reading response…';
                try{
                    const text=await readResponse(win,file);
                    if(closed||edit!==token)return;
                    reply.value=text;loaded();status.textContent='Response loaded. Verify before submitting.';
                }catch{if(!closed&&edit===token)status.textContent='Choose a signed file or clear QR image.';}
            };
            el('submit').onclick=()=>{
                // Whether there is still time is read from the chain by the service.
                if(closed||expired)return;
                try{finish(verifyResponse(registry,payload,reply.value));}
                catch{status.textContent='Response does not match this request. Check the signer and payload.';}
            };
            const tick=()=>{
                const most=(limit.cutoff-limit.head)*limit.blockMs,age=Date.now()-(limit.headAt??Date.now());
                const left=Math.max(0,Math.min(most,most-age));
                el('time').textContent=(left<60000?'Less than a minute':'About '+aboutTime(left))+' left. Ends at block '+limit.cutoff+'.'
                    +(age>=STALE_MS?' No new block seen for a minute. The time shown may be wrong.':'');
            };
            const head=height=>{
                if(height<limit.cutoff){if(!expired)tick();return;}
                if(expired)return;
                expired=true;edit++;clearInterval(clock);el('time').hidden=true;loaded();
                disable('download','reply','file','submit');
                status.textContent=OFFLINE_EXPIRED+(limit.replied?' Destroy the old signed response. It stays valid until block '+limit.death+'.':'');
            };
            if(!limit)el('time').hidden=true;
            else{
                clock = setInterval(tick, 1000);
                unwatch=limit.onHead(head);
                tick();
            }
        });
    }};
}
