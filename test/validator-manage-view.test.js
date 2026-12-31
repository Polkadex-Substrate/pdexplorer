// The manage panel, Sprint 4 (lib/validator-manage-view.js) on /validate: the
// actions of design 5.4 for the connected stash (or its legacy controller),
// one view at a time with at most one primary, a review that lists the call
// with human-readable amounts, signing through the shared submitSignedTx path
// (fee preflight, the wallet-session revision taken at review, a buildTx that
// reads again), success only after the chain shows the change, proxies and
// multisig detected and deferred to Sprint 5, accessibility basics, the input
// audit kinds and a brand lint. Also the wiring in script.js: the manage deps,
// the /unstake entry and the validator rule in the existing unbond flow.
//
// Synthetic accounts: 32 bytes of one repeated value. They belong to no one.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { encodeAddress } from '@polkadot/util-crypto';
import { decorateExtrinsics } from '@polkadot/types/metadata/decorate';
import { mountValidatorManage } from '../lib/validator-manage-view.js';
import { mountValidatePage } from '../lib/validator-status-view.js';
import { ROTATE_RULE, COMMISSION_NOTE } from '../lib/validator-manage.js';
import * as M from '../lib/validator-manage.js';
import { buildTxModel } from '../lib/tx-status.js';
import { EXPECTED_LAYOUT } from '../lib/session-keys.js';
import { escapeHtml } from '../lib/html-escape.js';
import { renderCallHtml } from '../lib/call-args-format.js';
import { callToTree } from '../lib/call-tree.js';
import { auditSource } from './helpers/input-audit.js';
import { registryFromMetadata, loadFixture } from './helpers/extrinsic-builders.js';
import { readRepo, stripComments } from './helpers/source.js';

const addr = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
const STASH = addr(121), CTRL = addr(122), OTHER = addr(123), PAYEE = addr(124), PROXY = addr(125);
const PDEX = 10n ** 12n;
const rep = (b, n) => b.repeat(n);
const KEYS = { grandpa: '0x' + rep('11', 32), babe: '0x' + rep('22', 32), im_online: '0x' + rep('33', 32), authority_discovery: '0x' + rep('44', 32), mixnet: '0x' + rep('55', 32), beefy: '0x02' + rep('66', 32) };
const NEWKEYS = { grandpa: '0x' + rep('a1', 32), babe: '0x' + rep('b2', 32), im_online: '0x' + rep('77', 32), authority_discovery: '0x' + rep('c3', 32), mixnet: '0x' + rep('d4', 32), beefy: '0x03' + rep('e5', 32) };
const blob = (k) => '0x' + EXPECTED_LAYOUT.map(l => k[l.name].slice(2)).join('');
const BLOB = blob(KEYS), NEWBLOB = blob(NEWKEYS);

let registry, ex;
before(() => {
    registry = registryFromMetadata(loadFixture('metadata-testnet-393.json').metadata);
    ex = decorateExtrinsics(registry, registry.metadata, 15);
});

const opt = (v) => (v == null ? { isSome: false, isNone: true } : { isSome: true, isNone: false, unwrap: () => v });
const num = (v) => ({ toNumber: () => Number(v), toString: () => String(v), toBigInt: () => BigInt(v) });
const keysCodec = (k) => ({ toJSON: () => ({ grandpa: k.grandpa, babe: k.babe, imOnline: k.im_online, authorityDiscovery: k.authority_discovery, mixnet: k.mixnet, beefy: k.beefy }) });
function fakeApi(o = {}) {
    const st = { stash: STASH, minBond: 123n * PDEX, minComm: 30_000_000, bonded: STASH, ledger: { controller: STASH, stash: STASH, active: 500n * PDEX, total: 500n * PDEX, unlocking: [] },
        validating: true, commission: 50_000_000, blocked: false, payee: 'Staked', nextKeys: KEYS, owners: {}, proxies: [], free: 1000n * PDEX, frozen: 500n * PDEX, fee: 2n * 10n ** 10n, ...o };
    const validators = async () => ({ commission: num(st.commission), blocked: { isTrue: !!st.blocked } });
    validators.size = async (a) => num(String(a) === st.stash && st.validating ? 5 : 0);
    const tx = new Proxy(ex, { get: (t, sec) => new Proxy(t[sec], { get: (p, m) => Object.assign((...args) => { const c = p[m](...args); c.paymentInfo = async (who) => { (st.feeReads ||= []).push(String(who)); return { partialFee: num(st.fee) }; }; return c; }, { meta: p[m] && p[m].meta }) }) });
    return {
        st, registry, tx, runtimeVersion: { specVersion: num(393) },
        consts: { balances: { existentialDeposit: num(PDEX) }, staking: { maxUnlockingChunks: num(32), bondingDuration: num(28), sessionsPerEra: num(6) } },
        query: {
            system: { account: async () => ({ nonce: num(0), data: { free: num(st.free), reserved: num(0), frozen: num(st.frozen) } }) },
            staking: {
                minValidatorBond: async () => num(st.minBond), minCommission: async () => num(st.minComm), minNominatorBond: async () => num(50n * PDEX),
                maxValidatorsCount: async () => opt(null), counterForValidators: async () => num(217), currentEra: async () => opt(num(500)),
                bonded: async (a) => opt(String(a) === st.stash ? st.bonded : null),
                ledger: async (c) => opt(st.ledger && String(c) === st.ledger.controller
                    ? { stash: st.ledger.stash, total: num(st.ledger.total), active: num(st.ledger.active), unlocking: st.ledger.unlocking.map(u => ({ value: num(u.value), era: num(u.era) })) } : null),
                validators, nominators: async () => opt(null),
                payee: async () => registry.createType('Option<RewardDestination>', st.payee)
            },
            session: {
                nextKeys: async (a) => opt(String(a) === st.stash && st.nextKeys ? keysCodec(st.nextKeys) : null),
                queuedKeys: async () => [],
                keyOwner: async ([, key]) => opt(st.owners[String(key)] || null)
            },
            proxy: { proxies: async () => [st.proxies.map(p => ({ delegate: p.delegate, proxyType: { toString: () => p.type }, delay: num(p.delay || 0) })), num(0)] },
            multisig: { multisigs: Object.assign(async () => ({ isNone: true }), { entries: async () => st.pending || [] }) }
        }
    };
}
const PARAMS = { specVersion: 393, layout: { ok: true, bytes: 193, hexLength: 388 }, minValidatorBond: String(123n * PDEX), minCommission: 30_000_000, medianCommission: 50_000_000,
    sessionProgress: 0.5, epochDuration: 1200, blockTimeMs: 12000, activeEra: 500, currentEra: 500, electionPhase: 'Off', sessionsPerEra: 6 };
const MODEL = (state = 'active', over = {}) => ({ address: STASH, state, rows: [{ id: 'online', word: 'Heartbeat received' }], era: { active: 500, current: 500, endsIn: 5 * 3600 }, session: { index: 3000, progress: 0.5, nextIn: 2 * 3600 }, ...over });

const tick = (ms = 5) => new Promise(r => setTimeout(r, ms));
const settle = async () => { for (let i = 0; i < 10; i++) await tick(); };
function dom() {
    const w = new Window({ url: 'http://localhost/validate' });
    const el = w.document.createElement('div');
    w.document.body.appendChild(el);
    return { w, el, doc: w.document };
}
function deps(over = {}) {
    const submits = [];
    let rev = 'r1';
    const d = {
        submits, setRevision: (r) => { rev = r; },
        account: { status: 'connected', address: STASH },
        getApi: () => d.api, api: fakeApi(),
        isMultisig: () => false,
        fetchJson: async (u) => { if (u === '/api/validator/params') return PARAMS; throw new Error('unexpected ' + u); },
        esc: escapeHtml, helpIcon: (s, t) => `<a href="/help/${s}" aria-label="${t}">?</a>`, shortAddr: (a) => a.slice(0, 8) + '...' + a.slice(-6),
        isAddress: (s) => /^e[1-9A-HJ-NP-Za-km-z]{46,}$/.test(String(s || '')),
        isSame: (a, b) => a === b,
        revision: () => rev,
        submit: (o) => { submits.push(o); },
        renderCall: (call) => renderCallHtml(callToTree(call), {}, { raw: false }),
        apiWaitMs: 50,
        ...over
    };
    if (over.api) d.api = over.api;
    return d;
}
async function mount(over = {}, opts = {}) {
    const x = dom();
    const d = deps(over);
    await mountValidatorManage(x.el, d, { stash: STASH, model: MODEL(opts.state, opts.model), ...opts.mount });
    await settle();
    return { ...x, d };
}
const primaries = (el) => Array.from(el.querySelectorAll('.validate-primary'));
const click = async (el, sel) => { const b = el.querySelector(sel); assert.ok(b, 'missing ' + sel); b.click(); await settle(); };
const type = async (el, sel, v) => { const i = el.querySelector(sel); assert.ok(i, 'missing ' + sel); i.value = v; i.dispatchEvent(new i.ownerDocument.defaultView.Event('input', { bubbles: true })); await settle(); };
const check = async (el, sel, on = true) => { const i = el.querySelector(sel); assert.ok(i, 'missing ' + sel); i.checked = on; i.dispatchEvent(new i.ownerDocument.defaultView.Event('change', { bubbles: true })); await settle(); };
const reviewTexts = (el) => Array.from(el.querySelectorAll('ol.validate-review > li')).map(li => [li.querySelector('.validate-review-text').textContent, li.querySelector('code').textContent]);

describe('the menu for an active validator: secondary actions, no primary, links to the existing flows', () => {
    test('heading, the five routine actions as secondary buttons and Stop validating as a text button (C-1), no primary; unbond and withdraw link to /unstake', async () => {
        const { el } = await mount();
        assert.equal(el.querySelector('#validate-manage-title').textContent.trim(), 'Manage this validator');
        assert.deepEqual(Array.from(el.querySelectorAll('[data-manage-action]')).map(b => b.textContent.trim()), ['Change commission', 'Stop new nominations', 'Rotate keys', 'Bond more', 'Change where rewards go', 'Stop validating']);
        for (const b of el.querySelectorAll('.validate-manage-actions [data-manage-action]')) assert.ok(b.classList.contains('validate-secondary'), b.textContent);
        assert.ok(el.querySelector('.validate-manage-stop [data-manage-action="chill"]').classList.contains('validate-text-btn'));
        assert.deepEqual(primaries(el), []);
        assert.ok(el.querySelector('a[href="/unstake"]'));
    });
    test('offline this session: exactly one primary, Check my node, to the check step of the node guide (Q26)', async () => {
        const { el } = await mount({}, { model: { rows: [{ id: 'online', word: 'Offline' }] } });
        assert.deepEqual(primaries(el).map(a => [a.textContent.trim(), a.getAttribute('href')]), [['Check my node', '/validate/node#node-step-check']]);
    });
    test('something unbonding: Rebond is offered', async () => {
        const api = fakeApi({ ledger: { controller: STASH, stash: STASH, active: 450n * PDEX, total: 500n * PDEX, unlocking: [{ value: 50n * PDEX, era: 520 }] } });
        const { el } = await mount({ api });
        assert.ok(el.querySelector('[data-manage-action="rebond"]'));
    });
    test('an unrelated wallet: nothing rendered', async () => {
        const { el } = await mount({ account: { status: 'connected', address: OTHER } });
        assert.equal(el.querySelector('[data-manage-action]'), null);
        assert.equal(el.textContent.trim(), '');
    });
    test('a legacy controller stash: controller actions shown disabled with the reason, stash actions enabled', async () => {
        const api = fakeApi({ bonded: CTRL, ledger: { controller: CTRL, stash: STASH, active: 500n * PDEX, total: 500n * PDEX, unlocking: [] } });
        const { el } = await mount({ api });
        const b = el.querySelector('[data-manage-action="commission"]');
        assert.equal(b.disabled, true);
        const why = el.querySelector('#' + b.getAttribute('aria-describedby'));
        assert.match(why.textContent, new RegExp(`This stash is controlled by ${CTRL} \\(an older setup\\)`));
        assert.equal(el.querySelector('[data-manage-action="keys"]').disabled, false);
        assert.equal(el.querySelector('[data-manage-action="bondExtra"]').disabled, false);
    });
    test('the legacy controller connected: controller actions enabled, stash actions disabled with the stash named', async () => {
        const api = fakeApi({ bonded: CTRL, ledger: { controller: CTRL, stash: STASH, active: 500n * PDEX, total: 500n * PDEX, unlocking: [] } });
        const { el } = await mount({ api, account: { status: 'connected', address: CTRL } });
        assert.equal(el.querySelector('[data-manage-action="chill"]').disabled, false);
        const k = el.querySelector('[data-manage-action="keys"]');
        assert.equal(k.disabled, true);
        assert.match(el.querySelector('#' + k.getAttribute('aria-describedby')).textContent, new RegExp(`signed by the stash ${STASH}`));
    });
    test('the chain unreachable: says so, with a secondary Retry', async () => {
        const { el } = await mount({ getApi: () => null });
        assert.match(el.textContent, /cannot reach the chain/);
        assert.ok(el.querySelector('[data-manage-action="retry"].validate-secondary'));
    });
});

describe('change commission: old to new, the live minimum, when it applies', () => {
    test('the panel: one primary (Review), the field described by its message, focus on the panel heading; Cancel returns focus', async () => {
        const { el, doc } = await mount();
        const trigger = el.querySelector('[data-manage-action="commission"]');
        await click(el, '[data-manage-action="commission"]');
        assert.equal(doc.activeElement && doc.activeElement.id, 'validate-manage-panel-title');
        assert.deepEqual(primaries(el).map(b => b.textContent.trim()), ['Review']);
        const f = el.querySelector('#validate-manage-commission');
        assert.equal(f.getAttribute('data-input-kind'), 'amount');
        assert.ok(f.hasAttribute('data-amount-strict'));
        assert.match(f.getAttribute('aria-describedby'), /validate-manage-msg/);
        assert.match(el.textContent, /Current commission: 5%\./);
        assert.match(el.textContent, /Minimum: 3%\./);
        assert.equal(!!el.querySelector('#validate-manage-blocked'), false, 'the flag left the commission form (spec 2026-11-28 D3)');
        assert.equal(el.querySelectorAll('input[type="checkbox"]').length, 0);
        assert.ok(el.textContent.includes('Changing commission does not change who can nominate you.'));
        await click(el, '[data-manage-action="cancel"]');
        assert.equal(doc.activeElement && doc.activeElement.getAttribute('data-manage-action'), 'commission');
        assert.ok(trigger);
    });
    test('below the live minimum is refused with the chain value', async () => {
        const { el } = await mount();
        await click(el, '[data-manage-action="commission"]');
        await type(el, '#validate-manage-commission', '2');
        await click(el, '[data-manage-action="review"]');
        assert.equal(el.querySelector('#validate-manage-msg').textContent, 'The minimum commission on Polkadex is 3%. The chain refuses a lower rate.');
        assert.equal(el.querySelector('#validate-manage-commission').getAttribute('aria-invalid'), 'true');
        assert.equal(el.querySelector('ol.validate-review'), null);
    });
    test('100% needs the extra confirmation checkbox before the review', async () => {
        const { el } = await mount();
        await click(el, '[data-manage-action="commission"]');
        await type(el, '#validate-manage-commission', '100');
        await click(el, '[data-manage-action="review"]');
        assert.match(el.querySelector('#validate-manage-msg').textContent, /At 100% your nominators earn nothing/);
        await check(el, '#validate-manage-confirm100');
        await click(el, '[data-manage-action="review"]');
        assert.deepEqual(reviewTexts(el), [['Change commission from 5% to 100%', 'staking.validate']]);
    });
    test('the review: old to new, the call and its arguments, the fee, when it applies, nominators see it; signing with the revision from review', async () => {
        const { el, d } = await mount();
        await click(el, '[data-manage-action="commission"]');
        await type(el, '#validate-manage-commission', '7');
        await click(el, '[data-manage-action="review"]');
        assert.deepEqual(reviewTexts(el), [['Change commission from 5% to 7%', 'staking.validate']]);
        assert.ok(el.querySelector('.validate-review-args'), 'the call-args formatter output');
        assert.match(el.textContent, /Estimated network fee: 0\.02 PDEX\./);
        assert.match(el.textContent, /Applies from era 501, which starts in about 5 h\./);
        assert.ok(el.textContent.includes(COMMISSION_NOTE));
        assert.deepEqual(primaries(el).map(b => b.textContent.trim()), ['Sign and submit']);
        d.setRevision('r2');
        await click(el, '[data-manage-action="sign"]');
        assert.equal(d.submits.length, 1);
        const o = d.submits[0];
        assert.equal(o.action.key, 'validator.manage');
        assert.equal(o.action.params.kind, 'commission');
        assert.deepEqual(o.action.params.expectEvents, ['staking.ValidatorPrefsSet']);
        assert.equal(o.expectedWallet, STASH);
        assert.equal(o.expectedRevision, 'r1', 'the revision from when the review was shown');
        assert.equal(typeof o.verify, 'function');
        const tx = await o.buildTx(d.api);
        assert.equal(`${tx.section}.${tx.method}`, 'staking.validate');
        d.api.st.minComm = 80_000_000;
        await assert.rejects(o.buildTx(d.api), /The minimum commission changed since you reviewed this: it is now 8%/);
    });
    test('success is shown only once the chain shows the new rate', async () => {
        const { el, d } = await mount();
        await click(el, '[data-manage-action="commission"]');
        await type(el, '#validate-manage-commission', '7');
        await click(el, '[data-manage-action="review"]');
        await click(el, '[data-manage-action="sign"]');
        const o = d.submits[0];
        o.onStage('inBlock', { stageText: 'In block #42' });
        o.onSuccess();
        await settle();
        assert.doesNotMatch(el.textContent, /Commission is now 7%/);
        assert.match(el.textContent, /the chain does not show the change/);
        d.api.st.commission = 70_000_000;
        await click(el, '[data-manage-action="recheck"]');
        assert.match(el.querySelector('[role="status"]').textContent, /Submitted and confirmed in block #42\. Commission is now 7%\./);
    });
});

describe('rotate keys: checked like setup, the old-node rule before signing, never purge', () => {
    test('the field is the hex kind; keys registered to another account block with role=alert', async () => {
        const api = fakeApi({ owners: { [NEWKEYS.babe]: OTHER } });
        const { el } = await mount({ api });
        await click(el, '[data-manage-action="keys"]');
        const f = el.querySelector('textarea#validate-manage-keys');
        assert.equal(f.getAttribute('data-input-kind'), 'hex');
        assert.equal(f.getAttribute('spellcheck'), 'false');
        await type(el, '#validate-manage-keys', NEWBLOB);
        await click(el, '[data-manage-action="review"]');
        assert.match(el.querySelector('[role="alert"]').textContent, /Key 2 \(babe\) is already registered to/);
        assert.equal(el.querySelector('ol.validate-review'), null);
    });
    test('the keys already registered: nothing to sign', async () => {
        const api = fakeApi({ owners: Object.fromEntries(Object.values(KEYS).map(k => [k, STASH])) });
        const { el } = await mount({ api });
        await click(el, '[data-manage-action="keys"]');
        await type(el, '#validate-manage-keys', BLOB);
        await click(el, '[data-manage-action="review"]');
        assert.equal(el.querySelector('#validate-manage-msg').textContent, 'These keys are already registered to this stash. Nothing to sign.');
    });
    test('the review: session.setKeys, the timing, the old-node rule in bold weight, then sign; buildTx reads KeyOwner again', async () => {
        const { el, d } = await mount();
        await click(el, '[data-manage-action="keys"]');
        await type(el, '#validate-manage-keys', NEWBLOB);
        await click(el, '[data-manage-action="review"]');
        assert.deepEqual(reviewTexts(el), [['Register 6 new session keys', 'session.setKeys']]);
        assert.equal(el.querySelector('strong.validate-manage-rule').textContent, ROTATE_RULE);
        assert.match(el.textContent, /The new keys are used from session 3002, in about 6 h\./);
        await click(el, '[data-manage-action="sign"]');
        const o = d.submits[0];
        assert.deepEqual(o.action.params.expectEvents, []);
        d.api.st.owners[NEWKEYS.grandpa] = OTHER;
        await assert.rejects(o.buildTx(d.api), /Key 1 \(grandpa\) is already registered to/);
    });
});

describe('bond more, change payee, rebond', () => {
    test('bond more: above what can be bonded refused; Max fills it; the request carries bondRequested', async () => {
        const { el, d } = await mount();
        await click(el, '[data-manage-action="bondExtra"]');
        const f = el.querySelector('#validate-manage-amount');
        assert.equal(f.getAttribute('data-input-kind'), 'amount');
        assert.ok(f.hasAttribute('data-amount-strict'));
        await type(el, '#validate-manage-amount', '600');
        await click(el, '[data-manage-action="review"]');
        assert.match(el.querySelector('#validate-manage-msg').textContent, /^That is more than this account can bond\./);
        await click(el, '[data-manage-action="max"]');
        assert.equal(el.querySelector('#validate-manage-amount').value, '498.98');
        await type(el, '#validate-manage-amount', '100');
        await click(el, '[data-manage-action="review"]');
        assert.deepEqual(reviewTexts(el), [['Add 100 PDEX to the bond', 'staking.bondExtra']]);
        assert.match(el.textContent, /Bonded PDEX takes 28 eras, about 28 d, to unbond\./);
        await click(el, '[data-manage-action="sign"]');
        assert.equal(d.submits[0].action.params.bondRequested, String(100n * PDEX));
        assert.equal(d.submits[0].expectedWallet, STASH);
    });
    test('change payee: the current choice checked; unchanged refused; another account reviewed', async () => {
        const { el } = await mount();
        await click(el, '[data-manage-action="payee"]');
        assert.equal(el.querySelector('input[name="validate-manage-payee"]:checked').value, 'staked');
        await click(el, '[data-manage-action="review"]');
        assert.equal(el.querySelector('#validate-manage-msg').textContent, 'That is where rewards go now. Nothing would change.');
        await check(el, 'input[name="validate-manage-payee"][value="account"]');
        const acc = el.querySelector('#validate-manage-payee-account');
        assert.equal(acc.hasAttribute('hidden'), false);
        assert.equal(acc.getAttribute('data-input-kind'), 'address');
        await type(el, '#validate-manage-payee-account', PAYEE);
        await click(el, '[data-manage-action="review"]');
        assert.equal(reviewTexts(el)[0][1], 'staking.setPayee');
        assert.match(el.textContent, /Applies at once, to every payout made from now on/);
    });
    test('rebond: above what is unbonding refused; up to it reviewed', async () => {
        const api = fakeApi({ ledger: { controller: STASH, stash: STASH, active: 450n * PDEX, total: 500n * PDEX, unlocking: [{ value: 50n * PDEX, era: 520 }] } });
        const { el } = await mount({ api });
        await click(el, '[data-manage-action="rebond"]');
        await type(el, '#validate-manage-amount', '60');
        await click(el, '[data-manage-action="review"]');
        assert.equal(el.querySelector('#validate-manage-msg').textContent, 'Only 50 PDEX is unbonding, so that is the most you can rebond.');
        await type(el, '#validate-manage-amount', '50');
        await click(el, '[data-manage-action="review"]');
        assert.deepEqual(reviewTexts(el), [['Rebond 50 PDEX', 'staking.rebond']]);
    });
});

describe('stop validating: the confirmation says what happens and when', () => {
    test('consequences, "Stop validating" signs from a secondary (C-1; never the error colour), no primary, Unbond instead to the existing flow', async () => {
        const { el, d } = await mount();
        const menuBtn = el.querySelector('[data-manage-action="chill"]');
        assert.ok(!menuBtn.classList.contains('validate-primary'));
        await click(el, '[data-manage-action="chill"]');
        for (const s of ['You stay bonded and keep your session keys.', 'You stop being a candidate from the next era.', 'keep the node running until era 500 ends', 'Your nominators keep their nominations']) assert.ok(el.textContent.includes(s), s);
        assert.deepEqual(reviewTexts(el), [['Stop validating', 'staking.chill']]);
        assert.deepEqual(primaries(el).map(b => b.textContent.trim()), []);   // text, never a node: a failing node walks the window
        const sign = el.querySelector('[data-manage-action="sign"]');
        assert.ok(sign.classList.contains('validate-secondary'));
        assert.equal(sign.textContent.trim(), 'Stop validating');
        assert.equal(el.querySelector('a[href="/unstake"]').textContent.trim(), 'Unbond instead');
        await click(el, '[data-manage-action="sign"]');
        assert.deepEqual(d.submits[0].action.params.expectEvents, ['staking.Chilled']);
    });
});

const bodyOfInit = () => { const src = stripComments(readRepo('script.js', import.meta.url)); const at = src.indexOf('function initValidatePage('); return at < 0 ? '' : src.slice(at, src.indexOf('\nfunction ', at + 10)); };
describe('the status page mounts the manage panel for the connected wallet only', () => {
    function pageDeps(over = {}) {
        const md = deps(over.manage || {});
        return { urlAddress: over.urlAddress || '', account: over.account || { status: 'connected', address: STASH }, isSame: (a, b) => a === b,
            fetchJson: async (u) => { if (u === '/api/validator/params') return PARAMS; if (u.includes('/status')) return { ...MODEL('active'), headline: 'Active in era 500.', pill: { word: 'Active', tone: 'positive' }, rows: [] }; throw new Error('unexpected ' + u); },
            helpIcon: () => '', esc: escapeHtml, shortAddr: (a) => a, navigate: () => {}, isAddress: () => true, manage: md };
    }
    test('own active stash: the manage section appears under the status', async () => {
        const { el } = dom();
        await mountValidatePage(el, pageDeps());
        await settle();
        assert.ok(el.querySelector('#validate-manage-slot .validate-manage'));
    });
    test('M3: with #validate-manage-title in the URL the title is scrolled to once the panel is mounted, and only then', async () => {
        for (const [hash, expected] of [['#validate-manage-title', 1], ['', 0], ['#other', 0]]) {
            const { w, el } = dom();
            w.location.hash = hash;
            const calls = [];
            w.HTMLElement.prototype.scrollIntoView = function (o) { calls.push({ id: this.id, o }); };
            await mountValidatePage(el, pageDeps());
            await settle();
            assert.ok(el.querySelector('#validate-manage-slot .validate-manage'));
            assert.equal(calls.length, expected, `hash "${hash}"`);
            if (expected) { assert.equal(calls[0].id, 'validate-manage-title'); assert.deepEqual(calls[0].o, { block: 'start' }); }
        }
    });
    // S12 small item: the stake card's NM-21 link goes to /validate?manage=bondExtra; the page opens the panel on that form, once.
    test('manageStart: the panel opens on the form the link names, on the first mount only', async () => {
        const { el } = dom();
        let start = 'bondExtra';
        const d = { ...pageDeps(), manageStart: () => { const s = start; start = null; return s; } };
        await mountValidatePage(el, d);
        await settle();
        assert.equal(el.querySelector('#validate-manage-slot #validate-manage-panel-title').textContent, 'Bond more');
        const again = dom();
        await mountValidatePage(again.el, d);
        await settle();
        assert.equal(again.el.querySelector('#validate-manage-slot #validate-manage-panel-title'), null, 'a later mount shows the menu');
        assert.ok(again.el.querySelector('#validate-manage-slot .validate-manage-actions'));
    });
    test('script.js: /validate?manage=<form> is read once and handed to the first mount; the parameter leaves the URL', () => {
        const body = bodyOfInit();
        assert.match(body, /const MANAGE_FORMS = \['commission', 'keys', 'bondExtra', 'payee', 'rebond'\];/);
        assert.match(body, /manageStart: \(\) => \{ const s = manageStart; manageStart = null; return s; \}/);
        assert.match(body, /searchParams\.delete\('manage'\)/);
    });
    test('no wallet connected: no manage section', async () => {
        const { el } = dom();
        await mountValidatePage(el, pageDeps({ account: { status: 'disconnected' }, urlAddress: STASH }));
        await settle();
        // amended (fidelity review 22): the slot is a card of its own in .validate-cards; it stays empty.
        assert.equal(el.querySelector('#validate-manage-slot .validate-manage'), null);
        assert.equal(el.querySelector('#validate-manage-slot').innerHTML, '');
    });
});

describe('wiring, inputs and brand', () => {
    const script = stripComments(readRepo('script.js', import.meta.url));
    test('script.js passes the manage deps (submitSignedTx, revision, multisig) to the status page; under 15,000 lines', () => {
        assert.match(script, /manage: validateSetupDeps\(false\)/);
        assert.ok(readRepo('script.js', import.meta.url).split('\n').length <= 15000);
    });
    test('/unstake opens the existing Unstake modal on the wallet page (unbond and withdraw are not built twice)', () => {
        assert.match(script, /target === 'unstake'/);
        assert.match(script, /walletEntryIntent = 'unstake'/);
        assert.match(script, /intent === 'unstake'[\s\S]{0,200}openUnstakeModal\(\)/);
    });
    test('the existing partial unbond reads the validator rule at signing (buildCheckedUnbondTx)', () => {
        assert.match(script, /import \{ buildCheckedUnbondTx, readMaxUnbondWarning \} from '\.\/lib\/validator-manage-chain\.js'/);
        assert.match(script, /buildTx: \(api\) => buildCheckedUnbondTx\(api, \{ signer: data\.address, value: pdexToPlanck\(amtStr\) \}\)/);
    });
    test('every new text box declares its paste kind; amounts are strict', () => {
        const src = readRepo('lib/validator-manage-view.js', import.meta.url);
        const a = auditSource(src, 'lib/validator-manage-view.js');
        assert.deepEqual(a.offenders, []);
        assert.ok(a.tags.filter(t => t.status === 'kind').length >= 4, 'the audit sees the manage fields');
        for (const m of src.matchAll(/<input[^>]*data-input-kind="amount"[^>]*>/g)) assert.match(m[0], /data-amount-strict/);
    });
    test('brand: the manage styles add no colour of their own; no inline styles; no dashes', () => {
        const css = readRepo('styles.css', import.meta.url).replace(/\/\*[\s\S]*?\*\//g, '');
        const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ sel: m[1].trim(), body: m[2] })).filter(r => /\.validate-manage/.test(r.sel));
        assert.ok(rules.length >= 3, 'the manage styles exist');
        for (const r of rules) assert.doesNotMatch(r.body, /--success|--brand-secondary|--error|#[0-9a-f]{3,8}\b|rgba?\(/i, r.sel);
        assert.doesNotMatch(stripComments(readRepo('lib/validator-manage-view.js', import.meta.url)), /style="/);
        for (const f of ['lib/validator-manage.js', 'lib/validator-manage-chain.js', 'lib/validator-manage-view.js']) assert.ok(!/[\u2013\u2014]/.test(readRepo(f, import.meta.url)), f);
    });
    test('the explorer never asks for a seed here either', () => {
        const src = ['lib/validator-manage.js', 'lib/validator-manage-chain.js', 'lib/validator-manage-view.js'].map(f => stripComments(readRepo(f, import.meta.url))).join('\n');
        assert.doesNotMatch(src, /type="password"|mnemonic|seed phrase/i);
    });
});

describe('review round 5: the menu follows the live chain, not the page model fetched at mount', () => {
    const labels = (el) => Array.from(el.querySelectorAll('[data-manage-action]')).map(b => b.textContent.trim());
    test('after a confirmed chill, Back to manage offers no Change commission and no Stop validating', async () => {
        const { el, d } = await mount();
        await click(el, '[data-manage-action="chill"]');
        await click(el, '[data-manage-action="sign"]');
        d.api.st.validating = false;
        d.submits[0].onSuccess();
        await settle();
        await click(el, '[data-manage-action="done"]');
        const l = labels(el);
        assert.ok(!l.includes('Change commission'), l.join());
        assert.ok(!l.includes('Stop validating'), l.join());
        assert.ok(l.includes('Rotate keys') && l.includes('Bond more') && l.includes('Change where rewards go'), l.join());
        assert.doesNotMatch(el.textContent, /Commission: /);
    });
    test('after a confirmed commission change, the menu shows the new commission', async () => {
        const { el, d } = await mount();
        await click(el, '[data-manage-action="commission"]');
        await type(el, '#validate-manage-commission', '7');
        await click(el, '[data-manage-action="review"]');
        await click(el, '[data-manage-action="sign"]');
        d.api.st.commission = 70_000_000;
        d.submits[0].onSuccess();
        await settle();
        await click(el, '[data-manage-action="done"]');
        assert.match(el.querySelector('.validate-setup-note').textContent, /Commission: 7%/);
        assert.ok(labels(el).includes('Change commission'));
    });
    test('Back to manage after a confirmed action also refreshes the status page when it can', async () => {
        let refreshed = 0;
        const x = dom();
        const d = deps();
        await mountValidatorManage(x.el, d, { stash: STASH, model: MODEL('active'), refresh: () => { refreshed++; } });
        await settle();
        await click(x.el, '[data-manage-action="chill"]');
        await click(x.el, '[data-manage-action="sign"]');
        d.api.st.validating = false;
        d.submits[0].onSuccess();
        await settle();
        await click(x.el, '[data-manage-action="done"]');
        assert.equal(refreshed, 1);
    });
    test('a waiting validator that is not validating any more gets the same trimmed menu', async () => {
        const api = fakeApi({ validating: false });
        const { el } = await mount({ api }, { state: 'waiting' });
        assert.ok(!labels(el).includes('Change commission'));
        assert.ok(!labels(el).includes('Stop validating'));
    });
    test('commission with the active bond below the live MinValidatorBond: refused in the form, with a Bond more link, nothing to sign', async () => {
        const api = fakeApi({ minBond: 600n * PDEX });
        const { el, d } = await mount({ api });
        await click(el, '[data-manage-action="commission"]');
        await type(el, '#validate-manage-commission', '7');
        await click(el, '[data-manage-action="review"]');
        assert.equal(el.querySelector('[data-manage-action="sign"]'), null);
        assert.match(el.querySelector('#validate-manage-msg').textContent, /at least 600 PDEX bonded/);
        assert.match(el.querySelector('#validate-manage-msg').textContent, /Bond more/);
        assert.ok(el.querySelector('[data-manage-action="goto-bond"]'));
        await click(el, '[data-manage-action="goto-bond"]');
        assert.equal(el.querySelector('#validate-manage-panel-title').textContent.trim(), 'Bond more');
        assert.equal(d.submits.length, 0);
    });
    test('the status page hands the manage panel a refresh that reads the status again', () => {
        const src = stripComments(readRepo('lib/validator-status-view.js', import.meta.url));
        assert.match(src, /mountValidatorManage\([\s\S]{0,200}refresh:/);
    });
});

describe('review round 5: /unstake route card and the Max warning in the Unstake modal', () => {
    const script = stripComments(readRepo('script.js', import.meta.url));
    test('Max on the Unstake modal reads whether the stash validates and shows the consequences before signing', () => {
        assert.match(script, /import \{[^}]*readMaxUnbondWarning[^}]*\} from '\.\/lib\/validator-manage-chain\.js'/);
        assert.match(script, /unstakeMax\.addEventListener\('click'[\s\S]{0,1600}readMaxUnbondWarning\(globalApi, data\.address\)/);
        assert.match(script, /unstake-modal-warning/);
        assert.match(readRepo('index.html', import.meta.url), /id="unstake-modal-warning"[^>]*role="status"/);
    });
    test('the warning is cleared when the amount is typed or the modal reopens', () => {
        assert.match(script, /unstakeAmtInputEl\.addEventListener\('input'[\s\S]{0,400}clearUnstakeWarning\(\)/);
        assert.match(script, /function openUnstakeModal\(\)[\s\S]{0,900}clearUnstakeWarning\(\)/);
    });
});

// ── Sprint 5: acting for the stash through a proxy or a multisig ──
// (intentional change: Sprint 4 showed "comes in a later release" here)
import { normalizeMultisig } from '../lib/multisig.js';
import { MULTISIG_CHANGE_WARNING, MULTISIG_FEE_NOTE, PROXY_FEE_NOTE } from '../lib/validator-delegate.js';
import { blake2AsHex } from '@polkadot/util-crypto';
import { declined, openEnds, refusedByNode, reviewDom, ranAndFailed, ranInPart } from './helpers/multisig-review-dom.js';
const SA = addr(141), SB = addr(142), SC = addr(143);
const enabled = (el) => Array.from(el.querySelectorAll('[data-manage-action]')).filter(b => !b.disabled).map(b => b.getAttribute('data-manage-action'));
const describedBy = (el, kind) => { const b = el.querySelector(`[data-manage-action="${kind}"]`); const id = b && b.getAttribute('aria-describedby'); return id ? el.querySelector('#' + id).textContent : ''; };

describe('a Staking proxy of the stash: the allowed actions through proxy.proxy, keys greyed with the reason', () => {
    const asProxy = (o = {}) => ({ api: fakeApi({ proxies: [{ delegate: PROXY, type: 'Staking', delay: 0 }], ...o }), account: { status: 'connected', address: PROXY } });
    test('menu: commission, bond more, payee and stop validating enabled; rotate keys disabled, "Key rotation needs the stash on this runtime"', async () => {
        const { el } = await mount(asProxy());
        assert.deepEqual(enabled(el), ['commission', 'nominations', 'bondExtra', 'payee', 'chill']);
        const keys = el.querySelector('[data-manage-action="keys"]');
        assert.equal(keys.disabled, true);
        assert.match(describedBy(el, 'keys'), /^Key rotation needs the stash on this runtime\./);
        assert.match(describedBy(el, 'keys'), /Connect the stash/);
        assert.match(el.textContent, /You are connected as a Staking proxy of this stash/);
    });
    test('commission review: signed by the proxy for the stash, the proxy pays; submit wraps proxy.proxy(stash, Staking, staking.validate) and expects the proxy wallet', async () => {
        const { el, d } = await mount(asProxy());
        await click(el, '[data-manage-action="commission"]');
        await type(el, '#validate-manage-commission', '7');
        await click(el, '[data-manage-action="review"]');
        assert.match(el.textContent, new RegExp('Signed by your proxy account ' + PROXY + ' for the stash ' + STASH));
        assert.ok(el.textContent.includes(PROXY_FEE_NOTE));
        assert.deepEqual(reviewTexts(el)[0], ['Change commission from 5% to 7%', 'proxy.proxy > staking.validate']);
        assert.ok(d.api.st.feeReads.includes(PROXY), 'the fee shown is the proxy\'s');
        await click(el, '[data-manage-action="sign"]');
        assert.equal(d.submits.length, 1);
        const o = d.submits[0];
        assert.equal(o.expectedWallet, PROXY, 'the proxy signs and pays: the fee preflight runs on it');
        assert.equal(o.expectedRevision, 'r1');
        const tx = await o.buildTx(d.api);
        const call = registry.createType('Call', tx.toHex());
        assert.equal(`${call.section}.${call.method}`, 'proxy.proxy');
        assert.equal(call.args[1].unwrap().toString(), 'Staking');
        assert.equal(`${call.args[2].section}.${call.args[2].method}`, 'staking.validate');
        assert.deepEqual(o.action.params.expectEvents, ['staking.ValidatorPrefsSet']);
    });
    test('success needs the chain re-read too: the outer and inner events alone do not say "confirmed"', async () => {
        const { el, d } = await mount(asProxy());
        await click(el, '[data-manage-action="chill"]');
        await click(el, '[data-manage-action="sign"]');
        d.submits[0].onSuccess();
        await settle();
        assert.match(el.textContent, /Waiting for the chain/, 'the stash still validates in the fake chain');
        d.api.st.validating = false;
        await click(el, '[data-manage-action="recheck"]');
        assert.match(el.textContent, /Submitted and confirmed/);
    });
    test('an announcement delay: every action disabled with the explanation; nothing can be signed', async () => {
        const { el, d } = await mount(asProxy({ proxies: [{ delegate: PROXY, type: 'Staking', delay: 100 }] }));
        assert.deepEqual(enabled(el), []);
        assert.match(describedBy(el, 'commission'), /announcement delay of 100 blocks/);
        assert.equal(d.submits.length, 0);
    });
});

describe('a multisig stash: the existing multisig review, pending validator changes with their approvals', () => {
    const m = normalizeMultisig({ signers: [SA, SB, SC], threshold: 2, name: 'Validator stash' });
    const MS = m.address;
    // The stash is the multisig: the fake chain's stash is MS here.
    const msApi = (o = {}) => fakeApi({ stash: MS, bonded: MS, ledger: { controller: MS, stash: MS, active: 500n * PDEX, total: 500n * PDEX, unlocking: [] }, ...o });
    const msDeps = (api, o = {}) => ({ api, account: { status: 'connected', address: MS }, isMultisig: (a) => a === MS, findMultisig: (a) => (a === MS ? m : null),
        multisigReview: (opts) => { (o.reviews || []).push(opts); }, ...o.extra });
    const hashOf = (call) => blake2AsHex(registry.createType('Call', call.toHex()).toU8a());
    // One open entry of Multisig.Multisigs, approved by SB.
    const pendingEntry = (call, since) => [{ args: [{ toString: () => MS }, { toHex: () => hashOf(call) }] },
        { isSome: true, isNone: false, unwrap: () => ({ when: { height: num(since), index: num(2) }, approvals: [SB], depositor: SB, deposit: num(1) }) }];
    async function mountMs(api, o = {}) {
        const x = dom();
        const d = deps(msDeps(api, o));
        await mountValidatorManage(x.el, d, { stash: MS, model: MODEL('active'), ...o.mount });
        await settle();
        return { ...x, d };
    }
    test('the actions are offered to the multisig wallet (the multisig is the stash); the review names the signer fee and the change warning', async () => {
        const { el, d } = await mountMs(msApi());
        assert.deepEqual(enabled(el), ['commission', 'nominations', 'keys', 'bondExtra', 'payee', 'chill']);
        await click(el, '[data-manage-action="chill"]');
        assert.ok(el.textContent.includes(MULTISIG_FEE_NOTE));
        assert.ok(el.textContent.includes(MULTISIG_CHANGE_WARNING));
        assert.match(el.textContent, /Signed by the multisig .* 2 of 3 approvals/);
        await click(el, '[data-manage-action="sign"]');
        const o = d.submits[0];
        assert.equal(o.expectedWallet, MS, 'submitSignedTx hands a multisig wallet to the existing multisig review');
        assert.equal(typeof o.onMultisigEnd, 'function');
        const tx = await o.buildTx(d.api);
        assert.equal(`${tx.section}.${tx.method}`, 'staking.chill', 'the inner call; the review wraps it in asMulti');
    });
    test('an approval recorded: the panel says so and who still has to approve; closed: nothing was signed', async () => {
        const { el, d } = await mountMs(msApi());
        await click(el, '[data-manage-action="chill"]');
        await click(el, '[data-manage-action="sign"]');
        d.submits[0].onMultisigEnd('approved', { stage: 'approved', text: 'Approval submitted; waiting for the other signers.' });
        await settle();
        assert.match(el.textContent, /Approval recorded/);
        assert.match(el.textContent, /needs 2 of 3 approvals/);
        assert.ok(el.textContent.includes(MULTISIG_CHANGE_WARNING));
        await click(el, '[data-manage-action="done"]');
        await click(el, '[data-manage-action="chill"]');
        await click(el, '[data-manage-action="sign"]');
        d.submits[1].onMultisigEnd('closed', { stage: 'closed', text: '' });
        await settle();
        assert.match(el.querySelector('#validate-manage-sign-msg').textContent, /closed without recording an approval/);
    });
    test('the real review closes: the panel says what the review knows, and only an end with nothing run is called one', async () => {
        const NOT_CONFIRMED = 'Submission is not confirmed. Check its status and refresh pending transactions before signing again.';
        const PART_RAN = 'The multisig call ran, but not all of it succeeded. Check the status card.';
        const PLAIN = 'The multisig review closed without recording an approval. Start again when you are ready.';
        const FAILED = 'The multisig call ran and failed. The stash was not changed. Start again when you are ready.';
        const cases = [
            ['closed unsigned', async (r) => { await r.close(); }, PLAIN],
            ['cancelled in the wallet', async (r) => { await r.sign(); await r.stage('cancelled'); await r.close(); }, PLAIN],
            ['not confirmed', async (r) => { await r.sign(); await r.stage('waiting'); await r.close(); }, NOT_CONFIRMED],
            ['not confirmed, closed while in flight', async (r) => { await r.sign(); await r.close(); await r.stage('unconfirmed'); }, NOT_CONFIRMED],
            ...openEnds().map(m => [`${m.key}, closed while in flight`, async (r) => { await r.sign(); await r.close(); await r.fail(m); }, NOT_CONFIRMED]),
            ['refused by the node, closed while in flight', async (r) => { await r.sign(); await r.close(); await r.fail(refusedByNode()); }, PLAIN],
            ['a no in the wallet, closed while in flight', async (r) => { await r.sign(); await r.close(); await r.fail(declined()); }, PLAIN],
            ['ran in part', async (r) => { await r.sign(); await r.fail(ranInPart()); }, PART_RAN],
            ['ran and failed', async (r) => { await r.sign(); await r.fail(ranAndFailed()); await r.close(); }, FAILED],
            ['ran and failed, closed while in flight', async (r) => { await r.sign(); await r.close(); await r.fail(ranAndFailed()); }, FAILED],
            ['ran and failed, signed again, then cancelled', async (r) => { await r.sign(); await r.fail(ranAndFailed()); await r.load(); await r.sign(); await r.stage('cancelled'); await r.close(); }, PLAIN]
        ];
        for (const [name, act, text] of cases) {
            const review = reviewDom();
            try {
                const { el } = await mountMs(msApi(), { extra: { submit: (o) => review.open(o) } });
                await click(el, '[data-manage-action="chill"]');
                await click(el, '[data-manage-action="sign"]');
                await act(review);
                await settle();
                const own = text === NOT_CONFIRMED || text === PART_RAN;   // the review's own words: an amber line that is kept
                const kept = el.querySelector('#validate-manage-kept');
                assert.equal(kept ? kept.textContent : '', own ? text : '', name);
                if (own) assert.ok(kept.classList.contains('is-warn') && kept.getAttribute('role') === 'status', name);
                assert.equal(el.querySelector('#validate-manage-sign-msg').textContent, own ? '' : text, name);
                assert.equal(el.querySelector('[data-manage-action="sign"]').disabled, false, name);
            } finally { await review.done(); }
        }
    });
    test('a late end of an earlier attempt: a plain close does not replace what a newer attempt said; a text does show', async () => {
        const { el, d } = await mountMs(msApi());
        await click(el, '[data-manage-action="chill"]');
        await click(el, '[data-manage-action="sign"]');
        await click(el, '[data-manage-action="sign"]');
        const said = () => (el.querySelector('#validate-manage-kept') || { textContent: '' }).textContent + el.querySelector('#validate-manage-sign-msg').textContent;
        d.submits[1].onMultisigEnd('closed', { stage: 'closed', text: 'Not sure.', ranFailed: false });
        assert.equal(said(), 'Not sure.');
        d.submits[0].onMultisigEnd('closed', { stage: 'closed', text: '', ranFailed: false });
        assert.equal(said(), 'Not sure.');
        d.submits[0].onMultisigEnd('closed', { stage: 'closed', text: '', ranFailed: true });
        assert.equal(said(), 'Not sure.');
        d.submits[0].onMultisigEnd('closed', { stage: 'closed', text: 'Ran in part.', ranFailed: false });
        assert.equal(said(), 'Ran in part.');
    });
    test('the newest review closed unsigned does not replace a warning an earlier attempt gave meanwhile', async () => {
        const review = reviewDom();
        try {
            const { el } = await mountMs(msApi(), { extra: { submit: (o) => review.open(o) } });
            const said = () => (el.querySelector('#validate-manage-kept') || { textContent: '' }).textContent + el.querySelector('#validate-manage-sign-msg').textContent;
            const NOT_CONFIRMED = /^Submission is not confirmed\./;
            await click(el, '[data-manage-action="chill"]');
            await click(el, '[data-manage-action="sign"]');
            await review.sign();
            await review.close();   // its transaction is still on its way
            await click(el, '[data-manage-action="sign"]');
            await review.stage('unconfirmed');
            assert.match(said(), NOT_CONFIRMED);
            await review.close();
            assert.match(said(), NOT_CONFIRMED);
            await click(el, '[data-manage-action="sign"]');   // a new attempt speaks for itself again
            await review.close();
            assert.match(said(), /closed without recording an approval/);
        } finally { await review.done(); }
    });
    test('a plain end of a review does not speak on the panel of another change opened since', async () => {
        const { el, d } = await mountMs(msApi());
        await click(el, '[data-manage-action="chill"]');
        await click(el, '[data-manage-action="sign"]');
        await click(el, '[data-manage-action="cancel"]');
        await click(el, '[data-manage-action="chill"]');
        d.submits[0].onMultisigEnd('closed', { stage: 'closed', text: '', ranFailed: false });
        assert.equal(el.querySelector('#validate-manage-sign-msg').textContent, '');
    });
    test('pending validator changes for the multisig: the change, approvals of threshold, who approved, who has not; Review and approve opens the multisig review', async () => {
        const chill = ex.staking.chill();
        const hash = blake2AsHex(registry.createType('Call', chill.toHex()).toU8a());
        const pending = [[{ args: [{ toString: () => MS }, { toHex: () => hash }] }, { isSome: true, isNone: false, unwrap: () => ({ when: { height: num(900), index: num(2) }, approvals: [SB], depositor: SB, deposit: num(1) }) }]];
        const reviews = [];
        const api = msApi({ pending });
        const x = dom();
        const d = deps({ ...msDeps(api, { reviews }), recoverCall: async () => chill.toHex() });
        await mountValidatorManage(x.el, d, { stash: MS, model: MODEL('active') });
        await settle();
        const el = x.el;
        const list = el.querySelector('.validate-manage-pending');
        assert.ok(list, 'the pending list');
        assert.match(list.textContent, /Stop validating/);
        assert.match(list.textContent, /1 of 2 approvals/);
        assert.match(list.textContent, /Started at block #900/);
        assert.ok(list.textContent.includes(MULTISIG_CHANGE_WARNING));
        await click(el, '[data-manage-action="ms-approve"]');
        assert.equal(reviews.length, 1);
        assert.deepEqual([reviews[0].mode, reviews[0].callHash, reviews[0].callHex, reviews[0].multisig.address], ['approve', hash, chill.toHex(), MS]);
    });

    // Issue 295, C: what an earlier attempt still has to say, beside what the newest one says.
    describe('the sign form keeps an earlier attempt\'s warning on a line of its own', () => {
        const UNSURE = 'Submission is not confirmed. Check its status and refresh pending transactions before signing again.';
        const EARLIER = 'An earlier approval was recorded. Check pending validator changes before you sign again.';
        const kept = (el) => { const k = el.querySelector('#validate-manage-kept'); return k ? k.textContent : ''; };
        const signMsg = (el) => el.querySelector('#validate-manage-sign-msg').textContent;
        const title = (el) => { const h = el.querySelector('#validate-manage-panel-title'); return h ? h.textContent.trim() : ''; };
        const unsure = (o) => o.onMultisigEnd('closed', { stage: 'closed', text: UNSURE, ranFailed: false });
        const approved = (o) => o.onMultisigEnd('approved', { stage: 'approved', text: 'Approval submitted; waiting for the other signers.' });
        const signTwice = async (o = {}, api = msApi()) => {
            const x = await mountMs(api, o);
            await click(x.el, '[data-manage-action="chill"]');
            await click(x.el, '[data-manage-action="sign"]');
            await click(x.el, '[data-manage-action="sign"]');
            return x;
        };
        test('the real review: the warning of attempt 1 comes after attempt 2 was started, then attempt 2 fails: both show, the warning first', async () => {
            const review = reviewDom();
            try {
                const sent = [];
                const { el } = await mountMs(msApi(), { extra: { submit: (o) => { sent.push(o); if (sent.length === 1) return review.open(o); } } });
                await click(el, '[data-manage-action="chill"]');
                await click(el, '[data-manage-action="sign"]');
                await review.sign();
                await review.close();
                await click(el, '[data-manage-action="sign"]');
                assert.equal(sent.length, 2);
                await review.stage('unconfirmed');
                sent[1].onError('The network fee changed.');
                await settle();
                assert.equal(kept(el), UNSURE);
                assert.equal(signMsg(el), 'The network fee changed.');
                const line = el.querySelector('#validate-manage-kept');
                assert.equal(line.nextElementSibling && line.nextElementSibling.id, 'validate-manage-sign-msg');
                assert.ok(line.classList.contains('is-warn') && line.querySelector('.bx-error'));
            } finally { await review.done(); }
        });
        test('the sign line: neutral for an open end, a no in the wallet and a closed review, red with an icon for an error', async () => {
            const { el, d } = await mountMs(msApi());
            await click(el, '[data-manage-action="chill"]'); await click(el, '[data-manage-action="sign"]');
            const o = d.submits[0], p = () => el.querySelector('#validate-manage-sign-msg');
            const end = { open: buildTxModel({}, { type: 'Dropped' }, null, null), no: buildTxModel({}, 'failed', null, new Error('Cancelled')), real: buildTxModel({}, 'failed', null, new Error('Some words of a wallet')) };
            const look = () => [p().textContent, p().getAttribute('data-state'), p().querySelector('i') && p().querySelector('i').className, p().getAttribute('aria-live')];
            const NOTE = ['note', 'bx bx-info-circle ui-hint-icon', 'polite'], RED = ['error', 'bx bx-error-circle ui-hint-icon', 'polite'];
            for (const [m, want] of [[end.real, RED], [end.open, NOTE], [end.real, RED], [end.no, NOTE]]) { o.onError(m.text, m); assert.deepEqual(look(), [m.text, ...want]); }
            o.onError('Nope.'); assert.deepEqual(look(), ['Nope.', ...RED]);
            o.onMultisigEnd('closed', { stage: 'closed', text: '' });
            assert.deepEqual(look(), ['The multisig review closed without recording an approval. Start again when you are ready.', ...NOTE]);
            o.onMultisigEnd('closed', { stage: 'closed', text: '', ranFailed: true });
            assert.deepEqual(look().slice(1), RED, 'the call ran and failed');
            await click(el, '[data-manage-action="sign"]'); assert.deepEqual(look(), ['', null, null, 'polite']);
        });
        test('the next Sign takes both lines away; Back and Cancel take the warning away', async () => {
            const { el, d } = await signTwice();
            unsure(d.submits[0]);
            d.submits[1].onError('Nope.');
            await click(el, '[data-manage-action="sign"]');
            assert.deepEqual([kept(el), signMsg(el)], ['', '']);
            unsure(d.submits[2]);
            assert.equal(kept(el), UNSURE);
            await click(el, '[data-manage-action="cancel"]');
            await click(el, '[data-manage-action="commission"]');
            assert.equal(kept(el), '');
            await type(el, '#validate-manage-commission', '7');
            await click(el, '[data-manage-action="review"]');
            await click(el, '[data-manage-action="sign"]');
            unsure(d.submits[3]);
            assert.equal(kept(el), UNSURE);
            await click(el, '[data-manage-action="back"]');
            assert.equal(kept(el), '');
        });
        test('a late approval of an earlier attempt on the same review: said in a neutral line, the form and the focus stay', async () => {
            const { el, d, doc } = await signTwice();
            const button = el.querySelector('[data-manage-action="sign"]');
            button.focus();
            approved(d.submits[0]);
            approved(d.submits[0]);
            await settle();
            assert.equal(title(el), 'Stop validating');
            assert.ok(doc.activeElement === button, 'focus stays');
            assert.equal(kept(el), EARLIER);
            const line = el.querySelector('#validate-manage-kept');
            assert.ok(line.classList.contains('is-info') && line.querySelector('.bx-info-circle') && line.getAttribute('role') === 'status');
            d.submits[1].onError('Nope.');
            assert.deepEqual([kept(el), signMsg(el)], [EARLIER, 'Nope.']);
        });
        test('a kept warning stays in front of a late approval, whichever came first', async () => {
            for (const order of [[unsure, approved], [approved, unsure]]) {
                const { el, d } = await signTwice();
                await click(el, '[data-manage-action="sign"]');
                order[0](d.submits[0]);
                order[1](d.submits[1]);
                assert.equal(kept(el), `${UNSURE} ${EARLIER}`);
                assert.ok(el.querySelector('#validate-manage-kept').classList.contains('is-warn'));
            }
        });
        test('a late approval on the form of another change: the typed amount stays, the line follows into the review, and Cancel reads the pending changes again', async () => {
            const api = msApi();
            const { el, d, doc } = await mountMs(api);
            await click(el, '[data-manage-action="chill"]');
            await click(el, '[data-manage-action="sign"]');
            await click(el, '[data-manage-action="cancel"]');
            await click(el, '[data-manage-action="commission"]');
            await type(el, '#validate-manage-commission', '1');
            const field = el.querySelector('#validate-manage-commission');
            field.focus();
            api.st.pending = [pendingEntry(ex.staking.chill(), 900)];
            approved(d.submits[0]);
            await settle();
            assert.equal(title(el), 'Change commission');
            assert.equal(kept(el), EARLIER);
            assert.ok(doc.activeElement === field, 'focus stays');
            assert.equal(field.value, '1');
            await click(el, '[data-manage-action="review"]');   // below the minimum: refused in the form
            assert.equal(kept(el), EARLIER, 'a form error does not take it away');
            assert.notEqual(el.querySelector('#validate-manage-msg').textContent, '');
            await type(el, '#validate-manage-commission', '7');
            await click(el, '[data-manage-action="review"]');
            assert.equal(kept(el), EARLIER);
            assert.ok(el.querySelector('.validate-manage-pending') == null);
            await click(el, '[data-manage-action="back"]');
            await click(el, '[data-manage-action="cancel"]');
            assert.ok(el.querySelector('.validate-manage-pending'), 'the change is listed now');
            assert.equal(doc.activeElement && doc.activeElement.getAttribute('data-manage-action'), 'commission', 'focus on the button that opened the form');
            assert.equal(kept(el), '');
        });
        for (const words of [UNSURE, 'The multisig call ran, but not all of it succeeded. Check the status card.']) {
            test('a late review result stays visible on the Manage menu: ' + words, async () => {
                const { el, d, doc } = await mountMs(msApi());
                await click(el, '[data-manage-action="chill"]');
                await click(el, '[data-manage-action="sign"]');
                await click(el, '[data-manage-action="cancel"]');
                const focused = doc.activeElement;
                d.submits[0].onMultisigEnd('closed', { stage: 'closed', text: words });
                assert.equal(kept(el), words);
                assert.equal(el.querySelector('#validate-manage-kept').getAttribute('role'), 'status');
                assert.ok(doc.activeElement === focused);
                approved(d.submits[0]); await settle();
                assert.equal(kept(el), '');
            });
        }
        test('a late approval while the menu is open: the pending changes are read again, no line', async () => {
            const api = msApi();
            const { el, d } = await mountMs(api);
            await click(el, '[data-manage-action="chill"]');
            await click(el, '[data-manage-action="sign"]');
            await click(el, '[data-manage-action="cancel"]');
            api.st.pending = [pendingEntry(ex.staking.chill(), 900)];
            approved(d.submits[0]);
            await settle();
            assert.ok(el.querySelector('.validate-manage-pending'));
            assert.equal(title(el), '');
            assert.equal(kept(el), '');
        });
        test('a late approval while the menu is open: focus stays on the button the person is on, and goes nowhere when it was nowhere', async () => {
            for (const on of ['payee', null]) {
                const { el, d, doc } = await mountMs(msApi());
                await click(el, '[data-manage-action="chill"]');
                await click(el, '[data-manage-action="sign"]');
                await click(el, '[data-manage-action="cancel"]');
                if (on) el.querySelector(`[data-manage-action="${on}"]`).focus(); else doc.activeElement.blur();
                approved(d.submits[0]);
                await settle();
                assert.equal((doc.activeElement && doc.activeElement.getAttribute('data-manage-action')) || null, on);
            }
        });
        // The review reports a call that ran as 'executed', and onSuccess follows.
        const ran = async (o) => { if (o.onMultisigEnd) o.onMultisigEnd('executed', { stage: 'executed', text: '' }); o.onSuccess(); await settle(); };
        const WENT = 'An earlier change went through. Check your validator before you sign again.';
        const toCommission = async (el, v) => {
            await click(el, '[data-manage-action="commission"]');
            await type(el, '#validate-manage-commission', v);
            await click(el, '[data-manage-action="review"]');
        };
        test('not confirmed, and later the same attempt did run or was recorded: the result does not carry the warning any more', async () => {
            const x = await mountMs(msApi());
            await toCommission(x.el, '7');
            await click(x.el, '[data-manage-action="sign"]');
            unsure(x.d.submits[0]);
            x.d.api.st.commission = 70_000_000;
            await ran(x.d.submits[0]);
            assert.equal(title(x.el), 'Done');
            assert.equal(kept(x.el), '');
            const y = await mountMs(msApi());
            await click(y.el, '[data-manage-action="chill"]');
            await click(y.el, '[data-manage-action="sign"]');
            unsure(y.d.submits[0]);
            approved(y.d.submits[0]);
            assert.equal(title(y.el), 'Approval recorded');
            assert.equal(kept(y.el), '');
        });
        test('a warning that another attempt gave stays beside the result, also when the attempt that ran had given one too', async () => {
            for (const both of [false, true]) {
                const { el, d } = await signTwice();
                unsure(d.submits[0]);
                if (both) d.submits[1].onMultisigEnd('closed', { stage: 'closed', text: 'Ran in part.', ranFailed: false });
                await ran(d.submits[1]);
                assert.equal(title(el), 'Waiting for the chain');
                assert.equal(kept(el), UNSURE);
            }
        });
        test('the newest attempt closed without words of its own, or ran and failed: said also under a kept line', async () => {
            for (const [first, line] of [[unsure, UNSURE], [approved, EARLIER]]) {
                for (const [ranFailed, words] of [[false, /closed without recording an approval/], [true, /ran and failed/]]) {
                    const { el, d } = await signTwice();
                    first(d.submits[0]);
                    d.submits[1].onMultisigEnd('closed', { stage: 'closed', text: '', ranFailed });
                    assert.equal(kept(el), line);
                    assert.match(signMsg(el), words);
                }
            }
        });
        for (const [who, open] of [['a multisig', () => mountMs(msApi())], ['a wallet without a multisig', () => mount()]]) {
            test(`${who}: an earlier attempt goes through after the next one was started on the same review: said once, the form and the focus stay`, async () => {
                const { el, d, doc } = await open();
                await click(el, '[data-manage-action="chill"]');
                await click(el, '[data-manage-action="sign"]');
                await click(el, '[data-manage-action="sign"]');
                const button = el.querySelector('[data-manage-action="sign"]');
                button.focus();
                await ran(d.submits[0]);
                assert.equal(title(el), 'Stop validating');
                assert.ok(doc.activeElement === button, 'focus stays');
                assert.equal(kept(el), WENT);
                const line = el.querySelector('#validate-manage-kept');
                assert.ok(line.classList.contains('is-info') && line.querySelector('.bx-info-circle') && line.getAttribute('role') === 'status');
                await ran(d.submits[1]);   // the newest one on its own review: the result, as always
                assert.equal(title(el), 'Waiting for the chain');
            });
            test(`${who}: an earlier change goes through while another form is open: what was typed stays, Cancel reads the chain again`, async () => {
                const { el, d, doc } = await open();
                await toCommission(el, '7');
                await click(el, '[data-manage-action="sign"]');
                await click(el, '[data-manage-action="back"]');
                await click(el, '[data-manage-action="cancel"]');
                await click(el, '[data-manage-action="bondExtra"]');
                await type(el, '#validate-manage-amount', '12');
                const field = el.querySelector('#validate-manage-amount');
                field.focus();
                d.api.st.commission = 70_000_000;
                await ran(d.submits[0]);
                assert.equal(title(el), 'Bond more');
                assert.ok(el.querySelector('#validate-manage-amount') === field && doc.activeElement === field);
                assert.equal(field.value, '12');
                assert.equal(kept(el), WENT);
                await click(el, '[data-manage-action="cancel"]');
                assert.match(el.textContent, /Commission: 7%/);
                assert.equal(doc.activeElement && doc.activeElement.getAttribute('data-manage-action'), 'bondExtra');
            });
            test(`${who}: a change goes through while the menu is open: the menu is read again, no line, focus on the same button`, async () => {
                const { el, d, doc } = await open();
                await toCommission(el, '7');
                await click(el, '[data-manage-action="sign"]');
                await click(el, '[data-manage-action="back"]');
                await click(el, '[data-manage-action="cancel"]');
                el.querySelector('[data-manage-action="payee"]').focus();
                d.api.st.commission = 70_000_000;
                await ran(d.submits[0]);
                assert.equal(title(el), '');
                assert.match(el.textContent, /Commission: 7%/);
                assert.equal(kept(el), '');
                assert.equal(doc.activeElement && doc.activeElement.getAttribute('data-manage-action'), 'payee');
            });
            test(`${who}: the form is left while the chain is read for the result, or for Check again: the answer paints nothing over the next one`, async () => {
                for (const again of [false, true]) {
                    const { el, d } = await open();
                    await toCommission(el, '7');
                    await click(el, '[data-manage-action="sign"]');
                    const gates = [], real = d.api.query.staking.validators;
                    const gate = () => { d.api.query.staking.validators = Object.assign((...a) => new Promise(r => gates.push(() => r(real(...a)))), { size: real.size }); };
                    if (!again) gate();
                    await ran(d.submits[0]);
                    if (again) { gate(); await click(el, '[data-manage-action="recheck"]'); }
                    assert.equal(gates.length, 1, 'the chain is being read');
                    d.api.query.staking.validators = real;
                    await click(el, `[data-manage-action="${again ? 'done' : 'back'}"]`);
                    if (!again) await click(el, '[data-manage-action="cancel"]');
                    await click(el, '[data-manage-action="payee"]');
                    gates[0]();
                    await settle();
                    assert.equal(title(el), 'Change where rewards go');
                    assert.equal(kept(el), again ? '' : WENT);
                }
            });
        }
        test('not confirmed, then another form, then it did run: the warning makes place for what is known now', async () => {
            const { el, d } = await mountMs(msApi());
            await click(el, '[data-manage-action="chill"]');
            await click(el, '[data-manage-action="sign"]');
            await click(el, '[data-manage-action="cancel"]');
            await click(el, '[data-manage-action="payee"]');
            unsure(d.submits[0]);
            assert.equal(kept(el), UNSURE);
            await ran(d.submits[0]);
            assert.equal(kept(el), WENT);
        });
        test('an approval while the way back to the menu is still reading: no result is drawn over it, the list is read again', async () => {
            const api = msApi();
            const { el, d } = await signTwice({}, api);
            approved(d.submits[0]);   // the list is read again on the way to the menu
            const gates = [], real = api.query.multisig.multisigs.entries;
            api.query.multisig.multisigs.entries = () => new Promise(r => gates.push(r));
            await click(el, '[data-manage-action="cancel"]');
            assert.equal(gates.length, 1, 'the list is being read');
            api.query.multisig.multisigs.entries = real;
            api.st.pending = [pendingEntry(ex.staking.chill(), 900)];
            approved(d.submits[1]);
            assert.equal(title(el), '');
            await settle();
            gates[0]([]);
            await settle();
            assert.ok(el.querySelector('.validate-manage-pending'));
        });
        // The next reads of the validator wait in the list returned, until they are let go one by one.
        const gateValidators = (api) => {
            const gates = [], real = api.query.staking.validators;
            api.query.staking.validators = Object.assign((...a) => new Promise(r => gates.push(() => r(real(...a)))), { size: real.size });
            return gates;
        };
        test('Check again, then Back to manage while both read: the answer for the result is not drawn over the way back', async () => {
            const { el, d } = await mount();
            await toCommission(el, '7');
            await click(el, '[data-manage-action="sign"]');
            await ran(d.submits[0]);
            const gates = gateValidators(d.api);
            await click(el, '[data-manage-action="recheck"]');
            await click(el, '[data-manage-action="done"]');
            assert.equal(gates.length, 2);
            gates[0]();
            await settle();
            assert.equal(title(el), '');
            gates[1]();
            await settle();
            assert.ok(el.querySelector('.validate-manage-actions'));
        });
        test('a change goes through after the panel was left for another account, or it is left during the read: the panel that was left is not touched', async () => {
            for (const reading of [false, true]) {
                const { el, d } = await mountMs(msApi());
                await toCommission(el, '7');
                await click(el, '[data-manage-action="sign"]');
                const gates = gateValidators(d.api);
                if (reading) await ran(d.submits[0]); else unsure(d.submits[0]);
                assert.equal(gates.length, reading ? 1 : 0);
                const left = el.firstChild;
                await mountValidatorManage(el, deps(), { stash: STASH, model: MODEL('active') });
                await settle();
                const html = [left.innerHTML, el.innerHTML];
                if (reading) gates[0](); else await ran(d.submits[0]);
                await settle();
                assert.deepEqual([left.innerHTML, el.innerHTML], html);
            }
        });
        test('a late approval after the panel was left for another account writes nothing', async () => {
            const { el, d } = await signTwice();
            await mountValidatorManage(el, deps(), { stash: STASH, model: MODEL('active') });
            await settle();
            const html = el.innerHTML;
            approved(d.submits[0]);
            unsure(d.submits[1]);
            await settle();
            assert.equal(el.innerHTML, html);
        });
    });

    // Issue 295, B: Review and approve in the pending list.
    describe('Review and approve that closed: the change says how, the list is read again', () => {
        const UNSURE = 'Submission is not confirmed. Check its status and refresh pending transactions before signing again.';
        const PART = 'The multisig call ran, but not all of it succeeded. Check the status card.';
        const FAILED = 'The multisig call ran and failed. The stash was not changed. ';
        const PLAIN = 'The multisig review closed without recording an approval. ';
        const AGAIN = 'Review it again when you are ready.';
        const T = { stage: 'closed', text: UNSURE, ranFailed: false }, F = { stage: 'closed', text: '', ranFailed: true }, P = { stage: 'closed', text: '', ranFailed: false };
        const calls = () => [ex.staking.chill(), ex.staking.bondExtra(5n * PDEX), ex.staking.bondExtra(9n * PDEX)];
        const LINE = '#validate-manage-pending-msg';
        const lineOf = (el) => el.querySelector(LINE);
        const said = (el) => { const l = lineOf(el); return l ? l.textContent : ''; };
        const approveBtn = (el, hash) => el.querySelector(`[data-manage-action="ms-approve"][data-hash="${hash}"]`);
        const liOf = (el, hash) => approveBtn(el, hash).closest('li');
        async function world(n = 3, extra = {}) {
            const list = calls().slice(0, n), entries = list.map((c, i) => pendingEntry(c, 900 + i)), hashes = list.map(hashOf);
            const api = msApi({ pending: entries.slice() }), reviews = [];
            const x = await mountMs(api, { reviews, extra: { recoverCall: async (_a, _p, h) => (list.find(c => hashOf(c) === h) || { toHex: () => '' }).toHex(), ...extra.deps }, mount: extra.mount });
            let reads = 0;
            const entriesFn = api.query.multisig.multisigs.entries;
            api.query.multisig.multisigs.entries = async (...a) => { reads++; return entriesFn(...a); };
            const press = async (i) => { const b = approveBtn(x.el, hashes[i]); b.focus(); b.click(); await settle(); };
            return { ...x, api, reviews, hashes, entries, press, reads: () => reads };
        }
        const words = { T: [T, UNSURE, UNSURE, 'is-warn', 'bx-error', 'status'],
            F: [F, FAILED + AGAIN, FAILED + 'The change is no longer pending. Start it again if you still want it.', 'is-error', 'bx-error-circle', 'alert'],
            P: [P, PLAIN + AGAIN, PLAIN + 'The change is no longer pending.', 'is-info', 'bx-info-circle', 'status'] };
        const look = (el, [, , , cls, glyph, role]) => {
            const l = lineOf(el);
            assert.ok(l.classList.contains(cls) && l.classList.contains('validate-setup-note') && l.querySelector('.' + glyph));
            assert.equal(l.getAttribute('role'), role);
            assert.equal(el.querySelectorAll(LINE).length, 1);
        };
        for (const [kind, w] of Object.entries(words)) {
            test(`${kind}, still pending: in that change, above its button, after one new read; focus on the button`, async () => {
                const x = await world();
                await x.press(1);
                x.reviews[0].onEnd('closed', w[0]);
                await settle();
                assert.equal(x.reads(), 1);
                assert.equal(said(x.el), w[1]);
                look(x.el, w);
                assert.ok(liOf(x.el, x.hashes[1]).contains(lineOf(x.el)));
                assert.ok(lineOf(x.el).nextElementSibling === approveBtn(x.el, x.hashes[1]));
                assert.ok(x.doc.activeElement === approveBtn(x.el, x.hashes[1]));
            });
            test(`${kind}, gone from the list: under the heading, before the warning; focus on the next change`, async () => {
                const x = await world();
                await x.press(1);
                x.api.st.pending = [x.entries[0], x.entries[2]];
                x.reviews[0].onEnd('closed', w[0]);
                await settle();
                assert.equal(said(x.el), kind === 'T' ? 'The change you reviewed is no longer pending. ' + UNSURE : w[2]);
                look(x.el, w);
                assert.equal(lineOf(x.el).previousElementSibling.id, 'validate-manage-pending-title');
                assert.ok(x.doc.activeElement === approveBtn(x.el, x.hashes[2]));
            });
            test(`${kind}, nothing pending any more: the line alone where the section stood; focus on the first action`, async () => {
                const x = await world(1);
                await x.press(0);
                x.api.st.pending = [];
                x.reviews[0].onEnd('closed', w[0]);
                await settle();
                assert.equal(said(x.el), kind === 'T' ? 'The change you reviewed is no longer pending. ' + UNSURE : w[2]);
                look(x.el, w);
                assert.ok(x.el.querySelector('#validate-manage-pending-title') == null);
                assert.equal(x.doc.activeElement && x.doc.activeElement.getAttribute('data-manage-action'), 'commission');
            });
            test(`${kind}, the list could not be read: the words without a claim about the list`, async () => {
                const x = await world(1);
                await x.press(0);
                x.api.query.multisig.multisigs.entries = async () => { throw new Error('offline'); };
                x.reviews[0].onEnd('closed', w[0]);
                await settle();
                assert.equal(said(x.el), w[1]);
                assert.ok(x.el.querySelector('.validate-manage-actions'), 'the menu is there');
            });
        }
        test('the real review: closed unsigned, not confirmed, ran in part, ran and failed', async () => {
            const cases = [
                [async (r) => { await r.close(); }, PLAIN + AGAIN, 'is-info'],
                [async (r) => { await r.sign(); await r.close(); await r.stage('unconfirmed'); }, UNSURE, 'is-warn'],
                [async (r) => { await r.sign(); await r.fail(ranInPart()); }, PART, 'is-warn'],
                [async (r) => { await r.sign(); await r.close(); await r.fail(ranAndFailed()); }, FAILED + AGAIN, 'is-error']
            ];
            for (const [act, text, cls] of cases) {
                const review = reviewDom();
                try {
                    const x = await world(3, { deps: { multisigReview: (o) => review.open({ onSuccess: o.onSuccess, onMultisigEnd: o.onEnd, action: o.inner }) } });
                    await x.press(1);
                    await act(review);
                    await settle();
                    assert.equal(said(x.el), text);
                    assert.ok(lineOf(x.el).classList.contains(cls));
                    assert.ok(liOf(x.el, x.hashes[1]).contains(lineOf(x.el)));
                } finally { await review.done(); }
            }
        });
        test('the chain cannot be reached: the message stays beside Retry, and after Retry it is in its change again', async () => {
            const x = await world(3, { mount: { start: 'commission' } });
            await click(x.el, '[data-manage-action="cancel"]');
            await x.press(1);
            const bonded = x.api.query.staking.bonded;
            x.api.query.staking.bonded = async () => { throw new Error('offline'); };
            x.reviews[0].onEnd('closed', T);
            await settle();
            assert.match(x.el.textContent, /cannot reach the chain/);
            assert.equal(said(x.el), UNSURE);
            assert.equal(x.doc.activeElement && x.doc.activeElement.getAttribute('data-manage-action'), 'retry');
            x.api.query.staking.bonded = bonded;
            await click(x.el, '[data-manage-action="retry"]');
            assert.ok(liOf(x.el, x.hashes[1]).contains(lineOf(x.el)), 'the menu, not the form the panel was first opened on');
            assert.equal(said(x.el), UNSURE);
        });
        test('while the chain is being read the message is on screen already', async () => {
            const x = await world();
            await x.press(1);
            let go;
            x.api.query.multisig.multisigs.entries = () => new Promise(r => { go = () => r(x.entries); });
            x.reviews[0].onEnd('closed', T);
            await settle();
            assert.match(x.el.textContent, /Reading the chain/);
            assert.ok(x.el.textContent.includes(UNSURE));
            go();
            await settle();
            assert.ok(liOf(x.el, x.hashes[1]).contains(lineOf(x.el)));
        });
        test('a panel opened on a form (My stashes): the end comes back to the menu and its list, not to that form', async () => {
            const x = await world(3, { mount: { start: 'commission' } });
            await click(x.el, '[data-manage-action="cancel"]');
            await x.press(1);
            x.reviews[0].onEnd('closed', P);
            await settle();
            assert.equal(said(x.el), PLAIN + AGAIN);
        });
        test('the last change left: focus on the previous one; only other transactions left: on the heading', async () => {
            const x = await world();
            await x.press(2);
            x.api.st.pending = x.entries.slice(0, 2);
            x.reviews[0].onEnd('closed', P);
            await settle();
            assert.ok(x.doc.activeElement === approveBtn(x.el, x.hashes[1]));
            const y = await world(1);
            const foreign = pendingEntry(ex.system.remark('0x01'), 950);
            y.api.st.pending = [y.entries[0], foreign];
            await y.press(0);
            y.reviews[0].onEnd('closed', P);
            await settle();
            y.api.st.pending = [foreign];
            await y.press(0);
            y.reviews[1].onEnd('closed', P);
            await settle();
            assert.equal(y.doc.activeElement && y.doc.activeElement.id, 'validate-manage-pending-title');
            assert.equal(said(y.el), PLAIN + 'The change is no longer pending.');
        });
        test('a change whose call can no longer be read is counted with the others: no claim that it is not pending', async () => {
            let known = true;
            const chill = calls()[0];
            const x = await world(1, { deps: { recoverCall: async () => (known ? chill.toHex() : '') } });
            await x.press(0);
            known = false;
            x.reviews[0].onEnd('closed', F);
            await settle();
            assert.equal(said(x.el), FAILED + AGAIN);
            assert.equal(lineOf(x.el).previousElementSibling.id, 'validate-manage-pending-title');
        });
        test('focus is not taken from a place the person moved to', async () => {
            const x = await world();
            const away = x.doc.createElement('button');
            x.doc.body.appendChild(away);
            await x.press(1);
            away.focus();
            x.reviews[0].onEnd('closed', P);
            await settle();
            assert.ok(x.doc.activeElement === away);
        });
        test('a late end while the person is on another button of the menu: focus stays on that button', async () => {
            const x = await world();
            await x.press(1);
            for (const sel of ['[data-manage-action="payee"]', `[data-manage-action="ms-approve"][data-hash="${x.hashes[0]}"]`]) {
                x.el.querySelector(sel).focus();
                x.reviews[0].onEnd('closed', T);
                await settle();
                assert.ok(x.doc.activeElement === x.el.querySelector(sel), sel);
            }
        });
        test('a panel opened on a form (My stashes): a warning about one change is not lost to that form when another is approved', async () => {
            const x = await world(3, { mount: { start: 'commission' } });
            await click(x.el, '[data-manage-action="cancel"]');
            await x.press(0);
            await x.press(1);
            x.reviews[0].onEnd('closed', T);
            await settle();
            x.reviews[1].onEnd('approved', { stage: 'approved', text: 'x' });
            await settle();
            assert.equal(said(x.el), UNSURE);
        });
        test('the next Review and approve, or a Manage form, takes it away', async () => {
            const x = await world();
            await x.press(1);
            x.reviews[0].onEnd('closed', T);
            await settle();
            await x.press(0);
            assert.equal(said(x.el), '');
            x.reviews[1].onEnd('closed', P);
            await settle();
            await click(x.el, '[data-manage-action="payee"]');
            await click(x.el, '[data-manage-action="cancel"]');
            assert.equal(said(x.el), '');
        });
        test('an approval, or a call that ran, clears it and reads the list again', async () => {
            for (const end of [(o) => o.onEnd('approved', { stage: 'approved', text: 'x' }), (o) => { o.onEnd('executed', { stage: 'executed' }); o.onSuccess(); }]) {
                const x = await world();
                await x.press(1);
                await x.press(0);
                x.reviews[0].onEnd('closed', P);   // the older one ends first
                await settle();
                assert.ok(liOf(x.el, x.hashes[1]).contains(lineOf(x.el)));
                const n = x.reads();
                end(x.reviews[1]);
                await settle();
                assert.equal(said(x.el), '');
                assert.equal(x.reads(), n + 1);
            }
        });
        test('not confirmed, and later it did run: the warning goes', async () => {
            const x = await world();
            await x.press(1);
            x.reviews[0].onEnd('closed', T);
            await settle();
            x.api.st.pending = [x.entries[0], x.entries[2]];
            x.reviews[0].onSuccess();
            await settle();
            assert.equal(said(x.el), '');
        });
        test('two approvals after each other: a warning stays with its change through the newer one\'s plain end and approval', async () => {
            for (const end of ['closed', 'approved']) {
                const x = await world();
                await x.press(0);
                await x.press(1);
                x.reviews[0].onEnd('closed', T);
                await settle();
                assert.ok(liOf(x.el, x.hashes[0]).contains(lineOf(x.el)));
                x.reviews[1].onEnd(end, P);
                await settle();
                assert.equal(said(x.el), UNSURE, end);
                assert.ok(liOf(x.el, x.hashes[0]).contains(lineOf(x.el)), end);
            }
        });
        test('a plain end of an older approval does not replace what the newer one said, nor speak for a newer press on the same change', async () => {
            const x = await world();
            await x.press(0);
            await x.press(1);
            x.reviews[1].onEnd('closed', F);
            await settle();
            x.reviews[0].onEnd('closed', P);
            await settle();
            assert.equal(said(x.el), FAILED + AGAIN);
            assert.ok(liOf(x.el, x.hashes[1]).contains(lineOf(x.el)));
            await x.press(0);
            await x.press(0);
            x.reviews[2].onEnd('closed', P);
            await settle();
            assert.equal(said(x.el), '');
        });
        test('two reads of the list, the older answer last: the newer list and the message at its change stay', async () => {
            const x = await world();
            const gates = [];
            x.api.query.multisig.multisigs.entries = () => new Promise(r => gates.push(r));
            await x.press(0);
            await x.press(1);
            x.reviews[0].onEnd('closed', P);
            await settle();
            x.reviews[1].onEnd('closed', T);
            await settle();
            assert.equal(gates.length, 2);
            gates[1]([x.entries[0], x.entries[2]]);
            await settle();
            const right = 'The change you reviewed is no longer pending. ' + UNSURE;
            assert.equal(said(x.el), right);
            gates[0](x.entries);
            await settle();
            assert.equal(said(x.el), right);
            assert.ok(approveBtn(x.el, x.hashes[1]) == null, 'the older list is not drawn over the newer one');
        });
        test('an end while a Manage form is open leaves the form alone; the return to the menu reads the list and says it', async () => {
            const x = await world();
            await x.press(1);
            await click(x.el, '[data-manage-action="commission"]');
            await type(x.el, '#validate-manage-commission', '7');
            x.reviews[0].onEnd('closed', T);
            await settle();
            assert.equal(x.el.querySelector('#validate-manage-commission').value, '7');
            assert.equal(x.reads(), 0);
            await click(x.el, '[data-manage-action="cancel"]');
            assert.equal(x.reads(), 1);
            assert.ok(liOf(x.el, x.hashes[1]).contains(lineOf(x.el)));
        });
        test('the list read once on the way back is not read again after the next form', async () => {
            const x = await world();
            await x.press(1);
            await click(x.el, '[data-manage-action="payee"]');
            x.reviews[0].onEnd('closed', P);
            await click(x.el, '[data-manage-action="cancel"]');
            assert.equal(x.reads(), 1);
            await click(x.el, '[data-manage-action="payee"]');
            await click(x.el, '[data-manage-action="cancel"]');
            assert.equal(x.reads(), 1);
        });
        test('a late end behind another open review takes no focus from it; focus in a review that closed goes to the change', async () => {
            for (const [shown, inside] of [[true, true], [true, false], [false, true]]) {
                const x = await world();
                const modal = x.doc.createElement('div');
                modal.className = 'modal';
                modal.innerHTML = '<button type="button">Sign</button>';
                x.doc.body.appendChild(modal);
                await x.press(1);
                modal.style.display = shown ? 'flex' : 'none';
                if (inside) modal.firstChild.focus(); else x.doc.activeElement.blur();
                const before = x.doc.activeElement;
                x.reviews[0].onEnd('closed', P);
                await settle();
                assert.ok(x.doc.activeElement === (shown ? before : approveBtn(x.el, x.hashes[1])), `${shown} ${inside}`);
            }
        });
        test('the heading of the list can take the focus', async () => {
            const x = await world(1);
            assert.equal(x.el.querySelector('#validate-manage-pending-title').getAttribute('tabindex'), '-1');
        });
        test('the panel left for another account: the end does not touch the panel that was left', async () => {
            const x = await world();
            await x.press(1);
            const left = x.el.firstChild;
            await mountValidatorManage(x.el, deps(), { stash: STASH, model: MODEL('active') });
            const html = left.innerHTML;
            x.reviews[0].onEnd('closed', T);
            await settle();
            assert.equal(left.innerHTML, html);
        });
        test('an approval, or a call that ran, while a Manage form is open leaves the form alone; the return to the menu reads the list', async () => {
            for (const end of [(o) => o.onEnd('approved', { stage: 'approved', text: 'x' }), (o) => { o.onEnd('executed', { stage: 'executed' }); o.onSuccess(); }]) {
                const x = await world();
                await x.press(1);
                await click(x.el, '[data-manage-action="commission"]');
                await type(x.el, '#validate-manage-commission', '7');
                x.api.st.pending = [x.entries[0], x.entries[2]];
                end(x.reviews[0]);
                await settle();
                const field = x.el.querySelector('#validate-manage-commission');
                assert.equal(field && field.value, '7');
                assert.equal(x.reads(), 0);
                await click(x.el, '[data-manage-action="cancel"]');
                assert.equal(x.reads(), 1);
                assert.ok(approveBtn(x.el, x.hashes[1]) == null);
            }
        });
        test('the panel left for another account: nothing is written and nothing is read', async () => {
            const x = await world();
            await x.press(1);
            await mountValidatorManage(x.el, deps(), { stash: STASH, model: MODEL('active') });
            await settle();
            const html = x.el.innerHTML;
            for (const end of [T, F, P]) x.reviews[0].onEnd('closed', end);
            x.reviews[0].onSuccess();
            await settle();
            assert.equal(x.el.innerHTML, html);
            assert.equal(x.reads(), 0);
        });
        test('the account changes while the list is being read: the late answer writes nothing', async () => {
            const x = await world();
            await x.press(1);
            let go;
            x.api.query.multisig.multisigs.entries = () => new Promise(r => { go = () => r(x.entries); });
            x.reviews[0].onEnd('closed', T);
            await settle();
            assert.ok(go, 'the list is being read');
            await mountValidatorManage(x.el, deps(), { stash: STASH, model: MODEL('active') });
            await settle();
            const html = x.el.innerHTML;
            go();
            await settle();
            assert.equal(x.el.innerHTML, html);
        });
    });
});

// S12 (design cto-team/plans/2026-11-27-nominate-more-and-my-stashes.md, 4.5 W3 and 4.6): "My stashes" mounts this same panel
// inside a row and opens it on the form its fixing action or menu item names. `start` is the only addition: it opens the
// form the menu button would (and only when that button is there and usable); `prefill` is the amount field's default for
// Bond more (the shortfall to the minimum), which the user can change. Signing is untouched.
describe('S12 start: the panel opened on one form', () => {
    test('start bondExtra opens Bond more at once, the shortfall as the amount; the review signs what is typed', async () => {
        const { el, d } = await mount({}, { mount: { start: 'bondExtra', prefill: String(10n * PDEX) } });
        assert.equal(el.querySelector('#validate-manage-panel-title').textContent, 'Bond more');
        assert.equal(el.querySelector('#validate-manage-amount').value, '10');
        await click(el, '[data-manage-action="review"]');
        assert.deepEqual(reviewTexts(el), [['Add 10 PDEX to the bond', 'staking.bondExtra']]);
        await click(el, '[data-manage-action="sign"]');
        assert.equal(d.submits.length, 1);
        assert.equal(d.submits[0].action.params.bondRequested, String(10n * PDEX));
    });
    test('start commission opens the commission form; Cancel returns to the menu with focus on its button', async () => {
        const { el, doc } = await mount({}, { mount: { start: 'commission' } });
        assert.equal(el.querySelector('#validate-manage-panel-title').textContent, 'Change commission');
        await click(el, '[data-manage-action="cancel"]');
        assert.ok(el.querySelector('.validate-manage-actions'), 'the menu');
        assert.equal(doc.activeElement && doc.activeElement.getAttribute('data-manage-action'), 'commission');
    });
    test('the shortfall is the default of the first opening only: Bond more pressed again starts empty', async () => {
        const { el } = await mount({}, { mount: { start: 'bondExtra', prefill: String(10n * PDEX) } });
        await click(el, '[data-manage-action="cancel"]');
        await click(el, '[data-manage-action="bondExtra"]');
        assert.equal(el.querySelector('#validate-manage-amount').value, '');
    });
    test('a start the menu does not offer (rebond with nothing unbonding) leaves the menu as it is', async () => {
        const { el } = await mount({}, { mount: { start: 'rebond' } });
        assert.equal(el.querySelector('#validate-manage-panel-title'), null);
        assert.ok(el.querySelector('.validate-manage-actions'));
    });
    test('a start whose button is disabled for this signer (a legacy controller\'s stash action) opens nothing', async () => {
        const { el } = await mount({ account: { status: 'connected', address: CTRL }, api: fakeApi({ bonded: CTRL, ledger: { controller: CTRL, stash: STASH, active: 500n * PDEX, total: 500n * PDEX, unlocking: [] } }) },
            { mount: { start: 'bondExtra', prefill: String(10n * PDEX) } });
        const b = el.querySelector('[data-manage-action="bondExtra"]');
        assert.ok(b && b.disabled, 'bond more is the stash\'s to sign');
        assert.equal(el.querySelector('#validate-manage-panel-title'), null);
    });
});

// ── Stop or accept new nominations (CEO request 2026-11-28; cto-team/plans/2026-11-28-block-new-nominations.md, 3) ──
// Real mount, fake chain. The press reads the chain again; the call is staking.validate with the chain's commission and the
// flag flipped, through the same submitSignedTx path (d.submit), the same signer rules as Change commission.
describe('block new nominations: the press reads the chain, one confirm step, the current commission signed again', () => {
    const BN = M.NOMINATIONS_TEXT;
    const press = (el) => click(el, '[data-manage-action="nominations"]');
    const notes = (el) => Array.from(el.querySelectorAll('.validate-manage-panel .ui-panel')).map(p => [p.classList.contains('is-info') ? 'info' : p.classList.contains('is-warn') ? 'warn' : 'other', p.textContent.replace(/\s+/g, ' ').trim()]);
    const built = async (o, api) => { const tx = await o.buildTx(api); const c = registry.createType('Call', tx.toHex()); return c; };
    test('the button: after Change commission, a block icon, labelled Stop new nominations; Accept new nominations with an open lock when stopped', async () => {
        const { el } = await mount();
        const grid = Array.from(el.querySelectorAll('.validate-manage-actions [data-manage-action]'));
        const b = el.querySelector('[data-manage-action="nominations"]');
        assert.equal(grid.indexOf(b), grid.findIndex(x => x.getAttribute('data-manage-action') === 'commission') + 1);
        assert.ok(b.classList.contains('validate-secondary'));
        assert.equal(b.textContent.trim(), 'Stop new nominations');
        assert.ok(b.firstElementChild.classList.contains('bx-block'));
        const shut = await mount({ api: fakeApi({ blocked: true }) });
        const a = shut.el.querySelector('[data-manage-action="nominations"]');
        assert.equal(a.textContent.trim(), 'Accept new nominations');
        assert.ok(a.firstElementChild.classList.contains('bx-lock-open-alt'));
        assert.match(shut.el.querySelector('.validate-setup-note').textContent, /Commission: 5%, not taking new nominators\./);
    });
    test('mounted at 5%, the chain moves to 7% behind the panel: the review and the built call carry 7% and blocked true', async () => {
        const { el, d } = await mount();
        d.api.st.commission = 70_000_000;
        await press(el);
        assert.equal(el.querySelector('#validate-manage-panel-title').textContent, 'Stop new nominations');
        assert.deepEqual(reviewTexts(el), [['Stop new nominations', 'staking.validate']]);
        assert.ok(el.textContent.includes('Commission stays 7%. This signs your current commission again; nothing else changes.'));
        await click(el, '[data-manage-action="sign"]');
        assert.equal(d.submits.length, 1);
        const c = await built(d.submits[0], d.api);
        assert.equal(`${c.section}.${c.method}`, 'staking.validate');
        assert.equal(c.args[0].commission.toNumber(), 70_000_000);
        assert.equal(c.args[0].blocked.isTrue, true);
    });
    test('the stop review: who signs, the call, the blue lines, one amber caution, the fee; Cancel and a primary Sign and submit; the submit as the commission change', async () => {
        const { el, d } = await mount();
        await press(el);
        assert.match(el.textContent, new RegExp('Signed by the stash ' + STASH));
        assert.ok(el.querySelector('.validate-review-args'), 'the person sees commission and blocked');
        assert.deepEqual(notes(el), [['info', BN['BN-10']], ['info', BN['BN-11']], ['info', 'Commission stays 5%. This signs your current commission again; nothing else changes.'], ['warn', BN['BN-14']]]);
        assert.match(el.textContent, /Estimated network fee: 0\.02 PDEX\./);
        assert.deepEqual(primaries(el).map(b => b.textContent.trim()), ['Sign and submit']);
        assert.deepEqual(Array.from(el.querySelectorAll('[data-manage-action]')).map(b => b.getAttribute('data-manage-action')), ['cancel', 'sign']);
        assert.equal(el.querySelector('[data-manage-action="cancel"]').textContent.trim(), 'Cancel');
        assert.equal(el.querySelectorAll('input').length, 0, 'no form');
        d.setRevision('r2');
        await click(el, '[data-manage-action="sign"]');
        const o = d.submits[0];
        assert.equal(o.label, 'Stop new nominations');
        assert.deepEqual(o.action, { key: 'validator.manage', params: { kind: 'nominations', expectEvents: ['staking.ValidatorPrefsSet'], summary: 'New nominations stopped.', stash: STASH } });
        assert.equal(o.expectedWallet, STASH);
        assert.equal(o.expectedRevision, 'r1');
        assert.equal(o.idleText, 'Sign and submit');
        assert.equal(typeof o.verify, 'function');
    });
    test('the accept review on a stopped validator: blue lines only, no caution; the call clears the flag at the same commission', async () => {
        const { el, d } = await mount({ api: fakeApi({ blocked: true }) });
        await press(el);
        assert.equal(el.querySelector('#validate-manage-panel-title').textContent, 'Accept new nominations');
        assert.deepEqual(notes(el), [['info', BN['BN-20']], ['info', BN['BN-21']], ['info', 'Commission stays 5%. This signs your current commission again; nothing else changes.']]);
        await click(el, '[data-manage-action="sign"]');
        assert.equal(d.submits[0].label, 'Accept new nominations');
        assert.equal(d.submits[0].action.params.summary, 'New nominations accepted again.');
        const c = await built(d.submits[0], d.api);
        assert.deepEqual([c.args[0].commission.toNumber(), c.args[0].blocked.isTrue], [50_000_000, false]);
    });
    test('the chain already blocked at press: BN-40, nothing to sign; Back to manage reads the menu again and the label flips', async () => {
        const { el, d } = await mount();
        d.api.st.blocked = true;
        await press(el);
        assert.equal(el.querySelector('[role="status"]').textContent, BN['BN-40']);
        assert.equal(!!el.querySelector('[data-manage-action="sign"]'), false);
        assert.equal(primaries(el).length, 0);
        await click(el, '[data-manage-action="done"]');
        assert.equal(el.querySelector('[data-manage-action="nominations"]').textContent.trim(), 'Accept new nominations');
        assert.equal(d.submits.length, 0);
    });
    test('the chain already open at press on a stopped validator: BN-41', async () => {
        const { el, d } = await mount({ api: fakeApi({ blocked: true }) });
        d.api.st.blocked = false;
        await press(el);
        assert.equal(el.querySelector('[role="status"]').textContent, BN['BN-41']);
        assert.equal(!!el.querySelector('[data-manage-action="sign"]'), false);
    });
    test('the read fails at press: BN-45, Cancel only, nothing signed', async () => {
        const { el, d } = await mount();
        d.api.query.staking.validators = Object.assign(async () => { throw new Error('rpc down'); }, { size: d.api.query.staking.validators.size });
        await press(el);
        assert.equal(el.querySelector('[role="status"]').textContent, BN['BN-45']);
        assert.deepEqual(Array.from(el.querySelectorAll('[data-manage-action]')).map(b => b.getAttribute('data-manage-action')), ['cancel']);
        assert.equal(d.submits.length, 0);
    });
    test('MinCommission raised above the rate: BN-42, and its Change commission text button opens that form', async () => {
        const { el, d } = await mount();
        d.api.st.minComm = 80_000_000;
        await press(el);
        assert.equal(el.querySelector('[role="status"]').textContent, 'The minimum commission on Polkadex is now 8% and yours is 5%. The chain refuses this until your commission is at least 8%. Change commission first.');
        const go = el.querySelector('[data-manage-action="goto-commission"]');
        assert.ok(go.classList.contains('validate-text-btn'));
        assert.equal(go.textContent.trim(), 'Change commission');
        assert.equal(!!el.querySelector('[data-manage-action="sign"]'), false);
        await click(el, '[data-manage-action="goto-commission"]');
        assert.equal(el.querySelector('#validate-manage-panel-title').textContent, 'Change commission');
        assert.ok(el.querySelector('#validate-manage-commission'));
    });
    test('the bond below the live MinValidatorBond: BN-43 with the Bond more text button', async () => {
        const { el, d } = await mount();
        d.api.st.minBond = 600n * PDEX;
        await press(el);
        assert.equal(el.querySelector('[role="status"]').textContent, 'The chain now requires at least 600 PDEX bonded to change this setting, and this stash has 500 PDEX bonded. Use Bond more to add 100 PDEX first.');
        await click(el, '[data-manage-action="goto-bond"]');
        assert.equal(el.querySelector('#validate-manage-panel-title').textContent, 'Bond more');
    });
    test('not asking to validate any more: the existing text, nothing to sign', async () => {
        const { el, d } = await mount();
        d.api.st.validating = false;
        await press(el);
        assert.equal(el.querySelector('[role="status"]').textContent, M.notValidatingProblem('commission', false));
        assert.equal(!!el.querySelector('[data-manage-action="sign"]'), false);
    });
    test('Cancel returns to the menu with focus on the button', async () => {
        const { el, doc } = await mount();
        await press(el);
        await click(el, '[data-manage-action="cancel"]');
        assert.ok(el.querySelector('.validate-manage-actions'));
        assert.equal(doc.activeElement && doc.activeElement.getAttribute('data-manage-action'), 'nominations');
    });
    test('sign time: the commission moved after the review is refused with BN-44 before the wallet', async () => {
        const { el, d } = await mount();
        await press(el);
        await click(el, '[data-manage-action="sign"]');
        d.api.st.commission = 60_000_000;
        await assert.rejects(d.submits[0].buildTx(d.api), { message: 'Your commission or your nominations setting changed since you reviewed this: commission is now 6% and new nominations are accepted. Start again.' });
        d.api.st.commission = 50_000_000; d.api.st.blocked = true;
        await assert.rejects(d.submits[0].buildTx(d.api), /new nominations are stopped\. Start again\./);
    });
    test('confirmed only once the chain shows the flag; the result says so with the commission; Back to manage refreshes the page', async () => {
        let refreshed = 0;
        const { el, d } = await mount({}, { mount: { refresh: () => { refreshed++; } } });
        await press(el);
        await click(el, '[data-manage-action="sign"]');
        const o = d.submits[0];
        o.onStage('inBlock', { stageText: 'In block #42' });
        o.onSuccess();
        await settle();
        assert.match(el.textContent, /the chain does not show the change/);
        d.api.st.blocked = true;
        await click(el, '[data-manage-action="recheck"]');
        assert.equal(el.querySelector('[role="status"]').textContent, 'Submitted and confirmed in block #42. New nominations are stopped. Current nominators stay and keep earning. Commission is still 5%.');
        await click(el, '[data-manage-action="done"]');
        assert.equal(refreshed, 1);
    });
    test('start nominations (the My stashes item) opens the review at once', async () => {
        const { el } = await mount({}, { mount: { start: 'nominations' } });
        assert.equal(el.querySelector('#validate-manage-panel-title').textContent, 'Stop new nominations');
        assert.deepEqual(reviewTexts(el), [['Stop new nominations', 'staking.validate']]);
    });
    test('a legacy controller stash: the button is disabled with the commission reason; the controller connected can press it', async () => {
        const api = () => fakeApi({ bonded: CTRL, ledger: { controller: CTRL, stash: STASH, active: 500n * PDEX, total: 500n * PDEX, unlocking: [] } });
        const { el } = await mount({ api: api() });
        const b = el.querySelector('[data-manage-action="nominations"]');
        assert.equal(b.disabled, true);
        assert.equal(b.getAttribute('aria-describedby'), el.querySelector('[data-manage-action="commission"]').getAttribute('aria-describedby'));
        const c = await mount({ api: api(), account: { status: 'connected', address: CTRL } });
        await press(c.el);
        await click(c.el, '[data-manage-action="sign"]');
        assert.equal(c.d.submits[0].expectedWallet, CTRL);
    });
    test('a Staking proxy: wrapped in proxy.proxy(stash, Staking, staking.validate) with the current commission, the proxy signs and pays', async () => {
        const { el, d } = await mount({ api: fakeApi({ proxies: [{ delegate: PROXY, type: 'Staking', delay: 0 }] }), account: { status: 'connected', address: PROXY } });
        await press(el);
        assert.deepEqual(reviewTexts(el)[0], ['Stop new nominations', 'proxy.proxy > staking.validate']);
        await click(el, '[data-manage-action="sign"]');
        const o = d.submits[0];
        assert.equal(o.expectedWallet, PROXY);
        const c = await built(o, d.api);
        assert.equal(`${c.section}.${c.method}`, 'proxy.proxy');
        assert.equal(c.args[1].unwrap().toString(), 'Staking');
        assert.equal(`${c.args[2].section}.${c.args[2].method}`, 'staking.validate');
        assert.deepEqual([c.args[2].args[0].commission.toNumber(), c.args[2].args[0].blocked.isTrue], [50_000_000, true]);
    });
    test('the commission form: no checkbox; the first line says when new nominations are stopped; the step carries the chain\'s flag', async () => {
        const shut = await mount({ api: fakeApi({ blocked: true }) });
        await click(shut.el, '[data-manage-action="commission"]');
        assert.equal(shut.el.querySelector('.validate-manage-panel .validate-setup-note').textContent, 'Current commission: 5%. Not taking new nominators.');
        assert.equal(!!shut.el.querySelector('#validate-manage-blocked'), false);
        await type(shut.el, '#validate-manage-commission', '7');
        await click(shut.el, '[data-manage-action="review"]');
        assert.deepEqual(reviewTexts(shut.el), [['Change commission from 5% to 7%', 'staking.validate']]);
        await click(shut.el, '[data-manage-action="sign"]');
        let c = await built(shut.d.submits[0], shut.d.api);
        assert.deepEqual([c.args[0].commission.toNumber(), c.args[0].blocked.isTrue], [70_000_000, true]);
        const open = await mount();
        await click(open.el, '[data-manage-action="commission"]');
        assert.equal(open.el.querySelector('.validate-manage-panel .validate-setup-note').textContent, 'Current commission: 5%.');
        await type(open.el, '#validate-manage-commission', '7');
        await click(open.el, '[data-manage-action="review"]');
        await click(open.el, '[data-manage-action="sign"]');
        c = await built(open.d.submits[0], open.d.api);
        assert.deepEqual([c.args[0].commission.toNumber(), c.args[0].blocked.isTrue], [70_000_000, false]);
    });
    test('the commission form reads the chain when it opens: a flag stopped elsewhere since mount is the one preserved', async () => {
        const { el, d } = await mount();
        d.api.st.blocked = true; d.api.st.commission = 60_000_000;
        await click(el, '[data-manage-action="commission"]');
        assert.equal(el.querySelector('.validate-manage-panel .validate-setup-note').textContent, 'Current commission: 6%. Not taking new nominators.');
        await type(el, '#validate-manage-commission', '7');
        await click(el, '[data-manage-action="review"]');
        assert.deepEqual(reviewTexts(el), [['Change commission from 6% to 7%', 'staking.validate']]);
        await click(el, '[data-manage-action="sign"]');
        const c = await built(d.submits[0], d.api);
        assert.deepEqual([c.args[0].commission.toNumber(), c.args[0].blocked.isTrue], [70_000_000, true]);
    });
    test('the same rate is simply nothing to change', async () => {
        const { el } = await mount();
        await click(el, '[data-manage-action="commission"]');
        await type(el, '#validate-manage-commission', '5');
        await click(el, '[data-manage-action="review"]');
        assert.equal(el.querySelector('#validate-manage-msg').textContent, 'That is the current commission. Nothing would change.');
    });
});

describe('block new nominations on a multisig stash: the multisig review, and the pending change named as what it is', () => {
    const m = normalizeMultisig({ signers: [SA, SB, SC], threshold: 2, name: 'Validator stash' });
    const MS = m.address;
    const msApi = (o = {}) => fakeApi({ stash: MS, bonded: MS, ledger: { controller: MS, stash: MS, active: 500n * PDEX, total: 500n * PDEX, unlocking: [] }, ...o });
    async function mountMs(api, extra = {}) {
        const x = dom();
        const d = deps({ api, account: { status: 'connected', address: MS }, isMultisig: (a) => a === MS, findMultisig: (a) => (a === MS ? m : null), multisigReview: () => {}, ...extra });
        await mountValidatorManage(x.el, d, { stash: MS, model: MODEL('active') });
        await settle();
        return { ...x, d };
    }
    const pendingOf = (call) => {
        const hash = blake2AsHex(registry.createType('Call', call.toHex()).toU8a());
        return [[{ args: [{ toString: () => MS }, { toHex: () => hash }] }, { isSome: true, isNone: false, unwrap: () => ({ when: { height: num(900), index: num(2) }, approvals: [SB], depositor: SB, deposit: num(1) }) }]];
    };
    test('the stop hands over to the multisig review: the signer fee, the change warning, the inner call at the current commission', async () => {
        const { el, d } = await mountMs(msApi());
        await click(el, '[data-manage-action="nominations"]');
        assert.ok(el.textContent.includes(MULTISIG_FEE_NOTE));
        assert.ok(el.textContent.includes(MULTISIG_CHANGE_WARNING));
        await click(el, '[data-manage-action="sign"]');
        const o = d.submits[0];
        assert.equal(o.expectedWallet, MS);
        assert.equal(typeof o.onMultisigEnd, 'function');
        const c = registry.createType('Call', (await o.buildTx(d.api)).toHex());
        assert.deepEqual([`${c.section}.${c.method}`, c.args[0].commission.toNumber(), c.args[0].blocked.isTrue], ['staking.validate', 50_000_000, true]);
    });
    test('pending: a validate that keeps the commission and sets the flag reads BN-34; one that clears it on a stopped stash BN-35; a rate change keeps its label', async () => {
        const stop = ex.staking.validate({ commission: 50_000_000, blocked: true });
        let x = await mountMs(msApi({ pending: pendingOf(stop) }), { recoverCall: async () => stop.toHex() });
        assert.match(x.el.querySelector('.validate-manage-pending').textContent, /Stop new nominations \(commission stays 5%\)/);
        const accept = ex.staking.validate({ commission: 50_000_000, blocked: false });
        x = await mountMs(msApi({ blocked: true, pending: pendingOf(accept) }), { recoverCall: async () => accept.toHex() });
        assert.match(x.el.querySelector('.validate-manage-pending').textContent, /Accept new nominations \(commission stays 5%\)/);
        const rate = ex.staking.validate({ commission: 70_000_000, blocked: true });
        x = await mountMs(msApi({ pending: pendingOf(rate) }), { recoverCall: async () => rate.toHex() });
        assert.match(x.el.querySelector('.validate-manage-pending').textContent, /Change commission to 7%, not taking new nominators/);
    });
});
