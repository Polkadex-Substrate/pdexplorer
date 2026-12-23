// The allowance for the two routes that read many blocks through the node for one request: GET /api/transactions/older
// (a scan down from a cursor) and GET /api/extrinsic-by-hash/:txHash (a scan down from the head).
//
// Per IP and minute, 60 each. The buttons that call them are disabled while a scan runs, and a scan takes seconds, so
// a person pages or searches well under once a second; and with eight workers 60 still leaves 7 for each, room for an
// uneven spread. Both are divided across the workers.
//
// Scans differ in length, so what bounds the load is how many run at once: three per IP and worker, shared by both
// routes. Two tabs paging and a hash lookup fit. A scan stops when its client goes away (server.js), so an abandoned
// one does not hold a place.

export const SCANS_PER_MIN = 60;
export const SCANS_AT_ONCE = 3;
export const SCAN_BUSY_TEXT = 'Too many requests. Wait a minute, then try again.';
export const SCANS_RUNNING_TEXT = 'Too many requests. Wait a few seconds, then try again.';
const BUSY_RETRY_S = 5, MINUTE_RETRY_S = 60;

/**
 * @param limiter   createKeyCheckLimiter of lib/validator-status-api.js
 * @param workers   () => the worker count
 * @param clientIp  (req) => the client's address
 * Returns { older, lookup }, each (req, res) => release, a function to call once when the scan has ended; or null when
 * the request was refused (429 already sent). A refusal for a scan already running does not spend the minute's allowance.
 */
export function createScanLimits({ limiter, workers, clientIp }) {
    const running = new Map();   // ip -> scans under way in this worker
    const refuse = (res, seconds, error) => {
        res.set('Cache-Control', 'no-store');
        res.set('Retry-After', String(seconds));
        res.status(429).json({ error, code: 'RATE_LIMITED' });
        return null;
    };
    const route = () => {
        let allowed = null;   // made on the first request: the worker count is not known while server.js loads
        return (req, res) => {
            const ip = String(clientIp(req)), n = running.get(ip) || 0;
            if (n >= SCANS_AT_ONCE) return refuse(res, BUSY_RETRY_S, SCANS_RUNNING_TEXT);
            if (!allowed) allowed = limiter({ perMinute: SCANS_PER_MIN, workers: workers() });
            if (!allowed(ip)) return refuse(res, MINUTE_RETRY_S, SCAN_BUSY_TEXT);
            running.set(ip, n + 1);
            return () => { const left = running.get(ip) - 1; if (left > 0) running.set(ip, left); else running.delete(ip); };
        };
    };
    return { older: route(), lookup: route() };
}
