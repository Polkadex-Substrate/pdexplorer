// The panels on the pages of an asset, a bounty and a preimage hold Previous and Next while something is being signed
// (#304). They mark no button busy, so the pager learns it from a hold (lib/close-control.js). The real views, the real
// review and the real submission, with a chain in memory and a local development key.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { Subject } from 'rxjs';
import { stringToHex } from '@polkadot/util';
import { blake2AsHex } from '@polkadot/util-crypto';
import { chainFixture, reviewWorld, addr, event } from './helpers/call-review-world.js';
import * as C from '../lib/close-control.js';
import { mountAssetActions } from '../lib/asset-actions-view.js';
import { mountAssetAdmin } from '../lib/asset-admin-view.js';
import { mountLifecycle } from '../lib/asset-lifecycle-view.js';
import { mountBounties } from '../lib/bounty-view.js';
import { mountChildren } from '../lib/child-bounty-view.js';
import { mountProposalPanel } from '../lib/public-proposal-view.js';
import { mountCollectivePanel } from '../lib/collective-proposal-view.js';
import { mountPreimages } from '../lib/preimage-directory-view.js';
import { createChainPages } from '../lib/chain-pages.js';
import { reviewDom } from './helpers/multisig-review-dom.js';

const unit = 1000000000000n;
const some = (x) => ({ isSome: true, isNone: false, unwrap: () => x }), none = { isSome: false, isNone: true };
const option = (x) => (x ? some(x) : none);
let chain;
before(async () => { chain = await chainFixture(); });
after(async () => { await chain.disconnect(); });

const held = () => C.anyDialogHeld();
const later = setTimeout;   // the real clock, also while a test turns its own
const quiet = () => new Promise((r) => later(r, 15));   // long enough for whatever is under way in memory
async function until(what, name) {
    for (let i = 0; i < 3000 && !what(); i++) await new Promise((r) => later(r, 1));
    assert.ok(what(), name);
}
// An answer given by the test, when it wants to.
function gate() {
    const g = {};
    g.promise = new Promise((yes, no) => { g.yes = yes; g.no = no; });
    g.promise.catch(() => {});
    return g;
}

// A list that was left for one of its items. again(): the reader comes back to it; is it read afresh?
function leftList() {
    let place = null;
    const pages = createChainPages({ takePlace: () => place });
    return async () => {
        const list = pages.open('bounties', { read: async () => ({ rows: [{ id: 1 }], next: null }) }), afresh = !list.pages.length;
        if (afresh) await list.more();
        place = { list: 'bounties', state: { ...pages.table('bounties').getPlace(), page: 1 } };
        return afresh;
    };
}

// ── the chains ──

function base() {
    const w = reviewWorld(chain), { api } = w, address = w.pair.address;
    const type = (p, k, v) => api.registry.createType('Lookup' + chain.query[p][k].meta.type.asMap.value, v);
    api.rpc.chain.getFinalizedHead = async () => '0x' + 'ab'.repeat(32);
    api.at = async () => ({ runtimeVersion: api.runtimeVersion, query: api.query, registry: api.registry });
    return { ...w, address, type };
}
function assets() {
    const w = base(), { api, address } = w;
    const asset = { owner: address, issuer: address, admin: address, freezer: address, status: 'Live', isSufficient: false, supply: '900719925474099300',
        minBalance: '10', deposit: '100000000000000', accounts: 1200, approvals: 2 };
    const account = { balance: '1234000', status: 'Liquid', reason: { isConsumer: true } };
    api.query.assets = { asset: async (id) => option(String(id) === '7' && asset), nextAssetId: async () => none,
        metadata: Object.assign(async () => ({ deposit: '14000000000000', name: 'Old', symbol: 'O', decimals: 2, isFrozen: false }), { size: async () => 1 }),
        account: async () => some(account), approvals: async () => some({ amount: '41', deposit: '1000000000000' }) };
    const system = api.query.system.account;
    api.query.system.account = async (a) => ({ ...await system(a), providers: 1 });
    return { ...w, row: { pallet: 'assets', id: '7', status: 'Live', decimals: 2, name: 'Old', symbol: 'O', team: { owner: address, issuer: address, admin: address, freezer: address } } };
}
function bounties() {
    const w = base(), { api, address, type } = w;
    const raw = () => type('bounties', 'bounties', { proposer: addr(6), bond: unit, value: 120n * unit, curatorDeposit: unit, fee: 5n * unit, status: w.status });
    w.status = 'Proposed';
    api.query.bounties = { bounties: Object.assign(async (id) => (Number(id) === 7 ? some(raw()) : none), { entriesPaged: async () => [] }),
        bountyDescriptions: async () => some(api.registry.createType('Bytes', stringToHex('Build a tool'))) };
    const child = async () => some(type('childBounties', 'childBounties', { parentBounty: 7, value: 20n * unit, fee: 0n, curatorDeposit: 0, status: 'Added' }));
    api.query.childBounties = { childBounties: Object.assign(child, { entriesPaged: async () => [[{ args: [7, 2] }, await child()]] }),
        parentTotalChildBounties: async () => 3, parentChildBounties: async () => 1, childrenCuratorFees: async () => 0n,
        childBountyDescriptionsV1: async () => some(api.registry.createType('Bytes', '0x446f6373')) };
    api.query.system.number = async () => 100;
    api.query.system.account = async () => ({ nonce: 5, data: { free: 500n * unit, reserved: 0n, frozen: 0n } });
    api.query.council = { members: async () => [address, addr(1), addr(2), addr(3)], proposals: async () => [] };
    return w;
}
function proposals() {
    const w = base(), { api, address, callHex } = w, hash = blake2AsHex(callHex), len = (callHex.length - 2) / 2;
    api.at = async () => api;
    api.query.preimage = { preimageFor: async () => some(api.registry.createType('Bytes', callHex)),
        statusFor: Object.assign(async () => none, { entriesPaged: async () => [] }),
        requestStatusFor: Object.assign(async (h) => (h === hash ? some(w.type('preimage', 'requestStatusFor', { Unrequested: { ticket: [address, null], len } })) : none), { entriesPaged: async () => [] }) };
    api.query.democracy = { publicProps: async () => [], metadataOf: async () => none, depositOf: async () => none, blacklist: async () => none, referendumInfoOf: async () => none };
    const seats = { members: async () => [address, addr(3), addr(5), addr(6)], proposals: async () => [], costOf: async () => none, proposalOf: async () => none };
    Object.assign(api.query, { council: seats, technicalCommittee: seats, technicalMembership: { members: seats.members, prime: async () => none } });
    return { ...w, hash };
}

// ── the panels ──

// make: the chain. mount(root, w, signing): the view, ready for the press. review: the button. edit: a field of the form.
const PANELS = [
    { name: 'asset actions', make: assets, review: '[data-asset-review]', edit: '[name="amount"]', async mount(x) {
        mountAssetActions(x.root, x.w.row, { ...x.signing, multisigs: () => [] });
        x.q('details').open = true; x.q('[name="recipient"]').value = addr(4); x.q('[name="amount"]').value = '1.5';
    } },
    { name: 'asset team and supply', make: assets, review: '[data-admin-review]', edit: '[name="amount"]', async mount(x) {
        mountAssetAdmin(x.root, x.w.row, x.signing);
        x.q('details').open = true; x.set('select', 'mint'); x.q('[name="target"]').value = addr(2); x.q('[name="amount"]').value = '10';
    } },
    { name: 'asset controls', make: assets, review: '[data-lifecycle-review]', edit: '[data-lifecycle-target]', async mount(x) {
        mountLifecycle(x.root, x.w.row, x.signing);
        x.q('details').open = true; x.q('details').dispatchEvent(new x.win.Event('toggle'));
        await until(() => x.q('option[value="startDestroy"]'), 'the controls are read');
        x.set('select', 'startDestroy');
    } },
    { name: 'bounty', make: bounties, review: '[data-bounty-review]', edit: '[data-bounty-action]', async mount(x) {
        await mountBounties(x.root, { ...x.signing, search: '?id=7' });
        x.set('[data-bounty-action]', 'approve');
    } },
    { name: 'child bounty', make: () => Object.assign(bounties(), { status: { Active: { curator: chainKey(), updateDue: 110 } } }), review: '[data-child-review]', edit: '[data-child-value]', async mount(x) {
        mountChildren(x.root, 7, x.signing);
        x.q('details').open = true; x.q('details').dispatchEvent(new x.win.Event('toggle'));
        await until(() => x.q('option[value="2"]'), 'the child bounties are read');
        x.set('[data-child-action]', 'close');
    } },
    { name: 'public proposal', make: proposals, review: '[data-proposal-review]', edit: '[data-proposal-hex]', async mount(x) {
        mountProposalPanel(x.root, { ...x.signing, composed: () => '' });
        x.q('details').open = true; x.q('[data-proposal-hex]').value = x.w.callHex;
    } },
    { name: 'collective proposal', make: proposals, review: '[data-motion-review]', edit: '[data-motion-threshold]', async mount(x) {
        mountCollectivePanel(x.root, { ...x.signing, composed: () => '', body: 'council' });
        x.q('[data-motion-hex]').value = x.w.callHex; x.q('[data-motion-threshold]').value = '3';
    } }
];
const chainKey = () => reviewWorld(chain).pair.address;

// One panel in a page, its wallet and its node answering when the test says so.
async function open(panel, { signer = null } = {}) {
    const w = panel.make(), win = new Window({ width: 320 }), doc = win.document;
    doc.body.innerHTML = '<section class="page-section"><div id="host"></div></section>';
    const root = doc.getElementById('host'), q = (s) => root.querySelector(s);
    const wallet = gate(), statuses = new Subject(), x = { w, win, root, q, wallet, asked: 0, exts: [] };
    w.api.rpc.author.submitAndWatchExtrinsic = (ext) => { w.submitted.push(ext.toHex()); x.exts.push(ext); return statuses; };
    w.api.derive.tx.events = () => new (class extends Subject { subscribe(...a) { const s = super.subscribe(...a); this.next({ block: { extrinsics: x.exts }, events: [
        { phase: { isApplyExtrinsic: true, asApplyExtrinsic: { eq: (n) => n === 0 } }, ...event('system', 'ExtrinsicSuccess', [{}]) }] }); this.complete(); return s; } })();
    const resets = [];
    x.signing = { getContext: w.context, watch: (f) => resets.push(f), getSigner: () => (signer ? signer() : Promise.resolve({ signPayload: async (p) => {
        x.asked++; await wallet.promise;
        return { id: 1, signature: w.api.registry.createType('ExtrinsicPayload', p, { version: p.version }).sign(w.pair).signature };
    } })) };
    x.set = (s, v) => { q(s).value = v; q(s).dispatchEvent(new win.Event('change', { bubbles: true })); };
    x.edit = () => q(panel.edit).dispatchEvent(new win.Event('input', { bubbles: true }));
    // Another page is drawn over this one: a panel is taken out, the page of a bounty is emptied.
    x.leave = () => (panel.name === 'bounty' ? root.replaceChildren() : root.remove());
    x.press = () => q(panel.review).click();
    x.reviewed = () => until(() => q('.call-review'), panel.name + ': the review opens: ' + root.textContent.slice(0, 600));
    x.yes = () => { q('.call-review').querySelectorAll('input[type="checkbox"]').forEach((c) => c.click()); q('[data-review-confirm]').click(); };
    x.toWallet = async () => { x.press(); await x.reviewed(); x.yes(); await until(() => x.asked, panel.name + ': the wallet is asked: ' + root.textContent.slice(-300)); };
    x.listening = () => until(() => w.submitted.length && statuses.observed, panel.name + ': sent, and its status is followed');
    x.status = (v) => statuses.next(w.api.registry.createType('ExtrinsicStatus', v));
    x.sent = async () => { await x.toWallet(); wallet.yes(); await x.listening(); x.status('Ready'); await quiet(); };
    x.inBlock = () => x.status({ InBlock: '0x' + '22'.repeat(32) });
    x.finalized = () => x.status({ Finalized: '0x' + '22'.repeat(32) });
    x.accountChanged = () => { w.state.revision++; for (const f of resets) f(); };
    // Leaves nothing running: a tracker keeps its timers until the transaction is final.
    x.close = async () => {
        wallet.no(new Error('closed'));
        if (w.submitted.length) x.finalized();
        await quiet();
        w.drop(); await win.happyDOM.close();
        assert.equal(held(), false, panel.name + ': a hold outlived its test');
    };
    await panel.mount(x);
    assert.equal(held(), false, panel.name + ': free before the press');
    return x;
}

for (const panel of PANELS) describe('the hold of the panel: ' + panel.name, () => {
    const with_ = (name, opts, run) => test(name, async () => { const x = await open(panel, opts); try { await run(x); } finally { await x.close(); } });

    with_('held from the click, free while the review is read, held again until it is in a block', {}, async (x) => {
        x.press();
        assert.equal(held(), true, 'held from the click');
        await x.reviewed();
        assert.equal(held(), false, 'the review waits for the reader');
        x.yes();
        await until(() => x.asked, 'the wallet is asked');
        assert.equal(held(), true, 'held while the wallet is asked');
        x.wallet.yes();
        await x.listening();
        await quiet();
        assert.equal(held(), true, 'sent, and its first status is still to come');
        x.status('Ready'); await quiet();
        assert.equal(held(), true, 'held while it is broadcast');
        x.inBlock();
        await until(() => !held(), 'free once it is in a block');
        x.status('Ready'); await quiet();
        assert.equal(held(), true, 'held again: the block was replaced');
        x.inBlock();
        await until(() => !held(), 'free in the block that stays');
    });

    with_('a review that is cancelled and a wallet that declines end the hold', {}, async (x) => {
        x.press(); assert.equal(held(), true); await x.reviewed();
        x.q('.call-review [data-review-cancel]').click();
        await quiet();
        assert.deepEqual([held(), x.asked], [false, 0]);
        await x.toWallet();
        assert.equal(held(), true, 'held while the wallet is asked');
        x.wallet.no(new Error('Cancelled'));
        await until(() => !held(), 'free after the wallet declined');
        assert.equal(x.w.submitted.length, 0);
    });

    with_('an error before the review ends the hold', { signer: () => Promise.reject(new Error('No wallet here.')) }, async (x) => {
        x.press(); assert.equal(held(), true);
        await until(() => /No wallet here\./.test(x.root.textContent), 'the panel says so');
        await quiet();
        assert.equal(held(), false);
    });

    with_('a changed form lets go at once, also when an answer never comes', { signer: () => new Promise(() => {}) }, async (x) => {
        x.press(); assert.equal(held(), true);
        await quiet();
        assert.equal(held(), true, 'the wallet is still being looked for');
        x.edit(); await quiet();
        assert.equal(held(), false);
    });

    with_('a changed account lets go before yes, and during the review nothing is held', {}, async (x) => {
        x.press(); assert.equal(held(), true); x.accountChanged(); await quiet();
        assert.equal(held(), false, 'changed while it was prepared');
        await quiet();
        assert.deepEqual([held(), x.asked], [false, 0]);
    });

    with_('after yes the hold follows the wallet, not the panel', {}, async (x) => {
        await x.toWallet(); x.edit();
        await quiet();
        assert.equal(held(), true, 'the wallet still has the request');
        x.wallet.yes();
        await until(() => !held(), 'free once the wallet answered');
        assert.equal(x.w.submitted.length, 0, 'a changed form is never sent');
    });

    with_('a transaction on its way is held to its block when the panel has moved on', {}, async (x) => {
        await x.sent(); x.edit();
        await quiet();
        assert.equal(held(), true);
        x.inBlock();
        await until(() => !held(), 'free once it is in a block');
    });

    with_('a transaction the node drops ends the hold', {}, async (x) => {
        await x.sent(); assert.equal(held(), true);
        x.status('Invalid');
        await until(() => !held(), 'free after the refusal');
    });

    with_('a page that was left while the call was prepared ends the hold', {}, async (x) => {
        x.press(); assert.equal(held(), true); x.leave();
        await until(() => !held(), 'free');
        assert.equal(x.asked, 0);
    });

    with_('a page that was left after yes ends the hold when the wallet answers', {}, async (x) => {
        await x.toWallet(); x.leave(); await quiet();
        assert.equal(held(), true, 'the wallet still has the request');
        x.wallet.yes();
        await until(() => !held(), 'free once the wallet answered');
        assert.equal(x.w.submitted.length, 0);
    });

    with_('a transaction the node refuses at its first status, after the panel was done, ends the hold', {}, async (x) => {
        await x.toWallet(); x.wallet.yes(); await x.listening(); await quiet();
        assert.equal(held(), true, 'sent, and its first status is still to come');
        x.status('Invalid');
        await until(() => !held(), 'free after the refusal');
    });

    with_('a list is read afresh once the call was sent, and again after each later stage, also when the page was left', {}, async (x) => {
        const again = leftList();
        assert.deepEqual([await again(), await again()], [true, false], 'kept while nothing was sent');
        await x.toWallet();
        assert.equal(await again(), false, 'nothing was sent yet');
        x.wallet.yes(); await x.listening(); x.status('Ready'); await quiet();
        assert.deepEqual([await again(), await again()], [true, false], 'sent');
        x.leave(); x.inBlock(); await until(() => !held(), 'in a block');
        assert.deepEqual([await again(), await again()], [true, false], 'in a block');
        x.finalized(); await quiet();
        assert.deepEqual([await again(), await again()], [true, false], 'finalized');
    });

    with_('a list stays as it was when the wallet declines or the review is cancelled', {}, async (x) => {
        const again = leftList(); await again();
        x.press(); await x.reviewed(); x.q('.call-review [data-review-cancel]').click(); await quiet();
        assert.equal(await again(), false);
        await x.toWallet(); x.wallet.no(new Error('Cancelled')); await until(() => !held(), 'free after the wallet declined'); await quiet();
        assert.equal(await again(), false);
    });

    test('a wallet that never answers after yes is held for two minutes at most', async (t) => {
        const x = await open(panel);
        try {
            t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
            await x.toWallet();
            t.mock.timers.tick(119000); await quiet();
            assert.equal(held(), true);
            t.mock.timers.tick(1000); await until(() => !held(), 'free after the time limit');
            x.wallet.yes(); await quiet();
            assert.deepEqual([held(), x.w.submitted.length], [false, 0]);
        } finally { t.mock.timers.reset(); await x.close(); }
    });

    test('a wait that never ends is held for two minutes at most', async (t) => {
        const x = await open(panel, { signer: () => new Promise(() => {}) });
        try {
            t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
            x.press(); assert.equal(held(), true);
            t.mock.timers.tick(119000); await quiet();
            assert.equal(held(), true);
            t.mock.timers.tick(1000); await quiet();
            assert.equal(held(), false);
        } finally { t.mock.timers.reset(); await x.close(); }
    });
});

test('checking an allowance only reads: nothing is held', async () => {
    const x = await open(PANELS[0]);
    try {
        x.set('[name="assetAction"]', 'approveTransfer'); x.q('[name="delegate"]').value = addr(3);
        x.q('[data-allowance]').click();
        assert.equal(held(), false);
        await until(() => /Remaining allowance/.test(x.root.textContent), 'the allowance is shown');
        assert.equal(held(), false);
    } finally { await x.close(); }
});

describe('holdReviewed', () => {
    test('on a page it holds the page and no dialog; in a dialog it holds that dialog, as before', async () => {
        const win = new Window(), doc = win.document;
        doc.body.innerHTML = '<section class="page-section" style="display:block"><p id="a"></p></section><div class="modal" id="m" style="display:flex"><p id="b"></p></div><i id="c"></i>';
        const by = (id) => doc.getElementById(id), stop = gate(), page = doc.querySelector('.page-section');
        const first = C.holdReviewed(by('a'), () => stop.promise);
        assert.equal(held(), true);
        assert.equal(C.leaveDialog(page), false, 'the page is what is held');
        assert.equal(C.leaveDialog(by('m')), true, 'a dialog goes with its page as before');
        by('m').style.display = 'flex'; stop.yes(); await first;
        assert.equal(held(), false);
        const again = gate(), second = C.holdReviewed(by('b'), () => again.promise);
        assert.equal(C.leaveDialog(by('m')), false);
        again.yes(); await second;
        assert.equal(C.leaveDialog(by('m')), true);
        const last = gate(), third = C.holdReviewed(by('c'), () => last.promise);
        assert.equal(held(), true, 'outside both, the element itself');
        last.no(new Error('x')); await assert.rejects(third, /x/);
        assert.equal(held(), false);
        await win.happyDOM.close();
    });
    test('a yes that comes after the attempt ended holds nothing', async () => {
        const win = new Window(), answer = gate(), end = gate();
        let late;
        const done = C.holdReviewed(win.document.body, async (reading) => { late = reading(() => answer.promise)(); await end.promise; });
        end.yes(); await done;
        answer.yes(true);
        assert.equal(await late, true);
        assert.equal(held(), false);
        await win.happyDOM.close();
    });
});

describe('holdReviewed on a page, when the call goes on after the work is done', () => {
    // The work ends while the tracker is still at its first stage.
    async function left() {
        const win = new Window(), root = win.document.body;
        let show;
        await C.holdReviewed(root, async (reading, sending) => { await reading(() => true)(); show = sending(() => {}); show({ stage: 'signing' }); }, new win.AbortController().signal);
        return { show, close: () => win.happyDOM.close() };
    }
    test('held while it is still being signed or sent, and free when its first status is a failure', async () => {
        const x = await left();
        const on = held();
        x.show({ stage: 'failed' });
        const off = held();
        x.show({ stage: 'broadcast' }); x.show({ stage: 'inBlock' });   // whatever is left ends here
        await x.close();
        assert.deepEqual([on, off, held()], [true, false, false]);
    });
    test('the dialogs of an identity follow no list', async () => {
        const again = leftList(), win = new Window(); await again();
        await C.holdReviewed(win.document.body, async (reading, sending) => { const show = sending(() => {}); show({ stage: 'broadcast' }); show({ stage: 'finalized' }); });
        assert.deepEqual([await again(), held()], [false, false]);
        await win.happyDOM.close();
    });
});

describe('the confirm button of a preimage', () => {
    // The page with its review open. send: what stands in for submitSignedTx.
    async function preimage(send) {
        const w = proposals(), win = new Window({ url: 'https://example.org/preimages?hash=' + w.hash, width: 320 });
        win.document.body.innerHTML = '<section class="page-section"><div id="host"></div></section>';
        const root = win.document.getElementById('host'), q = (s) => root.querySelector(s);
        await mountPreimages(root, { getContext: w.context, search: '?hash=' + w.hash, send, getSigner: async () => null });
        assert.ok(q('[data-unnote]'), root.textContent);
        q('[data-unnote]').click();
        await until(() => q('[data-confirm]'), 'the review opens: ' + root.textContent.slice(-300));
        assert.equal(held(), false, 'the review waits for the reader');
        return { w, q, root, win, close: async () => { w.drop(); await win.happyDOM.close(); assert.equal(held(), false, 'a hold outlived its test'); } };
    }
    const busy = (b) => b.getAttribute('aria-busy') === 'true';

    // As submitSignedTx does it: the hold is given up right before the tracker marks the button and tells its first stage.
    const signed = (opts) => { opts.wait?.start(); opts.button.setAttribute('aria-busy', 'true'); opts.onStage?.('signing'); };

    test('held from the click until its block with no gap, also when typing takes the busy button away', async () => {
        const wallet = gate(), end = gate(), seen = [];
        let given;
        const x = await preimage(async (opts) => {
            given = opts; seen.push(held());
            await wallet.promise; signed(opts); await end.promise;
        });
        const b = x.q('[data-confirm]'), gaps = [];
        const off = C.watchHolds(() => gaps.push(!held() && !busy(b)));
        try {
            b.click();
            assert.equal(held(), true, 'held from the click, before the chain was read again');
            await until(() => given, 'sent on');
            assert.deepEqual(seen, [true]);
            wallet.yes(); await until(() => busy(b), 'the button is busy'); await quiet();
            assert.ok(gaps.length && !gaps.includes(true), 'no moment without either');
            x.q('[data-bytes]').dispatchEvent(new x.win.Event('input', { bubbles: true }));
            assert.equal(x.q('[aria-busy="true"]'), null, 'the busy button left the page');
            assert.equal(held(), true, 'the wallet still has the request');
            end.yes(); given.onStage('broadcast'); await quiet();
            assert.equal(held(), true, 'broadcast, and the call to send has returned');
            given.onStage('inBlock'); assert.equal(held(), false);
            given.onStage('resent'); assert.equal(held(), true, 'the block was replaced');
            given.onStage('waiting'); assert.equal(held(), false);
        } finally { off(); await x.close(); }
    });
    test('a list is read afresh once it was sent and after each later stage; not while it is signed or after a decline', async () => {
        let given;
        const again = leftList(), x = await preimage(async (opts) => { given = opts; signed(opts); });
        try {
            await again();
            x.q('[data-confirm]').click(); await until(() => given, 'sent on'); await quiet();
            given.onStage('cancelled');
            assert.equal(await again(), false);
            x.root.replaceChildren();   // the page is left
            const seen = [];
            for (const stage of ['signing', 'broadcast', 'inBlock', 'resent', 'inBlock', 'finalized']) { given.onStage(stage); seen.push(await again(), await again()); }
            assert.deepEqual(seen, [false, false, true, false, true, false, true, false, true, false, true, false]);
        } finally { await x.close(); }
    });
    test('a call that a multisig wallet reviews tells its stages too', async () => {
        const again = leftList(), review = reviewDom(); await again();
        try {
            await review.open({ action: { key: 'preimage.manage', label: 'Note preimage' } }); await review.load(); await review.sign();
            assert.equal(review.signed.length, 1);
            const seen = [];
            for (const stage of ['signing', 'broadcast', 'inBlock', 'finalized']) { await review.stage(stage); seen.push(await again(), await again()); }
            assert.deepEqual(seen, [false, false, true, false, true, false, true, false]);
        } finally { await review.close(); await review.done(); }
    });
    test('the review of a multisig is free: its dialog has its own rule', async () => {
        const end = gate();
        let open = false;
        const x = await preimage(async (opts) => { opts.wait?.start(); open = true; await end.promise; });
        try {
            x.q('[data-confirm]').click(); assert.equal(held(), true);
            await until(() => open, 'the review opens');
            assert.equal(held(), false);
            end.yes(); await quiet();
        } finally { await x.close(); }
    });
    test('an error, a changed form and an answer that never comes end it', async (t) => {
        for (const send of [async () => { throw new Error('Refused.'); }, async () => {}, async (opts) => { signed(opts); opts.onStage?.('cancelled'); }]) {
            const x = await preimage(send);
            try { x.q('[data-confirm]').click(); assert.equal(held(), true); await quiet(); assert.equal(held(), false); } finally { await x.close(); }
        }
        const x = await preimage(async () => { assert.fail('a changed form is not sent'); });
        try {
            x.q('[data-confirm]').click(); assert.equal(held(), true);
            x.q('[data-bytes]').dispatchEvent(new x.win.Event('input', { bubbles: true }));
            await quiet();
            assert.equal(held(), false);
        } finally { await x.close(); }
        const y = await preimage(() => new Promise(() => {}));
        try {
            t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
            y.q('[data-confirm]').click(); assert.equal(held(), true);
            await quiet();
            t.mock.timers.tick(120000); await quiet();
            assert.equal(held(), false);
        } finally { t.mock.timers.reset(); await y.close(); }
    });
});

for (const first of ['failed', 'broadcast', 'inBlock']) test('identity stays held between sending and ' + first, async () => {
    const win = new Window(), modal = win.document.createElement('div');
    modal.className = 'modal';
    modal.style.display = 'flex';
    win.document.body.appendChild(modal);
    let stage;
    try {
        await C.holdReviewed(modal, async (reading, sending) => {
            await reading(() => true)();
            stage = sending(() => {});
            stage({ stage: 'signing' });
        });
        assert.equal(C.leaveDialog(modal), false, 'closed before the first status');
        stage({ stage: first });
        if (first === 'broadcast') {
            assert.equal(C.leaveDialog(modal), false);
            stage({ stage: 'inBlock' });
        }
        assert.equal(C.leaveDialog(modal), true);
    } finally { stage?.({ stage: 'finalized' }); await win.happyDOM.close(); }
});
