#!/usr/bin/env bash
# Runs up.sh with a fake kind whose cluster never comes up: versions.txt must already name the operator, kind and
# Traefik, so a nightly that fails at its first step still says what it tried to install.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d "${TMPDIR:-/tmp}/up.XXXXXX")" && [ -d "$T" ] || { echo "cannot create a temporary directory" >&2; exit 2; }; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin"
cat > "$T/bin/kind" <<'EOF'
#!/usr/bin/env bash
[ "$1" = version ] && { echo "kind v0.33.0 go1.25 linux/amd64"; exit 0; }
echo "kind: cannot create the cluster" >&2; exit 1
EOF
chmod +x "$T/bin/kind"
fails=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; sed 's/^/     /' "$T/log" "$T/out/versions.txt" 2>/dev/null; fails=$((fails+1)); }

PATH="$T/bin:$PATH" OUT="$T/out" ILM_PRIVATE_PULL_USERNAME=u ILM_PRIVATE_PULL_PASSWORD=p \
  OPERATOR_REF=abc123 OPERATOR_CHART="$T/chart" OPERATOR_IMAGE_TAG=develop-abc123 bash "$HERE/up.sh" > "$T/log" 2>&1
got=$?
[ "$got" != 0 ] && ok "a cluster that does not come up fails the bring-up" || bad "exit $got"
grep -qx "operator-ref abc123" "$T/out/versions.txt" 2>/dev/null && ok "versions.txt names the operator commit" || bad "no operator-ref"
grep -qx "operator-image-tag develop-abc123" "$T/out/versions.txt" 2>/dev/null && ok "and the operator image tag" || bad "no operator-image-tag"
grep -q "^kind kind v0.33.0" "$T/out/versions.txt" 2>/dev/null && ok "and kind" || bad "no kind"
grep -q "^traefik-chart " "$T/out/versions.txt" 2>/dev/null && ok "and the Traefik chart" || bad "no traefik-chart"
exit $((fails > 0))
