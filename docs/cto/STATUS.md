# Explorer status (for the Group CTO)

Historical record. Current instructions, decisions and status are in the [Explorer Project](https://github.com/orgs/Polkadex-Substrate/projects/49); see [coordination](README.md).
Earlier entries are retained below; older revisions remain in git history. New handoffs are Project status updates.

## 2026-12-18 (Explorer) #196 unpaid rows dated by era end, amber Unpaid badge
Unpaid rewards on the Staking Rewards table showed a dash for Date and a red badge. They now show when the era ended (from the block of the staking.EraPaid event, stored in a new small era_ends table filled by the indexer, with a bounded background backfill), and an amber Unpaid badge, since nothing has failed. Date sorting puts them in time order with claimed rows. Tax export stays claimed only.
Branch fix/unpaid-row-date-badge, Checker PASS WITH FIXES (no must fix). Follow-up: the backfill timer keeps waiting if the unpaid index never records its window start; cap it or log it.

## 2026-12-15 (Explorer) #192 rewards from validators that stopped staking (#193, merged)
The chain pays a reward only while its validator is still bonded. The unpaid lists did not check this, so they counted rewards from validators that stopped staking, and Pay out signed payouts the chain refused with NotStash, for the fee alone. Those rewards now stay out of the unpaid figures and out of Pay out. The tile and the Staking Rewards page say how many in one line linked to the help. Pay out reads the bond again just before signing, and a refused payout says the validator stopped staking.
Merged to main (#193). The change edits lib/tx-status.js, one of the frozen files, for the payout error text only. Follow-up: a 3 s bound on the bond read and plain wording when nothing is payable.

## 2026-12-04 (Explorer) status moved into the repository
Shipped: main c966b2e is live (PRs 161, 163, 169). Est. APY now accounts for validator stake (2efb079), the identity cache expires, and the Sprint 10 to 12 branches are merged.
In progress: feat/autodeploy (automatic deploy of CI-green main commits); nominate result text; follow-ups #164 (testnet Stop and Accept test), #165 (device checks at 320 and 375 px, and Safari), #166 (Nova in-app browser check).
Blocked on the CEO: merge and install of autodeploy; a yes to edit two frozen files (validator-delegate-chain.js for a multisig recheck, tx-status.js for the nominate result text); a testnet stash and Staking proxy for #164.
Decisions needed from the CEO: node guide wording until packages exist (UX-01); one review pattern for all signed actions; My Account rebuild or reorder; stake and unstake or bond and unbond wording; steppers.
Deadlines in the next 14 days: none known.

## 2026-12-04 (Explorer) c966b2e deployed
A phone layout fix for the stake editor (PR 169) is live. Checked at 390 px in Chromium; not yet checked in Safari (#165).

## Earlier, one line each
- 2026-12-14 Stake card for a staker who changes validators (PR 190). Merged.
- 2026-12-06 #179 unpaid rewards index (PR 180), design in docs/unpaid-rewards-index.md. Merged. After deploy, watch the "[unpaid-index]" log lines until "backfill complete".
- 2026-11-28 Sprint 12: Validate area on for everyone; stake editor, My stashes, Stop and Accept new nominations. Merged.
- 2026-11-26 Sprint 11: site-wide button and colour sweep onto the kit classes. Merged. Left: "you are here" markers still pink; 1280 px scenes not reviewed.
- 2026-11-25 Sprint 10 follow-ups: signing guards, phone widths, approved validator wordings, multisig and advanced cards. Merged.

## For other workstreams
- Colour roles are product-wide: reuse the --accent-* tokens and ui-* parts, do not add hues.
