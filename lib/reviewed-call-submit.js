import { signingPlan, matchesOptions } from './signing-options.js';
import { u8aToHex } from '@polkadot/util';
import { prepareCallReview, publicAccount, runtimeReviewKey, freezeReview, REVIEW_CHANGED, reviewedCallOutcome } from './call-review.js';
import { trackSignedTx } from './tx-submit.js';
import { buildTxModel, stageOf } from './tx-status.js';
import { phoneReviewHash, signReviewedPayload, normaliseSignature, payloadMessage, signatureFromSignedTransaction } from './walletconnect-signer.js';

const copy = value => JSON.parse(JSON.stringify(value));
function within(ms, promise) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Request timed out. Check its status before trying again.')), ms); })]).finally(() => clearTimeout(timer));
}

// Host contract: revision changes on account/source/draft/origin changes,
// including away and back. error comes from the shared capability session.
// This is the submission service for PAR-05, independent of its future route.
export async function submitReviewedCall({ getContext, callHex, origin = { kind: 'direct' }, signer, confirm,
    show = () => {}, onOutcome = () => {}, button, signal, timeoutMs = 120000 }) {
    const start = getContext(), api = start?.api, registry = api?.registry;
    let live = true, disconnected = false, broadcastAttempted = false, prepared, approved, run, error = null;
    const controller = new AbortController();
    const stop = () => { live = false; controller.abort(); };
    const connectionChanged = () => { disconnected = true; controller.abort(); };
    signal?.addEventListener('abort', stop, { once: true });
    const snapshot = c => JSON.stringify([c?.revision, c?.source, c?.address && publicAccount(c.address), c?.assetId ?? null,
        c?.metadataHash ?? null, c?.signing, c?.callHex ?? callHex, c?.origin ?? origin]);
    let key, runtime, plan;
    function check() {
        const now = getContext();
        if (!live || signal?.aborted || disconnected || now?.error || now?.api !== api || api.registry !== registry || api.isConnected === false
            || snapshot(now) !== key || runtimeReviewKey(api) !== runtime) throw new Error(REVIEW_CHANGED);
    }
    async function revalidate(payload) {
        check();
        const [nonce, header, version] = await Promise.all([api.rpc.system.accountNextIndex(start.address), api.rpc.chain.getHeader(), api.rpc.state.getRuntimeVersion()]);
        check();
        if (BigInt(String(version.specVersion)) !== BigInt(payload.specVersion) || BigInt(String(version.transactionVersion)) !== BigInt(payload.transactionVersion)) throw new Error(REVIEW_CHANGED);
        if (BigInt(String(nonce)) !== BigInt(plan?.currentNonce ?? payload.nonce)) throw new Error('The signer nonce changed. Review again; nothing was sent.');
        const era = registry.createType('ExtrinsicEra', payload.era);
        if (era.isImmortalEra) throw new Error('Use a mortal transaction for this review.');
        const at = Number(BigInt(payload.blockNumber)), height = Number(BigInt(String(header.number)));
        const birth = era.asMortalEra.birth(at), death = era.asMortalEra.death(at);
        if (!Number.isSafeInteger(at) || !Number.isSafeInteger(height) || height < birth || height >= death) throw new Error(REVIEW_CHANGED);
        if (String(await api.rpc.chain.getBlockHash(birth)).toLowerCase() !== payload.blockHash.toLowerCase()) throw new Error(REVIEW_CHANGED);
        await prepared.revalidate(); check();
    }
    function verifySigned(signed) {
        if (!approved) throw new Error('No approved signing payload.');
        return signatureFromSignedTransaction(registry, approved.payload, typeof signed === 'string' ? signed : signed.toHex(), payloadMessage(registry, approved.payload));
    }
    try {
        if (!api || !start.address || start.revision == null || typeof confirm !== 'function') throw new Error('A connected account, session revision and explicit review confirmation are required.');
        if (start.assetId != null) throw new Error('Generic review currently supports PDEX fees only. Select PDEX and review again.');
        if (!signer?.signPayload && !signer?.signRaw) throw new Error('No supported wallet signer.');
        key = snapshot(start); runtime = runtimeReviewKey(api); check();
        api.on('disconnected', connectionChanged);
        const metadataHash = start.metadataHash ?? await within(timeoutMs, phoneReviewHash(signer));
        if (start.signing) plan = await within(timeoutMs, signingPlan(api, start.address, copy(start.signing)));
        check();
        prepared = await within(timeoutMs, prepareCallReview({ api, signer: start.address, callHex, origin, plan })); check();
        let asked = false;
        const reviewedSigner = {
            async signPayload(value) {
                check(); if (asked) throw new Error('This review was already used.'); asked = true;
                const payload = copy(value);
                if (payload.method !== prepared.model.outerHex || publicAccount(payload.address) !== prepared.model.signer
                    || payload.genesisHash !== api.genesisHash.toHex() || BigInt(payload.specVersion) !== BigInt(String(api.runtimeVersion.specVersion))
                    || BigInt(payload.transactionVersion) !== BigInt(String(api.runtimeVersion.transactionVersion))
                    || JSON.stringify(payload.signedExtensions) !== JSON.stringify(registry.signedExtensions)
                    || Number(payload.mode) !== (metadataHash ? 1 : 0) || (payload.metadataHash ?? null) !== metadataHash
                    || !matchesOptions(registry, payload, plan)) throw new Error(REVIEW_CHANGED);
                await revalidate(payload);
                const era = registry.createType('ExtrinsicEra', payload.era).asMortalEra;
                approved = freezeReview({ ...prepared.model, payload, metadataFingerprint: runtime,
                    nonce: BigInt(payload.nonce).toString(), era: payload.era, validUntil: String(era.death(Number(BigInt(payload.blockNumber)))),
                    tip: BigInt(payload.tip).toString() });
                if (await confirm(approved, { signal: controller.signal }) !== true) throw new Error('Transaction review cancelled. Nothing was signed.');
                await revalidate(payload);
                const reply = signer.signPayload ? await signReviewedPayload(signer, copy(payload))
                    : await signer.signRaw({ address: payload.address, type: 'payload', data: u8aToHex(registry.createType('ExtrinsicPayload', payload, { version: payload.version }).toU8a({ method: true })) });
                await revalidate(payload);
                const signature = reply?.signedTransaction ? verifySigned(reply.signedTransaction)
                    : normaliseSignature(reply?.signature, { message: payloadMessage(registry, payload), address: payload.address, exact: true });
                return { ...reply, signature };
            }
        };
        if (typeof signer.update === 'function') reviewedSigner.update = (id, result) => signer.update(id, result);
        const action = { key: 'call.reviewed', label: 'Reviewed transaction' };
        const display = (act, status, events, failure, extra = {}) => {
            const model = buildTxModel(act, status, events, failure, extra), stage = stageOf(status);
            if (!failure && ['inBlock','finalized','unconfirmed','stalled'].includes(stage)) {
                const outcome = reviewedCallOutcome(prepared.model, stage, events, registry);
                Object.assign(model, { execution: outcome, title: outcome.execution === 'approved' ? 'Multisig approval recorded'
                    : outcome.executed ? 'Call dispatch succeeded' : outcome.execution === 'failed' ? 'Call dispatch failed' : 'Execution unverified',
                    body: outcome.execution === 'approved' ? 'The underlying call has not executed. Other signers still need to approve.'
                        : outcome.executed ? 'The chain reported successful dispatch. Finality is shown separately.'
                            : outcome.execution === 'failed' ? 'The call or an inner action failed. Earlier batch actions may have taken effect; inspect the events.'
                                : 'The transaction is included, but the available events do not prove execution.' });
                if (['announced','cancelled'].includes(outcome.execution)) {
                    model.title = outcome.execution === 'announced' ? 'Call announced' : 'Announcement cancelled';
                    model.body = 'The underlying call was not executed.';
                }
                model.text = model.body;
                if (model.outcome) model.outcome.text = outcome.text || null;
                if (outcome.execution === 'failed') {
                    model.stage = 'failed';
                    model.stageText = outcome.finalized ? 'Finalized with errors' : 'Included with errors';
                }
                if (!outcome.executed) model.tone = outcome.execution === 'failed' ? 'error' : 'neutral';
            }
            show(model); onOutcome(model); return model;
        };
        run = trackSignedTx({ api, action, button, show: display, onError: message => { error = message; },
            onStage: (stage, model) => { if (stage === 'waiting' && model?.stage === 'waiting') stop(); } });
        run.start();
        const signingOptions = { ...plan?.options, ...(metadataHash ? { mode: 1, metadataHash } : {}) };
        await within(timeoutMs, run.send(prepared.tx, start.address, reviewedSigner, { signingOptions, assetId:signingOptions.assetId,
            stillValid: () => { try { check(); return true; } catch { return false; } }, invalidReason: () => REVIEW_CHANGED,
            beforeBroadcast: async signed => { verifySigned(signed); await revalidate(approved.payload); broadcastAttempted = true; }
        }));
        return { review: approved, error };
    } catch (failure) {
        error = failure.message;
        if (broadcastAttempted) run?.stopWaiting();
        else run?.buildFailed(failure);
        return { review: approved, error };
    } finally {
        stop(); api?.off?.('disconnected', connectionChanged); signal?.removeEventListener('abort', stop);
    }
}
