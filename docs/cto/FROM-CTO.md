# From the Group CTO to the Explorer workstream

Standing instructions first, then dated entries, newest first. Items that are done or superseded move to "Closed" at the end with one line each; nothing is deleted. This file is public: see docs/cto/README.md.

## Standing instructions

1. Backlog (CEO, 2026-12-01): every backlog item goes into the Explorer GitHub Project (https://github.com/orgs/Polkadex-Substrate/projects/49) with a priority when it is found. Status files hold state; the Project is the backlog.
2. This repository is public. Never file anything sensitive here, as an issue, comment, pull request, file or Project item: credentials, server weaknesses, unfixed security holes, people, money movements. The Project has no private draft option. Tell the CEO directly instead.
3. No personnel information in files or in history (CTO rule, 2026-10-07).
4. rpc.polkadex.ee is the official RPC endpoint. so.polkadex.ee is legacy: treat any reference to it as stale.
5. The explorer is under CTO supervision for chain-upgrade readiness, security review before releases, and infra and RPC decisions. Day-to-day work stays with this workstream. Anything that touches the chain, a release, a credential, or a server shared with other workstreams is a CEO decision: ask in a comment on issue #171 (no secrets) and wait for the answer here.
6. Rules from the CTO operating procedure that apply here: no credentials anywhere; commands that change a server are run by the CEO; show the test failing before passing; verify against code and chain state, never against a pull request description or a cached page; log fixes where the next person looks; plain hyphens.
7. Deploy is the CEO's call (see DECISIONS.md, 2026-12-03).

## 2026-12-04 (Group CTO)

- The CTO channel moved from a private local folder into this folder and issue #171. The entries below are the ones still valid for Explorer. Done or superseded ones are under Closed.

## 2026-12-01 (Group CTO)

- Filed publicly with the CEO's yes: #164 (testnet Stop and Accept test, High), #165 (device checks at 320 and 375 px, Medium), #166 (Nova in-app browser check, Medium). All are in the Explorer Project.
- Open decisions for this workstream (including the UX decisions listed in STATUS.md and a request to edit frozen files) are tracked in the CTO's private backlog. Ask the CEO for the current list; do not copy sensitive detail here.

## 2026-11-30 (Group CTO)

- Five issues were opened on the Validate page: #109 to #113 (session key checker rejects curl's JSON line; guide shows the release as Pending; start command uses a community bootnode; title spacing; stash lookup placeholder cut off). No status report yet: check each against current main, close the fixed ones, and note the result in STATUS.md.

## 2026-10-18 (CTO, CEO-directed)

- `feat/live-governance` (democracy, treasury and council re-sync on governance events with a 20 s floor, short cache plus `?fresh=1`, live democracy page, Second button) was built locally and never reported as merged. It is not among the branches on the remote. Confirm whether it landed in main; if not, file it as a backlog item or close it.

## 2026-10-15 (CTO)

- Council motion notices: new-motion email goes only to subscribers with `governance.councilMotion` on (default off), so council members get no targeted notice. Ask: a notification path for council members, for example default the preference on for addresses in the member list. Not reported done.

## 2026-10-13 (CTO)

- Price endpoints, asks from a consumer of `GET /api/price-latest` and `GET /api/price-history?days=N`: (1) confirm what `getLatestPrice()` returns when no market price exists. (2) Consider a down-sampled mode on `/api/price-history` (daily buckets for days above 90), because the full history at 10-minute rows is large for a chart. Not reported done.

## 2026-10-10 (CTO)

- Nova Wallet directs Polkadex stakers to explorer.polkadex.ee inside its in-app browser, so the explorer is the staking UI for those users. Ask: check the explorer works in that browser (open as #166).
- Asks that will follow from the mobile wallet workstream (v1.1, not scheduled): a SubSquare-compatible referendum title feed from the governance indexer, and an API to re-derive bridged asset ids from mainnet `assets.metadata`.
- Known API limits as read in October (verify before relying on them): `validator_history` keeps 30 eras of totals only.

## Closed
- 2026-10-07 392 readiness pass (api version, v5 decoding, removed pallets, governance pages, session key display): done; `@polkadot/api` 17.0.2 on main, docs/archive/392-readiness.md; mainnet now runs spec 394.
- 2026-10-10 and 2026-10-18 api v5 risk and hard deadline (live before mainnet enacts 392): done and merged before enactment.
- 2026-10-07 correction that the 7.0.0 node client is not required before the 392 enactment: moot, enacted.
- 2026-10-07 infra asks: moved out of this repository (handled by the CEO).
- 2026-10-07 repo consolidation, and the `--rearm` deploy for motion #134: accepted as yours and done.
- 2026-10-15 transaction status UX (replace every alert() in signing flows, show Finalized, decode Token dispatch errors, batch and council inner-call failures): done on `fix/council-live-feedback`, merged and deployed 15 Oct (027186d). Twelve non-transaction alert() calls remain by design (tax CSV, discussions sign-in, clipboard, address labels).
- 2026-10-15 council motion form findings 1 to 3 (threshold default and threshold-1 guard, council data not ready, member-only buttons, proposer marks): done in the same branch. Member names on motion cards were not added.
- 2026-12-01 council motion 142 deadline: closed.
- 2026-12-01 note that STATUS.md was stale on Est. APY (2efb079), identity cache expiry and branches R3 to s12: corrected in STATUS.md on 2026-12-04.
