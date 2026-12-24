import { test,before,after } from 'node:test';
import assert from 'node:assert/strict';
import { addr,chainFixture } from './helpers/call-review-world.js';
import { assetPage } from '../lib/asset-directory.js';

let chain;
before(async()=>{chain=await chainFixture();});
after(async()=>chain.disconnect());
const id='9007199254740993123456789',address=addr(9);
const none={isNone:true}, some=x=>({isNone:false,unwrap:()=>x});
export function world(){
    const stats={heads:0,pages:[],accounts:[],size:1};
    const details={owner:addr(1),admin:addr(2),issuer:addr(3),freezer:addr(4),minBalance:2n,status:'Live',supply:id};
    const meta={symbol:new TextEncoder().encode('ABC'),name:new TextEncoder().encode('Test asset'),decimals:4,isFrozen:true};
    const holding={status:'Liquid',balance:id};
    const asset=Object.assign(async key=>key===id?some(details):none,{entriesPaged:async opts=>{
        stats.pages.push(opts);
        return Array.from({length:opts.startKey?1:opts.pageSize},(_,i)=>[{args:[i?String(i):id],toHex:()=>String(i)},some(details)]);
    }});
    const metadata=Object.assign(async()=>meta,{size:async()=>stats.size});
    const account=async(...args)=>{stats.accounts.push(args);return holding.absent?none:some(holding);};
    const query={assets:{asset,metadata,account},poolAssets:{asset,metadata,account}};
    const api={rpc:{chain:{getFinalizedHead:async()=>String(++stats.heads)}},at:async hash=>{stats.hash=hash;return {query};}};
    return {api,stats,query,details,meta,holding};
}
test('finalized pages use an exclusive cursor and reuse the block across pages',async()=>{
    const {api,stats}=world();
    const first=await assetPage(api,{address});
    assert.equal(first.rows.length,12);
    assert.equal(first.next,'11');
    assert.deepEqual(stats.pages[0],{pageSize:13,args:[]});
    assert.deepEqual(stats.accounts[0],[id,address]);
    assert.equal(stats.accounts.length,12);
    const second=await assetPage(api,{block:first.block,cursor:first.next});
    assert.equal(stats.pages[1].startKey,'11');
    assert.equal(stats.hash,'1');
    assert.equal(stats.heads,1);
    assert.equal(second.next,null);
    assert.equal(stats.accounts.length,12);
});
test('LP detail preserves exact units, team and account status even when metadata edits are frozen',async()=>{
    const {api,query}=world();delete query.assets;
    const {rows:[row]}=await assetPage(api,{pallet:'poolAssets',address,id});
    assert.equal(row?.pallet,'poolAssets');
    assert.deepEqual(row.team,{owner:addr(1),admin:addr(2),issuer:addr(3),freezer:addr(4)});
    assert.deepEqual([row.symbol,row.name,row.decimals,row.supply,row.minimum,row.status],['ABC','Test asset',4,id,'2','Live']);
    assert.equal(row.balance,id);
    assert.equal(row.transferable,'9007199254740993123456787');
    assert.equal(row.amount,'900719925474099312345.6789');
    assert.equal(row.holds,null);
    assert.equal(row.accountStatus,'Liquid');
});
test('missing metadata, malformed text and account restrictions never infer precision or liquidity',async()=>{
    const {api,stats,holding,details,meta}=world();
    const read=async()=> (await assetPage(api,{address,id})).rows[0];
    stats.size=0;
    assert.equal((await read())?.decimals,null);
    assert.equal((await read()).amount,id+' raw');
    stats.size=1;meta.decimals=0;meta.symbol=Uint8Array.of(255);
    assert.equal((await read()).symbol,null);
    assert.equal((await read()).amount,id);
    for(const state of ['Frozen','Blocked']){holding.status=state;assert.equal((await read()).transferable,'0');}
    holding.status='Liquid';details.status='Destroying';assert.equal((await read()).transferable,'0');
    details.status='Live';holding.absent=true;assert.equal((await read()).balance,'0');
    holding.absent=false;holding.balance='1';assert.equal((await read()).transferable,'0');
    holding.status='Unknown';assert.equal((await read()).transferable,null);
});
test('reject invalid input, missing pallet or asset, and do not silently turn a failed balance read into zero',async()=>{
    const {api,query,stats}=world();
    await assert.rejects(assetPage(api,{id:String(2n**128n)}),/ID/);
    await assert.rejects(assetPage(api,{address:'bad'}),/address/i);
    await assert.rejects(assetPage(api,{pallet:'constructor'}),/instance/i);
    assert.equal(stats.heads,0);
    delete query.poolAssets;
    await assert.rejects(assetPage(api,{pallet:'poolAssets'}),/unavailable/i);
    assert.deepEqual((await assetPage(api,{id:'2'})).rows,[]);
    query.assets.account=async()=>{throw new Error('Disconnected');};
    await assert.rejects(assetPage(api,{id,address}),/Disconnected/);
});
test('both captured instances have paged reads, metadata existence and account lookup',()=>{
    for(const pallet of ['assets','poolAssets']){
        const q=chain.query[pallet];
        assert.equal(typeof q.asset.entriesPaged,'function');
        assert.equal(typeof q.metadata.size,'function');
        assert.ok(q.account.key(id,address).startsWith('0x'));
    }
});
import { Window } from 'happy-dom';
import { readFileSync } from 'node:fs';
import { mountAssetDirectory } from '../lib/asset-directory-view.js';
import { headHtml } from '../lib/wallet-sections.js';
async function screen(w, search='',extra={}) {
    const win=new Window({width:320}), root=win.document.createElement('div'), links=[];
    win.document.body.append(root);
    const options={search,getApi:async()=>w.api,navigate:path=>links.push(path),...extra};
    await mountAssetDirectory(root,options);
    return {win,root,links,options,q:s=>root.querySelector(s),close:()=>win.happyDOM.close()};
}
test('wallet and navigation expose Assets and account-specific links',()=>{
    const index=readFileSync(new URL('../index.html',import.meta.url),'utf8');
    assert.match(headHtml({address},{},{esc:x=>x}),new RegExp('/assets\\?account='+address));
    assert.ok(index.includes('data-target="assets"') && index.includes('data-page="assets"'));
    const script=readFileSync(new URL('../script.js',import.meta.url),'utf8');
    assert.ok(script.includes("mainTarget === 'assets'") && script.includes('mountAssetDirectory('));
});
test('LP deep links show status, exact balances and safe team links without rendering hostile metadata',async()=>{
    const w=world();w.meta.symbol=new TextEncoder().encode('<img src=x>');
    const x=await screen(w,'?pool=1&id='+id+'&account='+address);
    try{
        assert.match(x.root.textContent,/LP token/);
        assert.match(x.root.textContent,/900719925474099312345\.6787/);
        assert.match(x.root.textContent,/HoldsUnavailable/);
        assert.match(x.root.textContent,/Liquid/);
        assert.ok(x.root.textContent.includes(id));
        assert.ok(x.root.textContent.includes('<img src=x>'));assert.equal(x.q('img'),null);
        assert.ok(x.q('a[href="/account/'+addr(2)+'"]'));
        assert.ok(x.q('a[href="/account/'+address+'"]'));
        assert.equal(x.q('details').open,true);
    }finally{await x.close();}
});
test('search by name scans bounded pages, and preserves the account in result links',async()=>{
    const w=world(),x=await screen(w,'?account='+address+'&q=TeST');
    try{
        assert.ok(x.q('a[href*="id='+id+'"]')?.href.includes(address));
        await x.q('[data-next]').onclick();
        assert.equal(w.stats.heads,1);
        assert.equal(w.stats.pages[1].startKey,'11');
        assert.equal(x.q('[data-next]'),null);
        await x.q('[data-previous]').onclick();
        assert.equal(w.stats.heads,1);
        x.q('[name="q"]').value=id;
        x.q('form').dispatchEvent(new x.win.Event('submit',{cancelable:true}));
        assert.ok(x.links.at(-1).includes('id='+id));
    }finally{await x.close();}
});
test('retry after failed reads, reject invalid address, and discard a late disconnected response',async()=>{
    const w=world(),x=await screen(w,'?account=bad');
    try{
        assert.match(x.root.textContent,/valid account/);
        const read=w.query.assets.metadata.size;
        w.query.assets.metadata.size=async()=>{throw new Error('Offline');};
        await mountAssetDirectory(x.root,{...x.options,search:''});
        assert.ok(x.q('[data-retry]'));
        w.query.assets.metadata.size=read;
        await x.q('[data-retry]').onclick();
        assert.match(x.root.textContent,/ABC/);
        let invalid=false;
        await mountAssetDirectory(x.root,{...x.options,search:'',error:()=>invalid?'Offline':null,getApi:async()=>{
            w.query.assets.metadata.size=async()=>{invalid=true;return 1;};return w.api;
        }});
        assert.doesNotMatch(x.root.textContent,/ABC/);
        assert.match(x.root.textContent,/Offline/);
    }finally{await x.close();}
});
import vm from 'node:vm';
import { bodyOf } from './helpers/source.js';
test('opening the main Assets link from a detail clears its account and token filter',()=>{
    const script=readFileSync(new URL('../script.js',import.meta.url),'utf8'),paths=[];
    const context={window:{location:{pathname:'/assets',search:'?id=3&account='+address,hash:''}},
        history:{pushState:(_,__,path)=>paths.push(path)},spaNavDepth:0,routeTo:()=>{},
        scrollMemory:{beforeNavigate(){},afterNavigate(){}}};
    vm.runInNewContext(bodyOf(script,'navigateTo')+"; navigateTo('assets')",context);
    assert.deepEqual(paths,['/assets']);
});
test('name search advances past an empty page on the same finalized snapshot',async()=>{
    const w=world(),q=w.query.assets;
    const size=q.metadata.size;
    q.metadata=Object.assign(async()=>({...w.meta,name:new TextEncoder().encode(w.stats.pages.length===1?'First':'Distant')}),{size});
    const x=await screen(w,'?q=distant');
    try{
        assert.match(x.root.textContent,/Distant/);
        assert.equal(w.stats.pages.length,2);
        assert.equal(w.stats.heads,1);
    }finally{await x.close();}
});
// Nav pages spec 2026-12-24, WP2, "Assets".
const signing={getContext:()=>({api:null,address:null,source:null,revision:0}),multisigs:()=>[],watch(){},getSigner:async()=>null};
const words=e=>e.textContent.replace(/\s+/g,' ').trim();
test('the head stands above the card; then the search, the notice, the list, the pager and last Create asset',async()=>{
    const x=await screen(world(),'',{signing});
    try{
        assert.deepEqual([...x.root.children].map(e=>e.className),['list-header ui-page-head','list-container glass asset-directory']);
        assert.equal(words(x.q('h1.ui-page-title')),'Assets');
        const card=[...x.q('.asset-directory').children];
        assert.equal(card[0].tagName,'FORM');
        assert.equal(card[1].getAttribute('role'),'status');
        assert.equal(words(card[1]),'Page 1, finalized');
        assert.equal(card[2].querySelectorAll(':scope > details').length,12);
        assert.equal(card[3].className,'asset-pager');
        assert.ok(card[4].querySelector('[data-asset-admin]')&&card.length===5);
        assert.equal(words(card[4].querySelector('summary')),'Create asset');
    }finally{await x.close();}
});
test('a row is a name, a short id with the whole one in its title, and a status chip; the open record has the whole id',async()=>{
    const w=world();
    const read=async(search)=>{const x=await screen(w,search);const s=x.q('details > summary');const r=[words(s.children[0]),words(s.querySelector('.asset-id')),s.querySelector('.asset-id').title,s.querySelector('.ui-chip').className,words(s.querySelector('.ui-chip')),words(x.q('dl')).startsWith('ID'+id)];await x.close();return r;};
    assert.deepEqual(await read(''),['ABC','900719\u20266789',id,'ui-chip is-positive','Live',true]);
    w.details.status='Frozen';assert.deepEqual((await read('?pool=1')).slice(0,5),['LP token ABC','900719\u20266789',id,'ui-chip is-wait','Frozen']);
    w.details.status='Destroying';w.stats.size=0;
    assert.deepEqual((await read('')).slice(0,5),['Unnamed asset','900719\u20266789',id,'ui-chip is-neutral','Destroying']);
    assert.equal((await read('?pool=1'))[0],'Unnamed LP token');
    const x=await screen(w,'');
    try{assert.equal(words([...x.root.querySelectorAll('.asset-id')][1]),'1','a short id is whole');}finally{await x.close();}
});
test('an empty directory says so, and the page is told each time it has drawn (its header button follows a primary that loads later)',async()=>{
    const w=world();let drawn=0;
    const x=await screen(w,'',{drawn:()=>{drawn++;}});
    try{assert.equal(drawn,1);await x.q('[data-next]').onclick();assert.equal(drawn,2);}finally{await x.close();}
    w.query.assets.asset.entriesPaged=async()=>[];
    const y=await screen(w,'');
    try{assert.equal(words(y.q('[role="status"]')),'No assets yet.');}finally{await y.close();}
    assert.match(readFileSync(new URL('../script.js',import.meta.url),'utf8'),/mountAssetDirectory\([\s\S]{0,1200}?drawn: markHeaderOutline/);
});
