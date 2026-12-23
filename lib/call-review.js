import { prepareStaking,kickReceipt } from './staking-maintenance.js';
import { childAction,childReceipt } from './child-bounty.js';
import { maintenanceMotion,treasuryReceipt } from './treasury-maintenance.js';
import { prepareLifecycle } from './asset-lifecycle.js';
import { prepareAdmin } from './asset-admin.js';
import { prepareIndex } from './account-indices.js';
import { prepareLinks } from './identity-links.js';
import { preparePure, pureReceipt } from './pure-proxy.js';
import { bountyAction, bountyReceipt } from './bounty.js';
import { collectiveProposal } from './collective-proposal.js';
import { publicProposal } from './public-proposal.js';
import { assetAction, checkAssetDeposit } from './asset-actions.js';
import { reviewFees } from './signing-options.js';
import { blake2AsHex, decodeAddress, encodeAddress } from '@polkadot/util-crypto';
import { estimateBatch, batchItems } from './utility-batches.js';
import { createCapabilitySession, assertCallableTransaction } from './runtime-capabilities.js';
import { decodeMultisigCall, normalizeMultisig, prepareMultisig } from './multisig.js';
import { checkProxyReserve, isProxyMaintenance, prepareMaintenance, prepareProxy, proxyReceipt } from './proxy-review.js';
import { proxyAllows } from './validator-delegate.js';
import { prepareJudgement } from './identity-editor.js';
import { prepareAttempt, asRecovered } from './recovery-attempt.js';
import { prepareRecovery } from './recovery-config.js';
import { callToTree } from './call-tree.js';
import { evaluateEvents } from './tx-status.js';

export const REVIEW_CHANGED = 'This review changed or expired. Review the transaction again; nothing was sent.';
export const publicAccount = value => encodeAddress(decodeAddress(value), 88);
export function freezeReview(value) {
    if (value && typeof value === 'object') { Object.values(value).forEach(freezeReview); Object.freeze(value); }
    return value;
}
export function runtimeReviewKey(api) {
    return JSON.stringify([String(api.genesisHash), String(api.runtimeVersion.specVersion), String(api.runtimeVersion.transactionVersion),
        blake2AsHex(api.runtimeMetadata.toU8a()), api.registry.signedExtensions]);
}
const snake = s => s.replace(/[A-Z]/g, c => '_' + c.toLowerCase());
const decimal = value => { const s = String(value); if (!/^\d+$/.test(s)) throw new Error('Could not verify the fee estimate.'); return s; };
// Metadata describes SCALE, not dispatch authorization. Keep the reviewed
// signed-origin policy; privileged/unverified calls remain encoding-only.
async function inspect(api, call, executionAccount, proxyType, count = { nodes: 0, batches: 0 }, depth = 0) {
    if (++count.nodes > 128 || depth > 16) throw new Error('Call review nesting or item limit exceeded.');
    if (['council', 'technicalCommittee'].includes(call.section) && ['propose', 'close'].includes(call.method)) throw new Error('Governance execution requires its dedicated origin and preimage review.');
    if (call.section === 'preimage') throw new Error('Review preimage state on the Preimages page.');
    if (['proxy', 'multisig'].includes(call.section)) throw new Error('Select a reviewed proxy or multisig origin for this wrapper.');
    if (proxyType) {
        const pallet = api.runtimeMetadata.asLatest.pallets.find(p => p.calls.isSome && p.index.toNumber() === call.callIndex[0]);
        if (!pallet || !proxyAllows(proxyType, pallet.name.toString(), snake(call.method))) throw new Error('This proxy type filters the requested call.');
    }
    await assertCallableTransaction(api, { method: call }, executionAccount);
    if (call.section === 'utility') {
        if (!['batch', 'batchAll', 'forceBatch'].includes(call.method)) throw new Error('This wrapper origin is not supported.');
        count.batches++;
        for (const child of call.args[0]) await inspect(api, child, executionAccount, proxyType, count, depth + 1);
    }
    return count;
}

const incomplete = value => value && typeof value === 'object' && (value.k === 'trunc' || (Array.isArray(value.v) && value.n > value.v.length) || Object.values(value).some(incomplete));

export async function prepareCallReview({ api, signer, callHex, plan, replacement, origin = { kind: 'direct' } }) {
    // A preparation is a read snapshot, not a long-lived connection owner.
    // The submission service owns disconnect monitoring and removes it.
    const view = {};
    for (const name of ['genesisHash', 'runtimeVersion', 'runtimeMetadata', 'isConnected', 'registry'])
        Object.defineProperty(view, name, { get: () => api[name] });
    const gate = createCapabilitySession(); gate.adopt(view);
    if (gate.error()) throw new Error(gate.error());
    const current = gate.signingCheck(), runtime = runtimeReviewKey(api), registry = api.registry;
    const check = () => { if (!current() || api.registry !== registry || runtimeReviewKey(api) !== runtime) throw new Error(REVIEW_CHANGED); };
    const request = JSON.parse(JSON.stringify(origin)), signingAddress = publicAccount(signer);
    if (!['direct', 'proxy', 'multisig', 'recovered'].includes(request.kind)) throw new Error('Unknown execution origin.');
    const specialized={staking:prepareStaking,child:childAction,treasury:maintenanceMotion,lifecycle:prepareLifecycle,admin:prepareAdmin,indices:prepareIndex,links:prepareLinks,pure:preparePure,bounty:bountyAction,collective:collectiveProposal};
    const namedActions=[...Object.keys(specialized),'judgement','recovery','attempt','proposal','asset'].filter(k=>request[k]);
    if (namedActions.length>1) throw new Error('Review one action at a time.');
    const [name]=namedActions;
    const decoded = decodeMultisigCall(api, callHex);
    if (decoded.callHex.length > 131074) throw new Error('Call exceeds the 64 KiB review limit.');
    async function build() {
        check();
        if (specialized[name]) {
            if (request.kind !== 'direct') throw new Error('Use a direct signer for this action.');
            const {tx,model}=await specialized[name](api,signingAddress,request[name]);
            const details={[name]:model};
            if (details.staking?.collective || details.bounty?.collective || details.treasury?.collective) details.collective=model.collective;
            check();
            if (model.hexOuter!==decoded.callHex) throw new Error(REVIEW_CHANGED);
            const call=callToTree(decoded.call,{limits:{depth:40,nodes:4096,text:262146,items:128}});
            if (incomplete(call)) throw new Error('Call exceeds the complete review limits.');
            return {tx,model:{kind:'direct',signer:signingAddress,executionAccount:details.pure?.definition?.pure || signingAddress,runtime,
                callHex:decoded.callHex,callHash:decoded.callHash,outerHex:model.hexOuter,
                call,fee:model.fee,feeAsset:'PDEX',...details,
                intent:'execute',authority:signingAddress,batches:0}};
        }
        if (request.judgement) {
            if (request.kind !== 'direct') throw new Error('Use the direct account for registrar actions.');
            const {tx,model:judgement} = await prepareJudgement(api,signingAddress,request.judgement);
            check();
            if (judgement.hex !== decoded.callHex) throw new Error(REVIEW_CHANGED);
            return {tx,model:{kind:'direct',signer:signingAddress,executionAccount:signingAddress,runtime,
                callHex:decoded.callHex,callHash:decoded.callHash,outerHex:judgement.hex,
                call:callToTree(decoded.call),fee:judgement.fee,feeAsset:'PDEX',judgement,
                intent:'execute',authority:signingAddress,batches:0}};
        }
        // The dedicated form must reproduce the entire direct call. Keep
        // unreviewed recovery calls and nested wrappers encoding-only.
        if (request.attempt) {
            if (request.kind!=='direct') throw new Error('Use a direct account for recovery.');
            const {tx,model:attempt}=await prepareAttempt(api,signingAddress,request.attempt);
            check();
            if (attempt.hex!==decoded.callHex) throw new Error(REVIEW_CHANGED);
            return {tx,model:{kind:'direct',signer:signingAddress,executionAccount:signingAddress,runtime,
                callHex:decoded.callHex,callHash:decoded.callHash,outerHex:attempt.hex,
                call:callToTree(decoded.call),fee:attempt.fee,feeAsset:'PDEX',attempt,
                intent:'execute',authority:signingAddress,batches:0}};
        }
        if (request.recovery) {
            if (request.kind !== 'direct') throw new Error('Use the direct account for recovery.');
            const {tx,model:recovery} = await prepareRecovery(api,signingAddress,request.recovery);
            check();
            if (recovery.hex !== decoded.callHex) throw new Error(REVIEW_CHANGED);
            return {tx,model:{kind:'direct',signer:signingAddress,executionAccount:signingAddress,runtime,
                callHex:decoded.callHex,callHash:decoded.callHash,outerHex:recovery.hex,
                call:callToTree(decoded.call),fee:recovery.fee,feeAsset:'PDEX',recovery,
                intent:'execute',authority:signingAddress,batches:0}};
        }
        let tx, proxy, executionAccount = signingAddress, prepared = null;
        if (request.kind === 'proxy') {
            executionAccount = publicAccount(request.real);
            ({ tx, proxy } = await prepareProxy(api, signingAddress, executionAccount, request, decoded));
        } else if (request.kind === 'multisig') executionAccount = normalizeMultisig(request.multisig).address;
        if (request.kind==='recovered') {
            const recovered=await asRecovered(api,signingAddress,request.lost,decoded.call);
            executionAccount=recovered.address;
            tx=recovered.tx;
        }
        let proposal;
        if (request.proposal) {
            if (request.kind!=='direct') throw new Error('Use the proposer account.');
            const built=await publicProposal(api,signingAddress,request.proposal);
            if (built.tx.method.toHex()!==decoded.callHex) throw new Error(REVIEW_CHANGED);
            proposal=built.model;
        }
        let asset;
        if (request.asset) {
            if (proxy && (proxy.type !== 'Any' || proxy.action !== 'immediate')) throw new Error('Choose an immediate Any proxy for asset actions.');
            const built = await assetAction(api, executionAccount, request.asset);
            if (built.tx.method.toHex() !== decoded.callHex) throw new Error(REVIEW_CHANGED);
            asset = built.model;
        }
        let maintenance;
        if (isProxyMaintenance(decoded.call)) {
            if (request.kind !== 'direct') throw new Error('Use the direct account for proxy maintenance.');
            await assertCallableTransaction(api, {method:decoded.call}, signingAddress);
            maintenance = await prepareMaintenance(api, signingAddress, decoded.call);
        }
        // Withdrawal and veto only consume a hash, even if execution authority was revoked.
        const { batches } = proposal || asset || maintenance || ['remove','reject'].includes(proxy?.action) ? {batches:0}
            : await inspect(api, decoded.call, executionAccount, proxy?.type);
        if (request.kind === 'multisig') {
            if (request.mode === 'cancel') throw new Error('Use the pending multisig cancellation review.');
            prepared = await prepareMultisig({ api, multisig: request.multisig, signer: signingAddress, callHex: decoded.callHex, mode: request.mode || 'initiate' });
            tx = prepared.tx;
        } else if (!tx) tx = api.tx(decoded.call);
        const info = await tx.paymentInfo(signingAddress, replacement ?? plan?.options);
        const fee = decimal(info?.partialFee);
        const costs = plan ? await reviewFees(api, tx, signingAddress, plan, fee, prepared?.deposit || '0') : null;
        const totalFee = costs?.quote ? '0' : costs?.total ?? (BigInt(fee) + BigInt(decimal(replacement?.tip ?? 0)));
        if (asset) await checkAssetDeposit(api, asset, signingAddress, totalFee);
        await checkProxyReserve(api, signingAddress, proxy || maintenance, totalFee);
        const batch = batches ? await estimateBatch(api, decoded.call, executionAccount, info, check) : null;
        check();
        const tree = callToTree(decoded.call, { limits: { depth: 40, nodes: 4096, text: 262146, items: 128 } });
        if (incomplete(tree) || incomplete(proposal?.call)) throw new Error('Call exceeds the complete review limits. Use a smaller call.');
        return { tx, model: { kind: request.kind, signer: signingAddress, executionAccount, runtime,
            callHex: decoded.callHex, callHash: decoded.callHash, outerHex: tx.method.toHex(),
            call: tree, batch, proxy, maintenance, proposal, asset,
            fee, feeAsset: 'PDEX', ...costs, deposit: prepared?.deposit || '0',
            depositNote: 'The shown deposit is the signer’s multisig approval deposit. Additional call deposits, holds or locks are not estimated; check the call requirements.',
            requirements: 'Signed origin from the execution account; collective calls also require current membership. Runtime dispatch rules still apply.',
            intent: prepared?.kind || 'execute', threshold: prepared?.multisig.threshold || null,
            authority: prepared?.fingerprint || (request.kind === 'proxy' ? JSON.stringify([executionAccount, request.type, signingAddress]) : signingAddress), batches } };
    }
    const first = await build(), fingerprint = JSON.stringify(first.model);
    freezeReview(first.model);
    return { ...first, async revalidate() {
        check(); if (first.tx.method.toHex() !== first.model.outerHex) throw new Error(REVIEW_CHANGED);
        const next = await build(); if (JSON.stringify(next.model) !== fingerprint) throw new Error(REVIEW_CHANGED);
        return true;
    } };
}

// Events must be scoped to this extrinsic (trackSignedTx supplies that scope).
// Dispatch evidence and finality are independent; missing evidence stays unknown.
export function reviewedCallOutcome(model, stage, events, registry) {
    const inBlock = ['inBlock', 'finalized', 'unconfirmed', 'stalled'].includes(stage);
    const list = inBlock && Array.isArray(events) ? events.map(r => r.event).filter(Boolean) : [];
    const named = (s, m) => list.filter(e => String(e.section) === s && String(e.method) === m);
    const outer = named('system', 'ExtrinsicSuccess').length === 1;
    const result = { included: inBlock, finalized: stage === 'finalized', outer: outer ? 'success' : named('system','ExtrinsicFailed').length ? 'failed' : 'unverified', execution: 'unverified', executed: false };
    const detail = model.batch && inBlock ? batchItems(model.batch, list, registry) : null;
    if (detail?.items.length) result.items = detail.items;
    const outcome = evaluateEvents(inBlock ? events : [], registry);
    if (!outcome.ok || detail?.failed) return { ...result, execution: 'failed', errorKey: outcome.key, text: model.collective && outcome.text ? outcome.text : 'The call or an inner action failed. Earlier batch actions may have taken effect; inspect the events.' };
    if (!outer) return result;
    if (model.proposal?.action==='propose') {
        const proposed=named('democracy','Proposed');
        if (proposed.length!==1 || String(proposed[0].data[1])!==model.proposal.deposit) return result;
        result.proposalIndex=String(proposed[0].data[0]);
    }
    const dispatchOk = e => Array.from(e.data || []).some(r => r?.isErr === false);
    if (model.collective) {
        const {body,action,threshold,hash,signer,owner}=model.collective;
        if (action==='propose' && threshold>1) {
            const queued=named(body,'Proposed');
            if (queued.length!==1) return result;
            const [who,index,id,votes]=queued[0].data;
            if (publicAccount(who)!==signer || String(id)!==hash || Number(votes)!==threshold) return result;
            return {...result,execution:'queued',motionIndex:String(index)};
        }
        if (action==='release') {
            const receipts=named(body,'ProposalCostReleased');
            if (receipts.length!==1 || String(receipts[0].data[0])!==hash || publicAccount(receipts[0].data[1])!==owner) return result;
        } else if (action==='changeKey') {
            if (named('technicalMembership','KeyChanged').length!==1) return result;
        } else {
            const receipts=named(body,action==='execute'?'MemberExecuted':'Executed');
            if (receipts.length!==1 || String(receipts[0].data[0])!==hash || !dispatchOk(receipts[0])) return result;
        }
    }
    if (model.pure) {
        const receipt=pureReceipt(model.pure,named);
        if (!receipt) return result;
        Object.assign(result,receipt);
    }
    if (model.child) {
        if (!childReceipt(model.child,named)) return result;
        const fee=named('transactionPayment','TransactionFeePaid').find(e=>publicAccount(e.data[0])===model.child.signer);
        if(fee)result.childFee=String(fee.data[1]);
    }
    if (model.staking?.action==='kick'&&!kickReceipt(model.staking,named('staking','Kicked')))return result;
    if (model.treasury) {
        const receipt=treasuryReceipt(model.treasury,named);
        if(!receipt)return result;
        Object.assign(result,receipt);
    }
    if (model.bounty) {
        const receipt=bountyReceipt(model.bounty,named);
        if (!receipt) return result;
        Object.assign(result,receipt);
    }
    if (model.kind === 'multisig' && model.threshold > 1) {
        const executions = named('multisig', 'MultisigExecuted');
        if (!executions.length && (named('multisig','NewMultisig').length || named('multisig','MultisigApproval').length)) return { ...result, execution: 'approved' };
        if (executions.length !== 1 || !dispatchOk(executions[0])) return result;
    }
    if (model.kind === 'proxy') {
        const receipt = proxyReceipt(model.proxy, named);
        if (receipt) return { ...result, execution: receipt };
        const executions = named('proxy', 'ProxyExecuted');
        if (executions.length !== 1 || !dispatchOk(executions[0])) return result;
    }
    if (detail && !detail.complete) return result;
    if (named('utility', 'BatchCompleted').length !== model.batches) return result;
    return { ...result, execution: 'executed', executed: true };
}
