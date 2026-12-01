// The countdown words (CEO request 2026-11-29: "Can you add a countdown timer for it?" and "add the timer for other types
// of locks also"; designer spec cto-team/plans/2026-11-29-unstaking-countdown.md, sections 2 and 12). Import-free, no
// DOM, no clock of its own: `now` is always passed in. The only place that turns an eta into words; every CD and CL
// string lives here. Tested in test/countdown-text.test.js.
//
// A countdown is display only. It never decides anything: no button, chip role or green state follows from it, and
// nothing is read when it reaches zero (spec section 3). At zero it says it is waiting (CD-04, CL-04); the chain flips
// the row on the next read.
//
// cd = { eta, basis, form, amount?, era?, eraMs?, extra?, vars? }   (vars: the model's extra words, { extra } on a D8 row)
//   eta    ms since epoch, or null (no countdown: CD-06)
//   basis  'start' (an era start is known: minutes), 'eras' (coarse, eras from the read: days only, CD-03 in the last
//          era), 'blocks' (a block end at the runtime's block time: days only from 7 days)
//   form   which sentence: line, part, total, short, next, chip (unstaking); left, earliest, ends, election (section 12);
//          announce (package 2, proxy announcements)

export const CD_COPY = Object.freeze({
    'CD-01': 'Ready in about {left}',
    'CD-03': 'Ready within about a day',
    'CD-04': 'Any moment now: waiting for the next era',
    'CD-05': 'Any moment now',
    'CD-06': 'Ready when the chain reaches era {era}',
    'CD-10': 'You can withdraw it here in about {left} ({date}).',
    'CD-11': '{amount} PDEX in about {left} ({date})',
    'CD-12': 'All {amount} PDEX: in about {left} ({date}).',
    'CD-13': 'You can withdraw it here any moment now: waiting for the next era. Use Reload this section to check.',
    'CD-14': '{amount} PDEX any moment now',
    'CD-15': '{amount} PDEX ready when the chain reaches era {era}',
    'CD-16': 'All {amount} PDEX: any moment now, waiting for the next era.',
    'CD-20': 'Unstaking: {amount} PDEX.',
    'CD-21': '{x} PDEX unlocking, next {next}',
    'CD-30': '{amount} PDEX finished unstaking and is ready to withdraw.',
    'CL-01': 'About {left} left ({date}).',
    'CL-02': 'About {left} left at the earliest ({date}): a winning vote with conviction stays locked longer.',
    'CL-03': 'It ends in about {left} ({date}).',
    'CL-04': 'Any moment now: waiting for the chain. Use Reload this section to check.',
    'CL-05': ' If your side wins, your vote then stays locked about {days} more.',
    'CL-06': ' If your side wins, your vote then stays locked for its conviction period.',
    'CL-07': 'It is due to end any moment now: waiting for the chain.',
    'CL-30': 'The next council election is in about {left} ({date}).',
    'CL-31': 'The council election is due any moment now: waiting for the chain.',
    'CL-40': 'The next announced call can be executed in about {left} ({date}).',
    'CL-41': 'An announced call can be executed any moment now: waiting for the chain.',
    'CL-42': '{n} announced {calls} can be executed now from a wallet app.',
    'CL-50': 'No end date: it stays for as long as your vote stands, also across elections.',
    'CL-60': 'Voted PDEX can now be unlocked.'
});

const MIN = 60000, DAY = 86400000;
const fill = (t, vars = {}) => String(t).replace(/\{([^{}]+)\}/g, (m, k) => (vars[k] == null ? m : String(vars[k])));
const unit = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const utcDay = (ms) => (ms != null && Number.isFinite(Number(ms)) ? new Date(Number(ms)).toISOString().slice(0, 10) : null);
const num = (x) => (x == null || x === '' ? null : (Number.isFinite(Number(x)) ? Number(x) : null));

// Minutes rounded up, so the words never say 0 and never reach zero early; never seconds.
function fine(left) {
    const m = Math.ceil(left / MIN);
    if (m < 60) return unit(m, 'minute', 'minutes');
    if (m < 1440) {
        const h = Math.floor(m / 60), r = m % 60;
        return r ? `${unit(h, 'hour', 'hours')} ${unit(r, 'minute', 'minutes')}` : unit(h, 'hour', 'hours');
    }
    const hrs = Math.ceil(m / 60), d = Math.floor(hrs / 24), r = hrs % 24;
    return r ? `${unit(d, 'day', 'days')} ${unit(r, 'hour', 'hours')}` : unit(d, 'day', 'days');
}

// The {left} words for `left` ms, or null at zero or below (the waiting state).
export function leftText(left, basis = 'start') {
    const l = Number(left);
    if (!Number.isFinite(l) || l <= 0) return null;
    if (basis === 'eras' || (basis === 'blocks' && l >= 7 * DAY)) return unit(Math.ceil(l / DAY), 'day', 'days');
    return fine(l);
}

// 'none' (no eta), 'wait' (zero reached), 'day' (coarse basis, last era) or 'left'.
function stateOf(cd, now) {
    const eta = num(cd.eta);
    if (eta == null) return { s: 'none' };
    const left = eta - Number(now);
    if (left <= 0) return { s: 'wait' };
    const eraMs = num(cd.eraMs);
    if (cd.basis === 'eras' && eraMs != null && eraMs > 0 && left <= eraMs) return { s: 'day', date: utcDay(eta) };
    return { s: 'left', left: leftText(left, cd.basis || 'start'), date: utcDay(eta) };
}
const lower = (t) => t.charAt(0).toLowerCase() + t.slice(1);
const C = CD_COPY;

// The sentence for one countdown at `now`.
export function countdownText(cd, now) {
    const c = cd && cd.vars ? { ...cd.vars, ...cd } : cd || {};
    const st = stateOf(c, now);
    const amount = c.amount == null ? '' : String(c.amount);
    const v = { left: st.left, date: st.date, amount, era: c.era };
    const short = () => (st.s === 'none' ? fill(C['CD-06'], v) : st.s === 'wait' ? C['CD-04']
        : st.s === 'day' ? `${C['CD-03']} (${st.date})` : `${fill(C['CD-01'], v)} (${st.date})`);
    switch (c.form) {
    case 'line':
        if (st.s === 'none') return `${fill(C['CD-06'], v)}.`;
        if (st.s === 'wait') return C['CD-13'];
        if (st.s === 'day') return `You can withdraw it here within about a day (${st.date}).`;
        return fill(C['CD-10'], v);
    case 'part':
        if (st.s === 'none') return fill(C['CD-15'], v);
        if (st.s === 'wait') return fill(C['CD-14'], v);
        if (st.s === 'day') return `${amount} PDEX within about a day (${st.date})`;
        return fill(C['CD-11'], v);
    case 'total':
        if (st.s === 'wait') return fill(C['CD-16'], v);
        if (st.s === 'day') return `All ${amount} PDEX: within about a day (${st.date}).`;
        return fill(C['CD-12'], v);
    case 'next': return fill(C['CD-21'], { x: amount, next: lower(short()) });
    case 'chip': return st.s === 'wait' ? C['CD-05'] : `Until about ${st.date}`;
    case 'left': return st.s === 'wait' ? C['CL-04'] : fill(C['CL-01'], v);
    case 'earliest': return st.s === 'wait' ? C['CL-04'] : fill(C['CL-02'], v);
    case 'ends': {
        const x = c.extra == null || c.extra === '' ? '' : c.extra === '?' ? C['CL-06'] : fill(C['CL-05'], { days: unit(Number(c.extra), 'day', 'days') });
        return (st.s === 'wait' ? C['CL-07'] : fill(C['CL-03'], v)) + x;
    }
    case 'election': return st.s === 'wait' ? C['CL-31'] : fill(C['CL-30'], v);
    case 'announce': return st.s === 'wait' ? C['CL-41'] : fill(C['CL-40'], v);
    default: return (amount ? `${amount} PDEX: ` : '') + short();
    }
}

// True when the countdown has reached zero (its words are the waiting state).
export const isWaiting = (cd, now) => stateOf(cd || {}, now).s === 'wait';

// The total line (section 2.6): two or more pending chunks whose etas differ give the last one, with the sum of all.
export function totalOf(pending) {
    const list = (pending || []).filter(p => num(p.eta) != null);
    if (list.length < 2 || list.length !== (pending || []).length) return null;
    const etas = list.map(p => Number(p.eta));
    if (etas.every(e => e === etas[0])) return null;
    const last = list.reduce((a, p) => (Number(p.eta) > Number(a.eta) ? p : a), list[0]);
    let sum = 0n;
    for (const p of list) { try { sum += BigInt(String(p.value)); } catch (_) { /* not an amount */ } }
    return { value: sum.toString(), eta: Number(last.eta), basis: last.basis || 'start' };
}

// The markup contract (section 4): the countdown's text in its own element, with what the tick needs to write it
// again. No eta: plain text, no data-cd-eta (never ticked). Every attribute is escaped here (the module imports nothing).
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export function cdHtml(cd, now, { tag = 'span', cls = '', attrs = '' } = {}) {
    const c = cd && cd.vars ? { ...cd.vars, ...cd } : cd || {};
    const text = countdownText(c, now);
    const k = `cd-text${cls ? ` ${cls}` : ''}`;
    if (num(c.eta) == null) return `<${tag} class="${esc(k)}"${attrs}>${esc(text)}</${tag}>`;
    const data = [['eta', Number(c.eta)], ['basis', c.basis || 'start'], ['form', c.form || 'short'], ['amount', c.amount], ['era', c.era], ['erams', c.eraMs], ['extra', c.extra]]
        .filter(([, x]) => x != null && x !== '').map(([n, x]) => ` data-cd-${n}="${esc(x)}"`).join('');
    return `<${tag} class="${esc(k)}"${data}${attrs}>${esc(text)}</${tag}>`;
}
// A countdown back from its element's attributes; get(name) reads one.
export function readCd(get) {
    const g = (n) => { const v = get(`data-cd-${n}`); return v == null || v === '' ? null : v; };
    return { eta: num(g('eta')), basis: g('basis'), form: g('form'), amount: g('amount'), era: g('era'), eraMs: num(g('erams')), extra: g('extra') };
}

// The CD-20 list (Unstake popup, manage panel, a stash row): an optional head, one line per pending chunk, then the
// total when the etas differ. pending: [{ value, era, eta, basis }]; fig(planck) gives the figure; eraMs for the
// coarse basis. Each line is a block of its own.
export function chunkListHtml(pending, { now, fig = (v) => String(v), eraMs = null, head = false, aria = '' } = {}) {
    const list = pending || [];
    if (!list.length) return '';
    let sum = 0n;
    for (const p of list) { try { sum += BigInt(String(p.value)); } catch (_) { /* not an amount */ } }
    const block = (inner) => `<span class="cd-block">${inner}</span>`;
    const lines = list.map(p => block(cdHtml({ eta: p.eta, basis: p.basis || (p.eta == null ? null : 'start'), form: 'short', amount: fig(p.value), era: p.era, eraMs }, now, { attrs: aria })));
    const t = totalOf(list);
    if (t) lines.push(block(cdHtml({ ...t, form: 'total', amount: fig(t.value), eraMs }, now, { attrs: aria })));
    return (head ? block(esc(fill(C['CD-20'], { amount: fig(sum.toString()) }))) : '') + lines.join('');
}

// ── the live clock (spec section 13, package 3) ──
// A second, visual reading of an eta already on the page: it adds no sentence change, no read, no button and no state.
// The clock element is aria-hidden as a whole; the words for a screen reader are the minute-level sentence beside it.
// The CK strings: unit letters and words, the compact clock's first word, and the full clock's head and captions.
export const CK_COPY = Object.freeze({
    'CK-01': Object.freeze({ d: 'd', h: 'h', m: 'm', s: 's' }),
    'CK-02': Object.freeze({ d: Object.freeze(['day', 'days']), h: Object.freeze(['hour', 'hours']), m: Object.freeze(['min', 'min']), s: Object.freeze(['sec', 'sec']) }),
    'CK-03': 'about',
    'CK-10': '{amount} PDEX ready in about',
    'CK-11': 'Estimated for {date}, from era timing.',
    'CK-12': 'About {pct}% of the {days}-day unstaking period has passed.'
});
const UNITS = ['d', 'h', 'm', 's'];

// The clock's units for `left` ms, or null (no clock: not a number, zero or below, the coarse basis or no basis).
// Seconds rounded up (S = ceil(left / 1000)), so it never shows zero before zero. Under reduced motion: minute steps,
// minutes rounded up, the same numbers as the sentence (no seconds unit). Every basis that carries a clock ticks with
// d, h, m and s (CTO ruling 2026-11-30: far block-based locks tick too; "about" and the date stay beside them).
export function clockUnits(left, basis, { reduced = false } = {}) {
    if (left == null || left === '') return null;
    const l = Number(left);
    if (!Number.isFinite(l) || l <= 0) return null;
    if (basis !== 'start' && basis !== 'blocks') return null;
    if (reduced) {
        const M = Math.ceil(l / MIN);
        return { d: Math.floor(M / 1440), h: Math.floor((M % 1440) / 60), m: M % 60, s: 0, show: ['d', 'h', 'm'] };
    }
    const S = Math.ceil(l / 1000);
    return { d: Math.floor(S / 86400), h: Math.floor((S % 86400) / 3600), m: Math.floor((S % 3600) / 60), s: S % 60, show: ['d', 'h', 'm', 's'] };
}

// How far from start to eta `now` is, clamped to 0 to 1; null without a start or with a start at or after the eta.
export function clockProgress(start, eta, now) {
    const s = num(start), e = num(eta), t = num(now);
    if (s == null || e == null || t == null || s >= e) return null;
    return Math.min(1, Math.max(0, (t - s) / (e - s)));
}
// CK-12's {pct}: whole, rounded down, 0 to 99 while counting.
export const clockPct = (p) => (p == null ? null : Math.min(99, Math.max(0, Math.floor(p * 100))));
export const clockPctText = (p, days) => fill(CK_COPY['CK-12'], { pct: clockPct(p), days });
const pad2 = (n) => String(n).padStart(2, '0');
export const clockNum = (k, n) => (k === 'd' ? String(n) : pad2(n));
export const clockWord = (k, n) => CK_COPY['CK-02'][k][n === 1 ? 0 : 1];

// The markup of 13.1 at `now`, or '' when there is no clock. cd: { eta, basis }; key and start from the options or the
// cd. form 'compact' (one line: "about 3d 04h 12m 09s", a 0 day left out) or 'full' (four tiles, the Unstake popup).
// The bar only with a start before the eta. attrs: extra attributes (aria-live="off" inside the stashes list).
export function clockHtml(cd, now, { form = 'compact', reduced = false, key = null, start = null, attrs = '' } = {}) {
    const c = cd || {};
    const eta = num(c.eta);
    const u = eta == null ? null : clockUnits(eta - Number(now), c.basis, { reduced });
    if (!u) return '';
    const k = key == null ? c.key : key, st = num(start == null ? c.start : start);
    const full = form === 'full';
    const data = [['key', k], ['eta', eta], ['basis', c.basis], ['start', st != null && st < eta ? st : null]]
        .filter(([, x]) => x != null && x !== '').map(([n, x]) => ` data-cd-${n}="${esc(x)}"`).join('');
    const unitHtml = (x) => {
        const off = (x === 's' && reduced) || (x === 'd' && !full && u.d === 0);
        const lab = full ? clockWord(x, u[x]) : CK_COPY['CK-01'][x];
        return `<span class="cd-unit${full ? ' cd-tile' : ''}" data-cd-unit="${x}"${off ? ' hidden' : ''}><span class="cd-num" data-cd-u="${x}">${clockNum(x, u[x])}</span><span class="cd-lab">${esc(lab)}</span></span>`;
    };
    const p = clockProgress(st, eta, now);
    const bar = p == null ? '' : `<span class="cd-bar"><span class="cd-bar-fill" style="transform:scaleX(${p.toFixed(3)})"></span></span>`;
    const units = UNITS.map(unitHtml).join('');
    return `<span class="cd-clock cd-clock--${full ? 'full' : 'compact'}" aria-hidden="true" data-cd-clock="${full ? 'full' : 'compact'}"${data}${attrs}>`
        + (full ? `<span class="cd-tiles">${units}</span>` : `<span class="cd-clock-about">${esc(CK_COPY['CK-03'])}</span>${units}`)
        + `${bar}</span>`;
}

// The full clock of the Unstake popup, for the soonest pending chunk: the CK-10 head, the tiles and the bar, CK-11 and
// (with a start) CK-12. '' when there is no clock. cd: { eta, basis, amount, key, start, days }. The head and the
// captions are plain visible text, outside the hidden clock; CK-12 changes on the tick's minute pass only.
export function clockPanelHtml(cd, now, { reduced = false } = {}) {
    const c = cd || {};
    const clock = clockHtml(c, now, { form: 'full', reduced });
    if (!clock) return '';
    const p = clockProgress(c.start, c.eta, now);
    const days = num(c.days);
    const pct = p != null && days != null ? `<span class="cd-panel-cap" data-cd-pct data-cd-days="${esc(days)}">${esc(clockPctText(p, days))}</span>` : '';
    return `<span class="cd-panel" data-cd-panel><span class="cd-panel-head">${esc(fill(CK_COPY['CK-10'], { amount: c.amount }))}</span>${clock}`
        + `<span class="cd-panel-cap">${esc(fill(CK_COPY['CK-11'], { date: utcDay(c.eta) }))}</span>${pct}</span>`;
}
