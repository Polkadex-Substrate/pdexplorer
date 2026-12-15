// Story #179: the unpaid rewards index (docs/unpaid-rewards-index.md).
//
// Unpaid rewards used to be recomputed per address on request (recomputeUnclaimed), reading every era of the
// history window from the chain, and production showed "Updating" with 0.0000 PDEX for stakers who are owed.
// The indexer now keeps one row per (address, era, validator, page) in unpaid_rewards, and every live cycle does
// only what is new since its watermark.
//
// What is proved here, with REAL codecs from the mainnet 394 metadata fixture and a temp database:
//   - the reward math per page in planck, Perbill rounding as the pallet does it (from_rational rounds down,
//     Perbill * Balance rounds to nearest with ties down), commission, the validator's own stake on page 0 only,
//     several pages, the legacy (clipped) math;
//   - an era with only legacy (clipped) exposure on a paged runtime is listed as one page, page 0, read from
//     ErasStakersClipped (#188: pallet-staking 45.1.0 pays it; the #179 review had skipped it), paid when
//     ClaimedRewards holds page 0 or the ledger's legacyClaimedRewards holds the era, counted in the watermark,
//     and the on-demand path gives the same numbers; eras the old code skipped are re-read once;
//   - the first cycles backfill the window once; a live cycle reads two values when no era ended, and only the
//     new era's storage when one did (the chain reads are counted);
//   - a PayoutStarted event removes exactly its (era, validator, page) rows;
//   - a restart resumes from the markers and the watermark without double rows or re-reads;
//   - an era that leaves the history depth is dropped;
//   - the index gives the same numbers as the on-demand computation (computeStashUnclaimed) for a sample;
//   - a reorganisation rewinds the evidence watermark and re-reads the eras it touched, at several heights in a row
//     too, and a cycle that runs while the repair rescans cannot pass over the canonical payout;
//   - a cycle abandoned at its timeout writes no era rows later.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { decodeAddress } from '@polkadot/util-crypto';
import { u8aToHex, u8aConcat } from '@polkadot/util';
import { registryFromMetadata, loadFixture } from './helpers/extrinsic-builders.js';
import { readRepo, stripComments, bodyOf } from './helpers/source.js';
import * as db from '../db.js';
import { storedRewardStash, REWARD_NOTES_MAX_PER_BLOCK } from '../lib/reward-events.js';
import { computeStashUnclaimed } from '../lib/unclaimed-rewards.js';
import {
    perbillFromRational, perbillMul, pagePayouts, eraUnpaidRows, parsePayoutStarted, runUnpaidIndexCycle, aggregateUnpaid
} from '../lib/unpaid-index.js';

const SERVER = readRepo('server.js', import.meta.url);
const PDEX = 10n ** 12n;
const V1 = '0x' + 'd4'.repeat(32);
const V2 = '0x' + '8e'.repeat(32);
const N1 = '0x' + '11'.repeat(32);
const N2 = '0x' + '22'.repeat(32);
const N3 = '0x' + '33'.repeat(32);
const N9 = '0x' + '99'.repeat(32);

const toHex = (a) => u8aToHex(decodeAddress(a.toString()));
const argKey = (a) => { const s = a.toString(); return /^\d+$/.test(s) ? s : toHex(s); };

const fx = loadFixture('metadata-mainnet-394.json');
const registry = registryFromMetadata(fx.metadata);

// Staking storage decorated from the 394 metadata like polkadot.js: only items the runtime has exist, Optional
// items return Option<T>, Default items T's default; maps also get entries(era). Plain items (ActiveEra,
// CurrentEra) read data[Item]. Every call is counted by item name ('X' for a read, 'X.entries' for a scan).
function chain(data, { historyDepth = 4 } = {}) {
    const pallet = registry.metadata.pallets.find(p => p.name.toString() === 'Staking');
    const items = pallet.storage.unwrap().items;
    const calls = [];
    const staking = {};
    for (const it of items) {
        const itemName = it.name.toString();
        const optional = it.modifier.isOptional;
        const valueType = registry.createLookupType(it.type.isMap ? it.type.asMap.value : it.type.asPlain);
        const wrap = (v) => optional
            ? registry.createType(`Option<${valueType}>`, v === undefined ? null : v)
            : registry.createType(valueType, v);
        const name = itemName.charAt(0).toLowerCase() + itemName.slice(1);
        if (!it.type.isMap) {
            staking[name] = async () => { calls.push(itemName); return wrap(data.get()[itemName]); };
            continue;
        }
        const fn = async (...args) => { calls.push(itemName); return wrap((data.get()[itemName] || {})[args.map(argKey).join(':')]); };
        fn.entries = async (era) => {
            calls.push(itemName + '.entries');
            const store = data.get()[itemName] || {};
            return Object.keys(store)
                .filter(k => k.split(':')[0] === String(era))
                .map(k => {
                    const [e, who, page] = k.split(':');
                    const args = [registry.createType('u32', Number(e)), registry.createType('AccountId', who)];
                    if (page !== undefined) args.push(registry.createType('u32', Number(page)));
                    return [{ args }, wrap(store[k])];
                });
        };
        staking[name] = fn;
    }
    const api = { query: { staking }, consts: { staking: { historyDepth: registry.createType('u32', historyDepth) } } };
    return { api, calls };
}

function merge(...parts) {
    const out = {};
    for (const p of parts) for (const [k, v] of Object.entries(p)) out[k] = (v && typeof v === 'object' && !Array.isArray(v)) ? { ...(out[k] || {}), ...v } : v;
    return out;
}

// One era's reward data: 1000 PDEX + 7 planck, 3 points (V1 2, V2 1), V1 charges 7.5 %, V2 nothing.
const REWARD = 1000n * PDEX + 7n;
function rewardData(era) {
    return {
        ErasValidatorReward: { [`${era}`]: REWARD },
        ErasRewardPoints: { [`${era}`]: { total: 3, individual: { [V1]: 2, [V2]: 1 } } },
        ErasValidatorPrefs: {
            [`${era}:${V1}`]: { commission: 75_000_000, blocked: false },
            [`${era}:${V2}`]: { commission: 0, blocked: false }
        }
    };
}
// A legacy era (elected before the paged upgrade): clipped exposure, one page. N9 was clipped out.
function legacyEra(era) {
    return {
        ErasStakers: {
            [`${era}:${V1}`]: { total: 260n * PDEX, own: 100n * PDEX, others: [{ who: N1, value: 140n * PDEX }, { who: N9, value: 10n * PDEX }] },
            [`${era}:${V2}`]: { total: 40n * PDEX, own: 40n * PDEX, others: [] }
        },
        ErasStakersClipped: {
            [`${era}:${V1}`]: { total: 250n * PDEX, own: 100n * PDEX, others: [{ who: N1, value: 140n * PDEX }] },
            [`${era}:${V2}`]: { total: 40n * PDEX, own: 40n * PDEX, others: [] }
        }
    };
}
// A paged era: V1 total 300 PDEX + 3, own 100 PDEX + 1; page 0 N1 100 + N2 50 (+2 planck), page 1 N3 50.
// V2 has only its own stake (overview pageCount 0, so one page, page 0, with no nominators).
function pagedEra(era) {
    return {
        ErasStakersOverview: {
            [`${era}:${V1}`]: { total: 300n * PDEX + 3n, own: 100n * PDEX + 1n, nominatorCount: 3, pageCount: 2 },
            [`${era}:${V2}`]: { total: 50n * PDEX, own: 50n * PDEX, nominatorCount: 0, pageCount: 0 }
        },
        ErasStakersPaged: {
            [`${era}:${V1}:0`]: { pageTotal: 150n * PDEX + 2n, others: [{ who: N1, value: 100n * PDEX }, { who: N2, value: 50n * PDEX + 2n }] },
            [`${era}:${V1}:1`]: { pageTotal: 50n * PDEX, others: [{ who: N3, value: 50n * PDEX }] }
        }
    };
}
const ledgers = (legacyClaimed = []) => ({
    Bonded: { [V1]: V1, [V2]: V2 },
    Ledger: {
        [V1]: { stash: V1, total: 100n * PDEX, active: 100n * PDEX, unlocking: [], legacyClaimedRewards: legacyClaimed },
        [V2]: { stash: V2, total: 40n * PDEX, active: 40n * PDEX, unlocking: [], legacyClaimedRewards: [] }
    }
});

// The expected shares in planck, worked out by hand from the formulas in docs/unpaid-rewards-index.md:
//   validatorTotal(V1) = perbill(2, 3) * REWARD = 666666666 * (1000e12 + 7) / 1e9 = 666666666000004.66 -> 666666666000005
//   commission(V1)     = 75000000 * 666666666000005 / 1e9 = 49999999950000.37 -> 49999999950000
//   leftover(V1)       = 616666666050005
// Paged V1, page 0: own perbill(100e12+1, 300e12+3) = 333333333 -> 205555555144446,
//                    + commission * perbill(250e12+3, 300e12+3) = 833333333 -> 41666666608333; total 247222221752779
//   N1 perbill(100e12, 300e12+3) = 333333333 -> 205555555144446; N2 perbill(50e12+2, ...) = 166666666 -> 102777777263890
// Paged V1, page 1: commission * perbill(50e12, 300e12+3) = 166666666 -> 8333333291666.67 -> 8333333291667
//   N3 166666666 -> 102777777263890
// Legacy V1: own perbill(100, 250) = 400000000 -> 246666666420002; the page stake (total + own) saturates, so the
//   whole commission 49999999950000; total 296666666370002. N1 perbill(140, 250) = 560000000 -> 345333332988003.
// V2 (no commission, own stake only): perbill(1, 3) = 333333333 -> 333333333000002, all of it to V2.
const X = {
    pagedV1p0: 247222221752779n, pagedV1p1: 8333333291667n, pagedN1: 205555555144446n, pagedN2: 102777777263890n, pagedN3: 102777777263890n,
    legacyV1: 296666666370002n, legacyN1: 345333332988003n, V2: 333333333000002n
};

describe('Perbill arithmetic as pallet-staking does it', () => {
    test('from_rational rounds down, saturates at one when the part exceeds the whole, one for a zero whole', () => {
        assert.equal(perbillFromRational(2n, 3n), 666_666_666n, '2/3 rounds down (nearest would be 666666667)');
        assert.equal(perbillFromRational(1n, 3n), 333_333_333n);
        assert.equal(perbillFromRational(3n, 2_000_000_000n), 1n);
        assert.equal(perbillFromRational(5n, 4n), 1_000_000_000n);
        assert.equal(perbillFromRational(1n, 0n), 1_000_000_000n);
        assert.equal(perbillFromRational(0n, 7n), 0n);
    });
    test('Perbill * balance rounds to nearest, a tie goes down', () => {
        assert.equal(perbillMul(500_000_000n, 3n), 1n, '1.5 -> 1 (tie, down)');
        assert.equal(perbillMul(500_000_000n, 1n), 0n, '0.5 -> 0 (tie, down)');
        assert.equal(perbillMul(666_666_666n, REWARD), 666666666000005n, '...004.66 -> ...005 (nearest, not floor)');
        assert.equal(perbillMul(75_000_000n, 666666666000005n), 49999999950000n);
        assert.equal(perbillMul(1_000_000_000n, 123n), 123n);
    });
});

describe('the reward math per page (planck)', () => {
    const overviewV1 = { total: 300n * PDEX + 3n, own: 100n * PDEX + 1n, source: 'overview', pageCount: 2, pages: [
        { page: 0, pageTotal: 150n * PDEX + 2n, others: [{ who: N1, value: 100n * PDEX }, { who: N2, value: 50n * PDEX + 2n }] },
        { page: 1, pageTotal: 50n * PDEX, others: [{ who: N3, value: 50n * PDEX }] }] };
    test('paged: own stake on page 0 only, commission split by page stake, nominators by their stake', () => {
        const pages = pagePayouts({ eraReward: REWARD, totalPoints: 3n, validatorPoints: 2n, commission: 75_000_000n, exposure: overviewV1 });
        assert.deepEqual(pages.map(p => p.page), [0, 1]);
        assert.equal(pages[0].validator, X.pagedV1p0);
        assert.equal(pages[1].validator, X.pagedV1p1, 'page 1 pays the validator commission only, never its own stake again');
        assert.deepEqual(pages[0].nominators.map(n => [n.who, n.amount]), [[N1, X.pagedN1], [N2, X.pagedN2]]);
        assert.deepEqual(pages[1].nominators.map(n => [n.who, n.amount]), [[N3, X.pagedN3]]);
    });
    test('legacy (clipped) exposure: one page, the whole commission on it', () => {
        const legacy = { total: 250n * PDEX, own: 100n * PDEX, source: 'legacy', pageCount: 1, pages: [{ page: 0, pageTotal: 250n * PDEX, others: [{ who: N1, value: 140n * PDEX }] }] };
        const pages = pagePayouts({ eraReward: REWARD, totalPoints: 3n, validatorPoints: 2n, commission: 75_000_000n, exposure: legacy });
        assert.equal(pages.length, 1);
        assert.equal(pages[0].validator, X.legacyV1);
        assert.deepEqual(pages[0].nominators.map(n => [n.who, n.amount]), [[N1, X.legacyN1]]);
    });
    test('an overview with no pages but own stake pays its own stake on page 0', () => {
        const own = { total: 50n * PDEX, own: 50n * PDEX, source: 'overview', pageCount: 0, pages: [] };
        const pages = pagePayouts({ eraReward: REWARD, totalPoints: 3n, validatorPoints: 1n, commission: 0n, exposure: own });
        assert.deepEqual(pages.map(p => [p.page, p.validator, p.nominators.length]), [[0, X.V2, 0]]);
    });
    test('zero points pay nothing', () => {
        assert.deepEqual(pagePayouts({ eraReward: REWARD, totalPoints: 3n, validatorPoints: 0n, commission: 0n, exposure: overviewV1 })
            .flatMap(p => [p.validator, ...p.nominators.map(n => n.amount)]).filter(a => a > 0n), []);
    });
    test('eraUnpaidRows: one row per (address, page) still unpaid; a claimed page and zero shares are not rows', () => {
        const index = new Map([[V1, overviewV1]]);
        const rows = eraUnpaidRows({ era: 7, index, eraReward: REWARD, points: { total: 3n, individual: new Map([[V1, 2n]]) },
            commissionOf: () => 75_000_000n, isPageClaimed: (v, page) => page === 0 });
        assert.deepEqual(rows.map(r => [r.address, r.era, r.validator, r.page, r.amount, r.role]).sort(),
            [[N3, 7, V1, 1, X.pagedN3, 'nominator'], [V1, 7, V1, 1, X.pagedV1p1, 'validator']].sort());
    });
});

describe('PayoutStarted as the chain index stores it', () => {
    test('object form with digit grouping (toHuman of runtime 394), and the older array form', () => {
        const idx = registry.metadata.pallets.find(p => p.name.toString() === 'Staking');
        const subs = registry.lookup.getTypeDef(idx.events.unwrap().type).sub;
        const i = subs.findIndex(s => s.name === 'PayoutStarted');
        const raw = u8aConcat(new Uint8Array([idx.index.toNumber(), subs[i].index]), registry.createType('u32', 1234).toU8a(),
            registry.createType('AccountId', V1).toU8a(), registry.createType('u32', 1).toU8a(), registry.createType('Option<u32>', 2).toU8a());
        const human = JSON.parse(JSON.stringify(registry.createType('Event', raw).data.toHuman()));
        assert.deepEqual(parsePayoutStarted(human, toHex), { era: 1234, validator: V1, page: 1 });
        assert.deepEqual(parsePayoutStarted(['1,198', V2, '0', null], toHex), { era: 1198, validator: V2, page: 0 });
        assert.deepEqual(parsePayoutStarted(['1,198', V2], toHex), { era: 1198, validator: V2, page: 0 }, 'no page field (older runtime): the single page 0');
        assert.equal(parsePayoutStarted({ eraIndex: 'x' }, toHex), null);
        assert.equal(parsePayoutStarted(null, toHex), null);
    });
});

// ---------------------------------------------------------------------------------------------------------
// The cycle over a temp database (the real db.js store) and the counting chain.
// Window: activeEra 1200, currentEra 1200, HistoryDepth 4 -> eras 1196..1199. 1196 is legacy, 1197..1199 paged.
// ---------------------------------------------------------------------------------------------------------
const dirs = [];
let H = null;
before(() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdx-unpaid-index-'));
    dirs.push(dir);
    H = db.initDb(dir, true, { awaitMigrator: false });
});
after(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } } });

function world({ active = 1200, claimed = {}, legacyClaimed = [] } = {}) {
    const state = { active, current: active, claimed, legacyClaimed, extra: {} };
    const build = () => merge(
        legacyEra(1196), rewardData(1196),
        ...[1197, 1198, 1199, 1200, 1201].flatMap(e => [pagedEra(e), rewardData(e)]),
        ledgers(state.legacyClaimed),
        { ActiveEra: { index: state.active, start: 1 }, CurrentEra: state.current, ClaimedRewards: state.claimed },
        state.extra);
    // Era 1200 and later have not ended while they are the active era: no ErasValidatorReward yet.
    const data = { get: () => { const d = build(); for (const e of Object.keys(d.ErasValidatorReward)) if (Number(e) >= state.active) delete d.ErasValidatorReward[e]; return d; } };
    const c = chain(data);
    const logs = [];
    const log = { log: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) };
    const ledgerCache = new Map();
    const cycle = (opts = {}) => runUnpaidIndexCycle({ api: c.api, store: db, normalize: toHex, evidenceBound: opts.bound ?? 5000, maxEras: opts.maxEras ?? 10, ledgerCache: opts.ledgerCache || ledgerCache, log });
    return { state, calls: c.calls, api: c.api, cycle, logs, reset: () => { c.calls.length = 0; } };
}
const allRows = () => { try { return H.prepare('SELECT address, era, validator, page, amount_planck AS amount, role FROM unpaid_rewards ORDER BY era, validator, page, address').all(); } catch { return []; } }
const rowKeys = () => allRows().map(r => `${r.era}:${r.validator.slice(0, 4)}:${r.page}:${r.address.slice(0, 4)}:${r.amount}:${r.role}`);
// The watermark, or {} before there is one. `one(sql, ...)` reads one row, {} when this story's tables are absent.
const wm = () => db.getUnpaidWatermark() || {};
const one = (sql, ...args) => { try { return H.prepare(sql).get(...args) || {}; } catch { return {}; } };
const eraScans = (calls) => calls.filter(c => c.endsWith('.entries') || /^Eras/.test(c));
function clearIndex() {
    // A table this story adds may not exist on an older db.js: then there is nothing to clear.
    for (const t of ['unpaid_rewards', 'unpaid_rewards_eras', 'events']) { try { H.prepare(`DELETE FROM ${t}`).run(); } catch { /* absent */ } }
    H.prepare("DELETE FROM kv WHERE key LIKE 'unpaid_index:%'").run();
}
function payoutStartedRow(block, era, validator, page, n = 0) {
    const human = { eraIndex: Number(era).toLocaleString('en-US'), validatorStash: validator, page: String(page), next: null };
    H.prepare('INSERT OR REPLACE INTO events(hash, block_hash, block, event_index, section, method, data) VALUES(?,?,?,?,?,?,?)')
        .run(`0xev${block}-${n}`, '0xb' + block, block, n, 'staking', 'PayoutStarted', JSON.stringify(human));
}

describe('backfill, then live cycles read only what is new', () => {
    before(clearIndex);

    test('the first run backfills every era of the window once, oldest first, a few per cycle, then reports complete', async () => {
        const w = world();
        const first = await w.cycle({ maxEras: 2 });
        assert.deepEqual(first.indexed, [1196, 1197], 'oldest first, at most maxEras per cycle');
        assert.deepEqual(db.getUnpaidIndexedEras().sort(), [1196, 1197]);
        let mark = wm();
        assert.equal(mark.indexedEra, 1197);
        assert.equal(mark.backfillComplete, false);
        assert.equal(mark.windowStart, 1196);
        assert.equal(mark.targetEra, 1199);
        const second = await w.cycle({ maxEras: 2 });
        assert.deepEqual(second.indexed, [1198, 1199]);
        mark = wm();
        assert.equal(mark.indexedEra, 1199);
        assert.equal(mark.backfillComplete, true);
        assert.equal(mark.everComplete, true);
        // Every expected row, exactly once (primary key), with the planck amounts worked out by hand above.
        const rows = rowKeys();
        assert.equal(rows.length, new Set(rows).size);
        const get = (era, v, page, who) => one('SELECT amount_planck AS a FROM unpaid_rewards WHERE era = ? AND validator = ? AND page = ? AND address = ?', era, v, page, who);
        // #188 (amended): the legacy era 1196 is listed as page 0 from ErasStakersClipped (was: no rows).
        assert.equal(get(1196, V1, 0, V1).a, String(X.legacyV1), 'an era with only legacy exposure is not listed as page 0');
        assert.equal(get(1196, V1, 0, N1).a, String(X.legacyN1));
        assert.equal(get(1196, V2, 0, V2).a, String(X.V2));
        assert.equal(one('SELECT COUNT(*) AS c FROM unpaid_rewards WHERE era = 1196 AND page != 0').c, 0, 'a legacy era has page 0 only');
        assert.equal(one('SELECT COUNT(*) AS c FROM unpaid_rewards WHERE era = 1196 AND address = ?', N9).c, 0, 'N9 was clipped out');
        assert.equal(get(1197, V1, 0, V1).a, String(X.pagedV1p0));
        assert.equal(get(1197, V1, 1, V1).a, String(X.pagedV1p1));
        assert.equal(get(1197, V1, 0, N1).a, String(X.pagedN1));
        assert.equal(get(1197, V1, 0, N2).a, String(X.pagedN2));
        assert.equal(get(1197, V1, 1, N3).a, String(X.pagedN3));
        assert.equal(get(1199, V2, 0, V2).a, String(X.V2));
        assert.equal(rows.length, 3 + 3 * 6, 'legacy era 1196: V1, N1, V2 on page 0; each paged era 1197..1199: V1 p0, V1 p1, N1, N2, N3, V2');
    });

    test('a live cycle with no ended era reads two values from the chain and no era storage', async () => {
        const w = world();
        await w.cycle();
        assert.deepEqual(w.calls.sort(), ['ActiveEra', 'CurrentEra'], `a live cycle rescanned history: ${w.calls.join(', ')}`);
    });

    test('when an era ends, the next cycle reads only that era (and nothing it already has)', async () => {
        const w = world({ active: 1201 });
        const r = await w.cycle();
        assert.deepEqual(r.indexed, [1200]);
        const scans = eraScans(w.calls);
        assert.ok(scans.length > 0);
        assert.ok(scans.length <= 7, `${scans.length} era reads for one new era: ${scans.join(', ')}`);
        assert.ok(!w.calls.includes('Bonded') && !w.calls.includes('Ledger'), 'a paged era needs no ledger read');
        assert.equal(wm().indexedEra, 1200);
        // 1196 left the window (currentEra 1201 - 4 = 1197)
        assert.deepEqual(db.getUnpaidIndexedEras().sort(), [1197, 1198, 1199, 1200]);
        w.reset();
        await w.cycle();
        assert.deepEqual(w.calls.sort(), ['ActiveEra', 'CurrentEra']);
    });

    test('an ended era whose reward is not set yet is not indexed and is retried, without blocking what is indexed', async () => {
        const w = world({ active: 1202 });
        const origGet = w.api.query.staking.erasValidatorReward;
        w.api.query.staking.erasValidatorReward = async (era) => (Number(era) === 1201 ? registry.createType('Option<u128>', null) : origGet(era));
        const r = await w.cycle();
        assert.deepEqual(r.indexed, []);
        assert.equal(wm().indexedEra, 1200);
        assert.equal(wm().backfillComplete, false, 'an ended era not indexed yet: the index is behind');
        assert.ok(w.logs.some(l => /1201/.test(l) && /not ready|reward/i.test(l)), w.logs.join('\n'));
        w.api.query.staking.erasValidatorReward = origGet;
        const again = await w.cycle();
        assert.deepEqual(again.indexed, [1201]);
        assert.equal(wm().backfillComplete, true);
    });
});

describe('payout evidence', () => {
    before(clearIndex);

    test('the first cycle starts the evidence watermark at the bound; a PayoutStarted after it removes exactly its page', async () => {
        const w = world();
        await w.cycle({ bound: 100 });
        assert.equal(wm().appliedBlock, 100);
        const before = rowKeys();
        payoutStartedRow(90, 1198, V1, 1);     // at or below the watermark: already reflected in the state read
        payoutStartedRow(101, 1197, V1, 1);    // the payout of era 1197, validator V1, page 1
        payoutStartedRow(130, 1199, V1, 0);    // above this cycle's bound: not yet
        const r = await w.cycle({ bound: 120 });
        assert.equal(r.evidence.pages, 1);
        const after = rowKeys();
        const gone = before.filter(x => !after.includes(x));
        assert.deepEqual(gone.sort(), [`1197:${V1.slice(0, 4)}:1:${N3.slice(0, 4)}:${X.pagedN3}:nominator`, `1197:${V1.slice(0, 4)}:1:${V1.slice(0, 4)}:${X.pagedV1p1}:validator`].sort(),
            'the payout removed something other than exactly its (era, validator, page) rows');
        assert.equal(wm().appliedBlock, 120);
    });

    test('the next cycle applies the next blocks only, and no chain read is needed for it', async () => {
        const w = world();
        const r = await w.cycle({ bound: 140 });
        assert.equal(r.evidence.pages, 1, 'block 130 was applied once');
        assert.equal(one('SELECT COUNT(*) AS c FROM unpaid_rewards WHERE era = 1199 AND validator = ? AND page = 0', V1).c, 0);
        assert.equal(one('SELECT COUNT(*) AS c FROM unpaid_rewards WHERE era = 1199 AND validator = ? AND page = 1', V1).c, 2, 'page 1 of the same era is still owed');
        assert.deepEqual(w.calls.sort(), ['ActiveEra', 'CurrentEra']);
        const again = await w.cycle({ bound: 140 });
        assert.equal(again.evidence.pages, 0, 'the same blocks were applied twice');
    });

    test('evidence is capped per cycle and catches up over the next cycles', async () => {
        const w = world();
        const from = wm().appliedBlock;
        payoutStartedRow(from + 50, 1198, V2, 0);
        const r = await runUnpaidIndexCycle({ api: w.api, store: db, normalize: toHex, evidenceBound: from + 100, maxEvidenceBlocks: 10, log: { log() {}, warn() {}, error() {} }, ledgerCache: new Map() });
        assert.equal(wm().appliedBlock, from + 10);
        assert.equal(r.evidence.pages, 0);
        for (let i = 0; i < 10; i++) await runUnpaidIndexCycle({ api: w.api, store: db, normalize: toHex, evidenceBound: from + 100, maxEvidenceBlocks: 10, log: { log() {}, warn() {}, error() {} }, ledgerCache: new Map() });
        assert.equal(wm().appliedBlock, from + 100);
        assert.equal(one('SELECT COUNT(*) AS c FROM unpaid_rewards WHERE era = 1198 AND validator = ?', V2).c, 0);
    });
});

describe('restart and idempotence', () => {
    before(clearIndex);

    test('a restart resumes from the markers: no era is read twice, no row is doubled, replayed evidence removes nothing more', async () => {
        const w = world();
        await w.cycle({ maxEras: 2, bound: 200 });
        const firstRows = rowKeys();
        // A restart, and the watermark write of the last cycle lost (crash between the era write and it).
        db.setUnpaidWatermark({ indexedEra: null, appliedBlock: 150, backfillComplete: false });
        const w2 = world();
        const r = await w2.cycle({ maxEras: 10, bound: 200, ledgerCache: new Map() });
        assert.deepEqual(r.indexed, [1198, 1199], 'the restart re-read eras it had already indexed');
        const rows = rowKeys();
        assert.equal(rows.length, new Set(rows).size);
        for (const x of firstRows) assert.ok(rows.includes(x));
        assert.equal(rows.length, 3 + 3 * 6, '#188 (amended): the legacy era 1196 adds its three page 0 rows');
        assert.equal(wm().indexedEra, 1199);
        // replaying an already applied payout deletes nothing more
        payoutStartedRow(210, 1197, V1, 0);
        await w2.cycle({ bound: 220 });
        const afterPay = rowKeys().length;
        db.setUnpaidWatermark({ appliedBlock: 150 });
        await w2.cycle({ bound: 220 });
        assert.equal(rowKeys().length, afterPay);
        assert.equal(afterPay, rows.length - 3, 'page 0 of 1197/V1 pays V1, N1 and N2');
    });

    test('re-indexing an era replaces its rows in one write (never added to them)', async () => {
        const n = rowKeys().length;
        db.replaceUnpaidEra(1199, [{ address: N1, era: 1199, validator: V1, page: 0, amount: 5n, role: 'nominator' }], { validators: 1 });
        assert.equal(one('SELECT COUNT(*) AS c FROM unpaid_rewards WHERE era = 1199').c, 1);
        assert.ok(rowKeys().length < n);
    });
});

describe('history depth', () => {
    before(clearIndex);

    test('an era that leaves the window is dropped with its rows and marker; nothing else is read for it', async () => {
        const w = world();
        await w.cycle({ bound: 10 });
        assert.ok(db.getUnpaidIndexedEras().includes(1196));
        assert.deepEqual(wm().legacyEras, [1196]);
        // #188 (amended): the legacy era now has rows, and they go when it leaves the history depth.
        assert.equal(one('SELECT COUNT(*) AS c FROM unpaid_rewards WHERE era = 1196').c, 3, 'the legacy era 1196 is not listed');
        w.state.active = 1201; w.state.current = 1201;
        w.reset();
        const r = await w.cycle({ bound: 10 });
        assert.deepEqual(r.dropped, [1196]);
        assert.equal(one('SELECT COUNT(*) AS c FROM unpaid_rewards WHERE era = 1196').c, 0);
        assert.ok(!db.getUnpaidIndexedEras().includes(1196));
        assert.equal(wm().windowStart, 1197);
        assert.deepEqual(wm().legacyEras, [], 'an era that left the window is no longer counted');
        assert.deepEqual(r.indexed, [1200]);
    });
});

describe('the index and the on-demand computation agree', () => {
    before(clearIndex);

    test('for every staker of the sample, the indexed rows summed per (era, validator) equal computeStashUnclaimed', async () => {
        const claimed = { [`1198:${V1}`]: [0] };            // page 0 of 1198/V1 paid: V1 keeps page 1 commission, N3 keeps page 1
        const w = world({ claimed, legacyClaimed: [] });
        await w.cycle({ bound: 10 });
        const eras = [1196, 1197, 1198, 1199];
        for (const who of [V1, V2, N1, N2, N3, N9]) {
            const onDemand = (await computeStashUnclaimed(w.api, who, eras, { normalize: toHex })).rows
                .map(r => `${r.era}:${r.validator}:${BigInt(r.amount.toString())}`).sort();
            const indexed = aggregateUnpaid(db.getUnpaidRows(who)).map(r => `${r.era}:${r.validator}:${BigInt(r.amountPlanck)}`).sort();
            assert.deepEqual(indexed, onDemand, `index and on-demand differ for ${who.slice(0, 6)}`);
        }
        const v1 = aggregateUnpaid(db.getUnpaidRows(V1)).find(r => r.era === 1198);
        assert.equal(BigInt(v1.amountPlanck), X.pagedV1p1, 'the validator is owed only its page 1 commission');
    });

    // #188 (amended): this test pinned the #179 skip (no rows, "not listed"). The paged runtime pays such an era as
    // page 0 from ErasStakersClipped, so both paths list it and agree, and it is counted in the watermark.
    test('an era with only legacy (clipped) exposure is listed as page 0 by both paths, with the same numbers, counted', async () => {
        clearIndex();
        const w = world();
        await w.cycle({ bound: 10 });
        assert.deepEqual(wm().legacyEras, [1196], 'the legacy era is not counted in the index status');
        assert.equal(wm().backfillComplete, true);
        assert.ok(!w.logs.some(l => l.includes('not listed')), w.logs.join('\n'));
        for (const who of [N1, V1, V2, N9]) {
            const r = await computeStashUnclaimed(w.api, who, [1196], { normalize: toHex });
            const onDemand = r.rows.map(x => `${x.era}:${x.validator}:${BigInt(x.amount.toString())}`).sort();
            const indexed = aggregateUnpaid(db.getUnpaidRows(who)).filter(x => x.era === 1196).map(x => `${x.era}:${x.validator}:${BigInt(x.amountPlanck)}`).sort();
            assert.deepEqual(indexed, onDemand, `index and on-demand differ for ${who.slice(0, 6)}`);
            assert.deepEqual(r.legacyEras, [1196]);
        }
        assert.deepEqual(aggregateUnpaid(db.getUnpaidRows(N1)).filter(x => x.era === 1196).map(x => BigInt(x.amountPlanck)), [X.legacyN1]);
        assert.deepEqual(aggregateUnpaid(db.getUnpaidRows(V1)).filter(x => x.era === 1196).map(x => BigInt(x.amountPlanck)), [X.legacyV1]);
        assert.deepEqual(aggregateUnpaid(db.getUnpaidRows(N9)), [], 'N9 was clipped out of the payout set');
    });
});

describe('legacy (clipped) eras on the paged runtime 394 (#188)', () => {
    const legacyRows = () => allRows().filter(r => r.era === 1196).map(r => `${r.validator.slice(0, 4)}:${r.page}:${r.address.slice(0, 4)}:${r.role}`).sort();
    const v1Rows = [`${V1.slice(0, 4)}:0:${N1.slice(0, 4)}:nominator`, `${V1.slice(0, 4)}:0:${V1.slice(0, 4)}:validator`];
    const v2Rows = [`${V2.slice(0, 4)}:0:${V2.slice(0, 4)}:validator`];

    test('paid after the upgrade (ClaimedRewards holds page 0): no rows for that validator, the others stay; on-demand agrees', async () => {
        clearIndex();
        const w = world({ claimed: { [`1196:${V1}`]: [0] } });
        await w.cycle({ bound: 10 });
        assert.deepEqual(legacyRows(), v2Rows.slice().sort());
        for (const who of [N1, V1]) assert.deepEqual((await computeStashUnclaimed(w.api, who, [1196], { normalize: toHex })).rows, []);
        assert.equal((await computeStashUnclaimed(w.api, V2, [1196], { normalize: toHex })).rows.length, 1);
    });

    test('paid before the upgrade (the ledger\'s legacyClaimedRewards holds the era): no rows for that validator; on-demand agrees', async () => {
        clearIndex();
        const w = world({ legacyClaimed: [1196] });
        await w.cycle({ bound: 10 });
        assert.deepEqual(legacyRows(), v2Rows.slice().sort());
        for (const who of [N1, V1]) assert.deepEqual((await computeStashUnclaimed(w.api, who, [1196], { normalize: toHex })).rows, []);
    });

    test('a PayoutStarted for page 0 of the legacy era removes exactly its rows', async () => {
        clearIndex();
        const w = world();
        await w.cycle({ bound: 100 });
        assert.deepEqual(legacyRows(), [...v1Rows, ...v2Rows].sort());
        payoutStartedRow(105, 1196, V1, 0);
        const r = await w.cycle({ bound: 110 });
        assert.equal(r.evidence.pages, 1);
        assert.equal(r.evidence.removed, 2);
        assert.deepEqual(legacyRows(), v2Rows.slice().sort());
    });

    test('eras the old code skipped as legacy (marker, no rows) are re-read once after the upgrade, then never again', async () => {
        clearIndex();
        const w = world();
        await w.cycle({ bound: 10 });
        // The state the #179 code left: 1196 marked with no rows, counted in legacyEras, a watermark written before #188.
        const old = { ...wm() };
        for (const k of Object.keys(old)) if (!['indexedEra', 'targetEra', 'windowStart', 'appliedBlock', 'backfillComplete', 'everComplete', 'legacyEras', 'updatedAt'].includes(k)) delete old[k];
        H.prepare("DELETE FROM kv WHERE key LIKE 'unpaid_index:%'").run();
        db.setUnpaidWatermark({ ...old, legacyEras: [1196] });
        db.replaceUnpaidEra(1196, [], { validators: 2, atBlock: 10 });
        assert.deepEqual(legacyRows(), []);
        w.reset();
        const r = await w.cycle({ bound: 10 });
        assert.deepEqual(r.indexed, [1196], 'the era skipped as legacy is not re-read');
        assert.deepEqual(legacyRows(), [...v1Rows, ...v2Rows].sort());
        assert.deepEqual(wm().legacyEras, [1196]);
        assert.equal(wm().backfillComplete, true);
        // Once: a later cycle reads nothing again, even if the era has no rows (all paid) by then.
        db.replaceUnpaidEra(1196, [], { validators: 2, atBlock: 10 });
        w.reset();
        const again = await w.cycle({ bound: 10 });
        assert.deepEqual(again.indexed, []);
        assert.deepEqual(w.calls.sort(), ['ActiveEra', 'CurrentEra']);
    });

    test('a fresh index (no era skipped before) re-reads nothing extra', async () => {
        clearIndex();
        const w = world();
        const first = await w.cycle({ bound: 10 });
        assert.deepEqual(first.indexed, [1196, 1197, 1198, 1199]);
        w.reset();
        const r = await w.cycle({ bound: 10 });
        assert.deepEqual(r.indexed, []);
        assert.deepEqual(w.calls.sort(), ['ActiveEra', 'CurrentEra']);
    });
});

describe('a chain reorganisation below the applied block', () => {
    before(clearIndex);

    test('rewinds the evidence watermark below the height and clears the markers of the eras the discarded block paid', async () => {
        const w = world();
        await w.cycle({ bound: 300 });
        payoutStartedRow(310, 1197, V1, 0);
        await w.cycle({ bound: 320 });
        assert.equal(wm().appliedBlock, 320);
        // block 310 was on a fork: its PayoutStarted is not canonical (stored block hash differs)
        const out = db.noteUnpaidReorg(310, '0xcanonical310', { normalize: toHex });
        assert.deepEqual(out.eras, [1197]);
        assert.equal(wm().appliedBlock, 309);
        assert.ok(!db.getUnpaidIndexedEras().includes(1197));
        H.prepare('DELETE FROM events WHERE block = 310').run();   // the repair removes the fork's events
        w.reset();
        const r = await w.cycle({ bound: 320 });
        assert.deepEqual(r.indexed, [1197], 'the era the fork paid is read again');
        assert.equal(one('SELECT COUNT(*) AS c FROM unpaid_rewards WHERE era = 1197 AND validator = ? AND page = 0', V1).c, 3, 'the rows the fork removed are back');
    });

    test('a reorg above the applied block keeps the watermark, and still re-reads the eras the discarded block paid', () => {
        const mark = wm();
        assert.ok(Number.isFinite(mark.appliedBlock));
        const quiet = db.noteUnpaidReorg(mark.appliedBlock + 5, '0xc', { normalize: toHex });
        assert.deepEqual(quiet.eras, []);
        assert.equal(wm().appliedBlock, mark.appliedBlock, 'a height above the applied block moved the watermark');
        assert.equal(wm().backfillComplete, mark.backfillComplete);
        // A fork payout above the applied block: it may have been applied before an earlier repair rewound the
        // watermark below it, so its era is read again all the same.
        payoutStartedRow(mark.appliedBlock + 6, 1199, V1, 0);
        const out = db.noteUnpaidReorg(mark.appliedBlock + 6, '0xc', { normalize: toHex });
        assert.deepEqual(out.eras, [1199]);
        assert.equal(wm().appliedBlock, mark.appliedBlock);
        assert.ok(!db.getUnpaidIndexedEras().includes(1199));
        assert.equal(wm().backfillComplete, false, 'an era lost its marker but the watermark still says complete');
        H.prepare('DELETE FROM events WHERE block = ?').run(mark.appliedBlock + 6);
    });

    test('a reorg over two heights, repaired in ascending order, restores the rows of both eras; the list is not fresh meanwhile', async () => {
        clearIndex();
        const w = world();
        await w.cycle({ bound: 300 });
        payoutStartedRow(310, 1197, V1, 0);
        payoutStartedRow(311, 1198, V1, 1);
        await w.cycle({ bound: 320 });
        assert.equal(one('SELECT COUNT(*) AS c FROM unpaid_rewards WHERE era = 1197 AND validator = ? AND page = 0', V1).c, 0);
        assert.equal(one('SELECT COUNT(*) AS c FROM unpaid_rewards WHERE era = 1198 AND validator = ? AND page = 1', V1).c, 0);
        // Both blocks were on a fork: the sweep repairs 310 (events deleted), then 311.
        assert.deepEqual(db.noteUnpaidReorg(310, '0xcanonical310', { normalize: toHex }).eras, [1197]);
        H.prepare('DELETE FROM events WHERE block = 310').run();
        assert.deepEqual(db.noteUnpaidReorg(311, '0xcanonical311', { normalize: toHex }).eras, [1198], 'the second height lost its era');
        H.prepare('DELETE FROM events WHERE block = 311').run();
        assert.equal(wm().appliedBlock, 309);
        assert.ok(!db.getUnpaidIndexedEras().includes(1197) && !db.getUnpaidIndexedEras().includes(1198));
        assert.equal(wm().backfillComplete, false);
        assert.equal(db.unpaidRewardsView(N1).behind, true, 'the list is served as fresh while eras are being read again');
        const r = await w.cycle({ bound: 320 });
        assert.deepEqual(r.indexed, [1197, 1198]);
        assert.equal(one('SELECT COUNT(*) AS c FROM unpaid_rewards WHERE era = 1197 AND validator = ? AND page = 0', V1).c, 3, 'era 1197 rows are not back');
        assert.equal(one('SELECT COUNT(*) AS c FROM unpaid_rewards WHERE era = 1198 AND validator = ? AND page = 1', V1).c, 2, 'era 1198 rows are not back');
        assert.equal(wm().backfillComplete, true);
    });

    test('a cycle that runs while the repair rescans cannot pass over the canonical block\'s payout (server.js repairReorgedBlock)', async () => {
        clearIndex();
        const w = world();
        await w.cycle({ bound: 300 });
        await w.cycle({ bound: 320 });
        assert.equal(one('SELECT COUNT(*) AS c FROM unpaid_rewards WHERE era = 1198 AND validator = ? AND page = 1', V1).c, 2);
        // Block 310 as stored is a fork with no payout; the canonical 310 pays era 1198, V1, page 1.
        db.insertBlocks([{ number: 310, hash: '0xfork310', authorAddress: V1, authorName: 'n', extrinsicsCount: 1, eventsCount: 0, timestamp: 1 }]);
        const canonical = '0xcanonical310';
        let ticked = false;
        const ctx = {
            console: { warn() {}, log() {}, error() {} }, Number, String, Array, Set, Map, Math, Date, JSON, Promise, Object,
            db, storedRewardStash, REWARD_NOTES_MAX_PER_BLOCK, normalizeAddress: toHex,
            blockHashCache: { evict() {} },
            scanSingleBlock: async (n) => {
                // An index tick between the delete and the rescan: block 310 holds no events at this moment.
                await w.cycle({ bound: 320 });
                ticked = true;
                return {
                    block: { number: n, hash: canonical, authorAddress: V1, authorName: 'n', extrinsicsCount: 1, eventsCount: 1, timestamp: 1 },
                    events: [{ hash: `0xcanon-${n}-0`, blockHash: canonical, block: n, eventIndex: 0, section: 'staking', method: 'PayoutStarted',
                        data: { eraIndex: '1,198', validatorStash: V1, page: '1', next: null }, timestamp: 1, status: 'success' }]
                };
            },
            scanBlockForRewards: async () => ({ ok: true, rewards: [] }), toRewardRow: (r) => r, deriveTransactionsFromLocalEvents() { return 0; }
        };
        vm.createContext(ctx);
        vm.runInContext([bodyOf(SERVER, 'noteReorgedRewards'), 'async ' + bodyOf(SERVER, 'repairReorgedBlock'), 'globalThis.__r = { repairReorgedBlock };'].join('\n'), ctx);
        await ctx.__r.repairReorgedBlock(310, canonical, '0xfork310');
        assert.ok(ticked);
        assert.ok(wm().appliedBlock <= 309, `the watermark passed the canonical block before its events were stored (appliedBlock ${wm().appliedBlock})`);
        await w.cycle({ bound: 320 });
        assert.equal(one('SELECT COUNT(*) AS c FROM unpaid_rewards WHERE era = 1198 AND validator = ? AND page = 1', V1).c, 0, 'the canonical payout was never applied');
        assert.equal(wm().appliedBlock, 320);
    });
});

describe('a cycle abandoned at its timeout', () => {
    before(clearIndex);

    test('writes no era rows when it resumes after a newer generation started', async () => {
        const w = world();
        let release = null;
        const gate = new Promise(r => { release = r; });
        let reached = null;
        const waiting = new Promise(r => { reached = r; });
        const orig = w.api.query.staking.erasValidatorReward;
        w.api.query.staking.erasValidatorReward = async (era) => { if (Number(era) === 1196) { reached(); await gate; } return orig(era); };
        let current = true;
        const run = runUnpaidIndexCycle({ api: w.api, store: db, normalize: toHex, evidenceBound: 10, maxEras: 10, ledgerCache: new Map(),
            log: { log() {}, warn() {}, error() {} }, isCurrent: () => current });
        await waiting;
        current = false;               // the cycle's bound passed: runUnpaidIndex moved to the next generation
        release();
        await run;
        assert.deepEqual(db.getUnpaidIndexedEras(), [], 'an abandoned cycle wrote era markers');
        assert.equal(one('SELECT COUNT(*) AS c FROM unpaid_rewards').c, 0, 'an abandoned cycle wrote era rows');
        w.api.query.staking.erasValidatorReward = orig;
        const r = await w.cycle({ bound: 10 });
        assert.deepEqual(r.indexed, [1196, 1197, 1198, 1199], 'the next (current) cycle indexes the eras');
    });
});

describe('server.js wiring', () => {
    test('the indexer runs the cycle on its own interval, only in the lease holder (startIndexerLoops)', () => {
        const loops = stripComments(bodyOf(SERVER, 'startIndexerLoops'));
        assert.match(loops, /setInterval\(\s*runUnpaidIndex\b/);
        const run = stripComments(bodyOf(SERVER, 'runUnpaidIndex'));
        assert.match(run, /runUnpaidIndexCycle\(/);
        assert.match(run, /evidenceBound/);
        assert.match(run, /isCurrent:/, 'the cycle is not told when it has been abandoned');
    });
    test('the reorg repair tells the index (noteReorgedRewards)', () => {
        assert.match(stripComments(bodyOf(SERVER, 'noteReorgedRewards')), /noteUnpaidReorg\(/);
    });
});
