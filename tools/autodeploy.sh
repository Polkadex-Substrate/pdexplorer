#!/bin/bash
# Continuous deployment for the Polkadex explorer. The SERVER PULLS.
#
# Run every 2 minutes by pdexplorer-autodeploy.timer (tools/install-autodeploy.sh)
# as root, because deploy.sh needs root: it runs apt-get and docker compose
# through sudo and owns the checkout at /opt/pdexplorer. No key or secret lives
# in GitHub and nothing connects to this server; it only makes outbound reads.
#
# One tick:
#   1. paused (/etc/pdexplorer/autodeploy.paused exists)? log and stop.
#   2. take the deploy lock (shared with deploy.sh); held? stop.
#   3. `git ls-remote` main. Same as the deployed or the last rejected SHA? stop.
#      (No API call: ls-remote costs nothing against the GitHub rate limit.)
#   4. fetch main and check it is still that SHA, and that it DESCENDS from the
#      deployed SHA (a force-push is refused; deploy it by hand with --deploy).
#   5. ask the GitHub REST API (public, unauthenticated, 60 calls/hour; an
#      optional read-only GITHUB_TOKEN in /etc/pdexplorer/autodeploy.env) for the
#      "CI" workflow run (.github/workflows/ci.yml) on a push to main for that
#      exact SHA. Not finished: try next tick. Not success: rejected for good.
#   6. the CURRENT build must be healthy first (/api/health 200 and the indexed
#      head advancing within about 60 s); otherwise wait, reject nothing. The
#      checkout must be clean and the target commit must carry
#      tools/autodeploy.sh and a deploy.sh that knows DEPLOY_SHA (read from the
#      commit, before anything is checked out); otherwise alert and pause.
#      Then deploy that SHA: `git checkout --detach <sha>`, then
#      `DEPLOY_SHA=<sha> deploy.sh` with no arguments (never --force-replace-cert).
#      An "inflight" marker exists while it runs; if the unit is killed, the next
#      tick alerts and checks the running build (healthy: adopt it; else reject
#      the target, alert and pause).
#   7. health: /api/health answers 200 from the new build (/api/version) on
#      localhost, and the indexed chain head (max block number from /api/blocks)
#      increases. Failure: reject the SHA, roll back to the previous SHA by the
#      same path, health-check again, alert. A schema change during the failed
#      deploy (or a schema that cannot be read) blocks the automatic rollback:
#      alert and pause instead. A failed rollback: alert and pause (no loop).
#
# Usage:  autodeploy.sh               one tick (what the timer runs)
#         autodeploy.sh --status      what is deployed, paused, alerted
#         autodeploy.sh --deploy SHA  by hand: any CI-green SHA on main, even one
#                                     that is not a descendant (a rollback)
#         autodeploy.sh --reject SHA  never deploy SHA automatically
#
# See docs/autodeploy.md. Never deletes data or volumes; never reads or writes
# certificates or .env.

set -u -o pipefail
export GIT_TERMINAL_PROMPT=0

DEPLOY_DIR="${DEPLOY_DIR:-/opt/pdexplorer}"
REPO_URL="${REPO_URL:-https://github.com/Polkadex-Substrate/pdexplorer.git}"
REPO_SLUG="${REPO_SLUG:-Polkadex-Substrate/pdexplorer}"
GITHUB_API="${GITHUB_API:-https://api.github.com}"
CI_WORKFLOW_FILE="${CI_WORKFLOW_FILE:-ci.yml}"
CI_WORKFLOW_NAME="${CI_WORKFLOW_NAME:-CI}"
STATE_DIR="${AUTODEPLOY_STATE_DIR:-/var/lib/pdexplorer-autodeploy}"
CONF_DIR="${AUTODEPLOY_CONF_DIR:-/etc/pdexplorer}"
PAUSE_FILE="$CONF_DIR/autodeploy.paused"
CONF_FILE="$CONF_DIR/autodeploy.env"
# Same default as deploy.sh: a manual deploy.sh run blocks the timer and back.
DEPLOY_LOCK_FILE="${DEPLOY_LOCK_FILE:-/run/lock/pdexplorer-deploy.lock}"
BACKEND_URL="${BACKEND_URL:-http://127.0.0.1:3001}"
BACKEND_CONTAINER="${BACKEND_CONTAINER:-pdexplorer-backend}"
COMPOSE_PROJECT="${COMPOSE_PROJECT_NAME:-pdexplorer}"
# How long the CURRENT build gets to show a healthy, advancing indexer before a deploy.
PRECHECK_TIMEOUT="${PRECHECK_TIMEOUT:-60}"

# ---- logging: journald priorities when run by systemd ------------------------
# All to stderr, so $(...) captures only data. systemd sends both to journald.
_emit() { if [ -n "${JOURNAL_STREAM:-}" ]; then printf '<%s>%s\n' "$1" "$2" >&2; else printf '%s\n' "$2" >&2; fi; }
log()  { _emit 6 "$*"; }
warn() { _emit 4 "WARNING: $*"; }
err()  { _emit 3 "ERROR: $*"; }

now_iso() { date -u +%Y-%m-%dT%H:%M:%SZ; }
is_sha() { printf '%s' "${1:-}" | grep -Eq '^[0-9a-f]{40}$'; }

read_state() { [ -f "$STATE_DIR/$1" ] && head -1 "$STATE_DIR/$1" | tr -d '[:space:]'; return 0; }
write_state() { printf '%s\n' "$2" > "$STATE_DIR/$1.tmp" && mv -f "$STATE_DIR/$1.tmp" "$STATE_DIR/$1"; }
write_status() { printf '%s %s\n' "$(now_iso)" "$*" > "$STATE_DIR/status"; }
hist() {
    local f="$STATE_DIR/history"
    printf '%s\t%s\t%s\t%s\n' "$(now_iso)" "$1" "${2:--}" "${3:-}" >> "$f"
    # small: keep the last 1000 events
    if [ "$(wc -l < "$f")" -gt 1200 ]; then tail -n 1000 "$f" > "$f.tmp" && mv -f "$f.tmp" "$f"; fi
}

# ---- config: /etc/pdexplorer/autodeploy.env, parsed (never sourced) ----------
conf_value() {
    [ -f "$CONF_FILE" ] || return 0
    sed -n "s/^[[:space:]]*$1=//p" "$CONF_FILE" | tail -1 | sed 's/^["'\'']//;s/["'\'']$//' | tr -d ' '
}
load_conf() {
    local k v
    for k in GITHUB_TOKEN ALERT_EMAIL HEALTH_TIMEOUT ADVANCE_TIMEOUT POLL_INTERVAL; do
        if [ -z "${!k:-}" ]; then v="$(conf_value "$k")"; [ -n "$v" ] && printf -v "$k" '%s' "$v"; fi
    done
    HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-600}"; ADVANCE_TIMEOUT="${ADVANCE_TIMEOUT:-600}"; POLL_INTERVAL="${POLL_INTERVAL:-10}"
    for k in HEALTH_TIMEOUT ADVANCE_TIMEOUT POLL_INTERVAL; do
        printf '%s' "${!k}" | grep -Eq '^[1-9][0-9]*$' || { warn "$k='${!k}' is not a positive integer; using the default"; unset "$k"; }
    done
    HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-600}"; ADVANCE_TIMEOUT="${ADVANCE_TIMEOUT:-600}"; POLL_INTERVAL="${POLL_INTERVAL:-10}"
    GITHUB_TOKEN="${GITHUB_TOKEN:-}"; ALERT_EMAIL="${ALERT_EMAIL:-}"
}

# ---- git, always in the canonical checkout ------------------------------------
# core.hooksPath=/dev/null: no hook from the repository ever runs as root.
g() { git -c safe.directory="$DEPLOY_DIR" -c core.hooksPath=/dev/null -C "$DEPLOY_DIR" "$@"; }
is_ancestor() { g merge-base --is-ancestor "$1" "$2" 2>/dev/null; }

remote_tip() {
    local out sha
    out="$(timeout 60 git ls-remote "$REPO_URL" refs/heads/main 2>/dev/null)" || return 1
    sha="$(printf '%s\n' "$out" | awk '$2=="refs/heads/main"{print $1; exit}')"
    is_sha "$sha" || return 1
    printf '%s\n' "$sha"
}

# Fetch main and confirm it is still exactly $1 (main may have moved since
# ls-remote; then the next tick looks at the new tip).
fetch_exact() {
    local got
    if ! timeout 300 git -c safe.directory="$DEPLOY_DIR" -c core.hooksPath=/dev/null -C "$DEPLOY_DIR" fetch --quiet "$REPO_URL" refs/heads/main >/dev/null 2>&1; then
        warn "git fetch of main failed; trying again next tick"
        return 1
    fi
    got="$(g rev-parse FETCH_HEAD 2>/dev/null)"
    if [ "$got" != "$1" ]; then
        log "main moved from $1 to ${got:-?} while fetching; looking again next tick"
        return 1
    fi
}

# ---- the backend, through localhost -------------------------------------------
backend_sha() {
    local v
    v="$(curl -s --max-time 5 "$BACKEND_URL/api/version" 2>/dev/null | sed -n 's/.*"gitSha":"\([^"]*\)".*/\1/p')"
    v="${v%-dirty}"
    printf '%s' "$v" | grep -Eq '^[0-9a-f]{7,40}$' && printf '%s\n' "$v"
    return 0
}
# The indexed chain head: the highest block number the indexer has written
# (/api/blocks lists the newest indexed blocks, from the chain_index indexer).
block_height() {
    curl -s --max-time 10 "$BACKEND_URL/api/blocks" 2>/dev/null | python3 -c '
import json, sys
try:
    b = json.load(sys.stdin).get("blocks") or []
    n = [x["number"] for x in b if isinstance(x, dict) and isinstance(x.get("number"), int)]
    print(max(n) if n else "")
except Exception:
    print("")
' 2>/dev/null
    return 0
}

# Which commit is deployed. First run: the build the backend reports, and only
# that (never HEAD): no running build that resolves to a commit, no baseline.
current_deployed() {
    local d running full
    d="$(read_state deployed)"
    if ! is_sha "$d"; then
        running="$(backend_sha)"
        if [ -z "$running" ]; then
            err "first run: the backend ($BACKEND_URL/api/version) is down or reports no commit (\"unknown\"); no baseline written. Deploy by hand first: sudo bash $DEPLOY_DIR/deploy.sh"
            return 1
        fi
        full="$(g rev-parse --verify --quiet "$running^{commit}" 2>/dev/null)"
        if ! is_sha "$full"; then
            err "first run: the backend reports $running, which is not a commit in $DEPLOY_DIR; no baseline written. Deploy by hand first: sudo bash $DEPLOY_DIR/deploy.sh"
            return 1
        fi
        write_state deployed "$full"
        hist baseline "$full" "first run: the running build"
        log "First run: taking $full as the deployed commit."
        d="$full"
    fi
    printf '%s\n' "$d"
}

# A manual deploy.sh run moved the checkout and the backend runs it: adopt it.
adopt_manual_deploy() {
    local deployed="$1" head running
    head="$(g rev-parse HEAD 2>/dev/null)"
    is_sha "$head" && [ "$head" != "$deployed" ] || return 1
    running="$(backend_sha)"
    [ -n "$running" ] && [ "${head:0:${#running}}" = "$running" ] || return 1
    write_state deployed "$head"
    hist adopted "$head" "deployed by hand (deploy.sh); the backend runs it"
    log "Adopted $head: deployed by hand, and the backend reports it."
    printf '%s\n' "$head"
}

# ---- rejected SHAs -------------------------------------------------------------
is_rejected() { [ -f "$STATE_DIR/rejected" ] && cut -f1 "$STATE_DIR/rejected" | grep -qx "$1"; }
reject() {
    is_rejected "$1" || printf '%s\t%s\t%s\n' "$1" "$(now_iso)" "$2" >> "$STATE_DIR/rejected"
    write_state last-rejected "$1"
    hist rejected "$1" "$2"
}

# ---- the CI verdict for one exact SHA (GitHub REST API) -----------------------
# Prints success | pending | error | <another conclusion: failure, cancelled...>
ci_verdict() {
    local sha="$1" now until body hdr code url authfile="" remaining reset ra verdict
    local -a auth=()
    now="$(date +%s)"
    until="$(read_state ratelimit-until)"
    if printf '%s' "$until" | grep -Eq '^[0-9]+$' && [ "$now" -lt "$until" ]; then
        log "GitHub API rate limit: no call until $(date -u -d "@$until" +%H:%M:%SZ 2>/dev/null || echo "$until")"
        echo error; return
    fi
    body="$STATE_DIR/api-body.json"; hdr="$STATE_DIR/api-headers.txt"
    url="$GITHUB_API/repos/$REPO_SLUG/actions/workflows/$CI_WORKFLOW_FILE/runs?head_sha=$sha&event=push&branch=main&per_page=20"
    if [ -n "$GITHUB_TOKEN" ]; then
        # From a file, so the token is never on a command line (ps) or in a log.
        authfile="$STATE_DIR/.api-auth"
        ( umask 077; printf 'Authorization: Bearer %s\n' "$GITHUB_TOKEN" > "$authfile" )
        auth=(-H "@$authfile")
    fi
    code="$(curl -sS --max-time 20 -o "$body" -D "$hdr" -w '%{http_code}' \
        -H 'Accept: application/vnd.github+json' -H 'X-GitHub-Api-Version: 2022-11-28' \
        -A 'pdexplorer-autodeploy' "${auth[@]}" "$url" 2>/dev/null)" || code="000"
    [ -n "$authfile" ] && rm -f "$authfile"
    remaining="$(sed -n 's/^[Xx]-[Rr]ate[Ll]imit-[Rr]emaining:[[:space:]]*\([0-9]*\).*/\1/p' "$hdr" 2>/dev/null | tail -1)"
    reset="$(sed -n 's/^[Xx]-[Rr]ate[Ll]imit-[Rr]eset:[[:space:]]*\([0-9]*\).*/\1/p' "$hdr" 2>/dev/null | tail -1)"
    ra="$(sed -n 's/^[Rr]etry-[Aa]fter:[[:space:]]*\([0-9]*\).*/\1/p' "$hdr" 2>/dev/null | tail -1)"
    if [ "$code" = "403" ] || [ "$code" = "429" ] || { [ "$code" = "200" ] && [ "$remaining" = "0" ]; }; then
        if [ "$remaining" = "0" ] && [ -n "$reset" ]; then until="$reset"
        elif [ -n "$ra" ]; then until=$((now + ra))
        else until=$((now + 600)); fi
        write_state ratelimit-until "$until"
        if [ "$code" != "200" ]; then
            warn "GitHub API rate limit reached (HTTP $code); no further API call until $(date -u -d "@$until" +%H:%M:%SZ 2>/dev/null || echo "$until")"
            echo error; return
        fi
    fi
    if [ "$code" = "000" ]; then warn "GitHub API unreachable; trying again next tick"; echo error; return; fi
    if [ "$code" != "200" ]; then warn "GitHub API answered HTTP $code; trying again next tick"; echo error; return; fi
    verdict="$(python3 - "$sha" "$CI_WORKFLOW_NAME" "$CI_WORKFLOW_FILE" "$body" "$REPO_SLUG" <<'PY' 2>/dev/null
import json, re, sys
sha, name, wf, path, slug = sys.argv[1:6]
try:
    data = json.load(open(path))
except Exception:
    print("error"); sys.exit(0)
runs = [r for r in (data.get("workflow_runs") or []) if isinstance(r, dict)
        and r.get("head_sha") == sha and r.get("event") == "push" and r.get("head_branch") == "main"
        and r.get("name") == name
        and (r.get("repository") or {}).get("full_name") == slug
        and (r.get("head_repository") or {}).get("full_name") == slug
        and str(r.get("path") or "").split("@")[0] == ".github/workflows/" + wf]
if not runs:
    print("pending"); sys.exit(0)
run = max(runs, key=lambda r: r.get("id") or 0)   # the newest push run decides
if run.get("status") != "completed":
    print("pending"); sys.exit(0)
c = str(run.get("conclusion") or "unknown")
print(c if re.fullmatch(r"[a-z_]+", c) else "unknown")
PY
)"
    printf '%s' "$verdict" | grep -Eq '^[a-z_]+$' || verdict=error
    [ "$verdict" = error ] && warn "could not read the GitHub API answer; trying again next tick"
    echo "$verdict"
}

# ---- schema fingerprint: did a migration run? ----------------------------------
# Migrations run inside the backend at boot (db.js initDb): CREATE ... IF NOT
# EXISTS, ensureColumn (ALTER TABLE ADD COLUMN) and one-shot data migrations
# flagged by kv keys `migration:*`. The fingerprint is sqlite_master plus those
# keys and their values (a migration may advance a value under the same key). Read-only SELECTs, through the running backend container or, if it is
# down (crash-looping), a one-off container of the same service.
SCHEMA_JS="$(cat <<'JS'
const fs = require('fs'), path = require('path');
const { DatabaseSync } = require('node:sqlite');
const p = path.join(process.cwd(), 'data', 'explorer.db');
if (!fs.existsSync(p)) process.exit(3);
const d = new DatabaseSync(p);
const a = d.prepare("SELECT type || '|' || name || '|' || IFNULL(sql, '') AS s FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map(r => r.s);
const k = d.prepare("SELECT key || '|' || value AS s FROM kv WHERE key LIKE 'migration:%' ORDER BY key").all().map(r => 'kv|' + r.s);
d.close();
console.log(a.concat(k).join('\n'));
JS
)"
schema_fingerprint() {
    local out
    out="$(timeout 120 docker exec "$BACKEND_CONTAINER" node --experimental-sqlite -e "$SCHEMA_JS" 2>/dev/null)" || out=""
    if [ -z "$out" ]; then
        out="$(cd "$DEPLOY_DIR" && timeout 300 docker compose -p "$COMPOSE_PROJECT" run --rm --no-deps -T --entrypoint node backend --experimental-sqlite -e "$SCHEMA_JS" 2>/dev/null)" || out=""
    fi
    [ -n "$out" ] && printf '%s\n' "$out" | sha256sum | cut -d' ' -f1
    return 0
}

# ---- alerts: journald (priority crit), a status file, and the explorer's own
# email transport (email.js inside the backend) when ALERT_EMAIL is set --------
EMAIL_JS="const m = await import('/app/email.js'); const r = await m.sendEmail({ to: process.env.AD_TO, subject: process.env.AD_SUBJECT, text: process.env.AD_TEXT, tag: 'autodeploy' }); if (r && r.disabled) { console.error('EMAIL_PROVIDER is disabled'); process.exit(2); }"
alert() {
    local msg="$*"
    _emit 2 "ALERT: $msg"
    printf '%s\t%s\n' "$(now_iso)" "$msg" >> "$STATE_DIR/ALERT"
    hist alert - "$msg"
    write_status "ALERT: $msg"
    [ -n "$ALERT_EMAIL" ] || return 0
    if AD_TO="$ALERT_EMAIL" AD_SUBJECT="[explorer autodeploy] ${msg:0:100}" \
       AD_TEXT="$msg

Host: $(hostname 2>/dev/null || echo unknown). State: $STATE_DIR. Logs: journalctl -u pdexplorer-autodeploy -n 100. Docs: docs/autodeploy.md" \
       timeout 60 docker exec -e AD_TO -e AD_SUBJECT -e AD_TEXT "$BACKEND_CONTAINER" node --input-type=module -e "$EMAIL_JS" >/dev/null 2>&1; then
        log "alert emailed to $ALERT_EMAIL"
    else
        err "the alert email could not be sent (backend down, or EMAIL_PROVIDER disabled); $STATE_DIR/ALERT and this journal hold it"
    fi
}

pause_self() {
    mkdir -p "$CONF_DIR"
    printf 'paused by autodeploy at %s: %s\nRemove this file to resume: sudo rm %s\n' "$(now_iso)" "$1" "$PAUSE_FILE" > "$PAUSE_FILE"
    hist paused - "$1"
}

# ---- deploy one SHA through deploy.sh, then check health -----------------------
# Does commit $1 carry autodeploy: tools/autodeploy.sh, and a deploy.sh that knows
# DEPLOY_SHA? Read from the commit itself, so nothing is checked out to find out.
# (deploy.sh is read into a variable first: `git show | grep -q` could fail
# under pipefail when grep exits early.)
carries_autodeploy() {
    local ds
    g cat-file -e "$1:tools/autodeploy.sh" 2>/dev/null || return 1
    ds="$(g show "$1:deploy.sh" 2>/dev/null)" || return 1
    grep -q DEPLOY_SHA <<<"$ds"
}

# Returns 0 deployed, 1 deploy.sh failed (the commit's fault), 2 not started:
# a dirty checkout, a guard or a checkout failure (RUN_DEPLOY_WHY says which).
RUN_DEPLOY_WHY=""
run_deploy() {
    local sha="$1" logf rc dirty
    RUN_DEPLOY_WHY=""
    if ! dirty="$(g status --porcelain --untracked-files=no 2>/dev/null)"; then
        RUN_DEPLOY_WHY="git status failed in $DEPLOY_DIR"
    elif [ -n "$dirty" ]; then
        RUN_DEPLOY_WHY="the checkout $DEPLOY_DIR has modified tracked files ($(printf '%s' "$dirty" | head -3 | tr '\n' ' ')); see: sudo git -C $DEPLOY_DIR status"
    elif ! carries_autodeploy "$sha"; then
        RUN_DEPLOY_WHY="$sha has no tools/autodeploy.sh, or its deploy.sh does not know DEPLOY_SHA (it would pull main); not checked out"
    elif ! g checkout --detach --quiet "$sha" >/dev/null 2>&1 || [ "$(g rev-parse HEAD 2>/dev/null)" != "$sha" ]; then
        RUN_DEPLOY_WHY="could not check out $sha in $DEPLOY_DIR"
    fi
    if [ -n "$RUN_DEPLOY_WHY" ]; then
        err "$RUN_DEPLOY_WHY"
        return 2
    fi
    mkdir -p "$STATE_DIR/logs"
    logf="$STATE_DIR/logs/deploy-$(date -u +%Y%m%dT%H%M%SZ)-${sha:0:12}.log"
    log "Running deploy.sh for $sha (output: $logf)"
    # No arguments: never --force-replace-cert. Certificate switches from the
    # caller's environment are dropped too.
    ( cd "$DEPLOY_DIR" && env -u RUN_LETSENCRYPT -u INTERACTIVE -u FORCE -u DEPLOY_FORCE_REPLACE_CERT \
        PDX_DEPLOY_LOCK_HELD=1 DEPLOY_SHA="$sha" DEPLOY_DIR="$DEPLOY_DIR" bash "$DEPLOY_DIR/deploy.sh" ) \
        > "$logf" 2>&1 < /dev/null
    rc=$?
    # keep the newest 30 deploy logs (our own files only)
    ls -1t "$STATE_DIR"/logs/deploy-*.log 2>/dev/null | tail -n +31 | while read -r f; do rm -f "$f"; done
    if [ "$rc" != 0 ]; then
        err "deploy.sh exited $rc for $sha; last lines of $logf:"
        tail -n 15 "$logf" | sed 's/^/    /'
        return 1
    fi
}

HEALTH_WHY=""
healthy() {
    local sha="$1" want="${1:0:12}" tries i code="" ver="" h0="" h ok=0
    tries=$(( (HEALTH_TIMEOUT + POLL_INTERVAL - 1) / POLL_INTERVAL ))
    for ((i = 0; i < tries; i++)); do
        code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$BACKEND_URL/api/health" 2>/dev/null)" || true
        ver="$(backend_sha)"
        if [ "$code" = "200" ] && [ "$ver" = "$want" ]; then ok=1; break; fi
        sleep "$POLL_INTERVAL"
    done
    if [ "$ok" != 1 ]; then
        HEALTH_WHY="/api/health did not answer 200 from build $want within ${HEALTH_TIMEOUT}s (last: HTTP ${code:-none}, build ${ver:-none})"
        return 1
    fi
    h0="$(block_height)"
    ok=0
    tries=$(( (ADVANCE_TIMEOUT + POLL_INTERVAL - 1) / POLL_INTERVAL ))
    for ((i = 0; i < tries; i++)); do
        sleep "$POLL_INTERVAL"
        h="$(block_height)"
        if [ -z "$h0" ]; then h0="$h"; continue; fi
        if [ -n "$h" ] && [ "$h" -gt "$h0" ] 2>/dev/null; then ok=1; break; fi
    done
    if [ "$ok" != 1 ]; then
        HEALTH_WHY="the indexer did not advance: indexed head stayed at ${h0:-unknown} for ${ADVANCE_TIMEOUT}s"
        return 1
    fi
    log "Healthy: /api/health 200 from $want; indexed head $h0 -> $h"
}

# The build running NOW: /api/health 200 and the indexed head advancing within
# PRECHECK_TIMEOUT. If it is not healthy, a failed deploy could not be told apart
# from a site that was already down, so an automatic deploy waits.
current_build_ok() {
    local code h0 h="" i tries
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$BACKEND_URL/api/health" 2>/dev/null)" || true
    if [ "$code" != "200" ]; then HEALTH_WHY="/api/health answered HTTP ${code:-none}"; return 1; fi
    h0="$(block_height)"
    tries=$(( (PRECHECK_TIMEOUT + POLL_INTERVAL - 1) / POLL_INTERVAL ))
    for ((i = 0; i < tries; i++)); do
        sleep "$POLL_INTERVAL"
        h="$(block_height)"
        if [ -z "$h0" ]; then h0="$h"; continue; fi
        if [ -n "$h" ] && [ "$h" -gt "$h0" ] 2>/dev/null; then return 0; fi
    done
    HEALTH_WHY="the indexed head stayed at ${h0:-unknown} for ${PRECHECK_TIMEOUT}s"
    return 1
}

# $3: "auto" (the timer) or "by-hand". The marker $STATE_DIR/inflight
# ("<target> <previous>") exists from just before deploy.sh until this returns,
# whatever it returns; if it is still there at the next tick, the unit was killed.
deploy_and_verify() {
    local rc
    _deploy_and_verify "$@"; rc=$?
    rm -f "$STATE_DIR/inflight"
    return "$rc"
}
_deploy_and_verify() {
    local target="$1" prev="$2" mode="${3:-auto}" why before after rc
    if [ "$mode" = auto ] && ! current_build_ok; then
        log "Not deploying $target yet: the current build is not healthy ($HEALTH_WHY). Waiting; $target is not rejected."
        write_status "waiting: the current build is not healthy ($HEALTH_WHY); $target not deployed yet"
        return 0
    fi
    before="$(schema_fingerprint)"
    hist deploying "$target" "previous $prev"
    log "Deploying $target (previous $prev)"
    write_state inflight "$target $prev"
    run_deploy "$target"; rc=$?
    if [ "$rc" = 2 ]; then
        pause_self "the deploy of $target did not start: $RUN_DEPLOY_WHY"
        alert "Deploy of $target did not start: $RUN_DEPLOY_WHY. Nothing was built; $target is not rejected and nothing was rolled back. Autodeploy is paused; fix it, then resume: sudo rm $PAUSE_FILE"
        return 1
    elif [ "$rc" != 0 ]; then
        why="deploy.sh failed"
    elif ! healthy "$target"; then
        why="$HEALTH_WHY"
    else
        write_state deployed "$target"
        hist deployed "$target" "healthy"
        write_status "ok: deployed $target"
        log "Deployed $target."
        return 0
    fi
    err "Deploy of $target failed: $why"
    reject "$target" "$why"
    after="$(schema_fingerprint)"
    if [ -z "$before" ] || [ -z "$after" ]; then
        pause_self "deploy of $target failed and the schema could not be read"
        alert "Deploy of $target failed ($why). The database schema could not be read before or after, so a migration may have run: NOT rolling back automatically. Autodeploy is paused. Roll back by hand after checking: sudo $DEPLOY_DIR/tools/autodeploy.sh --deploy $prev"
        return 1
    fi
    if [ "$before" != "$after" ]; then
        pause_self "deploy of $target failed after a schema migration ran"
        alert "Deploy of $target failed ($why). A database migration ran during it (schema or migration markers changed), so rolling back automatically is not safe: NOT rolling back. Autodeploy is paused. Decide by hand; rollback: sudo $DEPLOY_DIR/tools/autodeploy.sh --deploy $prev"
        return 1
    fi
    log "Rolling back to $prev"
    hist rollback "$prev" "after $target failed"
    run_deploy "$prev"; rc=$?
    if [ "$rc" = 2 ]; then
        pause_self "deploy of $target failed and the rollback to $prev could not start"
        alert "Deploy of $target failed ($why) and the rollback to $prev did not start: $RUN_DEPLOY_WHY. Autodeploy is paused; the site needs a human. Logs: $STATE_DIR/logs"
        return 1
    fi
    if [ "$rc" = 0 ] && healthy "$prev"; then
        write_state deployed "$prev"
        hist deployed "$prev" "rollback, healthy"
        alert "Deploy of $target failed ($why). Rolled back to $prev, which is healthy. $target is rejected and will not be retried."
        return 1
    fi
    pause_self "deploy of $target failed and the rollback to $prev failed"
    alert "Deploy of $target failed ($why) AND the rollback to $prev failed (${HEALTH_WHY:-deploy.sh failed}). Autodeploy is paused; the site needs a human. Logs: $STATE_DIR/logs"
    return 1
}

# ---- an interrupted deploy (the unit was killed or timed out mid-deploy) ---------
recover_inflight() {
    local target="" prev="" running full="" why
    read -r target prev < "$STATE_DIR/inflight" || true
    alert "The deploy of ${target:-?} (previous ${prev:-?}) was interrupted: the unit was killed or timed out. Checking the build the backend runs now."
    running="$(backend_sha)"
    [ -n "$running" ] && full="$(g rev-parse --verify --quiet "$running^{commit}" 2>/dev/null)"
    HEALTH_WHY=""
    if is_sha "$full" && healthy "$full"; then
        write_state deployed "$full"
        hist recovered "$full" "after the interrupted deploy of ${target:-?}; healthy"
        rm -f "$STATE_DIR/inflight"
        write_status "ok: recovered after an interrupted deploy; $full is healthy"
        log "Recovered: $full is running and healthy; it is the deployed commit."
        return 0
    fi
    why="${HEALTH_WHY:-the backend reports no build that resolves to a commit (${running:-none})}"
    is_sha "$target" && reject "$target" "interrupted deploy; unhealthy afterwards ($why)"
    rm -f "$STATE_DIR/inflight"
    pause_self "the deploy of ${target:-?} was interrupted and the site is not healthy"
    alert "The interrupted deploy of ${target:-?} left the site unhealthy ($why). ${target:-?} is rejected. Autodeploy is paused; the site needs a human. Rollback: sudo $DEPLOY_DIR/tools/autodeploy.sh --deploy ${prev:-<good-sha>}"
    return 1
}

# ---- one tick ------------------------------------------------------------------
tick() {
    local deployed tip v adopted
    if [ -f "$STATE_DIR/inflight" ]; then recover_inflight; return $?; fi
    deployed="$(current_deployed)" || { err "cannot tell which commit is deployed ($DEPLOY_DIR)"; return 1; }
    adopted="$(adopt_manual_deploy "$deployed")" && deployed="$adopted"
    tip="$(remote_tip)" || { warn "git ls-remote $REPO_URL failed; trying again next tick"; return 0; }
    [ "$tip" = "$deployed" ] && return 0
    is_rejected "$tip" && return 0
    fetch_exact "$tip" || return 0
    if ! is_ancestor "$deployed" "$tip"; then
        reject "$tip" "not a descendant of the deployed $deployed"
        alert "main is $tip, which is not a descendant of the deployed $deployed (force-push?). Refused. If it is intended: sudo $DEPLOY_DIR/tools/autodeploy.sh --deploy $tip"
        return 1
    fi
    v="$(ci_verdict "$tip")"
    case "$v" in
        success) ;;
        pending) log "CI for $tip has not finished; asking again next tick"; return 0 ;;
        error) return 0 ;;
        *) reject "$tip" "CI concluded $v"
           warn "CI for $tip concluded '$v': rejected, it will never be deployed automatically"
           write_status "rejected $tip: CI $v"
           return 0 ;;
    esac
    deploy_and_verify "$tip" "$deployed" auto
}

by_hand_deploy() {
    local sha="$1" deployed fh v
    deployed="$(current_deployed)" || { err "cannot tell which commit is deployed"; return 1; }
    if ! timeout 300 git -c safe.directory="$DEPLOY_DIR" -c core.hooksPath=/dev/null -C "$DEPLOY_DIR" fetch --quiet "$REPO_URL" refs/heads/main >/dev/null 2>&1; then
        err "git fetch of main failed"; return 1
    fi
    fh="$(g rev-parse FETCH_HEAD 2>/dev/null)"
    if ! is_ancestor "$sha" "$fh"; then err "$sha is not on main"; return 1; fi
    v="$(ci_verdict "$sha")"
    if [ "$v" != success ]; then err "CI for $sha is '$v', not success; not deploying"; return 1; fi
    hist by-hand "$sha" "operator --deploy (descendant check skipped)"
    log "By hand: deploying $sha (the descendant and current-build checks are skipped)"
    deploy_and_verify "$sha" "$deployed" by-hand
}

status() {
    echo "deployed:      $(read_state deployed || true)"
    echo "last rejected: $(read_state last-rejected || true)"
    if [ -f "$PAUSE_FILE" ]; then echo "paused:        yes ($(head -1 "$PAUSE_FILE"))"; else echo "paused:        no"; fi
    if [ -f "$STATE_DIR/ALERT" ]; then echo "alert:         yes, $STATE_DIR/ALERT:"; tail -n 3 "$STATE_DIR/ALERT" | sed 's/^/    /'; else echo "alert:         none"; fi
    [ -f "$STATE_DIR/status" ] && echo "status:        $(cat "$STATE_DIR/status")"
    if [ -f "$STATE_DIR/history" ]; then echo "recent:"; tail -n 10 "$STATE_DIR/history" | sed 's/^/    /'; fi
    return 0
}

usage() {
    cat <<'EOF'
Usage: autodeploy.sh               one tick (what the timer runs)
       autodeploy.sh --status      what is deployed, paused, alerted
       autodeploy.sh --deploy SHA  by hand: a CI-green SHA on main, descendant or not
       autodeploy.sh --reject SHA  never deploy SHA automatically
EOF
}

main() {
    local mode=tick arg=""
    case "${1:-}" in
        "") ;;
        --status) mode=status ;;
        --deploy|--reject) mode="${1#--}"; arg="${2:-}"
            is_sha "$arg" || { echo "$1 needs a full 40-character commit SHA (git rev-parse <ref>)" >&2; return 2; } ;;
        -h|--help) usage; return 0 ;;
        *) usage >&2; return 2 ;;
    esac
    ( umask 077; mkdir -p "$STATE_DIR/logs" ) || { err "cannot create $STATE_DIR"; return 1; }
    load_conf
    if [ "$mode" = status ]; then status; return 0; fi
    if [ "$mode" = tick ] && [ -f "$PAUSE_FILE" ]; then
        log "paused ($PAUSE_FILE: $(head -1 "$PAUSE_FILE" 2>/dev/null)); doing nothing"
        return 0
    fi
    # As deploy.sh opens it: for append, else read-only (a lock file another user
    # created in the sticky /run/lock cannot be opened for writing, even by root).
    if ! { { exec 9>>"$DEPLOY_LOCK_FILE"; } 2>/dev/null || { exec 9<"$DEPLOY_LOCK_FILE"; } 2>/dev/null; }; then
        err "cannot open the lock $DEPLOY_LOCK_FILE"; return 1
    fi
    if ! flock -n 9; then
        log "another deploy holds the lock $DEPLOY_LOCK_FILE (a manual deploy.sh or an earlier tick); skipping"
        [ "$mode" = tick ] && return 0
        return 1
    fi
    case "$mode" in
        tick) tick ;;
        deploy) by_hand_deploy "$arg" ;;
        reject) reject "$arg" "rejected by hand"; log "$arg will not be deployed automatically" ;;
    esac
}

# One line, so bash has read all of it before a checkout replaces this file.
main "$@"; exit $?
