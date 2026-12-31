import {holdReviewed} from './close-control.js';
import {assetAction,assetState} from './asset-actions.js';
import {assetAmount,assetAddress} from './asset-directory.js';
import {confirmCallReview} from './call-review-view.js';
import {submitReviewedCall} from './reviewed-call-submit.js';
import {addTxResult,clearTxLine,showTxResult} from './sign-wait.js';
import {normalizeMultisig} from './multisig.js';

export function mountAssetActions(root,row,{getContext,getSigner,multisigs,watch}) {
    const doc=root.ownerDocument;
    root.innerHTML=`<details data-asset-actions>
        <summary>Transfer and approvals</summary>
        <div data-action-fields>
            <label class="scale-field">Action<select name="assetAction">
                <option value="transferKeepAlive">Transfer · keep minimum</option>
                <option value="transfer">Transfer · allow closure</option>
                <option value="transferAll">Transfer all</option>
                <option value="approveTransfer">Add allowance</option>
                <option value="cancelApproval">Cancel allowance</option>
                <option value="transferApproved">Use allowance</option>
                <option value="touch">Open asset account</option>
                <option value="touchOther">Open for someone else</option>
                <option value="refund">Refund empty account</option>
                <option value="refundOther">Refund another account</option>
            </select></label>
            <label class="scale-field">Act as<select name="authority">
                <option value="direct">Connected account</option>
                <option value="proxy">Immediate Any proxy</option>
            </select></label>
            <label class="scale-field">Proxied account<input name="real" data-input-kind="address"></label>
            <label class="scale-field">Multisig action<select name="assetMode"><option value="initiate">Start</option><option value="approve">Approve pending</option></select></label>
            <label class="scale-field">Owner<input name="owner" data-input-kind="address"></label>
            <label class="scale-field">Delegate<input name="delegate" data-input-kind="address"></label>
            <label class="scale-field">Recipient<input name="recipient" data-input-kind="address"></label>
            <label class="scale-field">${row.decimals===null?'Amount (raw units)':'Amount'}<input name="amount" data-input-kind="amount" inputmode="decimal"></label>
            <label><input name="keepAlive" type="checkbox" checked> Keep minimum</label>
            <button class="ui-action" type="button" data-allowance>Check allowance</button>
            <button class="validate-primary" type="button" data-asset-review>Review</button>
        </div>
        <p class="ui-caption" role="status" data-action-result></p><div data-asset-confirm></div>
    </details>`;
    const q=s=>root.querySelector(s),field=k=>q('[name="'+k+'"]'),value=k=>field(k).value.trim();
    const button=q('[data-asset-review]'),status=q('[data-action-result]'),review=q('[data-asset-confirm]');
    const lookup=q('[data-allowance]'),panel=q('[data-asset-actions]');
    for (const wallet of multisigs()) {
        const option=doc.createElement('option');
        option.value=wallet.address;option.textContent=wallet.name+' · '+wallet.address;
        field('authority').append(option);
    }
    const fmt=amount=>assetAmount(amount,row.decimals);
    let controller,revision=0;
    function reset() {
        revision++;
        controller?.abort();
        clearTxLine(status);
        button.disabled=lookup.disabled=false;
        button.className='validate-primary';
        const method=value('assetAction'), via=value('authority');
        const show=(key,enabled)=>{field(key).parentNode.hidden=!enabled;};
        show('real',via==='proxy');
        show('assetMode',!['proxy','direct'].includes(via));
        show('owner',method==='transferApproved');
        show('delegate',['approveTransfer','cancelApproval'].includes(method));
        show('recipient',method.startsWith('transfer') || method.endsWith('Other'));
        show('amount',['transferKeepAlive','transfer','transferApproved','approveTransfer'].includes(method));
        show('keepAlive',method==='transferAll');
        lookup.hidden=!['approveTransfer','cancelApproval','transferApproved'].includes(method);
    }
    reset();
    q('[data-action-fields]').oninput=q('[data-action-fields]').onchange=reset;
    panel.ontoggle=()=>{if (!panel.open) reset();};
    watch?.(reset);
    async function act(inspect) {
        reset();
        const token=revision, start=getContext();
        const live=()=>token===revision && root.isConnected && panel.open;
        controller=new doc.defaultView.AbortController();
        const {signal}=controller;
        const context=()=>({...getContext(),revision:JSON.stringify([getContext().revision,revision,live()])});
        const key=context().revision;
        const current=()=>live() && context().revision===key && getContext().api===start.api && getContext().address===start.address;
        button.disabled=lookup.disabled=true;
        button.className='ui-action';
        status.textContent='Checking asset…';
        let tracking=false;
        const work=async(reading,sending)=>{
            if (start.error || !start.api || !start.address || start.source==='multisig') throw new Error(start.error || 'Connect a signing account.');
            const via=value('authority'), action=value('assetAction');
            let origin={kind:'direct'},actor=assetAddress(start.address);
            if (via==='proxy') {
                actor=assetAddress(value('real'));
                origin={kind:'proxy',type:'Any',real:actor};
            } else if (via!=='direct') {
                const multisig=normalizeMultisig(multisigs().find(m=>m.address===via));
                actor=multisig.address;
                origin={kind:'multisig',multisig,mode:value('assetMode')};
            }
            const {pallet,id,decimals}=row;
            if (inspect) {
                const owner=action==='transferApproved'?assetAddress(value('owner')):actor;
                const delegate=action==='transferApproved'?actor:assetAddress(value('delegate'));
                const state=await assetState(start.api,{pallet,id,owner,delegate});
                if (current()) status.textContent='Remaining allowance: '+fmt(state.allowance);
                return;
            }
            origin.asset={pallet,id,decimals,action,keepAlive:field('keepAlive').checked,
                owner:value('owner'),delegate:value('delegate'),recipient:value('recipient'),amount:value('amount')};
            const {tx,model}=await assetAction(start.api,actor,origin.asset);
            if (!current()) return;
            const signer=await getSigner();
            if (!current()) return;
            const result=await submitReviewedCall({getContext:context,callHex:tx.method.toHex(),origin,signer,signal,
                confirm:reading((data,options)=>confirmCallReview(review,data,options)),
                show:sending(m=>{
                    if (!current()) return;
                    tracking=['broadcast','inBlock','sent','signing'].includes(m.stage);
                    button.disabled=lookup.disabled=tracking;
                    showTxResult(status,m);
                    if (m.stage==='finalized') {
                        assetState(start.api,model).then(state=>{
                            if (!current()) return;
                            addTxResult(status,' · Balance: '+fmt(state.ownerBalance)
                                +(model.recipient?' · Recipient: '+fmt(state.recipientBalance):'')
                                +(model.delegate?' · Allowance: '+fmt(state.allowance):''));
                        }).catch(()=>{if (current()) addTxResult(status,' · Refresh to check balances.');});
                    }
                })});
            if (current() && result.error) { tracking=false; showTxResult(status,result.end,result.error); }
        };
        try {
            // Checking an allowance only reads.
            await (inspect ? work() : holdReviewed(root,work,signal));
        } catch(e) {
            if (current()) showTxResult(status,null,e.message);
        } finally {
            if (current() && !tracking) {
                button.disabled=lookup.disabled=false;
                button.className='validate-primary';
            }
        }
    }
    lookup.onclick=()=>act(true);
    button.onclick=()=>act(false);
}
