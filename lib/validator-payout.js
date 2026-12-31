// #206 Pay out a validator's unpaid rewards from its page (cto-team/design/206-validator-payout-spec.md).
//
// The page slot (section 1), since cto-team/design/payouts-row-compact-spec.md the validator page's one compact Payouts
// row: the #198 line and this slot merged. Its states, words and markup, and a small controller that reads
// GET /api/validator/:address/unpaid-payouts once per page open (lib/validator-payout-api.js). The payout modal's
// second mode (section 3): the page-aware call (staking.payoutStakersByPage with each entry's own page), the hooks the
// existing sequence runs (lib/payout-split.js createPayoutSequence: a fresh claimed-pages read, the planner, the #192
// bonded check), the review, fee and outcome words, and the action record. Nothing here signs: script.js hands the
// part to the existing submit path (lib/tx-submit.js), one wallet prompt per part.
//
// Import-free on purpose: the chain, the split helpers, the batch builder, the escaper and the number formats arrive
// as arguments, so the tests drive every piece with stubs.

export const VP_EXPIRING_ERAS = 7;
// Copies of lib/payout-health.js (#198) for the row, kept here so this module stays import-free (a test holds them equal).
export const VP_UNPAID_SHOW = 2;
export const VP_LAG_PROMPT = 1;
export const VP_LAG_SLOW = 8;
export const VP_HELP_LINK = '/help/claiming-rewards';
export const VP_HISTORY_DEPTH = 84;
// The same words as STRINGS.S14 of lib/refresh-ui.js (a test holds them equal).
export const VP_BEHIND_TEXT = 'May be behind';
// The help paragraph of #192 (NOT_BONDED_HELP of lib/payout-split.js; a test holds them equal).
export const VP_NOT_BONDED_HELP = '/help/claiming-rewards#validator-stopped';

export const VP_TEXT = Object.freeze({
    row: 'Payouts',
    loading: 'Checking payouts',
    failed: 'Could not load this validator\'s unpaid rewards.',
    retry: 'Try again',
    indexing: 'Unpaid rewards are still being indexed. Check back in a few minutes.',
    nothing: 'Nothing waiting',
    noData: 'No data yet',
    help: 'How payouts work',
    pay: 'Pay out',
    waiting: 'waiting',
    why: 'Why',
    connect: 'Connect a wallet to pay out',
    watch: 'This account is watch only. Connect a signing wallet to pay out.',
    anyone: 'Anyone can pay; you pay only the fee',
    paidChip: 'Paid out',
    title: 'Pay out this validator\'s rewards',
    caption: 'This sends staking.payoutStakersByPage for each unpaid page listed here, oldest eras first. Many pages are paid in parts, one signature each.',
    tileEras: 'Unpaid eras',
    tileTotal: 'Paid out to stakers',
    checking: 'Checking which of these eras are still unpaid…',
    feeUnknown: 'The fee could not be estimated. Your wallet will show it.',
    paidFirst: 'These rewards were paid out a moment ago by another account. Nothing to sign.',
    alreadyClaimed: 'Another account paid these rewards first. This signature paid nothing; only the fee was charged. Open Pay out again to see what is still unpaid.',
    notStashTail: 'Nothing was paid; only the fee was charged.',
    expiredAll: 'These rewards expired before anyone paid them out; the chain no longer pays them. Nothing to sign.',
    expiredSome: 'Some of these rewards expired and the rest were paid out by another account. Nothing to sign.',
    label: 'Pay out validator rewards'
});

const plural = (n, one, many) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
const eras = (n) => plural(n, 'era', 'eras');
const pages = (n) => plural(n, 'page', 'pages');
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };

// One page of one era of one validator: the row key of the modal and of the slot's memory of paid pages.
export const validatorPayoutKey = (e) => `${Number(e.era)}:${e.validator}:${Number(e.page) || 0}`;

// One line in the amber panel. "This validator", not the name: the page header already shows it.
export const validatorPayoutNotBondedText = (e) => `This validator stopped staking, so its ${e === 1 ? '1 unpaid era' : `${e} unpaid eras`} can't be paid.`;
// Never "lost in 0 eras" or a negative count (an index a moment behind the era change): it expires this era.
export const validatorPayoutExpiringText = (x) => (x > 0 ? `Oldest lost in ${eras(x)}` : 'Oldest expires this era');
export const validatorPayoutOldestText = (o, x) => (x > 0 ? `Oldest era ${o}, lost in ${eras(x)}` : `Oldest era ${o} expires this era`);
// The route cut the list (512 pages, at an era boundary): the modal counts only what it lists; the button's title says so.
const firstPart = (n) => `Pay out lists the oldest ${n === 1 ? 'era' : eras(n)} first`;
export const validatorPayoutFirstPartText = (n) => `${firstPart(n)}; open it again for the rest.`;
export const validatorPayoutPaidText = (e) => `You paid out ${eras(e)}.`;
// The amount's title: where the rewards go (the page says it once, here and in the modal).
export const validatorPayoutAmountTitle = (name) => `Goes to ${name} and its nominators, not to you.`;
export const validatorPayoutGuide = (name) => `You pay the fee. The rewards go to ${name} and its nominators, not to you.`;
export const validatorPayoutSignedBy = (name) => `Signed by ${name}. It only pays the fee.`;
export const validatorPayoutStoppedText = (name) => `${name} stopped staking, so the chain can't pay these rewards. Nothing was sent.`;
// The same after a part of this run was paid: that part stays paid.
export const validatorPayoutStoppedLaterText = (name) => `${name} stopped staking, so the chain can't pay the rest of these rewards. What you already paid out stays paid; nothing more was sent.`;

// ---------------------------------------------------------------- the slot (spec 1.3 to 1.7)

const entriesOf = (data) => (data && Array.isArray(data.entries) ? data.entries : []);

/**
 * The slot's state, first match wins (1.3). phase: 'loading' | 'failed' | 'ready'; data: the route's answer;
 * account: walletSession.getActiveAccount() ({ address, source, status }); paid: the keys paid in this visit (they
 * leave at once and stay hidden while the index catches up, 1.6); paidEras: how many eras this visit paid.
 * Returns { state, entries, e, p, payEras, payPages, cut, total, expiresInEras, behind, paidEras }; state is one of
 * loading, failed, indexing, none, paid, not-bonded, connect, watch, pay. e and p are the summary's counts (the whole,
 * from the route); payEras and payPages what the modal lists (fewer when the route cut the list: cut is true).
 */
export function validatorPayoutView({ phase = 'ready', data = null, account = null, paid = null, paidEras = 0 } = {}) {
    const out = (state, extra = {}) => ({ state, entries: [], e: 0, p: 0, payEras: 0, payPages: 0, cut: false, total: null, oldestEra: null, expiresInEras: null, behind: false, paidEras: paidEras || 0, ...extra });
    if (phase === 'loading') return out('loading');
    if (phase === 'failed' || !data) return out('failed');
    const all = entriesOf(data);
    const hidden = paid && paid.size ? all.filter(x => paid.has(validatorPayoutKey({ ...x, validator: x.validator || data.validator }))) : [];
    const entries = (hidden.length ? all.filter(x => !hidden.includes(x)) : all).map(x => ({ validator: data.validator, era: Number(x.era), page: Number(x.page) || 0, stakers: num(x.stakers), amount: x.amount == null ? null : num(x.amount) }));
    if (data.reason === 'indexing' && !entries.length) return out('indexing');
    if (!entries.length) return out(paidEras ? 'paid' : 'none');
    // The counts are the route's (they may cover more than the 512 listed); once pages were paid here, the rest.
    const listedEras = new Set(entries.map(x => x.era));
    const e = hidden.length ? listedEras.size : (num(data.eras) ?? listedEras.size);
    const p = hidden.length ? entries.length : (num(data.pages) ?? entries.length);
    let total = data.total == null ? null : num(data.total);
    if (total != null && hidden.length) total = entries.every(x => x.amount != null) ? Math.round(entries.reduce((s, x) => s + x.amount, 0) * 1e4) / 1e4 : null;
    let x = num(data.expiresInEras);
    if (x != null && hidden.length && num(data.oldestEra) != null) x += Math.min(...entries.map(y => y.era)) - num(data.oldestEra);
    const cut = !hidden.length && data.truncated === true && listedEras.size < e;
    const extra = { entries, e, p, payEras: cut ? listedEras.size : e, payPages: cut ? entries.length : p, cut, total, oldestEra: Math.min(...listedEras), expiresInEras: x, behind: data.fresh === false && data.reason === 'behind' };
    if (data.bonded === false) return out('not-bonded', extra);
    const a = account || {};
    if (a.status !== 'connected' || !a.address) return out('connect', extra);
    if (!a.source) return out('watch', extra);
    return out('pay', extra);
}

const icon = (name) => `<i class="bx ${name}" aria-hidden="true"></i>`;
const chip = (cls, iconName, word, esc, title = '') => `<span class="ui-chip ${cls}"${title ? ` title="${esc(title)}"` : ''}>${iconName ? icon(iconName) : ''}${esc(word)}</span>`;
const quiet = (body) => `<span class="ui-quiet">${body}</span>`;

// The #198 lag chip from the page's payouts field (lib/payout-health.js payoutsView): its words, tone and icon for a
// validator with nothing waiting (spec states 3 to 5). The field's title is kept when it describes the same lag.
function lagChip(h, esc) {
    const l = h && typeof h === 'object' && h.medianLagEras != null ? num(h.medianLagEras) : null;
    const title = (state) => (h && h.state === state && h.title ? h.title : '');
    if (l == null) return chip('is-neutral', null, VP_TEXT.noData, esc, h && h.state === 'none' && h.title ? h.title : '');
    if (l <= VP_LAG_PROMPT) return chip('is-positive', 'bx-check', 'Pays within 1 era', esc, title('prompt'));
    if (l < VP_LAG_SLOW) return chip('is-neutral', 'bx-calendar', `Pays in about ${l} eras`, esc, title('steady'));
    return chip('is-wait', 'bx-time-five', `Pays in about ${l} eras`, esc, title('slow'));
}
const onTime = (h) => !!h && (h.state === 'prompt' || h.state === 'steady');

/**
 * Which row the page shows (payouts-row-compact-spec, first match wins). v: validatorPayoutView; h: the #198 field.
 * unpaid (state 1), expiring (2), quiet (3 to 5: nothing waiting), on-time (the #198 state is on time, eras are
 * unpaid and the oldest is not about to be lost: the lag chip with the amount and the action), or the slot's own
 * loading, failed, indexing, not-bonded and paid.
 */
export function validatorPayoutRowState(v, h) {
    if (!['pay', 'connect', 'watch'].includes(v.state)) return v.state === 'none' ? 'quiet' : v.state;
    const x = v.expiresInEras, soon = x != null && x <= VP_EXPIRING_ERAS;
    if (v.e >= VP_UNPAID_SHOW && soon) return 'expiring';
    if (!soon && onTime(h)) return 'on-time';
    return 'unpaid';
}

/**
 * The row's markup for a view. o: { esc, pdex, name, returnTo, health (the page's #198 field), review ({ state, label,
 * chipHtml } while a multisig review opened here is open ('open') or waits for signers ('awaiting')) }. Line 1 (.payouts-row):
 * Payouts, one status chip, the amount, the action; line 2 (.payouts-row-sub, quiet): short facts and the help icon.
 * Classes only: no inline style; the one control is violet (validate-secondary); the pink primary of the flow is the
 * modal's Sign and pay out.
 */
export function validatorPayoutSlotHtml(v, { esc, pdex, name, returnTo = '', health = null, review = null } = {}) {
    const n = String(name == null ? '' : name);
    const help = `<a href="${VP_HELP_LINK}" class="item-link" data-spa-link="true" aria-label="${esc(VP_TEXT.help)}">${icon('bx-info-circle')}</a>`;
    const actions = (body) => `<span class="validator-payout-actions">${body}</span>`;
    const row = (parts, sub = '') => `<div class="payouts-row"><strong>${esc(VP_TEXT.row)}</strong> ${parts.filter(Boolean).join(' ')}</div>`
        + (sub ? `\n<p class="ui-caption ui-quiet payouts-row-sub">${esc(sub)} ${help}</p>` : '');
    const state = validatorPayoutRowState(v, health);
    switch (state) {
        case 'loading': return row([quiet(esc(VP_TEXT.loading))]);
        case 'failed': return row([quiet(esc(VP_TEXT.failed)), actions(`<button type="button" class="validate-text-btn" data-vp-action="retry">${esc(VP_TEXT.retry)}</button>`)]);
        case 'indexing': return row([quiet(esc(VP_TEXT.indexing))]);
        case 'paid': return row([chip('is-positive', 'bx-check', VP_TEXT.paidChip, esc)], validatorPayoutPaidText(v.paidEras));
        case 'not-bonded':
            return `<div class="ui-panel is-warn">${icon('bx-time-five')}<div class="ui-panel-body"><p>${esc(validatorPayoutNotBondedText(v.e))} `
                + `<a href="${VP_NOT_BONDED_HELP}" class="item-link" data-spa-link="true">${esc(VP_TEXT.why)}</a></p></div></div>`;
        case 'quiet': return row([lagChip(health, esc), quiet(esc(VP_TEXT.nothing)), help]);
        default: break;
    }
    const behind = v.behind ? VP_BEHIND_TEXT : '';
    let status;
    if (state === 'on-time') status = lagChip(health, esc);
    else if (state === 'expiring') status = chip('is-wait', 'bx-error', validatorPayoutExpiringText(v.expiresInEras), esc, behind);
    else status = chip('is-wait', 'bx-time-five', `${eras(v.e)} unpaid`, esc, behind);
    const amount = v.total == null || v.cut ? ''
        : `<span title="${esc(validatorPayoutAmountTitle(n))}"><strong>${esc(pdex(v.total))} PDEX</strong> ${esc(VP_TEXT.waiting)}</span>`;
    // Watch only has no control: its sentence goes on line 2.
    let action = '';
    if (v.state === 'connect') action = `<a href="/wallet?returnTo=${encodeURIComponent(returnTo)}" class="validate-secondary" data-spa-link="true">${esc(VP_TEXT.connect)}</a>`;
    else if (v.state === 'pay' && review && review.state === 'open') action = `<button type="button" id="validator-payout-btn" class="validate-secondary" data-vp-action="pay" disabled aria-busy="true">${esc(review.label)}</button>`;
    else if (v.state === 'pay') action = `<button type="button" id="validator-payout-btn" class="validate-secondary" data-vp-action="pay"${v.cut ? ` title="${esc(validatorPayoutFirstPartText(v.payEras))}"` : ''}>${esc(VP_TEXT.pay)}</button>`;
    // An on time validator has no facts on line 2, only what must be seen: a cut list, watch only, a late index.
    let first = '';
    if (state === 'expiring') first = `${eras(v.e)} unpaid`;
    else if (state === 'unpaid' && v.oldestEra != null && v.expiresInEras != null) first = validatorPayoutOldestText(v.oldestEra, v.expiresInEras);
    const sub = [
        first,
        v.cut ? firstPart(v.payEras) : (state === 'on-time' ? '' : VP_TEXT.anyone),
        v.state === 'watch' ? VP_TEXT.watch : '',
        behind
    ].filter(Boolean).join(' · ');
    const waiting = v.state === 'pay' && review && review.state === 'awaiting' ? review.chipHtml : '';
    return row([status, amount, sub ? '' : help, waiting, action && actions(action)], sub);
}

/**
 * The slot controller. d: { el() the #validator-payout-action element, validator, name, returnTo, esc, pdex, health (the
 * page's #198 payouts field, for the row's chip when nothing is waiting), review(keys) optional (a multisig review
 * opened from this row, see validatorPayoutSlotHtml; keys: what the row would pay),
 * read(address) the route (a promise), account() the connected account, open(view) the modal, same(a, b) optional
 * address equality (default: equal strings) }.
 * load(): one read (the page open, Try again, after a payout's block); paint(): the account changed, no read;
 * paid(part): those pages leave at once and the route is read again; nothingLeft(): another account paid them first;
 * dispose(): the page is gone (the router left it): a read still in flight paints nothing.
 * refresh({ health }): the live refresh (createValidatorPayoutRefresh below): a quiet re-read of the route, and of the
 * page's #198 field through d.readHealth(address) when `health` is asked or the route's answer changed; the row is
 * repainted in place only when its markup changed, never with a loading state, never while d.busy() (the payout modal
 * open or a payout in flight: nothing is read then). It resolves { ok, painted, error, disposed }: a failed read keeps
 * the row as it is and reports the error (status and retryAfter) for the backoff.
 * The slot is tied to its page: an answer for another validator is dropped, and it never paints into a slot whose
 * data-validator names another validator (the page of B, opened before A's read returned).
 */
export function createValidatorPayoutSlot(d) {
    let phase = 'loading', data = null, gen = 0, paidEras = 0, disposed = false, health = d.health, lastHtml = null;
    const paid = new Set(), paidEraSet = new Set();
    const same = (a, b) => (typeof d.same === 'function' ? !!d.same(a, b) : String(a) === String(b));
    const mine = (r) => !disposed && !(r && r.validator != null && !same(r.validator, d.validator));
    const busy = () => { try { return typeof d.busy === 'function' && !!d.busy(); } catch (e) { return true; } };
    const view = () => validatorPayoutView({ phase, data, account: d.account(), paid, paidEras });
    const markup = () => { const v = view(); return validatorPayoutSlotHtml(v, { esc: d.esc, pdex: d.pdex, name: d.name, returnTo: d.returnTo, health,
        review: typeof d.review === 'function' && v.state === 'pay' ? d.review(v.entries.map(e => validatorPayoutKey({ ...e, validator: e.validator || d.validator }))) : null }); };
    // The read starts now (one request per load), its answer arrives later.
    const readNow = () => { try { return Promise.resolve(d.read(d.validator)); } catch (e) { return Promise.reject(e); } };
    function paint() {
        if (disposed) return;
        const el = d.el();
        if (!el) return;
        const on = el.getAttribute ? el.getAttribute('data-validator') : null;
        if (on && !same(on, d.validator)) return;
        lastHtml = markup();
        // A repaint replaces the Pay out button: keyboard focus moves to the new one if the old one had it.
        const active = el.ownerDocument ? el.ownerDocument.activeElement : null;
        const hadFocus = !!active && el.contains(active) && active.getAttribute('data-vp-action') === 'pay';
        el.innerHTML = lastHtml;
        if (hadFocus) {
            const next = el.querySelector('[data-vp-action="pay"]');
            if (next) next.focus({ preventScroll: true });
        }
        el.onclick = (ev) => {
            const t = ev.target && ev.target.closest ? ev.target.closest('[data-vp-action]') : null;
            if (!t) return;
            const act = t.getAttribute('data-vp-action');
            if (disposed) return;
            if (act === 'retry') load();
            else if (act === 'pay') {
                const now = view();
                if (now.state !== 'pay') return paint();
                d.open({ validator: d.validator, name: d.name, eras: now.payEras, pages: now.payPages, total: now.total, entries: now.entries,
                    paid: (part) => api.paid(part), nothingLeft: () => api.nothingLeft() });
            }
        };
    }
    function load() {
        if (disposed) return Promise.resolve();
        const g = ++gen;
        phase = 'loading';
        paint();
        return readNow().then(
            (r) => { if (g !== gen || !mine(r)) return; data = r; phase = 'ready'; paint(); },
            () => { if (g !== gen || disposed) return; phase = 'failed'; paint(); });
    }
    // The same answer twice is the same row: compared as data, so a refresh that changed nothing paints nothing.
    const sameData = (a, b) => JSON.stringify(a == null ? null : a) === JSON.stringify(b == null ? null : b);
    function refresh({ health: wantHealth = false } = {}) {
        if (disposed) return Promise.resolve({ ok: true, painted: false, disposed: true });
        if (phase === 'loading' || busy()) return Promise.resolve({ ok: true, painted: false, skipped: true });
        const g = gen;
        const stale = () => g !== gen || disposed || busy();
        return readNow().then(async (r) => {
            if (stale() || !mine(r)) return { ok: true, painted: false, skipped: true, disposed };
            let h = health, error = null;
            if (typeof d.readHealth === 'function' && (wantHealth || phase !== 'ready' || !sameData(r, data))) {
                try { const x = await d.readHealth(d.validator); if (x && typeof x === 'object') h = x; } catch (e) { error = e; }
                if (stale()) return { ok: true, painted: false, skipped: true, disposed };
            }
            data = r; phase = 'ready'; health = h;
            const changed = markup() !== lastHtml;
            if (changed) paint();
            return { ok: !error, painted: changed, error };
        }, (error) => ({ ok: false, painted: false, error }));
    }
    const api = {
        load, paint, view, refresh,
        dispose() { disposed = true; gen++; },
        paid(part) {
            for (const e of part || []) { paid.add(validatorPayoutKey({ ...e, validator: e.validator || d.validator })); paidEraSet.add(Number(e.era)); }
            paidEras = paidEraSet.size;
            phase = 'ready';
            paint();
            if (disposed) return Promise.resolve();
            // The route again after the block (1.1); its answer keeps the paid pages hidden while the index catches up.
            const g = ++gen;
            return readNow().then((r) => { if (g === gen && mine(r)) { data = r; paint(); } }, () => {});
        },
        nothingLeft() {
            for (const e of entriesOf(data)) paid.add(validatorPayoutKey({ ...e, validator: e.validator || d.validator }));
            phase = 'ready';
            paint();
        }
    };
    return api;
}

/**
 * The live refresh of the row: while the validator page is open and the tab is visible, refresh() (the slot's) runs
 * every `every` ms, the first one cadence after start (the page open read is the slot's own load). It is a chain of
 * timeouts, never an interval, so it can wait longer: after a failure the wait doubles from twice the cadence up to
 * maxBackoff, and a 429's Retry-After (seconds) is always waited out; a success goes back to the cadence. Hidden: the
 * clock stops at its next tick and the visibility event starts it again, at the time it was due and never sooner. One
 * read at a time. refresh is asked for the #198 field (health: true) once healthEvery has passed since the last time.
 * A refresh that answers disposed (the slot is gone) stops the clock. The cadences come from lib/payout-health.js
 * through script.js; this module stays import-free.
 * o: { refresh(o) a promise of { ok, error, disposed }, every, healthEvery, maxBackoff, visible(), watchVisibility(cb)
 * returning an unsubscribe, setTimer, clearTimer, now }. Returns { start, stop }.
 */
export function createValidatorPayoutRefresh(o) {
    const every = Math.max(1, Number(o.every) || 0);
    const cap = Math.max(every, Number(o.maxBackoff) || 0);
    const healthEvery = o.healthEvery == null ? null : Number(o.healthEvery);
    const now = o.now || (() => Date.now());
    const visible = () => { try { return o.visible ? !!o.visible() : true; } catch (e) { return true; } };
    const setTimer = o.setTimer || ((f, ms) => setTimeout(f, ms));
    const clearTimer = o.clearTimer || ((t) => clearTimeout(t));
    let timer = null, due = null, running = false, stopped = true, fails = 0, lastHealth = null, unwatch = null;
    const retryAfterMs = (e) => {
        const s = e && e.retryAfter != null ? Number(String(e.retryAfter).trim()) : NaN;
        return Number.isFinite(s) && s >= 0 ? s * 1000 : null;
    };
    function schedule(ms) {
        if (stopped) return;
        if (timer != null) clearTimer(timer);
        const wait = Math.max(0, ms);
        due = now() + wait;
        timer = setTimer(tick, wait);
    }
    async function tick() {
        timer = null;
        if (stopped || running) return;
        if (!visible()) return;   // paused: the visibility event starts the clock again
        running = true;
        const askHealth = healthEvery != null && now() - lastHealth >= healthEvery;
        let r;
        try { r = await o.refresh({ health: askHealth }); } catch (e) { r = { ok: false, error: e }; }
        running = false;
        if (stopped) return;
        if (r && r.disposed) { stop(); return; }
        if (r && r.ok === false) {
            fails++;
            let wait = Math.min(cap, every * 2 ** fails);
            const ra = retryAfterMs(r.error);
            if (ra != null) wait = Math.max(wait, ra);
            schedule(wait);
            return;
        }
        fails = 0;
        if (askHealth && !(r && r.skipped)) lastHealth = now();   // a skipped tick read nothing: the read stays due
        schedule(every);
    }
    function onVisibility() {
        if (stopped || running || timer != null || !visible()) return;
        schedule(due == null ? every : due - now());
    }
    function stop() {
        stopped = true;
        if (timer != null) { clearTimer(timer); timer = null; }
        if (unwatch) { try { unwatch(); } catch (e) { /* gone */ } unwatch = null; }
    }
    return {
        start() {
            if (!stopped) return;
            stopped = false;
            fails = 0;
            lastHealth = now();
            if (typeof o.watchVisibility === 'function') unwatch = o.watchVisibility(onVisibility);
            schedule(every);
        },
        stop
    };
}

// ---------------------------------------------------------------- the modal (spec 3)

// staking.payoutStakersByPage(validator, era, page) with the entry's own page; on a runtime without it,
// staking.payoutStakers(validator, era), where the page is always 0.
export function validatorPayoutCall(api, e) {
    const s = (api && api.tx && api.tx.staking) || {};
    if (s.payoutStakersByPage) return s.payoutStakersByPage(e.validator, e.era, Number(e.page) || 0);
    if (s.payoutStakers) return s.payoutStakers(e.validator, e.era);
    throw new Error('staking.payoutStakersByPage is not available on this runtime.');
}

/**
 * The hooks of createPayoutSequence in validator mode. o: { api() the chain, signer, listed() the entries the modal
 * lists (F2), split: { unpaidNow, planPayoutPart, payoutLimits, payoutBonded } (lib/payout-split.js), batch(api,
 * calls) (script.js batchTx, forceBatch first), max (a ceiling on the calls of a part) }.
 * The weigher asks paymentInfo of the signer once per batch the planner builds, which gives the weight the planner
 * needs and the chain's partialFee for that batch: feeOf(part) is the fee of the part under review, null when that
 * batch was never measured. dropped() says, for the last fresh read, how many listed pages it dropped because their
 * era expired (older than currentEra - historyDepth, the rule of unpaidNow) and how many were listed: an expired era
 * is never described as paid by another account.
 */
export function validatorPayoutHooks({ api, signer, listed, split, batch, max = 30 }) {
    let left = [];
    let fees = new Map();
    let dropped = { expired: 0, listed: 0 };
    const sizes = new WeakMap();
    const chain = () => { const a = api(); if (!a) throw new Error('The blockchain connection is not ready yet.'); return a; };
    const build = (a, list) => { const tx = batch(a, list.map(e => validatorPayoutCall(a, e))); if (tx && typeof tx === 'object') sizes.set(tx, list.length); return tx; };
    return {
        build,
        left: () => left,
        feeOf: (part) => (part && fees.has(part.length) ? fees.get(part.length) : null),
        dropped: () => ({ ...dropped }),
        recompute: async () => {
            const a = chain(), list = listed();
            dropped = { expired: 0, listed: list.length };
            left = await split.unpaidNow(a, list);
            dropped = { expired: await expiredCount(a, list), listed: list.length };
            return left;
        },
        plan: async (entries) => {
            const a = chain();
            fees = new Map();
            return split.planPayoutPart({ entries, limits: split.payoutLimits(a.consts), max,
                build: (list) => build(a, list),
                weigh: async (tx) => {
                    const info = await tx.paymentInfo(signer);
                    if (info && info.partialFee != null && sizes.has(tx)) fees.set(sizes.get(tx), info.partialFee);
                    return info.weight;
                } });
        },
        bonded: (entries) => split.payoutBonded(chain(), entries)
    };
}

// How many of `list` are in eras the chain no longer pays (the filter of unpaidNow); 0 when that cannot be read.
const codecNum = (v) => {
    let x = v;
    if (x != null && typeof x === 'object' && 'isSome' in x && typeof x.unwrap === 'function') x = x.isSome ? x.unwrap() : null;
    else if (x != null && typeof x === 'object' && x.isNone === true) x = null;
    if (x == null) return null;
    const n = Number(typeof x.toString === 'function' ? x.toString() : x);
    return Number.isFinite(n) ? n : null;
};
async function expiredCount(api, list) {
    try {
        const depth = api && api.consts && api.consts.staking ? codecNum(api.consts.staking.historyDepth) : null;
        const q = api && api.query && api.query.staking;
        if (depth == null || !q || !q.currentEra) return 0;
        const now = codecNum(await q.currentEra());
        return now == null ? 0 : list.filter(e => Number(e.era) < now - depth).length;
    } catch (e) { return 0; }
}

// The action record's params (3.7): `pairs` lists an (era, validator) only when every unpaid page of that era is in
// this part, so a signer who also nominates this validator never sees its reward marked paid while its page is not.
export function validatorPayoutParams({ part, left = [], signer }) {
    const inPart = new Set((part || []).map(validatorPayoutKey));
    const eraList = Array.from(new Set((part || []).map(e => Number(e.era)))).sort((a, b) => a - b);
    const pairs = [];
    for (const era of eraList) {
        const ofEra = (left.length ? left : part).filter(e => Number(e.era) === era);
        if (ofEra.every(e => inPart.has(validatorPayoutKey(e)))) pairs.push({ era, validator: (part.find(e => Number(e.era) === era) || {}).validator });
    }
    const listed = new Set((left || []).map(validatorPayoutKey));
    const remaining = Array.from(listed).filter(x => !inPart.has(x)).length;
    return { k: (part || []).length, remaining, account: signer, pairs };
}

// "Pay out part 1 of 2. This signature pays out 5 pages: eras 1291 to 1294."
export function validatorPayoutReview(v) {
    const part = (v && v.part) || [];
    const list = Array.from(new Set(part.map(e => Number(e.era)))).sort((a, b) => a - b);
    const run = list.length > 1 && list[list.length - 1] - list[0] === list.length - 1;
    const which = list.length === 1 ? `era ${list[0]}` : run ? `eras ${list[0]} to ${list[list.length - 1]}` : `eras ${list.join(', ')}`;
    return (v.total > 1 ? `Pay out part ${v.index} of ${v.total}. ` : '') + `This signature pays out ${pages(part.length)}: ${which}.`;
}
export const validatorPayoutLabel = (v) => VP_TEXT.label + (v && v.total > 1 ? ` (part ${v.index} of ${v.total})` : '');

// The fee in planck (a bigint, a string or a codec), rounded up to 4 decimals with the trailing zeros dropped.
export function validatorPayoutFeeText(planck) {
    let p = null;
    try { p = planck == null ? null : BigInt(String(planck.toString())); } catch (e) { p = null; }
    if (p == null || p < 0n) return VP_TEXT.feeUnknown;
    const unit = 10n ** 8n;
    const tenThousandths = (p + unit - 1n) / unit;
    const whole = tenThousandths / 10000n, frac = (tenThousandths % 10000n).toString().padStart(4, '0').replace(/0+$/, '');
    return `Estimated network fee for this signature: ${whole}${frac ? '.' + frac : ''} PDEX.`;
}

// What a failed signature in the block means here (3.5): null keeps the existing stopped words.
export function validatorPayoutFailText(model) {
    const key = model && model.key;
    if (key === 'staking.AlreadyClaimed') return VP_TEXT.alreadyClaimed;
    if (key === 'staking.NotStash') return `${String(model.text || '').trim()} ${VP_TEXT.notStashTail}`.trim();
    return null;
}

/**
 * What the modal shows for a sequence view (3.3 to 3.6). o: { name, failText, expired, listed } (expired and listed:
 * the hooks' dropped()). Returns { text, state ('note' or 'error'), disable (true, false, or null to leave the
 * button), close, nothingLeft }.
 */
export function validatorPayoutNote(v, { name = '', failText = null, expired = 0, listed = 0 } = {}) {
    const r = (text, state, disable, extra = {}) => ({ text, state, disable, close: false, nothingLeft: false, ...extra });
    const gone = v && v.gone && v.gone.length;
    // A validator that stopped staking after a part of this run was paid: that part stays paid.
    const stoppedText = () => (v && v.paid ? validatorPayoutStoppedLaterText(name) : validatorPayoutStoppedText(name));
    switch (v && v.phase) {
        case 'checking': return r(VP_TEXT.checking, 'note', true);
        case 'review': return r(validatorPayoutReview(v), 'note', false);
        case 'signing': return r(validatorPayoutReview(v), 'note', null);
        case 'refused': return r(gone ? stoppedText() : v.message, 'error', true);
        case 'stopped':
            if (failText) return r(failText, 'error', null);
            return r(gone ? stoppedText() : v.message, v.neutral && !gone ? 'note' : 'error', !!gone);   // a click checks again
        case 'finished':
            if (v.paid && !gone) return r('', 'note', true, { close: true });
            if (gone) return r(stoppedText(), 'error', true);
            if (!v.paid && expired > 0) return r(listed > 0 && expired >= listed ? VP_TEXT.expiredAll : VP_TEXT.expiredSome, 'note', true);
            if (!v.paid) return r(VP_TEXT.paidFirst, 'note', true, { nothingLeft: true });
            return r(v.message, 'note', true);
        default: return null;
    }
}

// One row per page: Era, page i of n (when the era lists more than one), stakers, amount.
export function validatorPayoutRowsHtml(entries, { esc, pdex }) {
    const per = new Map();
    for (const e of entries || []) per.set(Number(e.era), (per.get(Number(e.era)) || 0) + 1);
    return (entries || []).map((e) => {
        const n = per.get(Number(e.era));
        const pg = n > 1 ? ` <span class="payout-era">page ${(Number(e.page) || 0) + 1} of ${n}</span>` : '';
        const st = e.stakers == null ? '' : ` <span class="payout-era">${esc(plural(Number(e.stakers), 'staker', 'stakers'))}</span>`;
        return `<div class="payout-entry" data-key="${esc(validatorPayoutKey(e))}"><div><span class="payout-era">Era ${Number(e.era)}</span>${pg}${st}</div>\n`
            + `<div class="payout-amt">${e.amount == null ? '--' : esc(pdex(e.amount)) + ' PDEX'}</div></div>`;
    }).join('');
}

// The modal's two modes (3.1). Validator mode sets its texts on open; the own mode puts back what index.html had,
// byte for byte, and removes what validator mode added. The originals are taken the first time either runs.
const ORIGINALS = new WeakMap();
const VP_IDS = ['payout-vp-guide', 'payout-vp-signer', 'payout-vp-fee'];
export function setPayoutModalMode(doc, mode, { name = '', signer = '', esc = (s) => String(s) } = {}) {
    const modal = doc && doc.getElementById('payout-modal');
    if (!modal) return;
    const h3 = modal.querySelector('h3'), cap = modal.querySelector('.ui-section-caption');
    const tiles = Array.from(modal.querySelectorAll('.payout-summary span'));
    if (!ORIGINALS.has(modal)) ORIGINALS.set(modal, { h3: h3 ? h3.innerHTML : null, cap: cap ? cap.innerHTML : null, capClass: cap ? cap.className : null, tiles: tiles.map(t => t.textContent) });
    const o = ORIGINALS.get(modal);
    for (const id of VP_IDS) { const el = modal.querySelector('#' + id); if (el) el.remove(); }
    if (mode !== 'validator') {
        if (h3 && o.h3 != null && h3.innerHTML !== o.h3) h3.innerHTML = o.h3;
        if (cap && o.cap != null) { if (cap.innerHTML !== o.cap) cap.innerHTML = o.cap; if (cap.className !== o.capClass) cap.className = o.capClass; }
        tiles.forEach((t, i) => { if (o.tiles[i] != null && t.textContent !== o.tiles[i]) t.textContent = o.tiles[i]; });
        return;
    }
    const behind = modal.querySelector('#payout-behind-line');   // the own list's "may be behind" line (S15)
    if (behind) behind.remove();
    if (h3) {
        const help = h3.querySelector('a.help-inline-icon');
        h3.innerHTML = esc(VP_TEXT.title) + ' ' + (help ? help.outerHTML : '');
        h3.insertAdjacentHTML('afterend', `<div id="payout-vp-guide" class="ui-panel is-info">${icon('bx-info-circle')}<div class="ui-panel-body"><p>${esc(validatorPayoutGuide(name))}</p></div></div>`);
    }
    if (cap) { cap.textContent = VP_TEXT.caption; cap.className = (o.capClass || 'ui-section-caption') + ' ui-quiet'; }
    if (tiles[0]) tiles[0].textContent = VP_TEXT.tileEras;
    if (tiles[1]) tiles[1].textContent = VP_TEXT.tileTotal;
    const btn = modal.querySelector('#submit-payout-tx-btn');
    if (btn) btn.insertAdjacentHTML('beforebegin', `<p id="payout-vp-signer" class="ui-caption">${esc(validatorPayoutSignedBy(signer))}</p><p id="payout-vp-fee" class="ui-caption"></p>`);
}
