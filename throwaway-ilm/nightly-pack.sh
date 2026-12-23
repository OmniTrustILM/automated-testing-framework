#!/usr/bin/env bash
# nightly-pack.sh <repo root> <OUT> <recipient file> <pack.tar.age> — the nightly's reports, encrypted to public keys.
# Takes the test results, the Playwright report and the run files (up.log, run.log, diagnostics.txt, versions.txt, times.log)
# and nothing else from OUT: its keys, passwords, kubeconfig and env file never go in, and symlinks are dropped so none
# can point at them. A part the run did not leave is named in MISSING. The plaintext never leaves the staging directory,
# which is deleted; a recipient file with a line that is not an age public key, or with no key, leaves no pack.
# Prints part names and the size only.
set -euo pipefail
ROOT="${1:?repo root}"; OUT="${2:?OUT dir}"; RECIPIENT_FILE="${3:?recipient file}"; DEST="${4:?pack path}"
S="$(mktemp -d "${TMPDIR:-/tmp}/nightly-pack.XXXXXX")"; trap 'rm -rf "$S"' EXIT
# One age public key per line (the Lead QA's, the Testkube report's); blank lines and # comments are skipped. Any other
# line, or no key at all, leaves no pack. X25519 and post-quantum keys differ in length; age checks the rest.
keys=0; : > "$S/recipients"
if [ -r "$RECIPIENT_FILE" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    case "$line" in ''|'#'*) continue ;; esac
    if [[ $line =~ ^age1[0-9a-z]+$ ]]; then echo "$line" >> "$S/recipients"; keys=$((keys+1)); else keys=-1; break; fi
  done < "$RECIPIENT_FILE"
fi
if [ "$keys" -le 0 ]; then echo "no age public key in $RECIPIENT_FILE: no pack written" >&2; exit 1; fi
if grep -q '^age1pq1' "$S/recipients" && grep -qv '^age1pq1' "$S/recipients"; then
  echo "$RECIPIENT_FILE mixes post-quantum and classic keys (age cannot encrypt to both): no pack written" >&2; exit 1
fi
mkdir "$S/pack"; : > "$S/pack/MISSING"
take() { # <source> <name in the pack>
  if [ -e "$1" ]; then cp -R -P "$1" "$S/pack/$2"; echo "packed  $2"
  else echo "$2" >> "$S/pack/MISSING"; echo "missing $2"; fi
}
take "$ROOT/czertainly-e2e/test-results" test-results
take "$ROOT/czertainly-e2e/playwright-report" playwright-report
for f in up.log run.log diagnostics.txt versions.txt times.log; do take "$OUT/$f" "$f"; done
find "$S/pack" -type l -delete
rm -f "$DEST"
if ! tar -C "$S/pack" -cf - . | age -R "$S/recipients" -o "$DEST.tmp"; then
  rm -f "$DEST.tmp"; echo "encryption failed: no pack written" >&2; exit 1
fi
mv "$DEST.tmp" "$DEST"
echo "pack $(wc -c < "$DEST") bytes"
