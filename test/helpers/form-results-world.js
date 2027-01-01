// The 15 forms on lib/reviewed-call-submit.js as real view modules, with the submission played by the caller: every press of
// the button gives one try with show(model) and done(result). Used by test/form-results.test.js.
import { buildTxModel } from '../../lib/tx-status.js';
import { mountIndices } from '../../lib/account-indices-view.js';
import { mountAssetActions } from '../../lib/asset-actions-view.js';
import { mountAssetAdmin } from '../../lib/asset-admin-view.js';
import { mountLifecycle } from '../../lib/asset-lifecycle-view.js';
import { mountBounties } from '../../lib/bounty-view.js';
import { mountChildren } from '../../lib/child-bounty-view.js';
import { mountCollectivePanel } from '../../lib/collective-proposal-view.js';
import { mountIdentityEditor } from '../../lib/identity-editor-view.js';
import { mountLinks } from '../../lib/identity-links-view.js';
import { mountProposalPanel } from '../../lib/public-proposal-view.js';
import { mountPure } from '../../lib/pure-proxy-view.js';
import { mountAttempts } from '../../lib/recovery-attempt-view.js';
import { mountRecovery } from '../../lib/recovery-view.js';
import { mountStakingTools } from '../../lib/staking-maintenance-view.js';
import { mountTreasuryMaintenance } from '../../lib/treasury-maintenance-view.js';

export const ADDRESS = 'eskni91Xv3Ps6BkNmJoQnBq3VtJDbnxGT2VRkpUnx5Yp6Va4Z', HASH = '0x' + 'cd'.repeat(32);
const some = (x) => ({ isSome: true, isNone: false, unwrap: () => x });
const registrar = { index: 0, account: ADDRESS, fee: '1', status: 'None', fields: 0 };
const attempt = { lost: ADDRESS, rescuer: ADDRESS, signer: ADDRESS, created: 5, threshold: 0, actions: ['vouch', 'claim'], deposit: '1' };
const JUDGEMENT = { hex: '0x00', registrar }, ATTEMPT = { ...attempt, vouches: [], guardians: [], hex: '0x00' }, RECOVERY = { hex: '0x00', before: null };
const BATCH = { hexOuter: '0x00', hash: HASH, action: 'propose', collective: { hash: HASH }, representation: 'inline' };
// What the review hands to the form before the signature: one model that has the part of every form.
export const REVIEWED = { indices: {}, admin: { pallet: 'assets', id: 7 }, lifecycle: {}, child: {}, staking: { collective: { hash: HASH } },
    treasury: { action: 'spendLocal', collective: { hash: HASH } }, judgement: JUDGEMENT, attempt: ATTEMPT, recovery: RECOVERY };
export const CHAIN = {
    indexInfo: async () => ({ index: 7, encoded: 'F7Hs', owner: null, permanent: false, amount: '0' }), indexPage: async () => ({ rows: [], next: null }),
    prepareIndex: async () => ({ model: BATCH }), verifyIndex: async () => true,
    assetAction: async () => ({ tx: { method: { toHex: () => '0x00' } }, model: {} }), assetState: async () => ({ ownerBalance: '150' }),
    prepareAdmin: async () => ({ model: BATCH }), verifyAdmin: async () => ({ supply: '1', balance: '1' }),
    prepareLifecycle: async () => ({ model: BATCH }), verifyLifecycle: async () => ({ status: 'Live' }),
    bountyDetail: async () => ({ id: 7, description: 'Build a tool', raw: '0x', bond: '1', curatorDeposit: '1', fee: '0', value: '1', status: 'Proposed' }),
    bountyChoices: () => ({ approve: null }), bountyAction: async () => ({ model: BATCH }), verifyBounty: async () => ({ id: 7, after: {} }),
    childPage: async () => ({ parent: { funds: '1', fees: '0' }, rows: [{ id: 2, description: 'Docs', value: '1', funds: '1', fee: '0', deposit: '0', status: 'Added' }], height: 1, limit: 5 }),
    childChoices: () => ['close'], childAction: async () => ({ model: BATCH }), verifyChild: async () => true,
    collectiveProposal: async () => ({ model: BATCH }),
    readIdentity: async () => ({ inputs: { additional: [] }, registrars: [registrar], info: {} }), encodeIdentity: () => ({ deposit: '1' }),
    prepareJudgement: async () => ({ model: JUDGEMENT }),
    accountLinks: async () => ({ registered: true, subs: [], parent: null, held: '0', available: false, pending: [], next: null }),
    prepareLinks: async () => ({ model: BATCH }), verifyLinks: async () => true,
    publicProposal: async () => ({ tx: { method: { toHex: () => '0x00' } }, model: BATCH }), finalizedProposal: async () => ({ index: 3, proposer: ADDRESS, backing: '1' }),
    preparePure: async () => ({ model: BATCH }), pureDefinition: (api, d) => d, verifyPure: async () => ({ pure: ADDRESS }),
    readAttempt: async () => ({ ...attempt, vouches: [], guardians: [] }), prepareAttempt: async () => ({ model: ATTEMPT }), verifyAttempt: async () => true,
    readRecovery: async () => ({ config: null, max: 3, active: [] }), prepareRecovery: async () => ({ model: RECOVERY }), verifyRecovery: async () => true,
    prepareStaking: async () => ({ model: BATCH }), verifyStaking: async () => true,
    maintenanceMotion: async () => ({ model: BATCH }), verifyMaintenance: async () => true,
    confirmCallReview: async () => true
};
const API = { registry: {}, isConnected: true, consts: { indices: { deposit: 1 }, assets: { assetDeposit: '1', removeItemsLimit: 5 }, bounties: { bountyValueMinimum: '1' } },
    query: { council: { members: async () => [] }, identity: {}, assets: { asset: async () => some({ status: 'Live', freezer: ADDRESS, admin: ADDRESS, owner: ADDRESS, accounts: 0, approvals: 0 }) } },
    tx: { recovery: { pokeDeposit() {} } } };
const row = { pallet: 'assets', id: '7', status: 'Live', decimals: 2, name: 'Old', symbol: 'O', team: { owner: ADDRESS, issuer: ADDRESS, admin: ADDRESS, freezer: ADDRESS } };
const open = (x, d = x.q('details')) => { d.open = true; d.dispatchEvent(new x.win.Event('toggle')); };

// status: the line. press: the button that signs. verify: what reads the chain after the end. good and bad: what the form says then.
export const FORMS = [
    { name: 'account index', status: '[data-index-status]', press: '[data-index-review]', verify: 'verifyIndex', good: /^Finalized\. Index verified\.$/, bad: /^Finalized\. Check index ownership again\.$/,
        async mount(x) { mountIndices(x.root, x.signing); open(x); x.q('[data-index-number]').value = '7'; x.q('form').dispatchEvent(new x.win.Event('submit', { cancelable: true })); await x.until(() => !x.q('[data-index-controls]').hidden); } },
    { name: 'asset actions', status: '[data-action-result]', press: '[data-asset-review]', verify: 'assetState', good: /Balance: 1\.5/, bad: /Refresh to check balances\.$/, keeps: true,
        async mount(x) { mountAssetActions(x.root, row, { ...x.signing, multisigs: () => [] }); x.q('details').open = true; } },
    { name: 'asset admin', status: '[data-admin-status]', press: '[data-admin-review]', verify: 'verifyAdmin', good: /^Finalized\. Asset verified\. View updated asset$/, bad: /^Finalized\. Check the asset again\. View updated asset$/, links: ['/assets?id=7'],
        async mount(x) { mountAssetAdmin(x.root, row, x.signing); x.q('details').open = true; } },
    { name: 'asset lifecycle', status: '[data-lifecycle-status]', press: '[data-lifecycle-review]', verify: 'verifyLifecycle', good: /^Finalized\. Live\.$/, bad: /^Finalized\. Refresh to check the asset\.$/,
        async mount(x) { mountLifecycle(x.root, row, x.signing); open(x); await x.until(() => !x.q('[data-lifecycle-controls]').hidden); } },
    { name: 'bounty', status: '[data-bounty-status]', press: '[data-bounty-review]', verify: 'verifyBounty', good: /^Finalized · Balances and bounty status checked\. View bounty #7$/, bad: /^Finalized\. Check the latest bounty and balances\.$/, links: ['/bounties?id=7'],
        async mount(x) { await mountBounties(x.root, { ...x.signing, search: '?id=7' }); await x.until(() => x.q('[data-bounty-action]').value); } },
    { name: 'child bounty', status: '[data-child-status]', press: '[data-child-review]', verify: 'verifyChild', good: /^Finalized\. Parent and child verified\.$/, bad: /^Finalized\. Refresh to verify both bounties\.$/,
        async mount(x) { mountChildren(x.root, 7, x.signing); open(x); await x.until(() => !x.q('[data-child-records]').hidden); } },
    { name: 'collective proposal', status: '[data-motion-status]', press: '[data-motion-review]',
        async mount(x) { mountCollectivePanel(x.root, { ...x.signing, composed: () => '', body: 'council' }); } },
    { name: 'identity editor', status: '[data-judgement-status]', press: '[data-judgement-review]', edit: '[data-judgement-action]', page: true,
        async mount(x) { x.root = x.win.document.getElementById('identity-modal'); x.root.style.display = 'flex'; await mountIdentityEditor(x.root, x.signing); } },
    { name: 'identity links', status: '[data-links-status]', press: '[data-links-review]', verify: 'verifyLinks', good: /^Verified at finality\. Reopen to refresh\.$/, bad: /^No answer$/,
        async mount(x) { mountLinks(x.root, { ...x.signing, current: () => true }); open(x); await x.until(() => !x.q('[data-links-controls]').hidden); } },
    { name: 'public proposal', status: '[data-proposal-result]', press: '[data-proposal-review]', verify: 'finalizedProposal', good: /^Proposer .* · Awaiting selection for a referendum\. Proposal #3 Preimage status Discussion$/, bad: /^Finalized\. Check Democracy to verify the current record\.$/,
        links: ['/democracy/proposal/3', '/preimages?hash=' + HASH, '/democracy/proposal/3#discussion'],
        async mount(x) { mountProposalPanel(x.root, { ...x.signing, composed: () => '' }); x.q('details').open = true; } },
    { name: 'pure proxy', status: '[data-pure-status]', press: '[data-pure-review]', verify: 'verifyPure', good: /^Created and saved\. Copy the definition for backup\.$/, bad: /^Finalized\. Check the proxy records and transaction events\.$/,
        async mount(x) { mountPure(x.root, { ...x.signing, writeText: async () => {}, use() {} }); x.q('details').open = true; } },
    { name: 'recovery attempt', status: '[role=status]', press: '[data-attempt-action]', verify: 'verifyAttempt', good: /^Recovery change verified\. Check again for available actions\.$/, bad: /^Finalized\. Check the attempt again to confirm\.$/,
        async mount(x) { mountAttempts(x.root, x.signing); x.q('details').open = true; x.q('[data-check-attempt]').click(); await x.until(() => x.q('[data-attempt-action]')); } },
    { name: 'recovery', status: '[role=status]', press: '[data-recovery-review]', verify: 'verifyRecovery', good: /^Recovery settings verified\. Refresh to view\.$/, bad: /^Finalized\. Refresh to verify recovery settings\.$/,
        async mount(x) { mountRecovery(x.root, x.signing); open(x); await x.until(() => x.q('[data-recovery-review]')); } },
    { name: 'staking maintenance', status: '[data-stake-status]', press: '[data-stake-review]', edit: '[data-stake-action]', verify: 'verifyStaking', good: /^Staking change verified\.$/, bad: /^Finalized\. Refresh to verify the change\.$/,
        async mount(x) { mountStakingTools(x.root, x.signing); x.q('[data-stake-panel]').open = true; } },
    { name: 'treasury maintenance', status: '[data-treasury-status]', press: '[data-treasury-review]', verify: 'verifyMaintenance', good: /^Local proposal #4 approved\. View Council motion$/, bad: /^Finalized\. Refresh to verify the result\. View Council motion$/, links: ['/council/motion/' + HASH],
        async mount(x) { mountTreasuryMaintenance(x.root, x.signing); x.q('details').open = true; } }
];

// win: an empty page, or the whole index.html for a form with page: true. chain: answers other than CHAIN's.
// open, signer: what getContext and getSigner of the page give out as well. submit: takes the place of the played submission.
export async function mountForm(form, win, chain = {}, { open, signer, submit } = {}) {
    const doc = win.document, tries = [], root = form.page ? null : doc.body.appendChild(doc.createElement('div'));
    const x = { win, root, tries, q: (s) => x.root.querySelector(s), line: () => x.q(form.status),
        signing: { getContext: () => ({ api: API, address: ADDRESS, source: 'extension', revision: 1, ...(open ? { open } : {}) }), getSigner: async () => { if (x.refuse) throw new Error(x.refuse); return signer || { signPayload: async () => { throw new Error('No wallet here.'); } }; }, watch: (f) => { x.changed = f; f(); return () => {}; } },
        async until(what) { for (let i = 0; i < 4000 && !what(); i++) await new Promise((r) => setTimeout(r, 1)); if (!what()) throw new Error(form.name + ': the state was not reached: ' + what + ' line: ' + x.line()?.textContent); },
        async press(selector = form.press) {
            const before = tries.length;
            x.q(selector).disabled = false;
            x.q(selector).click();
            await x.until(() => tries.length > before);
            return tries.at(-1);
        } };
    globalThis.__forms = { ...CHAIN, ...chain, async submitReviewedCall(o) {
        const t = { signal: o.signal }, end = new Promise((r) => { t.end = r; });
        await o.confirm(REVIEWED, {});
        t.show = (m) => o.show(m);
        // As the real one: the last model is shown first, then the promise answers.
        t.done = async (r = { error: null }) => { t.end({ review: null, ...r }); await end; await new Promise((ok) => setTimeout(ok, 0)); };
        tries.push(t);
        return end;
    }, ...(submit ? { submitReviewedCall: submit } : {}) };
    await form.mount(x);
    return x;
}

// ── the moments, as lib/reviewed-call-submit.js gives them ──

const ACTION = { key: 'call.reviewed', label: 'Reviewed transaction' }, EXTRA = { txHash: HASH, sentBlock: 120, address: ADDRESS };
export const WORDS = (m) => [m.stageText, m.title, m.body].filter(Boolean).join(' · ');
const ran = (stage, stageText, execution, over) => ({ stage, stageText, title: 'Call dispatch succeeded', body: 'The chain reported successful dispatch.', tone: 'ok', links: [{ href: '/block/123', label: 'Block #123' }],
    execution: { execution, included: true, finalized: stage === 'finalized', executed: execution === 'success' }, ...over });
export const MOMENTS = [
    ['waiting for the wallet', null, buildTxModel(ACTION, 'signing')],
    ['sent', null, buildTxModel(ACTION, 'broadcast', null, null, EXTRA)],
    ['in a block', null, ran('inBlock', 'In block #123', 'success')],
    ['finalized, not proven', 'note', ran('finalized', 'Finalized in block #123', 'unverified', { tone: 'neutral', title: 'Execution unverified' })],
    ['in a block, not proven', 'note', ran('inBlock', 'In block #123', 'unverified', { tone: 'neutral', title: 'Execution unverified' })],
    ['finality not known', 'note', ran('unconfirmed', 'Included in block #123, finality not yet confirmed', 'success', { tone: 'neutral' })],
    ['approval recorded', 'note', ran('finalized', 'Finalized in block #123', 'approved', { tone: 'neutral', title: 'Multisig approval recorded' })],
    ['call announced', 'note', ran('finalized', 'Finalized in block #123', 'announced', { tone: 'neutral', title: 'Call announced' })],
    ['still waiting for the network', 'note', buildTxModel(ACTION, 'waiting', null, null, EXTRA)],
    ['failed in a block', 'error', ran('failed', 'Finalized with errors', 'failed', { tone: 'error', title: 'Call dispatch failed' })]
];
export const QUEUED = ran('finalized', 'Finalized in block #123', 'queued', { tone: 'neutral', title: 'Motion #3 opened', body: 'Awaiting votes.' });
export const EXECUTED = ran('finalized', 'Finalized in block #123', 'success', { execution: { execution: 'success', included: true, finalized: true, executed: true, localId: '4' } });
const failed = (status, error, extra = EXTRA) => { const end = buildTxModel(ACTION, status, null, error, extra); return { end, error: end.stageText === 'Not confirmed' ? `Not confirmed. ${end.text}` : end.text }; };
export const OPEN_ENDS = ['Dropped', 'Invalid', 'Usurped', 'FinalityTimeout'].map((type) => ['pool.' + type, failed({ type }, null)])
    .concat([['pool.Nonce', failed('failed', new Error('Priority is too low'))], ['net.ConnectionLost', failed('failed', new Error('WebSocket disconnected'))]]);
export const PLAIN_ENDS = [
    ['refused by the node', 'error', failed('failed', new Error('1010: Invalid Transaction: Inability to pay some fees'), {})],
    ['a check that refused', 'error', failed('failed', { preflight: true, message: 'This review changed or expired.' }, {})],
    ['declined in the wallet', 'note', failed('failed', new Error('Cancelled'), {})],
    ['review closed', 'note', failed('failed', new Error('Transaction review cancelled. Nothing was signed.'), {})]
];
export const LINKS = [['/tx/120/' + HASH, 'Look up the transaction'], ['/account/' + ADDRESS, 'Your account']];
