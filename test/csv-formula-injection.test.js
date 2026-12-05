// A validator name is a user-controlled on-chain identity. A cell that begins = + - @ TAB or CR runs as a formula
// when the CSV is opened in Excel or Sheets (OWASP CSV injection). The REAL exporters are executed here.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readRepo, bodyOf } from './helpers/source.js';

const SCRIPT = readRepo('script.js', import.meta.url);
const HOSTILE = ['=1+1', '+1', '-1', '@x', '\t=1+1', '\r=1+1', '=HYPERLINK("http://evil","x")'];

// Parse CSV text into rows of cells (handles quotes, doubled quotes, embedded newlines).
function parse(text) {
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
        else if (c === '"') q = true;
        else if (c === ',') { row.push(cell); cell = ''; }
        else if (c === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; }
        else cell += c;
    }
    row.push(cell); rows.push(row);
    return rows;
}
const FORMULA = /^[=+\-@\t\r]/;

function staking() {
    const cap = { blob: null };
    const ctx = { console, Number, String, Date, JSON, Array, Set, Math, Promise,
        downloadStakingBlob: (n, t) => { cap.blob = t; }, formatLocalDateTime: () => '2026-01-02 03:04:05' };
    vm.createContext(ctx);
    vm.runInContext([bodyOf(SCRIPT, 'getFilteredRewards'), bodyOf(SCRIPT, 'stakingCsvCell'), bodyOf(SCRIPT, 'downloadStakingRewardsCSV'),
        'let stakingRewardsData = null; let stakingRewardFilter = "all";',
        'globalThis.__csv = (d) => { stakingRewardsData = d; downloadStakingRewardsCSV(); };'].join('\n'), ctx);
    return { ctx, cap };
}

describe('staking rewards CSV', () => {
    for (const name of HOSTILE) {
        test(`validator name ${JSON.stringify(name)} cannot start a formula`, () => {
            const p = staking();
            p.ctx.__csv({ address: 'a', claimed: [{ era: 8, amount: 3, validator: 'v', validatorName: name, block: 5, blockHash: '0xa', timestamp: 1000 }], unclaimed: [] });
            const cells = parse(p.cap.blob)[1];
            assert.equal(cells[7], "'" + name, 'name cell');
            for (const c of cells) assert.doesNotMatch(c, FORMULA, `cell ${JSON.stringify(c)}`);
        });
    }
    test('amounts, eras and blocks stay plain numbers, including a negative amount', () => {
        const p = staking();
        p.ctx.__csv({ address: 'a', claimed: [{ era: 8, amount: -2.5, validator: 'v', validatorName: 'ok', block: 5, blockHash: '0xa', timestamp: 1000 }], unclaimed: [] });
        const c = parse(p.cap.blob)[1];
        assert.equal(c[0], '8'); assert.equal(c[2], '-2.500000'); assert.equal(c[5], '5');
        assert.equal(c[7], 'ok');
    });
});

describe('chain-state CSV', () => {
    function chain() {
        const ctx = { Date, JSON, String, Array, Object };
        vm.createContext(ctx);
        vm.runInContext([bodyOf(SCRIPT, 'csvCell'), bodyOf(SCRIPT, 'chainStateCsv'), ''].join('\n'), ctx);
        return ctx;
    }
    for (const name of HOSTILE) {
        test(`struct field value ${JSON.stringify(name)} cannot start a formula`, () => {
            const rows = parse(chain().chainStateCsv({ pallet: 'identity', item: 'x', json: { display: name } }));
            const cell = rows[1][7];
            assert.equal(cell, "'" + name);
            for (const c of rows[1]) assert.doesNotMatch(c, FORMULA);
        });
    }
    test('hostile vec element and map entry value are guarded, numeric index and number values are not', () => {
        const ctx = chain();
        const vec = parse(ctx.chainStateCsv({ pallet: 'p', item: 'i', json: ['=1+1', -5, 7] }));
        assert.equal(vec[1][7], "'=1+1"); assert.equal(vec[2][7], '-5'); assert.equal(vec[2][6], '1'); assert.equal(vec[3][7], '7');
        const map = parse(ctx.chainStateCsv({ pallet: 'p', item: 'i', entries: [{ key: '@k', keyHex: '0x01', value: { json: '+2' } }] }));
        assert.equal(map[1][6], "'@k"); assert.equal(map[1][8], "'+2");
    });
});
