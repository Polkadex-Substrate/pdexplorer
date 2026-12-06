// The unpaid rewards index (story #179, docs/unpaid-rewards-index.md). Declarations only; not implemented yet.

export const PERBILL_ONE = 1_000_000_000n;
export function perbillFromRational() { return 0n; }
export function perbillMul() { return 0n; }
export function pagePayouts() { return []; }
export function eraUnpaidRows() { return []; }
export function parsePayoutStarted() { return null; }
export function aggregateUnpaid() { return []; }
export async function runUnpaidIndexCycle() { return { indexed: [], dropped: [], evidence: { pages: 0, removed: 0 } }; }
