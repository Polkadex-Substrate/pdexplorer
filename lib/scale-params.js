// Portable metadata describes the SCALE layout. Drafts are deliberately richer
// than JSON codec inputs: numbers are decimal strings, bytes have an explicit
// text/hex mode, and Option keeps Some(0) distinct from None. No signing here.
import { compactToU8a, hexToU8a, u8aConcat, u8aToHex } from '@polkadot/util';
import { decodeAddress } from '@polkadot/util-crypto';

export const SCALE_LIMITS = Object.freeze({ depth: 16, nodes: 512, items: 64, bytes: 16384, encoded: 65536 });
const fields = fs => fs.map((f, i) => ({ name: f.name.isSome ? f.name.unwrap().toString() : String(i), named: f.name.isSome,
    type: f.type.toNumber(), typeName: f.typeName.isSome ? f.typeName.unwrap().toString() : '' }));
const caches = new WeakMap();
function cache(registry) {
    let c = caches.get(registry);
    if (!c || c.metadata !== registry.metadata) {
        c = { metadata: registry.metadata, types: new Map(), calls: null }; caches.set(registry, c);
    }
    return c;
}
export function scaleCalls(registry) {
    const c = cache(registry);
    if (!c.calls) c.calls = registry.metadata.pallets.flatMap(p => p.calls.isNone ? [] :
        registry.lookup.getSiType(p.calls.unwrap().type).def.asVariant.variants.map(v => ({
            pallet: p.name.toString(), method: v.name.toString(), index: [p.index.toNumber(), v.index.toNumber()],
            fields: fields(v.fields), docs: v.docs.map(String).join(' ')
        })));
    return c.calls;
}
export function scaleType(registry, type) {
    const id = Number(type), c = cache(registry);
    if (c.types.has(id)) return c.types.get(id);
    const si = registry.lookup.getSiType(id), d = si.def, path = si.path.map(String), last = path.at(-1);
    const definition = registry.lookup.getTypeDef(id);
    const label = last || definition.lookupName || definition.type;
    const base = { id, label: label.length > 100 ? registry.createLookupType(id) : label, kind: 'unsupported' };
    const u8 = id => { const def = registry.lookup.getSiType(id).def; return def.isPrimitive && def.asPrimitive.toString() === 'U8'; };
    let shape = {};
    if (last === 'RuntimeCall') shape = { kind: 'call' };
    else if (last === 'AccountId32') shape = { kind: 'account' };
    else if (d.isPrimitive) {
        const p = d.asPrimitive.toString().toLowerCase();
        shape = /^[ui]\d+$/.test(p) ? { kind: 'integer', bits: Number(p.slice(1)), signed: p[0] === 'i' }
            : { kind: p === 'str' ? 'text' : p };
    } else if (d.isCompact) shape = { kind: 'compact', inner: d.asCompact.type.toNumber() };
    else if (d.isSequence) shape = u8(d.asSequence.type) ? { kind: 'bytes' } : { kind: 'vec', inner: d.asSequence.type.toNumber() };
    else if (d.isArray) shape = u8(d.asArray.type) ? { kind: 'bytes', length: d.asArray.len.toNumber() }
        : { kind: 'array', length: d.asArray.len.toNumber(), inner: d.asArray.type.toNumber() };
    else if (d.isTuple) shape = { kind: d.asTuple.length ? 'tuple' : 'unit', fields: d.asTuple.map((t, i) => ({ name: String(i), type: t.toNumber() })) };
    else if (d.isComposite) {
        const fs = fields(d.asComposite.fields);
        shape = fs.length === 1 && !fs[0].named ? { kind: 'alias', inner: fs[0].type }
            : { kind: fs.length ? (fs[0].named ? 'struct' : 'tuple') : 'unit', fields: fs };
    } else if (d.isVariant) {
        const variants = d.asVariant.variants.map(v => ({ name: v.name.toString(), index: v.index.toNumber(), fields: fields(v.fields) }));
        const some = variants.find(v => v.name === 'Some');
        shape = last === 'Option' && some?.fields.length === 1 ? { kind: 'option', inner: some.fields[0].type }
            : { kind: 'enum', variants };
    }
    const out = { ...base, ...shape }; c.types.set(id, out); return out;
}

export function scaleDefault(registry, type, depth = 0, budget = { nodes: 0 }) {
    if (depth > SCALE_LIMITS.depth || ++budget.nodes > SCALE_LIMITS.nodes) return null;
    const t = scaleType(registry, type), child = id => scaleDefault(registry, id, depth + 1, budget);
    switch (t.kind) {
        case 'integer': case 'account': case 'text': case 'char': return '';
        case 'compact': case 'alias': return child(t.inner);
        case 'bool': return false;
        case 'bytes': return { mode: 'hex', value: '' };
        case 'option': return { some: false };
        case 'vec': return [];
        case 'array': return t.length <= SCALE_LIMITS.items ? Array.from({ length: t.length }, () => child(t.inner)) : null;
        case 'tuple': return t.fields.map(f => child(f.type));
        case 'struct': return Object.fromEntries(t.fields.map(f => [f.name, child(f.type)]));
        case 'enum': return t.variants.length ? { variant: t.variants[0].name, value: variantDefault(registry, t.variants[0], depth + 1, budget) } : null;
        default: return null; // In particular, do not recursively expand a RuntimeCall.
    }
}
export function variantDefault(registry, variant, depth = 0, budget = { nodes: 0 }) {
    const fs = variant.fields, child = id => scaleDefault(registry, id, depth + 1, budget);
    if (!fs.length) return null;
    if (fs[0].named) return Object.fromEntries(fs.map(f => [f.name, child(f.type)]));
    return fs.length === 1 ? child(fs[0].type) : fs.map(f => child(f.type));
}
const empty = () => new Uint8Array();
const object = v => !!v && typeof v === 'object' && !Array.isArray(v);
const owns = (v, k) => object(v) && Object.hasOwn(v, k);
function problem(ctx, path, message) { ctx.errors.push({ path, message }); return empty(); }
function budget(ctx, path, depth) {
    if (++ctx.nodes > SCALE_LIMITS.nodes || depth > SCALE_LIMITS.depth) {
        problem(ctx, path, 'Editor nesting or node limit exceeded. Use a smaller value.'); return false;
    }
    return true;
}
function encodeFields(registry, fs, value, ctx, path, depth, named) {
    if (named) {
        if (!object(value)) return problem(ctx, path, 'Enter all named fields.');
        if (Object.keys(value).some(k => !fs.some(f => f.name === k))) return problem(ctx, path, 'Unknown fields: select the call again and review its arguments.');
    } else if (!Array.isArray(value) || value.length !== fs.length) return problem(ctx, path, `Expected ${fs.length} tuple fields.`);
    return u8aConcat(...fs.map((f, i) => encode(registry, f.type, named ? (owns(value, f.name) ? value[f.name] : undefined) : value[i], ctx,
        named ? `${path}.${f.name}` : `${path}[${i}]`, depth + 1)));
}
function encode(registry, type, value, ctx, path, depth) {
    if (!budget(ctx, path, depth)) return empty();
    const t = scaleType(registry, type);
    const child = (id, v, p = path) => encode(registry, id, v, ctx, p, depth + 1);
    const bad = message => problem(ctx, path, message);
    switch (t.kind) {
        case 'integer': {
            if (typeof value !== 'string' || !/^-?\d+$/.test(value) || value.length > 80) return bad('Enter a whole number in decimal digits; fractions and scientific notation are not accepted.');
            const n = BigInt(value), bits = BigInt(t.bits), min = t.signed ? -(1n << (bits - 1n)) : 0n, max = (1n << (bits - (t.signed ? 1n : 0n))) - 1n;
            if (n < min || n > max) return bad(`Value must be between ${min} and ${max}.`);
            return registry.createType(registry.createLookupType(type), value).toU8a();
        }
        case 'compact': {
            const before = ctx.errors.length;
            child(t.inner, value);
            return before === ctx.errors.length ? compactToU8a(value) : empty();
        }
        case 'alias': return child(t.inner, value);
        case 'bool': return typeof value === 'boolean' ? Uint8Array.of(value ? 1 : 0) : bad('Choose true or false.');
        case 'text': case 'char': {
            if (typeof value !== 'string' || value.length > SCALE_LIMITS.bytes) return bad('Enter text within the editor size limit.');
            if (t.kind === 'char') {
                const point = value.codePointAt(0);
                if ([...value].length !== 1 || (point >= 0xd800 && point <= 0xdfff)) return bad('Enter exactly one Unicode character.');
                return registry.createType('u32', point).toU8a();
            }
            return registry.createType(registry.createLookupType(type), value).toU8a();
        }
        case 'account': {
            try { const bytes = typeof value === 'string' && value.length <= 200 ? decodeAddress(value) : null;
                return bytes?.length === 32 ? bytes : bad('Enter a valid SS58 address or 32-byte public key.');
            } catch (_) { return bad('Enter a valid SS58 address or 32-byte public key.'); }
        }
        case 'bytes': {
            if (!object(value) || !['hex', 'text'].includes(value.mode) || typeof value.value !== 'string') return bad('Choose text or hex bytes explicitly.');
            if (value.value.length > SCALE_LIMITS.bytes * 2 + 2) return bad(`Byte input exceeds the ${SCALE_LIMITS.bytes}-byte limit.`);
            if (value.mode === 'hex' && !/^0x(?:[\da-f]{2})*$/i.test(value.value)) return bad('Use 0x followed by complete hex byte pairs; use 0x for empty bytes.');
            const bytes = value.mode === 'hex' ? hexToU8a(value.value) : new TextEncoder().encode(value.value);
            if (bytes.length > SCALE_LIMITS.bytes) return bad(`Byte input exceeds the ${SCALE_LIMITS.bytes}-byte limit.`);
            if (t.length !== undefined) return bytes.length === t.length ? bytes : bad(`Expected exactly ${t.length} bytes.`);
            return u8aConcat(compactToU8a(bytes.length), bytes);
        }
        case 'unit': return value === null ? empty() : bad('This type has no value.');
        case 'option':
            if (value?.some === false) return Uint8Array.of(0);
            return value?.some === true ? u8aConcat(Uint8Array.of(1), child(t.inner, value.value, path + '.Some')) : bad('Choose None or Some.');
        case 'vec': case 'array': {
            if (!Array.isArray(value) || value.length > SCALE_LIMITS.items) return bad(`Enter a list with at most ${SCALE_LIMITS.items} items.`);
            if (t.kind === 'array' && value.length !== t.length) return bad(`Expected exactly ${t.length} items.`);
            return u8aConcat(t.kind === 'vec' ? compactToU8a(value.length) : empty(), ...value.map((v, i) => child(t.inner, v, `${path}[${i}]`)));
        }
        case 'tuple': case 'struct': return encodeFields(registry, t.fields, value, ctx, path, depth, t.kind === 'struct');
        case 'enum': {
            const v = t.variants.find(v => v.name === value?.variant);
            if (!v) return bad('Choose a valid variant.');
            const fs = v.fields;
            const inner = !fs.length ? empty() : fs.length === 1 && !fs[0].named
                ? child(fs[0].type, value.value, path + '.' + v.name)
                : encodeFields(registry, fs, value.value, ctx, path + '.' + v.name, depth, fs[0].named);
            return u8aConcat(Uint8Array.of(v.index), inner);
        }
        case 'call': return encodeCall(registry, value, ctx, path, depth + 1);
        default: return bad(`This editor does not yet support ${t.label}. Nothing was encoded.`);
    }
}
function encodeCall(registry, value, ctx, path, depth) {
    if (!budget(ctx, path, depth)) return empty();
    const c = scaleCalls(registry).find(c => c.pallet === value?.pallet && c.method === value?.method);
    if (!c) return problem(ctx, path, 'Select a pallet and call from this runtime.');
    return u8aConcat(Uint8Array.from(c.index), encodeFields(registry, c.fields, value.args, ctx, path ? path + '.args' : 'args', depth, true));
}
function result(registry, type, fn, path) {
    const ctx = { errors: [], nodes: 0 };
    try {
        const bytes = fn(ctx);
        if (bytes.length > SCALE_LIMITS.encoded) problem(ctx, path, 'Encoded value exceeds the editor size limit.');
        if (ctx.errors.length) return { ok: false, errors: ctx.errors };
        const codec = registry.createType(type, bytes);
        if (u8aToHex(codec.toU8a()) !== u8aToHex(bytes)) throw new Error('The selected registry did not round-trip the encoded value.');
        return { ok: true, hex: u8aToHex(bytes), codec, errors: [] };
    } catch (e) { problem(ctx, path, e.message); return { ok: false, errors: ctx.errors }; }
}
export function encodeScaleValue(registry, type, value, { path = 'value' } = {}) {
    return result(registry, registry.createLookupType(type), ctx => encode(registry, type, value, ctx, path, 0), path);
}
export function encodeScaleCall(registry, value) {
    return result(registry, 'Call', ctx => encodeCall(registry, value, ctx, '', 0), 'args');
}
