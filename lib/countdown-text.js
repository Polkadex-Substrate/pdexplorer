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
    'CD-08': 'a minute',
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

const DAY = 86400000;
const fill = (t, vars = {}) => String(t).replace(/\{([^{}]+)\}/g, (m, k) => (vars[k] == null ? m : String(vars[k])));
const unit = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const utcDay = (ms) => (ms != null && Number.isFinite(Number(ms)) ? new Date(Number(ms)).toISOString().slice(0, 10) : null);
const num = (x) => (x == null || x === '' ? null : (Number.isFinite(Number(x)) ? Number(x) : null));

// The clock's numbers for `left` ms (spec 14.3 rule 1): S = ceil(left / 1000), then d, h, m and s each floored from S.
function split(left) {
    const S = Math.ceil(left / 1000);
    return { S, d: Math.floor(S / 86400), h: Math.floor((S % 86400) / 3600), m: Math.floor((S % 3600) / 60), s: S % 60 };
}
// The sentence is the clock cut short (14.3 rule 2): the clock's d, h and m in words, never rounded again; under 60 s
// "a minute" (CD-08), so the words never say 0, never reach zero early and never name a number the digits do not show.
function fine(left) {
    const { S, d, h, m } = split(left);
    if (S < 60) return CD_COPY['CD-08'];
    if (d >= 1) return h ? `${unit(d, 'day', 'days')} ${unit(h, 'hour', 'hours')}` : unit(d, 'day', 'days');
    if (h >= 1) return m ? `${unit(h, 'hour', 'hours')} ${unit(m, 'minute', 'minutes')}` : unit(h, 'hour', 'hours');
    return unit(m, 'minute', 'minutes');
}

// The {left} words for `left` ms, or null at zero or below (the waiting state). The eras basis has no clock: whole days
// rounded up (section 2.3, unchanged). A block end 7 days or more away: the clock's days only (14.3 rule 2).
export function leftText(left, basis = 'start') {
    const l = Number(left);
    if (!Number.isFinite(l) || l <= 0) return null;
    if (basis === 'eras') return unit(Math.ceil(l / DAY), 'day', 'days');
    if (basis === 'blocks' && l >= 7 * DAY) return unit(split(l).d, 'day', 'days');
    return fine(l);
}

// 'none' (no eta), 'wait' (zero reached), 'day' (coarse basis, last era) or 'left'. dateEta (14.3 rule 5): a sentence
// paired with a clock inside the dead band counts to the clock's eta and takes its date from its own, newest eta.
function stateOf(cd, now) {
    const eta = num(cd.eta);
    if (eta == null) return { s: 'none' };
    const left = eta - Number(now);
    if (left <= 0) return { s: 'wait' };
    const date = utcDay(num(cd.dateEta) == null ? eta : num(cd.dateEta));
    const eraMs = num(cd.eraMs);
    if (cd.basis === 'eras' && eraMs != null && eraMs > 0 && left <= eraMs) return { s: 'day', date };
    return { s: 'left', left: leftText(left, cd.basis || 'start'), date };
}
const lower = (t) => t.charAt(0).toLowerCase() + t.slice(1);
const C = CD_COPY;

// The sentence for one countdown at `now`. who: 'other' is an account that is not the reader's own, where no sentence says "you".
export function countdownText(cd, now) {
    const text = sentence(cd, now);
    return cd && cd.who === 'other' ? text.replace('You can withdraw it here', 'The owner can withdraw it here').replace('If your side wins, your vote then', 'If that side wins, the vote then') : text;
}
function sentence(cd, now) {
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
// key (14.3 rule 5): the key of the clock this sentence is paired with (data-cd-key). sr (14.2 point 3): the sentence is
// the screen reader's text while that clock runs: sr-only and data-cd-sr (true), or 'host' for the word of a chip that
// is itself sr-only (data-cd-sr="host"); the tick shows it again at zero.
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export function cdHtml(cd, now, { tag = 'span', cls = '', attrs = '', key = null, sr = false } = {}) {
    const c = cd && cd.vars ? { ...cd.vars, ...cd } : cd || {};
    const text = countdownText(c, now);
    const k = `cd-text${cls ? ` ${cls}` : ''}${sr === true ? ' sr-only' : ''}`;
    if (num(c.eta) == null) return `<${tag} class="${esc(k)}"${attrs}>${esc(text)}</${tag}>`;
    const srAttr = sr === 'host' ? ' data-cd-sr="host"' : sr ? ' data-cd-sr' : '';
    const data = [['key', key], ['eta', Number(c.eta)], ['basis', c.basis || 'start'], ['form', c.form || 'short'], ['amount', c.amount], ['era', c.era], ['erams', c.eraMs], ['extra', c.extra], ['who', c.who]]
        .filter(([, x]) => x != null && x !== '').map(([n, x]) => ` data-cd-${n}="${esc(x)}"`).join('');
    return `<${tag} class="${esc(k)}"${srAttr}${data}${attrs}>${esc(text)}</${tag}>`;
}
// A countdown back from its element's attributes; get(name) reads one.
export function readCd(get) {
    const g = (n) => { const v = get(`data-cd-${n}`); return v == null || v === '' ? null : v; };
    return { eta: num(g('eta')), basis: g('basis'), form: g('form'), amount: g('amount'), era: g('era'), eraMs: num(g('erams')), extra: g('extra'), ...(g('who') ? { who: g('who') } : {}) };
}

// The CD-20 list (Unstake popup, manage panel, a stash row): an optional head, one line per pending chunk, then the
// total when the etas differ. pending: [{ value, era, eta, basis }]; fig(planck) gives the figure; eraMs for the
// coarse basis. Each line is a block of its own. clockKey (14.7): the key of the clock shown above the list; the line of
// the soonest pending chunk (the one that clock counts to) carries it, and is the hidden screen reader text (sr-only,
// data-cd-sr) when it is the only pending line.
export function chunkListHtml(pending, { now, fig = (v) => String(v), eraMs = null, head = false, aria = '', clockKey = null } = {}) {
    const list = pending || [];
    if (!list.length) return '';
    let sum = 0n;
    for (const p of list) { try { sum += BigInt(String(p.value)); } catch (_) { /* not an amount */ } }
    const block = (inner) => `<span class="cd-block">${inner}</span>`;
    const soonest = clockKey == null ? null : list.reduce((a, p) => (num(p.eta) != null && (a == null || Number(p.eta) < Number(a.eta)) ? p : a), null);
    const lines = list.map(p => block(cdHtml({ eta: p.eta, basis: p.basis || (p.eta == null ? null : 'start'), form: 'short', amount: fig(p.value), era: p.era, eraMs }, now,
        { attrs: aria, key: p === soonest ? clockKey : null, sr: p === soonest && list.length === 1 })));
    const t = totalOf(list);
    if (t) lines.push(block(cdHtml({ ...t, form: 'total', amount: fig(t.value), eraMs }, now, { attrs: aria })));
    return (head ? block(esc(fill(C['CD-20'], { amount: fig(sum.toString()) }))) : '') + lines.join('');
}

// ── the live clock (spec section 13, package 3), drawn as a digital clock (section 14, package 4) ──
// A second, visual reading of an eta already on the page: it adds no read, no button and no state. The clock element
// is aria-hidden as a whole; the words for a screen reader are the minute-level sentence it is paired with, which states
// the same d, h and m the digits show (14.3).
// The CK strings: the separator (CK-04), the captions under the four groups (CK-06, fixed column heads in capitals),
// and the full clock's head and captions (CK-10 to CK-12).
export const CK_COPY = Object.freeze({
    'CK-04': ':',
    'CK-06': Object.freeze({ d: 'DAYS', h: 'HRS', m: 'MIN', s: 'SEC' }),
    'CK-10': '{amount} PDEX ready in about',
    'CK-11': 'Estimated for {date}, from era timing.',
    'CK-12': 'About {pct}% of the {days}-day unstaking period has passed.'
});
// The when-lines (14.2): one line of context under a running clock, with "about" and the date and no time span; chosen
// by the form of the sentence the clock is paired with. CW-05 is followed by CL-05 or CL-06 as the sentence is.
export const CW_COPY = Object.freeze({
    'CW-01': 'Ready to withdraw here about {date}.',
    'CW-02': 'Next: {amount} PDEX ready to withdraw here about {date}.',
    'CW-03': 'Until about {date}.',
    'CW-04': 'Until about {date} at the earliest: a winning vote with conviction stays locked longer.',
    'CW-05': 'It ends about {date}.',
    'CW-06': 'The next council election is about {date}.',
    'CW-07': 'The next announced call can be executed from about {date}.',
    'CW-08': '{x} PDEX unlocking, next about {date}.'
});
const UNITS = ['d', 'h', 'm', 's'];

// The clock's units for `left` ms, or null (no clock: not a number, zero or below, the coarse basis or no basis).
// S = ceil(left / 1000), each unit floored from S, so it never shows zero before zero. Under reduced motion: d, h and m
// from the same S (no seconds group), and while S < 60 the minute group reads 1, never a row of zeros before zero.
// Every basis that carries a clock ticks with d, h, m and s (CTO ruling 2026-11-30).
export function clockUnits(left, basis, { reduced = false } = {}) {
    if (left == null || left === '') return null;
    const l = Number(left);
    if (!Number.isFinite(l) || l <= 0) return null;
    if (basis !== 'start' && basis !== 'blocks') return null;
    const u = split(l);
    if (reduced) return u.S < 60 ? { d: 0, h: 0, m: 1, s: 0, show: ['d', 'h', 'm'] } : { d: u.d, h: u.h, m: u.m, s: 0, show: ['d', 'h', 'm'] };
    return { d: u.d, h: u.h, m: u.m, s: u.s, show: ['d', 'h', 'm', 's'] };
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
// Every group two digits with a leading zero, days included; a day count over 99 keeps its three or four digits.
export const clockNum = (k, n) => String(n).padStart(2, '0');
// Which groups and separators are left out: the day group (and the separator in front of hours) at 0 days, the seconds
// group (and its separator) under reduced motion. A separator is named after the unit it stands in front of.
export const clockOff = (k, u, reduced) => (k === 'd' ? u.d === 0 : k === 's' ? !!reduced : false);
export const sepOff = (k, u, reduced) => (k === 'h' ? u.d === 0 : k === 's' ? !!reduced : false);

// The markup of 14.7 at `now`, or '' when there is no clock. cd: { eta, basis }; key and start from the options or the
// cd. form 'compact' (locks rows, child rows, stash rows) or 'full' (the Unstake popup): one .cd-display with the four
// groups and their captions; the full form adds the bar after the display when there is a start before the eta. The
// compact form has no bar and keeps data-cd-start. attrs: extra attributes (aria-live="off" inside the stashes list).
export function clockHtml(cd, now, { form = 'compact', reduced = false, key = null, start = null, attrs = '' } = {}) {
    const c = cd || {};
    const eta = num(c.eta);
    const u = eta == null ? null : clockUnits(eta - Number(now), c.basis, { reduced });
    if (!u) return '';
    const k = key == null ? c.key : key, st = num(start == null ? c.start : start);
    const full = form === 'full';
    const data = [['key', k], ['eta', eta], ['basis', c.basis], ['start', st != null && st < eta ? st : null]]
        .filter(([, x]) => x != null && x !== '').map(([n, x]) => ` data-cd-${n}="${esc(x)}"`).join('');
    const hide = (off) => (off ? ' hidden' : '');
    const groups = UNITS.map(x => (x === 'd' ? '' : `<span class="cd-sep" data-cd-sep="${x}"${hide(sepOff(x, u, reduced))}>${esc(CK_COPY['CK-04'])}</span>`)
        + `<span class="cd-unit" data-cd-unit="${x}"${hide(clockOff(x, u, reduced))}><span class="cd-num" data-cd-u="${x}">${clockNum(x, u[x])}</span>`
        + `<span class="cd-lab">${esc(CK_COPY['CK-06'][x])}</span></span>`).join('');
    const p = full ? clockProgress(st, eta, now) : null;
    const bar = p == null ? '' : `<span class="cd-bar"><span class="cd-bar-fill" style="transform:scaleX(${p.toFixed(3)})"></span></span>`;
    const f = full ? 'full' : 'compact';
    return `<span class="cd-clock cd-clock--${f}" aria-hidden="true" data-cd-clock="${f}"${data}${attrs}><span class="cd-display">${groups}</span>${bar}</span>`;
}

// The when-line's sentence for a countdown (14.2), by the form of the sentence it stands for; the date is the ISO UTC
// day of the eta. null without an eta.
export function whenText(cd) {
    const c = cd && cd.vars ? { ...cd.vars, ...cd } : cd || {};
    const date = utcDay(num(c.dateEta) == null ? num(c.eta) : num(c.dateEta));
    if (!date) return null;
    const v = { date, amount: c.amount == null ? '' : String(c.amount), x: c.amount == null ? '' : String(c.amount) };
    const id = { line: 'CW-01', part: 'CW-02', chip: 'CW-03', left: 'CW-03', earliest: 'CW-04', ends: 'CW-05', election: 'CW-06', announce: 'CW-07', next: 'CW-08' }[c.form] || 'CW-03';
    if (id !== 'CW-05') return fill(CW_COPY[id], v);
    const x = c.extra == null || c.extra === '' ? '' : c.extra === '?' ? C['CL-06'] : fill(C['CL-05'], { days: unit(Number(c.extra), 'day', 'days') });
    return fill(CW_COPY[id], v) + x;
}

// The figure of 14.2 and 14.7: the compact clock, then the when-line (the row's own icon, then whenText), in one
// aria-hidden block; '' when clockHtml gives ''. cd: the paired sentence's countdown (its eta, basis and form); key and
// start as for clockHtml; icon: the boxicon name. The tick hides the figure as a whole at zero (data-cd-figure).
export function figureHtml(cd, now, { key = null, start = null, icon = 'bx-time-five', attrs = '', reduced = false } = {}) {
    const c = cd && cd.vars ? { ...cd.vars, ...cd } : cd || {};
    const clock = clockHtml(c, now, { key, start, attrs, reduced });
    if (!clock) return '';
    const k = key == null ? c.key : key;
    return `<span class="cd-figure" aria-hidden="true"${k == null ? '' : ` data-cd-figure="${esc(k)}"`}>${clock}`
        + `<span class="cd-when"><i class="bx ${esc(icon)}"></i><span>${esc(whenText(c))}</span></span></span>`;
}

// The full clock of the Unstake popup, for the soonest pending chunk: the CK-10 head, the display and the bar, CK-11 and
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
