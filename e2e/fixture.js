import { TypeRegistry, Metadata } from '@polkadot/types';
import fixture from '../test/fixtures/metadata-mainnet-394.json';
import { mountScaleCallWorkspace } from '../lib/scale-call-view.js';
import { mountRawDecoder } from '../lib/raw-decoder-view.js';
import { mountExtrinsicWorkspace } from '../lib/extrinsic-workspace.js';
import { confirmCallReview } from '../lib/call-review-view.js';

const registry = new TypeRegistry();
registry.setMetadata(new Metadata(registry, fixture.metadata));
let context = { registry, metadata: registry.metadata, genesisHash: fixture.genesisHash, specVersion: fixture.specVersion, transactionVersion: fixture.transactionVersion };
let tick, abort, model;
const copied = [];
mountRawDecoder(document.getElementById('raw'), {
    getApi: () => ({ registry, runtimeVersion: context, genesisHash: context.genesisHash }),
    watch: () => () => {}, download: () => {}
});
const editor = mountScaleCallWorkspace(document.getElementById('editor'), {
    getContext: () => context,
    writeText: async text => { copied.push(text); },
    watch: fn => { tick = fn; return () => { tick = null; }; }
});
mountExtrinsicWorkspace(document.getElementById('submit'), {
    editor, getContext: () => context, multisigs: () => [],
    watch: () => () => {}, writeText: async text => { copied.push(text); }
});
document.getElementById('open-review').addEventListener('click', () => {
    abort?.abort(); abort = new AbortController();
    document.getElementById('decision').textContent = '';
    confirmCallReview(document.getElementById('review'), model, { signal: abort.signal }).then(answer => {
        document.getElementById('decision').textContent = answer ? 'approved' : 'declined';
    });
});
window.parity = {
    // The runner supplies models from the real submission service backed by
    // an in-memory RPC fixture. This page has no wallet, key or RPC connection.
    setReview: value => { model = value; },
    invalidateReview: () => abort?.abort(),
    changeRuntime: () => { context = { ...context, specVersion: context.specVersion + 1 }; tick?.(); },
    decode: hex => { const call = registry.createType('Call', hex); return { section: call.section, method: call.method, argument: call.args[0].toHex() }; },
    copied
};

if (location.search === '?wallet-options') {
    const { mountWalletPicker } = await import('../lib/wallet-picker-view.js');
    const { escapeHtml } = await import('../lib/html-escape.js');
    const onMobile = window.innerWidth <= 640;
    const root = document.querySelector('main');
    mountWalletPicker(root, {
        esc: escapeHtml, onMobile, detectRetries: 0, currentUrl: location.href,
        getSources: () => onMobile ? [] : [{ key: 'talisman', name: 'Talisman' }],
        walletConnect: { connect: async () => { throw new Error('429: private provider detail'); } }
    });
}

if (location.search === '?multisig') {
    const { mountWalletBackup } = await import('../lib/multisig-backup-view.js');
    const root = document.querySelector('main');
    root.innerHTML = '<h1>Multisig wallets</h1>';
    mountWalletBackup(root,{storage:localStorage,download:()=>{},current:()=>true,reload:()=>{
        root.textContent='Wallets saved';
    }});
}

if (location.search === '?identity') {
    const {mountIdentityEditor} = await import('../lib/identity-editor-view.js');
    const modal = document.getElementById('identity-fixture').content.querySelector('#identity-modal');
    document.querySelector('main').replaceChildren(modal);
    modal.style.display='flex';
    const address=registry.createType('AccountId',new Uint8Array(32).fill(8)).toString();
    const absent=async()=>({isNone:true,isSome:false});
    const api={registry,query:{identity:{identityOf:absent,registrars:async()=>[],subsOf:async()=>[0,[]],superOf:absent,
        usernameOf:absent,usernameInfoOf:absent,authorityOf:absent,unbindingUsernames:absent,
        pendingUsernames:Object.assign(absent,{entriesPaged:async()=>[]})}},
        consts:{identity:{maxUsernameLength:32,maxSuffixLength:8,basicDeposit:'15630000000000',byteDeposit:'60000000000'}},
        tx:{identity:{setIdentity:input=>({method:{args:[registry.createType('PalletIdentityLegacyIdentityInfo',input)]}})}}};
    await mountIdentityEditor(modal,{getContext:()=>({api,address})});
}

if (location.search === '?recovery') {
    const { mountRecovery } = await import('../lib/recovery-view.js');
    const root = document.querySelector('main');
    const api = {genesisHash:fixture.genesisHash, consts:{recovery:{maxFriends:9,configDepositBase:'5000000000000',friendDepositFactor:'500000000000'}},
        query:{recovery:{recoverable:async()=>({isNone:true}),activeRecoveries:{entries:async()=>[]}}}};
    mountRecovery(root,{getContext:()=>({api}),watch:()=>()=>{}});
}

if (location.search === '?contacts') {
    const { createContacts } = await import('../lib/private-contacts.js');
    const { mountContacts, pickContact } = await import('../lib/private-contacts-view.js');
    const { startInputActionsObserver } = await import('../lib/input-actions.js');
    const book = createContacts(localStorage);
    document.querySelector('main').innerHTML = `<h1>Watchlist</h1>
        <div id="contacts" data-private-contacts></div>
        <label class="scale-field">Recipient<input data-input-kind="address" id="send-to-input"></label>`;
    mountContacts(document.getElementById('contacts'), { book, download: () => {} });
    startInputActionsObserver(document, { pick: () => pickContact(document, book) });
}

if (['?assets','?asset-admin','?asset-controls'].includes(location.search)) {
    const cleanup=location.search==='?asset-controls';
    const {mountAssetDirectory} = await import('../lib/asset-directory-view.js');
    const root = document.querySelector('main');
    const account = registry.createType('AccountId', new Uint8Array(32).fill(8)).toString();
    const some = value => ({isNone:false, isSome:true, unwrap:()=>value});
    const asset = Object.assign(async id => id === '7'
        ? some({owner:account,issuer:account,admin:account,freezer:account,status:cleanup?'Destroying':'Live',accounts:1500,approvals:2,supply:'9999999999999999999999999',minBalance:'10'})
        : {isNone:true}, {entriesPaged:async()=>[]});
    const metadata = Object.assign(async()=>({symbol:new TextEncoder().encode('ABC'),decimals:4}),{size:async()=>1});
    const query = {assets:{asset,metadata,account:async()=>null},poolAssets:{asset,metadata,account:async()=>some({balance:'9007199254740993123456789',status:'Liquid'})}};
    const api = {query,consts:{poolAssets:{removeItemsLimit:1000}},rpc:{chain:{getFinalizedHead:async()=>'0x01'}}, at:async()=>({query})};
    const navigate = path => mountAssetDirectory(root,{search:new URL(path,location.href).search,getApi:async()=>api,navigate,
        signing:{getContext:()=>({api,address:cleanup?account:null}),multisigs:()=>[]}});
    await navigate(location.search==='?asset-admin'?'/assets':'/assets?pool=1&id=7&account='+account);
}

if (location.search === '?preimages') {
    const {mountPreimages}=await import('../lib/preimage-directory-view.js');
    const root=document.querySelector('main');
    const address=registry.createType('AccountId',new Uint8Array(32).fill(5)).toString();
    const query={preimage:{requestStatusFor:Object.assign(async()=>({isSome:false}),{entriesPaged:async()=>[]})},
        system:{account:async()=>({data:{free:'99999999999999999',reserved:0,frozen:0}})}};
    const api={query,registry,runtimeMetadata:registry.metadata,genesisHash:fixture.genesisHash,runtimeVersion:fixture,
        at:async()=>({query,registry}),rpc:{chain:{getFinalizedHead:async()=>'0x01'}},
        consts:{balances:{existentialDeposit:'1000000'}},
        tx:{preimage:{notePreimage:hex=>({method:{args:[registry.createType('Bytes',hex)],toHex:()=>hex},paymentInfo:async()=>({partialFee:'123'})})}}};
    await mountPreimages(root,{getContext:()=>({api,address}),send:()=>{throw new Error('No wallet in the fixture.');}});
}

if (location.search==='?storage') {
    const {mountStorage}=await import('../lib/storage-workspace-view.js');
    const root=document.querySelector('main');
    root.id='cs-workspace';
    const api={isConnected:true,genesisHash:fixture.genesisHash,at:async()=>({registry}),
        rpc:{chain:{getFinalizedHead:async()=>fixture.blockHash},state:{getStorage:{raw:async()=>'0x1234'}}}};
    mountStorage(root,{storage:localStorage,getApi:()=>api,getSpec:()=>({at:''})});
}

if (location.search === '?voting') {
    const {mountVoting} = await import('../lib/democracy-editor-view.js');
    const root=document.querySelector('main');
    root.replaceChildren();
    const address=registry.createType('AccountId',new Uint8Array(32).fill(8)).toString();
    const api={
        query:{
            democracy:{votingOf:async()=>({isDirect:true,asDirect:{votes:[],prior:[0,0]}}),
                referendumInfoOf:async()=>({isSome:true,unwrap:()=>({isOngoing:true,asOngoing:{end:500}})})},
            system:{number:async()=>300,account:async()=>({data:{free:'99999999999999999999',reserved:0,frozen:0}})}
        },
        consts:{balances:{existentialDeposit:'10000000000'}},
        tx:{democracy:{vote:()=>({method:{args:[42,{isSplit:true}],toHex:()=>'0x00'},paymentInfo:async()=>({partialFee:123})})}}
    };
    const noWallet=()=>{throw new Error('No wallet in the fixture.');};
    mountVoting(root,{getContext:()=>({api,address}),submitSplit:noWallet,submitDelegation:noWallet});
}

if (location.search==='?apis') {
    const {mountRuntimeApis}=await import('../lib/runtime-apis-view.js');
    const root=document.querySelector('main');
    const api={genesisHash:fixture.genesisHash,rpc:{
        chain:{getFinalizedHead:async()=>fixture.genesisHash},
        state:{getRuntimeVersion:async()=>({specVersion:394,apis:[]}),call:async()=> '0x00'}
    }};
    mountRuntimeApis(root,{getApi:()=>api});
}

if (location.search==='?message') {
    const {mountMessageSigning}=await import('../lib/message-signing.js');
    const address=registry.createType('AccountId',new Uint8Array(32).fill(8)).toString();
    mountMessageSigning(document.querySelector('main'),{
        getContext:()=>({address,source:'polkadot-js',origin:location.origin,revision:0}),
        watch:()=>()=>{},resolve:async()=>({}),save:()=>{}
    });
}

if (location.search==='?bounties') {
    const {mountBounties}=await import('../lib/bounty-view.js');
    const address=registry.createType('AccountId',new Uint8Array(32).fill(7)).toString();
    const api={consts:{bounties:{bountyValueMinimum:'10000000000000'}}};
    await mountBounties(document.querySelector('main'),{search:'?new=1',getContext:()=>({api,address}),
        getSigner:()=>{throw new Error('No wallet in the fixture.');}});
}

if(location.search==='?indices'){
    const {mountIndices}=await import('../lib/account-indices-view.js');
    const address=registry.createType('AccountId',new Uint8Array(32).fill(7)).toString();
    const row={isSome:true,unwrap:()=>[address,'1000000000000',false]};
    const accounts=Object.assign(async n=>n===42?row:{isSome:false},{entriesPaged:async()=>[[{args:[42]},row]]});
    const query={indices:{accounts}};
    const api={registry,query,at:async()=>({query}),rpc:{chain:{getFinalizedHead:async()=>'0x'+'ab'.repeat(32)}},
        consts:{indices:{deposit:'1000000000000'}}};
    mountIndices(document.querySelector('main'),{getContext:()=>({api,address}),watch:()=>()=>{}});
}

if(location.search==='?treasury'){
    const {mountTreasuryMaintenance}=await import('../lib/treasury-maintenance-view.js');
    mountTreasuryMaintenance(document.querySelector('main'),{getContext:()=>({}),watch:()=>()=>{}});
}

if (location.search === '?treasury-spends') {
    const { createSpendPayoutUI } = await import('../lib/treasury-payout-view.js');
    const { createSignQuestion } = await import('../lib/sign-question.js');
    const address = registry.createType('AccountId', new Uint8Array(32).fill(7)).toString();
    const beneficiary = registry.createType('AccountId', new Uint8Array(32).fill(8)).toString();
    const spend = { amount: '1500000000000001', beneficiary, validFrom: 1000, expireAt: 2000 };
    const spends = [{ ...spend, index: 7, status: 'Pending' }, { ...spend, index: 8, status: 'Attempted' }];
    window.parity.spend = { beneficiary, submissions: 0 };
    const revision = () => 1;
    const ui = createSpendPayoutUI({
        selected: () => address, isMultisig: () => false, revision,
        askToSign: createSignQuestion({ doc: document, page: () => 1, wallet: revision, notice: () => {} }),
        fetchJson: async () => ({ block: 1499, nextBlock: 1500, decimals: 12, spends }),
        submit: () => { window.parity.spend.submissions++; throw new Error('No wallet in the fixture.'); },
        formatTime: () => '',
        makeTable({ container, rows, columns }) {
            const action = columns.find(column => column.key === 'action');
            container.innerHTML = rows.map(row => action.format(row)).join(' ');
        }
    });
    await ui.mount(document.querySelector('main'));
}

if(location.search==='?children'){
    const {mountChildren}=await import('../lib/child-bounty-view.js');
    const address=registry.createType('AccountId',new Uint8Array(32).fill(7)).toString();
    const some=value=>({isSome:true,unwrap:()=>value});
    const child=some({parentBounty:7,value:'5000000000000',fee:'0',curatorDeposit:'0',status:{type:'Added',value:{}}});
    const query={bounties:{bounties:async()=>some({status:{type:'Active',value:{curator:address,updateDue:1000}}})},
        childBounties:{childBounties:{entriesPaged:async()=>[[{args:[7,2]},child]]},
            parentChildBounties:async()=>1,childrenCuratorFees:async()=>0,parentTotalChildBounties:async()=>3,
            childBountyDescriptionsV1:async()=>some({toHex:()=>'0x446f6373'})},
        system:{number:async()=>100,account:async()=>({data:{free:'5000000000000'}})}};
    const api={query,consts:{treasury:{palletId:{toU8a:()=>new Uint8Array(8)}},childBounties:{maxActiveChildBountyCount:5}},
        rpc:{chain:{getFinalizedHead:async()=>'0x01'}},at:async()=>({query})};
    mountChildren(document.querySelector('main'),7,{getContext:()=>({api,address})});
}

if(location.search==='?scheduler'){
    const {mountAgenda}=await import('../lib/scheduler-agenda-view.js');
    const type=registry.lookup.getTypeDef(registry.metadata.pallets.find(p=>String(p.name)==='Scheduler')
        .storage.unwrap().items.find(i=>String(i.name)==='Agenda').type.asMap.value).sub.sub.type;
    const task=registry.createType(type,{origin:{system:'Root'},priority:12,maybePeriodic:[20,3],
        call:{Lookup:{hash_:'0x'+'ab'.repeat(32),len:150}}});
    const entry={isSome:true,unwrap:()=>task};
    const agenda=Object.assign(async()=>[entry],{entriesPaged:async()=>[[{args:[300]},[entry]]]});
    const query={scheduler:{agenda,retries:async()=>({isSome:false})},system:{number:async()=>100}};
    const api={rpc:{chain:{getFinalizedHead:async()=>'0x01'}},at:async()=>({registry,query})};
    mountAgenda(document.querySelector('main'),{getApi:async()=>api});
}

if(location.search==='?direct-rpc'){
    const {mountDirectRpc}=await import('../lib/rpc-direct-view.js');
    mountDirectRpc(document.querySelector('main'));
}

if(location.search==='?node-diagnostics'){
    const {mountDiagnostics}=await import('../lib/node-diagnostics.js');
    mountDiagnostics(document.querySelector('main'),{observe:({render})=>{
        render({best:{height:9,hash:'0x'+'ab'.repeat(32)},finalized:null,health:{peers:0,isSyncing:true},
            latency:12,requests:4,notifications:1,stream:'Live',errors:['chain_getFinalizedHead'],
            rows:[{height:9,hash:'0x'+'cd'.repeat(32),status:'Competing'}]});
        return ()=>{};
    }});
}

if(location.search==='?playground'){
    const {mountPlayground}=await import('../lib/playground-view.js');
    const api={isConnected:true,genesisHash:fixture.genesisHash,rpc:{chain:{subscribeFinalizedHeads:async()=>()=>{}}}};
    mountPlayground(document.querySelector('main'),{getApi:()=>api,watch:()=>()=>{}});

}

if(location.search==='?offline-codecs'){
    const {mountCodecs}=await import('../lib/offline-codecs.js');
    mountCodecs(document.querySelector('main'));
}

if(location.search==='?settings'){
    const {mountSettings}=await import('../lib/explorer-settings.js');
    mountSettings(document.querySelector('main'),{storage:localStorage,sources:{},current:()=>({}),refresh:()=>{}});
}

if(location.search==='?runtime-tools'){
    const {mountRuntimeTools}=await import('../lib/runtime-tools.js');
    const section=document.createElement('section');
    document.querySelector('main').prepend(section);
    const api={registry,runtimeVersion:fixture,rpc:{chain:{getFinalizedHead:async()=>fixture.blockHash,
        getHeader:async()=>({number:fixture.blockNumber})}},at:async()=>({registry,query:{
        safeMode:{enteredUntil:async()=>({isNone:true})},txPause:{pausedCalls:async()=>({isNone:false})},
        multiBlockMigrations:{cursor:async()=>({isNone:true})},system:{events:async()=>[]}
    }})};
    mountRuntimeTools(section,{getApi:()=>api,editor});
}

if(location.search==='?staking-tools'){
    const {mountStakingTools}=await import('../lib/staking-maintenance-view.js');
    const api={rpc:{chain:{getFinalizedHead:async()=>100,getHeader:async()=>({number:100})}}};
    mountStakingTools(document.querySelector('main'),{getContext:()=>({api}),watch:()=>()=>{}});
}

// The Stake again dialog on an in-memory chain. The hash picks the state (#none, #validator, ...); without one: three amounts, a part typed.
if(location.search==='?restake'){
    const {createRestakeDialog}=await import('../lib/restake-view.js');
    const {escapeHtml}=await import('../lib/html-escape.js');
    const host=document.querySelector('main');
    host.append(document.getElementById('restake-fixture').content.cloneNode(true));
    const root=document.getElementById('restake-modal'),scene=location.hash.slice(1),me='es-fixture-account',P=10n**12n,day=86400000;
    const n=v=>({toNumber:()=>Number(v),toString:()=>String(v)}),opt=v=>({isSome:v!=null,unwrap:()=>v});
    const bare=['none','confirm','done','minimum','multisig','multisig-confirm'].includes(scene)||scene.startsWith('card');
    const chunks=scene==='one'?[[500n*P,527]]:scene==='many'?Array.from({length:12},(_,i)=>[BigInt(i+1)*1234567n*P+1n,516+i]):[[200n*P,500],[200n*P,512],[300n*P,527]];
    const read=v=>async()=>{if(scene==='failed')throw new Error('fixture');if(scene==='loading')await new Promise(()=>{});return v;};
    const api={consts:{staking:{sessionsPerEra:n(6),bondingDuration:n(28)},babe:{epochDuration:n(1200),expectedBlockTime:n(12000)},balances:{existentialDeposit:n(P)}},
        query:{system:{number:read(n(900)),account:async()=>({data:{free:n(50n*P),reserved:n(0),frozen:n(0)}})},staking:{bonded:read(opt(scene==='controller'?'es-other-account':me)),
            ledger:read(opt({stash:me,active:n(bare?0n:1000n*P),unlocking:chunks.map(([value,era])=>({value:n(value),era:n(era)}))})),
            currentEra:read(opt(n(500))),activeEra:read(opt({index:n(500),start:opt(n(Date.now()))})),nominators:read(opt(bare?null:{targets:Array(8).fill(me)})),
            validators:{size:read(n(scene==='validator'?40:0))},minNominatorBond:read(n(100n*P))}},
        tx:{staking:{rebond:()=>({method:{},paymentInfo:async()=>({partialFee:2100000000n})})}}};
    const dialog=createRestakeDialog({root,api:()=>api,data:()=>({address:me,staking:{}}),connected:()=>me,same:(a,b)=>a===b,esc:escapeHtml,short:a=>a.slice(0,8),
        duration:ms=>Math.round(ms/day)+' days',tracked:()=>null,revision:()=>1,multisig:()=>scene.startsWith('multisig'),chooseValidators(){},touch(){},onContinue:again=>{dialog.close();openCard(again);}});
    // The Stake card on the carried amount, with eight validators of its own choice (scenes card, card-advanced, card-changed).
    let openCard=()=>{};
    if(scene.startsWith('card')){
        const {createStakeCard}=await import('../lib/stake-card-view.js');
        host.append(document.getElementById('stake-card-fixture').content.cloneNode(true));
        let chosen=[],card;
        const names=['Northern Lights','Harbour','Stakehouse Validator One','Meridian','Orchard','Lantern','Fjord','Summit'];
        const validators=names.map((name,i)=>({address:'es-validator-'+(i+1),name,active:true,commission:5,blocked:false,selfStake:1000,totalStake:50000,exposurePages:1,exposureNominators:20,backers:20,
            identity:{hasIdentity:false,verified:false,parent:null},slashEras:[],commissionHistory:{raisedRecently:false,pendingRaise:false},perf:{28:{status:'ok',apr:20-i/2,erasUsed:28,electedEras:28,missedEras:0,reliability:100}}}));
        const staking={totalStaked:700,activeStaked:0,nominating:[],ledgerRead:'ok',controller:me};
        api.tx.staking.nominate=()=>({});api.tx.utility={batchAll:()=>({method:{},paymentInfo:async()=>({partialFee:3900000000n})})};
        card=createStakeCard({root:document.getElementById('stake-modal'),storage:{getItem:()=>JSON.stringify(scene==='card-advanced'?'advanced':'simple'),setItem(){}},esc:escapeHtml,short:a=>a.slice(0,8),duration:ms=>Math.round(ms/day)+' days',
            same:(a,b)=>a===b,connected:()=>me,quota:()=>16,api:()=>api,selection:{get:()=>chosen,set:v=>{chosen=v;}},revision:()=>1,backToAmount:o=>dialog.open(o)});
        window.__restakeCard=card;
        openCard=again=>{
            document.getElementById('stake-modal').style.display='flex';
            const token=card.open({data:{address:me,balance:{free:51,transferable:50},staking,network:{minStake:100,eraDurationMs:day,unbondingMs:28*day}},again});
            if(scene==='card-advanced'){document.getElementById('stake-view-switch').click();}
            card.setPayee({kind:'staked'},token);
            card.setSnapshot({validators,meta:{full:true,activeEra:500,maxNominations:16,exposurePageSize:256}},token);
        };
    }
    (await import('../lib/input-actions.js')).startInputActionsObserver(document);
    dialog.open({ready:scene==='ready'});
    await new Promise(done=>setTimeout(done,100));
    const field=document.getElementById('restake-amount-input'),type=v=>{field.value=v;field.dispatchEvent(new Event('input',{bubbles:true}));};
    if(!['failed','loading','validator','controller'].includes(scene))type(scene==='over'?'900':scene==='ready'?'700':scene==='many'?'9000000':scene==='minimum'?'60':'350');
    if(scene.startsWith('card'))document.getElementById('restake-continue-btn').click();
    if(scene==='card-changed'){
        await new Promise(done=>setTimeout(done,50));
        api.query.staking.currentEra=read(opt(n(512)));
        await window.__restakeCard.recheck(async()=>null);
    }
    if(['confirm','done','multisig-confirm'].includes(scene))document.getElementById('restake-bare-btn').click();
    if(scene==='unknown'){
        const go=await dialog.check({wanted:()=>true});go.beforeBroadcast({});go.onStage('stalled');
        dialog.settled();
        await dialog.open();
    }
    if(scene==='done'||scene==='declined'){
        const go=await dialog.check({wanted:()=>true});
        if(scene==='done')go.onSuccess();else go.onError('Cancelled. You declined the signature in your wallet, so nothing was sent.',{stage:'cancelled'});
        dialog.settled();
    }
}

// The questions before signing (lib/sign-question.js), with a fee that arrives after the question is drawn. #<question>, and
// -reading, -unread or -multisig for the other states of the fee line. Nothing is signed.
if(location.search==='?sign-questions'){
    const q=await import('../lib/sign-question.js'),P=10n**12n,[name,state]=location.hash.slice(1).split('-');
    const who='es-fixture-account',judgements=[],api={query:{identity:{identityOf:async()=>({deposit:200n*P/10n,judgements}),subsOf:async()=>[5n*P,['a']]},proxy:{proxies:async()=>[[{}],23n*P]}},consts:{proxy:{proxyDepositBase:20n*P,proxyDepositFactor:3n*P}}};
    const all={clear:q.clearIdentityQuestion({address:who}),vote:q.motionVoteQuestion({body:'council',idx:12,aye:true,multisig:state==='multisig'}),
        close:q.motionCloseQuestion({body:'council',idx:12}),passed:q.motionCloseQuestion({body:'council',idx:12,outcome:'passed'}),failed:q.motionCloseQuestion({body:'council',idx:12,outcome:'failed'}),
        second:q.secondQuestion({idx:7,deposit:100,pdex:n=>n.toFixed(4)}),proxy:q.removeProxyQuestion({address:'esAbc...xyz',type:'Staking',delay:0,owner:who})};
    const ask=q.createSignQuestion({doc:document,page:()=>0,wallet:()=>0,notice(){},api:()=>api,multisig:()=>state==='multisig',
        estimate:async()=>state==='reading'?new Promise(()=>{}):state==='unread'?{status:'unknown'}:{status:'ok',fee:2100000000n}});
    ask(all[name]||all.clear,{payer:who,fee:()=>({})});
}

// A dialog while an earlier transaction has no known result (lib/open-result-view.js), on an in-memory chain. The hash picks the
// scene: send-refused, send-question, send-gone, unstake-refused, stake-refused.
if(location.search==='?open-result'){
    const {createOpenResults}=await import('../lib/open-result.js');
    const {createOpenNotes}=await import('../lib/open-result-view.js');
    const {holdingDialog}=await import('../lib/close-control.js');
    const scene=location.hash.slice(1),kind=scene.split('-')[0],me='esFixtureAccount',to='esoFixtureRecipientAAAAAAAAAAAAAAAAAAAAAAAAAAwXyZ';
    document.querySelector('main').append(document.getElementById((kind==='stake'?'stake-card':kind)+'-fixture').content.cloneNode(true));
    const n=v=>({toString:()=>String(v)}),chain={height:8412050,nonce:7};
    const results=createOpenResults({height:()=>chain.height,read:async()=>chain,lookup:async()=>({found:false,fromBlock:chain.height+3,toBlock:chain.height-196})});
    const notes=createOpenNotes({doc:document,results,revision:()=>1,node:()=>1});
    const what=kind==='send'?{action:'Transfer',amount:'25',to}:{action:'Unstake',amount:'50'},group=kind==='send'?'send':'ledger';
    await results.attempt({group,address:me,what}).wrap({}).beforeBroadcast({nonce:n(7),hash:'0x'+'ab'.repeat(32),era:{isMortalEra:true,asMortalEra:{period:n(32),phase:n(13),birth:()=>n(8412045),death:()=>n(8412077)}}});
    const modal=document.getElementById(kind+'-modal'),button='submit-'+kind+'-tx-btn',slot=kind+'-open-note',other=scene==='send-question';
    modal.style.display='flex';
    if(kind==='send'){document.getElementById('send-to-input').value=other?'esqAnotherRecipientBBBBBBBBBBBBBBBBBBBBBBBBBBqRsT':to;document.getElementById('send-amount-input').value=other?'3':'25';}
    if(kind==='unstake')document.getElementById('unstake-amount-input').value='10';
    if(scene==='send-gone')chain.height=8412077;
    document.getElementById(button).disabled=false;
    document.getElementById(button).addEventListener('click',holdingDialog(modal,async(event,hold)=>{
        window.__once=await notes.press({group,address:me,what:other?{...what,amount:'3',to:'esq'}:kind==='stake'?{action:'Stake',amount:'10'}:what,hold,slot,button});
    }));
    document.getElementById(button).click();
}
