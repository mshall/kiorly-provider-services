#!/usr/bin/env bash
# Runs the Provider migration image once on the TEST host through SSM (W189). Used by the migrate job of `Deploy to kx-test`; refuses anything but TEST.
#   run-provider-migrate-on-host.sh <dry-run|apply> <image>
# The host takes the same flock as kx-deploy.sh (a running deploy makes this refuse, exit 75), logs in to the registry with the instance role, pulls the image and runs it with the
# product env file by path (/opt/kx/env/platform.env): DATABASE_URL never leaves the host and is never printed (the step prints only a PROVIDER_MIGRATE status line).
# Needs (env): AWS_REGION. Evidence label: BUILT; UNVERIFIED on the host (compose network name and host registry login are read from the existing host layout).
set -euo pipefail
mode="${1:?mode dry-run|apply}"; image="${2:?image}"
case "$mode" in dry-run) flag="" ;; apply) flag="--apply" ;; *) echo "mode must be dry-run or apply" >&2; exit 64 ;; esac
[[ "$image" =~ ^[0-9]+\.dkr\.ecr\.[a-z0-9-]+\.amazonaws\.com/kx-test/platform:[0-9a-f]{8}-provider-migrate$ ]] || { echo "image must be the kx-test platform repository, tag <8 hex>-provider-migrate" >&2; exit 64; }
: "${AWS_REGION:?AWS_REGION}"
instance_id="$(aws ec2 describe-instances --region "$AWS_REGION" --filters "Name=tag:KxEnv,Values=test" "Name=instance-state-name,Values=running" --query 'Reservations[0].Instances[0].InstanceId' --output text)"
[ -n "$instance_id" ] && [ "$instance_id" != "None" ] || { echo "kx-test instance not found" >&2; exit 1; }
registry="${image%%/*}"
payload="$(cat <<HOST
set -euo pipefail
exec 9>/var/lock/kx-deploy.lock
flock -n 9 || { echo "PROVIDER_MIGRATE status=REFUSED reason=a deploy is running (host lock held)"; exit 75; }
aws ecr get-login-password --region ${AWS_REGION} | docker login --username AWS --password-stdin ${registry} >/dev/null 2>&1
docker pull -q ${image} >/dev/null
net="\$(docker network ls --format '{{.Name}}' | grep -x 'kx-test_default' || true)"
[ -n "\$net" ] || { echo "PROVIDER_MIGRATE status=REFUSED reason=compose network kx-test_default not found"; exit 1; }
docker run --rm --network "\$net" --env-file /opt/kx/env/platform.env -e KX_ENV=test ${image} node scripts/provider-migrate.mjs ${flag}
HOST
)"
b64="$(printf '%s' "$payload" | base64 | tr -d '\n')"
cid="$(aws ssm send-command --region "$AWS_REGION" --instance-ids "$instance_id" --document-name AWS-RunShellScript --comment "provider migrate $mode" \
  --parameters "$(jq -n --arg c "echo ${b64} | base64 -d | bash" '{commands:[$c],executionTimeout:["900"]}')" --query Command.CommandId --output text)"
aws ssm wait command-executed --region "$AWS_REGION" --command-id "$cid" --instance-id "$instance_id" || true
status="$(aws ssm get-command-invocation --region "$AWS_REGION" --command-id "$cid" --instance-id "$instance_id" --query Status --output text)"
aws ssm get-command-invocation --region "$AWS_REGION" --command-id "$cid" --instance-id "$instance_id" --query StandardOutputContent --output text | grep -E '^( |PROVIDER_MIGRATE)' || true
[ "$status" = Success ] || { echo "provider migrate step failed (SSM status $status)" >&2; exit 1; }
