// lib/other-account-words.js: what the breakdown and the nominations say about an account that is not the reader's own.
// Every source text that says "you" or "your" is read from the code, so a new one that has no neutral words fails here.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { readRepo } from './helpers/source.js';
import { LOCK_COPY } from '../lib/lock-rows.js';
import { CD_COPY, countdownText, cdHtml, readCd } from '../lib/countdown-text.js';
import { nominationModel } from '../lib/nomination-status.js';
import { renderNominationStatus } from '../lib/nomination-status-view.js';
import { renderBalanceLocks } from '../lib/balance-locks-view.js';

const { othersWords } = await import('../lib/other-account-words.js').then(m => m, () => ({ othersWords: (x) => x }));   // new here
const YOU = /\b(you|your|yours|yourself)\b/i;
// Only ever drawn for the owner: the heading, the summary that is left out for others, the confirm steps, the red and green messages of an action.
const OWNER_ONLY = new Set(['H2_OWN', 'SUM4', 'C1', 'C2', 'C3', 'B10']);
const textsOf = (o) => (typeof o === 'string' ? [o] : o && typeof o === 'object' ? Object.values(o).flatMap(textsOf) : []);
const ME = 'esnQNTcBRUgSGhdGCqbF2Ym2vSvyCgJ4QJbhpG3wDcoTUmyr8', NOW = 1_800_000_000_000, PDEX = 10n ** 12n;

describe('no "you" on somebody else\'s account', () => {
    test('every text of a lock row has neutral words', () => {
        for (const [id, copy] of Object.entries(LOCK_COPY)) if (!OWNER_ONLY.has(id)) for (const t of textsOf(copy)) assert.doesNotMatch(othersWords(t), YOU, id);
    });
    test('every reason and way to unlock of the model has neutral words', () => {
        const lines = readRepo('lib/balance-locks.js', import.meta.url).split('\n').filter(l => YOU.test(l) && !/^\s*(\/\/|\*)/.test(l));
        assert.ok(lines.length > 10);
        for (const l of lines) assert.doesNotMatch(othersWords(l.replace(/\/\/.*$/, '')), YOU, l.trim());
    });
    test('the words keep their meaning', () => {
        for (const [from, to] of [
            ['Referendum #7 is still running. Your vote stays locked until it ends.', 'Referendum #7 is still running. The vote stays locked until it ends.'],
            ['Council election vote: you back 5 candidates with 15,000 PDEX.', 'Council election vote: this account backs 5 candidates with 15,000 PDEX.'],
            ['Deposit for 1 proxy. Returns when you remove it.', 'Deposit for 1 proxy. Returns when it is removed.'],
            ['You cannot remove it yourself. Contact the Polkadex team.', 'The owner cannot remove it alone. Contact the Polkadex team.'],
            ['Earning staking rewards.', 'Earning staking rewards.']
        ]) assert.equal(othersWords(from), to);
    });
    test('a countdown says it too, also when the clock writes it again', () => {
        const at = (form, over = {}) => ({ eta: NOW + 3 * 86400000, basis: 'start', form, who: 'other', ...over });
        for (const cd of [at('line'), at('line', { eta: NOW - 1 }), at('line', { basis: 'eras', eraMs: 9 * 86400000 }), at('ends', { extra: 7 }), at('ends', { extra: '?' })]) {
            assert.doesNotMatch(countdownText(cd, NOW), YOU);
            const el = new Window().document.createElement('div');
            el.innerHTML = cdHtml(cd, NOW);
            const back = readCd(n => el.firstElementChild.getAttribute(n));
            assert.equal(countdownText(back, NOW), countdownText(cd, NOW));
        }
        assert.equal(countdownText(at('line'), NOW).split(' in about')[0], 'The owner can withdraw it here');
        assert.match(countdownText(at('line', { who: undefined }), NOW), /^You can withdraw it here in about/);
        assert.match(CD_COPY['CL-50'], /your vote stands/);
    });
    const model = { address: ME, balance: { total: '5', free: '5', reserved: '0', locked: String(150n * PDEX), transferable: '0', ed: '1' },
        items: [{ kind: 'lock', id: 'phrelect', amount: String(150n * PDEX), reason: 'Council election vote: you back 5 candidates with 150 PDEX.', votes: 5 },
            { kind: 'hold', id: 'Staking.Staking', amount: String(9n * PDEX) },
            { kind: 'deposit', what: 'identity', amount: String(PDEX), reason: 'Refundable deposit for your on-chain identity.', unlock: 'Released when you clear your identity (identity.clearIdentity).' }],
        actions: { elections: { votes: 5 }, withdraw: { withdrawable: '0', active: '0', pending: [{ value: String(9n * PDEX), era: 9, eta: NOW + 86400000 * 3, basis: 'start' }] } } };
    test('the breakdown as part of the account page: neutral for others, "your" for the owner, and My Account as it was', () => {
        const of = (o) => renderBalanceLocks(model, { now: NOW, ...o });
        assert.doesNotMatch(of({ figures: false }).replace(/<[^>]*>/g, ' '), YOU);
        assert.match(of({ figures: false }), /for as long as the vote stands/);
        assert.match(of({ figures: false }), /data-cd-form="line"[^>]*data-cd-who="other"[^>]*>The owner can withdraw it here in about/, 'the clock that writes it again knows it too');
        assert.match(of({ figures: false, canSign: true }), /You can withdraw it here in about/);
        assert.match(of({ figures: false, canSign: true }), /for as long as your vote stands/);
        assert.match(of({ page: 'wallet' }), /for as long as your vote stands/);
    });
});

describe('the nominations of somebody else', () => {
    const target = (over) => ({ address: ME, name: 'Alder', elected: false, intent: true, commission: '0', ...over });
    const snap = (targets, over = {}) => nominationModel({ address: ME, nominating: true, activeEra: 100, submittedIn: 90, validatorCount: 200, targets, ...over });
    const cases = { none: snap([target(), target({ blocked: true })]), fresh: snap([target()], { submittedIn: 100 }),
        offline: snap([target({ elected: true, disabled: true, blocked: true }), target({ elected: true, name: 'Birch' })]), two: snap([target({ elected: true, disabled: true }), target({ elected: true, disabled: true, name: 'Birch' })]) };
    for (const [name, m] of Object.entries(cases)) {
        test(`${name}: says what is so, never "you"`, () => {
            const plain = (o) => renderNominationStatus(m, o).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
            assert.ok(m.banners.length);
            assert.doesNotMatch(plain({ own: false, title: 'Validators this account nominates' }), YOU);
            for (const b of m.banners) { assert.ok(plain({}).includes(b.title), b.title); assert.ok(plain({}).includes(b.text), 'the default stays as it is on My Account'); }
            assert.ok(m.banners.some(b => YOU.test(b.title + b.text)));
        });
    }
    test('the title of no rewards, and a name somebody chose is escaped in the heading, the banner and the row', () => {
        assert.match(renderNominationStatus(cases.none, { own: false }), /This account earns no staking rewards this era/);
        const evil = '<img src=x onerror=alert(1)>', html = renderNominationStatus(snap([target({ elected: true, disabled: true, name: evil })]), { own: false, title: evil });
        const d = new Window({ settings: { disableJavaScriptEvaluation: true } }).document; d.body.innerHTML = html;
        assert.equal(d.querySelectorAll('img').length, 0);
        assert.equal(d.querySelector('h2').textContent.trim(), evil);
    });
});
