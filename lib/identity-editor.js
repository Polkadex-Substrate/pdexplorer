import { u8aToHex } from '@polkadot/util';
import { blake2AsHex,decodeAddress,encodeAddress } from '@polkadot/util-crypto';
import { sameAccount } from './multisig.js';
import { checkRecipient } from './recipient-network.js';
import { feeShortfall } from './fee-preflight.js';

export const identityKeys=['display','legal','web','riot','email','image','twitter'];
export const decisions=['Reasonable','KnownGood','OutOfDate','LowQuality','Erroneous','Unknown'];
const account=value=>encodeAddress(decodeAddress(String(value)),88);
function decimal(value,bits=128){
    if(!/^\d{1,39}$/.test(String(value)) || BigInt(String(value)) >= 1n<<BigInt(bits))throw new Error('Enter a valid unsigned integer.');
    return BigInt(String(value)).toString();
}
function textOf(data){
    if(data.isNone)return '';
    if(data.isRaw){
        try {
            const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data.asRaw.toU8a(true));
            // Single-line fields, especially email and URL, normalize pasted data.
            if(text===text.trim() && !/[\r\n]/.test(text))return text;
        }
        catch { /* Retain binary content without interpreting it as text. */ }
    }
    return data.type+' '+data.toHex();
}
function encode(value,original){
    if(original && value===textOf(original))return original;
    if(!value)return {None:null};
    const bytes=new TextEncoder().encode(value);
    if(bytes.length>32)throw new Error('Each identity field allows up to 32 bytes.');
    return {Raw:u8aToHex(bytes)};
}
async function registration(api,address){
    const result=await api.query.identity.identityOf(address);
    if(result.isNone)return null;
    const value=result.unwrap();
    return value.info ? value : value[0];
}
export async function readIdentity(api,address){
    const [record,options]=await Promise.all([registration(api,address),api.query.identity.registrars()]);
    const info=record?.info;
    const inputs=Object.fromEntries(identityKeys.map(k=>[k,info?textOf(info[k]):'']));
    inputs.pgpFingerprint=info?.pgpFingerprint.isSome?info.pgpFingerprint.unwrap().toHex():'';
    inputs.additional=Array.from(info?.additional||[],pair=>Array.from(pair,textOf));
    const status=new Map(Array.from(record?.judgements||[],([i,j])=>[Number(i),j]));
    const registrars=Array.from(options,(row,index)=>{
        if(row.isNone)return null;
        const r=row.unwrap(),j=status.get(index);
        return {index,account:account(r.account),fee:decimal(r.fee),fields:decimal(r.fields,64),
            status:j?.type||'None',paid:j?.isFeePaid?decimal(j.asFeePaid):null};
    }).filter(Boolean);
    return {address:account(address),info,inputs,deposit:decimal(record?.deposit??0),registrars};
}
export function encodeIdentity(api,snapshot,values){
    const original=snapshot.info;
    const info=original?original.toJSON():{};
    for(const key of identityKeys)info[key]=encode(values[key],original?.[key]);
    const pgp=values.pgpFingerprint;
    if(pgp && !/^0x[0-9a-f]{40}$/i.test(pgp))throw new Error('Enter a 20-byte PGP fingerprint starting with 0x.');
    info.pgpFingerprint=pgp||null;
    info.additional=values.additional.map(([k,v,index],i)=>{
        const old=original?.additional[index??i];
        if(!k && (!old || textOf(old[0])!==k))throw new Error('Enter an additional field key.');
        return [encode(k,old?.[0]),encode(v,old?.[1])];
    });
    const tx=api.tx.identity.setIdentity(info), value=tx.method.args[0];
    const {basicDeposit,byteDeposit}=api.consts.identity;
    const deposit=String(BigInt(decimal(basicDeposit))+BigInt(decimal(byteDeposit))*BigInt(value.encodedLength));
    return {tx,deposit,hex:value.toHex()};
}
export async function checkIdentityBalance(api,owner,tx,deposit){
    const [info,{data}]=await Promise.all([tx.paymentInfo(owner),api.query.system.account(owner)]);
    const fee=decimal(info.partialFee);
    if(feeShortfall({fee,deposit,free:decimal(data.free),frozen:decimal(data.frozen),reserved:decimal(data.reserved),
        ed:decimal(api.consts.balances.existentialDeposit)}))throw new Error('Insufficient free balance for the fee and reserve.');
    return fee;
}
export async function prepareJudgement(api,owner,input){
    const {index,action}=input;
    const snapshot=await readIdentity(api,owner);
    const registrar=snapshot.registrars.find(r=>r.index===index);
    if(!registrar)throw new Error('Choose an available registrar.');
    let tx,subject=owner,info=snapshot.info,deposit='0';
    if(action==='request'||action==='cancel'){
        if(!info)throw new Error('Set an identity first.');
        if(action==='cancel'){
            if(registrar.status!=='FeePaid')throw new Error('No pending request.');
            tx=api.tx.identity.cancelRequest(index);
        }else{
            if(registrar.status==='FeePaid')throw new Error('A request is already pending.');
            if(registrar.status==='Erroneous')throw new Error('Contact the registrar about this judgement.');
            deposit=registrar.fee;
            tx=api.tx.identity.requestJudgement(index,deposit);
        }
    }else{
        if(!sameAccount(owner,registrar.account))throw new Error('Only the current registrar can do this.');
        if(action==='fee')tx=api.tx.identity.setFee(index,decimal(input.fee));
        else if(action==='fields')tx=api.tx.identity.setFields(index,decimal(input.fields,64));
        else if(action==='account'||action==='judge'){
            const checked=checkRecipient(input.address);
            if(!checked.ok)throw new Error('Enter a Polkadex account.');
            subject=checked.address;
            if(action==='account')tx=api.tx.identity.setAccountId(index,subject);
            else{
                if(!decisions.includes(input.judgement))throw new Error('Choose a valid judgement.');
                info=(await registration(api,subject))?.info;
                if(!info)throw new Error('This account has no registered identity.');
                tx=api.tx.identity.provideJudgement(index,subject,input.judgement,blake2AsHex(info.toU8a()));
            }
        } else throw new Error('Unsupported registrar action.');
    }
    const target=action==='judge'?info.toHuman():null;
    const fee=await checkIdentityBalance(api,owner,tx,deposit);
    return {tx,model:{registrar,action,subject,target,identity:info?.toHex()||null,display:info?textOf(info.display):'',
        deposit,fee,hex:tx.method.toHex()}};
}
