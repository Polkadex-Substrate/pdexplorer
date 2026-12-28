// Regressions for validator issues #109–#113. Keys are synthetic; no signing or live RPC.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { EXPECTED_LAYOUT, parseSessionKeys, MAX_INPUT_CHARS } from '../lib/session-keys.js';
import { mountKeysPage, mountValidatePage, renderKeysPage } from '../lib/validator-status-view.js';
import { NODE_RELEASE, releaseState } from '../lib/validator-node-release.js';
import { binaryCommand, composeFile, renderNodeGuide } from '../lib/validator-node-guide.js';
import { escapeHtml as esc } from '../lib/html-escape.js';

const BLOB = '0x' + EXPECTED_LAYOUT.map((k, i) => (i + 1).toString(16).padStart(2, '0').repeat(k.bytes)).join('');
const params = { specVersion: 394, layout: { ok: true, layout: EXPECTED_LAYOUT, bytes: 193, hexLength: 388 } };
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
function dom(width = 1280) {
    const w = new Window({ url: 'http://localhost/validate', width });
    const el = w.document.createElement('div');
    w.document.body.appendChild(el);
    return { w, el };
}
const binaryRelease = {
    version: '7.1.0', binaryUrl: 'https://example.test/polkadex-node', binarySha256: 'a'.repeat(64),
    chainSpecUrl: 'https://example.test/customSpecRaw.json', chainSpecSha256: 'b'.repeat(64),
    releaseNotesUrl: 'https://example.test/releases/v7.1.0', image: null
};

describe('#109: accept the JSON response printed by author_rotateKeys', () => {
    test('compact and pretty-printed result envelopes have exactly the bare-key result', () => {
        for (const indent of [undefined, 2]) {
            const response = JSON.stringify({ jsonrpc: '2.0', result: '  ' + BLOB + '  ', id: 1 }, null, indent);
            assert.deepEqual(parseSessionKeys(response), parseSessionKeys(BLOB));
        }
    });
    test('the result still uses the live layout and all existing key validation', () => {
        const layout = [{ name: 'test', typeId: 'test', bytes: 2 }];
        assert.deepEqual(parseSessionKeys('{"result":"0x1234"}', { layout }), parseSessionKeys('0x1234', { layout }));
        for (const value of ['', '0x1234', '0x' + '00'.repeat(193), 'bottom drive obey lake curtain smoke', BLOB.slice(0, -1)]) {
            assert.equal(parseSessionKeys(JSON.stringify({ result: value })).code, parseSessionKeys(value).code);
        }
    });
    test('malformed envelopes and RPC errors are refused without throwing or exposing their contents', () => {
        for (const value of ['{bad json', '{}', '[]', '{"result":null}', '{"result":42}', '{"result":[]}',
            JSON.stringify({ result: BLOB, error: { code: -1, message: 'untrusted RPC text' } })]) {
            const result = parseSessionKeys(value);
            assert.equal(result.ok, false);
            assert.equal(result.code, 'json');
            assert.doesNotMatch(result.message, /untrusted RPC text/);
        }
    });
    test('oversized envelopes are still bounded before JSON extraction', () => {
        assert.equal(parseSessionKeys(JSON.stringify({ result: BLOB, padding: 'x'.repeat(MAX_INPUT_CHARS) })).code, 'length');
    });
    test('submitting the full curl response checks only the canonical key bytes on the server', async () => {
        const { w, el } = dom();
        const calls = [];
        try {
            await mountKeysPage(el, { esc, account: { status: 'none', address: '' }, fetchJson: async url => {
                calls.push(url);
                if (url === '/api/validator/params') return params;
                return { rows: [], summary: 'Keys checked.' };
            } });
            el.querySelector('#validate-keys-input').value = JSON.stringify({ jsonrpc: '2.0', result: BLOB.toUpperCase().replace('0X', '0x'), id: 1 });
            el.querySelector('form').dispatchEvent(new w.Event('submit', { cancelable: true }));
            await tick();
            assert.deepEqual(calls.filter(u => u.startsWith('/api/session-keys/check')), ['/api/session-keys/check?keys=' + BLOB]);
            assert.equal(el.querySelector('#validate-keys-input').hasAttribute('aria-invalid'), false);
            assert.match(el.querySelector('#validate-keys-msg').textContent, /Keys checked/);
        } finally { await w.happyDOM.close(); }
    });
});

describe('#110: show the published validator client', () => {
    test('the official package link and checksum advice stay separate from standalone binary commands', () => {
        const { w, el } = dom(320);
        try {
            el.innerHTML = renderNodeGuide({ esc, release: { ...NODE_RELEASE, image: null } });
            const client = el.querySelector('#node-step-client').parentElement;
            const notes = client.querySelector('a.validate-secondary');
            assert.equal(notes.getAttribute('href'), NODE_RELEASE.releaseNotesUrl);
            assert.equal(notes.textContent, 'Release notes and packages');
            assert.equal(notes.getAttribute('rel'), 'noopener noreferrer');
            const advice = notes.parentElement.nextElementSibling;
            assert.match(advice.textContent, /\.deb and \.rpm/);
            assert.match(advice.textContent, /Verify .*SHA256SUMS/);
            assert.match(advice.textContent, /standalone binary/);
            assert.match(advice.nextElementSibling.textContent, /^Binary/);
            for (const cmd of client.querySelectorAll('pre')) assert.doesNotMatch(cmd.textContent, /\.deb|\.rpm|docker pull/);
        } finally { w.happyDOM.close(); }
    });
    test('other releases, unofficial links and incomplete data never promise packages', () => {
        for (const release of [
            binaryRelease,
            { ...NODE_RELEASE, version: '7.2.0' },
            { ...NODE_RELEASE, version: '7.2.0', releaseNotesUrl: NODE_RELEASE.releaseNotesUrl.replace('7.1.0', '7.2.0') },
            { ...NODE_RELEASE, binarySha256: null }
        ]) {
            assert.doesNotMatch(renderNodeGuide({ esc, release }), /Release notes and packages|\.deb\b|\.rpm\b|SHA256SUMS/);
        }
    });
    test('the guide links the official v7.1.0 client release and verifies its published assets', () => {
        const { w, el } = dom();
        try {
            el.innerHTML = renderNodeGuide({ esc });
            assert.equal(releaseState(NODE_RELEASE).published, true);
            assert.equal(NODE_RELEASE.version, '7.1.0');
            assert.equal(NODE_RELEASE.binarySha256, 'cdad13fea556b3dfbfe1a776f4f1be52dbdda059cdb24819077ed71855310574');
            assert.equal(NODE_RELEASE.chainSpecSha256, '79d5b7d3cbc5f7e842fab80d4fb35bba6cd25b5ab990dabe18e54e8870c652a6');
            assert.ok(el.querySelector('a[href="https://github.com/Polkadex-Substrate/polkadex-node/releases/tag/v7.1.0"]'));
            assert.equal(el.querySelector('.validate-pending'), null);
            const commands = [...el.querySelectorAll('pre')].map(p => p.textContent).join('\n');
            for (const asset of ['polkadex-node', 'customSpecRaw.json']) assert.ok(commands.includes('/releases/download/v7.1.0/' + asset));
            assert.ok(commands.includes(NODE_RELEASE.binarySha256));
            assert.ok(commands.includes(NODE_RELEASE.chainSpecSha256));
        } finally { w.happyDOM.close(); }
    });
    test('a verified binary release is published without a Docker image; no unusable Docker commands are offered', () => {
        assert.deepEqual(releaseState(binaryRelease), { published: true, problems: [] });
        const { w, el } = dom();
        try {
            el.innerHTML = renderNodeGuide({ esc, release: binaryRelease });
            assert.ok(el.textContent.includes('polkadex-node 7.1.0'));
            assert.doesNotMatch(el.textContent, /official release.*not published yet/);
            const commands = [...el.querySelectorAll('pre')].map(p => p.textContent).join('\n');
            assert.doesNotMatch(commands, /docker |image:|OFFICIAL-IMAGE|\bnull\b/);
            assert.match(el.textContent, /Docker image.*not.*(?:listed|available|published)/);
        } finally { w.happyDOM.close(); }
    });
    test('an image is optional, but an unpinned or injected image still blocks publication', () => {
        assert.equal(releaseState({ ...binaryRelease, image: 'registry.test/node:latest' }).published, false);
        assert.equal(releaseState({ ...binaryRelease, image: 'registry.test/node:7.1.0@sha256:' + 'c'.repeat(64) }).published, true);
        assert.equal(releaseState({ ...binaryRelease, binarySha256: null }).published, false);
    });
});

test('#111: both launch methods use the supplied chain spec bootnodes without overriding them', () => {
    for (const command of [binaryCommand(), composeFile('registry.test/node:tag@sha256:' + 'a'.repeat(64))]) {
        assert.match(command, /--chain=\/(?:srv\/polkadex|polkadex)\/customSpecRaw\.json/);
        assert.doesNotMatch(command, /--bootnodes|faradaynodes\.com|\/dns\/boot\./);
    }
    const html = renderNodeGuide({ esc });
    assert.match(html, /bootnodes.*chain spec|chain spec.*bootnodes/);
    assert.doesNotMatch(html, /faradaynodes\.com/);
});

describe('#112 and #113: validator page layout', () => {
    for (const width of [320, 375, 768, 1280]) {
        test(`session-key icon and heading stay grouped at ${width}px`, () => {
            const { w, el } = dom(width);
            try {
                const style = w.document.createElement('style');
                style.textContent = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
                w.document.head.appendChild(style);
                el.innerHTML = renderKeysPage({ params, esc });
                const header = el.querySelector('.validate-card-head');
                assert.equal(w.getComputedStyle(header).justifyContent, 'flex-start');
                assert.ok(header.querySelector('.ui-tile .bx-key'));
                assert.match(header.querySelector('h2').textContent, /Check session keys/);
            } finally { w.happyDOM.close(); }
        });
        test(`stash instructions remain readable outside a short placeholder at ${width}px`, async () => {
            const { w, el } = dom(width);
            try {
                await mountValidatePage(el, { esc, account: { status: 'none', address: '' }, fetchJson: async () => params,
                    navigate() {}, shortAddr: a => a, isSame: (a, b) => a === b });
                const input = el.querySelector('#validate-lookup-input');
                assert.equal(input.placeholder, 'Stash address');
                const described = input.getAttribute('aria-describedby').split(/\s+/).map(id => el.querySelector('#' + id));
                const hint = described.find(node => node && /Polkadex address.*starts with e/.test(node.textContent));
                assert.ok(hint, 'the full format instruction is visible, wrapping text associated with the input');
                assert.equal(hint.hidden, false);
                assert.ok(!hint.closest('[hidden], .sr-only'));
                assert.equal(el.querySelector('label[for="validate-lookup-input"]').textContent, 'Look up any stash');
            } finally { await w.happyDOM.close(); }
        });
    }
});
