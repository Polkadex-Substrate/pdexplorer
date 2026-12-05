// "My stashes" (spec cto-team/plans/2026-11-27-nominate-more-and-my-stashes.md, section 4): the model behind
// /validate/stashes. Pure and import-light: lib/stashes-chain.js reads the chain into rows, the page
// (lib/stashes-view.js) draws what stashRowModel returns. Tested in test/stashes.test.js.
//
// A row (`row`) is what the reads gave for one stash:
//   { stash, account, name, source, via: 'own' | 'proxy' | 'controller', multisig, failed, controller, kind, proxies,
//     chain:   { bonded, unlocking, validatorEntry, commission, blocked, nominatorEntry, targets, payee, payeeRead, nextKeys, inSession },
//     status:  the validator status model (GET /api/validator/:address/status), validator rows only, or null,
//     nominator: the staking-status model, nominator and inactive rows only, or null,
//     rewards: rewardsFrom() of GET /api/staking-rewards/:address }
// Money is planck as a decimal string and is only ever handled as BigInt. A figure that was not read is null and
// no warning is derived from it: a failed read is "could not be read", never a negative answer.
//
// Nothing here signs. A fixing action is a description (a route, the manage form to open, an intent for the stake
// card); the existing flows do the signing, and only for the active account (design 4.7).

import { formatPlanck } from './call-args-format.js';
import { perbillToPercent, aboutDuration, FALLBACK_SESSIONS_PER_ERA, FALLBACK_SESSION_SECONDS } from './validator-status.js';
import { manageMenu, signerProblem, liveMenuState, payeeLabel } from './validator-manage.js';
import { canManage } from './validator-manage-link.js';
import { STAKE_COPY } from './stake-plan.js';
import { NOT_TAKING_COPY } from './nomination-status.js';
import { unbondingSchedule } from './lock-actions.js';
import { countdownText } from './countdown-text.js';

// Section 5, verbatim. MS-08es, MS-23a and MS-23b are the singular and the two {missing} words the table names in
// prose; MS-73s and the split ids (MS-02a to d, MS-07a to h, MS-08a to h, MS-83a to c) carry its slash lists.
export const STASH_COPY = Object.freeze({
    'MS-01': 'My stashes', 'MS-01p': 'Every account in your connected wallet that has bonded PDEX, as a nominator or as a validator.',
    'MS-02a': 'All stashes', 'MS-02b': 'Nominators', 'MS-02c': 'Validators', 'MS-02d': 'Inactive',
    'MS-05': '{a} of {n} active this era', 'MS-05n': 'None chosen',
    'MS-06a': 'Active account', 'MS-06b': 'Multisig', 'MS-06c': 'You are a proxy', 'MS-06d': 'Controller in this wallet',
    'MS-07a': 'Bonded', 'MS-07b': 'Unlocking', 'MS-07c': 'Session keys', 'MS-07d': 'Commission', 'MS-07e': 'Nominators', 'MS-07f': 'Validators', 'MS-07g': 'Rewards go to', 'MS-07h': 'Unclaimed rewards',
    'MS-08a': 'Minimum to validate {min} PDEX', 'MS-08b': '{x} PDEX unlocking', 'MS-08c': 'Not counted: not elected this era', 'MS-08d': '{n} of {max} chosen, {a} active this era',
    'MS-08e': '{x} PDEX over {e} eras', 'MS-08es': '{x} PDEX over 1 era', 'MS-08f': 'None', 'MS-08g': 'Checking', 'MS-08h': 'Could not be read',
    'MS-10': 'Stake PDEX', 'MS-11': 'Set up a validator', 'MS-12': 'New stash',
    'MS-20a': 'This validator is disabled for the rest of this era after an offence.', 'MS-20b': 'This validator was slashed in era {n}.',
    'MS-21': 'No heartbeat and no block from this validator this session.',
    'MS-22': 'Bonded {bonded} PDEX is below the minimum to validate, {min} PDEX. The network can stop this stash validating. Bond {short} PDEX more.',
    'MS-23': 'Setup is not finished: {missing}. This stash cannot be elected yet.', 'MS-23a': 'no session keys are registered', 'MS-23b': 'it is not asking to validate',
    'MS-24': 'Commission {c} is below the network minimum of {min}.', 'MS-25': 'Rewards are not being paid to any account.',
    'MS-26': 'Rewards from era {n} can no longer be claimed after about {t}.',
    'MS-27': 'This PDEX is bonded but earns nothing: no validators are chosen and it is not validating.', 'MS-28': 'Also: {text}',
    'MS-50': 'Switch to this account', 'MS-51': 'Changes are signed by the active account. Switch to {name} to change this stash.',
    'MS-60': 'Choose the account to stake from', 'MS-61': 'Choose the account to set up as a validator',
    'MS-62': 'Every account in this wallet already has bonded PDEX. Add a new account first.',
    'MS-70': 'Connect a wallet to see its stashes.', 'MS-71': 'This account could not be read.', 'MS-72': 'No {kind} among your stashes.',
    'MS-73': '{n} more accounts in this wallet have no bonded PDEX.', 'MS-73s': '1 more account in this wallet has no bonded PDEX.',
    'MS-74': 'None of the {n} accounts in this wallet has bonded PDEX. Stake to earn rewards, or set up a validator.',
    'MS-80': 'Create a new account in your wallet app. The explorer never creates accounts and never sees a seed.',
    'MS-81': 'Send it PDEX. The smallest stake is {minStake} PDEX; to validate it needs {minValidatorBond} PDEX. Add 1 PDEX that must stay in the account and a little for fees.',
    'MS-82': 'Come back here and refresh. The account is then offered under Stake PDEX and Set up a validator.',
    'MS-83a': 'Send PDEX', 'MS-83b': 'Refresh accounts', 'MS-83c': 'Close', 'MS-90': 'My stashes', 'MS-90s': 'Every staking account in your wallet'
});

export function stashCopy(id, params = {}) {
    const t = STASH_COPY[id];
    if (t == null) throw new Error(`No My stashes string ${id}.`);
    return t.replace(/\{(\w+)\}/g, (m, k) => (params[k] == null ? m : String(params[k])));
}

const eq = (a, b) => a === b;
const big = (x) => { if (x == null || x === '') return null; try { return BigInt(String(x)); } catch (e) { return null; } };
const pdex = (x) => { const v = big(x); return (v == null ? null : formatPlanck(v)) ?? '0'; };
const short = (a) => `${String(a).slice(0, 8)}...${String(a).slice(-6)}`;
const hubOf = (stash) => `/validate/${stash}`;
const manageOf = (stash) => `${hubOf(stash)}#validate-manage-title`;

// ── classification and filters (4.3) ──
// validatorEntry: Staking.Validators has an entry (null: the size read failed). inSession: in Session.Validators.
export function stashKind({ bonded, validatorEntry, inSession, nominatorEntry } = {}) {
    if (!bonded) return null;
    if (validatorEntry === true || inSession === true) return 'validator';
    if (nominatorEntry === true) return 'nominator';
    return 'inactive';
}
export const SHOW_KEYS = Object.freeze(['all', 'nominators', 'validators', 'inactive']);
export function parseShow(search) {
    let v = '';
    try { v = new URLSearchParams(String(search || '')).get('show') || ''; } catch (e) { v = ''; }
    return SHOW_KEYS.includes(v) ? v : 'all';
}
const KIND_OF = { nominators: 'nominator', validators: 'validator', inactive: 'inactive' };
export function filterStashes(rows, key) {
    const list = rows || [];
    return KIND_OF[key] ? list.filter(r => r && r.kind === KIND_OF[key]) : list.slice();
}
export function stashCounts(rows) {
    const list = rows || [];
    const n = (k) => list.filter(r => r && r.kind === k).length;
    return { all: list.length, nominators: n('nominator'), validators: n('validator'), inactive: n('inactive') };
}

// ── limits ──
// What is missing from the minimum, in planck (BigInt), or null when it is not short or either side was not read.
export function bondShortfall(bonded, min) {
    const b = big(bonded), m = big(min);
    return b == null || m == null || b >= m ? null : m - b;
}
export const canActNow = (proxies) => (proxies || []).some(p => Number(p.delay || 0) === 0 && canManage(p.type));

// ── rewards (the staking-rewards body) ──
export function rewardsFrom(body) {
    if (!body || typeof body !== 'object' || body.error) return { state: 'failed' };
    const list = Array.isArray(body.unclaimed) ? body.unclaimed : [];
    const total = body.summary && body.summary.unclaimedTotal != null ? Number(body.summary.unclaimedTotal) : 0;
    // A list that is not fresh (never computed, or its run failed) is not a zero: it stays "checking".
    if ((body.unclaimedComputing || body.unclaimedFresh === false) && !list.length && !(total > 0)) return { state: 'checking' };
    const eras = list.map(r => Number(r.era)).filter(Number.isFinite);
    return { state: 'ok', total: String(Number.isFinite(total) ? total : 0), count: list.length, oldestEra: eras.length ? Math.min(...eras) : null };
}

// ── warnings (4.5) ──
const PROBLEM = new Set(['offline', 'disabled', 'reported-offline', 'commission100', 'leaving']);
const notEarning = (t) => t.state !== 'active' || (t.flags || []).some(f => PROBLEM.has(f));
const statusRow = (status, id) => (status && Array.isArray(status.rows) ? status.rows.find(r => r.id === id) : null);
const act = (id, label, route, extra = {}) => ({ id, label, route, ...extra });
const ACTIONS = Object.freeze({
    seeStatus: 'See status', checkNode: 'Check my node', bondMore: 'Bond more', continueSetup: 'Continue setup', setCommission: 'Set commission',
    changePayee: 'Change where rewards go', chooseValidators: 'Choose validators', payOut: 'Pay out'
});

// The ordered warnings of one row, W1 to W11. The first that is not chipOnly is the row's panel.
export function stashWarnings(row, ctx = {}) {
    const out = [];
    if (!row || row.failed) return out;
    const L = ctx.limits || {}, c = row.chain || {}, st = row.status, same = ctx.isSame || eq;
    const push = (id, tone, text, action, extra = {}) => out.push({ id, tone, text, action, ...extra });
    const stash = row.stash;
    if (row.kind === 'validator') {
        if (st) {
            const slashed = statusRow(st, 'offences');
            if (st.state === 'disabled') push('W1', 'error', STASH_COPY['MS-20a'], act('see-status', ACTIONS.seeStatus, hubOf(stash)));
            else if (slashed && slashed.word === 'Slashed') {
                const m = /Slashed in era (\d+)/.exec(String(slashed.text || ''));
                push('W1', 'error', stashCopy('MS-20b', { n: m ? m[1] : (st.era && st.era.active != null ? st.era.active : '') }), act('see-status', ACTIONS.seeStatus, hubOf(stash)));
            }
            const online = statusRow(st, 'online');
            if (online && online.word === 'Offline') push('W2', 'error', STASH_COPY['MS-21'], act('check-node', ACTIONS.checkNode, '/validate/node#node-step-check'));
        }
        const short_ = bondShortfall(c.bonded, L.minValidatorBond);
        if (short_ != null) {
            push('W3', 'wait', stashCopy('MS-22', { bonded: pdex(c.bonded), min: pdex(L.minValidatorBond), short: pdex(short_) }),
                act('bond-more', ACTIONS.bondMore, manageOf(stash), { form: 'bondExtra', prefill: short_.toString() }));
        }
        if (st && (st.state === 'bonded-no-keys' || st.state === 'keys-not-validating')) {
            push('W4', 'wait', stashCopy('MS-23', { missing: STASH_COPY[st.state === 'bonded-no-keys' ? 'MS-23a' : 'MS-23b'] }), act('continue-setup', ACTIONS.continueSetup, '/validate/setup'));
        }
        if (L.minCommission != null && c.commission != null && Number(c.commission) < Number(L.minCommission)) {
            push('W5', 'wait', stashCopy('MS-24', { c: perbillToPercent(c.commission), min: perbillToPercent(L.minCommission) }),
                act('set-commission', ACTIONS.setCommission, manageOf(stash), { form: 'commission' }));
        }
    }
    if (c.payeeRead !== false && c.payee && c.payee.kind === 'none') {
        push('W6', 'wait', STASH_COPY['MS-25'], row.kind === 'validator'
            ? act('change-payee', ACTIONS.changePayee, manageOf(stash), { form: 'payee' })
            : act('change-payee', ACTIONS.changePayee, '/stake', { intent: 'rewards' }));
    }
    const nom = row.nominator;
    if (row.kind === 'nominator' && nom && nom.nominating) {
        const targets = nom.targets || [];
        if (!targets.length) push('W7', 'wait', STAKE_COPY['SC-140'], act('choose-validators', ACTIONS.chooseValidators, '/stake', { intent: 'validators' }));
        else {
            const k = targets.filter(notEarning).length;
            if (k) push('W8', 'wait', (k === 1 ? STAKE_COPY['SC-160s'] : STAKE_COPY['SC-160']).replace('{k}', String(k)).replace('{n}', String(targets.length)),
                act('edit-validators', STAKE_COPY['NM-01'], '/stake', { intent: 'validators' }));
        }
    }
    const r = row.rewards;
    if (r && r.state === 'ok' && r.count > 0 && r.oldestEra != null && L.historyDepth != null && L.currentEra != null) {
        const left = Number(r.oldestEra) + Number(L.historyDepth) - Number(L.currentEra);
        if (left > 0 && left <= 7) {
            const eraSeconds = Number(L.eraSeconds) > 0 ? Number(L.eraSeconds) : FALLBACK_SESSIONS_PER_ERA * FALLBACK_SESSION_SECONDS;
            push('W9', 'wait', stashCopy('MS-26', { n: r.oldestEra, t: aboutDuration(left * eraSeconds).replace(/^about /, '') }), act('pay-out', ACTIONS.payOut, '/wallet', { intent: 'payout' }));
        }
    }
    if (row.kind === 'inactive' && !out.length && (big(c.bonded) || 0n) > 0n) {
        push('W10', 'wait', STASH_COPY['MS-27'], act('choose-validators', ACTIONS.chooseValidators, '/stake', { intent: 'validators' }));
    }
    if (row.kind === 'validator' && row.controller && !same(row.controller, stash)) push('W11', 'wait', 'Legacy controller', null, { chipOnly: true });
    return out;
}

// ── who can act (4.7) ──
export function rowRole(row, ctx = {}) {
    const same = ctx.isSame || eq, active = ctx.active;
    if (row.multisig) return 'multisig';
    if (row.via === 'proxy') return 'proxy';
    if (row.via === 'controller') return active && row.account && same(active, row.account) ? 'active' : 'controller';
    return active && same(active, row.stash) ? 'active' : 'other';
}

// ── facts (4.4) ──
function factsOf(row, ctx, warned) {
    const L = ctx.limits || {}, c = row.chain || {}, st = row.status;
    const f = [];
    const bonded = { id: 'bonded', label: STASH_COPY['MS-07a'], value: `${pdex(c.bonded)} PDEX`, sub: null, chip: null };
    if (row.kind === 'validator' && L.minValidatorBond != null) {
        bonded.sub = stashCopy('MS-08a', { min: pdex(L.minValidatorBond) });
        if (bondShortfall(c.bonded, L.minValidatorBond) != null) bonded.chip = { tone: 'wait', word: 'Below minimum' };
    }
    f.push(bonded);
    if ((big(c.unlocking) || 0n) > 0n) f.push(unlockingFact(c, ctx));
    if (row.kind === 'validator') {
        const k = statusRow(st, 'keys');
        const keys = k && k.word ? { word: k.word, tone: k.tone } : c.nextKeys ? { word: 'Registered', tone: 'neutral' } : { word: 'None', tone: 'wait' };
        f.push({ id: 'keys', label: STASH_COPY['MS-07c'], word: keys.word, tone: keys.tone, hex: c.nextKeys ? String(c.nextKeys).slice(0, 10) : null });
        f.push({ id: 'commission', label: STASH_COPY['MS-07d'], value: c.commission != null ? perbillToPercent(c.commission) : STASH_COPY['MS-08h'], chip: null });
        const tile = st && Array.isArray(st.tiles) ? st.tiles.find(t => t.id === 'nominators') : null;
        const value = !tile ? STASH_COPY[row.statusFailed || st ? 'MS-08h' : 'MS-08g'] : !tile.value ? STASH_COPY['MS-08h'] : tile.value === 'Not counted' ? STASH_COPY['MS-08c'] : tile.note ? `${tile.value}, ${tile.note}` : tile.value;
        f.push({ id: 'nominators', label: STASH_COPY['MS-07e'], value });
    } else {
        const targets = row.nominator && row.nominator.nominating ? row.nominator.targets || [] : [];
        const active = targets.filter(t => t.state === 'active').length;
        const value = !targets.length ? STASH_COPY['MS-05n']
            : L.maxNominations != null ? stashCopy('MS-08d', { n: targets.length, max: L.maxNominations, a: active }) : stashCopy('MS-05', { a: active, n: targets.length });
        f.push({ id: 'validators', label: STASH_COPY['MS-07f'], value });
    }
    f.push({ id: 'payee', label: STASH_COPY['MS-07g'], value: c.payeeRead === false ? STASH_COPY['MS-08h'] : payeeLabel(c.payee) });
    const r = row.rewards || { state: 'checking' };
    let rv, positive = false;
    if (r.state === 'failed') rv = STASH_COPY['MS-08h'];
    else if (r.state !== 'ok') rv = STASH_COPY['MS-08g'];
    else if (Number(r.total) > 0) {
        const x = Number(r.total).toLocaleString('en-US', { maximumFractionDigits: 4 });
        rv = r.count === 1 ? stashCopy('MS-08es', { x }) : stashCopy('MS-08e', { x, e: r.count });
        positive = !warned;
    } else rv = STASH_COPY['MS-08f'];
    f.push({ id: 'rewards', label: STASH_COPY['MS-07h'], value: rv, positive });
    return f;
}

// The Unlocking fact: MS-08b, or with the era read (ctx.era { active, current, start, eraMs }, ctx.now) the countdown to
// the soonest pending chunk, CD-21 (spec 2026-11-29 section 5). pending: the chunks for the row's CD-20 lines; cd: what
// the page draws and the shared tick rewrites. Display only: the menu still offers Unbond or withdraw as before.
function unlockingFact(c, ctx) {
    const plain = { id: 'unlocking', label: STASH_COPY['MS-07b'], value: stashCopy('MS-08b', { x: pdex(c.unlocking) }), cd: null, pending: [], eraMs: null };
    const e = ctx.era;
    if (!e || !Array.isArray(c.chunks) || !c.chunks.length || !(Number(e.eraMs) > 0)) return plain;
    const s = unbondingSchedule({ chunks: c.chunks, currentEra: e.current, activeEra: e.active, activeEraStart: e.start, eraMs: e.eraMs, now: ctx.now == null ? Date.now() : ctx.now });
    const next = s.pending.find(p => p.eta != null);
    if (!next) return plain;
    const cd = { eta: next.eta, basis: next.basis, form: 'next', amount: pdex(c.unlocking), eraMs: s.eraMs };
    return { ...plain, value: countdownText(cd, ctx.now == null ? Date.now() : ctx.now), cd, pending: s.pending, eraMs: s.eraMs };
}

// ── the row menu (4.6): every item opens an existing flow; none of them signs here ──
function menuOf(row, ctx, role, rewardsDue) {
    const c = row.chain || {}, same = ctx.isSame || eq, stash = row.stash;
    const link = (id, label, extra) => ({ id, label, ...extra });
    const tail = [link('account', 'View account', { route: `/account/${stash}` }), link('copy', 'Copy address', { copy: stash })];
    const status = row.kind === 'validator' ? [link('status', 'View status', { route: hubOf(stash) })] : [];
    if (role !== 'active') {
        const m = status.concat(tail);
        if (role === 'other' || role === 'controller') m.push(link('switch', STASH_COPY['MS-50'], { address: row.account, source: row.source || '' }));
        return m;
    }
    const unbond = link('unbond', 'Unbond or withdraw', { route: '/unstake', intent: 'unstake' });
    const payOut = rewardsDue ? [link('pay-out', 'Pay out rewards', { route: '/wallet', intent: 'payout' })] : [];
    if (row.kind === 'validator') {
        const state = { stash, controller: row.controller || stash, proxies: [] };
        const mm = manageMenu(liveMenuState(row.status && row.status.state, c.validatorEntry !== false), { unlocking: (big(c.unlocking) || 0n) > 0n, blocked: !!c.blocked });
        const ok = (kind) => !signerProblem(kind, state, ctx.active, { isSame: same });
        const items = mm.actions.filter(a => a.kind !== 'chill' && ok(a.kind)).map(a => link(a.kind, a.label, { route: manageOf(stash), form: a.kind }));
        const out = items.concat(payOut, [unbond], status, tail);
        if (mm.actions.some(a => a.kind === 'chill') && ok('chill')) out.push(link('chill', 'Stop validating', { route: manageOf(stash), form: 'chill', divider: true }));
        return out;
    }
    // The stake card signs as the stash: a row reached as the controller (via 'controller') is offered none of its items.
    const asStash = row.via !== 'controller';
    const out = asStash ? [link('edit-validators', STAKE_COPY['NM-01'], { route: '/stake', intent: 'validators' }), link('stake-more', 'Stake more', { route: '/stake' })] : [];
    if (asStash && row.kind === 'nominator') out.push(link('change-payee', ACTIONS.changePayee, { route: '/stake', intent: 'rewards' }));
    if (row.kind === 'inactive') out.push(link('setup', STASH_COPY['MS-11'], { route: '/validate/setup' }));
    return out.concat(payOut, [unbond], tail);
}

// What the page draws for one row.
export function stashRowModel(row, ctx = {}) {
    if (!row || row.failed) return { stash: row && row.stash, failed: true, kind: null };
    const role = rowRole(row, ctx);
    const warnings = stashWarnings(row, ctx);
    const real = warnings.filter(w => !w.chipOnly);
    const panel = real[0] || null;
    const st = row.status, nom = row.nominator;
    const chips = [];
    let stateText = null;
    if (row.kind === 'validator') {
        chips.push({ kind: 'kind', cls: 'is-step', icon: 'bx-server', word: 'Validator' });
        if (st && st.pill) chips.push({ kind: 'state', id: 'headline', tone: st.pill.tone, word: st.pill.word });
        // Not taking new nominators: the neutral chip after the state chip (spec 2026-11-28 section 4), no longer on Commission.
        if (row.chain && row.chain.blocked) chips.push({ kind: 'nominations', tone: 'neutral', icon: 'bx-block', word: NOT_TAKING_COPY['BN-03'], title: NOT_TAKING_COPY['BN-05'] });
    } else if (row.kind === 'nominator') {
        chips.push({ kind: 'kind', cls: 'is-step', icon: 'bx-group', word: 'Nominator' });
    } else chips.push({ kind: 'kind', cls: 'is-neutral', icon: 'bx-minus-circle', word: 'Inactive' });
    if (row.kind !== 'validator') {
        const targets = nom && nom.nominating ? nom.targets || [] : null;
        if (targets) stateText = targets.length ? stashCopy('MS-05', { a: targets.filter(t => t.state === 'active').length, n: targets.length }) : STASH_COPY['MS-05n'];
        else if (nom) stateText = STASH_COPY['MS-05n'];
    }
    if (warnings.some(w => w.id === 'W11')) chips.push({ kind: 'legacy', tone: 'wait', word: 'Legacy controller' });
    const tags = [];
    if (role === 'active') tags.push({ id: 'MS-06a', label: STASH_COPY['MS-06a'] });
    if (row.multisig) tags.push({ id: 'MS-06b', label: STASH_COPY['MS-06b'] });
    if (row.via === 'proxy') tags.push({ id: 'MS-06c', label: STASH_COPY['MS-06c'] });
    if (row.via === 'controller') tags.push({ id: 'MS-06d', label: STASH_COPY['MS-06d'] });
    const name = row.name || short(row.account || row.stash);
    const rewardsDue = !!(row.rewards && row.rewards.state === 'ok' && Number(row.rewards.total) > 0);
    return {
        stash: row.stash, kind: row.kind, role, name, failed: false, chips, tags, stateText, warnings, panel,
        also: real.slice(1).map(w => ({ id: w.id, text: stashCopy('MS-28', { text: w.text }), action: w.action })),
        fix: role === 'active' && panel ? panel.action : null,
        switchTo: role === 'other' || role === 'controller'
            ? { label: STASH_COPY['MS-50'], line: stashCopy('MS-51', { name }), address: row.account, source: row.source || '' } : null,
        manageLink: role === 'proxy' ? { label: canActNow(row.proxies) ? 'Manage' : 'View status', route: hubOf(row.stash) }
            : role === 'multisig' ? { label: 'Manage', route: hubOf(row.stash), multisig: true } : null,
        menu: menuOf(row, ctx, role, rewardsDue),
        facts: factsOf(row, ctx, warnings.length > 0)
    };
}

// ── one page load (finding O1) ──
// The requests the page makes for its rows: status for validators, staking-status for nominators, rewards for every
// bonded row, one proxied-stashes call. `limited` counts the two routes behind the status limiter
// (VALIDATOR_STATUS_PER_MIN): the status route and the proxied-stashes route. Accounts that are not bonded are
// never rows, so they are never requested.
export function statusRequestPlan(rows, { proxied = false } = {}) {
    const live = (rows || []).filter(r => r && !r.failed);
    const status = live.filter(r => r.kind === 'validator').length;
    const p = proxied ? 1 : 0;
    return { status, stakingStatus: live.filter(r => r.kind === 'nominator').length, rewards: live.length, proxied: p, limited: status + p };
}
// The limiter is per IP and per worker (lib/validator-status-api.js createKeyCheckLimiter): the advertised limit
// divided by the workers, rounded down. A browser's requests spread over the workers; one worker holds all of
// them only when one connection carries them.
export function loadBudget({ requests, workers = 1, limit = 60 } = {}) {
    const w = Math.max(1, Number(workers) || 1);
    const perWorker = Math.max(1, Math.floor(limit / w));
    return { limit, perWorker, fitsOneWorker: requests <= perWorker, fitsEvenSpread: Math.ceil(requests / w) <= perWorker };
}
