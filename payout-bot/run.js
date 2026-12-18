// Payout bot: one run, and the loop around it (#199, spec 2.3, 2.4, 2.9).
//
// Every chain access goes through the adapter of chain.js (`chain`), so the tests drive this file with a fake chain
// and a mock signer. The chain is the only memory of what is paid: every run reads the claimed pages fresh, so a
// rerun, a restart or a second operator can at worst send a call that fails with AlreadyClaimed (spec 2.7).

import { encodeAddress } from '@polkadot/util-crypto';
import { oldestFirst, planPayoutPart, payoutLimits, unpaidNow, payoutBonded, readPayoutClaim, payoutClaimed } from '../lib/payout-split.js';
import { readEraExposureIndex } from '../lib/era-exposure.js';
import { BotExit } from './log.js';
import { ConfigError, SS58_PREFIX, DECIMALS, BOT_VERSION, formatPdex } from './config.js';
import { loadFeeKey, checkFeeAccount } from './keys.js';
import { newStatus, restoreStatus, failClosed, rollFeeDay, writeStatus, acquireLock, emptyLastRun } from './status.js';

export const RUN_TEXT = Object.freeze({
    genesis: 'Refusing to run: the chain\'s genesis hash is not the configured one.',
    noCalls: 'Refusing to run: the chain has no staking.payoutStakersByPage or utility.forceBatch.',
    decimals: 'Refusing to run: the chain does not use 12 decimals.',
    noConnect: 'Refusing to run: could not connect to any rpc endpoint.',
    belowDeposit: 'minFreeBalance is below the chain\'s existential deposit.',
    dryDone: 'Dry run: nothing was signed or sent.',
    balance: 'Stopped: free balance is below minFreeBalance.',
    feeCap: 'Stopped: maxFeePerDay reached.',
    balanceHigh: 'The fee account holds more than it needs.',
    readFailed: 'Could not read the chain. Nothing was planned or sent.',
    statusUnreadable: 'The status file could not be read. Today\'s fee spend is taken as maxFeePerDay until the next UTC day.',
    unconfirmed: 'The part was not finalized in time. Nothing more is sent until its mortality has passed.',
    done: 'Run finished.'
});

export const MORTAL_BLOCKS = 64;
export const FINALIZE_TIMEOUT_MS = 10 * 60 * 1000;
export const CONNECT_TIMEOUT_MS = 20 * 1000;
export const PART_MAX = 30;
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

// Each validator's reward points in an era, by address.
function pointsMap(rp) {
    const out = new Map();
    const ind = rp && rp.individual;
    if (!ind) return out;
    const it = typeof ind.entries === 'function' ? ind.entries() : Object.entries(ind);
    for (const [k, v] of it) out.set(String(k), num(v) || 0);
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
            const exposures = await readEraExposureIndex(api, era, null, { pages: false });
            const claimed = new Map();
            for (const [k, pages] of await q.claimedRewards.entries(era)) claimed.set(String(k.args[1]), numList(pages));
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

// Startup checks on the connected chain (exit 4, or 2 for the deposit).
export function checkChain(chain, config) {
    if (String(chain.genesisHash).toLowerCase() !== config.genesisHash) throw new BotExit(4, RUN_TEXT.genesis);
    const tx = chain.api.tx || {};
    if (!tx.staking || !tx.staking.payoutStakersByPage || !tx.utility || !tx.utility.forceBatch) throw new BotExit(4, RUN_TEXT.noCalls);
    if (Number(chain.decimals) !== DECIMALS) throw new BotExit(4, RUN_TEXT.decimals);
    const balances = chain.api.consts && chain.api.consts.balances;
    if (balances && balances.existentialDeposit != null && config.planck.minFreeBalance < big(balances.existentialDeposit)) throw new ConfigError(RUN_TEXT.belowDeposit);
}

async function freeOf(api, address) {
    const acc = await api.query.system.account(address);
    return big(acc && acc.data && acc.data.free);
}

/**
 * One run. ctx: { config, chain, log, status, save, pair, now, stopping }.
 * Returns { code, workLeft }. Throws BotExit for refusals (exit 3) and anything unexpected.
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
        save();
        return { code, workLeft };
    };
    const readFailed = (e) => {
        log.error('error', RUN_TEXT.readFailed, { error: String(e && e.message || e) });
        workLeft = true;
        return end(1, 'error', RUN_TEXT.readFailed);
    };
    const feeFor = config.feeAddress || ZERO_ACCOUNT;

    // Live only: the fee account must not be a staking account (exit 3).
    if (!config.dryRun) {
        try { await checkFeeAccount(api, config); } catch (e) { if (e instanceof BotExit) throw e; return readFailed(e); }
    }

    let eras, owed, bonded, limits;
    try {
        eras = await readEras(api);
        status.activeEra = eras.active;
        owed = await findOwed(api, config, { from: Math.max(0, eras.current - eras.depth), to: eras.active - 1 });
        bonded = await payoutBonded(api, owed);
        limits = payoutLimits(api.consts);
    } catch (e) { return readFailed(e); }

    const notBonded = (gone) => {
        const by = new Map();
        for (const e of gone) by.set(String(e.validator), (by.get(String(e.validator)) || 0) + 1);
        for (const [validator, entries] of by) {
            log.warn('validator_not_bonded', `Validator ${validator} is not bonded: ${entries} unpaid ${entries === 1 ? 'entry is' : 'entries are'} skipped. The chain cannot pay them.`, { validator, entries });
        }
        lastRun.skippedNotBonded += gone.length;
    };
    notBonded(bonded.gone);
    const list = oldestFirst(bonded.kept);
    status.owed = { validators: new Set(list.map(e => String(e.validator))).size, entries: list.length, oldestEra: list.length ? Number(list[0].era) : null };
    log.info('owed_found', `${list.length} unpaid ${list.length === 1 ? 'entry' : 'entries'} found.`, { ...status.owed, activeEra: eras.active });
    const cut = list.length > config.maxCallsPerRun;
    let left = list.slice(0, config.maxCallsPerRun);
    lastRun.planned = left.length;

    const build = (part) => {
        const calls = part.map(e => api.tx.staking.payoutStakersByPage(e.validator, e.era, e.page));
        return calls.length === 1 ? calls[0] : api.tx.utility.forceBatch(calls);
    };
    const weigh = async (tx) => (await chain.paymentInfo(tx, feeFor)).weight;
    const plan = async (entries) => planPayoutPart({ entries, limits, build, weigh, max: PART_MAX });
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
        while (left.length) {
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
        workLeft = cut;
        if (!workLeft) status.lastEraDone = eras.active;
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
            save();
        }
    } catch (e) { return readFailed(e); }

    let first = true;
    while (left.length) {
        if (stopping()) { workLeft = true; break; }
        let p, tx, fee, free, best, nonce;
        try {
            if (!first) {
                left = await unpaidNow(api, left);
                const b = await payoutBonded(api, left);
                notBonded(b.gone);
                left = b.kept;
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

        const part = p.part;
        log.info('part_planned', `Paying ${part.length} ${part.length === 1 ? 'entry' : 'entries'}, estimated fee ${formatPdex(fee)} PDEX.`, { entries: part.map(plain), feePlanck: fee });
        try {
            best = await chain.bestBlock();
            nonce = await chain.nextNonce(feeAddress);
        } catch (e) { return readFailed(e); }
        const pendingUntil = best + MORTAL_BLOCKS;
        lastRun.parts++;
        lastRun.submitted += part.length;
        let res;
        try {
            res = await chain.submit(tx, ctx.pair, {
                nonce, mortalBlocks: MORTAL_BLOCKS, tip: 0, timeoutMs: FINALIZE_TIMEOUT_MS,
                onSubmitted: (hash) => log.info('part_submitted', 'Part sent.', { hash, entries: part.length })
            });
        } catch (e) {
            // The node refused or the connection broke while sending. It may still have reached the pool, so it is
            // handled like an unconfirmed part: its fee counts and nothing is sent until its mortality has passed.
            log.error('error', `The part could not be sent: ${String(e && e.message || e)}`, { entries: part.map(plain) });
            res = { finalized: false, txHash: null };
        }
        if (!res.finalized) {
            fees += fee;
            status.feeSpentTodayPlanck = (spent + fee).toString();
            status.pendingUntilBlock = pendingUntil;
            log.warn('part_unconfirmed', RUN_TEXT.unconfirmed, { hash: res.txHash, pendingUntilBlock: pendingUntil });
            workLeft = true;
            return end(6, 'partial', RUN_TEXT.unconfirmed);
        }
        const actual = feePaidOf(res.events) ?? fee;
        fees += actual;
        status.feeSpentTodayPlanck = (spent + actual).toString();
        log.info('part_finalized', `Part finalized in block ${res.blockNumber}.`, { block: res.blockNumber, blockHash: res.blockHash, hash: res.txHash, feePlanck: actual });
        const outcomes = callOutcomes(res.events, part.length, tx.method && tx.method.section === 'utility', api.registry);
        outcomes.forEach((o, i) => {
            const c = plain(part[i]);
            if (o.ok) lastRun.paid++;
            else if (alreadyClaimed(o.error)) {
                lastRun.alreadyClaimed++;
                log.info('call_already_claimed', `Era ${c.era} page ${c.page} of ${c.validator} was already paid by someone else.`, c);
            } else {
                lastRun.failed++;
                log.warn('call_failed', `The payout for era ${c.era} page ${c.page} of ${c.validator} failed: ${o.error}.`, { ...c, error: o.error });
            }
        });
        lastRun.feePlanck = fees.toString();
        save();
        left = without(left, part);
    }
    if (cut || lastRun.failed) workLeft = true;
    if (!workLeft) status.lastEraDone = eras.active;
    const state = lastRun.failed ? 'partial' : 'ok';
    const message = lastRun.failed ? `${lastRun.failed} ${lastRun.failed === 1 ? 'payout' : 'payouts'} failed.` : RUN_TEXT.done;
    log.info('run_done', message, { lastRun: { ...lastRun, feePlanck: fees.toString() } });
    return end(lastRun.failed ? 6 : 0, state, message);
}

/**
 * The bot: startup checks, then one run (--once) or the loop.
 *   connect(endpoints, { timeoutMs, log }) -> chain     chain.js connectChain, or a fake
 *   now, sleep(ms), stopping(), maxChecks (tests), onStatus(getStatus) (for /health)
 * Returns the exit code.
 */
export async function runBot({ config, once = true, connect, env = process.env, log, now = () => new Date(), sleep, stopping = () => false, maxChecks = Infinity, onStatus }) {
    log.info('start', `Payout bot ${BOT_VERSION} starting${config.dryRun ? ' in dry run' : ''}.`, { version: BOT_VERSION, loop: !once, dryRun: config.dryRun, network: config.network });
    log.info('config_loaded', 'Config loaded.', { config });
    const status = newStatus(config, { loop: !once, now: now() });
    if (onStatus) onStatus(() => status);
    let saveOn = false;
    const save = () => {
        if (!saveOn) return;
        try { writeStatus(config.statusFile, status, log.scrub); } catch (e) { log.error('error', `Could not write the status file: ${String(e && e.message || e)}`); }
    };
    const stop = (e) => {
        if (e instanceof BotExit) {
            log.error(e.event || 'refused', e.message, e.fields);
            status.state = 'error';
            status.message = e.message;
            save();
            return e.code;
        }
        log.error('error', `Unexpected error: ${String(e && e.message || e)}`);
        status.state = 'error';
        status.message = 'Unexpected error.';
        save();
        return 1;
    };

    let lock;
    try { lock = acquireLock(`${config.statusFile}.lock`); } catch (e) { return stop(e); }
    saveOn = true;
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
        try { chain = await connect(config.rpc, { timeoutMs: CONNECT_TIMEOUT_MS, log }); } catch (e) { chain = null; return stop(new BotExit(4, RUN_TEXT.noConnect)); }
        try { checkChain(chain, config); } catch (e) { return stop(e); }
        log.info('chain_connected', `Connected to ${chain.endpoint}.`, { endpoint: chain.endpoint, genesis: chain.genesisHash, specVersion: chain.specVersion });

        const ctx = { config, chain, log, status, save, pair, now, stopping };
        const guarded = async () => {
            try { return await runOnce(ctx); } catch (e) { return { code: stop(e), workLeft: true }; }
        };
        if (once) return (await guarded()).code;

        let first = true, workLeft = false, checks = 0;
        for (;;) {
            if (stopping()) break;
            checks++;
            let active = null;
            try {
                const g = await chain.readGenesis();
                if (String(g).toLowerCase() !== config.genesisHash) return stop(new BotExit(4, RUN_TEXT.genesis));
                active = (await readEras(chain.api)).active;
            } catch (e) {
                log.error('error', RUN_TEXT.readFailed, { error: String(e && e.message || e) });
                status.lastCheckAt = now().toISOString();
                status.state = 'error';
                status.message = RUN_TEXT.readFailed;
                save();
                workLeft = true;
            }
            if (active != null) {
                if (first || active > status.lastEraDone || workLeft) {
                    log.info('era_check', `Active era ${active}: checking what is owed.`, { activeEra: active, lastEraDone: status.lastEraDone, action: 'run' });
                    const r = await guarded();
                    if (r.code === 2 || r.code === 3 || r.code === 4) return r.code;
                    workLeft = r.workLeft;
                } else {
                    status.lastCheckAt = now().toISOString();
                    status.activeEra = active;
                    log.info('era_check', `Active era ${active}: nothing new to pay.`, { activeEra: active, lastEraDone: status.lastEraDone, action: 'none' });
                    save();
                }
                first = false;
            }
            if (checks >= maxChecks || stopping()) break;
            await sleep(config.checkEveryMinutes * 60 * 1000);
        }
        save();
        return 0;
    } catch (e) {
        return stop(e);
    } finally {
        if (chain) { try { await chain.disconnect(); } catch (e) { /* closed */ } }
        lock.release();
    }
}
