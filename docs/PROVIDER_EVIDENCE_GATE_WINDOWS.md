# Provider evidence gate: procedure for TEST windows 1, 4 and 5 (CP-08a)

Status: PREPARATION. No TEST, LIVE or AWS contact was made to write this. Windows need a coordinator grant (CP-03). Public repo: synthetic values only, no hosts, accounts or secrets. Labels: FIXTURE_TESTED (scratch PostgreSQL 18), CODE-READ, UNVERIFIED.

## Coverage of the six class-A rows

The six `Provider` rows that differ at the same version only in `nextSlotAt`, `slotIndexedAt` and `syncedAt` (W603 class A) are resolved by the unit rule in `scripts/provider-group-sync.mjs` (PR 185, merged `2d21d97`): `nextSlotAt` plus `slotIndexedAt` move as one unit, `syncedAt` keeps the later stamp, any other differing column stays `SAME_VERSION_DIFFERENT`. Tests: `scripts/provider-group-sync.test.mjs` (the six row shapes as a pure plan, the copy direction against a database, and, added by CP-08a, the rollback `replay` direction: dry run exit 0, `TOUCH` 6, `SAME_VERSION_DIFFERENT` 0, apply writes 6, second run `UP_TO_DATE`). `orphans` (T8-a) is provider-services PR 192 (open at the time of writing).

## Local pre-flight (any workstation, no TEST)

1. `GROUP_SYNC_TEST_PG=<admin url of a throwaway Postgres 16 or 18> node --test scripts/provider-group-sync.test.mjs` expects 0 failures, 0 skipped.
2. Optional dry run on two scratch databases holding the six rows: `SYNC_SOURCE_URL=<provider scratch> SYNC_TARGET_URL=<platform scratch> node scripts/provider-group-sync.mjs replay --map <model-databases.json> --since <cutover time>` expects exit 0, `counts.SAME_VERSION_DIFFERENT` 0, `counts.TOUCH` 6.

## Windows (order and pass criteria; details in the Clinic runbooks)

| Window | What runs | Pass criterion | Needs |
|---|---|---|---|
| 1 | `Deploy to kx-test` of the current provider-services main (`release=true`), route parity, then `kiorly-test-provider-split-p5 checks=v4 mode=apply scale=smoke` | route parity 0 deviations; V4 16 of 16 typed 503 (case 2 closed) | host memory at least 600 MB and 12 GiB free disk (the preflight refuses otherwise), deploy lock free |
| 4 | V7 rollback drill 9b: `switch-freeze apply`, `replay` dry with `--since <cutover>`, `verify` equal, armed R3 to R7, release, `switch-verify` | replay dry exit 0 with 0 `SAME_VERSION_DIFFERENT` (the six rows resolve as `TOUCH`); 0 lost, 0 duplicated; RPO 0 | window 1 deployed (the rule must be on the host copy of the tool: sha256 in `providersplit.tf`) |
| 5 | P5a quarantine `plan`, `apply`, `verify`, V1 smoke, `reverse`, second cycle | `READY failed=0`; rows 9,663 and hash `2c91ba79` equal before and after; relation lines 0 | windows 1 and 4 green on the exact head |

Runbooks (Clinic repo): `_docs/separation/VERTICAL_BOOKING_P5A_V7_ROLLBACK_DRILL_RUNBOOK_2026-12-26.md`, `_docs/separation/AH_C2_CLOSURE_PLAN_2026-12-27.md` (windows table), `_docs/separation/AH_C2_TEST_SWITCH_ROLLBACK_RUNBOOK_2026-12-26.md`. Rules that do not change: one deploy at a time, no LIVE, no flag change, stop on the first unexpected result, never edit rows by hand.
