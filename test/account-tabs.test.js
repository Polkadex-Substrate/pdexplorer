// My Account in four tabs (spec cto-team/design/2026-12-23-account-page-spec.md, section 3 and checks 7, 8 and 9 of
// section 5). The page's own functions run over happy-dom (helpers/account-tabs-world.js); styles.css is read as a cascade.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { tabsPage, staker, txt, flush, ME, OTHER, VAL, MULTI, S2, S3 } from './helpers/account-tabs-world.js';
import { stakingAprTile, rewardsOf, rows } from './helpers/account-page-world.js';
import { declared, undrawn, declsAt, px } from './helpers/phone-width.js';
import { addr } from './helpers/wallet-world.js';
import { paintResetNote, resetBody } from '../lib/saved-data-reset.js';
import { readRepo } from './helpers/source.js';
import { walletValidatorCard } from '../lib/validator-delegate.js';
import { createWalletSections } from '../lib/wallet-sections.js';

const page = (name, fn, opts) => test(name, async () => { const p = await tabsPage(opts); try { await fn(p); } finally { await p.close(); } });
const at = (tab) => ({ start: `/wallet/${ME}?tab=${tab}` });
const FOUR = ['Overview', 'Activity', 'Multisig', 'Security'];
const names = (p) => p.tabs().map(t => txt(t).split(' ')[0]);
const count = (p, start) => p.log.urls.filter(u => u.startsWith(start)).length;

describe('check 7: four tabs over one panel each', () => {
    page('the roles, the names, and the panel each tab controls', (p) => {
        assert.deepEqual(names(p), FOUR);
        assert.equal(p.qa('#wallet-dashboard [role="tablist"]').length, 1);
        assert.ok(p.q('[role="tablist"]').getAttribute('aria-label'));
        for (const t of p.tabs()) {
            const panel = p.doc.getElementById(t.getAttribute('aria-controls'));
            assert.ok(panel, `${txt(t)} controls nothing`);
            assert.equal(panel.getAttribute('role'), 'tabpanel');
            assert.equal(panel.getAttribute('aria-labelledby'), t.id);
            assert.equal(panel.hidden, t.getAttribute('aria-selected') !== 'true');
            assert.equal(t.getAttribute('tabindex'), t.getAttribute('aria-selected') === 'true' ? '0' : '-1');
        }
        assert.equal(p.selected(), 'Overview');
        assert.equal(p.shown().length, 1);
    });
    for (const [query, want] of [['?tab=security', 'Security'], ['?tab=activity', 'Activity'], ['?tab=multisig', 'Multisig'], ['?tab=x', 'Overview'], ['?tab=overview', 'Overview'], ['?tab=', 'Overview'], ['?tab=__proto__', 'Overview']])
        page(`${query} opens ${want}`, (p) => { assert.equal(p.selected(), want); assert.equal(p.shown().length, 1); }, { start: `/wallet/${ME}${query}` });
    page('the head, the tiles and the action bar stay above the tabs; each section is in its own panel', (p) => {
        for (const s of ['#wsec-head', '#wsec-summary', '#wallet-action-bar', '#wallet-act-identity', '#wallet-switch-btn']) assert.equal(p.panelOf(s), 'above', s);
        const where = { Overview: ['#wallet-locks-slot', '#wallet-nominations-slot', '#wallet-apr-card', '#wallet-apr-body', '#wallet-validator-slot'], Activity: ['#wsec-rewards', '#wallet-recent-rewards-table', '#wsec-recent-tx', '#wallet-recent-tx-table'],
            Multisig: ['#wallet-multisig-slot', '#wallet-multisig-pending', '#wallet-multisig-calc'], Security: ['#wallet-advanced-section', '#wallet-proxy-list', '#wallet-proxy-add', '#wallet-recovery', '#wallet-indices'] };
        for (const [tab, list] of Object.entries(where)) for (const s of list) assert.equal(p.panelOf(s), tab, s);
        const follows = (a, b) => !!(p.q(a).compareDocumentPosition(p.q(b)) & 4);
        assert.ok(follows('#wallet-action-bar', '[role="tablist"]'));
        assert.ok(follows('#wallet-multisig-slot', '#wallet-multisig-pending') && follows('#wallet-multisig-pending', '#wallet-multisig-calc'));
    });
    page('one card title per card, h2; the sections in it h3', async (p) => {
        await p.pick('Multisig');
        const h2 = p.qa('#wallet-dashboard h2').map(txt);
        for (const w of ['Multisig wallets', 'Validator', 'Your validators', 'Recent Staking Rewards', 'Recent Transactions']) assert.ok(h2.some(h => h.startsWith(w)), `${w} is not an h2: ${h2.join(' | ')}`);
        for (const w of ['Proxies', 'Multisig address calculator']) assert.ok(p.qa('#wallet-dashboard h3').map(txt).includes(w), w);
        assert.equal(new Set(p.qa('#wallet-dashboard [id]').map(e => e.id)).size, p.qa('#wallet-dashboard [id]').length, 'an id is used twice');
    }, { validates: true });
});

describe('the tab in the address', () => {
    page('a click replaces the address and adds no history entry; Overview has no ?tab', async (p) => {
        const entries = p.win.history.length, state = { scrollKey: 'k1' };
        p.win.history.replaceState(state, '', p.url());
        for (const [tab, url] of [['Activity', `/wallet/${ME}?tab=activity`], ['Security', `/wallet/${ME}?tab=security`], ['Overview', `/wallet/${ME}`]]) {
            await p.pick(tab);
            assert.equal(p.selected(), tab);
            assert.equal(p.url(), url);
            assert.deepEqual(p.win.history.state, state, 'the entry lost its scroll position');
        }
        assert.equal(p.log.pushed, 0);
        assert.equal(p.win.history.length, entries);
    });
    page('another parameter stays; a #section left from a link goes with its tab', async (p) => {
        await p.pick('Activity');
        assert.equal(p.url(), `/wallet/${ME}?wc=0&tab=activity`);
    }, { start: `/wallet/${ME}?wc=0&tab=security#wallet-advanced-section` });
    page('away and back: the tab in the address is the one shown', async (p) => {
        await p.pick('Activity');
        await p.go('validators');
        p.win.history.replaceState(null, '', `/wallet/${ME}?tab=activity`);   // the browser has switched the entry
        p.win.dispatchEvent(new p.win.Event('popstate'));
        await flush();
        assert.equal(p.selected(), 'Activity');
        p.win.history.replaceState(null, '', `/wallet/${ME}`);
        p.win.dispatchEvent(new p.win.Event('popstate'));
        await flush();
        assert.equal(p.selected(), 'Overview');
    });
    page('another wallet and Disconnect start clean', async (p) => {
        p.srv.connected = addr(21); p.srv.revision++;
        await p.go('wallet/' + addr(21));
        assert.equal(p.selected(), 'Overview');
        await p.pick('Security');
        p.q('#wallet-disconnect-btn').click();
        await flush();
        assert.ok(p.q('#picker'));
        assert.equal(p.url(), '/wallet');
    }, at('security'));
    page('/wallet?tab=security goes to the connected account with its tab', (p) => {
        assert.equal(p.url(), `/wallet/${ME}?tab=security`);
        assert.equal(p.selected(), 'Security');
    }, { start: '/wallet?tab=security' });
    page('?proxy=Staking (Add a staking proxy) reaches the form, filled, with Security open', (p) => {
        assert.equal(p.selected(), 'Security');
        assert.equal(p.q('#proxy-add-type').value, 'Staking');
        assert.ok(p.log.scrolled.some(s => s.id === 'wallet-proxy-add') && !p.log.scrolled.some(s => s.hidden), 'scrolled to a hidden form');
    }, { start: '/wallet?proxy=Staking' });
    for (const [query, tab, type] of [['?tab=security&proxy=Staking', 'Security', 'Staking'], ['?tab=multisig', 'Multisig', 'Any']])
        page(`/wallet${query} with no wallet connected: the wallet picked opens there`, async (p) => {
            assert.ok(p.q('#picker'));
            p.ctx.selectWallet(ME, 'polkadot-js');
            await flush();
            assert.equal(p.url(), `/wallet/${ME}${query}`);
            assert.equal(p.selected(), tab);
            assert.equal(p.q('#proxy-add-type').value, type);
        }, { start: '/wallet' + query, connected: null });
    page('Connect wallet in the header, pressed there, keeps them too', async (p) => {
        p.ctx.connectWallet();
        await flush();
        p.ctx.selectWallet(ME, 'polkadot-js');
        await flush();
        assert.equal(p.url(), `/wallet/${ME}?tab=security&proxy=Staking`);
    }, { start: '/wallet?tab=security&proxy=Staking', connected: null });
    page('another wallet chosen on a dashboard starts on Overview', async (p) => {
        p.ctx.selectWallet(addr(21));
        await flush();
        assert.equal(p.url(), `/wallet/${addr(21)}`);
    }, at('security'));
    page('the page stays out of search under any tab: the canonical has no query', (p) => {
        assert.ok(p.log.routes.length);
        for (const [, canonical] of p.log.routes) assert.ok(!/\?/.test(canonical || ''), canonical);
    }, at('activity'));
});

describe('the keyboard', () => {
    page('arrows, Home and End move the selection and the focus, round the ends', async (p) => {
        assert.ok(p.tab('Overview'), 'no Overview tab');
        p.tab('Overview').focus();
        for (const [key, want] of [['ArrowRight', 'Activity'], ['ArrowRight', 'Multisig'], ['ArrowLeft', 'Activity'], ['End', 'Security'], ['ArrowRight', 'Overview'], ['ArrowLeft', 'Security'], ['Home', 'Overview']]) {
            const e = await p.key(key);
            assert.equal(p.selected(), want, key);
            assert.ok(p.doc.activeElement === p.tab(want), `${key}: the focus is not on ${want}`);
            assert.ok(e.defaultPrevented);
        }
        const other = await p.key('ArrowRight', { altKey: true });
        assert.ok(!other.defaultPrevented && p.selected() === 'Overview', 'Alt+Arrow is the browser\'s Back');
        assert.ok(!(await p.key('a')).defaultPrevented);
    });
    page('hidden panels are not drawn, so nothing in them takes the focus; the row scrolls in itself at 44 px', async (p) => {
        assert.equal(p.tabs().length, 4);
        for (const w of [1280, 375, 320]) {
            for (const panel of p.qa('[role="tabpanel"]')) {
                assert.equal(undrawn(panel, w), !!panel.hidden, `${panel.id} at ${w}`);
                if (!panel.hidden) assert.equal(declared(panel, 'gap', w), '24px');
            }
            const row = p.q('[role="tablist"]');
            assert.equal(declared(row, 'overflow-x', w), 'auto');
            assert.ok(px(declared(row, 'min-width', w)) === 0 || declared(row, 'min-width', w) === '0', 'the row can push the page wide');
            for (const t of p.tabs()) { assert.equal(declared(t, 'min-height', w), '44px'); assert.equal(declared(t, 'flex', w), '0 0 auto'); }
        }
    });
});

describe('whose account it is', () => {
    page('another account: Overview and Activity only; ?tab=security shows Overview; no form, and no search of its history', (p) => {
        assert.deepEqual(names(p), ['Overview', 'Activity']);
        assert.equal(p.selected(), 'Overview');
        for (const s of ['#wallet-advanced-section', '#wallet-multisig-slot', '#wallet-multisig-calc']) assert.ok(!p.q(s), s);
        assert.equal(p.log.discover, 0);
    }, { start: `/wallet/${OTHER}?tab=security` });
    page('no wallet connected: the same two', (p) => assert.deepEqual(names(p), ['Overview', 'Activity']), { connected: null, start: `/wallet/${ME}?tab=multisig` });
    page('my own account, read only here: all four', (p) => {
        assert.deepEqual(names(p), FOUR);
        assert.equal(p.panelOf('.wallet-readonly-callout'), 'above');
        assert.equal(p.selected(), 'Security');
    }, { injected: false, ...at('security') });
});

describe('another account: its proxies and pending multisig calls, read-only, when there are any', () => {
    const CALL = { callHash: '0x' + '11'.repeat(32), approvals: [S2], depositor: S2, when: { height: 5 } }, PROXY = { delegate: VAL, proxyType: 'Staking', delay: 0 };
    const other = { start: `/wallet/${OTHER}` }, slot = '#wallet-public-section', offers = (p) => p.qa(`${slot} button, ${slot} input, ${slot} select, ${slot} textarea`).length;
    const open = (p) => p.qa(`${slot} section`).filter(s => !s.hidden).map(s => txt(s.querySelector('h3')));
    page('a multisig: its pending calls, in Overview, with nothing to sign', (p) => {
        assert.equal(p.panelOf(slot), 'Overview');
        assert.ok(!p.q(slot).hidden);
        assert.equal(txt(p.q(`${slot} h2`)), 'Proxies and multisig');
        assert.deepEqual(open(p), ['Pending multisig approvals']);
        assert.equal(p.qa(`${slot} .ms-pending-table tbody tr`).length, 1);
        assert.equal(offers(p), 0);
    }, { ...other, pending: [CALL] });
    page('any account: its proxies, with no Remove', (p) => {
        assert.deepEqual(open(p), ['Proxies']);
        assert.equal(p.qa(`${slot} .proxy-table tbody tr`).length, 1);
        assert.equal(offers(p), 0);
    }, { ...other, proxies: [PROXY] });
    page('both, with no wallet connected; a multisig saved here says how to open it', (p) => {
        assert.deepEqual(open(p), ['Proxies', 'Pending multisig approvals']);
        assert.match(txt(p.q(`${slot} .ms-pending-foot`)), /switch to this multisig wallet\.$/);
        assert.ok(!/[\u2013\u2014]/.test(p.q(slot).textContent));
    }, { start: `/wallet/${MULTI.address}`, connected: null, saved: [MULTI], pending: [CALL], proxies: [PROXY] });
    page('neither: no card, and no gap where it would be', (p) => {
        assert.ok(p.q(slot) && p.q(slot).hidden);
        assert.ok(undrawn(p.q(slot), 1280));
        assert.equal(count(p, '/api/proxies/'), 1);
        assert.equal(count(p, '/api/multisigs/'), 1);
    }, other);
    page('a read that fails says so and can be tried again; it does not claim there is nothing', (p) => {
        assert.deepEqual(open(p), ['Proxies']);
        assert.match(txt(p.q('#wallet-proxy-list')), /^ERR proxies down/);
    }, { ...other, proxies: new Error('proxies down') });
    page('my own account that is no multisig: no pending section, before the read or after it', async (p) => {
        await p.pick('Multisig');
        assert.ok(!p.q(slot));
        assert.equal(p.q('#wallet-multisig-pending').innerHTML, '');
        assert.ok(undrawn(p.q('#adv-pending-section'), 1280));
    });
});

describe('check 8: typed input stays, figures do not', () => {
    const type = (p, sel, v) => { const el = p.q(sel); assert.ok(el, sel); el.value = v; return el; };
    page('typed in Security, away and back: the same field, the same value', async (p) => {
        const el = type(p, '#proxy-add-delegate', 'esTyped');
        await p.pick('Overview'); await p.pick('Multisig'); await p.pick('Security');
        assert.ok(p.q('#proxy-add-delegate') === el && el.value === 'esTyped');
    }, at('security'));
    page('the live copy lands over the saved one while typing: the fields stay, every figure is the live one', async (p) => {
        assert.equal(txt(p.q('#wallet-total-value')), '111.0000 PDEX');
        assert.equal(p.selected(), 'Security');
        const field = type(p, '#proxy-add-delegate', 'esTyped'), signers = type(p, '#multisig-signers', 'one\ntwo');
        field.focus();
        await p.release();
        assert.ok(p.q('#proxy-add-delegate') === field && field.value === 'esTyped', 'the add-proxy form was rebuilt');
        assert.ok(p.q('#multisig-signers') === signers && signers.value === 'one\ntwo', 'the calculator was rebuilt');
        assert.ok(p.doc.activeElement === field);
        assert.equal(txt(p.q('#wallet-total-value')), '300.0000 PDEX');
        assert.equal(txt(p.q('#wallet-staked-value')), '220.0000 PDEX');
        assert.equal(txt(p.q('#wallet-claimed-value')), '30.0000 PDEX');
        assert.match(txt(p.q('#wallet-unpaid-value')), /^3\.0000 PDEX/);
        assert.equal(txt(p.q('#wallet-head-name')), 'Test Node');
        assert.equal(p.q('#wallet-act-unstake').disabled, false, 'Unstake kept the saved copy\'s state');
        assert.equal(txt(p.q('#wallet-recent-tx-table')), 'TABLE transactions 1');
        assert.equal(txt(p.q('#wallet-recent-rewards-table')), 'TABLE rewards 1');
        assert.equal(p.g.data().balance.total, 300);
        assert.ok(!p.q('#wallet-stale-banner'), 'the saved snapshot banner is still up');
    }, { ...at('security'), hold: true, cached: staker({ identity: 'Unknown', balance: { free: 111, reserved: 0, total: 111, transferable: 0 }, staking: { totalStaked: 0, activeStaked: 0, ledgerRead: 'ok', nominating: [] },
        rewards: { claimedTotal: 0, unpaidTotal: 0, unpaidCount: 0, unclaimedFresh: true, unpaidEntries: [], recentClaimed: [] }, recentTransactions: [] }) });
    page('the page\'s own full refresh keeps the tab, the fields and the open parts, and shows the new balance', async (p) => {
        const field = type(p, '#proxy-add-delegate', 'esTyped');
        const box = p.q('#wallet-recovery > details');
        box.open = true; box.dispatchEvent(new p.win.Event('toggle')); await flush();
        const guardian = type(p, '[data-guardian]', 'esGuardian');
        await p.pick('Multisig');
        const add = p.q('.multisig-add'); add.open = true;
        const name = type(p, '#ms-add-name', 'Ours');
        await p.pick('Security');
        p.srv.wallet = staker({ balance: { free: 90, reserved: 240, total: 330, transferable: 89, transferableAllowDeath: 90 } }); p.srv.head++;
        await p.refresh();
        assert.equal(p.selected(), 'Security');
        assert.ok(p.q('#proxy-add-delegate') === field && field.value === 'esTyped');
        assert.ok(p.q('[data-guardian]') === guardian && guardian.value === 'esGuardian');
        assert.ok(p.q('#ms-add-name') === name && name.value === 'Ours' && add.open);
        assert.equal(txt(p.q('#wallet-total-value')), '330.0000 PDEX');
    }, at('security'));
    page('a failed refresh closes the actions and says so, above the tabs; a good one opens them, in place', async (p) => {
        const field = type(p, '#proxy-add-delegate', 'esTyped');
        p.srv.fail = 'down';
        await p.refresh();
        assert.equal(p.panelOf('#wallet-stale-banner'), 'above');
        assert.ok(p.q('#wallet-act-send').disabled && p.q('#wallet-act-identity').disabled);
        p.srv.fail = null; p.srv.head++;
        await p.refresh();
        assert.ok(!p.q('#wallet-stale-banner') && !p.q('#wallet-act-send').disabled && !p.q('#wallet-act-identity').disabled);
        assert.ok(p.q('#proxy-add-delegate') === field && field.value === 'esTyped');
    }, at('security'));
    page('the node link comes up while a multisig is being added: the search runs, the form stays', async (p) => {
        const name = type(p, '#ms-add-name', 'Ours');
        assert.equal(p.log.discover, 0);
        await p.nodeUp();
        assert.equal(p.log.discover, 1);
        assert.ok(p.q(`[data-multisig="${MULTI.address}"]`), 'the found wallet is not listed');
        assert.ok(p.q('#ms-add-name') === name && name.value === 'Ours');
        p.q('.multisig-discover').click(); await flush();
        assert.equal(p.log.discover, 2);
        assert.ok(p.q('#ms-add-name') === name && name.value === 'Ours', 'Check again cleared the form');
    }, { ...at('multisig'), api: 'down' });
    page('a multisig of mine: call data typed in survives Refresh list and the page\'s refresh', async (p) => {
        const call = type(p, '#multisig-new-call', '0x0102');
        p.q('.multisig-refresh').click(); await flush();
        await p.refresh();
        assert.ok(p.q('#multisig-new-call') === call && call.value === '0x0102');
        assert.equal(p.qa('.multisig-pending-row').length, 1);
    }, { start: `/wallet/${MULTI.address}?tab=multisig`, connected: MULTI.address, saved: [MULTI], chainPending: 1 });
    page('the wallet appears while typing: the action bar takes the read-only note\'s place and works', async (p) => {
        const field = type(p, '#proxy-add-delegate', 'esTyped');
        assert.ok(p.q('.wallet-readonly-callout') && p.q('#wallet-act-identity').hidden);
        p.srv.injected = true;
        await p.refresh();
        assert.ok(!p.q('.wallet-readonly-callout') && !p.q('#wallet-act-identity').hidden);
        p.q('#wallet-act-send').click();
        assert.deepEqual(p.log.opened, ['send']);
        assert.ok(p.q('#proxy-add-delegate') === field && field.value === 'esTyped');
    }, { injected: false, ...at('security') });
    page('a new wallet session draws the page again: a form of the old one could not sign', async (p) => {
        const field = type(p, '#proxy-add-delegate', 'esTyped');
        p.srv.revision++;
        await p.refresh();
        assert.ok(p.q('#proxy-add-delegate') && p.q('#proxy-add-delegate') !== field && p.q('#proxy-add-delegate').value === '');
        assert.equal(p.selected(), 'Security');
    }, at('security'));
});

describe('check 9: the actions work from any tab', () => {
    page('each button opens its dialog from each tab', async (p) => {
        for (const tab of FOUR) {
            await p.pick(tab);
            p.log.opened.length = 0;
            for (const id of ['send', 'stake', 'payout', 'unstake', 'identity']) p.q('#wallet-act-' + id).click();
            assert.deepEqual(p.log.opened, ['send', 'stake', 'payout', 'unstake', 'identity'], tab);
        }
    });
    for (const [kind, want] of [['payout', 'payout'], ['unstake', 'unstake'], ['validators', 'stake:validators'], ['rewards', 'stake:rewards']])
        page(`on Security, a ${kind} intent opens its dialog`, async (p) => {
            assert.equal(p.selected(), 'Security');
            p.ctx.openWalletIntent({ kind });
            await flush();
            assert.deepEqual(p.log.opened, [want]);
        }, at('security'));
    page('the Pay out button and its chip are the same node, untouched by a tab change', async (p) => {
        const b = p.q('#wallet-act-payout');
        b.insertAdjacentHTML('beforeend', '<span class="ui-chip is-wait" id="chip-270">Awaiting signers</span>');
        const chip = p.q('#chip-270');
        await p.pick('Multisig'); await p.pick('Activity');
        assert.ok(p.q('#wallet-act-payout') === b && p.q('#chip-270') === chip);
    });
});

describe('what loads when', () => {
    page('the multisig search and the recovery and indices parts wait for their tab, then start once', async (p) => {
        assert.equal(p.log.discover, 0);
        assert.equal(p.q('#wallet-recovery').childNodes.length, 0);
        await p.pick('Multisig');
        assert.equal(p.log.discover, 1);
        await p.pick('Security');
        const box = p.q('#wallet-recovery > details');
        assert.ok(box && p.q('#wallet-indices > details'));
        await p.pick('Multisig'); await p.pick('Security'); await p.refresh();
        assert.equal(p.log.discover, 1);
        assert.ok(p.q('#wallet-recovery > details') === box);
    });
    page('opened on Security before the node link is up: the parts arrive with it', async (p) => {
        assert.equal(p.q('#wallet-recovery').childNodes.length, 0);
        await p.nodeUp();
        assert.ok(p.q('#wallet-recovery > details') && p.q('#wallet-indices > details'));
        assert.equal(p.log.discover, 0);
    }, { ...at('security'), api: 'down' });
    const chip = (p) => { const tab = p.tab('Multisig'); assert.ok(tab, 'no Multisig tab'); const c = tab.querySelector('.ui-chip'); return c ? txt(c) : null; };
    const mine = (over) => ({ start: `/wallet/${MULTI.address}`, connected: MULTI.address, saved: [MULTI], chainPending: 2, ...over });   // each call is approved by ME
    page('a saved multisig, its signer not known here: the calls are pending, nobody is told they wait; the count follows the chain', async (p) => {
        assert.equal(p.selected(), 'Overview');
        assert.equal(chip(p), '2 pending');
        assert.ok(p.tab('Multisig').querySelector('.ui-chip.is-neutral'), 'amber asks for something');
        p.srv.chainPending = 0;
        await p.pick('Multisig');
        p.q('.multisig-refresh').click(); await flush();
        assert.equal(chip(p), null);
        p.srv.chainPending = 1;
        p.q('.multisig-refresh').click(); await flush();
        assert.equal(chip(p), '1 pending');
    }, mine());
    page('the connected signer has not approved: the calls wait for them', (p) => assert.equal(chip(p), '2 approvals waiting for you'), mine({ accounts: [S2] }));
    page('one of them: one', (p) => assert.equal(chip(p), '1 approval waiting for you'), mine({ accounts: [S3], chainPending: 1 }));
    page('the connected signer has approved them all: nothing is claimed', (p) => {
        assert.equal(p.qa('.multisig-pending-row').length, 2);
        assert.equal(chip(p), null);
    }, mine({ accounts: [ME, OTHER] }));
    page('the wallet connected holds none of its signers: pending', (p) => assert.equal(chip(p), '2 pending'), mine({ accounts: [OTHER] }));
    page('a multisig this browser does not hold: pending, from the read the page already makes', (p) => { assert.equal(chip(p), '1 pending'); assert.equal(count(p, '/api/multisigs/'), 1); },
        { pending: [{ callHash: '0x' + '11'.repeat(32), approvals: [ME], depositor: ME, when: { height: 5 } }] });
    page('nothing waits: no chip', (p) => assert.equal(chip(p), null));
});

describe('the price chart and Network staking are gone from here', () => {
    page('no card, no canvas, no price read; a link to each page', (p) => {
        assert.equal(count(p, '/api/price-history'), 0);
        assert.ok(!p.log.dialogs.includes('chart'));
        for (const s of ['#wsec-price', '#wallet-price-chart-wrap', 'canvas', '#wsec-network', '#wsec-validators', '#wallet-my-validators']) assert.ok(!p.q('#wallet-dashboard ' + s), s);
        assert.equal(p.panelOf('a[href="/price"]'), 'Overview');
        assert.equal(p.panelOf('a[href="/validators"]'), 'Overview');
        assert.equal(txt(p.q('.value-usd')), '$300.00', 'the total lost its dollar value');
    });
    page('the saved snapshot no longer keeps a price history, an old one drops it, and the cookies page says so', (p) => {
        const saved = JSON.parse(p.storage.getItem('pdex_wallet_dashboard:' + ME));
        assert.ok(saved.wallet && !('price' in saved), Object.keys(saved).join());
        const line = readRepo('index.html', import.meta.url).split('\n').find(l => l.includes('<code>pdex_wallet_dashboard:'));
        assert.ok(!/price history/.test(line), line);
    }, { cached: staker() });
});

describe('links land on their tab', () => {
    page('Manage proxies in the balance breakdown opens Security, then scrolls to it', async (p) => {
        p.log.scrolled.length = 0;
        p.q('#k26').click();
        await flush();
        assert.equal(p.selected(), 'Security');
        assert.deepEqual(p.log.scrolled, [{ id: 'wallet-advanced-section', hidden: false }]);
        assert.equal(p.url(), `/wallet/${ME}?tab=security#wallet-advanced-section`);
    });
    test('Reset: "Back them up first" goes to the Multisig tab, and the dialog names it', () => {
        const el = { set innerHTML(v) { this.h = v; }, hidden: true };
        paintResetNote(el, 2);
        assert.match(el.h, /href="\/wallet\?tab=multisig"/);
        assert.match(resetBody(2), /My Account, Multisig, Back up or restore wallets\./);
    });
    test('the validator pages: proxies, the staking proxy and a multisig\'s pending transactions', () => {
        const src = readRepo('lib/validator-manage-view.js', import.meta.url);
        for (const [href, text] of [['/wallet?tab=security', 'Identity and proxies'], ['/wallet?tab=security&amp;proxy=Staking', 'Add a staking proxy'], ['/wallet?tab=multisig', 'Open the wallet page']])
            assert.ok(src.includes(`<a href="${href}" class="item-link" data-spa-link="true">${text}</a>`), text);
    });
    page('with no wallet connected, ?tab=multisig opens the picker on its multisig part', (p) => {
        assert.equal(p.log.picker.at(-1).hash, '#multisig');
    }, { start: '/wallet?tab=multisig', connected: null });
    page('any other way to the picker leaves that part closed', (p) => assert.equal(p.log.picker.at(-1).hash, ''), { start: '/wallet?switch=1' });
});

describe('the review follow-ups', () => {
    test('a secondary button on the page is 44 px at every width, and as it was elsewhere', () => {
        for (const w of [1280, 375, 320]) assert.equal(declsAt('#wallet-dashboard .validate-secondary', w)['min-height'], '44px');
        assert.equal(declsAt('.validate-secondary', 1280)['min-height'], undefined);
    });
    page('a refresh that failed is called by the title on the card: never "Average APR" for a validator', async (p) => {
        assert.equal(txt(p.q('#wallet-apr-title')), 'Validator earnings');
        const { CATCH_UP_CARDS } = await import('../lib/wallet-sections.js');
        const card = CATCH_UP_CARDS.find(c => c.page === 'wallet-apr');
        assert.equal(typeof card.name, 'function', 'the name is fixed');
        assert.equal(card.name(p.doc), 'Validator earnings');
        p.q('#wallet-apr-title').textContent = 'Average APR';
        assert.equal(card.name(p.doc), 'Average APR');
    }, { wallet: staker({ staking: { ...staker().staking, isValidator: true } }) });
    page('a nominator: one line with one rate', (p) => {
        const body = txt(p.q('#wallet-apr-body'));
        assert.equal((body.match(/%/g) || []).length, 1);
        assert.match(body, /^Average APR, 30d: 17\.42%\. /);
        assert.equal(p.qa('#wallet-apr-body > *').length, 1);
    }, { rewards: rewardsOf({ claimed: rows(20, { validator: VAL }), apr: { bondedAmount: 200, apr30d: 17.42, apr90d: 17, aprAll: 17 } }) });
    test('/staking-rewards takes the same live facts as My Account: a validator whose payouts name nobody has no rate, a nominator has one', () => {
        const bare = (staking) => stakingAprTile(rewardsOf({ claimed: rows(5, { validator: null }), apr: { bondedAmount: 200, apr30d: 17.42, apr90d: null, aprAll: null }, staking }));
        const v = bare({ isValidator: true, isNominator: false });
        assert.ok(v.includes('Validator earnings, 30d') && !v.includes('%'), v);
        assert.ok(bare({ isValidator: false, isNominator: true }).includes('17.42%'));
        assert.ok(!bare(undefined).includes('%'), 'not known: no rate');
    });
    test('the Validator card: its frozen markup has the one h3 the page turns into its h2', () => {
        const html = walletValidatorCard({ validating: true, hasKeys: true }, String);
        assert.equal(html.split('<h3>Validator</h3>').length, 2, 'lib/validator-delegate.js changed its title: cardTitle (lib/wallet-sections.js) finds nothing');
        const { cardTitle } = createWalletSections({ data: () => null, setData() {}, fmt: {} });
        assert.equal(cardTitle(html), html.replace('<h3>Validator</h3>', '<h2>Validator</h2>'));
    });
    test('no long dashes in the new copy, nor on the API line it changed', async () => {
        const line = readRepo('public/llms.txt', import.meta.url).split('\n').find(l => l.startsWith('- GET /api/staking-rewards/:address'));
        assert.ok(line && !/[\u2013\u2014]/.test(line), line);
    });
    test('no long dashes in the tabs', async () => {
        const p = await tabsPage();
        try { for (const s of ['[role="tablist"]', '#wallet-apr-card', '.wallet-more']) { assert.ok(p.q(s), s); assert.ok(!/[\u2013\u2014]/.test(p.q(s).textContent)); } } finally { await p.close(); }
    });
});
