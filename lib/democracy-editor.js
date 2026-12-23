import { encodeAddress, decodeAddress } from '@polkadot/util-crypto';
import { checkRecipient } from './recipient-network.js';
import { sameAccount } from './multisig.js';
import { pdexToPlanck } from './wallet-safety.js';
import { LOCK_PERIODS } from './democracy-lock-projection.js';
import { feeShortfall } from './fee-preflight.js';

function units(input) {
    const text = String(input).trim();
    if (!/^\d{1,27}(?:\.\d{1,12})?$/.test(text)) throw new Error('Enter PDEX with up to 12 decimal places.');
    const raw = pdexToPlanck(text);
    if (BigInt(raw) >= 2n ** 128n) throw new Error('Amount too large.');
    return raw;
}
const stale = () => { throw new Error('Account, vote or fee changed. Review again.'); };
const variant = item => String(item.type ?? item);
const total = vote => vote.balance ?? String(BigInt(vote.aye) + BigInt(vote.nay));
const maximum = amounts => amounts.reduce((a,b) => BigInt(b) > BigInt(a) ? String(b) : a, '0');

export async function readVoting(api,address) {
    if (!api?.query.democracy?.votingOf) throw new Error('Voting is unavailable.');
    const voting = await api.query.democracy.votingOf(address);
    const data = voting.isDelegating ? voting.asDelegating : voting.isDirect ? voting.asDirect : null;
    if (!data) throw new Error('Unknown voting state.');
    const prior = {until:Number(data.prior[0]), amount:String(data.prior[1])};
    if (voting.isDelegating) return {target:encodeAddress(decodeAddress(data.target.toString()),88),
        conviction:variant(data.conviction),balance:String(data.balance),prior,votes:[]};
    const votes = Array.from(data.votes, ([number,vote]) => {
        const index = Number(number);
        if (vote.isSplit) return {index,aye:String(vote.asSplit.aye),nay:String(vote.asSplit.nay)};
        if (!vote.isStandard) throw new Error('Unsupported vote type.');
        const {vote:side,balance} = vote.asStandard;
        return {index,side:side.isAye ? 'Aye' : 'Nay',conviction:variant(side.conviction),balance:String(balance)};
    });
    return {votes,prior};
}

export async function reviewVoting(getContext, input) {
    const start = getContext();
    const {api,address,revision} = start;
    if (!api || !address) throw new Error('Connect an account first.');
    const request = {...input};
    const metadata = api.runtimeMetadata, version = api.runtimeVersion;
    function check() {
        const now = getContext();
        if (now.error) throw new Error(now.error);
        if (now.api !== api || api.runtimeMetadata !== metadata || api.runtimeVersion !== version || api.isConnected === false || revision !== now.revision || !sameAccount(now.address,address)) stale();
    }
    async function prepare() {
        check();
        const [before,height,{data}] = await Promise.all([readVoting(api,address),api.query.system.number(),api.query.system.account(address)]);
        const mode = request.mode;
        const model = {mode,address,before};
        // Changing a vote or delegation extends a lock. A smaller new amount
        // does not by itself release any existing lock.
        const amounts = [before.balance || '0',before.prior.amount,...before.votes.map(total)];
        let tx;
        if (mode === 'delegate') {
            if (before.votes.length) throw new Error('Remove existing votes in My Account before delegating.');
            const recipient = checkRecipient(request.target);
            if (!recipient.ok) throw new Error('Enter a Polkadex delegate address.');
            if (sameAccount(address,recipient.address)) throw new Error('You cannot delegate to yourself.');
            const conviction = request.conviction;
            const period = Number(api.consts.democracy?.voteLockingPeriod);
            if (!Object.hasOwn(LOCK_PERIODS,conviction) || !Number.isSafeInteger(period) || period <= 0 ||
                (before.target && !Object.hasOwn(LOCK_PERIODS,before.conviction))) throw new Error('Check the conviction period.');
            const balance = units(request.balance);
            Object.assign(model,{balance,target:recipient.address,conviction,newPeriod:period * LOCK_PERIODS[conviction],
                oldPeriod:before.target ? period * LOCK_PERIODS[before.conviction] : 0});
            if (!api.tx.democracy?.delegate) throw new Error('Delegation is unavailable.');
            tx = api.tx.democracy.delegate(recipient.address,conviction,balance);
        } else if (mode === 'split') {
            if (before.target) throw new Error('Undelegate in My Account before voting.');
            if (!/^\d{1,10}$/.test(String(request.ref)) || Number(request.ref) > 4294967295) throw new Error('Check the referendum index.');
            const index = Number(request.ref);
            const opt = await api.query.democracy.referendumInfoOf(index);
            const info = opt.isSome ? opt.unwrap() : null;
            const end = info?.isOngoing ? Number(info.asOngoing.end) : 0;
            if (!Number.isSafeInteger(end) || !(Number(height) < end)) throw new Error('Referendum ended or unavailable.');
            const aye = units(request.aye), nay = units(request.nay);
            Object.assign(model,{index,end,aye,nay,balance:String(BigInt(aye)+BigInt(nay))});
            if (!api.tx.democracy?.vote) throw new Error('Split voting is unavailable.');
            tx = api.tx.democracy.vote(index,{Split:{aye,nay}});
            if (!tx.method.args[1].isSplit) throw new Error('Split voting is unavailable.');
        } else throw new Error('Choose a voting action.');
        if (!BigInt(model.balance)) throw new Error('Enter a positive total.');
        const fee = String((await tx.paymentInfo(address)).partialFee);
        if (BigInt(data.free.toString()) < BigInt(model.balance) + BigInt(fee) ||
            feeShortfall({fee,free:data.free,frozen:data.frozen,reserved:data.reserved,ed:api.consts.balances.existentialDeposit})) {
            throw new Error('Insufficient free balance for the lock and fee.');
        }
        check();
        Object.assign(model,{locked:maximum([...amounts,model.balance]),hex:tx.method.toHex(),fee});
        return {model,tx};
    }
    const {model} = await prepare(), fingerprint = JSON.stringify(model);
    async function buildTx(network) {
        if (network !== api) stale();
        const fresh = await prepare();
        if (JSON.stringify(fresh.model) !== fingerprint) stale();
        return fresh.tx;
    }
    async function applied() {
        check();
        const after = await readVoting(api,address);
        check();
        if (model.mode === 'delegate') return after.target === model.target && after.balance === model.balance && after.conviction === model.conviction;
        return after.votes.some(v => v.index === model.index && v.aye === model.aye && v.nay === model.nay);
    }
    return {model,revision,buildTx,applied,beforeBroadcast:async signed => {
        const tx = await buildTx(api);
        if (signed.method.toHex() !== tx.method.toHex()) stale();
    }};
}
