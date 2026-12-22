// When the scan-failure amnesty (db.requeueExhaustedScanFailures) runs: once per period, counted from the stored time
// of the last sweep. It was a plain setInterval, which every deploy started again, so with a deploy more often than
// the period it never ran. Import-free; the clock, the store and the timer are passed in (server.js, indexer only).

export const SCAN_AMNESTY_KEY = 'scan:amnesty';
// An overdue sweep (or a first one) waits this long after start, and again while the node is not ready.
export const SCAN_AMNESTY_SOON_MS = 60_000;
const MAX_TIMER_MS = 2 ** 31 - 1;   // a longer timer fires at once

// Milliseconds until the next sweep is due, 0 when it is. A missing, unreadable or future time counts as never ran.
function dueIn(last, now, periodMs) {
    const at = Number(last);
    return at > 0 && at <= now ? Math.max(0, at + periodMs - now) : 0;
}

// read() / write(ms): the stored time of the last sweep. The time is written only after sweep() returned, so a sweep
// that failed is tried again soon. Every firing reads the stored time again, so an early one only waits for the rest.
export function startScanAmnesty({ read, write, sweep, ready, periodMs, setTimer, soonMs = SCAN_AMNESTY_SOON_MS, now = Date.now, log = console }) {
    const arm = () => {
        let wait = 0;
        try { wait = dueIn(read(), now(), periodMs); } catch (_) { /* unreadable now: look again soon */ }
        setTimer(fire, Math.min(wait || soonMs, MAX_TIMER_MS));
    };
    const fire = () => {
        try {
            if (dueIn(read(), now(), periodMs) === 0 && ready()) {
                sweep();
                write(now());
            }
        } catch (err) {
            log.warn('[indexer] scan-failure amnesty skipped:', err && err.message ? err.message : err);
        }
        arm();
    };
    arm();
}
