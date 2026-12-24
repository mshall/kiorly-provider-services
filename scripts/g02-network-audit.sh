#!/usr/bin/env bash
# G02 network audit (W344): fails when a log of the clean-checkout run shows a REQUEST URL that touches the Marketplace repository.
#   scripts/g02-network-audit.sh <urls-out-file> <log-file>...
# Matches URLs only. A bare mention of the Marketplace name in a log line (for example an npm pack file name such as `kiorly-marketplace-1.2.3.tgz`) is not a network contact and
# never fails the audit; the earlier whole-log text grep did exactly that (W309). A URL is a Marketplace contact when it is on the git/API/raw hosts and its path is the
# Marketplace repository (`<owner>/kiorly-marketplace` in any of the forms git, the REST API, raw and codeload use), or when its host is the invalid host the run rewrites every
# Marketplace URL to (`blocked.invalid`: a request that reached it proves something tried the Marketplace).
# Writes the aggregated list of contacted URLs (count, URL prefix) to <urls-out-file>. Exit 0 clean, 1 contact found (offenders printed), 2 usage.
set -uo pipefail
OUT="${1:?urls-out-file}"; shift
[[ $# -ge 1 ]] || { echo "need at least one log file" >&2; exit 2; }
URLS="$(cat "$@" 2>/dev/null | grep -o -E "https?://[A-Za-z0-9._~:/?#@!$&'()*+,;=%-]+" | sed -E 's/[.,;:)]+$//')"
printf '%s\n' "$URLS" | grep . | sed -E 's#^(https?://[^/]+/[^/]+/[^/ ]*).*#\1#; s#^(https?://[^/]+)/?$#\1#' | sort | uniq -c | sort -rn > "$OUT"
# host part: optional userinfo and port; path part: marketplace repository directly under an owner (optionally via /repos/ or with a .git suffix)
BAD="$(printf '%s\n' "$URLS" | grep -i -E '^https?://([^/@]*@)?blocked\.invalid([:/?#]|$)|^https?://([^/@]*@)?([a-z0-9.-]+\.)?(github\.com|githubusercontent\.com)(:[0-9]+)?/(repos/|[^/]+/)?[^/]+/kiorly-marketplace([./?#]|$)' | sort -u)"
if [[ -n "$BAD" ]]; then echo "network-audit: Marketplace contact(s) in the logs:" >&2; printf '%s\n' "$BAD" >&2; exit 1; fi
exit 0
