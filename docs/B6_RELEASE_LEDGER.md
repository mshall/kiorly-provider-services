# B6 release ledger (W263, AH-C2 B6, G13 cases G and H)

Evidence labels used: BUILT, FIXTURE_TESTED (private Postgres 18 container), CODE-READ, UNVERIFIED. Nothing here was run on TEST or deployed.

## Problem (B6)

On TEST the Provider still runs on the shared `platform` database. That database has ONE `_prisma_migrations` ledger written by the Marketplace (230 rows, AH-C2 WS2 evidence). Consequences for independent release and rollback (G13 cases C, D, G, H):

1. The Provider's applied migrations are not visible anywhere: `provider-migrate.mjs` reports `SKIPPED_SHARED_LEDGER` and records nothing.
2. There is no record of which image pin (tag, digest) each service had when a migration range was applied, so "which version can still run on this schema" is a guess.
3. Case G and H assert "the applied ledger never shrinks and is identical after the older image ran". There is no tool that snapshots a ledger and proves that, and no per-service view of it in a shared database.

AH-C2 decides the physical split (three databases, WS2 baseline, WS3 roles). This design does not decide or pre-empt any of that: it adds a small, additive observation and record layer that works in the shared database today and in the own database after the split.

## Design

One table, in its OWN schema, created by the tool (no Prisma migration, no change to `schema.prisma`):

```
kiorly_release.service_ledger
  id           bigint generated always as identity primary key
  service      text   not null        -- marketplace | provider | platform | pharmacy ... (free text, lower-case, [a-z0-9-]{2,40})
  kind         text   not null        -- migration | image
  name         text   not null        -- migration folder name, or the logical image name (e.g. platform-provider)
  ref          text   not null        -- migration: checksum from _prisma_migrations ('' if unknown); image: pinned tag
  digest       text   not null default ''   -- image only: registry digest when known (sha256:...), else ''
  release_id   text   not null default '' -- the release id of the host release (state/<env>/applied), when known
  recorded_by  text   not null default ''  -- free text, e.g. the workflow run id; never a secret
  recorded_at  timestamptz not null default now()
  unique (service, kind, name, ref, digest, release_id)
```

Why its own schema: Prisma only inspects the schemas of its datasource (`public`). `prisma migrate diff` (case G, IND-17) therefore never sees the table as drift, and `provider-migrate.mjs` counts only `public` tables, so its `UNMANAGED_DATABASE` rule is unaffected. Why a table rather than a file: the record must be in the same place as the migrations it describes, so a database restore (case H) restores both.

Append-only, enforced in the database: a `BEFORE UPDATE OR DELETE` row trigger and a `BEFORE TRUNCATE` statement trigger raise an exception. The ledger can only grow; a rollback is recorded as a NEW row (the previous tag again, a later `id`), never an edit. The "current pin" of a service is the row of kind `image` with the highest `id` for `(service, name)`.

### Commands (`scripts/release-ledger.mjs`)

All commands: TEST only (`KX_ENV=test`, anything else exits 3), `DATABASE_URL` from the environment and never printed (errors are scrubbed, only the database name is shown), exit codes below. Write commands are DRY-RUN unless `--apply`.

| Command | Writes | What it does |
|---|---|---|
| `ensure [--apply]` | yes, with `--apply` | creates the schema, table and triggers if missing (idempotent: `create ... if not exists`, trigger replaced) |
| `record-migrations --service <s> [--only-dir <path>] [--apply]` | yes, with `--apply` | copies the finished, not rolled-back rows of `public._prisma_migrations` into the service ledger (`kind=migration`). With `--only-dir` only the migration names that exist as folders there (the Provider records only its own names even while the table is the Marketplace's). Idempotent through the unique key |
| `record-image --service <s> --name <n> --tag <t> [--digest <d>] [--release-id <r>] [--by <text>] [--apply]` | yes, with `--apply` | appends one `kind=image` row. The tag must be a pinned sha (7-40 hex with an optional `-provider`, `-provider-svc` (the real TEST Provider build tag form, `PLATFORM_PROVIDER_TAG=<sha>-provider-svc`), `-marketplace` or `-provider-migrate` suffix); `latest` or a branch name is refused |
| `snapshot [--out <file>] [--compact]` | no | prints (or writes) a JSON snapshot (`--compact`: one `name|checksum12|c` string per migration row, because SSM returns at most about 24 KB of output and the TEST platform ledger has 230 rows; a compact and a full snapshot compare on the first 12 checksum characters): database name, taken-at, `prismaLedger` (name, checksum, finished, rolledBack, in name order), `serviceLedger` (all rows), `currentPins` (per service and name), and a `sha256` over the stable parts. Works when the service ledger is not installed (`serviceLedger: null`, `installed: false`) |
| `compare --before <a.json> --after <b.json> [--expect-unchanged <service>,...] [--expect-changed <service>,...]` | no | pure comparison of two snapshots (needs no database). Checks: no `prismaLedger` row disappeared; no checksum changed; no row became unfinished or rolled back; the service ledger kept every earlier row byte-equal (only appends); and for each service named in `--expect-unchanged` no new rows and the same current pins, for each in `--expect-changed` at least one new row |

Exit codes: 0 ok, 3 refused (not TEST, missing input), 6 ledger violation found by `compare` (`LEDGER_SHRUNK`, `CHECKSUM_CHANGED`, `ROW_NOT_CLEAN`, `SERVICE_LEDGER_REWRITTEN`, `EXPECT_UNCHANGED_VIOLATED`, `EXPECT_CHANGED_VIOLATED`), 7 database or apply failure.

### How it serves the cases (what each assertion reads)

| Matrix assertion | Evidence from this tool |
|---|---|
| A, B, D: the opposite service is unchanged | `compare --expect-unchanged provider` (case A) or `marketplace` (case B): no new rows for that service, same current pins |
| C, D: rollback is a re-release; ledger not shrunk | `compare` before the upgrade and after the rollback: exit 0, and the rollback shows up as a later image row with the old tag |
| G: older image runs on the migrated schema, ledger identical | snapshot before and after the older image ran: `compare` exit 0 and the `prismaLedger` portion identical (`sha256` equal) |
| H: recover from a failed release, no data loss | the failed release's image row may exist, the recovery row repeats the previous tag, the migration ledger is unchanged |
| verification point 1 (artifact identity), 5 (data integrity) | `currentPins` and `prismaLedger` in the snapshot files attached to the results file |

### Integration and rollout (no deploy change in this PR)

- The tool ships in the existing `migrate` image target (`scripts/` is already in the image; the Dockerfile is NOT changed). On the TEST host an operator runs it the same way as the migrate step: `docker run --rm --network kx-test_default --env-file <product env file> -e KX_ENV=test <migrate image> node scripts/release-ledger.mjs snapshot` (UNVERIFIED on the host: the same compose network name and registry login assumptions as `docs/PROVIDER_MIGRATE.md`).
- `provider-migrate.mjs` is NOT modified (it is released work of W189). Writing rows after a migrate or a release is an explicit, separate `--apply` command in the rehearsal plan, so no deploy path starts writing by itself.
- The Marketplace side records its own rows with the same tool and `--service marketplace` (no Marketplace file is touched here; the Marketplace repo owner adopts it, or the operator runs it from the Provider migrate image against the shared database during the rehearsal, which is valid because the tool only reads `_prisma_migrations`).

### After the split (AH-C2)

Each service points the tool at its own database; `kiorly_release.service_ledger` then lives in each database and holds that service's rows only. Nothing in the layout changes. Fresh databases are created by `ensure --apply`. WS2's baseline decision (the Provider's own 8-migration ledger) is unaffected: the tool records whatever `_prisma_migrations` holds.

### Non-goals and limits (stated)

- It does not migrate, repair or roll back anything and has no down path.
- It does not decide which migration belongs to which service in a shared ledger (that is the WS2 name map); `--only-dir` is a name filter, not an ownership decision.
- It does not prove runtime compatibility of an older image (that is the TEST window), only the ledger and pin facts around it.
- Digest equality of images is only recorded when the operator supplies the digest (UNVERIFIED otherwise).

## Tests (FIXTURE_TESTED on a private Postgres 18 container)

Unit (always run): argument and tag validation, `compare` for every violation code with negative controls (a removed row, a changed checksum, an unfinished row, a rewritten service row, a violated `--expect-unchanged`), snapshot hash stability, URL scrubbing, TEST-only refusal.
Database (run when `RELEASE_LEDGER_TEST_PG` is set to an admin URL of a throwaway Postgres, like `PROVIDER_MIGRATE_TEST_PG`): `ensure` idempotent; UPDATE, DELETE and TRUNCATE on the ledger are refused by the triggers; `record-*` idempotent; dry-run writes nothing; the shared-ledger case (a Marketplace-shaped `_prisma_migrations`) records only the Provider's own names with `--only-dir`; `prisma migrate diff`-visible schemas are untouched (the table is outside `public`); and the emulated case G and H database halves of `docs/B6_RELEASE_LEDGER.md` section "Emulation".

## Emulation of the database halves of G and H (local, private container)

`scripts/release-ledger.test.mjs` runs, on a throwaway database: (1) apply the real Provider migrations to an empty database (ledger rows written exactly as `prisma migrate deploy` writes them), snapshot S0; (2) apply an additive NEW migration, record the NEW image pin, snapshot S1; (3) run what an OLDER image does to the database on boot (reads only, plus the older migrate step reporting `UP_TO_DATE` or `SKIPPED_SHARED_LEDGER`), snapshot S2 and prove `compare S1 S2` is clean and the ledger hash is identical; (4) inject a failing release (a non-additive migration is refused by `provider-migrate.mjs` with exit 6, nothing applied), prove the ledger is unchanged; (5) record the recovery pin (previous tag again) and prove S0..S4 only grew. What this cannot show: container ids, readiness, the Marketplace's migrate-on-boot with its own older image, or real image digests. Those stay window-only.
