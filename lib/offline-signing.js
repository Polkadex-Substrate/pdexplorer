import {u8aConcat,hexToU8a,u8aToHex} from '@polkadot/util';
import {decodeAddress} from '@polkadot/util-crypto';
import {MAINNET_GENESIS_HASH} from './payout-bot-config.js';
import {normaliseSignature,payloadMessage,signatureFromSignedTransaction} from './walletconnect-signer.js';

const hash=v=>typeof v==='string'&&/^0x[0-9a-f]{64}$/i.test(v);
export function exportRequest(registry,p){
    if(p.genesisHash!==MAINNET_GENESIS_HASH||Number(p.mode)!==1||!hash(p.metadataHash)||
        !p.signedExtensions?.includes('CheckMetadataHash')||!hash(p.blockHash)||p.nonce==null)
        throw new Error('Requires mainnet metadata hash support.');
    const era=registry.createType('ExtrinsicEra',p.era);
    const height=Number(BigInt(p.blockNumber));
    if(!era.isMortalEra||!Number.isSafeInteger(height))throw new Error('Use a mortal era.');
    const payload=JSON.parse(JSON.stringify(p));
    return {format:'pdexplorer-offline-v1',payload,validUntil:String(era.asMortalEra.death(height)),
        signingBytes:u8aToHex(payloadMessage(registry,payload))};
}
export function verifyResponse(registry,payload,value){
    exportRequest(registry,payload);
    if(typeof value!=='string'||value.length>300000)throw new Error('Check the response size.');
    let text=value.trim(),signature,signedTransaction;
    if(text.startsWith('{')){
        const reply=JSON.parse(text);
        if(reply.payload!==undefined&&JSON.stringify(reply.payload)!==JSON.stringify(payload))throw new Error('Payload changed.');
        ({signature,signedTransaction}=reply);
        if(Boolean(signature)===Boolean(signedTransaction))throw new Error('Use one signed response.');
    }else{
        if(!text.startsWith('0x'))text='0x'+text;
        if(text.length>134)signedTransaction=text;else signature=text;
    }
    const message=payloadMessage(registry,payload);
    if(signedTransaction){
        if(typeof signedTransaction!=='string'||!/^0x[0-9a-f]+$/i.test(signedTransaction))throw new Error('Invalid transaction.');
        return signatureFromSignedTransaction(registry,payload,signedTransaction,message);
    }
    return normaliseSignature(signature,{message,address:payload.address,exact:true});
}
// Hands an already signed transaction to the tracker (lib/tx-submit.js), which
// reads only these three members. It cannot sign or build another payload.
export function signedCarrier(api,signed){
    return {method:signed.method,paymentInfo:address=>api.tx(signed.method).paymentInfo(address),signAsync:async()=>signed};
}
// About how long a number of milliseconds is, never more exact than a minute.
export function aboutTime(ms){
    const minutes=Math.floor(ms/60000),hours=Math.floor(minutes/60),rest=minutes%60;
    if(!hours)return minutes+' min';
    return hours+' h'+(rest?' '+rest+' min':'');
}

// Polkadot.js Apps QrSigner and react-qr: mortal sr25519 payload with
// compact method length. Keep the full transaction visible to the device.
export function qrFrames(registry,p){
    exportRequest(registry,p);
    if(p.method.length>5000)throw new Error('Large call. Use the request file.');
    const bytes=registry.createType('ExtrinsicPayload',p,{version:p.version}).toU8a();
    const body=u8aConcat(Uint8Array.of(0x53,1,2),decodeAddress(p.address),bytes,hexToU8a(p.genesisHash));
    const total=Math.ceil(body.length/1024);
    return Array.from({length:total},(_,index)=>{
        const part=new Uint8Array(5),v=new DataView(part.buffer);
        v.setUint16(1,total);v.setUint16(3,index);
        return u8aConcat(part,body.slice(index*1024,index*1024+1024));
    });
}
// Loaded on first use: only offline signing needs the encoder.
export async function qrImage(frame){
    const {default:qrcode}=await import('qrcode-generator');
    const qr=qrcode(0,'M');
    qr.addData(String.fromCharCode(...frame),'Byte');qr.make();
    return qr;
}
export function responseQr(scanned){
    const text=scanned?.data;
    if(typeof text==='string'&&/^(?:0x)?[0-9a-f]{128}(?:[0-9a-f]{2}){0,2}$/i.test(text))
        return text.startsWith('0x')?text:'0x'+text;
    const bytes=scanned?.binaryData;
    if(bytes&&[64,65,66].includes(bytes.length))return u8aToHex(new Uint8Array(bytes));
    throw new Error('Use a signature QR image.');
}
