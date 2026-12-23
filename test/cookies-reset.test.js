// The words on /cookies about the Reset button, checked against what the button
// really does. The storage keys are read out of the source and the real reset
// handler is run over them, so a new key or a changed filter fails here until
// the page says where it goes.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { Window } from 'happy-dom';
import { HELP_TOPICS } from '../lib/help-topics.js';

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

// Runs script.js's own reset handler against both storages holding every key.
function survivors() {
    const source = script.match(/\nfunction wireCookiesResetButton\(\) \{[\s\S]*?\n\}\n/)[0];
    const win = new Window();
    win.document.body.innerHTML = '<button id="cookies-reset-btn"></button>';
    for (const store of [win.localStorage, win.sessionStorage]) for (const k of keys) store.setItem(k, 'x');
    new Function('document', 'confirm', 'revokeDiscussSession', 'localStorage', 'sessionStorage', 'location', source + 'wireCookiesResetButton();')(
        win.document, () => true, () => {}, win.localStorage, win.sessionStorage, { reload() {} });
    win.document.getElementById('cookies-reset-btn').click();
    return keys.filter(k => win.localStorage.getItem(k) !== null);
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
page.document.body.innerHTML = read('index.html').match(/<div class="legal-page page-section" data-page="cookies"[\s\S]*?<!-- Search Page -->/)[0];
const text = el => el.textContent.replace(/\s+/g, ' ').trim();
const heading = name => Array.from(page.document.querySelectorAll('h2')).find(h => text(h) === name);
const section = name => {
    const out = [];
    for (let el = heading(name)?.nextElementSibling; el && el.tagName !== 'H2'; el = el.nextElementSibling) out.push(text(el));
    return out.join(' ');
};

describe('/cookies says what the Reset button does', () => {
    test('the keys that survive the reset are exactly the ones the page accounts for', () => {
        assert.deepEqual(survivors().sort(), Object.keys(STAYS).sort());
    });
    test('the reset section names everything that stays, and how to remove all of it', () => {
        const words = section('Reset preferences');
        assert.ok(words, 'no "Reset preferences" section');
        const kept = words.slice(words.indexOf('It keeps'));
        for (const key of survivors()) assert.ok(kept.includes(STAYS[key]), `${key}: "${STAYS[key]}" is not listed as kept`);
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

describe('other places that mention the Reset button', () => {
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
