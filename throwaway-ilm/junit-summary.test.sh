#!/usr/bin/env bash
# Runs junit-summary.py on hand-made JUnit files: it must list each test with its status and the counts, and never print
# a failure message, an error message or captured output (they can hold replies of private components).
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d "${TMPDIR:-/tmp}/junit-summary.XXXXXX")" && [ -d "$T" ] || { echo "cannot create a temporary directory" >&2; exit 2; }; trap 'rm -rf "$T"' EXIT
fails=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; sed 's/^/     /' "$T/log"; fails=$((fails+1)); }
run() { python3 -I "$HERE/junit-summary.py" "$1" > "$T/log" 2>&1; echo $?; }

cat > "$T/junit.xml" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<testsuites><testsuite name="s">
<testcase name="a passing row" classname="a.spec.ts" time="1"><system-out>REPLY-SECRET out</system-out></testcase>
<testcase name="b" classname="a.spec.ts" time="2"><failure message="REPLY-SECRET message">REPLY-SECRET body</failure><system-err>REPLY-SECRET err</system-err></testcase>
<testcase name="c" classname="c.spec.ts" time="0"><error message="REPLY-SECRET error"/></testcase>
<testcase name="d" classname="c.spec.ts" time="0"><skipped message="REPLY-SECRET skip"/></testcase>
</testsuite></testsuites>
EOF
got=$(run "$T/junit.xml")
[ "$got" = 0 ] && ok "a parsable report exits 0 (the test step makes the job red)" || bad "exit $got, want 0"
grep -qx "passed  a.spec.ts › a passing row" "$T/log" && ok "a passed row is listed" || bad "no passed row"
grep -qx "failed  a.spec.ts › b" "$T/log" && ok "a failed row is listed" || bad "no failed row"
grep -qx "failed  c.spec.ts › c" "$T/log" && ok "an errored row counts as failed" || bad "no errored row"
grep -qx "skipped  c.spec.ts › d" "$T/log" && ok "a skipped row is listed" || bad "no skipped row"
grep -qx "1 passed, 2 failed, 1 skipped" "$T/log" && ok "the counts" || bad "wrong counts"
if grep -q "REPLY-SECRET" "$T/log"; then bad "a message or captured output was printed"; else ok "no message or captured output printed"; fi

got=$(run "$T/none.xml"); [ "$got" = 1 ] && grep -q "no readable JUnit report" "$T/log" && ok "no report exits 1" || bad "no report: exit $got"
echo '<testsuites><testsuite' > "$T/broken.xml"
got=$(run "$T/broken.xml"); [ "$got" = 1 ] && ok "a broken report exits 1" || bad "broken report: exit $got"
exit $((fails > 0))
