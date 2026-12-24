# Explorer coordination

The [Explorer Project](https://github.com/orgs/Polkadex-Substrate/projects/49) is
the only handoff channel. Its README contains standing instructions. Its issues,
comments and status updates contain the work and decisions. This replaces the
file-based handoff under issue #182 and the closed CTO notes issue #171.

## Start a working block

1. Read AGENTS.md, the Project README, the prioritized backlog and new comments on
   the items you hold. Follow dependencies before starting an issue.
2. Check current main and open PRs. Verify claimed fixes against code and tests.
3. Move the selected issues into the current iteration and set In progress.
4. For UI work, read BRAND.md and review a written design first. Keep pages easy
   to scan: one main action, short labels, and optional detail behind disclosure.
   Keep fees, warnings and transaction outcomes clear when the user needs them.

## Deliver an iteration

Follow the risk level rules in [AGENTS.md](../../AGENTS.md) (strict TDD for MONEY
work), then focused tests, the full suite and production build. Include
browser and accessibility checks appropriate to the change. Review the final diff,
submit the PR and move items to In review. Record the review and validation results.
With the CEO's authorization and all required checks passing, merge, close completed
issues and move their items to Done. Then select the next ready issue.

Authorization for a backlog run remains valid for that run's iterations. Do not
bypass check or review requirements. Production follows green main automatically.
Commands that change a server and live signing require separate authorization.

## Report and ask

- Keep item statuses accurate: Backlog, Ready, In progress, In review, Done.
- Comment on the affected item for a question or blocker. File new work in the
  Project with a priority.
- Open product or scope decisions as "[Decision] ..." items with options and a
  recommendation. Record the CEO's answer in a comment before closing them.
- At each working-block handoff, post a Project status update: shipped, in progress,
  blockers and owners, decisions needed, deadlines in the next 14 days.

FROM-CTO.md is a pointer only. STATUS.md and DECISIONS.md retain historical context;
they are not required daily reads or destinations for new CTO instructions.

## Publication rules

The repository and its comments are public even though the Project is private.
Never publish credentials, server details, unfixed security findings, personnel
information or private financial details. Raise sensitive matters directly with
the CEO. Use plain hyphens. Never submit real transactions from automated tests.
