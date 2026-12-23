// Reported 4 Dec: the reward history table on /staking-rewards shows the Validator column as short addresses
// (esopBG1e…xVEiRR) although /api/validators names them ("SkyTiger / 05"). Route and renderer are EXECUTED here.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { Window } from 'happy-dom';
import { encodeAddress, decodeAddress } from '@polkadot/util-crypto';
import * as db from '../db.js';
import { summarizeRewards } from '../lib/reward-dedup.js';
import { escapeHtml } from '../lib/html-escape.js';
import { readRepo, bodyOf } from './helpers/source.js';

const SERVER = readRepo('server.js', import.meta.url);
const SCRIPT = readRepo('script.js', import.meta.url);
const at88 = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
const ME = at88(1), NAMED = at88(2), NAMED2 = at88(3), PLAIN = at88(4);
const dirs = [];
after(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } } });

function routeSource(p) {
    const start = SERVER.indexOf(`app.get('${p}'`);
    assert.ok(start !== -1, 'route not found');
    let i = SERVER.indexOf('=> {', start) + 3, depth = 0;
    for (; i < SERVER.length; i++) { if (SERVER[i] === '{') depth++; else if (SERVER[i] === '}' && --depth === 0) break; }
    return SERVER.slice(start, SERVER.indexOf(';', i) + 1);
}
const fakeRes = () => { const r = { headers: {}, statusCode: 200, body: undefined, set(k, v) { r.headers[k.toLowerCase()] = v; return r; }, status(c) { r.statusCode = c; return r; }, json(b) { r.body = JSON.parse(JSON.stringify(b)); return r; } }; return r; };

async function callRoute() {
    const handlers = {};
    const ctx = {
        console: { warn() {}, log() {}, error() {} }, Number, String, Array, Set, Map, Math, Date, JSON, Promise, Object, Error,
        app: { get: (p, fn) => { handlers[p] = fn; } }, globalApi: { query: {} }, db, summarizeRewards,
        isValidAddress: (a) => { try { decodeAddress(a); return true; } catch { return false; } }, normalizeAddress: (a) => a,
        getIdentity: async () => 'Unknown', balanceToPDEX: Number, UNCLAIMED_TTL: 1e9, computingUnclaimed: new Set(), recomputeUnclaimed() {},
        freshnessHead: async () => 1, freshnessNow: () => ({}), isFreshRequest: () => false, computeRealizedApr: () => null,
        serverError: (res, err) => res.status(500).json({ error: String(err && err.message) }),
        setTimeout, clearTimeout, process: { env: {} }
    };
    vm.createContext(ctx);
    // #192: the bond check the route makes (no staking query here: the read fails, so every entry stays claimable),
    // with the timeout helper that bounds each of its reads.
    const optLine = (start) => { const i = SERVER.indexOf(start); return i === -1 ? '' : SERVER.slice(i, SERVER.indexOf('\n', i)); };
    const optBody = (name) => { try { return bodyOf(SERVER, name); } catch { return ''; } };
    vm.runInContext([bodyOf(SERVER, 'withTimeout'), optLine('const BONDED_TTL_MS'), optBody('validatorsNotBonded'), optLine('const ROLE_RETRY_MS'), optBody('roleRead'), optBody('validatorIntent'), 'async ' + (optBody('stakingRole') || 'function stakingRole() {}'), routeSource('/api/staking-rewards/:address')].join('\n'), ctx);
    const res = fakeRes();
    await handlers['/api/staking-rewards/:address']({ params: { address: ME }, query: {}, path: 'x' }, res);
    return res;
}

describe('/api/staking-rewards/:address names the validator on every row', () => {
    before(() => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdex-vn-'));
        dirs.push(dir);
        db.initDb(dir, true, { awaitMigrator: false });
        db.replaceValidators([{ address: NAMED, name: 'SkyTiger / 05' }, { address: NAMED2, name: 'opendex / 07' }, { address: PLAIN, name: null }], {});
        db.replaceUnclaimed(ME, [{ era: 9, validator: NAMED2, amount: 2 }, { era: 9, validator: PLAIN, amount: 1 }]);
    });
    test('claimed and unpaid rows carry validatorName; unnamed is null', async () => {
        db.insertStakingRewards([{ id: 'r1', stash: ME, era: 8, amount: 3, validator: NAMED, block: 5, blockHash: '0xa', eventIndex: 1, timestamp: 1000 }]);
        const r = await callRoute();
        assert.equal(r.statusCode, 200, JSON.stringify(r.body));
        assert.ok(r.body.claimed.length >= 1, 'claimed fixture missing');
        assert.equal(r.body.claimed.find(x => x.validator === NAMED).validatorName, 'SkyTiger / 05');
        assert.equal(r.body.unclaimed.find(x => x.validator === NAMED2).validatorName, 'opendex / 07');
        assert.equal(r.body.unclaimed.find(x => x.validator === PLAIN).validatorName, null);
    });
});

function page() {
    const win = new Window({ url: 'https://explorer.test/staking-rewards', settings: { disableJavaScriptEvaluation: true } });
    const doc = win.document;
    doc.body.innerHTML = '<div id="staking-rewards-results"></div>';
    const cap = { cols: null, rows: null, blob: null };
    const ctx = {
        console, Promise, Object, JSON, Array, Map, Set, String, Number, Math, Date, encodeURIComponent, window: win, document: doc,
        stakingFormatPDEX: (v) => String(v), stakingFormatNumber: String, stakingEscapeHtml: escapeHtml, formatLocalDateTime: () => 'now',
        stakingShortAddress: (a) => String(a).slice(0, 8) + '…' + String(a).slice(-6), stakingCsvCell: (v) => String(v),
        downloadStakingBlob: (name, text) => { cap.blob = text; }, REFRESH_UI: {},
        renderStakingAprCard: () => '', renderStakingRewardsChart() {}, makeTable: (o) => { cap.cols = o.columns; cap.rows = o.rows; o.container.innerHTML = ''; }
    };
    vm.createContext(ctx);
    vm.runInContext([bodyOf(SCRIPT, 'getFilteredRewards'), bodyOf(SCRIPT, 'downloadStakingRewardsCSV'),
        'let stakingRewardsData = null; let stakingRewardFilter = "all";',
        'globalThis.__cell = (d, row) => { stakingRewardsData = d; return null; };',
        'globalThis.__csv = (d) => { stakingRewardsData = d; downloadStakingRewardsCSV(); };'].join('\n'), ctx);
    return { ctx, cap };
}

// The Validator column's format function, taken from the real column table in renderStakingRewards.
function validatorFormat() {
    const body = bodyOf(SCRIPT, 'renderStakingRewards');
    const i = body.indexOf("key: 'validator'");
    assert.ok(i > 0, 'validator column not found');
    const f = body.indexOf('format: row =>', i);
    const end = body.indexOf('\n            },', f);
    const src = body.slice(f + 'format: row =>'.length, end);
    return vm.runInNewContext('(row) =>' + src, { stakingEscapeHtml: escapeHtml, stakingShortAddress: (a) => String(a).slice(0, 8) + '…' + String(a).slice(-6), encodeURIComponent });
}

describe('the Validator cell and the downloads', () => {
    test('a named validator shows its name, links to the validator page, short address kept as title', () => {
        const html = validatorFormat()({ validator: NAMED, validatorName: 'SkyTiger / 05', status: 'claimed' });
        assert.match(html, /SkyTiger \/ 05/);
        assert.ok(html.includes(`href="/validator/${NAMED}"`));
        assert.ok(html.includes(NAMED.slice(0, 8)), 'short address not kept');
    });
    test('an unnamed validator stays the short address, an unpaid row is named too', () => {
        const f = validatorFormat();
        const plain = f({ validator: PLAIN, validatorName: null, status: 'claimed' });
        assert.ok(plain.includes(PLAIN.slice(0, 8) + '…'));
        assert.doesNotMatch(plain, /Unknown/);
        assert.match(f({ validator: NAMED2, validatorName: 'opendex / 07', status: 'unclaimed' }), /opendex \/ 07/);
    });
    test('CSV carries the name in a new last column; existing columns unchanged', () => {
        const p = page();
        p.ctx.__csv({ address: ME, claimed: [{ era: 8, amount: 3, validator: NAMED, validatorName: 'SkyTiger / 05', block: 5, blockHash: '0xa', timestamp: 1000 }], unclaimed: [] });
        const [head, row] = p.cap.blob.split('\r\n');
        assert.equal(head, 'Era,Date (UTC),Amount (PDEX),Status,Validator,Block,Block Hash,Validator Name');
        assert.ok(row.endsWith(',SkyTiger / 05'), row);
    });
});
