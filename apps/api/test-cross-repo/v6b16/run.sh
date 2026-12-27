#!/usr/bin/env bash
# V6 B16 cross-repository qualification. Synthetic data, local databases only; nothing is deployed and no flag changes outside the test process.
# Needs: B16_CLINIC_API and B16_LAB_API (the apps/api directories of installed checkouts, the Clinic one built), and B16_PG = postgres://user:pass@127.0.0.1:port
# pointing at a THROWAWAY Postgres. It creates b16_clinic and b16_lab there when missing and migrates them.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
: "${B16_CLINIC_API:?}" "${B16_LAB_API:?}" "${B16_PG:?}"
export B16_CLINIC_DATABASE_URL="$B16_PG/b16_clinic" B16_LAB_DATABASE_URL="$B16_PG/b16_lab" TEST_DATABASE_URL="$B16_PG/b16_passport?schema=public"
for db in b16_clinic b16_lab b16_passport; do psql "$B16_PG/postgres" -tAc "select 1 from pg_database where datname='$db'" | grep -q 1 || psql "$B16_PG/postgres" -qc "create database $db"; done
(cd "$B16_CLINIC_API" && DATABASE_URL="$B16_CLINIC_DATABASE_URL" npx --no-install prisma migrate deploy >/dev/null)
(cd "$B16_LAB_API" && DATABASE_URL="$B16_LAB_DATABASE_URL" npx --no-install prisma migrate deploy >/dev/null)
cd "$here/../.."
NODE_OPTIONS='--experimental-vm-modules --max-old-space-size=8192' npx --no-install jest -c test-cross-repo/v6b16/jest.config.js --runInBand --forceExit "$@"
