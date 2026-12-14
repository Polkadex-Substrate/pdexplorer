# Explorer status (for the Group CTO)

Newest first, dated, under 40 lines. Older entries: git history of this file. Public file: see docs/cto/README.md.

## 2026-12-14 (Explorer) stake card for a staker who changes validators, branch fix/stake-card-extra-stake (not merged)
A staker's amount now reads optional, with a hint to leave it empty to keep the stake and only change validators. When a staker's plan also stakes free PDEX (bondExtra), What you will sign says so in one line with the unstaking time. Max fills the amount only when pressed.
Blocked on the CEO: review and merge.

## 2026-12-06 (Explorer) #179 unpaid rewards index, branch feat/unpaid-rewards-index (not merged)
Unpaid rewards are indexed by the indexer (design docs/unpaid-rewards-index.md): My Account and Staking Rewards read them from a table, no chain recalculation on request; a live cycle reads only a newly ended era and new payout blocks. First run backfills the history window in a few minutes; the on-demand path is a fallback only until then.
Blocked on the CEO: review and merge; after deploy, watch the "[unpaid-index]" log lines until "backfill complete".

## 2026-12-04 (Explorer) status moved into the repository
Shipped: main c966b2e is live (PRs 161, 163, 169). Est. APY now accounts for validator stake (2efb079), the identity cache expires, and the Sprint 10 to 12 branches are merged.
In progress: feat/autodeploy (automatic deploy of CI-green main commits); nominate result text; follow-ups #164 (testnet Stop and Accept test), #165 (device checks at 320 and 375 px, and Safari), #166 (Nova in-app browser check).
Blocked on the CEO: merge and install of autodeploy; a yes to edit two frozen files (validator-delegate-chain.js for a multisig recheck, tx-status.js for the nominate result text); a testnet stash and Staking proxy for #164.
Decisions needed from the CEO: node guide wording until packages exist (UX-01); one review pattern for all signed actions; My Account rebuild or reorder; stake and unstake or bond and unbond wording; steppers.
Deadlines in the next 14 days: none known.

## 2026-12-04 (Explorer) c966b2e deployed
A phone layout fix for the stake editor (PR 169) is live. Checked at 390 px in Chromium; not yet checked in Safari (#165).

## Earlier, one line each
- 2026-11-28 Sprint 12: Validate area on for everyone; stake editor, My stashes, Stop and Accept new nominations. Merged.
- 2026-11-26 Sprint 11: site-wide button and colour sweep onto the kit classes. Merged. Left: "you are here" markers still pink; 1280 px scenes not reviewed.
- 2026-11-25 Sprint 10 follow-ups: signing guards, phone widths, approved validator wordings, multisig and advanced cards. Merged.

## For other workstreams
- Colour roles are product-wide: reuse the --accent-* tokens and ui-* parts, do not add hues.
