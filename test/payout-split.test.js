// Pay out must fit the block (live bug, 5 Dec 2026). Claiming many unpaid eras failed before signing completed with
// "1010: Invalid Transaction: Transaction would exhaust the block limits": submitPayoutTx put up to PAYOUT_BATCH_MAX
// (30) staking.payoutStakers calls in ONE utility.forceBatch, and on runtime 394 each call is weighed at the page
// maximum (maxExposurePageSize 256 nominators), so 30 of them are over the chain's max extrinsic weight.
//
// The limits are the chain's own, decoded from the mainnet 394 metadata (test/fixtures/metadata-mainnet-394.json):
// system.blockWeights.perClass.normal.maxExtrinsic and system.blockLength.max.normal. The per call weight is an
// estimate of what TransactionPaymentApi.query_info reports for payoutStakers on 394: pallet_staking's
// payout_stakers_alive_staked(n = 256) with the RocksDb weights (a node is needed for the exact figure; the
// planner always asks the chain for the real one). utility.forceBatch adds its own small overhead per item.
//
// While lib/payout-split.js does not exist the tests run against TODAY's behaviour, read from script.js (one batch
// of entries.slice(0, PAYOUT_BATCH_MAX), no fresh claimed read, one signature), so they fail for the bug itself.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { ApiPromise } from '@polkadot/api';
import { encodeAddress } from '@polkadot/util-crypto';
import { bodyOf } from './helpers/source.js';
import { loadFixture } from './helpers/extrinsic-builders.js';
import { mockProvider } from './helpers/mock-provider.js';
import { escapeHtml } from '../lib/html-escape.js';

const SCRIPT = readFileSync(new URL('../script.js', import.meta.url), 'utf8');
let lib = null;
try { lib = await import('../lib/payout-split.js'); } catch (e) { lib = null; }

// Today, as script.js does it.
const TODAY_MAX = Number((SCRIPT.match(/const PAYOUT_BATCH_MAX = (\d+);/) || [])[1] || 30);
const TODAY = {
    planPayoutPart: async ({ entries }) => ({ part: entries.slice(0, TODAY_MAX), mode: 'today' }),
    unpaidNow: async (api, entries) => entries,
    payoutErrorText: (t) => t,
    createPayoutSequence: ({ recompute, sign, render }) => {
        let part = null;
        return {
            start: async () => { const all = await recompute(); part = all.slice(0, TODAY_MAX); render({ phase: 'review', index: 1, total: 1, part }); },
            confirm: async () => { await sign(part, { index: 1, total: 1 }); render({ phase: 'finished', index: 1, total: 1, part: null }); }
        };
    }
};
const L = lib || TODAY;

// The explorer's own builders, lifted from script.js: what the wallet is handed is built by these.
const ctx = vm.createContext({ Error });
vm.runInContext(bodyOf(SCRIPT, 'batchTx') + '\n' + bodyOf(SCRIPT, 'buildPayoutCall') + '\n', ctx);
const buildBatch = (a, list) => ctx.batchTx(a, list.map(e => ctx.buildPayoutCall(a, e.validator, e.era)));

// The realistic weight (picoseconds of ref time, bytes of proof) of a payout batch, by what it holds.
const PER_CALL = { refTime: 132_386_000_000n, proofSize: 997_088n };    // payoutStakers, one 256-nominator page
const BATCH_BASE = 5_000_000n, BATCH_PER_ITEM = 5_000_000n;              // utility.forceBatch overhead
function weightOf(tx) {
    const m = tx.method;
    const n = m.section === 'utility' ? m.args[0].length : 1;
    const over = m.section === 'utility' ? BATCH_BASE + BATCH_PER_ITEM * BigInt(n) : 0n;
    return { refTime: PER_CALL.refTime * BigInt(n) + over, proofSize: PER_CALL.proofSize * BigInt(n) };
}

const addr = (n) => encodeAddress(new Uint8Array(32).fill(n), 88);
const [ME, V1, V2, V3] = [31, 41, 42, 43].map(addr);
// 60 unpaid eras, listed in a mixed order (the server's order is not the chain's).
const sixty = () => {
    const list = Array.from({ length: 60 }, (_, i) => ({ era: 400 + i, validator: i % 3 === 0 ? V1 : i % 3 === 1 ? V2 : V3, amount: 1.5 }));
    list.forEach(e => { e.key = `${e.era}:${e.validator}`; });
    return list.sort((a, b) => ((a.era * 7919) % 61) - ((b.era * 7919) % 61));
};

let api, MAX_EXT, BUDGET, MAX_LEN;
before(async () => {
    const fx = loadFixture('metadata-mainnet-394.json');
    api = await ApiPromise.create({ provider: mockProvider({ metadataHex: fx.metadata, specVersion: fx.specVersion, specName: fx.specName, transactionVersion: fx.transactionVersion }).provider, noInitWarn: true });
    const ext = api.consts.system.blockWeights.perClass.normal.maxExtrinsic.unwrap();
    MAX_EXT = { refTime: BigInt(ext.refTime.toString()), proofSize: BigInt(ext.proofSize.toString()) };
    BUDGET = { refTime: MAX_EXT.refTime * 3n / 4n, proofSize: MAX_EXT.proofSize * 3n / 4n };
    MAX_LEN = BigInt(api.consts.system.blockLength.max.normal.toString());
});
after(async () => { await api?.disconnect(); });

// What the planner is given: the chain's limits, the explorer's builder and the chain's weight query.
const planOpts = (entries, over = {}) => ({
    entries, limits: lib ? lib.payoutLimits(api.consts) : null,
    build: (list) => buildBatch(api, list),
    weigh: async (tx) => weightOf(tx),
    ...over
});
const fitsBlock = (tx, budget = BUDGET) => {
    const w = weightOf(tx);
    return w.refTime <= budget.refTime && w.proofSize <= budget.proofSize && BigInt(tx.encodedLength) <= MAX_LEN;
};

describe('payouts split to fit the block: the chain limits (mainnet 394)', () => {
    test('the limits are read from the chain constants, with a 75% margin', () => {
        assert.ok(lib && typeof lib.payoutLimits === 'function', 'the explorer reads no block limits: every payout batch is sent at any size');
        const l = lib.payoutLimits(api.consts);
        assert.equal(l.maxExtrinsic.refTime, 2_599_891_843_000n);
        assert.equal(l.maxLength, 3_932_160n);
        assert.equal(l.budget.refTime, MAX_EXT.refTime * 3n / 4n);
        assert.equal(l.budget.proofSize, MAX_EXT.proofSize * 3n / 4n);
        assert.equal(l.budget.length, MAX_LEN * 3n / 4n);
    });
    test('with no maxExtrinsic the limit is maxBlock times the normal share, minus the base extrinsic', () => {
        assert.ok(lib, 'no lib/payout-split.js');
        const consts = { system: { blockLength: { max: { normal: 1000 } }, blockWeights: {
            maxBlock: { refTime: 1000n, proofSize: 2000n },
            perClass: { normal: { baseExtrinsic: { refTime: 10n, proofSize: 0n }, maxExtrinsic: null, maxTotal: { refTime: 750n, proofSize: 1500n } } } } } };
        const l = lib.payoutLimits(consts);
        assert.deepEqual(l.maxExtrinsic, { refTime: 740n, proofSize: 1500n });
        assert.deepEqual(l.budget, { refTime: 555n, proofSize: 1125n, length: 750n });
    });
});

describe('payouts split to fit the block: 60 unpaid eras', () => {
    test('today: one batch of the first 30 is over the chain limit (the 1010 the user saw)', () => {
        const today = sixty().slice(0, TODAY_MAX);
        const w = weightOf(buildBatch(api, today));
        assert.ok(w.refTime > MAX_EXT.refTime, `the reproduction: ${w.refTime} is not over the max extrinsic ${MAX_EXT.refTime}`);
    });
    test('every part is under the limit, oldest era first, and the parts cover every era exactly once', async () => {
        let left = sixty();
        const parts = [];
        while (left.length && parts.length < 60) {
            const plan = await L.planPayoutPart(planOpts(left));
            assert.ok(plan.part.length > 0, 'a part with nothing in it');
            const tx = buildBatch(api, plan.part);
            assert.ok(fitsBlock(tx), `part ${parts.length + 1} (${plan.part.length} payouts) weighs ${weightOf(tx).refTime}, over the budget ${BUDGET.refTime}`);
            parts.push(plan.part);
            const taken = new Set(plan.part.map(e => e.key));
            left = left.filter(e => !taken.has(e.key));
        }
        const eras = parts.flat().map(e => e.era);
        assert.deepEqual(eras, Array.from({ length: 60 }, (_, i) => 400 + i), 'not oldest first, or an era missing or repeated');
        assert.deepEqual(parts.map(p => p.length), [14, 14, 14, 14, 4], 'the largest prefix that fits is 14 payouts');
    });
    test('the weight asked for is the batch actually built, through the explorer builder (forceBatch)', async () => {
        const asked = [];
        const plan = await L.planPayoutPart(planOpts(sixty(), { weigh: async (tx) => { asked.push(tx.method.method); return weightOf(tx); } }));
        assert.ok(asked.length >= 1, 'the chain was never asked');
        assert.ok(asked.includes('forceBatch'), 'the batch was not weighed');
        assert.equal(plan.mode, 'measured');
    });
});

describe('payouts split to fit the block: when the chain cannot be asked', () => {
    test('the batch query fails: a safe count from one call\'s weight, never all', async () => {
        const plan = await L.planPayoutPart(planOpts(sixty(), { weigh: async (tx) => { if (tx.method.section === 'utility') throw new Error('query_info failed'); return weightOf(tx); } }));
        assert.ok(plan.part.length >= 1 && plan.part.length <= 9, `${plan.part.length} payouts without a measured batch`);
        assert.ok(fitsBlock(buildBatch(api, plan.part)), 'the fallback part is over the limit');
        assert.equal(plan.mode, 'fallback');
    });
    test('every query fails: the conservative per call weight, still a few at a time', async () => {
        const plan = await L.planPayoutPart(planOpts(sixty(), { weigh: async () => { throw new Error('node down'); } }));
        assert.ok(plan.part.length >= 1 && plan.part.length <= 6, `${plan.part.length} payouts with no weight at all`);
        assert.ok(fitsBlock(buildBatch(api, plan.part)));
        assert.deepEqual(plan.part.map(e => e.era), Array.from({ length: plan.part.length }, (_, i) => 400 + i), 'not the oldest');
    });
    test('one call alone over the limit is refused, in plain words', async () => {
        assert.ok(lib, 'no lib/payout-split.js');
        const plan = await lib.planPayoutPart(planOpts(sixty(), { weigh: async () => ({ refTime: MAX_EXT.refTime, proofSize: 0n }) }));
        assert.deepEqual(plan.part, []);
        assert.equal(plan.refused, lib.PAYOUT_SPLIT_TEXT.tooLarge);
        assert.ok(!/\d{4}|invalid transaction/i.test(plan.refused));
    });
});

describe('payouts split to fit the block: claimed pages are read fresh and skipped', () => {
    // A chain where era 401 page 0 is claimed (1 page), era 402 was paid in full before paging (legacy ledger),
    // era 403 has page 0 of 2 claimed (page 1 still owed), and era 404 nothing claimed.
    const reads = [];
    const chain = (claimed = { 401: [0], 403: [0] }) => ({ query: { staking: {
        claimedRewards: async (era, v) => { reads.push(['claimedRewards', era, v]); return claimed[era] || []; },
        erasStakersOverview: async (era) => ({ isSome: era !== 402, unwrap: () => ({ pageCount: era === 403 ? 2 : 1 }) }),
        bonded: async (v) => ({ isSome: true, unwrap: () => v }),
        ledger: async () => ({ isSome: true, unwrap: () => ({ legacyClaimedRewards: [402] }) })
    } } });
    const list = [401, 402, 403, 404].map(era => ({ era, validator: V1, key: `${era}:${V1}` }));
    test('a claimed page, a legacy paid era: not built; a part paid page: kept', async () => {
        reads.length = 0;
        const out = await L.unpaidNow(chain(), list);
        assert.deepEqual(out.map(e => e.era), [403, 404]);
        assert.ok(reads.length >= 4, 'not read from the chain');
    });
    test('a recompute sees what was claimed since', async () => {
        assert.deepEqual((await L.unpaidNow(chain({ 401: [0], 403: [0, 1], 404: [0] }), list)).map(e => e.era), []);
    });
    test('a read that fails stops the part (nothing built on a guess)', async () => {
        assert.ok(lib, 'no lib/payout-split.js');
        const broken = { query: { staking: { ...chain().query.staking, claimedRewards: async () => { throw new Error('rpc'); } } } };
        await assert.rejects(lib.unpaidNow(broken, list));
    });
});

describe('payouts split to fit the block: the chain reads run together and eras past history depth leave the list', () => {
    const mk = (eras, validator = V1) => eras.map(era => ({ era, validator, key: `${era}:${validator}` }));
    const slow = (extra = {}) => {
        const st = { inFlight: 0, maxInFlight: 0, reads: [] };
        const staking = {
            // Later calls answer sooner, so a reader that appends as answers arrive would reverse the order.
            claimedRewards: async (era) => { st.reads.push(era); st.inFlight++; st.maxInFlight = Math.max(st.maxInFlight, st.inFlight); await new Promise(r => setTimeout(r, 40 - (era % 40))); st.inFlight--; return []; },
            erasStakersOverview: async () => ({ isSome: true, unwrap: () => ({ pageCount: 1 }) }),
            ...extra
        };
        return { st, api: { consts: { staking: { historyDepth: { toString: () => '84' } } }, query: { staking } } };
    };
    test('claims are read together (fewer round trips in sequence), bounded to 8, and the order is kept', async () => {
        const { st, api: a } = slow();
        const list = mk(Array.from({ length: 20 }, (_, i) => 400 + i)).reverse();
        const out = await L.unpaidNow(a, list);
        assert.deepEqual(out.map(e => e.era), Array.from({ length: 20 }, (_, i) => 400 + i), 'not oldest first');
        assert.ok(st.maxInFlight > 1, 'the reads ran one after another');
        assert.ok(st.maxInFlight <= 8, `${st.maxInFlight} reads at once`);
    });
    test('a failing read still rejects the whole check', async () => {
        const { api: a } = slow({ claimedRewards: async (era) => { if (era === 405) throw new Error('rpc'); return []; } });
        await assert.rejects(L.unpaidNow(a, mk([403, 404, 405, 406])));
    });
    test('eras older than currentEra - historyDepth can no longer be paid: dropped, and not even read', async () => {
        const { st, api: a } = slow({ currentEra: async () => ({ isSome: true, unwrap: () => ({ toString: () => '500' }) }) });
        const out = await L.unpaidNow(a, mk([414, 415, 416, 417, 500]));
        assert.deepEqual(out.map(e => e.era), [416, 417, 500]);
        assert.ok(!st.reads.includes(414) && !st.reads.includes(415), 'an expired era was read from the chain');
    });
});

describe('payouts split to fit the block: one part per signature, in order', () => {
    // The modal's side: recompute reads the chain fresh, plan sizes the part, sign hands it to the wallet and
    // settles when the part is in a block (the existing tracker's onSuccess) or fails (its onError).
    function harness({ failAt = 0 } = {}) {
        let chainLeft = sixty();
        const views = [], built = [], signs = [];
        let recomputes = 0;
        const seq = L.createPayoutSequence({
            recompute: async () => { recomputes++; return chainLeft.slice(); },
            plan: async (entries) => { const p = await L.planPayoutPart(planOpts(entries)); built.push(p.part.map(e => e.era)); return p; },
            sign: (part, view) => new Promise((resolve, reject) => signs.push({ part, view, inBlock: () => {
                const keys = new Set(part.map(e => e.key)); chainLeft = chainLeft.filter(e => !keys.has(e.key)); resolve('inBlock');
            }, fail: (m) => reject(new Error(m)) })),
            render: (v) => views.push(v)
        });
        return { seq, views, built, signs, recomputes: () => recomputes, failAt };
    }
    const tick = () => new Promise(r => setImmediate(r));
    test('part 2 is not built until part 1 is in a block, and is offered, not signed, after it', async () => {
        const h = harness();
        await h.seq.start();
        const first = h.views.at(-1);
        assert.equal(first.phase, 'review');
        assert.deepEqual([first.index, first.total], [1, 5]);
        assert.equal(lib && lib.payoutPartTitle(first), 'Pay out part 1 of 5');
        assert.deepEqual(first.part.map(e => e.era), Array.from({ length: 14 }, (_, i) => 400 + i), 'the review is not what this signature pays');
        const signing = h.seq.confirm();
        await tick();
        assert.equal(h.signs.length, 1);
        assert.equal(h.built.length, 1, 'part 2 was built before part 1 was in a block');
        assert.ok(fitsBlock(buildBatch(api, h.signs[0].part)), 'the signed part is over the limit');
        h.signs[0].inBlock();
        await signing;
        assert.equal(h.recomputes(), 2, 'the next part was not recomputed from the chain');
        assert.equal(h.built.length, 2);
        assert.equal(h.signs.length, 1, 'part 2 was signed without being offered');
        const second = h.views.at(-1);
        assert.deepEqual([second.phase, second.index, second.total], ['review', 2, 5]);
        assert.deepEqual(second.part.map(e => e.era), Array.from({ length: 14 }, (_, i) => 414 + i));
    });
    test('every part through to the end: five signatures, each under the limit, every era once', async () => {
        const h = harness();
        await h.seq.start();
        for (let i = 0; i < 5; i++) {
            const p = h.seq.confirm();
            await tick();
            assert.equal(h.signs.length, i + 1);
            h.signs[i].inBlock();
            await p;
        }
        assert.ok(h.signs.every(s => fitsBlock(buildBatch(api, s.part))));
        assert.deepEqual(h.signs.flatMap(s => s.part.map(e => e.era)), Array.from({ length: 60 }, (_, i) => 400 + i));
        assert.equal(h.views.at(-1).phase, 'finished');
    });
    test('a failed part stops the sequence with a clear message; the paid part stays paid', async () => {
        const h = harness();
        await h.seq.start();
        let p = h.seq.confirm(); await tick(); h.signs[0].inBlock(); await p;
        p = h.seq.confirm(); await tick(); h.signs[1].fail('Rejected in wallet'); await p;
        const v = h.views.at(-1);
        assert.equal(v.phase, 'stopped');
        assert.equal(v.paid, 1);
        assert.match(v.message, /^Part 2 of 5 did not go through: Rejected in wallet\./);
        assert.match(v.message, /Parts already paid stay paid\./);
        await h.seq.confirm();
        assert.equal(h.signs.length, 2, 'a stopped sequence signed again');
    });
});

describe('payouts split to fit the block: small payouts and the pool error', () => {
    test('two entries: one part, the same forceBatch call as today (spy)', async () => {
        const two = [{ era: 500, validator: V2, key: `500:${V2}` }, { era: 501, validator: V1, key: `501:${V1}` }];
        const plan = await L.planPayoutPart(planOpts(two));
        assert.deepEqual(plan.part, two);
        const tx = buildBatch(api, plan.part);
        assert.equal(`${tx.method.section}.${tx.method.method}`, 'utility.forceBatch');
        assert.equal(tx.method.toHex(), api.tx.utility.forceBatch([api.tx.staking.payoutStakers(V2, 500), api.tx.staking.payoutStakers(V1, 501)]).method.toHex());
    });
    test('a 1010 "exhaust the block limits" from the pool reads in plain words', () => {
        const raw = '1010: Invalid Transaction: Transaction would exhaust the block limits';
        const text = L.payoutErrorText(raw);
        assert.equal(text, lib && lib.PAYOUT_SPLIT_TEXT.blockFull);
        assert.ok(!/1010|invalid transaction/i.test(text));
        assert.equal(L.payoutErrorText('Rejected in wallet'), 'Rejected in wallet');
    });
});

// #192: the chain pays a reward only while its validator's stash is bonded (Staking.Bonded). A validator that stopped
// staking makes the payout fail with NotStash, and only the fee is charged. The review leaves such entries out and
// says how many; just before signing every validator of the part is read again, and when none is left nothing is
// signed. A read that fails signs nothing.
describe('rewards from a validator that stopped staking (#192)', () => {
    const mk = (pairs) => pairs.map(([era, validator]) => ({ era, validator, key: `${era}:${validator}` }));
    const bondedChain = (st) => ({ query: { staking: {
        bonded: async (v) => { st.reads.push(String(v)); if (st.fail) throw new Error('rpc'); return st.gone.includes(String(v)) ? { isSome: false, isNone: true } : { isSome: true, isNone: false, unwrap: () => v }; }
    } } });
    const has = (name) => assert.ok(lib && typeof lib[name] === 'function', `no ${name} in lib/payout-split.js`);

    test('payoutBonded: kept and gone, one fresh read per validator, the order kept', async () => {
        has('payoutBonded');
        const st = { reads: [], gone: [V2] };
        const { kept, gone } = await lib.payoutBonded(bondedChain(st), mk([[400, V1], [400, V2], [401, V2], [402, V3]]));
        assert.deepEqual(kept.map(e => e.key), [`400:${V1}`, `402:${V3}`]);
        assert.deepEqual(gone.map(e => e.key), [`400:${V2}`, `401:${V2}`]);
        assert.deepEqual(st.reads.slice().sort(), [V1, V2, V3].sort(), 'not one read per validator');
    });

    test('payoutBonded: a failed read is thrown (nothing is signed on a guess)', async () => {
        has('payoutBonded');
        await assert.rejects(lib.payoutBonded(bondedChain({ reads: [], gone: [], fail: true }), mk([[400, V1]])));
    });

    test('the line, in plain words, linked to the help paragraph', () => {
        has('payoutNotBondedText');
        assert.equal(lib.payoutNotBondedText(1), "1 reward can't be paid because its validator stopped staking.");
        assert.equal(lib.payoutNotBondedText(3), "3 rewards can't be paid because their validator stopped staking.");
        assert.equal(lib.NOT_BONDED_HELP, '/help/claiming-rewards#validator-stopped');
        has('notBondedLinkHtml');
        assert.equal(lib.notBondedLinkHtml(2, escapeHtml),
            '<a href="/help/claiming-rewards#validator-stopped" class="item-link">2 rewards can&#39;t be paid because their validator stopped staking.</a>');
    });

    // The sequence with a bond check the test controls: `gone` lists the validators that stopped staking.
    function harness(left, gone = []) {
        const views = [], signs = [];
        const st = { fail: false, checks: 0 };
        const seq = lib.createPayoutSequence({
            recompute: async () => left.slice(),
            plan: async (entries) => ({ part: entries.slice(0, 3), mode: 'measured' }),
            bonded: async (list) => {
                st.checks++;
                if (st.fail) throw new Error('rpc');
                return { kept: list.filter(e => !gone.includes(e.validator)), gone: list.filter(e => gone.includes(e.validator)) };
            },
            sign: (part, view) => new Promise((resolve, reject) => signs.push({ part, view, inBlock: resolve, fail: (m) => reject(new Error(m)) })),
            render: (v) => views.push({ ...v })
        });
        return { seq, views, signs, st, gone };
    }
    const tick = () => new Promise(r => setImmediate(r));
    // Confirm, and count what was handed to the wallet; anything that was is then put in a block, so a sequence
    // that signed (wrongly) still ends instead of waiting for ever.
    async function confirmed(h) {
        const p = h.seq.confirm();
        await tick();
        const signed = h.signs.length;
        h.signs.forEach(s => s.inBlock());
        await p;
        return signed;
    }

    test('the review leaves them out and says how many', async () => {
        const h = harness(mk([[400, V1], [401, V2], [402, V1], [403, V3]]), [V2]);
        await h.seq.start();
        const v = h.views.at(-1);
        assert.equal(v.phase, 'review');
        assert.deepEqual(v.part.map(e => e.key), [`400:${V1}`, `402:${V1}`, `403:${V3}`]);
        assert.deepEqual((v.gone || []).map(e => e.key), [`401:${V2}`], 'the review does not count what it left out');
        assert.equal(v.total, 1, 'entries that cannot be paid are counted as a part still to sign');
    });

    test('a validator that stops staking after the review is dropped just before signing; the rest is signed', async () => {
        const h = harness(mk([[400, V1], [401, V2], [402, V3]]));
        await h.seq.start();
        h.gone.push(V3);
        const p = h.seq.confirm();
        await tick();
        assert.equal(h.signs.length, 1);
        assert.deepEqual(h.signs[0].part.map(e => e.key), [`400:${V1}`, `401:${V2}`], 'a payout the chain will refuse was signed');
        const v = h.views.at(-1);
        assert.equal(v.phase, 'signing');
        assert.deepEqual(v.part.map(e => e.key), [`400:${V1}`, `401:${V2}`], 'the view does not show the part as signed');
        assert.deepEqual((v.gone || []).map(e => e.key), [`402:${V3}`]);
        h.signs[0].inBlock();
        await p;
    });

    test('none left at signing: nothing is signed, and the sequence says why', async () => {
        const h = harness(mk([[400, V2], [401, V3]]));
        await h.seq.start();
        h.gone.push(V2, V3);
        assert.equal(await confirmed(h), 0, 'the wallet was asked to sign payouts the chain will refuse');
        const v = h.views.at(-1);
        assert.equal(v.phase, 'stopped');
        assert.equal(v.message, "2 rewards can't be paid because their validator stopped staking. Nothing was sent.");
    });

    test('a bond read that fails just before signing signs nothing', async () => {
        const h = harness(mk([[400, V1]]));
        await h.seq.start();
        h.st.fail = true;
        assert.equal(await confirmed(h), 0);
        const v = h.views.at(-1);
        assert.equal(v.phase, 'stopped');
        assert.match(v.message, /Nothing was sent\./);
    });

    test('every listed reward from validators that stopped staking: nothing to review, and the sequence says why', async () => {
        const h = harness(mk([[400, V2], [401, V2]]), [V2]);
        await h.seq.start();
        const v = h.views.at(-1);
        assert.notEqual(v.phase, 'review', 'a part of payouts the chain will refuse was offered');
        assert.equal(v.message, "2 rewards can't be paid because their validator stopped staking.");
        assert.equal(await confirmed(h), 0);
    });

    // Follow-up: part 1 is paid, and what is left is all from a validator that stopped staking. The sequence ends (there
    // is nothing more to sign) and says how many cannot be paid, not "Every listed reward is paid out.", which is then
    // untrue. Here the chain remembers what was paid, so a part in a block leaves the next recompute.
    function paidHarness(list) {
        const views = [], signs = [], gone = [], paid = new Set();
        const seq = lib.createPayoutSequence({
            recompute: async () => list.filter(e => !paid.has(e.key)),
            plan: async (entries) => ({ part: entries.slice(0, 3), mode: 'measured' }),
            bonded: async (l) => ({ kept: l.filter(e => !gone.includes(e.validator)), gone: l.filter(e => gone.includes(e.validator)) }),
            sign: (part) => new Promise((resolve) => signs.push({ part, inBlock: () => { part.forEach(e => paid.add(e.key)); resolve(); } })),
            render: (v) => views.push({ ...v })
        });
        return { seq, views, signs, gone };
    }
    test('after a paid part, everything left is from a validator that stopped staking: the end says so, not "every reward is paid out"', async () => {
        has('createPayoutSequence');
        const h = paidHarness(mk([[400, V1], [401, V1], [402, V1], [403, V2], [404, V2]]));
        await h.seq.start();
        assert.deepEqual(['phase', 'index', 'total'].map(k => h.views.at(-1)[k]), ['review', 1, 2]);
        const p = h.seq.confirm();
        await tick();
        assert.equal(h.signs.length, 1);
        h.gone.push(V2);   // V2 stops staking while part 1 is being signed
        h.signs[0].inBlock();
        await p;
        const v = h.views.at(-1);
        assert.equal(v.paid, 1);
        assert.equal(v.phase, 'finished', 'the sequence did not end');
        assert.equal(v.message, "2 rewards can't be paid because their validator stopped staking.", 'the end does not say why the rest is not paid');
        assert.deepEqual((v.gone || []).map(e => e.key), [`403:${V2}`, `404:${V2}`]);
        assert.equal(h.signs.length, 1, 'something more was handed to the wallet');
        // Guard: when what is left was all paid, the end still says every listed reward is paid out.
        const all = paidHarness(mk([[400, V1], [401, V1], [402, V1], [403, V2], [404, V2]]));
        await all.seq.start();
        for (let i = 0; i < 2; i++) { const q = all.seq.confirm(); await tick(); all.signs[i].inBlock(); await q; }
        assert.deepEqual([all.views.at(-1).phase, all.views.at(-1).paid, all.views.at(-1).message], ['finished', 2, 'Every listed reward is paid out.']);
    });
});

// Review round 3: a part of this run was paid and then a check fails, so "Nothing was sent" would be untrue.
describe('payouts split: a check that fails after an earlier part was paid', () => {
    const mk = (n) => Array.from({ length: n }, (_, i) => ({ era: 400 + i, validator: V1, key: `${400 + i}:${V1}` }));
    const rpc = new Error('rpc');
    const late = Object.assign(new Error('No answer in time.'), { timedOut: true });
    const TRY = 'Try again in a moment.', RELOAD = 'Try again; if it happens again, reload the page.';
    function run() {
        const st = { paid: 0, views: [], signs: 0, recompute: null, bonded: null };
        const list = mk(4);
        const seq = lib.createPayoutSequence({
            recompute: async () => { if (st.recompute) throw st.recompute; return list.slice(st.paid); },
            plan: async (l) => ({ part: l.slice(0, 1), mode: 'measured' }),
            bonded: async (l) => { if (st.bonded) throw st.bonded; return { kept: l, gone: [] }; },
            sign: async () => { st.signs++; st.paid++; if (st.after) st.after(); },
            render: (v) => st.views.push({ ...v })
        });
        return { st, seq };
    }
    for (const read of ['recompute', 'bonded']) {
        for (const [what, error, advice] of [['fails', rpc, TRY], ['passes its 15 s', late, RELOAD]]) {
            test(`the ${read} read for part 2 ${what}: part 1 was paid, the next could not be checked`, async () => {
                const { st, seq } = run();
                await seq.start();
                st.after = () => { st[read] = error; };
                await seq.confirm();
                const v = st.views.at(-1);
                assert.deepEqual([v.phase, v.paid, st.signs], ['stopped', 1, 1]);
                assert.equal(v.message, `The earlier part was paid, but the next one could not be checked. ${advice}`);
            });
        }
    }
    for (const [what, error, advice] of [['fails', rpc, TRY], ['passes its 15 s', late, RELOAD]]) {
        test(`the last read before signing part 3 ${what}: parts 1 and 2 were paid`, async () => {
            const { st, seq } = run();
            await seq.start(); await seq.confirm(); await seq.confirm();
            assert.equal(st.views.at(-1).phase, 'review');
            st.bonded = error;
            await seq.confirm();
            const v = st.views.at(-1);
            assert.deepEqual([v.phase, v.paid, st.signs], ['stopped', 2, 2]);
            assert.equal(v.message, `The earlier parts were paid, but the next one could not be checked. ${advice}`);
        });
    }
    test('guard: with nothing paid the words stay', async () => {
        for (const [error, key] of [[rpc, 'readFailed'], [late, 'readLate']]) {
            const { st, seq } = run();
            st.recompute = error;
            await seq.start();
            assert.equal(st.views.at(-1).message, lib.PAYOUT_SPLIT_TEXT[key]);
            assert.match(st.views.at(-1).message, /Nothing was sent\./);
        }
    });
});

test('a neutral stop is over with the next check: no later view keeps it', async () => {
    const views = [];
    const seq = L.createPayoutSequence({ recompute: async () => [{ era: 1, validator: 'v' }], plan: async (part) => ({ part }), render: (v) => views.push(v),
        sign: async () => { throw Object.assign(new Error('Cancelled'), { neutral: true }); } });
    await seq.start(); await seq.confirm();
    assert.deepEqual([views.at(-1).phase, views.at(-1).neutral], ['stopped', true]);
    const from = views.length;
    await seq.start();
    assert.deepEqual(views.slice(from).map(v => [v.phase, v.neutral]), [['checking', false], ['review', false]]);
});
