# Development workflow

All behavior changes in this repository must use strict test-driven development.
This applies to features, bug fixes, and behavior-changing refactors.

## Required cycle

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
   suite and production build for behavior changes. Preserve the existing CI gates.

## Test quality

- Assert observable behavior. Prefer real codecs, builders, and transaction
  lifecycle helpers where practical; mock external I/O and wallet signing.
- Cover relevant failures and asynchronous races, especially account/network
  changes, confirmation changes, and multisig approval versus execution.
- Never submit real transactions as part of automated tests.
- Do not weaken assertions, swallow failures, or skip required tests to make a
  change pass. Update an old expectation only when an intentional behavior change
  requires it, with tests that demonstrate the new behavior.
- Do not call tests added after an implementation evidence of a test-first process.
- Documentation-only and formatting-only changes do not need artificial tests.

## Commands and evidence

Use Node 22 and install the lockfile dependencies with `npm ci` when needed.

```sh
node --experimental-sqlite --test test/council-candidacy.test.js
npm test
npm run build
```

Replace the focused test file with the file relevant to the change. Record the
failing command and relevant failure, the passing command and result, and remaining
validation limits in the PR description or completion report. Do not commit a
deliberately failing final state merely to demonstrate the red step.

If a required test cannot run, resolve the setup problem before implementing the
behavior it must prove. Report any broader checks blocked by the environment as
blocked. A passing subset or JavaScript bundle check does not establish that the
full suite or production build passes.

## Project coordination and iteration loop

The [Explorer Project](https://github.com/orgs/Polkadex-Substrate/projects/49) is
the source for priorities, standing instructions, decisions and handoffs. Read
its README, prioritized backlog and new comments on the items being worked.
`docs/cto/README.md` explains the process. Issue #171 and the old handoff files
are historical records, not daily inboxes.

For each iteration:
1. Select the highest-priority ready issues and verify their dependencies against
   current code. Move selected items to In progress in the current iteration.
2. Read BRAND.md before UI work. Write and review a short design before building.
   Keep the main task obvious, use one primary action, and put optional detail
   behind disclosure. Use short labels and concise, actionable errors. Preserve
   necessary fee, authority and transaction-outcome information.
3. Follow the strict TDD cycle above, run required checks and review the final diff
   for correctness, regressions, accessibility and concise UX.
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
