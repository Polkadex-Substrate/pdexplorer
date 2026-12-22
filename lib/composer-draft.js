import { hexToU8a, u8aToHex } from '@polkadot/util';
import { blake2AsHex } from '@polkadot/util-crypto';
import { SCALE_LIMITS as limits, scaleCalls, scaleType, encodeScaleCall } from './scale-params.js';

// Read using the same portable type shapes as the editor. Do not convert
// through codec JSON: it can lose integer precision and enum distinctions.
export function readCallDraft(registry, hex) {
    const invalid = () => { throw new Error('Invalid or unsupported call data. Check the runtime and bytes.'); };
    if (typeof hex !== 'string' || hex.length > limits.encoded * 2 + 2 || !/^0x(?:[a-f0-9]{2})+$/i.test(hex)) invalid();
    const bytes = hexToU8a(hex);
    let pos = 0, nodes = 0;
    function take(n) {
        if (n < 0 || n > bytes.length - pos) invalid();
        pos += n;
        return bytes.subarray(pos - n, pos);
    }
    function integer(n) {
        let value = 0n;
        for (const byte of take(n).slice().reverse()) value = (value << 8n) | BigInt(byte);
        return value;
    }
    function compact() {
        const first = take(1)[0], mode = first & 3;
        if (mode === 3) return integer(4 + (first >> 2));
        return (integer((1 << mode) - 1) << 6n) | BigInt(first >> 2);
    }
    function fields(fs, depth, named) {
        return named ? Object.fromEntries(fs.map(f => [f.name, read(f.type, depth + 1)]))
            : fs.map(f => read(f.type, depth + 1));
    }
    function call(depth) {
        if (depth > limits.depth || ++nodes > limits.nodes) invalid();
        const [a,b] = take(2);
        const c = scaleCalls(registry).find(v => v.index[0] === a && v.index[1] === b);
        if (!c) invalid();
        return { pallet: c.pallet, method: c.method, args: fields(c.fields, depth, true) };
    }
    function read(id, depth) {
        if (depth > limits.depth || ++nodes > limits.nodes) invalid();
        const t = scaleType(registry, id), child = () => read(t.inner, depth + 1);
        switch (t.kind) {
            case 'integer': {
                const n = integer(t.bits / 8);
                return String(t.signed ? BigInt.asIntN(t.bits, n) : n);
            }
            case 'compact': return String(compact());
            case 'alias': return child();
            case 'account': return u8aToHex(take(32));
            case 'text': return new TextDecoder('utf-8', { fatal: true }).decode(take(Number(compact())));
            case 'char': return String.fromCodePoint(Number(integer(4)));
            case 'bytes': return { mode: 'hex', value: u8aToHex(take(t.length ?? Number(compact()))) };
            case 'bool': return take(1)[0] === 1;
            case 'unit': return null;
            case 'option': return take(1)[0] ? { some: true, value: child() } : { some: false };
            case 'array': case 'vec': {
                const length = t.length ?? Number(compact());
                if (length > limits.items) invalid();
                return Array.from({ length }, child);
            }
            case 'tuple': case 'struct': return fields(t.fields, depth, t.kind === 'struct');
            case 'enum': {
                const index = take(1)[0], v = t.variants.find(x => x.index === index);
                if (!v) invalid();
                const fs = v.fields;
                return { variant: v.name, value: !fs.length ? null : fs.length === 1 && !fs[0].named
                    ? read(fs[0].type, depth + 1) : fields(fs, depth, fs[0].named) };
            }
            case 'call': return call(depth + 1);
            default: invalid();
        }
    }
    const draft = call(0);
    if (pos !== bytes.length || encodeScaleCall(registry, draft).hex !== hex.toLowerCase()) invalid();
    return draft;
}

function prefix(ctx) {
    const fingerprint = blake2AsHex(ctx.registry.metadata.toU8a());
    return ['#call=v1', ctx.genesisHash, ctx.specVersion, ctx.transactionVersion, fingerprint, ''].join('.');
}
export function shareCall(ctx, hex) {
    readCallDraft(ctx.registry, hex);
    return prefix(ctx) + hex;
}
export function restoreCall(ctx, fragment) {
    const expected = prefix(ctx);
    if (!fragment.startsWith(expected)) throw new Error('This draft uses a different network or runtime.');
    return readCallDraft(ctx.registry, fragment.slice(expected.length));
}
