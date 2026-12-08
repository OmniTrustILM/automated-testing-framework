#!/usr/bin/env bash
# Runs nightly-pack.sh with a throw-away key pair: the pack must decrypt to the reports and the run files only, never to
# a key, a password, the kubeconfig or the env file from OUT, not even through a symlink; a missing or wrong recipient
# must leave no pack at all. Needs age and age-keygen on PATH.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
command -v age >/dev/null && command -v age-keygen >/dev/null || { echo "age not installed" >&2; exit 2; }
T="$(mktemp -d "${TMPDIR:-/tmp}/nightly-pack.XXXXXX")" && [ -d "$T" ] || { echo "cannot create a temporary directory" >&2; exit 2; }; trap 'rm -rf "$T"' EXIT
fails=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; sed 's/^/     /' "$T/log"; fails=$((fails+1)); }

age-keygen -o "$T/key" 2>/dev/null; age-keygen -y "$T/key" > "$T/recipient"
mkdir -p "$T/repo/czertainly-e2e/test-results/x" "$T/out"
echo "tsa reply" > "$T/repo/czertainly-e2e/test-results/x/response.tsr"
echo "ADMIN-KEY-CONTENT" > "$T/out/admin.key"; echo "PASSWORD=ADMIN-KEY-CONTENT" > "$T/out/atf.env"; echo "kube" > "$T/out/kubeconfig"
ln -s "$T/out/admin.key" "$T/repo/czertainly-e2e/test-results/link"
echo "12s kind" > "$T/out/times.log"; echo "operator-ref abc" > "$T/out/versions.txt"; echo "bring-up output" > "$T/out/up.log"

pack() { bash "$HERE/nightly-pack.sh" "$1" "$2" "$3" "$T/pack.tar.age" > "$T/log" 2>&1; echo $?; }
open() { rm -rf "$T/open"; mkdir "$T/open"; age -d -i "$T/key" "$T/pack.tar.age" | tar -x -C "$T/open"; }

rm -f "$T/pack.tar.age"; got=$(pack "$T/repo" "$T/out" "$T/recipient")
[ "$got" = 0 ] && [ -s "$T/pack.tar.age" ] && ok "a pack is written" \
  || bad "exit $got or no pack; recipient $(head -c 8 "$T/recipient")…, $(wc -l < "$T/recipient") line(s), $(wc -c < "$T/recipient") bytes, $(age --version)"
open
[ -f "$T/open/test-results/x/response.tsr" ] && ok "the test results are in it" || bad "no test results"
[ -f "$T/open/times.log" ] && [ -f "$T/open/versions.txt" ] && ok "times and versions are in it" || bad "no times or versions"
[ -f "$T/open/up.log" ] && ok "the bring-up output is in it" || bad "no up.log"
for p in playwright-report run.log diagnostics.txt; do grep -qx "$p" "$T/open/MISSING" && ok "MISSING names $p" || bad "MISSING does not name $p"; done
if grep -rq "ADMIN-KEY-CONTENT" "$T/open" || [ -e "$T/open/test-results/link" ] || [ -e "$T/open/kubeconfig" ]; then
  bad "a secret from OUT or a symlink got into the pack"; else ok "nothing from OUT but the run files, no symlink"; fi
if grep -q "ADMIN-KEY-CONTENT\|tsa reply" "$T/log"; then bad "the script printed file contents"; else ok "the script prints no contents"; fi

: > "$T/empty"; rm -f "$T/pack.tar.age"; got=$(pack "$T/repo" "$T/out" "$T/empty")
[ "$got" = 1 ] && [ ! -e "$T/pack.tar.age" ] && ok "an empty recipient file: no pack, exit 1" || bad "empty recipient: exit $got"
echo "not-a-key" > "$T/wrong"; rm -f "$T/pack.tar.age"; got=$(pack "$T/repo" "$T/out" "$T/wrong")
[ "$got" = 1 ] && [ ! -e "$T/pack.tar.age" ] && ok "a recipient that is not an age key: no pack, exit 1" || bad "wrong recipient: exit $got"
rm -f "$T/pack.tar.age"; got=$(pack "$T/repo" "$T/out" "$T/none")
[ "$got" = 1 ] && [ ! -e "$T/pack.tar.age" ] && ok "no recipient file: no pack, exit 1" || bad "no recipient file: exit $got"

mkdir -p "$T/bare" "$T/bareout"; rm -f "$T/pack.tar.age"; got=$(pack "$T/bare" "$T/bareout" "$T/recipient")
[ "$got" = 0 ] && ok "a run that left nothing still gets a pack" || bad "empty run: exit $got"
open
[ "$(wc -l < "$T/open/MISSING")" -eq 7 ] && ok "MISSING lists all seven parts" || bad "MISSING: $(tr '\n' ' ' < "$T/open/MISSING")"

# Two recipients (the Lead QA and the Testkube report): each one alone opens the pack; comments and blank lines are fine.
age-keygen -o "$T/key2" 2>/dev/null
{ echo "# Lead QA"; cat "$T/recipient"; echo; echo "# Testkube report"; age-keygen -y "$T/key2"; } > "$T/two"
rm -f "$T/pack.tar.age"; got=$(pack "$T/repo" "$T/out" "$T/two")
if [ "$got" = 0 ] && age -d -i "$T/key" "$T/pack.tar.age" | tar -t >/dev/null 2>&1 \
  && age -d -i "$T/key2" "$T/pack.tar.age" | tar -t >/dev/null 2>&1; then ok "two recipients: each key opens the pack"
else bad "two recipients: exit $got or a key does not open it"; fi
{ cat "$T/recipient"; echo "age1NOT_A_KEY!"; } > "$T/onebad"; rm -f "$T/pack.tar.age"; got=$(pack "$T/repo" "$T/out" "$T/onebad")
[ "$got" = 1 ] && [ ! -e "$T/pack.tar.age" ] && grep -q "no age public key" "$T/log" && ok "one bad line among keys: no pack, exit 1" \
  || bad "one bad line: exit $got"
printf '# only a comment\n\n' > "$T/comments"; rm -f "$T/pack.tar.age"; got=$(pack "$T/repo" "$T/out" "$T/comments")
[ "$got" = 1 ] && [ ! -e "$T/pack.tar.age" ] && ok "only comments: no pack, exit 1" || bad "only comments: exit $got"
# A post-quantum and a classic key cannot be mixed (age: "incompatible recipients"): refused before packing, by name.
age-keygen -pq=false -o "$T/classic" 2>/dev/null
{ cat "$T/recipient"; age-keygen -y "$T/classic"; } > "$T/mixed"; rm -f "$T/pack.tar.age"; got=$(pack "$T/repo" "$T/out" "$T/mixed")
[ "$got" = 1 ] && [ ! -e "$T/pack.tar.age" ] && grep -q "mixes post-quantum and classic" "$T/log" \
  && ok "a post-quantum and a classic key: refused by name, no pack" || bad "mixed keys: exit $got"
exit $((fails > 0))
