#!/usr/bin/env bash
# Runs kind-rows-ran.py on hand-made JUnit files: a skipped or missing kind row must fail the check, a full run must pass.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d "${TMPDIR:-/tmp}/kind-rows.XXXXXX")" && [ -d "$T" ] || { echo "cannot create a temporary directory" >&2; exit 2; }; trap 'rm -rf "$T"' EXIT
fails=0
row() { # <file> <title> [skipped]
  if [ "${3:-}" = skipped ]; then echo "<testcase name=\"$2\" classname=\"$1\" time=\"0\"><skipped/></testcase>"
  else echo "<testcase name=\"$2\" classname=\"$1\" time=\"1\"></testcase>"; fi
}
junit() { # rows on stdin → $T/junit.xml
  { echo '<?xml version="1.0" encoding="UTF-8"?><testsuites><testsuite name="x">'; cat; echo '</testsuite></testsuites>'; } > "$T/junit.xml"
}
full() {
  row dev-blocks/kind-proof.setup.ts "the throw-away kind cluster is proven for this block run"
  row timestamping/00-environment.spec.ts "environment › every part of the stack is up"
  row timestamping/00-environment.spec.ts "environment › Core is subscribed to the time-quality exchange"
  row timestamping/00-environment.spec.ts "environment › Core answers its health probes"
  row timestamping/50-time-quality.spec.ts "time quality @slow › qualified timestamps stop while the NTP source is gone and resume when it returns"
  row timestamping/50-time-quality.spec.ts "time quality @slow › qualified timestamps stop while the time-quality monitor is gone and resume when it returns"
  row timestamping/55-connector-outage.spec.ts "connector outage @slow › a software-cryptography-provider outage is a system failure and issuing resumes when it returns"
  row timestamping/55-connector-outage.spec.ts "connector outage @slow › a timestamp-formatting-connector outage is a system failure and issuing resumes when it returns"
  row timestamping/20-issuance.spec.ts "an unrelated row" skipped
}
check() { # <name> <expected exit> [file]
  local name=$1 want=$2 file=${3:-$T/junit.xml}
  python3 -I "$HERE/kind-rows-ran.py" "$file" > "$T/log" 2>&1; local got=$?
  if [ "$got" = "$want" ]; then echo "ok   $name"; else echo "FAIL $name: exit $got, want $want"; sed 's/^/     /' "$T/log"; fails=$((fails+1)); fi
}
full | junit; check "every kind row ran (a skip elsewhere is not ours)" 0
{ full; row timestamping/50-time-quality.spec.ts "time quality @slow › the monitor row" skipped; } | junit; check "a skipped outage row fails" 1
if grep -q "the monitor row" "$T/log"; then echo "ok   the skipped row is named"; else echo "FAIL the skipped row is not named"; fails=$((fails+1)); fi
full | grep -v 55-connector | junit; check "a spec file with no row fails" 1
if grep -q "55-connector-outage" "$T/log"; then echo "ok   the missing file is named"; else echo "FAIL the missing file is not named"; fails=$((fails+1)); fi
full | grep -v kind-proof | junit; check "no proof row fails" 1
full | grep -v "monitor is gone" | junit; check "a required row missing while its file has others fails" 1
if grep -q "time-quality monitor is gone" "$T/log"; then echo "ok   the missing row is named"; else echo "FAIL the missing row is not named"; fails=$((fails+1)); fi
check "no JUnit file fails" 1 "$T/none.xml"
echo '<testsuites><testsuite' > "$T/broken.xml"; check "a broken JUnit file fails" 1 "$T/broken.xml"
exit $((fails > 0))
