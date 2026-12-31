// The words on /cookies about the Reset button, checked against what the button
// really does. The storage keys are read out of the source and the real reset
// handler is run over them, so a new key or a changed filter fails here until
// the page says where it goes.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { Window } from 'happy-dom';
import { HELP_TOPICS } from '../lib/help-topics.js';
import { createConfirmDialog } from '../lib/confirm-dialog.js';

const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const script = read('script.js');
const sources = ['script.js', ...readdirSync(new URL('../lib', import.meta.url)).filter(f => f.endsWith('.js')).map(f => 'lib/' + f)];

// Names that look like storage keys and are not.
const NOT_STORAGE = new Set([
    'pdex_',                                 // the reset prefix itself
    'pdex-identity-invalidate',              // BroadcastChannel
    'pdex-telemetry',                        // server cluster message
    'pdex.generalExtrinsicEncoding.installed', 'pdex.metadataExtensions.installed', // registry markers
    'pdexplorer-offline-v1',                 // request file format
]);
const inCode = new Set(sources.flatMap(f => Array.from(read(f).matchAll(/['"`](pdex(?:plorer)?[._:-][A-Za-z0-9._:-]*)/g), m => m[1]))
    .filter(k => !NOT_STORAGE.has(k)));
const keys = [...inCode, 'wc@2:client:0.3//session']; // the last one is written by the WalletConnect library

// script.js's own reset handler with the real dialog, on a page with the section of index.html, both storages holding every key.
const load = async (p) => { try { return await import(p); } catch (e) { if (e && e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; } };
const resetLib = await load('../lib/saved-data-reset.js');
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };
const COOKIES = read('index.html').match(/<div class="legal-page page-section" data-page="cookies"[\s\S]*?<!-- Search Page -->/)[0];
function world(saved = 0) {
    const source = script.match(/\nfunction wireCookiesResetButton\(\) \{[\s\S]*?\n\}\n/)[0];
    const win = new Window();
    const doc = win.document, log = [];
    doc.body.innerHTML = COOKIES;
    for (const store of [win.localStorage, win.sessionStorage]) for (const k of keys) store.setItem(k, 'x');
    const w = { win, doc, log, saved };
    const names = Object.keys(resetLib);
    const wire = new Function('document', 'confirm', 'createConfirmDialog', 'multisigStore', 'revokeDiscussSession', 'localStorage', 'sessionStorage', 'location', ...names, source + 'return wireCookiesResetButton;')(
        doc, () => { log.push('native confirm'); return true; }, createConfirmDialog, { list: () => Array.from({ length: w.saved }, () => ({})) },
        () => log.push('revoke, token ' + win.localStorage.getItem('pdex_discuss_session')), win.localStorage, win.sessionStorage, { reload() { log.push('reload'); } }, ...names.map(n => resetLib[n]));
    wire();
    const button = () => doc.getElementById('cookies-reset-btn');
    return Object.assign(w, { wire, button, click: async () => { button().click(); await flush(); }, box: () => doc.querySelector('[role="alertdialog"]'),
        press: async (which) => { doc.querySelector(`[data-confirm="${which}"]`).click(); await flush(); },
        left: (store = win.localStorage) => keys.filter(k => store.getItem(k) !== null) });
}
async function survivors() {
    const w = world();
    await w.click();
    if (w.box()) await w.press('confirm');
    return w.left();
}

// What the page calls each thing that stays.
const STAYS = {
    'pdex.contacts.v1': 'private contacts',
    'pdex.activity.v1': 'transaction activity',
    'pdex.pure.v1': 'saved pure proxies',
    'pdex.storage.queries.v1': 'saved storage queries',
    'pdexplorer:js:v1': 'playground snippets',
    'wc@2:client:0.3//session': "WalletConnect's own session data",
    'pdex.call.v1': "this tab's drafts",
    'pdex.runtime-query.v1': "this tab's drafts",
    'pdex-scroll-v1': 'scroll positions',
};

const page = new Window();
page.document.body.innerHTML = COOKIES;
const text = el => el.textContent.replace(/\s+/g, ' ').trim();
const heading = name => Array.from(page.document.querySelectorAll('h2')).find(h => text(h) === name);
const section = name => {
    const out = [];
    for (let el = heading(name)?.nextElementSibling; el && el.tagName !== 'H2'; el = el.nextElementSibling) out.push(text(el));
    return out.join(' ');
};

describe('/cookies says what the Reset button does', () => {
    test('the keys that survive the reset are exactly the ones the page accounts for', async () => {
        assert.deepEqual((await survivors()).sort(), Object.keys(STAYS).sort());
    });
    test('the reset section names everything that stays, and how to remove all of it', async () => {
        const words = section('Reset preferences');
        assert.ok(words, 'no "Reset preferences" section');
        const kept = words.slice(words.indexOf('It keeps'));
        for (const key of await survivors()) assert.ok(kept.includes(STAYS[key]), `${key}: "${STAYS[key]}" is not listed as kept`);
        assert.match(words, /To remove everything, clear this site's data in your browser\./);
        assert.doesNotMatch(words, /Reset everything|Equivalent to clearing/);
    });
    test('the reset section names the pdex_ data it removes, beyond preferences', () => {
        const words = section('Reset preferences');
        assert.match(words, /removes every key that starts with pdex_/);
        const removed = words.slice(0, words.indexOf('It keeps'));
        for (const word of ['display', 'wallet connection', 'discussion sign-ins', 'watchlist', 'saved multisigs', 'call data'])
            assert.ok(removed.includes(word), word);
    });
    test('no table row says a pdex_ key lasts until site data is cleared', () => {
        for (const row of page.document.querySelectorAll('tr')) {
            if (text(row).startsWith('pdex_multisig')) assert.match(text(row), /until you use Reset or clear site data/);
        }
    });
    test('tab storage is named as what holds the drafts', () => {
        assert.match(section('Sessions'), /Tab storage \(sessionStorage\) holds only your call draft/);
    });
    test("the key prefix claim names WalletConnect's keys as the exception", () => {
        assert.match(section('What we store'), /Every key the explorer writes starts with pdex, except WalletConnect's own wc@2:\* keys\./);
    });
});

const BODY = {
    0: 'This removes your wallet connection, watchlist and settings from this browser. It cannot be undone. It also forgets transactions you sent in the last 30 minutes whose result is not known yet: look at your account before you send one again.',
    1: 'This removes 1 saved multisig and its call data, your watchlist, wallet connection and settings from this browser. It cannot be undone. It also forgets transactions you sent in the last 30 minutes whose result is not known yet: look at your account before you send one again. Export your multisig first: My Account, Multisig, Back up or restore wallets. The export does not include call data.',
    2: 'This removes 2 saved multisigs and their call data, your watchlist, wallet connection and settings from this browser. It cannot be undone. It also forgets transactions you sent in the last 30 minutes whose result is not known yet: look at your account before you send one again. Export your multisigs first: My Account, Multisig, Back up or restore wallets. The export does not include call data.'
};
describe('Reset asks first, in the page', () => {
    for (const n of [0, 1, 2]) test(`${n} saved multisigs: the title, the body, the buttons, focus on Cancel, no native confirm`, async () => {
        const w = world(n);
        await w.click();
        assert.deepEqual(w.log, [], 'a native confirm, or a reset before the answer');
        const box = w.box();
        assert.ok(box, 'no dialog');
        assert.equal(text(box.querySelector('h2')), 'Reset saved data?');
        assert.equal(text(box.querySelector('p')), BODY[n]);
        assert.deepEqual(Array.from(box.querySelectorAll('button'), text), ['Cancel', 'Reset']);
        assert.equal(text(w.doc.activeElement), 'Cancel');
    });
    test('Cancel keeps every key, calls nothing and gives the focus back; the button works again', async () => {
        const w = world(2);
        w.button().focus();
        await w.click();
        assert.ok(w.box(), 'no dialog to cancel');
        await w.press('cancel');
        assert.deepEqual(w.log, []);
        assert.deepEqual([w.left(), w.left(w.win.sessionStorage)], [keys, keys]);
        assert.equal(w.box(), null);
        assert.ok(w.doc.activeElement === w.button());
        await w.click();
        assert.ok(w.box());
    });
    test('Reset, also after a double click: signed out once with the token still there, every pdex_ key removed, then one reload', async () => {
        const w = world(1);
        w.button().click(); w.button().click(); await flush();
        assert.deepEqual(w.log, []);
        assert.equal(w.doc.querySelectorAll('[role="alertdialog"]').length, 1);
        await w.press('confirm');
        assert.deepEqual(w.log, ['revoke, token x', 'reload']);
        for (const store of [w.win.localStorage, w.win.sessionStorage]) {
            assert.deepEqual(w.left(store).filter(k => k.startsWith('pdex_')), []);
            assert.ok(w.left(store).includes('pdex.contacts.v1'));
        }
    });
    test('the button, and the caption above it only with saved multisigs, counted again on each visit', () => {
        const w = world(0);
        assert.equal(text(w.button()), 'Reset saved data');
        const note = () => { const p = w.button().previousElementSibling; return p && p.classList.contains('ui-caption') && !p.hidden ? p : null; };
        assert.equal(note(), null, 'a caption with nothing saved');
        w.saved = 2; w.wire();
        assert.equal(text(note()), 'You have 2 saved multisigs. Back them up first');
        const a = note().querySelector('a');
        assert.deepEqual([text(a), a.getAttribute('href'), a.getAttribute('data-spa-link')], ['Back them up first', '/wallet?tab=multisig', 'true']);
        w.saved = 1; w.wire();
        assert.equal(text(note()), 'You have 1 saved multisig. Back it up first');
        w.saved = 0; w.wire();
        assert.equal(note(), null);
    });
});

describe('other places that mention the Reset button', () => {
    test('they use the name on the button', () => {
        for (const f of ['index.html', 'lib/help-topics.js']) assert.doesNotMatch(read(f), /Reset all/, f);
        assert.match(HELP_TOPICS.find(t => t.body.includes('Under GDPR')).body, /<b>Reset saved data<\/b>/);
    });
    const says = /removes only the pdex_ keys/;
    const all = /clear this site's data in your browser/;
    test('the privacy help topic', () => {
        const doc = new Window().document;
        doc.body.innerHTML = HELP_TOPICS.find(t => t.body.includes('Under GDPR')).body;
        assert.match(text(doc.body), says);
        assert.match(text(doc.body), all);
    });
    test('the privacy page', () => {
        const line = read('index.html').split('\n').find(l => l.includes('<em>Local storage:</em>'));
        const doc = new Window().document;
        doc.body.innerHTML = line;
        assert.match(text(doc.body), says);
        assert.match(text(doc.body), all);
    });
});
