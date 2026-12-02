// Supplementary codec coverage: Polkadex 394 has no XCM Location types.
// The installed Polkadot metadata exercises the same struct/enum/array editors;
// this does not enable XCM execution or any new mainnet pallet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import metadata from '@polkadot/types-support/metadata/static-polkadot';
import { u8aToHex } from '@polkadot/util';
import { registryFromMetadata } from './helpers/extrinsic-builders.js';
import { encodeScaleValue } from '../lib/scale-params.js';
import { mountScaleFields } from '../lib/scale-params-view.js';
const registry = registryFromMetadata(metadata);
const type = registry.lookup.types.find(t => t.type.path.join('::') === 'xcm::VersionedLocation').id.toNumber();
const who = '0x' + '11'.repeat(32);
const expected = u8aToHex(registry.createType(registry.createLookupType(type), { V4: { parents: 1, interior: { X2: [
    { Parachain: 1000 }, { AccountId32: { network: null, id: who } }
] } } }).toU8a());
test('versioned locations with named variants and fixed junction arrays round-trip through real codecs', () => {
    const value = { variant: 'V4', value: { parents: '1', interior: { variant: 'X2', value: [
        { variant: 'Parachain', value: '1000' }, { variant: 'AccountId32', value: { network: { some: false }, id: { mode: 'hex', value: who } } }
    ] } } };
    const got = encodeScaleValue(registry, type, value);
    assert.equal(got.ok, true, JSON.stringify(got.errors)); assert.equal(got.hex, expected);
});
test('the shared field component edits a location without hiding the fixed-array elements', async () => {
    const win = new Window(), root = win.document.createElement('div'); win.document.body.append(root);
    const editor = mountScaleFields(root, { registry, fields: [{ name: 'location', type }] });
    const set = (path, value) => { const el = root.querySelector(`[data-scale-path="${path}"]`); assert.ok(el, path); el.value = value; el.dispatchEvent(new win.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); };
    try {
        set('args.location', 'V4'); set('args.location.V4.parents', '1'); set('args.location.V4.interior', 'X2');
        set('args.location.V4.interior.X2[0].Parachain', '1000');
        set('args.location.V4.interior.X2[1]', 'AccountId32');
        set('args.location.V4.interior.X2[1].AccountId32.id', who);
        const got = encodeScaleValue(registry, type, editor.value().location);
        assert.equal(got.ok, true, JSON.stringify(got.errors)); assert.equal(got.hex, expected);
    } finally { editor.destroy(); await win.happyDOM.close(); }
});
