#!/bin/sh
# make-eicar-pdf.sh — writes a harmless test PDF that every antivirus flags.
#
# WHY
#   To prove the live scanner works, upload a file it MUST refuse. EICAR is
#   the industry's standard test string: not a virus, but antivirus
#   programs report it as one on purpose. The app checks a file's type
#   before scanning, so the string is wrapped in a tiny PDF (a bare EICAR
#   text file would be refused as "not a PDF or image" before the scan).
#   ClamAV reports it as "Eicar-Signature" (checked Dec 18, 2026 ET).
#
#   It is generated rather than kept in the repository, so GitHub and
#   people's own antivirus never see a flagged file in the code.
#
# USAGE: sh scanner/make-eicar-pdf.sh <output file>, then upload it.
# Your own antivirus may quarantine the file the moment it is written:
# that is the same thing working.
set -eu
OUT="${1:?Usage: sh make-eicar-pdf.sh <output file>}"
# The EICAR string, split in two so this script itself is not flagged.
A='X5O!P%@AP[4\PZX54(P^)7CC)7}$EICAR-STANDARD-'
B='ANTIVIRUS-TEST-FILE!$H+H*'
printf '%%PDF-1.4\n1 0 obj\n<< /Length 68 >>\nstream\n%s%s\nendstream\nendobj\n%%%%EOF\n' "$A" "$B" > "$OUT"
echo "Wrote $OUT. Uploading it must be refused as infected."
