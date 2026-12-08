#!/usr/bin/env bash
# Runs operator-at-main.sh against fake git and curl: it must pick the newest main commit whose operator image
# develop-<sha> is published, check that commit out, and fail when none of the last commits has an image.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d "${TMPDIR:-/tmp}/operator-at-main.XXXXXX")" && [ -d "$T" ] || { echo "cannot create a temporary directory" >&2; exit 2; }; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin"
C3=3333333333333333333333333333333333333333; C2=2222222222222222222222222222222222222222; C1=1111111111111111111111111111111111111111
cat > "$T/bin/git" <<EOF
#!/usr/bin/env bash
case "\$*" in
  clone*) d="\${@: -1}"; mkdir -p "\$d/deploy/charts/ilm-operator" ;;
  *rev-list*) printf '%s\n' $C3 $C2 $C1 ;;
  *checkout*) echo "\${@: -1}" > "$T/checked-out" ;;
esac
EOF
# curl: the token request answers a token; a manifest HEAD answers 200 only for a tag listed in HAVE.
cat > "$T/bin/curl" <<'EOF'
#!/usr/bin/env bash
a="$*"
if [[ $a == *service/token* ]]; then echo '{"token":"t"}'; exit 0; fi
for t in $HAVE; do [[ $a == *"/manifests/$t"* ]] && { echo 200; exit 0; }; done
echo 404
EOF
chmod +x "$T/bin/"*
fails=0
run() { rm -f "$T/checked-out"; HAVE="$1" PATH="$T/bin:$PATH" bash "$HERE/operator-at-main.sh" "$T/op" > "$T/log" 2> "$T/err"; echo $?; }
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; sed 's/^/     out: /' "$T/log"; sed 's/^/     err: /' "$T/err"; fails=$((fails+1)); }

got=$(run "develop-$C3")
[ "$got" = 0 ] && grep -qx "OPERATOR_REF=$C3" "$T/log" && ok "the main head is taken when its image exists" || bad "head: exit $got"
grep -qx "OPERATOR_CHART=$T/op/deploy/charts/ilm-operator" "$T/log" && grep -qx "OPERATOR_IMAGE_TAG=develop-$C3" "$T/log" \
  && ok "chart path and image tag of the same commit" || bad "chart or tag"
[ "$(cat "$T/checked-out" 2>/dev/null)" = "$C3" ] && ok "that commit is checked out" || bad "checkout"
[ "$(grep -c . "$T/log")" = 3 ] && ok "stdout is only the three env lines" || bad "stdout has more than the env lines"

got=$(run "develop-$C1")
[ "$got" = 0 ] && grep -qx "OPERATOR_REF=$C1" "$T/log" && ok "an older commit with an image is taken" || bad "fallback: exit $got"
[ "$(cat "$T/checked-out" 2>/dev/null)" = "$C1" ] && ok "the older commit is checked out" || bad "fallback checkout"
grep -q "2 newer" "$T/err" && ok "the skipped newer commits are counted" || bad "no count of skipped commits"

got=$(run "")
[ "$got" = 1 ] && grep -q "no operator image develop-<sha>" "$T/err" && ok "no image for any commit fails" || bad "none: exit $got"
[ ! -s "$T/log" ] && ok "and writes no env lines" || bad "env lines written on failure"
exit $((fails > 0))
