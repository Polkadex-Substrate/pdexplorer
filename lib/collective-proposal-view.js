import {holdReviewed} from './close-control.js';
import {collectiveProposal} from './collective-proposal.js';
import {submitReviewedCall} from './reviewed-call-submit.js';
import {confirmCallReview} from './call-review-view.js';

export function mountCollectivePanel(root,{getContext,getSigner,watch,composed,body}) {
    root.innerHTML=`<details data-motion-panel><summary>Collective motions</summary>
        <div data-motion-fields>
            <label class="scale-field">Body<select data-motion-body>
                <option value="council">Council</option><option value="technicalCommittee">Technical Committee</option>
            </select></label>
            <label class="scale-field">Action<select data-motion-action>
                <option value="propose">Propose a call</option><option value="execute">Execute as member</option>
                <option value="release">Release proposal hold</option><option value="changeKey">Change my member key</option>
                <optgroup label="Technical Membership">
                    <option value="addMember">Add member</option><option value="removeMember">Remove member</option>
                    <option value="swapMember">Swap member</option><option value="resetMembers">Replace roster</option>
                    <option value="setPrime">Set prime</option><option value="clearPrime">Clear prime</option>
                </optgroup>
            </select></label>
            <div data-motion-call>
                <button class="ui-action" type="button" data-motion-use>Use encoded call</button>
                <label class="scale-field">Motion call (hex)<textarea data-motion-hex data-input-kind="hex" rows="3" spellcheck="false"></textarea></label>
            </div>
            <label class="scale-field">Threshold<input inputmode="numeric" data-input-kind="integer" data-motion-threshold value="2"></label>
            <label class="scale-field">Proposal hash<input data-motion-hash data-input-kind="hex"></label>
            <label class="scale-field"><span data-motion-title></span><textarea data-motion-who data-input-kind="address" rows="2"></textarea></label>
            <label class="scale-field">New member<input data-motion-other data-input-kind="address"></label>
            <button type="button" class="ui-action" data-motion-review>Review motion</button>
        </div>
        <p role="status" data-motion-status></p><div data-motion-confirm></div>
    </details>`;
    const q=name=>root.querySelector('[data-motion-'+name+']');
    const panel=q('panel'),select=q('body'),action=q('action'),button=q('review'),status=q('status');
    let revision=0,controller;
    if (['council','technicalCommittee'].includes(body)) {
        select.value=body;
        panel.open=true;
        panel.scrollIntoView?.();
    }
    function reset(){
        revision++;controller?.abort();button.disabled=false;status.textContent='';
        const council=select.value==='council';
        for(const option of action.options) {
            const visible=option.value==='changeKey'?!council:council || ['propose','execute'].includes(option.value);
            option.hidden=option.disabled=!visible;
        }
        if (action.selectedOptions[0]?.disabled) action.value='propose';
        const a=action.value;
        q('call').hidden=!['propose','execute'].includes(a);
        q('threshold').parentNode.hidden=['execute','release','changeKey'].includes(a);
        q('hash').parentNode.hidden=a!=='release';
        q('who').parentNode.hidden=['propose','execute','release','clearPrime'].includes(a);
        q('title').textContent=a==='resetMembers'?'New roster (one address per line)':a==='changeKey'?'New key':'Member address';
        q('other').parentNode.hidden=a!=='swapMember';
    }
    q('fields').oninput=q('fields').onchange=reset;
    panel.ontoggle=()=>{if(!panel.open)reset();};
    q('use').onclick=()=>{
        reset();q('hex').value=composed();
        if (!q('hex').value) status.textContent='Encode a call under Note a preimage first.';
        q('hex').focus();
    };
    watch?.(reset);
    reset();
    button.onclick=async()=>{
        if(button.disabled)return;
        reset();
        const token=revision,start=getContext();
        controller=new root.ownerDocument.defaultView.AbortController();
        const signal=controller.signal;
        const live=()=>root.isConnected && panel.open && token===revision && start.api===getContext().api
            && start.address===getContext().address && start.revision===getContext().revision;
        const context=()=>({...getContext(),revision:JSON.stringify([getContext().revision,revision,live()])});
        button.disabled=true;
        status.textContent='Checking motion…';
        let pending=false;
        try {await holdReviewed(root,async(reading,sending)=>{
            if(start.error || !start.address || start.source==='multisig') throw new Error(start.error || 'Connect a signing account.');
            const chosen=action.value;
            const membership=['propose','execute','release','changeKey'].includes(chosen)?null:chosen;
            const collective={body:select.value,action:membership?'propose':chosen,membership,
                threshold:q('threshold').value.trim(),hex:q('hex').value,hash:q('hash').value,who:q('who').value,other:q('other').value};
            const built=await collectiveProposal(start.api,start.address,collective);
            if(!live())return;
            const signer=await getSigner();
            if(!live())return;
            const result=await submitReviewedCall({getContext:context,callHex:built.model.hexOuter,origin:{kind:'direct',collective},signer,signal,
                confirm:reading((model,opts)=>confirmCallReview(q('confirm'),model,opts)),
                show:sending(m=>{
                    if(!live())return;
                    pending=['broadcast','sent','inBlock'].includes(m.stage);
                    status.textContent=[m.stageText,m.title,m.body].filter(Boolean).join(' · ');
                    if(m.execution?.execution==='queued') {
                        const link=root.ownerDocument.createElement('a');
                        link.className='item-link';link.textContent='View motion';
                        link.href=(collective.body==='council'?'/council/motion/':'/council/tc-motion/')+built.model.hash;
                        status.append(' · ',link);
                    }
                    button.disabled=pending || m.stage==='signing';
                })});
            if(result.error && live())status.textContent=result.error;
        },signal);}catch(e){if(live())status.textContent=e.message;}
        finally{if(live()&&!pending)button.disabled=false;}
    };
}
