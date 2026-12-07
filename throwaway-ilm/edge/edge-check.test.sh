#!/usr/bin/env bash
# Runs edge-check.sh against fake curl, docker and openssl, so its verdict can be checked without a cluster:
# the answers the edge must give pass, and each wrong answer fails the check.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d "${TMPDIR:-/tmp}/edge-check.XXXXXX")" && [ -d "$T" ] || { echo "cannot create a temporary directory" >&2; exit 2; }; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/out"; touch "$T/out/edge-ca.pem" "$T/out/admin.key"; echo "admin certificate" > "$T/out/admin.crt"

# curl answers by request: FORGED, ADMIN, STRANGER and KIND override one answer each.
cat > "$T/bin/curl" <<'EOF'
#!/usr/bin/env bash
a="$*"
if [[ $a == *X-Forwarded-Tls-Client-Cert* ]]; then printf '%s' "${FORGED:-401}"
elif [[ $a == *stranger.crt* ]]; then printf '%s' "${STRANGER:-000}"; exit "${STRANGER_EXIT:-55}"
elif [[ $a == *"/d/admin.crt"* ]]; then printf '%s' "${KIND:-200}"
elif [[ $a == *admin.crt* ]]; then printf '%s' "${ADMIN:-200}"
elif [[ $a == *est/cacerts* ]]; then printf '404'
else printf '%s' "${ANON:-401}"; fi
EOF
cat > "$T/bin/docker" <<'EOF'
#!/usr/bin/env bash
[[ $1 == inspect ]] && { echo 172.18.0.2; exit 0; }
exec curl "$@"
EOF
cat > "$T/bin/openssl" <<'EOF'
#!/usr/bin/env bash
[ -n "${NO_STRANGER:-}" ] && exit 1
while [ $# -gt 0 ]; do case $1 in -keyout|-out) echo pem > "$2"; shift;; esac; shift; done
EOF
chmod +x "$T/bin/"*

fails=0
check() { # <name> <expected exit> [VAR=value ...]
  local name=$1 want=$2; shift 2
  env PATH="$T/bin:$PATH" "$@" bash "$HERE/edge-check.sh" "$T/out" > "$T/log" 2>&1; local got=$?
  if [ "$got" = "$want" ]; then echo "ok   $name"; else echo "FAIL $name: exit $got, want $want"; sed 's/^/     /' "$T/log"; fails=$((fails+1)); fi
}
check "expected answers pass" 0
check "forged headers accepted" 1 FORGED=200
check "admin certificate refused" 1 ADMIN=401
check "anonymous request allowed" 1 ANON=200
check "unknown CA accepted in TLS" 1 STRANGER=401 STRANGER_EXIT=0
check "kind network refused" 1 KIND=401
check "unknown CA: curl failed before TLS (bad client certificate file)" 1 STRANGER_EXIT=58
check "unknown CA: curl could not connect" 1 STRANGER_EXIT=7
check "unknown CA refused, curl exit 35" 0 STRANGER_EXIT=35
check "unknown CA refused, curl exit 56" 0 STRANGER_EXIT=56
check "stranger certificate not created" 1 NO_STRANGER=1
exit $((fails > 0))
