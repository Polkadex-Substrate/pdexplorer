import {TypeRegistry, Metadata} from '@polkadot/types';
import {hexToU8a,u8aToHex} from '@polkadot/util';

const standards={message:'VersionedXcm',location:'VersionedMultiLocation'};
let codecs;
export async function loadCodecs(){
    if(codecs)return codecs;
    const {default:fixture}=await import('../test/fixtures/metadata-mainnet-394.json',{with:{type:'json'}});
    const registry=new TypeRegistry();
    registry.setMetadata(new Metadata(registry,fixture.metadata));
    const types=Array.from(registry.lookup.types,row=>{
        const id=String(row.id),path=row.type.path.join('::');
        return {id,title:'#'+id+' · '+(path|| (row.type.def.isPrimitive?row.type.def.asPrimitive.type.toLowerCase():row.type.def.type)),name:registry.createLookupType(row.id)};
    });
    codecs={spec:fixture.specVersion,registry,standard:new TypeRegistry(),types};
    return codecs;
}
function resolve(ctx,id){
    if(Object.hasOwn(standards,id))return [ctx.standard,standards[id]];
    const def=ctx.types.find(x=>x.id===id);
    if(!def)throw new Error('Choose a metadata type.');
    return [ctx.registry,def.name];
}
function check(v,depth=0){
    if(depth>32)throw new Error('Nesting limit reached.');
    if(typeof v==='number'&&!Number.isSafeInteger(v))throw new Error('Use quotes for large integers.');
    if(v&&typeof v==='object')for(const [name,child] of Object.entries(v)){
        if(['prototype','constructor','__proto__'].includes(name))throw new Error('Invalid field.');
        check(child,depth+1);
    }
}
function fieldsMatch(input,output){
    if(input===null&&output!==null||typeof output==='boolean'&&input!==output||
        typeof input==='string'&&!input.trim()&&output!==''&&output!=='0x')throw new Error('Invalid value for this type.');
    if(!input||typeof input!=='object')return;
    if(!output||typeof output!=='object'||Array.isArray(input)!==Array.isArray(output))throw new Error('Invalid fields.');
    const actual=new Map(Object.keys(output).map(k=>[k.toLowerCase(),k]));
    if(Object.keys(input).length!==actual.size)throw new Error('Check required fields.');
    for(const [key,v] of Object.entries(input)){
        const name=actual.get(key.toLowerCase());
        if(name==null)throw new Error('Invalid field.');
        actual.delete(key.toLowerCase());fieldsMatch(v,output[name]);
    }
}
function build(registry,name,value){
    try{return registry.createType(name,value);}
    catch{throw new Error('Invalid value or bytes for this type.');}
}
export function decodeValue(ctx,id,hex){
    const [registry,name]=resolve(ctx,id);
    if(hex.length>131074)throw new Error('Byte limit is 64 KiB.');
    if(!/^0x(?:[a-f0-9]{2})*$/i.test(hex))throw new Error('Enter complete hex bytes with 0x.');
    const codec=build(registry,name,hexToU8a(hex));
    const output=codec.toJSON(),normalized=u8aToHex(codec.toU8a());
    check(output);
    if(normalized!==hex.toLowerCase()||u8aToHex(build(registry,name,output).toU8a())!==normalized)
        throw new Error('Expected exact, complete bytes for this type.');
    const json=JSON.stringify(output,null,2);
    if(!json||json.length>262144)throw new Error('JSON output limit reached.');
    return {hex:normalized,json};
}
export function encodeValue(ctx,id,json){
    const [registry,name]=resolve(ctx,id);
    if(json.length>262144)throw new Error('JSON input limit reached.');
    let input;
    try{input=JSON.parse(json);}catch{throw new Error('Enter valid JSON.');}
    check(input);
    if(Object.hasOwn(standards,id)&&(!input||Object.keys(input).length!==1||!/^v[0-5]$/i.test(Object.keys(input)[0])))
        throw new Error('Use a supported XCM version.');
    const value=build(registry,name,input);
    fieldsMatch(input,value.toJSON());
    return decodeValue(ctx,id,u8aToHex(value.toU8a()));
}
export function mountCodecs(root){
    const doc=root.ownerDocument;
    root.innerHTML=`<details data-codec-panel class="preimage-page"><summary>Offline SCALE and XCM</summary>
        <p data-codec-note></p>
        <label class="scale-field">Find type<input data-codec-find data-input-kind="search" placeholder="Name or lookup number"></label>
        <label class="scale-field">Codec type<select data-codec-type></select></label>
        <label class="scale-field">JSON value<textarea data-codec-json data-input-kind="code" rows="5" spellcheck="false" autocomplete="off"></textarea></label>
        <button type="button" class="ui-action" data-codec-encode disabled>Encode</button>
        <label class="scale-field">SCALE bytes<textarea data-codec-hex data-input-kind="hex" rows="3" spellcheck="false" autocomplete="off"></textarea></label>
        <button type="button" class="ui-action" data-codec-decode disabled>Decode</button>
        <p role="status" data-codec-status></p>
    </details>`;
    const el=k=>root.querySelector('[data-codec-'+k+']');
    const panel=el('panel'),type=el('type'),find=el('find'),json=el('json'),hex=el('hex'),status=el('status');
    let ctx,disposed=false;
    function select(){
        const examples={message:{V4:['ClearOrigin']},location:{V4:{parents:1,interior:'Here'}},4:123};
        json.value=JSON.stringify(examples[type.value],null,2)||'';
        hex.value=status.textContent='';
        el('encode').disabled=el('decode').disabled=!type.value;
        if(!type.value){el('note').textContent='';status.textContent='No matching type.';return;}
        const [registry]=resolve(ctx,type.value);
        el('note').textContent=Object.hasOwn(standards,type.value)?'Offline XCM only. Sending and teleporting are unavailable.':
            'Mainnet spec '+ctx.spec+' · '+registry.lookup.getTypeDef(Number(type.value)).type.slice(0,180);
    }
    function search(){
        if(!ctx)return;
        const term=find.value.toLowerCase().trim();
        type.replaceChildren();
        const list=[{id:'message',title:'XCM message'},{id:'location',title:'XCM location'},...ctx.types];
        for(const {id,title} of list){
            if(term&&!title.toLowerCase().includes(term))continue;
            const opt=doc.createElement('option');opt.value=id;opt.textContent=title;type.append(opt);
        }
        if(!term)type.value='4';
        select();
    }
    panel.ontoggle=async()=>{
        if(!panel.open||ctx)return;
        status.textContent='Loading types…';
        try{const c=await loadCodecs();if(!disposed&&!ctx){ctx=c;search();}}
        catch{if(!disposed)status.textContent='Metadata unavailable.';}
    };
    find.oninput=search;type.onchange=select;
    hex.oninput=()=>{json.value=status.textContent='';};
    json.oninput=()=>{hex.value=status.textContent='';};
    el('encode').onclick=()=>{
        hex.value='';
        try{hex.value=encodeValue(ctx,type.value,json.value).hex;status.textContent='Encoded · '+(hex.value.length-2)/2+' bytes';}
        catch(e){status.textContent=e.message;}
    };
    el('decode').onclick=()=>{
        json.value='';
        try{json.value=decodeValue(ctx,type.value,hex.value.trim()).json;status.textContent='Decoded · exact round trip';}
        catch(e){status.textContent=e.message;}
    };
    return ()=>{disposed=true;root.replaceChildren();};
}
