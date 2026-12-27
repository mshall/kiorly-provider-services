#!/usr/bin/env bash
# Resolve the image tag that `Deploy to kx-test` builds or re-releases (R-G1, W189). Prints the tag on stdout; any problem exits 1 with a message on stderr.
#   resolve-provider-tag.sh <image_tag-input> <release-input true|false> <main-HEAD-short-sha> [provider_migrate-input off|dry-run|apply]
# Default (empty image_tag): "<sha>-provider-svc", exactly as before (build of main HEAD).
# image_tag set: re-release of an EXISTING, already-built and already-pinned tag with no rebuild. It must be a pinned build tag (<8 hex>-provider-svc), never a
# floating one (latest, a branch name), and it only makes sense together with release=true (otherwise nothing would happen).
set -euo pipefail
image_tag="${1-}"; release="${2-false}"; sha="${3-}"; migrate="${4-off}"
if [ -z "$image_tag" ]; then
  [[ "$sha" =~ ^[0-9a-f]{8}$ ]] || { echo "resolve-provider-tag: main HEAD short sha is not 8 hex characters" >&2; exit 1; }
  echo "${sha}-provider-svc"; exit 0
fi
[[ "$image_tag" =~ ^[0-9a-f]{8}-provider-svc$ ]] || { echo "resolve-provider-tag: image_tag must be a pinned provider build tag (<8 hex>-provider-svc), got a different shape" >&2; exit 1; }
[ "$migrate" = "off" ] || { echo "resolve-provider-tag: provider_migrate cannot be combined with image_tag (the migrate image is built from main HEAD)" >&2; exit 1; }
[ "$release" = "true" ] || { echo "resolve-provider-tag: image_tag re-releases an existing image, so release must be true" >&2; exit 1; }
echo "$image_tag"
