#!/usr/bin/env bash
# operator-at-main.sh <dir> — the nightly's operator: script, chart and image of one commit of operator main.
# Clones the operator's main into <dir>, takes the newest commit whose image develop-<sha> is published (a push is built
# a few minutes after it lands), checks it out and prints OPERATOR_REF, OPERATOR_CHART and OPERATOR_IMAGE_TAG for
# $GITHUB_ENV. The chart tag 0.0.0 moves only when the chart's files change, and develop-latest with every push, so
# taking those two and the script from main could mix three commits. The image is public; asked anonymously.
set -euo pipefail
DIR="${1:?clone dir}"; DEPTH=20
R="https://hub.omnitrustregistry.com"; REPO="ilm/operator"
ACC="application/vnd.oci.image.index.v1+json,application/vnd.docker.distribution.manifest.list.v2+json,application/vnd.oci.image.manifest.v1+json,application/vnd.docker.distribution.manifest.v2+json"
git clone -q --depth "$DEPTH" --single-branch -b main https://github.com/OmniTrustILM/operator "$DIR" >&2
token="$(curl -fsS "$R/service/token?service=harbor-registry&scope=repository:$REPO:pull" \
  | python3 -I -c 'import json,sys; print(json.load(sys.stdin).get("token",""))')"
skipped=0
for sha in $(git -C "$DIR" rev-list --first-parent HEAD); do
  code="$(curl -s -o /dev/null -w '%{http_code}' -I -H "Authorization: Bearer $token" -H "Accept: $ACC" \
    "$R/v2/$REPO/manifests/develop-$sha" || true)"
  if [ "$code" = 200 ]; then
    git -C "$DIR" checkout -q "$sha"
    echo "operator main: $sha, $skipped newer commit(s) without an image yet" >&2
    echo "OPERATOR_REF=$sha"
    echo "OPERATOR_CHART=$DIR/deploy/charts/ilm-operator"
    echo "OPERATOR_IMAGE_TAG=develop-$sha"
    exit 0
  fi
  skipped=$((skipped + 1))
done
echo "no operator image develop-<sha> for the last $DEPTH commits of main" >&2
exit 1
