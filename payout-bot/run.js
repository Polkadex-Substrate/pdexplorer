// Payout bot: one run, and the loop around it (#199, spec 2.3, 2.4, 2.9).
//
// Every chain access goes through the adapter of chain.js (`chain`), so the tests drive this file with a fake chain
// and a mock signer. The chain is the only memory of what is paid: every run reads the claimed pages fresh, so a
// rerun, a restart or a second operator can at worst send a call that fails with AlreadyClaimed (spec 2.7).

import { encodeAddress, decodeAddress } from '@polkadot/util-crypto';
import { oldestFirst, planPayoutPart, payoutLimits, unpaidNow, payoutBonded, readPayoutClaim, payoutClaimed } from '../lib/payout-split.js';
import { readEraExposureIndex } from '../lib/era-exposure.js';
import { BotExit } from './log.js';
import { ConfigError, SS58_PREFIX, DECIMALS, BOT_VERSION, formatPdex, endpointHost, scrubEndpoints } from './config.js';
import { NOT_MORTAL_TEXT } from './chain.js';
import { loadFeeKey, checkFeeAccount } from './keys.js';
import { newStatus, restoreStatus, failClosed, rollFeeDay, writeStatus, acquireLock, emptyLastRun, LOCKED_TEXT, LOCK_HEARTBEAT_MS, LOCK_STALE_MS } from './status.js';

export const RUN_TEXT = Object.freeze({
    genesis: 'Refusing to run: the chain\'s genesis hash is not the configured one.',
    noCalls: 'Refusing to run: the chain has no staking.payoutStakersByPage or utility.forceBatch.',
    decimals: 'Refusing to run: the chain does not use 12 decimals.',
    ss58: 'Refusing to run: the chain does not use SS58 prefix 88.',
    lost: 'Stopped: no rpc endpoint answered after repeated tries.',
    crash: 'The payout bot stopped after an unexpected error.',
    rejected: 'The node refused the part as invalid. Nothing was paid and its fee is not counted.',
    noConnect: 'Refusing to run: could not connect to any rpc endpoint.',
    belowDeposit: 'minFreeBalance is below the chain\'s existential deposit.',
    dryDone: 'Dry run: nothing was signed or sent.',
    balance: 'Stopped: free balance is below minFreeBalance.',
    feeCap: 'Stopped: maxFeePerDay reached.',
    balanceHigh: 'The fee account holds more than it needs.',
    readFailed: 'Could not read the chain. Nothing was planned or sent.',
    statusUnreadable: 'The status file could not be read. Today\'s fee spend is taken as maxFeePerDay until the next UTC day.',
    statusUnwritable: 'Stopped: the status file could not be saved. Nothing more will be sent.',
    unconfirmed: 'The part was not finalized in time. Nothing more is sent until its mortality has passed.',
    done: 'Run finished.'
});

export const MORTAL_BLOCKS = 64;
export const FINALIZE_TIMEOUT_MS = 10 * 60 * 1000;
export const CONNECT_TIMEOUT_MS = 20 * 1000;
export const PART_MAX = 30;
// Loop: after this many failed checks in a row the bot reconnects through the rpc list; after this many failed
// reconnects in a row it exits with EXIT_LOST so the restart policy starts it fresh.
export const RECONNECT_AFTER_FAILED_CHECKS = 3;
export const MAX_RECONNECTS = 3;
export const EXIT_LOST = 7;
const ZERO_ACCOUNT = encodeAddress(new Uint8Array(32), SS58_PREFIX);

const opt = (v) => {
    if (v == null) return null;
    if (typeof v === 'object' && 'isSome' in v) return v.isSome ? v.unwrap() : null;
    if (typeof v === 'object' && v.isNone === true) return null;
    return v;
};
const num = (v) => {
    if (v == null) return null;
    if (typeof v === 'number') return v;
    if (typeof v === 'bigint') return Number(v);
    if (typeof v.toNumber === 'function') return v.toNumber();
    const n = Number(String(v));
    return Number.isFinite(n) ? n : null;
};
const big = (v) => {
    if (v == null) return 0n;
    if (typeof v === 'bigint') return v;
    if (typeof v.toBigInt === 'function') return v.toBigInt();
    return BigInt(String(v));
};
const numList = (v) => {
    if (!v) return [];
    const arr = Array.isArray(v) ? v : typeof v.toArray === 'function' ? v.toArray() : Array.from(v);
    return arr.map(num).filter(n => n != null);
};
const plain = (e) => ({ validator: String(e.validator), era: Number(e.era), page: Number(e.page) });
const keyOf = (e) => `${e.validator}:${e.era}:${e.page}`;
// Addresses are compared by public key: every address the chain hands back is re-encoded with prefix 88, so a
// chain or a library that writes another format still matches the configured stashes.
export const canonical = (a) => encodeAddress(decodeAddress(String(a)), SS58_PREFIX);
const canonicalOr = (a) => { try { return canonical(a); } catch (e) { return String(a); } };

// Each validator's reward points in an era, by canonical address.
function pointsMap(rp) {
    const out = new Map();
    const ind = rp && rp.individual;
    if (!ind) return out;
    const it = typeof ind.entries === 'function' ? ind.entries() : Object.entries(ind);
    for (const [k, v] of it) out.set(canonicalOr(k), num(v) || 0);
    return out;
}

export async function readEras(api) {
    const q = api.query.staking;
    const active = opt(await q.activeEra());
    const current = opt(await q.currentEra());
    if (!active || current == null) throw new Error('the chain has no active era');
    const depth = num(api.consts.staking.historyDepth);
    return { active: num(active.index), current: num(current), depth };
}

/**
 * What is owed in the window, from chain state (spec 2.3 step 3): { validator, era, page } for every page not
 * claimed. An era without erasValidatorReward is skipped, and so is a validator with zero points in it. A failed
 * read throws: nothing is planned on a guess.
 */
export async function findOwed(api, config, { from, to }) {
    const q = api.query.staking;
    const out = [];
    for (let era = from; era <= to; era++) {
        const reward = opt(await q.erasValidatorReward(era));
        if (reward == null || big(reward) === 0n) continue;
        const points = pointsMap(await q.erasRewardPoints(era));
        if (config.mode === 'list') {
            for (const v of config.validators) {
                if (!(points.get(v) > 0)) continue;
                const claim = await readPayoutClaim(api, era, v);
                const pages = claim.pageCount == null ? 1 : Math.max(claim.pageCount, 1);
                for (let page = 0; page < pages; page++) if (!payoutClaimed(claim, { page })) out.push({ validator: v, era, page });
            }
        } else {
            const exposures = await readEraExposureIndex(api, era, canonical, { pages: false });
            const claimed = new Map();
            for (const [k, pages] of await q.claimedRewards.entries(era)) claimed.set(canonicalOr(k.args[1]), numList(pages));
            for (const [v, e] of exposures) {
                if (!(points.get(v) > 0)) continue;
                if (e.source === 'overview') {
                    const got = claimed.get(v) || [];
                    for (let page = 0; page < Math.max(e.pageCount, 1); page++) if (!got.includes(page)) out.push({ validator: v, era, page });
                } else {
                    const claim = await readPayoutClaim(api, era, v);
                    if (!payoutClaimed(claim, { page: 0 })) out.push({ validator: v, era, page: 0 });
                }
            }
        }
    }
    return out;
}

function errName(err, registry) {
    if (!err) return 'unknown';
    try {
        if (err.isModule && registry && typeof registry.findMetaError === 'function') {
            const m = registry.findMetaError(err.asModule);
            return `${m.section}.${m.name}`;
        }
    } catch (e) { /* fall through to the raw form */ }
    return String(err.toString ? err.toString() : err);
}
const eventsOf = (records) => (records || []).map(r => (r && r.event) || r).filter(Boolean);

// Maps utility.ItemCompleted / ItemFailed to the calls in order (forceBatch), or the extrinsic result (one call).
export function callOutcomes(records, count, batched, registry) {
    const evs = eventsOf(records);
    const failed = evs.find(e => e.section === 'system' && e.method === 'ExtrinsicFailed');
    if (!batched) return [failed ? { ok: false, error: errName(failed.data && failed.data[0], registry) } : { ok: true }];
    const items = evs.filter(e => e.section === 'utility' && (e.method === 'ItemCompleted' || e.method === 'ItemFailed'));
    return Array.from({ length: count }, (_, i) => {
        const e = items[i];
        if (!e) return { ok: false, error: failed ? errName(failed.data && failed.data[0], registry) : 'no result for this call' };
        return e.method === 'ItemCompleted' ? { ok: true } : { ok: false, error: errName(e.data && e.data[0], registry) };
    });
}
export function feePaidOf(records) {
    const e = eventsOf(records).find(x => x.section === 'transactionPayment' && x.method === 'TransactionFeePaid');
    return e && e.data && e.data[1] != null ? big(e.data[1]) : null;
}
const alreadyClaimed = (error) => /(^|\.)AlreadyClaimed$/.test(String(error));
const notStash = (error) => /(^|\.)NotStash$/.test(String(error));

// Startup checks on the connected chain (exit 4, or 2 for the deposit).
export function checkChain(chain, config) {
    if (String(chain.genesisHash).toLowerCase() !== config.genesisHash) throw new BotExit(4, RUN_TEXT.genesis);
    const tx = chain.api.tx || {};
    if (!tx.staking || !tx.staking.payoutStakersByPage || !tx.utility || !tx.utility.forceBatch) throw new BotExit(4, RUN_TEXT.noCalls);
    if (Number(chain.decimals) !== DECIMALS) throw new BotExit(4, RUN_TEXT.decimals);
    const ss58 = chain.ss58 != null ? chain.ss58 : chain.api.registry && chain.api.registry.chainSS58;
    if (Number(ss58) !== SS58_PREFIX) throw new BotExit(4, RUN_TEXT.ss58);
    const balances = chain.api.consts && chain.api.consts.balances;
    if (balances && balances.existentialDeposit != null && config.planck.minFreeBalance < big(balances.existentialDeposit)) throw new ConfigError(RUN_TEXT.belowDeposit);
}

async function freeOf(api, address) {
    const acc = await api.query.system.account(address);
    return big(acc && acc.data && acc.data.free);
}


// An endpoint for a log line: the host (and port) only. The adapter already names it so; a full URL (a fake, or
// an older adapter) is cut down here.
const hostOnly = (e) => (String(e).includes('://') ? endpointHost(e) : String(e));
const errText = (e) => scrubEndpoints(String(e && e.message || e));

/**
 * One run. ctx: { config, chain, log, status, save, pair, lock, now, stopping }.
 * Returns { code, workLeft }. Throws BotExit for refusals (exit 1 lock lost, 3 key, 4 chain) and anything unexpected.
 */
export async function runOnce(ctx) {
    const { config, chain, log, status, save } = ctx;
    const api = chain.api;
    const stopping = ctx.stopping || (() => false);
    const t0 = ctx.now();
    status.lastCheckAt = status.lastRunAt = t0.toISOString();
    rollFeeDay(status, t0);
    const lastRun = emptyLastRun();
    status.lastRun = lastRun;
    let fees = 0n;
    let workLeft = false;
    const end = (code, state, message) => {
        lastRun.feePlanck = fees.toString();
        status.state = state;
        status.message = message;
        if (state === 'ok' || state === 'dry-run') status.lastOkAt = ctx.now().toISOString();
        if (!save()) return { code: 1, workLeft: true };
        return { code, workLeft };
    };
    const readFailed = (e) => {
        log.error('error', RUN_TEXT.readFailed, { error: errText(e) });
        workLeft = true;
        return end(1, 'error', RUN_TEXT.readFailed);
    };
    const feeFor = config.feeAddress || ZERO_ACCOUNT;

    // A reconnect of the provider (chain.epoch() moved) may have landed on another node: the genesis is read again
    // before anything read after it is used. Another chain stops the run (exit 4).
    const epochOf = () => (typeof chain.epoch === 'function' ? chain.epoch() : 0);
    let seenEpoch = epochOf();
    const sameChain = async () => {
        const e = epochOf();
        if (e === seenEpoch) return;
        const g = await chain.readGenesis();
        if (String(g).toLowerCase() !== config.genesisHash) throw new BotExit(4, RUN_TEXT.genesis);
        seenEpoch = e;
    };
    const guardChain = async () => {
        try { await sameChain(); return null; } catch (e) { if (e instanceof BotExit) throw e; return readFailed(e); }
    };

    // Live only: the fee account must not be a staking account (exit 3).
    if (!config.dryRun) {
        try { await checkFeeAccount(api, config); } catch (e) { if (e instanceof BotExit) throw e; return readFailed(e); }
    }

    let eras, owed, bonded, limits;
    try {
        eras = await readEras(api);
        owed = await findOwed(api, config, { from: Math.max(0, eras.current - eras.depth), to: eras.active - 1 });
        bonded = await payoutBonded(api, owed);
        limits = payoutLimits(api.consts);
    } catch (e) { return readFailed(e); }
    { const r = await guardChain(); if (r) return r; }
    status.activeEra = eras.active;
    const active = eras.active;

    // Calls that failed before (review fix 4). A call that failed in this active era is not sent again in it; one
    // that failed in an earlier era is tried once more, after the fresh entries, so it never holds up the queue. A
    // validator a call failed for with NotStash is skipped for the rest of the era.
    const failedCalls = status.failedCalls || (status.failedCalls = {});
    const skipped = status.skippedValidators || (status.skippedValidators = {});
    for (const v of Object.keys(skipped)) if (skipped[v].era < active) delete skipped[v];
    const owedKeys = new Set(owed.map(keyOf));
    for (const k of Object.keys(failedCalls)) if (!owedKeys.has(k)) delete failedCalls[k];

    const notBonded = (gone) => {
        const by = new Map();
        for (const e of gone) by.set(String(e.validator), (by.get(String(e.validator)) || 0) + 1);
        for (const [validator, entries] of by) {
            log.warn('validator_not_bonded', `Validator ${validator} is not bonded: ${entries} unpaid ${entries === 1 ? 'entry is' : 'entries are'} skipped. The chain cannot pay them.`, { validator, entries });
        }
        lastRun.skippedNotBonded += gone.length;
    };
    notBonded(bonded.gone);
    const isSkipped = (e) => !!skipped[String(e.validator)];
    const fresh = [], retry = [];
    let heldBack = 0;
    for (const e of bonded.kept) {
        if (isSkipped(e)) { heldBack++; continue; }
        const f = failedCalls[keyOf(e)];
        if (!f) fresh.push(e);
        else if (f.era < active) retry.push(e);
        else heldBack++;
    }
    const list = oldestFirst(fresh).concat(oldestFirst(retry));
    status.owed = { validators: new Set(list.map(e => String(e.validator))).size, entries: list.length, oldestEra: list.length ? Math.min(...list.map(e => Number(e.era))) : null };
    log.info('owed_found', `${list.length} unpaid ${list.length === 1 ? 'entry' : 'entries'} found.`, { ...status.owed, activeEra: active, heldBack });
    const cut = list.length > config.maxCallsPerRun;
    let left = list.slice(0, config.maxCallsPerRun);
    lastRun.planned = left.length;

    const build = (part) => {
        const calls = part.map(e => api.tx.staking.payoutStakersByPage(e.validator, e.era, e.page));
        return calls.length === 1 ? calls[0] : api.tx.utility.forceBatch(calls);
    };
    const weigh = async (tx) => (await chain.paymentInfo(tx, feeFor)).weight;
    // planPayoutPart sorts oldest era first (a stable sort). The list here is already in the order to pay (fresh
    // entries oldest first, then the retries), so it is planned through stand-ins whose era is their position: the
    // retries stay behind the fresh entries and the calls built are the real ones.
    const plan = async (entries) => {
        const stand = entries.map((e, i) => ({ validator: e.validator, era: i, page: e.page }));
        const real = (list) => list.map(s => entries[s.era]);
        const p = await planPayoutPart({ entries: stand, limits, build: (list) => build(real(list)), weigh, max: PART_MAX });
        return { ...p, part: real(p.part) };
    };
    // Keeps `entries` in their order, without the ones missing from `still`.
    const keepOrder = (entries, still) => { const k = new Set(still.map(keyOf)); return entries.filter(e => k.has(keyOf(e))); };
    const without = (entries, part) => { const done = new Set(part.map(keyOf)); return entries.filter(e => !done.has(keyOf(e))); };
    const refusedPlan = (p) => {
        const msg = p.refused || 'The part could not be planned.';
        log.error('error', msg, { entries: left.length });
        workLeft = true;
        return end(6, 'partial', msg);
    };

    if (config.dryRun) {
        if (config.feeAddress) {
            try { status.freeBalancePlanck = (await freeOf(api, config.feeAddress)).toString(); } catch (e) { return readFailed(e); }
        }
        let stopped = false;
        while (left.length) {
            if (lastRun.parts && stopping()) { stopped = true; break; }
            let p, fee;
            try {
                p = await plan(left);
                if (!p.part.length) return refusedPlan(p);
                fee = (await chain.paymentInfo(build(p.part), feeFor)).partialFee;
            } catch (e) { return readFailed(e); }
            fees += big(fee);
            lastRun.parts++;
            log.info('dry_run_part', `Would pay ${p.part.length} ${p.part.length === 1 ? 'entry' : 'entries'} for about ${formatPdex(big(fee))} PDEX.`, { entries: p.part.map(plain), feePlanck: big(fee) });
            left = without(left, p.part);
        }
        workLeft = cut || stopped;
        if (!workLeft) status.lastEraDone = active;
        log.info('run_done', RUN_TEXT.dryDone, { lastRun: { ...lastRun, feePlanck: fees.toString() } });
        return end(0, 'dry-run', RUN_TEXT.dryDone);
    }

    // Live.
    const feeAddress = config.feeAddress;
    try {
        const free = await freeOf(api, feeAddress);
        status.freeBalancePlanck = free.toString();
        if (free > 30n * config.planck.maxFeePerDay) log.warn('balance_high', RUN_TEXT.balanceHigh, { freePlanck: free });
        if (status.pendingUntilBlock) {
            const best = await chain.bestBlock();
            if (best <= status.pendingUntilBlock) {
                const msg = `Waiting: an earlier part may still be included until block ${status.pendingUntilBlock}. Nothing was sent.`;
                log.warn('part_unconfirmed', msg, { pendingUntilBlock: status.pendingUntilBlock, bestBlock: best });
                workLeft = true;
                return end(6, 'partial', msg);
            }
            status.pendingUntilBlock = 0;
            status.inFlight = null;
            save();
        }
    } catch (e) { return readFailed(e); }

    const remember = (c, error) => {
        failedCalls[keyOf(c)] = { era: active, error: String(error) };
        if (notStash(error)) skipped[String(c.validator)] = { era: active, error: String(error) };
    };

    let first = true;
    while (left.length) {
        if (stopping()) { workLeft = true; break; }
        { const r = await guardChain(); if (r) return r; }
        let p, tx, fee, free, nonce;
        try {
            if (!first) {
                left = left.filter(e => !isSkipped(e));
                if (!left.length) break;
                left = keepOrder(left, await unpaidNow(api, left));
                const b = await payoutBonded(api, left);
                notBonded(b.gone);
                left = keepOrder(left, b.kept);
                if (!left.length) break;
            }
            first = false;
            p = await plan(left);
            if (!p.part.length) return refusedPlan(p);
            tx = build(p.part);
            fee = big((await chain.paymentInfo(tx, feeAddress)).partialFee);
            free = await freeOf(api, feeAddress);
            status.freeBalancePlanck = free.toString();
        } catch (e) { return readFailed(e); }
        { const r = await guardChain(); if (r) return r; }

        if (free - fee < config.planck.minFreeBalance) {
            log.warn('stopped_balance', RUN_TEXT.balance, { freePlanck: free, feePlanck: fee, minFreeBalance: config.minFreeBalance });
            workLeft = true;
            return end(5, 'stopped-balance', RUN_TEXT.balance);
        }
        rollFeeDay(status, ctx.now());
        const spent = big(status.feeSpentTodayPlanck);
        if (spent + fee > config.planck.maxFeePerDay) {
            log.warn('stopped_fee_cap', RUN_TEXT.feeCap, { feeSpentTodayPlanck: spent, feePlanck: fee, maxFeePerDay: config.maxFeePerDay });
            workLeft = true;
            return end(5, 'stopped-fee-cap', RUN_TEXT.feeCap);
        }
        // Another bot took the status file over (its lock is in place of ours): send nothing more (exit 1).
        if (ctx.lock && typeof ctx.lock.owned === 'function' && !ctx.lock.owned()) throw new BotExit(1, LOCKED_TEXT, 'error');

        const part = p.part;
        log.info('part_planned', `Paying ${part.length} ${part.length === 1 ? 'entry' : 'entries'}, estimated fee ${formatPdex(fee)} PDEX.`, { entries: part.map(plain), feePlanck: fee });
        let signed;
        try {
            nonce = await chain.nextNonce(feeAddress);
            signed = await chain.sign(tx, ctx.pair, { nonce, mortalBlocks: MORTAL_BLOCKS, tip: 0 });
        } catch (e) {
            if (e && e.message === NOT_MORTAL_TEXT) {
                log.error('error', NOT_MORTAL_TEXT, { entries: part.map(plain) });
                workLeft = true;
                return end(6, 'partial', NOT_MORTAL_TEXT);
            }
            return readFailed(e);
        }
        if (stopping()) { workLeft = true; return end(0, 'ok', 'Stopped before sending the next part.'); }
        if (ctx.lock && !ctx.lock.owned()) throw new BotExit(1, LOCKED_TEXT, 'error');
        lastRun.parts++;
        lastRun.submitted += part.length;
        // Review fix 1: the part is on disk before it is sent. The estimated fee counts toward today and nothing
        // more is sent until the signed era has died, so a kill during the wait can neither forget the fee nor send
        // a second part while this one may still be included. Finalization or a definite rejection corrects both.
        status.feeSpentTodayPlanck = (spent + fee).toString();
        status.pendingUntilBlock = signed.pendingUntilBlock;
        status.inFlight = { txHash: signed.txHash || null, entries: part.map(plain), feePlanck: fee.toString(), pendingUntilBlock: signed.pendingUntilBlock };
        if (!save()) throw new BotExit(1, RUN_TEXT.statusUnwritable, 'error');
        let res;
        try {
            res = await chain.send(signed, {
                timeoutMs: FINALIZE_TIMEOUT_MS,
                onSubmitted: (hash) => log.info('part_submitted', 'Part sent.', { hash, entries: part.length })
            });
        } catch (e) {
            // The connection broke while sending. It may still have reached a pool, so it is handled like an
            // unconfirmed part: its fee counts and nothing is sent until its mortality has passed.
            log.error('error', `The part could not be sent: ${errText(e)}`, { entries: part.map(plain) });
            res = { finalized: false, txHash: signed.txHash || null };
        }
        if (res.rejected) {
            rollFeeDay(status, ctx.now());
            status.feeSpentTodayPlanck = (big(status.feeSpentTodayPlanck) - fee).toString();
            status.pendingUntilBlock = 0;
            status.inFlight = null;
            log.warn('part_rejected', RUN_TEXT.rejected, { hash: res.txHash, error: scrubEndpoints(String(res.error || '')), entries: part.map(plain) });
            workLeft = true;
            return end(6, 'partial', RUN_TEXT.rejected);
        }
        if (!res.finalized) {
            fees += fee;
            log.warn('part_unconfirmed', RUN_TEXT.unconfirmed, { hash: res.txHash, pendingUntilBlock: status.pendingUntilBlock });
            workLeft = true;
            return end(6, 'partial', RUN_TEXT.unconfirmed);
        }
        const actual = feePaidOf(res.events) ?? fee;
        fees += actual;
        rollFeeDay(status, ctx.now());
        status.feeSpentTodayPlanck = (big(status.feeSpentTodayPlanck) - fee + actual).toString();
        status.pendingUntilBlock = 0;
        status.inFlight = null;
        log.info('part_finalized', `Part finalized in block ${res.blockNumber}.`, { block: res.blockNumber, blockHash: res.blockHash, hash: res.txHash, feePlanck: actual });
        const outcomes = callOutcomes(res.events, part.length, tx.method && tx.method.section === 'utility', api.registry);
        outcomes.forEach((o, i) => {
            const c = plain(part[i]);
            if (o.ok) { lastRun.paid++; delete failedCalls[keyOf(c)]; }
            else if (alreadyClaimed(o.error)) {
                lastRun.alreadyClaimed++;
                delete failedCalls[keyOf(c)];
                log.info('call_already_claimed', `Era ${c.era} page ${c.page} of ${c.validator} was already paid by someone else.`, c);
            } else {
                lastRun.failed++;
                remember(c, o.error);
                log.warn('call_failed', `The payout for era ${c.era} page ${c.page} of ${c.validator} failed: ${o.error}.`, { ...c, error: o.error });
            }
        });
        lastRun.feePlanck = fees.toString();
        save();
        left = without(left, part);
    }
    if (cut || lastRun.failed) workLeft = true;
    if (!workLeft) status.lastEraDone = active;
    const state = lastRun.failed ? 'partial' : 'ok';
    const message = lastRun.failed ? `${lastRun.failed} ${lastRun.failed === 1 ? 'payout' : 'payouts'} failed.` : RUN_TEXT.done;
    log.info('run_done', message, { lastRun: { ...lastRun, feePlanck: fees.toString() } });
    return end(lastRun.failed ? 6 : 0, state, message);
}

/**
 * The bot: startup checks, then one run (--once) or the loop.
 *   connect(endpoints, { timeoutMs, log }) -> chain     chain.js connectChain, or a fake
 *   now, sleep(ms), stopping(), maxChecks (tests), onStatus(getStatus) (for /health)
 *   hooks        runBot sets hooks.crash(kind): index.js calls it from its uncaughtException and
 *                unhandledRejection handlers; it records the error state (with the part in flight, already on disk)
 *                and stops any new part from starting.
 *   heartbeatMs  how often the lock's heartbeat is refreshed
 * Returns the exit code.
 */
export async function runBot({ config, once = true, connect, env = process.env, log, now = () => new Date(), sleep, stopping = () => false, maxChecks = Infinity, onStatus, hooks = {}, heartbeatMs = LOCK_HEARTBEAT_MS }) {
    log.info('start', `Payout bot ${BOT_VERSION} starting${config.dryRun ? ' in dry run' : ''}.`, { version: BOT_VERSION, loop: !once, dryRun: config.dryRun, network: config.network });
    log.info('config_loaded', 'Config loaded.', { config: { ...config, rpc: config.rpc.map(hostOnly) } });
    const status = newStatus(config, { loop: !once, now: now() });
    if (onStatus) onStatus(() => status);
    let saveOn = false;
    let crashed = false;
    let persistenceFailed = false;
    let lock, beat;
    const save = () => {
        if (!saveOn || !lock?.owned()) return false;
        if (crashed) { status.state = 'error'; status.message = RUN_TEXT.crash; }
        try { writeStatus(config.statusFile, status, log.scrub); return true; }
        catch (e) {
            persistenceFailed = true;
            status.state = 'error';
            status.message = RUN_TEXT.statusUnwritable;
            log.error('error', RUN_TEXT.statusUnwritable, { error: errText(e) });
            return false;
        }
    };
    const isStopping = () => crashed || persistenceFailed || stopping();
    hooks.crash = (kind) => {
        crashed = true;
        log.error('error', RUN_TEXT.crash, { kind });
        save();
        saveOn = false;
        clearInterval(beat);
        lock?.release();
    };
    const stop = (e) => {
        if (e instanceof BotExit) {
            log.error(e.event || 'refused', e.message, e.fields);
            status.state = 'error';
            status.message = e.message;
            save();
            return e.code;
        }
        log.error('error', `Unexpected error: ${errText(e)}`);
        status.state = 'error';
        status.message = 'Unexpected error.';
        save();
        return 1;
    };

    // A killed process cannot release its lease. Loop mode waits out one stale
    // window, interruptibly; a genuinely active owner still causes a bounded exit.
    for (let attempt = 0; ; attempt++) {
        try { lock = acquireLock(`${config.statusFile}.lock`, { now }); break; }
        catch (e) {
            if (once || e.message !== LOCKED_TEXT || attempt > LOCK_STALE_MS / LOCK_HEARTBEAT_MS) return stop(e);
            if (isStopping()) return crashed ? 1 : 0;
            if (attempt === 0) log.info('lock_wait', 'Waiting for the previous payout bot lock to expire.');
            await sleep(LOCK_HEARTBEAT_MS);
            if (isStopping()) return crashed ? 1 : 0;
        }
    }
    saveOn = true;
    beat = setInterval(() => { try { lock.heartbeat(now()); } catch (e) { /* checked before every send */ } }, heartbeatMs);
    if (typeof beat.unref === 'function') beat.unref();
    let chain = null;
    try {
        const restored = restoreStatus(config.statusFile, status);
        if (restored === 'invalid') {
            if (!config.dryRun) { failClosed(status, config, now()); log.error('status_unreadable', RUN_TEXT.statusUnreadable, { statusFile: config.statusFile }); }
            else log.warn('status_unreadable', 'The status file could not be read. It is replaced.', { statusFile: config.statusFile });
        }
        let pair = null;
        if (!config.dryRun) {
            try { ({ pair } = await loadFeeKey(config, { env, log })); } catch (e) { return stop(e); }
        }
        const open = async () => {
            const c = await connect(config.rpc, { timeoutMs: CONNECT_TIMEOUT_MS, log });
            chain = c;
            checkChain(c, config);
            log.info('chain_connected', `Connected to ${hostOnly(c.endpoint)}.`, { endpoint: hostOnly(c.endpoint), genesis: c.genesisHash, specVersion: c.specVersion });
            return c;
        };
        try { await open(); } catch (e) {
            if (e instanceof BotExit) return stop(e);
            return stop(new BotExit(4, RUN_TEXT.noConnect));
        }

        const ctx = { config, chain, log, status, save, pair, lock, now, stopping: isStopping };
        const guarded = async () => {
            ctx.chain = chain;
            try { return await runOnce(ctx); } catch (e) { return { code: stop(e), workLeft: true }; }
        };
        if (once) return (await guarded()).code;

        let first = true, workLeft = false, checks = 0, failedChecks = 0, failedReconnects = 0;
        for (;;) {
            if (isStopping()) break;
            checks++;
            let active = null;
            let usable = true;
            // Review fix 7: after RECONNECT_AFTER_FAILED_CHECKS failed checks in a row, connect again through the
            // rpc list (the genesis is checked before anything is read); after MAX_RECONNECTS failed reconnects in a
            // row, exit EXIT_LOST so the restart policy starts the bot fresh.
            if (failedChecks >= RECONNECT_AFTER_FAILED_CHECKS) {
                log.warn('chain_reconnect', 'The chain did not answer for several checks: connecting again.', { failedChecks, attempt: failedReconnects + 1 });
                if (chain) { const old = chain; chain = null; try { await old.disconnect(); } catch (e) { /* closed */ } }
                try {
                    await open();
                    failedChecks = 0;
                    failedReconnects = 0;
                } catch (e) {
                    if (e instanceof BotExit) return stop(e);
                    failedReconnects++;
                    log.error('error', 'No rpc endpoint answered.', { attempt: failedReconnects, error: errText(e) });
                    if (failedReconnects >= MAX_RECONNECTS) return stop(new BotExit(EXIT_LOST, RUN_TEXT.lost, 'error'));
                    usable = false;
                    status.lastCheckAt = now().toISOString();
                    status.state = 'error';
                    status.message = RUN_TEXT.readFailed;
                    save();
                }
            }
            if (usable) {
                try {
                    const g = await chain.readGenesis();
                    if (String(g).toLowerCase() !== config.genesisHash) return stop(new BotExit(4, RUN_TEXT.genesis));
                    active = (await readEras(chain.api)).active;
                } catch (e) {
                    log.error('error', RUN_TEXT.readFailed, { error: errText(e) });
                    status.lastCheckAt = now().toISOString();
                    status.state = 'error';
                    status.message = RUN_TEXT.readFailed;
                    save();
                    workLeft = true;
                    failedChecks++;
                }
            }
            if (active != null) {
                if (first || active > status.lastEraDone || workLeft) {
                    log.info('era_check', `Active era ${active}: checking what is owed.`, { activeEra: active, lastEraDone: status.lastEraDone, action: 'run' });
                    const r = await guarded();
                    if (r.code === 2 || r.code === 3 || r.code === 4) return r.code;
                    // A lost lock (another bot holds the status file) or a crash ends the loop.
                    if (r.code === 1 && (crashed || persistenceFailed || !lock.owned())) return 1;
                    if (r.code === 1) failedChecks++;
                    else failedChecks = 0;
                    workLeft = r.workLeft;
                } else {
                    failedChecks = 0;
                    status.lastCheckAt = now().toISOString();
                    status.activeEra = active;
                    log.info('era_check', `Active era ${active}: nothing new to pay.`, { activeEra: active, lastEraDone: status.lastEraDone, action: 'none' });
                    save();
                }
                first = false;
            }
            if (checks >= maxChecks || isStopping()) break;
            await sleep(config.checkEveryMinutes * 60 * 1000);
        }
        save();
        return crashed || persistenceFailed || !lock.owned() ? 1 : 0;
    } catch (e) {
        return stop(e);
    } finally {
        clearInterval(beat);
        if (chain) { try { await chain.disconnect(); } catch (e) { /* closed */ } }
        lock.release();
    }
}
