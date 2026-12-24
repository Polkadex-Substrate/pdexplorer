// Navigation pages WP3, developer pages (spec cto-team/design/2026-12-24-nav-pages-spec.md, "WP3 Governance and developer
// pages"): Developers (the page in the app and the document server.js sends), Chain State, Decoder, Runtime & RPC,
// Utilities and Validate, on the real page and the real stylesheet read as a cascade.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { runPage, parse } from './helpers/head-page.js';
import { declared, declsAt, px } from './helpers/phone-width.js';
import { checkHead, dashes, text } from './helpers/nav-page.js';
import { readRepo } from './helpers/source.js';
import { renderToc, renderOutline, RPC_NOT_READY, allRoutes, findSection } from '../lib/api-reference.js';
import { developersBodies } from '../lib/developers-bodies.js';
import { escapeHtml } from '../lib/html-escape.js';
import { OG_CARDS } from '../lib/og-images.js';

const LONG = '{"nonce":"u32","consumers":"u32","providers":"u32","sufficients":"u32","data":"PalletBalancesAccountData"}';
const META = { pallets: [{ name: 'System', queryKey: 'system', constants: ['version'], storage: [
    { item: 'number', keyCount: 0, keyTypes: [], valueType: LONG, docs: ['The current block number.'] },
    { item: 'account', keyCount: 1, keyTypes: ['AccountId32'], valueType: LONG, docs: [] }] }] };
const API = {
    '/api/rpc/metadata': META,
    '/api/rpc/call': { allowed: ['system_chain'] },
    '/api/state/': { pallet: 'system', item: 'number', args: ['7'], at: { block: 77, hash: '0x' + 'ab'.repeat(32) }, human: '7', json: 7, hex: '0x07', count: null, isEmpty: true },
    '/api/runtime': { at: null, specName: 'polkadex-<node>', implName: 'x', specVersion: 394, implVersion: 0, transactionVersion: 5 },
    '/api/consts/': { value: 1 },
    '/api/decode/': { block: 77, blockHash: '0x' + 'cd'.repeat(32), returned: 1, extrinsicCount: 1, extrinsics: [{ index: 0, section: 'timestamp', method: 'set', isSigned: false, callLength: 3, callHex: '0x00', args: [{ name: 'now', type: 'u64', json: 1, hex: null }] }] }
};
const page = (p) => `.page-section[data-page="${p}"]`;
const P = {};
const at = (key, i = -1) => { const h = P[key].dumps.at(i); assert.ok(h, `${key}: nothing on screen: ${P[key].errors.join(' | ')}`); return parse(h).document.querySelector('.page-section'); };
const buttons = (root) => Array.from(root.querySelectorAll('button')).map(b => [text(b), b.classList.contains('ui-action') ? 'action' : b.classList.contains('validate-secondary') ? 'secondary' : b.className]);

before(async () => {
    const load = async (key, path, steps, api = API) => { P[key] = await runPage({ path, api, steps, clipboard: true, seed: { pdex_tour_seen_v1: '1' } }); };
    const show = (p) => ({ dump: page(p) });
    await Promise.all([
        load('chain', 'chain-state', [{ wait: 200 }, show('chain-state'), { click: '#cs-run' }, show('chain-state')]),
        load('chainMap', 'chain-state?pallet=system&item=account&args=7&at=77', [{ wait: 250 }, show('chain-state')])
    ]);
    await Promise.all([
        load('decode', 'decode?block=77', [{ wait: 250 }, show('decode')]),
        load('runtime', 'runtime', [{ wait: 300 }, show('runtime')])
    ]);
    await Promise.all([
        load('utilities', 'utilities', [{ wait: 150 }, show('utilities')]),
        load('developers', 'developers', [{ wait: 100 }, show('developers')])
    ]);
    await load('validate', 'validate', [{ wait: 250 }, show('validate')]);
}, { timeout: 300000 });

describe('one head per page, above the cards, and no dash in what is read', () => {
    for (const [key, title, meta] of [
        ['developers', 'Developers', 'JSON API for Polkadex Mainnet. Read only.'],
        ['chain', 'Chain state', 'Read any storage item at the head or a past block.'],
        ['decode', 'Extrinsic decoder', 'Decode an extrinsic or a call.'],
        ['runtime', 'Runtime & RPC', 'Inspect the chain or compose a call.'],
        ['utilities', 'Utilities', 'Address, hash and signature tools.']]) {
        test(`${key}: h1.ui-page-title "${title}" and one line under it`, () => {
            const root = at(key, 0);
            checkHead(root, title, meta);
            assert.equal(root.querySelectorAll('.cs-hero, .developers-hero, .rt-h2').length, 0);
            assert.ok(root.querySelector('.ui-page-stack > .ui-page-head'), 'the blocks do not keep the gap of the page');
        });
        test(`${key}: no em or en dash`, () => { P[key].dumps.forEach((h, i) => assert.deepEqual(dashes(parse(h).document.body), [], `view ${i}`)); });
    }
    test('the blocks of these pages bring no margin of their own: the page gap is the only gap', () => {
        for (const key of ['chain', 'decode', 'runtime', 'utilities', 'developers']) {
            const root = at(key, 0), stack = root.querySelector('.ui-page-stack');
            for (const w of [1280, 375]) for (const e of stack.children) {
                assert.ok(!e.hasAttribute('style'), `${key}: ${e.outerHTML.slice(0, 80)}`);
                for (const m of ['margin', 'margin-top', 'margin-bottom']) assert.ok(!px(declared(e, m, w)), `${key} at ${w}: ${e.id || e.className} has ${m} ${declared(e, m, w)}`);
            }
        }
        assert.equal(declsAt('.ui-page-stack > .cs-result:empty', 1280).display, 'none', 'an empty result takes a gap');
    });
    test('the link to the composer stays on Runtime & RPC', () => {
        const a = at('runtime').querySelector('.ui-page-head-meta a');
        assert.deepEqual([a.getAttribute('href'), text(a)], ['#rt-call-editor', 'compose a call']);
        assert.ok(at('runtime').querySelector('#rt-call-editor'));
    });
    test('section titles are .ui-section-title', () => {
        const titles = (key) => Array.from(at(key).querySelectorAll('.cs-panel h2')).map(h => [text(h), h.classList.contains('ui-section-title')]);
        assert.deepEqual(titles('runtime'), [['Runtime version', true], ['Constants', true], ['RPC console', true], ['Compose a call', true]]);
        assert.deepEqual(titles('utilities'), [['SS58 address converter', true], ['Hashing', true], ['Sign message', true], ['Verify signature', true]]);
    });
});

describe('Chain state', () => {
    test('Query is the one action of its card; List entries and Copy link step back; the exports stay', () => {
        const card = at('chain', 0).querySelector('#cs-run').closest('.cs-panel');
        assert.deepEqual(buttons(card).filter(b => !b[0].includes('Paste')).slice(0, 6), [['Query', 'action'], ['List entries', 'secondary'], ['Copy link', 'secondary'], ['JSON', 'secondary'], ['CSV', 'secondary'], ['Copy value', 'secondary']]);
        assert.deepEqual(['cs-run', 'cs-entries', 'cs-copy', 'cs-export', 'cs-dl-json', 'cs-dl-csv', 'cs-copy-val', 'cs-status', 'cs-docs', 'cs-pallet', 'cs-item', 'cs-at', 'cs-keys'].filter(id => !card.querySelector('#' + id)), []);
    });
    test('the three Pin buttons are secondary', () => {
        const w = at('chain', 0).querySelector('#cs-workspace');
        for (const k of ['query', 'map', 'raw']) assert.ok(w.querySelector(`[data-pin-${k}]`).matches('.validate-secondary:not(.ui-action)'), k);
    });
    test('hints are short words', () => {
        const root = at('chain', 0);
        assert.equal(text(root.querySelector('.cs-field-at em')), 'optional, blank for latest');
        assert.equal(text(root.querySelector('#cs-keys .cs-nokeys')), 'No keys. Plain storage value.');
    });
    test('Returns: a readout that wraps at 375 and 320, with or without keys, and no column wider than the phone', () => {
        for (const root of [at('chain', 0), at('chainMap')]) {
            const code = root.querySelector('.cs-nokeys .ui-readout code');
            assert.ok(code, 'no readout');
            assert.equal(text(code), LONG);
            assert.equal(text(code.closest('.cs-nokeys')), 'Returns ' + LONG);
            for (const w of [1280, 375, 320]) {
                assert.equal(declared(code, 'overflow-wrap', w), 'anywhere', String(w));
                for (const s of ['.cs-keys', '.cs-controls']) assert.equal(declared(root.querySelector(s), 'grid-template-columns', w), 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))', `${s} at ${w}`);
            }
        }
    });
    test('a deep link still fills the form and runs', () => {
        const root = at('chainMap');
        assert.ok(P.chainMap.fetched.some(u => /\/api\/state\/system\/account\?args=7&at=77/.test(u)), P.chainMap.fetched.join(' '));
        assert.match(text(root.querySelector('#cs-result')), /Key sent verbatim: 7/);
    });
});

describe('Decoder, Runtime & RPC', () => {
    test('Decode is the action; Copy link steps back; the method note and the result stay', () => {
        const root = at('decode');
        const card = root.querySelector('#dec-run').closest('.cs-panel');
        assert.deepEqual([root.querySelector('#dec-run').classList.contains('ui-action'), root.querySelector('#dec-copy').matches('.validate-secondary:not(.ui-action)')], [true, true]);
        assert.match(text(card.querySelector('.cs-docs')), /submit_snapshot and submitSnapshot both work/);
        assert.match(text(root.querySelector('#dec-result')), /timestamp\.set/);
        assert.ok(P.decode.fetched.some(u => u.includes('/api/decode/77')));
    });
    test('the runtime version is a table of four rows, the block in words, with the JSON behind a disclosure', () => {
        const box = at('runtime').querySelector('#rt-result');
        const rows = Array.from(box.querySelectorAll('table.ui-kv tr')).map(r => Array.from(r.children).map(text));
        assert.deepEqual(rows, [['Spec name', 'polkadex-<node>'], ['Spec version', '394'], ['Transaction version', '5'], ['Block', 'Latest']]);
        const d = box.querySelector('details');
        assert.deepEqual([text(d.querySelector('summary')), d.open], ['Raw JSON', false]);
        assert.deepEqual(JSON.parse(d.querySelector('pre').textContent), API['/api/runtime']);
        assert.equal(box.querySelectorAll('pre').length, 1);
    });
    test('a past block is a link to it', async () => {
        const r = await runPage({ path: 'runtime', seed: { pdex_tour_seen_v1: '1' }, api: { ...API, '/api/runtime': { ...API['/api/runtime'], at: { block: 77, hash: '0xab' } } },
            steps: [{ wait: 250 }, { type: '#rt-at', value: '77' }, { click: '#rt-run', wait: 100 }, { dump: '#rt-result' }] });
        const a = parse(r.dumps[0]).document.querySelector('table.ui-kv a');
        assert.deepEqual([a.getAttribute('href'), text(a)], ['/block/77', '77']);
        assert.ok(r.fetched.some(u => u.endsWith('/api/runtime?at=77')));
    });
    test('Fetch, Read and Call are the actions; every tool keeps its place and its id', () => {
        const root = at('runtime');
        for (const [id, word] of [['rt-run', 'Fetch'], ['rt-const-run', 'Read'], ['rpc-run', 'Call']]) { const b = root.querySelector('#' + id); assert.deepEqual([text(b), b.classList.contains('ui-action')], [word, true]); }
        assert.deepEqual(['rt-at', 'rt-status', 'rt-pallet', 'rt-const', 'rt-const-status', 'rt-const-result', 'rt-query-browser', 'rpc-method', 'rpc-params', 'rpc-status', 'rpc-result', 'rt-direct', 'rt-playground', 'rt-polkadex', 'rt-fields', 'rt-submit'].filter(id => !root.querySelector('#' + id)), []);
        assert.equal(text(root.querySelector('#rt-at').closest('label').querySelector('em')), 'optional, blank for latest');
    });
});

describe('Utilities', () => {
    test('the privacy line stays, beside the tool it is about', () => {
        assert.equal(text(at('utilities').querySelector('#ut-sign .ui-section-title + .ui-section-caption')), 'Verify locally. Signing shares the message with your wallet.');
    });
    test('every tool and the settings stay on the page, the settings in a card of their own', () => {
        const root = at('utilities');
        assert.deepEqual(['ut-addr', 'ut-prefix', 'ut-addr-run', 'ut-hash-in', 'ut-hash-run', 'ut-sign', 'ut-codecs', 'ut-vf-addr', 'ut-vf-msg', 'ut-vf-sig', 'ut-vf-run', 'ut-settings'].filter(id => !root.querySelector('#' + id)), []);
        assert.ok(root.querySelector('#ut-settings').matches('.cs-panel.glass'));
        assert.ok(root.querySelector('#ut-settings [data-settings-panel]'));
        assert.deepEqual(Array.from(root.querySelectorAll('#ut-prefix option')).map(o => [o.value, text(o)]), [['88', 'Polkadex (88)'], ['0', 'Polkadot (0)'], ['2', 'Kusama (2)'], ['42', 'Generic Substrate (42)']]);
    });
});

describe('Developers', () => {
    // The document as server.js builds it: the template from the source, filled with the modules it names.
    const SERVER = readRepo('server.js', import.meta.url);
    const doc = () => {
        const i = SERVER.indexOf('const DEVELOPERS_HTML = `'), j = SERVER.indexOf('</html>`;', i);
        assert.ok(i > 0 && j > i);
        const SITE_URL = 'https://explorer.polkadex.ee';
        return new Function('SITE_URL', 'OG_CARDS', 'sharedEscapeHtml', 'renderToc', 'renderOutline', 'DEVELOPERS_BODIES', `${SERVER.slice(i, j + 9)}\nreturn DEVELOPERS_HTML;`)(SITE_URL, OG_CARDS, escapeHtml, renderToc, renderOutline, developersBodies({ siteUrl: SITE_URL }));
    };
    const css = () => /<style>([\s\S]*?)<\/style>/.exec(doc())[1];
    test('the document has no script and keeps its title byte for byte', () => {
        assert.ok(!/<script/i.test(doc()));
        assert.ok(doc().includes('<title>Developers \u2014 Polkadex Explorer API Reference</title>'));
        assert.equal(doc().match(/<style>/g).length, 1, 'its styles stay inline');
    });
    test('the same heading and line as the page in the app, and no dash in the body', () => {
        const d = parse(/<body>([\s\S]*)<\/body>/.exec(doc())[1]).document;
        assert.deepEqual([text(d.querySelector('h1')), text(d.querySelector('.tag'))], ['Developers', 'JSON API for Polkadex Mainnet. Read only.']);
        assert.deepEqual(dashes(d.body), []);
    });
    test('links in the site violet; the contents are a wrapped row of 44 px links', () => {
        assert.match(css(), /(^|\n)a\{color:#A48FE4;/);
        assert.match(css(), /nav\.toc\{display:flex;flex-wrap:wrap;gap:8px 16px\}/);
        const link = /nav\.toc a\{([^}]*)\}/.exec(css());
        assert.ok(link && /display:inline-flex/.test(link[1]) && /min-height:44px/.test(link[1]), link && link[1]);
        assert.match(doc(), /<nav class="toc" aria-label="On this page">/);
    });
    test('the header links Home, Help and llms.txt; the footer adds Privacy and Cookies', () => {
        const d = parse(/<body>([\s\S]*)<\/body>/.exec(doc())[1]).document;
        const links = (sel) => Array.from(d.querySelectorAll(sel)).map(a => [text(a), a.getAttribute('href').replace('https://explorer.polkadex.ee', '')]);
        assert.deepEqual(links('header.site nav a'), [['Home', '/'], ['Help', '/help'], ['llms.txt', '/llms.txt']]);
        assert.deepEqual(links('footer a').map(l => l[1]), ['/', '/llms.txt', '/help', '/privacy', '/cookies', 'https://github.com/Polkadex-Substrate']);
    });
    test('every route, section and anchor is still in both', () => {
        for (const html of [doc(), P.developers.dumps[0]]) {
            const d = parse(html).document;
            const codes = Array.from(d.querySelectorAll('li code')).map(text);
            assert.deepEqual(allRoutes().map(r => `${r.method} ${r.path}`).filter(r => !codes.includes(r)), []);
            for (const a of d.querySelectorAll('nav[aria-label="On this page"] a')) assert.ok(d.getElementById(a.getAttribute('href').slice(1)), a.outerHTML);
        }
    });
    test('the facts of the reworded lines stay', () => {
        assert.match(findSection('analytics').routes[0].summary, /N clamped to 1 to 365/);
        assert.match(findSection('chain').routes.map(r => r.summary).join('\n'), /found:false means "not in the scanned window", NOT "does not exist"/);
        for (const f of ['README.md', 'public/llms.txt']) assert.ok(readRepo(f, import.meta.url).replace(/\s+/g, ' ').includes(RPC_NOT_READY.error), `${f} shows another 503 message`);
    });
    test('in the app: the contents are 44 px links on a phone, no padding of its own', () => {
        const root = at('developers'), stack = root.querySelector('#developers-page-content');
        assert.equal(declared(stack, 'padding', 375), '0');
        assert.ok(px(declared(root.querySelector('.developers-toc a'), 'min-height', 375)) >= 44);
    });
});

describe('Validate', () => {
    test('the title is h1.ui-page-title, words unchanged', () => {
        const hs = at('validate').querySelectorAll('h1');
        assert.equal(hs.length, 1);
        assert.deepEqual([text(hs[0]), hs[0].className], ['Validate', 'ui-page-title']);
    });
    test('every gap between blocks is 24: an empty or hidden block takes none', () => {
        const hub = at('validate').querySelector('.validate-hub');
        assert.equal(declared(hub, 'gap', 1280), '24px');
        for (const e of hub.children) {
            const empty = !e.textContent.trim() && !e.querySelector('input, button, a, svg');
            if (empty || e.hidden) assert.equal(declared(e, 'display', 1280), 'none', e.id || e.className);
            assert.ok(!px(declared(e, 'margin-top', 1280)) && !px(declared(e, 'margin-bottom', 1280)), e.className);
        }
    });
});
