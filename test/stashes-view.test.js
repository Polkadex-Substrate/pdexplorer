// S12 package E (design cto-team/plans/2026-11-27-nominate-more-and-my-stashes.md, sections 4.1 to 4.10, 5 and 7): the read-only
// "My stashes" page, /validate/stashes (lib/stashes-view.js). The REAL view, the REAL model (lib/stashes.js) and the REAL
// validator status model run in happy-dom; the chain read, the server and the wallet are faked and recorded.
//
// Nothing here signs: the page has no submit dependency at all, and a fixing action is a link to an existing flow.
// Every account is 32 bytes of one repeated value at prefix 88 and belongs to no one.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { encodeAddress } from '@polkadot/util-crypto';
import { validatorStatusModel } from '../lib/validator-status.js';
import { mountStashesPage } from '../lib/stashes-view.js';
import { mountValidatePage } from '../lib/validator-status-view.js';
import { STASH_COPY } from '../lib/stashes.js';
import { escapeHtml } from '../lib/html-escape.js';
import { parseRules } from './helpers/css-rules.js';

const CSS = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const SCRIPT = readFileSync(new URL('../script.js', import.meta.url), 'utf8');
const VIEW = readFileSync(new URL('../lib/stashes-view.js', import.meta.url), 'utf8');
const addr = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
const S1 = addr(61), S2 = addr(62), S3 = addr(63), S4 = addr(64), S5 = addr(65), PX = addr(66), V1 = addr(31), V2 = addr(32), V3 = addr(33);
const PDEX = 10n ** 12n;
const settle = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)); };
const txt = (el) => el.textContent.replace(/\s+/g, ' ').trim();

const ACCOUNTS = [
    { address: S1, name: 'Alpha', source: 'talisman' }, { address: S2, name: 'Beta', source: 'talisman' }, { address: S3, name: 'Gamma', source: 'talisman' },
    { address: S4, name: 'Delta', source: 'subwallet-js' }, { address: S5, name: 'Epsilon', source: 'talisman' }
];
const chain = (over = {}) => ({ bonded: String(500n * PDEX), unlocking: '0', validatorEntry: true, commission: 50_000_000, blocked: false, nominatorEntry: false,
    targets: [], payee: { kind: 'staked', account: '' }, payeeRead: true, nextKeys: '0x1111111111111111', inSession: true, ...over });
const crow = (stash, kind, ch, over = {}) => ({ stash, account: stash, via: 'own', controller: stash, failed: false, multisig: false, kind, chain: ch, ...over });
const ROWS = () => [
    crow(S1, 'validator', chain()),
    crow(S2, 'validator', chain({ bonded: String(90n * PDEX), inSession: false })),
    crow(S3, 'nominator', chain({ validatorEntry: false, nominatorEntry: true, nextKeys: null, inSession: false, targets: [V1, V2, V3] })),
    crow(S4, 'inactive', chain({ validatorEntry: false, nominatorEntry: false, nextKeys: null, inSession: false }))
];
const snap = (over = {}) => ({
    address: S1, bonded: true, controller: S1, ledger: { total: String(500n * PDEX), active: String(500n * PDEX) }, intent: true, prefs: { commission: 50_000_000, blocked: false },
    nextKeys: { im_online: '0x33' }, queuedKeys: { im_online: '0x33' }, inQueued: true, inSession: true, activeImOnlineKey: '0x33', disabled: false, imOnline: true, heartbeat: true, blocks: 2,
    activeEra: 500, currentEra: 500, sessionIndex: 3000, sessionProgress: 0.62, epochDuration: 1200, blockTimeMs: 12000, sessionsPerEra: 6, eraStartSession: 2998,
    exposure: { total: String(90_000n * PDEX), own: String(500n * PDEX), nominatorCount: 300, pageCount: 2 }, nextExposure: null,
    points: { points: 1200, rank: 10, of: 200 }, lastEra: { points: 7000, reward: String(37n * PDEX) }, lastSlashEra: null, incidents: [], identity: null, proxies: [], bondingDuration: 28, ...over
});
const PARAMS = { specVersion: 394, layout: { ok: true }, minValidatorBond: String(100n * PDEX), minCommission: 0, maxValidatorsCount: 250, lowestElectedTotal: null, medianCommission: 100_000_000 };
const statusModel = (over = {}) => validatorStatusModel(snap(over), PARAMS);
const tgt = (a, state = 'active', flags = []) => ({ address: a, state, flags, label: state, notes: [] });
const NOREWARDS = { unclaimed: [], unclaimedComputing: false, summary: { unclaimedTotal: 0 } };

// A world: the fakes and the recorders. over: { rows, accounts, active, fetch (url -> value | throws), search, ... }
function world(over = {}) {
    const win = new Window({ url: 'https://explorer.test/validate/stashes', settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
    const doc = win.document;
    doc.body.innerHTML = '<div id="validate-root"></div>';
    const el = doc.getElementById('validate-root');
    const w = { win, doc, el, urls: [], navs: [], selects: [], shows: [], copies: [], reads: 0, readChains: [] };
    let active = over.active === undefined ? S1 : over.active;
    const accounts = over.accounts || ACCOUNTS;
    const rows = over.rows || ROWS();
    const routes = over.fetch || {};
    w.fetchJson = async (url) => {
        w.urls.push(url);
        if (url === '/api/validator/params') return PARAMS;
        let m;
        if ((m = /^\/api\/validator\/statuses\?addresses=([^&]*)$/.exec(url))) {
            // S12 O1: the batch route. A limiter answer (429) is the whole request's; any other failure is that address's.
            w.batches = (w.batches || 0) + 1;
            const list = decodeURIComponent(m[1]).split(',');
            const out = list.map(a => { const f = routes.status ? routes.status(a) : statusModel(); return f instanceof Error ? f : { ...f, address: a }; });
            const limited = out.find(f => f instanceof Error && f.status === 429);
            if (limited) throw limited;
            return { statuses: out.map((f, k) => (f instanceof Error ? { address: list[k], error: 'unavailable' } : f)) };
        }
        if ((m = /^\/api\/validator\/([^/?]+)\/status/.exec(url))) { const f = routes.status ? routes.status(m[1]) : statusModel(); if (f instanceof Error) throw f; return f; }
        if ((m = /^\/api\/account\/([^/?]+)\/staking-status/.exec(url))) {
            const f = routes.staking ? routes.staking(m[1]) : { nominating: true, targets: [tgt(V1), tgt(V2, 'waiting'), tgt(V3, 'active', ['offline'])], banners: [], earning: true };
            if (f instanceof Error) throw f; return f;
        }
        if ((m = /^\/api\/staking-rewards\/([^/?]+)/.exec(url))) { const f = routes.rewards ? routes.rewards(m[1]) : (m[1] === S4 ? { unclaimed: [{ era: 495, amount: 12.4 }], unclaimedComputing: false, summary: { unclaimedTotal: 12.4 } } : NOREWARDS); if (f instanceof Error) throw f; return f; }
        if ((m = /^\/api\/proxied-stashes\/([^/?]+)/.exec(url))) { const f = routes.proxied ? routes.proxied(m[1]) : { stashes: [] }; if (f instanceof Error) throw f; return f; }
        throw new Error('unexpected ' + url);
    };
    w.getActive = () => (active ? { status: 'connected', address: active, source: (accounts.find(a => a.address === active) || {}).source || '' } : { status: 'none', address: '', source: '' });
    const listeners = [];
    w.setActive = (a) => { active = a; for (const cb of listeners) cb({ current: a, previous: '', reason: 'switch-account' }); };
    w.d = {
        account: over.account || w.getActive(), getActive: w.getActive, isSame: (a, b) => a === b, esc: escapeHtml, shortAddr: (a) => `${a.slice(0, 6)}...${a.slice(-4)}`, helpIcon: () => '',
        search: over.search || '', replaceShow: (k) => w.shows.push(k),
        getAccounts: async () => accounts, refreshAccounts: async () => { w.refreshed = (w.refreshed || 0) + 1; return accounts; },
        waitApi: async () => ({ fake: true }),
        readChain: async (api, opts) => { w.reads++; w.readChains.push(opts); if (over.chainFails) throw new Error('chain down'); if (over.chainGate) await over.chainGate; return { rows: rows.map(r => ({ ...r })), era: { active: 500, current: 500 }, consts: { historyDepth: 84, sessionsPerEra: 6, bondingDuration: 28 } }; },
        readQuota: async () => 16, readMinStake: async () => String(10n * PDEX), readFree: async () => ({ [S5]: String(5n * PDEX) }),
        fetchJson: w.fetchJson, isMultisig: () => false,
        select: (a, s) => { w.selects.push([a, s]); active = a; }, navigate: (r) => w.navs.push(r), copy: (t) => w.copies.push(t),
        onActiveChange: (cb) => { listeners.push(cb); return () => { const i = listeners.indexOf(cb); if (i >= 0) listeners.splice(i, 1); }; },
        setTimer: (f, ms) => setTimeout(f, 0), clearTimer: (t) => clearTimeout(t), now: () => 1_700_000_000_000, ...(over.d || {})
    };
    w.mount = async () => { w.p = mountStashesPage(el, w.d); await settle(); };
    w.q = (s) => el.querySelector(s); w.qa = (s) => Array.from(el.querySelectorAll(s));
    w.card = (a) => el.querySelector(`.stashes-card[data-stash="${a}"]`);
    return w;
}
const primaries = (el) => Array.from(el.querySelectorAll('.validate-primary, .modal-submit-btn'));

describe('S12 E states (4.10): no wallet, restoring, loading, chain down, empty', () => {
    test('no wallet: the head, the connect bar with the one primary, and MS-70; no create buttons, no request', async () => {
        const w = world({ active: null, account: { status: 'none', address: '' } });
        await w.mount();
        assert.equal(txt(w.q('h2')), 'My stashes');
        assert.equal(primaries(w.el).length, 1);
        const p = w.q('.validate-connect .validate-primary');
        assert.ok(p && txt(p) === 'Connect wallet' && /returnTo=%2Fvalidate%2Fstashes/.test(p.getAttribute('href')));
        assert.match(txt(w.el), /Connect a wallet to see its stashes\./);
        assert.equal(w.qa('[data-stashes-create]').length, 0);
        assert.deepEqual(w.urls, []); assert.equal(w.reads, 0);
    });
    test('restoring: the existing "Checking for a connected wallet" note and nothing else is read', async () => {
        const w = world({ active: null, account: { status: 'restoring', address: '' } });
        await w.mount();
        assert.match(txt(w.el), /Checking for a connected wallet/);
        assert.equal(primaries(w.el).length, 0); assert.deepEqual(w.urls, []);
    });
    test('loading: a card per wallet account at once, with its name and address and "Reading the chain" in place of facts', async () => {
        let open; const gate = new Promise(r => { open = r; });
        const w = world({ chainGate: gate });
        await w.mount();
        const cards = w.qa('.stashes-card');
        assert.deepEqual(cards.map(c => c.getAttribute('data-stash')), ACCOUNTS.map(a => a.address));
        for (const c of cards) { assert.ok(c.classList.contains('is-loading')); assert.match(txt(c), /Reading the chain/); assert.equal(c.querySelectorAll('.stashes-facts').length, 0); }
        assert.match(txt(cards[0]), /Alpha/);
        open(); await settle();
        assert.equal(w.qa('.stashes-card.is-loading').length, 0);
    });
    test('the cards that turn out not bonded are removed; the ones above stay in wallet order', async () => {
        const w = world();
        await w.mount();
        assert.deepEqual(w.qa('.stashes-card').map(c => c.getAttribute('data-stash')), [S1, S2, S3, S4]);
        assert.equal(w.card(S5), null);
    });
    test('chain not reachable: the existing sentence and a Retry that reads again; no rows', async () => {
        const w = world({ chainFails: true });
        await w.mount();
        assert.match(txt(w.q('.stashes-down')), /The explorer cannot reach the chain right now\. Your validator is not affected\./);
        assert.equal(w.qa('.stashes-card').length, 0);
        const retry = w.q('.stashes-down [data-validate-action="retry"]');
        assert.ok(retry && retry.classList.contains('validate-secondary'));
        const before = w.reads; retry.click(); await settle();
        assert.equal(w.reads, before + 1);
    });
    test('empty (no stash in the wallet): MS-74 with the count, the one primary "Stake PDEX", "Set up a validator" and the "New stash" link', async () => {
        const w = world({ rows: [] });
        await w.mount();
        const e = w.q('.ui-empty.stashes-empty');
        assert.ok(e);
        assert.equal(txt(e.querySelector('p')), 'None of the 5 accounts in this wallet has bonded PDEX. Stake to earn rewards, or set up a validator.');
        assert.equal(primaries(w.el).length, 1);
        assert.equal(txt(e.querySelector('.validate-primary')), 'Stake PDEX');
        assert.equal(txt(e.querySelector('.ui-action')), 'Set up a validator');
        assert.equal(txt(e.querySelector('.validate-text-btn')), 'New stash');
        assert.equal(w.qa('.stashes-filters').length, 0);
    });
});

describe('S12 E the cards (4.4, 4.5, 4.7)', () => {
    test('one card per stash with the kind chip, the headline pill, the fact grid and the tags; the active account has the violet edge and its tag', async () => {
        const w = world();
        await w.mount();
        const a = w.card(S1);
        assert.ok(a.classList.contains('is-active'));
        assert.deepEqual(Array.from(a.querySelectorAll('.stashes-chips .ui-chip')).map(c => txt(c)).slice(0, 2), ['Validator', 'Active']);
        assert.ok(txt(a).includes('Active account'));
        assert.deepEqual(Array.from(a.querySelectorAll('.stashes-facts dt')).map(t => txt(t)), ['Session keys', 'Commission', 'Nominators', 'Rewards go to', 'Unclaimed rewards']);
        assert.match(txt(a.querySelector('.stashes-bonded')), /^Bonded 500 PDEX/);
        assert.ok(!w.card(S2).classList.contains('is-active'));
        assert.deepEqual(Array.from(w.card(S3).querySelectorAll('.stashes-chips .ui-chip')).map(c => txt(c)).slice(0, 1), ['Nominator']);
        assert.deepEqual(Array.from(w.card(S4).querySelectorAll('.stashes-chips .ui-chip')).map(c => txt(c)).slice(0, 1), ['Inactive']);
        assert.match(txt(w.card(S4)), /12\.4 PDEX over 1 era/);
    });
    test('the amber warning panel: one per row, an icon, the text, and for the ACTIVE account one .ui-action link to the existing flow', async () => {
        const w = world({ active: S2 });
        await w.mount();
        const c = w.card(S2);
        const panels = c.querySelectorAll('.ui-panel');
        assert.equal(panels.length, 1);
        assert.ok(panels[0].classList.contains('is-warn') && panels[0].querySelector('i.bx'));
        assert.match(txt(panels[0]), /Bonded 90 PDEX is below the minimum to validate, 100 PDEX\. The network can stop this stash validating\. Bond 10 PDEX more\./);
        const acts = panels[0].querySelectorAll('.ui-action');
        assert.equal(acts.length, 1);
        assert.equal(txt(acts[0]), 'Bond more');
        assert.equal(acts[0].getAttribute('href'), `/validate/${S2}#validate-manage-title`);
        assert.equal(acts[0].getAttribute('data-spa-link'), 'true');
        assert.equal(w.card(S1).querySelectorAll('.ui-panel').length, 0, 'a healthy row has no panel');
    });
    test('a nominator with validators not earning: the panel is SC-160 with NM-01 opening the stake card; a red panel for a disabled validator', async () => {
        const w = world({ active: S3 });
        await w.mount();
        const a = w.card(S3).querySelector('.ui-panel .ui-action');
        assert.equal(txt(w.card(S3).querySelector('.ui-panel')).includes('2 of your 3 validators are not earning for you.'), true);
        assert.deepEqual([txt(a), a.getAttribute('href')], ['Add or change validators', '/stake']);
        const r = world({ fetch: { status: () => statusModel({ disabled: true }) } });
        await r.mount();
        const p = r.card(S1).querySelector('.ui-panel');
        assert.ok(p.classList.contains('is-error')); assert.match(txt(p), /disabled for the rest of this era/);
    });
    test('rows of other accounts are read-only: the warning still shows, MS-51 and one "Switch to this account" replace the action, and no fixing action is drawn', async () => {
        const w = world({ active: S1 });
        await w.mount();
        const c = w.card(S2);
        assert.equal(c.querySelectorAll('.ui-action').length, 0);
        const sw = c.querySelectorAll('[data-stashes-switch]');
        assert.equal(sw.length, 1); assert.equal(txt(sw[0]), 'Switch to this account'); assert.ok(sw[0].classList.contains('validate-secondary'));
        assert.match(txt(c), /Changes are signed by the active account\. Switch to Beta to change this stash\./);
        assert.match(txt(c.querySelector('.ui-panel')), /below the minimum to validate/);
        for (const k of [S3, S4]) assert.equal(w.card(k).querySelectorAll('[data-stashes-switch]').length, 1);
        assert.equal(w.card(S1).querySelectorAll('[data-stashes-switch]').length, 0);
    });
    test('Switch to this account: select is called once with the row address and source, nothing is opened, the page stays, the row becomes the active one and takes focus', async () => {
        const w = world({ active: S1 });
        await w.mount();
        w.card(S2).querySelector('[data-stashes-switch]').click(); await settle();
        assert.deepEqual(w.selects, [[S2, 'talisman']]);
        assert.deepEqual(w.navs, []);
        assert.ok(w.card(S2).classList.contains('is-active')); assert.ok(!w.card(S1).classList.contains('is-active'));
        assert.equal(w.doc.activeElement, w.card(S2));
        assert.equal(w.card(S2).querySelectorAll('.ui-panel .ui-action').length, 1, 'its fixing action is live now');
        assert.equal(w.card(S2).querySelectorAll('[data-stashes-switch]').length, 0);
        assert.equal(w.card(S1).querySelectorAll('[data-stashes-switch]').length, 1, 'S1 is another account now: no panel, so its switch sits in its actions area');
    });
    test('a stash the active account is a proxy for: tagged, a Manage link to its status, and one proxied-stashes request for the active account', async () => {
        const w = world({
            rows: ROWS().concat([crow(PX, 'validator', chain(), { via: 'proxy', proxies: [{ type: 'Any', delay: 0 }] })]),
            fetch: { proxied: () => ({ stashes: [{ stash: PX, proxies: [{ type: 'Any', delay: 0 }] }] }) }
        });
        await w.mount();
        assert.equal(w.urls.filter(u => u.startsWith('/api/proxied-stashes/')).length, 1);
        assert.deepEqual(w.readChains[0].proxied.map(p => p.stash), [PX]);
        const c = w.card(PX);
        assert.ok(txt(c).includes('You are a proxy'));
        const l = c.querySelector('a[href="/validate/' + PX + '"]');
        assert.ok(l && txt(l) === 'Manage');
    });
    test('names and chain text are escaped', async () => {
        const w = world({ accounts: [{ address: S1, name: '<img src=x onerror=alert(1)>', source: 'talisman' }], rows: [crow(S1, 'validator', chain())] });
        await w.mount();
        assert.equal(w.qa('img').length, 0);
        assert.ok(txt(w.el).includes('<img src=x onerror=alert(1)>'));
    });
});

describe('S12 E one primary, chips with a word and an icon', () => {
    test('with rows on the page there is no primary at all; the create entries and fixing actions are .ui-action', async () => {
        const w = world({ active: S2 });
        await w.mount();
        assert.equal(primaries(w.el).length, 0);
        assert.deepEqual(w.qa('.stashes-create > *').map(b => txt(b)), ['Stake PDEX', 'Set up a validator', 'New stash']);
        for (const b of w.qa('.stashes-create > *')) assert.ok(b.classList.contains('ui-action'));
        for (const c of w.qa('.ui-chip')) { assert.ok(c.querySelector('i.bx'), txt(c)); assert.ok(txt(c).length > 0); }
    });
});

describe('S12 E filters (4.3), kept in the URL', () => {
    test('four pressed-state chips with counts, All stashes pressed by default; each has an icon and a word', async () => {
        const w = world();
        await w.mount();
        const chips = w.qa('.stashes-filters button[data-show]');
        assert.deepEqual(chips.map(c => c.getAttribute('data-show')), ['all', 'nominators', 'validators', 'inactive']);
        assert.deepEqual(chips.map(c => txt(c)), ['All stashes 4', 'Nominators 1', 'Validators 2', 'Inactive 1']);
        assert.deepEqual(chips.map(c => c.getAttribute('aria-pressed')), ['true', 'false', 'false', 'false']);
        for (const c of chips) assert.ok(c.querySelector('i.bx'));
    });
    test('pressing Validators shows only validator cards, presses that chip and writes ?show=validators through replaceShow; All writes nothing to the URL', async () => {
        const w = world();
        await w.mount();
        w.q('button[data-show="validators"]').click(); await settle();
        assert.deepEqual(w.qa('.stashes-card').map(c => c.getAttribute('data-stash')), [S1, S2]);
        assert.equal(w.q('button[data-show="validators"]').getAttribute('aria-pressed'), 'true');
        assert.deepEqual(w.shows, ['validators']);
        w.q('button[data-show="all"]').click(); await settle();
        assert.equal(w.qa('.stashes-card').length, 4); assert.deepEqual(w.shows, ['validators', 'all']);
    });
    test('the URL decides on arrival: ?show=nominators opens with that chip pressed', async () => {
        const w = world({ search: '?show=nominators' });
        await w.mount();
        assert.deepEqual(w.qa('.stashes-card').map(c => c.getAttribute('data-stash')), [S3]);
        assert.equal(w.q('button[data-show="nominators"]').getAttribute('aria-pressed'), 'true');
    });
    test('a filter with no rows shows MS-72 and a text button Show all that clears it', async () => {
        const w = world({ rows: ROWS().slice(0, 2), search: '?show=inactive' });
        await w.mount();
        const e = w.q('.stashes-filter-empty');
        assert.equal(txt(e.querySelector('p')), 'No inactive stashes among your stashes.');
        const b = e.querySelector('.validate-text-btn'); assert.equal(txt(b), 'Show all');
        b.click(); await settle();
        assert.equal(w.qa('.stashes-card').length, 2);
    });
});

describe('S12 E failed rows, failed reads, the limiter (4.10, O1)', () => {
    test('one row that could not be read shows MS-71 and its own Try again; the others are unaffected; it counts under All stashes only', async () => {
        const rows = ROWS(); rows[1] = { stash: S2, account: S2, via: 'own', controller: S2, failed: true, multisig: false, kind: null, chain: null };
        const w = world({ rows });
        await w.mount();
        const c = w.card(S2);
        assert.ok(c.classList.contains('is-failed')); assert.match(txt(c), /This account could not be read\./);
        assert.ok(c.querySelector('button[data-stashes-retry]'));
        assert.equal(w.card(S1).querySelectorAll('.stashes-facts').length, 1);
        assert.deepEqual(w.qa('.stashes-filters button[data-show]').map(c2 => txt(c2)), ['All stashes 4', 'Nominators 1', 'Validators 1', 'Inactive 1']);
        assert.ok(!w.urls.some(u => u.includes(S2)), 'no detail request for a row that was not read');
    });
    test('a failed status or rewards read says "Could not be read" and derives no warning from it', async () => {
        const w = world({ fetch: { status: () => Object.assign(new Error('boom'), { status: 500 }), rewards: () => Object.assign(new Error('boom'), { status: 500 }) } });
        await w.mount();
        const c = w.card(S1);
        assert.equal(c.querySelectorAll('.ui-panel').length, 0);
        const facts = Object.fromEntries(Array.from(c.querySelectorAll('.stashes-facts [data-fact]')).map(d => [d.getAttribute('data-fact'), txt(d)]));
        assert.match(facts.nominators, /Could not be read/); assert.match(facts.rewards, /Could not be read/);
        assert.equal(w.card(S2).querySelectorAll('.ui-panel').length, 1, 'the chain read alone still gives W3');
    });
    test('unbonded accounts never appear in a request URL; status goes only to validators, staking-status only to nominators, rewards to every bonded row', async () => {
        const w = world();
        await w.mount();
        assert.ok(!w.urls.some(u => u.includes(S5)));
        const of = (re) => w.urls.filter(u => re.test(u)).map(u => /\/api\/(?:validator|account|staking-rewards)\/([^/?]+)/.exec(u)[1]).sort();
        assert.deepEqual(of(/\/api\/validator\/[^/]+\/status/), [], 'no per-row status request (O1)');
        assert.deepEqual(w.urls.filter(u => u.startsWith('/api/validator/statuses?')), [`/api/validator/statuses?addresses=${S1},${S2}`], 'one batch for the validator rows');
        assert.deepEqual(of(/staking-status/), [S3]);
        assert.deepEqual(of(/\/api\/staking-rewards\//), [S1, S2, S3, S4].sort());
        assert.equal(w.urls.filter(u => u === '/api/validator/params').length, 1);
        assert.deepEqual(w.readChains[0].accounts, ACCOUNTS.map(a => a.address));
    });
    test('a 429 from the status route stops the status requests (the limiter is per IP): the rest read "Could not be read" and the page stays up', async () => {
        const rows = [S1, S2, addr(81), addr(82), addr(83)].map(s => crow(s, 'validator', chain()));
        let n = 0;
        const w = world({ rows, accounts: rows.map(r => ({ address: r.stash, name: 'V' + r.stash.slice(-3), source: 'talisman' })), fetch: { status: () => { n++; return Object.assign(new Error('Too many lookups'), { status: 429, code: 'RATE_LIMITED' }); } } });
        await w.mount();
        assert.equal(w.batches, 1, 'one batch request for five validator rows (O1)');
        assert.equal(w.qa('.stashes-card').length, 5);
        for (const c of w.qa('.stashes-card')) assert.match(txt(c), /Could not be read/);
    });
    test('O1: the validator rows are read in batches of 16 through /api/validator/statuses; a 429 on one batch stops the rest', async () => {
        const rows = Array.from({ length: 20 }, (_, k) => crow(addr(90 + k), 'validator', chain()));
        const accounts = rows.map(r => ({ address: r.stash, name: 'V' + r.stash.slice(-3), source: 'talisman' }));
        const w = world({ rows, accounts });
        await w.mount();
        const bat = w.urls.filter(u => u.startsWith('/api/validator/statuses?'));
        assert.equal(bat.length, 2);
        assert.deepEqual(bat.map(u => decodeURIComponent(u.split('=')[1]).split(',').length), [16, 4]);
        assert.ok(!w.urls.some(u => /\/api\/validator\/[^/]+\/status/.test(u)));
        let n = 0;
        const l = world({ rows, accounts, fetch: { status: () => { n++; return Object.assign(new Error('Too many lookups'), { status: 429 }); } } });
        await l.mount();
        assert.equal(l.batches, 1, 'no second batch after a 429');
        for (const c of l.qa('.stashes-card')) assert.match(txt(c), /Could not be read/);
    });
    test('O1: one address the server could not read reads "Could not be read" and the others their status', async () => {
        const w = world({ fetch: { status: (a) => (a === S2 ? Object.assign(new Error('boom'), { status: 500 }) : statusModel()) } });
        await w.mount();
        assert.match(txt(w.card(S2).querySelector('[data-fact="nominators"]')), /Could not be read/);
        assert.doesNotMatch(txt(w.card(S1).querySelector('[data-fact="nominators"]')), /Could not be read/);
    });
    test('unclaimed rewards that are still being computed read "Checking", then the figure once the server has it (loaded automatically, no press)', async () => {
        let calls = 0;
        const w = world({ rows: [crow(S1, 'validator', chain())], accounts: [ACCOUNTS[0]], fetch: { rewards: () => (++calls < 2 ? { unclaimed: [], unclaimedComputing: true, summary: {} } : { unclaimed: [{ era: 499, amount: 3 }], unclaimedComputing: false, summary: { unclaimedTotal: 3 } }) } });
        await w.mount();
        await settle(60);
        assert.match(txt(w.card(S1)), /3 PDEX over 1 era/);
        assert.ok(calls >= 2);
    });
});

describe('S12 E the foot line and the search over 8 rows (4.10)', () => {
    test('MS-73: the accounts with no bonded PDEX are counted in one foot line, singular for one', async () => {
        const w = world();
        await w.mount();
        assert.equal(txt(w.q('.stashes-foot')), '1 more account in this wallet has no bonded PDEX.');
        const many = world({ accounts: ACCOUNTS.concat([{ address: addr(91), name: 'X', source: 'talisman' }, { address: addr(92), name: 'Y', source: 'talisman' }]) });
        await many.mount();
        assert.equal(txt(many.q('.stashes-foot')), '3 more accounts in this wallet have no bonded PDEX.');
        const none = world({ accounts: ACCOUNTS.slice(0, 4) }); await none.mount();
        assert.equal(none.q('.stashes-foot'), null);
    });
    test('up to 8 rows there is no search; with 9 there is one labelled field, a role=status count, and it filters by name', async () => {
        const few = world(); await few.mount();
        assert.equal(few.q('#stashes-search'), null);
        const rows = Array.from({ length: 9 }, (_, i) => crow(addr(100 + i), 'inactive', chain({ validatorEntry: false, nominatorEntry: false, nextKeys: null, inSession: false })));
        const accounts = rows.map((r, i) => ({ address: r.stash, name: 'Stash ' + 'ABCDEFGHI'[i], source: 'talisman' }));
        const w = world({ rows, accounts, active: addr(100) });
        await w.mount();
        const input = w.q('#stashes-search');
        assert.ok(input && w.q('label[for="stashes-search"]') && input.getAttribute('data-input-kind') === 'search');
        input.value = 'stash c'; input.dispatchEvent(new w.win.Event('input', { bubbles: true })); await settle();
        assert.deepEqual(w.qa('.stashes-card').map(c => c.getAttribute('data-stash')), [addr(102)]);
        const status = w.q('#stashes-search-count');
        assert.equal(status.getAttribute('role'), 'status'); assert.match(txt(status), /1/);
    });
});

describe('S12 E the create entries (4.8): flows only, nothing signs', () => {
    test('Stake PDEX when the active account is not bonded goes straight to the stake card', async () => {
        const w = world({ active: S5 });
        await w.mount();
        w.q('[data-stashes-create="stake"]').click(); await settle();
        assert.deepEqual(w.navs, ['stake']); assert.equal(w.qa('.stashes-dialog').length, 0);
    });
    test('Stake PDEX with a bonded active account opens MS-60 listing the accounts that are not bonded with their free balance; choosing one switches (select) and opens /stake', async () => {
        const w = world({ active: S1 });
        await w.mount();
        w.q('[data-stashes-create="stake"]').click(); await settle();
        const dlg = w.q('.stashes-dialog');
        assert.equal(dlg.getAttribute('role'), 'dialog'); assert.equal(dlg.getAttribute('aria-modal'), 'true');
        assert.equal(txt(dlg.querySelector('h3')), 'Choose the account to stake from');
        const picks = dlg.querySelectorAll('[data-stashes-pick]');
        assert.deepEqual(Array.from(picks).map(p => p.getAttribute('data-stashes-pick')), [S5]);
        assert.match(txt(picks[0]), /Epsilon/); assert.match(txt(picks[0]), /5 PDEX/);
        picks[0].click(); await settle();
        assert.deepEqual(w.selects, [[S5, 'talisman']]); assert.deepEqual(w.navs, ['stake']); assert.equal(w.qa('.stashes-dialog').length, 0);
    });
    test('Set up a validator uses MS-61 and ends at /validate/setup; with every account bonded the chooser says MS-62 and offers New stash', async () => {
        const w = world({ active: S1 });
        await w.mount();
        w.q('[data-stashes-create="validator"]').click(); await settle();
        assert.equal(txt(w.q('.stashes-dialog h3')), 'Choose the account to set up as a validator');
        w.q('[data-stashes-pick]').click(); await settle();
        assert.deepEqual(w.navs, ['validate/setup']);
        const all = world({ accounts: ACCOUNTS.slice(0, 4) });
        await all.mount();
        all.q('[data-stashes-create="stake"]').click(); await settle();
        const dlg = all.q('.stashes-dialog');
        assert.match(txt(dlg), /Every account in this wallet already has bonded PDEX\. Add a new account first\./);
        assert.equal(dlg.querySelectorAll('[data-stashes-pick]').length, 0);
        dlg.querySelector('[data-stashes-create-new]').click(); await settle();
        assert.match(txt(all.q('.stashes-dialog')), /Create a new account in your wallet app\./);
    });
    test('New stash: three steps with the live figures, Send PDEX (to the existing wallet page), Refresh accounts (re-reads the wallet and the list), Close; Escape closes and focus returns to the opener', async () => {
        const w = world();
        await w.mount();
        const opener = w.q('[data-stashes-create="new"]');
        opener.focus(); opener.click(); await settle();
        const dlg = w.q('.stashes-dialog');
        const t = txt(dlg);
        assert.match(t, /Create a new account in your wallet app\. The explorer never creates accounts and never sees a seed\./);
        assert.match(t, /Send it PDEX\. The smallest stake is 10 PDEX; to validate it needs 100 PDEX\. Add 1 PDEX that must stay in the account and a little for fees\./);
        assert.match(t, /Come back here and refresh\. The account is then offered under Stake PDEX and Set up a validator\./);
        assert.equal(dlg.querySelectorAll('ol > li').length, 3);
        const send = dlg.querySelector('a[data-stashes-send]'); assert.equal(txt(send), 'Send PDEX'); assert.equal(send.getAttribute('href'), '/wallet');
        const reads = w.reads;
        dlg.querySelector('[data-stashes-refresh]').click(); await settle();
        assert.equal(w.refreshed, 1); assert.equal(w.reads, reads + 1);
        assert.ok(w.q('.stashes-dialog'), 'the dialog stays for the next step');
        w.q('.stashes-dialog').dispatchEvent(new w.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle();
        assert.equal(w.qa('.stashes-dialog').length, 0);
        assert.equal(w.doc.activeElement.getAttribute('data-stashes-create'), 'new');
    });
    test('the page has no signing dependency: no submit in its deps, and its source imports no signing module', async () => {
        const imports = VIEW.split('\n').filter(l => /^\s*import\s/.test(l)).join('\n');
        for (const banned of ['tx-submit', 'fee-preflight', 'signer-tracking', 'wallet-session', 'wallet-sources', 'tx-status', 'validator-manage-chain', 'validator-setup-chain']) assert.ok(!imports.includes(banned), banned);
        assert.ok(!/\bsubmit(SignedTx|Tx)?\s*\(/.test(VIEW) && !/\.signAndSend|\.sign\(|signRaw|signPayload/.test(VIEW));
    });
});

describe('S12 E wiring: the route, the hub tile and the stylesheet at 1280, 375 and 320', () => {
    test('script.js routes /validate/stashes to mountStashesPage with the wallet deps and keeps its own title', () => {
        assert.match(SCRIPT, /from '\.\/lib\/stashes-view\.js'/);
        assert.match(SCRIPT, /address === 'stashes'[^\n]*mountStashesPage\(/);
        assert.match(SCRIPT, /My stashes \| Polkadex Mainnet Explorer/);
        assert.ok(SCRIPT.split('\n').length < 15000, 'script.js lines: ' + SCRIPT.split('\n').length);
    });
    test('the hub tools row gets a "My stashes" tile to /validate/stashes (violet, bx-layer), for the visitor and the own stash', async () => {
        const win = new Window({ url: 'https://explorer.test/validate', settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
        win.document.body.innerHTML = '<div id="r"></div>';
        const el = win.document.getElementById('r');
        await mountValidatePage(el, { account: { status: 'none', address: '' }, isSame: (a, b) => a === b, fetchJson: async () => { throw new Error('x'); }, helpIcon: () => '', esc: escapeHtml, shortAddr: (a) => a, navigate: () => {}, urlAddress: '' });
        await settle();
        const tile = el.querySelector('.validate-tools a.validate-tool[href="/validate/stashes"]');
        assert.ok(tile);
        assert.match(txt(tile), /My stashes/); assert.match(txt(tile), /Every staking account in your wallet/);
        assert.ok(tile.querySelector('.ui-tile.is-violet .bx-layer'));
    });
    test('styles: the stash rules use tokens only, the filter row scrolls inside itself, and at 640 px and below the card stacks with 44 px targets', () => {
        const rules = parseRules(CSS);
        const mine = rules.filter(r => r.selectors.some(s => s.includes('.stashes-')));
        assert.ok(mine.length >= 8, 'stash rules: ' + mine.length);
        for (const r of mine) for (const [k, v] of Object.entries(r.decls)) assert.ok(!/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/.test(v), `${r.selectors[0]} ${k}: ${v}`);
        const base = (sel) => (rules.find(r => r.selectors.includes(sel) && !r.media) || { decls: {} }).decls;
        const narrow = (sel) => (rules.find(r => r.selectors.includes(sel) && /640px/.test(r.media)) || { decls: {} }).decls;
        assert.equal(base('.stashes-filters')['overflow-x'], 'auto');
        assert.equal(base('.stashes-card')['min-width'], '0');
        assert.ok(parseInt(narrow('.stashes-chip')['min-height'] || '0', 10) >= 44);
        assert.equal(narrow('.stashes-actions .ui-action').width, '100%');
        assert.ok(narrow('.stashes-facts').display || narrow('.stashes-facts')['grid-template-columns'], 'the fact grid changes at 640 px');
        assert.match(base('.stashes-card.is-active')['border-left'] || '', /2px solid var\(--/);
        assert.equal(base('.stashes-facts dd')['overflow-wrap'], 'anywhere');
    });
});
