import {holdReviewed} from './close-control.js';
import {createChainPages} from './chain-pages.js';
import {mountChildren} from './child-bounty-view.js';
import {sameAccount} from './multisig.js';
import {pdexToPlanck} from './wallet-safety.js';
import {formatPlanck} from './tx-status.js';
import {bountyAction,bountyChoices,bountyDetail,bountyPage,verifyBounty} from './bounty.js';
import {submitReviewedCall} from './reviewed-call-submit.js';
import {addTxResult,clearTxLine,showTxResult} from './sign-wait.js';
import {confirmCallReview} from './call-review-view.js';
import {pageHeadHtml} from './ui-parts.js';
import {escapeHtml} from './html-escape.js';

const labels={propose:'Propose bounty',approve:'Approve',approveWithCurator:'Approve with curator',assign:'Nominate curator',
    accept:'Accept role',extend:'Extend deadline',award:'Award',claim:'Claim payout',adjust:'Update deposit',
    unassign:'Withdraw or unassign',remove:'Remove curator by motion',close:'Close by motion'};
const amount=x=>formatPlanck(x,12,12)+' PDEX';
const toRaw=x=>{
    if(!/^\d{1,27}(?:\.\d{1,12})?$/.test(x.trim()))throw new Error('Enter an amount with up to 12 decimals.');
    return pdexToPlanck(x);
};
const path=id=>'/bounties?id='+id;
const title=item=>'Bounty #'+item.id+' · '+amount(item.value)+' · '+item.status.replace(/([a-z])([A-Z])/g,'$1 $2');

export async function mountBounties(root,{search,getContext,waitApi,watch,getSigner,lists=createChainPages()}){
    const doc=root.ownerDocument,params=new URLSearchParams(search);
    const node=(tag,label)=>{
        const element=doc.createElement(tag);
        if(label!=null)element.textContent=label;
        return element;
    };
    function link(label,href){
        const a=node('a',label);a.href=href;a.className='item-link';return a;
    }
    const id=params.get('id'),create=params.get('new')==='1',directory=id===null&&!create;
    const panel=node('section');
    panel.className='list-container glass preimage-page';
    panel.innerHTML=`<div class="ui-page-body">
        <div data-bounty-list${directory?' id="bounties-list"':''}></div><div data-bounty-fields hidden>
            <label class="scale-field">Action<select data-bounty-action></select></label>
            <label class="scale-field">Value (PDEX)<input data-bounty-value data-input-kind="amount" inputmode="decimal"></label>
            <label class="scale-field"><span data-bounty-text></span><textarea data-bounty-description data-input-kind="text" rows="3"></textarea></label>
            <label class="scale-field"><span data-bounty-recipient></span><input data-bounty-target data-input-kind="address"></label>
            <label class="scale-field">Curator fee (PDEX)<input data-bounty-fee data-input-kind="amount" inputmode="decimal"></label>
            <button class="ui-action" type="button" data-bounty-review>Review</button>
            <details data-bounty-limits><summary>Unavailable actions</summary></details>
        </div><p class="ui-caption" role="status" data-bounty-status>Loading bounties…</p><div data-bounty-confirm></div></div>`;
    // The head is the page's first block, above the card.
    root.innerHTML=pageHeadHtml({title:'Bounties',esc:escapeHtml,actionsAttrs:' data-bounty-nav'+(directory?'':' data-all-link'),
        actions:directory?'<a class="ui-action" href="/bounties?new=1">Propose bounty</a>':'<a class="ui-action" href="/bounties">All bounties</a>'});
    root.append(panel);
    if(!directory&&!create)lists.mount(root,'bounty',id);
    const q=k=>panel.querySelector('[data-bounty-'+k+']');
    const status=q('status'),list=q('list'),fields=q('fields'),action=q('action'),button=q('review');
    const mounted=()=>root.contains(panel);
    let item,controller,revision=0,api;
    // The pages of the list, shared with Previous and Next (lib/chain-pages.js): every one that was read is on screen.
    const read=async next=>{
        if(getContext().error||getContext().api!==api)throw new Error('Connection changed. Reload the page.');
        return bountyPage(api,next||undefined);
    };
    const kept=directory?lists.open('bounties',{read}):null;
    let drawn=0;
    function fill(){
        while(drawn<kept.pages.length)for(const record of kept.pages[drawn++].rows){
            const card=node('article');
            card.append(link(title(record),path(record.id)),node('p',record.description.slice(0,140)));
            list.append(card);
        }
        const empty=!list.childElementCount;
        status.textContent=empty?'No active bounties.':'';status.classList.toggle('ui-empty',empty);
        if(!kept.cursor())return;
        const more=node('button','Show more');more.className='ui-action';more.type='button';more.dataset.bountyMore='';
        more.onclick=async()=>{
            more.disabled=true;
            try {
                if(drawn===kept.pages.length)await kept.more();
                if(mounted()){more.remove();fill();}
            } catch {more.disabled=false;status.textContent='Could not load more. Try again.';}
        };
        list.append(more);
    }
    if(kept?.pages.length)fill();   // back from a bounty: as it was left, before anything is waited for
    function describe(record){
        list.append(node('h3',title(record)),node('p',record.description));
        if(record.preimage)list.append(link('View preimage','/preimages?hash='+record.preimage));
        const info=node('details');
        info.append(node('summary','Deposits and description bytes'),node('p','Proposer bond '+amount(record.bond)),
            node('p','Curator deposit '+amount(record.curatorDeposit)),node('pre',record.raw));
        for(const [label,value] of [['Proposer',record.proposer],['Curator',record.curator],['Beneficiary',record.beneficiary]])
            if(value)list.append(node('p',label+' '+value));
        if(record.curator)list.append(node('p','Curator fee '+amount(record.fee)));
        if(record.unlockAt!=null)list.append(node('p','Claim from block '+record.unlockAt));
        if(record.updateDue!=null)list.append(node('p','Update due at block '+record.updateDue));
        list.append(info);
    }
    function reset(){
        revision++;controller?.abort();button.disabled=false;clearTxLine(status);
        const a=action.value;
        q('value').parentNode.hidden=!create;
        q('description').parentNode.hidden=!create && a!=='extend';
        q('text').textContent=create?'Public description':'Public update';
        q('target').parentNode.hidden=!['assign','approveWithCurator','award'].includes(a);
        q('recipient').textContent=a==='award'?'Beneficiary':'Curator';
        q('fee').parentNode.hidden=!['assign','approveWithCurator'].includes(a);
        button.textContent=action.options.length===1 && !create ? 'Review · '+labels[a] : ['approve','approveWithCurator','assign','close','remove'].includes(a)?'Review Council motion':'Review';
    }
    async function choices(){
        reset();
        const token=revision,start=getContext();
        fields.hidden=true;
        const seats=create?[]:await api.query.council.members();
        if(token!==revision||!mounted())return;
        const options=create?{propose:''}:bountyChoices(item,start.address,seats.some(a=>sameAccount(String(a),start.address)),api.consts.bounties);
        action.replaceChildren();
        const disabled=q('limits');disabled.replaceChildren(node('summary','Unavailable actions'));
        for(const [key,why] of Object.entries(options)){
            if(why){disabled.append(node('p',labels[key]+' · '+why));continue;}
            const option=node('option',labels[key]);option.value=key;action.append(option);
        }
        const available=action.options.length;
        if (available) action.selectedIndex=0;
        disabled.hidden=disabled.children.length===1;
        action.parentNode.hidden=available<=1;
        button.hidden=!available;
        fields.hidden=false;
        reset();
        if(!start.address || start.source==='multisig')status.textContent='Connect a signing account.';
        else if(!available)status.textContent='No action available for this account.';
    }
    fields.oninput=fields.onchange=reset;
    async function receipt(model,outcome,live){
        try{
            const result=await verifyBounty(api,model,outcome);
            if(!live())return;
            showTxResult(status,'ok','Finalized · Balances and bounty status checked. ');
            if(result.after)addTxResult(status,{label:'View bounty #'+result.id,href:path(result.id)});
            else if(outcome.payout)addTxResult(status,'Payout '+amount(outcome.payout));
            fields.hidden=true;
        }catch(e){if(live())showTxResult(status,'note','Finalized. Check the latest bounty and balances.');}
    }
    button.onclick=async()=>{
        if(button.disabled || !action.value)return;
        reset();
        const token=revision,start=getContext();
        const live=()=>mounted()&&revision===token&&start.api===getContext().api&&start.revision===getContext().revision&&start.address===getContext().address;
        controller=new doc.defaultView.AbortController();
        const signal=controller.signal;
        let pending=false;
        button.disabled=true;
        try{await holdReviewed(root,async(reading,sending)=>{
            if(start.error || start.api!==api || !start.address || start.source==='multisig')throw new Error(start.error||'Connect a signing account.');
            const bounty={action:action.value,id,description:q('description').value,target:q('target').value};
            if(create)bounty.value=toRaw(q('value').value);
            if(!q('fee').parentNode.hidden)bounty.fee=toRaw(q('fee').value);
            const built=await bountyAction(api,start.address,bounty);
            if(!live())return;
            const signer=await getSigner();
            if(!live())return;
            const result=await submitReviewedCall({getContext:()=>({...getContext(),revision:JSON.stringify([getContext().revision,revision,live()])}),
                origin:{kind:'direct',bounty},callHex:built.model.hexOuter,signer,signal,
                confirm:reading((model,opts)=>confirmCallReview(q('confirm'),model,opts)),
                show:sending(m=>{
                    if(!live())return;
                    pending=['broadcast','sent','inBlock'].includes(m.stage);
                    button.disabled=pending||m.stage==='signing';
                    showTxResult(status,m);
                    if(m.execution?.execution==='queued')addTxResult(status,' ',{label:'View motion',href:'/council/motion/'+built.model.collective.hash});
                    if(m.execution?.finalized&&m.execution.executed)void receipt(built.model,m.execution,live);
                })});
            if(live()&&result.error)showTxResult(status,result.end,result.error);
        },signal);}catch(e){if(live())showTxResult(status,null,e.message);}
        finally{if(live()&&!pending)button.disabled=false;}
    };
    try{
        api=waitApi?await waitApi():getContext().api;
        if(!mounted())return;
        if(!api||getContext().error)throw new Error(getContext().error||'Mainnet unavailable.');
        if(directory){
            if(!kept.pages.length){await kept.more();if(mounted())fill();}
            return;
        }
        if(!create){
            item=await bountyDetail(api,id);
            if(!mounted())return;
            describe(item);
            if(api.query.childBounties?.childBounties){
                const children=node('div');list.append(children);
                mountChildren(children,item.id,{getContext,getSigner,watch});
            }
        }else list.append(node('p','Minimum '+amount(api.consts.bounties.bountyValueMinimum)));
        watch?.(()=>{void choices().catch(()=>{status.textContent='Reload to refresh permissions.';});});
        await choices();
    }catch(e){if(mounted())status.textContent=e.message;}
}
