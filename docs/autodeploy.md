# Continuous deployment (autodeploy)

Every commit on `main` whose CI run is green is deployed to the production
server automatically, within a few minutes. The server pulls: there is no deploy
key or server secret in GitHub, and nothing connects in to the server. It only
reads `main` with `git ls-remote` and asks the public GitHub REST API whether the
CI run for that exact commit succeeded.

## Install (on the server, once)

```sh
sudo git -C /opt/pdexplorer pull --ff-only origin main
sudo bash /opt/pdexplorer/deploy.sh
sudo bash /opt/pdexplorer/tools/install-autodeploy.sh
```

In that order: the installer refuses unless the build the backend runs (as
`/api/version` reports it) already carries `tools/autodeploy.sh` and a
`deploy.sh` that knows `DEPLOY_SHA`, because the first tick takes that build as
its baseline and rollback target.

`tools/install-autodeploy.sh` is idempotent. It writes
`/etc/systemd/system/pdexplorer-autodeploy.service` and `.timer` (every 2
minutes), creates `/var/lib/pdexplorer-autodeploy/` (state, 0700) and
`/etc/pdexplorer/autodeploy.env` (optional settings, 0600, all commented out),
enables the timer and prints its status. The first tick takes the build the
backend is running as "deployed" and deploys `main` from there. If the backend is
down, reports `unknown`, or reports a commit the checkout does not have, the
first tick writes no baseline and exits with an error.

## What one tick does

`tools/autodeploy.sh`, run as root by the timer (root because `deploy.sh` runs
`apt-get` and `docker compose` through sudo and owns the checkout):

1. If `/etc/pdexplorer/autodeploy.paused` exists: log "paused" and stop.
2. Take the deploy lock `/run/lock/pdexplorer-deploy.lock`. `deploy.sh` takes the
   same lock, so a manual deploy and the timer never overlap: while you run
   `deploy.sh` the timer skips its ticks, and `deploy.sh` waits for a running
   automatic deploy to finish.
3. `git ls-remote` for `main`. If it is the deployed commit or the last rejected
   one, stop. (This costs no GitHub API calls.)
4. Fetch `main`, check it is still that commit, and check it descends from the
   deployed commit. A commit that does not (a force-push) is refused and
   alerted; only an operator can deploy it, with `--deploy`.
5. Ask the GitHub API for the run of the workflow named "CI"
   (`.github/workflows/ci.yml`) on a push to `main` for that exact commit. Not
   finished yet: ask again next tick. Concluded anything but `success`
   (failure, cancelled, timed out): the commit is rejected for good and never
   deployed automatically. API unreachable or rate limited: wait, deploy nothing.
   Unauthenticated, the API allows 60 calls an hour; a pending commit costs one
   call per tick, at most 30 an hour. An optional read-only `GITHUB_TOKEN` in
   `/etc/pdexplorer/autodeploy.env` raises the limit; it is passed to curl from
   a file, never on a command line.
6. Before anything is checked out: the build running now must be healthy
   (`/api/health` 200 and the indexed head advancing within about 60 s);
   otherwise wait and ask again next tick (the commit is not rejected). The
   checkout must have no modified tracked files, and the commit must carry
   `tools/autodeploy.sh` and a `deploy.sh` that knows `DEPLOY_SHA` (read with
   `git cat-file` / `git show`, not from the working tree). Either failing, or
   the checkout failing: alert and pause; the commit is not rejected and nothing
   is rolled back. Git runs with `core.hooksPath=/dev/null`, so no repository
   hook runs as root. (`--deploy` by hand skips the current-build check: it is
   how you roll back a broken site.)
   Deploy exactly that commit: `git checkout --detach <sha>`, then
   `DEPLOY_SHA=<sha> deploy.sh` with no arguments. With `DEPLOY_SHA` set,
   `deploy.sh` checks out that commit instead of running `git pull` (which would
   race the timer). It never gets `--force-replace-cert`, so it never replaces a
   certificate. Its output goes to `/var/lib/pdexplorer-autodeploy/logs/`.
7. Health check, on localhost (not through Cloudflare):
   * `http://127.0.0.1:3001/api/health` answers 200, and `/api/version` reports
     the new commit, within `HEALTH_TIMEOUT` (default 600 s);
   * the indexer advances: the highest indexed block number in `/api/blocks`
     increases within `ADVANCE_TIMEOUT` (default 600 s).
8. If the deploy or the health check fails: the commit is rejected, then the
   previous commit is deployed again by the same path and health checked, and an
   alert is raised. If that rollback fails too, autodeploy alerts and pauses
   itself (it writes the pause file); it never loops.
9. While deploy.sh and the health check run, `/var/lib/pdexplorer-autodeploy/inflight`
   names the target and previous commit. The unit may run 120 minutes; if it is
   killed anyway, the next tick finds the marker, alerts, and checks the build
   the backend runs: healthy, it becomes the deployed commit; not healthy, the
   target is rejected and autodeploy alerts and pauses.

## Database migrations and rollback

The explorer has no versioned migrations. The backend migrates at boot
(`initDb` in `db.js`): `CREATE ... IF NOT EXISTS`, `ensureColumn`
(`ALTER TABLE ADD COLUMN`), and one-shot data migrations recorded as
`migration:*` keys in the `kv` table (for example the hash-keyed id rewrite and
the legacy transaction purge, which delete rows). Additive changes are normally
harmless to older code, but data migrations cannot be undone by deploying the
old code, so rolling back across one is not known to be safe.

So autodeploy takes a fingerprint of the schema (`sqlite_master` plus the
`migration:*` keys and their values, read-only, through the backend container) before and after
a deploy. If a failed deploy changed it, or it cannot be read, autodeploy does
NOT roll back: it alerts and pauses, and a human decides.

## Alerts

An alert is written to journald at priority "crit"
(`journalctl -u pdexplorer-autodeploy -p crit`), appended to
`/var/lib/pdexplorer-autodeploy/ALERT`, and, if `ALERT_EMAIL` is set in
`/etc/pdexplorer/autodeploy.env`, emailed through the explorer's own email
transport (`email.js` inside the backend container, with the provider settings
already in `.env`). No new service or secret is involved. The unit exits non-zero
on an alert, so `systemctl --failed` shows it. Delete the `ALERT` file once read.

## Operating it

Pause (autodeploy does nothing but log while the file exists):

```sh
sudo sh -c 'echo "maintenance" > /etc/pdexplorer/autodeploy.paused'
```

Resume:

```sh
sudo rm /etc/pdexplorer/autodeploy.paused
```

Status (deployed commit, last rejected, paused, alerts, recent history):

```sh
sudo bash /opt/pdexplorer/tools/autodeploy.sh --status
```

Logs:

```sh
sudo journalctl -u pdexplorer-autodeploy -n 50
sudo ls -t /var/lib/pdexplorer-autodeploy/logs/ | head    # deploy.sh output
systemctl list-timers pdexplorer-autodeploy.timer
```

Manual deploy, as before (takes the same lock; pulls `main`):

```sh
sudo bash /opt/pdexplorer/deploy.sh
```

Deploy one exact commit by hand (any commit on `main` whose CI succeeded, even
one that is not a descendant of the deployed one; health check and automatic
rollback as above):

```sh
sudo bash /opt/pdexplorer/tools/autodeploy.sh --deploy <full-40-char-sha>
```

Rolling back by hand: pause first (otherwise the next tick deploys `main`
again), reject the bad commit, deploy the good one, then resume when `main` is
fixed:

```sh
sudo touch /etc/pdexplorer/autodeploy.paused
sudo bash /opt/pdexplorer/tools/autodeploy.sh --reject <bad-sha>
sudo bash /opt/pdexplorer/tools/autodeploy.sh --deploy <good-sha>
sudo rm /etc/pdexplorer/autodeploy.paused
```

Uninstall:

```sh
sudo systemctl disable --now pdexplorer-autodeploy.timer
```

Autodeploy never deletes data or Docker volumes, never reads or writes
certificates or `.env` (deploy.sh still reads `.env` as it always has), and
only removes its own old deploy logs (it keeps the newest 30).

## GitHub side: protect main (recommended, not configured by this change)

The server deploys whatever lands on `main` once CI is green, so `main` is now
the production switch. Recommended branch protection for `main`:

* require a pull request with at least one approving review;
* require the status checks `test` and `mutation` from the CI workflow to pass,
  with "require branches to be up to date before merging";
* do not allow force pushes or deletions (autodeploy refuses a non-descendant
  anyway, but protection stops it at the source);
* apply the rules to administrators too.
