import {readVoting, reviewVoting} from './democracy-editor.js';
import {LOCK_PERIODS} from './democracy-lock-projection.js';
import {planckToPdexText as pdex} from './stake-plan.js';
import {clearTxLine,showTxLineError} from './sign-wait.js';

export function mountVoting(root,{getContext,submitSplit,submitDelegation}) {
    const doc=root.ownerDocument;
    function node(tag,text,cls) {
        const el=doc.createElement(tag);
        if (text) el.textContent=text;
        if (cls) el.className=cls;
        return el;
    }
    root.innerHTML=`<details class="voting-editor">
        <summary>Delegate or split votes</summary>
        <div data-current></div>
        <a class="item-link" href="/wallet">Manage votes and locks in My Account</a>
        <div data-controls hidden>
            <label class="scale-field">Action<select name="mode"><option value="delegate">Delegate</option><option value="split">Split vote</option></select></label>
            <div data-panel="delegate">
                <label class="scale-field">Delegate address<input name="target" data-input-kind="address" autocomplete="off" spellcheck="false"></label>
                <label class="scale-field">Amount (PDEX)<input name="balance" inputmode="decimal" data-input-kind="amount"></label>
                <label class="scale-field">Conviction<select name="conviction"></select></label>
            </div>
            <div data-panel="split" hidden>
                <label class="scale-field">Referendum number<input name="ref" inputmode="numeric" data-input-kind="integer"></label>
                <label class="scale-field">Aye (PDEX)<input name="aye" inputmode="decimal" data-input-kind="amount"></label>
                <label class="scale-field">Nay (PDEX)<input name="nay" inputmode="decimal" data-input-kind="amount"></label>
            </div>
            <button class="ui-action" data-preview type="button">Review</button>
        </div>
        <div class="ui-caption" role="status" data-status></div>
        <div data-summary></div>
    </details>`;
    const q=selector=>root.querySelector(selector),field=k=>q('[name="'+k+'"]');
    const details=q('details'),current=q('[data-current]'),preview=q('[data-preview]');
    const summary=q('[data-summary]'),status=q('[data-status]'),controls=q('[data-controls]');
    for (const [key,periods] of Object.entries(LOCK_PERIODS)) {
        const option=node('option',periods ? key.replace('Locked','')+' · '+periods+' lock period'+(periods===1?'':'s') : 'None · 0.1x');
        option.value=key;field('conviction').append(option);
    }
    const fail=(text,m)=>showTxLineError(status,text,m,'error');
    let generation=0,loaded,displayed;
    const fresh=token=>root.contains(details) && details.isConnected && details.open && token===generation;
    function reset() {
        generation++;
        preview.disabled=false;
        summary.replaceChildren();
        clearTxLine(status);
        for (const el of root.querySelectorAll('[data-panel]')) el.hidden=el.dataset.panel!==field('mode').value;
    }
    controls.oninput=controls.onchange=reset;
    details.ontoggle=async()=>{
        reset();
        const token=generation;
        controls.hidden=true;
        current.replaceChildren();
        if (!details.open) return;
        loaded=getContext();
        if (!loaded.address || !loaded.api || loaded.error) {
            status.textContent=loaded.error || 'Connect your account to vote.';
            return;
        }
        try {
            const state=await readVoting(loaded.api,loaded.address);
            if (!fresh(token)) return;
            const now=getContext();
            if (now.revision!==loaded.revision || now.address!==loaded.address || now.api!==loaded.api) throw new Error('Account changed. Reopen voting.');
            displayed=JSON.stringify(state);
            current.append(node('p',loaded.address));
            field('mode').value=state.votes.length?'split':'delegate';
            field('target').value=state.target || '';
            field('balance').value=state.balance?pdex(state.balance):'';
            field('conviction').value=state.conviction || 'Locked1x';
            for (const k of ['ref','aye','nay']) field(k).value='';
            if (state.target) current.append(node('p','Delegated to '+state.target+' · '+pdex(state.balance)+' PDEX · '+state.conviction));
            if (state.prior.amount!=='0') current.append(node('p','Prior lock: '+pdex(state.prior.amount)+' PDEX until block '+state.prior.until));
            for (const v of state.votes) {
                const edit=node('button','#'+v.index+' · '+(v.side ? v.side+' '+pdex(v.balance)+' PDEX' :
                    pdex(v.aye)+' Aye / '+pdex(v.nay)+' Nay')+' · Edit split','ui-action');
                edit.type='button';edit.dataset.editSplit='';
                edit.onclick=()=>{
                    field('mode').value='split';field('ref').value=String(v.index);
                    field('aye').value=pdex(v.aye ?? (v.side==='Aye'?v.balance:'0'));
                    field('nay').value=pdex(v.nay ?? (v.side==='Nay'?v.balance:'0'));
                    reset();field('aye').focus();
                };
                current.append(edit);
            }
            controls.hidden=false;
            reset();
        } catch(e) { if (fresh(token)) fail(e.message); }
    };
    preview.onclick=async()=>{
        reset();
        const token=generation;
        const input=Object.fromEntries(Array.from(controls.querySelectorAll('[name]'),el=>[el.name,el.value.trim()]));
        const valid=()=>{
            const ctx=getContext();
            if (!fresh(token) || loaded.revision!==ctx.revision || loaded.address!==ctx.address || loaded.api!==ctx.api ||
                Object.entries(input).some(([key,value])=>field(key).value.trim()!==value)) throw new Error('Voting details changed. Review again.');
        };
        try {
            valid();
            preview.disabled=true;
            clearTxLine(status);status.textContent='Checking votes…';
            const review=await reviewVoting(getContext,input);
            valid();
            clearTxLine(status);
            const m=review.model,split=m.mode==='split';
            if (JSON.stringify(m.before)!==displayed) throw new Error('Voting state changed. Reopen voting.');
            const line=text=>summary.append(node('p',text));
            if (split) {
                line('Referendum #'+m.index+' · '+pdex(m.aye)+' PDEX Aye · '+pdex(m.nay)+' PDEX Nay');
                line('Total: '+pdex(m.balance)+' PDEX until block '+m.end+' · No conviction');
            } else {
                line('Delegate '+pdex(m.balance)+' PDEX to '+m.target+' · '+m.conviction);
                line('Locked while delegated and for '+m.newPeriod+' blocks after undelegating.');
                if (m.before.target) line('Previous delegation: '+pdex(m.before.balance)+' PDEX for '+m.oldPeriod+' more blocks. Prior locks can extend this.');
            }
            line('Voting lock: '+pdex(m.locked)+' PDEX · Fee: '+pdex(m.fee)+' PDEX');
            const confirm=node('button','Sign and submit','ui-action');
            confirm.type='button';confirm.dataset.confirm='';
            summary.append(confirm);
            confirm.focus();
            confirm.onclick=async()=>{
                if (confirm.disabled) return;
                confirm.disabled=true;
                try {
                    valid();
                    await review.buildTx(loaded.api);
                    valid();
                    const options={
                        expectedWallet:m.address,expectedRevision:review.revision,button:confirm,
                        label:split?'Split vote on #'+m.index:'Delegate democracy votes',
                        buildTx:async api=>{valid();const tx=await review.buildTx(api);valid();return tx;},
                        beforeBroadcast:async signed=>{valid();await review.beforeBroadcast(signed);valid();},
                        verify:async()=>await review.applied()?'applied':null,
                        busyText:'Signing…',idleText:'Sign and submit',
                        onError:(message,m)=>{if(fresh(token))fail(message,m);},
                        onSuccess:async()=>{
                            if (!fresh(token)) return;
                            summary.replaceChildren();
                            let applied=false;
                            try { applied=await review.applied(); } catch { /* The next open re-reads the account. */ }
                            if (fresh(token)) {
                                controls.hidden=true;current.replaceChildren();
                                clearTxLine(status);status.textContent=applied?'Voting updated.':'Reopen to check voting status.';
                            }
                        }
                    };
                    if (split) await submitSplit(options,{ref:m.index,aye:pdex(m.aye),nay:pdex(m.nay)});
                    else await submitDelegation(options,{target:m.target,balance:pdex(m.balance)});
                } catch(e) { if (fresh(token)) fail(e.message); }
            };
        } catch(e) { if (fresh(token)) fail(e.message); }
        finally { if (fresh(token)) preview.disabled=false; }
    };
}
