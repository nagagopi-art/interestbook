#!/usr/bin/env bash
# Installs or updates Interest Book on an Ubuntu server.
#   sudo bash setup.sh                  free web address made from the server's IP
#   sudo bash setup.sh loans.example.in your own web address (point it to this server first)
# Safe to run again: it keeps the account and all data.
set -euo pipefail
trap 'echo; echo "Setup stopped at line $LINENO. Nothing was deleted. You can fix the problem and run it again." >&2' ERR

[ "$(id -u)" = 0 ] || { echo "Run it with sudo: sudo bash setup.sh"; exit 1; }
HERE=$(cd "$(dirname "$0")" && pwd)
APP=/opt/interest-book
DATA=/var/lib/interest-book
NODE=/opt/node/bin/node
export DEBIAN_FRONTEND=noninteractive

step() { echo; echo "==> $*"; }

step "Finding the web address"
DOMAIN=${1:-}
[ -n "$DOMAIN" ] || [ ! -f /etc/interest-book.domain ] || DOMAIN=$(cat /etc/interest-book.domain)
if [ -z "$DOMAIN" ]; then
  IP=$(curl -fsS -m 5 -H 'Metadata-Flavor: Google' \
    http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip)
  DOMAIN="${IP//./-}.sslip.io"
fi
[[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$ ]] || { echo "Not a valid web address: $DOMAIN"; exit 1; }
echo "$DOMAIN"

if [ ! -f /swapfile ] && [ "$(awk '/MemTotal/{print $2}' /proc/meminfo)" -lt 2000000 ]; then
  step "Adding 1 GB of swap, because this server has little memory"
  fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

step "Installing Caddy (web server with automatic HTTPS)"
apt-get update -qq
apt-get install -y -qq caddy curl ca-certificates xz-utils >/dev/null

step "Installing Node.js 22"
case "$(uname -m)" in x86_64) ARCH=x64 ;; aarch64) ARCH=arm64 ;; *) echo "Unsupported processor"; exit 1 ;; esac
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
curl -fsS https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt -o "$TMP/sums"
FILE=$(awk -v a="linux-$ARCH.tar.xz" 'index($2, a) {print $2}' "$TMP/sums")
if [ "$($NODE --version 2>/dev/null || true)" != "$(echo "$FILE" | cut -d- -f2)" ]; then
  curl -fsS "https://nodejs.org/dist/latest-v22.x/$FILE" -o "$TMP/$FILE"
  (cd "$TMP" && grep " $FILE\$" sums | sha256sum -c --quiet -)
  mkdir "$TMP/node" && tar -xJf "$TMP/$FILE" -C "$TMP/node" --strip-components=1
  rm -rf /opt/node && mv "$TMP/node" /opt/node && chmod 755 /opt/node
fi
$NODE --version

step "Installing the app"
id interestbook >/dev/null 2>&1 || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin interestbook
install -d -m 700 -o interestbook -g interestbook "$DATA"
rm -rf "$APP.new" && mkdir "$APP.new" && cp -r "$HERE/server/." "$APP.new/"
(cd "$APP.new" && PATH=/opt/node/bin:$PATH npm ci --omit=dev --no-audit --no-fund --silent)
chown -R root:root "$APP.new" && chmod -R u=rwX,go=rX "$APP.new"
systemctl stop interest-book 2>/dev/null || true
rm -rf "$APP" && mv "$APP.new" "$APP"

# Optional: bring data from the PC by placing interest.db next to this script.
if [ -f "$HERE/interest.db" ] && [ ! -f "$DATA/interest.db" ]; then
  install -m 600 -o interestbook -g interestbook "$HERE/interest.db" "$DATA/interest.db"
  echo "Copied your existing data"
fi

as_app() { (cd "$APP" && runuser -u interestbook -- env DB_FILE="$DATA/interest.db" $NODE --disable-warning=ExperimentalWarning "$@"); }
# The account is made before the site goes online, so nobody else can claim it.
if ! as_app src/create-account.js --check; then
  step "Create your login"
  read -rp "Username: " U
  while :; do
    read -rsp "Password (at least 8 characters, not shown): " P; echo
    read -rsp "Same password again: " P2; echo
    [ "$P" = "$P2" ] || { echo "The passwords are different. Try again."; continue; }
    [ ${#P} -ge 8 ] || { echo "Too short. Try again."; continue; }
    break
  done
  printf '%s\n%s\n' "$U" "$P" | as_app src/create-account.js
  unset P P2
fi

step "Starting everything"
cat > /etc/systemd/system/interest-book.service <<EOF
[Unit]
Description=Interest Book server
After=network-online.target
Wants=network-online.target

[Service]
User=interestbook
WorkingDirectory=$APP
Environment=NODE_ENV=production HOST=127.0.0.1 PORT=4000 DB_FILE=$DATA/interest.db TIME_ZONE=Asia/Kolkata
ExecStart=$NODE --disable-warning=ExperimentalWarning src/index.js
Restart=always
RestartSec=3
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=$DATA

[Install]
WantedBy=multi-user.target
EOF
cat > /etc/systemd/system/interest-book-backup.service <<EOF
[Unit]
Description=Interest Book backup

[Service]
Type=oneshot
User=interestbook
WorkingDirectory=$APP
Environment=DB_FILE=$DATA/interest.db
UMask=0077
ExecStart=$NODE --disable-warning=ExperimentalWarning src/backup.js $DATA/backups
EOF
cat > /etc/systemd/system/interest-book-backup.timer <<EOF
[Unit]
Description=Daily Interest Book backup

[Timer]
OnCalendar=daily
Persistent=true

[Install]
WantedBy=timers.target
EOF
cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
	encode gzip
	header Strict-Transport-Security "max-age=31536000"
	reverse_proxy 127.0.0.1:4000
}
EOF
# Remember your own address. The free one is worked out again each time, because the IP can change.
[ -z "${1:-}" ] || echo "$DOMAIN" > /etc/interest-book.domain
systemctl daemon-reload
systemctl enable -q interest-book interest-book-backup.timer caddy
systemctl restart interest-book interest-book-backup.timer caddy
systemctl start interest-book-backup.service

step "Checking"
for _ in $(seq 1 15); do curl -fsS -m 3 http://127.0.0.1:4000/api/status >/dev/null 2>&1 && break; sleep 1; done
curl -fsS -m 3 http://127.0.0.1:4000/api/status >/dev/null || { echo "The app did not start. See: sudo journalctl -u interest-book -n 50"; exit 1; }
OK=
for _ in $(seq 1 30); do curl -fsS -m 5 "https://$DOMAIN/api/status" >/dev/null 2>&1 && { OK=1; break; }; sleep 3; done
echo
if [ -n "$OK" ]; then
  echo "DONE. Your server address is:"
  echo
  echo "    https://$DOMAIN"
  echo
  echo "Type it in the phone app, or open it in any browser."
else
  echo "The app is running, but https://$DOMAIN does not answer yet."
  echo "Check that the VM allows HTTP and HTTPS traffic, wait a few minutes, and open the address."
  echo "Details: sudo journalctl -u caddy -n 50"
fi
