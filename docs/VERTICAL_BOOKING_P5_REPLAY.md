# Vertical booking P5 rollback replay (gate G4) and post-deletion tests (gate G6)

Author W532 (25 Dec 2026). Part of D09 wave 6, step P5 (drop of the Marketplace copy of `VerticalBooking`). Public repo: no hosts, accounts, secrets or real data; every value below is synthetic.
Labels: **FIXTURE_TESTED** (local PostgreSQL 18 container, synthetic rows), **CODE-READ**, **UNVERIFIED**, **PROPOSED**. Nothing in this change deletes, migrates or drops anything, and nothing was applied to a TEST or LIVE database.
Readiness report and gate table: Clinic `_docs/separation/VERTICAL_BOOKING_P5_READINESS_2026-12-25.md` (W531). This page is the provider-lane piece it asked for in its section 8.

## 1. What the replay is for

P5 rollback = restore the pre-deletion backup of the Marketplace copy, then replay every transaction the provider (the owner) took AFTER the backup, so nothing a patient did in between is lost.
The P3 backfill (`scripts/vertical-booking-backfill.mjs`) cannot do this: it is insert-only and reports a changed row as a CONFLICT by design, and it stays unchanged. The replay tool is a separate, newer-wins tool.

`scripts/vertical-booking-replay.mjs` (tests: `scripts/vertical-booking-replay.test.mjs`).

| Property | How it is enforced |
|---|---|
| Dry run by default | `plan` and `run` without `--apply` write nothing; `--apply` also needs `KX_ENV=test` (`KX_ENV=live` additionally needs `P5_LIVE_GATE_RECORD`, the recorded LIVE gate) and `--confirm-target <exact name of the restored database>` |
| Never writes the source (the owner) | the source session is `default_transaction_read_only = on` and the tool refuses to continue unless `SHOW transaction_read_only` answers `on`; the fixture puts a trigger on the owner table that raises on any write |
| Never replays onto the owner | the same database for source and target exits 4 |
| Newer wins, never overwrites newer | version = `updatedAt` (the table has no version column). A row is written only when the source is STRICTLY newer. The write is guarded inside the statement too (`ON CONFLICT (id) DO UPDATE ... WHERE restored.updatedAt < source.updatedAt AND identity equal AND no terminal-to-HELD`), so a restored row that changed after the plan was read is still never overwritten; if that happens the whole transaction rolls back (`ABORTED`) |
| Idempotent | a second `--apply` writes 0 rows (`UP_TO_DATE`) |
| Deterministic | rows are read and reported in id order; the plan prints a digest of the change set (id, outcome, source version): the same input gives the same digest |
| Tenant isolated | a row never changes tenant: `sub`, `dependantId`, `product`, `registrationId`, `orgRef`, `holdRef`, `holdId` and `createdAt` must already be equal, else `TENANT_MISMATCH`. `--org <orgRef>` replays one organisation only; rows of other organisations are neither read nor written |
| Reports conflicts, writes nothing on a conflict | exit 3, the rows are named by id and COLUMN NAMES only: `TENANT_MISMATCH`, `HOLDREF_CONFLICT` (the unique holdRef is held by another id), `SAME_VERSION_DIFFERENT` (ambiguous), `STATE_REGRESSION` (a terminal state going back to HELD), `BACKUP_GAP` (with `--since`: a row older than the backup is missing from the restored copy, so the backup is incomplete) |
| No values printed | ids, counts, column names and the digest only; connection strings never appear (errors are scrubbed) |

Informational outcome `KEPT_TARGET_NEWER`: the restored copy is newer than the owner (a later write on the restored side); it is kept and listed, never an error.

## 2. Procedure (PROPOSED; run only when the P5 gates say so, TEST first, LIVE separately)

1. Gate backup of the Marketplace database taken before P5a; record its time `T0` and checksum (readiness report section 4).
2. Restore it into the target database (a scratch database first). Name it `<restored>`.
3. Dry run, owner as source:
   `REPLAY_SOURCE_URL=<owner url> REPLAY_TARGET_URL=<restored url> node scripts/vertical-booking-replay.mjs plan --since <T0>`
   Expect `PLANNED`, exit 0. Exit 3 lists conflicts: stop, resolve with the owners, never edit rows by hand. Keep the printed `digest`.
4. Apply (after a second operator compares the digest of an independent dry run):
   `... run --since <T0> --apply --confirm-target <restored>` then expect `APPLIED` with `written` equal to the planned INSERT plus UPDATE count.
   One organisation only: add `--org <orgRef>`.
5. Run again: `UP_TO_DATE`, `written 0` (idempotent).
6. `... verify --since <T0>`: `VERIFIED` (every owner row exists in the restored copy at the same or a newer version). Then the parity script of the readiness report (`vertical-booking-p5-parity.mjs`, source = restored copy, target = owner): its `newerInOwner` and `rowsOnlyInOwner` counts are exactly the rows this replay wrote.
7. Record RTO (restore plus replay time) and RPO (age of the backup) in the gate record. Local drill: Clinic readiness report section 4 (not a production RTO).

Not done by this tool: taking the backup, restoring it, the restore role (T-02, W395), retention, any DROP or rename, any Marketplace-side change.

## 3. Evidence (FIXTURE_TESTED, local PostgreSQL 18.7, container `w532-pg`)

`node --test scripts/vertical-booking-replay.test.mjs` with `REPLAY_TEST_PG` set to the container admin url: the logic suite (newer-wins, all eight identity columns, conflicts, determinism, timestamp precision), the database suite (dry-run default, confirmed write only, tenant isolation with `--org`, idempotence, conflicts write nothing, backup gap, the owner never written, the in-statement write guard) and 24 kill-mutation checks (each changes one thing in a copy of the tool and the suite must fail: comparison direction, equal version, tenant guard, regression guard, holdRef guard, backup gap, sort order, version compared as text, identity list entries, confirm by name, dry-run default, conflict stop, same-database refusal, tenant filter, five variants of the SQL guard, read-only source). Results are in the pull request.
CI runs the unit and the database suite (`.github/workflows/ci.yml`, next to the backfill steps).

## 4. G6 post-deletion tests

`apps/api/test/vertical-booking-g6.int.spec.ts`, real PostgreSQL, run for two conditions: the Marketplace unreachable (the standalone condition after P5) and one database. Since the contract step (W602, 26 Dec 2026) the kill switch `kiorly.vertical_booking_owned_store`, the mirror to the Marketplace copy and the Marketplace-access path are removed from the provider, so the former OFF conditions no longer exist; `vertical-booking-owned-store.int.spec.ts` covers the Marketplace-unreachable journey and the absence of any Marketplace-bound member of the store.

| Check (G6 item) | Test |
|---|---|
| Concurrency | two simultaneous holds on one slot by two patients: exactly one 201, one typed 409, one row; six simultaneous holds: one winner; different slots both succeed; a retry racing itself (same key) holds once |
| Tenant isolation | a stranger cannot list, confirm or release another patient's booking and the row stays untouched; account-scoped store access; a stranger cannot use a dependant; the same Idempotency-Key from two patients is two holds; bulk expiry is scoped to the asking account |
| Idempotency | hold replay returns the same booking before confirm, after confirm and after release; confirm and release are idempotent; confirm after release is a typed 409 |
| Cancel and history | a cancelled booking is kept as `RELEASED` with its reference and frees the slot |
| Reschedule | hold and confirm the new time, release the old one: old slot free, new slot still held, only the new booking listed |
| Expiry | an expired hold is not listed and cannot be confirmed |

Gaps (UNVERIFIED, not in this change): the same journeys on TEST with an authenticated synthetic patient (readiness G1/G6/G8), a confirm racing a release on the same hold (the two writes are separate statements; the final row state and the provider hold can disagree, see the report), payment references (the table stores `depositRequiredMinor`, `currency`, `bookingRef` only, nothing is charged), and any LIVE evidence.
