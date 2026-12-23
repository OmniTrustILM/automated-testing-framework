#!/usr/bin/env bash
# Runs ejbca-setup.sh against a fake kubectl and openssl: a failed EJBCA command must fail the set-up (an existing
# RA user is the one expected failure), and the RA bundle and its password end up mode 600 even over old files.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d "${TMPDIR:-/tmp}/ejbca-setup.XXXXXX")" && [ -d "$T" ] || { echo "cannot create a temporary directory" >&2; exit 2; }; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin"
cat > "$T/bin/kubectl" <<'K'
#!/usr/bin/env bash
a="$*"
case "$a" in
  *"get pod"*) echo ejbca-0 ;;
  *ejbca.sh*)
    [[ -n "${FAIL_CLI:-}" && "$a" == *"$FAIL_CLI"* ]] && { echo "ERROR: $FAIL_CLI failed"; exit 1; }
    case "$a" in
      *"ca listcas"*) echo "CA Name: ManagementCA" ;;
      *"roles listadmins"*) echo "none" ;;
      *"importprofiles"*) echo "Added profile" ;;
      *"batch"*) echo "Generated 1 token" ;;
    esac ;;
  *"exec"*"cat "*) echo "content" ;;
esac
exit 0
K
cat > "$T/bin/openssl" <<'O'
#!/usr/bin/env bash
echo 0123456789abcdef01234567
O
chmod +x "$T/bin/"*
fails=0
mode() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }
check() { # <name> <expected exit> [VAR=value ...]
  local name=$1 want=$2; shift 2; rm -rf "$T/out"; mkdir -p "$T/out"
  for f in ilm-ra.p12 ra-p12-password; do echo old > "$T/out/$f"; chmod 644 "$T/out/$f"; done
  env PATH="$T/bin:$PATH" "$@" bash "$HERE/ejbca-setup.sh" "$T/out" > "$T/log" 2>&1; local got=$?
  if [ "$got" = "$want" ]; then echo "ok   $name"; else echo "FAIL $name: exit $got, want $want"; sed 's/^/     /' "$T/log"; fails=$((fails+1)); fi
}
check "every command works" 0
for f in ilm-ra.p12 ra-p12-password; do
  m=$(mode "$T/out/$f"); if [ "$m" = 600 ]; then echo "ok   $f replaced with mode 600"; else echo "FAIL $f keeps mode $m"; fails=$((fails+1)); fi
done
check "RA user exists already" 0 FAIL_CLI="ra addendentity"
check "CA list fails" 1 FAIL_CLI="ca listcas"
check "CA creation fails" 1 FAIL_CLI="ca init"
check "profile import fails" 1 FAIL_CLI="importprofiles"
check "RA bundle not issued" 1 FAIL_CLI="batch"
check "RA role not granted" 1 FAIL_CLI="addrolemember"
exit $((fails > 0))
