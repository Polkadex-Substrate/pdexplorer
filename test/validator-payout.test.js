// #206 Pay out a validator's unpaid rewards from its page (cto-team/design/206-validator-payout-spec.md).
//
// lib/validator-payout.js is import-free: the model of the page slot (section 1), its words and markup, the page-aware
// call builder (3.2), the validator-mode hooks of the existing payout sequence (lib/payout-split.js
// createPayoutSequence), the review and fee lines (3.3), what an outcome shows (3.4, 3.5) and the modal's second
// mode (3.1). Everything here runs on stubs: no chain, no network, nothing signed.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { escapeHtml } from '../lib/html-escape.js';
import * as split from '../lib/payout-split.js';
import { STRINGS } from '../lib/refresh-ui.js';

// The module is new: a missing file is a failing assertion here, not an import error.
const load = async (p) => { try { return await import(p); } catch (e) { if (e && e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; } };
const VP = await load('../lib/validator-payout.js');
const need = (name) => { assert.equal(typeof VP[name], 'function', `lib/validator-payout.js does not export ${name}()`); return VP[name]; };
const text = (name) => { assert.ok(VP.VP_TEXT && typeof VP.VP_TEXT[name] === 'string', `VP_TEXT.${name} is missing`); return VP.VP_TEXT[name]; };

const SRC = (() => { try { return readFileSync(new URL('../lib/validator-payout.js', import.meta.url), 'utf8'); } catch { return ''; } })();
const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const BODY = HTML.slice(HTML.indexOf('<body'), HTML.lastIndexOf('</body>') + 7).replace(/^<body[^>]*>/, '').replace(/<\/body>$/, '').replace(/<script[\s\S]*?<\/script>/g, '');
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const pdex = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };

const ALICE = 'espAliceValidatorStash1111111111111111111111111111';
const BOB = 'espBobSigner22222222222222222222222222222222222222';
const fmt = { esc: escapeHtml, pdex };

// The route's answer (spec 2.2): 4 eras, 5 pages, 1,240.5512 PDEX.
function routeData(over = {}) {
    const entries = [
        { era: 1291, page: 0, stakers: 212, amount: 310.1021 }, { era: 1291, page: 1, stakers: 37, amount: 41.9 },
        { era: 1292, page: 0, stakers: 200, amount: 300 }, { era: 1293, page: 0, stakers: 199, amount: 290 }, { era: 1294, page: 0, stakers: 198, amount: 298.5491 }
    ];
    return { validator: ALICE, bonded: true, fresh: true, reason: null, activeEra: 1295, indexedEra: 1294, eras: 4, pages: 5, total: 1240.5512,
        totalPlanck: '1240551200000000', oldestEra: 1291, expiresInEras: 81, truncated: false, entries, ...over };
}
const connected = (address = BOB, source = 'polkadot-js') => ({ address, source, status: 'connected' });
const none = { address: '', source: '', status: 'none' };
const view = (o) => need('validatorPayoutView')({ phase: 'ready', data: routeData(), account: connected(), ...o });
const html = (v, o = {}) => need('validatorPayoutSlotHtml')(v, { ...fmt, name: 'Alice', returnTo: '/validator/' + ALICE, ...o });
const shown = (markup) => { const w = new Window(); w.document.body.innerHTML = markup; return w.document.body; };
const words = (markup) => norm(shown(markup).textContent);

describe('the slot states, first match wins (spec 1.3)', () => {
    test('1 to 4: loading, failed, indexing, nothing to pay', () => {
        assert.equal(view({ phase: 'loading' }).state, 'loading');
        assert.equal(words(html(view({ phase: 'loading' }))), 'Checking unpaid rewards…');
        assert.equal(view({ phase: 'failed' }).state, 'failed');
        assert.equal(words(html(view({ phase: 'failed' }))), 'Could not load this validator\'s unpaid rewards. Try again');
        const retry = shown(html(view({ phase: 'failed' }))).querySelector('[data-vp-action="retry"]');
        assert.ok(retry, 'no Try again control');
        assert.equal(retry.tagName, 'BUTTON');
        assert.match(retry.className, /validate-text-btn/, 'Try again is a text button');
        const indexing = view({ data: routeData({ fresh: false, reason: 'indexing', entries: [], eras: 0, pages: 0, total: null }) });
        assert.equal(indexing.state, 'indexing');
        assert.equal(words(html(indexing)), 'Unpaid rewards are still being indexed. Check back in a few minutes.');
        const empty = view({ data: routeData({ entries: [], eras: 0, pages: 0, total: 0, totalPlanck: '0', oldestEra: null, expiresInEras: null }) });
        assert.equal(empty.state, 'none');
        assert.equal(words(html(empty)), 'Nothing to pay out. Every completed era of this validator is paid.');
        for (const v of [view({ phase: 'loading' }), indexing, empty]) assert.match(html(v), /class="[^"]*ui-quiet/, `${v.state} is not quiet`);
    });
    test('5: entries of a validator that stopped staking: the amber panel, a Why link, no button', () => {
        const v = view({ data: routeData({ bonded: false }) });
        assert.equal(v.state, 'not-bonded');
        const body = shown(html(v));
        assert.equal(norm(body.textContent), 'This validator stopped staking, so the chain can\'t pay its 4 unpaid eras. If it bonds again before they expire, they can be paid. Why');
        assert.ok(body.querySelector('.ui-panel.is-warn > .bx.bx-time-five'), 'not the amber panel with bx-time-five');
        const why = Array.from(body.querySelectorAll('a')).find(a => norm(a.textContent) === 'Why');
        assert.ok(why, 'no Why link');
        assert.equal(why.getAttribute('href'), split.NOT_BONDED_HELP);
    });
    test('6 to 8: no wallet, watch only, a wallet that can sign', () => {
        const connect = view({ account: none });
        assert.equal(connect.state, 'connect');
        const link = Array.from(shown(html(connect)).querySelectorAll('a')).find(a => norm(a.textContent) === 'Connect a wallet to pay out');
        assert.ok(link, 'no Connect a wallet to pay out link');
        assert.equal(link.getAttribute('href'), '/wallet?returnTo=' + encodeURIComponent('/validator/' + ALICE));
        assert.match(link.className, /\bvalidate-secondary\b/);
        const watch = view({ account: connected(BOB, '') });
        assert.equal(watch.state, 'watch');
        assert.ok(words(html(watch)).endsWith('This account is watch only. Connect a signing wallet to pay out.'));
        const pay = view();
        assert.equal(pay.state, 'pay');
        const btn = shown(html(pay)).querySelector('#validator-payout-btn');
        assert.ok(btn, 'no #validator-payout-btn');
        assert.equal(norm(btn.textContent), 'Pay out 4 eras');
        const one = view({ data: routeData({ eras: 1, pages: 1, total: 298.5491, oldestEra: 1294, entries: [routeData().entries[4]] }) });
        assert.equal(norm(shown(html(one)).querySelector('#validator-payout-btn').textContent), 'Pay out 1 era');
    });
    test('a restoring wallet is not connected yet; a not-bonded read that failed (null) counts as bonded (1.5)', () => {
        assert.equal(view({ account: { address: '', source: '', status: 'restoring' } }).state, 'connect');
        assert.equal(view({ data: routeData({ bonded: null }) }).state, 'pay');
    });
    test('the first match wins: in flight beats a failed or empty answer; indexing needs no entries', () => {
        assert.equal(view({ phase: 'loading', data: routeData({ bonded: false }) }).state, 'loading');
        assert.equal(view({ data: routeData({ fresh: false, reason: 'indexing' }) }).state, 'pay', 'indexing with entries still pays');
        assert.equal(view({ data: routeData({ bonded: false }), account: none }).state, 'not-bonded');
    });
});

describe('the summary line (spec 1.4, 1.5)', () => {
    test('with and without a total, and the quiet second sentence', () => {
        const t = words(html(view()));
        assert.ok(t.startsWith('4 eras (5 pages) are not paid out yet: about 1,240.5512 PDEX for Alice and its nominators.'), t);
        assert.ok(t.includes('Anyone can pay them out. You pay only the network fee; the rewards do not go to you.'));
        const quiet = Array.from(shown(html(view())).querySelectorAll('.ui-quiet')).map(e => norm(e.textContent));
        assert.ok(quiet.includes('Anyone can pay them out. You pay only the network fee; the rewards do not go to you.'), 'the second sentence is not quiet');
        const noTotal = words(html(view({ data: routeData({ total: null, totalPlanck: null }) })));
        assert.ok(noTotal.startsWith('4 eras (5 pages) are not paid out yet. Anyone can pay'), noTotal);
        for (const st of [view({ account: none }), view({ account: connected(BOB, '') })]) assert.ok(words(html(st)).startsWith('4 eras (5 pages) are not paid out yet: about'), st.state);
    });
    test('the name is escaped (an identity is untrusted input)', () => {
        const m = html(view(), { name: '<img src=x onerror=1>' });
        assert.ok(!m.includes('<img'), 'the identity reached the markup unescaped');
        assert.ok(words(m).includes('for <img src=x onerror=1> and its nominators.'));
    });
    test('the red chip at 7 eras left, none at 8; singular at 1', () => {
        const at7 = shown(html(view({ data: routeData({ expiresInEras: 7 }) })));
        const chip = at7.querySelector('.ui-chip.is-error');
        assert.ok(chip, 'no red chip at 7');
        assert.ok(chip.querySelector('.bx.bx-error-circle'));
        assert.equal(norm(chip.textContent), 'Oldest is lost in 7 eras');
        assert.ok(norm(at7.textContent).startsWith('Oldest is lost in 7 eras'), 'the chip is not before the line');
        assert.equal(shown(html(view({ data: routeData({ expiresInEras: 8 }) }))).querySelector('.ui-chip.is-error'), null, 'a chip at 8');
        assert.equal(norm(shown(html(view({ data: routeData({ expiresInEras: 1 }) }))).querySelector('.ui-chip.is-error').textContent), 'Oldest is lost in 1 era');
    });
    test('May be behind (STRINGS.S14) as a neutral chip when the index is behind', () => {
        assert.equal(VP.VP_BEHIND_TEXT, STRINGS.S14);
        const behind = shown(html(view({ data: routeData({ fresh: false, reason: 'behind' }) })));
        const chip = behind.querySelector('.ui-chip.is-neutral');
        assert.ok(chip, 'no neutral chip');
        assert.equal(norm(chip.textContent), 'May be behind');
        assert.ok(behind.querySelector('#validator-payout-btn'), 'states 6 to 8 still show when behind');
        assert.equal(shown(html(view())).querySelector('.ui-chip.is-neutral'), null);
    });
    test('the one era that just ended shows the action, in the same quiet styling (1.7)', () => {
        const one = view({ data: routeData({ eras: 1, pages: 1, total: 298.5491, oldestEra: 1294, expiresInEras: 84, entries: [routeData().entries[4]] }) });
        const body = shown(html(one));
        assert.ok(body.querySelector('#validator-payout-btn'));
        assert.equal(body.querySelector('.ui-chip'), null, 'no chip for the one era that just ended');
        assert.ok(norm(body.textContent).startsWith('1 era (1 page) are not paid out yet') || norm(body.textContent).startsWith('1 era (1 page) is not paid out yet'));
    });
});

describe('the page button (spec 1.2, 5.6)', () => {
    test('no button in states 1 to 5; validate-secondary, never validate-primary', () => {
        const states = [view({ phase: 'loading' }), view({ phase: 'failed' }), view({ data: routeData({ fresh: false, reason: 'indexing', entries: [] }) }),
            view({ data: routeData({ entries: [] }) }), view({ data: routeData({ bonded: false }) })];
        for (const v of states) {
            const body = shown(html(v));
            assert.equal(body.querySelector('#validator-payout-btn'), null, `a pay button in ${v.state}`);
            assert.equal(body.querySelector('[data-vp-action="pay"]'), null, `a pay control in ${v.state}`);
        }
        for (const v of [...states, view(), view({ account: none }), view({ account: connected(BOB, '') })]) assert.ok(!/validate-primary/.test(html(v)), `validate-primary in ${v.state}`);
        const btn = shown(html(view())).querySelector('#validator-payout-btn');
        assert.match(btn.className, /\bvalidate-secondary\b/);
        assert.equal(btn.getAttribute('data-vp-action'), 'pay');
        assert.equal(btn.getAttribute('type'), 'button');
    });
    test('the validator\'s own stash sees exactly the same slot (1.7)', () => {
        assert.equal(html(view({ account: connected(ALICE) })), html(view({ account: connected(BOB) })));
    });
    test('no inline style, no pink, no dash characters in what the slot draws', () => {
        for (const v of [view(), view({ account: none }), view({ data: routeData({ bonded: false }) }), view({ data: routeData({ expiresInEras: 3, fresh: false, reason: 'behind' }) })]) {
            const m = html(v);
            assert.ok(!/style=/.test(m), 'inline style');
            assert.ok(!/is-pink|validate-primary/.test(m));
            assert.ok(!/[\u2013\u2014]/.test(m), 'a dash character');
        }
    });
});

describe('the page-aware call builder (spec 3.2, 5.9)', () => {
    const fakeApi = (withPaged = true) => {
        const calls = [];
        const staking = { payoutStakers: (v, era) => { const c = { m: 'payoutStakers', args: [v, era] }; calls.push(c); return c; } };
        if (withPaged) staking.payoutStakersByPage = (v, era, page) => { const c = { m: 'payoutStakersByPage', args: [v, era, page] }; calls.push(c); return c; };
        return { tx: { staking }, calls };
    };
    test('each entry builds payoutStakersByPage(validator, era, page) with its own page; a legacy era is page 0', () => {
        const api = fakeApi();
        const call = need('validatorPayoutCall');
        assert.deepEqual(call(api, { validator: ALICE, era: 1291, page: 1 }), { m: 'payoutStakersByPage', args: [ALICE, 1291, 1] });
        assert.deepEqual(call(api, { validator: ALICE, era: 1291, page: 0 }), { m: 'payoutStakersByPage', args: [ALICE, 1291, 0] });
        assert.deepEqual(call(api, { validator: ALICE, era: 1200 }), { m: 'payoutStakersByPage', args: [ALICE, 1200, 0] });
    });
    test('without payoutStakersByPage it builds payoutStakers(validator, era)', () => {
        assert.deepEqual(need('validatorPayoutCall')(fakeApi(false), { validator: ALICE, era: 1291, page: 0 }), { m: 'payoutStakers', args: [ALICE, 1291] });
    });
    test('neither call on the runtime: a plain error, nothing built', () => {
        assert.throws(() => need('validatorPayoutCall')({ tx: { staking: {} } }, { validator: ALICE, era: 1, page: 0 }), /not available/);
    });
});

// A stub chain for the validator-mode plan: the claimed pages are a set the test moves; the runtime weighs each call the
// same; Staking.Bonded is true unless `gone`.
function stubChain({ perCall = 10n ** 10n } = {}) {
    const st = { claimed: new Set(), gone: false, failBonded: false, built: [], weighed: 0, partialFee: (n) => 15_000_000_000n + 4_333_333_333n * BigInt(n - 1) };
    const call = (v, era, page) => ({ kind: 'call', v, era: Number(era), page: Number(page), encodedLength: 60 });
    const weighable = (tx, n) => Object.assign(tx, { paymentInfo: async (who) => { st.weighed++; st.payer = who; return { weight: { refTime: perCall * BigInt(n), proofSize: 1000n * BigInt(n) }, partialFee: st.partialFee(n) }; } });
    st.api = {
        consts: { system: { blockWeights: { perClass: { normal: { maxExtrinsic: { refTime: 10n ** 15n, proofSize: 10n ** 9n } } } }, blockLength: { max: { normal: 5n * 1024n * 1024n } } }, staking: { historyDepth: 84 } },
        tx: { staking: { payoutStakersByPage: (v, era, page) => weighable(call(v, era, page), 1) } },
        query: { staking: {
            currentEra: async () => ({ isSome: true, unwrap: () => ({ toString: () => '1295' }) }),
            claimedRewards: async (era, v) => Array.from(st.claimed).filter(k => k.startsWith(`${era}:${v}:`)).map(k => Number(k.split(':')[2])),
            erasStakersOverview: async (era) => ({ isSome: true, unwrap: () => ({ pageCount: era === 1291 ? 2 : 1 }) }),
            bonded: async (v) => { if (st.failBonded) throw new Error('rpc down'); return st.gone ? { isSome: false, isNone: true } : { isSome: true, isNone: false, unwrap: () => v }; }
        } }
    };
    st.batch = (api, calls) => { if (calls.length === 1) return calls[0]; const tx = weighable({ kind: 'batch', calls, encodedLength: 60 * calls.length }, calls.length); st.built.push(tx); return tx; };
    return st;
}
const pages5 = () => routeData().entries.map(e => ({ validator: ALICE, era: e.era, page: e.page, stakers: e.stakers, amount: e.amount }));
const k = (e) => `${e.era}:${e.validator}:${e.page}`;
const flat = (tx) => (tx.kind === 'batch' ? tx.calls : [tx]);

describe('the validator-mode plan on the existing sequence (spec 3.1, 3.2, 5.9, 5.10)', () => {
    const hooksFor = (st, listed, max = 30) => need('validatorPayoutHooks')({ api: () => st.api, signer: BOB, listed: () => listed, split, batch: st.batch, max });
    test('two pages of one era are two calls in one batch, each with its own page', () => {
        const st = stubChain();
        const h = hooksFor(st, pages5());
        const tx = h.build(st.api, pages5().slice(0, 2));
        assert.equal(tx.kind, 'batch');
        assert.deepEqual(tx.calls.map(c => [c.era, c.page]), [[1291, 0], [1291, 1]]);
    });
    test('with a budget of 2 calls and 5 pages: 3 signatures, each after its own click; part 2 never signed without one', async () => {
        const st = stubChain();
        const h = hooksFor(st, pages5(), 2);
        const signed = [];
        let inBlock = null;
        const views = [];
        const seq = split.createPayoutSequence({ ...h, sign: (part) => { signed.push(part.map(k)); return new Promise(r => { inBlock = () => { for (const e of part) st.claimed.add(k(e)); r(); }; }); }, render: (v) => views.push(v.phase) });
        let v = await seq.start();
        assert.equal(v.phase, 'review');
        assert.equal(v.total, 3);
        assert.deepEqual(v.part.map(k), pages5().slice(0, 2).map(k), 'not oldest first');
        for (let i = 0; i < 3; i++) {
            const done = seq.confirm(v.part);
            await flush();
            assert.equal(signed.length, i + 1, `part ${i + 1} was not handed to the wallet`);
            inBlock();
            v = await done;
            await flush();
            assert.equal(signed.length, i + 1, `part ${i + 2} was signed without a click`);
        }
        assert.equal(v.phase, 'finished');
        assert.deepEqual(signed.flat(), pages5().map(k), 'every page once, oldest first');
    });
    test('a page claimed on chain between parts is not built; the review counts only what is still unpaid', async () => {
        const st = stubChain();
        const list = pages5();
        const h = hooksFor(st, list, 2);
        const signed = [];
        let inBlock = null;
        const seq = split.createPayoutSequence({ ...h, sign: (part) => { signed.push(part.map(k)); return new Promise(r => { inBlock = () => { for (const e of part) st.claimed.add(k(e)); r(); }; }); }, render: () => {} });
        let v = await seq.start();
        const done = seq.confirm(v.part);
        await flush();
        st.claimed.add(k(list[2]));   // era 1292 paid by another account meanwhile
        inBlock();
        v = await done;
        assert.equal(v.phase, 'review');
        assert.deepEqual(v.part.map(k), [k(list[3]), k(list[4])]);
        assert.ok(!h.left().some(e => k(e) === k(list[2])), 'the claimed page is still listed as unpaid');
    });
    test('the fee of the part under review is the chain\'s partialFee from the same paymentInfo call, asked by the signer', async () => {
        const st = stubChain();
        const h = hooksFor(st, pages5(), 2);
        const seq = split.createPayoutSequence({ ...h, sign: async () => {}, render: () => {} });
        const v = await seq.start();
        assert.equal(st.payer, BOB, 'the fee was not asked for the signer');
        assert.equal(h.feeOf(v.part), st.partialFee(2));
        assert.equal(h.feeOf([{ validator: ALICE, era: 1, page: 9 }, ...v.part]), null, 'a fee for a part that was never weighed');
    });
    test('the bonded hook is the existing #192 read: not bonded at open refuses with nothing signed', async () => {
        const st = stubChain();
        st.gone = true;
        const h = hooksFor(st, pages5());
        let signs = 0;
        const v = await split.createPayoutSequence({ ...h, sign: async () => { signs++; }, render: () => {} }).start();
        assert.equal(v.phase, 'refused');
        assert.equal(v.gone.length, 5);
        assert.equal(signs, 0);
    });
});

describe('what the action record carries (spec 3.7, 5.13)', () => {
    test('account is the signer; remaining the pages left; pairs only eras fully inside the part', () => {
        const params = need('validatorPayoutParams');
        const left = pages5();
        const p = params({ part: left.slice(0, 1), left, signer: BOB });
        assert.equal(p.account, BOB);
        assert.equal(p.k, 1);
        assert.equal(p.remaining, 4);
        assert.deepEqual(p.pairs, [], 'era 1291 has its page 1 still unpaid: it is not marked paid');
        const q = params({ part: left.slice(0, 3), left, signer: BOB });
        assert.deepEqual(q.pairs, [{ era: 1291, validator: ALICE }, { era: 1292, validator: ALICE }]);
        assert.equal(q.remaining, 2);
    });
});

describe('the modal words in validator mode (spec 3.3, 5.7)', () => {
    test('the review line: pages, a run of eras, one page, listed eras, the part prefix', () => {
        const review = need('validatorPayoutReview');
        const part = pages5();
        assert.equal(review({ index: 1, total: 1, part }), 'This signature pays out 5 pages: eras 1291 to 1294.');
        assert.equal(review({ index: 1, total: 1, part: part.slice(0, 1) }), 'This signature pays out 1 page: era 1291.');
        assert.equal(review({ index: 1, total: 2, part: part.slice(0, 3) }), 'Pay out part 1 of 2. This signature pays out 3 pages: eras 1291 to 1292.');
        assert.equal(review({ index: 1, total: 1, part: [part[0], part[4]] }), 'This signature pays out 2 pages: eras 1291, 1294.');
    });
    test('the fee line, measured or not', () => {
        const fee = need('validatorPayoutFeeText');
        assert.equal(fee(28_000_000_000n), 'Estimated network fee for this signature: 0.028 PDEX.');
        assert.equal(fee('15300000000'), 'Estimated network fee for this signature: 0.0153 PDEX.');
        assert.equal(fee(null), 'The fee could not be estimated. Your wallet will show it.');
    });
    test('the status card label, with the part', () => {
        const label = need('validatorPayoutLabel');
        assert.equal(label({ index: 1, total: 1 }), 'Pay out validator rewards');
        assert.equal(label({ index: 2, total: 3 }), 'Pay out validator rewards (part 2 of 3)');
    });
    test('the fixed texts', () => {
        assert.equal(text('title'), 'Pay out this validator\'s rewards');
        assert.equal(text('caption'), 'This sends staking.payoutStakersByPage for each unpaid page listed here, oldest eras first. Many pages are paid in parts, one signature each.');
        assert.equal(text('tileEras'), 'Unpaid eras');
        assert.equal(text('tileTotal'), 'Paid out to stakers');
        assert.equal(text('checking'), 'Checking which of these eras are still unpaid…');
        assert.equal(need('validatorPayoutGuide')('Alice'), 'You pay the fee. The rewards go to Alice and its nominators, not to you.');
        assert.equal(need('validatorPayoutSignedBy')('Bob'), 'Signed by Bob. It only pays the fee.');
    });
});

describe('what each outcome shows (spec 3.4, 3.5, 5.11, 5.12)', () => {
    const note = (v, o = {}) => need('validatorPayoutNote')({ index: 1, total: 1, part: null, paid: 0, message: '', gone: [], ...v }, { name: 'Alice', ...o });
    test('not bonded at open or just before signing: the validator\'s own sentence, red, button disabled', () => {
        const open = note({ phase: 'refused', gone: pages5(), message: split.payoutNotBondedText(5) });
        assert.deepEqual([open.text, open.state, open.disable], ['Alice stopped staking, so the chain can\'t pay these rewards. Nothing was sent.', 'error', true]);
        const late = note({ phase: 'stopped', gone: pages5(), message: `${split.payoutNotBondedText(5)} Nothing was sent.` });
        assert.deepEqual([late.text, late.state, late.disable], [open.text, 'error', true]);
    });
    test('nothing left at open and nothing paid here: paid first by another account; the slot moves to state 4', () => {
        const n = note({ phase: 'finished', paid: 0 });
        assert.equal(n.text, 'These rewards were paid out a moment ago by another account. Nothing to sign.');
        assert.equal(n.disable, true);
        assert.equal(n.nothingLeft, true);
    });
    test('every listed page paid: the modal closes', () => {
        assert.equal(note({ phase: 'finished', paid: 2 }).close, true);
    });
    test('review and checking', () => {
        assert.equal(note({ phase: 'checking' }).text, 'Checking which of these eras are still unpaid…');
        const r = note({ phase: 'review', part: pages5() });
        assert.deepEqual([r.text, r.state, r.disable], ['This signature pays out 5 pages: eras 1291 to 1294.', 'note', false]);
    });
    test('a failed read keeps the existing words', () => {
        const r = note({ phase: 'stopped', message: split.PAYOUT_SPLIT_TEXT.bondedReadFailed });
        assert.deepEqual([r.text, r.state], [split.PAYOUT_SPLIT_TEXT.bondedReadFailed, 'error']);
    });
    test('the whole signature failed AlreadyClaimed; NotStash in the block; anything else keeps the existing wording', () => {
        const fail = need('validatorPayoutFailText');
        assert.equal(fail({ key: 'staking.AlreadyClaimed', text: 'Those rewards were already paid out.' }),
            'Another account paid these rewards first. This signature paid nothing; only the fee was charged. Open Pay out again to see what is still unpaid.');
        assert.equal(fail({ key: 'staking.NotStash', text: 'The validator for this reward has stopped staking, so the chain can\'t pay it.' }),
            'The validator for this reward has stopped staking, so the chain can\'t pay it. Nothing was paid; only the fee was charged.');
        assert.equal(fail({ key: 'wallet.notSigned', text: 'Rejected in wallet' }), null);
        assert.equal(fail(null), null);
        const stopped = note({ phase: 'stopped', message: 'Part 1 of 1 did not go through: x.' }, { failText: 'Another account paid these rewards first. This signature paid nothing; only the fee was charged. Open Pay out again to see what is still unpaid.' });
        assert.equal(stopped.text, 'Another account paid these rewards first. This signature paid nothing; only the fee was charged. Open Pay out again to see what is still unpaid.');
    });
});

describe('the modal\'s second mode on index.html (spec 3.1, 5.7, 5.8)', () => {
    const page = () => { const w = new Window({ url: 'https://explorer.test/validator/x' }); w.document.body.innerHTML = BODY; return w.document; };
    const parts = (doc) => {
        const m = doc.getElementById('payout-modal');
        return { title: norm(m.querySelector('h3').textContent), titleHtml: m.querySelector('h3').innerHTML, caption: m.querySelector('.ui-section-caption').innerHTML,
            tiles: Array.from(m.querySelectorAll('.payout-summary span')).map(s => s.textContent), html: m.innerHTML };
    };
    test('validator mode: title (same help icon), the blue guidance panel first under the title, quiet caption, tiles, signer line', () => {
        const doc = page();
        need('setPayoutModalMode')(doc, 'validator', { name: 'Alice', signer: 'Bob', esc: escapeHtml });
        const m = doc.getElementById('payout-modal');
        assert.equal(norm(m.querySelector('h3').textContent), 'Pay out this validator\'s rewards');
        assert.ok(m.querySelector('h3 a.help-inline-icon[href="/help/claiming-rewards"]'), 'the help icon is gone');
        const guide = m.querySelector('h3').nextElementSibling;
        assert.ok(guide && guide.classList.contains('ui-panel') && guide.classList.contains('is-info'), 'the guidance panel is not the first thing under the title');
        assert.equal(norm(guide.textContent), 'You pay the fee. The rewards go to Alice and its nominators, not to you.');
        const cap = m.querySelector('.ui-section-caption');
        assert.equal(norm(cap.textContent), text('caption'));
        assert.ok(cap.classList.contains('ui-quiet'));
        assert.deepEqual(parts(doc).tiles, ['Unpaid eras', 'Paid out to stakers']);
        const signer = m.querySelector('#payout-vp-signer');
        assert.equal(norm(signer.textContent), 'Signed by Bob. It only pays the fee.');
        const btn = doc.getElementById('submit-payout-tx-btn');
        assert.ok(signer.compareDocumentPosition(btn) & 4, 'the signed by line is not above the button');
        assert.ok(m.querySelector('#payout-vp-fee'), 'no fee line');
        assert.ok(!m.innerHTML.includes('<img'), 'escaping');
        need('setPayoutModalMode')(doc, 'validator', { name: '<img src=x>', signer: 'Bob', esc: escapeHtml });
        assert.ok(!doc.getElementById('payout-modal').innerHTML.includes('<img'), 'the identity reached the modal unescaped');
        assert.equal(doc.querySelectorAll('#payout-vp-guide').length, 1, 'opening twice adds the panel twice');
    });
    test('the own mode restores the original title, caption, tiles and nothing of validator mode remains', () => {
        const doc = page();
        const before = parts(doc);
        need('setPayoutModalMode')(doc, 'validator', { name: 'Alice', signer: 'Bob', esc: escapeHtml });
        need('setPayoutModalMode')(doc, 'own');
        const after = parts(doc);
        assert.equal(after.titleHtml, before.titleHtml);
        assert.equal(after.caption, before.caption);
        assert.deepEqual(after.tiles, before.tiles);
        assert.equal(after.html, before.html, 'the own modal is not byte for byte what it was');
        const fresh = page();
        need('setPayoutModalMode')(fresh, 'own');
        assert.equal(parts(fresh).html, before.html, 'the own mode changed a modal that was never in validator mode');
    });
});

describe('the slot on the page (spec 1.1, 1.6, 5.14)', () => {
    const slotWorld = ({ answers = [routeData()], account = connected() } = {}) => {
        const w = new Window({ url: 'https://explorer.test/validator/' + ALICE });
        const doc = w.document;
        doc.body.innerHTML = '<div id="validator-payout-action"></div>';
        const reads = [];
        const pending = [];
        const opened = [];
        const st = { account };
        const slot = need('createValidatorPayoutSlot')({ el: () => doc.getElementById('validator-payout-action'), validator: ALICE, name: 'Alice', returnTo: '/validator/' + ALICE, ...fmt,
            read: (a) => { reads.push(a); const next = answers.length > 1 ? answers.shift() : answers[0]; return new Promise((res, rej) => pending.push(() => (next instanceof Error ? rej(next) : res(next)))); },
            account: () => st.account, open: (v) => opened.push(v) });
        const answer = async () => { while (pending.length) pending.shift()(); await flush(); };
        return { doc, slot, reads, opened, answer, st, words: () => norm(doc.getElementById('validator-payout-action').textContent), el: () => doc.getElementById('validator-payout-action') };
    };
    test('one read per open: Checking while in flight, then the action; Try again reads again', async () => {
        const w = slotWorld({ answers: [Object.assign(new Error('HTTP 429'), { status: 429 }), routeData()] });
        w.slot.load();
        assert.equal(w.words(), 'Checking unpaid rewards…');
        await w.answer();
        assert.equal(w.words(), 'Could not load this validator\'s unpaid rewards. Try again');
        w.el().querySelector('[data-vp-action="retry"]').click();
        assert.equal(w.reads.length, 2);
        await w.answer();
        assert.ok(w.el().querySelector('#validator-payout-btn'));
        assert.deepEqual(w.reads, [ALICE, ALICE]);
    });
    test('the button opens the modal with this validator, its pages and its name', async () => {
        const w = slotWorld();
        w.slot.load();
        await w.answer();
        w.el().querySelector('#validator-payout-btn').click();
        assert.equal(w.opened.length, 1);
        const v = w.opened[0];
        assert.equal(v.validator, ALICE);
        assert.equal(v.name, 'Alice');
        assert.deepEqual(v.entries.map(e => [e.validator, e.era, e.page]), pages5().map(e => [e.validator, e.era, e.page]));
        assert.deepEqual([v.eras, v.pages, v.total], [4, 5, 1240.5512]);
        assert.equal(typeof v.paid, 'function', 'the modal cannot tell the slot which pages were paid');
        assert.equal(typeof v.nothingLeft, 'function', 'the modal cannot tell the slot that nothing is left');
    });
    test('a connected account change repaints the button text only: no read', async () => {
        const w = slotWorld({ account: none });
        w.slot.load();
        await w.answer();
        assert.ok(w.words().includes('Connect a wallet to pay out'));
        w.st.account = connected();
        w.slot.paint();
        assert.equal(w.reads.length, 1, 'an account change read the route again');
        assert.ok(w.el().querySelector('#validator-payout-btn'));
    });
    test('after the last part: paid pages leave at once, Paid out and the sentence, then one read of the route', async () => {
        const w = slotWorld({ answers: [routeData(), routeData()] });
        w.slot.load();
        await w.answer();
        w.slot.paid(pages5());
        assert.equal(w.reads.length, 2, 'the route is not read again after the block');
        const chip = w.el().querySelector('.ui-chip.is-positive');
        assert.ok(chip && chip.querySelector('.bx.bx-check'), 'no green chip');
        assert.equal(norm(chip.textContent), 'Paid out');
        assert.ok(w.words().includes('You paid out 4 eras. The rewards went to Alice and its nominators.'));
        assert.equal(w.el().querySelector('#validator-payout-btn'), null, 'the paid pages are still offered');
        await w.answer();   // the index still lists them (it is behind the chain): kept in memory, not offered again
        assert.equal(w.el().querySelector('#validator-payout-btn'), null, 'the paid pages came back from a lagging index');
        assert.ok(w.words().includes('You paid out 4 eras.'));
        assert.equal(w.reads.length, 2);
    });
    test('a later part not signed: state 8 again with the new counts, under Paid out', async () => {
        const w = slotWorld();
        w.slot.load();
        await w.answer();
        w.slot.paid(pages5().slice(0, 3));
        await w.answer();
        assert.ok(w.words().includes('You paid out 2 eras.'));
        assert.equal(norm(w.el().querySelector('#validator-payout-btn').textContent), 'Pay out 2 eras');
        assert.ok(w.words().includes('2 eras (2 pages) are not paid out yet: about 588.5491 PDEX for Alice and its nominators.'));
    });
    test('paid first by another account: the slot moves to state 4', async () => {
        const w = slotWorld();
        w.slot.load();
        await w.answer();
        w.slot.nothingLeft();
        assert.equal(w.words(), 'Nothing to pay out. Every completed era of this validator is paid.');
    });
});

describe('the module (spec 5.15)', () => {
    test('lib/validator-payout.js exists and has no imports', () => {
        assert.ok(SRC.length > 0, 'lib/validator-payout.js does not exist');
        assert.ok(!/^\s*import\s/m.test(SRC) && !/\bimport\(/.test(SRC) && !/\brequire\(/.test(SRC), 'lib/validator-payout.js imports something');
    });
    test('no dash characters in the new texts', () => {
        assert.ok(SRC.length > 0);
        assert.ok(!/[\u2013\u2014]/.test(SRC), 'an en or em dash in lib/validator-payout.js');
    });
});
