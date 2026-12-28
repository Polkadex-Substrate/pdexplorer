import {localize,language} from './parity-language.js';
import { assetAmount } from './asset-directory.js';
import { batchMode } from './utility-batches.js';
import { recoveryLabels } from './recovery-attempt.js';
import { formatPlanck } from './tx-status.js';
import { aboutTime } from './offline-signing.js';

let nextId = 0;
const activeReviews = new WeakMap();
// Inline, keyboard-accessible review. The future workspace owns the route,
// supplies the root and aborts it when its account/draft/connection changes.
export function confirmCallReview(root, review, { signal,offline=false,limit,feeUnknown=false } = {}) {
    if (signal?.aborted) return Promise.resolve(false);
    activeReviews.get(root)?.();
    const doc = root.ownerDocument, win = doc.defaultView, previous = doc.activeElement;
    const t=localize(doc),spoken=language(doc);
    // Text without a translation stays English, so the form is English and
    // each translated piece carries its own language.
    const mark=(el,source)=>{if(t(source)!==source)el.lang=spoken;return el;};
    const events = new win.AbortController();
    const make = (tag, text, cls) => { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; if (cls) el.className = cls; return el; };
    const form = make('form', undefined, 'call-review');
    const heading = make('h2', t('Review transaction')); mark(heading,'Review transaction'); heading.id = 'call-review-' + (++nextId); heading.tabIndex = -1;
    form.lang='en'; form.setAttribute('aria-labelledby', heading.id); form.append(heading);
    const list = make('dl'); form.append(list);
    const row = (label, value) => list.append(mark(make('dt', t(label)), label), make('dd', String(value)));
    row('Origin', review.kind); row('Signer and fee payer', review.signer); row('Execution account', review.executionAccount);
    if (review.replaces) {
        row('Replaces pending transaction', review.replaces);
        form.append(make('p','Same nonce, higher tip. Only one transaction can use this nonce.'));
    }
    row('Estimated network fee', formatPlanck(review.fee, 12, 12) + ' PDEX');
    if (review.staking) {
        const m=review.staking;
        if(m.slash){
            row('Cancel deferred slash','Era '+m.slash.era+' · index '+m.slash.index);
            row('Validator',m.slash.validator);
            row('Validator amount',formatPlanck(m.slash.own,12,12)+' PDEX');
            row('Other accounts',m.slash.others.length);
            form.append(make('p','Recheck this index before voting. Earlier cancellations can shift the queue.'));
        }else{
            row('Stash',m.stash);
            if(m.controller)row('Current controller',m.controller);
            if(m.target)row('Remove nomination from',m.target);
            if(m.total)row('Bonded',formatPlanck(m.total,12,12)+' PDEX');
            if(m.lock)row('Legacy lock',formatPlanck(m.lock,12,12)+' PDEX');
            if(m.action==='forceApplyMinCommission')row('Commission',Number(m.commission)/1e7+'% to '+Number(m.minimum)/1e7+'%');
            if(m.action==='chillOther')row('Minimum bond',formatPlanck(m.minimum,12,12)+' PDEX');
            row('New deposit','None');
            const note={kick:'Effective next era. The nominator can nominate again unless blocked.',
                setController:'The stash takes control of this stake.',updatePayee:'Rewards continue to go to the current controller address.',
                migrateCurrency:'Converts a lock to a hold. Unavailable funds can reduce your stake.',
                purgeKeys:'Register new session keys before validating again.',reapStash:'Removes staking records and the lock.',
                chillOther:'Stops this account from validating or nominating.'}[m.action];
            if(note)form.append(make('p',note));
        }
    }
    if (review.indices) {
        const {action,before,after,destinationIndex}=review.indices;
        row('Index','#'+before.index+' · '+before.encoded);
        row('Owner now',before.owner||'Unassigned');
        if(destinationIndex!=null)row('Recipient index','#'+destinationIndex);
        row('Owner after',after.owner||'Unassigned');
        row('Reserved now',formatPlanck(before.amount,12,12)+' PDEX');
        row('Reserved after',formatPlanck(after.amount,12,12)+' PDEX');
        if(action==='transfer')row('Deposit','Moves to the recipient');
        if(action==='freeze')row('Permanent','This index can never be transferred or released.');
    }
    if (review.links) {
        const l=review.links;
        row('Action',{add:'Add sub-account',rename:'Rename sub-account',replace:'Replace sub-account',remove:'Remove sub-account',
            quit:'Leave parent account',accept:'Accept username',primary:'Make primary',unbind:'Start unbinding',removeName:'Remove username'}[l.action]);
        if (l.username) {
            row('Username',l.username.name);
            if(l.username.owner)row('Owner',l.username.owner);
            if(l.username.authority)row('Suffix authority',l.username.authority);
            if(l.username.deposit!=='0')row('Authority deposit',formatPlanck(l.username.deposit,12,12)+' PDEX');
            if(l.username.until!=null)row('Removal from block',l.username.until);
        } else {
            row('Parent',l.owner);
            if(l.sub)row('Sub-account',l.sub);
            if(l.target&&l.target!==l.sub)row('New account',l.target);
            if(l.label)row('Label',l.label);
            row('Reserved now',formatPlanck(l.before,12,12)+' PDEX');
            row('Reserved after',formatPlanck(l.after,12,12)+' PDEX');
            if(l.paidTo)row('Deposit paid to',l.paidTo);
        }
    }
    if (review.pure) {
        const p=review.pure,d=p.definition;
        row('Action',d?'Retire pure proxy':'Create pure proxy');
        if (d) {
            row('Spawner and deposit recipient',d.spawner);
            row('Created at',d.height+' · extrinsic '+d.extIndex);
            row('Balance','0 PDEX');
            row('Asset accounts','None across '+p.counts[0]+' assets and '+p.counts[1]+' LP tokens');
            for (const [who,type,delay] of p.delegates) row('Remove delegate',who+' · '+type+' · delay '+delay);
        } else {
            row('Authority','Any · immediate');
            row('Creation index',p.index);
        }
        row(d?'Deposit to release':'Deposit to reserve',formatPlanck(p.deposit,12,12)+' PDEX');
    }
    if (review.child) {
        const m=review.child;
        const amount=v=>formatPlanck(v,12,12)+' PDEX';
        row('Parent / child','#'+m.parent.id+' / #'+m.id);
        row('Parent balance',amount(m.parent.funds));
        row('Child value',amount(m.value??m.item.value));
        row('Description',m.description??m.item.description);
        if(m.item?.curator)row('Curator',m.item.curator);
        if(m.item?.beneficiary)row('Beneficiary',m.item.beneficiary);
        if(m.target)row(m.action==='award'?'Beneficiary':'Proposed curator',m.target);
        row('Curator fee',amount(m.curatorFee));
        if(m.reserve!=='0')row('New deposit',amount(m.reserve));
        if(m.release!=null)row('Deposit to release',amount(m.release));
        if(m.slash!=null)row('Deposit to slash',amount(m.slash));
        if(m.payout)row('Beneficiary payout',amount(m.payout));
        if(m.returned)row('Return to parent',amount(m.returned));
    }
    if (review.bounty) {
        const b=review.bounty;
        const label=b.item?'Bounty #'+b.item.id:'New bounty';
        row(label,formatPlanck(b.item?.value||b.value,12,12)+' PDEX');
        if (b.description) row(b.action==='extend'?'Public update':'Public description',b.description);
        if (b.reserve!=='0') row('New reserve',formatPlanck(b.reserve,12,12)+' PDEX');
        if (b.newBond) {
            row('Proposer',b.item.proposer);
            row('Updated bond',formatPlanck(b.newBond,12,12)+' PDEX');
        }
        if (b.target) row(b.action==='award'?'Beneficiary':'Curator',b.target);
        if (b.curatorFee) row('Curator fee',formatPlanck(b.curatorFee,12,12)+' PDEX');
        if (b.item?.beneficiary) row('Beneficiary',b.item.beneficiary);
        if (b.warning) form.append(make('p',b.warning,'ui-caption'));
    }
    if (review.treasury) {
        const t=review.treasury;
        row('Treasury',t.action==='spendLocal'?'Approve a local spend':t.action==='removeApproval'?'Remove local approval':'Void spend');
        if(t.id!=null)row('Record',(t.action==='voidSpend'?'Spend #':'Local proposal #')+t.id);
        row('Beneficiary',t.beneficiary);
        row('Amount',formatPlanck(t.amount,12,12)+' PDEX');
        if(t.status)row('Payment',t.status+' · Expires at block '+t.expireAt);
    }
    if (review.collective) {
        const m=review.collective;
        row('Body',m.body==='council'?'Council':'Technical Committee');
        if (m.action==='release') {
            row('Proposal',m.hash);
            row('Release to',m.owner);
            row('Refund',formatPlanck(m.refund,12,12)+' PDEX');
        } else if (m.action==='changeKey') {
            row('New member key',m.who);
            form.append(make('p','This transfers your committee seat to the new key.','ui-caption'));
        } else {
            row('Dispatch origin',m.action==='execute'?'Individual member':m.threshold+' of '+m.members.length+' members');
            row('Call length',m.length+' bytes');
            row('Weight estimate',m.weight.refTime+' ref time · '+m.weight.proofSize+' proof bytes');
            row('Motion hold',formatPlanck(m.hold,12,12)+' PDEX');
            form.append(make('p',m.threshold>1?'Opens a vote. You still need to vote.':'Dispatches immediately. The call can fail.','ui-caption'));
        }
    }
    if (review.judgement) {
        const {action,registrar,subject,display,deposit}=review.judgement;
        row('Action',{request:'Request judgement',cancel:'Cancel request',fee:'Change fee',account:'Transfer registrar role',
            fields:'Change fields',judge:'Provide judgement'}[action]);
        row('Registrar '+registrar.index,registrar.account);
        row('Registrar fee',formatPlanck(registrar.fee,12,12)+' PDEX');
        if (action==='judge'||action==='account') row('Target account',subject);
        if (action==='judge') {
            row('Display name',display||'None');
            const details=make('details');
            details.dataset.reviewedIdentity='';
            details.append(make('summary','Registered identity'),make('pre',JSON.stringify(review.judgement.target,null,2)));
            form.append(details);
        }
        if (action==='request') row('New reserve',formatPlanck(deposit,12,12)+' PDEX');
        if (action==='cancel') row('Reserve to release',formatPlanck(registrar.paid,12,12)+' PDEX');
    }
    if (review.attempt) {
        const a=review.attempt;
        row('Recovery action',recoveryLabels[a.action]);
        row('Account to recover',a.lost);row('Rescuer',a.rescuer);
        if (a.threshold) row('Guardian approvals',a.vouches.length+' of '+a.threshold);
        if (a.eligible!=null) row('Earliest claim',a.eligible);
        if (a.created!==null || a.action==='initiate') row('Deposit paid to recovered account on close',formatPlanck(a.deposit,12,12)+' PDEX');
        const notice={initiate:'This reserves the deposit from your balance.',vouch:'Only approve a rescuer you trust to control the account.',
            claim:'Claiming gives you control of the account.',close:'Closing does not revoke existing access.',
            cancel:a.created!==null?'An open attempt may let you claim again.':'You will lose access to this account.'};
        form.append(make('p',notice[a.action],'ui-caption'));
    }
    if (review.recovery) {
        const {before,after,names,action}=review.recovery;
        const config=after || before;
        row('Recovery', {create:'Set up guardians',remove:'Remove recovery',adjust:'Recalculate deposit'}[action]);
        row('Approvals', config.threshold+' of '+config.friends.length);
        row('Delay', config.delayPeriod+' blocks');
        config.friends.forEach((address,i)=>row('Guardian '+(i+1),names[i]+' - '+address));
        row('Reserved now',formatPlanck(before?.deposit || '0',12,12)+' PDEX');
        row('Reserved after',formatPlanck(after?.deposit || '0',12,12)+' PDEX');
        form.append(make('p',action==='remove' ? 'Removing guardians leaves existing recovered access in place.' :
            'After the delay, a rescuer with enough guardian approvals can control your account.', 'ui-caption'));
    }
    if (review.proposal) {
        const p=review.proposal;
        if (p.action==='propose') {
            row('Proposal deposit',formatPlanck(p.deposit,12,12)+' PDEX');
            row('Proposed call',p.representation+' · '+p.hash);
            const details=make('details');
            details.append(make('summary','Proposed call and exact bytes'),make('pre',JSON.stringify(p.call,null,2)+'\n'+p.hex));
            form.append(details,make('p','This queues a public proposal. It does not execute the proposed call.','ui-caption'));
        } else {
            row(p.action==='clearFinished'?'Finished referendum':'Public proposal','#'+p.index);
            row('Current metadata',p.prior || 'None');row('New metadata',p.hash || 'Remove');
        }
    }
    if (review.lifecycle) {
        const m=review.lifecycle;
        row(m.pallet==='assets'?'Asset':'LP token','#'+m.id);
        row('Required role',m.role==='signed'?'Any signed account':m.role);
        row('Status',m.status);
        if(m.target){
            row('Account',m.target);
            row('Account status',m.account+' to '+m.accountAfter);
        }
        if(m.statusAfter)row('Status after',m.statusAfter);
        if(m.minimumAfter!=null)row('Minimum (raw units)',m.minimum+' to '+m.minimumAfter);
        if(m.accounts!=null)row('Remaining',m.accounts+' accounts · '+m.approvals+' approvals');
        if(m.counter)row('Remove up to',Math.min(m.limit,m[m.counter])+' '+m.counter);
        if(m.supply!=null)row('Supply at risk',m.supply+' raw');
        if(m.release!=null){
            row('Owner',m.owner);
            row('Deposit returned to owner',formatPlanck(m.release,12,12)+' PDEX');
        }
    }
    if (review.admin) {
        const a=review.admin;
        const pdex=n=>formatPlanck(n,12,12)+' PDEX';
        row(a.pallet==='assets'?'Asset':'LP token','#'+a.id);
        if(a.minimum)row('Minimum balance',a.minimum+' raw');
        if(a.team)for(const [k,v] of Object.entries(a.team))row(k[0].toUpperCase()+k.slice(1)+' after',v);
        if(a.moved)row('Deposit to new owner',pdex(a.moved));
        if(a.reserve!=='0')row('Deposit to reserve',pdex(a.reserve));
        if(a.release!=='0')row('Deposit to release',pdex(a.release));
        if(a.updated){
            row('Name',a.name);row('Symbol',a.symbol);row('Decimals',a.updated.decimals);
            row('Metadata deposit',pdex(a.updated.deposit));
        }
        if(a.action==='clearMetadata')row('Remove','Name, symbol and decimals');
        if(a.target){
            const burn=a.action==='burn';
            row(burn?'Debit account':'Beneficiary',a.target);
            row(burn?'Burn':'Mint',assetAmount(a.amount,a.decimals));
            row('Supply after',assetAmount(a.supplyAfter,a.decimals));
            row('Balance after',assetAmount(a.balanceAfter,a.decimals));
        }
    }
    if (review.asset) {
        const a=review.asset;
        const units=n=>assetAmount(n,a.decimals)+(a.decimals===null?'':' ('+n+' raw)');
        row(a.pallet==='assets'?'Asset':'LP token','#'+a.id);
        row('Action',a.action);
        if (a.owner!==a.actor) row('Owner',a.owner);
        if (a.recipient) row('Recipient',a.recipient);
        if (a.amount!=='0') row(a.action==='transferAll'?'Estimated amount':'Amount',units(a.amount));
        if (a.action==='transferAll') row('At execution','All available funds, including new deposits'+(a.keep?' above the minimum.':'.'));
        if (a.delegate) {
            row('Delegate',a.delegate);
            row('Allowance',units(a.allowance)+' → '+units(a.nextAllowance));
        }
        if (a.reserve!=='0') row('Execution account reserve',formatPlanck(a.reserve,12,12)+' PDEX');
        if (a.release!=='0') row('Deposit returned to '+(a.depositor || a.owner),formatPlanck(a.release,12,12)+' PDEX');
    }
    const { proxy, maintenance } = review;
    if (proxy) {
        row('Proxy action', { immediate:'Execute now', announce:'Announce only', execute:'Execute announced call',
            remove:'Withdraw announcement', reject:'Reject announcement' }[proxy.action]);
        row('Delegate', proxy.delegate);
        if (proxy.type) row('Proxy type', proxy.type);
        if (proxy.delay) row('Delay', proxy.delay + ' blocks');
        if (proxy.eligible) row('Eligible from block', proxy.eligible);
        row('Call hash', proxy.callHash);
    }
    if (maintenance) {
        row('Action', maintenance.action === 'removeProxies' ? 'Remove all proxies' : 'Adjust deposits');
        row('Proxies', maintenance.count);
        for (const [delegate,type,delay] of maintenance.definitions) row(type+' ('+delay+' blocks)', delegate);
    }
    const reserve = proxy || maintenance;
    if (reserve?.reserved !== undefined) {
        row(proxy ? 'Delegate announcement reserve' : 'Current reserve', formatPlanck(reserve.reserved,12,12)+' PDEX');
        row('Estimated reserve after', formatPlanck(reserve.required,12,12)+' PDEX');
    } else if (review.kind === 'multisig') row('Multisig approval deposit', formatPlanck(review.deposit, 12, 12) + ' PDEX');
    row('Tip', formatPlanck(review.tip, 12, 12) + ' PDEX');
    if (review.total && review.tip !== '0') row('Estimated fee with tip', formatPlanck(review.total, 12, 12) + ' PDEX');
    if (review.quote) {
        row('Pay fees in', review.feeAsset);
        row('Estimated debit', review.quote + ' raw units');
        form.append(make('p', 'The rate can change before inclusion. The chain does not cap the conversion price.', 'ui-caption'));
    }
    if (review.currentNonce !== undefined && review.currentNonce !== review.nonce) {
        row('Next nonce', review.currentNonce);
        form.append(make('p','Higher nonce. Earlier transactions must land before this one expires.', 'ui-caption'));
    }
    row('Nonce', review.nonce); row('Era', review.era); row('Valid before block', review.validUntil);
    row('Genesis hash', review.payload.genesisHash); row('Runtime spec', BigInt(review.payload.specVersion).toString());
    row('Transaction version', BigInt(review.payload.transactionVersion).toString());
    row('Metadata fingerprint', review.metadataFingerprint);
    row('Signing metadata hash', review.payload.metadataHash || 'Not requested');
    if (['announce','remove','reject'].includes(proxy?.action)) {
        form.append(make('p', 'This action does not execute the call.', 'ui-caption'));
    } else if (!maintenance && !review.staking && !review.child && !review.lifecycle && !review.admin && !review.indices && !review.links && !review.pure && !review.bounty && !review.collective && !review.asset && !review.proposal && !review.judgement && !review.recovery && !review.attempt) {
        form.append(make('p', review.requirements, 'ui-caption'));
        form.append(make('p', review.kind === 'multisig' ? review.depositNote : 'Additional call deposits, holds or locks are not estimated.', 'ui-caption'));
    }
    if (review.intent === 'approve') form.append(make('p', 'This is an approval. The underlying multisig call will not execute until enough signers approve.', 'ui-caption'));
    if (review.batch) {
        const weight = value => 'Ref time ' + value.refTime + ' · Proof size ' + value.proofSize;
        row('Total transaction weight', weight(review.batch.weight));
        form.append(make('p', batchMode(review.batch.method)));
        const estimates = make('details');
        estimates.append(make('summary', 'Fees and weights by call'),
            make('p', 'Standalone estimates in PDEX. Check the submitted transaction fee above.'));
        function add(group) {
            for (const item of group.children) {
                estimates.append(make('p', item.path + ' · ' + item.name + ' · ' + formatPlanck(item.fee,12,12)
                    + ' PDEX · ' + weight(item.weight)));
                if (item.children) { estimates.append(make('p', batchMode(item.method))); add(item); }
            }
        }
        add(review.batch); form.append(estimates);
    }
    const decoded = make('pre', JSON.stringify(review.call, null, 2)); decoded.setAttribute('aria-label', t('Decoded nested call')); mark(decoded,'Decoded nested call'); form.append(decoded);
    for (const [name, title, bytes] of [['inner','Reviewed call bytes',review.callHex],['outer','Submitted wrapper bytes',review.outerHex]]) {
        const label = mark(make('label', t(title), 'ui-field'), title);
        const value = make('textarea', undefined, 'ui-input'); value.readOnly = true; value.rows = 3; value.value = bytes;
        value.setAttribute('data-review-' + name, ''); label.append(value); form.append(label);
    }
    // Offline signing: how long there is, from lib/offline-signing-wait.js.
    if (offline && limit) {
        const time = (limit.cutoff - limit.head) * limit.blockMs;
        form.append(make('p', 'Offline signing must finish before block ' + limit.cutoff + ', in about ' + aboutTime(time)
            + '. The last ' + (limit.death - limit.cutoff) + ' blocks are kept for sending.'));
        if (time < 600000 && !review.replaces) form.append(make('p', 'For more time, cancel and choose a longer lifetime under signing options.'));
        form.append(make('p', 'Keep this tab open and connected. Closing it or losing the connection ends the review.'));
        if (feeUnknown) form.append(make('p', 'The fee could not be estimated. It is checked again before sending.'));
    }
    const ack = make('label', undefined, 'call-review-ack ui-check'), check = make('input'); check.type = 'checkbox';
    const reviewed = 'I reviewed the accounts, call, fee and deposit requirements.';
    mark(ack, reviewed).append(check, doc.createTextNode(t(reviewed)));
    const actions = make('div', undefined, 'call-review-actions'), proceed = offline ? 'Prepare offline request' : 'Approve and open wallet';
    const yes = mark(make('button', t(proceed), 'validate-primary'), proceed), no = mark(make('button', t('Cancel'), 'validate-secondary'), 'Cancel');
    yes.type = 'submit'; yes.disabled = true; yes.dataset.reviewConfirm = '';
    no.type = 'button'; no.dataset.reviewCancel = ''; actions.append(yes, no); form.append(ack, actions);
    let risk;
    if (['purgeKeys','reapStash','migrateCurrency','cancelDeferredSlash'].includes(review.staking?.action)) {
        const label=make('label',undefined,'call-review-ack ui-check');
        risk=make('input');risk.type='checkbox';risk.dataset.stakingAck='';
        label.append(risk,doc.createTextNode({purgeKeys:'I remove my session keys and retire from validation.',
            reapStash:'I remove this stash’s staking records.',migrateCurrency:'I accept a possible reduction in stake.',
            cancelDeferredSlash:'I checked the slash index and will recheck it before the motion executes.'}[review.staking.action]));
        actions.before(label);
    } else if (review.child && (review.child.action==='close'||review.child.slash!=null)) {
        const label=make('label',undefined,'call-review-ack ui-check');
        risk=make('input');risk.type='checkbox';risk.dataset.childAck='';
        label.append(risk,doc.createTextNode(review.child.action==='close'
            ?'I close this bounty and return the balance to its parent.':'I unassign the curator and forfeit their reserved deposit.'));
        actions.before(label);
    } else if (review.lifecycle?.accounts!=null) {
        const label=make('label',undefined,'call-review-ack ui-check');
        risk=make('input');risk.type='checkbox';risk.dataset.lifecycleAck='';
        const text={startDestroy:'Starting destruction is irreversible. All balances and approvals will be removed.',
            destroyAccounts:'I permanently remove these accounts and their balances.',
            destroyApprovals:'I permanently remove these approvals.',finishDestroy:'I permanently remove this asset and its metadata.'};
        label.append(risk,doc.createTextNode(text[review.lifecycle.action]));
        actions.before(label);
    } else if (['burn','transferOwnership'].includes(review.admin?.action)) {
        const label=make('label',undefined,'call-review-ack ui-check');
        risk=make('input');risk.type='checkbox';risk.dataset.assetAck='';
        label.append(risk,doc.createTextNode(review.admin.action==='burn'
            ?'Burning permanently destroys these units. The amount may change if the balance falls below the minimum.'
            :'I give up ownership and transfer the reserved deposit.'));
        actions.before(label);
    } else if (review.indices?.action==='freeze') {
        const label=make('label',undefined,'call-review-ack ui-check');
        risk=make('input');risk.type='checkbox';risk.dataset.indexAck='';
        label.append(risk,doc.createTextNode('I permanently bind this index and forfeit '+formatPlanck(review.indices.before.amount,12,12)+' PDEX.'));
        actions.before(label);
    } else if (maintenance?.action === 'removeProxies' || review.pure?.action==='retire') {
        const label = make('label', undefined, 'call-review-ack ui-check');
        risk = make('input'); risk.type = 'checkbox'; risk.dataset.removeProxiesAck = '';
        label.append(risk, doc.createTextNode('I understand removing every proxy can permanently lock a pure account.'));
        actions.before(label);
    }
    root.replaceChildren(form); heading.focus();
    return new Promise(resolve => {
        let done = false;
        const finish = answer => {
            if (done) return; done = true; events.abort(); signal?.removeEventListener('abort', abort);
            activeReviews.delete(root); root.replaceChildren(); if (previous?.isConnected) previous.focus(); resolve(answer);
        };
        const abort = () => finish(false), on = (el, event, fn) => el.addEventListener(event, fn, { signal: events.signal });
        const ready = () => check.checked && (!risk || risk.checked);
        const toggle = () => { yes.disabled = !ready(); };
        on(check, 'change', toggle);
        if (risk) on(risk, 'change', toggle);
        on(form, 'submit', e => { e.preventDefault(); if (ready()) finish(true); });
        on(no, 'click', abort);
        on(win, 'pagehide', abort);
        on(root, 'keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); } });
        activeReviews.set(root, abort);
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort();
    });
}
