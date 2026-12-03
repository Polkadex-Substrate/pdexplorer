#!/bin/bash

# Exit immediately if a command exits with a non-zero status
set -e

# ---- Arguments ---------------------------------------------------------------
# The only way to replace an existing certificate is --force-replace-cert on
# THIS command line. It is deliberately not an environment variable: a FORCE=1
# left in .env, exported in a shell or kept by `sudo -E` must never replace a
# certificate (a Cloudflare Origin cert is not recoverable from this script).
DEPLOY_FORCE_REPLACE_CERT=0
for _arg in "$@"; do
    case "$_arg" in
        --force-replace-cert) DEPLOY_FORCE_REPLACE_CERT=1 ;;
        *) echo "ERROR: unknown argument '$_arg'. The only argument is --force-replace-cert." >&2; exit 2 ;;
    esac
done

# ---- Unattended by default --------------------------------------------------
# This script never asks a question. Stdin is closed, so anything that still
# tries to read gets EOF and fails visibly instead of waiting. INTERACTIVE=1 is
# the one explicit opt-in: it keeps the terminal on stdin and lets sudo ask for
# its password. It does NOT bring back any prompt about certificates: replacing
# an existing certificate needs the --force-replace-cert argument, never a keystroke.
if [ "${INTERACTIVE:-0}" != "1" ]; then
    exec </dev/null
fi
# git: no username/password prompt, no merge-message editor.
export GIT_TERMINAL_PROMPT=0 GIT_EDITOR=true GIT_MERGE_AUTOEDIT=no
export GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes}"

# ---- DEPLOY_SHA: deploy one exact commit (tools/autodeploy.sh) ---------------
# Unset (every manual run): `git pull origin main`, exactly as before.
# Set: check out that commit, detached, and never pull. The autodeploy timer
# decides WHICH commit (CI green on main) and must not have deploy.sh pull a
# newer, unchecked main behind its back. A full 40-hex SHA only: anything else
# (a branch name, a short SHA, shell text) stops here, before any work.
if [ -n "${DEPLOY_SHA:-}" ] && ! printf '%s' "$DEPLOY_SHA" | grep -Eq '^[0-9a-f]{40}$'; then
    echo "ERROR: DEPLOY_SHA must be a full 40-character lowercase hex commit SHA, got '$DEPLOY_SHA'." >&2
    exit 2
fi

# ---- One deploy at a time ----------------------------------------------------
# The same lock file as tools/autodeploy.sh, so a manual run and the timer never
# overlap: the timer skips its tick while this is held, and this waits (up to
# DEPLOY_LOCK_WAIT seconds, default 30 minutes) while the timer deploys. The
# timer sets PDX_DEPLOY_LOCK_HELD=1 when it calls this script: it already holds
# the lock, and taking it again on a new descriptor would wait for itself.
DEPLOY_LOCK_FILE="${DEPLOY_LOCK_FILE:-/run/lock/pdexplorer-deploy.lock}"
if [ "${PDX_DEPLOY_LOCK_HELD:-0}" = "1" ]; then
    :
elif ! command -v flock >/dev/null 2>&1; then
    echo "--> WARNING: flock not found; deploying without the deploy lock."
elif { exec 9>>"$DEPLOY_LOCK_FILE"; } 2>/dev/null || { exec 9<"$DEPLOY_LOCK_FILE"; } 2>/dev/null; then
    if ! flock -n 9; then
        echo "--> Another deploy holds $DEPLOY_LOCK_FILE (the autodeploy timer or a second deploy.sh). Waiting up to ${DEPLOY_LOCK_WAIT:-1800}s..."
        if ! flock -w "${DEPLOY_LOCK_WAIT:-1800}" 9; then
            echo "ERROR: $DEPLOY_LOCK_FILE is still locked; nothing was changed. Check: sudo journalctl -u pdexplorer-autodeploy -n 50" >&2
            exit 1
        fi
    fi
else
    echo "--> WARNING: cannot open $DEPLOY_LOCK_FILE; deploying without the deploy lock."
fi

# apt, through sudo (which drops the environment, hence `env`):
#   DEBIAN_FRONTEND=noninteractive  no debconf dialogs
#   NEEDRESTART_MODE=l, NEEDRESTART_SUSPEND=1  Ubuntu 22.04/24.04 needrestart
#       neither opens its dialog nor restarts services behind the running site
#   --force-confdef/--force-confold  a changed config file never prompts
#   DPkg::Lock::Timeout=120  wait up to two minutes for a dpkg lock (unattended-upgrades
#       holds it for a while) instead of failing at once
apt_noninteractive() {
    sudo env DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l NEEDRESTART_SUSPEND=1 apt-get -o DPkg::Lock::Timeout=120 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold "$@"
}

echo "========================================"
echo " Starting Polkadex Explorer Deployment"
echo "========================================"

# ---- Preflight: sudo, then the two facts the old script got wrong ----------
DEPLOY_SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ ! -f "$DEPLOY_SCRIPT_DIR/tools/deploy-detect.sh" ]; then
    echo "ERROR: $DEPLOY_SCRIPT_DIR/tools/deploy-detect.sh is missing; cannot run the preflight checks."
    echo "       This copy of deploy.sh is not next to the rest of the checkout. Run it from the checkout"
    echo "       (for example: sudo bash /opt/pdexplorer/deploy.sh), or update the checkout first with"
    echo "       'git pull' (cd /opt/pdexplorer && git pull) if it is older than this script."
    exit 1
fi
. "$DEPLOY_SCRIPT_DIR/tools/deploy-detect.sh"

REPO_URL="${REPO_URL:-https://github.com/Polkadex-Substrate/pdexplorer.git}"
DEPLOY_DIR="${DEPLOY_DIR:-/opt/pdexplorer}"

# Fail at the START, in one line, rather than stop half way at a password prompt.
SUDO_STATE="$(deploy_sudo_state)"
case "$SUDO_STATE" in
    root|passwordless) ;;
    *)
        if [ "${INTERACTIVE:-0}" != "1" ]; then
            echo "ERROR: sudo needs a password or is not available ($SUDO_STATE) and this deploy never prompts: run it as root (sudo bash $0), give this user passwordless sudo, or set INTERACTIVE=1."
            exit 1
        fi
        ;;
esac

# What is installed already, decided generously (see tools/deploy-detect.sh).
deploy_detect_docker || true
case "$DOCKER_DETECT" in
    binary:*) PATH="${DOCKER_DETECT#binary:}"; PATH="${PATH%/*}:$PATH"; export PATH ;;
esac
PRE_CERTBOT="${CERTBOT_PATH:-$(deploy_env_value "$DEPLOY_DIR/.env" CERTBOT_PATH)}"
PRE_CERTBOT="${PRE_CERTBOT:-./certbot}"
case "$PRE_CERTBOT" in /*) ;; *) PRE_CERTBOT="$DEPLOY_DIR/${PRE_CERTBOT#./}" ;; esac
PRE_DOMAIN="${DOMAIN:-$(deploy_env_value "$DEPLOY_DIR/.env" DOMAIN)}"
deploy_detect_cert "$PRE_CERTBOT" "$PRE_DOMAIN" || true
# One line to paste back if a deploy ever does something unexpected.
deploy_summary_line "$PRE_CERTBOT" "$PRE_DOMAIN"

# Detect OS
if [ -f /etc/os-release ]; then
    . /etc/os-release
    OS=$ID
else
    echo "Cannot detect OS. /etc/os-release not found."
    exit 1
fi

echo "--> Detected OS: $OS"

# 1. Update system packages and install prerequisites
echo "--> Updating system packages..."
if [ "$OS" = "ubuntu" ] || [ "$OS" = "debian" ]; then
    apt_noninteractive update -y
    apt_noninteractive install -y apt-transport-https ca-certificates curl software-properties-common git
elif [ "$OS" = "centos" ] || [ "$OS" = "rhel" ] || [ "$OS" = "almalinux" ] || [ "$OS" = "rocky" ]; then
    sudo yum update -y
    sudo yum install -y yum-utils git
else
    echo "Unsupported OS: $OS. Please install Docker and Git manually."
    exit 1
fi

# 2. Install Docker only if NOTHING says it is installed. On a box that already
#    runs Docker, this block used to run on every deploy: it re-downloaded the
#    apt signing key (a prompt) and ran the package install (which can upgrade
#    Docker and restart the running containers).
if ! deploy_detect_docker
then
    echo "--> Docker not found (no binary on PATH or in the usual places, no docker.service). Installing Docker..."
    if [ "$OS" = "ubuntu" ] || [ "$OS" = "debian" ]; then
        # Modern keyring method. `apt-key` was removed in Ubuntu 24.04 /
        # Debian 12+, so the old `apt-key add` path fails on any current box.
        sudo install -m 0755 -d /etc/apt/keyrings
        curl -fsSL "https://download.docker.com/linux/$OS/gpg" | sudo gpg --batch --yes --dearmor -o /etc/apt/keyrings/docker.gpg
        sudo chmod a+r /etc/apt/keyrings/docker.gpg
        echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/$OS $(lsb_release -cs) stable" \
            | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
        apt_noninteractive update -y
        apt_noninteractive install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
    elif [ "$OS" = "centos" ] || [ "$OS" = "rhel" ] || [ "$OS" = "almalinux" ] || [ "$OS" = "rocky" ]; then
        sudo yum-config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo
        sudo yum install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
    fi
    
    sudo systemctl enable docker
    sudo systemctl start docker
    # Add current user to docker group (requires logout/login to take effect for non-sudo)
    sudo usermod -aG docker $USER
    echo "--> Docker installed successfully."
else
    echo "--> Docker is already installed (found by: $DOCKER_DETECT). Not touching the Docker packages."
fi

# 3. Ensure Docker Compose is available. Prefer the v2 plugin (`docker compose`,
#    installed above via docker-compose-plugin); fall back to the legacy
#    standalone binary only if neither is present.
if docker compose version &> /dev/null; then
    echo "--> Docker Compose plugin present (docker compose)."
elif command -v docker-compose &> /dev/null; then
    echo "--> Legacy docker-compose binary present."
else
    echo "--> Installing Docker Compose plugin..."
    apt_noninteractive install -y docker-compose-plugin 2>/dev/null || {
        echo "--> Plugin unavailable; installing standalone docker-compose binary."
        sudo curl -L "https://github.com/docker/compose/releases/download/v2.24.5/docker-compose-$(uname -s)-$(uname -m)" -o /usr/local/bin/docker-compose
        sudo chmod +x /usr/local/bin/docker-compose
    }
fi

# 4. Clone or pull the repository into ONE canonical, ABSOLUTE location.
#
# This used to be a RELATIVE `REPO_DIR="pdexscan"`, which made the deployment
# location depend on your shell's cwd. Running the script from inside an
# existing checkout at /opt/pdexplorer found no ./pdexscan and cloned a SECOND
# full copy at /opt/pdexplorer/pdexscan. Two checkouts meant two certbot
# directories, two .env files, and a Compose project name that changed with cwd
# — between them the cause of a container-name conflict, a cert-path mixup, and
# a 521 outage, all in one day.
#
# DEPLOY_DIR is absolute and overridable; the script always operates there
# regardless of where it is invoked from.
# Audit F-030: default to the CANONICAL remote. The old default pointed at
# the personal pdexscan fork — a fresh VPS would clone (and `reset --hard` to)
# whatever that repo contains, a supply-chain hijack waiting to happen.
# REPO_URL and DEPLOY_DIR are set in the preflight at the top of this script.

if [ -d "$DEPLOY_DIR/.git" ] && [ -n "${DEPLOY_SHA:-}" ]; then
    echo "--> Repository exists at $DEPLOY_DIR. Deploying exactly $DEPLOY_SHA (DEPLOY_SHA: no pull)..."
    cd "$DEPLOY_DIR"
    git cat-file -e "$DEPLOY_SHA^{commit}" 2>/dev/null || git fetch --quiet origin main
    # No -f: a modified tracked file stops the checkout, as it stops `git pull`.
    git checkout --detach --quiet "$DEPLOY_SHA"
    if [ "$(git rev-parse HEAD)" != "$DEPLOY_SHA" ]; then
        echo "ERROR: HEAD is $(git rev-parse HEAD) after checking out $DEPLOY_SHA; not building." >&2
        exit 1
    fi
elif [ -d "$DEPLOY_DIR/.git" ]; then
    echo "--> Repository exists at $DEPLOY_DIR. Pulling latest changes..."
    cd "$DEPLOY_DIR"
    git pull --no-edit origin main
elif [ -n "${DEPLOY_SHA:-}" ]; then
    echo "ERROR: DEPLOY_SHA needs an existing checkout at $DEPLOY_DIR; run deploy.sh once without it first." >&2
    exit 1
elif [ -e "$DEPLOY_DIR" ] && [ -n "$(ls -A "$DEPLOY_DIR" 2>/dev/null)" ]; then
    # Non-empty but not a git checkout — refuse rather than clone into it or
    # clone a nested copy beside it. Both are how the duplicate arose.
    echo "ERROR: $DEPLOY_DIR exists, is not empty, and is not a git checkout."
    echo "       Refusing to guess. Either make it a checkout of $REPO_URL,"
    echo "       or set DEPLOY_DIR=/path/to/checkout and re-run."
    exit 1
else
    echo "--> Cloning repository into $DEPLOY_DIR..."
    git clone "$REPO_URL" "$DEPLOY_DIR"
    cd "$DEPLOY_DIR"
fi

# 4.5 Require a REAL .env — never fall back to example defaults.
#
# This used to `cp .env.example .env` and carry on. That converted a
# misconfiguration into a SILENT one: a fresh checkout received a template
# .env and the whole stack came up looking perfectly healthy while
#   * EMAIL_PROVIDER / POSTMARK_TOKEN sat commented out, so governance email
#     alerts stopped going out with no error anywhere, and
#   * ALLOWED_ORIGINS lacked the production origins, so polkadex.ee was
#     CORS-blocked from calling the API.
# Nothing crashed, so nothing got noticed. Failing loudly at deploy time is far
# cheaper than discovering it from user reports days later.
if [ ! -f .env ]; then
    echo "ERROR: no .env found in $(pwd) — refusing to start with example defaults."
    echo
    echo "  A template lives at .env.example. Create a real config with:"
    echo "      cp .env.example .env && \${EDITOR:-nano} .env"
    echo
    echo "  At minimum set: DOMAIN, LETSENCRYPT_EMAIL, DATA_PATH, ALLOWED_ORIGINS."
    echo "  DATA_PATH matters most: pointing it at the wrong directory makes the"
    echo "  backend re-index the entire chain from scratch."
    exit 1
fi

# An UNEDITED copy of the template is the same failure wearing a disguise —
# the file exists, so the check above passes, but every value is a default.
if [ -f .env.example ] && cmp -s .env .env.example; then
    echo "ERROR: .env is byte-identical to .env.example — refusing to start with example defaults."
    echo "       Edit .env with this deployment's real values first"
    echo "       (DOMAIN, DATA_PATH, ALLOWED_ORIGINS, email provider credentials)."
    exit 1
fi

# ---- Audit F-189: take the cert path from the file compose takes it from ----
#
# Everything below referenced ${CERTBOT_PATH:-./certbot}, but this script never
# read .env — so CERTBOT_PATH was always unset here and the ./certbot fallback
# always won. Compose, meanwhile, interpolates CERTBOT_PATH *from .env*. Two
# readers, one variable, and they only agreed because ./certbot resolves to
# /opt/pdexplorer/certbot after the `cd "$DEPLOY_DIR"` above — which is exactly
# the value provision writes. Change CERTBOT_PATH in .env and this script starts
# inspecting an empty directory: the "existing certificate found" check answers
# no, it runs init-letsencrypt.sh, and that OVERWRITES the live Cloudflare
# Origin cert with a self-signed placeholder. Full (Strict) then 526s.
#
# Parsed, not sourced. .env holds POSTMARK_TOKEN, CMC_API_KEY and DIAG_TOKEN;
# `. ./.env` would execute whatever is in it and export the lot into every
# child process this script spawns.
env_value() {
    # env_value <KEY> — last non-commented assignment, quotes and spaces stripped.
    [ -f .env ] || return 0
    sed -n "s/^[[:space:]]*$1=//p" .env | tail -1 | sed 's/^["'\'']//;s/["'\'']$//' | tr -d ' '
}
CERTBOT_PATH="${CERTBOT_PATH:-$(env_value CERTBOT_PATH)}"
CERTBOT_PATH="${CERTBOT_PATH:-./certbot}"
DOMAIN="${DOMAIN:-$(env_value DOMAIN)}"
# HOST path vs CONTAINER path — they are not the same string and confusing them
# has burned real debugging time. compose bind-mounts $CERTBOT_PATH/conf onto
# /etc/letsencrypt inside the frontend container; the host has no
# /etc/letsencrypt at all. Print both so the operator never has to guess which
# one an error message meant.
echo "--> Cert tree: $CERTBOT_PATH/conf (host)  ->  /etc/letsencrypt (frontend container)"
if [ -n "$DOMAIN" ]; then
    echo "    key: $CERTBOT_PATH/conf/live/$DOMAIN/privkey.pem (host) = /etc/letsencrypt/live/$DOMAIN/privkey.pem (container)"
fi

# 5. Build and deploy Docker containers
echo "--> Initializing Let's Encrypt certificates..."
# ---- TLS certificates ------------------------------------------------------
# Only bootstrap certs when there ISN'T already a usable one.
#
# This deployment serves a CLOUDFLARE ORIGIN certificate, installed by the
# `cf-origin-cert` phase of provision-ubuntu.sh — certbot never runs. Executing
# init-letsencrypt.sh on top of that is destructive in two ways:
#   1. it re-downloads options-ssl-nginx.conf + ssl-dhparams.pem from certbot's
#      repo. Those URLs now 404, and the old `curl -s` wrote the literal body
#      "404: Not Found" over the good files provision had generated — nginx
#      then died with `[emerg] unexpected end of file` and the site returned
#      Cloudflare 521;
#   2. answering "y" at its prompt replaces the origin cert with a SELF-SIGNED
#      placeholder, which Cloudflare Full (Strict) rejects with 526.
# Neither is recoverable by re-running the deploy, so skip the whole step when
# a certificate is already in place (RUN_LETSENCRYPT=1 and --force-replace-cert: see below).
#
# Invoked via `bash` rather than `chmod +x && ./script`: the file is committed
# mode 100644, so chmod flipped it to 100755, which git counts as a local
# modification and which aborted the NEXT `git pull` — running the deploy made
# the next deploy impossible.
#
# Unattended: init-letsencrypt.sh is always called with NONINTERACTIVE=1, in
# which mode it keeps an existing certificate and exits 0 instead of asking
# whether to replace it. The switches, in one place:
#   (none)            certificate present: skip. Absent: bootstrap.
#   RUN_LETSENCRYPT=1 also run init-letsencrypt.sh when a certificate is present
#                     for $DOMAIN. In practice that is a no-op: init-letsencrypt.sh
#                     finds the certificate, says it is keeping it and exits 0
#                     BEFORE it fetches TLS parameter files or touches docker.
#   --force-replace-cert (argument to this script) REPLACES the certificate.
#                     The only way to replace one; never a keystroke, and never
#                     FORCE=1 from the environment or .env (those are ignored).
#                     The decision reaches init-letsencrypt.sh as
#                     DEPLOY_FORCE_REPLACE_CERT, which .env cannot override.
# "Present" is decided by deploy_detect_cert (tools/deploy-detect.sh): the same
# exact-path test init-letsencrypt.sh uses, then the glob, then `sudo -n test`.
# A certificate tree this user cannot read is NOT "absent": we say so and keep
# what is there rather than bootstrap over it.
deploy_detect_cert "$CERTBOT_PATH" "$DOMAIN" && CERT_RC=0 || CERT_RC=$?
echo "--> Certificate check: $CERT_DETECT ($CERT_DETECT_PATH)"
if [ "$DEPLOY_FORCE_REPLACE_CERT" = "1" ]; then
    echo "--> --force-replace-cert: REPLACING the certificate for ${DOMAIN:-?}. A real Cloudflare Origin cert is not recoverable from this script."
    NONINTERACTIVE=1 DEPLOY_FORCE_REPLACE_CERT=1 bash ./init-letsencrypt.sh
elif [ "$CERT_RC" = "0" ]; then
    echo "--> Existing certificate found, skipping bootstrap."
    echo "    (Cloudflare Origin cert setup. RUN_LETSENCRYPT=1 runs init-letsencrypt.sh, which keeps it; --force-replace-cert replaces it.)"
    # Audit F-024: "a cert exists" is not "a cert Cloudflare will accept".
    # init-letsencrypt.sh writes a SELF-SIGNED placeholder, and this skip used
    # to treat that placeholder as done — under Full (Strict) that is a 526.
    # Warn loudly (don't abort: Flexible-mode setups do run on placeholders).
    for pem in "$CERTBOT_PATH"/conf/live/*/fullchain.pem; do
        if [ ! -r "$pem" ]; then
            echo "    (issuer not checked: the certificate file is not readable by $(id -un))"
            break
        fi
        issuer="$(openssl x509 -in "$pem" -noout -issuer 2>/dev/null || true)"
        case "$issuer" in
            *"Let's Encrypt"*|*"CloudFlare Origin"*|*"Cloudflare Origin"*) ;;
            *) echo "    WARNING: $pem issuer is not Let's Encrypt / Cloudflare Origin CA:"
               echo "             ${issuer:-unreadable} — Cloudflare Full (Strict) will 526 on this."
               echo "             Run provision-ubuntu.sh cf-origin-cert (or a real certonly) to replace it." ;;
        esac
    done
    if [ "${RUN_LETSENCRYPT:-0}" = "1" ]; then
        if [ "$CERT_DETECT" = "exact" ]; then
            NONINTERACTIVE=1 DEPLOY_FORCE_REPLACE_CERT=0 bash ./init-letsencrypt.sh
        else
            echo "--> RUN_LETSENCRYPT=1 ignored: the certificate was found as '$CERT_DETECT', which init-letsencrypt.sh cannot see as this user, and it would bootstrap over it. Run as root, or use --force-replace-cert to replace it deliberately."
        fi
    fi
elif [ "$CERT_RC" = "2" ]; then
    echo "--> Cannot read the certificate tree at $CERT_DETECT_PATH as $(id -un), so I cannot tell whether a certificate is there."
    echo "    Keeping whatever is there and continuing (NOT bootstrapping). Fix: run with sudo (sudo bash $0) or give this user's group access to that directory."
else
    echo "--> No certificate found; bootstrapping..."
    # Audit F-024 (round 2): init-letsencrypt.sh now defaults to issuing a REAL
    # certificate and exits non-zero if the result is still self-signed. With
    # `set -e` above that aborts the deploy — which is the intended behaviour
    # and not a regression: reaching this branch means the box has NO usable
    # origin certificate at all, so continuing would deploy a site Cloudflare
    # answers 526 (or 521) for. Failing here at least says so.
    #
    # This branch does not run on the production host: it has a Cloudflare
    # Origin CA cert (valid to 2041) installed by provision-ubuntu.sh
    # cf-origin-cert, so the skip branch above is what executes there.
    #
    # For a grey-clouded / non-Cloudflare origin where a placeholder is
    # genuinely wanted, set ORIGIN_CERT_MODE=self-signed-bootstrap.
    NONINTERACTIVE=1 DEPLOY_FORCE_REPLACE_CERT=0 bash ./init-letsencrypt.sh
fi

# ---- Cert directory name vs nginx.conf (audit F-189) ------------------------
# nginx.conf names its certificate directory literally, and that literal is
# baked into the frontend image. certbot and the origin-cert installer write to
# live/$DOMAIN. On this host the two names coincide, which is precisely why the
# mismatch stayed invisible for two rounds — it is inert here and fatal on the
# first deployment with a different DOMAIN, where nginx cannot open its key,
# exits, and Cloudflare answers 521 with nothing in the app logs.
#
# provision-ubuntu.sh already aligned them; deploy.sh did not. Same helper now.
if [ -f ./tools/align-cert-name.sh ]; then
    bash ./tools/align-cert-name.sh "$DOMAIN" "$CERTBOT_PATH" ./nginx.conf || true
else
    echo "--> WARNING: tools/align-cert-name.sh missing — cannot verify nginx's cert path matches DOMAIN." >&2
fi

# ---- Cert readability for unprivileged nginx (audit F-040) ------------------
# The frontend container now runs nginx as uid/gid 101 (nginx-unprivileged).
# Cert files written by certbot/openssl as root default to 600/700, which the
# rootless worker cannot read — nginx would exit at boot and Cloudflare would
# 521. Grant group 101 read-only traversal+read, idempotently. Private key
# stays unreadable to "other".
# Audit F-179: this used to be the ONLY place that did it, which meant a fresh
# `provision-ubuntu.sh` produced a site that could not start, and any later
# certbot renewal or origin-cert reinstall silently undid it again. One helper,
# called from every path that writes key material.
CERT_CONF_DIR="$CERTBOT_PATH/conf"
if [ -d "$CERT_CONF_DIR" ]; then
    echo "--> Ensuring cert tree is readable by the unprivileged nginx uid (101)..."
    bash "$DEPLOY_SCRIPT_DIR/tools/fix-cert-perms.sh" "$CERT_CONF_DIR"
fi

if docker compose version >/dev/null 2>&1; then DC="docker compose"; else DC="docker-compose"; fi

# ---- Compose project identity ---------------------------------------------
# Compose derives its project name from the DIRECTORY it runs in, but our
# services pin explicit container_name values (pdexplorer-backend, ...), which
# are GLOBAL to the Docker daemon. Run this script from a different path than
# the original deployment and Compose decides it is a brand-new project: it
# creates a fresh network, then collides on the container names it doesn't
# think it owns —
#     Conflict. The container name "/pdexplorer-backend" is already in use
# and the `down` above silently tears down the new empty project instead of
# the real stack. Pinning the project name makes down/up always target the
# SAME stack regardless of where this script is invoked from.
#
# If your running stack used a different project name, override it:
#   COMPOSE_PROJECT_NAME=<name> ./deploy.sh
# Find the current one with:
#   docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' pdexplorer-backend
COMPOSE_PROJECT="${COMPOSE_PROJECT_NAME:-pdexplorer}"
echo "--> Compose project: $COMPOSE_PROJECT (pinned; independent of cwd)"

# ---- Build provenance ------------------------------------------------------
# Stamp the image with the exact tree it was built from, so the running site can
# be asked what it is and the answer compared to this checkout. `-dirty` marks
# uncommitted changes, in which case the SHA alone does not identify the code.
GIT_SHA="$(git rev-parse --short=12 HEAD 2>/dev/null || echo unknown)"
# --untracked-files=no is essential: a deployment directory ALWAYS contains
# untracked runtime state (certbot/ holding the origin cert, data/, an old
# pdexscan/ checkout). Counting those marked every single build "-dirty",
# which makes the flag meaningless — a warning that is always on is not a
# warning. Only MODIFIED TRACKED files mean the running code differs from the
# commit, which is the thing this flag is supposed to tell you.
if [ -n "$(git status --porcelain --untracked-files=no 2>/dev/null)" ]; then
    GIT_SHA="${GIT_SHA}-dirty"
    echo "--> WARNING: tracked files differ from HEAD; tagging build as $GIT_SHA"
    git status --short --untracked-files=no | sed 's/^/      /'
fi
BUILD_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "--> Building $GIT_SHA at $BUILD_TIME"

# ---- BUILD FIRST, then swap -------------------------------------------------
# Ordering matters more than it looks. This used to be `down` followed by
# `up --build`, which means ANY build failure — a missing file, a bad image
# tag, a registry hiccup — left the site fully offline instead of leaving the
# running stack alone. That happened twice on 2026-08-22 (a COPY of a path
# that wasn't in the image, then a transient registry timeout), and each time
# a compile-time mistake became a user-visible outage.
#
# Building before tearing anything down means a failed build is a non-event:
# the old containers are still serving, and this script exits before touching
# them. Downtime is now only the container swap (a second or two), not the
# build.
#
# Pass -p and the build args explicitly rather than exporting them: `sudo`
# strips the environment by default, so exported variables would not reach the
# compose process and the stamp would silently read "unknown".
echo "--> Building images (old stack still serving)..."
if ! sudo GIT_SHA="$GIT_SHA" BUILD_TIME="$BUILD_TIME" $DC -p "$COMPOSE_PROJECT" build; then
    echo ""
    echo "    ! BUILD FAILED — nothing was torn down; the previous stack is still running."
    echo "      Fix the error above and re-run. Current containers:"
    sudo $DC -p "$COMPOSE_PROJECT" ps || true
    exit 1
fi

echo "--> Swapping in the new stack..."
sudo $DC -p "$COMPOSE_PROJECT" down || true
sudo GIT_SHA="$GIT_SHA" BUILD_TIME="$BUILD_TIME" $DC -p "$COMPOSE_PROJECT" up -d

# ---- Verify what actually came up ------------------------------------------
# A deploy that "succeeded" while leaving the old code running is the failure
# mode this whole mechanism exists to catch, so check rather than assume.
echo "--> Verifying deployed build..."
DEPLOYED=""
for _ in 1 2 3 4 5 6 7 8 9 10; do
    DEPLOYED="$(curl -s --max-time 3 http://127.0.0.1:3001/api/version 2>/dev/null \
        | sed -n 's/.*"gitSha":"\([^"]*\)".*/\1/p')"
    [ -n "$DEPLOYED" ] && break
    sleep 2
done

if [ -z "$DEPLOYED" ]; then
    echo "    ! Backend did not answer /api/version — check: sudo docker logs pdexplorer-backend --tail 50"
elif [ "$DEPLOYED" = "$GIT_SHA" ]; then
    echo "    ✓ backend is running $DEPLOYED (matches this checkout)"
else
    echo "    ! MISMATCH: backend reports '$DEPLOYED' but this checkout built '$GIT_SHA'"
    echo "      The old container is probably still running. Try:"
    echo "        sudo $DC -p $COMPOSE_PROJECT up -d --build --force-recreate backend"
fi
# Frontend check hits nginx locally, bypassing Cloudflare — otherwise a cached
# edge response would tell you about a build from hours ago.
FE_VER="$(curl -sk --max-time 3 https://127.0.0.1/version.json 2>/dev/null \
    | sed -n 's/.*"gitSha":"\([^"]*\)".*/\1/p')"
if [ -z "$FE_VER" ]; then
    FE_VER="$(curl -s --max-time 3 http://127.0.0.1/version.json 2>/dev/null \
        | sed -n 's/.*"gitSha":"\([^"]*\)".*/\1/p')"
fi
if [ -z "$FE_VER" ]; then
    echo "    ! Frontend did not serve /version.json — check: sudo docker logs pdexplorer-frontend --tail 30"
elif [ "$FE_VER" = "$GIT_SHA" ]; then
    echo "    ✓ frontend is running $FE_VER (matches this checkout)"
else
    echo "    ! MISMATCH: frontend reports '$FE_VER' but this checkout built '$GIT_SHA'"
fi

DOMAIN_HINT="$(grep -E '^DOMAIN=' .env 2>/dev/null | head -1 | cut -d= -f2- | tr -d '"'"'"'"' | tr -d ' ')"
echo "    Public check (may lag until Cloudflare is purged):"
echo "      curl -s https://${DOMAIN_HINT:-your-domain}/api/version | jq -r .gitSha"
echo "      curl -s https://${DOMAIN_HINT:-your-domain}/version.json | jq -r .gitSha"

# 6. Cleanup unused docker images
echo "--> Cleaning up dangling images to save space..."
sudo docker image prune -f

echo "========================================"
echo " Deployment Complete!"
echo "========================================"
echo "The application is now running securely on HTTPS!"
echo "You can check the backend logs using:"
echo "  sudo docker logs pdexplorer-backend -f"
