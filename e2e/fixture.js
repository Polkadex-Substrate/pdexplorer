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
