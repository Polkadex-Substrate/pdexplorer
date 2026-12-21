// #206 GET /api/validator/:address/unpaid-payouts: every unpaid page of every unpaid era of one validator, from the
// unpaid rewards index (cto-team/design/206-validator-payout-spec.md section 2 and 4).
//
// Read only. The server never builds, signs or relays a transaction here. The work per request is bounded: one page
// statement per era of the index window (at most 85, an equality seek on idx_unpaid_rewards_evp; db.js
// getValidatorUnpaidPages), the amounts of at most 512 pages and 20,000 rows, a 30 s memo per validator keyed by the
// index watermark (at most 200 validators), and 30 requests a minute per client IP. The one chain read is the
// one-minute Staking.Bonded cache of #192 (server.js validatorBonded), and it is optional (null when it failed).
//
// Import-free: the database, the health freshness test, the limiter factory and the bonded read arrive as arguments.

export const VALIDATOR_UNPAID_ROUTE = '/api/validator/:address/unpaid-payouts';
export const VALIDATOR_UNPAID_PER_MIN = 30;
export const VALIDATOR_UNPAID_MEMO_MS = 30_000;
export const VALIDATOR_UNPAID_MEMO_MAX = 200;
export const VALIDATOR_UNPAID_CACHE = 'public, max-age=15';
// currentEra - 84 .. activeEra - 1 is the payable window; an era is lost when currentEra passes oldest + 84.
const HISTORY_DEPTH = 84;
const PLANCK_PER_PDEX = 10n ** 12n;

const num = (v) => (v == null || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
// Planck (a decimal string) as a PDEX number.
function pdexOf(planck) {
    if (planck == null) return null;
    const p = BigInt(String(planck));
    return Number(p / PLANCK_PER_PDEX) + Number(p % PLANCK_PER_PDEX) / 1e12;
}

/**
 * The reader. o: { db (db.js: unpaidIndexState, getPayoutHealth, getValidatorUnpaidPages), healthFresh(row, now)
 * (lib/payout-health.js isHealthFresh), now() }. read(address) returns the answer without `bonded`.
 * fresh and reason are computed on every request from the watermark (as /api/staking-rewards reports them); only the
 * index read is kept 30 s.
 */
export function createValidatorUnpaidReader({ db, healthFresh, now = () => Date.now() }) {
    const memo = new Map();
    function pagesOf(address, wm, health) {
        const windowStart = num(wm.windowStart), targetEra = num(wm.targetEra);
        if (windowStart == null || targetEra == null || targetEra < windowStart) return { entries: [], eras: 0, pages: 0, truncated: false, summed: true, totalPlanck: '0' };
        let from = windowStart;
        // The #198 row, when fresh: no unpaid era for this validator means no query; its oldest unpaid era is the start.
        if (health && healthFresh(health, now())) {
            const v = health.validators && Object.prototype.hasOwnProperty.call(health.validators, address) ? health.validators[address] : null;
            if (!v || !num(v.u)) return { entries: [], eras: 0, pages: 0, truncated: false, summed: true, totalPlanck: '0' };
            if (num(v.o) != null) from = Math.max(from, num(v.o));
        }
        return db.getValidatorUnpaidPages(address, from, targetEra);
    }
    function read(address) {
        const t = now();
        const state = db.unpaidIndexState({ now: t });
        const wm = state.watermark;
        let health = null;
        try { health = db.getPayoutHealth(); } catch (e) { health = null; }
        const activeEra = wm && num(wm.targetEra) != null ? num(wm.targetEra) + 1 : (health ? num(health.activeEra) : null);
        const currentEra = health && num(health.currentEra) != null ? num(health.currentEra) : (wm && num(wm.windowStart) != null && num(wm.windowStart) > 0 ? num(wm.windowStart) + HISTORY_DEPTH : activeEra);
        let r = { entries: [], eras: 0, pages: 0, truncated: false, summed: true, totalPlanck: '0' };
        if (wm) {
            const key = `${wm.appliedBlock ?? ''}:${wm.indexedEra ?? ''}`;
            const hit = memo.get(address);
            if (hit && hit.key === key && t - hit.at < VALIDATOR_UNPAID_MEMO_MS) r = hit.r;
            else {
                r = pagesOf(address, wm, health);
                memo.delete(address);
                memo.set(address, { key, at: t, r });
                while (memo.size > VALIDATOR_UNPAID_MEMO_MAX) memo.delete(memo.keys().next().value);
            }
        }
        const oldestEra = r.entries.length ? r.entries[0].era : null;
        return {
            validator: address, fresh: !state.behind, reason: state.reason, activeEra, indexedEra: wm ? num(wm.indexedEra) : null,
            eras: r.eras, pages: r.pages, total: r.summed ? pdexOf(r.totalPlanck) : null, totalPlanck: r.summed ? r.totalPlanck : null,
            oldestEra, expiresInEras: oldestEra != null && currentEra != null ? oldestEra + HISTORY_DEPTH + 1 - currentEra : null,
            truncated: !!r.truncated,
            entries: r.entries.map(e => ({ era: e.era, page: e.page, stakers: e.stakers, amount: r.summed && e.amountPlanck != null ? pdexOf(e.amountPlanck) : null }))
        };
    }
    return { read };
}

/**
 * Registers the one GET. d: { parseAddress(raw) (null when invalid), read(address), bonded(address) async (true, false,
 * null), limiter (createKeyCheckLimiter of lib/validator-status-api.js), workers (a count, or a function giving it),
 * clientIp(req), serverError }.
 */
export function registerValidatorUnpaidRoute(app, d) {
    let allowed = null;   // made on the first request: the worker count is known once the cluster is set up
    app.get(VALIDATOR_UNPAID_ROUTE, async (req, res) => {
        if (!allowed) allowed = d.limiter({ perMinute: VALIDATOR_UNPAID_PER_MIN, workers: (typeof d.workers === 'function' ? d.workers() : d.workers) || 1 });
        if (!allowed(d.clientIp(req))) {
            res.set('Retry-After', '60');
            res.set('Cache-Control', 'no-store');
            return res.status(429).json({ error: 'Too many requests for unpaid payouts. Try again in a minute.' });
        }
        const address = d.parseAddress(String((req.params && req.params.address) || '').trim());
        if (!address) return res.status(400).json({ error: 'Invalid Polkadex wallet address.' });
        try {
            const body = await d.read(address);
            let bonded = null;
            try { const b = await d.bonded(address); bonded = b === true ? true : b === false ? false : null; } catch (e) { bonded = null; }
            res.set('Cache-Control', VALIDATOR_UNPAID_CACHE);
            res.json({ validator: body.validator, bonded, ...body });
        } catch (err) { d.serverError(res, err, req.path); }
    });
}
