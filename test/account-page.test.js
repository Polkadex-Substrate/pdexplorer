// My Account, phase 1: spacing and containment (spec cto-team/design/2026-12-23-account-page-spec.md, section 2) and
// validator earnings instead of a percentage (section 4). Section 5 checks 1 to 6 and 10. The page is drawn from the
// real render functions (helpers/account-page-world.js) and styles.css is read as a cascade at 1280, 375 and 320 px.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { accountPage, walletOf, rewardsOf, rows, stakingAprTile, paintApr, earnings, locksModel, ME, VAL, DAY, NOW } from './helpers/account-page-world.js';
import { declared, declsAt, undrawn, px, RULES } from './helpers/phone-width.js';
import { renderBalanceLocks } from '../lib/balance-locks-view.js';
import { enhanceInputActions } from '../lib/input-actions.js';

const t = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
const WIDTHS = [1280, 375, 320];
const world = (name, fn, opts) => test(name, async () => { const p = await accountPage(opts); try { await fn(p); } finally { await p.close(); } });
// The four sides of a shorthand, in px.
const sides = (v) => { const a = String(v).split(/\s+/).map(x => (x === '0' ? 0 : px(x))); return [a[0], a[1] ?? a[0], a[2] ?? a[0], a[3] ?? a[1] ?? a[0]]; };
const inset = (el, w) => sides(declared(el, 'padding', w) || '0')[3];
const openAll = async (p) => {
    for (const s of ['#wallet-recovery > details', '#wallet-indices > details', '[data-attempt-panel]', '[data-ms-backup]', '.multisig-add']) await p.open(s);
    p.q('[data-add-guardian]').click();
    p.q('[data-owned-index="42"]').click();
    await new Promise(r => setTimeout(r, 20));
};

describe('check 1: recovery and indices sit in padded sections', () => {
    world('both have a .ui-section around them, 24 px in from the card at 1280', (p) => {
        for (const id of ['wallet-recovery', 'wallet-indices']) {
            const s = p.doc.getElementById(id).closest('.ui-section');
            assert.ok(s, `#${id} is outside .ui-section`);
            assert.deepEqual(sides(declared(s, 'padding', 1280)), [24, 24, 24, 24]);
        }
    });
    world('a section whose slot stays empty (no such pallet, a multisig account) is not drawn', (p) => {
        for (const id of ['wallet-recovery', 'wallet-indices']) {
            const slot = p.doc.getElementById(id);
            assert.equal(slot.childNodes.length, 0);
            for (const w of WIDTHS) assert.ok(undrawn(slot, w), `an empty bordered box for #${id} at ${w}`);
        }
    }, { mount: false, tab: 'security' });
});

describe('check 2: every disclosure starts closed', () => {
    world('no details[open] on the first render', (p) => assert.deepEqual(p.qa('#wallet-dashboard details[open]').map(t), []));
    world('a summary is a 44 px row with a mark that says it opens', (p) => {
        for (const s of ['#wallet-recovery summary', '#wallet-indices summary', '[data-attempt-panel] > summary', '[data-ms-backup] > summary', '.multisig-add > summary']) {
            const el = p.q(s);
            for (const w of WIDTHS) {
                assert.equal(declared(el, 'min-height', w), '44px', `${s} at ${w}`);
                assert.equal(declared(el, 'display', w), 'flex', `${s} at ${w}`);
                assert.equal(declared(el, 'align-items', w), 'center', `${s} at ${w}`);
                assert.deepEqual(sides(declared(el, 'padding', w)), [0, 0, 0, 0], `${s} at ${w}`);
            }
        }
        // display: flex drops the browser's own triangle, so the rule draws one.
        const mark = RULES.filter(r => r.selectors.some(x => x.includes('#wallet-dashboard') && /summary::before$/.test(x)));
        assert.ok(mark.some(r => 'content' in r.decls), 'no open/closed mark on the summaries');
        assert.ok(RULES.some(r => r.selectors.some(x => x.includes('[open] > summary::before')) && 'transform' in r.decls), 'the mark does not turn when open');
    });
});

describe('check 3: one field part, every field labelled', () => {
    world('no .scale-field in the dashboard, open or closed; each control has its own label[for]', async (p) => {
        await openAll(p);
        assert.equal(p.qa('#wallet-dashboard .scale-field').length, 0, 'a .scale-field is left');
        const controls = p.qa('#wallet-dashboard input, #wallet-dashboard select, #wallet-dashboard textarea').filter(e => !e.closest('.call-review'));
        assert.ok(controls.length >= 16, `only ${controls.length} fields: recovery or indices did not open`);
        const ids = controls.map(e => e.id);
        assert.equal(new Set(ids).size, ids.length, 'an id is used twice: ' + ids.join(' '));
        for (const e of controls) {
            assert.ok(e.id, 'no id: ' + e.outerHTML);
            const l = p.q(`label[for="${e.id}"]`);
            assert.ok(l && t(l), `#${e.id} has no label`);
            assert.ok(l.classList.contains('ui-field-label') && e.classList.contains('ui-input') && e.closest('.ui-field'), `#${e.id} is not the ui-field part`);
            for (const w of WIDTHS) assert.equal(declared(e, 'min-height', w), '44px', `#${e.id} at ${w}`);
        }
    });
    world('the hooks, the names and the live regions stay', async (p) => {
        await openAll(p);
        for (const s of ['[data-guardian][data-input-kind="address"]', '[data-approvals][data-input-kind="integer"]', '[data-delay]', '[data-recovery-review]', '[data-refresh-recovery]', '[data-lost]', '[data-rescuer]', '[data-check-attempt]',
            '[data-index-number]', '[data-index-lookup]', '[data-index-action]', '[data-index-target][data-input-kind="address"]', '[data-index-review]', '[data-index-scan][role="status"]', '[data-index-status][role="status"]',
            '[data-ms-export]', '[data-ms-import][type="file"]', '#wallet-recovery [role="status"]', '[data-ms-backup] [role="status"]']) assert.ok(p.q(s), 'gone: ' + s);
        const labels = p.qa('#wallet-recovery label, #wallet-indices label, [data-ms-backup] label').map(t);
        assert.deepEqual(labels, ['Restore JSON', 'Guardian 1', 'Guardian 2', 'Approvals needed', 'Delay in blocks', 'Account to recover', 'Rescuer', 'Account index', 'Action', 'Recipient address or index']);
    });
    world('Add and Remove guardian: numbered labels, focus, and no Remove for the last one', async (p) => {
        await p.open('#wallet-recovery > details');
        const names = () => p.qa('[data-guardians] label').map(t);
        assert.deepEqual(names(), ['Guardian 1']);
        const one = p.q('[data-remove-guardian]');
        assert.ok(one.hidden && undrawn(one, 1280), 'Remove guardian shows with one guardian');
        p.q('[data-add-guardian]').click();
        assert.deepEqual(names(), ['Guardian 1', 'Guardian 2']);
        assert.ok(p.doc.activeElement === p.qa('[data-guardian]')[1]);
        assert.ok(!undrawn(p.q('[data-remove-guardian]'), 1280));
        p.q('[data-remove-guardian]').click();
        assert.deepEqual(names(), ['Guardian 1']);
    }, { tab: 'security' });
    world('Paste and contacts still wrap the fields, and the label still names the field', async (p) => {
        await openAll(p);
        const el = p.q('[data-guardian]');
        enhanceInputActions(p.root);
        assert.ok(el.closest('.ia-wrap') && el.closest('.ui-field'), 'the paste wrapper is not inside the field');
        assert.ok(p.q(`label[for="${el.id}"]`));
        p.q('[data-add-guardian]').click();
        assert.deepEqual(p.qa('[data-guardians] label').map(t), ['Guardian 1', 'Guardian 2', 'Guardian 3']);
    });
    world('a hidden part of the forms is not drawn: the new grid does not beat [hidden]', async (p) => {
        for (const w of WIDTHS) for (const s of ['[data-index-controls]', '[data-index-recipient]', '[data-index-more]']) {
            assert.ok(p.q(s).hidden, s);
            assert.ok(undrawn(p.q(s), w), `${s} shows at ${w}`);
        }
        await openAll(p);
        assert.ok(!undrawn(p.q('[data-index-controls]'), 1280), 'an owned index opens its actions');
    }, { tab: 'security' });
    world('the bodies are spaced by the form gap: 16 px between any two parts, and no margins of their own', async (p) => {
        await openAll(p);
        for (const s of ['#wallet-recovery > details > .ui-form', '#wallet-indices > details > .ui-form', '[data-attempt-panel] > .ui-form', '[data-ms-backup] > .ui-form', '[data-index-lookup].ui-form', '[data-index-controls].ui-form', '[data-guardians] > .ui-form']) {
            const el = p.q(s);
            assert.ok(el, 'no ' + s);
            for (const w of WIDTHS) assert.equal(declared(el, 'gap', w), '16px', `${s} at ${w}`);
            for (const c of el.children) if (/^(P|BUTTON|SPAN)$/.test(c.tagName)) assert.deepEqual(sides(declared(c, 'margin', 1280) || '0'), [0, 0, 0, 0], `${c.outerHTML.slice(0, 80)} has its own margin`);
        }
    });
});

describe('check 4: one action per section, one primary on the page', () => {
    world('open or closed: at most one .ui-action per .ui-section, no .validate-primary, Send PDEX the only primary', async (p) => {
        const check = () => {
            for (const s of p.qa('#wallet-dashboard .ui-section')) assert.ok(s.querySelectorAll('.ui-action').length <= 1, Array.from(s.querySelectorAll('.ui-action')).map(t).join(' | '));
            assert.deepEqual(p.qa('#wallet-dashboard .wallet-action-btn.primary').map(e => e.id), ['wallet-act-send']);
            assert.equal(p.qa('#wallet-dashboard .validate-primary').length, 0);
        };
        check();
        await openAll(p);
        check();
        assert.ok(p.q('[data-recovery-review]').classList.contains('ui-action'));
        assert.ok(p.q('[data-index-review]').classList.contains('ui-action'));
        for (const s of ['[data-add-guardian]', '[data-remove-guardian]', '[data-refresh-recovery]', '[data-check-attempt]', '[data-index-more]', '[data-index-lookup] button', '[data-owned-index]', '[data-ms-export]'])
            assert.ok(p.q(s).classList.contains('validate-secondary'), s + ' is not a secondary');
        for (const w of [375, 320]) for (const s of ['[data-refresh-recovery]', '[data-recovery-review]', '[data-index-review]', '[data-ms-export]']) assert.equal(declared(p.q(s), 'width', w), '100%', `${s} at ${w}`);
    });
});

describe('Update identity in the head (rule 8)', () => {
    world('the bar is 4 of 4; the identity button keeps its id in the head as a secondary', (p) => {
        assert.deepEqual(p.qa('#wallet-action-bar > button').map(b => b.id), ['wallet-act-send', 'wallet-act-stake', 'wallet-act-payout', 'wallet-act-unstake']);
        const b = p.q('.wallet-head-actions > #wallet-act-identity');
        assert.ok(b && b.tagName === 'BUTTON' && b.classList.contains('validate-secondary'));
        assert.equal(p.qa('#wallet-act-identity').length, 1);
        assert.equal(t(b), 'Update identity');
        for (const w of [375, 320]) assert.equal(declared(b, 'min-height', w), '44px');
    });
    world('no name yet: Set identity; the word follows a newer copy in place', async (p) => {
        const b = p.q('#wallet-act-identity');
        assert.equal(t(b), 'Set identity');
        b.disabled = true;
        await p.serve(walletOf({ identity: 'New Name' }));
        assert.ok(p.q('#wallet-act-identity') === b, 'the node was replaced');
        assert.equal(t(b), 'Update identity');
        assert.equal(b.disabled, false, 'a good copy did not open the button again');
    }, { wallet: walletOf({ identity: 'Unknown' }) });
    world('a wallet that cannot sign here has no identity button on screen', (p) => {
        assert.ok(undrawn(p.q('#wallet-act-identity'), 1280));
    }, { bar: false });
    world('another account: none at all', (p) => assert.ok(!p.q('#wallet-act-identity')), { isOwn: false });
});

describe('check 5: the total is shown once', () => {
    world('no Total tile in the breakdown; the other three stay', (p) => {
        assert.ok(!p.q('#wallet-dashboard [data-lock-figure="total"]'), 'a second total');
        assert.deepEqual(p.qa('#wallet-dashboard [data-lock-figure]').map(e => e.getAttribute('data-lock-figure')), ['transferable', 'locked', 'reserved']);
        assert.equal(t(p.q('#wallet-total-value')), '300.0000 PDEX');
    });
    test('without the page of the wallet: all four tiles', () => {
        for (const o of [{}, { page: 'account' }]) assert.match(renderBalanceLocks(locksModel(), { helpIcon: () => '', ...o }), /data-lock-figure="total" title="300 PDEX">300 <span class="unit">PDEX</);
    });
});

describe('check 6: an even rhythm on a 4 px grid', () => {
    world('24 px between the blocks and nothing added by a block itself, at every width', (p) => {
        for (const w of WIDTHS) {
            assert.equal(declared(p.root, 'gap', w), '24px');
            for (const g of p.qa('.wallet-grid')) {
                assert.equal(declared(g, 'gap', w), '24px');
                assert.equal(declared(g, 'align-items', w), 'start', 'an empty card stretches to its neighbour');
            }
            for (const s of ['.multisig-panel', '.wallet-advanced', '.wallet-validator-card', '.balance-locks', '.wallet-action-bar']) {
                const el = p.q('#wallet-dashboard ' + s);
                assert.deepEqual(sides(declared(el, 'margin', w)), [0, 0, 0, 0], `${s} at ${w}`);
                // The page's own margin: 0 (an id selector) also resets a class rule's margin-bottom; a rule that beats it would show here.
                for (const r of RULES) if ('margin-top' in r.decls || 'margin-bottom' in r.decls) for (const x of r.selectors) if (x.includes('#') && el.matches(x)) assert.fail(`${x} adds a margin to ${s}`);
                if (declared(el, 'margin-bottom', w) != null) assert.ok(RULES.some(r => r.decls.margin === '0' && r.selectors.some(x => x.includes('#') && el.matches(x))), `${s} keeps its margin-bottom`);
            }
        }
    });
    world('an empty slot takes no room', (p) => {
        const slot = p.q('#wallet-nominations-slot');
        assert.equal(slot.childNodes.length, 0);
        for (const w of WIDTHS) assert.ok(undrawn(slot, w));
    });
    world('the tiles: 24 px in at 1280; flush with the card on a phone, two columns at 375, one at 320; a balance tile with its sentence has the whole width', (p) => {
        for (const g of p.qa('#wallet-dashboard .staking-summary-grid')) {
            assert.deepEqual(sides(declared(g, 'padding', 1280)), [24, 24, 24, 24]);
            for (const w of WIDTHS) assert.equal(declared(g, 'gap', w), '12px');
            for (const w of [375, 320]) assert.deepEqual(sides(declared(g, 'padding', w)), [16, 0, 16, 0]);
            assert.equal(declared(g, 'grid-template-columns', 375), g.classList.contains('acct-tiles') ? 'minmax(0, 1fr)' : 'repeat(2, minmax(0, 1fr))');
            assert.equal(declared(g, 'grid-template-columns', 320), 'minmax(0, 1fr)');
        }
    });
    world('one inset on a phone: the sections, their header and the head line up with the card padding', (p) => {
        for (const w of [375, 320]) {
            for (const s of p.qa('.wallet-advanced > .ui-section')) {
                assert.deepEqual(sides(declared(s, 'padding', w)), [16, 0, 16, 0], `at ${w}`);
                assert.equal(inset(s.parentElement, w), 16);
            }
            for (const s of ['.wallet-advanced > .list-header', '#wsec-head > .list-header', '.wallet-head-address', '.balance-locks > .list-header', '.lock-groups']) assert.equal(inset(p.q(s), w), 0, `${s} at ${w}`);
        }
    });
    test('the new rules use multiples of 4 px', () => {
        const bad = [];
        for (const r of RULES) for (const s of r.selectors) {
            if (!/^#wallet-dashboard|^\.wallet-advanced|^\.wallet-validator-card$/.test(s)) continue;
            for (const prop of ['gap', 'margin', 'padding', 'min-height', 'row-gap', 'column-gap']) for (const m of String(r.decls[prop] || '').matchAll(/(\d+)px/g)) if (Number(m[1]) % 4) bad.push(`${s} { ${prop}: ${r.decls[prop]} }`);
        }
        assert.deepEqual(bad, []);
        assert.equal(declsAt('#wallet-dashboard .wallet-grid', 1280)['align-items'], 'start');
    });
    test('the shared parts are as they were on every other page', () => {
        assert.equal(declsAt('.staking-summary-grid', 1280).padding, '22px 24px');
        assert.equal(declsAt('.staking-summary-grid', 375)['grid-template-columns'], 'repeat(auto-fit, minmax(150px, 1fr))');
        assert.equal(declsAt('.wallet-grid', 1280).gap, '20px');
        assert.equal(declsAt('.wallet-grid', 1280)['align-items'], undefined);
        assert.equal(declsAt('.scale-field', 1280).margin, '10px 0');
        assert.equal(declsAt('.validate-disclosure summary', 1280).display, undefined);
        assert.equal(declsAt('.multisig-panel.list-container', 1280)['margin-bottom'], '24px');
        assert.equal(declsAt('.balance-locks', 1280)['margin-bottom'], '20px');
    });
});

describe('check 10: validator earnings, never a percentage', () => {
    const nominated = (over = {}) => ({ ...walletOf(), staking: { ...walletOf().staking, isValidator: false, isNominator: true, nominating: [{ address: VAL, name: 'Val' }] }, ...over });
    const aprOf = async (wallet, rewards, o = {}) => { const p = await accountPage({ wallet, rewards }); try { paintApr(p.doc, { wallet, rewards, ...o }); return { body: t(p.q('#wallet-apr-body')), title: t(p.q('#wallet-apr-card h2')) }; } finally { await p.close(); } };
    test('a validator: the sum, the payouts and why it is not a return; no %', async () => {
        const { body, title } = await aprOf(walletOf(), rewardsOf());
        assert.equal(body, 'Validator earnings, 30d: 30.0000 PDEX (20 payouts). This can include commission from nominators, so it is not a return on the 200.0000 PDEX bonded.');
        assert.equal(title, 'Validator earnings');
    });
    test('every period: no %, and the sum of that period', async () => {
        for (const [days, want] of [[7, '7d: 9.0000 PDEX (6 payouts)'], [90, '90d: 30.0000 PDEX'], [0, 'all-time: 30.0000 PDEX']]) {
            const { body } = await aprOf(walletOf(), rewardsOf(), { days });
            assert.ok(!body.includes('%') && body.includes(want), body);
        }
    });
    test('known from the rows alone (waiting for a seat, or no staking facts): still no %', async () => {
        const w = walletOf({ staking: { ...walletOf().staking, isValidator: false } });
        assert.ok(!(await aprOf(w, rewardsOf())).body.includes('%'));
    });
    test('known from the chain read alone, its rows not attributed: no %', async () => {
        const w = walletOf({ staking: { ...walletOf().staking, isValidator: false } });
        const { body } = await aprOf(w, rewardsOf({ claimed: rows(5, { validator: null }) }), { validates: ME });
        assert.match(body, /^Validator earnings, 30d/);
        assert.ok(!body.includes('%'));
    });
    test('a nominator keeps Average APR, one %', async () => {
        const { body, title } = await aprOf(nominated(), rewardsOf({ claimed: rows(20, { validator: VAL }), apr: { bondedAmount: 200, apr30d: 17.42 } }));
        assert.equal((body.match(/%/g) || []).length, 1);
        assert.match(body, /^Average APR, 30d: 17\.42%\. /);
        assert.equal(title, 'Average APR');
    });
    test('a nominator who validated earlier: the recent period has a rate, a period with own-validator payouts has none', async () => {
        const claimed = [...rows(10, { validator: VAL }), { era: 700, amount: 50, validator: ME, timestamp: NOW - 60 * DAY }];
        const r = rewardsOf({ claimed, apr: { bondedAmount: 200, apr30d: 12, apr90d: 99, aprAll: 99 } });
        assert.match((await aprOf(nominated(), r)).body, /12\.00%/);
        const { body } = await aprOf(nominated(), r, { days: 90 });
        assert.ok(!body.includes('%'), body);
        assert.match(body, /^Staking earnings, 90d: 65\.0000 PDEX \(11 payouts\)\. This can include commission/);
    });
    test('not known: the sum only, no rate and no claim about commission', async () => {
        const w = walletOf({ staking: { ...walletOf().staking, isValidator: false } });
        const { body, title } = await aprOf(w, rewardsOf({ claimed: rows(5, { validator: null }) }));
        assert.equal(body, 'Staking earnings, 30d: 7.5000 PDEX (5 payouts). No rate is shown: we could not check who paid them.');
        assert.equal(title, 'Staking earnings');
    });
    test('/staking-rewards: a validator has a sum and the reason, a nominator the rate', () => {
        const v = stakingAprTile(rewardsOf());
        assert.ok(!v.includes('%'), v);
        for (const s of ['Validator earnings, 30d', '30.0000 PDEX', '20 payouts. This can include commission from nominators, so it is not a return on the 200.0000 PDEX bonded.']) assert.ok(v.includes(s), v);
        const n = stakingAprTile(rewardsOf({ claimed: rows(20, { validator: VAL }), apr: { bondedAmount: 200, apr30d: 17.42, apr90d: 16, aprAll: 15 } }));
        assert.match(n, /APR \(30-day\)/);
        for (const s of ['17.42%', '90d 16.00%', 'all 15.00%', '200.0000 PDEX bonded']) assert.ok(n.includes(s), n);
    });
    test('/staking-rewards: old validator payouts keep a nominator\'s 30 day rate and leave out the longer rates; nothing recent falls back', () => {
        const claimed = [...rows(3, { validator: VAL }), { era: 700, amount: 50, validator: ME, timestamp: NOW - 60 * DAY }];
        const n = stakingAprTile(rewardsOf({ claimed, apr: { bondedAmount: 200, apr30d: 17.42, apr90d: 99, aprAll: 98 } }));
        assert.ok(n.includes('17.42%') && !n.includes('99.00%') && !n.includes('98.00%'), n);
        const old = stakingAprTile(rewardsOf({ claimed: rows(2, { timestamp: NOW - 60 * DAY }), apr: { bondedAmount: 200, apr30d: null, apr90d: 50, aprAll: 50 } }));
        assert.ok(old.includes('Validator earnings, 90d') && !old.includes('%'), old);
        assert.match(stakingAprTile(rewardsOf({ claimed: [], apr: { bondedAmount: 200, apr30d: null, apr90d: null, aprAll: null } })), /APR \(30-day\)/, 'no payouts at all: the card as before');
    });
    test('the role rule', () => {
        assert.equal(typeof earnings.earningsRole, 'function', 'lib/validator-earnings.js is missing');
        const role = (claimed, o = {}) => earnings.earningsRole({ address: ME, claimed, now: NOW, days: 30, ...o });
        assert.equal(role(rows(2)), 'validator');
        assert.equal(role(rows(2, { validator: VAL })), 'nominator');
        assert.equal(role(rows(2, { validator: VAL }), { validates: true }), 'validator');
        assert.equal(role(rows(2, { validator: null })), 'unknown');
        assert.equal(role(rows(2, { validator: null }), { nominates: true }), 'nominator');
        assert.equal(role(rows(2, { validator: null }), { unclaimed: rows(1) }), 'validator');
    });
    test('no long dashes in the copy', async () => {
        for (const r of [rewardsOf(), rewardsOf({ claimed: rows(5, { validator: null }) })]) assert.ok(!/[\u2013\u2014]/.test((await aprOf(walletOf({ staking: { ...walletOf().staking, isValidator: false } }), r)).body + stakingAprTile(r)));
    });
});
