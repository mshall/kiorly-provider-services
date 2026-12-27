#!/usr/bin/env bash
# G02 independent deploy and rollback: PLAN PRINTER (W261). It runs NOTHING against any environment: it validates the inputs with the same resolver the
# `Deploy to kx-test` workflow uses and prints the exact, ordered `gh workflow run` commands and the checks around them, for an operator who holds a
# TEST window granted by the coordinator (docs/G02_INDEPENDENT_DEPLOY_ROLLBACK.md). TEST only; there is no execute mode on purpose.
#   scripts/g02-deploy-rollback-plan.sh <candidate-main-sha8> <previous-pinned-tag> [off|dry-run]
#   candidate-main-sha8   first 8 hex of the provider main commit to release (the workflow builds main HEAD: this must equal it)
#   previous-pinned-tag   the tag the provider runs on TEST today, <8 hex>-provider-svc (the rollback target; it must still exist in the registry)
#   migrate mode          provider_migrate for step 3 (default off; apply is not part of this plan)
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cand="${1:-}"; prev="${2:-}"; mig="${3:-off}"
[[ -n "$cand" && -n "$prev" ]] || { echo "usage: g02-deploy-rollback-plan.sh <candidate-sha8> <previous-pinned-tag> [off|dry-run]" >&2; exit 2; }
[[ "$mig" == "off" || "$mig" == "dry-run" ]] || { echo "plan: provider_migrate in this plan is off or dry-run only (apply needs its own approval)" >&2; exit 2; }
cand_tag="$("$HERE/resolve-provider-tag.sh" "" false "$cand" off)"                 # <cand>-provider-svc, validates 8 hex
prev_tag="$("$HERE/resolve-provider-tag.sh" "$prev" true "$cand" off)"             # validates the pinned shape, release=true
[[ "$cand_tag" != "$prev_tag" ]] || { echo "plan: candidate and previous tag are the same image; nothing to prove" >&2; exit 1; }
R="--repo mshall/kiorly-provider-services --ref main"
cat <<PLAN
G02 plan (TEST only, nothing below has been run). candidate=$cand_tag previous=$prev_tag migrate=$mig
0. Preconditions: coordinator TEST window granted (mailbox ANSWER naming this repo and sha); W231 release train not running; \`gh run list --repo mshall/kiorly-provider-services --workflow "Deploy to kx-test" --limit 3\` shows no run in progress; provider main HEAD short sha is $cand.
1. Record BEFORE: provider tag on the host, marketplace tag on the host and the TEST build id (read-only; method in the runbook section 3). Marketplace tag must be written down: it must be identical in step 5.
2. BUILD ONLY (no host change):  gh workflow run "Deploy to kx-test" $R -f release=false -f image_tag= -f provider_migrate=off
   expect: image $cand_tag pushed to the existing registry repository, no release job.
$( [[ "$mig" == "dry-run" ]] && echo "3. MIGRATE DRY-RUN (plan only, guarded, shared ledger skipped):  gh workflow run \"Deploy to kx-test\" $R -f release=true -f provider_migrate=dry-run   (a separate run; it builds main HEAD and runs the plan before releasing, so use it INSTEAD of step 4 and say so in the evidence)" || echo "3. (migrate step off: no schema change in this window)" )
4. INDEPENDENT RELEASE of the provider alone, re-releasing the exact image built in step 2 (no rebuild):  gh workflow run "Deploy to kx-test" $R -f release=true -f image_tag=$cand_tag -f provider_migrate=off
   expect: only compose service platform-provider changes to $cand_tag; smoke https://api.test.kiorly.com/api/v1/health/ready passes.
5. Verify AFTER release: provider health live, ready, service (independent); marketplace tag and marketplace health UNCHANGED from step 1; record the run id and the host tags.
6. ROLLBACK of the provider alone (no rebuild):  gh workflow run "Deploy to kx-test" $R -f release=true -f image_tag=$prev_tag -f provider_migrate=off
   expect: the workflow first confirms $prev_tag exists in the registry, then platform-provider returns to $prev_tag; the schema stays (additive migrations only).
7. Verify AFTER rollback: provider tag equals step 1, health green, marketplace tag still unchanged. Write the evidence (runbook section 5).
Check each run once with \`gh run view <id>\`; no polling loops. If any step fails: stop, do not retry blindly, report the run id.
PLAN
