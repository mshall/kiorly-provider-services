# Provider schema migration step (W189, AH-C2 R3)

Evidence: BUILT, FIXTURE_TESTED against a throwaway Postgres 16 (unit and database tests). Not run on TEST. UNVERIFIED on the host: compose network name `kx-test_default`, registry login with the instance role.

Rule (coordinator, 25 Dec): the Provider owns its own migrations and its own `_prisma_migrations` ledger in its own database; two repositories never share one ledger. DeepSeek owns the database split itself (AH-C2); this step is the Provider-side mechanism and works before and after the split.

## What it does
`scripts/provider-migrate.mjs` (image target `migrate`), one-shot, idempotent, additive-only, TEST only (`KX_ENV=test`), DRY-RUN by default, `--apply` to write. It reads the database first and decides:

| Database state | Status | Action |
|---|---|---|
| empty (no tables, no ledger) = the Provider's own new database | `EMPTY_OWN_DB` then `PLANNED`/`APPLIED` | creates the full Provider ledger (baseline pair exempt from the additive scan, by name) |
| own ledger, migrations pending | `PENDING` | additive scan, then `prisma migrate deploy` |
| own ledger, nothing pending | `UP_TO_DATE` | none |
| ledger holds none of the Provider's migration names (today's shared `platform` database with the Marketplace's single ledger) | `SKIPPED_SHARED_LEDGER`, exit 0 | none: the Provider baseline is NEVER run into that database; its tables still come from the Marketplace copies until the split |
| tables but no ledger | `UNMANAGED_DATABASE`, exit 4 | refused |
| unfinished or rolled-back ledger row | `LEDGER_NOT_CLEAN`, exit 5 | refused, resolve by hand |
| pending migration with DROP TABLE/COLUMN/SCHEMA/DATABASE/TYPE, TRUNCATE, DELETE FROM, RENAME, column type change | `NOT_ADDITIVE`, exit 6 | refused; contract steps need a separate approved path |

Output is a `PROVIDER_MIGRATE status=... database=<name>` line; `DATABASE_URL` is never printed (errors are scrubbed).

## In the deploy path
`Deploy to kx-test` has `provider_migrate` = `off` (default, nothing changes) | `dry-run` | `apply`. When set, a `migrate` job (launch guard first, same pin and target) builds and pushes `<sha>-provider-migrate` (target `migrate`), then `scripts/run-provider-migrate-on-host.sh` runs it on the TEST host through SSM under the host deploy flock (a running deploy makes it refuse with 75), with the product env file passed by path. The `release` job needs it: a failed step stops the release, `off` (skipped) does not. Not allowed together with `image_tag`.

## Rollback note
Migrations are additive (expand now, contract later), so rolling the service back is a re-release of the previous image (`image_tag` input); the old image runs on the newer schema. The step never deletes ledger rows and has no down migration. Data recovery is a database snapshot restore (founder-gated infrastructure), not part of this step.

## Local run
`KX_ENV=test DATABASE_URL=<throwaway url> node scripts/provider-migrate.mjs [--apply]`; tests: `PROVIDER_MIGRATE_TEST_PG=<admin url> node --test scripts/provider-migrate.test.mjs`.

## Pay guard and the owner role (W549)

`--apply` sets `kiorly.pay_ledger_guard = 'deny'` on an EMPTY own database. The database owner role may not set a custom parameter (SQLSTATE 42501: only a superuser can; measured on TEST, W547). The migration is already applied then: `PAY_GUARD_FAILED reason="42501"` is followed by one line that says so and names the exact statement to run as a superuser (`ALTER DATABASE "<db>" SET kiorly.pay_ledger_guard = 'deny'`). Exit code 7 is unchanged; a second run reports `UP_TO_DATE` and does not set the guard again.
