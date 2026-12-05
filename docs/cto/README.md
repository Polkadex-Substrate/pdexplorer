# CTO coordination (Explorer)

This folder is how the Group CTO and the Explorer workstream stay in step. It is written for an agent or person of any vendor who has only this repository and GitHub.

## Who is who
- The Group CTO is a coordinating role for the CEO across the group's projects. It sets priorities, reviews work and records decisions. It does not build in this repository.
- The CEO decides. Only the CEO approves a merge, a release, a deploy, or anything posted or sent outside the team.
- You are the Explorer workstream: you build and fix in this repository, in small pull requests.

## Where things are
| What | Where |
|---|---|
| Backlog (every item has a priority) | https://github.com/orgs/Polkadex-Substrate/projects/49 |
| Standing instructions and notes from the CTO | docs/cto/FROM-CTO.md |
| Decisions that bind this workstream | docs/cto/DECISIONS.md |
| Your status | docs/cto/STATUS.md |
| Day-to-day notes and urgent questions | pinned issue #171, "CTO notes" |

Every backlog item goes into the Project, with a priority, when you find it. Status files hold state; the Project holds the backlog.

## Start of each working day, in this order
1. docs/cto/FROM-CTO.md (standing instructions first, then new dated entries).
2. docs/cto/DECISIONS.md.
3. New comments on issue #171 since your last STATUS.md entry.
4. Then pick work from the Project, highest priority first.

## End of each working block
Update docs/cto/STATUS.md: newest entry first, dated, the file under 40 lines (fold old entries into one line each; git history keeps the rest). Each entry says what shipped, what is in progress, what is blocked and on whom, what decisions the CEO must make, and deadlines in the next 14 days.
Make the update in the same pull request as the work, or in a docs-only pull request. Do not leave it for later.

## Urgent or blocked
Comment on issue #171: what you need, from whom, by when. Do not wait for the end of the block.

## This repository is public
Everything in docs/cto/, and every issue, comment and pull request here, is visible to everyone. Write only what you would publish. Never write: people's names or handles (say the CEO, the reviewer, the chain team), personnel, contract, partner or investor matters, server addresses or internal hostnames, server weaknesses or unfixed security findings, where credentials are kept, money amounts, token figures or wallet addresses. If you find something like that, do not file it here: tell the CEO directly through the private channel you were given. The GitHub Project has no private draft option, so the same rule covers its items.

## Hard rules
1. Nothing goes live, is merged, posted or sent without the CEO.
2. No credentials, keys, tokens, seed phrases or connection strings in any file, issue, comment or pull request. Say where a secret lives, never what it is.
3. Tests first: red, then green, for every behaviour change, as AGENTS.md requires (Node 22, `npm test`, `npm run build`). Never submit real transactions from tests. Documentation-only changes need no artificial test.
4. Plain hyphens only. No em or en dashes.
5. Commands that change a server are run by the CEO, not by an agent.
6. Everything in AGENTS.md stays in force, including the evidence you record in the pull request description.
