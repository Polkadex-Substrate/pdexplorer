import { decodeAddress, encodeAddress } from '@polkadot/util-crypto';
import { sameAccount } from './multisig.js';
import { proxyTypesOf, proxyTypesProblem } from './validator-delegate.js';
import { feeShortfall } from './fee-preflight.js';
import { assertCallableTransaction } from './runtime-capabilities.js';

function amount(n) {
    if (!/^\d+$/.test(String(n))) throw new Error('Cannot verify proxy state.');
    return BigInt(String(n));
}
function deposit(constants, prefix, count) {
    return count ? String(amount(constants[prefix+'Base']) + amount(constants[prefix+'Factor']) * BigInt(count)) : '0';
}
export async function prepareProxy(api, signer, real, request, decoded) {
    const action = request.mode ?? 'immediate';
    const method = new Map([['immediate','proxy'],['announce','announce'],['execute','proxyAnnounced'],
        ['remove','removeAnnouncement'],['reject','rejectAnnouncement']]).get(action);
    if (!method) throw new Error('Unknown proxy action.');
    const cancel = action === 'reject' || action === 'remove';
    const delegate = action === 'reject' ? encodeAddress(decodeAddress(request.delegate),88) : signer;
    if (action === 'reject' && signer !== real) throw new Error('Connect the proxied account to reject an announcement.');
    const proxy = { action, delegate, real, callHash: decoded.callHash };
    if (!cancel) {
        const problem = proxyTypesProblem(proxyTypesOf(api));
        if (problem) throw new Error(problem);
        const [defs] = await api.query.proxy.proxies(real);
        const def = Array.from(defs).find(d => sameAccount(String(d.delegate),delegate) && String(d.proxyType) === request.type);
        if (!def) throw new Error('No matching proxy delegation.');
        proxy.type = request.type;
        proxy.delay = Number(amount(def.delay));
        if (!Number.isSafeInteger(proxy.delay)) throw new Error('Cannot verify proxy delay.');
        if (action === 'immediate' && proxy.delay) throw new Error('Delayed proxy. Announce this call first.');
        if (action !== 'immediate' && !proxy.delay) throw new Error('This delegation has no delay. Use Execute now.');
    }
    const { call, callHash } = decoded;
    if (action !== 'immediate') {
        const [items, held] = await api.query.proxy.announcements(delegate);
        const list = Array.from(items);
        const matches = list.filter(item => sameAccount(String(item.real),real) && String(item.callHash) === callHash);
        if (action === 'announce') {
            if (matches.length) throw new Error('Call already announced. Check the waiting period.');
            if (list.length >= Number(amount(api.consts.proxy.maxPending))) throw new Error('Pending announcement limit reached.');
        } else {
            if (!matches.length) throw new Error('No matching announcement. Check the account and call hash.');
            proxy.heights = matches.map(item => Number(amount(item.height)));
            if (action === 'execute') {
                proxy.eligible = Math.min(...proxy.heights) + proxy.delay;
                const now = amount((await api.rpc.chain.getHeader()).number);
                if (!Number.isSafeInteger(proxy.eligible) || now < proxy.eligible) throw new Error('Wait until block '+proxy.eligible+' to execute.');
            }
        }
        proxy.reserved = String(amount(held));
        proxy.required = deposit(api.consts.proxy,'announcementDeposit',list.length + (action === 'announce' ? 1 : -matches.length));
    }
    await assertCallableTransaction(api,{method:{section:'proxy',method}},signer);
    let tx;
    switch (method) {
        case 'announce': tx = api.tx.proxy.announce(real,callHash); break;
        case 'proxyAnnounced': tx = api.tx.proxy.proxyAnnounced(delegate,real,proxy.type,call); break;
        case 'rejectAnnouncement': tx = api.tx.proxy.rejectAnnouncement(delegate,callHash); break;
        case 'removeAnnouncement': tx = api.tx.proxy.removeAnnouncement(real,callHash); break;
        case 'proxy': tx = api.tx.proxy.proxy(real,proxy.type,call); break;
    }
    return {tx,proxy};
}

export const isProxyMaintenance = call => call?.section === 'proxy' && ['removeProxies','pokeDeposit'].includes(call.method);

export async function prepareMaintenance(api, account, call) {
    const [defs, held] = await api.query.proxy.proxies(account);
    const definitions = Array.from(defs,d=>[String(d.delegate),String(d.proxyType),String(amount(d.delay))]);
    const remove = call.method === 'removeProxies';
    if (remove && !definitions.length) throw new Error('This account has no proxies.');
    const maintenance = {action:call.method, count:definitions.length, definitions, reserved:String(amount(held)), required:'0'};
    if (!remove) {
        const [items, announcementHeld] = await api.query.proxy.announcements(account);
        maintenance.announcements = Array.from(items,a=>[String(a.real),String(a.callHash),String(amount(a.height))]);
        maintenance.proxyReserve = maintenance.reserved;
        maintenance.reserved = String(amount(held) + amount(announcementHeld));
        maintenance.required = String(BigInt(deposit(api.consts.proxy,'proxyDeposit',definitions.length)) +
            BigInt(deposit(api.consts.proxy,'announcementDeposit',maintenance.announcements.length)));
    }
    return maintenance;
}

export function proxyReceipt(proxy, named) {
    if (proxy?.action === 'announce') {
        const events = named('proxy','Announced');
        const [real,delegate,hash] = events[0]?.data || [];
        return events.length === 1 && sameAccount(String(real),proxy.real) && sameAccount(String(delegate),proxy.delegate)
            && String(hash) === proxy.callHash ? 'announced' : 'unverified';
    }
    if (['reject','remove'].includes(proxy?.action)) return 'cancelled';
    return null;
}

export async function checkProxyReserve(api, signer, details, fee) {
    if (details?.required === undefined || details.action === 'reject') return;
    const deposit = amount(details.required) - amount(details.reserved);
    if (deposit <= 0n) return;
    const { data } = await api.query.system.account(signer);
    if (feeShortfall({fee, deposit, free:amount(data.free), reserved:amount(data.reserved),
        frozen:amount(data.frozen), ed:amount(api.consts.balances.existentialDeposit)})) {
        throw new Error('Insufficient free PDEX for the deposit and fee.');
    }
}
