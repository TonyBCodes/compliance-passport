#!/bin/sh
# start-scanner.sh — starts the scanner's three programs and watches them.
#
# WHAT IT DOES, IN ORDER
#   1. Writes the TLS certificate files from Fly.io secrets (environment
#      settings) into /run/scanner-tls, readable only by the clamav user.
#   2. Starts freshclam (signature updates) and clamd (the scanner).
#   3. Waits until clamd answers "PING" with "PONG".
#   4. Starts stunnel, the locked front door.
#   5. Every 30 seconds, checks all three are still running and clamd still
#      answers. If anything is wrong 3 checks in a row, it exits with an
#      error, and Fly.io restarts the whole server fresh.
#   While the front door is closed or clamd is down, the web app's uploads
#   fail closed: files are refused, never stored unscanned.
#
# SETTINGS (Fly.io secrets; never put their values in code or chat)
#   SCANNER_TLS_CERT       the scanner's certificate (PEM, or base64 of PEM)
#   SCANNER_TLS_KEY        the scanner's private key (PEM, or base64 of PEM)
#   SCANNER_CLIENT_CA      the CA certificate that signs allowed callers
# OPTIONAL (plain environment settings in fly.toml)
#   SCANNER_LOW_MEMORY=true  for a 2 GB server: clamd swaps in new
#                            signatures without holding two copies in
#                            memory, but pauses scans while it does
set -eu

TLS_DIR=/run/scanner-tls

# write_pem NAME VALUE FILE — saves a PEM secret to FILE. Accepts the PEM
# text itself or the PEM encoded as base64. Stops the server if the secret
# is missing, so it can never start with an open front door.
write_pem() {
  name="$1"; value="$2"; file="$3"
  if [ -z "$value" ]; then
    echo "ERROR: secret $name is not set; refusing to start." >&2
    exit 1
  fi
  case "$value" in
    -----BEGIN*) printf '%s\n' "$value" > "$file" ;;
    *) printf '%s' "$value" | base64 -d > "$file" ;;
  esac
  if ! grep -q -- '-----BEGIN' "$file"; then
    echo "ERROR: secret $name is not a PEM certificate or key; refusing to start." >&2
    exit 1
  fi
}

# 1. Certificate files, readable only by the clamav user (stunnel runs as it).
install -d -m 700 -o clamav -g clamav "$TLS_DIR"
write_pem SCANNER_TLS_CERT "${SCANNER_TLS_CERT:-}" "$TLS_DIR/server.pem"
write_pem SCANNER_TLS_KEY "${SCANNER_TLS_KEY:-}" "$TLS_DIR/server.key"
write_pem SCANNER_CLIENT_CA "${SCANNER_CLIENT_CA:-}" "$TLS_DIR/client-ca.pem"
chown clamav:clamav "$TLS_DIR"/*
chmod 600 "$TLS_DIR"/*

# Low-memory mode (see SETTINGS above).
if [ "${SCANNER_LOW_MEMORY:-false}" = "true" ]; then
  echo "ConcurrentDatabaseReload no" >> /etc/clamav/clamd.conf
fi

# 2. Signature updates and the scanner.
install -d -m 775 -o clamav -g clamav /run/clamav
freshclam --daemon --foreground --stdout --checks=2 --user=clamav &
FRESHCLAM_PID=$!
clamd --foreground &
CLAMD_PID=$!

# clamd_ok — true when clamd answers PING with PONG.
clamd_ok() {
  [ "$(echo PING | nc -w 5 127.0.0.1 3310 2>/dev/null)" = "PONG" ]
}

# 3. Wait for clamd (loading signatures takes up to a minute or two).
waited=0
until clamd_ok; do
  if ! kill -0 "$CLAMD_PID" 2>/dev/null; then
    echo "ERROR: clamd stopped while starting." >&2
    exit 1
  fi
  if [ "$waited" -ge 600 ]; then
    echo "ERROR: clamd did not start within 10 minutes." >&2
    exit 1
  fi
  sleep 2
  waited=$((waited + 2))
done
echo "clamd is answering; opening the TLS front door on port 3311."

# 4. The front door.
stunnel /etc/stunnel/docredi.conf &
STUNNEL_PID=$!

# 5. Watch everything. A signature reload can briefly delay PONG, so only
#    3 failed checks in a row (about 90 seconds) count as broken.
failures=0
while true; do
  sleep 30
  for pid in "$CLAMD_PID" "$FRESHCLAM_PID" "$STUNNEL_PID"; do
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "ERROR: a scanner program (pid $pid) stopped; exiting so Fly.io restarts the server." >&2
      exit 1
    fi
  done
  if clamd_ok; then
    failures=0
  else
    failures=$((failures + 1))
    echo "WARNING: clamd did not answer PING ($failures of 3)." >&2
    if [ "$failures" -ge 3 ]; then
      echo "ERROR: clamd stopped answering; exiting so Fly.io restarts the server." >&2
      exit 1
    fi
  fi
done
