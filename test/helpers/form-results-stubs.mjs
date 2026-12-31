// What a view asks its chain module for, answered by globalThis.__forms. Used by the loader of the tests.
export const STUBS = {
    'reviewed-call-submit.js': ['submitReviewedCall'], 'call-review-view.js': ['confirmCallReview'],
    'account-indices.js': ['indexInfo', 'indexPage', 'prepareIndex', 'verifyIndex'], 'asset-actions.js': ['assetAction', 'assetState'],
    'asset-admin.js': ['prepareAdmin', 'verifyAdmin'], 'asset-lifecycle.js': ['prepareLifecycle', 'verifyLifecycle'],
    'bounty.js': ['bountyAction', 'bountyChoices', 'bountyDetail', 'verifyBounty'],
    'child-bounty.js': ['childPage', 'childAction', 'childChoices', 'verifyChild'], 'collective-proposal.js': ['collectiveProposal'],
    'identity-editor.js': ['readIdentity', 'encodeIdentity', 'prepareJudgement'], 'identity-links.js': ['accountLinks', 'prepareLinks', 'verifyLinks'],
    'public-proposal.js': ['publicProposal', 'finalizedProposal'], 'pure-proxy.js': ['preparePure', 'pureDefinition', 'verifyPure'],
    'recovery-attempt.js': ['readAttempt', 'prepareAttempt', 'verifyAttempt'], 'recovery-config.js': ['readRecovery', 'prepareRecovery', 'verifyRecovery'],
    'staking-maintenance.js': ['prepareStaking', 'verifyStaking'], 'treasury-maintenance.js': ['maintenanceMotion', 'verifyMaintenance']
};
export const stubSource = (real, names) => `export * from ${JSON.stringify(real)};\n`
    + names.map((n) => `export const ${n} = (...args) => globalThis.__forms.${n}(...args);`).join('\n');
