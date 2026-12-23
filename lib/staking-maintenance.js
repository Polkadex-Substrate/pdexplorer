import {assetAddress as address} from './asset-directory.js';
import {recipient} from './asset-actions.js';
import {collectiveProposal} from './collective-proposal.js';
import {feeShortfall} from './fee-preflight.js';
import {lockIdText} from './balance-locks.js';

const unwrap=o=>o.isSome?o.unwrap():null;
const hex=x=>x.toHex?.()??String(x);
const stakingLock=async(q,stash)=>Array.from(await q.balances.locks(stash)).find(l=>lockIdText(l.id)==='staking ');
const validator=async(st,stash)=>Number(await st.validators.size(stash))>0;
const targets=async(st,nominator)=>Array.from(unwrap(await st.nominators(nominator))?.targets||[],address);
function integer(v,label){
    if(!/^(0|[1-9]\d{0,9})$/.test(v)||Number(v)>4294967295)throw new Error('Enter a valid '+label+'.');
    return Number(v);
}
async function deferred(st,era){
    return Array.from(await st.unappliedSlashes(era),(row,index)=>({
        era,index,validator:address(row.validator),own:String(row.own),
        others:Array.from(row.others,([a,v])=>({account:address(a),amount:String(v)}))
    }));
}

// Follow finalized parents only. The event pallet does not identify an offender in Offence.
export async function slashWindow(api,eraText='',end='',current=()=>true){
    const chain=api.rpc.chain,head=await chain.getFinalizedHead();
    const latest=Number((await chain.getHeader(head)).number);
    const to=end===''?latest:integer(end,'block');
    if(to>latest)throw new Error('Choose a finalized block.');
    const st=(await api.at(head)).query.staking;
    const active=unwrap(await st.activeEra());
    const era=eraText===''?integer(Number(active?.index)+1,'era'):integer(eraText,'era');
    const result={era,to,from:Math.max(0,to-11),deferred:await deferred(st,era),events:[],missing:[]};
    let hash=to===latest?head:await chain.getBlockHash(to);
    for(let block=to;block>=result.from;block--){
        if(!current())throw new Error('History changed.');
        const header=await chain.getHeader(hash);
        if(Number(header.number)!==block)throw new Error('Block unavailable.');
        try{
            const q=(await api.at(hash)).query;
            const [rows,atEra]=await Promise.all([q.system.events(),q.staking.activeEra()]);
            const observed=unwrap(atEra)?.index;
            for(const {event:e} of rows){
                const [a,b,c]=e.data,kind=String(e.method);
                const item={block,kind,observed:observed==null?null:Number(observed)};
                if(e.section==='staking'&&kind==='Slashed')result.events.push({...item,account:address(a),amount:String(b)});
                if(e.section==='staking'&&kind==='SlashReported')result.events.push({...item,account:address(a),fraction:String(b),era:Number(c)});
                if(e.section==='offences'&&kind==='Offence')result.events.push({...item,code:hex(a),slot:hex(b)});
            }
        }catch{result.missing.push(block);}
        hash=header.parentHash;
    }
    return result;
}

async function cancellation(api,signer,input){
    const era=integer(input.era,'era'),index=integer(input.index,'index');
    const members=Array.from(await api.query.council.members(),address);
    if(!members.includes(signer))throw new Error('Connect a Council member.');
    const queue=await deferred(api.query.staking,era),slash=queue[index];
    if(!slash||input.snapshot&&JSON.stringify(slash)!==input.snapshot)throw new Error('Slash changed. Reload history.');
    const call=api.tx.staking.cancelDeferredSlash(era,[index]);
    const threshold=Math.ceil(members.length*3/4);
    const {tx,model}=await collectiveProposal(api,signer,{body:'council',action:'propose',threshold,hex:call.method.toHex()});
    if(model.members.length!==members.length)throw new Error('Council changed. Try again.');
    return {tx,model:{action:input.action,slash,collective:model,fee:model.fee,hexOuter:model.hexOuter}};
}
async function pairing(st,stash){
    const who=unwrap(await st.bonded(stash));
    if(!who)throw new Error('No bonded stash. Check locks on the account page.');
    const controller=address(who),ledger=unwrap(await st.ledger(controller));
    if(!ledger||address(ledger.stash)!==stash)throw new Error('Check the staking ledger.');
    return {controller,total:String(ledger.total),active:String(ledger.active)};
}
async function chillEligibility(st,m,signer){
    if(m.controller===signer)throw new Error('Use Stop validating or Stop nominating.');
    const nominator=unwrap(await st.nominators(m.stash));
    if(!nominator&&!await validator(st,m.stash))throw new Error('No active staking role.');
    const kind=nominator?'Nominator':'Validator';
    const threshold=unwrap(await st.chillThreshold()),max=unwrap(await st['max'+kind+'sCount']());
    const count=Number(await st['counterFor'+kind+'s']()),minimum=String(await st['min'+kind+'Bond']());
    if(threshold==null||max==null||count<=Math.floor(Number(threshold)*Number(max)/100)||BigInt(m.active)>=BigInt(minimum))
        throw new Error('Stash does not meet the chill threshold.');
    Object.assign(m,{kind,minimum,count,threshold:Number(threshold),max:Number(max)});
}
export async function prepareStaking(api,account,input){
    const signer=address(account),{action}=input,q=api.query,st=q.staking;
    const actions=['kick','purgeKeys','setController','updatePayee','migrateCurrency','reapStash',
        'chillOther','forceApplyMinCommission','cancelDeferredSlash'];
    const pallet=action==='purgeKeys'?'session':'staking';
    if(!actions.includes(action)||!api.tx[pallet]?.[action])throw new Error('Unsupported staking action.');
    if(action==='cancelDeferredSlash')return cancellation(api,signer,input);
    const m={action,stash:signer};
    let tx;
    if(action==='purgeKeys'){
        const session=q.session;
        if(await validator(st,signer))throw new Error('Chill the validator first.');
        if(Array.from(await session.validators(),address).includes(signer))throw new Error('Validator is active.');
        if(Array.from(await session.queuedKeys(),pair=>address(pair[0])).includes(signer))throw new Error('Validator is queued.');
        const keys=unwrap(await session.nextKeys(signer));
        if(!keys)throw new Error('No session keys registered.');
        m.keys=hex(keys);
        tx=api.tx.session.purgeKeys();
    }else if(action==='forceApplyMinCommission'){
        m.stash=recipient(input.target);
        if(!await validator(st,m.stash))throw new Error('Choose a validator.');
        m.minimum=String(await st.minCommission());
        m.commission=String((await st.validators(m.stash)).commission);
        if(BigInt(m.commission)>=BigInt(m.minimum))throw new Error('Commission meets the minimum.');
        tx=api.tx.staking.forceApplyMinCommission(m.stash);
    }else{
        if(action==='kick'){
            const ledger=unwrap(await st.ledger(signer));
            if(!ledger)throw new Error('Connect the validator controller.');
            m.stash=address(ledger.stash);
        }else if(['chillOther','reapStash'].includes(action))m.stash=recipient(input.target);
        Object.assign(m,await pairing(st,m.stash));
        const {stash,controller}=m;
        switch(action){
        case 'kick':
            if(controller!==signer||!await validator(st,stash))throw new Error('Connect the validator controller.');
            m.target=recipient(input.target);
            if(!(await targets(st,m.target)).includes(stash))throw new Error('This account does not nominate the validator.');
            tx=api.tx.staking.kick([m.target]);
            break;
        case 'updatePayee':
        case 'setController': {
            const payee=unwrap(await st.payee(stash));
            if(!payee)throw new Error('Payee unavailable.');
            m.payee=hex(payee);
            if(action==='updatePayee'){
                if(payee.type!=='Controller')throw new Error('No legacy payee.');
                tx=api.tx.staking.updatePayee(controller);
            }else{
                if(stash===controller)throw new Error('Already paired.');
                if(payee.type==='Controller')throw new Error('Migrate the legacy payee first.');
                if(unwrap(await st.ledger(stash)))throw new Error('Stash already has a controller ledger.');
                tx=api.tx.staking.setController();
            }
            break;
        }
        case 'migrateCurrency': {
            if(unwrap(await st.virtualStakers(stash))!=null)throw new Error('Virtual stash.');
            const lock=await stakingLock(q,stash);
            if(!lock||BigInt(lock.amount)<=0n)throw new Error('No legacy staking lock.');
            m.lock=String(lock.amount);
            tx=api.tx.staking.migrateCurrency(stash);
            break;
        }
        case 'reapStash': {
            if(unwrap(await st.virtualStakers(stash))!=null)throw new Error('Virtual stash.');
            const {data}=await q.system.account(stash);
            const balance=BigInt(data.free)+BigInt(data.reserved),ed=BigInt(api.consts.balances.existentialDeposit);
            if(balance&&balance>=ed&&BigInt(m.total)&&BigInt(m.total)>=ed)throw new Error('Stash is funded.');
            const spans=unwrap(await st.slashingSpans(stash));
            m.spans=spans?spans.prior.length+1:0;
            tx=api.tx.staking.reapStash(stash,m.spans);
            break;
        }
        case 'chillOther':
            await chillEligibility(st,m,signer);
            tx=api.tx.staking.chillOther(stash);
            break;
        }
    }
    const [{partialFee},{data}]=await Promise.all([tx.paymentInfo(signer),q.system.account(signer)]);
    m.fee=String(partialFee);m.hexOuter=tx.method.toHex();
    if(feeShortfall({fee:m.fee,free:data.free,frozen:data.frozen,reserved:data.reserved,ed:api.consts.balances.existentialDeposit}))
        throw new Error('Insufficient balance for the fee.');
    return {tx,model:m};
}
export function kickReceipt(m,rows){
    return rows.length===1&&address(rows[0].data[0])===m.target&&address(rows[0].data[1])===m.stash;
}
export async function verifyStaking(api,m,result){
    const fail=()=>{throw new Error('Could not verify staking changes. Refresh.');};
    if(!result.executed||!result.finalized||!result.finalizedHash)fail();
    const q=(await api.at(result.finalizedHash)).query,st=q.staking,{stash}=m;
    switch(m.action){
    case 'kick':if(!(await targets(st,m.target)).includes(stash))return true;break;
    case 'purgeKeys':if(!unwrap(await q.session.nextKeys(stash)))return true;break;
    case 'setController':if((await pairing(st,stash)).controller===stash&&!unwrap(await st.ledger(m.controller)))return true;break;
    case 'updatePayee':{
        const p=unwrap(await st.payee(stash));
        if(p?.type==='Account'&&address(p.asAccount)===m.controller)return true;
        break;
    }
    case 'migrateCurrency':if(!await stakingLock(q,stash))return true;break;
    case 'reapStash':if(!unwrap(await st.bonded(stash))&&!unwrap(await st.ledger(m.controller)))return true;break;
    case 'chillOther':if(!await validator(st,stash)&&!unwrap(await st.nominators(stash)))return true;break;
    case 'forceApplyMinCommission':if(await validator(st,stash)&&String((await st.validators(stash)).commission)===m.minimum)return true;break;
    case 'cancelDeferredSlash':
        if(!(await deferred(st,m.slash.era)).some(x=>x.validator===m.slash.validator))return true;
    }
    return fail();
}
