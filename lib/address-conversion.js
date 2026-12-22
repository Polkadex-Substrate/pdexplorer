import {decodeAddress,encodeAddress} from '@polkadot/util-crypto';
import {u8aToHex} from '@polkadot/util';

export function convertAddress(v,prefix){
    const pub = decodeAddress(v);
    return {
        input: v,
        publicKey: u8aToHex(pub),
        converted: encodeAddress(pub, prefix),
        prefix,
        // Show the common formats at once — the same account in two
        // prefixes looks like two different accounts otherwise.
        polkadex_88: encodeAddress(pub, 88),
        substrate_42: encodeAddress(pub, 42),
        polkadot_0: encodeAddress(pub, 0)
    };
}
