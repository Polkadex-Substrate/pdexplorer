import {test} from 'node:test';
import assert from 'node:assert/strict';
import {convertAddress} from '../lib/address-conversion.js';
import {decodeAddress,encodeAddress} from '@polkadot/util-crypto';
import {u8aToHex} from '@polkadot/util';

test('Utilities preserves the same public key for the chosen prefix and three reference networks',()=>{
    const key='0x'+'ad'.repeat(32),input=encodeAddress(key,42),result=convertAddress(input,2);
    assert.equal(result?.converted,encodeAddress(key,2));
    assert.equal(result.input,input);assert.equal(result.prefix,2);assert.equal(result.publicKey,key);
    for(const [name,prefix] of [['polkadex_88',88],['substrate_42',42],['polkadot_0',0]]){
        assert.equal(u8aToHex(decodeAddress(result[name],false,prefix)),key);
    }
    assert.throws(()=>convertAddress('invalid!',0));
});

import {readFileSync} from 'node:fs';
test('the module follows the plain hyphen rule',()=>{
    assert.doesNotMatch(readFileSync(new URL('../lib/address-conversion.js',import.meta.url),'utf8'),/[\u2013\u2014]/);
});
