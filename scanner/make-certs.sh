#!/bin/sh
# make-certs.sh — makes the certificates that lock the scanner connection.
#
# WHAT IT MAKES (in the folder you name, which must be OUTSIDE this repo)
#   ca.pem / ca.key          Docredi's private certificate authority (CA).
#                            It signs the two certificates below and is
#                            the only authority either side trusts.
#   server.pem / server.key  The scanner's certificate, for the scanner's
#                            host name. Goes to Fly.io as secrets.
#   client.pem / client.key  The web app's certificate. Goes to Vercel.
#
# WHY A PRIVATE CA
#   A public certificate would prove "this is some server on the internet".
#   Our own CA proves "this is OUR scanner" and "this is OUR app", and it
#   lets the scanner refuse everyone else. Nobody else can get a
#   certificate from it.
#
# USAGE
#   sh scanner/make-certs.sh <scanner host name> <output folder>
#   e.g. sh scanner/make-certs.sh docredi-scanner.fly.dev ~/docredi-scanner-certs
#
# AFTERWARDS
#   - Set the secrets (see scanner/README.md), then DELETE the folder, or
#     keep ca.key offline only if you want to issue new certificates later
#     without changing the scanner's trust settings. Never commit these
#     files, never paste them into chat.
#   - The certificates last 2 years (730 days). Make new ones before then,
#     or uploads stop working (they fail closed: files are refused).
#
# Needs: openssl (built into macOS and Linux; on Windows, Git Bash has it).
set -eu

HOST="${1:-}"
OUT="${2:-}"
if [ -z "$HOST" ] || [ -z "$OUT" ]; then
  echo "Usage: sh make-certs.sh <scanner host name> <output folder>" >&2
  exit 1
fi
if [ -e "$OUT" ]; then
  echo "Refusing to overwrite: $OUT already exists. Pick a new folder." >&2
  exit 1
fi

# Keep everything private to the current user from the very first file.
umask 077
mkdir -p "$OUT"
cd "$OUT"

DAYS=730

# The CA: a P-256 elliptic-curve key (small, fast, widely supported) and a
# self-signed certificate that may sign other certificates but nothing else.
openssl ecparam -name prime256v1 -genkey -noout -out ca.key
openssl req -x509 -new -key ca.key -sha256 -days "$DAYS" \
  -subj "/O=Docredi/CN=Docredi scanner CA" \
  -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
  -addext "keyUsage=critical,keyCertSign,cRLSign" \
  -out ca.pem

# sign NAME SUBJECT EXTENSIONS — makes NAME.key and NAME.pem signed by the CA.
sign() {
  openssl ecparam -name prime256v1 -genkey -noout -out "$1.key"
  openssl req -new -key "$1.key" -subj "$2" -out "$1.csr"
  printf '%b' "$3" > "$1.ext"
  openssl x509 -req -in "$1.csr" -CA ca.pem -CAkey ca.key -CAcreateserial \
    -days "$DAYS" -sha256 -extfile "$1.ext" -out "$1.pem" 2>/dev/null
  rm -f "$1.csr" "$1.ext"
}

# The scanner's certificate names its host, and may only be used by a server.
sign server "/O=Docredi/CN=$HOST" \
  "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:$HOST\n"
# The app's certificate may only be used by a client.
sign client "/O=Docredi/CN=Docredi web app" \
  "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\n"
rm -f ca.srl

# Double-check both certificates chain back to the CA.
openssl verify -CAfile ca.pem server.pem client.pem

echo
echo "Made in $OUT (valid $DAYS days, until about $(date -d "+$DAYS days" +%Y-%m-%d 2>/dev/null || echo 'two years from today'))."
echo "Next: follow 'Set the secrets' in scanner/README.md, then delete this folder."
