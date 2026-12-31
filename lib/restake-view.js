// The Stake again dialog (#restake-modal, issue #338): the amount, what happens to each chunk, the refusals and the result.
// It reads the chain itself at every opening and again at the press, and signs nothing: check() gives script.js
// submitRestakeTx what to hand to submitSignedTx, or null. The rules and the words are lib/restake.js.
//
//   onContinue({ address, planck, read })   the hand over to choosing validators in the same transaction. Without it the
//   button RS-51 is not drawn, and an account without validators stakes again without them (RS-52, asked first). A multisig
//   never gets it: its last approval can come days later, over validators it chose meanwhile.
//   unknown()   the results nobody knows (createUnknownResults), one memory with the Stake card
//   onLook(which)   leads to the list where such a transaction can be looked up: 'events' or 'pending'
//
// Tested in test/restake-view.test.js.
import { restakeCopy as t, readRestake, restakeTotals, restakeLimit, restakeSplit, restakeCheck, restakeNominate, restakeState, restakePlan,
    restakeChanged, restakeParams, restakeFailure, buildRestakeTx, isLost, createUnknownResults, unknownText, unknownPlace } from './restake.js';
import { planckToPdexText, planckToPdexGrouped as fig, stakeCopy, STAKE_NOT_LOADED, LEDGER_UNSETTLED } from './stake-plan.js';
import { createStakeFee, estimateFee, stakeFeeHtml, copyFundAddress, STAKE_FEE_DELAY_MS } from './stake-fee.js';
import { PAYOUT_CHECK_MS, CHECK_LATE_TEXT, ACCOUNT_CHANGED_TEXT, withinTime } from './sign-wait.js';
import { unbondingSchedule } from './lock-actions.js';
import { cdHtml } from './countdown-text.js';
import { stateHtml, loadFailedHtml, linePanelHtml, setHint } from './ui-parts.js';
import { allowSign, clearDrafts } from './close-control.js';

const LOOK_AGAIN_MS = 6000;   // while the read has not reached the account's own action: about one block

export function createRestakeDialog({ root, api, data, connected, same, esc, short, duration, tracked = () => null, revision = () => null, multisig = () => false,
    chooseValidators = () => {}, settle = async () => {}, onContinue = null, onLook = () => {}, touch = () => {}, copyText = null, estimate = estimateFee, now = Date.now, checkMs = PAYOUT_CHECK_MS,
    feeDelayMs = STAKE_FEE_DELAY_MS, setTimer = (f, ms) => setTimeout(f, ms), clearTimer = (x) => clearTimeout(x), unknown = ((mine) => () => mine)(createUnknownResults({ same, now })) }) {
    const el = (id) => root.querySelector('#' + id);
    const field = el('restake-amount-input'), box = el('restake-ready-input'), sign = el('submit-restake-tx-btn'), error = el('restake-modal-error');
    const show = (id, on) => { el(id).hidden = !on; };
    const drawn = new Map();   // what each part holds, so a part that did not change keeps its focus and its scroll
    const html = (id, x) => { const e = el(id); if (!e || drawn.get(id) === x) return; drawn.set(id, x); e.innerHTML = x; };
    // The pink button of a step that signs nothing: in the page only while it is the one to press.
    const primary = (slot, id, on, words, off = false) => { show(slot, on); html(slot, on ? `<button type="button" id="${id}" class="validate-primary">${esc(words)}</button>` : ''); if (on) el(id).disabled = off; };
    // phase: 'loading', 'failed', 'ready' or 'done'. opening: a late answer of an older one is dropped. spent: this opening has sent.
    let s = { opening: 0, phase: 'loading', address: null, read: null, bare: false, held: false, spent: false, touched: false, planck: null, timer: null, own: null };

    const isOpen = () => root.style.display !== 'none';
    const held = () => unknown().info(s.address, s.read, s.own && s.own.entry);   // another Stake again that may still land; not the one of this opening
    const state = () => (s.phase !== 'ready' ? { id: s.phase, signable: false } : restakeState(s.read, { address: s.address, connected: connected(), same,
        tracked: tracked(s.address), unknown: !!held(), unsettled: ((data() || {}).staking || {}).ledgerRead === LEDGER_UNSETTLED }));
    const amount = () => restakeCheck(field.value, { read: s.read, includeReady: box.checked });
    const waitText = () => (s.read.bondingDuration > 0 && s.read.eraMs > 0 ? duration(s.read.bondingDuration * s.read.eraMs) : null);

    const fee = createStakeFee({
        target: () => {
            if (!isOpen() || !state().signable) return null;
            const c = amount();
            return c.ok ? { key: `${s.opening}:${s.address}:${c.planck}`, address: s.address, planck: c.planck } : null;
        },
        api, multisig, delayMs: feeDelayMs,
        estimate: (node, x) => estimate(node, buildRestakeTx(node, restakePlan(x.planck)), x.address),
        paint: (x) => html('restake-fee', stakeFeeHtml(x, esc))
    });

    // One line under the form: 'note' for what is no failure (declined, changed, late), 'error' for a refusal.
    function say(text, kind = 'note') {
        setHint(error, text ? kind : '', text || '');
        error.setAttribute('role', kind === 'error' ? 'alert' : 'status');
        error.style.display = text ? 'block' : 'none';
    }

    const REFUSAL = {
        connect: () => ['is-info', 'bx-wallet', esc(t('RS-72'))],
        tracked: () => ['is-info', 'bx-info-circle', esc(stakeCopy('SC-141', { n: tracked(s.address).block }))],
        unknown: () => { const x = held(), to = unknownPlace(x); return ['is-info', 'bx-info-circle', `${esc(unknownText(x))} <button type="button" class="validate-text-btn" data-restake-look="${to.which}">${esc(to.text)}</button>`]; },
        unsettled: () => ['is-warn', 'bx-error', esc(STAKE_NOT_LOADED)],
        'validating-unknown': () => ['is-warn', 'bx-error', esc(STAKE_NOT_LOADED)],
        none: () => ['is-info', 'bx-info-circle', esc(t('RS-80b'))],
        controller: () => ['is-info', 'bx-info-circle', esc(t('RS-40', { short: short(s.read.controller) }))],
        validator: () => ['is-info', 'bx-info-circle', `${esc(t('RS-41'))} <a class="item-link" href="/validate">${esc(t('RS-42'))}</a>`]
    };
    function statusHtml(id) {
        if (id === 'loading') return `<div aria-busy="true">${stateHtml('loading', t('RS-70'), { esc })}</div>`;
        if (id === 'failed') return loadFailedHtml({ title: '', detail: t('RS-71'), retryId: 'restake-retry', esc });
        if (id === 'done') return linePanelHtml('is-ok', 'bx-check', esc(t('RS-73', { amount: fig(s.planck) })), ' role="status"');
        return REFUSAL[id] ? linePanelHtml(...REFUSAL[id](), ' role="status"') : '';
    }

    // Each chunk with its date (the wording of the Unstake dialog's list) and what the amount does to it.
    function splitHtml(split) {
        const r = s.read, at = now(), plan = unbondingSchedule({ chunks: r.chunks, currentEra: r.currentEra, activeEra: r.activeEra, activeEraStart: r.activeEraStart, eraMs: r.eraMs || 0, now: at });
        const when = (c) => {
            if (c.ready) return esc(t('RS-12'));
            const p = plan.pending.find(x => x.era === Number(c.era));
            return cdHtml({ eta: p.eta, basis: p.basis, form: 'short', era: c.era, eraMs: r.eraMs }, at);
        };
        const what = (c) => (!c.back ? t(c.ready ? 'RS-14d' : 'RS-14c') : !c.stays ? t('RS-14a') : t(c.ready ? 'RS-14e' : 'RS-14b', { back: fig(c.back), stays: fig(c.stays) }));
        return split.rows.filter(c => !c.ready || box.checked).map(c => `<li data-restake-chunk><span class="restake-chunk"><strong>${esc(fig(c.value))} PDEX</strong> <span class="ui-caption">${when(c)}</span></span>`
            + `<span class="restake-result${c.back ? '' : ' is-same'}" data-restake-result>${esc(what(c))}</span></li>`).join('');
    }

    function afterText(c) {
        if (!c.ok) return '';
        const after = restakeSplit(s.read, c.planck);
        return after.unstaking > 0n ? t('RS-16', { staked: fig(after.active), unstaking: fig(after.unstaking) }) : t('RS-16b', { staked: fig(after.active) });
    }
    function factsHtml(nominating) {
        const wait = waitText(), lines = [t(nominating ? 'RS-17' : 'RS-17b'), wait ? t('RS-18', { wait }) : t('RS-18b')];
        if (nominating) lines.push(t('RS-30', { n: s.read.targets.length }));
        return lines.map((x) => `<p>${esc(x)}</p>`).join('');
    }

    function drawForm(st) {
        const r = s.read, totals = restakeTotals(r), c = amount(), nominating = st.id === 'nominating', wait = waitText(), many = multisig();
        if (!c.ok) s.bare = false;
        el('restake-active').textContent = `${fig(r.active)} PDEX`;
        el('restake-unstaking').textContent = `${fig(totals.pending)} PDEX` + (totals.count ? ` ${t('RS-11n', { n: totals.count })}` : '');
        el('restake-ready').textContent = `${fig(totals.ready)} PDEX`;
        show('restake-ready-row', totals.ready > 0n);
        // The amount: nothing typed yet is no mistake.
        const wrong = !c.ok && s.touched;
        setHint(el('restake-amount-hint'), wrong ? 'error' : '', wrong ? c.text : '');
        if (wrong) field.setAttribute('aria-invalid', 'true'); else field.removeAttribute('aria-invalid');
        const fix = wrong ? c.fix : null;
        show('restake-amount-fix', !!fix); el('restake-amount-fix').textContent = fix ? fix.text : '';
        // Finished PDEX goes back only when it is asked for.
        show('restake-ready-check', totals.ready > 0n);
        box.disabled = s.held || totals.onlyReady;
        el('restake-ready-label').textContent = t('RS-21', { ready: fig(totals.ready) });
        const taken = totals.ready > 0n && box.checked;
        show('restake-ready-note', taken);
        el('restake-ready-note').textContent = taken ? `${wait ? t('RS-22', { wait }) : t('RS-22b')} ${totals.onlyReady ? t('RS-24') : t('RS-23', { ready: fig(totals.ready) })}` : '';
        const rows = r.chunks.length - (box.checked ? 0 : r.chunks.length - totals.count);
        show('restake-split', rows > 1);
        el('restake-split-note').textContent = rows > 1 ? t('RS-15') : '';
        if (rows > 4) el('restake-split-list').setAttribute('tabindex', '0'); else el('restake-split-list').removeAttribute('tabindex');   // it scrolls by itself
        html('restake-split-list', rows > 1 ? splitHtml(restakeSplit(r, c.ok ? c.planck : 0n)) : '');
        html('restake-facts', factsHtml(nominating));
        el('restake-after').textContent = afterText(c);
        // Without validators: why, then the question before it is staked without them.
        const line = (id, cls, params) => linePanelHtml(cls, cls === 'is-warn' ? 'bx-error' : 'bx-info-circle', esc(t(id, params)));
        const next = !nominating && onContinue && !many && !r.controllerOnly ? restakeNominate(r, c.ok ? c.planck : 0n, restakeLimit(r, box.checked)) : null;
        html('restake-panel', nominating || s.bare ? '' : line('RS-31', 'is-warn') + (r.controllerOnly ? line('RS-43', 'is-info') : ''));
        html('restake-ask', !nominating && s.bare ? line('RS-32', 'is-warn', { amount: fig(c.planck) }) : '');   // beside its button, so it is never out of sight
        const short = next && !next.ok && next.text && c.ok && !s.bare ? next : null;
        el('restake-min-hint').textContent = short ? short.text : '';
        show('restake-min-hint', !!short); show('restake-min-fix', !!(short && short.fix)); el('restake-min-fix').textContent = short && short.fix ? short.fix.text : '';
        const ask = !nominating && !s.bare;
        primary('restake-continue', 'restake-continue-btn', !!next && ask, t('RS-51'), s.held || !(next && next.ok && c.ok));
        if (many && ask && !r.controllerOnly) { show('restake-continue', true); html('restake-continue', `<p class="stake-hint">${esc(t('RS-56'))}</p>`); }
        show('restake-multisig', many); el('restake-multisig').textContent = many ? t('RS-57') : '';
        show('restake-bare-btn', ask); el('restake-bare-btn').disabled = s.held || !c.ok;
        show('restake-back-btn', !nominating && s.bare);
        show('submit-restake-tx-btn', nominating || s.bare);
        if (!s.held) sign.textContent = t(nominating ? 'RS-50' : 'RS-53');
        allowSign(sign, c.ok && !s.held);
        fee.refresh();
        touch();
    }

    function render() {
        const st = state();
        html('restake-status', st.signable ? '' : statusHtml(st.id));
        show('restake-form', st.signable); show('restake-actions', st.signable);
        primary('restake-pick', 'restake-pick-btn', st.id === 'done' && !s.read.controllerOnly, t('RS-74'));
        for (const id of ['restake-amount-input', 'restake-max-btn', 'restake-amount-fix', 'restake-min-fix', 'restake-back-btn']) el(id).disabled = s.held;
        if (st.signable) drawForm(st); else { show('submit-restake-tx-btn', false); allowSign(sign, false); fee.refresh(); }
        // The own action, a result nobody knows, or an unsettled bond: look again by itself.
        if (s.timer) { clearTimer(s.timer); s.timer = null; }
        if (['tracked', 'unknown', 'unsettled'].includes(st.id)) { const mine = s.opening; s.timer = setTimer(() => { if (mine === s.opening && isOpen()) load(true); }, LOOK_AGAIN_MS); }
    }

    // A new read as what the dialog shows. Only finished amounts left: they are the only ones there are to take.
    function take(read) {
        if (s.read && read && restakeTotals(s.read).onlyReady && !restakeTotals(read).onlyReady) box.checked = false;
        s.read = read; s.phase = 'ready';
        if (read && restakeTotals(read).onlyReady) box.checked = true;
    }
    async function load(quiet = false) {
        const mine = s.opening, node = api();
        if (!quiet) { s.phase = 'loading'; render(); }
        try {
            if (!node) throw new Error('No connection.');
            const said = await settle(s.address);   // an earlier transaction the final chain has answered holds nobody back
            if (mine !== s.opening) return;
            const read = await withinTime(readRestake(node, s.address), checkMs);
            if (mine !== s.opening || !isOpen() || s.held) return;
            take(read);
            if (said) say(said);
        } catch (e) {
            if (mine !== s.opening || !isOpen() || s.held) return;
            if (!quiet) s.phase = 'failed';
        }
        render();
    }

    // ready: opened from the finished row, so its box is ticked. planck: back from choosing validators, with the amount kept for
    // the same account; it is judged on the new read like a typed one.
    async function open({ ready = false, planck = null, address = null } = {}) {
        if (s.timer) clearTimer(s.timer);
        s = { opening: s.opening + 1, phase: 'loading', address: data().address, read: null, bare: false, held: false, spent: false, touched: false, planck: null, timer: null, own: null };
        field.value = ''; box.checked = !!ready; clearDrafts(root); say('');
        if (planck != null && same(address, s.address)) { field.value = planckToPdexText(planck); field.dataset.draft = '1'; s.touched = true; }
        root.style.display = 'flex';
        el('restake-title').focus();
        await load();
    }
    const close = () => { clearDrafts(root); root.style.display = 'none'; fee.refresh(); };
    const hold = (on) => { s.held = on; render(); };

    // The press: the chain is read again inside the attempt (hold) and compared with what is shown. Anything that changed is
    // drawn and said, and nothing is signed. Else what submitSignedTx needs.
    async function check(attempt) {
        const mine = s.opening, st = state(), c = st.signable && !s.spent && !s.held ? amount() : null;
        if (!c || !c.ok || !(st.id === 'nominating' || s.bare)) { render(); return null; }
        const node = api(), session = revision(), before = s.read, live = () => mine === s.opening && attempt.wanted();
        say(''); hold(true);
        let read;
        try { read = await withinTime(readRestake(node, s.address), checkMs); } catch (e) { if (live()) say(CHECK_LATE_TEXT); return null; }
        if (!live()) return null;
        if (!same(connected(), s.address) || revision() !== session) { say(ACCOUNT_CHANGED_TEXT); return null; }
        if (api() !== node) { say(CHECK_LATE_TEXT); return null; }
        const changed = restakeChanged(before, read);
        take(read);
        if (changed) { s.bare = false; s.touched = true; }
        const after = state(), again = after.signable ? amount() : null;
        if (changed || !again || !again.ok || again.planck !== c.planck) {
            render();
            if (changed || after.signable) say(t(changed || 'RS-90'));
            return null;
        }
        s.planck = c.planck;
        const nominating = after.id === 'nominating';
        return {
            address: s.address, revision: session, plan: restakePlan(c.planck), idleText: t(nominating ? 'RS-50' : 'RS-53'),
            params: restakeParams({ nominating, planck: c.planck, eraText: read.eraMs ? duration(read.eraMs) : null }),
            ...results(mine, nominating, s.address, read, c.planck)
        };
    }

    // What the transaction did, for the opening it was signed in. Whether that is known (unknown) counts for every later one too.
    function results(mine, nominating, address, read, planck) {
        let sent = false;
        const sending = s.own = unknown().begin(address, read, planck);
        const here = () => mine === s.opening && isOpen();
        const over = () => { s.spent = true; if (mine === s.opening) s.own = null; close(); };   // lost: from now on it holds this opening back too
        return {
            beforeBroadcast(signed) { sending.handed(signed); },   // the last step before it is sent
            onStage(stage, model = {}) {
                if (stage === 'broadcast') sent = true;
                sending.stage(stage, model.key);
                if (here() && isLost(stage) && sending.sent()) over();
            },
            onError(message, model = {}) {
                if (!here()) return;
                if (model.stage === 'cancelled') return say(message);
                if (sending.sent() && isLost(null, model.key)) return over();   // it may still have gone through; the status card says so
                say(restakeFailure({ ...model, text: message || model.text }, { sent }), 'error');
                if (sent) load(true);
            },
            onSuccess() {
                if (!here()) return;
                s.spent = true;
                if (nominating) return close();
                s.phase = 'done'; field.value = ''; clearDrafts(root); say(''); render();
                el(s.read.controllerOnly ? 'restake-title' : 'restake-pick-btn').focus();
            },
            // A multisig's own review: gone once a signature is recorded, kept when it was closed with nothing sent. A recorded
            // approval can still run, so it holds back a second proposal.
            // Closed with a text: a signature was sent and nobody knows what it did (lib/multisig-view.js).
            onMultisigEnd(outcome, info = {}) {
                const lost = outcome === 'closed' && !!info.text;
                if (lost || outcome === 'approved') unknown().mark(address, read, { planck, kind: lost ? 'review' : 'proposal' });
                if (here() && (lost || outcome === 'approved')) over();
            }
        };
    }

    const enter = (planck) => { field.value = planckToPdexText(planck); field.dataset.draft = '1'; s.touched = true; say(''); render(); };
    field.addEventListener('input', () => { s.touched = true; say(''); render(); });
    box.addEventListener('change', () => { say(''); render(); });
    root.addEventListener('click', (e) => {
        const b = e.target.closest ? e.target.closest('button') : null;
        if (!b || b.disabled) return;
        if (b.getAttribute('data-stake-action') === 'copy-address') return void copyFundAddress(b, copyText);
        if (b.id === 'restake-retry') { load(); el('restake-title').focus(); return; }
        if (b.hasAttribute('data-restake-look')) { close(); onLook(b.getAttribute('data-restake-look')); return; }
        if (b.id === 'restake-pick-btn') { close(); chooseValidators(); return; }
        if (s.phase !== 'ready' || s.held || !state().signable) return;
        const c = amount(), limit = restakeLimit(s.read, box.checked);
        if (b.id === 'restake-max-btn') enter(limit);
        else if (b.id === 'restake-amount-fix' && c.fix) { enter(c.fix.planck); field.focus(); }
        else if (b.id === 'restake-min-fix' && c.ok) { const m = restakeNominate(s.read, c.planck, limit); if (m.fix) { enter(m.fix.planck); field.focus(); } }
        else if (b.id === 'restake-bare-btn' && c.ok) { s.bare = true; say(''); render(); sign.focus(); }
        else if (b.id === 'restake-back-btn') { s.bare = false; say(''); render(); el('restake-bare-btn').focus(); }
        else if (b.id === 'restake-continue-btn' && onContinue && !multisig() && c.ok && restakeNominate(s.read, c.planck, limit).ok) onContinue({ address: s.address, planck: c.planck, read: s.read });
    });

    // settled: the attempt of holdingDialog is over and the buttons are back.
    return { open, check, settled: () => { if (isOpen()) hold(false); else s.held = false; }, close };
}
