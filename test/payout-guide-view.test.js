// #197 the page (spec cto-team/design/payouts-197-199-spec.md, sections 3.2 to 3.5): copy, states, privacy, the flag, the tile, the route.
// Every string below is written out from the spec on purpose, so a change to the copy fails here.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { encodeAddress } from '@polkadot/util-crypto';
import { mountPayoutGuide, loadValidatorStashes } from '../lib/payout-guide-view.js';
import { mountValidatePage } from '../lib/validator-status-view.js';
import { escapeHtml } from '../lib/html-escape.js';
import { readRepo, stripComments } from './helpers/source.js';

const addr = (n, prefix = 88) => encodeAddress(new Uint8Array(32).fill(n), prefix);
const A1 = addr(1), A2 = addr(2), A3 = addr(3), FEE = addr(9), W1 = addr(41), W2 = addr(42);
const FIXTURE = readFileSync(new URL('./fixtures/payout-bot.config.example.json', import.meta.url), 'utf8');
const flush = (n = 5) => new Promise(r => setTimeout(r, n));
const short = (a) => a.slice(0, 8) + '...' + a.slice(-6);
const norm = (s) => String(s).replace(/\s+/g, ' ').trim();

function dom(url = 'http://localhost/validate/payouts') {
    const w = new Window({ url });
    const el = w.document.createElement('div');
    w.document.body.appendChild(el);
    return { w, el, doc: w.document };
}
const some = (v) => ({ isSome: v != null, unwrap: () => v });
const fakeApi = ({ bonded = {}, sizes = {}, boom = false } = {}) => ({ query: { staking: {
    bonded: { multi: async (list) => { if (boom) throw new Error('down'); return list.map(a => some(bonded[a] || null)); } },
    validators: { size: async (a) => ({ toNumber: () => sizes[a] || 0 }) } } } });
const baseDeps = (over = {}) => ({
    esc: escapeHtml, shortAddr: short, account: { status: 'none', address: '' }, isSame: (a, b) => a === b,
    getApi: () => null, waitApi: async () => null, getAccounts: async () => [], ...over
});
async function mount(over = {}, url) {
    const d = dom(url);
    await mountPayoutGuide(d.el, baseDeps(over));
    await flush(20);
    return d;
}
const type = async (d, sel, value) => {
    const f = d.el.querySelector(sel);
    f.value = value;
    f.dispatchEvent(new d.w.Event('input', { bubbles: true }));
    await flush(20);
};
const STASHES = '#payout-guide-stashes', FEEF = '#payout-guide-fee';
const btn = (d, id) => d.el.querySelector(id);
const fileOf = (d) => { const c = d.el.querySelector('#payout-guide-config'); return c ? c.textContent : null; };
const walletDeps = (rows, api = null) => ({
    account: { status: 'connected', address: W1 },
    getAccounts: async () => [{ address: W1, name: 'Main' }, { address: W2, name: 'Second' }],
    waitApi: async () => api || {},
    getApi: () => api,
    readChain: async () => ({ rows })
});
const vrow = (stash, kind = 'validator', over = {}) => ({ stash, account: stash, failed: false, kind, chain: {}, ...over });

describe('3.2: layout and copy', () => {
    test('heading, lead, trust line, six numbered steps with their titles', async () => {
        const d = await mount();
        const t = norm(d.el.textContent);
        assert.equal(d.el.querySelector('h2').textContent.trim(), 'Set up automatic payouts');
        assert.ok(t.includes('Staking rewards are not paid automatically. Someone has to send a payout for every era, and rewards that stay unpaid for 84 eras (about 84 days) are lost. The payout bot is a small open-source program you run on your own server. It pays out for your validators every era and pays the fees from a separate account. A payout also pays that validator\'s nominators.'));
        const trust = d.el.querySelector('.ui-panel.is-info.is-line');
        assert.ok(trust && trust.querySelector('.bx-shield-quarter'));
        assert.equal(norm(trust.textContent), 'The explorer signs nothing here and never asks for a key, a seed or a password. This page only builds a text file in your browser. The fee account\'s key stays on your server.');
        const steps = Array.from(d.el.querySelectorAll('.validate-guide-step'));
        assert.equal(steps.length, 6);
        assert.deepEqual(steps.map(s => norm(s.querySelector('h3').textContent)), [
            '1 Choose your validator stashes', '2 Create a separate fee account', '3 Fund it with a small amount',
            '4 Put the config and the key on your server', '5 Start the bot', '6 Check the log, then go live']);
        steps.forEach((s, i) => assert.equal(s.querySelector('h3 .ui-step').textContent, String(i + 1)));
    });
    test('the step texts, verbatim', async () => {
        const t = norm((await mount()).el.textContent);
        for (const s of [
            'Add stashes', 'One address per line. Commas and spaces also work.',
            'Create a new account in your wallet and use it for nothing else. Never use a stash, a controller or an account that holds your funds. Whoever has this key can spend only what is in this account.',
            'Fee account address (optional)', 'The public address only. The bot checks that the key on your server matches it.',
            'Send it a few PDEX. One payout costs about 0.015 PDEX. The bot stops when the balance falls below minFreeBalance (2 PDEX) and never spends more than maxFeePerDay (1 PDEX) in fees.',
            'Save the fee account\'s secret phrase as one line in a file named fee-account.key, in the same folder as the config, readable only by you (chmod 600). Do this on the server. Do not paste the phrase into any website, this one included.',
            'The file starts in dry run: the bot lists what it would pay and sends nothing. Run docker logs -f polkadex-payout-bot and look for "Dry run: nothing was signed or sent." When the list looks right, set dryRun to false in the config, fill in feeAddress, and restart the bot.'
        ]) assert.ok(t.includes(s), s);
    });
    test('step 5: the Docker and Node 22 command blocks, with Copy, using the repository constant', async () => {
        const d = await mount();
        const pres = Array.from(d.el.querySelectorAll('.validate-cmd-pre')).map(p => p.textContent);
        assert.equal(pres.length, 2);
        const url = 'https://github.com/Polkadex-Substrate/pdexplorer.git';
        assert.equal(pres[0], `git clone ${url} pdexplorer && cd pdexplorer\ndocker build -f payout-bot/Dockerfile -t polkadex-payout-bot .\ndocker run -d --name polkadex-payout-bot --restart unless-stopped -v "$HOME/payout-bot:/bot" polkadex-payout-bot --config /bot/payout-bot.config.json`);
        assert.equal(pres[1], `git clone ${url} pdexplorer && cd pdexplorer && npm ci\nnode payout-bot/index.js --config "$HOME/payout-bot/payout-bot.config.json"`);
        assert.equal(d.el.querySelectorAll('.validate-cmd [data-copy]').length, 2);
        assert.match(norm(d.el.querySelector('#payout-guide-step-5').textContent), /Docker/);
        assert.match(norm(d.el.querySelector('#payout-guide-step-5').textContent), /Node 22/);
    });
    test('foot link: How payouts work to /help/claiming-rewards, an SPA link', async () => {
        const a = (await mount()).el.querySelector('a[href="/help/claiming-rewards"]');
        assert.ok(a);
        assert.equal(a.textContent.trim(), 'How payouts work');
        assert.equal(a.getAttribute('data-spa-link'), 'true');
    });
    test('a back link to Validate', async () => {
        const a = (await mount()).el.querySelector('a.validate-back[href="/validate"]');
        assert.ok(a);
    });
    test('one card, list-container glass', async () => {
        assert.ok((await mount()).el.querySelector('.list-container.glass'));
    });
    test('no dash characters in anything drawn', async () => {
        assert.doesNotMatch((await mount()).el.innerHTML, /[\u2013\u2014]/);
    });
});

describe('3.3: states', () => {
    test('no wallet, nothing typed: only the textarea, the placeholder line, Copy and Download disabled', async () => {
        const d = await mount();
        assert.equal(d.el.querySelectorAll('input[type="checkbox"]').length, 0);
        assert.ok(d.el.querySelector(STASHES));
        assert.equal(fileOf(d), null);
        assert.ok(norm(d.el.textContent).includes('Add at least one validator stash to build the file.'));
        assert.equal(btn(d, '#payout-guide-copy').disabled, true);
        assert.equal(btn(d, '#payout-guide-download').disabled, true);
        assert.equal(d.el.querySelector('.bx-check-circle'), null);
    });
    test('wallet connected without a validator stash: the line above the textarea', async () => {
        const d = await mount(walletDeps([vrow(A1, 'nominator'), vrow(A2, 'inactive')]));
        const line = 'No validator stash in this wallet. Add the stashes you want paid below.';
        assert.ok(norm(d.el.textContent).includes(line));
        assert.equal(d.el.querySelectorAll('input[type="checkbox"]').length, 0);
        assert.ok(d.el.textContent.indexOf(line) < d.el.textContent.indexOf('Add stashes'));
    });
    test('wallet connected with validator stashes: ticked checkboxes with name and short address, in the file', async () => {
        const d = await mount(walletDeps([vrow(A1), vrow(A2, 'nominator'), vrow(A3)]));
        const boxes = Array.from(d.el.querySelectorAll('input[type="checkbox"]'));
        assert.equal(boxes.length, 2);
        assert.ok(boxes.every(b => b.checked));
        const labels = boxes.map(b => norm(d.el.querySelector(`label[for="${b.id}"]`).textContent));
        assert.match(labels[0], new RegExp(short(A1).replace(/\./g, '\\.')));
        assert.deepEqual(JSON.parse(fileOf(d)).validators, [A1, A3]);
        assert.ok(norm(d.el.textContent).includes('2 stashes in the file.'));
        assert.ok(d.el.querySelector('.bx-check-circle'));
        assert.equal(btn(d, '#payout-guide-copy').disabled, false);
        assert.equal(btn(d, '#payout-guide-download').disabled, false);
    });
    test('unticking a wallet stash takes it out of the file; typed stashes follow the wallet ones', async () => {
        const d = await mount(walletDeps([vrow(A1), vrow(A3)]));
        const box = d.el.querySelectorAll('input[type="checkbox"]')[0];
        box.checked = false;
        box.dispatchEvent(new d.w.Event('change', { bubbles: true }));
        await flush(20);
        assert.deepEqual(JSON.parse(fileOf(d)).validators, [A3]);
        assert.ok(norm(d.el.textContent).includes('1 stash in the file.'));
        await type(d, STASHES, A2);
        assert.deepEqual(JSON.parse(fileOf(d)).validators, [A3, A2]);
    });
    test('the wallet stash list uses the stash chain read for the wallet accounts and keeps only validators', async () => {
        const seen = [];
        const rows = await loadValidatorStashes({
            accounts: [{ address: W1, name: 'Main' }, { address: W2, name: 'Second' }], api: {}, shortAddr: short, isSame: (a, b) => a === b,
            readChain: async (api, o) => { seen.push(o.accounts); return { rows: [vrow(A1, 'validator', { account: W1 }), vrow(A2, 'nominator', { account: W2 }), { stash: A3, account: W2, failed: true, kind: null }] }; }
        });
        assert.deepEqual(seen, [[W1, W2]]);
        assert.deepEqual(rows, [{ stash: A1, name: 'Main' }]);
    });
    test('typing valid stashes: the file updates on every change, green check and the count', async () => {
        const d = await mount();
        await type(d, STASHES, A1);
        assert.deepEqual(JSON.parse(fileOf(d)).validators, [A1]);
        assert.ok(norm(d.el.textContent).includes('1 stash in the file.'));
        await type(d, STASHES, `${A1}, ${A2}`);
        assert.equal(fileOf(d), FIXTURE);
        assert.ok(norm(d.el.textContent).includes('2 stashes in the file.'));
        assert.ok(d.el.querySelector('.payout-guide-count.is-ok .bx-check-circle'));
        assert.equal(norm(d.el.textContent).includes('Add at least one validator stash to build the file.'), false);
    });
    test('an invalid address: left out, listed in red under the textarea', async () => {
        const d = await mount();
        await type(d, STASHES, `${A1}\nnot-an-address-at-all`);
        assert.deepEqual(JSON.parse(fileOf(d)).validators, [A1]);
        const red = d.el.querySelector('.payout-guide-invalid.is-error, .is-error.payout-guide-invalid');
        assert.ok(red);
        assert.equal(norm(red.textContent), 'Not a valid Polkadex address: not-an-addre...');
        assert.ok(d.el.querySelector(STASHES).compareDocumentPosition(red) & 4, 'under the textarea');
    });
    test('another network: converted, kept, with the blue note', async () => {
        const d = await mount();
        await type(d, STASHES, addr(1, 42));
        assert.deepEqual(JSON.parse(fileOf(d)).validators, [A1]);
        const note = d.el.querySelector('.ui-panel.is-info.payout-guide-converted');
        assert.ok(note);
        assert.equal(norm(note.textContent), `Shown in Polkadex format: ${A1}.`);
    });
    test('duplicates: kept once, a quiet note, singular and plural', async () => {
        const d = await mount();
        await type(d, STASHES, `${A1} ${A1}`);
        assert.deepEqual(JSON.parse(fileOf(d)).validators, [A1]);
        assert.ok(norm(d.el.querySelector('.payout-guide-duplicates').textContent) === '1 duplicate removed.');
        await type(d, STASHES, `${A1} ${A1} ${A1}`);
        assert.equal(norm(d.el.querySelector('.payout-guide-duplicates').textContent), '2 duplicates removed.');
    });
    test('more than 256: red message, no file, Copy and Download disabled', async () => {
        const many = Array.from({ length: 257 }, (_, i) => encodeAddress(Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? (i >> 8) + 1 : j === 1 ? i & 255 : 7)), 88));
        const d = await mount();
        await type(d, STASHES, many.join('\n'));
        const red = Array.from(d.el.querySelectorAll('.is-error')).find(e => norm(e.textContent) === 'The file can hold up to 256 stashes.');
        assert.ok(red);
        assert.equal(fileOf(d), null);
        assert.equal(btn(d, '#payout-guide-copy').disabled, true);
        assert.equal(btn(d, '#payout-guide-download').disabled, true);
        await type(d, STASHES, many.slice(0, 256).join('\n'));
        assert.equal(btn(d, '#payout-guide-download').disabled, false);
    });
    test('a stash that is not bonded: amber chip and the sentence; it stays in the file', async () => {
        const d = await mount({ getApi: () => fakeApi({ bonded: { [A2]: A2 }, sizes: { [A2]: 3 } }) });
        await type(d, STASHES, `${A1}\n${A2}`);
        await flush(20);
        const chip = d.el.querySelector('.ui-chip.is-wait');
        assert.ok(chip);
        assert.equal(chip.textContent.trim(), 'Not bonded');
        assert.ok(norm(d.el.textContent).includes('This stash is not bonded, so the chain cannot pay its rewards. The bot will skip it.'));
        assert.deepEqual(JSON.parse(fileOf(d)).validators, [A1, A2]);
        assert.equal(d.el.querySelectorAll('.ui-chip').length, 1);
    });
    test('bonded but not validating: the blue note', async () => {
        const d = await mount({ getApi: () => fakeApi({ bonded: { [A1]: A1 }, sizes: {} }) });
        await type(d, STASHES, A1);
        const note = Array.from(d.el.querySelectorAll('.ui-panel.is-info')).find(e => norm(e.textContent) === 'Not validating now. The bot still pays rewards from eras when it was elected.');
        assert.ok(note);
        assert.equal(d.el.querySelectorAll('.ui-chip').length, 0);
    });
    test('chain not reachable: no chips, one quiet line, the file is still valid', async () => {
        const d = await mount({ getApi: () => fakeApi({ boom: true }) });
        await type(d, STASHES, A1);
        assert.equal(d.el.querySelectorAll('.ui-chip').length, 0);
        assert.ok(norm(d.el.textContent).includes('Could not check these stashes on the chain. The file is still valid.'));
        assert.deepEqual(JSON.parse(fileOf(d)).validators, [A1]);
    });
    test('chain connection not up: no chips and no quiet line', async () => {
        const d = await mount();
        await type(d, STASHES, A1);
        assert.equal(d.el.querySelectorAll('.ui-chip').length, 0);
        assert.equal(norm(d.el.textContent).includes('Could not check these stashes'), false);
    });
    test('typing only reads the already connected api: no request to the explorer', async () => {
        const calls = [];
        const real = globalThis.fetch;
        globalThis.fetch = (...a) => { calls.push(a); return Promise.reject(new Error('no network in this test')); };
        try {
            const d = await mount({ getApi: () => fakeApi({ bonded: { [A1]: A1 } }) });
            d.w.fetch = globalThis.fetch;
            await type(d, STASHES, `${A1}\n${A2}\nbad`);
            await type(d, FEEF, FEE);
        } finally { globalThis.fetch = real; }
        assert.deepEqual(calls, []);
    });
    test('the fee address: invalid, a listed stash, valid', async () => {
        const d = await mount();
        await type(d, STASHES, `${A1}\n${A2}`);
        await type(d, FEEF, 'nope');
        assert.equal(norm(d.el.querySelector('#payout-guide-fee-msg').textContent), 'Not a valid Polkadex address.');
        assert.ok(d.el.querySelector('#payout-guide-fee-msg.is-error, #payout-guide-fee-msg .is-error'));
        assert.equal(JSON.parse(fileOf(d)).feeAddress, '');
        await type(d, FEEF, A2);
        assert.equal(norm(d.el.querySelector('#payout-guide-fee-msg').textContent), 'The fee account must not be one of your stashes. Create a separate account.');
        assert.equal(JSON.parse(fileOf(d)).feeAddress, '');
        await type(d, FEEF, FEE);
        assert.equal(norm(d.el.querySelector('#payout-guide-fee-msg').textContent), '');
        assert.equal(JSON.parse(fileOf(d)).feeAddress, FEE);
    });
    test('the fee address typed before a stash that equals it: re-checked when the stashes change', async () => {
        const d = await mount();
        await type(d, FEEF, A2);
        await type(d, STASHES, A1);
        assert.equal(JSON.parse(fileOf(d)).feeAddress, A2);
        await type(d, STASHES, `${A1} ${A2}`);
        assert.equal(JSON.parse(fileOf(d)).feeAddress, '');
        assert.match(norm(d.el.querySelector('#payout-guide-fee-msg').textContent), /must not be one of your stashes/);
    });
});

describe('3.3 and 3.4: Copy and Download', () => {
    test('Copy writes the file, reads Copied for 2 s, then Copy again', async () => {
        const written = [], timers = [];
        const d = await mount({ clipboard: { writeText: async (t) => { written.push(t); } }, setTimer: (fn, ms) => { timers.push([fn, ms]); return timers.length; } });
        await type(d, STASHES, `${A1} ${A2}`);
        btn(d, '#payout-guide-copy').click();
        await flush(20);
        assert.deepEqual(written, [FIXTURE]);
        assert.equal(btn(d, '#payout-guide-copy').textContent.trim(), 'Copied');
        assert.equal(btn(d, '#payout-guide-copy').getAttribute('aria-live'), 'polite');
        assert.equal(timers.length, 1);
        assert.equal(timers[0][1], 2000);
        timers[0][0]();
        assert.equal(btn(d, '#payout-guide-copy').textContent.trim(), 'Copy');
    });
    test('clipboard refused: the sentence in a polite live region', async () => {
        const d = await mount({ clipboard: { writeText: async () => { throw new Error('denied'); } } });
        await type(d, STASHES, A1);
        btn(d, '#payout-guide-copy').click();
        await flush(20);
        const m = d.el.querySelector('#payout-guide-copy-msg');
        assert.equal(norm(m.textContent), 'Could not copy. Select the text and copy it.');
        assert.equal(m.getAttribute('aria-live'), 'polite');
        assert.equal(btn(d, '#payout-guide-copy').textContent.trim(), 'Copy');
    });
    test('the command blocks copy their own text', async () => {
        const written = [];
        const d = await mount({ clipboard: { writeText: async (t) => { written.push(t); } } });
        d.el.querySelectorAll('[data-copy]')[1].click();
        await flush(20);
        assert.equal(written.length, 1);
        assert.match(written[0], /^git clone .* && npm ci\nnode payout-bot\/index\.js --config /);
    });
    test('Download builds a Blob of type application/json named payout-bot.config.json, from the file', async () => {
        const blobs = [], urls = [], clicks = [];
        class FakeBlob { constructor(parts, opts) { blobs.push({ parts, opts }); } }
        const d = await mount({ Blob: FakeBlob, URL: { createObjectURL: (b) => { urls.push(b); return 'blob:test'; }, revokeObjectURL: (u) => { urls.push(u); } } });
        d.w.HTMLAnchorElement.prototype.click = function () { clicks.push([this.getAttribute('download'), this.getAttribute('href')]); };
        await type(d, STASHES, `${A1} ${A2}`);
        btn(d, '#payout-guide-download').click();
        await flush(20);
        assert.equal(blobs.length, 1);
        assert.deepEqual(blobs[0].parts, [FIXTURE]);
        assert.deepEqual(blobs[0].opts, { type: 'application/json' });
        assert.deepEqual(clicks, [['payout-bot.config.json', 'blob:test']]);
    });
    test('a disabled Download does nothing', async () => {
        const blobs = [];
        const d = await mount({ Blob: class { constructor() { blobs.push(1); } }, URL: { createObjectURL: () => 'x', revokeObjectURL: () => {} } });
        btn(d, '#payout-guide-download').click();
        await flush(10);
        assert.deepEqual(blobs, []);
    });
    test('the file text shown is exactly the file text copied (a code block, scrollable)', async () => {
        const d = await mount();
        await type(d, STASHES, `${A1} ${A2}`);
        assert.equal(fileOf(d), FIXTURE);
        assert.ok(d.el.querySelector('#payout-guide-config').classList.contains('validate-cmd-pre'));
    });
    test('every state of the page yields dryRun true', async () => {
        const d = await mount();
        for (const v of ['', A1, `${A1} junk`, addr(1, 42), `${A1} ${A1}`]) {
            await type(d, STASHES, v);
            for (const f of ['', FEE, 'nope', A1]) {
                await type(d, FEEF, f);
                const t = fileOf(d);
                if (t) assert.strictEqual(JSON.parse(t).dryRun, true);
            }
        }
    });
});

describe('3.5.4: the page never asks for a secret', () => {
    test('the only inputs are the checkboxes, the stash textarea and the fee address field; none is a password', async () => {
        const d = await mount(walletDeps([vrow(A1)]));
        const fields = Array.from(d.el.querySelectorAll('input, textarea, select'));
        const kinds = fields.map(f => f.tagName === 'TEXTAREA' ? 'textarea' : (f.getAttribute('type') || 'text'));
        assert.deepEqual(kinds.sort(), ['checkbox', 'text', 'textarea']);
        assert.equal(d.el.querySelector('input[type="password"]'), null);
        assert.ok(d.el.querySelector(STASHES) && d.el.querySelector(FEEF));
    });
    test('no field whose name, id or label contains seed, mnemonic, phrase, key file or password', async () => {
        const d = await mount(walletDeps([vrow(A1)]));
        const bad = /seed|mnemonic|phrase|key\s*file|keyfile|password/i;
        for (const f of d.el.querySelectorAll('input, textarea, select')) {
            const lab = f.id ? d.el.querySelector(`label[for="${f.id}"]`) : null;
            const text = [f.getAttribute('name'), f.id, f.getAttribute('aria-label'), f.getAttribute('placeholder'), lab ? lab.textContent : ''].join(' ');
            assert.doesNotMatch(text, bad, text);
        }
    });
    test('the trust line is present, also with no wallet and with stashes typed', async () => {
        const d = await mount();
        await type(d, STASHES, A1);
        assert.ok(norm(d.el.textContent).includes('The explorer signs nothing here and never asks for a key, a seed or a password.'));
    });
});

describe('3.5.7: one primary, phone width', () => {
    test('exactly one .validate-primary, the Download button; Copy is secondary', async () => {
        const d = await mount();
        const p = d.el.querySelectorAll('.validate-primary');
        assert.equal(p.length, 1);
        assert.equal(p[0].id, 'payout-guide-download');
        assert.equal(p[0].textContent.trim(), 'Download payout-bot.config.json');
        assert.ok(btn(d, '#payout-guide-copy').classList.contains('validate-secondary'));
        const e = await mount(walletDeps([vrow(A1)]));
        assert.equal(e.el.querySelectorAll('.validate-primary').length, 1);
    });
    test('the button row wraps and the code blocks scroll inside their box (styles.css)', () => {
        const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
        const rule = /\.payout-guide-actions\s*\{([^}]*)\}/.exec(css);
        assert.ok(rule, '.payout-guide-actions rule');
        assert.match(rule[1], /flex-wrap:\s*wrap/);
        const pre = /\.validate-cmd-pre\s*\{([^}]*)\}/.exec(css);
        assert.match(pre[1], /overflow-x:\s*auto/);
    });
    test('the page uses only classes of the kit: no inline colour, no legacy button classes', async () => {
        const d = await mount(walletDeps([vrow(A1)]));
        assert.equal(d.el.querySelectorAll('[style]').length, 0);
        assert.equal(d.el.querySelectorAll('.btn, .btn-primary, .primary-btn, .submit-btn, .page-btn').length, 0);
    });
});

describe('3.5.5: the flag, the Tools tile, the route, the sitemap', () => {
    const hubDeps = (over = {}) => ({
        account: { status: 'none', address: '' }, urlAddress: '', isSame: (a, b) => a === b,
        fetchJson: async (u) => { if (u === '/api/validator/params') return { specVersion: 394, layout: { ok: true, bytes: 193, hexLength: 388 } }; if (u === '/api/validator-alerts/status') return { enabled: false }; throw new Error('unexpected ' + u); },
        helpIcon: () => '', esc: escapeHtml, shortAddr: short, navigate: () => {}, ...over
    });
    test('flag on: a violet tile with bx-bot, the name and the sub line, linking to /validate/payouts', async () => {
        const d = dom('http://localhost/validate');
        await mountValidatePage(d.el, hubDeps({ payoutGuide: true }));
        await flush(20);
        const a = d.el.querySelector('.validate-tools a.validate-tool[href="/validate/payouts"]');
        assert.ok(a);
        assert.equal(a.getAttribute('data-spa-link'), 'true');
        assert.ok(a.querySelector('.ui-tile.is-violet .bx-bot'));
        assert.equal(norm(a.querySelector('.validate-tool-name').textContent), 'Set up automatic payouts');
        assert.equal(norm(a.querySelector('.validate-tool-sub').textContent), 'Build the config for the payout bot. No wallet needed.');
    });
    test('flag off or absent: no tile, the other tiles stay', async () => {
        for (const over of [{ payoutGuide: false }, {}]) {
            const d = dom('http://localhost/validate');
            await mountValidatePage(d.el, hubDeps(over));
            await flush(20);
            assert.equal(d.el.querySelector('a[href="/validate/payouts"]'), null);
            assert.ok(d.el.querySelector('a[href="/validate/keys"]'));
        }
    });
    test('script.js: the route is mounted only with the flag, with the page title; the tile gets the flag; script.js stays thin', () => {
        const raw = readRepo('script.js', import.meta.url);
        const script = stripComments(raw);
        assert.match(script, /if \(address === 'payouts' && FEATURE_FLAGS\.payoutGuide\) \{[^\n]*updateSeoMeta\('validate', \{ title: 'Set up automatic payouts \| Polkadex Mainnet Explorer', canonicalPath: '\/validate\/payouts' \}\)[^\n]*mountPayoutGuide\(document\.getElementById\('validate-root'\)/);
        assert.match(script, /import \{ mountPayoutGuide \} from '\.\/lib\/payout-guide-view\.js'/);
        assert.match(script, /payoutGuide: FEATURE_FLAGS\.payoutGuide/);
        assert.ok(raw.split('\n').length < 15000);
        assert.doesNotMatch(script, /new Blob\(\[[^\]]*payout/);
    });
});
