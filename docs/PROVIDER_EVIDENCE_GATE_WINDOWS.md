# Provider evidence gate: procedure for TEST windows 1, 4 and 5 (CP-08a)

Status: PREPARATION. No TEST, LIVE or AWS contact was made to write this. Windows need a coordinator grant (CP-03). Public repo: synthetic values only, no hosts, accounts or secrets. Labels: FIXTURE_TESTED (scratch PostgreSQL 18), CODE-READ, UNVERIFIED.

## Coverage of the six class-A rows

The six `Provider` rows that differ at the same version only in `nextSlotAt`, `slotIndexedAt` and `syncedAt` (W603 class A) are resolved by the unit rule in `scripts/provider-group-sync.mjs` (PR 185, merged `2d21d97`): `nextSlotAt` plus `slotIndexedAt` move as one unit, `syncedAt` keeps the later stamp, any other differing column stays `SAME_VERSION_DIFFERENT`. Tests: `scripts/provider-group-sync.test.mjs` (the six row shapes as a pure plan, the copy direction against a database, and, added by CP-08a, the rollback `replay` direction against a database: dry run exit 0, `TOUCH` 6, one platform-newer row `KEPT_TARGET_NEWER`, `SAME_VERSION_DIFFERENT` 0, apply writes 6, second run `UP_TO_DATE`). `orphans` (T8-a) is provider-services PR 192 (open at the time of writing).

## Local pre-flight (any workstation, no TEST)

1. `GROUP_SYNC_TEST_PG=<admin url of a throwaway PostgreSQL 18> (18 is the measured version; 16 is UNVERIFIED) node --test scripts/provider-group-sync.test.mjs` expects 0 failures, 0 skipped.
2. Optional dry run on two scratch databases holding the six rows: `SYNC_SOURCE_URL=<provider scratch> SYNC_TARGET_URL=<platform scratch> node scripts/provider-group-sync.mjs replay --map <model-databases.json> --since <cutover time>` expects exit 0 and `counts.SAME_VERSION_DIFFERENT` 0 (`TOUCH` or `KEPT_TARGET_NEWER`; `TOUCH` 6 only for a fixture where the Provider copy holds the later stamps).

## Windows (selected criteria; the thresholds in the Clinic runbooks are binding)

| Window | What runs | Pass criterion | Needs |
|---|---|---|---|
| 1 | `Deploy to kx-test` of the current provider-services main (`release=true`), route parity, then `kiorly-test-provider-split-p5 run=<4-12 lowercase letters or digits> checks=v4 mode=apply scale=smoke` | route parity 0 deviations; V4 16 of 16 typed 503 (case 2 closed) | window gate: at least 12 GiB free disk (coordinator rule) and host memory at least 600 MB; the p5 preflight itself refuses memory under 600 MB and root disk under 8 GiB; deploy lock free |
| 4 | V7 rollback drill 9b: `switch-freeze apply`, `replay` dry with `--since <cutover>`, `verify` equal, armed R3 to R7, release, `switch-verify` | replay dry exit 0 with 0 `SAME_VERSION_DIFFERENT` (`TOUCH` or `KEPT_TARGET_NEWER`; six `TOUCH` expected for the current rows); 0 lost, 0 duplicated; RPO 0; Provider stop at most 300 s per freeze; `db_log_relation_missing` 0 | three things, none met on Clinic main today: (a) a provider-services main that carries the rule (PR 185) deployed; (b) `ps_sync_sha` in `providersplit.tf` refreshed from `7f4d4b37...` to the sha256 of `scripts/provider-group-sync.mjs` (`2b791f2c...` at this head), and `ps_migrate_sha` likewise, then planned and applied (class D, founder and MFA gated; without it the replay document refuses the image with exit 6); (c) a `<rule-head8>-provider-migrate` image built from that main, for example `Deploy to kx-test` with `release=false` and `provider_migrate=dry-run` (`release=true` alone does not build it: W647 recorded "migrate skipped", so the older `1893cae0` image without the rule would be used and the six rows would be `SAME_VERSION_DIFFERENT` again) |
| 5 | P5a quarantine `plan`, `apply`, `verify`, V1 smoke, `reverse`, second cycle | `READY failed=0`; rows 9,663 and hash `2c91ba79` equal before and after; catalog `45ab5d9f` equal; rename at most 1 s; V1 forward 0 lost, 0 duplicated, 0 double booked; relation lines 0 | windows 1 and 4 green on the exact head |

Runbooks (Clinic repo): `_docs/separation/VERTICAL_BOOKING_P5A_V7_ROLLBACK_DRILL_RUNBOOK_2026-12-26.md`, `_docs/separation/AH_C2_CLOSURE_PLAN_2026-12-27.md` (windows table), `_docs/separation/AH_C2_TEST_SWITCH_ROLLBACK_RUNBOOK_2026-12-26.md`. Rules that do not change: one deploy at a time, no LIVE, no flag change, stop on the first unexpected result, never edit rows by hand.
