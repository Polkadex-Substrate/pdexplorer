// Validator status: one headline state and the rows under it. Pure:
// lib/validator-status-chain.js reads the chain into the snapshot this takes,
// lib/validator-status-view.js renders the model. Tested in
// test/validator-status.test.js.
//
// Headline state (design section 2.4), by precedence:
//   disabled            in Session.Validators and in Session.DisabledValidators
//   active              in Session.Validators, with a Staking.Validators entry
//   active-leaving      in Session.Validators, no Staking.Validators entry
//   elected-next        in Session.QueuedKeys (or exposed for the planned era)
//   not-bonded          no Staking.Bonded
//   bonded-no-keys      bonded, no Session.NextKeys
//   keys-not-validating keys, no Staking.Validators entry
//   waiting             a Staking.Validators entry, not elected
//
// Colour (spec 2026-11-21-validate-redesign-and-colour-roles.md, section 4,
// which replaces "green only for Active and Heartbeat"): each word has a tone,
// positive (green: live health), wait (amber: attention), info (blue), error
// (red: failure or loss) or neutral. Not validating stays neutral; Disabled,
// Offline and Slashed are errors. Every state is also a word and an icon.
//
// m.tiles (the four figure tiles) is derived from the same snapshot as the
// rows: no read of its own.
//
// MinValidatorBond, MinCommission and MaxValidatorsCount are storage values
// set by governance. They arrive in `params` from a live read and are never
// written here as numbers.

import { OFFLINE_PROGRESS, NOT_TAKING_COPY } from './nomination-status.js';

const PLANCK = 10n ** 12n;
const PERBILL = 1_000_000_000n;
const PAGE_SIZE = 256;   // MaxExposurePageSize on spec 393
const OFFLINE_KINDS = new Set(['imOnline.SomeOffline']);

const big = (x) => { try { return x == null || x === '' ? null : BigInt(String(x)); } catch (e) { return null; } };
const fmtInt = (n) => Number(n).toLocaleString('en-US');
const plural = (n, one, many) => `${fmtInt(n)} ${Number(n) === 1 ? one : many}`;

// Fallbacks used when the runtime constant could not be read (mainnet 394 values).
export const FALLBACK_BONDING_DURATION = 28;
export const FALLBACK_SESSIONS_PER_ERA = 6;
export const FALLBACK_SESSION_SECONDS = 14400;

export function formatPdex(planck) {
    const v = big(planck);
    if (v == null) return 'unknown';
    const neg = v < 0n; const a = neg ? -v : v;
    const whole = a / PLANCK;
    const frac = ((a % PLANCK) * 10_000n) / PLANCK;   // 4 decimals, truncated
    const f = frac ? '.' + String(frac).padStart(4, '0').replace(/0+$/, '') : '';
    return `${neg ? '-' : ''}${BigInt(whole).toLocaleString('en-US')}${f} PDEX`;
}

// Perbill to a percent string, integer math, up to 2 decimals.
export function perbillToPercent(perbill) {
    const v = big(perbill);
    if (v == null) return 'unknown';
    const hundredths = (v * 10_000n) / PERBILL;   // percent x 100
    const whole = hundredths / 100n, frac = hundredths % 100n;
    return `${whole}${frac ? '.' + String(frac).padStart(2, '0').replace(/0+$/, '') : ''}%`;
}

export function aboutDuration(seconds) {
    const s = Math.max(0, Math.round(Number(seconds) || 0));
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    if (d) return `about ${d} d${h ? ` ${h} h` : ''}`;
    if (h) return `about ${h} h${m ? ` ${m} min` : ''}`;
    return `about ${Math.max(1, m)} min`;
}

const HEADLINES = {
    'not-bonded': { word: 'Not a validator', tone: 'neutral' },
    'bonded-no-keys': { word: 'No keys', tone: 'neutral' },
    'keys-not-validating': { word: 'Not validating', tone: 'neutral' },
    waiting: { word: 'Waiting', tone: 'wait' },
    'elected-next': { word: 'Elected', tone: 'positive' },
    active: { word: 'Active', tone: 'positive' },
    'active-leaving': { word: 'Leaving', tone: 'wait' },
    disabled: { word: 'Disabled', tone: 'error' }
};

// f: { bonded, hasKeys, intent, inSession, inQueued, electedNext, disabled, activeEra, nextSessionIn }
export function deriveHeadline(f) {
    const era = f.activeEra == null ? 'unknown' : f.activeEra;
    let state, text;
    if (f.inSession && f.disabled) { state = 'disabled'; text = 'Disabled for the rest of this era after an offence.'; }
    else if (f.inSession && f.intent === false) { state = 'active-leaving'; text = `Active until era ${era} ends. Not standing for the next era.`; }
    else if (f.inSession) { state = 'active'; text = `Active in era ${era}.`; }
    else if (f.inQueued || f.electedNext) { state = 'elected-next'; text = `Elected. Starts validating next session, in ${aboutDuration(f.nextSessionIn)}.`; }
    else if (!f.bonded) { state = 'not-bonded'; text = 'This account is not a validator stash.'; }
    else if (!f.hasKeys) { state = 'bonded-no-keys'; text = 'Bonded. No session keys registered.'; }
    else if (f.intent === false) { state = 'keys-not-validating'; text = 'Keys registered. Not asking to validate.'; }
    else { state = 'waiting'; text = `Waiting. Not elected for era ${era}.`; }
    return { state, text, pill: { ...HEADLINES[state] } };
}

// The one primary per state (design section 5.2): Connect wallet when nothing
// is connected; for the connected wallet's own stash, the setup wizard
// (Sprint 3) while setup is not finished. Nothing urgent: no primary.
const SETUP_HREF = '/validate/setup';
export function ctaFor(state, { connected = false, own = true } = {}) {
    if (!connected) return { label: 'Connect wallet', href: '/wallet?returnTo=%2Fvalidate' };
    if (!own) return null;
    if (state === 'not-bonded') return { label: 'Set up a validator', href: SETUP_HREF };
    if (state === 'bonded-no-keys' || state === 'keys-not-validating') return { label: 'Continue setup', href: SETUP_HREF };
    return null;
}

const row = (id, label, text, word = '', tone = 'neutral') => ({ id, label, text, word, tone });
const lower = (x) => String(x == null ? '' : x).toLowerCase();

function keysRow(s, t) {
    if (!s.nextKeys) return row('keys', 'Keys', 'No session keys registered.', 'None', 'wait');
    const next = lower(s.nextKeys.im_online);
    const queued = s.queuedKeys ? lower(s.queuedKeys.im_online) : null;
    if (s.inSession && s.activeImOnlineKey) {
        if (lower(s.activeImOnlineKey) === next) return row('keys', 'Keys', 'Registered keys match the keys in use.', 'Match', 'positive');
        if (queued === next) return row('keys', 'Keys', `New keys registered. In use from session ${s.sessionIndex + 1} (${aboutDuration(t.nextSessionIn)}).`, 'Pending', 'wait');
        return row('keys', 'Keys', `New keys registered. In use from session ${s.sessionIndex + 2} (${aboutDuration(t.nextSessionIn + t.sessionSeconds)}).`, 'Pending', 'wait');
    }
    if (s.inQueued && queued === next) return row('keys', 'Keys', `Registered keys are queued for session ${s.sessionIndex + 1}.`, 'Queued', 'wait');
    return row('keys', 'Keys', 'Registered. Used once this stash is elected.', 'Registered');
}

function onlineRow(s) {
    const L = 'Online this session';
    if (!s.imOnline) return row('online', L, 'The explorer cannot tell: this runtime has no imOnline module.', 'Unknown');
    if (!s.inSession) return row('online', L, 'Not in the active set this session.', 'Not active');
    if (s.heartbeat === true) return row('online', L, 'Heartbeat received.', 'Heartbeat received', 'positive');
    if (Number(s.blocks) > 0 && s.heartbeat == null) return row('online', L, `Authored ${plural(s.blocks, 'block', 'blocks')} this session.`, 'Online', 'positive');
    // A failed heartbeat read with no block seen proves nothing: unknown, never Offline.
    if (s.heartbeat == null) return row('online', L, 'Could not be read.', 'Unknown');
    if (Number(s.blocks) > 0) return row('online', L, `Authored ${plural(s.blocks, 'block', 'blocks')} this session.`, 'Online', 'positive');
    if (Number(s.sessionProgress) < OFFLINE_PROGRESS) return row('online', L, 'Nothing seen yet (normal before 85% of the session).', 'Not seen yet', 'wait');
    return row('online', L, 'No heartbeat and no block this session.', 'Offline', 'error');
}

function pointsRow(s) {
    const parts = [];
    if (s.points && s.points.points) parts.push(`Era points this era: ${fmtInt(s.points.points)} (rank ${s.points.rank} of ${s.points.of}).`);
    if (s.lastEra && s.lastEra.points) parts.push(`Last era: ${fmtInt(s.lastEra.points)} points${s.lastEra.reward ? `, about ${formatPdex(s.lastEra.reward)} in rewards` : ''}.`);
    return row('points', 'Era points', parts.length ? parts.join(' ') : 'No era points this era.');
}

function offencesRow(s) {
    const n = (s.incidents || []).filter(i => OFFLINE_KINDS.has(i.kind)).length;
    const lookback = Number(s.bondingDuration) || FALLBACK_BONDING_DURATION;
    const slashed = Number(s.lastSlashEra) > 0 && s.activeEra != null && Number(s.activeEra) - Number(s.lastSlashEra) <= lookback;
    const text = `${n ? `${plural(n, 'offline report', 'offline reports')} in the last 7 days.` : 'No offline reports in the last 7 days.'} ${slashed ? `Slashed in era ${s.lastSlashEra}.` : 'No slash.'}`;
    return slashed ? row('offences', 'Offences', text, 'Slashed', 'error') : n ? row('offences', 'Offences', text, 'Reported offline', 'wait') : row('offences', 'Offences', text, 'None');
}

function stakeRow(s, p) {
    const self = s.ledger ? big(s.ledger.active) : null;
    const min = big(p.minValidatorBond);
    const parts = [`Self stake: ${formatPdex(self)}.`];
    let word = '';
    if (self != null && min != null && self < min) { parts.push(`Below the minimum to validate (${formatPdex(min)}).`); word = 'Below minimum'; }
    if (s.exposure) {
        const total = big(s.exposure.total), own = big(s.exposure.own);
        if (total != null && own != null) parts.push(`Nominator stake: ${formatPdex(total - own)}.`);
        parts.push(`Total: ${formatPdex(total)}.`);
    } else if (s.inSession) parts.push('Exposure could not be read right now.');
    else parts.push('Not elected this era, so no exposure.');
    if (p.lowestElectedTotal != null) parts.push(`Lowest elected backing this era: ${formatPdex(p.lowestElectedTotal)}.`);
    if (!word && min != null) parts.push(`Minimum to validate: ${formatPdex(min)}.`);
    return row('stake', 'Stake', parts.join(' '), word, word ? 'wait' : 'neutral');
}

// A stash that stopped new nominations says so in the Nominators row, in visible words (BN-06; the chip's tooltip is not
// the only place it is said).
function nominatorsRow(s) {
    const tail = s.prefs && s.prefs.blocked ? ' ' + NOT_TAKING_COPY['BN-06'] : '';
    if (!s.exposure && s.inSession) return { ...row('nominators', 'Nominators', 'Exposure could not be read right now, so the nominator count is unknown.' + tail, 'Unknown'), retry: true };
    if (!s.exposure) return row('nominators', 'Nominators', 'Nominations for a waiting validator are not counted here yet.' + tail);
    const n = Number(s.exposure.nominatorCount) || 0;
    const pages = s.exposure.pageCount != null ? Number(s.exposure.pageCount) : Math.ceil(n / PAGE_SIZE);
    return row('nominators', 'Nominators', `${plural(n, 'nominator', 'nominators')}, ${plural(pages, 'payout page', 'payout pages')}.` + tail);
}

function commissionRow(s, p) {
    if (!s.prefs) return row('commission', 'Commission', 'Not set: this stash is not asking to validate.');
    const parts = [`${perbillToPercent(s.prefs.commission)}.`];
    if (p.minCommission != null) parts.push(`Minimum on Polkadex: ${perbillToPercent(p.minCommission)}.`);
    if (p.medianCommission != null) parts.push(`Median of active validators: ${perbillToPercent(p.medianCommission)}.`);
    return row('commission', 'Commission', parts.join(' '));
}

function identityRow(s) {
    const id = s.identity;
    if (!id || !id.name || id.name === 'Unknown') return row('identity', 'Identity', 'No on-chain identity.', 'None');
    const j = (id.judgements || []).filter(Boolean);
    return row('identity', 'Identity', `${id.name}. ${j.length ? `Judgement: ${j.join(', ')}.` : 'No registrar judgement.'}`);
}

function accessRow(s) {
    const own = !s.controller || s.controller === s.address;
    const parts = [own ? 'The stash is its own controller.' : `Controlled by ${s.controller} (an older setup).`];
    const proxies = s.proxies || [];
    parts.push(proxies.length ? proxies.map(x => `${x.type} proxy: ${x.delegate}.`).join(' ') : 'No proxies.');
    return own ? row('access', 'Access', parts.join(' ')) : row('access', 'Access', parts.join(' '), 'Legacy controller', 'wait');
}

// The four figure tiles (design section 4): the same values the stake, nominators,
// commission and points rows print, cut to a figure and a note. Not bonded: none.
function figureTiles(s, p) {
    const self = s.ledger ? big(s.ledger.active) : null;
    const min = big(p.minValidatorBond);
    const total = s.exposure ? big(s.exposure.total) : null;
    const tile = (id, label, icon, value, note, chip = null, extra = {}) => ({ id, label, icon, value, note, chip, ...extra });
    const selfNote = s.exposure ? `Total backing ${formatPdex(total)}` : (min != null ? `Minimum to validate ${formatPdex(min)}` : '');
    const below = self != null && min != null && self < min;
    let nominators;
    if (!s.exposure && s.inSession) nominators = tile('nominators', 'Nominators', 'bx-group', '', 'Exposure could not be read right now.', { word: 'Unknown', tone: 'neutral' }, { retry: true });
    else if (!s.exposure) nominators = tile('nominators', 'Nominators', 'bx-group', 'Not counted', 'Not elected this era');
    else {
        const n = Number(s.exposure.nominatorCount) || 0;
        const pages = s.exposure.pageCount != null ? Number(s.exposure.pageCount) : Math.ceil(n / PAGE_SIZE);
        nominators = tile('nominators', 'Nominators', 'bx-group', fmtInt(n), plural(pages, 'payout page', 'payout pages'));
    }
    const cNote = [p.minCommission != null ? `Minimum ${perbillToPercent(p.minCommission)}.` : '', p.medianCommission != null ? `Median ${perbillToPercent(p.medianCommission)}.` : ''].filter(Boolean).join(' ');
    const pNote = [s.points && s.points.points ? `Rank ${s.points.rank} of ${s.points.of}.` : '', s.lastEra && s.lastEra.points ? `Last era ${fmtInt(s.lastEra.points)}.` : ''].filter(Boolean).join(' ');
    return [
        tile('self', 'Self stake', 'bx-lock-alt', formatPdex(self), selfNote, below ? { word: 'Below minimum', tone: 'wait' } : null),
        nominators,
        tile('commission', 'Commission', 'bx-purchase-tag', s.prefs ? perbillToPercent(s.prefs.commission) : 'Not set', cNote),
        tile('points', 'Era points', 'bx-trophy', fmtInt(s.points && s.points.points ? s.points.points : 0), pNote)
    ];
}

export function validatorStatusModel(s = {}, p = {}) {
    const sessionSeconds = (Number(s.epochDuration) || 1200) * (Number(s.blockTimeMs) || 12000) / 1000;
    const progress = Number.isFinite(Number(s.sessionProgress)) ? Number(s.sessionProgress) : 0;
    const nextSessionIn = Math.round((1 - progress) * sessionSeconds);
    const intoEra = s.sessionIndex != null && s.eraStartSession != null ? Number(s.sessionIndex) - Number(s.eraStartSession) : null;
    const endsIn = intoEra == null ? null : Math.max(0, ((Number(s.sessionsPerEra) || FALLBACK_SESSIONS_PER_ERA) - intoEra - progress) * sessionSeconds);
    const h = deriveHeadline({ bonded: !!s.bonded, hasKeys: !!s.nextKeys, intent: s.intent, inSession: !!s.inSession, inQueued: !!s.inQueued,
        electedNext: !!s.nextExposure, disabled: !!s.disabled, activeEra: s.activeEra, nextSessionIn });
    const t = { nextSessionIn, sessionSeconds };
    const rows = h.state === 'not-bonded' ? [identityRow(s)] : [
        keysRow(s, t), onlineRow(s), pointsRow(s), offencesRow(s), stakeRow(s, p), nominatorsRow(s), commissionRow(s, p), identityRow(s), accessRow(s)
    ];
    // The headline chips after the state pill: not taking new nominators is the operator's choice, a neutral chip (spec
    // 2026-11-28 D4, D6), with the owner's tooltip BN-05.
    const chips = h.state !== 'not-bonded' && s.prefs && s.prefs.blocked ? [{ id: 'nominations', word: NOT_TAKING_COPY['BN-03'], tone: 'neutral', title: NOT_TAKING_COPY['BN-05'] }] : [];
    return {
        address: s.address, state: h.state, headline: h.text, pill: h.pill, chips, rows,
        tiles: h.state === 'not-bonded' ? [] : figureTiles(s, p),
        era: { active: s.activeEra ?? null, current: s.currentEra ?? null, endsIn },
        session: { index: s.sessionIndex ?? null, progress, nextIn: nextSessionIn },
        limits: { minValidatorBond: p.minValidatorBond ?? null, minCommission: p.minCommission ?? null, maxValidatorsCount: p.maxValidatorsCount ?? null }
    };
}
