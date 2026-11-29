// Not taking new nominators, the words (CEO request 2026-11-28, block new nominations; cto-team/plans/2026-11-28-block-new-nominations.md,
// D4, D5 and test 7): the word "Blocked" is retired from every screen that shows a validator's blocked flag. Each surface is
// RENDERED with the flag on, through its real module (not a source scan), and read: its visible text and its tooltips. Every one
// says "Not taking new nominators", and where it is a chip, a neutral chip with bx-block, never red, amber or blue. The setup
// stepper's own "Blocked" step word is a different thing and is not one of these surfaces.
//
// Synthetic accounts: 32 bytes of one repeated value. They belong to no one.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { encodeAddress } from '@polkadot/util-crypto';
import { escapeHtml } from '../lib/html-escape.js';
import { validatorStatusModel } from '../lib/validator-status.js';
import { renderValidatorStatus } from '../lib/validator-status-view.js';
import { validatorAddHtml } from '../lib/validator-add-view.js';
import { validatorRowHtml } from '../lib/stake-picker-view.js';
import { classifyTarget } from '../lib/nomination-status.js';
import { renderNominationStatus } from '../lib/nomination-status-view.js';
import { world, crow, chain, S1, settle } from './helpers/stashes-world.js';
import { buildState, closeWorld } from './helpers/wp3-world.js';

const addr = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
const V = addr(201), PDEX = 10n ** 12n;
const WORD = 'Not taking new nominators';
const body = (html) => { const w = new Window(); w.document.body.innerHTML = html; return w.document.body; };
// What a person can read: the text and every tooltip.
const readable = (el) => [el.textContent, ...Array.from(el.querySelectorAll('[title]')).map(e => e.getAttribute('title'))].join(' | ');
function check(el, name, { chip = true } = {}) {
    const r = readable(el);
    assert.doesNotMatch(r, /\bBlocked\b/, `${name}: "Blocked" is shown`);
    assert.ok(r.includes(WORD), `${name}: "${WORD}" is not shown`);
    if (!chip) return;
    const chips = Array.from(el.querySelectorAll('.ui-chip')).filter(c => c.textContent.trim() === WORD);
    assert.ok(chips.length >= 1, `${name}: no chip`);
    for (const c of chips) {
        assert.ok(c.classList.contains('is-neutral'), `${name}: the chip is "${c.className}", not neutral`);
        assert.ok(!/is-error|is-wait|is-info/.test(c.className), `${name}: a role colour on the chip`);
        assert.ok(c.querySelector('i.bx.bx-block'), `${name}: no bx-block icon`);
    }
}

const SNAP = { address: V, bonded: true, controller: V, ledger: { total: String(500n * PDEX), active: String(500n * PDEX) }, intent: true, prefs: { commission: 50_000_000, blocked: true },
    nextKeys: { im_online: '0x33' }, queuedKeys: { im_online: '0x33' }, inQueued: true, inSession: true, activeImOnlineKey: '0x33', disabled: false, imOnline: true, heartbeat: true, blocks: 2,
    activeEra: 500, currentEra: 500, sessionIndex: 3000, sessionProgress: 0.6, epochDuration: 1200, blockTimeMs: 12000, sessionsPerEra: 6, eraStartSession: 2998,
    exposure: { total: String(90_000n * PDEX), own: String(500n * PDEX), nominatorCount: 300, pageCount: 2 }, nextExposure: null,
    points: { points: 1200, rank: 10, of: 200 }, lastEra: { points: 7000, reward: String(37n * PDEX) }, lastSlashEra: null, incidents: [], identity: null, proxies: [] };
const PARAMS = { specVersion: 394, layout: { ok: true }, minValidatorBond: String(100n * PDEX), minCommission: 0, maxValidatorsCount: 250, medianCommission: 50_000_000 };

describe('"Blocked" is retired: every surface of the flag, rendered with it on', () => {
    test('the validator dashboard (headline, tiles, rows)', () => {
        check(body(renderValidatorStatus(validatorStatusModel(SNAP, PARAMS), { esc: escapeHtml })), 'dashboard');
    });
    test('My stashes: the row of a stopped validator, with its menu', async () => {
        const w = world({ active: S1, rows: [crow(S1, 'validator', chain({ blocked: true }))] });
        await w.mount();
        await settle();
        check(w.card(S1), 'stashes row');
    });
    test('the public validator page: blocked, and in your list on a stopped validator', () => {
        check(body(validatorAddHtml('blocked', { esc: escapeHtml })), 'validator page, blocked');
        check(body(validatorAddHtml('in-list', { esc: escapeHtml, blocked: true })), 'validator page, in your list');
    });
    test('the stake picker row (still not pressable)', () => {
        const v = { address: V, name: 'Harbour Light', active: true, commission: 5, blocked: true, selfStake: 1000, totalStake: 50000, nominatorCount: 10, exposurePages: 1, perf: null };
        const el = body(validatorRowHtml(v, { esc: escapeHtml, shortAddress: (a) => a.slice(0, 8), window: 28, full: false }));
        check(el, 'stake picker');
        const item = el.querySelector('.stake-validator-item');
        assert.equal(item.getAttribute('aria-disabled'), 'true');
        assert.equal(el.querySelectorAll('button').length, 0, 'no add button');
    });
    test('nomination status (a badge and a note, not a ui-chip)', () => {
        const t = classifyTarget({ address: V, name: null, intent: true, commission: 50_000_000, blocked: true, elected: true, inSession: true, heartbeat: true, blocks: 3, disabled: false, lastSlashEra: null, incidents: [] },
            { activeEra: 500, sessionProgress: 0.5, imOnline: true, slashRecentEras: 28, sessionStartBlock: 1 });
        check(body(renderNominationStatus({ nominating: true, targets: [t], banners: [] }, {})), 'nomination status', { chip: false });
    });
    test('the manage panel of a stopped validator (the menu, its summary line, the accept review)', async () => {
        const w = await buildState('man-nominations-accept');
        try {
            // The call's own argument name (blocked: No) is the chain's and is shown on purpose; the retired word is "Blocked".
            assert.doesNotMatch(readable(w.el), /\bBlocked\b/, 'manage review');
        } finally { await closeWorld(w); }
        const m = await buildState('man-idle', { api: { blocked: true } });
        try {
            assert.doesNotMatch(readable(m.el), /\bBlocked\b|nominations blocked/);
            assert.match(m.el.textContent, /Commission: 5%, not taking new nominators\./);
        } finally { await closeWorld(m); }
    });
});
