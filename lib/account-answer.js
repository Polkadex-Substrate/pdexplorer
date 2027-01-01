// The extra fields of /api/account/:address, all from what the server already holds
// when it answers: the account it just read, the identity cache, what it read for
// other pages within the last minute, its stored list of validators. Nothing here
// asks the node. What is not at hand is left out of the answer, never guessed, and
// the page then says nothing about it.
//
//   balance      { total, free, reserved, locked, transferable }, planck as decimal
//                strings, by the function the /locks answer uses (lib/balance-locks.js)
//   isValidator  true   the account has a seat or asks for one, or the stored list of
//                       validators, not older than VALIDATORS_FRESH_MS, has it
//                false  the chain said so a moment ago; the stored list never does,
//                       it does not hold the ones that wait for a seat
//   isNominator  true or false, as the chain said a moment ago
//   nameSource   chain     `display` is the identity on the chain
//                explorer  it is the explorer's own label; the chain has none
//                none      the chain was read and has none
//                left out  the identity could not be read

import { accountBalances, balanceBreakdown } from './balance-locks.js';

export const VALIDATORS_FRESH_MS = 2 * 60 * 60 * 1000;   // the list is stored once an hour; one missed round is allowed

const isAmount = (x) => x !== undefined && x !== null && /^\d+$/.test(String(x));

// data: system.account's data. accountBalances reads what is missing as 0, so nothing may be missing here.
function balanceOf(data, ed) {
    const frozen = data.frozen !== undefined && data.frozen !== null ? [data.frozen] : [data.miscFrozen, data.feeFrozen];
    if (![data.free, data.reserved, ed, ...frozen].every(isAmount)) return undefined;
    const b = balanceBreakdown(accountBalances(data, ed));
    return Object.fromEntries(['total', 'free', 'reserved', 'locked', 'transferable'].map(k => [k, b[k].toString()]));
}

// role: { intent, seat, nominates }, each true, false or undefined (not read).
function validatorOf(address, role, stored, now) {
    if (role.intent === true || role.seat === true) return true;
    if (role.intent === false && role.seat === false) return false;
    const list = stored(), age = now - Number(list.lastSync);
    return age >= 0 && age <= VALIDATORS_FRESH_MS && list.validators.some(v => v.address === address) ? true : undefined;
}

// entry: of lib/identity-cache.js, right after the name was read; a failed read has none, or one that says so.
function nameSourceOf(name, entry, label) {
    if (entry && (entry.status === 'found' || entry.status === 'stale')) return 'chain';
    if (label && name === label) return 'explorer';
    if (entry && entry.status === 'none') return 'none';
    return name && name !== 'Unknown' ? 'chain' : undefined;
}

// Each part stands alone: one that throws is left out.
export function accountExtras({ address, data, name }, { ed, role, validators, cached, label, now = Date.now }) {
    const part = (read) => { try { return read(); } catch (_) { return undefined; } };
    const known = part(() => role(address)) || {};
    const extras = {
        balance: part(() => balanceOf(data, ed())),
        isValidator: part(() => validatorOf(address, known, validators, now())),
        isNominator: typeof known.nominates === 'boolean' ? known.nominates : undefined,
        nameSource: part(() => nameSourceOf(name, cached(address), label(address)))
    };
    return Object.fromEntries(Object.entries(extras).filter(([, v]) => v !== undefined));
}
