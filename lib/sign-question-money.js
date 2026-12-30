// The money facts in the questions before signing (lib/sign-question.js): what the page or one cheap chain read knows. Each
// answers null when it is not sure, and then the question keeps its general sentence. Read in polkadot-sdk stable2512-3.
// Tested in test/sign-question-fee.test.js.
import { motionState } from './tx-status.js';

const amount = (v) => (v != null && /^\d+$/.test(String(v)) ? BigInt(String(v)) : null);

// clear_identity unreserves the identity deposit, the sub-account deposit and every judgement fee paid but not yet given.
// The last one is rare and is not itemised: with one there is no figure.
export async function identityDeposits(api, address) {
    const q = api.query.identity;
    const [reg, subs] = await Promise.all([q.identityOf(address), q.subsOf(address)]);
    let r = reg && typeof reg.isSome === 'boolean' ? (reg.isSome ? reg.unwrap() : null) : reg;
    if (r && !r.deposit && r[0]) r = r[0];   // some runtimes: (Registration, Option<Username>)
    const identity = amount(r && r.deposit), held = amount(subs && subs[0]);
    if (identity == null || held == null || !r.judgements || Array.from(r.judgements).some((j) => !j[1] || j[1].isFeePaid !== false)) return null;
    return { identity, subs: held };
}

// remove_proxy reserves base + factor * (what is left) again, or nothing without any. The list and the deposit are one storage
// entry. A stored deposit that is not base + factor * (the list) was made under other rules: no figure.
export async function proxyReturned(api, address) {
    const [list, deposit] = await api.query.proxy.proxies(address);
    const c = api.consts.proxy, n = list.length;
    const base = amount(c && c.proxyDepositBase), factor = amount(c && c.proxyDepositFactor), stored = amount(deposit);
    if (!n || base == null || factor == null || stored == null || stored !== base + factor * BigInt(n)) return null;
    const back = n === 1 ? stored : factor;
    return back > 0n ? back : null;
}

// 'passed', 'failed', or null when not sure. pallet_collective do_close: enough Ayes, or too many Nays, decide at any time.
// After the end every member who did not vote counts as the default vote. A prime member's Aye makes that Aye in both default
// rules of the pallet; without it, it is Nay in both unless more than half of the seats voted Aye (then the rules differ).
// All of it from the live reads: members are the seats; prime is an address, null for none, undefined when it is not read.
export function motionOutcome({ motion, members, prime, currentBlock, same = (a, b) => a === b }) {
    if (!motion || !Array.isArray(motion.ayes) || !Array.isArray(motion.nays) || !Array.isArray(members)) return null;
    const seats = members.length, voted = motion.ayes.length + motion.nays.length;
    if (!seats || voted > seats) return null;
    const st = motionState(motion, { seats, currentBlock });
    if (st.approved) return 'passed';
    if (st.disapproved) return 'failed';
    if (!st.ended || !st.threshold || prime === undefined) return null;
    if (prime && motion.ayes.some((a) => same(a, prime))) return 'passed';
    return st.ayes * 2 <= seats ? 'failed' : null;
}
