import {readAttempt,prepareAttempt,verifyAttempt,recoveryLabels} from './recovery-attempt.js';
import {confirmCallReview} from './call-review-view.js';
import {submitReviewedCall} from './reviewed-call-submit.js';
import {clearTxLine,showTxResult} from './sign-wait.js';
import {formatPlanck} from './tx-status.js';

export function mountAttempts(root,{getContext,getSigner}) {
    const doc=root.ownerDocument;
    root.innerHTML=`<details class="validate-disclosure" data-attempt-panel>
        <summary>Recovery attempts and access</summary><div class="ui-form">
        <div class="ui-field"><label class="ui-field-label" for="recovery-lost">Account to recover</label>
            <input class="ui-input" id="recovery-lost" data-lost data-input-kind="address" autocomplete="off" spellcheck="false"></div>
        <div class="ui-field"><label class="ui-field-label" for="recovery-rescuer">Rescuer</label>
            <input class="ui-input" id="recovery-rescuer" data-rescuer data-input-kind="address" autocomplete="off" spellcheck="false"></div>
        <button type="button" class="validate-secondary" data-check-attempt>Check attempt</button>
        <div data-attempt-state class="ui-form"></div>
        <p role="status" class="ui-caption multisig-address"></p><div data-attempt-review></div></div>
    </details>`;
    const q=s=>root.querySelector(s),box=q('details'),lost=q('[data-lost]'),rescuer=q('[data-rescuer]');
    const output=q('[data-attempt-state]'),review=q('[data-attempt-review]'),status=q('[role=status]');
    let revision=0,controller,turn=0;
    function reset() {
        revision++;
        controller?.abort();
        output.replaceChildren();
        clearTxLine(status);
    }
    const line=text=>{const p=doc.createElement('p');p.className='multisig-address';p.textContent=text;output.append(p);};
    lost.oninput=rescuer.oninput=reset;
    box.ontoggle=()=>{if(!box.open) reset();};
    q('[data-check-attempt]').onclick=async()=>{
        reset();
        const start=getContext(),token=revision;
        const current=()=>token===revision && root.isConnected && box.open && start.address===getContext().address
            && start.revision===getContext().revision && start.api===getContext().api;
        const input={lost:lost.value.trim(),rescuer:rescuer.value.trim()};
        try {
            if (start.error || !start.address || !start.api) throw new Error(start.error || 'Connect a signing account.');
            status.textContent='Checking recovery…';
            const state=await readAttempt(start.api,start.address,input);
            if (!current()) return;
            status.textContent='';
            line(state.created!=null?'Started at block '+state.created:'No active attempt');
            if (state.threshold) {
                line(state.vouches.length+' of '+state.threshold+' approvals · '+state.delay+' block delay');
                if (state.eligible!==null) line('Earliest claim: block '+state.eligible);
                for(const guardian of state.guardians) line((state.vouches.includes(guardian)?'Vouched: ':'Guardian: ')+guardian);
            }
            if (state.created!=null || state.actions.includes('initiate')) {
                line('Deposit: '+formatPlanck(state.deposit,12,12)+' PDEX. Closing pays the account being recovered.');
            }
            if (state.granted===state.lost) {
                line('Rescuer has access.');
                if (state.signer===state.rescuer) {
                    const link=doc.createElement('a');
                    link.href='/runtime';link.className='item-link';link.textContent='Use Recovered account in Runtime & RPC';
                    output.append(link);
                }
            }
            if (!state.actions.length) line('No action available for the connected account.');
            for (const action of state.actions) {
                const button=doc.createElement('button');
                button.className='validate-secondary';button.type='button';button.dataset.attemptAction=action;
                button.textContent='Review · '+recoveryLabels[action];output.append(button);
                button.onclick=async()=>{
                    if (!current() || button.disabled) return;
                    button.disabled=true;
                    // The line belongs to the newest press: an older one of another button draws nothing any more.
                    const mine=++turn,draws=()=>current() && mine===turn;
                    clearTxLine(status);
                    controller=new doc.defaultView.AbortController();
                    const {signal}=controller;
                    let sent=false;
                    try {
                        const attempt={...input,action};
                        const {model}=await prepareAttempt(start.api,start.address,attempt);
                        if (!current()) return;
                        if (Object.keys(state).some(k=>JSON.stringify(state[k])!==JSON.stringify(model[k]))) throw new Error('Recovery changed. Check again.');
                        const signer=await getSigner();
                        if (!current()) return;
                        const result=await submitReviewedCall({getContext,callHex:model.hex,origin:{kind:'direct',attempt},signer,signal,
                            confirm:(candidate,opts)=>{
                                if (!current() || JSON.stringify(candidate.attempt)!==JSON.stringify(model)) throw new Error('Recovery changed. Check again.');
                                return confirmCallReview(review,candidate,opts);
                            },show:m=>{
                                if (!current()) return;
                                if (draws()) showTxResult(status,m);
                                if (['sent','broadcast','inBlock','finalized'].includes(m.stage)) sent=true;
                                if (!m.execution?.finalized || !m.execution.executed) return;
                                const unknown=()=>{if(draws()) showTxResult(status,'note','Finalized. Check the attempt again to confirm.');};
                                verifyAttempt(start.api,model).then(ok=>{
                                    if (!current()) return;
                                    if (!ok) return unknown();
                                    output.replaceChildren();
                                    if (draws()) showTxResult(status,'ok','Recovery change verified. Check again for available actions.');
                                }).catch(unknown);
                            }});
                        if (draws() && result.error) showTxResult(status,result.end,result.error);
                    } catch(e) {if(draws()) showTxResult(status,null,e.message);}
                    finally {if(current() && !sent) button.disabled=false;}
                };
            }
        } catch(e) {if(current()) status.textContent=e.message;}
    };
    return reset;
}
