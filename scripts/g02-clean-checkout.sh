#!/usr/bin/env bash
# G02 clean-checkout proof for kiorly-provider-services (W261). Read-only against GitHub, writes only inside the scratch dir it is given.
#   scripts/g02-clean-checkout.sh <scratch-dir> <full-commit-sha> [--integration]
# What it proves (each step logs its exit code to <scratch>/evidence.tsv; the script exits non-zero when any step fails):
#   1. a FRESH shallow fetch of exactly <sha> from the provider's own public repository (no local clone reuse, no worktree, no node_modules copy);
#   2. only declared dependencies: `node scripts/bootstrap.mjs` (libs.lock.json pins), `npm ci` with an empty npm cache, `bootstrap --check`;
#   3. typecheck, prisma generate, unit tests, build, migrations on a throwaway Postgres 18, boot smoke (stub "marketplace" peer), repo gates, no-copies guard;
#   4. the Marketplace is not reachable: git rewrites every marketplace URL to an invalid host and the network log is audited afterwards (any marketplace URL fails the run);
#      on macOS the marketplace checkouts on this machine are additionally denied to the process tree by sandbox-exec (G02_DENY_PATHS, space separated).
# Needs: git, docker (Postgres 18, port chosen by Docker, container removed at the end), Node >= 26 on PATH or in G02_NODE_BIN, network to github.com and the npm registry.
set -uo pipefail
SCRATCH="${1:?scratch dir}"; SHA="${2:?full 40 hex commit sha}"; INTEGRATION="${3:-}"
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "need a full 40-hex sha" >&2; exit 2; }
REPO_URL="${G02_REPO_URL:-https://github.com/mshall/kiorly-provider-services.git}"
[[ -n "${G02_NODE_BIN:-}" ]] && export PATH="$G02_NODE_BIN:$PATH"
mkdir -p "$SCRATCH" && SCRATCH="$(cd "$SCRATCH" && pwd)"
SRC="$SCRATCH/src"; LOG="$SCRATCH/logs"; EV="$SCRATCH/evidence.tsv"
[[ -e "$SRC" ]] && { echo "scratch already holds a checkout: use an empty dir" >&2; exit 2; }
mkdir -p "$LOG" "$SCRATCH/home" "$SCRATCH/npm-cache"; : > "$EV"
# G02_ALLOW_MARKETPLACE_SCHEMA=1 is the CONTROL run: the marketplace URL rewrite is removed so the run shows every marketplace touchpoint instead of failing at the first one (the file denial stays on).
ALLOW="${G02_ALLOW_MARKETPLACE_SCHEMA:-0}"
# Isolated environment: own HOME, own git config (no credential helper, no url rewrites except the marketplace block), own empty npm cache.
if [[ "$ALLOW" == "1" ]]; then printf '[advice]\n\tdetachedHead = false\n' > "$SCRATCH/gitconfig"; else
cat > "$SCRATCH/gitconfig" <<'EOF'
[url "https://blocked.invalid/marketplace/"]
	insteadOf = https://github.com/mshall/kiorly-marketplace
	insteadOf = git@github.com:mshall/kiorly-marketplace
	insteadOf = ssh://git@github.com/mshall/kiorly-marketplace
[advice]
	detachedHead = false
EOF
fi
export HOME="$SCRATCH/home" GIT_CONFIG_GLOBAL="$SCRATCH/gitconfig" GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 GIT_CURL_VERBOSE=1
export npm_config_cache="$SCRATCH/npm-cache" npm_config_audit=false npm_config_fund=false npm_config_loglevel=http npm_config_update_notifier=false
unset GH_TOKEN GITHUB_TOKEN NODE_PATH
FAILS=0
step() { # name, command...
  local name="$1"; shift; local t0=$SECONDS
  "$@" > "$LOG/$name.log" 2>&1; local rc=$?
  printf '%s\t%s\t%ss\n' "$name" "$rc" "$((SECONDS - t0))" | tee -a "$EV"
  [[ $rc -ne 0 ]] && FAILS=$((FAILS + 1)); return 0
}
# Optional macOS deny of marketplace checkouts for everything run through `run`.
run() {
  if command -v sandbox-exec >/dev/null 2>&1 && [[ -n "${G02_DENY_PATHS:-}" ]]; then
    local prof="(version 1)(allow default)"; for p in $G02_DENY_PATHS; do prof+="(deny file-read* (subpath \"$p\"))"; done
    sandbox-exec -p "$prof" "$@"
  else "$@"; fi
}
inb() { (cd "$SRC" && run "$@"); }
echo -e "node\t$(node --version)\tnpm $(npm --version)" | tee -a "$EV"
# 1. fresh fetch of exactly the sha
mkdir -p "$SRC" && git -C "$SRC" init -q && git -C "$SRC" remote add origin "$REPO_URL"
step fetch bash -c "git -C '$SRC' fetch -q --depth 1 origin $SHA && git -C '$SRC' checkout -q --detach FETCH_HEAD && test \"\$(git -C '$SRC' rev-parse HEAD)\" = $SHA"
[[ $FAILS -eq 0 ]] || { echo "fetch failed"; exit 1; }
# no marketplace repository inside the checkout, nothing linked to a sibling directory
step layout bash -c "cd '$SRC' && ! find . -path ./.git -prune -o \( -name kiorly-marketplace -o -name 'kiorly-marketplace*' \) -print | grep . && ! find . -path ./.git -prune -o -type l -print | grep ."
# 2. declared dependencies only
step bootstrap inb node scripts/bootstrap.mjs
step npm-ci inb npm ci --no-audit --no-fund
step prisma-client inb node scripts/bootstrap.mjs --prisma-client
step bootstrap-check inb node scripts/bootstrap.mjs --check
# 3. build and test
step typecheck inb npm run typecheck
step prisma-generate bash -c "cd '$SRC/apps/api' && npx prisma generate"
step unit inb npm run test:unit
step build inb npm run build
step tree-gate inb node scripts/tree-gate.mjs
step bridge-register inb node scripts/bridge-register.mjs
step data-ownership inb node scripts/data-ownership-check.mjs
step no-copies inb node scripts/duplicate-guard.mjs --manifest scripts/ratchet/marketplace-manifest.json --report "$SCRATCH/no-copies-report.md"
step derive-schema-check inb node scripts/derive-schema.mjs --check
# database: throwaway Postgres 18, own container, own port, removed at the end
CN="g02-pg-$$"; DBURL=""
if docker run -d --rm --name "$CN" -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=provider_g02 -p 127.0.0.1::5432 postgres:18-alpine > "$LOG/pg-start.log" 2>&1; then
  PORT="$(docker port "$CN" 5432/tcp | head -1 | sed 's/.*://')"
  DBURL="postgresql://postgres:postgres@127.0.0.1:${PORT}/provider_g02?schema=public"
  for _ in $(seq 1 40); do docker exec "$CN" pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
  step migrate-deploy bash -c "cd '$SRC/apps/api' && DATABASE_URL='$DBURL' npx prisma migrate deploy"
  step boot-smoke bash -c "cd '$SRC' && DATABASE_URL='$DBURL' SMOKE_DATABASE_URL='$DBURL' node scripts/smoke.mjs"
  if [[ "$INTEGRATION" == "--integration" ]]; then
    # the shared test kit defaults the per-run database to 127.0.0.1:5433, a port other work on a machine may own: TEST_DATABASE_URL points it at the private container instead
    docker exec "$CN" psql -U postgres -c 'CREATE DATABASE provider_it' > "$LOG/pg-int-db.log" 2>&1
    ADMIN="postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres"
    step integration bash -c "cd '$SRC' && KX_TEST_ADMIN_URL='$ADMIN' TEST_DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:${PORT}/provider_it?schema=public' npm run test:integration -w apps/api"
  fi
  docker rm -f "$CN" >/dev/null 2>&1
else echo -e "postgres\t1\tdocker start failed" | tee -a "$EV"; FAILS=$((FAILS + 1)); fi
# digests of the build output (the artifact this commit produces)
step digest bash -c "cd '$SRC/apps/api/dist' && find . -type f -print0 | sort -z | xargs -0 shasum -a 256 | shasum -a 256 | cut -d' ' -f1 > '$SCRATCH/dist.sha256' && cat '$SCRATCH/dist.sha256'"
# 4. network audit: every URL contacted by git and npm during the run
cat "$LOG"/fetch.log "$LOG"/bootstrap.log "$LOG"/npm-ci.log "$LOG"/prisma-client.log "$LOG"/bootstrap-check.log | grep -o -E "https?://[A-Za-z0-9._~:/?#@!$&'()*+,;=%-]+" | sed -E 's#^(https?://[^/]+/[^/]+/[^/ ]*).*#\1#; s#^(https?://[^/]+)/?$#\1#' | sort | uniq -c | sort -rn > "$SCRATCH/urls-contacted.txt"
if [[ "$ALLOW" == "1" ]]; then
  grep -h -i -E "kiorly-marketplace" "$LOG"/fetch.log "$LOG"/bootstrap.log "$LOG"/npm-ci.log "$LOG"/prisma-client.log "$LOG"/bootstrap-check.log | grep -E "fetch -q|GET /mshall|POST /mshall" | sed -E 's/^[0-9:.]+ +//' | sort | uniq -c > "$SCRATCH/marketplace-touchpoints.txt"
  step network-audit bash -c "cat '$SCRATCH/marketplace-touchpoints.txt'; true"
else
step network-audit bash -c "! grep -i -E 'kiorly-marketplace|blocked\.invalid' '$SCRATCH/urls-contacted.txt' && ! grep -i -l -E 'kiorly-marketplace|blocked\.invalid' '$LOG'/fetch.log '$LOG'/bootstrap.log '$LOG'/npm-ci.log '$LOG'/prisma-client.log '$LOG'/bootstrap-check.log | grep ."
fi
echo -e "total-failed-steps\t$FAILS" | tee -a "$EV"
exit $((FAILS > 0))
