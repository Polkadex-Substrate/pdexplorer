#!/bin/bash
# Install (or re-install) continuous deployment on the explorer's server.
# Idempotent: run it again any time; it rewrites the units only if they changed
# and never overwrites an edited /etc/pdexplorer/autodeploy.env.
#
#   sudo git -C /opt/pdexplorer pull --ff-only origin main
#   sudo bash /opt/pdexplorer/deploy.sh
#   sudo bash /opt/pdexplorer/tools/install-autodeploy.sh
#
# The build the backend RUNS (/api/version) must already carry autodeploy
# (tools/autodeploy.sh, and a deploy.sh that knows DEPLOY_SHA): the first tick
# takes that build as its baseline and may roll back to it. Hence deploy.sh first.
#
# Writes:
#   /etc/systemd/system/pdexplorer-autodeploy.service   one tick, as root
#   /etc/systemd/system/pdexplorer-autodeploy.timer     every 2 minutes
#   /var/lib/pdexplorer-autodeploy/                     state (0700)
#   /etc/pdexplorer/autodeploy.env                      optional settings (0600, all commented)
# then enables the timer and prints its status. See docs/autodeploy.md.

set -euo pipefail

DEPLOY_DIR="${DEPLOY_DIR:-/opt/pdexplorer}"
SYSTEMD_DIR="${AUTODEPLOY_SYSTEMD_DIR:-/etc/systemd/system}"
STATE_DIR="${AUTODEPLOY_STATE_DIR:-/var/lib/pdexplorer-autodeploy}"
CONF_DIR="${AUTODEPLOY_CONF_DIR:-/etc/pdexplorer}"
UNIT=pdexplorer-autodeploy

if [ "${INSTALL_EUID:-$EUID}" != "0" ]; then
    echo "ERROR: run as root: sudo bash $0" >&2
    exit 1
fi
if [ ! -f "$DEPLOY_DIR/tools/autodeploy.sh" ] || ! grep -q 'DEPLOY_SHA' "$DEPLOY_DIR/deploy.sh" 2>/dev/null; then
    echo "ERROR: $DEPLOY_DIR has no tools/autodeploy.sh, or its deploy.sh predates DEPLOY_SHA." >&2
    echo "       Update the checkout and deploy it first: sudo git -C $DEPLOY_DIR pull --ff-only origin main && sudo bash $DEPLOY_DIR/deploy.sh" >&2
    exit 1
fi
# The same test autodeploy.sh applies before a checkout, on the RUNNING build.
BACKEND_URL="${BACKEND_URL:-http://127.0.0.1:3001}"
gi() { git -c safe.directory="$DEPLOY_DIR" -c core.hooksPath=/dev/null -C "$DEPLOY_DIR" "$@"; }
running="$(curl -s --max-time 5 "$BACKEND_URL/api/version" 2>/dev/null | sed -n 's/.*"gitSha":"\([^"]*\)".*/\1/p' || true)"
running="${running%-dirty}"
full=""
if printf '%s' "$running" | grep -Eq '^[0-9a-f]{7,40}$'; then
    full="$(gi rev-parse --verify --quiet "$running^{commit}" 2>/dev/null || true)"
fi
ok=0
if printf '%s' "$full" | grep -Eq '^[0-9a-f]{40}$' && gi cat-file -e "$full:tools/autodeploy.sh" 2>/dev/null; then
    ds="$(gi show "$full:deploy.sh" 2>/dev/null || true)"
    grep -q DEPLOY_SHA <<<"$ds" && ok=1
fi
if [ "$ok" != 1 ]; then
    echo "ERROR: the running build (${running:-none}, from $BACKEND_URL/api/version) is not a commit in $DEPLOY_DIR" >&2
    echo "       that carries tools/autodeploy.sh and a deploy.sh with DEPLOY_SHA (or the backend is down)." >&2
    echo "       Autodeploy takes the running build as its baseline and rollback target. Deploy main by hand first:" >&2
    echo "         sudo bash $DEPLOY_DIR/deploy.sh" >&2
    echo "       then run this installer again. Nothing was installed." >&2
    exit 1
fi
missing=""
for c in git curl python3 flock timeout sha256sum systemctl docker; do
    command -v "$c" >/dev/null 2>&1 || missing="$missing $c"
done
if [ -n "$missing" ]; then
    echo "ERROR: missing commands:$missing (sudo apt-get install -y git curl python3 util-linux coreutils)" >&2
    exit 1
fi

install -d -m 0700 "$STATE_DIR" "$STATE_DIR/logs"
install -d -m 0755 "$CONF_DIR"
CONF_FILE="$CONF_DIR/autodeploy.env"
if [ ! -e "$CONF_FILE" ]; then
    ( umask 077; cat > "$CONF_FILE" <<'EOF'
# Optional settings for tools/autodeploy.sh. Root-only (0600). KEY=value lines;
# parsed, never executed. Everything works with all of them left commented.
#
# Where alerts go, through the explorer's own email transport (EMAIL_PROVIDER
# and its token in .env, used inside the backend container). Unset: alerts go
# to journald and /var/lib/pdexplorer-autodeploy/ALERT only.
# ALERT_EMAIL=ops@example.com
#
# A read-only GitHub token raises the API limit from 60 to 5000 calls an hour.
# Not needed: the public repo is read unauthenticated. If used: a fine-grained
# token with read-only "Actions" access to this repository and nothing else.
# GITHUB_TOKEN=
#
# Health check after a deploy, in seconds.
# HEALTH_TIMEOUT=600     # /api/health must answer 200 from the new build
# ADVANCE_TIMEOUT=600    # the indexed block height must increase
# POLL_INTERVAL=10
EOF
    )
fi
chmod 0600 "$CONF_FILE"
chown root:root "$CONF_FILE" 2>/dev/null || true

# Write a unit only when its content changed. Prints 1 when it wrote.
write_unit() {
    local path="$1" content="$2"
    if [ -f "$path" ] && [ "$(cat "$path")" = "$content" ]; then echo 0; return; fi
    printf '%s\n' "$content" > "$path.tmp" && chmod 0644 "$path.tmp" && mv -f "$path.tmp" "$path"
    echo 1
}
mkdir -p "$SYSTEMD_DIR"
SERVICE="[Unit]
Description=Polkadex explorer continuous deployment (one tick)
Documentation=file://$DEPLOY_DIR/docs/autodeploy.md
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=oneshot
# root: deploy.sh runs apt-get and docker compose through sudo and owns the checkout.
User=root
Environment=DEPLOY_DIR=$DEPLOY_DIR
ExecStart=/bin/bash $DEPLOY_DIR/tools/autodeploy.sh
# A deploy builds images, waits up to 20 minutes for health, and may roll back
# (another build and health wait). If it is killed anyway, the next tick notices.
TimeoutStartSec=120min
Nice=10
PrivateTmp=true"
TIMER="[Unit]
Description=Run $UNIT every 2 minutes

[Timer]
OnBootSec=3min
OnUnitActiveSec=2min
AccuracySec=15s
Unit=$UNIT.service

[Install]
WantedBy=timers.target"
c1="$(write_unit "$SYSTEMD_DIR/$UNIT.service" "$SERVICE")"
c2="$(write_unit "$SYSTEMD_DIR/$UNIT.timer" "$TIMER")"
if [ "$c1$c2" = "00" ]; then echo "--> Units unchanged."; else echo "--> Wrote $SYSTEMD_DIR/$UNIT.service and $UNIT.timer"; fi

systemctl daemon-reload
systemctl enable --now "$UNIT.timer"

echo "--> Timer:"
systemctl list-timers "$UNIT.timer" --no-pager 2>/dev/null || true
echo "--> Autodeploy state:"
AUTODEPLOY_STATE_DIR="$STATE_DIR" AUTODEPLOY_CONF_DIR="$CONF_DIR" DEPLOY_DIR="$DEPLOY_DIR" \
    bash "$DEPLOY_DIR/tools/autodeploy.sh" --status || true
echo
echo "Installed. Every CI-green commit on main now deploys within a few minutes."
echo "  pause:   sudo touch $CONF_DIR/autodeploy.paused"
echo "  resume:  sudo rm $CONF_DIR/autodeploy.paused"
echo "  logs:    sudo journalctl -u $UNIT -n 50"
echo "  status:  sudo bash $DEPLOY_DIR/tools/autodeploy.sh --status"
