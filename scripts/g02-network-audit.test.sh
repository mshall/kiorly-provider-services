#!/usr/bin/env bash
# Offline test for g02-network-audit.sh (W344): URL-only matching. Red first: the previous whole-log text grep failed the first case below.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; A="$HERE/g02-network-audit.sh"; F=0
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
ok() { echo "ok   $1"; }; bad() { echo "FAIL $1"; F=1; }
run() { printf '%s\n' "$2" > "$T/log"; "$A" "$T/urls" "$T/log" >/dev/null 2>&1; local rc=$?; [[ $rc -eq $3 ]] && ok "$1" || bad "$1 (rc $rc, want $3)"; }
run "npm pack file name that contains the Marketplace name is not a contact" $'npm http fetch GET 200 https://registry.npmjs.org/@kiorly/platform/-/platform-1.0.0.tgz\nnpm notice filename: kiorly-marketplace-bridge-1.2.3.tgz\nnpm notice 12.3kB kiorly-marketplace-1.0.0.tgz' 0
run "registry URL with the Marketplace name as a package is not a Marketplace repository" $'GET https://registry.npmjs.org/kiorly-marketplace-client/-/kiorly-marketplace-client-1.0.0.tgz' 0
run "provider repository fetch is clean" $'fetch https://github.com/mshall/kiorly-provider-services.git' 0
run "Marketplace git URL fails" $'remote https://github.com/mshall/kiorly-marketplace.git/info/refs' 1
run "Marketplace git URL without suffix fails" $'GET https://github.com/mshall/kiorly-marketplace' 1
run "Marketplace API URL fails" $'GET https://api.github.com/repos/mshall/kiorly-marketplace/contents/apps/api/prisma/schema.prisma' 1
run "Marketplace raw URL fails" $'GET https://raw.githubusercontent.com/mshall/kiorly-marketplace/abc/schema.prisma' 1
run "Marketplace codeload URL fails" $'GET https://codeload.github.com/mshall/kiorly-marketplace/tar.gz/main' 1
run "case variant of the repository name fails" $'GET https://github.com/mshall/Kiorly-Marketplace.git' 1
run "request to the rewrite sink fails" $'GET https://blocked.invalid/marketplace/info/refs' 1
run "userinfo form fails" $'GET https://x-access-token@github.com/mshall/kiorly-marketplace.git' 1
run "a sibling repo whose name merely starts with the Marketplace name is clean" $'GET https://github.com/mshall/kiorly-marketplace-docs' 0
: > "$T/empty"; "$A" "$T/urls" "$T/empty" >/dev/null 2>&1 && ok "empty log is clean" || bad "empty log"
"$A" >/dev/null 2>&1; [[ $? -ne 0 ]] && ok "no arguments refused" || bad "no arguments accepted"
printf 'GET https://registry.npmjs.org/a/-/a-1.tgz\nGET https://registry.npmjs.org/a/-/a-1.tgz\n' > "$T/log"; "$A" "$T/urls" "$T/log" >/dev/null 2>&1; grep -q "2 https://registry.npmjs.org/a/-" "$T/urls" && ok "aggregated list written" || bad "aggregated list"
exit $F
