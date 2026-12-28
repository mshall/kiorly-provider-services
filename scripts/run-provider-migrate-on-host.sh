#!/usr/bin/env bash
# Runs the Provider migration image once on the TEST host through SSM (W189). Used by the migrate job of `Deploy to kx-test`; refuses anything but TEST.
#   run-provider-migrate-on-host.sh <dry-run|apply> <image>
# The host takes the same flock as kx-deploy.sh (a running deploy makes this refuse, exit 75), logs in to the registry with the instance role, pulls the image and runs it.
# Container env files, in order (later file wins):
#   1. ${KX_PROVIDER_MIGRATE_ENV_DIR:-/opt/kx/env}/platform.env (product env file, always passed).
#   2. ${KX_PROVIDER_MIGRATE_ENV_DIR:-/opt/kx/env}/provider-database.env (own-database env file: the runtime role `kiorly_provider_runtime`, DML only). Optional: when absent only (1) is passed,
#      which keeps today's behaviour (shared `platform` database).
#   3. ${KX_PROVIDER_MIGRATOR_ENV_FILE:-<env dir>/provider-migrator.env} (placeholder host env file whose DATABASE_URL is a MIGRATOR login, DDL, not the runtime role).
#      Passed LAST when (2) is present, so the migration never runs with the runtime role. The credential SOURCE is an open Provider/coordinator decision: this is a placeholder path
#      only; this script creates, reads or writes no credential file and never prints a URL or password. When (2) is present and (3) is absent, unreadable, has no DATABASE_URL,
#      repeats the runtime DATABASE_URL or names the runtime role, the host step refuses (exit 65) before `docker run`.
# Environment: AWS_REGION (required). KX_PROVIDER_MIGRATE_ENV_DIR, KX_PROVIDER_MIGRATOR_ENV_FILE, KX_PROVIDER_MIGRATE_LOCK_FILE (default /var/lock/kx-deploy.lock) are absolute paths
# restricted to letters, digits, dot, underscore, dash and slash. DATABASE_URL never leaves the host and is never printed (the step prints only PROVIDER_MIGRATE status lines).
# Evidence label: BUILT; UNVERIFIED on the host (compose network name and host registry login are read from the existing host layout).
set -euo pipefail
mode="${1:?mode dry-run|apply}"; image="${2:?image}"
case "$mode" in dry-run) flag="" ;; apply) flag="--apply" ;; *) echo "mode must be dry-run or apply" >&2; exit 64 ;; esac
[[ "$image" =~ ^[0-9]+\.dkr\.ecr\.[a-z0-9-]+\.amazonaws\.com/kx-test/platform:[0-9a-f]{8}-provider-migrate$ ]] || { echo "image must be the kx-test platform repository, tag <8 hex>-provider-migrate" >&2; exit 64; }
: "${AWS_REGION:?AWS_REGION}"
env_dir="${KX_PROVIDER_MIGRATE_ENV_DIR:-/opt/kx/env}"
migrator_env="${KX_PROVIDER_MIGRATOR_ENV_FILE:-$env_dir/provider-migrator.env}"
lock_file="${KX_PROVIDER_MIGRATE_LOCK_FILE:-/var/lock/kx-deploy.lock}"
for p in "$env_dir" "$migrator_env" "$lock_file"; do
  [[ "$p" =~ ^/[A-Za-z0-9._/-]+$ ]] || { echo "path must be absolute and use only letters, digits, dot, underscore, dash and slash: $p" >&2; exit 64; }
  case "$p" in *..*) echo "path must not contain two consecutive dots: $p" >&2; exit 64 ;; esac
done
instance_id="$(aws ec2 describe-instances --region "$AWS_REGION" --filters "Name=tag:KxEnv,Values=test" "Name=instance-state-name,Values=running" --query 'Reservations[0].Instances[0].InstanceId' --output text)"
[ -n "$instance_id" ] && [ "$instance_id" != "None" ] || { echo "kx-test instance not found" >&2; exit 1; }
registry="${image%%/*}"
payload="$(cat <<HOST
set -euo pipefail
exec 9>${lock_file}
flock -n 9 || { echo "PROVIDER_MIGRATE status=REFUSED reason=a deploy is running (host lock held)"; exit 75; }
aws ecr get-login-password --region ${AWS_REGION} | docker login --username AWS --password-stdin ${registry} >/dev/null 2>&1
docker pull -q ${image} >/dev/null
net="\$(docker network ls --format '{{.Name}}' | grep -x 'kx-test_default' || true)"
[ -n "\$net" ] || { echo "PROVIDER_MIGRATE status=REFUSED reason=compose network kx-test_default not found"; exit 1; }
[ -f ${env_dir}/platform.env ] || { echo "PROVIDER_MIGRATE status=REFUSED reason=platform env file not found at ${env_dir}/platform.env"; exit 65; }
env_args=(--env-file ${env_dir}/platform.env)
if [ -f ${env_dir}/provider-database.env ]; then
  env_args+=(--env-file ${env_dir}/provider-database.env)
  migrator=${migrator_env}
  [ -f "\$migrator" ] || { echo "PROVIDER_MIGRATE status=REFUSED reason=migrator credential env file is not configured on the host (placeholder path ${migrator_env})"; exit 65; }
  runtime_url="\$(sed -n 's/^DATABASE_URL=//p' ${env_dir}/provider-database.env | tail -n 1 || true)"
  migrator_url="\$(sed -n 's/^DATABASE_URL=//p' "\$migrator" | tail -n 1 || true)"
  [ -n "\$migrator_url" ] || { echo "PROVIDER_MIGRATE status=REFUSED reason=migrator credential env file has no DATABASE_URL"; exit 65; }
  [ "\$migrator_url" != "\$runtime_url" ] || { echo "PROVIDER_MIGRATE status=REFUSED reason=migrator credential env file repeats the runtime DATABASE_URL (the runtime role is DML only and cannot migrate)"; exit 65; }
  migrator_user="\${migrator_url#*://}"; migrator_user="\${migrator_user%%[:@]*}"
  [ "\$migrator_user" != "kiorly_provider_runtime" ] || { echo "PROVIDER_MIGRATE status=REFUSED reason=migrator credential env file names the runtime role kiorly_provider_runtime: DML only, cannot run DDL"; exit 65; }
  env_args+=(--env-file "\$migrator")
fi
docker run --rm --network "\$net" "\${env_args[@]}" -e KX_ENV=test ${image} node scripts/provider-migrate.mjs ${flag}
HOST
)"
b64="$(printf '%s' "$payload" | base64 | tr -d '\n')"
cid="$(aws ssm send-command --region "$AWS_REGION" --instance-ids "$instance_id" --document-name AWS-RunShellScript --comment "provider migrate $mode" \
  --parameters "$(jq -n --arg c "echo ${b64} | base64 -d | bash" '{commands:[$c],executionTimeout:["900"]}')" --query Command.CommandId --output text)"
aws ssm wait command-executed --region "$AWS_REGION" --command-id "$cid" --instance-id "$instance_id" || true
status="$(aws ssm get-command-invocation --region "$AWS_REGION" --command-id "$cid" --instance-id "$instance_id" --query Status --output text)"
aws ssm get-command-invocation --region "$AWS_REGION" --command-id "$cid" --instance-id "$instance_id" --query StandardOutputContent --output text | grep -E '^( |PROVIDER_MIGRATE)' || true
[ "$status" = Success ] || { echo "provider migrate step failed (SSM status $status)" >&2; exit 1; }
