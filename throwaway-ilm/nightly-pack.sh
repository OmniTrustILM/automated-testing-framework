#!/usr/bin/env bash
# nightly-pack.sh <repo root> <OUT> <recipient file> <pack.tar.age> — the nightly's reports, encrypted to a public key.
# Takes the test results, the Playwright report and the run files (up.log, run.log, diagnostics.txt, versions.txt, times.log)
# and nothing else from OUT: its keys, passwords, kubeconfig and env file never go in, and symlinks are dropped so none
# can point at them. A part the run did not leave is named in MISSING. The plaintext never leaves the staging directory,
# which is deleted; a recipient that is not one age public key leaves no pack. Prints part names and the size only.
set -euo pipefail
ROOT="${1:?repo root}"; OUT="${2:?OUT dir}"; RECIPIENT_FILE="${3:?recipient file}"; DEST="${4:?pack path}"
recipient="$(cat "$RECIPIENT_FILE" 2>/dev/null || true)"
if ! [[ $recipient =~ ^age1[0-9a-z]+$ ]]; then # one line; X25519 and post-quantum keys differ in length, age checks the rest
  echo "no age public key in $RECIPIENT_FILE: no pack written" >&2; exit 1
fi
S="$(mktemp -d "${TMPDIR:-/tmp}/nightly-pack.XXXXXX")"; trap 'rm -rf "$S"' EXIT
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
if ! tar -C "$S/pack" -cf - . | age -r "$recipient" -o "$DEST.tmp"; then
  rm -f "$DEST.tmp"; echo "encryption failed: no pack written" >&2; exit 1
fi
mv "$DEST.tmp" "$DEST"
echo "pack $(wc -c < "$DEST") bytes"
