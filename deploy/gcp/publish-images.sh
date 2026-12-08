#!/usr/bin/env bash
# Run from an authenticated workstation after applying terraform/bootstrap.
set -euo pipefail
: "${PROJECT_ID:?set PROJECT_ID}" "${REGION:=us-central1}" "${NAME:=bitbay}" "${MODE:=pilot}"
[[ "$MODE" == pilot || "$MODE" == full ]] || { echo 'MODE must be pilot or full' >&2; exit 1; }
dir=$(cd -- "$(dirname -- "$0")" && pwd)
repo=$(cd "$dir/../.." && pwd)
registry="$REGION-docker.pkg.dev/$PROJECT_ID/$NAME"
revision=c46a13b41885451da82fa333ab35e96cc3e086eb
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
git -C "$temp" init -q proxy
git -C "$temp/proxy" fetch -q --depth=1 https://github.com/s1liconcow/s3-append-proxy.git "$revision"
git -C "$temp/proxy" checkout -q --detach FETCH_HEAD
[[ "$(git -C "$temp/proxy" rev-parse HEAD)" == "$revision" ]]
gcloud auth configure-docker "$REGION-docker.pkg.dev" --quiet >&2
build() {
  local component=$1 context=$2 tag=$3 digest
  docker buildx build --platform linux/amd64 --file "$dir/images/$component.Dockerfile" \
    --tag "$registry/$component:$tag" --metadata-file "$temp/$component.json" --push "$context" >&2
  digest=$(jq -er '."containerimage.digest" | select(test("^sha256:[0-9a-f]{64}$"))' "$temp/$component.json")
  printf '%s/%s@%s' "$registry" "$component" "$digest"
}
tag=${SOURCE_TAG:-$(git -C "$repo" rev-parse --short=12 HEAD 2>/dev/null || date -u +%Y%m%d%H%M%S)}
proxy=$(build proxy "$temp/proxy" "${revision:0:12}")
gateway=$(build gateway "$repo" "$tag")
if [[ "$MODE" == full ]]; then
  app=$(build app "$repo" "$tag")
  jq -n --arg p "$proxy" --arg g "$gateway" --arg a "$app" '{images:{proxy:$p,gateway:$g,app:$a}}'
else
  jq -n --arg p "$proxy" --arg g "$gateway" '{images:{proxy:$p,gateway:$g}}'
fi
