# Provider group sync: copy, verify and rollback replay (AH-C2 N5, W546)

Tool: `scripts/provider-group-sync.mjs` (test: `scripts/provider-group-sync.test.mjs`). One tool for the whole PROVIDER-owned table group (117 tables, plus the 5 replicated kernel tables with `--kernel`). It generalises the one-table `scripts/vertical-booking-replay.mjs` (W532) and keeps its safety properties. Evidence: FIXTURE_TESTED (PostgreSQL 18, 45 tests, 42 kill-mutations) and MEASURED on a restore of the latest TEST `platform` dump in a scratch container (see the AH-C2 plan, section 4 and criterion 13). It has NOT been run against TEST or LIVE.

## Commands

| Command | Source (read only) | Target (the only database written) | Use |
|---|---|---|---|
| `copy` | `platform` | `kiorly_provider` | cutover step 4 and the delta of step 5 (idempotent, nothing is deleted) |
| `replay --since <cutover time>` | `kiorly_provider` | `platform` | rollback: rows the Provider wrote after the cutover go back, newer wins |
| `verify --mode equal` | `platform` | `kiorly_provider` | after `copy`: count and digest per table are equal |
| `verify --mode covered` | `kiorly_provider` | `platform` | after `replay`: every Provider row exists in `platform` at the same or a newer version |

```
export SYNC_SOURCE_URL=<source>  SYNC_TARGET_URL=<target>        # never printed
node scripts/provider-group-sync.mjs copy   --map <model-databases.json> --kernel                          # dry run (default), exit 3 on conflicts
KX_ENV=test node scripts/provider-group-sync.mjs copy --map ... --kernel --apply --confirm-target kiorly_provider
node scripts/provider-group-sync.mjs verify --map ... --kernel --mode equal
# rollback, Provider stopped first:
node scripts/provider-group-sync.mjs replay --map ... --kernel --since 2026-12-26T09:00:00Z                # dry run
KX_ENV=test node scripts/provider-group-sync.mjs replay --map ... --kernel --since <T> --apply --confirm-target platform
node scripts/provider-group-sync.mjs verify --map ... --mode covered
```

`--map` is the ownership map (`model-databases.json`: model name to owner; the PROVIDER group is selected, `ALL` entries are the kernel tables). `--tables A,B` names tables explicitly. The map is the one published by `@kiorly/platform` (`model-databases.json`) or the Marketplace `apps/api/boundaries/generated/model-databases.json`.

## Switch preparation additions (W549, 26 Dec 2026)

| Option | Commands | Meaning |
|---|---|---|
| `--as-of <ISO>` | `copy`, `verify` | Kernel tables that have `updatedAt` (`KvState`) are read only up to this time, the write freeze time of the final delta. Rows the other services of the shared database keep writing afterwards (the `svcport` nonces) can no longer make the verification of the final delta fail. `verify --mode equal` still compares count and digest for the group tables and treats kernel tables as covered. |
| `--since <ISO>` | `replay`, `verify --mode covered` | As before for the group tables (a row not newer than the cutover that is missing in the target is a `BACKUP_GAP`). Kernel tables with `updatedAt` are read only for rows NEWER than the cutover: older kernel rows are copies, and the platform may have purged them (an expired nonce is not a backup gap and is not resurrected). |
| `--exclude A,B` | all | Removes tables from the list. Needed for a replay and a covered verification: the tables created by the Provider migrations (`ProviderAvailability*`) exist only in `kiorly_provider`, so with `platform` as the target they would be refused as `TARGET_TABLE_MISSING`. Rows written there after the cutover have no home in `platform` and are not replayed (state this in the rollback decision). |

**TOUCH columns (W549, found on TEST):** while the Provider runs, 7 of 15 `Provider` rows differ from their copy only in `slotIndexedAt` and `syncedAt`: the service stamps them without moving `updatedAt`, so the rows were `SAME_VERSION_DIFFERENT` (exit 3) and a final delta could never pass. `TOUCH_COLUMNS = { Provider: ['slotIndexedAt','syncedAt'] }`: (the `Provider` table has no `updatedAt` at all, so the first fix of PR 173 never applied: measured again on TEST with it) a difference confined to these columns is `TOUCH` when the table has no version or at the same version (the LATER stamp per column is written alone, by a guarded `UPDATE` that still requires the planned version and an earlier or missing stamp in the target); an earlier or equal stamp is `KEPT_TARGET_NEWER`; any other differing column stays a conflict. `TOUCH` counts as not covered in `verify --mode covered`.

`--as-of` and `--since` exclude each other; `--as-of` does not belong to `replay`; `--since` on `verify` needs `--mode covered`. Tests: `kernelChecks` (own database pair) and 6 more kill-mutations.

## Safety properties (each has a test and a mutation)

- Dry run by default. A write needs `--apply`, `KX_ENV=test` (`KX_ENV=live` additionally needs `GROUP_SYNC_LIVE_GATE_RECORD`, the recorded gate; no LIVE write exists without it) and `--confirm-target` with the exact target database name. Source equal to target is refused (exit 4).
- The source session is read only and verified with `SHOW transaction_read_only`; the tests make any write to the source raise.
- Newer wins on `updatedAt` (strictly). A row never changes tenant: `sub`, `dependantId`, `ownerSub`, `organizationId`, `orgRef`, `orgId`, `clinicId`, `tenantId` and `createdAt` are identity columns; a difference is a conflict. A table without `updatedAt` has no version: equal rows are SAME, a differing row is a conflict.
- Conflicts (exit 3, nothing is written, rows named by key and COLUMN NAMES only): `IDENTITY_MISMATCH`, `SAME_VERSION_DIFFERENT`, `STATE_REGRESSION` (a terminal `VerticalBooking` state going back to HELD), `BACKUP_GAP` (with `--since`: a row not newer than the cutover is missing in the target), `COLUMN_MISSING_IN_TARGET`.
- One transaction, tables parents first (foreign-key order, then name). The statement repeats the version, identity and state guards (`ON CONFLICT ... DO UPDATE ... WHERE`), so a target row that changed after the plan is never overwritten; any row count mismatch, unique violation or foreign key violation rolls everything back (`ABORTED`, exit 3, the constraint name only). Row values are copied as the server prints them (no JavaScript rounding), with the target column type cast. Identity sequences are moved to at least the source position.
- Index unit (W621, AH-C2 closure, `Provider` only): `nextSlotAt` and `slotIndexedAt` are ONE unit (`UNIT_COLUMNS`), never moved per column. A same-version difference confined to the unit, `syncedAt` and nothing else is `TOUCH` and is resolved as a whole: the side with the later non-null `slotIndexedAt` supplies both values; equal stamps or a missing stamp on either side give NULL for both (the indexer rebuilds them within a minute). `syncedAt` keeps the later stamp. The apply writes the unit and the stamp in ONE `UPDATE` guarded by the target values read at plan time; a result equal to the target is not written (a second run is `UP_TO_DATE`). A row that also differs in any other column (`status`, `sourceVersion`, a projection or identity column) stays `SAME_VERSION_DIFFERENT` and is never resolved by this rule.
- Kernel tables (`--kernel`): `OutboxEvent` is copied only for rows of the group's own aggregate types and is insert-only (a differing row is kept, never a conflict, because it has no version); `KvState` is copied whole (namespaced keys). Replay reads all kernel rows of the Provider database.
- Deterministic: same input, same plan digest. Output never contains a row value or a connection string.

## Limits (read before a real run)

- Whole tables are read into memory (refused above 2,000,000 rows per table). TEST size is far below that (the PROVIDER group held 229 rows and the kernel 11,684 rows in the 25 Dec 2026 dump).
- Rows deleted in the Provider after the cutover are not replayed (a replay inserts and updates only). Deletions need a decision before a rollback that must carry them.
- The tool does not stop the Provider: the write freeze (cutover step 5) is the operator's. A replay while the Provider still writes is detected as `TARGET_CHANGED` only when it hits a target row, so stop the Provider first.
- `ProviderAvailability*` tables have no source in `platform` (new): they are reported as `sourceAbsent` in a copy and are not part of the PROVIDER map (add them with `--tables` when replaying).
- It does not copy PLATFORM or MARKETPLACE owned tables and does not touch the Pay ledger.

Tests: `node --test scripts/provider-group-sync.test.mjs` (unit and logic mutants); with `GROUP_SYNC_TEST_PG=<admin url of a throwaway Postgres>` the database suite and its mutants run too.
