// lib/account-page-model.js: what the account page says, from the answer of /api/account/:address and the Balance
// breakdown under it (/locks). The answers are made by the server's own functions, not written by hand.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Window } from 'happy-dom';
import { describeAccountLocks, balanceBreakdown } from '../lib/balance-locks.js';
import { renderBalanceLocks } from '../lib/balance-locks-view.js';
import { accountModel, balanceFollower, accountSeo } from '../lib/account-page-model.js';

const PDEX = 10n ** 12n, ED = PDEX;
const ME = 'esnQNTcBRUgSGhdGCqbF2Ym2vSvyCgJ4QJbhpG3wDcoTUmyr8', THEIRS = 'esoEt6uZ9vs23yW8aqTACLf1tViGpSLZKnhPXt5Nq7vQwHGew';
const json = (x) => JSON.parse(JSON.stringify(x));
const planck = (free, reserved = 0n, frozen = 0n) => ({ free: String(free), reserved: String(reserved), frozen: String(frozen), ed: String(ED) });
const balanceOf = (...a) => { const b = balanceBreakdown(planck(...a)); return { total: String(b.total), free: String(b.free), reserved: String(b.reserved), locked: String(b.locked), transferable: String(b.transferable) }; };
const locksOf = (...a) => json({ address: ME, ...describeAccountLocks(planck(...a)) });
const index = (over = {}) => ({ truncated: false, rowLimit: 200, backfillComplete: true, next: { transactions: null, events: null }, totals: { transactions: 3, events: 1234 }, ...over });
const answer = (over = {}) => ({ account: ME, display: 'Unknown', nameSource: 'none', balanceTotal: 1, balanceFree: 1, balanceReserved: 0, balanceFrozen: 0, roles: 'User', rank: '221',
    balance: balanceOf(...REAL), isValidator: false, isNominator: false, transactions: [], events: [], index: index(), status: 'Synced', ...over });
// free, reserved, frozen of the account of the design, in planck.
const REAL = [279758461234567n, 17357052891234567n, 15000n * PDEX];
const figures = (b) => b.tiles.map(t => t.figure && t.figure.short);
const tile = (b, id) => b.tiles.find(t => t.id === id);
const only = (over, opts) => accountModel(answer(over), opts);
const shown = (raw) => tile(only({ balance: { ...balanceOf(5n * PDEX), transferable: String(raw) } }).balance, 'transferable').figure;

describe('the four balance tiles', () => {
    test('the account of the design, to the digit', () => {
        const { balance } = only();
        assert.deepEqual(balance.tiles.map(t => [t.label, t.figure.short, t.figure.exact, t.icon, t.colour]), [
            ['Total', '17,636.8113', '17,636.811352469134', 'bx-wallet', 'violet'], ['Transferable', '278.7584', '278.758461234567', 'bx-transfer', 'green'],
            ['Locked', '15,000', '15,000', 'bx-lock-alt', 'amber'], ['Reserved or held', '17,357.0528', '17,357.052891234567', 'bx-archive-in', 'blue']]);
        assert.deepEqual(balance.tiles.map(t => t.id), ['total', 'transferable', 'locked', 'reserved']);
        assert.deepEqual(balance.tiles.map(t => t.sentence), ['Everything this account holds.', 'Can be sent now without closing the account.',
            'Cannot be sent until its lock ends, for example a vote or vesting.', 'Set aside for staking and deposits. Comes back when what it pays for ends.']);
        assert.deepEqual(balance.tiles[0].figure, { planck: '17636811352469134', short: '17,636.8113', exact: '17,636.811352469134', unit: 'PDEX', text: '17,636.8113 PDEX', exactText: '17,636.811352469134 PDEX' });
        assert.equal(balance.known, true);
        assert.equal(balance.empty, null);
    });
    test('cut after 4 decimals, never rounded up; no zeros at the end; all 12 decimals in the exact figure', () => {
        for (const [raw, short, exact] of [
            [1999999999999n, '1.9999', '1.999999999999'], [5999950000000n, '5.9999', '5.99995'], [5000099999999n, '5', '5.000099999999'], [1500000000000n, '1.5', '1.5'],
            [1000000000000n, '1', '1'], [0n, '0', '0'], [100000000n, '0.0001', '0.0001'], [99999999999999999n, '99,999.9999', '99,999.999999999999']
        ]) assert.deepEqual([shown(raw).short, shown(raw).exact], [short, exact], String(raw));
    });
    test('above 0 but below 0.0001 is not 0', () => {
        for (const [raw, exact] of [[1n, '0.000000000001'], [99999999n, '0.000099999999']]) {
            assert.equal(shown(raw).text, 'less than 0.0001 PDEX');
            assert.equal(shown(raw).exactText, `${exact} PDEX`);
        }
    });
    test('larger than a double holds: every digit', () => {
        assert.equal(shown(10n ** 21n).short, '1,000,000,000');
        assert.equal(shown(9007199254740993n * PDEX + 999999999999n).short, '9,007,199,254,740,993.9999');
        assert.equal(shown(9007199254740993n * PDEX + 999999999999n).exact, '9,007,199,254,740,993.999999999999');
    });
    test('the total is free plus reserved, in planck', () => {
        for (const a of [REAL, [0n, 5n, 0n], [10n ** 24n + 7n, 10n ** 23n + 5n, 9n], [1n, 1n, 1n]]) {
            const { balance: b } = only({ balance: balanceOf(...a) });
            assert.equal(BigInt(tile(b, 'total').figure.planck), BigInt(b.free.figure.planck) + BigInt(tile(b, 'reserved').figure.planck));
        }
    });
    test('the tiles and the breakdown never differ in a digit', () => {
        const doc = new Window().document;
        for (const a of [REAL, [1999999999999n, 5999950000000n, 1099999999999n], [10n ** 21n + 99995n * 10n ** 7n, 10n ** 20n + 1n, 10n ** 19n], [3n * PDEX, 0n, 0n]]) {
            const model = locksOf(...a);
            doc.body.innerHTML = renderBalanceLocks(model, { page: 'account' });
            const own = only({ balance: balanceOf(...a) }).balance, later = only({ balance: undefined }, { locks: model }).balance;
            for (const id of ['total', 'transferable', 'locked', 'reserved']) {
                const there = doc.querySelector(`[data-lock-figure="${id}"]`).textContent;
                assert.equal(tile(own, id).figure.text, there, id);
                assert.equal(tile(later, id).figure.text, there, id);
            }
        }
    });
    test('the blue line only when locked and reserved are both above 0', () => {
        const LINE = 'Locked and reserved can cover the same PDEX, so these figures do not add up to the total.';
        for (const [a, want] of [[REAL, LINE], [[9n * PDEX, 0n, 2n * PDEX], null], [[9n * PDEX, 2n * PDEX, 0n], null], [[9n * PDEX, 0n, 0n], null], [[9n * PDEX, 1n, 1n], LINE]])
            assert.equal(only({ balance: balanceOf(...a) }).balance.note, want, String(a));
    });
    test('an older answer without the exact balance: no figure is made from its rounded numbers; the breakdown brings them', () => {
        const old = answer({ balance: undefined, balanceTotal: 17636.811352469133 });
        const m = accountModel(old);
        assert.equal(m.balance.known, false);
        assert.deepEqual(figures(m.balance), [null, null, null, null]);
        assert.deepEqual([m.balance.note, m.balance.empty, m.balance.free.figure], [null, null, null]);
        assert.deepEqual(figures(accountModel(old, { locks: locksOf(...REAL) }).balance), ['17,636.8113', '278.7584', '15,000', '17,357.0528']);
    });
});

// The guards of the old balance table (test/account-table-figures.test.js), for the tiles.
describe('later figures, from the breakdown (onModel)', () => {
    const OWN = ['17,636.8113', '278.7584', '15,000', '17,357.0528'];
    test('an action\'s block changes the same four tiles and the free balance; null goes back to the page\'s own answer', () => {
        const follow = balanceFollower(answer());
        assert.deepEqual(figures(follow(null)), OWN);
        const next = follow(locksOf(12n * PDEX, 3n * PDEX, 5n * PDEX));
        assert.deepEqual(figures(next), ['15', '10', '5', '3']);
        assert.equal(next.free.figure.short, '12');
        assert.deepEqual(next.tiles.map(t => t.id), ['total', 'transferable', 'locked', 'reserved']);
        assert.deepEqual(figures(follow(locksOf(11n * PDEX, 3n * PDEX))), ['14', '10', '0', '3']);
        assert.deepEqual(figures(follow(null)), OWN, 'the block was replaced');
    });
    test('a missing or malformed amount leaves its tile as it is shown; the good ones beside it change', () => {
        for (const bad of [undefined, null, '', ' ', 'NaN', '-5000000000000', '1.5', '0x10', '1e12', 5e12, {}, [], true]) for (const key of ['total', 'transferable', 'locked', 'reserved', 'free']) {
            const follow = balanceFollower(answer());
            follow(locksOf(12n * PDEX, 3n * PDEX, 5n * PDEX));
            const next = locksOf(22n * PDEX, 4n * PDEX, 6n * PDEX);
            const got = follow({ ...next, balance: { ...next.balance, [key]: bad } });
            const want = { total: '26', transferable: '20', locked: '6', reserved: '4', free: '22', [key]: { total: '15', transferable: '10', locked: '5', reserved: '3', free: '12' }[key] };
            assert.deepEqual({ ...Object.fromEntries(got.tiles.map(t => [t.id, t.figure.short])), free: got.free.figure.short }, want, `${key}: ${JSON.stringify(bad)}`);
        }
    });
    test('an answer with no balance changes nothing', () => {
        for (const balance of [undefined, null, {}, 'x']) {
            const follow = balanceFollower(answer());
            follow(locksOf(12n * PDEX));
            assert.deepEqual(figures(follow({ balance })), ['12', '11', '0', '0']);
        }
    });
    test('two pages of the same account do not share what they show', () => {
        const [a, b] = [balanceFollower(answer()), balanceFollower(answer())];
        a(locksOf(1n * PDEX));
        assert.deepEqual(figures(b(null)), OWN);
    });
    test('the blue line and the empty account follow the figures', () => {
        const follow = balanceFollower(answer({ balance: balanceOf(0n), index: index({ totals: { transactions: 0, events: 0 } }) }));
        const NEVER = 'This address is valid. It holds no PDEX now, and the explorer has no transfers or events for it.';
        assert.deepEqual(figures(follow(null)), ['0']);
        assert.equal(follow(locksOf(0n)).empty, NEVER, 'the breakdown agrees with the page: the line stays');
        const got = follow(locksOf(9n * PDEX, 2n * PDEX, 1n * PDEX));
        assert.deepEqual([got.empty, got.tiles.length, !!got.note], [null, 4, true]);
        assert.equal(follow(locksOf(0n)).empty, 'This address is valid. It holds no PDEX now.', 'emptied since: the lists on the page are older than that');
        assert.equal(follow(null).empty, NEVER, 'both blocks were replaced');
    });
});

describe('the head', () => {
    test('the title is Account; the name stands under it with where it comes from', () => {
        const named = (over) => { const m = only(over); assert.equal(m.title, 'Account'); return [m.name.state, m.name.text, m.name.note]; };
        assert.deepEqual(named({ display: 'Bob', nameSource: 'chain' }), ['chosen', 'Bob', 'Name chosen by the owner. Not checked.']);
        assert.deepEqual(named({ display: 'Bob', nameSource: 'chain', nameJudgement: 'confirmed' }), ['confirmed', 'Bob', 'Name confirmed by a registrar.']);
        assert.deepEqual(named({ display: 'Bob', nameSource: 'chain', nameJudgement: 'FeePaid' }), ['chosen', 'Bob', 'Name chosen by the owner. Not checked.']);
        assert.deepEqual(named({ display: 'Polkadex Treasury', nameSource: 'explorer', nameJudgement: 'confirmed' }), ['explorer', 'Polkadex Treasury', 'Name given by the explorer. The account has set none.']);
        assert.deepEqual(named(), ['none', 'No name set', null]);
        assert.deepEqual(named({ display: 'Bob', nameSource: undefined }), ['chosen', 'Bob', 'Name chosen by the owner. Not checked.'], 'an older answer');
    });
    test('a name that could not be read is not "No name set"', () => {
        for (const display of ['Unknown', undefined, null, '']) {
            const { name } = only({ display, nameSource: undefined });
            assert.deepEqual([name.state, name.text], ['unread', 'Name not known']);
        }
    });
    test('a name with markup, turned text or 200 characters stays plain text, whole, on one line and out of the titles', () => {
        const name = (display) => only({ display, nameSource: 'chain' });
        const evil = '<img src=x onerror=alert(1)>';
        assert.equal(name(evil).name.text, evil, 'plain text: the page escapes it');
        assert.equal(name('\u202eevil\u202c\u2066 \u200fname\u061c').name.text, 'evil name');
        assert.equal(name('a\n\n b\tc ').name.text, 'a b c');
        const long = 'Polkadex Official Support '.repeat(8).slice(0, 200).trim();
        assert.equal(name(long).name.text, long);
        for (const [d, word] of [[evil, 'onerror'], [long, 'Official']]) { const m = name(d); assert.ok(d.includes(word) && !JSON.stringify([m.seo, m.title, m.chips, m.links]).includes(word)); }
        for (const d of ['\u202e\u2066', '\u200b\u200b']) assert.deepEqual([name(d).name.state, name(d).name.text], ['chosen', 'Name without visible characters']);
    });
    test('chips and links only for what is proven', () => {
        const head = (over, opts) => { const m = only(over, opts); return [m.chips.map(c => c.text), m.links.map(l => [l.text, l.href]), m.own]; };
        assert.deepEqual(head(), [[], [], false]);
        assert.deepEqual(head({ isValidator: true, isNominator: true }), [['Validator', 'Nominator'], [['Validator page', `/validator/${ME}`]], false]);
        assert.deepEqual(head({}, { viewer: ME }), [['Your account'], [['Open My Account', '/wallet']], true]);
        assert.deepEqual(head({}, { viewer: THEIRS }), [[], [], false]);
        assert.deepEqual(head({}, { viewer: '5same', isSame: (a, b) => a === '5same' && b === ME }), [['Your account'], [['Open My Account', '/wallet']], true]);
        for (const c of only({ isValidator: true, isNominator: true }, { viewer: ME }).chips) assert.ok(c.tone === 'neutral' && /^bx-/.test(c.icon) && c.id, JSON.stringify(c));
    });
    test('the role was not read: no chip; the answer about nominations the page asks for anyway fills in a nominator', () => {
        const unread = { isValidator: undefined, isNominator: undefined };
        const chips = (over, opts) => only(over, opts).chips.map(c => c.text);
        assert.deepEqual(chips(unread), []);
        assert.deepEqual(chips({ isValidator: null, isNominator: 'yes' }), []);
        assert.deepEqual(chips(unread, { staking: { address: ME, nominating: true } }), ['Nominator']);
        assert.deepEqual(chips(unread, { staking: { address: ME, nominating: false } }), []);
        assert.deepEqual(chips(unread, { staking: { address: THEIRS, nominating: true } }), [], 'about another account');
    });
    test('the address of another network, or a public key: says which address counts here', () => {
        const other = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';
        assert.deepEqual(only({}, { asked: ` ${other} ` }).corrected, { from: other, to: ME,
            text: `The link used the format of another network. On Polkadex this account is written ${ME}; the link was corrected. This page shows the Polkadex account only.` });
        assert.equal(only({}, { asked: '0x' + 'ab'.repeat(32) }).corrected.text, `The link used the public key of the account. On Polkadex this account is written ${ME}; the link was corrected.`);
        for (const asked of [ME, ` ${ME}`, '', null, undefined]) assert.equal(only({}, { asked }).corrected, null);
    });
    test('the address is whole, with its copy button', () => {
        const m = only();
        assert.deepEqual([m.address, m.copy], [ME, { text: ME, label: 'Copy address' }]);
    });
});

describe('an empty account', () => {
    const nothing = { balance: balanceOf(0n), index: index({ totals: { transactions: 0, events: 0 } }) };
    test('the total alone, and a line that does not say whether it was ever used', () => {
        const { balance } = only(nothing);
        assert.deepEqual(balance.tiles.map(t => [t.id, t.figure.text]), [['total', '0 PDEX']]);
        assert.equal(balance.empty, 'This address is valid. It holds no PDEX now, and the explorer has no transfers or events for it.');
        assert.equal(balance.note, null);
    });
    test('with transfers or events, or when they were not read: nothing is said about them', () => {
        for (const over of [{ transactions: 4, events: 0 }, { transactions: 0, events: 1 }, { transactions: null, events: null }])
            assert.equal(only({ ...nothing, index: index({ totals: over }) }).balance.empty, 'This address is valid. It holds no PDEX now.');
    });
    test('1 planck is not empty; a balance that is not known is not empty', () => {
        assert.equal(only({ ...nothing, balance: balanceOf(1n) }).balance.empty, null);
        assert.equal(only({ ...nothing, balance: undefined }).balance.empty, null);
    });
});

describe('more about this account', () => {
    const row = (m, id) => m.more.find(r => r.id === id);
    test('free balance and rank', () => {
        const m = only();
        assert.deepEqual(m.more.map(r => [r.id, r.label]), [['free', 'Free balance'], ['rank', 'Rank by balance']]);
        assert.equal(row(m, 'free').figure.short, '279.7584');
        assert.equal(row(m, 'free').sentence, 'Total minus reserved or held. Transferable is the part of it that can be sent now.');
        assert.deepEqual(row(m, 'free'), m.balance.free, 'the row that follows the breakdown');
        assert.deepEqual([row(m, 'rank').value, row(m, 'rank').sentence], ['221', 'Among the 500 largest accounts, by total balance.']);
    });
    test('outside the list, and not read', () => {
        for (const rank of [null, '0']) assert.deepEqual([row(only({ rank }), 'rank').value, row(only({ rank }), 'rank').sentence], ['Not in the list', 'Not among the 500 largest accounts.']);
        assert.equal(row(only({ rank: undefined }), 'rank'), undefined);
        assert.equal(row(only({ rank: null, index: index({ totals: { transactions: null, events: null } }) }), 'rank'), undefined, 'the store could not be read: no claim');
    });
});

describe('activity', () => {
    const of = (over) => only(over).activity;
    test('the counts in the tabs', () => {
        assert.deepEqual([of().transfers.label, of().events.label], ['Transfers (3)', 'Events (1,234)']);
        assert.deepEqual([of().transfers.empty, of().events.empty], ['No transfers found for this account.', 'No events found for this account.']);
        assert.deepEqual([of().reading, of().transfers.note, of().events.note], [false, null, null]);
    });
    test('the index still reads older blocks: nothing is called complete', () => {
        const T = 'The explorer is still reading older blocks. Older transfers may be missing.', E = 'The explorer is still reading older blocks. Older events may be missing.';
        for (const over of [{ index: index({ backfillComplete: false, truncated: true }) }, { index: index({ truncated: true }) }, { index: undefined, status: 'Syncing' }]) {
            const a = of(over);
            assert.deepEqual([a.reading, a.transfers.note, a.events.note, a.transfers.empty, a.events.empty], [true, T, E, T, E], JSON.stringify(over));
        }
        const rows = Array.from({ length: 200 }, () => ({}));
        assert.equal(of({ transactions: rows, index: index({ truncated: true, next: { transactions: '5:1', events: null } }) }).reading, false, 'only the page is full');
    });
    test('counts that were not read are not 0', () => {
        const a = of({ index: index({ totals: { transactions: null, events: null } }) });
        assert.deepEqual([a.transfers.count, a.transfers.label, a.events.label], [null, 'Transfers', 'Events']);
        assert.equal(a.transfers.empty, 'The transfers could not be read. Reload the page to try again.');
        assert.deepEqual([of({ index: undefined, transactions: [{}, {}] }).transfers.label, of({ index: undefined, transactions: [] }).transfers.label], ['Transfers (2)', 'Transfers']);
    });
});

describe('search engines', () => {
    test('no name and no figure; the address in its Polkadex form', () => {
        const { seo } = only({ display: 'Bob', nameSource: 'chain' }, { asked: '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY' });
        assert.deepEqual(seo, { title: 'Account esnQNT…Umyr8 - Polkadex Explorer', description: `Polkadex account ${ME}: balance, what is locked or reserved, transfers and events.`, canonicalPath: `/account/${ME}`, noindex: false });
        assert.deepEqual(accountSeo(ME, { noindex: true }), { ...seo, noindex: true }, 'while it loads and when it could not be read');
    });
});

describe('the module', () => {
    test('an answer without anything in it throws nothing and claims nothing', () => {
        for (const a of [undefined, null, {}, 'x', { account: ME }]) {
            const m = accountModel(a);
            assert.deepEqual([m.balance.known, m.balance.empty, m.chips, m.name.state, m.more.length], [false, null, [], 'unread', 1]);
        }
        assert.equal(accountModel({}).seo.noindex, true, 'no account: not for a search engine');
    });
    test('it changes nothing it is given', () => {
        const a = answer(), l = locksOf(...REAL), before = JSON.stringify([a, l]);
        accountModel(a, { locks: l });
        assert.equal(JSON.stringify([a, l]), before);
    });
    test('MONEY files, no page code, no Number made of an amount, no long dash', () => {
        for (const [f, allowed] of [['account-page-model.js', ['./tx-status.js', './tx-page-model.js']], ['account-answer.js', ['./balance-locks.js']]]) {
            const src = fs.readFileSync(new URL(`../lib/${f}`, import.meta.url), 'utf8');
            assert.ok(!/[\u2013\u2014]/.test(src), f);
            assert.doesNotMatch(src, /parseFloat|toFixed|balanceTotal|balanceFree|balanceReserved|balanceFrozen/);
            assert.deepEqual([...src.matchAll(/from '([^']+)'/g)].map(x => x[1]).filter(x => !allowed.includes(x)), [], f);
            assert.ok(fs.readFileSync(new URL('../AGENTS.md', import.meta.url), 'utf8').includes(`lib/${f}`), f);
        }
    });
});

test('one figure that was not read is enough: the page does not say that it knows the balance', () => {
    for (const k of ['total', 'transferable', 'locked', 'reserved']) {
        const b = accountModel(answer({ balance: { ...balanceOf(...REAL), [k]: undefined } })).balance;
        assert.equal(b.known, false, k);
        assert.equal(tile(b, k).figure, null, k);
        assert.equal(b.tiles.filter(t => t.figure).length, 3, k);
    }
});
