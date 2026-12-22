// A small runtime metadata in the v13 format (before metadata v14 carried its own types), with just the modules the
// stored mainnet event bytes in test/old-runtime-events.test.js need. The indices of System (0) and Treasury (0x10)
// and the event positions are the ones those bytes use; Balances and Council stand in so that a module error can be
// named and a nested DispatchResult can be decoded. Built here instead of taken from @polkadot/types-support, which is
// not a dependency of this repo.

import { TypeRegistry } from '@polkadot/types';
import { u8aConcat, u8aToHex, hexToU8a } from '@polkadot/util';

const event = (name, ...args) => ({ name, args, docs: [] });
const error = (name) => ({ name, docs: [`${name} happened.`] });

const MODULES = [
    { name: 'System', index: 0, calls: [],
        storage: { prefix: 'System', items: [{ name: 'Events', modifier: 'Default', type: { Plain: 'Vec<EventRecord<T::Event, T::Hash>>' }, fallback: '0x00', docs: [] }] },
        events: [event('ExtrinsicSuccess', 'DispatchInfo'), event('ExtrinsicFailed', 'DispatchError', 'DispatchInfo')], constants: [], errors: [] },
    { name: 'Balances', index: 6, calls: null, storage: null, events: [event('Endowed', 'AccountId', 'Balance')], constants: [],
        errors: [error('VestingBalance'), error('LiquidityRestrictions'), error('InsufficientBalance')] },
    { name: 'Council', index: 12, calls: null, storage: null, events: [event('Executed', 'Hash', 'DispatchResult')], constants: [], errors: [] },
    { name: 'Treasury', index: 16, calls: null, storage: null,
        events: [event('Proposed', 'ProposalIndex'), event('Spending', 'Balance'), event('Awarded', 'ProposalIndex', 'Balance', 'AccountId'),
            event('Rejected', 'ProposalIndex', 'Balance'), event('Burnt', 'Balance'), event('Rollover', 'Balance'), event('Deposit', 'Balance')], constants: [], errors: [] }
];

export function metadataV13Hex() {
    const registry = new TypeRegistry();
    const body = registry.createType('MetadataV13', { modules: MODULES, extrinsic: { version: 4, signedExtensions: ['CheckSpecVersion', 'CheckNonce'] } });
    return u8aToHex(u8aConcat(hexToU8a('0x6d6574610d'), body.toU8a()));   // 'meta', version 13
}
