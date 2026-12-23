#!/usr/bin/env bash
# edge-check.sh <OUT dir> — what the edge does with client certificates, from the host (published port) and from a
# container on the kind docker network (the way estclient will reach it). Exits 1 when any answer is not the expected one.
set -uo pipefail
D="$1"; U=https://ilm.kind.local:30443
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout "$D/stranger.key" -out "$D/stranger.crt" \
  -subj "/CN=stranger" -days 1 2>/dev/null && [ -s "$D/stranger.crt" ] || { echo "cannot create the unknown-CA certificate" >&2; exit 1; }
c() { curl -s --resolve ilm.kind.local:30443:127.0.0.1 --cacert "$D/edge-ca.pem" -o /dev/null -w '%{http_code}' "$@"; }
fails=0
expect() { # <label> <expected> <actual>
  if [ "$3" = "$2" ]; then printf 'ok   %-44s %s\n' "$1" "$3"
  else printf 'FAIL %-44s got %s, want %s\n' "$1" "$3" "$2"; fails=$((fails+1)); fi
}
FAKE=$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(open(sys.argv[1]).read()))' "$D/admin.crt")

expect "/api/v1/info, no certificate" 401 "$(c $U/api/v1/info)"
expect "profile, admin certificate" 200 "$(c --cert "$D/admin.crt" --key "$D/admin.key" $U/api/v1/auth/profile)"
expect "profile, no certificate" 401 "$(c $U/api/v1/auth/profile)"
expect "profile, no certificate, forged headers" 401 \
  "$(c -H "X-Forwarded-Tls-Client-Cert: $FAKE" -H "ssl-client-cert: $FAKE" $U/api/v1/auth/profile)"
code=$(c --cert "$D/stranger.crt" --key "$D/stranger.key" $U/api/v1/info); rc=$?
# Refused in TLS: no HTTP answer (000) and a TLS error from curl (35 handshake, 55 send, 56 receive: depends on when
# the edge breaks the handshake). Any other curl error (could not connect, bad client certificate file) proves nothing.
case "$code/$rc" in 000/35|000/55|000/56) verdict=refused ;; *) verdict="answered $code, curl exit $rc" ;; esac
expect "certificate of unknown CA" refused "$verdict"
NODE=$(docker inspect "${CLUSTER:-throwaway-ilm}-control-plane" --format '{{(index .NetworkSettings.Networks "kind").IPAddress}}')
expect "from the kind network, admin certificate" 200 \
  "$(docker run --rm --user "$(id -u):$(id -g)" --network kind -v "$D:/d:ro" curlimages/curl:8.11.1 -s \
    --resolve "ilm.kind.local:30443:$NODE" --cacert /d/edge-ca.pem --cert /d/admin.crt --key /d/admin.key \
    -o /dev/null -w '%{http_code}' $U/api/v1/auth/profile)"
# Informational: EST answers 404 until EST is configured on a RA profile.
echo "info /.well-known/est/cacerts:                    $(c $U/.well-known/est/cacerts)"

[ "$fails" = 0 ] || { echo "edge check: $fails unexpected answer(s)" >&2; exit 1; }
