// #198 Payouts health: the opt-in 'payouts-behind' validator alert. Spec: cto-team/design/payouts-197-199-spec.md
// 4.7 and acceptance 4.8.6, 4.8.7.
//
//   lib/validator-alerts.js       the kind, the observation fields, the crossing rule, the mail and confirm line
//   lib/validator-alerts-run.js   reserved only for the follows whose threshold matches
//   lib/validator-alerts-api.js   payoutsBehind in the subscribe body (3, 7, 14, 28 or absent)
//   lib/validator-alerts-view.js  the checkbox and the select under the email field
//   db.js                         validator_alert_follows.payouts_behind_eras (nullable, null is off)
//
// Every account is 32 bytes of one repeated value at prefix 88 and belongs to no one; every email address is on
// example.com.

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { Window } from 'happy-dom';
import { encodeAddress, decodeAddress } from '@polkadot/util-crypto';
import * as db from '../db.js';
import {
    ALERT_KINDS, PAYOUTS_BEHIND_ERAS, PAYOUTS_BEHIND_DEFAULT, observationFromStatus, detectValidatorEvents, mergeBaseline, alertMail, confirmMail
} from '../lib/validator-alerts.js';
import { runValidatorAlertsTick, MAX_OBSERVATION_AGE_MS } from '../lib/validator-alerts-run.js';
import { registerValidatorAlertRoutes, createValidatorAlertLimiters } from '../lib/validator-alerts-api.js';
import { renderAlertsControl, mountAlertsControl } from '../lib/validator-alerts-view.js';
import { escapeHtml } from '../lib/html-escape.js';

const addr = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
const S1 = addr(91);
const ORIGIN = 'https://explorer.example.com';
const parseAddress = (a) => { try { return encodeAddress(decodeAddress(a), 88); } catch (e) { return null; } };

const dirs = [];
function fresh() {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pdex-payouts-behind-'));
    dirs.push(d);
    db.initDb(d, true);
}
after(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* best effort */ } } });

const obs = (o = {}) => ({
    stash: S1, block: 1000, era: 700, session: 60, progress: 0.1, intent: true, elected: true, inSession: true, disabled: false,
    heartbeat: true, blocks: 3, lastSlashEra: 'none', commission: 50_000_000, keys: 'k1',
    unpaidEras: 0, oldestUnpaidEra: null, expiresInEras: null, ...o
});
const behind = (u, o = {}) => obs({ unpaidEras: u, oldestUnpaidEra: 690, expiresInEras: 75, ...o });
const kinds = (events) => events.map(e => e.kind);

describe('the kind, the choices and the observation', () => {
    test('ALERT_KINDS gains payouts-behind; the choices are 3, 7, 14 and 28, default 7', () => {
        assert.ok(ALERT_KINDS.includes('payouts-behind'));
        assert.equal(ALERT_KINDS.length, 7);
        assert.deepEqual([...PAYOUTS_BEHIND_ERAS], [3, 7, 14, 28]);
        assert.equal(PAYOUTS_BEHIND_DEFAULT, 7);
    });
    test('the observation carries the three fields from the health row, null when not fresh', () => {
        const s = { address: S1, activeEra: 700, intent: true };
        const o = observationFromStatus(s, { block: 5, payouts: { unpaidEras: 4, oldestUnpaidEra: 690, expiresInEras: 75 } });
        assert.equal(o.unpaidEras, 4);
        assert.equal(o.oldestUnpaidEra, 690);
        assert.equal(o.expiresInEras, 75);
        const n = observationFromStatus(s, { block: 5, payouts: null });
        assert.equal(n.unpaidEras, null);
        assert.equal(n.oldestUnpaidEra, null);
        assert.equal(n.expiresInEras, null);
        assert.equal(observationFromStatus(s, { block: 5 }).unpaidEras, null);
    });
    test('unpaidEras joins the carried fields: a failed read keeps the baseline', () => {
        const merged = mergeBaseline(behind(2), obs({ unpaidEras: null }));
        assert.equal(merged.unpaidEras, 2);
    });
});

describe('detection: only the crossing, never the state', () => {
    test('no event without a previous observation', () => {
        assert.deepEqual(kinds(detectValidatorEvents(null, behind(30))), []);
    });
    test('no event when the previous value is unknown', () => {
        assert.deepEqual(kinds(detectValidatorEvents(obs({ unpaidEras: null }), behind(5))), []);
        assert.deepEqual(kinds(detectValidatorEvents(behind(2), obs({ unpaidEras: null }))), []);
    });
    test('an event at each threshold crossing, with the occurrence id and the detail of the spec', () => {
        for (const T of [3, 7, 14, 28]) {
            const ev = detectValidatorEvents(behind(T - 1), behind(T, { era: 703 }));
            assert.deepEqual(kinds(ev), ['payouts-behind'], `T ${T}`);
            assert.equal(ev[0].occurrence, `payouts-behind:t${T}:b100`);
            assert.deepEqual(ev[0].detail, { threshold: T, unpaid: T, oldestEra: 690, expiresIn: 75 });
        }
    });
    test('staying behind, or rising inside one band, sends nothing', () => {
        assert.deepEqual(kinds(detectValidatorEvents(behind(3), behind(3))), []);
        assert.deepEqual(kinds(detectValidatorEvents(behind(4), behind(6))), []);
        assert.deepEqual(kinds(detectValidatorEvents(behind(6), behind(2))), []);
    });
    test('a jump over several thresholds gives one event per threshold', () => {
        const ev = detectValidatorEvents(behind(2), behind(15));
        assert.deepEqual(ev.map(e => e.detail.threshold), [3, 7, 14]);
    });
});

describe('the mail text (4.7)', () => {
    const unsub = `${ORIGIN}/api/validator-alerts/unsubscribe?token=tok`;
    const [event] = detectValidatorEvents(behind(6), behind(7, { era: 703 }));
    test('subject, title and lines exactly; the link text and footer of every other alert', () => {
        const m = alertMail(event, { origin: ORIGIN, unsubscribeUrl: unsub, name: 'Example Validator' });
        assert.equal(m.subject, 'Payouts behind: Example Validator, 7 eras unpaid');
        const L1 = 'Rewards for 7 completed eras of this validator have not been paid out. The oldest is era 690. Rewards that stay unpaid for 84 eras are lost; the oldest unpaid era is lost in 75 eras (an era is about a day).';
        const L2 = 'Nothing is paid automatically on Polkadex: someone has to send a payout. Anyone can send it, and the rewards go to the validator and its nominators. You can pay out from the explorer, or run the payout bot so it happens every era.';
        assert.ok(m.text.startsWith(`Payouts behind: Example Validator, 7 eras unpaid\n\n${L1}\n${L2}\n`), m.text);
        assert.ok(m.text.includes(`Open the validator status: ${ORIGIN}/validate/${S1}`));
        assert.ok(m.text.includes(`Unsubscribe from alerts for this validator: ${unsub}`));
        assert.ok(m.html.includes(escapeHtml(L1)));
        assert.ok(m.html.includes(escapeHtml(L2)));
        for (const body of [m.subject, m.text, m.html]) assert.ok(!/[\u2013\u2014]/.test(body), 'no dash characters');
    });
    test('without the expiry (current era unreadable) the first line says nothing about a number of eras left', () => {
        const [ev] = detectValidatorEvents(behind(6), behind(7, { era: 703, expiresInEras: null }));
        const m = alertMail(ev, { origin: ORIGIN, unsubscribeUrl: unsub, name: 'Example Validator' });
        const L1 = 'Rewards for 7 completed eras of this validator have not been paid out. The oldest is era 690. Rewards that stay unpaid for 84 eras are lost (an era is about a day).';
        assert.ok(m.text.includes(`\n${L1}\n`), m.text);
        assert.ok(m.html.includes(escapeHtml(L1)));
        for (const body of [m.subject, m.text, m.html]) assert.ok(!/null|undefined|NaN/.test(body), body);
    });
});

describe('the confirm mail', () => {
    const base = { stash: S1, confirmUrl: `${ORIGIN}/c`, unsubscribeUrl: `${ORIGIN}/u`, origin: ORIGIN };
    test('the extra line only when chosen', () => {
        const line = (n) => `You also asked for one email when the rewards of ${n} or more eras of this validator are unpaid.`;
        assert.ok(!confirmMail(base).text.includes('You also asked'));
        assert.ok(!confirmMail({ ...base, payoutsBehind: null }).text.includes('You also asked'));
        for (const n of [3, 7, 14, 28]) {
            const m = confirmMail({ ...base, payoutsBehind: n });
            assert.ok(m.text.includes(line(n)), m.text);
            assert.ok(m.html.includes(escapeHtml(line(n))));
        }
        assert.ok(confirmMail(base).text.includes('Nothing else is sent.'), 'the promise to existing follows stays');
    });
});

// ------------------------------------------------------------------ the tick, on a real database

let seq = 0;
const mail = () => `payouts${++seq}@example.com`;
function follow(email, stash, payoutsBehindEras = null) {
    const r = db.addValidatorAlertFollow({ email, stash, subscriberConfirmationToken: `sc${seq}${Math.random()}`, subscriberUnsubscribeToken: `su${seq}${Math.random()}`,
        confirmationToken: `c${Math.random()}`.slice(0, 20), unsubscribeToken: `u${Math.random()}`.slice(0, 20), payoutsBehindEras });
    db.confirmValidatorAlertFollow(r.follow.confirmationToken);
    return email;
}
function harness(observations, { now = Date.now } = {}) {
    const sent = [];
    const queue = observations.slice();
    const readObservation = async (stash) => { const next = queue.shift(); if (!next) throw new Error('replay exhausted'); return { ...next, stash }; };
    const send = async (m) => { sent.push(m); return { providerId: 'p' }; };
    const tick = () => runValidatorAlertsTick({ db, readObservation, send, origin: ORIGIN, enabled: () => true, nameOf: async () => null, now });
    return { sent, tick };
}
const tagged = (sent, email) => sent.filter(m => m.to === email && m.tag === 'validator.payouts-behind');

describe('the tick: only matching follows, never twice', () => {
    test('the follow column: written with the pending follow, null when not chosen, read with the follow', () => {
        fresh();
        const a = follow(mail(), S1, 7), b = follow(mail(), S1);
        const by = Object.fromEntries(db.getActiveValidatorAlertFollows().map(f => [f.email, f.payoutsBehindEras]));
        assert.equal(by[a], 7);
        assert.equal(by[b], null);
    });

    test('a crossing is reserved only for the follows whose threshold matches; a null column never gets it', async () => {
        fresh();
        const f3 = follow(mail(), S1, 3), f7 = follow(mail(), S1, 7), f14 = follow(mail(), S1, 14), none = follow(mail(), S1);
        const h = harness([behind(1), behind(3), behind(8)]);
        await h.tick(); await h.tick(); await h.tick();
        assert.equal(tagged(h.sent, f3).length, 1);
        assert.equal(tagged(h.sent, f7).length, 1);
        assert.equal(tagged(h.sent, f14).length, 0);
        assert.equal(tagged(h.sent, none).length, 0);
        assert.equal(h.sent.filter(m => m.to === none).length, 0, 'the follow without the setting got nothing at all');
        assert.equal(tagged(h.sent, f7)[0].subject, `Payouts behind: ${S1.slice(0, 8)}...${S1.slice(-6)}, 8 eras unpaid`);
    });

    test('subscribing while already behind sends nothing (the first observation is a baseline)', async () => {
        fresh();
        const f = follow(mail(), S1, 3);
        const h = harness([behind(20), behind(20)]);
        await h.tick(); await h.tick();
        assert.equal(tagged(h.sent, f).length, 0);
    });

    test('a second tick, and a replay after a restart, send nothing more', async () => {
        fresh();
        const f = follow(mail(), S1, 3);
        const h = harness([behind(2), behind(3), behind(3)]);
        await h.tick(); await h.tick(); await h.tick();
        assert.equal(tagged(h.sent, f).length, 1);
        // restart: a new harness over the same database replays the crossing from a lost baseline
        db.setKv(`validator-alerts:obs:${S1}`, { obs: behind(2), at: Date.now() });
        const h2 = harness([behind(3)]);
        await h2.tick();
        assert.equal(tagged(h2.sent, f).length, 0, 'the occurrence is in the sent log');
    });

    test('a validator crossing twice in one 7-era bucket mails once', async () => {
        fresh();
        const f = follow(mail(), S1, 3);
        const h = harness([behind(2, { era: 700 }), behind(3, { era: 700 }), behind(2, { era: 701 }), behind(3, { era: 702 }), behind(2, { era: 707 }), behind(3, { era: 707 })]);
        for (let i = 0; i < 6; i++) await h.tick();
        assert.equal(tagged(h.sent, f).length, 2, 'eras 700 and 702 share bucket 100; era 707 is bucket 101');
    });

    test('after a gap longer than 2 hours the kind is not sent for the gap', async () => {
        fresh();
        const f = follow(mail(), S1, 3);
        let t = 1_000_000_000_000;
        const h = harness([behind(2), behind(5)], { now: () => t });
        await h.tick();
        t += MAX_OBSERVATION_AGE_MS + 1;
        await h.tick();
        assert.equal(tagged(h.sent, f).length, 0);
    });
});

// ------------------------------------------------------------------ the subscribe route

async function boot() {
    fresh();
    const app = express();
    app.use(express.json());
    const sent = [];
    const limiters = createValidatorAlertLimiters(db, { VALIDATOR_ALERT_IP_PER_HOUR: '1000', VALIDATOR_ALERT_ADDRESS_PER_HOUR: '1000', VALIDATOR_ALERT_ADDRESS_PER_DAY: '1000' });
    const routes = registerValidatorAlertRoutes(app, {
        db, send: async (m) => { sent.push(m); return { providerId: 'p' }; }, enabled: () => true, canMint: () => true, origin: () => ORIGIN, parseAddress,
        clientIp: () => '10.0.0.1', ipRateOk: limiters.ip, addressRateOk: limiters.address, maxPerEmail: 5,
        page: ({ title, body }) => `<html><title>${escapeHtml(title)}</title><body>${body}</body></html>`,
        actionForm: (action, token, label) => `<form method="POST" action="${escapeHtml(action)}"><input type="hidden" name="token" value="${escapeHtml(token)}"><button>${escapeHtml(label)}</button></form>`,
        formBody: express.urlencoded({ extended: false, limit: '4kb' })
    });
    const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = async (body) => { const r = await fetch(`${base}/api/validator-alerts/subscribe`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); await routes.idle(); return r; };
    const close = () => new Promise((r) => { server.close(r); server.closeAllConnections && server.closeAllConnections(); });
    return { sent, post, close };
}
const confirmToken = (text) => /\/api\/validator-alerts\/confirm\?token=([0-9a-zA-Zx]+)/.exec(text)[1];

describe('POST /api/validator-alerts/subscribe with payoutsBehind', () => {
    test('3, 7, 14 or 28 is stored with the pending follow, effective on confirm, and the confirm mail has the line', async () => {
        const t = await boot();
        try {
            const r = await t.post({ email: 'pb@example.com', stash: S1, payoutsBehind: 14 });
            assert.equal(r.status, 200);
            assert.equal(t.sent.length, 1);
            assert.ok(t.sent[0].text.includes('You also asked for one email when the rewards of 14 or more eras of this validator are unpaid.'));
            const pending = db.getValidatorAlertFollowByConfirmationToken(confirmToken(t.sent[0].text));
            assert.equal(pending.payoutsBehindEras, 14);
            assert.deepEqual(db.getActiveValidatorAlertFollows(), [], 'not active until confirmed');
            db.confirmValidatorAlertFollow(confirmToken(t.sent[0].text));
            assert.equal(db.getActiveValidatorAlertFollows()[0].payoutsBehindEras, 14);
            // List-Unsubscribe headers unchanged
            assert.match(t.sent[0].headers['List-Unsubscribe'], /^<https:\/\/explorer\.example\.com\/api\/validator-alerts\/unsubscribe\?token=[0-9a-f]+>$/);
            assert.equal(t.sent[0].headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
        } finally { await t.close(); }
    });
    test('absent: the column is null and the confirm mail has no extra line', async () => {
        const t = await boot();
        try {
            const r = await t.post({ email: 'pa@example.com', stash: S1 });
            assert.equal(r.status, 200);
            assert.ok(!t.sent[0].text.includes('You also asked'));
            assert.equal(db.getValidatorAlertFollowByConfirmationToken(confirmToken(t.sent[0].text)).payoutsBehindEras, null);
        } finally { await t.close(); }
    });
    test('any other value is a 400, before anything is stored or sent', async () => {
        const t = await boot();
        try {
            for (const v of [5, 0, -3, 7.5, '7', true, null, [7], { n: 7 }]) {
                const r = await t.post({ email: 'pz@example.com', stash: S1, payoutsBehind: v });
                assert.equal(r.status, 400, JSON.stringify(v));
            }
            assert.equal(t.sent.length, 0);
            assert.equal(db.getValidatorAlertFollowByConfirmationToken('x'), null);
        } finally { await t.close(); }
    });
});

// ------------------------------------------------------------------ the control

describe('the alerts card: the opt-in under the email field', () => {
    const dom = () => { const w = new Window({ url: 'http://localhost/validate' }); const el = w.document.createElement('div'); w.document.body.appendChild(el); return { w, el }; };
    const flush = (n = 5) => new Promise(r => setTimeout(r, n));

    test('an unticked checkbox, the select with the four choices and 7 by default, and the disclosure sentence', () => {
        const { el } = dom();
        el.innerHTML = renderAlertsControl({ esc: escapeHtml, stash: S1, maxPerEmail: 5 });
        const box = el.querySelector('input[type="checkbox"]');
        assert.ok(box);
        assert.equal(box.checked, false);
        const label = el.querySelector(`label[for="${box.id}"]`);
        assert.equal(label.textContent.trim(), 'Also email me when this validator\'s rewards stay unpaid');
        const sel = el.querySelector('select');
        assert.deepEqual([...sel.options].map(o => [o.value, o.textContent]), [['3', 'for 3 eras'], ['7', 'for 7 eras'], ['14', 'for 14 eras'], ['28', 'for 28 eras']]);
        assert.equal(sel.value, '7');
        assert.ok(el.innerHTML.indexOf('type="email"') < el.innerHTML.indexOf('type="checkbox"'), 'under the email field');
        assert.ok(el.querySelector('details').textContent.includes('To change the unpaid rewards setting, unsubscribe and subscribe again.'));
        assert.ok(!/style=/.test(el.innerHTML));
    });

    test('ticked: the body gains payoutsBehind as a number; unticked: it is absent', async () => {
        for (const [tick, value, want] of [[true, '28', 28], [true, null, 7], [false, '14', undefined]]) {
            const { w, el } = dom(); const posts = [];
            await mountAlertsControl(el, { stash: S1, esc: escapeHtml, fetchJson: async () => ({ enabled: true, maxPerEmail: 5 }), postJson: async (u, b) => { posts.push(b); return { message: 'ok' }; } });
            el.querySelector('input[type="email"]').value = 'a@example.com';
            el.querySelector('input[type="checkbox"]').checked = tick;
            if (value) el.querySelector('select').value = value;
            el.querySelector('form').dispatchEvent(new w.Event('submit', { cancelable: true }));
            await flush();
            assert.equal(posts.length, 1);
            if (want === undefined) assert.deepEqual(posts[0], { email: 'a@example.com', stash: S1 });
            else assert.deepEqual(posts[0], { email: 'a@example.com', stash: S1, payoutsBehind: want });
        }
    });
});
