// The Stake again dialog (issue #338, lib/restake-view.js) on index.html's own markup: what each state shows, which button
// can sign, and what a press signs. The close wiring, the one signing attempt per dialog and script.js's own open and submit
// functions are the real ones (test/helpers/restake-world.js); the chain and the wallet are fakes.
import { test, describe, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { INDEX_HTML } from './helpers/head-page.js';
import { readRepo, bodyOf } from './helpers/source.js';
import { RESTAKE_COPY, restakeCopy, createUnknownResults } from '../lib/restake.js';
import { stakeCopy, STAKE_NOT_LOADED, LEDGER_UNSETTLED } from '../lib/stake-plan.js';
import { CHECK_LATE_TEXT, ACCOUNT_CHANGED_TEXT } from '../lib/sign-wait.js';
import { switchDialog } from '../lib/close-control.js';
import { PAGE_DIALOG_IDS } from '../lib/close-control.js';
import { SIGNING_MODAL_IDS } from '../lib/wallet-aware.js';
import { startInputActionsObserver } from '../lib/input-actions.js';
import { HELP_TOPICS } from '../lib/help-topics.js';
import { closedWhileSending, declined, openEnds, refusedByNode } from './helpers/multisig-review-dom.js';
import { PDEX, ME, CONTROLLER, STASH, V1, V2, V3, CHUNKS, dialogWorld, closeWorlds, defer, flush, text } from './helpers/restake-world.js';

const SCRIPT = readRepo('script.js', import.meta.url);
const SIGN = 'submit-restake-tx-btn', BARE = 'restake-bare-btn', BACK = 'restake-back-btn', PICK = 'restake-pick-btn';
const T = (id, p) => restakeCopy(id, p);
const canSign = (w) => w.shown(SIGN) && !w.el(SIGN).disabled;
const isOpen = (w) => w.root.style.display !== 'none';
const opened = async (o, how) => { const w = await dialogWorld(o); await w.open(how); return w; };
const ready = async (o, amount = '350') => { const w = await opened(o); w.type(amount); return w; };
after(closeWorlds); afterEach(closeWorlds);

describe('what the dialog shows', () => {
    test('several amounts, a part typed: each amount, what is left, the wait, the validators, the fee and one pink button', async () => {
        const w = await opened();
        assert.equal(w.say('restake-active'), '1,000 PDEX');
        assert.equal(w.say('restake-unstaking'), '500 PDEX (2 amounts)');
        assert.equal(w.say('restake-ready'), '200 PDEX');
        assert.equal(canSign(w), false);
        assert.equal(w.say('restake-amount-hint'), '', 'nothing typed is no error yet');
        assert.deepEqual([...w.root.querySelectorAll('[data-restake-chunk]')].map(x => text(x.querySelector('[data-restake-result]'))), [T('RS-14c'), T('RS-14c')]);
        w.type('350');
        const rows = [...w.root.querySelectorAll('[data-restake-chunk]')];
        assert.deepEqual(rows.map(x => text(x.querySelector('[data-restake-result]'))), [T('RS-14a'), T('RS-14b', { back: 50, stays: 150 })]);
        assert.match(text(rows[0]), /^300 PDEX\D+ready in about 27 days/i);
        const all = text(w.root);
        for (const line of [T('RS-15'), T('RS-16', { staked: '1,350', unstaking: 150 }), T('RS-17'), T('RS-18', { wait: '28 days' }), T('RS-30', { n: 2 })]) assert.ok(all.includes(line), line);
        assert.equal(canSign(w), true);
        assert.equal(text(w.el(SIGN)), 'Sign and stake again');
        assert.equal(w.root.querySelectorAll('.validate-primary').length, 1);
        await flush();
        assert.match(w.say('restake-fee'), /Network fee: about 0\.0021 PDEX/);
        assert.equal(w.jobs.length, 0, 'opening and typing sign nothing');
    });
    test('the wait comes from the chain, and is said without a number when it cannot be read', async () => {
        const w = await ready({ chain: { bondingDuration: 7 } });
        assert.ok(text(w.root).includes(T('RS-18', { wait: '7 days' })));
        const x = await dialogWorld();
        delete x.api.consts.staking.bondingDuration;
        await x.open(); x.type('1');
        assert.ok(text(x.root).includes(T('RS-18b')));
    });
    test('one amount: no list; Max is all of it, exactly', async () => {
        const w = await opened({ chain: { chunks: [{ value: 123456789012345678901n, era: 520 }] } });
        await w.click('restake-max-btn');
        assert.equal(w.el('restake-amount-input').value, '123456789.012345678901');
        assert.equal(w.shown('restake-split'), false);
        assert.ok(!text(w.root).includes(T('RS-15')));
        assert.ok(text(w.root).includes(T('RS-16b', { staked: '123,457,789.012345678901' })));
        assert.equal(w.say('restake-unstaking'), '123,456,789.012345678901 PDEX (1 amount)');
        await w.sign();
        assert.deepEqual(w.jobs[0].tx.args, ['123456789012345678901']);
    });
    test('finished PDEX is taken only after the box is ticked, and then the wait is said', async () => {
        const w = await opened();
        assert.equal(w.el('restake-ready-input').checked, false);
        assert.ok(text(w.root).includes(T('RS-21', { ready: 200 })));
        await w.click('restake-max-btn');
        assert.equal(w.el('restake-amount-input').value, '500');
        assert.equal(w.root.querySelectorAll('[data-restake-chunk]').length, 2);
        assert.ok(!text(w.root).includes(T('RS-22', { wait: '28 days' })));
        w.tick(true);
        assert.ok(text(w.root).includes(T('RS-22', { wait: '28 days' })) && text(w.root).includes(T('RS-23', { ready: 200 })));
        await w.click('restake-max-btn');
        assert.equal(w.el('restake-amount-input').value, '700');
        assert.equal(w.root.querySelectorAll('[data-restake-chunk]').length, 3);
        w.tick(false);
        assert.equal(canSign(w), false, '700 is over the limit again');
        assert.equal(w.say('restake-amount-hint'), T('RS-62', { max: 500 }));
        const link = await opened({}, { ready: true });
        assert.equal(link.el('restake-ready-input').checked, true, 'opened from the finished row');
    });
    test('only finished amounts: the box is ticked and fixed, and Withdraw is named', async () => {
        const w = await opened({ chain: { era: 600 } });
        assert.deepEqual([w.el('restake-ready-input').checked, w.el('restake-ready-input').disabled], [true, true]);
        assert.ok(text(w.root).includes(T('RS-24')));
        w.type('700');
        assert.equal(canSign(w), true);
    });
    test('an amount that does not fit says so once, in the field too, with the fix', async () => {
        const w = await opened();
        for (const [v, id] of [['0', 'RS-60'], ['1.0000000000001', 'RS-61']]) {
            w.type(v);
            assert.equal(w.say('restake-amount-hint'), T(id));
            assert.equal(w.el('restake-amount-input').getAttribute('aria-invalid'), 'true');
            assert.deepEqual([canSign(w), w.shown('restake-amount-fix')], [false, false]);
        }
        w.type('501');
        assert.equal(w.say('restake-amount-fix'), T('RS-63', { max: 500 }));
        await w.click('restake-amount-fix');
        assert.equal(w.el('restake-amount-input').value, '500');
        assert.deepEqual([canSign(w), w.say('restake-amount-hint'), w.el('restake-amount-input').getAttribute('aria-invalid')], [true, '', null]);
        w.type('');
        assert.deepEqual([canSign(w), w.say('restake-amount-hint')], [false, T('RS-60')]);
    });
});

describe('not nominating', () => {
    const none = { chain: { targets: null, active: 0n } };
    test('it says why, and staking again without validators is asked first', async () => {
        const w = await ready(none);
        assert.ok(text(w.root).includes('No validators are chosen for this account. Staked PDEX earns nothing until you choose validators.'));
        assert.ok(text(w.root).includes(T('RS-31')));
        assert.ok(!text(w.root).includes(T('RS-17')), 'no word of rewards');
        assert.equal(w.shown(SIGN), false);
        assert.equal(text(w.el(BARE)), T('RS-52'));
        await w.click(BARE);
        assert.ok(text(w.root).includes(T('RS-32', { amount: 350 })));
        assert.ok(!text(w.root).includes(T('RS-31')));
        assert.equal(text(w.el(SIGN)), T('RS-53'));
        assert.equal(w.shown(BARE), false);
        await w.click(BACK);
        assert.deepEqual([w.shown(SIGN), w.shown(BARE), w.el('restake-amount-input').value], [false, true, '350']);
        w.type('');
        assert.equal(w.el(BARE).disabled, true);
        assert.equal(w.jobs.length, 0);
    });
    test('after it: the dialog stays, says that nothing is earned yet, and opens the Stake card', async () => {
        const w = await ready(none);
        await w.click(BARE); await w.sign();
        assert.deepEqual([w.jobs[0].tx.call, w.jobs[0].tx.args, w.jobs[0].o.action.params], ['staking.rebond', [String(350n * PDEX)], { first: false }]);
        await w.jobs[0].inBlock();
        assert.equal(isOpen(w), true);
        assert.ok(text(w.root).includes(T('RS-73', { amount: 350 })));
        assert.deepEqual([w.shown(SIGN), w.shown(BARE), w.shown('restake-form'), text(w.el(PICK))], [false, false, false, T('RS-74')]);
        await w.click(PICK);
        assert.deepEqual([w.staked, w.hiddenAtStake, w.questions.length], [1, true, 0]);
    });
    test('a press before the question about no validators was answered signs nothing', async () => {
        const w = await ready(none), reads = w.calls.length;
        assert.equal(w.shown(SIGN), false);
        w.el(SIGN).disabled = false; await w.sign();
        assert.deepEqual([w.jobs.length, w.calls.length], [0, reads]);
        await w.click(BARE); await w.click(BACK);
        w.el(SIGN).disabled = false; await w.sign();
        assert.equal(w.jobs.length, 0, 'also after Back');
    });
    test('the page\'s own Continue to validators: the dialog closes and the Stake card gets the amount', async () => {
        const w = await ready(none);
        await w.click('restake-continue-btn');
        assert.deepEqual([isOpen(w), w.staked, w.hiddenAtStake, w.jobs.length], [false, 1, true, 0]);
        assert.deepEqual([w.again.address, w.again.planck, w.again.read.stash], [ME, 350n * PDEX, ME]);
    });
    test('its block was replaced: the dialog no longer says that it is staked', async () => {
        const w = await ready(none);
        await w.click(BARE); await w.sign(); await w.jobs[0].inBlock();
        await w.jobs[0].stage('resent');
        assert.equal(isOpen(w), false);
    });
    test('a controller without a stash of its own: no validators from here, also not afterwards', async () => {
        const w = await ready({ account: CONTROLLER, connected: CONTROLLER, chain: { controller: CONTROLLER, stash: STASH, targets: null } });
        assert.ok(text(w.root).includes(T('RS-43')));
        assert.equal(w.shown('restake-continue-btn'), false);
        await w.click(BARE); await w.sign(); await w.jobs[0].inBlock();
        assert.deepEqual([w.shown(PICK), text(w.root).includes(T('RS-73', { amount: 350 }))], [false, true]);
        const n = await ready({ account: CONTROLLER, connected: CONTROLLER, chain: { controller: CONTROLLER, stash: STASH } });
        assert.equal(canSign(n), true, 'the amount alone is a controller call');
        assert.ok(!text(n.root).includes(T('RS-43')));
    });
    test('the hook of the next part: with onContinue the pink button hands over the amount and signs nothing', async () => {
        const got = [];
        const w = await ready({ ...none, onContinue: (x) => got.push(x) }, '60');
        const go = 'restake-continue-btn';
        assert.deepEqual([text(w.el(go)), w.el(go).disabled, w.shown(BARE)], [T('RS-51'), true, true]);
        assert.ok(text(w.root).includes(T('RS-35', { after: 60, min: 100 })));
        await w.click('restake-min-fix');
        assert.equal(w.el('restake-amount-input').value, '100');
        await w.click(go);
        assert.equal(got.length, 1);
        assert.deepEqual([got[0].address, got[0].planck, got[0].read.stash, w.jobs.length], [ME, 100n * PDEX, ME, 0]);
        const off = await ready({ ...none, onContinue: false });
        assert.equal(off.shown(go), false, 'without the hook the button is not there');
    });
});

describe('a multisig account', () => {
    const LATER = 'A multisig chooses validators in its own proposal, after this one has run.';
    const RUNS = 'This runs when the last signer approves. The network then takes the newest unstake first, up to this amount.';
    const none = { multisig: true, chain: { targets: null, active: 0n } };
    test('no Continue to validators, one line in its place, and the bare transaction stays', async () => {
        const w = await ready(none);
        assert.equal(w.shown('restake-continue-btn'), false);
        assert.equal(w.say('restake-continue'), LATER);
        assert.equal(w.shown('restake-continue'), true);
        await w.click(BARE);
        assert.equal(w.shown('restake-continue'), false);
        await w.sign();
        assert.deepEqual([w.jobs[0].tx.call, w.jobs[0].tx.args, w.staked], ['staking.rebond', ['350000000000000'], 0]);
    });
    test('below the minimum for validators it does not speak of them', async () => {
        const w = await ready(none, '60');
        assert.deepEqual([w.shown('restake-min-hint'), w.shown('restake-min-fix'), w.shown(BARE)], [false, false, true]);
    });
    test('above signing it says when it runs, in every state, and only for a multisig', async () => {
        const w = await ready(none);
        assert.deepEqual([w.shown('restake-multisig'), w.say('restake-multisig')], [true, RUNS]);
        await w.click(BARE);
        assert.equal(w.shown('restake-multisig'), true);
        assert.ok(w.el('restake-multisig').compareDocumentPosition(w.el(SIGN)) & 4, 'before the button');
        const n = await ready({ multisig: true }, '');
        assert.deepEqual([n.shown('restake-multisig'), n.say('restake-multisig'), n.say('restake-continue')], [true, RUNS, '']);
        const one = await ready();
        assert.deepEqual([one.shown('restake-multisig'), text(one.root).includes(RUNS)], [false, false]);
    });
});

describe('nothing can be signed', () => {
    for (const [name, o, line] of [
        ['a stash with a separate controller', { chain: { controller: CONTROLLER } }, () => T('RS-40', { short: CONTROLLER.slice(0, 6) })],
        ['a validator', { chain: { validating: 40 } }, () => T('RS-41')],
        ['validating that could not be read', { chain: { fail: 'validators' } }, () => STAKE_NOT_LOADED],
        ['another account connected', { connected: V3 }, () => T('RS-72')],
        ['no wallet', { connected: null }, () => T('RS-72')],
        ['nothing unstaking', { chain: { chunks: [] } }, () => T('RS-80b')],
        ['a bond the page could not settle', { data: { ledgerRead: LEDGER_UNSETTLED } }, () => STAKE_NOT_LOADED],
        ['a failed read', { chain: { fail: 'ledger' } }, () => T('RS-71')]
    ]) test(name, async () => {
        const w = await opened(o);
        assert.ok(text(w.root).includes(line()), text(w.root));
        assert.deepEqual([w.shown(SIGN), w.shown(BARE), w.shown('restake-form')], [false, false, false]);
        assert.ok(!/\b0 PDEX/.test(w.say('restake-status')), 'never a zero');
        w.el(SIGN).disabled = false; await w.sign();
        assert.equal(w.jobs.length, 0, 'a press that should not be possible signs nothing');
    });
    test('the validator line links to its page; a failed read can be tried again', async () => {
        const v = await opened({ chain: { validating: 40 } });
        const a = v.root.querySelector('#restake-status a');
        assert.deepEqual([a.getAttribute('href'), text(a)], ['/validate', T('RS-42')]);
        const w = await opened({ chain: { fail: 'ledger' } });
        w.chain.fail = null;
        await w.click('restake-retry');
        w.type('350');
        assert.equal(canSign(w), true);
    });
    test('loading; an answer after closing or for an older opening is not drawn; a read that never comes ends', async () => {
        const w = await dialogWorld({ chain: { wait: defer() } }), first = w.chain.wait;
        await w.open();
        assert.ok(text(w.root).includes(T('RS-70')));
        assert.equal(w.root.querySelector('[aria-busy="true"]') != null, true);
        assert.equal(w.shown('restake-form'), false);
        await w.click('close-restake-modal');
        w.chain.wait = null; w.chain.active = 5n * PDEX;
        await w.open();
        assert.equal(w.say('restake-active'), '5 PDEX');
        w.chain.active = 1000n * PDEX; first.resolve(); await flush();
        assert.equal(w.say('restake-active'), '5 PDEX', 'the late answer of the first opening stays out');
        const late = await dialogWorld({ chain: { wait: defer() } });
        late.checkMs = 20;
        await late.open(); await new Promise(r => setTimeout(r, 40));
        assert.ok(text(late.root).includes(T('RS-71')));
    });
    test('an own action the chain read has not reached: the shared line, then the figures by themselves', async () => {
        const w = await dialogWorld();
        w.tracked = { block: 905 };
        await w.open();
        assert.ok(text(w.root).includes(stakeCopy('SC-141', { n: 905 })));
        assert.equal(w.shown(SIGN), false);
        await w.poll();
        assert.equal(w.shown('restake-form'), false);
        w.chain.block = 905; w.chain.active = 1200n * PDEX;
        await w.poll();
        assert.equal(w.say('restake-active'), '1,200 PDEX');
        w.type('1');
        assert.equal(canSign(w), true);
    });
});

describe('the press', () => {
    test('it reads the chain again, signs one bare rebond of the shown amount, and closes', async () => {
        const w = await ready();
        const before = w.calls.filter(c => c === 'ledger').length;
        await w.sign();
        assert.equal(w.calls.filter(c => c === 'ledger').length, before + 1);
        assert.equal(w.jobs.length, 1);
        const { o, tx } = w.jobs[0];
        assert.deepEqual([tx.call, tx.args], ['staking.rebond', [String(350n * PDEX)]]);
        assert.deepEqual([o.action.key, o.action.params, o.label], ['staking.bondNominate', { amount: '350', first: false, eraText: '1 days' }, 'Stake again']);
        assert.deepEqual([o.expectedWallet, o.expectedRevision], [ME, 1]);
        await w.jobs[0].inBlock();
        assert.deepEqual([isOpen(w), w.questions.length], [false, 0]);
    });
    test('a second press while it runs signs nothing more; the form is held still', async () => {
        const w = await ready();
        w.signer = defer();
        await w.sign(); await w.sign();
        w.el(SIGN).disabled = false; await w.sign();
        assert.equal(w.jobs.length, 1);
        for (const id of ['restake-amount-input', 'restake-max-btn', 'restake-ready-input']) assert.equal(w.el(id).disabled, true, id);
        w.signer.resolve(); await flush();
        await w.jobs[0].fail({ stage: 'cancelled', key: 'wallet.Cancelled', text: 'Cancelled.' });
        for (const id of ['restake-amount-input', 'restake-max-btn', 'restake-ready-input']) assert.equal(w.el(id).disabled, false, id);
    });
    for (const [name, change, id, after] of [
        ['the stake', (c) => { c.active = 900n * PDEX; }, 'RS-90', (w) => assert.equal(w.say('restake-active'), '900 PDEX')],
        ['a new unstake', (c) => { c.chunks = [...c.chunks, { value: 10n * PDEX, era: 528 }]; }, 'RS-90', (w) => assert.equal(w.say('restake-unstaking'), '510 PDEX (3 amounts)')],
        ['the controller', (c) => { c.controller = CONTROLLER; }, 'RS-90', (w) => assert.equal(w.shown(SIGN), false)],
        ['an amount that finished', (c) => { c.era = 512; }, 'RS-91', (w) => { assert.equal(w.say('restake-ready'), '400 PDEX'); assert.equal(canSign(w), false, '350 is over the new limit of 300'); }],
        ['the validators, now others', (c) => { c.targets = [V1, V3]; }, 'RS-92', (w) => assert.equal(canSign(w), true)],
        ['the validators, now none', (c) => { c.targets = null; }, 'RS-92', (w) => { assert.equal(w.shown(SIGN), false); assert.equal(w.shown(BARE), true); }],
        ['validating', (c) => { c.validating = 40; }, 'RS-93', (w) => assert.equal(w.shown(SIGN), false)]
    ]) test(`changed since it opened: ${name}: nothing is signed, the new figures are drawn and it is said`, async () => {
        const w = await ready();
        change(w.chain);
        await w.sign();
        assert.equal(w.jobs.length, 0);
        assert.equal(w.say('restake-modal-error'), T(id));
        assert.equal(w.el('restake-modal-error').getAttribute('data-state'), 'note', 'not an error of the reader');
        assert.equal(w.el('restake-amount-input').value, '350');
        after(w);
        if (canSign(w)) { await w.sign(); assert.equal(w.jobs.length, 1, 'a second look signs the new figures'); }
    });
    test('validators that appeared: the question about none is gone', async () => {
        const w = await ready({ chain: { targets: null } });
        await w.click(BARE);
        w.chain.targets = [V1];
        await w.sign();
        assert.deepEqual([w.jobs.length, w.say('restake-modal-error'), text(w.el(SIGN))], [0, T('RS-92'), T('RS-50')]);
    });
    test('the check fails or is late: nothing is signed, the amount stays, and it can be pressed again', async () => {
        const w = await ready();
        w.chain.fail = 'ledger';
        await w.sign();
        assert.deepEqual([w.jobs.length, w.say('restake-modal-error'), canSign(w)], [0, CHECK_LATE_TEXT, true]);
        w.chain.fail = 'validators';
        await w.sign();
        assert.deepEqual([w.jobs.length, w.shown(SIGN)], [0, false], 'validating unread');
        const late = await dialogWorld();
        late.checkMs = 20; await late.open(); late.type('350');
        late.chain.wait = defer();
        await late.sign(); await new Promise(r => setTimeout(r, 40)); await flush();
        assert.deepEqual([late.jobs.length, late.say('restake-modal-error')], [0, CHECK_LATE_TEXT]);
        late.chain.wait.resolve(); await flush();
        assert.equal(late.jobs.length, 0, 'an answer after the limit signs nothing');
    });
    for (const [name, act] of [['another account', (w) => { w.connected = V3; }], ['the same account in a new session', (w) => { w.revision = 2; }]]) test(`the wallet changed during the check: ${name}`, async () => {
        const w = await ready();
        w.chain.wait = defer();
        await w.sign(); act(w);
        w.chain.wait.resolve(); w.chain.wait = null; await flush();
        assert.equal(w.jobs.length, 0);
        assert.equal(w.say('restake-modal-error'), ACCOUNT_CHANGED_TEXT);
    });
    test('the node connection changed during the check', async () => {
        const w = await ready();
        w.chain.wait = defer();
        await w.sign(); w.api = { ...w.api };
        w.chain.wait.resolve(); w.chain.wait = null; await flush();
        assert.deepEqual([w.jobs.length, w.say('restake-modal-error')], [0, CHECK_LATE_TEXT]);
    });
    test('an own action went into a block during the check', async () => {
        const w = await ready();
        w.tracked = { block: 901 };
        await w.sign();
        assert.equal(w.jobs.length, 0);
        assert.ok(text(w.root).includes(stakeCopy('SC-141', { n: 901 })));
    });
    test('closed during the check, or before the wallet answered: nothing is signed, also not in a new opening', async () => {
        const w = await ready();
        w.chain.wait = defer();
        await w.sign(); await w.click('close-restake-modal');
        const held = w.chain.wait; w.chain.wait = null;
        await w.open(); w.type('10');
        held.resolve(); await flush();
        assert.deepEqual([w.jobs.length, w.el('restake-amount-input').value, w.say('restake-modal-error')], [0, '10', '']);
        w.signer = defer();
        await w.sign(); await w.click('close-restake-modal');
        w.signer.resolve(); await flush();
        assert.deepEqual([w.jobs.length, w.jobs[0].stopped, w.jobs[0].tx], [1, true, null]);
    });
    test('the X asks before a typed amount is dropped, and No keeps it', async () => {
        const w = await ready();
        w.answer = false;
        await w.click('close-restake-modal');
        assert.deepEqual([w.questions.length, isOpen(w), w.el('restake-amount-input').value], [1, true, '350']);
    });
});

describe('the result', () => {
    const sent = async (o) => { const w = await ready(o); await w.sign(); w.jobs[0].sent(); return w; };
    test('declined in the wallet: neutral, the amount stays, and it can be signed again', async () => {
        const w = await ready();
        await w.sign();
        await w.jobs[0].fail({ stage: 'cancelled', key: 'wallet.Cancelled', text: 'Cancelled. Nothing was sent.' });
        const line = w.el('restake-modal-error');
        assert.deepEqual([line.getAttribute('data-state'), text(line), w.el('restake-amount-input').value, canSign(w)], ['note', 'Cancelled. Nothing was sent.', '350', true]);
        await w.sign();
        assert.equal(w.jobs.length, 2);
    });
    test('refused by the chain: our words, in red, and the figures are read again', async () => {
        for (const [key, id] of [['staking.NoUnlockChunk', 'RS-80'], ['staking.InsufficientBond', 'RS-81']]) {
            const w = await sent();
            w.chain.active = 1500n * PDEX;
            await w.jobs[0].fail({ stage: 'failed', key, text: 'Raw words.' });
            assert.deepEqual([w.say('restake-modal-error'), w.el('restake-modal-error').getAttribute('data-state'), w.say('restake-active')], [T(id), 'error', '1,500 PDEX']);
        }
    });
    for (const stage of ['waiting', 'unconfirmed', 'processed', 'unverified', 'stalled']) test(`nobody knows yet (${stage}): the dialog closes and cannot send a second one`, async () => {
        const w = await sent();
        await w.jobs[0].stage(stage);
        assert.equal(isOpen(w), false);
        w.el(SIGN).disabled = false; await w.sign();
        assert.equal(w.jobs.length, 1);
    });
    test('the connection was lost while sending: that is not "nothing was sent" either', async () => {
        const w = await sent();
        await w.jobs[0].fail({ stage: 'failed', key: 'net.ConnectionLost', text: 'It may still have gone through.' });
        assert.equal(isOpen(w), false);
    });
    test('a multisig: its review takes over; once a signature is recorded the dialog is gone, a closed review leaves it', async () => {
        const w = await ready({ multisig: true });
        await flush();
        assert.match(w.say('restake-fee'), /could not be read/);
        await w.sign();
        await w.jobs[0].o.onMultisigEnd('closed', { text: '' });
        assert.equal(isOpen(w), true);
        await w.jobs[0].o.onMultisigEnd('approved', {});
        assert.equal(isOpen(w), false);
    });
    test('the fee was asked for the transaction that is signed, also after the amount changed', async () => {
        const w = await ready({}, '10');
        await flush();
        w.type('350'); await flush();
        await w.sign(); w.jobs[0].sent();
        assert.deepEqual(w.fees.at(-1), [w.jobs[0].tx.call, ...w.jobs[0].tx.args]);
        assert.deepEqual(w.fees.at(-1), ['staking.rebond', '350000000000000']);
    });
});

describe('a result nobody knows: no second transaction', () => {
    const lost = async (stage = 'stalled') => { const w = await ready(); await w.sign(); w.jobs[0].sent(); await w.jobs[0].stage(stage); w.chain.block++; return w; };
    const refused = (w, WAIT = SINGLE()) => { assert.match(w.say('restake-status').replace(/ ?Show (my account's events|pending transactions)$/, ''), WAIT); assert.deepEqual([w.shown('restake-form'), w.shown('restake-actions'), canSign(w)], [false, false, false]); };
    const free = async (w) => { await w.open(); w.type('10'); await flush(); assert.equal(canSign(w), true); };
    const MANY = /^(An earlier Stake again proposal has no known result yet|A Stake again proposal of this multisig is recorded and can still run)\. Look for it under Pending multisig transactions on My Account\. You can (send|propose) another one after \d\d:\d\d, or as soon as (the result is known|this one has run)\.$/;
    const SINGLE = () => WAIT;
    const WAIT = /^An earlier Stake again has no known result yet\. If it went through, the Unstaking amount on My Account has gone down\. You can send another one after \d\d:\d\d, or as soon as the result is known\.$/;
    for (const stage of ['waiting', 'unconfirmed', 'processed', 'unverified', 'stalled', 'resent']) test(`opened again after ${stage}: it says why, and signs nothing`, async () => {
        const w = await lost(stage);
        await w.open();
        refused(w);
        w.el(SIGN).disabled = false; await w.sign();
        assert.equal(w.jobs.length, 1);
    });
    test('the connection was lost while sending, also when the dialog is gone by then', async () => {
        for (const gone of [false, true]) {
            const w = await ready();
            await w.sign(); w.jobs[0].sent();
            if (gone) w.root.style.display = 'none';
            await w.jobs[0].fail({ stage: 'failed', key: 'net.ConnectionLost', text: 'It may still have gone through.' });
            await w.open();
            refused(w);
        }
    });
    test('a multisig submission nobody confirmed counts too, and a recorded one; one that ran or was closed with nothing sent does not', async () => {
        const w = await ready({ multisig: true });
        await w.sign();
        await w.jobs[0].o.onMultisigEnd('closed', { text: 'Not confirmed.' });
        assert.equal(isOpen(w), false);
        await w.open();
        refused(w, MANY);
        const y = await ready({ multisig: true });
        await y.sign(); await y.jobs[0].o.onMultisigEnd('approved', { text: '' }); await y.open();
        refused(y, MANY);
        for (const end of ['executed', 'closed']) {
            const x = await ready({ multisig: true });
            await x.sign(); await x.jobs[0].o.onMultisigEnd(end, { text: '' });
            await free(x);
        }
    });
    test('a review closed while sending, and the watch ended without an answer: held back; refused by the node or declined: free', async () => {
        for (const m of [...openEnds(), refusedByNode(), declined()]) {
            const end = await closedWhileSending(m), w = await ready({ multisig: true });
            await w.sign();
            await w.jobs[0].o.onMultisigEnd(...end);
            if (m.tone === 'neutral' && m.stage === 'failed') { assert.equal(isOpen(w), false, m.key); await w.open(); refused(w, MANY); } else await free(w);
        }
    });
    test('over once a newer read shows what this rebond does to the amounts, by itself', async () => {
        const w = await lost();
        await w.open();
        await w.poll();
        refused(w);
        w.chain.chunks.pop(); w.chain.active += 300n * PDEX;
        await w.poll();
        refused(w);
        w.chain.chunks.at(-1).value -= 50n * PDEX; w.chain.active += 50n * PDEX;   // 350 in all
        await w.poll();
        assert.equal(w.shown('restake-form'), true);
        await free(w);
    });
    test('another ledger in a read that is not newer than the signed one proves nothing', async () => {
        const w = await lost();
        w.chain.block -= 1; w.chain.active += PDEX; w.chain.chunks.pop();
        await w.open();
        refused(w);
    });
    test('over once the tracker settles: in a block, final or failed; not when its block is replaced', async () => {
        for (const stage of ['inBlock', 'finalized', 'confirmed', 'failed']) { const w = await lost('resent'); await w.jobs[0].stage(stage); await free(w); }
        const w = await lost('resent');
        await w.jobs[0].stage('inBlock'); await w.jobs[0].stage('resent');
        await w.open();
        refused(w);
    });
    test('a payout, a withdrawal or another unstake in the ledger proves nothing', async () => {
        for (const change of [(c) => { c.active += PDEX; }, (c) => { c.chunks.shift(); }, (c) => { c.chunks.pop(); }, (c) => { c.active += 300n * PDEX; c.chunks.push({ value: PDEX, era: 9999 }); }]) {
            const w = await lost(); change(w.chain);
            await w.open(); refused(w);
        }
    });
    test('a connection error before the transaction was handed over holds nothing back, and is said', async () => {
        const w = await ready(); await w.sign();
        await w.jobs[0].fail({ stage: 'failed', key: 'net.ConnectionLost', text: 'No connection.' });
        assert.equal(isOpen(w), true);
        await free(w);
        const x = await ready(); await x.sign(); await x.jobs[0].stage('stalled');
        await free(x);
    });
    test('from the hand over on nothing else is sent, before any status came back; the open dialog stays as it is', async () => {
        const w = await ready(); await w.sign();
        w.jobs[0].o.beforeBroadcast({});
        assert.equal(w.shown('restake-form'), true);
        await w.open();
        refused(w);
    });
    test('its own one, just sent, is not an earlier one: the form stays until the result is lost', async () => {
        const w = await ready(); await w.sign();
        w.jobs[0].o.beforeBroadcast({}); w.jobs[0].sent();
        w.run.restakeDialogView().settled();   // submitSignedTx returned, before any block
        await w.poll();
        assert.deepEqual([w.shown('restake-form'), w.say('restake-status')], [true, '']);
        const l = await ready(); await l.sign(); l.jobs[0].o.beforeBroadcast({}); l.jobs[0].sent();
        await l.jobs[0].stage('stalled');
        assert.equal(isOpen(l), false);
        l.root.style.display = 'flex'; l.run.restakeDialogView().settled();   // the same opening, shown again
        refused(l);
    });
    test('two attempts at once: the second hand over throws, so nothing is sent', async () => {
        assert.equal(typeof createUnknownResults().begin, 'function');
        const mem = createUnknownResults(), one = mem.begin('x', null, 1n), two = mem.begin('x', null, 1n);
        one.handed(); assert.throws(() => two.handed(), /no known result/);
        two.stage('failed', 'wallet.notSigned');
        assert.equal(mem.pending('x'), true, 'the end of an attempt that sent nothing frees no other');
        one.stage('inBlock'); assert.equal(mem.pending('x'), false);
    });
    test('the button closes the dialog and leads to the list', async () => {
        const w = await lost(); await w.open();
        w.el('restake-status').querySelector('button[data-restake-look]').click();
        assert.equal(isOpen(w), false);
        assert.deepEqual(w.looked, ['events']);
    });
    test('over 30 minutes later: it is signed for 32 blocks, so it cannot be included any more', async () => {
        const w = await lost();
        w.now += 30 * 60_000 - 1;
        await w.open();
        refused(w);
        w.now += 1;
        await w.poll();
        assert.equal(w.shown('restake-form'), true);
    });
    test('it is kept for the account it was signed for, not for another one', async () => {
        const w = await lost();
        w.data = { ...w.data, address: V3 }; w.connected = V3; Object.assign(w.chain, { stash: V3, controller: V3 });
        await free(w);
    });
});

describe('Unstake opens it, never one dialog over another', () => {
    const popup = async (typed, answer = true) => {
        const w = await dialogWorld(), from = w.el('unstake-modal');
        from.style.display = 'flex';
        const i = w.el('unstake-amount-input');
        if (typed) { i.value = typed; i.dispatchEvent(new w.win.Event('input', { bubbles: true })); }
        let went = 0;
        const asked = defer();
        switchDialog(from, { confirmFn: () => { w.questions.push(1); return asked.promise; }, then: () => { went++; assert.equal(from.style.display, 'none'); } });
        await flush();
        return { w, from, asked, went: () => went, answer };
    };
    test('nothing typed: at once; typed text: after the usual question, and No stays', async () => {
        const a = await popup('');
        assert.deepEqual([a.went(), a.w.questions.length], [1, 0]);
        const b = await popup('5');
        assert.deepEqual([b.went(), b.w.questions.length, b.from.style.display], [0, 1, 'flex']);
        b.asked.resolve(true); await flush();
        assert.equal(b.went(), 1);
        const c = await popup('5');
        c.asked.resolve(false); await flush();
        assert.deepEqual([c.went(), c.from.style.display, c.w.el('unstake-amount-input').value], [0, 'flex', '5']);
    });
    test('while Unstake is being signed it does not move', async () => {
        const w = await dialogWorld(), from = w.el('unstake-modal');
        from.style.display = 'flex';
        w.el('submit-unstake-tx-btn').setAttribute('aria-busy', 'true');
        let went = 0;
        switchDialog(from, { confirmFn: () => true, then: () => { went++; } });
        await flush();
        assert.deepEqual([went, from.style.display], [0, 'flex']);
    });
    test('the button under the list: hidden first, shown for any chunk, also when nothing is ready', () => {
        const fn = bodyOf(SCRIPT, 'refreshWithdrawableUnbonded');
        const make = async (read) => {
            const els = new Map(), el = (id) => { if (!els.has(id)) els.set(id, { style: {}, hidden: false, innerHTML: '', textContent: '' }); return els.get(id); };
            const run = new Function('document', 'globalApi', 'readUnstakeChunks', 'unstakePopupView', 'stakingFormatPDEX', 'countdownTick', `let withdrawControllerAddress = null; async ${fn}\nreturn refreshWithdrawableUnbonded;`)(
                { getElementById: el }, { consts: {} }, async () => { if (read === 'fails') throw new Error('x'); return read; }, () => ({ showWithdraw: false, listHtml: '', clockHtml: '' }), String, { touch() {} });
            await run(ME).catch(() => {});
            return el('unstake-restake-btn').hidden;
        };
        return Promise.all([make({ controller: ME, chunks: [{ value: '1', era: 5 }] }), make({ controller: ME, chunks: [] }), make(null), make('fails')]).then(r => assert.deepEqual(r, [false, true, true, true]));
    });
});

describe('the wiring', () => {
    test('the dialog goes with its page and with the wallet, and is in index.html once', () => {
        assert.ok(PAGE_DIALOG_IDS.includes('restake-modal'));
        assert.ok(SIGNING_MODAL_IDS.includes('restake-modal'));
        assert.equal(INDEX_HTML.split('id="restake-modal"').length, 2);
    });
    test('Paste and Clear sit in the amount field as in the Unstake field, beside Max and not over it', async () => {
        const w = await opened();
        startInputActionsObserver(w.doc);
        const parts = (id) => { const f = w.el(id), wrap = f.parentElement, next = wrap.nextElementSibling;
            return [wrap.className, f.getAttribute('data-ia'), [...wrap.querySelectorAll('button')].map(b => `${b.className} ${b.hidden}`), next.className]; };
        assert.deepEqual(parts('restake-amount-input'), parts('unstake-amount-input'));
        assert.match(parts('restake-amount-input')[3], /stake-max-btn/);
        const clear = w.el('restake-amount-input').parentElement.querySelector('.ia-clear');
        w.type('350');
        assert.equal(clear.hidden, false);
        clear.click(); await flush();
        assert.deepEqual([w.el('restake-amount-input').value, w.el(SIGN).disabled, clear.hidden, w.say('restake-amount-hint')], ['', true, true, T('RS-60')]);
        // The field scrolls under the foot that stays in view: its buttons (z-index 1) must not show through it.
        assert.match(readRepo('styles.css', import.meta.url), /\n\.restake-actions \{[^}]*z-index: 2;/);
    });
    test('the words in index.html are the ones of the copy list, and the field has its label', async () => {
        const w = await dialogWorld();
        assert.equal(text(w.root.querySelector('h3')), RESTAKE_COPY['RS-01']);
        assert.equal(text(w.root.querySelector('.ui-section-caption')), RESTAKE_COPY['RS-02']);
        assert.equal(text(w.root.querySelector('label[for="restake-amount-input"]')), RESTAKE_COPY['RS-13']);
        assert.equal(w.el('restake-amount-input').getAttribute('type'), 'text');
        assert.equal(w.root.getAttribute('aria-labelledby'), w.root.querySelector('h3').id);
        const b = w.el('unstake-restake-btn');
        assert.deepEqual([text(b), b.hidden, b.className.includes('validate-primary')], [RESTAKE_COPY.B10, true, false]);
        assert.equal(b.previousElementSibling.id === 'unstake-chunks' || b.parentElement.previousElementSibling.id === 'unstake-chunks', true, 'directly under the list');
    });
    test('script.js: the sign button holds the dialog, the Unstake button switches, My Account opens it, one submit path', () => {
        assert.match(SCRIPT, /holdingDialog\(document\.getElementById\('restake-modal'\), submitRestakeTx/);
        assert.match(SCRIPT, /closeOn\('restake-modal', 'close-restake-modal'\)/);
        assert.match(SCRIPT, /switchDialog\(document\.getElementById\('unstake-modal'\)[\s\S]{0,200}openRestakeModal/);
        assert.match(SCRIPT, /openRestake: \(o\) => openRestakeModal\(o\)/);
        assert.equal(SCRIPT.split('submitSignedTx(').length > 1 && bodyOf(SCRIPT, 'submitRestakeTx').split('submitSignedTx(').length, 2);
    });
    test('the help article tells it, and where it is not available', () => {
        const body = HELP_TOPICS.find(t => t.slug === 'unstaking').body;
        assert.match(body, /Changed your mind: stake again/);
        assert.match(body, /through a proxy is not available/);
        assert.doesNotMatch(body.slice(body.indexOf('Changed your mind')), /[\u2012-\u2015]/);
    });
});
