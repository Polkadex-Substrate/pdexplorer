// Declarations only: test/open-result.test.js fails on every rule until lib/open-result.js is built.
export const OR_COPY = Object.freeze({});
export const openCopy = () => '';
export const LIMIT_MS = 0;
export const UNKNOWN_MS = 0;
export const createOpenList = () => ({ entries: () => [], put() {}, drop() {}, sign() {} });
export const readFinal = async () => null;
export function createOpenResults() {
    return { attempt: () => ({ entry: {}, wrap: ({ beforeBroadcast = async () => {}, onStage = () => {}, onMultisigEnd = () => {} } = {}) => ({ beforeBroadcast, onStage, onMultisigEnd }) }), state: async () => [], list: () => createOpenList(), text: () => '', question: () => null };
}
