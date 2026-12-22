// Types for the oldest Polkadex runtimes, whose metadata (v13) names its types without describing them. The library
// fills them in with today's definitions, and one differs: a module error was a single byte (DispatchError::Module
// { index: u8, error: u8 }) and is [u8; 4] today. Every block of those runtimes holding a failed extrinsic, or a
// DispatchResult that is an error, was therefore refused ("Decoded input doesn't match input", 64 against 67 bytes).
//
// 'DispatchErrorPre6First' and not 'DispatchErrorPre6': the variant TooManyConsumers was put in front of Token only
// after metadata v14 existed, so on these runtimes 6 is Token and 7 is Arithmetic.
//
// Specs up to 273 are known to have metadata v13 and 276 to have v14; 274 and 275 have not been seen, so they are
// left out. With metadata v14 the types of events come from the metadata, and a registered one is not used.
//
// No imports: loads the same way in Node, in the Vite bundle and in the tests.

export const OLD_RUNTIME_MAX_SPEC = 273;
export const OLD_RUNTIME_TYPES = Object.freeze({ DispatchError: 'DispatchErrorPre6First' });

// The `typesBundle` option of ApiPromise.create. 'node' is the chain's spec name. The library applies it per runtime
// version, for the head and for every api.at(hash). A fresh object per call: the library keeps what it is given.
export function oldRuntimeTypes() {
    return { spec: { node: { types: [{ minmax: [0, OLD_RUNTIME_MAX_SPEC], types: { ...OLD_RUNTIME_TYPES } }] } } };
}
