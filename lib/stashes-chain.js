// The one batched chain read behind "My stashes" (design 2026-11-27-nominate-more-and-my-stashes.md, section 4.2).
// The browser asks the node once for every account of the wallet, so the list never leaves the browser for an
// account that is not staking. Import-light (the api is passed in); tested in test/stashes-chain.test.js against
// the mainnet 394 metadata codecs.
//
// Sources, as the multi queries (keys in, one answer per key, in order):
//   Staking.Bonded.multi(accounts)       the controller of each bonded stash (None: not a stash)
//   Staking.Ledger.multi(accounts)       a ledger found under a wallet account that is NOT its stash is a stash held
//                                        through that controller (an older setup); the ledger itself has total, active,
//                                        unlocking; a controller that is not a wallet account is read in a second call
//   Staking.Validators.multi(stashes)    prefs (commission, blocked); a ValueQuery, so "asking to validate" is the stored
//                                        size (Staking.Validators.size per stash, the same read the status route makes)
//   Staking.Nominators.multi(stashes)    targets
//   Staking.Payee.multi(stashes)         where rewards go
//   Session.NextKeys.multi(stashes)      the registered session keys
//   Session.Validators                   the session set (a validator that stopped asking stays in it for the era)
// Stashes the connected account is a proxy for come in as `proxied` (from GET /api/proxied-stashes) and are read the
// same way, tagged via 'proxy'. An account that is not bonded is never a row. A multi that cannot be read (Bonded,
// Ledger, Nominators) fails the whole read: no row is guessed. Prefs, size, payee, keys and the session set are
// soft: what failed is unknown (null, payeeRead false), never a negative answer. One stash whose own answers do not
// add up (bonded but no ledger) is a failed row, and the others are unaffected.

import { stashKind } from './stashes.js';
import { payeeOf } from './validator-manage.js';

const soft = (p) => Promise.resolve(p).then((v) => v, () => null);
const some = (o) => (o && typeof o.isSome === 'boolean' ? (o.isSome ? o.unwrap() : null) : (o == null ? null : o));
const num = (x) => { if (x == null) return null; const v = Number(typeof x.toNumber === 'function' ? x.toNumber() : x.toString()); return Number.isFinite(v) ? v : null; };
const bigStr = (x) => { if (x == null) return null; try { return (typeof x.toBigInt === 'function' ? x.toBigInt() : BigInt(x.toString())).toString(); } catch (e) { return null; } };
const bool = (x) => { if (x == null) return false; if (typeof x === 'boolean') return x; if (typeof x.isTrue === 'boolean') return x.isTrue; return !!(typeof x.valueOf === 'function' ? x.valueOf() : x); };
const uniq = (list) => Array.from(new Set(list.map(String)));

export async function readStashChain(api, { accounts = [], proxied = [], isSame = (a, b) => a === b } = {}) {
    const all = uniq(accounts.concat(proxied.map(p => p && p.stash).filter(Boolean)));
    const empty = { rows: [], era: { active: null, current: null, start: null }, consts: { historyDepth: null, sessionsPerEra: null, bondingDuration: null, eraMs: null } };
    if (!all.length) return empty;
    const st = api.query.staking, se = api.query.session || {};
    const [bonded, ledgers] = await Promise.all([st.bonded.multi(all), st.ledger.multi(all)]);

    // Which stashes there are, in account order: own, held through a controller, then proxied.
    const found = [], seen = new Set();
    const add = (f) => { if (!f.stash || seen.has(f.stash)) return; seen.add(f.stash); found.push(f); };
    accounts.map(String).forEach((account) => {
        const i = all.indexOf(account);
        const b = some(bonded[i]);
        if (b) { add({ stash: account, account, via: 'own', controller: String(b), ledger: String(b) === account ? ledgers[i] : null }); return; }
        const l = some(ledgers[i]);
        if (l && l.stash && String(l.stash) !== account) add({ stash: String(l.stash), account, via: 'controller', controller: account, ledger: ledgers[i] });
    });
    for (const p of proxied) {
        if (!p || !p.stash) continue;
        const i = all.indexOf(String(p.stash));
        const b = some(bonded[i]);
        if (b) add({ stash: String(p.stash), account: String(p.stash), via: 'proxy', controller: String(b), ledger: String(b) === String(p.stash) ? ledgers[i] : null, proxies: (p.proxies || []).map(x => ({ type: String(x.type), delay: Number(x.delay || 0) })) });
    }
    if (!found.length) return { ...empty, ...(await readEra(api)) };

    // A controller that is not a wallet account: its ledger is one more multi.
    const need = found.filter(f => !f.ledger);
    if (need.length) {
        const extra = await st.ledger.multi(need.map(f => f.controller));
        need.forEach((f, k) => { f.ledger = extra[k]; });
    }
    const stashes = found.map(f => f.stash);
    const size = st.validators && typeof st.validators.size === 'function' ? st.validators.size : null;
    const [prefs, nominators, payees, keys, sessionVals, sizes, era] = await Promise.all([
        soft(st.validators.multi(stashes)), st.nominators.multi(stashes), typeof st.payee.multi === 'function' ? soft(st.payee.multi(stashes)) : null,
        se.nextKeys && typeof se.nextKeys.multi === 'function' ? soft(se.nextKeys.multi(stashes)) : null,
        typeof se.validators === 'function' ? soft(se.validators()) : null,
        Promise.all(stashes.map((s) => (size ? soft(size(s)) : null))), readEra(api)
    ]);
    const inSet = sessionVals ? Array.from(sessionVals).map(String) : null;
    const rows = found.map((f, i) => {
        try {
            const ledger = some(f.ledger);
            if (!ledger) throw new Error('bonded without a ledger');
            const chunks = (ledger.unlocking ? Array.from(ledger.unlocking) : []).map(u => ({ value: bigStr(u.value) || '0', era: num(u.era) }));
            const unlocking = chunks.reduce((n, u) => n + BigInt(u.value), 0n);
            const nom = some(nominators[i]);
            const keysCodec = keys ? some(keys[i]) : null;
            const sz = sizes[i] == null ? null : num(sizes[i]);
            const validatorEntry = sz == null ? null : sz > 0;
            const inSession = inSet ? inSet.some(a => isSame(a, f.stash)) : null;
            const p = prefs ? prefs[i] : null;
            const chain = {
                bonded: bigStr(ledger.active) || '0', unlocking: unlocking.toString(), chunks, validatorEntry,
                commission: p && p.commission != null ? num(p.commission) : null, blocked: p ? bool(p.blocked) : false,
                nominatorEntry: !!nom, targets: nom && nom.targets ? Array.from(nom.targets).map(String) : [],
                payee: payees ? payeeOf(payees[i]) : null, payeeRead: !!payees,
                nextKeys: keysCodec && typeof keysCodec.toHex === 'function' ? String(keysCodec.toHex()).toLowerCase() : null,
                inSession
            };
            const row = { stash: f.stash, account: f.account, via: f.via, controller: f.controller, failed: false, multisig: false,
                kind: stashKind({ bonded: true, validatorEntry, inSession, nominatorEntry: chain.nominatorEntry }), chain };
            if (f.proxies) row.proxies = f.proxies;
            return row;
        } catch (e) {
            return { stash: f.stash, account: f.account, via: f.via, controller: f.controller, failed: true, multisig: false, kind: null, chain: null };
        }
    });
    return { rows, ...era };
}

// The era and the constants; the countdown (spec 2026-11-29 section 5) takes the active era's start from the same
// ActiveEra value and the era length from the constants (sessions per era x epoch x block time), no extra read.
async function readEra(api) {
    const st = api.query.staking, c = (api.consts && api.consts.staking) || {}, babe = (api.consts && api.consts.babe) || {};
    const [act, cur] = await Promise.all([typeof st.activeEra === 'function' ? soft(st.activeEra()) : null, typeof st.currentEra === 'function' ? soft(st.currentEra()) : null]);
    const a = some(act);
    const start = a && a.start != null ? num(some(a.start)) : null;
    const eraMs = num(c.sessionsPerEra) * num(babe.epochDuration) * num(babe.expectedBlockTime);
    return {
        era: { active: a ? num(a.index) : null, current: num(some(cur)), start },
        consts: { historyDepth: num(c.historyDepth), sessionsPerEra: num(c.sessionsPerEra), bondingDuration: num(c.bondingDuration), eraMs: eraMs > 0 ? eraMs : null }
    };
}
