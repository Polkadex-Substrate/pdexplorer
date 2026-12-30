// The question before five actions are signed: clear identity, vote on a motion, close a motion, second a proposal, remove a
// proxy. It used to be the browser's confirm(), which stops the page; now the page goes on while it is open, so the wallet,
// the page and the item can all change before the answer.
//
// The functions, the click wiring and the start of routeTo are the real ones of script.js, on index.html's own markup, with
// the real wallet session, submitSignedTx, tracker, holds and dialog. Only the chain and the wallet's signature are fakes;
// nothing is ever sent. Addresses are synthetic.
import { test, describe, mock, before, after, beforeEach, afterEach } from 'node:test';
import { ApiPromise } from '@polkadot/api';
import { loadFixture } from './helpers/extrinsic-builders.js';
import { mockProvider } from './helpers/mock-provider.js';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { Window } from 'happy-dom';
import { capabilityTestContext } from './helpers/capability-context.js';
import { bodyOf, readRepo, stripComments } from './helpers/source.js';
import { makeProfile, openTab, fakeExtension, addr } from './helpers/wallet-world.js';
import { questionWorld, signLib } from './helpers/sign-question-world.js';
import { runPage, INDEX_HTML, ACCOUNT } from './helpers/head-page.js';
import * as closeControl from '../lib/close-control.js';
import { closeSigningModals, createRouteScope } from '../lib/wallet-aware.js';
import { trackSignedTx, WALLET_CHANGED_STALE } from '../lib/tx-submit.js';
import { buildTxModel, overlayLiveMotions } from '../lib/tx-status.js';
import { overlayLiveMembers } from '../lib/collective-live.js';
import { createPostAction } from '../lib/post-action.js';
import { createKnownResults } from '../lib/known-results.js';
import { effectsFor } from '../lib/action-effects.js';
import { createGovDetailPage } from '../lib/gov-detail-view.js';
import { fanStage } from '../lib/gov-actions.js';
import { buildSecondTx, democracyCells } from '../lib/democracy-patch.js';
import { createWalletSections } from '../lib/wallet-sections.js';
import { escapeHtml } from '../lib/html-escape.js';

const SCRIPT = readRepo('script.js', import.meta.url);
const BODY = INDEX_HTML.slice(INDEX_HTML.indexOf('<body'), INDEX_HTML.lastIndexOf('</body>')).replace(/^<body[^>]*>/, '').replace(/<script[\s\S]*?<\/script>/g, '');
const settings = { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true };
const A = addr(1), B = addr(2), C = addr(3), HASH = '0x' + 'ab'.repeat(32), OTHER_HASH = '0x' + 'cd'.repeat(32);
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
const lift = (name) => (SCRIPT.includes(`async function ${name}(`) ? 'async ' : '') + bodyOf(SCRIPT, name);
const need = (name) => { assert.equal(typeof signLib[name], 'function', `lib/sign-question.js has no ${name}`); return signLib[name]; };
const pdex = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 });

// ── the words ──

describe('the five questions', () => {
    test('clear identity', () => {
        assert.deepEqual(need('clearIdentityQuestion')(), { title: 'Clear your identity?', confirmLabel: 'Clear identity', lines: [
            'This removes your on-chain name and details, and any sub-accounts.',
            'Your identity deposit and any sub-account deposits are returned in the same transaction.',
            'You can set a new identity later. That reserves a new deposit.'] });
    });
    test('vote on a motion, either side, in either body', () => {
        const lines = ['Your vote is recorded on chain and is public.',
            'You can change it while the motion is open. The first vote on a motion is free: the network fee is returned in the same transaction. A change of vote costs the fee.',
            'No PDEX is locked. A vote does not run the motion: a member must close it.'];
        assert.deepEqual(need('motionVoteQuestion')({ body: 'council', idx: 12, aye: true }), { title: 'Vote Aye on council motion #12?', confirmLabel: 'Vote Aye', lines });
        assert.deepEqual(need('motionVoteQuestion')({ body: 'technical committee', idx: 1234, aye: false }), { title: 'Vote Nay on technical committee motion #1234?', confirmLabel: 'Vote Nay', lines });
    });
    test('close a motion', () => {
        assert.deepEqual(need('motionCloseQuestion')({ body: 'council', idx: 0 }), { title: 'Close council motion #0?', confirmLabel: 'Close motion', lines: [
            'This ends the vote. A closed motion cannot be reopened.',
            'If it passed, the proposed call runs at once and you pay the fee for running it.',
            'If it did not pass, nothing runs and the network fee is waived.'] });
    });
    test('second a proposal: the deposit only when the page has a real one', () => {
        const q = (deposit) => need('secondQuestion')({ idx: 7, deposit, pdex });
        const rest = ['You get it back when the proposal becomes a referendum. There is no fixed date.', 'You lose it if the proposal is cancelled or blacklisted.', 'A second cannot be withdrawn.'];
        for (const [d, shown] of [[100, '100.0000'], ['1234.5', '1,234.5000'], [0.5, '0.5000']])
            assert.deepEqual(q(d), { title: 'Second public proposal #7?', confirmLabel: 'Second', lines: [`This reserves ${shown} PDEX from your account, the same deposit as the proposer.`, ...rest] });
        for (const d of [undefined, null, '', 0, '0', -5, NaN, Infinity, 'abc', '12abc', '0x10', '1,000', ' ', true, {}, [], 0.00001])
            assert.deepEqual(q(d).lines, ['This reserves a deposit equal to the proposer\'s.', ...rest], String(d));
    });
    test('remove a proxy: the delay only when there is one', () => {
        const q = (o) => need('removeProxyQuestion')({ address: 'esAbc...xyz', type: 'Staking', delay: 0, ...o });
        assert.deepEqual(q(), { title: 'Remove Staking proxy?', confirmLabel: 'Remove proxy', lines: [
            'esAbc...xyz can no longer act for your account as a Staking proxy.', 'The deposit for this proxy is returned.', 'To undo this, add the proxy again.'] });
        assert.equal(q({ type: 'Any' }).lines[0], 'esAbc...xyz can no longer act for your account as an Any proxy.');
        assert.equal(q({ delay: 600 }).lines[1], 'This is the entry with a delay of 600 blocks.');
        assert.equal(q({ delay: 1 }).lines[1], 'This is the entry with a delay of 1 block.');
        assert.equal(q({ delay: 600 }).lines.length, 4);
    });
    test('no question uses a long dash, capitals for a vote, or a word it must not use', () => {
        const all = JSON.stringify([need('clearIdentityQuestion')(), need('motionVoteQuestion')({ body: 'council', idx: 1, aye: true }), need('motionCloseQuestion')({ body: 'council', idx: 1 }),
            need('secondQuestion')({ idx: 1, deposit: 5, pdex }), need('removeProxyQuestion')({ address: 'x', type: 'Any', delay: 2 })]);
        assert.doesNotMatch(all, /[\u2013\u2014]|AYE|NAY|\blocks\b|finaliz|dispatch/);
    });
});

// ── one question at a time ──

describe('the question', () => {
    const Q = { title: 'T?', confirmLabel: 'Do it', lines: ['One.', 'Two.'] };
    const make = (over = {}) => { need('createSignQuestion'); const st = { page: 1, wallet: 'r1', notes: [] }; return Object.assign(questionWorld({ page: () => st.page, wallet: () => st.wallet, notice: (m) => st.notes.push(m), ...over }), { st }); };
    const hold = () => { const log = []; return { log, end: () => log.push('end'), take: () => log.push('take') }; };

    test('shows the title, a line each, the named action and a neutral Cancel that has the focus', async () => {
        const w = make(), p = w.ask(Q);
        assert.deepEqual([w.title(), w.lines(), w.button('confirm').textContent, w.button('cancel').textContent], ['T?', ['One.', 'Two.'], 'Do it', 'Cancel']);
        assert.equal(w.doc.activeElement, w.button('cancel'));
        w.yes(); assert.equal(await p, true);
        assert.equal(w.box(), null);
    });
    test('a second caller gets No and never the first answer; afterwards the next one is asked', async () => {
        const w = make(), first = w.ask(Q), second = w.ask({ ...Q, title: 'Other?' });
        assert.equal(await second, false);
        assert.deepEqual([w.count(), w.title()], [1, 'T?']);
        w.yes(); assert.equal(await first, true);
        const third = w.ask({ ...Q, title: 'Other?' });
        assert.equal(w.title(), 'Other?');
        w.no(); assert.equal(await third, false);
        assert.deepEqual(w.st.notes, []);
    });
    test('the second click of a double click that opened it answers nothing', async () => {
        const w = make(), p = w.ask(Q);
        for (const el of [w.button('confirm'), w.box().parentElement]) el.dispatchEvent(new w.doc.defaultView.MouseEvent('click', { bubbles: true, detail: 2 }));
        await flush();
        assert.equal(w.count(), 1);
        w.no(); assert.equal(await p, false);
    });
    test('close() is a No without a word; it does nothing when nothing is open', async () => {
        const w = make(); w.ask.close();
        const p = w.ask(Q); w.ask.close();
        assert.equal(w.box(), null);
        assert.equal(await p, false);
        assert.deepEqual(w.st.notes, []);
    });
    test('the page changed: No, whatever was pressed', async () => {
        const w = make(), p = w.ask(Q);
        w.st.page++; w.yes();
        assert.equal(await p, false);
        assert.deepEqual(w.st.notes, []);
    });
    test('the wallet changed: No, and the reason where the action shows it; a Cancel says nothing', async () => {
        for (const [end, said] of [['close', true], ['yes', true], ['no', false]]) {
            const w = make(), errors = [], p = w.ask(Q, { error: (m) => errors.push(m) });
            w.st.wallet = 'r3';
            if (end === 'close') w.ask.close(); else w[end]();
            assert.equal(await p, false, end);
            assert.deepEqual([errors, w.st.notes], [said ? [WALLET_CHANGED_STALE] : [], []], end);
        }
        const w = make(), p = w.ask(Q);
        w.st.wallet = 'r2'; w.ask.close(); await p;
        assert.deepEqual(w.st.notes, [WALLET_CHANGED_STALE], 'an action without a place of its own: the notice');
    });
    test('what was there before the question and is gone after Yes: No, with a neutral notice', async () => {
        let over = '';
        const w = make(), p = w.ask(Q, { gone: () => over });
        over = 'It is gone.'; w.yes();
        assert.equal(await p, false);
        assert.deepEqual(w.st.notes, ['It is gone.']);
    });
    test('what the page did not have before asking (not loaded) blocks nothing', async () => {
        const w = make(), p = w.ask(Q, { gone: () => 'Not in this list.' });
        w.yes(); assert.equal(await p, true);
        assert.deepEqual(w.st.notes, []);
    });
    test('the hold of the click is let go while it is open and taken again only for a Yes', async () => {
        for (const [end, log] of [['yes', ['end', 'take']], ['no', ['end']]]) {
            const w = make(), h = hold(), p = w.ask(Q, { hold: h });
            assert.deepEqual(h.log, ['end']);
            w[end](); await p;
            assert.deepEqual(h.log, log);
        }
        const w = make(), h = hold(), p = w.ask(Q);
        assert.equal(await w.ask(Q, { hold: h }), false);
        assert.deepEqual(h.log, [], 'a click that asks nothing keeps its own hold until it ends');
        w.no(); await p;
    });
    test('the focus goes to the same button drawn again', async () => {
        const w = make(); w.doc.body.innerHTML = '<button class="x" data-i="1"></button>';
        w.doc.querySelector('.x').focus();
        const p = w.ask(Q, { button: '.x[data-i="1"]' });
        w.doc.querySelector('.x').remove(); w.doc.body.insertAdjacentHTML('beforeend', '<button class="x" data-i="1" id="new"></button>');
        w.no(); await p;
        assert.equal(w.doc.activeElement.id, 'new');
    });
});

// ── what the page knows by now ──

describe('what can be gone when the answer comes', () => {
    const mine = (m) => m.address === A, base = { motions: [{ hash: HASH, index: 4 }], members: [{ address: A }], hash: HASH, idx: 4, mine, page: '' };
    test('a motion: closed, under another number, the seat lost; not loaded says nothing', () => {
        const f = need('motionGone'), closed = 'This motion is no longer open. Nothing was signed.', seat = 'Your wallet no longer holds a seat. Nothing was signed.';
        assert.equal(f(base), '');
        assert.equal(f({ ...base, motions: [] }), closed);
        assert.equal(f({ ...base, motions: [{ hash: HASH, index: 5 }] }), closed);
        assert.equal(f({ ...base, members: [{ address: B }] }), seat);
        assert.equal(f({ ...base, page: 'closed' }), closed);
        assert.equal(f({ ...base, page: 'seat' }), seat);
        for (const over of [{ motions: null, members: null }, { motions: undefined }, { members: [] }, { motions: [{ hash: HASH, index: null }] }]) assert.equal(f({ ...base, ...over }), '', JSON.stringify(over));
    });
    test('a proposal: gone from the list, or its page says so; not loaded says nothing', () => {
        const f = need('proposalGone'), text = 'This proposal is no longer open for seconds. Nothing was signed.';
        assert.equal(f({ proposals: [{ index: 3 }], idx: 3, page: '' }), '');
        assert.equal(f({ proposals: [{ index: 3 }], idx: '3', page: '' }), '');
        assert.equal(f({ proposals: [{ index: 4 }], idx: 3, page: '' }), text);
        assert.equal(f({ proposals: [{ index: 3 }], idx: 3, page: 'closed' }), text);
        assert.equal(f({ proposals: null, idx: 3, page: '' }), '');
    });
});

// ── the functions of script.js ──

const openTabs = [];
function world({ dem = true } = {}) {
    const ext = fakeExtension('polkadot-js', [{ address: addr(1, 42), name: 'One' }, { address: addr(2, 42), name: 'Two' }]);
    const tab = openTab(makeProfile({ extensions: [ext] }), { path: '/wallet/' + A });
    openTabs.push(tab);
    const win = new Window({ url: 'https://explorer.test/', settings }), doc = win.document;
    doc.body.innerHTML = BODY + '<div id="list"></div><div id="wallet-proxy-list"></div>';
    const w = { tab, win, doc, built: [], submits: [], signs: [], sends: 0, notices: [], cards: [], proxies: [{ delegate: B, proxyType: 'Staking', delay: 0 }],
        council: { collectivePallet: 'council', members: [{ address: A }, { address: B }], motions: [{ hash: HASH, index: 4, method: 'x' }] }, live: null,
        dem: dem ? { publicProposals: [{ index: 3, seconds: 1, deposit: 100 }] } : null };
    const builder = (name) => (...args) => { w.built.push([name, ...args]); return { method: { toHex: () => '0x00' }, signAsync: () => new Promise((resolve, reject) => { w.signs.push({ resolve, reject }); }) }; };
    const api = { registry: {}, on() {}, off() {}, runtimeVersion: { specName: 'x', specVersion: '394' }, rpc: { chain: { getHeader: async () => ({ number: { toNumber: () => 9 } }) } },
        tx: { identity: { clearIdentity: builder('identity.clearIdentity') }, council: { vote: builder('council.vote'), close: builder('council.close') },
            democracy: { second: Object.assign(builder('democracy.second'), { meta: { args: [1] } }) }, proxy: { removeProxy: builder('proxy.removeProxy') } } };
    const view = { key: 'council', label: 'Council', getData: () => w.council };
    Object.assign(tab.ctx, {
        ...closeControl, document: doc, MutationObserver: win.MutationObserver, closeSigningModals, fanStage, buildSecondTx, overlayLiveMotions, overlayLiveMembers, stakingFormatPDEX: pdex,
        globalApi: api, liveRuntimeError: () => null, ...capabilityTestContext, isMobileDevice: () => false, trackSignedTx, WALLET_CHANGED_STALE,
        multisigStore: { find: () => null }, multisigUI: { review: async () => {} }, alert: (m) => w.notices.push('alert: ' + m),
        showTxStatus: (a, st, ev, err, ex) => { const m = buildTxModel(a, st, ev, err, ex); w.cards.push(m); return m; }, showTxNotice: (m) => w.notices.push(m),
        postAction: createPostAction({ effects: effectsFor, known: createKnownResults({ storage: null }) }),
        govDetailPage: createGovDetailPage({ root: () => null }), motionStage: () => () => {}, requireWallet: () => true,
        collectiveView: () => view, liveMotions: () => w.live,
        democracyView: { stage: () => () => {}, data: () => w.dem, restart() {}, stop() {} }, stopCouncilPolling() {}, releasePageCharts() {}, leavePayoutModal() {}, legacyGovRedirect: () => null,
        pageScope: createRouteScope(), history: win.history, openReferendumVoteModal() {}, closeReferendumVoteModal() {}, submitSetIdentity() {},
        fetchApiJson: async () => ({ proxies: w.proxies, deposit: '1' }), chainDelegate: (d) => d, ss58PrefixOf: () => 88, renderApiError() {},
        walletSections: createWalletSections({ doc, post: { subscribe: () => () => {} }, known: { list: () => [] }, data: () => null, setData() {}, same: (a, b) => a === b,
            fmt: { pdex: String, number: String, esc: escapeHtml, short: (a) => a.slice(0, 6) + '...' + a.slice(-4), duration: String } })
    });
    const run = (code) => vm.runInContext(code, tab.ctx);
    run('var routeGeneration = 0, pendingReferendumVote = null;');
    const q = questionWorld({ doc, page: () => run('routeGeneration'), wallet: () => run('walletSession').revision(), notice: (m) => w.notices.push(m) });
    Object.assign(tab.ctx, q.names);
    w.asks = [];
    tab.ctx.askToSign = Object.assign((question, o) => { w.asks.push({ question, o }); return q.ask(question, o); }, { close: () => q.ask.close() });
    const route = bodyOf(SCRIPT, 'routeTo'), cut = route.indexOf('let mainTarget = target;');
    assert.ok(cut > 0, 'the start of routeTo changed');
    const wireVotes = SCRIPT.slice(SCRIPT.indexOf('(function wireReferendumVoteModal()'), SCRIPT.indexOf('// Second a public proposal: the Public Proposals tab'));
    run([...['submitSignedTx', 'submitClearIdentity', 'showIdentityError', 'hideIdentityError', 'wireIdentityModalHandlers', 'councilMotionVote', 'councilMotionClose', 'motionOver', 'wireMotionActionButtons',
        'secondPublicProposal', 'renderProxyList'].filter((n) => SCRIPT.includes(`function ${n}(`)).map(lift), route.slice(0, cut) + ' }', wireVotes, 'wireIdentityModalHandlers();',
    'globalThis.__submit = submitSignedTx; globalThis.__seen = () => {}; submitSignedTx = (o) => { __seen(o); return __submit(o); };'].join('\n'));
    tab.ctx.__seen = (o) => w.submits.push(o);
    run('selectWallet')(A, 'polkadot-js');
    tab.ctx.currentWalletData = { address: A, identity: 'Someone' };   // a wallet change drops it, as on the page
    w.revision = () => run('walletSession').revision();
    w.motions = () => {
        doc.getElementById('list').innerHTML = `<button class="motion-aye-btn" data-hash="${HASH}" data-index="4"></button><button class="motion-nay-btn" data-hash="${HASH}" data-index="4"></button><button class="motion-close-btn" data-hash="${HASH}" data-index="4"></button>`;
        run('wireMotionActionButtons')(doc.getElementById('list'), view);
    };
    // The cell of the Public Proposals tab itself.
    const cells = democracyCells({ pdex, num: String, esc: escapeHtml, pending: () => null, myVote: () => null });
    w.proposals = () => { doc.getElementById('list').innerHTML = cells.cell('prop', w.dem ? w.dem.publicProposals[0] : { index: 3, seconds: 1 }, 'action'); };
    const errorIn = () => doc.getElementById('identity-modal-error');
    return Object.assign(w, { q, run, notes: () => w.notices.splice(0), identityError: () => (errorIn() ? errorIn().textContent : ''),
        modal: doc.getElementById('identity-modal'), switchTo: (a) => run('selectWallet')(a, 'polkadot-js'), leave: () => run('routeTo')('blocks'),
        press: async (sel) => { const b = doc.querySelector(sel); b.focus(); b.click(); await flush(); return b; },
        yes: async () => { const was = q.yes(); await flush(); return was; }, no: async () => { const was = q.no(); await flush(); return was; },
        over: async () => { for (const s of w.signs) s.reject(new Error('Cancelled')); await flush(); } });
}

const showIdentity = (w) => { w.modal.style.display = 'flex'; };
const ACTIONS = {
    'Clear identity': { open: showIdentity, button: '#clear-identity-tx-btn', title: 'Clear your identity?', built: ['identity.clearIdentity'] },
    'Vote Aye': { open: (w) => w.motions(), button: '.motion-aye-btn', title: 'Vote Aye on council motion #4?', built: ['council.vote', HASH, 4, true], other: '.motion-nay-btn' },
    'Vote Nay': { open: (w) => w.motions(), button: '.motion-nay-btn', title: 'Vote Nay on council motion #4?', built: ['council.vote', HASH, 4, false], other: '.motion-close-btn' },
    'Close motion': { open: (w) => w.motions(), button: '.motion-close-btn', title: 'Close council motion #4?', built: ['council.close', HASH, 4], other: '.motion-aye-btn' },
    Second: { open: (w) => w.proposals(), button: '.democracy-second-btn', title: 'Second public proposal #3?', built: ['democracy.second', 3] },
    'Remove proxy': { open: async (w) => { await w.run('renderProxyList')(A, true); }, button: '.proxy-remove-btn', title: 'Remove Staking proxy?', built: ['proxy.removeProxy', B, 'Staking', 0] }
};
async function asked(name, opts) {
    const a = ACTIONS[name], w = world(opts);
    await a.open(w); await flush(); w.notes();
    const opener = await w.press(a.button);
    assert.deepEqual(w.q.asked, [], 'the browser was asked');
    assert.equal(w.q.title(), a.title);
    assert.equal(w.q.button('confirm').textContent, name);
    assert.equal(closeControl.anyDialogHeld(), false, 'nothing is being signed yet: the page may be left');
    return Object.assign(w, { a, opener });
}
const nothing = (w, notes = []) => { assert.deepEqual([w.submits.length, w.built.length, w.signs.length], [0, 0, 0]); assert.deepEqual(w.notes(), notes); assert.deepEqual(w.cards, []); assert.equal(w.q.count(), 0); assert.equal(closeControl.anyDialogHeld(), false, 'a hold was left behind'); };

describe('the five actions', () => {
    beforeEach(() => { mock.timers.enable({ apis: ['setTimeout'] }); });
    afterEach(() => { mock.timers.reset(); while (openTabs.length) { try { openTabs.pop().close(); } catch (e) { /* closed */ } } });

    for (const name of Object.keys(ACTIONS)) describe(name, () => {
        test('Cancel, Escape and a click beside it sign nothing, say nothing, leave the button free and give the focus back', async () => {
            for (const end of ['cancel', 'escape', 'beside']) {
                const w = await asked(name);
                if (end === 'cancel') w.q.no();
                else if (end === 'escape') w.q.button('cancel').dispatchEvent(new w.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
                else w.q.box().parentElement.click();
                await flush();
                nothing(w);
                assert.equal(w.identityError(), '');
                assert.deepEqual([w.opener.disabled, w.opener.getAttribute('aria-busy')], [false, null]);
                assert.equal(w.doc.activeElement, w.opener, end);
                await w.press(w.a.button);
                assert.equal(w.q.title(), w.a.title, 'it can be asked again');
                await w.no();
            }
        });
        test('Yes signs once, with the wallet and the revision from before the question', async () => {
            const w = await asked(name), rev = w.revision();
            assert.equal(w.submits.length, 0, 'signed before the answer');
            await w.yes();
            assert.deepEqual([w.submits.length, w.signs.length, w.submits[0].expectedWallet, w.submits[0].expectedRevision], [1, 1, A, rev]);
            assert.deepEqual(w.built.map((b) => b.slice(0, w.a.built.length)), [w.a.built]);
            assert.equal(closeControl.anyDialogHeld(), name === 'Clear identity' || name === 'Remove proxy' ? false : true, 'held by the call itself, as before');
            await w.over();
            assert.equal(closeControl.anyDialogHeld(), false);
        });
        test('the wallet goes A to B to A while it is open: it closes, nothing is signed, and the reason is said', async () => {
            const w = await asked(name);
            w.switchTo(B); w.switchTo(A);
            assert.equal(w.q.count(), 0, 'still open for another wallet session');
            assert.equal(await w.yes(), false);
            assert.ok(w.notes().includes(WALLET_CHANGED_STALE), 'the change is not said');
            if (name === 'Clear identity') assert.equal(w.identityError(), WALLET_CHANGED_STALE);
            nothing(w);
        });
        // As from another tab or the wallet itself: the page stays, so no change of the page closes the question.
        test('the wallet is disconnected and the page stays: the question closes and the reason is said', async () => {
            const w = await asked(name), page = w.run('routeGeneration');
            w.run('walletSession').disconnect(); await flush();
            assert.equal(w.run('routeGeneration'), page, 'the page was left: this test needs one that stays');
            assert.equal(w.q.count(), 0, 'still open for a wallet that is gone');
            assert.ok(w.notes().includes(WALLET_CHANGED_STALE), 'the change is not said');
            nothing(w);
        });
        test('if nothing had closed it, submitSignedTx still refuses', async () => {
            const w = world(), a = ACTIONS[name];
            // The question answers Yes whatever happens: only the wallet and the revision taken before it are left as a guard.
            let answer; w.tab.ctx.askToSign = Object.assign(() => new Promise((r) => { answer = r; }), { close() {} });
            await a.open(w); await flush(); await w.press(a.button);
            assert.ok(answer, 'the question was not asked');
            w.tab.ctx.closeSigningModals = () => [];   // nor its dialog, which would end the attempt (#293)
            w.switchTo(B); w.switchTo(A); w.notes();
            answer(true); await flush();
            assert.deepEqual([w.submits.length, w.signs.length], [1, 0]);
            assert.match(w.cards.map((c) => c.text).join() + w.identityError(), /out of date because your wallet changed/);
            await w.over();
        });
        test('a double click and a click on another button: one question, and one transaction at most', async () => {
            const w = await asked(name);
            w.opener.click(); if (w.a.other) w.doc.querySelector(w.a.other).click(); w.opener.click(); await flush();
            assert.deepEqual([w.q.count(), w.q.title(), closeControl.anyDialogHeld()], [1, w.a.title, false]);
            await w.yes();
            assert.deepEqual([w.submits.length, w.signs.length, w.q.count()], [1, 1, 0]);
            assert.deepEqual(w.built[0].slice(0, w.a.built.length), w.a.built);
            await w.over();
        });
        test('the page is left while it is open: it goes, nothing is signed, no hold stays, and the next attempt works', async () => {
            const w = await asked(name);
            w.leave();
            assert.equal(w.q.count(), 0, 'the question is on the next page');
            if (name === 'Clear identity') assert.equal(w.modal.style.display, 'none', 'its dialog is on the next page');
            await flush();
            nothing(w);
            await w.a.open(w); await flush(); await w.press(w.a.button);
            assert.equal(w.q.title(), w.a.title);
            await w.yes();
            assert.equal(w.signs.length, 1);
            await w.over();
        });
        test('script.js has no browser confirm() left in it', () => {
            const fn = { 'Clear identity': 'submitClearIdentity', 'Vote Aye': 'councilMotionVote', 'Vote Nay': 'councilMotionVote', 'Close motion': 'councilMotionClose', Second: 'secondPublicProposal', 'Remove proxy': 'renderProxyList' }[name];
            const src = stripComments(bodyOf(SCRIPT, fn));
            assert.doesNotMatch(src, /\bconfirm\(/, fn);
            assert.match(src, /await askToSign\(/, fn);
        });
    });

    test('Escape over the identity dialog closes only the question; the dialog and what was typed stay', async () => {
        const w = await asked('Clear identity');
        const field = w.modal.querySelector('input'); field.value = 'typed';
        let page = 0; w.doc.addEventListener('keydown', (e) => { if (e.key === 'Escape') page++; });
        w.q.box().dispatchEvent(new w.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await flush();
        assert.deepEqual([w.q.count(), w.modal.style.display, field.value, page], [0, 'flex', 'typed', 0]);
    });
    test('the identity dialog is held again from Yes on: it stays while the wallet is asked', async () => {
        const w = await asked('Clear identity');
        const enable = w.tab.profile.extensions[0].provider; let go; const real = enable.enable;
        enable.enable = async () => { await new Promise((r) => { go = r; }); return real(); };
        await w.yes();
        assert.equal(closeControl.anyDialogHeld(), true);
        w.leave(); assert.equal(w.modal.style.display, 'flex');
        go(); await flush(); await w.over();
        assert.equal(closeControl.anyDialogHeld(), false);
    });

    // ── gone meanwhile ──
    const CLOSED = 'This motion is no longer open. Nothing was signed.', SEAT = 'Your wallet no longer holds a seat. Nothing was signed.';
    for (const name of ['Vote Aye', 'Close motion']) test(`${name}: the motion closed, got another number, or the seat was lost while it was open`, async () => {
        for (const [change, said] of [
            [(w) => { w.council = { ...w.council, motions: [] }; }, CLOSED],
            [(w) => { w.live = { hashes: [OTHER_HASH], votings: { [OTHER_HASH]: { index: 9 } } }; }, CLOSED],
            [(w) => { w.council = { ...w.council, motions: [{ hash: HASH, index: 5 }] }; }, CLOSED],
            [(w) => { w.council = { ...w.council, members: [{ address: B }] }; }, SEAT],
            [(w) => { w.live = { hashes: [HASH], votings: {}, members: [B, C] }; }, SEAT]
        ]) {
            const w = await asked(name);
            change(w); await w.yes();
            nothing(w, [said]);
        }
    });
    test('more votes, or data that is not there any more, stop nothing', async () => {
        for (const change of [(w) => { w.council = { ...w.council, motions: [{ hash: HASH, index: 4, ayes: [B, C] }] }; }, (w) => { w.council = null; }]) {
            const w = await asked('Vote Nay');
            change(w); await w.yes();
            assert.deepEqual([w.signs.length, w.notes()], [1, []]);
            await w.over();
        }
    });
    test('Second: the proposal left the queue while it was open', async () => {
        const w = await asked('Second');
        w.dem = { publicProposals: [] }; await w.yes();
        nothing(w, ['This proposal is no longer open for seconds. Nothing was signed.']);
    });
    test('Second: a list that is not loaded, or never had it, stops nothing; the amount only when the row has one', async () => {
        const w = await asked('Second');
        assert.equal(w.q.lines()[0], 'This reserves 100.0000 PDEX from your account, the same deposit as the proposer.');
        w.dem = null; await w.yes();
        assert.equal(w.signs.length, 1); await w.over();
        const x = await asked('Second', { dem: false });
        assert.equal(x.q.lines()[0], 'This reserves a deposit equal to the proposer\'s.');
        await x.yes(); assert.equal(x.signs.length, 1); await x.over();
    });
    test('a proxy removed while it was open; the same delegate at another delay is another row', async () => {
        const w = await asked('Remove proxy');
        w.proxies = [{ delegate: B, proxyType: 'Staking', delay: 600 }];
        await w.run('renderProxyList')(A, true); await w.yes();
        nothing(w, ['This proxy is already removed. Nothing was signed.']);
        await w.press('.proxy-remove-btn');
        assert.equal(w.q.lines()[1], 'This is the entry with a delay of 600 blocks.');
        w.proxies = []; await w.run('renderProxyList')(A, true); await w.yes();
        nothing(w, ['This proxy is already removed. Nothing was signed.']);
    });
    test('the proxy list could not be read meanwhile: that stops nothing', async () => {
        const w = await asked('Remove proxy');
        w.doc.getElementById('wallet-proxy-list').innerHTML = '<div class="api-error">Could not load this.</div>';
        await w.yes();
        assert.deepEqual([w.signs.length, w.notes()], [1, []]);
        await w.over();
    });
    test('the list was drawn again while it was open: Cancel gives the focus to the new button, Yes makes the new button busy', async () => {
        for (const end of ['no', 'yes']) {
            const w = await asked('Remove proxy');
            w.proxies = [{ delegate: C, proxyType: 'Any', delay: 0 }, ...w.proxies];
            await w.run('renderProxyList')(A, true);
            const fresh = w.doc.querySelector(`.proxy-remove-btn[data-delegate="${B}"]`);
            assert.notEqual(fresh, w.opener);
            await w[end]();
            if (end === 'no') assert.equal(w.doc.activeElement, fresh);
            else { assert.equal(fresh.getAttribute('aria-busy'), 'true'); assert.deepEqual(w.built[0], ACTIONS['Remove proxy'].built); await w.over(); }
        }
    });
    test('the motion cards were drawn again while it was open: Cancel gives the focus to the new button', async () => {
        const w = await asked('Vote Nay');
        w.motions(); await w.no();
        assert.equal(w.doc.activeElement, w.doc.querySelector('.motion-nay-btn'));
        assert.notEqual(w.doc.activeElement, w.opener);
    });
    test('an index or a seat that is not good is refused before any question', async () => {
        const w = world();
        for (const bad of [null, 'null', '', undefined, 'x', '-1']) for (const f of ['councilMotionVote', 'councilMotionClose']) {
            await w.run(f)(HASH, bad, ...(f === 'councilMotionVote' ? [true] : []));
            assert.equal(w.q.count(), 0, `${f} ${bad}`);
            assert.match(w.notes().join(), /no on-chain vote index/);
        }
        await w.run('secondPublicProposal')('', 1); assert.equal(w.q.count(), 0); assert.match(w.notes().join(), /Invalid proposal index/);
        w.council = { ...w.council, members: [{ address: B }] };
        await w.run('councilMotionVote')(HASH, '4', true); await w.run('councilMotionClose')(HASH, '4');
        assert.equal(w.q.count(), 0); assert.match(w.notes().join(), /does not hold a seat.*does not hold a seat/s);
        nothing(w);
    });
});

// ── the holds ──

describe('the hold of a click', () => {
    test('it can be let go and taken again, and its end is still the end', () => {
        const modal = {}, h = closeControl.holdDialog(modal), other = closeControl.holdDialog({});
        assert.equal(typeof h.take, 'function', 'a hold cannot be taken again');
        other.end(); h.end(); assert.equal(closeControl.anyDialogHeld(), false);
        h.take(); h.take(); assert.equal(closeControl.anyDialogHeld(), true);
        h.end(); assert.equal(closeControl.anyDialogHeld(), false);
    });
    test('attempt() hands its hold to the action; taken again it still ends with the first stage of a call that never returns', async () => {
        const page = createGovDetailPage({ root: () => null });
        let got; page.attempt('prop:1', (h) => { got = h; return new Promise(() => {}); });
        assert.ok(got && got.take, 'the action does not get the hold');
        const stage = page.stage('prop:1', 'second');
        got.end(); assert.equal(closeControl.anyDialogHeld(), false);
        // Another call on the same item reports meanwhile: that ends the holds of the clicks it knows.
        page.stage('prop:1', 'second')('failed');
        got.take(); assert.equal(closeControl.anyDialogHeld(), true);
        stage('signing'); stage('waiting');
        assert.equal(closeControl.anyDialogHeld(), false);
    });
});

// ── on the real page: Back, Previous and Next on the page of an item ──

describe('on the page of an item', () => {
    const BOX = '#governance-details-content', step = (k) => ({ click: `${BOX} [data-pager-step="${k}"]` }), wait = (ms) => ({ js: '"~"', wait: ms });
    const seed = { pdex_wallet_address: ACCOUNT, pdex_wallet_source: 'polkadot-js' };
    const body = { js: `(Object.defineProperty(document, 'body', { value: document.querySelector('.app-container').parentElement, configurable: true }), '~')` };
    const native = { js: `(window.confirm = globalThis.confirm = () => { window.__native = 1; return false; }, '~')` };
    const link = (to) => ({ js: `(() => { const a = document.createElement('a'); a.href = '${to}'; document.querySelector('.app-container').append(a); a.click(); a.remove(); return '~'; })()` });
    // [the question, where, the live line of the pager, how many cards and notices, what holds the focus, was the browser asked]
    const SEEN = { js: `[document.querySelector('[role="alertdialog"] h2')?.textContent ?? null, location.pathname, document.querySelector('${BOX} .ui-pager-live')?.textContent ?? null, document.querySelectorAll('.tx-card-slot').length, document.activeElement?.getAttribute('data-gd-act') ?? null, window.__native ?? 0]` };
    const press = (act) => [{ focus: `[data-gd-act="${act}"]` }, { click: `[data-gd-act="${act}"]` }];
    const motion = (i) => ({ kind: 'motion', collective: 'council', id: String(i), hash: '0x' + String(i).padStart(64, '0'), index: i, title: `Council motion #${i}`, status: 'proposed', ayes: 0, nays: 0, threshold: 2, seats: 3, ayeVoters: [], nayVoters: [], members: [{ address: ACCOUNT, name: 'Me' }], endBlock: 900, currentBlock: 100, timeline: [], thread: null });
    const prop = (i) => ({ kind: 'proposal', id: i, index: i, title: `Public Proposal #${i}`, status: 'Queued', seconds: 1, deposit: 10 * i, proposer: { address: ACCOUNT }, currentBlock: 100, timeline: [], thread: null });
    const ids = [9, 8, 7], council = { members: [{ address: ACCOUNT, name: 'Me' }], runnersUp: [], candidates: [], motions: ids.map((i) => ({ index: i, hash: motion(i).hash, section: 'system', method: 'remark', threshold: 2, ayes: [], nays: [], end: 900, args: [] })), motionHistory: [], desiredMembers: 3, termDuration: 100, blocksRemaining: 50, pallet: 'elections', collectivePallet: 'council', currentBlock: 100 };
    const api = { ...Object.fromEntries(ids.flatMap((i) => [[`/api/council/motion/${i}`, motion(i)], [`/api/democracy/proposal/${i}`, prop(i)]])), '/api/council': { __seq: Array.from({ length: 9 }, () => ({ ...council })) },   // a fresh read is a new object
         '/api/technical-committee': { ...council, motions: [] },
        '/api/democracy': { referenda: [], publicProposals: ids.map((index) => ({ index, proposer: ACCOUNT, deposit: 10 * index, seconds: 1 })), referendumCount: 1, publicPropCount: 10, status: 'Synced', currentBlock: 100, launchPeriod: 50 } };
    const run = async (path, steps) => { const r = await runPage({ path, seed, api, steps: [body, native, ...steps] }); assert.deepEqual(r.errors, []); return r.dumps.filter((d) => d !== '~'); };
    for (const [kind, path, act, title] of [['motion', 'council/motion/', 'aye', (i) => `Vote Aye on council motion #${i}?`], ['proposal', 'democracy/proposal/', 'second', (i) => `Second public proposal #${i}?`]]) {
        test(`${kind}: Next, Previous and Back leave with the question open; it goes, nothing is said, and the next attempt works`, async () => {
            const d = await run(path + 8, [...press(act), wait(200), SEEN, step('next'), SEEN, ...press(act), wait(200), SEEN, step('prev'), SEEN,
                link('/' + path + 7), ...press(act), wait(200), SEEN, { back: true }, wait(100), SEEN, ...press(act), wait(200), SEEN, { click: '[data-confirm="cancel"]' }, SEEN, step('next'), SEEN]);
            const at = (i) => '/' + path + i;
            const [open8, next, open9, prev, open7, back, again, cancelled, free] = d;
            assert.deepEqual([open8, open9, open7, again].map((x) => [x[0], x[1]]), [[title(8), at(8)], [title(9), at(9)], [title(7), at(7)], [title(8), at(8)]]);
            assert.deepEqual([next, prev, back].map((x) => [x[0], x[1]]), [[null, at(9)], [null, at(8)], [null, at(8)]]);
            assert.deepEqual([cancelled[0], cancelled[1], cancelled[4]], [null, at(8), act], 'the focus is not back on the button');
            assert.equal(free[1], at(9), 'a hold was left behind');
            for (const x of d) { assert.doesNotMatch(x[2] || '', /Finish signing/); assert.deepEqual([x[3], x[5]], [0, 0]); }
        });
    }
    test('the deposit of the page is in the question', async () => {
        const [line] = await run('democracy/proposal/8', [...press('second'), { js: `document.querySelector('[role="alertdialog"] p')?.textContent ?? null` }]);
        assert.equal(line, 'This reserves 80.0000 PDEX from your account, the same deposit as the proposer.');
    });
});

describe('the call that is estimated is the call that is signed', () => {
    let real;
    before(async () => {
        const fx = loadFixture('metadata-mainnet-394.json');
        const m = mockProvider({ metadataHex: fx.metadata, specVersion: fx.specVersion, specName: fx.specName, transactionVersion: fx.transactionVersion });
        real = await ApiPromise.create({ provider: m.provider, noInitWarn: true });
    });
    after(() => real && real.disconnect());
    for (const name of Object.keys(ACTIONS)) test(`${name}: the same bytes and the same payer`, async () => {
        const w = await asked(name);
        try {   // a failure ends its own case only: the page is closed in any case
            const { o } = w.asks[0];
            assert.equal(typeof o.fee, 'function', 'no fee is asked for');
            assert.equal(o.payer, A);
            await w.yes();
            const signed = await w.submits[0].buildTx(real), estimated = await o.fee(real);
            assert.equal(estimated.method.toHex(), signed.method.toHex());
            assert.equal(w.submits[0].expectedWallet, A);
        } finally { await w.over(); w.tab.close(); }
    });
});

describe('what the close question says for sure comes from the live chain read only', () => {
    beforeEach(() => { mock.timers.enable({ apis: ['setTimeout'] }); });
    afterEach(() => { mock.timers.reset(); while (openTabs.length) { try { openTabs.pop().close(); } catch (e) { /* closed */ } } });
    const words = async (live, motion = {}) => {
        const w = world(), old = w.council;
        w.council = { ...old, members: [{ address: A, isPrime: true }, { address: B, isPrime: false }, { address: C, isPrime: false }], currentBlock: 200,
            motions: [{ ...old.motions[0], threshold: 2, end: 100, ayes: [], nays: [], ...motion }] };
        w.live = live;
        await w.motions(); await w.press('.motion-close-btn');
        const lines = w.asks[0].question.lines;
        await w.no();
        return lines.slice(1).join(' ');
    };
    const feed = (vote, over = {}) => ({ pallet: 'council', hashes: [HASH], stubs: {}, members: [A, B, C], prime: null, votings: { [HASH]: { index: 4, threshold: 2, end: 100, ayes: [], nays: [], ...vote } }, ...over });
    const BOTH = /^If it passed, .* If it did not pass/;
    test('the snapshot of the server never decides, nor a feed that has not read this motion or the seats', async () => {
        for (const motion of [{ ayes: [A, B] }, { nays: [A, B] }, { ayes: [A] }, {}]) assert.match(await words(null, motion), BOTH);
        assert.match(await words(feed({}, { votings: {} }), { ayes: [A, B] }), BOTH);
        assert.match(await words(feed({ ayes: [A, B] }, { members: undefined })), BOTH);
    });
    test('the live votes decide, over an older snapshot', async () => {
        assert.match(await words(feed({ ayes: [A, B] }), { nays: [A, B] }), /^It passed\./);
        assert.match(await words(feed({ nays: [A, B] }), { ayes: [A, B] }), /^It did not pass\./);
    });
    test('after the end the live prime member counts, not the one of the snapshot; not read yet: not sure', async () => {
        assert.match(await words(feed({ ayes: [B] }, { prime: B })), /^It passed\./);
        assert.match(await words(feed({ ayes: [A] }, { prime: B })), /^It did not pass\./);
        assert.match(await words(feed({ ayes: [A] }, { prime: undefined })), BOTH);
    });
});

test('script.js grows by calls only', () => assert.ok(SCRIPT.split('\n').length <= 14330));
