// The unpaid-list recompute's job state, per stash (live bug 5 Dec 2026: "Updating" for hours on every address).
//
// The route used to report unclaimedComputing as `!unclaimedFresh`, and the only guard against a second recompute
// was a per-process Set that a hung recompute never left. So a recompute that threw, hung, found no node, or lost
// the race with the forward pass never stamped the cache, and the page was told "computing" for ever, while every
// read of every stash started another chain read (or, for a hung one, none ever again in that worker).
//
// Here a recompute is a lease with a hard deadline. computing is true only while a lease is held and its deadline
// has not passed. A lease past its deadline is abandoned: it counts as a 'timeout' failure, and the next claim
// after the backoff starts a fresh one. Every other end of a run settles the lease with its outcome: 'written'
// clears the failures; 'superseded' keeps the count and its wait; anything else counts one and sets the next attempt
// after a backoff that grows with each failure in a row. Nothing here needs a timer: the deadline and the backoff are read against the clock, so a
// restart or a crashed worker cannot pin a stash (its lease simply expires).
//
// Pure and import-free. db.js keeps one row per stash in kv (`unclaimed_job:<stash>`), read and written in one
// transaction, so every web worker sees the same lease.

export const UNCLAIMED_JOB_POLICY = Object.freeze({
    // The longest a recompute is reported as running. Under the page's own wait for the unpaid list
    // (lib/freshness.js pollDeadlineMs('rewards.unpaid'), 180 s), so the page sees it end.
    timeoutMs: 90_000,
    // The wait before attempt n+1 after n failures in a row (the last step repeats).
    backoffMs: Object.freeze([15_000, 30_000, 60_000, 120_000, 300_000, 600_000])
});

// Why a stale list is stale. 'computing' while a run holds the lease; 'stale' when the stamp aged out (or the
// forward pass marked it) and no run has ended badly since.
export const UNCLAIMED_OUTCOMES = Object.freeze(['written', 'superseded', 'incomplete', 'unavailable', 'failed', 'timeout']);

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const posInt = (v, d) => (finite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : d);

export function normalizePolicy(p = {}) {
    const base = UNCLAIMED_JOB_POLICY;
    const steps = Array.isArray(p && p.backoffMs) ? p.backoffMs.map(Number).filter(n => finite(n) && n >= 0) : [];
    return { timeoutMs: posInt(p && p.timeoutMs, base.timeoutMs), backoffMs: steps.length ? steps : base.backoffMs.slice() };
}

export function backoffFor(failures, policy = UNCLAIMED_JOB_POLICY) {
    const steps = policy.backoffMs;
    const n = Math.max(1, Math.floor(Number(failures) || 1));
    return steps[Math.min(n, steps.length) - 1];
}

// What the stored row means now. No row: never run, may start.
export function jobView(row, now, policy = UNCLAIMED_JOB_POLICY) {
    const r = row && typeof row === 'object' ? row : null;
    if (!r) return { computing: false, reason: null, failures: 0, retryAt: 0, canStart: true, expired: false, startedAt: null, deadline: null };
    const failures = Math.max(0, Math.floor(Number(r.failures) || 0));
    if (r.running) {
        const deadline = Number(r.deadline) || 0;
        if (now < deadline) return { computing: true, reason: null, failures, retryAt: 0, canStart: false, expired: false, startedAt: r.startedAt ?? null, deadline };
        // Abandoned: the run never settled inside its bound.
        const f = failures + 1;
        const retryAt = deadline + backoffFor(f, policy);
        return { computing: false, reason: 'timeout', failures: f, retryAt, canStart: now >= retryAt, expired: true, startedAt: r.startedAt ?? null, deadline };
    }
    const retryAt = Number(r.retryAt) || 0;
    return { computing: false, reason: r.reason || null, failures, retryAt, canStart: now >= retryAt, expired: false, startedAt: r.startedAt ?? null, deadline: null };
}

// A new lease, or null when one is running or the stash is waiting out its backoff.
export function claimJob(row, now, token, policy = UNCLAIMED_JOB_POLICY) {
    const v = jobView(row, now, policy);
    if (!v.canStart) return null;
    return { view: v, row: { token: String(token), running: true, startedAt: now, deadline: now + policy.timeoutMs, failures: v.failures, reason: v.reason, retryAt: 0 } };
}

// The row after a run ends, or null when the run's lease is no longer the stored one (it was abandoned and
// another run claimed the stash since): a late end never overwrites the newer run's state.
export function settleJob(row, token, outcome, now, policy = UNCLAIMED_JOB_POLICY) {
    if (!row || typeof row !== 'object' || String(row.token) !== String(token)) return null;
    const o = UNCLAIMED_OUTCOMES.includes(outcome) ? outcome : 'failed';
    if (o === 'written') return { token: row.token, running: false, startedAt: row.startedAt, endedAt: now, failures: 0, reason: null, retryAt: 0 };
    const before = Math.max(0, Math.floor(Number(row.failures) || 0));
    // Superseded (the forward pass moved, or a newer run wrote first) is not a failure: the count stays, and the
    // wait is the one it already had (the first step when there was none), so it never grows.
    if (o === 'superseded') return { token: row.token, running: false, startedAt: row.startedAt, endedAt: now, failures: before, reason: o, retryAt: now + backoffFor(Math.max(1, before), policy) };
    const failures = before + 1;
    return { token: row.token, running: false, startedAt: row.startedAt, endedAt: now, failures, reason: o, retryAt: now + backoffFor(failures, policy) };
}
