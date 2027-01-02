# Development workflow

Testing and review match the risk of the change. Every change has one of three
levels: MONEY, NORMAL or LIGHT. This applies to all new work from 2026-12-24. A
branch already in review on that date finishes under the old rules.

## The three levels

1. **MONEY:** anything that builds, signs, submits or interprets a transaction;
   amounts, balances, fees, prices, limits; keys, wallets, sessions, login; bridge;
   order handling; data migrations; release, deploy, CI and security checks.
   Strict TDD (the cycle below): failing test first, with failure and race cases.
   Separate Fable review.
2. **NORMAL:** other features, data display, server reads, navigation, state.
   Tests in the same PR for the main behavior and the likely failures, written in
   any order. A bug fix still gets a test that fails without the fix. One review by
   a Sonnet agent that did not write the code.
3. **LIGHT:** copy, styling, layout, docs, images.
   No new tests. Existing checks pass, and you look at the screen at desktop and
   phone width.

## Rules

- The highest level touched sets the level. If unsure, go one level up. Judge by
  what the code does, not by its folder or size.
- State the level and a one-line reason in every PR. The reviewer can raise it.
- Keep all existing tests. Never delete, skip or weaken one to get a change through.
- One fix round per PR. A second only for a blocker or high finding. Other findings
  are fixed in that round or go to the backlog.
- One agent call is one deliverable, target under 200,000 tokens. Split anything
  larger.
- Sonnet by default. Opus only for MONEY work. Fable for MONEY review, integration
  merges, releases, and UX or UI design.
- Run the affected tests while working and the full suite once at the end.
- Agents get a short brief with exact file paths. They search long files and do not
  read them whole.
- Test evidence goes in the PR only.

## Strict TDD cycle for MONEY work

1. **Red:** Write a focused test for the requested behavior or regression before
   changing its implementation. Run it against the existing code and observe the
   failure. Check that the failure demonstrates the missing or incorrect behavior;
   missing dependencies, permissions, and unrelated setup errors do not count.
   For a new API, add only the minimal declarations needed to reach a meaningful
   failing assertion before implementing its behavior.
2. **Green:** Make the smallest production change that passes that test. Run the
   test again and confirm it passes. Repeat this cycle for each additional behavior.
3. **Refactor:** Improve the implementation only while its tests pass. Rerun the
   affected tests after refactoring. Add a failing test first if the refactor reveals
   another behavior that needs to change.
4. **Verify:** Run the relevant integration and regression tests, then the full
   suite and production build. Preserve the existing CI gates.

## Test quality

- Assert observable behavior. Prefer real codecs, builders, and transaction
  lifecycle helpers where practical; mock external I/O and wallet signing.
- For MONEY work, cover relevant failures and asynchronous races, especially
  account/network changes, confirmation changes, and multisig approval versus
  execution.
- Never submit real transactions as part of automated tests.
- Do not weaken assertions, swallow failures, or skip required tests to make a
  change pass. Update an old expectation only when an intentional behavior change
  requires it, with tests that demonstrate the new behavior.
- Do not call tests added after an implementation evidence of a test-first process.

## MONEY files

This list is a guide, not the test. A file that is not listed can still be MONEY:
judge by what the code does, and if unsure go one level up. A PR that adds a MONEY
file adds it to this list. A view file (`*-view.js`) that builds or reviews a
transaction or shows amounts is MONEY; a pure display view is not.

### Modules

- **Signing, submission and transaction status:** `lib/reviewed-call-submit.js`,
  `lib/tx-submit.js`, `lib/tx-status.js`, `lib/tx-status-card.js`, `lib/sign-wait.js`,
  `lib/signer-tracking.js`, `lib/post-action.js`, `lib/action-effects.js`,
  `lib/known-results.js`, `lib/transaction-activity.js`,
  `lib/transaction-activity-view.js`, `lib/signing-options.js`,
  `lib/signing-options-view.js`, `lib/call-review.js`, `lib/call-review-view.js`,
  `lib/message-signing.js`, `lib/offline-signing.js`, `lib/offline-signing-view.js`,
  `lib/offline-signing-wait.js`, `lib/unsigned-call.js`, `lib/wallet-safety.js`, `lib/recipient-network.js`,
  `lib/private-contacts.js`, `lib/close-control.js`, `lib/item-pager-view.js`,
  `lib/chain-pages.js`, `lib/sign-question.js`, `lib/sign-question-money.js`,
  `lib/confirm-dialog.js`, `lib/open-result.js`, `lib/open-result-store.js`,
  `lib/open-result-view.js`, `lib/tx-answer.js`, `lib/tx-page-model.js`,
  `lib/tx-page-view.js`.
- **Fee, limit and runtime checks before signing:** `lib/fee-preflight.js`,
  `lib/utility-batches.js`, `lib/live-runtime.js`, `lib/runtime-capabilities.js`,
  `lib/runtime-dispatch.js`, `lib/metadata-hash.js`, `lib/tx-extensions.js`,
  `lib/explorer-settings.js`, `lib/rpc-methods.js`.
- **Call building and decoding:** `lib/extrinsic-workspace.js`, `lib/composer-draft.js`,
  `lib/scale-params.js`, `lib/scale-params-view.js`, `lib/scale-call-view.js`,
  `lib/call-tree.js`, `lib/call-args-format.js`, `lib/raw-decoder.js`,
  `lib/raw-decoder-view.js`, `lib/offline-codecs.js`,
  `lib/data/metadata-mainnet-394.json`, `lib/old-runtime-types.js`,
  `lib/extrinsic-decode.js`, `lib/extrinsic-formats.js`, `lib/extrinsic-summary.js`,
  `lib/preimage-directory.js`, `lib/preimage-directory-view.js`, `lib/runtime-apis.js`,
  `lib/rpc-direct.js`, `lib/playground-bridge.js`, `lib/playground-vm.js`.
- **Wallet, session and login:** `lib/wallet-session.js`, `lib/wallet-sources.js`,
  `lib/wallet-aware.js`, `lib/wallet-intent.js`, `lib/wallet-links.js`,
  `lib/wallet-onboarding.js`, `lib/wallet-picker.js`, `lib/wallet-picker-view.js`,
  `lib/wallet-sections.js`, `lib/wallet-advanced-view.js`, `lib/mobile-wallet-cards.js`,
  `lib/walletconnect-config.js`, `lib/walletconnect-debug.js`,
  `lib/walletconnect-gate.js`, `lib/walletconnect-session.js`,
  `lib/walletconnect-signer.js`, `lib/walletconnect-source.js`,
  `lib/walletconnect-view.js`, `lib/discussion-auth.js`, `lib/discussion-edit.js`,
  `lib/safe-return.js`, `lib/client-ip.js`, `lib/rate-limit.js`.
- **Multisig, proxy, recovery, identity and account index:** `lib/multisig.js`,
  `lib/multisig-view.js`, `lib/multisig-end-text.js`, `lib/multisig-draft.js`, `lib/multisig-discovery.js`,
  `lib/multisig-backup.js`, `lib/multisig-backup-view.js`, `lib/proxy-review.js`,
  `lib/pure-proxy.js`, `lib/pure-proxy-view.js`, `lib/proxied-stashes.js`,
  `lib/recovery-attempt.js`, `lib/recovery-attempt-view.js`, `lib/recovery-config.js`,
  `lib/recovery-view.js`, `lib/identity-editor.js`, `lib/identity-editor-view.js`,
  `lib/identity-links.js`, `lib/identity-links-view.js`, `lib/account-indices.js`,
  `lib/account-indices-view.js`.
- **Assets and bridge:** `lib/asset-actions.js`, `lib/asset-actions-view.js`,
  `lib/asset-admin.js`, `lib/asset-admin-view.js`, `lib/asset-lifecycle.js`,
  `lib/asset-lifecycle-view.js`, `lib/asset-directory.js`,
  `lib/asset-directory-view.js`, `lib/mobile-wallet-api.js`.
- **Staking and validator actions:** `lib/stake-plan.js`, `lib/stake-card-view.js`,
  `lib/stake-fee.js`, `lib/stake-how-view.js`, `lib/stake-intro.js`,
  `lib/stake-advanced-view.js`, `lib/stake-refresh.js`, `lib/drawn-log.js`, `lib/stake-pick.js`,
  `lib/stake-picker-view.js`, `lib/stake-filters.js`, `lib/stake-apr.js`,
  `lib/stake-choice-sync.js`, `lib/stake-display.js`, `lib/validator-add-view.js`,
  `lib/nominator-apy.js`, `lib/era-exposure.js`, `lib/staking-maintenance.js`,
  `lib/staking-maintenance-view.js`, `lib/stashes.js`, `lib/stashes-actions.js`,
  `lib/stashes-chain.js`, `lib/stashes-view.js`, `lib/unstake-popup.js`,
  `lib/restake.js`, `lib/restake-view.js`, `lib/open-result.js`, `lib/open-result-store.js`,
  `lib/countdown-text.js`, `lib/session-keys.js`, `lib/validate-gate.js`,
  `lib/validator-setup.js`, `lib/validator-setup-chain.js`,
  `lib/validator-setup-view.js`, `lib/validator-setup-steps.js`,
  `lib/validator-setup-steps-view.js`, `lib/validator-manage.js`,
  `lib/validator-manage-chain.js`, `lib/validator-manage-link.js`,
  `lib/validator-manage-view.js`, `lib/validator-delegate.js`,
  `lib/validator-delegate-chain.js`, `lib/validator-status.js`,
  `lib/validator-status-chain.js`, `lib/validator-status-view.js`,
  `lib/validator-status-api.js`.
- **Locks:** `lib/balance-locks.js`, `lib/balance-locks-api.js`,
  `lib/balance-locks-chain.js`, `lib/balance-locks-view.js`,
  `lib/account-answer.js`, `lib/account-page-model.js`,
  `lib/account-page-view.js`, `lib/balance-tile-view.js`, `lib/lock-actions.js`,
  `lib/lock-rows.js`, `lib/other-account-words.js`, `lib/conviction-lock.js`, `lib/democracy-lock-projection.js`.
- **Rewards and payouts:** `lib/payout-split.js`, `lib/payout-health.js`,
  `lib/payout-refresh.js`, `lib/payout-review.js`, `lib/payout-guide.js`,
  `lib/payout-guide-view.js`, `lib/payout-bot-config.js`, `lib/validator-payout.js`,
  `lib/validator-payout-api.js`, `lib/validator-earnings.js`,
  `lib/unclaimed-rewards.js`, `lib/unclaimed-jobs.js`, `lib/unpaid-index.js`,
  `lib/reward-attribution.js`, `lib/reward-dedup.js`, `lib/reward-events.js`.
- **Governance and treasury:** `lib/democracy-editor.js`,
  `lib/democracy-editor-view.js`, `lib/democracy-live.js`, `lib/democracy-patch.js`,
  `lib/council-candidacy.js`, `lib/council-candidacy-view.js`, `lib/collective-live.js`,
  `lib/collective-motions.js`, `lib/collective-proposal.js`,
  `lib/collective-proposal-view.js`, `lib/motion-templates.js`,
  `lib/public-proposal.js`, `lib/public-proposal-view.js`, `lib/gov-actions.js`,
  `lib/gov-chain-read.js`, `lib/gov-detail.js`, `lib/gov-detail-api.js`,
  `lib/gov-detail-view.js`, `lib/gov-post-action.js`, `lib/treasury-spend.js`,
  `lib/treasury-spend-view.js`, `lib/treasury-payout.js`, `lib/treasury-payout-api.js`,
  `lib/treasury-payout-view.js`, `lib/treasury-maintenance.js`,
  `lib/treasury-maintenance-view.js`, `lib/bounty.js`, `lib/bounty-view.js`,
  `lib/child-bounty.js`, `lib/child-bounty-view.js`.
- **Amounts, prices and transaction rows:** `lib/tx-from-event.js`,
  `lib/account-transfers.js`, `lib/merge-rows.js`, `lib/account-links.js`,
  `lib/tx-lookup.js`,
  `lib/tx-paging.js`, `lib/stored-events.js`, `lib/reorg.js`.
- **Input safety and request limits:** `lib/html-escape.js`,
  `lib/discussion-markdown.js`, `lib/user-text.js`, `lib/scan-limits.js`,
  `lib/validator-alerts-api.js`.
- **Data migrations:** `lib/id-migration.js`, `migrate-add-indexes.mjs`,
  `backfill-transactions-from-events.mjs`, `tools/migrate-hash-ids.mjs`.

### Parts of the large files

In these files the named functions and routes are MONEY, and so is anything else in
them that does the same kind of work.

`script.js`

- **Signers and submission:** `submitSignedTx`, `resolveWalletSigner`,
  `getWalletSigner`, `askWalletsForSigners`, `requireWallet`, `batchTx`,
  `multisigUIDeps`, `lockActionDeps`, `canAskWalletsForSigners`.
- **Fee and runtime checks:** `runAssetFeeSelfCheck`, `runLiveRuntimeCheck`,
  `watchRuntimeVersion`, `adoptChainApi`.
- **Send and donate:** `openSendModal`, `updateSendSignGate`,
  `getExistentialDepositPDEX`, `refreshSendFeeEstimate`, `validateSendRecipient`,
  `submitSendTx`, `initDonatePage`.
- **Staking and payouts:** `getStakeableBalance`, `fillStakeMax`, `openStakeModal`,
  `loadStakeChoice`, `readStakePayee`, `stakeCardView`, `submitStakeTx`,
  `openUnstakeModal`, `submitUnstakeTx`, `decodeUnstakeError`, `restakeDialogView`,
  `openRestakeModal`, `submitRestakeTx`,
  `refreshWithdrawableUnbonded`, `submitWithdrawUnbonded`, `buildPayoutCall`,
  `payoutWeigher`, `openPayoutModal`, `openValidatorPayoutModal`, `submitPayoutTx`,
  `mountValidatorPayout`, `validateSetupDeps`, `stashesDeps`, `payoutGuideDeps`.
- **Identity, proxy and multisig:** `openIdentityModal`, `submitSetIdentity`,
  `submitClearIdentity`, `renderProxyList`, `renderAddProxyForm`,
  `renderMultisigCalculator`, `renderMultisigPending`.
- **Governance:** `councilMotionVote`, `councilMotionClose`, `openCouncilVoteModal`,
  `submitCouncilVote`, `submitCouncilCandidacy`, `openReferendumVoteModal`,
  `submitReferendumVote`, `secondPublicProposal`, `bindTreasuryControls`.
- **Wallet and session:** `getStoredWallet`, `getInjectedAccounts`, `connectWallet`,
  `selectWallet`, `onWalletChanged`, `disconnectWallet`, `tryAutoSelectFirstWallet`,
  `walletConnectController`, `onWalletConnectAccounts`, `onWalletConnectEnded`,
  `readWalletCache`, `writeWalletCache`, `readSafeReturnTo`, `discussAuthStore`,
  `getDiscussSession`, `discussSignIn`, `discussSend`, `reconcileDiscussSession`,
  `revokeDiscussSession`, `logoutDiscussToken`, `ensureLabelSession`,
  `liveLabelSession`, `discussSignInFor`, `submitDiscussionPost`, `labelVote`,
  `labelVeto`.
- **Amounts, prices and decoding:** `formatPDEX`, `stakingFormatPDEX`,
  `planckToPdexString`, `formatLivePDEX`, `getLiveExtrinsicAmountSummary`,
  `extrinsicOutcomes`, `normalizeTransactionRow`, `isFinancialTransactionRow`,
  `renderUsdSubscript`, `updateMarketCapCell`, `pollPriceTicker`, `loadPricePageData`,
  `buildPriceStatsHtml`, `renderWalletDashboard`, `buildWalletActionBarMarkup`,
  `computeWalletApr`, `renderStakingRewards`, `downloadStakingRewardsCSV`,
  `downloadStakingRewardsJSON`, `downloadStakingRewardsTaxCSV`,
  `renderTreasuryOverview`, `buildTreasuryColumns`, `renderTreasuryDetail`,
  `fetchAccountDetails`, `fetchTxDetails`, `renderDecodeResult`.

`server.js`

- **Login and request limits:** `challengeMessage`, `getAuthAddress`, `authRateGate`,
  `clientIp`, `devApiGate`, `diagGate`, `gateAddressParams`, `gateAccountAddress`,
  `canMintEmailUrls`, `unsubscribeUrlFor`, `htmlEscape`; routes `/api/auth/challenge`,
  `/api/auth/verify`, `/api/auth/logout`, the routes under `/api/email/`, and the
  signed-in writes under `/api/labels/:address` and `/api/discussions/:id/posts`.
- **Amounts, balances and prices:** `formatPDEX`, `balanceToPDEX`,
  `getMinNominatorBondCached`, `getEraValidatorStake`, `computeNetworkInfo`,
  `getExtrinsicAmountSummary`, `assetMetaFor`, `syncHolders`, `fetchCmcQuote`,
  `fetchCoinGeckoQuote`, `syncPriceProvider`, `syncPrice`, `registerBalanceLocksRoute`,
  `registerTreasurySpendsRoute`; routes `/api/wallet/:address`, `/api/account/:address`,
  `/api/holders`, `/api/network-info`, `/api/price-latest`, `/api/price-history`,
  `/api/treasury`, `/api/assets/bridged`, `/api/validators`,
  `/api/staking/validator-choice`.
- **Transactions and decoding:** `getExtrinsicStatus`, `getExtrinsicMethod`,
  `findExtrinsicInBlock`, `buildFinancialTransactionFromEvent`,
  `normalizeTransactionRecord`, `isFinancialTransactionRecord`,
  `mergeFinancialTransactions`, `scanBlockForTransactions`,
  `deriveTransactionsFromLocalEvents`, `syncTransactions`, `repairReorgedBlock`,
  `runConsoleRuntimeApi`, `scanFinancialTransactions`, `getCachedFinancialTransactions`;
  routes `/api/transactions`, `/api/extrinsic/:block/:txHash`,
  `/api/extrinsic-by-hash/:txHash`, `/api/decode/:block`, `/api/rpc/call`,
  `/api/rpc/metadata`, `/api/multisigs/:address`, `/api/proxies/:address`,
  `/api/transactions/older`, `/api/account/:address/history`.
- **Rewards and payouts:** `parseRewardedEvent`, `findPayoutInfo`, `extractPayoutInfo`,
  `scanBlockForRewards`, `scanStakingRewards`, `toRewardRow`, `recomputeUnclaimed`,
  `syncStakingRewards`, `runUnpaidIndex`, `computeRealizedApr`, `noteRewardEvents`,
  `noteReorgedRewards`, `registerValidatorUnpaidRoute`; route
  `/api/staking-rewards/:address`.
- **Runtime and staking state:** `runAssetFeeSelfCheck`, `currentAssetFeeCheck`,
  `runLiveRuntimeCheck`, `currentLiveRuntime`, `stakingRole`, `validatorBonded`,
  `registerValidatorRoutes`, `registerProxiedStashesRoute`.

`db.js`

- **Schema and migrations:** `ADDITIVE_MIGRATIONS`, `schemaIsCurrent`, `applyDdl`,
  `ensureSchema`, `ensureColumn`, `initDb`, `runTx`, `migrateFromJson`,
  `migrateCouncilMotionsToCollective`, `deleteForkRows`.
- **Login and request limits:** `setChallenge`, `getChallenge`, `deleteChallenge`,
  `createSession`, `getSession`, `deleteSession`, `consumeRateLimit`, `pruneRateLimits`,
  `rotateConfirmationToken`, `isConfirmationTokenFresh`.
- **Transactions, balances and prices:** `insertTransactions`, `replaceHolders`,
  `insertPrice`, `getLatestPrice`, `getPriceHistory`, `getTransactionsByAddress`,
  `getRecentTransactions`.
- **Rewards and unpaid index:** `insertStakingRewards`, `getStakingRewards`,
  `getClaimedRewardKeys`, `replaceUnclaimed`, `replaceUnclaimedIfUnchanged`,
  `noteRewardedPairs`, `upsertEraRewardSummary`, `replaceUnpaidEra`,
  `applyUnpaidEvidence`, `noteUnpaidReorg`, `getUnpaidRows`, `unpaidRewardsView`,
  `getValidatorUnpaidPages`, `claimUnclaimedJob`, `settleUnclaimedJob`.

`index.html`

- **Transaction dialogs:** `send-modal`, `stake-modal`, `unstake-modal`, `restake-modal`, `payout-modal`,
  `identity-modal`, `multisig-review-modal`, `council-vote-modal`,
  `council-candidacy-modal`, `council-withdraw-modal`, `referendum-vote-modal`,
  `treasury-spend-modal`.

### Release, deploy, CI and checks

- **Process rules:** `AGENTS.md`.
- **CI and build:** `.github/workflows/`, `package.json`, `package-lock.json`,
  `vite.config.js`, `playwright.config.js`.
- **Deploy and operations:** `deploy.sh`, `provision-ubuntu.sh`, `init-letsencrypt.sh`,
  `backup.sh`, `Dockerfile.backend`, `Dockerfile.frontend`, `docker-compose.yml`,
  `nginx.conf`, `.env.example`, `.dockerignore`.
- **Tools and scripts:** `tools/`, `scripts/`.
- **Payout bot:** `payout-bot/`.
- **Frozen tests, snapshots and fixtures:** `test/wp3-freeze.test.js`,
  `test/countdown-wordings.test.js`, `test/s10-approved-wordings.test.js`,
  `test/s12-block-nominations-wordings.test.js`, `test/stake-wp1-review.test.js`,
  `test/frozen-signing-files.test.js`, `test/helpers/wp3-freeze-collect.js`,
  `test/helpers/wp3-freeze-snapshot.mjs`, `test/helpers/wp3-rebaselines.js`,
  `test/helpers/wp3-world.js`, `test/snapshots/`, `test/fixtures/`.
- **Parity contract data:** `docs/mainnet-parity.json`, `docs/parity-acceptance.json`.

## Commands and evidence

Use Node 22 and install the lockfile dependencies with `npm ci` when needed.

```sh
node --experimental-sqlite --test test/council-candidacy.test.js
npm test
npm run build
```

Replace the focused test file with the file relevant to the change. Record the
passing command and result and remaining validation limits in the PR only. For MONEY
work, also record the failing command and relevant failure. Do not commit a
deliberately failing final state merely to demonstrate the red step.

If a required test cannot run, resolve the setup problem; for MONEY work, do so
before implementing the behavior it must prove. Report any broader checks blocked
by the environment as blocked. A passing subset or JavaScript bundle check does not
establish that the full suite or production build passes.

## Project coordination and iteration loop

The [Explorer Project](https://github.com/orgs/Polkadex-Substrate/projects/49) is
the source for priorities, standing instructions, decisions and handoffs. Read
its README, prioritized backlog and new comments on the items being worked.
`docs/cto/README.md` explains the process. Issue #171 and the old handoff files
are historical records, not daily inboxes.

Questions and updates for the Group CTO go to the private CTO repository, as comments
on one issue per topic (CEO, 2027-01-01). Start each comment with "Explorer: QUESTION",
"Explorer: UPDATE" or "Explorer: DONE", and look there for answers at the start of each
working block. Nothing from that repository is copied here. A comment is never the
CEO's yes: that comes only from the CEO, in chat.

For each iteration:
1. Select the highest-priority ready issues and verify their dependencies against
   current code. Move selected items to In progress in the current iteration.
2. Read BRAND.md and docs/design-standards.md before UI work, and go through the
   checklist in the standards before review. The reviewer checks the change against
   them. Write and review a short design before building.
   Keep the main task obvious, use one primary action, and put optional detail
   behind disclosure. Use short labels and concise, actionable errors. Preserve
   necessary fee, authority and transaction-outcome information.
3. Set the level and follow its rules above, run required checks and review the
   final diff for correctness, regressions, accessibility and concise UX.
4. Open a PR with issue links, validation evidence and the self-review findings.
   Keep its Project items In review until the change is merged and acceptance is met.
5. Merge only with the CEO's authorization and passing required checks. Existing
   authorization for a backlog run applies to its iterations; do not request it
   again for each PR. Never bypass required checks or reviewer requirements.
6. Close only completed issues, mark their Project items Done, and select the next
   ready work. Record genuine external blockers on the affected item.

At each handoff, post a Project status update: shipped, in progress, blockers and
owners, decisions needed, and deadlines in the next 14 days. New decision requests
are Project items titled "[Decision] ...", closed with the CEO's answer recorded.
The CTO reads the Project, not a status file.

Production follows CI-green main automatically; authorization to merge must account
for that. Commands that change a server or sign real transactions still need their
own authorization. Never submit real transactions from automated tests.

This repository is public. Publish no credentials, server details, unfixed security
findings, personnel information or private financial details. Plain hyphens only.
