import {decodeAddress,encodeAddress} from '@polkadot/util-crypto';
import {stringToHex} from '@polkadot/util';
import {checkIdentityBalance} from './identity-editor.js';

const address=v=>encodeAddress(decodeAddress(String(v).trim()),88);
const some=v=>v?.isSome?v.unwrap():null;
const text=v=>new TextDecoder().decode(v.toU8a(true));
const subActions=['add','rename','replace','remove','quit'];
const number=v=>BigInt(String(v));
const bytes=value=>stringToHex(String(value));

async function roster(q,owner){
    const [held,accounts]=await q.subsOf(owner);
    const subs=await Promise.all(Array.from(accounts,async raw=>{
        const sub=address(raw),pair=some(await q.superOf(sub));
        if(!pair||address(pair[0])!==owner)throw new Error('Linked accounts changed. Refresh.');
        const data=pair[1];
        return {sub,hex:data.toHex(),label:data.isRaw?text(data.asRaw):data.type};
    }));
    return {held:String(held),subs};
}
export async function accountLinks(api,who,cursor){
    const q=api.query.identity,owner=address(who);
    const [records,parent,primary,registration]=await Promise.all([roster(q,owner),q.superOf(owner),q.usernameOf?.(owner),q.identityOf(owner)]);
    const query=q.pendingUsernames;
    const available=!!(q.usernameOf&&q.usernameInfoOf&&query?.entriesPaged&&q.unbindingUsernames&&q.authorityOf);
    const entries=available?await query.entriesPaged({args:[],pageSize:33,...(cursor?{startKey:cursor}:{})}):[];
    const pending=[];
    for(const [key,value] of entries.slice(0,32)){
        const record=some(value);
        if(record && address(record[0])===owner)pending.push({name:text(key.args[0]),expiration:Number(record[1])});
    }
    return {...records,parent:some(parent)?address(some(parent)[0]):null,registered:!!some(registration),
        primary:some(primary)?text(some(primary)):null,pending,available,next:entries.length>32?entries[31][0].toHex():null};
}
export async function usernameState(api,signer,name){
    const q=api.query.identity,c=api.consts.identity;
    if(!/^[a-z0-9]+\.[a-z0-9]+$/.test(name)||name.length>Number(c.maxUsernameLength)||name.split('.')[1].length>Number(c.maxSuffixLength))
        throw new Error('Check the username and suffix (up to '+c.maxUsernameLength+' bytes).');
    const key=bytes(name),who=address(signer);
    const [pending,info,primary,auth,expiry,height]=await Promise.all([q.pendingUsernames(key),q.usernameInfoOf(key),q.usernameOf(who),
        q.authorityOf(bytes(name.split('.')[1])),q.unbindingUsernames(key),api.query.system.number()]);
    const applicant=some(pending),record=some(info),owner=record?address(record.owner):null;
    const authority=some(auth)?address(some(auth).accountId):null;
    const until=some(expiry)==null?null:Number(some(expiry)),provider=record?.provider||applicant?.[2];
    const actions=[];
    if(applicant&&address(applicant[0])===who&&api.tx.identity.acceptUsername)actions.push('accept');
    if(owner===who&&(!some(primary)||text(some(primary))!==name)&&api.tx.identity.setPrimaryUsername)actions.push('primary');
    if(owner && authority===who && ['Allocation','AuthorityDeposit'].includes(provider?.type) && until===null && api.tx.identity.unbindUsername)actions.push('unbind');
    if(owner && until!==null && Number(height)>=until && api.tx.identity.removeUsername)actions.push('removeName');
    return {name,owner,authority,until,actions,primary:some(primary)?text(some(primary)):null,
        provider:provider?.type,deposit:provider?.isAuthorityDeposit?String(provider.asAuthorityDeposit):'0',
        pendingFor:applicant?address(applicant[0]):null,expiration:applicant?Number(applicant[1]):null};
}
export async function prepareLinks(api,who,input){
    const signer=address(who),q=api.query.identity,c=api.consts.identity,{action}=input;
    const model={signer,action};
    let tx,extra=0n;
    if(!subActions.includes(action)){
        const name=String(input.name).trim(),record=await usernameState(api,signer,name);
        if(!record.actions.includes(action))throw new Error('Action unavailable for this username or account.');
        model.username=record;
        const key=bytes(name);
        if(action==='accept')tx=api.tx.identity.acceptUsername(key);
        if(action==='primary')tx=api.tx.identity.setPrimaryUsername(key);
        if(action==='unbind')tx=api.tx.identity.unbindUsername(key);
        if(action==='removeName')tx=api.tx.identity.removeUsername(key);
    }else{
        let owner=signer;
        if(action==='quit'){
            const parent=some(await q.superOf(signer));
            if(!parent)throw new Error('No parent account.');
            owner=address(parent[0]);
        }
        const registration=some(await q.identityOf(owner));
        if(!registration&&action!=='quit')throw new Error('Register an identity first.');
        const {held,subs}=await roster(q,owner);
        const unit=number(c.subAccountDeposit),before=number(held);
        const sub=action==='add'?null:action==='quit'?signer:address(input.sub);
        if(sub&&!subs.some(v=>v.sub===sub))throw new Error('Not a linked account you own.');
        let target=sub,after=before,data;
        if(action==='add'||action==='replace'){
            target=address(input.target);
            if(target===owner||some(await q.superOf(target)))throw new Error('Choose an account without a parent.');
        }
        if(['add','replace','rename'].includes(action)){
            const label=String(input.label??'').trim(),raw=new TextEncoder().encode(label);
            if(!raw.length||raw.length>32)throw new Error('Enter a label up to 32 bytes.');
            data=api.registry.createType('Data',{Raw:bytes(label)});
            model.label=label;
        }
        let expected=subs.map(({sub,hex})=>({sub,hex}));
        if(action==='add'){
            if(subs.length>=Number(c.maxSubAccounts))throw new Error('Sub-account limit reached.');
            after+=unit;expected.push({sub:target,hex:data.toHex()});
            tx=api.tx.identity.addSub(target,data);
        }else if(action==='replace'||action==='rename'){
            expected=expected.map(v=>v.sub===sub?{sub:target,hex:data.toHex()}:v);
            if(action==='replace'){
                after=BigInt(subs.length)*unit;
                tx=api.tx.identity.setSubs(expected.map(v=>[v.sub,api.registry.createType('Data',v.hex)]));
            }else tx=api.tx.identity.renameSub(sub,data);
        }else{
            after-=unit<before?unit:before;
            expected=expected.filter(v=>v.sub!==sub);
            model.paidTo=action==='quit'?signer:owner;
            tx=action==='quit'?api.tx.identity.quitSub():api.tx.identity.removeSub(sub);
        }
        extra=after>before?after-before:0n;
        Object.assign(model,{owner,sub,target,subs,expected,before:held,after:String(after),registration:registration?.toHex()});
    }
    model.fee=await checkIdentityBalance(api,signer,tx,extra);
    model.hexOuter=tx.method.toHex();
    return {tx,model};
}
export async function verifyLinks(api,m,outcome){
    const reject=()=>{throw new Error('Could not verify the finalized identity. Reopen to refresh.');};
    if(!outcome.finalized||!outcome.executed||!outcome.finalizedHash)reject();
    const q=(await api.at(outcome.finalizedHash)).query.identity;
    if(m.username){
        const key=bytes(m.username.name),info=some(await q.usernameInfoOf(key));
        const primary=some(await q.usernameOf(m.signer));
        if(m.action==='accept'&&(!info||address(info.owner)!==m.signer||some(await q.pendingUsernames(key))))reject();
        if(m.action==='primary'&&(!primary||text(primary)!==m.username.name))reject();
        if(m.action==='unbind'&&(!info||some(await q.unbindingUsernames(key))==null))reject();
        if(m.action==='removeName'&&(info||some(await q.unbindingUsernames(key))!=null))reject();
    }else{
        const {subs,held}=await roster(q,m.owner);
        if(held!==m.after||JSON.stringify(subs.map(({sub,hex})=>({sub,hex})))!==JSON.stringify(m.expected))reject();
        if(['quit','remove','replace'].includes(m.action)&&some(await q.superOf(m.sub)))reject();
        if(some(await q.identityOf(m.owner))?.toHex()!==m.registration)reject();
    }
    return true;
}
