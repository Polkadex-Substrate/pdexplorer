// What the simple view of the Stake PDEX card says and offers: the few lines on screen, the rest behind one closed
// "How it works", one way to change validators, the two part view switch, and the states not earning, over the limit
// and too little PDEX. The card is the real lib/stake-card-view.js in the real markup of index.html; nothing here signs.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { ApiPromise } from '@polkadot/api';
import { encodeAddress } from '@polkadot/util-crypto';
import { createStakeCard, stakeSimpleModel } from '../lib/stake-card-view.js';
import { STAKE_COPY, stakeAmountMessage, stakeAmountCheck } from '../lib/stake-plan.js';
import { loadPickerData } from '../lib/stake-picker-view.js';
import { loadFixture } from './helpers/extrinsic-builders.js';
import { mockProvider } from './helpers/mock-provider.js';
import { parseRules } from './helpers/css-rules.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const HTML = read('../index.html');
const MODAL = HTML.slice(HTML.indexOf('<div id="stake-modal"'), HTML.indexOf('<!-- Payout Rewards Modal -->'));
const RULES = parseRules(read('../styles.css'));
const addr = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
const ME = addr(1), V = (n) => addr(40 + n);
const ERA = 1884, DAY = 86_400_000;
const LETTER = (n) => String.fromCharCode(64 + n);

const val = (n, apr, over = {}) => ({ address: V(n), name: `Validator ${LETTER(n)}`, active: true, commission: 5, blocked: false, selfStake: 1000, totalStake: 50000,
    exposurePages: 1, exposureNominators: 20, backers: 20, identity: { hasIdentity: false, verified: false, parent: null }, slashEras: [],
    commissionHistory: { raisedRecently: false, pendingRaise: false }, perf: { 28: { status: 'ok', apr, erasUsed: 28, electedEras: 28, missedEras: 0, reliability: 100 } }, ...over });
const LIST = [19.4, 19, 18.6, 18.2, 17.9, 17.5, 17.3, 16.9, 16.4, 15.8].map((apr, i) => val(i + 1, apr));
const WITH_T = [...LIST, val(20, 17.8, { active: false })];
const snapshot = (list = LIST, full = true) => loadPickerData(async (url) => (url.endsWith('validator-choice')
    ? (full ? { validators: list, activeEra: ERA, maxNominations: 16, exposurePageSize: 256 } : { status: 'Initializing', validators: [] })
    : { validators: list.map(v => ({ address: v.address, name: v.name, commission: v.commission, totalStake: v.totalStake })), commissionHistoryEra: ERA }));

const NETWORK = { minStake: 100, eraDurationMs: DAY, unbondingMs: 28 * DAY };
const first = (balance = { free: 1204.55, transferable: 1203.55 }) => ({ address: ME, balance, staking: { totalStaked: 0, nominating: [], ledgerRead: 'ok', controller: null }, network: NETWORK });
const staker = (ns, over = {}) => ({ address: ME, balance: { free: 2204.55, transferable: 1203.55 },
    staking: { totalStaked: 1150, nominating: ns.map(n => ({ address: V(n), name: `Validator ${LETTER(n)}` })), ledgerRead: 'ok', controller: ME, ...over }, network: NETWORK });
const consts = (slashDeferDuration) => ({ consts: { staking: { slashDeferDuration } } });
const tick = () => new Promise(r => setTimeout(r, 5));

// One open card. snap: null keeps the list loading, an Error is a list that failed. node: what api() gives.
async function card({ data = first(), snap = undefined, payee = { kind: 'staked', account: '' }, node = () => null, typed = '', view = null } = {}) {
    const window = new Window({ url: 'https://explorer.test/wallet' });
    const doc = window.document;
    doc.body.innerHTML = MODAL;
    const root = doc.getElementById('stake-modal');
    root.style.display = 'flex';
    let selected = (data.staking.nominating || []).map(v => ({ ...v }));
    const copied = [], stored = new Map(view ? [['pdex_stake_view_v1', view]] : []);
    const c = createStakeCard({ root, storage: { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v) }, esc: (s) => String(s), short: (a) => a.slice(0, 6),
        duration: (ms) => `${Math.round(ms / DAY)} ${ms === DAY ? 'day' : 'days'}`, connected: () => ME, quota: () => 16, api: node, onView: (v, focus) => { if (focus) doc.getElementById('stake-validator-search').focus(); },
        copyText: async (x) => { copied.push(x); }, estimate: async () => ({ status: 'ok', fee: 13_000_000_000n }), feeDelayMs: 0,
        selection: { get: () => selected.slice(), set: (rows) => { selected = rows.map(r => ({ address: r.address, name: r.name })); } } });
    c.open({ data });
    if (data.staking.totalStaked > 0) c.setPayee(payee);
    if (snap !== null) c.setSnapshot(snap === undefined ? await snapshot() : snap);
    const q = (s) => root.querySelector(s), qa = (s) => Array.from(root.querySelectorAll(s));
    const shown = (el) => { for (let e = el; e && e !== root; e = e.parentElement) if (e.hidden || e.style.display === 'none' || (e.tagName === 'DETAILS' && !e.open && e !== el && !el.closest('summary'))) return false; return !!el; };
    const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
    const sc = (id) => qa(`[data-sc="${id}"]`).filter(shown).map(text).join(' | ');
    const type = async (v) => { const i = q('#stake-amount-input'); i.value = v; i.dispatchEvent(new window.Event('input', { bubbles: true })); await tick(); };
    const click = async (s) => { assert.ok(q(s), `no ${s}`); q(s).click(); await tick(); };
    if (typed) await type(typed);
    await tick();
    return { c, doc, window, root, q, qa, sc, shown, text, type, click, copied, stored, how: () => q('details.stake-how'), foot: () => q('#stake-foot-action'), sign: () => q('#submit-stake-tx-btn'),
        gradient: () => qa('.validate-primary').filter(shown).map(e => e.id), selected: () => selected.map(r => r.address), active: () => doc.activeElement,
        close: () => window.happyDOM.close() };
}

// The words a person sees in the part that scrolls: hidden elements are left out, a closed disclosure counts its summary
// alone, and a word is a run of characters with a letter or a digit in it. Titles and typed text are not on screen as words.
function seenText(w) {
    const part = w.q('.stake-scroll').cloneNode(true);
    for (const e of Array.from(part.querySelectorAll('[hidden], .sr-only'))) e.remove();
    for (const d of Array.from(part.querySelectorAll('details:not([open])'))) for (const x of Array.from(d.children)) if (x.tagName !== 'SUMMARY') x.remove();
    const walk = (n) => (n.nodeType === 3 ? n.textContent : Array.from(n.childNodes).map(walk).join(' '));
    return walk(part);
}
const seenWords = (w) => seenText(w).split(/\s+/).filter(x => /[\p{L}\p{N}]/u.test(x)).length;
const before_ = (a, b) => !!(a.compareDocumentPosition(b) & 4);

let mainnet;
before(async () => {
    const fx = loadFixture('metadata-mainnet-394.json');
    mainnet = await ApiPromise.create({ provider: mockProvider({ metadataHex: fx.metadata, specVersion: fx.specVersion, specName: fx.specName, transactionVersion: fx.transactionVersion,
        extra: { state_getStorageSize: () => 0 } }).provider, noInitWarn: true });
});
after(async () => { await mainnet?.disconnect(); });

const S15 = 'If a validator you chose is penalised, part of your stake can be cut, even while unstaking.';
const S16 = (n) => `The network applies a penalty ${n} eras after the offence, so stake that is unstaking is still at risk.`;
const S16B = 'The automatic choice skips validators penalised in the last 84 eras.';

describe('what is on screen before anything is opened', () => {
    test('a first stake: at most 85 words, with the return, the waiting time and the risk', async () => {
        const w = await card({ typed: '250' });
        assert.ok(seenWords(w) <= 85, `${seenWords(w)} words`);
        assert.equal(w.sc('SC-04'), 'You can stake up to 1,203.35 PDEX.');
        assert.match(w.sc('SC-21'), /^\d+\.\d% to \d+\.\d% a year$/);
        assert.equal(w.sc('SC-22b'), 'Last 28 eras, after commission. Not a guarantee.');
        assert.equal(w.sc('SC-13'), 'Unstaking takes 28 days. It earns nothing while it waits.');
        assert.equal(w.sc('SC-15'), S15);
        assert.ok(w.q('[data-sc="SC-15"]').closest('.is-warn').querySelector('.bx-error'), 'the risk has an icon and words');
        assert.equal(w.sc('SC-30'), '8 validators chosen for you');
        assert.equal(w.sc('SC-17'), 'How it works');
        for (const id of ['SC-10', 'SC-11', 'SC-12', 'SC-14', 'SC-22', 'SC-23', 'SC-31']) assert.equal(w.sc(id), '', `${id} is on screen`);
        await w.close();
    });
    test('a staker: at most 70 words; the risk stays, the waiting time and the optional line move behind How it works', async () => {
        const w = await card({ data: staker([1, 2, 3]), typed: '25' });
        assert.ok(seenWords(w) <= 70, `${seenWords(w)} words`);
        assert.equal(w.sc('SC-15'), S15);
        assert.equal(w.sc('SC-30c'), 'Your 3 validators');
        for (const id of ['SC-13', 'SC-04b']) assert.equal(w.sc(id), '', id);
        w.how().open = true;
        assert.equal(w.sc('SC-13'), 'Unstaking takes 28 days. It earns nothing while it waits.');
        assert.equal(w.sc('SC-04b'), 'Leave it empty to keep your stake as it is and only change validators.');
        await w.close();
    });
    test('one validator is not "1 validators"', async () => {
        const w = await card({ data: staker([1]) });
        assert.doesNotMatch(seenText(w), /1 validators/);
        assert.equal(w.text(w.q('.stake-validators-title')), 'Your 1 validator');
        await w.close();
    });
    test('no figure of a thousand or more is ever shown without its comma', async () => {
        for (const o of [{}, { typed: '1203.56' }, { typed: '1203.45' }, { data: staker([1, 2]), typed: '1300' }, { data: staker([1, 2]), typed: '1203.35' }, { data: first({ free: 1203.35, transferable: 1202.35 }), min: 5000 },
            { typed: '1203.56', view: 'advanced' }]) {
            const data = o.data || first();
            const w = await card({ ...o, data: { ...data, network: { ...NETWORK, minStake: o.min || 100 } } });
            for (const d of w.qa('details')) d.open = true;
            assert.doesNotMatch(w.root.textContent, /(^|[^\d.,])\d{4,}(\.\d+)? PDEX/, JSON.stringify(o));
            assert.doesNotMatch(w.root.textContent, /\{[a-z]+\}/, 'an unfilled placeholder');
            await w.close();
        }
        const check = stakeAmountCheck({ typed: '1203.56', transferablePlanck: 1203_550_000_000_000n, feeReservePlanck: 200_000_000_000n, feeFloorPlanck: 1n, minStakePlanck: 0n, hasBond: true });
        assert.equal(stakeAmountMessage(check), 'That is more than this account can stake. The most is 1,203.35 PDEX.', 'the line in the foot gives the figure, with nothing to press there');
    });
});

describe('How it works: one closed disclosure', () => {
    test('a first stake: closed at first; it holds the explanations in order, each once', async () => {
        const w = await card({ typed: '250', node: () => mainnet });
        assert.equal(w.qa('details.stake-how').length, 1);
        assert.equal(w.how().open, false);
        assert.ok(w.how().classList.contains('validate-disclosure'));
        assert.deepEqual(Array.from(w.how().querySelectorAll('[data-sc]')).map(e => e.getAttribute('data-sc')),
            ['SC-17', 'SC-11', 'SC-12', 'SC-14', 'SC-22', 'SC-23', 'SC-25', 'SC-31', 'SC-36', 'SC-32', 'SC-05', 'SC-16', 'SC-16b']);
        w.how().open = true;
        assert.equal(w.sc('SC-11'), 'You stake 250 PDEX. It is locked while staked.');
        assert.equal(w.sc('SC-36'), `Based on the 28 eras up to era ${ERA - 1}.`);
        assert.equal(w.sc('SC-05'), 'Max leaves 1 PDEX that must stay in the account and 0.2 PDEX for network fees.');
        await w.close();
    });
    test('the delay of a penalty is read from the chain: the runtime metadata gives it, no number is written in the code', async () => {
        const w = await card({ node: () => mainnet });
        w.how().open = true;
        const n = mainnet.consts.staking.slashDeferDuration.toNumber();
        assert.ok(n > 0);
        assert.equal(w.sc('SC-16'), S16(n));
        assert.equal(w.sc('SC-16b'), S16B);
        await w.close();
        const other = await card({ node: () => consts({ toString: () => '9' }) });
        other.how().open = true;
        assert.equal(other.sc('SC-16'), S16(9));
        await other.close();
    });
    test('a delay that cannot be read drops its sentence and keeps the other', async () => {
        const broken = { consts: { get staking() { throw new Error('no metadata'); } } };
        for (const [label, node] of [['no connection', () => null], ['api() throws', () => { throw new Error('down'); }], ['consts throw', () => broken], ['not in the runtime', () => consts(undefined)],
            ['0', () => consts('0')], ['below 0', () => consts('-1')], ['a part of an era', () => consts('27.5')], ['not a number', () => consts('soon')], ['null', () => consts(null)]]) {
            const w = await card({ node });
            w.how().open = true;
            assert.equal(w.sc('SC-16'), '', label);
            assert.equal(w.sc('SC-16b'), S16B, label);
            assert.doesNotMatch(w.how().textContent, /NaN|undefined|\{defer\}/, label);
            await w.close();
        }
    });
    test('what the user opened stays open across a redraw: How it works, the validators and Call details', async () => {
        const w = await card({ typed: '250' });
        for (const s of ['details.stake-how', 'details.stake-validators', 'details.stake-call-details']) w.q(s).open = true;
        await w.type('300');
        assert.deepEqual(['details.stake-how', 'details.stake-validators', 'details.stake-call-details'].map(s => w.q(s).open), [true, true, true]);
        assert.equal(w.sc('SC-11'), 'You stake 300 PDEX. It is locked while staked.');
        w.how().open = false;
        await w.type('310');
        assert.equal(w.how().open, false, 'and what was closed stays closed');
        await w.close();
    });
    test('rewards paid to no account is a problem: on screen with an icon; every other setting is an explanation inside', async () => {
        const none = await card({ data: staker([1, 2]), payee: { kind: 'none', account: '' } });
        assert.equal(none.sc('SC-14d'), STAKE_COPY['SC-14d']);
        const p = none.q('[data-sc="SC-14d"]').closest('.ui-panel.is-warn');
        assert.ok(p && p.querySelector('.bx-error') && !p.closest('details'));
        assert.equal(none.how().querySelector('[data-sc="SC-14d"]'), null, 'once');
        await none.close();
        for (const [payee, id] of [[{ kind: 'staked' }, 'SC-14'], [{ kind: 'stash' }, 'SC-14b'], [{ kind: 'account', account: addr(9) }, 'SC-14c'], ['failed', 'SC-14e']]) {
            const w = await card({ data: staker([1, 2]), payee });
            assert.equal(w.sc(id), '', `${id} is on screen`);
            assert.ok(w.how().querySelector(`[data-sc="${id}"]`), `${id} is not in How it works`);
            await w.close();
        }
    });
    test('a rewards change waiting in Advanced is on the card before signing in Simple, not behind How it works', async () => {
        for (const kind of ['staked', 'none']) {
            const w = await card({ data: staker([1, 2]), payee: { kind, account: '' }, typed: '25' });
            assert.equal(w.sc('SC-14f'), '', 'nothing changed yet');
            await w.click('#stake-view-switch');
            const radio = w.q('#stake-rewards input[value="stash"]');
            radio.checked = true;
            radio.dispatchEvent(new w.window.Event('change', { bubbles: true }));
            await w.click('#stake-view-simple');
            assert.equal(w.how().open, false);
            assert.equal(w.sc('SC-14f'), STAKE_COPY['SC-14f'], `${kind}: on screen, once`);
            assert.ok(w.q('[data-sc="SC-14f"]').closest('.ui-panel').querySelector('.bx'), 'an icon and words');
            assert.equal(w.sign().disabled, false);
            assert.deepEqual(w.c.model().form.plan.calls.map(x => x.kind), ['bondExtra'], 'and it is not signed from here');
            await w.close();
        }
    });
    test('bonded amount unknown: no How it works, no offer, and the reason under the button', async () => {
        const w = await card({ data: staker([1, 20], { ledgerRead: 'failed' }), snap: await snapshot(WITH_T) });
        assert.equal(w.how(), null);
        assert.equal(w.foot().hidden, true);
        assert.equal(w.sc('SC-109b'), STAKE_COPY['SC-109b']);
        await w.close();
    });
    test('the review stays with the validators, whole, in Simple', async () => {
        const w = await card({ typed: '250' });
        assert.ok(w.q('details.stake-validators details.stake-call-details'));
        assert.deepEqual(w.qa('.stake-plan-lines li').map(w.text), ['Stake 250 PDEX', 'Choose 8 validators']);
        await w.close();
    });
    test('the amount field is described only by lines that are there', async () => {
        for (const o of [{}, { typed: '1203.56' }, { data: staker([1]) }, { data: staker([1]), view: 'advanced' }, { data: first({ free: 20, transferable: 19 }) }]) {
            const w = await card(o);
            const ids = w.q('#stake-amount-input').getAttribute('aria-describedby').split(' ');
            assert.ok(ids.includes('stake-amount-msg'), 'the message of the field');
            for (const id of ids) {
                const el = w.doc.getElementById(id);
                assert.ok(el, `${id} does not exist`);
                assert.equal(el.hidden, false, `${id} is hidden (${JSON.stringify(o)})`);
            }
            assert.equal(ids.includes('stake-amount-optional'), o.view === 'advanced');
            await w.close();
        }
    });
});

describe('one way to change validators', () => {
    test('one button, "Change validators", under the validators and outside every disclosure', async () => {
        for (const [data, action] of [[first(), 'choose'], [staker([]), 'choose'], [staker([1, 2]), 'edit']]) {
            const w = await card({ data });
            const doors = w.qa('#stake-simple [data-stake-action="choose"], #stake-simple [data-stake-action="edit"], #stake-simple [data-stake-action="find"]');
            assert.equal(doors.length, 1);
            const b = doors[0];
            assert.deepEqual([b.getAttribute('data-stake-action'), b.getAttribute('data-sc'), w.text(b)], [action, 'SC-35', 'Change validators']);
            assert.ok(b.classList.contains('validate-secondary') && !b.closest('details') && w.shown(b));
            const row = w.q('.stake-validators, .stake-block-status');
            assert.ok(before_(row, b), 'after the validators');
            await w.close();
        }
    });
    test('a first stake: it opens Advanced in the search field', async () => {
        const w = await card();
        await w.click('[data-sc="SC-35"]');
        assert.equal(w.c.view(), 'advanced');
        assert.equal(w.active().id, 'stake-validator-search');
        await w.close();
    });
});

describe('the view switch has two parts and shows the view on screen', () => {
    const pressed = (w) => ['#stake-view-simple', '#stake-view-switch'].map(s => w.q(s).getAttribute('aria-pressed'));
    test('a named group of two buttons', async () => {
        const w = await card();
        const g = w.q('.stake-head [role="group"][aria-label="View"]');
        assert.ok(g);
        assert.deepEqual(Array.from(g.querySelectorAll('button')).map(b => [b.id, w.text(b), b.classList.contains('stake-seg-btn')]), [['stake-view-simple', 'Simple', true], ['stake-view-switch', 'Advanced', true]]);
        assert.deepEqual(pressed(w), ['true', 'false']);
        await w.close();
    });
    test('pressing the other part switches and keeps focus; pressing the pressed part does nothing', async () => {
        const w = await card({ typed: '250' });
        const go = async (s) => { w.q(s).focus(); await w.click(s); assert.equal(w.active().id, s.slice(1)); };
        await go('#stake-view-simple');
        assert.deepEqual([w.c.view(), w.stored.size], ['simple', 0], 'nothing changed, nothing stored');
        await go('#stake-view-switch');
        assert.deepEqual([w.c.view(), ...pressed(w)], ['advanced', 'false', 'true']);
        await go('#stake-view-switch');
        assert.equal(w.c.view(), 'advanced', 'a second press is not a way back');
        await go('#stake-view-simple');
        assert.deepEqual([w.c.view(), ...pressed(w)], ['simple', 'true', 'false']);
        assert.equal(w.q('#stake-amount-input').value, '250');
        await w.close();
    });
    test('while a press is in progress both parts, the content and the foot button are inactive', async () => {
        const w = await card({ data: staker([1, 20]), snap: await snapshot(WITH_T) });
        const f = w.foot();
        assert.equal(f.hidden, false);
        await w.type('5');
        const release = await w.c.recheck(async () => null);   // the press, held until the wallet has the transaction
        assert.equal(typeof release, 'function');
        assert.deepEqual(['#stake-view-simple', '#stake-view-switch'].map(s => w.q(s).disabled), [true, true]);
        assert.ok(w.q('#stake-simple').hasAttribute('inert') && f.hasAttribute('inert'));
        const sel = w.selected();
        f.click(); w.q('#stake-view-switch').click();
        assert.deepEqual([w.selected(), w.c.view()], [sel, 'simple'], 'a click during the press changes nothing');
        release();
        assert.equal(w.q('#stake-view-simple').disabled || w.q('#stake-view-switch').disabled || f.hasAttribute('inert'), false);
        await w.close();
    });
    test('the parts are 44 px high on a phone', () => {
        const at = RULES.filter(r => r.selectors.some(s => /\.stake-view .*stake-seg-btn|\.stake-view-btn/.test(s)) && (!r.media || /max-width: (640|720)px/.test(r.media)));
        assert.ok(at.some(r => parseInt(r.decls['min-height'], 10) >= 44), 'no 44 px rule');
    });
});

describe('some validators are not earning', () => {
    const open = async (o = {}) => card({ data: staker([1, 2, 20]), snap: await snapshot(WITH_T), ...o });
    test('nothing to sign: the warning is first, the foot offers the replacement as the one gradient button, the sign button is gone', async () => {
        const w = await open();
        const p = w.q('[data-sc="SC-160s"]').closest('.ui-panel.is-warn');
        assert.equal(w.sc('SC-160s'), '1 of your 3 validators is not earning for you.');
        assert.equal(w.q('#stake-simple').firstElementChild, p, 'directly under the amount');
        assert.ok(before_(p, w.q('.stake-validators')));
        assert.ok(p.querySelector('.bx-error'));
        assert.equal(p.querySelector('button'), null, 'one offer, not two');
        assert.deepEqual(w.gradient(), ['stake-foot-action']);
        assert.equal(w.text(w.foot()), 'See a replacement');
        assert.equal(w.foot().tagName, 'BUTTON');
        assert.equal(w.foot().getAttribute('data-stake-action'), 'replace');
        assert.equal(w.sign().hidden, true);
        assert.equal(w.q('#stake-primary-reason').hidden, true);
        await w.close();
    });
    test('pressing it shows the replacement and signs nothing; the sign button returns and focus stays in the card', async () => {
        const w = await open();
        w.foot().focus();
        await w.click('#stake-foot-action');
        assert.deepEqual(w.qa('[data-group="removed"] li').map(e => e.getAttribute('data-addr')), [V(20)]);
        assert.deepEqual(w.gradient(), ['submit-stake-tx-btn']);
        assert.equal(w.foot().classList.contains('validate-primary'), false);
        assert.equal(w.active().getAttribute('data-stake-action'), 'keep');
        assert.equal(w.text(w.sign()), 'Sign and update validators');
        await w.click('[data-stake-action="keep"]');
        assert.deepEqual(w.gradient(), ['stake-foot-action']);
        assert.equal(w.active().id, 'stake-foot-action', 'and back again');
        await w.close();
    });
    test('something to sign: the sign button returns and the offer is a secondary in the panel', async () => {
        const w = await open({ typed: '5' });
        assert.deepEqual(w.gradient(), ['submit-stake-tx-btn']);
        const b = w.q('.stake-unhealthy [data-stake-action="replace"]');
        assert.ok(b.classList.contains('validate-secondary') && !b.classList.contains('validate-primary'));
        assert.equal(w.text(b), 'See a replacement');
        await w.type('');
        assert.deepEqual(w.gradient(), ['stake-foot-action']);
        await w.close();
    });
    test('a plan that is refused keeps the sign button and its reason; the offer is in the panel', async () => {
        const data = staker([1, 2, 20]), snap = { state: 'ok', ...(await snapshot(WITH_T)) };
        const of = (planOpts) => stakeSimpleModel({ data, typed: '', targets: data.staking.nominating, connected: ME, maxTargets: 16, snap, offer: { offer: true, removed: [V(20)] }, planOpts });
        assert.equal(of({}).foot, true);
        const refused = of({ payee: { kind: 'account', account: 'x' }, currentPayee: { kind: 'staked' }, isAddress: () => false });
        assert.ok(refused.primary.reason && refused.primary.reason.id !== 'SC-55b', JSON.stringify(refused.primary));
        assert.deepEqual([refused.foot, refused.primary.show], [false, true]);
    });
    test('Advanced has its own list: no foot offer there', async () => {
        const w = await open();
        await w.click('#stake-view-switch');
        assert.deepEqual(w.gradient(), ['submit-stake-tx-btn']);
        await w.close();
    });
    test('the account changes under the offer: the button goes with it, focus stays in the card, a late press does nothing', async () => {
        const w = await open();
        w.foot().focus();
        w.c.refreshed(staker([1, 2]));
        await tick();
        assert.equal(w.foot().hidden, true);
        assert.deepEqual(w.gradient(), ['submit-stake-tx-btn']);
        assert.ok(w.active() && w.active() !== w.doc.body && w.root.contains(w.active()) && !w.active().hidden, 'focus was lost');
        w.foot().click();
        assert.deepEqual(w.selected(), [V(1), V(2)]);
        assert.equal(w.q('.stake-proposal'), null);
        await w.close();
    });
    test('the list is loading, failed or not built: health is not known, so nothing is offered', async () => {
        for (const snap of [null, new Error('down'), await snapshot(WITH_T, false)]) {
            const w = await open({ snap });
            assert.equal(w.foot().hidden, true);
            assert.deepEqual(w.gradient(), ['submit-stake-tx-btn']);
            await w.close();
        }
        const late = await open();
        late.c.setSnapshot(new Error('down'));
        assert.deepEqual(late.gradient(), ['submit-stake-tx-btn'], 'an offer does not outlive its list');
        await late.close();
    });
    test('the card closes while the button is shown: it is no primary of the page behind', async () => {
        const w = await open();
        assert.deepEqual(w.gradient(), ['stake-foot-action']);
        w.root.style.display = 'none';
        await tick();
        assert.equal(w.qa('.validate-primary').length, 0);
        await w.close();
    });
});

describe('more than the account can stake', () => {
    test('the message, then the offer; the figure once; pressing it brings the hint back', async () => {
        const w = await card({ typed: '1203.56' });
        assert.equal(w.sc('SC-101'), 'That is more than this account can stake.');
        assert.equal(w.sc('SC-102'), 'Use 1,203.35 PDEX');
        assert.equal(w.sc('SC-04'), '');
        assert.equal(seenText(w).match(/1,203\.35/g).length, 1);
        await w.click('[data-sc="SC-102"]');
        assert.equal(w.q('#stake-amount-input').value, '1203.35', 'the field gets the plain figure');
        assert.equal(w.sc('SC-101'), '');
        assert.equal(w.sc('SC-04'), 'You can stake up to 1,203.35 PDEX.');
        await w.close();
    });
    test('over the limit, then Max', async () => {
        const w = await card({ data: staker([1, 20]), snap: await snapshot(WITH_T), typed: '5000' });
        assert.equal(w.sc('SC-102'), 'Use 1,203.35 PDEX');
        await w.click('#stake-max-btn');
        assert.equal(w.q('#stake-amount-input').value, '1203.35');
        assert.equal(w.sc('SC-101'), '');
        assert.deepEqual(w.gradient(), ['submit-stake-tx-btn']);
        assert.equal(w.sign().disabled, false);
        await w.close();
    });
    test('Advanced gives the figure in the offer too', async () => {
        const w = await card({ typed: '1203.56', view: 'advanced' });
        assert.equal(w.sc('SC-101'), 'That is more than this account can stake.');
        assert.equal(w.sc('SC-102'), 'Use 1,203.35 PDEX');
        await w.close();
    });
    test('no room at all: no "Use 0 PDEX", and the hint gives the figure', async () => {
        const data = { ...staker([1]), balance: { free: 1.1, transferable: 0.1 } };
        const w = await card({ data, typed: '5' });
        assert.equal(w.sc('SC-101'), 'That is more than this account can stake.');
        assert.equal(w.sc('SC-102'), '');
        assert.equal(w.sc('SC-04'), 'You can stake up to 0 PDEX.');
        await w.close();
    });
});

describe('too little PDEX for a first stake', () => {
    for (const view of [null, 'advanced']) test(`what is needed, what there is, and Copy address (${view || 'simple'})`, async () => {
        const w = await card({ data: first({ free: 61.3, transferable: 60.3 }), view });
        assert.equal(w.sc('SC-115'), 'Staking needs 101 PDEX free. This account has 61.3 PDEX. Send PDEX to this account, then open this again.');
        const b = w.qa('[data-sc="SC-116"]').filter(w.shown)[0];
        assert.ok(b, 'no Copy address');
        assert.ok(b.closest('.ui-panel.is-warn'));
        b.click();
        await tick();
        assert.deepEqual(w.copied, [ME]);
        assert.equal(w.text(b), 'Copied');
        assert.deepEqual(w.gradient(), [], 'no foot button');
        await w.close();
    });
});

test('How it works reads the chain and states the risk of a stake: AGENTS.md lists its file as MONEY', () => {
    assert.match(read('../AGENTS.md').replace(/\s+/g, ' '), /Staking and validator actions:\*\*[^*]*`lib\/stake-how-view\.js`/);
});
