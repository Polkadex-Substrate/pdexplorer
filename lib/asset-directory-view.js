import {mountLifecycle} from './asset-lifecycle-view.js';
import {mountAssetAdmin} from './asset-admin-view.js';
import {mountAssetActions} from './asset-actions-view.js';
import { assetQuery } from './item-pager.js';
import { createChainPages } from './chain-pages.js';
import { assetPage, assetAmount, assetAddress } from './asset-directory.js';
import { pageHeadHtml, chipHtml } from './ui-parts.js';
import { escapeHtml } from './html-escape.js';

const CHIP = { Live: ['is-positive', 'bx-broadcast'], Frozen: ['is-wait', 'bx-lock-alt'] };
const shortId = (id) => (id.length > 12 ? id.slice(0, 6) + '\u2026' + id.slice(-4) : id);

function link(at) {
    const query = assetQuery(at);
    return '/assets' + (query && '?' + query);
}

export async function mountAssetDirectory(root, {getApi, search, navigate, signing, error = () => null, drawn = () => {}, lists = createChainPages()}) {
    const doc = root.ownerDocument;
    function make(tag, text, className) {
        const el = doc.createElement(tag);
        if (text != null) el.textContent = text;
        if (className) el.className = className;
        return el;
    }
    function anchor(text, href) {
        const a = make('a',text,'item-link');
        a.href = href;
        return a;
    }
    const accountLink = address => anchor(address,'/account/' + encodeURIComponent(address));
    const params = new URLSearchParams(search), pool = params.get('pool') === '1';
    const account = params.get('account') || '', id = params.get('id'), q = params.get('q')?.trim() || '';
    const panel = make('section',null,'list-container glass asset-directory');
    panel.innerHTML = `<form>
            <label class="scale-field">Type<select name="type"><option value="assets">Assets</option><option value="poolAssets">LP tokens</option></select></label>
            <label class="scale-field">ID, name or symbol<input data-input-kind="text" name="q" type="search" autocomplete="off"></label>
            <label class="scale-field">Account (optional)<input data-input-kind="address" name="account" type="search" autocomplete="off" spellcheck="false"></label>
            <button class="ui-action" type="submit">Search</button>
        </form>`;
    root.innerHTML = pageHeadHtml({title:'Assets',esc:escapeHtml});
    root.append(panel);
    const form = panel.querySelector('form'), field = name => form.querySelector('[name="'+name+'"]');
    const pallet = pool ? 'poolAssets' : 'assets';
    field('type').value = pallet;
    field('q').value = id ?? q;
    field('account').value = account;
    const notice = make('p',null,'ui-caption'), results = make('div'), pager = make('div',null,'asset-pager');
    notice.setAttribute('role','status');
    notice.tabIndex = -1;
    form.onsubmit = event => {
        event.preventDefault();
        const input = field('q').value.trim();
        navigate(link({pool:field('type').value === 'poolAssets', account:field('account').value.trim(),
            id:/^\d+$/.test(input) ? input : null, q:input}));
    };
    let owner = account;   // in the one format of this chain, as the rows have it
    if (account) {
        try { owner = assetAddress(account); panel.append(accountLink(owner)); } catch { /* load reports invalid input */ }
    }
    if (id != null || q || account) {
        const reset = make('p');
        if (id != null) reset.dataset.allLink = '';
        reset.append(anchor('All ' + (pool ? 'LP tokens' : 'assets'),link({pool})));
        panel.append(reset);
    }
    panel.append(notice,results,pager);
    if(signing&&!pool&&id==null){
        const create=make('div');
        panel.append(create);
        mountAssetAdmin(create,null,signing);
    }
    const list = account ? 'account-assets' : 'assets';
    if (id == null) results.id = list + '-list';   // only there is an asset link an item of the list
    else lists.mount(root,'asset',assetQuery({pool, account:owner, id:/^\d{1,39}$/.test(id) ? BigInt(id) : id}));

    function card(row) {
        const el = make('details');
        el.open = id != null;
        const summary = make('summary');
        const known = row.symbol || row.name;
        const name = pool ? (known ? 'LP token ' + known : 'Unnamed LP token') : known || 'Unnamed asset';
        const short = make('span',shortId(row.id),'asset-id');
        short.title = row.id;
        summary.append(make('strong',name),short);
        if (account) summary.append(make('span',row.amount,'asset-held'));
        summary.insertAdjacentHTML('beforeend',chipHtml(...(CHIP[row.status] || ['is-neutral','bx-info-circle']),row.status,escapeHtml));
        const dl = make('dl');
        function pair(key,value) {
            dl.append(make('dt',key),typeof value === 'object' ? value : make('dd',value));
        }
        const amount = key => assetAmount(row[key],row.decimals);
        pair('ID',row.id);
        pair('Name',row.name || 'Unknown');
        pair('Status',row.status);
        pair('Decimals',String(row.decimals ?? 'Unknown'));
        if (account) {
            pair('Account',row.accountStatus);
            pair('Balance',row.amount);
            pair('Transferable (keep minimum)',amount('transferable'));
            pair('Holds','Unavailable');
        }
        pair('Minimum',amount('minimum'));
        pair('Supply',amount('supply'));
        for (const [role,address] of Object.entries(row.team)) {
            const dd = make('dd');
            dd.append(accountLink(address));
            pair(role[0].toUpperCase() + role.slice(1),dd);
        }
        const exact = make('details'), raw = make('dl');
        exact.append(make('summary','Raw units'),raw);
        for (const key of ['supply','minimum','balance','transferable']) {
            if (row[key] != null) raw.append(make('dt',key),make('dd',row[key]));
        }
        el.append(summary,dl,exact,anchor('Asset link',link({pool,account:owner,id:row.id})));
        if (id != null && signing) {
            const actions=make('div');
            el.insertBefore(actions,dl);
            mountAssetActions(actions,row,signing);
            const manage=make('div');
            el.insertBefore(manage,dl);
            mountAssetAdmin(manage,row,signing);
            const lifecycle=make('div');
            el.insertBefore(lifecycle,dl);
            mountLifecycle(lifecycle,row,signing);
        }
        return el;
    }
    let version = 0;
    function button(text, key, action) {
        const b = make('button',text,'ui-action');
        b.type = 'button';
        b.dataset[key] = '';
        b.onclick = action;
        pager.append(b);
    }
    // The page at cursor, of the finalized block of the first one. A list shares its pages with Previous and Next (lib/chain-pages.js).
    async function read(cursor, first) {
        const api = await getApi();
        if (!api || error()) throw new Error(error() || 'Mainnet unavailable.');
        let data, rows, block = first?.block;
        // Bound the amount of metadata fetched per explicit search or page request.
        for (let scan = 0; scan < 4; scan++) {
            data = await assetPage(api,{pallet,address:account,id,block,cursor});
            const problem = error();
            if (problem) throw new Error(problem);
            block = data.block;
            rows = data.rows.filter(row => id != null || !q || [row.name,row.symbol,row.id]
                .some(s => s?.toLowerCase().includes(q.toLowerCase())));
            if (rows.length || !data.next || !q) break;
            cursor = data.next;
        }
        return {rows, block, next:data.next};
    }
    const open = fresh => lists.open(list,{read, fresh, state:{pool, q, ...(account && {account:owner})}});
    let kept = id == null ? open(false) : null;
    function draw(data, page) {
        if (kept) kept.page = page;
        notice.textContent = data.rows.length ? 'Page ' + (page + 1) + ', finalized' :
            id != null ? 'Asset not found.' : q ? 'No matches on this page.' : 'No assets yet.';
        for (const row of data.rows) results.append(card(row));
        if (page) button('Previous','previous',() => load(page-1));
        if (data.next) button('Next','next',() => load(page+1));
    }
    async function load(page, focus = true) {
        const request = ++version;
        const current = () => root.contains(panel) && version === request;
        results.replaceChildren();
        pager.replaceChildren();
        notice.textContent = 'Loading assets…';
        if (focus) notice.focus();
        try {
            const data = !kept ? await read(null) : kept.pages[page] || await kept.more();
            if (!current()) return;
            draw(data,page);
        } catch (e) {
            if (!current()) return;
            notice.textContent = /^(Enter a valid account|Invalid asset ID|This asset instance|Mainnet|Offline|The mainnet)/.test(e.message)
                ? e.message : 'Could not load assets.';
            button('Retry','retry',() => { if (kept) kept = open(true); return load(0); });
        }
        drawn();   // the actions of an asset draw their own primary button
    }
    if (kept?.pages.length) {   // back from an asset: as it was left, before anything is waited for
        draw(kept.pages[kept.page],kept.page);
        drawn();
    } else await load(0,false);
}
