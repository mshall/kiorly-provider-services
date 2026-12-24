#!/usr/bin/env bash
# Offline test for g02-deploy-rollback-plan.sh: refusals and the shape of the plan. Runs nothing against any environment.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; P="$HERE/g02-deploy-rollback-plan.sh"; F=0
ok() { echo "ok   $1"; }; bad() { echo "FAIL $1"; F=1; }
out="$("$P" 137478c8 0123abcd-provider-svc 2>&1)"; rc=$?
[[ $rc -eq 0 ]] && ok "valid inputs plan" || bad "valid inputs plan ($rc)"
for want in "137478c8-provider-svc" "image_tag=0123abcd-provider-svc" "release=false" "provider_migrate=off" "UNCHANGED" "image_tag=137478c8-provider-svc"; do grep -q -- "$want" <<<"$out" && ok "plan has: $want" || bad "plan lacks: $want"; done
grep -q "provider_migrate=apply" <<<"$out" && bad "plan must never contain apply" || ok "no apply in the plan"
"$P" 137478c8 latest >/dev/null 2>&1 && bad "floating tag accepted" || ok "floating tag refused"
"$P" 137478c8 main-provider-svc >/dev/null 2>&1 && bad "wrong shape accepted" || ok "wrong tag shape refused"
"$P" 137478 0123abcd-provider-svc >/dev/null 2>&1 && bad "short candidate sha accepted" || ok "short candidate sha refused"
"$P" 137478c8 137478c8-provider-svc >/dev/null 2>&1 && bad "same image accepted" || ok "same image refused"
"$P" 137478c8 0123abcd-provider-svc apply >/dev/null 2>&1 && bad "migrate apply accepted" || ok "migrate apply refused"
"$P" >/dev/null 2>&1 && bad "no args accepted" || ok "no args refused"
grep -q -E "gh workflow run .*--ref main" <<<"$out" && ok "dispatch pinned to main" || bad "dispatch not pinned to main"
exit $F
