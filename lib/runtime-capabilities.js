import { decodeAddress } from '@polkadot/util-crypto';
import { networkFromGenesis } from './fixture-name.js';
import { liveRuntimeError } from './live-runtime.js';

const text = value => value?.toString?.() ?? '';
const camel = value => text(value).replace(/_([a-z])/g, (_, c) => c.toUpperCase()).replace(/^./, c => c.toLowerCase());
const versionKey = v => [v?.specName, v?.specVersion, v?.transactionVersion].map(text).join(':');
const identity = api => text(api?.genesisHash) + ':' + versionKey(api?.runtimeVersion);
const RELOAD = 'The mainnet runtime changed. Please reload to verify its capabilities before continuing.';
const OFFLINE = 'The mainnet connection is offline. Please reconnect and review the transaction again.';

// A metadata name alone is insufficient: the decorated API must expose a
// callable method too. RPC availability is separate from runtime capabilities.
function hasMethod(api, path) {
    const [kind, section, method] = path.split('.');
    if (typeof api?.[kind]?.[section]?.[method] !== 'function') return false;
    const pallet = api.runtimeMetadata?.asLatest?.pallets.find(p => camel(p.name) === section);
    if (!pallet) return false;
    if (kind === 'query') return pallet.storage.isSome && pallet.storage.unwrap().items.some(i => camel(i.name) === method);
    if (kind === 'tx') return pallet.calls.isSome && api.registry.lookup.getSiType(pallet.calls.unwrap().type).def.asVariant.variants.some(v => camel(v.name) === method);
    return false;
}

// Existing runtime-dependent entry points. Generic explorer/history routes
// deliberately do not depend on the live runtime. New pages add requirements
// here as they are delivered; a pallet's existence never creates a new page.
const ROUTES = {
    bounties: ['query.bounties.bounties','query.bounties.bountyDescriptions'],
    preimages: ['query.preimage.preimageFor'],
    council: ['query.council.members'], democracy: ['query.democracy.referendumInfoOf'],
    treasury: ['query.treasury.proposalCount'], validators: ['query.session.validators'],
    validator: ['query.session.validators'], validate: ['query.staking.bonded', 'tx.staking.validate', 'tx.session.setKeys'],
    stake: ['query.staking.bonded', 'tx.staking.bond'], staking: ['query.staking.bonded', 'tx.staking.bond'],
    unstake: ['query.staking.bonded', 'tx.staking.unbond'], 'staking-rewards': ['query.staking.erasRewardPoints'],
    assets: ['asset','metadata','account'], sudo: ['tx.sudo.sudo'], 'staking/pools': ['query.nominationPools.bondedPools']
};
const NOT_IMPLEMENTED = new Set(['sudo', 'staking/pools']);

export function createCapabilitySession() {
    let api, key, metadata, invalidated = false, connectionRevision = 0;
    const observers = new Set();
    const notify = () => { for (const listener of observers) listener(); };
    const error = () => {
        if (!api) return 'The mainnet connection is not ready yet.';
        if (networkFromGenesis(text(api.genesisHash)) !== 'mainnet') return 'This node is not Polkadex mainnet.';
        if (invalidated || key !== identity(api) || metadata !== api.runtimeMetadata) return RELOAD;
        if (!api.runtimeMetadata?.asLatest?.pallets) return 'Mainnet metadata is not ready yet.';
        if (api.isConnected === false) return OFFLINE;
        return liveRuntimeError(api);
    };
    return {
        subscribe(listener) { observers.add(listener); return () => observers.delete(listener); },
        adopt(value) {
            api = value; key = identity(api); metadata = api?.runtimeMetadata;
            connectionRevision++;
            api?.on?.('disconnected', () => { if (api === value) { connectionRevision++; notify(); } });
            notify();
        },
        observeVersion(version) { if (api && text(api.genesisHash) + ':' + versionKey(version) !== key) invalidated = true; notify(); },
        error,
        routeError(target) {
            const path = String(target || '').replace(/^\//, '').split(/[?#]/)[0];
            const route = ROUTES[path] ? path : path.split('/')[0];
            if (!ROUTES[route] || !api) return null;
            // REST browsing remains usable during a temporary browser-link outage.
            const problem = error();
            if (problem && problem !== OFFLINE) return problem;
            if (invalidated || key !== identity(api) || metadata !== api.runtimeMetadata) return RELOAD;
            const supported = route === 'assets'
                ? ['assets','poolAssets'].some(pallet => ROUTES.assets.every(method => hasMethod(api, 'query.' + pallet + '.' + method)))
                : ROUTES[route].every(p => hasMethod(api, p));
            if (!supported) return 'This feature is not available in the connected mainnet runtime.';
            return NOT_IMPLEMENTED.has(route) ? 'This feature is not yet implemented in the explorer.' : null;
        },
        signingCheck() {
            const start = key, startMetadata = metadata, revision = connectionRevision;
            return () => revision === connectionRevision && start === key && startMetadata === metadata && !error();
        }
    };
}

// Explicit signed-origin policy for the actions the explorer currently builds.
// Metadata encodes types, not dispatch authorization. Unknown/privileged calls
// need a reviewed origin policy before becoming a direct wallet action. Inner
// calls in multisig/proxy/governance remain subject to their dispatch origin.
const SIGNED = {
    balances: ['transferKeepAlive', 'transferAllowDeath', 'transferAll'],
    staking: ['bond', 'bondExtra', 'nominate', 'chill', 'unbond', 'withdrawUnbonded', 'rebond', 'setPayee', 'validate', 'payoutStakers', 'payoutStakersByPage', 'kick', 'setController', 'updatePayee', 'forceApplyMinCommission', 'reapStash', 'chillOther', 'migrateCurrency'],
    session: ['setKeys', 'purgeKeys'],
    democracy: ['vote', 'second', 'removeVote', 'removeOtherVote', 'unlock', 'delegate', 'undelegate'],
    elections: ['vote', 'removeVoter', 'submitCandidacy', 'renounceCandidacy'],
    preimage: ['notePreimage','unnotePreimage','ensureUpdated'],
    identity: ['setIdentity', 'clearIdentity'],
    proxy: ['addProxy', 'removeProxy', 'proxy', 'proxyAnnounced', 'announce', 'removeAnnouncement', 'rejectAnnouncement', 'removeProxies', 'pokeDeposit'],
    multisig: ['asMulti', 'asMultiThreshold1', 'approveAsMulti', 'cancelAsMulti'],
    utility: ['batch', 'batchAll', 'forceBatch'],
    treasury: ['payout', 'checkStatus'],
    system: ['remark', 'remarkWithEvent']
};
const sameAddress = (a, b) => {
    try { return String(decodeAddress(text(a))) === String(decodeAddress(text(b))); } catch (_) { return false; }
};
export function signedOriginPolicy({ section, method }) {
    if (['council', 'technicalCommittee'].includes(section) && ['propose', 'vote', 'close'].includes(method)) return 'member';
    const policy = ['electionsPhragmen', 'phragmenElection'].includes(section) ? 'elections' : section;
    return SIGNED[policy]?.includes(method) ? 'signed' : 'restricted';
}
export async function assertCallableTransaction(api, tx, address) {
    const section = tx?.method?.section, method = tx?.method?.method;
    if (!hasMethod(api, `tx.${section}.${method}`)) throw new Error('This transaction is not available in the connected mainnet runtime.');
    if (!address) throw new Error('Please connect your wallet before signing.');
    const policy = signedOriginPolicy({ section, method });
    if (policy === 'member') {
        if (!hasMethod(api, `query.${section}.members`)) throw new Error('Collective membership cannot be verified.');
        const members = await api.query[section].members();
        if (!Array.isArray(members)) throw new Error('Collective membership cannot be verified.');
        if (!members.some(m => sameAddress(m, address))) throw new Error('Only a current member can use this collective action.');
        return;
    }
    if (policy === 'restricted') throw new Error('This call requires a privileged or unverified origin. Use its reviewed governance workflow.');
}

const initiallyHidden = new WeakMap();
export function applyCapabilityNavigation(document, gate) {
    document.querySelectorAll('.nav-item[data-target]').forEach(link => {
        if (!initiallyHidden.has(link)) initiallyHidden.set(link, link.hidden);
        link.hidden = initiallyHidden.get(link) || !!gate.routeError(link.dataset.target);
    });
}
