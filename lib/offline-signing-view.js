import {exportRequest,verifyResponse,qrFrames,qrImage,responseQr} from './offline-signing.js';

export const OFFLINE_EXPIRED='Time ran out. Nothing was sent. Start a new review to try again.';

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

// deadline is when the submission service ends this review (ms since the epoch).
// The panel only shows it; the service enforces it and aborts the signal.
export function offlineSigner(root,registry,signal,{deadline,drawQr=qrImage}={}){
    const doc=root.ownerDocument,win=doc.defaultView;
    return {signPayload(payload){
        const request=exportRequest(registry,payload);
        if(signal.aborted)throw new Error('Review cancelled.');
        root.innerHTML=`<section class="call-review">
            <h3>Sign offline</h3>
            <p role="timer" data-offline-time></p>
            <button type="button" class="ui-action" data-offline-download>Save request</button>
            <details><summary>Request JSON</summary><pre data-offline-request tabindex="0" style="max-height:14rem;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere"></pre></details>
            <details data-offline-qr><summary>Show QR · sr25519</summary>
                <img data-offline-image alt="Signing request" style="width:100%;max-width:28rem;image-rendering:pixelated">
                <p data-offline-position></p>
                <button class="ui-action" type="button" data-offline-next hidden>Next frame</button>
            </details>
            <label class="scale-field">Signature or signed transaction<textarea data-offline-reply data-input-kind="code" rows="3" maxlength="300000" autocomplete="off" spellcheck="false"></textarea></label>
            <label class="scale-field">Response file or QR image<input type="file" data-offline-file accept=".json,.txt,image/png,image/jpeg,image/webp"></label>
            <p role="status" data-offline-status></p>
            <button class="validate-primary" type="button" data-offline-submit>Verify and submit</button>
            <button class="ui-action" type="button" data-offline-cancel>Cancel</button>
        </section>`;
        const el=k=>root.querySelector('[data-offline-'+k+']'),reply=el('reply'),status=el('status');
        const json=JSON.stringify(request,null,2);
        el('request').textContent=json;el('download').focus();
        return new Promise((resolve,reject)=>{
            let frames,index=0,drawing=0,closed=false,expired=false,edit=0,clock;
            const finish=signature=>{
                if(closed)return;
                closed=true;clearInterval(clock);signal.removeEventListener('abort',cancel);root.replaceChildren();
                if(signature)resolve({id:1,signature});else reject(new Error('Offline signing cancelled.'));
            };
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
            reply.oninput=()=>{edit++;status.textContent='';};
            el('file').onchange=async()=>{
                const file=el('file').files?.[0];el('file').value='';
                if(!file)return;
                const token=++edit;reply.value='';status.textContent='Reading response…';
                try{
                    const text=await readResponse(win,file);
                    if(closed||edit!==token)return;
                    reply.value=text;status.textContent='Response loaded. Verify before submitting.';
                }catch{if(!closed&&edit===token)status.textContent='Choose a signed file or clear QR image.';}
            };
            el('submit').onclick=()=>{
                // A sleeping or frozen tab may not have run the timer: read the clock now.
                if(deadline!=null)tick();
                if(closed||expired)return;
                try{finish(verifyResponse(registry,payload,reply.value));}
                catch{status.textContent='Response does not match this request. Check the signer and payload.';}
            };
            const tick=()=>{
                const left=Math.max(0,Math.ceil((deadline-Date.now())/1000));
                el('time').textContent='Time left '+Math.floor(left/60)+':'+String(left%60).padStart(2,'0');
                if(left)return;
                expired=true;edit++;clearInterval(clock);
                for(const k of ['download','reply','file','submit'])el(k).disabled=true;
                status.textContent=OFFLINE_EXPIRED;
            };
            if(deadline==null)el('time').hidden=true;
            else{
                clock = setInterval(tick, 1000);
                tick();
            }
        });
    }};
}
