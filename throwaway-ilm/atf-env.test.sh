#!/usr/bin/env bash
# Runs atf-env.sh against a fake kubectl: a secret that cannot be read must fail the script, not leave an empty value.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d "${TMPDIR:-/tmp}/atf-env.XXXXXX")" && [ -d "$T" ] || { echo "cannot create a temporary directory" >&2; exit 2; }; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/out"; echo p12 > "$T/out/ilm-ra.p12"; echo pw > "$T/out/ra-p12-password"
cat > "$T/bin/kubectl" <<'K'
#!/usr/bin/env bash
[[ "$*" == *"${FAIL_SECRET:-none}"* ]] && { echo "secret not found" >&2; exit 1; }
printf 'dmFsdWU='   # base64 of "value"
K
chmod +x "$T/bin/kubectl"
fails=0
check() { # <name> <expected exit> [VAR=value ...]
  local name=$1 want=$2; shift 2; rm -f "$T/out/atf.env"
  env PATH="$T/bin:$PATH" KUBECONFIG="$T/kc" "$@" bash "$HERE/atf-env.sh" "$T/out" > "$T/log" 2>&1; local got=$?
  if [ "$got" = "$want" ]; then echo "ok   $name"; else echo "FAIL $name: exit $got, want $want"; sed 's/^/     /' "$T/log"; fails=$((fails+1)); fi
}
check "all secrets readable" 0
if grep -qx 'SMOKE_PASSWORD=value' "$T/out/atf.env" 2>/dev/null; then echo "ok   values written"; else echo "FAIL values written"; fails=$((fails+1)); fi
if grep -qx 'TIER_KIND=kind' "$T/out/atf.env" 2>/dev/null; then echo "ok   the tier is kind (the timestamping rows prove it before they stop anything)"; else echo "FAIL TIER_KIND=kind missing"; fails=$((fails+1)); fi
check "another cluster in the shell's KUBECONFIG" 0 KUBECONFIG=/elsewhere/config
if grep -qx "KUBECONFIG_PATH=$T/out/kubeconfig" "$T/out/atf.env"; then echo "ok   uses OUT's kubeconfig"; else echo "FAIL uses OUT's kubeconfig: $(grep KUBECONFIG_PATH "$T/out/atf.env")"; fails=$((fails+1)); fi
echo old > "$T/out/atf.env"; chmod 644 "$T/out/atf.env"
env PATH="$T/bin:$PATH" KUBECONFIG="$T/kc" bash "$HERE/atf-env.sh" "$T/out" > "$T/log" 2>&1
m=$(stat -c %a "$T/out/atf.env" 2>/dev/null || stat -f %Lp "$T/out/atf.env")
if [ "$m" = 600 ]; then echo "ok   an old world-readable env file is replaced with mode 600"; else echo "FAIL an old world-readable env file keeps mode $m"; fails=$((fails+1)); fi
check "admin password unreadable" 1 FAIL_SECRET=ilm-admin-password
check "OIDC client secret unreadable" 1 FAIL_SECRET=ilm-oidc-client
check "unreadable secret leaves no env file" 1 FAIL_SECRET=ilm-admin-password
if [ -e "$T/out/atf.env" ]; then echo "FAIL env file left behind"; fails=$((fails+1)); else echo "ok   no env file left behind"; fi
exit $((fails > 0))
