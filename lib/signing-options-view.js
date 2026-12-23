import { feeAssets } from './signing-options.js';
import { pdexToPlanck } from './wallet-safety.js';

export function signingFields(details, getContext, invalidate) {
    details.innerHTML = `<summary>Signing options</summary>
        <p class="scale-hint" data-next role="status"></p>
        <label class="scale-field">Nonce<input data-sign-nonce placeholder="Automatic" data-input-kind="integer" inputmode="numeric" autocomplete="off"></label>
        <label class="scale-field">Lifetime<select data-sign-period>
            <option value="">Automatic</option>
            ${[32,64,128,256,512,1024,2048].map(n=>'<option value="'+n+'">'+n+' blocks</option>').join('')}
        </select></label>
        <label class="scale-field">Tip (PDEX)<input data-sign-tip placeholder="0" data-input-kind="amount" inputmode="decimal" autocomplete="off"></label>
        <label class="scale-field">Pay fees in<select data-sign-asset><option value="">PDEX</option></select></label>
        <p class="scale-hint" data-liquidity role="status"></p>
        <button type="button" data-more-assets class="ui-action" hidden>More fee assets</button>`;
    const q = s => details.querySelector(s);
    const nonce=q('[data-sign-nonce]'), period=q('[data-sign-period]'), tip=q('[data-sign-tip]');
    const asset=q('[data-sign-asset]'), more=q('[data-more-assets]'), message=q('[data-liquidity]');
    let generation=0, cursor;
    async function load(token, api) {
        more.hidden=true;
        try {
            const page=await feeAssets(api, cursor);
            if (generation!==token) return;
            for (const id of page.ids) {
                if (Array.from(asset.options).some(o=>o.value===id)) continue;
                const option=details.ownerDocument.createElement('option');
                option.value=id; option.textContent='Asset #'+id; asset.append(option);
            }
            cursor=page.next;
            more.hidden=!cursor;
            message.textContent=asset.options.length>1 ? 'Rates are checked at review.' : 'No fee pairs found.';
        } catch {
            if (generation===token) message.textContent='Fee pairs unavailable. Use PDEX.';
        }
    }
    details.oninput=invalidate;
    details.ontoggle=async()=>{
        if (!details.open) return;
        const token=++generation, {api,address}=getContext() || {};
        const status=q('[data-next]');
        if (!api || !address) { status.textContent='Connect a signing account.'; return; }
        cursor=null;
        void load(token,api);
        status.textContent='Checking nonce…';
        try {
            const next=await api.rpc.system.accountNextIndex(address);
            if (generation===token) status.textContent='Next nonce: '+next;
        } catch { if (generation===token) status.textContent='Nonce unavailable. Retry at review.'; }
    };
    more.onclick=()=>load(generation,getContext().api);
    return {
        read() {
            const amount=tip.value.trim();
            if (amount && !/^\d{1,27}(?:\.\d{1,12})?$/.test(amount)) throw new Error('Enter a tip with up to 12 decimal places.');
            return {nonce:nonce.value.trim(),period:period.value,tip:pdexToPlanck(amount),asset:asset.value};
        },
        reset() {
            generation++;
            details.open=false;
            period.value=nonce.value=tip.value=asset.value='';
            asset.replaceChildren(asset.firstElementChild);
            q('[data-next]').textContent=message.textContent='';
            more.hidden=true;
        }
    };
}
