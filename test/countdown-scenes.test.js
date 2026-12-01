// The countdown preview scenes (cto-team/plans/2026-11-29-unstaking-countdown.md sections 8 and 12.8: prefix countdown-,
// 1280 and 375, dark, own account connected, fixed scene clock). Each scene is built in-process through
// tools/preview-scenes.mjs sceneWorld('countdown', id) and checked here for the state it is for. A timer never shows a
// button: the scenes with a waiting countdown have none, and every withdraw or unlock button comes from the model.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

const sceneWorld = async (id) => (await import('../tools/preview-scenes.mjs')).sceneWorld('countdown', id);
const words = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
const DASH = /[\u2013\u2014]/;

const SCENES = {
    'locks-one-chunk-days': (w) => { assert.match(words(w.q('#wallet-locks-slot')), /You can withdraw it here in about 3 days 4 hours \(\d{4}-\d\d-\d\d\)\./); },
    'locks-one-chunk-hours': (w) => { assert.match(words(w.q('#wallet-locks-slot')), /in about 5 hours 20 minutes \(/); },
    'locks-three-chunks': (w) => {
        const line = w.qa('#wallet-locks-slot li.lock-row').find(li => words(li.querySelector('.lock-name')) === 'Unstaking').querySelector('.lock-line');
        assert.equal(line.querySelectorAll('.cd-block').length, 4, 'three CD-11 parts and the CD-12 total, each a block');
        assert.match(words(line), /All [\d,.]+ PDEX: in about /);
    },
    'locks-waiting': (w) => {
        const li = w.qa('#wallet-locks-slot li.lock-row').find(x => words(x.querySelector('.lock-name')) === 'Unstaking');
        assert.equal(words(li.querySelector('.lock-line')), 'You can withdraw it here any moment now: waiting for the next era. Use Reload this section to check.');
        assert.equal(words(li.querySelector('.ui-chip')), 'Any moment now');
        assert.equal(w.qa('[data-lock-action="withdraw"]').length, 0);
    },
    'locks-ready-and-pending': (w) => {
        assert.equal(w.qa('[data-lock-action="withdraw"]').length, 1, 'B1 from the chain');
        assert.match(words(w.q('#wallet-locks-slot')), /You can withdraw it here in about /);
    },
    'popup-chunks': (w) => {
        const m = w.q('#unstake-modal');
        assert.equal(m.querySelectorAll('#unstake-chunks .cd-block').length, 3, 'two chunks and the total');
        assert.equal(w.q('#unstake-withdrawable-row').style.display, 'none');
        assert.equal(w.q('#submit-withdraw-tx-btn').style.display, 'none');
    },
    'popup-ready': (w) => {
        assert.notEqual(w.q('#submit-withdraw-tx-btn').style.display, 'none', 'the read says withdrawable');
        assert.equal(w.qa('#unstake-chunks .cd-block').length, 1, 'one still pending');
    },
    'stashes-unlocking': (w) => {
        const cds = w.qa('#stashes-list [data-cd-form="next"]');
        assert.ok(cds.length >= 2, 'two stash rows unlocking');
        for (const c of cds) { assert.equal(c.getAttribute('aria-live'), 'off'); assert.match(words(c), /PDEX unlocking, next ready in about /); }
        assert.ok(w.qa('#stashes-list .stashes-chunks .cd-block').length >= 3, 'one row expanded with two chunks and the total');
    },
    'manage-unbonding': (w) => {
        const t = words(w.q('p.validate-unbonding'));
        assert.match(t, /Ready in about 3 days \(/);
        assert.match(t, /Ready within about a day \(/);
        assert.doesNotMatch(t, /hour|minute/);
    },
    'democracy-conviction': (w) => {
        const li = w.qa('#wallet-locks-slot li.lock-row').find(x => words(x.querySelector('.lock-name')) === 'Democracy votes');
        assert.deepEqual(Array.from(li.querySelectorAll('.lock-child')).map(c => c.getAttribute('data-lock-key').split(':')[1]), ['prior', 'held']);
        for (const c of li.querySelectorAll('.lock-line .lock-cd')) assert.match(words(c), /^About .+ left \(\d{4}-\d\d-\d\d\)\.$/);
    },
    'democracy-running': (w) => {
        const li = w.qa('#wallet-locks-slot li.lock-row').find(x => words(x.querySelector('.lock-name')) === 'Democracy votes');
        assert.match(words(li.querySelector('.lock-row-main > .lock-line .lock-cd')), /left at the earliest .*: a winning vote with conviction stays locked longer\.$/);
        assert.match(words(li.querySelector('.lock-child .lock-cd')), /^It ends in about .+\. If your side wins, your vote then stays locked about \d+ days more\.$/);
        assert.ok(li.querySelector('[data-lock-action="democracy-cancel"]'), 'B5');
    },
    'democracy-waiting': (w) => {
        const li = w.qa('#wallet-locks-slot li.lock-row').find(x => words(x.querySelector('.lock-name')) === 'Democracy votes');
        assert.ok(Array.from(li.querySelectorAll('.lock-cd')).some(c => words(c) === 'Any moment now: waiting for the chain. Use Reload this section to check.'));
        assert.ok(Array.from(li.querySelectorAll('.ui-chip')).some(c => words(c) === 'Any moment now'));
        assert.equal(li.querySelectorAll('[data-lock-action="democracy-unlock"]').length, 0);
    },
    'council-bond': (w) => {
        const t = words(w.q('#wallet-locks-slot'));
        assert.match(t, /The next council election is in about .+ \(\d{4}-\d\d-\d\d\)\./);
        assert.match(t, /No end date: it stays for as long as your vote stands, also across elections\./);
    },
    'far-lock': (w) => { assert.match(words(w.q('#wallet-locks-slot')), /About 958 days left \(/); }
};

describe('countdown- preview scenes', () => {
    for (const [id, check] of Object.entries(SCENES)) {
        test(`${id}: no primary, no dash, the scene's state`, async () => {
            const w = await sceneWorld(id);
            const cds = Array.from(w.doc.querySelectorAll('[data-cd-eta], .lock-cd, .cd-block'));
            assert.ok(cds.length > 0, 'the scene shows a countdown');
            for (const c of cds) assert.doesNotMatch(words(c), DASH);
            check(w);
        });
    }
});
