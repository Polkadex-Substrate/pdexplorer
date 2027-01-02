// /account/<address>, the real page: what each answer draws, where the link back leads, and what a search engine is told.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { runPage, parse, ACCOUNT } from './helpers/head-page.js';
import { encodeAddress } from '@polkadot/util-crypto';
import { accountSeo } from '../lib/account-page-model.js';

const BOX = '#account-details-container', OTHER = encodeAddress(new Uint8Array(32).fill(9), 88), FOREIGN = encodeAddress(new Uint8Array(32).fill(7), 42);
const H = (n) => '0x' + String(n).repeat(64).slice(0, 64), P = (n) => String(BigInt(n) * 10n ** 12n);
const balance = { total: P(300), free: P(200), reserved: P(100), locked: P(150), transferable: P(149) };
const LOCKS = (a) => ({ address: a, balance: { ...balance, ed: P(1), edWithheld: P(1) }, items: [{ kind: 'lock', id: 'phrelect', amount: P(150), what: 'council-vote' }], actions: {}, freshness: { v: 1, chainHead: 41 } });
const tx = (n, over = {}) => ({ hash: `event-${H(n)}-1`, txHash: H(n), extrinsicIndex: 1, eventIndex: 1, block: 100 - n, from: OTHER, to: ACCOUNT, amount: `${n} PDEX`, numericAmount: n, timestamp: 1e12 - n, status: 'success', ...over });
const ev = (n) => ({ hash: `${H(n)}-4`, block: 100 - n, section: 'staking', method: 'Bonded', timestamp: 1e12 - n });
const answer = (a = ACCOUNT, over = {}) => ({ account: a, display: 'Nordlicht Staking', nameSource: 'chain', balance, balanceTotal: 300, balanceFree: 200, balanceReserved: 100, balanceFrozen: 150, roles: 'User', rank: '221', isValidator: false, isNominator: true,
    transactions: [tx(1), tx(2, { from: ACCOUNT, to: OTHER })], events: [ev(3)], index: { truncated: false, rowLimit: 200, backfillComplete: true, next: {}, totals: { transactions: 2, events: 1 } }, ...over });
const NOM = { address: ACCOUNT, nominating: true, targets: [{ address: OTHER, name: 'Alpha', label: 'Active this era' }], banners: [{ kind: 'no-rewards', title: 'You are earning no rewards this era', text: 'None of your 1 nominated validators is earning this era.' }] };
const api = (x = answer(), a = ACCOUNT, over = {}) => ({ [`/api/account/${a}/locks`]: LOCKS(ACCOUNT), [`/api/account/${ACCOUNT}/locks`]: LOCKS(ACCOUNT), [`/api/account/${ACCOUNT}/staking-status`]: NOM, [`/api/account/${a}`]: x, '/api/labels/': { labels: [] }, ...over });
const path = 'account/' + ACCOUNT, DUMP = { dump: BOX };
const META = { js: `JSON.stringify([document.title, document.querySelector('meta[name="description"]').content, document.querySelector('meta[name="robots"]').content, document.querySelector('link[rel=canonical]').getAttribute('href'), location.pathname + location.search])` };
const BACK = { click: `${BOX} .ui-page-back`, wait: 150 }, HERE = { js: 'location.pathname' };
const go = (to) => ({ js: `(() => { const a = document.createElement('a'); a.href = '${to}'; document.querySelector('.app-container').append(a); a.click(); a.remove(); return '~'; })()`, wait: 250 });
const PAGER = { js: `JSON.stringify({ links: Array.from(document.querySelectorAll('${BOX} :is(.ui-page-back, .ui-pager-back)')).map(a => [a.textContent.trim(), a.getAttribute('href')]), position: document.querySelector('${BOX} .ui-pager-pos')?.textContent, steps: document.querySelectorAll('${BOX} [data-pager-step]').length })` };
const KEY = (k) => ({ js: `(() => { const t = document.querySelector('${BOX} [data-account-tab][aria-selected="true"]'); t.focus(); t.dispatchEvent(new window.KeyboardEvent('keydown', { key: '${k}', bubbles: true, cancelable: true })); return [document.activeElement.getAttribute('data-account-tab'), document.getElementById('acct-panel-events').hidden, document.getElementById('acct-panel-transactions').hidden]; })()` });
const text = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : null);

describe('the account page', () => {
    const R = {};
    before(async () => {
        const holders = [ACCOUNT, OTHER].map((address, i) => ({ rank: i + 1, address, name: ['Ann', 'Bob'][i], balance: 9, share: 1 }));
        const wallet = { seed: { pdex_wallet_address: ACCOUNT, pdex_wallet_source: 'polkadot-js' }, wallets: { 'polkadot-js': [ACCOUNT] } };
        const scenes = {
            found: { path, api: api(), steps: [{ js: '1', wait: 200 }, DUMP, META, KEY('ArrowRight'), KEY('Home'), { click: `${BOX} [data-acct-exact]` }, DUMP, BACK, HERE] },
            loading: { path, api: api({ __hang: true }), steps: [DUMP, META] },
            invalid: { path: 'account/' + ACCOUNT.slice(0, -1), api: api({ __status: 400, error: 'Invalid Polkadex address.' }, ACCOUNT.slice(0, -1)), steps: [DUMP, META, { click: `${BOX} [data-acct-search]`, wait: 150 }, { js: `document.activeElement.id` }] },
            failed: { path, api: api({ __seq: [{ __status: 500, error: 'boom' }, answer()] }), steps: [DUMP, META, { click: '#account-retry', wait: 250 }, DUMP, META] },
            starting: { path, api: api({ __status: 503, error: 'Starting.', code: 'RPC_NOT_READY' }), steps: [DUMP, META] },
            started: { path, api: api({ __seq: [{ __status: 503, error: 'Starting.', code: 'RPC_NOT_READY' }, answer()] }), steps: [DUMP, { js: '1', wait: 5600 }, DUMP] },
            hidden: { path, api: api({ __seq: [{ __status: 503, error: 'Starting.', code: 'RPC_NOT_READY' }, answer()] }), steps: [{ js: `(() => { window.__off = true; Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (window.__off ? 'hidden' : 'visible') }); return '~'; })()`, wait: 5600 }, DUMP,
                { js: `(() => { window.__off = false; document.dispatchEvent(new window.Event('visibilitychange')); return '~'; })()`, wait: 300 }, DUMP] },
            still: { path, api: api({ __status: 503, error: 'Starting.', code: 'RPC_NOT_READY' }), steps: [{ js: `(() => { window.__card = document.querySelector('${BOX} .ui-panel'); return '~'; })()`, wait: 5600 }, { js: `!!window.__card && window.__card === document.querySelector('${BOX} .ui-panel')` }] },
            quiet: { path, api: api(answer(ACCOUNT, { transactions: [], events: [], index: { ...answer().index, totals: { transactions: 0, events: 0 } } })), steps: [{ js: '1', wait: 200 }, DUMP] },
            older: { path, api: api(answer(ACCOUNT, { transactions: [], events: [], index: { ...answer().index, next: { transactions: '5-1' }, totals: { transactions: 40, events: 0 } } })), steps: [{ js: '1', wait: 200 }, DUMP] },
            limited: { path, api: api({ __status: 429, error: 'Too many requests. Wait a minute, then try again.' }), steps: [DUMP, META] },
            foreign: { path: `account/${FOREIGN}?tab=events`, api: api(answer(), FOREIGN), steps: [DUMP, META] },
            own: { path, api: api(), ...wallet, steps: [{ js: '1', wait: 200 }, DUMP, { js: `(() => { const b = document.getElementById('disconnect-wallet-btn'); b.click(); return '~'; })()`, wait: 400 }, DUMP] },
            left: { path, api: { ...api(answer(OTHER, { display: 'Bob', transactions: [] }), OTHER), [`/api/account/${OTHER}/locks`]: LOCKS(OTHER), [`/api/account/${OTHER}/staking-status`]: { nominating: false }, [`/api/account/${ACCOUNT}`]: { ...answer(), __after: 500 } }, steps: [go('/account/' + OTHER), { js: '1', wait: 600 }, DUMP, META] },
            parts: { path, api: { ...api(answer(OTHER, { display: 'Bob', transactions: [], isNominator: false }), OTHER), [`/api/account/${ACCOUNT}`]: answer(), [`/api/account/${OTHER}/locks`]: { ...LOCKS(OTHER), balance: { ...balance, total: P(7), free: P(7), reserved: '0', locked: '0', transferable: P(6) }, items: [] }, [`/api/account/${OTHER}/staking-status`]: { nominating: false },
                [`/api/account/${ACCOUNT}/locks`]: { ...LOCKS(ACCOUNT), __after: 500 }, [`/api/account/${ACCOUNT}/staking-status`]: { ...NOM, __after: 500 }, [`/api/labels/${ACCOUNT}`]: { labels: [{ label: 'Late label', signer: OTHER, score: 1, reportCount: 0 }], __after: 500 }, '/api/labels/': { labels: [] } },
                steps: [{ js: '1', wait: 100 }, go('/account/' + OTHER), { js: '1', wait: 700 }, DUMP] },
            listed: { path: 'holders', api: { ...api(), [`/api/account/${OTHER}`]: answer(OTHER), '/api/holders': { holders, status: 'Synced' } }, steps: [{ click: `#holders-table tbody a[href="/account/${ACCOUNT}"]`, wait: 250 }, PAGER, { click: `${BOX} [data-pager-step="next"]`, wait: 250 }, PAGER, BACK, HERE] }
        };
        const queue = Object.entries(scenes);
        await Promise.all([0, 1, 2].map(async () => { while (queue.length) { const [k, s] = queue.shift(); R[k] = await runPage(s); } }));
    }, { timeout: 300000 });
    const box = (k, i = 0) => parse(R[k].dumps.filter(d => typeof d === 'string' && d.includes('<'))[i] || '').document.body;
    const meta = (k, i = 0) => JSON.parse(R[k].dumps.filter(d => typeof d === 'string' && d.startsWith('["'))[i]);

    test('found: the four tiles, then where the rest is, the validators, the activity, more, the labels; no error', () => {
        const d = box('found');
        assert.deepEqual(R.found.errors, []);
        assert.equal(text(d.querySelector('h1')), 'Account');
        assert.deepEqual(Array.from(d.querySelectorAll('[data-acct-tile] .value'), text), ['300 PDEX', '149 PDEX', '150 PDEX', '100 PDEX']);
        assert.deepEqual(Array.from(d.querySelectorAll('h2'), (h) => text(h).replace(/ *\(.*| \?$/, '')), ['Balance', 'Where the rest is', 'Validators this account nominates', 'Activity', 'More about this account', 'Labels']);
        assert.deepEqual(Array.from(d.querySelectorAll('.ui-page-head .ui-chip'), text), ['Nominator']);
        assert.equal(d.querySelectorAll('.close-control').length, 0);
        assert.equal(d.querySelectorAll('#account-tx-table tbody tr').length, 2);
        assert.deepEqual(Array.from(d.querySelectorAll('#account-tx-table tbody td.is-lead'), text), ['Received Extrinsic #99-1', 'Sent Extrinsic #98-1']);
    });
    test('the words about the nominations: without "you" for a visitor, as they are for the owner', () => {
        assert.match(text(box('found').querySelector('.nom-banner')), /^This account earns no staking rewards this era None of the 1 nominated/);
        assert.match(text(box('own').querySelector('.nom-banner')), /^You are earning no rewards this era None of your 1 nominated/);
    });
    test('found: a search engine is told the address, never the name or a figure', () => {
        const [title, description, robots, canonical] = meta('found'), seo = accountSeo(ACCOUNT);
        assert.deepEqual([title, description], [seo.title, seo.description]);
        assert.doesNotMatch(title + description, /Nordlicht|300/);
        assert.match(robots, /^index/);
        assert.ok(canonical.endsWith('/account/' + ACCOUNT));
    });
    test('the tabs by keyboard: one panel shows, the focus goes with it', () => {
        assert.deepEqual(R.found.dumps.filter(Array.isArray), [['events', false, true], ['transactions', true, false]]);
    });
    test('the link back: "Top holders" on a direct link, and it opens the list', () => {
        assert.equal(text(box('found').querySelector('.ui-page-back')), 'Top holders');
        assert.equal(R.found.dumps.at(-1), '/holders');
    });
    test('opened from a list: one link back, above the title; Previous, the position and Next; one press returns to the list', () => {
        const [first, second] = R.listed.dumps.filter(x => typeof x === 'string' && x.startsWith('{')).map(x => JSON.parse(x));
        assert.deepEqual(first, { links: [['Back', '/holders']], position: '1 of 2', steps: 2 });
        assert.deepEqual(second, { links: [['Back', '/holders']], position: '2 of 2', steps: 2 });
        assert.equal(R.listed.dumps.at(-1), '/holders');
    });
    test('loading, not valid and read failed are not for a search engine, in plain hyphens', () => {
        for (const k of ['loading', 'invalid', 'failed', 'starting', 'limited']) { const m = meta(k); assert.match(m[2], /^noindex/, k); assert.doesNotMatch(m[0] + m[1], /[\u2013\u2014]/, k); }
        assert.equal(meta('loading')[0], accountSeo(ACCOUNT).title);
        assert.equal(meta('invalid')[0], 'Address not valid - Polkadex Explorer');
        assert.match(meta('failed', 1)[2], /^index/);
    });
    test('not valid: what was typed, and Search again goes to a search field', () => {
        const d = box('invalid');
        assert.equal(text(d.querySelector('h1')), 'Address not valid');
        assert.equal(text(d.querySelector('.acct-typed')), ACCOUNT.slice(0, -1));
        assert.ok(['search-input', 'inline-search-input'].includes(R.invalid.dumps.at(-1)), String(R.invalid.dumps.at(-1)));
    });
    test('read failed: no figure, and Try again draws the account', () => {
        assert.equal(box('failed').querySelectorAll('.ui-tiles, .ui-chip').length, 0);
        assert.equal(text(box('failed').querySelector('.ui-panel-title')), 'Couldn\'t read this account');
        assert.equal(box('failed', 1).querySelectorAll('[data-acct-tile]').length, 4);
    });
    test('a node that is starting, and too many requests: the head with the address and the words of the explorer', () => {
        for (const [k, words] of [['starting', /Connecting to the Polkadex node/], ['limited', /Too many requests/]]) {
            const d = box(k);
            assert.equal(text(d.querySelector('.ui-page-head .address-cell')), ACCOUNT, k);
            assert.match(text(d.querySelector('.list-container')), words, k);
        }
    });
    test('a node that is starting: it says that the page loads by itself, and asks for nothing to be pressed', () => {
        const d = box('starting').querySelector('.list-container');
        assert.match(text(d), /This page loads by itself as soon as the node answers\./);
        assert.doesNotMatch(text(d), /refresh|try again/i);
        assert.ok(d.querySelector('[role="status"]'));
    });
    test('it stays as it is while the page reads again: nothing is drawn a second time', () => assert.deepEqual(R.still.dumps.filter(d => typeof d === 'boolean'), [true]));
    test('in a tab nobody sees it waits, and reads when the tab is looked at again', () => {
        assert.equal(box('hidden').querySelectorAll('[data-acct-tile]').length, 0);
        assert.equal(box('hidden', 1).querySelectorAll('[data-acct-tile]').length, 4);
    });
    test('no transfers and no events: the sentence, and no search, filter or sort above it', () => {
        const d = box('quiet');
        assert.equal(d.querySelectorAll('.table-filter-bar').length, 0);
        assert.match(text(d.querySelector('#acct-panel-transactions')), /No transfers found for this account\./);
        assert.ok(box('found').querySelector('#account-tx-table .table-filter-bar'));
        assert.ok(box('older').querySelector('#account-tx-table .table-filter-bar'), 'older rows can still be loaded into it');
        assert.match(text(box('found').querySelector('#account-tx-table .table-filter-bar')), /All directions.*All results/);
    });
    test('the page of a node that was starting comes by itself', () => {
        assert.equal(box('started').querySelectorAll('[data-acct-tile]').length, 0);
        assert.equal(box('started', 1).querySelectorAll('[data-acct-tile]').length, 4);
    });
    test('the form of another network: the Polkadex form on the page and in the address, its tab kept, and a line that says so', () => {
        const d = box('foreign'), m = meta('foreign');
        assert.equal(text(d.querySelector('.ui-page-head .address-cell')), ACCOUNT);
        assert.match(text(d.querySelector('.ui-page-stack > .ui-panel, .ui-panel.is-info')), /^The link used the format of another network\./);
        assert.equal(m[4], `/account/${ACCOUNT}?tab=events`);
        assert.ok(m[3].endsWith('/account/' + ACCOUNT));
        assert.equal(d.querySelector('#acct-panel-events').hidden, false);
    });
    test('the own account: its chip, the way to My Account, "Your validators"', () => {
        const d = box('own');
        assert.deepEqual(Array.from(d.querySelectorAll('.ui-page-head .ui-chip'), text), ['Nominator', 'Your account']);
        assert.equal(text(d.querySelector('[data-acct-links] a[href="/wallet"]')), 'Open My Account');
        assert.match(text(d.querySelector('#account-nominations-slot h2')), /^Your validators/);
    });
    test('the wallet goes while the page is open: nothing on it speaks to the owner any more', () => {
        const d = box('own', 1);
        assert.deepEqual(R.own.errors, []);
        assert.deepEqual(Array.from(d.querySelectorAll('.ui-page-head .ui-chip'), text), ['Nominator']);
        assert.equal(d.querySelector('[data-acct-links] a'), null);
        assert.match(text(d.querySelector('#account-nominations-slot h2')), /^Validators this account nominates/);
        assert.match(text(d.querySelector('#account-locks-slot')), /^Where the rest is/);
        assert.doesNotMatch(text(d.querySelector('#account-locks-slot')), /needs you|You can act/);
    });
    test('a late answer for the account the reader left draws nothing and leaves the address and the title alone', () => {
        const d = box('left');
        assert.equal(text(d.querySelector('.ui-page-head .address-cell')), OTHER);
        assert.equal(meta('left')[0], accountSeo(OTHER).title);
        assert.equal(meta('left')[4], '/account/' + OTHER);
    });
    test('nor do its breakdown, its nominations and its labels', () => {
        const d = box('parts');
        assert.equal(text(d.querySelector('[data-acct-tile="total"] .value')), '7 PDEX');
        assert.equal(d.querySelectorAll('li.lock-row, #account-nominations-slot h2, .ui-page-head .ui-chip').length, 0);
        assert.doesNotMatch(text(d), /Late label/);
    });
});
