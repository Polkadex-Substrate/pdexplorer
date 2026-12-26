import {holdReviewed} from './close-control.js';
import {publicProposal,finalizedProposal} from './public-proposal.js';
import {submitReviewedCall} from './reviewed-call-submit.js';
import {confirmCallReview} from './call-review-view.js';
import {formatPlanck} from './tx-status.js';

export function mountProposalPanel(root,{getContext,getSigner,composed,watch}) {
    const doc=root.ownerDocument;
    root.innerHTML=`<details data-proposal-form>
        <summary>Public proposals</summary>
        <div data-proposal-fields>
            <label class="scale-field">Action<select data-proposal-action>
                <option value="propose">Submit proposal</option>
                <option value="set">Set proposal metadata</option>
                <option value="clear">Clear proposal metadata</option>
                <option value="clearFinished">Clear finished referendum metadata</option>
            </select></label>
            <div data-new-proposal>
                <button type="button" class="ui-action" data-proposal-use>Use call from composer</button>
                <label class="scale-field">Proposed call (hex)<textarea data-proposal-hex data-input-kind="hex" rows="3" spellcheck="false"></textarea></label>
                <label class="scale-field">Call source<select data-representation>
                    <option value="inline">Inline · up to 128 bytes</option>
                    <option value="lookup">Lookup · stored preimage</option>
                </select></label>
            </div>
            <label class="scale-field"><span data-index-title>Proposal number</span><input inputmode="numeric" data-proposal-index data-input-kind="integer"></label>
            <label class="scale-field">Metadata preimage hash<input data-proposal-hash data-input-kind="hex"></label>
            <button class="ui-action" type="button" data-proposal-review>Review</button>
        </div>
        <p class="scale-hint">External proposals, cancellation and veto require governance authority. Only Root can set ongoing referendum metadata.</p>
        <p role="status" data-proposal-result></p><div data-proposal-confirm></div>
    </details>`;
    const q=s=>root.querySelector(s), panel=q('details'), fields=q('[data-proposal-fields]');
    const status=q('[data-proposal-result]'),output=q('[data-proposal-confirm]'),button=q('[data-proposal-review]');
    const action=q('[data-proposal-action]'),index=q('[data-proposal-index]'),hash=q('[data-proposal-hash]');
    const hex=q('[data-proposal-hex]'),representation=q('[data-representation]');
    let revision=0,controller;
    function reset() {
        revision++;controller?.abort();status.textContent='';button.disabled=false;
        q('[data-new-proposal]').hidden=action.value!=='propose';
        index.parentNode.hidden=action.value==='propose';
        q('[data-index-title]').textContent=action.value==='clearFinished'?'Referendum number':'Proposal number';
        hash.parentNode.hidden=action.value!=='set';
    }
    fields.oninput=fields.onchange=reset;
    panel.ontoggle=()=>{if (!panel.open) reset();};
    watch?.(reset);
    reset();
    function use(value,source) {
        action.value='propose';reset();panel.open=true;
        hex.value=value;representation.value=source;
        if (!value) status.textContent='Encode a call under Note a preimage first.';
        hex.focus();
    }
    q('[data-proposal-use]').onclick=()=>use(composed(),'inline');
    function link(text,href) {
        const anchor=doc.createElement('a');anchor.className='item-link';anchor.href=href;anchor.textContent=text;
        status.append(' · ',anchor);
    }
    async function receipt(api,model,outcome,live) {
        try {
            const result=await finalizedProposal(api,model,outcome);
            if (!live()) return;
            if (model.action!=='propose') {status.textContent='Metadata change finalized.';return;}
            const path='/democracy/proposal/'+result.index;
            status.textContent='Proposer '+result.proposer+' · Backing '+formatPlanck(result.backing,12,12)+' PDEX · Awaiting selection for a referendum.';
            link('Proposal #'+result.index,path);
            link(model.representation==='lookup'?'Preimage':'Preimage status','/preimages?hash='+model.hash);
            link('Discussion',path+'#discussion');
        } catch {if (live()) status.textContent='Finalized. Check Democracy to verify the current record.';}
    }
    button.onclick=async()=>{
        if (button.disabled) return;
        reset();
        const token=revision,start=getContext();
        controller=new doc.defaultView.AbortController();
        const signal=controller.signal;
        const live=()=>root.isConnected && revision===token && panel.open && start.api===getContext().api
            && start.address===getContext().address && start.revision===getContext().revision;
        const context=()=>({...getContext(),revision:JSON.stringify([getContext().revision,revision,live()])});
        button.disabled=true;
        status.textContent='Checking proposal…';
        let pending=false;
        try {await holdReviewed(root,async(reading,sending)=>{
            if (start.error || !start.address || start.source==='multisig') throw new Error(start.error || 'Connect a signing account.');
            const proposal=action.value==='propose'?{action:action.value,hex:hex.value.trim(),representation:representation.value}
                :{action:action.value,index:index.value.trim(),hash:hash.value.trim()};
            const built=await publicProposal(start.api,start.address,proposal);
            if (!live()) return;
            const signer=await getSigner();
            if (!live()) return;
            const result=await submitReviewedCall({getContext:context,callHex:built.tx.method.toHex(),
                origin:{kind:'direct',proposal},signer,signal,confirm:reading((model,opts)=>confirmCallReview(output,model,opts)),
                show:sending(m=>{
                    if (!live()) return;
                    pending=['broadcast','sent','inBlock'].includes(m.stage);
                    button.disabled=pending || m.stage==='signing';
                    status.textContent=[m.stageText,m.title,m.body].filter(Boolean).join(' · ');
                    if (m.execution?.finalized && m.execution.executed) void receipt(start.api,built.model,m.execution,live);
                })});
            if (result.error && live()) status.textContent=result.error;
        },signal);} catch(e) {if (live()) status.textContent=e.message;}
        finally {if (live() && !pending) button.disabled=false;}
    };
    return value=>use(value,'lookup');
}
