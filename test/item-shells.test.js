// #314: the HTML the server sends for an item page names that item, before any script runs.
//
// Search engines read the served HTML first. Governance items had no canonical there and all shared the section's title;
// blocks, validators, accounts and transactions carried the canonical and title of the home page. nginx now picks a
// shell per kind of item (dist/_item/<kind>.html, written by tools/og/shells.mjs) and fills in the address and the name
// from the URL, only when the URL is a well formed item address. Everything here is read from what is served.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keyring } from '@polkadot/keyring';
import { encodeAddress } from '@polkadot/util-crypto';
import { OG_ORIGIN, ogImageUrl, ogCardFor } from '../lib/og-route.js';
import { OG_ROUTES } from '../lib/og-images.js';
import { writeShells, extractRouteSeo, escapeAttr } from '../tools/og/shells.mjs';
import { shortHash } from '../lib/discussion-lifecycle.js';
import { govItemPath } from '../lib/gov-detail.js';
import { governanceSitemapUrls } from '../lib/sitemap-items.js';
import { parseNginx, serverOn, locationsIn, render } from './helpers/nginx-blocks.js';
import { nginxServe } from './helpers/nginx-items.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(path.join(ROOT, f), 'utf8');
const CONF = read('nginx.conf');
const ROUTE_SEO = extractRouteSeo(read('script.js'));

const ADDR = 'esm4teFDTrvy4VJ8msKTQmAywumeinGjzsrFzmTEB5FBiiekE';
const SHORT = `${ADDR.slice(0, 8)}\u2026${ADDR.slice(-6)}`;
const ACCT = `${ADDR.slice(0, 6)}\u2026${ADDR.slice(-5)}`;
const HASH = '0x' + '8e336bf80856779eb72122e029a4c60c0b7298892a91c972cf52b65d1dfe6884';
const E = ' \u2014 Polkadex Explorer';
const G = ' - Polkadex Governance';
const gov = (name) => ({ title: name + G, description: `${name}: status, votes, lifecycle and discussion on the Polkadex Explorer.` });

// path -> what the page must say of itself before scripts run.
const ITEMS = {
    '/block/100': { title: 'Block #100' + E, description: 'Polkadex Mainnet block #100: extrinsics, events, author, and timestamp.' },
    '/block/0': { title: 'Block #0' + E, description: 'Polkadex Mainnet block #0: extrinsics, events, author, and timestamp.' },
    '/block/13766525': { title: 'Block #13766525' + E, description: 'Polkadex Mainnet block #13766525: extrinsics, events, author, and timestamp.' },
    [`/validator/${ADDR}`]: { title: `Validator ${SHORT}` + E, description: `Polkadex validator ${ADDR}: era history, commission, stake, and nominators.` },
    [`/account/${ADDR}`]: { title: `Account ${ACCT} - Polkadex Explorer`, description: `Polkadex account ${ADDR}: balance, what is locked or reserved, transfers and events.` },
    [`/tx/13749078/${HASH}`]: { title: `Transaction ${HASH.slice(0, 12)}\u2026 - Polkadex Explorer`, description: `Polkadex Mainnet transaction ${HASH} in block #13749078.` },
    '/democracy/referendum/40': gov('Referendum #40'),
    '/democracy/referendum/0': gov('Referendum #0'),
    '/democracy/proposal/3': gov('Public Proposal #3'),
    [`/democracy/external/${HASH}`]: gov(`External proposal ${shortHash(HASH)}`),
    '/council/motion/148': gov('Council Motion #148'),
    '/council/tc-motion/2': gov('Technical Committee Motion #2'),
};
// Addresses that look like items and are not, or that the scripts send to another address: no canonical at all.
const NOT_ITEMS = [
    '/block/abc', '/block/0100', '/block/-1', '/block/1.5', '/block/12345678901', '/block/100/x', `/block/${HASH}`,
    '/block/100\n', '/block/\n100', '/tx/\n/x', '/democracy/\n/5', '/block/"><script>alert(1)</script>', '/block/100"onload="x',
    '/validator/abc', `/validator/${ADDR}x`, `/validator/${ADDR.slice(0, -1)}`, `/validator/${ADDR.slice(0, -1)}0`, `/account/${ADDR}/y`,
    '/account/15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5', '/account/<b>',
    '/tx/5', `/tx/x/${HASH}`, `/tx/5/${HASH.slice(0, -1)}`, `/tx/5/${HASH}0`, `/tx/05/${HASH}`, `/tx/5/${HASH.toUpperCase()}`, '/tx/5/event-5-1',
    '/extrinsic/5', '/democracy/referendum/x', '/democracy/referendum/07', '/democracy/referendum/1234567890', '/democracy/referendum/5/6',
    '/democracy/external/0xabc', '/democracy/unknown/5', '/council/motion/0xabc', `/council/motion/${HASH}`, `/council/tc-motion/${HASH}`,
    '/treasury/proposal/3', '/discussions/12', `/staking-rewards/${ADDR}`,
];
// Pages whose served HTML must not move.
const UNCHANGED = ['/', '/blocks', '/democracy', '/council', '/stake', '/validate', '/validate/node', `/validate/${ADDR}`, '/validate/setup',
    '/watchlist', '/wallet', `/wallet/${ADDR}`, '/help/brand-kit', '/nope', '/treasury/proposal/3', '/discussions/12', `/staking-rewards/${ADDR}`, '/democracy/referendum/x'];

const one = (html, re, what) => { const m = [...html.matchAll(re)]; assert.ok(m.length <= 1, `${m.length} ${what} tags`); return m.length ? m[0][1] : null; };
const canonicalOf = (h) => one(h, /<link\s+rel="canonical"\s+href="([^"]*)"/g, 'canonical');
const titleOf = (h) => one(h, /<title>([^<]*)<\/title>/g, 'title');
const metaOf = (h, attr, key) => one(h, new RegExp(`<meta\\s+${attr}="${key}"\\s+content="([^"]*)"`, 'g'), key);

let dist;
before(() => {
    dist = mkdtempSync(path.join(tmpdir(), 'item-shells-'));
    cpSync(path.join(ROOT, 'index.html'), path.join(dist, 'index.html'));
    cpSync(path.join(ROOT, 'public/og'), path.join(dist, 'og'), { recursive: true });
    writeShells({ distDir: dist, scriptPath: path.join(ROOT, 'script.js') });
});
after(() => rmSync(dist, { recursive: true, force: true }));

// The same questions for the reader of nginx.conf and for a real nginx. `serve(uri)` -> HTML.
function itemChecks(serve) {
    test('an item page carries its own canonical, og:url, title and description', async () => {
        for (const [uri, want] of Object.entries(ITEMS)) {
            for (const asked of [uri, uri + '/']) {
                const html = await serve(asked);
                assert.equal(canonicalOf(html), OG_ORIGIN + uri, asked);
                assert.equal(metaOf(html, 'property', 'og:url'), OG_ORIGIN + uri, asked);
                assert.equal(titleOf(html), escapeAttr(want.title), asked);
                assert.equal(metaOf(html, 'name', 'description'), escapeAttr(want.description), asked);
                assert.ok(!html.includes('%%'), `${asked}: a placeholder was left in the page`);
            }
        }
    });
    test('the old /extrinsic/ address names the /tx/ page, as the scripts do', async () => {
        const html = await serve(`/extrinsic/5/${HASH}`);
        assert.equal(canonicalOf(html), `${OG_ORIGIN}/tx/5/${HASH}`);
        assert.equal(metaOf(html, 'property', 'og:url'), `${OG_ORIGIN}/tx/5/${HASH}`);
    });
    test('anything else gets no canonical, and nothing of the address is written into the page', async () => {
        for (const uri of NOT_ITEMS) {
            const html = await serve(uri);
            assert.equal(canonicalOf(html), null, uri);
            assert.equal(metaOf(html, 'property', 'og:url'), null, uri);
            assert.ok(!html.includes('%%'), `${uri}: a placeholder was left in the page`);
            assert.ok(!html.includes('alert(1)') && !html.includes('onload="x'), `${uri}: the address reached the page`);
        }
    });
    test('item pages can be indexed and do not describe the home page to search engines', async () => {
        for (const uri of [...Object.keys(ITEMS), '/block/abc']) {
            const html = await serve(uri);
            assert.doesNotMatch(metaOf(html, 'name', 'robots'), /noindex/, uri);
            assert.match(html, /type="application\/ld\+json-disabled" id="home-jsonld"/, uri);
        }
    });
    test('link previews are unchanged: the same card, title and text as before', async () => {
        for (const uri of [...Object.keys(ITEMS), '/block/abc']) {
            const html = await serve(uri);
            const section = OG_ROUTES.find(r => r.path === '/' + uri.split('/')[1]);
            const src = read('index.html');
            const title = section ? escapeAttr(ROUTE_SEO[section.seo].title) : metaOf(src, 'property', 'og:title');
            const text = section ? escapeAttr(ROUTE_SEO[section.seo].description) : metaOf(src, 'property', 'og:description');
            assert.equal(metaOf(html, 'property', 'og:image'), ogImageUrl(ogCardFor(uri)), uri);
            assert.equal(metaOf(html, 'property', 'og:title'), title, uri);
            assert.equal(metaOf(html, 'property', 'og:description'), text, uri);
            assert.equal(metaOf(html, 'name', 'twitter:title'), title.replace(/^$/, title), uri);
        }
    });
    test('section pages, noindex pages and other links are served byte for byte as the build wrote them', async () => {
        const deep = (s) => `${s}/_deep.html`;
        const file = { '/': 'index.html', '/help/brand-kit': 'index.html', '/nope': 'index.html', '/validate/node': 'validate/node/index.html' };
        for (const uri of UNCHANGED) {
            const parts = uri.split('/').slice(1);
            const rel = file[uri] || (parts.length === 1 ? `${parts[0]}/index.html` : deep(parts[0]));
            assert.equal(await serve(uri), readFileSync(path.join(dist, rel), 'utf8'), uri);
        }
    });
}

for (const port of [8080, 8443]) {
    describe(`the served HTML on port ${port}, read from nginx.conf`, () => {
        itemChecks((uri) => nginxServe(CONF, dist, port)(uri).html);
        test('the item shells are not pages of their own', () => {
            const [loc] = locationsIn(serverOn(parseNginx(CONF), port), m => m === '^~ /_item/');
            assert.ok(loc, 'no location for /_item/');
            assert.equal(loc.body.map(render).join(' '), 'return 404;');
        });
    });
}

describe('the scripts and the server say the same of an item', () => {
    const src = read('script.js');
    test('blocks, validators, accounts and transactions: the first title and text script.js sets are the served ones', () => {
        const provisional = (page) => {
            const at = src.indexOf(`updateSeoMeta('${page}', {`);
            const m = /title: `([^`]*)`,\s*description: `([^`]*)`,\s*canonicalPath: `([^`]*)`/.exec(src.slice(at, at + 600));
            assert.ok(m, page);
            return m.slice(1);
        };
        const fill = (s, v) => s.replace(/\$\{(\w+)\}/g, (_, k) => { assert.ok(k in v, k); return v[k]; });
        for (const [page, uri, v] of [
            ['block-details', '/block/100', { id: '100' }],
            ['validator-details', `/validator/${ADDR}`, { address: ADDR, shortAddr: SHORT }],
            ['account-details', `/account/${ADDR}`, { address: ADDR, shortAddr: ACCT }],
            ['tx-details', `/tx/13749078/${HASH}`, { block: '13749078', hash: HASH, shortHash: HASH.slice(0, 12) }],
        ]) {
            const [title, description, canonical] = provisional(page).map(s => fill(s, v));
            assert.deepEqual({ title, description }, ITEMS[uri], page);
            assert.equal(canonical, uri, page);
        }
    });
    test('governance items: the canonical is the page path the item page sets', () => {
        assert.ok(ITEMS[govItemPath('referendum', 40)]);
        assert.ok(ITEMS[govItemPath('proposal', 3)]);
        assert.ok(ITEMS[govItemPath('external', HASH)]);
        assert.ok(ITEMS[govItemPath('motion', 148, 'council')]);
        assert.ok(ITEMS[govItemPath('motion', 2, 'technicalCommittee')]);
        // A motion opened by its hash is sent to its index by the scripts, which nginx cannot know: no canonical.
        assert.ok(NOT_ITEMS.includes(govItemPath('motion', HASH, 'council')));
    });
});

test('every Polkadex address has the shape nginx accepts', () => {
    const serve = nginxServe(CONF, dist, 8080);
    const ring = new Keyring({ type: 'sr25519', ss58Format: 88 });
    const keys = [new Uint8Array(32), new Uint8Array(32).fill(255), ...Array.from({ length: 200 }, (_, i) => { const k = new Uint8Array(32); for (let j = 0; j < 32; j++) k[j] = (i * 37 + j * 101 + i * j * 13) & 255; return k; })];
    for (const k of keys) { const a = encodeAddress(k, ring.ss58Format ?? 88); assert.equal(canonicalOf(serve(`/account/${a}`).html), `${OG_ORIGIN}/account/${a}`, a); }
});

test('every pattern that fills a page reads the address to its very end, with the end mark', () => {
    // `$` also accepts a trailing line break in nginx, and JavaScript has no \z, so the reader above cannot tell them apart.
    const maps = parseNginx(CONF).filter(n => n.words[0] === 'map' && /^\$og_item_/.test(n.words[2]));
    assert.equal(maps.length, 4);
    for (const m of maps) for (const { words: [key, value] } of m.body.filter(n => n.words[0] !== 'default')) {
        if (value === '/_item/none.html') { assert.ok(!key.includes('?<'), key); continue; }
        assert.match(key, /^"~\^\/.*\/\?\\z"$|^"~\^\(\?<og_path>.*\/\?\\z"$/, key);
        assert.doesNotMatch(value, /\$uri|\$request_uri|\$args/, value);
    }
});

test('the two servers use the same rules for pages', () => {
    const rules = (port) => locationsIn(serverOn(parseNginx(CONF), port), m => m === '/')[0].body.map(render).filter(r => /^(try_files|sub_filter|set \$item_)/.test(r));
    assert.deepEqual(rules(8080), rules(8443));
    assert.ok(rules(8080).some(r => r === 'sub_filter_once off;'));
});

describe('the sitemap lists the governance items', () => {
    test('one address per referendum and motion, the canonical one, newest first', () => {
        const urls = governanceSitemapUrls({
            siteUrl: OG_ORIGIN,
            referenda: () => [{ refIndex: 41 }, { refIndex: 40 }, { refIndex: 0 }],
            councilMotions: () => [{ motionIndex: 147, hash: HASH }, { motionIndex: 148, hash: HASH }],
            technicalMotions: () => [{ motionIndex: 2, hash: HASH }],
        });
        assert.deepEqual(urls.map(u => u.loc.slice(OG_ORIGIN.length)), ['/democracy/referendum/41', '/democracy/referendum/40', '/democracy/referendum/0',
            '/council/motion/148', '/council/motion/147', '/council/tc-motion/2']);
        const serve = nginxServe(CONF, dist, 8443);
        for (const u of urls) {
            assert.equal(canonicalOf(serve(u.loc.slice(OG_ORIGIN.length)).html), u.loc, 'the served page calls itself something else');
            assert.ok(u.changefreq && u.priority);
            assert.equal(u.lastmod, undefined, 'we do not know when the item last changed, so we do not say');
        }
    });
    test('a row without a usable index is left out, and missing tables give nothing', () => {
        assert.deepEqual(governanceSitemapUrls({ siteUrl: OG_ORIGIN, referenda: () => [{ refIndex: null }, { refIndex: -1 }, { refIndex: 1.5 }, {}, null], councilMotions: () => [{ motionIndex: null, hash: HASH }, { motionIndex: 'x' }], technicalMotions: () => null }), []);
    });
    test('each list is capped, the newest kept', () => {
        const urls = governanceSitemapUrls({ siteUrl: OG_ORIGIN, limit: 2, referenda: () => [1, 2, 3].map(refIndex => ({ refIndex })), councilMotions: () => [], technicalMotions: () => [] });
        assert.deepEqual(urls.map(u => u.loc.split('/').pop()), ['3', '2']);
    });
    test('a table that cannot be read leaves the others in', () => {
        const broken = () => { throw new Error('no such table'); };
        const read3 = (a, b, c) => governanceSitemapUrls({ siteUrl: OG_ORIGIN, referenda: a, councilMotions: b, technicalMotions: c }).map(u => u.loc.slice(OG_ORIGIN.length));
        const r = () => [{ refIndex: 1 }], m = () => [{ motionIndex: 2 }];
        assert.deepEqual(read3(broken, m, m), ['/council/motion/2', '/council/tc-motion/2']);
        assert.deepEqual(read3(r, broken, m), ['/democracy/referendum/1', '/council/tc-motion/2']);
        assert.deepEqual(read3(r, m, broken), ['/democracy/referendum/1', '/council/motion/2']);
    });
    test('server.js adds them', () => {
        const src = read('server.js');
        const body = src.slice(src.indexOf('function buildSitemapXml()'), src.indexOf('// --- Cache-Control helpers ---'));
        assert.match(body, /governanceSitemapUrls\(/);
        for (const call of ['db.getDemocracyReferenda()', "db.getCollectiveMotionIndex('council')", "db.getCollectiveMotionIndex('technicalCommittee')"]) assert.ok(body.includes(call), call);
        const db = read('db.js');
        for (const f of ['getDemocracyReferenda', 'getCollectiveMotionIndex']) assert.match(db, new RegExp(`export function ${f}\\(`));
    });
});

// The same questions, answered by nginx: NGINX_BIN=/path/to/nginx (built with http_sub_module and http_realip_module).
describe('a real nginx', { skip: process.env.NGINX_BIN ? false : 'NGINX_BIN is not set' }, () => {
    let proc, port, home;
    const get = (uri) => new Promise((resolve, reject) => {
        const req = http.get({ port, path: encodeURI(uri), headers: { 'x-forwarded-proto': 'https', host: 'explorer.polkadex.ee' } }, res => {
            let s = ''; res.setEncoding('utf8'); res.on('data', d => { s += d; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: s }));
        });
        req.on('error', reject);
    });
    before(async () => {
        home = mkdtempSync(path.join(tmpdir(), 'item-nginx-'));
        for (const d of ['logs', 'cloudflare']) mkdirSync(path.join(home, d));
        port = await new Promise(r => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
        // Everything of nginx.conf up to the TLS server, with this machine's paths and port.
        const conf = CONF.slice(0, CONF.indexOf('listen 8443')).replace(/server\s*\{[^{}]*$/, '')
            .replace('listen 8080;', `listen 127.0.0.1:${port};`).replaceAll('/usr/share/nginx/html', dist)
            .replaceAll('/etc/nginx/cloudflare/', path.join(home, 'cloudflare') + '/').replaceAll('/var/log/nginx/', path.join(home, 'logs') + '/')
            .replaceAll('http://backend:3001', 'http://127.0.0.1:9');
        const file = path.join(home, 'nginx.conf');
        writeFileSync(file, `daemon off; master_process off; pid ${home}/pid; error_log ${home}/logs/error.log;\nevents {}\nhttp { types { text/html html; image/png png; }\n${conf}\n}\n`);
        const check = spawnSync(process.env.NGINX_BIN, ['-t', '-p', home, '-c', file], { encoding: 'utf8' });
        assert.equal(check.status, 0, check.stderr);
        proc = spawn(process.env.NGINX_BIN, ['-p', home, '-c', file], { stdio: 'ignore' });
        for (let i = 0; i < 50; i++) { try { await get('/'); return; } catch { await new Promise(r => setTimeout(r, 100)); } }
        throw new Error('nginx did not start: ' + (existsSync(`${home}/logs/error.log`) ? readFileSync(`${home}/logs/error.log`, 'utf8') : ''));
    });
    after(async () => { if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); } rmSync(home, { recursive: true, force: true }); });
    itemChecks(async (uri) => { const r = await get(uri); assert.equal(r.status, 200, uri); return r.body; });
    test('a query string stays out of the canonical', async () => {
        assert.equal(canonicalOf((await get('/democracy/referendum/40?post=3&x="><b>')).body), `${OG_ORIGIN}/democracy/referendum/40`);
    });
    test('the security and cache headers are still sent with item pages', async () => {
        const { headers } = await get('/block/100');
        assert.match(headers['content-security-policy'], /script-src 'self' 'wasm-unsafe-eval'/);
        assert.equal(headers['x-content-type-options'], 'nosniff');
        assert.equal(headers['cache-control'], 'no-cache, no-store, must-revalidate');
        assert.match(headers['content-type'], /^text\/html/);
    });
    test('the shells themselves answer 404, and a section folder never lists or refuses', async () => {
        for (const f of ['/_item/block.html', '/_item/none.html', '/_item/']) assert.equal((await get(f)).status, 404, f);
        for (const f of ['/block', '/block/', '/account/', '/tx/']) assert.equal((await get(f)).status, 200, f);
    });
});
