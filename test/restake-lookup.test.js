// Where a Stake again with no known result can be looked up (issue 338): the events of the connected account, or the pending
// transactions of the multisig. The function of script.js itself, and the pages it opens.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { runPage, parse, accountApi, ACCOUNT } from './helpers/head-page.js';
import { readRepo, bodyOf } from './helpers/source.js';
import { walletTabOf } from '../lib/wallet-tabs.js';
import { unknownPlace } from '../lib/restake.js';

const SCRIPT = readRepo('script.js', import.meta.url);
const OTHER = 'esOther';
// Every name but the two is refused: it must work whatever the page shows and whichever tab was opened before.
const go = (which, wallet) => {
    const went = [];
    const env = new Proxy({ navigateTo: (to) => went.push(to), getStoredWallet: () => wallet, currentWalletData: { address: OTHER } }, {
        has: (t, k) => typeof k === 'string' && !['showOwnTransactions', 'which'].includes(k), get: (t, k) => { if (k === Symbol.unscopables) return undefined; if (!(k in t)) throw new Error('uses ' + String(k)); return t[k]; } });
    new Function('env', 'which', `with (env) { ${bodyOf(SCRIPT, 'showOwnTransactions')}; showOwnTransactions(which); }`)(env, which);
    return went;
};

describe('the way from the message', () => {
    test('one transaction: the events of the connected account, also over the page of another one', () => {
        const place = unknownPlace({ kind: 'sent' });
        assert.deepEqual([place.which, place.text], ['events', 'Show my account\'s events']);
        assert.deepEqual(go(place.which, ACCOUNT), [`/account/${ACCOUNT}?tab=events`]);
    });
    test('a multisig: its own tab on My Account, also when that tab was never opened', () => {
        for (const kind of ['proposal', 'review']) {
            const place = unknownPlace({ kind });
            assert.deepEqual([place.which, place.text], ['pending', 'Show pending transactions']);
            assert.deepEqual(go(place.which, ACCOUNT), [`/wallet/${ACCOUNT}?tab=multisig`]);
        }
        assert.equal(walletTabOf('?tab=multisig', true), 'multisig');
    });
    test('disconnected meanwhile: the page to connect, never an address that is none', () => {
        for (const which of ['events', 'pending']) assert.deepEqual(go(which, null), ['/wallet']);
    });
});

describe('the account page', () => {
    const event = (i, section, method) => ({ hash: `0x${i}-1`, txHash: '0x' + 'ab'.repeat(32), block: 100 + i, section, method, signerAddress: ACCOUNT, timestamp: 1700000000000 });
    const api = () => { const a = accountApi(); a['/api/account/'].events = [event(1, 'staking', 'Bonded'), event(2, 'utility', 'BatchCompleted')]; return a; };
    const look = [{ setScroll: 0, wait: 150 }, { dump: '#account-details-container' }];
    const SHOWN = "[document.activeElement && document.activeElement.getAttribute('data-account-tab'), document.querySelector('link[rel=canonical]').getAttribute('href')]";
    const R = {};
    before(async () => {
        const seed = { pdex_tour_seen_v1: '1' };
        [R.events, R.plain, R.odd] = await Promise.all(['?tab=events', '', '?tab=locks'].map((q) => runPage({ path: 'account/' + ACCOUNT + q, seed, api: api(), steps: [...look, { js: SHOWN }] })));
    });
    const tabs = (r) => {
        const doc = parse(r.dumps[0]).document, on = doc.querySelector('.account-tab-btn[aria-selected="true"]');
        return [on.getAttribute('data-account-tab'), !doc.getElementById('acct-panel-events').hidden, !doc.getElementById('acct-panel-transactions').hidden];   // amended 2027-01-01: panels use hidden
    };
    test('?tab=events opens at the events: the tab is chosen and has the focus; Stake again is in the list as staking Bonded', () => {
        assert.deepEqual(tabs(R.events), ['events', true, false]);
        const row = parse(R.events.dumps[0]).document.getElementById('account-ev-table').textContent;
        assert.match(row, /staking/); assert.match(row, /Bonded/);
        const [focus, canonical] = R.events.dumps.at(-1);
        assert.equal(focus, 'events');
        assert.ok(canonical.endsWith('/account/' + ACCOUNT), canonical);
    });
    test('without it, or with a tab there is not, the page opens at the transfers and takes no focus', () => {
        for (const r of [R.plain, R.odd]) { assert.deepEqual(tabs(r), ['transactions', false, true]); assert.equal(r.dumps.at(-1)[0], null); }
    });
});
