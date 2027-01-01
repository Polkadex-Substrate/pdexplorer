import {checkDispatch} from './runtime-dispatch.js';
import { signingPlan, matchesOptions } from './signing-options.js';
import { u8aToHex } from '@polkadot/util';
import { blake2AsHex } from '@polkadot/util-crypto';
import { prepareCallReview, publicAccount, runtimeReviewKey, freezeReview, REVIEW_CHANGED, reviewedCallOutcome } from './call-review.js';
import { checkReplacement } from './transaction-activity.js';
import { feePreflight } from './fee-preflight.js';
import { signedCarrier } from './offline-signing.js';
import { offlineWait } from './offline-signing-wait.js';
import { trackSignedTx, signAndSendOptions } from './tx-submit.js';
import { buildTxModel, feeText, notConfirmed, stageOf, SIGNING_CAP_MS } from './tx-status.js';
import { handOver, notSentYet, NO_ANSWER_TEXT } from './sign-wait.js';
import { phoneReviewHash, signReviewedPayload, normaliseSignature, payloadMessage, signatureFromSignedTransaction } from './walletconnect-signer.js';

const action = { key: 'call.reviewed', label: 'Reviewed transaction' };
const copy = value => JSON.parse(JSON.stringify(value));
function within(ms, promise) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Request timed out. Check its status before trying again.', { cause: 'deadline' })), ms); })]).finally(() => clearTimeout(timer));
}

// The memory of what this page and its tabs sent (lib/open-result.js) says whether the same transaction, byte for byte and from
// the same account, can still go through: { error, end } for the line of the form, or null when it may be signed. check() runs
// before the person is told, so what a stopped attempt has found is told at the next press.
async function earlier(open, group, address, check) {
    const rows = await open.state(address, group);
    check();
    const r = ['open', 'landed', 'used'].map(state => rows.find(row => row.state === state && row.press === 'refuse')).find(Boolean);
    if (!r) return null;
    open.finish([r], group);
    const { hash } = r.entry, account = { href: `/account/${address}`, label: 'Your account' };
    const link = !hash || r.state === 'used' ? account : r.state === 'landed' ? { href: `/tx/${r.block}/${hash}`, label: 'View transaction' }
        : { href: '/search?q=' + hash, label: 'Look up the transaction' };
    return { error: open.text(r.entry, { ...r, pressed: true }), end: { stage: 'earlier', tone: 'neutral', links: [link] } };
}
// The end of one that the memory held back at the hand over, because its twin was quicker: nothing failed.
const TWIN = Object.freeze({ stage: 'earlier', tone: 'neutral', links: [] });
const endedEarly = (failure) => buildTxModel(action, 'failed', null, notSentYet(failure));

// Host contract: revision changes on account/source/draft/origin changes,
// including away and back. error comes from the shared capability session.
// This is the submission service for PAR-05, independent of its future route.
// confirm also gets the deadline (ms since the epoch) that ends the review and
// signing together; expiredText replaces the generic timeout message when that
// deadline passed before any broadcast was attempted.
// signFirst (Offline file or QR only) collects and checks the signature before
// the tracker starts. The transaction's own expiry bounds that wait
// (lib/offline-signing-wait.js), confirm gets { limit, feeUnknown } instead of a
// deadline, and the exact signed bytes are then sent as on every other path.
// The answer: { review, error, end }. end is the model behind error (or the last one shown): showTxResult in lib/sign-wait.js
// takes the look of a form's line from it, never from the words.
// getContext() of a form also gives open, the memory of script.js: the same transaction is then not signed a second time while
// the first can still go through. The call workspace gives none; it has a memory of its own and offers a replacement.
export async function submitReviewedCall({ getContext, callHex, origin = { kind: 'direct' }, signer, confirm,
    replacement, reserve = () => {}, onReference = () => {}, show = () => {}, onOutcome = () => {}, button, signal, timeoutMs = 120000, expiredText, signFirst = false }) {
    const start = getContext(), api = start?.api, registry = api?.registry;
    let live = true, disconnected = false, broadcastAttempted = false, twin = false, prepared, approved, run, deadline, error = null, end = null;   // end: the model of the last word, for the look of the line
    const controller = new AbortController();
    const stop = () => { live = false; wait?.end(new Error(REVIEW_CHANGED)); controller.abort(); };
    const connectionChanged = () => { disconnected = true; wait?.dropped(); controller.abort(); };
    signal?.addEventListener('abort', stop, { once: true });
    const snapshot = c => JSON.stringify([c?.revision, c?.source, c?.address && publicAccount(c.address), c?.assetId ?? null,
        c?.metadataHash ?? null, c?.signing, c?.callHex ?? callHex, c?.origin ?? origin]);
    let key, runtime, plan, options;
    const replacing = replacement ? copy(replacement) : null;
    function check() {
        const now = getContext();
        if (wait?.reason) throw wait.reason;
        if (!live || signal?.aborted || disconnected || now?.error || now?.api !== api || api.registry !== registry || api.isConnected === false
            || snapshot(now) !== key || runtimeReviewKey(api) !== runtime) throw new Error(REVIEW_CHANGED);
    }
    async function revalidate(payload) {
        check();
        const [nonce, header, version] = await Promise.all([api.rpc.system.accountNextIndex(start.address), api.rpc.chain.getHeader(), api.rpc.state.getRuntimeVersion()]);
        check();
        if (BigInt(String(version.specVersion)) !== BigInt(payload.specVersion) || BigInt(String(version.transactionVersion)) !== BigInt(payload.transactionVersion)) throw new Error(REVIEW_CHANGED);
        const atHead = await api.at(header.hash);
        check();
        if (String(atHead.runtimeVersion.specVersion)!==String(api.runtimeVersion.specVersion) ||
            String(atHead.runtimeVersion.transactionVersion)!==String(api.runtimeVersion.transactionVersion)) throw new Error(REVIEW_CHANGED);
        // Withdrawing or rejecting an announcement carries only the hash: the
        // announced call is not dispatched, so its pause does not apply. Every
        // other mode checks the inner call as well.
        const { kind, proxy } = prepared.model, hashOnly = kind === 'proxy' && ['remove','reject'].includes(proxy?.action);
        // preflight: shown as written. "Proxy.reject_announcement is paused."
        // would otherwise read as a signature declined in the wallet.
        await checkDispatch(registry,atHead.query,header.number,
            hashOnly ? [prepared.tx.method] : [prepared.tx.method,registry.createType('Call',callHex)])
            .catch(e => { throw Object.assign(e, { preflight: true }); });
        check();
        if (replacing) {
            const { row, tip } = replacing;
            if (row.kind !== origin.kind || row.callHash !== prepared.model.callHash ||
                BigInt(row.nonce) !== BigInt(payload.nonce)) throw new Error(REVIEW_CHANGED);
            await checkReplacement(api,row,start.address,tip,prepared.model.outerHex);
            // Preserve the transfer and deposit checks while accounting for
            // the higher tip as well as the replacement wrapper fee.
            const preflight = await feePreflight(api, {
                method: prepared.tx.method,
                paymentInfo: async address => {
                    const info = await prepared.tx.paymentInfo(address,options);
                    return { partialFee: BigInt(String(info.partialFee)) + BigInt(options.tip) };
                }
            }, start.address);
            if (preflight.status !== 'ok') throw new Error(preflight.text || 'Could not confirm replacement fees.');
            check();
        } else if (BigInt(String(nonce)) !== BigInt(plan?.currentNonce ?? payload.nonce)) throw new Error('The signer nonce changed. Review again; nothing was sent.');
        reserve(BigInt(payload.nonce).toString());
        const era = registry.createType('ExtrinsicEra', payload.era);
        if (era.isImmortalEra) throw new Error('Use a mortal transaction for this review.');
        const at = Number(BigInt(payload.blockNumber)), height = Number(BigInt(String(header.number)));
        const birth = era.asMortalEra.birth(at), death = era.asMortalEra.death(at);
        if (!Number.isSafeInteger(at) || !Number.isSafeInteger(height) || height < birth || height >= death) throw new Error(REVIEW_CHANGED);
        wait?.checkHeight(height);
        if (String(await api.rpc.chain.getBlockHash(birth)).toLowerCase() !== payload.blockHash.toLowerCase()) throw new Error(REVIEW_CHANGED);
        await prepared.revalidate(); check();
        return { height, death };
    }
    const wait = signFirst ? offlineWait({ api, address: start?.address, check, within, expiredText, onEnd: () => controller.abort() }) : null;
    function verifySigned(signed) {
        if (!approved) throw new Error('No approved signing payload.');
        return signatureFromSignedTransaction(registry, approved.payload, typeof signed === 'string' ? signed : signed.toHex(), payloadMessage(registry, approved.payload));
    }
    try {
        if (!api || !start.address || start.revision == null || typeof confirm !== 'function') throw new Error('A connected account, session revision and explicit review confirmation are required.');
        if (replacing && start.signing) throw new Error('Replacement uses the pending nonce, a higher tip and PDEX fees.');
        if (start.assetId != null) throw new Error('Generic review currently supports PDEX fees only. Select PDEX and review again.');
        if (!signer?.signPayload && !signer?.signRaw) throw new Error('No supported wallet signer.');
        key = snapshot(start); runtime = runtimeReviewKey(api); check();
        api.on('disconnected', connectionChanged);
        if (replacing) options = await within(timeoutMs,checkReplacement(api,replacing.row,start.address,replacing.tip));
        const metadataHash = start.metadataHash ?? await within(timeoutMs, phoneReviewHash(signer));
        if (!replacing && start.signing) plan = await within(timeoutMs, signingPlan(api, start.address, copy(start.signing)));
        check();
        prepared = await within(timeoutMs, prepareCallReview({ api, signer: start.address, callHex, origin, replacement:options, plan })); check();
        const open = start.open, group = open && 'call:' + blake2AsHex(prepared.model.outerHex);
        const held = open && await earlier(open, group, start.address, check);
        if (held) return { review: approved, ...held };
        let asked = false, feeUnknown = false;
        // A first look at the fee, before a long wait. send() checks it again.
        if (wait && plan?.options.assetId == null) {
            const fee = await within(timeoutMs, feePreflight(api, prepared.tx, start.address)); check();
            if (fee.status === 'short') throw new Error(fee.text);
            feeUnknown = fee.status === 'unknown';
        }
        const gate = payload => wait ? wait.gate(timeoutMs, revalidate(payload)) : revalidate(payload);
        // The review, the signer and the check of what it returned.
        async function approveAndSign(payload, options) {
            if (await confirm(approved, options) !== true) throw new Error('Transaction review cancelled. Nothing was signed.');
            await gate(payload);
            const reply = signer.signPayload ? await signReviewedPayload(signer, copy(payload))
                : await signer.signRaw({ address: payload.address, type: 'payload', data: u8aToHex(registry.createType('ExtrinsicPayload', payload, { version: payload.version }).toU8a({ method: true })) });
            wait?.replied();
            await gate(payload);
            const signature = reply?.signedTransaction ? verifySigned(reply.signedTransaction)
                : normaliseSignature(reply?.signature, { message: payloadMessage(registry, payload), address: payload.address, exact: true });
            return { ...reply, signature };
        }
        const reviewedSigner = {
            async signPayload(value) {
                check(); if (asked) throw new Error('This review was already used.'); asked = true;
                const payload = copy(value);
                if (payload.method !== prepared.model.outerHex || publicAccount(payload.address) !== prepared.model.signer
                    || payload.genesisHash !== api.genesisHash.toHex() || BigInt(payload.specVersion) !== BigInt(String(api.runtimeVersion.specVersion))
                    || BigInt(payload.transactionVersion) !== BigInt(String(api.runtimeVersion.transactionVersion))
                    || JSON.stringify(payload.signedExtensions) !== JSON.stringify(registry.signedExtensions)
                    || Number(payload.mode) !== (metadataHash ? 1 : 0) || (payload.metadataHash ?? null) !== metadataHash
                    || !matchesOptions(registry, payload, options ? {options} : plan)) throw new Error(REVIEW_CHANGED);
                const { height, death } = await revalidate(payload);
                const limit = wait && await wait.open({ death, height, nonce: replacing ? null : String(plan?.currentNonce ?? payload.nonce) });
                const era = registry.createType('ExtrinsicEra', payload.era).asMortalEra;
                approved = freezeReview({ ...prepared.model, payload, metadataFingerprint: runtime, replaces:replacing?.row.txHash,
                    nonce: BigInt(payload.nonce).toString(), era: payload.era, validUntil: String(era.death(Number(BigInt(payload.blockNumber)))),
                    tip: BigInt(payload.tip).toString() });
                if (!wait) return approveAndSign(payload, { signal: controller.signal, deadline });
                return wait.backstop(approveAndSign(payload, { signal: controller.signal, limit, feeUnknown }));
            }
        };
        if (typeof signer.update === 'function') reviewedSigner.update = (id, result) => signer.update(id, result);
        const display = (act, status, events, failure, extra = {}) => {
            const model = buildTxModel(act, status, events, failure, extra), stage = stageOf(status);
            if (!failure && ['inBlock','finalized','unconfirmed','stalled'].includes(stage)) {
                const outcome = reviewedCallOutcome(prepared.model, stage, events, registry);
                if ((prepared.model.proposal || prepared.model.bounty || prepared.model.pure || prepared.model.links || prepared.model.indices || prepared.model.admin || prepared.model.lifecycle || prepared.model.staking || prepared.model.treasury || prepared.model.child) && stage==='finalized' && status.asFinalized) outcome.finalizedHash=String(status.asFinalized);
                Object.assign(model, { execution: outcome, title: outcome.execution === 'approved' ? 'Multisig approval recorded'
                    : outcome.executed ? 'Call dispatch succeeded' : outcome.execution === 'failed' ? 'Call dispatch failed' : 'Execution unverified',
                    body: outcome.execution === 'approved' ? 'The underlying call has not executed. Other signers still need to approve.'
                        : outcome.executed ? 'The chain reported successful dispatch. Finality is shown separately.'
                            : outcome.execution === 'failed' ? 'The call or an inner action failed. Earlier batch actions may have taken effect; inspect the events.'
                                : 'The transaction is included, but the available events do not prove execution.' });
                if (outcome.execution==='queued') {
                    model.title='Motion #'+outcome.motionIndex+' opened';
                    model.body='Awaiting votes. The proposed call has not executed.';
                }
                if (['announced','cancelled'].includes(outcome.execution)) {
                    model.title = outcome.execution === 'announced' ? 'Call announced' : 'Announcement cancelled';
                    model.body = 'The underlying call was not executed.';
                }
                model.text = model.body;
                if (model.outcome) model.outcome.text = outcome.text || null;
                if (outcome.execution === 'failed') {
                    if (prepared.model.collective && outcome.text) model.body=outcome.text;
                    model.stage = 'failed';
                    model.next = [feeText(events), ['stalled','unconfirmed'].includes(stage) ? model.next : ''].filter(Boolean).join(' ');
                    model.stageText = outcome.finalized ? 'Finalized with errors' : 'Included with errors';
                }
                if (!outcome.executed) model.tone = outcome.execution === 'failed' ? 'error' : 'neutral';
            }
            if (extra.blockNumber) model.blockNumber = extra.blockNumber;
            if (stage === 'finalized') model.finalized = true;   // also a failure given as dispatchError, which has no execution
            end = model;
            show(model); onOutcome(model); return model;
        };
        const signingOptions = { ...(options ?? plan?.options), ...(metadataHash ? { mode: 1, metadataHash } : {}) };
        let tx = prepared.tx, txSigner = reviewedSigner;
        if (wait) {
            const signing = tx.signAsync(start.address, { ...signingOptions, ...signAndSendOptions(reviewedSigner, signingOptions.assetId) });
            // The node's reads are bounded as usual, the person by the expiry.
            await within(timeoutMs, Promise.race([wait.ended, signing, wait.ready]));
            const signed = await Promise.race([wait.ended, signing]);
            check(); verifySigned(signed); wait.sending();
            tx = signedCarrier(api, signed); txSigner = {};
        }
        const checked = async signed => {
            try { verifySigned(signed); await revalidate(approved.payload); } catch (e) { wait?.end(e); throw e; }
            onReference({ txHash:signed.hash.toHex(), nonce:approved.nonce, tip:approved.tip,
                block:Number(BigInt(approved.payload.blockNumber)), batches:approved.batches, threshold:approved.threshold });
            check();
        };
        const onStage = (stage, model) => { if (stage === 'waiting' && model?.stage === 'waiting') stop(); };
        // The memory looks and puts in one step, after the checks: when it refuses, nothing was handed over.
        const once = open ? open.attempt({ group, address: start.address, what: { action: 'Call' } }).wrap({ beforeBroadcast: checked, onStage }) : { beforeBroadcast: checked, onStage };
        const hand = handOver({ show: display, beforeBroadcast: async signed => {
            try { await once.beforeBroadcast(signed); } catch (e) { twin = e?.held === true; throw e; }
            wait?.close(); broadcastAttempted = true;
        } });
        // The forms show the returned error alone: one that can still go through keeps the heading of the card.
        run = trackSignedTx({ api, action, button, show: hand.show, onError: (message, model) => { error = notConfirmed(model) ? `Not confirmed. ${message}` : message; },
            onStage: once.onStage });
        run.start();
        deadline = Date.now() + Math.min(timeoutMs, SIGNING_CAP_MS);
        await within(timeoutMs, run.send(tx, start.address, txSigner, { signingOptions, assetId:signingOptions.assetId,
            stillValid: () => { try { check(); return true; } catch { return false; } }, invalidReason: () => REVIEW_CHANGED,
            beforeBroadcast: hand.beforeBroadcast }));
        if (wait && error && !broadcastAttempted) error = wait.text(error);
        return { review: approved, error, end: twin ? TWIN : end };
    } catch (failure) {
        if (wait && !broadcastAttempted) failure = Object.assign(new Error(wait.text(failure.message, run && failure.cause === 'deadline' ? 'silent' : failure.cause)), { preflight: true });
        else if (run && !broadcastAttempted && expiredText && failure.cause === 'deadline') failure = new Error(expiredText);
        // A time limit before the hand over, also before the tracker exists: nothing was sent, and `live` keeps a late answer from sending.
        else if (!broadcastAttempted && failure.cause === 'deadline') failure = Object.assign(new Error(NO_ANSWER_TEXT), { preflight: true });
        error = failure.message;
        if (broadcastAttempted) run?.stopWaiting();
        else if (run) run.buildFailed(failure);
        // It ended before the tracker: nothing was sent.
        else end = endedEarly(failure);
        return { review: approved, error, end };
    } finally {
        wait?.close(); stop(); api?.off?.('disconnected', connectionChanged); signal?.removeEventListener('abort', stop);
    }
}
