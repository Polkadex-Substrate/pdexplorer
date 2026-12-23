import {decodeAddress,encodeAddress} from '@polkadot/util-crypto';
import {hexToU8a,stringToHex,u8aToHex} from '@polkadot/util';
import {collectiveProposal} from './collective-proposal.js';
import {feeShortfall} from './fee-preflight.js';

const account=a=>encodeAddress(decodeAddress(String(a).trim()),88);
const unwrap=x=>x?.isSome?x.unwrap():null;
const dec=x=>BigInt(String(x)).toString();
const units=x=>BigInt(String(x));
const pageSize=10;

function index(value){
    if(!/^(0|[1-9]\d{0,9})$/.test(value)||Number(value)>4294967295)throw new Error('Check the bounty number.');
    return Number(value);
}
async function snapshot(api,block){
    const hash=block || String(await api.rpc.chain.getFinalizedHead());
    if(!/^0x[0-9a-f]{64}$/i.test(hash))throw new Error('Invalid finalized block.');
    return {block:hash,at:await api.at(hash)};
}
async function row(query,id,item){
    if(!item)throw new Error('Bounty not found. Check the number or payout history.');
    const bytes=unwrap(await query.bounties.bountyDescriptions(id));
    const raw=bytes?.toHex() || '0x';
    let description='';
    try {description=new TextDecoder('utf-8',{fatal:true}).decode(hexToU8a(raw));}
    catch {description='Binary description';}
    const preimage=[description.trim(),raw].find(s=>/^0x[0-9a-f]{64}$/i.test(s)) || null;
    const {proposer,value,curatorDeposit,fee,bond,status}=item;
    const part=status.value;
    return {id,description,preimage,raw,status:status.type,proposer:account(proposer),value:dec(value),
        bond:dec(bond),fee:dec(fee),curatorDeposit:dec(curatorDeposit),curator:part.curator?account(part.curator):null,
        beneficiary:part.beneficiary?account(part.beneficiary):null,updateDue:part.updateDue==null?null:Number(part.updateDue),
        unlockAt:part.unlockAt==null?null:Number(part.unlockAt)};
}
export async function bountyPage(api,{block,cursor}={}){
    const snap=await snapshot(api,block);
    const {query}=snap.at;
    const entries=await query.bounties.bounties.entriesPaged({args:[],pageSize:pageSize+1,...(cursor?{startKey:cursor}:{})});
    const rows=await Promise.all(entries.slice(0,pageSize).map(([key,v])=>row(query,index(key.args[0]),unwrap(v))));
    const next=entries.length>pageSize?{block:snap.block,cursor:entries[pageSize-1][0].toHex()}:null;
    return {block:snap.block,rows,next};
}
async function detail(query,id){
    const [item,children,height]=await Promise.all([query.bounties.bounties(id),query.childBounties.parentChildBounties(id),query.system.number()]);
    return {...await row(query,id,unwrap(item)),children:Number(children),height:Number(height)};
}
export async function bountyDetail(api,value){
    const id=index(value),snap=await snapshot(api);
    return {...await detail(snap.at.query,id),block:snap.block};
}


const cap=50000n*10n**12n;
const spending=['approve','approveWithCurator','assign'];
const delegated=[...spending,'close','remove'];
const deposit=(c,length)=>units(c.bountyDepositBase)+BigInt(length)*units(c.dataDepositPerByte);
const reason=(input,c)=>{
    const hex=stringToHex(String(input||'').trim());
    if(hex==='0x'||(hex.length-2)/2>Number(c.maximumReasonLength))throw new Error('Check the description length.');
    return hex;
};
const amount=value=>{
    if(!/^(0|[1-9]\d{0,38})$/.test(value)||units(value)>=2n**128n)throw new Error('Check the amount.');
    return units(value);
};
export function bountyChoices(item,signer,inCouncil,c){
    const {status,curator,height,updateDue,unlockAt,children}=item;
    const choices={},mine=signer===curator;
    const council=inCouncil?'':'Council membership required.';
    const spend=units(item.value)>cap?'Over the Council spending cap.':council;
    const noChildren=children?'Close child bounties first.':'';
    const curatorOnly=mine?'':'Only the curator can do this.';
    if(status==='Proposed'){
        choices.approve=choices.approveWithCurator=spend;
        choices.adjust=units(item.bond)===deposit(c,(item.raw.length-2)/2)?'Deposit up to date.':'';
    }
    if(status==='Funded')choices.assign=spend;
    if(status==='CuratorProposed')choices.accept=curatorOnly;
    if(status==='Active'){
        choices.extend=curatorOnly;
        choices.award=noChildren||curatorOnly;
    }
    if(['ApprovedWithCurator','CuratorProposed','Active'].includes(status))
        choices.unassign=mine || (status==='Active' && height>updateDue)?'':'Only the curator can withdraw before expiry.';
    if(status==='PendingPayout')choices.claim=height>=unlockAt?'':'Claim from block '+unlockAt+'.';
    if(curator)choices.remove=council;
    if(['Proposed','Funded','CuratorProposed','Active'].includes(status))choices.close=noChildren||council;
    return choices;
}
async function balance(api,who,fee,reserve){
    const {data}=await api.query.system.account(who);
    if(feeShortfall({fee,deposit:reserve,free:data.free,reserved:data.reserved,frozen:data.frozen,ed:api.consts.balances.existentialDeposit}))
        throw new Error('Insufficient balance for the deposit and fee.');
}
export async function bountyAction(api,address,input){
    if(Number(api.runtimeVersion.specVersion)!==394)throw new Error('Check bounty rules for this runtime.');
    const signer=account(address),{action}=input,c=api.consts.bounties;
    const model={action,signer,reserve:'0'};
    let tx;
    if(action==='propose'){
        const raw=reason(input.description,c),value=amount(input.value);
        if(value<units(c.bountyValueMinimum))throw new Error('Below the minimum bounty value.');
        model.reserve=String(deposit(c,(raw.length-2)/2));model.value=String(value);model.raw=raw;
        model.description=input.description.trim();
        tx=api.tx.bounties.proposeBounty(model.value,raw);
    } else {
        const id=index(input.id),full=await detail(api.query,id);
        const seats=delegated.includes(action)?Array.from(await api.query.council.members(),account):[];
        const choices=bountyChoices(full,signer,seats.includes(signer),c);
        if(choices[action]!=='')throw new Error(choices[action]||'Action unavailable for this bounty.');
        const {height,...item}=full;
        model.item=item;
        if(['assign','approveWithCurator','award'].includes(action))model.target=account(input.target);
        if(['assign','approveWithCurator'].includes(action)){
            model.curatorFee=String(amount(input.fee));
            if(units(model.curatorFee)>=units(item.value))throw new Error('Fee must be less than the bounty.');
        }
        switch(action){
        case 'approve':tx=api.tx.bounties.approveBounty(id);break;
        case 'approveWithCurator':tx=api.tx.bounties.approveBountyWithCurator(id,model.target,model.curatorFee);break;
        case 'assign':tx=api.tx.bounties.proposeCurator(id,model.target,model.curatorFee);break;
        case 'accept':{
            // Permill multiplication rounds to nearest, with ties down.
            let cost=(units(item.fee)*units(c.curatorDepositMultiplier)+499999n)/1000000n;
            const min=unwrap(c.curatorDepositMin),max=unwrap(c.curatorDepositMax);
            if(max!=null && cost>units(max))cost=units(max);
            if(min!=null && cost<units(min))cost=units(min);
            model.reserve=String(cost);
            tx=api.tx.bounties.acceptCurator(id);break;
        }
        case 'award':tx=api.tx.bounties.awardBounty(id,model.target);break;
        case 'claim':tx=api.tx.bounties.claimBounty(id);break;
        case 'extend':
            tx=api.tx.bounties.extendBountyExpiry(id,reason(input.description,c));
            model.description=input.description.trim();
            break;
        case 'adjust':{
            model.newBond=String(deposit(c,(item.raw.length-2)/2));
            const extra=units(model.newBond)-units(item.bond);
            if(extra>0n){
                if(signer===item.proposer)model.reserve=String(extra);
                else await balance(api,item.proposer,'0',extra);
            }
            tx=api.tx.bounties.pokeDeposit(id);break;
        }
        case 'close':
            if(item.status==='Proposed')model.warning='Closing slashes the proposer bond.';
            tx=api.tx.bounties.closeBounty(id);break;
        case 'remove':case 'unassign':
            if((action==='remove'||signer!==item.curator)&&['Active','PendingPayout'].includes(item.status))
                model.warning='This slashes the curator deposit.';
            tx=api.tx.bounties.unassignCurator(id);break;
        default:throw new Error('Choose an action.');
        }
        if(delegated.includes(action)){
            // Spec 394 SpendOrigin requires at least 3/5. RejectOrigin requires more than 1/2.
            const threshold=spending.includes(action)?Math.ceil(3*seats.length/5):Math.floor(seats.length/2)+1;
            const motion=await collectiveProposal(api,signer,{action:'propose',body:'council',threshold,hex:tx.method.toHex()});
            if(motion.model.members.length!==seats.length)throw new Error('Council changed. Review again.');
            tx=motion.tx;model.collective=motion.model;
        }
    }
    model.fee=dec((await tx.paymentInfo(signer)).partialFee);
    await balance(api,signer,model.fee,model.collective?.hold || model.reserve);
    model.hexOuter=tx.method.toHex();
    return {tx,model};
}

export function bountyReceipt(model,named){
    const {item,action}=model;
    const event={propose:'BountyProposed',award:'BountyAwarded',accept:'CuratorAccepted',extend:'BountyExtended',
        claim:'BountyClaimed',adjust:'DepositPoked',approve:'BountyApproved',approveWithCurator:'BountyApproved',
        unassign:'CuratorUnassigned',remove:'CuratorUnassigned',assign:'CuratorProposed',
        close:item?.status==='Proposed'?'BountyRejected':'BountyCanceled'}[action];
    const records=named('bounties',event);
    if(records.length!==1)return null;
    const data=records[0].data,id=Number(data[0]);
    if(!Number.isSafeInteger(id)||id<0||(item && id!==item.id))return null;
    if(action==='claim'&&account(data[2])!==item.beneficiary)return null;
    if(action==='award'&&account(data[1])!==model.target)return null;
    if(action==='accept'&&account(data[1])!==model.signer)return null;
    return {bountyId:id,payout:action==='claim'?dec(data[1]):null};
}
export async function verifyBounty(api,model,outcome){
    const reject=()=>{throw new Error('Could not verify the finalized bounty. Refresh its status.');};
    if(!outcome.finalized || !outcome.executed || !outcome.finalizedHash || outcome.bountyId==null)reject();
    const id=index(outcome.bountyId),{action,item,signer,target}=model;
    if(item && id!==item.id)reject();
    const {at}=await snapshot(api,outcome.finalizedHash);
    const stored=unwrap(await at.query.bounties.bounties(id));
    const after=stored?await row(at.query,id,stored):null;
    const ok=()=>{
        if(action==='claim'||action==='close')return !after;
        if(!after)return false;
        switch(action){
        case 'propose':return after.status==='Proposed' && after.proposer===signer && after.raw===model.raw &&
            after.value===model.value && after.bond===model.reserve;
        case 'accept':return after.status==='Active'&&after.curator===signer&&after.curatorDeposit===model.reserve;
        case 'award':return after.status==='PendingPayout'&&after.beneficiary===target;
        case 'extend':return after.status==='Active'&&after.curator===signer&&after.updateDue>=item.updateDue;
        case 'unassign':case 'remove':return !after.curator && after.status===(item.status==='ApprovedWithCurator'?'Approved':'Funded');
        case 'adjust':return after.bond===model.newBond;
        case 'approve':return ['Approved','Funded'].includes(after.status);
        case 'assign':case 'approveWithCurator':return after.curator===target&&after.fee===model.curatorFee;
        default:return false;
        }
    };
    if(!ok())reject();
    const accounts=new Set([signer,item?.proposer,item?.curator,item?.beneficiary,target].filter(Boolean));
    const balances={};
    await Promise.all([...accounts].map(async who=>{
        const {data}=await at.query.system.account(who);
        balances[who]={free:dec(data.free),reserved:dec(data.reserved)};
    }));
    if(action==='claim' && units(balances[item.beneficiary].free)<units(outcome.payout))reject();
    if(action==='accept' && units(balances[signer].reserved)<units(model.reserve))reject();
    if(action==='propose' && units(balances[signer].reserved)<units(model.reserve))reject();
    if(action==='adjust' && units(balances[item.proposer].reserved)<units(model.newBond))reject();
    return {id,after,balances};
}
