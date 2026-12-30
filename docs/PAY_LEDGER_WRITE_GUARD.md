# Pay ledger write guard — 15 guarded tables and the recorded exclusions (AH-C2 Phase B step 5, Option B)

Subject: Provider database write guard, extended from 14 to 15 tables, with the required writer proof and one exclusion register.
Rulings: coordinator ANSWER `20261227T1405Z` (Option B) and `20261228T0200Z` (O-5 ACCEPTED: "the writer proof is a required test in the guard PR"); ORDER `20261228T0430Z` item 1.
Reconciliation of the money-table counts: `20261227T1351Z` mailbox (`money-tables-19-vs-20-reconciliation`).
Labels: **BUILT**, **FIXTURE_TESTED** (local PostgreSQL 18, synthetic rows), **CODE-READ** (sources and pinned library at the refs below). Not deployed; no TEST or LIVE database touched; no flag, gate or secret changed.

## 1. The numbers (one table)

| Number | Meaning |
|---|---|
| **19** | Pay-owner money tables (`payLedger.models`, db PLATFORM): 14 guarded + 5 recorded exclusions |
| **14** | guarded before this PR: `PaymentIntent`, `PaymentAttempt`, `PaymentDispute`, `PaymentMethodToken`, `Refund`, `Payout`, `LedgerTx`, `LedgerEntry`, `PayLink`, `PayLinkIssue`, `PayRoutingDecision`, `PayWebhookInbox`, `PspSettlementFile`, `PspSettlementLine` |
| **15** | guarded now: the 14 above + `RefundDestinationChoice` (MARKETPLACE-owned kernel variant, not one of the 19) |
| **5** | recorded exclusions: `PayFraudAssessment`, `PayKillSwitch`, `PayMatchSignal`, `PayOrgProviderPref`, `PspSetting` |
| **20** | Provider-database money-table universe: 15 guarded + 5 exclusions. T-B2 restated: **"15 of 15 guarded plus 5 recorded exclusions"** (19 = 14 + 5; 15 = 14 + `RefundDestinationChoice`) |

The machine-readable register is [`apps/api/test/pay-ledger-guard-register.json`](../apps/api/test/pay-ledger-guard-register.json). It is read by the database guard spec, the writer proof and the pay-owner-port spec; it is the single list.

## 2. What the guard is (unchanged mechanics)

`20271225900001_pay_ledger_write_guard` creates `kiorly_pay_ledger_write_guard()` and BEFORE INSERT OR UPDATE OR DELETE row triggers on the first 14 tables. A write raises `PAY_LEDGER_NOT_OWNED_HERE` (SQLSTATE P0001; HTTP 503 through `pay-ledger-guard-error.ts`) when the session setting `kiorly.pay_ledger_guard = 'deny'`. Unset or any other value = allowed. `provider-migrate --apply` on an empty own database sets the database default to `deny`.

`20271228900001_pay_ledger_write_guard_refund_destination_choice` is additive: one trigger, `pay_ledger_guard_refunddestinationchoice`, on `RefundDestinationChoice`, reusing the same function. No table, column, constraint, function or data is changed; the 14-table migration keeps its checksum.

> **Trigger order note.** `RefundDestinationChoice` already carries `refund_destination_choice_immutable` (BEFORE DELETE OR UPDATE, `growth_p2_append_only_maint()`). Both triggers are BEFORE ROW; `pay_ledger_guard_refunddestinationchoice` sorts before `refund_destination_choice_immutable`, so under `deny` the typed guard error is raised first; under any other value the append-only trigger behaves exactly as before.

> **Dormant SQL caveat.** `growth_erase_subject` and `growth_purge_expired_v2` in `00000000000001_baseline_supplement/migration.sql` UPDATE / DELETE `RefundDestinationChoice` inside their function bodies. They have **0 callers** in the Provider source, tests, scripts and pinned library (asserted by the writer proof). A manual DSAR/retention run of those functions on a `deny` database would now be refused: the erasure path stays with the owner (Marketplace).

## 3. Recorded exclusion register (Option B)

One row per excluded table. **Owner**, **reason**, **expiry** (measurable, never a calendar date) and the legitimate writer evidence in the pinned library. `@kiorly/platform` is pinned in `libs.lock.json` (0.101.0 = backend-components `fe63271f` since the Q-597 re-pin (0.87.0 `e6a0e055` before); the per-file delegate-write set of the Pay tables was compared with the earlier 0.64.0 pin `5d2df9c4` and is identical, CODE-READ; the table below keeps its 0.64.0 evidence label); the Provider mounts its `PayModule` (`apps/api/src/app.module.ts`), the boot path (`provider-bootstrap.ts`) creates `AppModule`, and `PayModule` is `@Global()` registering `PspConfigService`, `PayControlPlaneService`, `PayUnifiedService` as providers and `PayOpsController`, `PayControlPlaneController`, `PayFinanceController` as controllers.

| Table | Owner | Reason (live Provider write path) | Legitimate writer in pinned @kiorly/platform 0.64.0 | Expiry (measurable) |
|---|---|---|---|---|
| `PayFraudAssessment` | Pay owner (single writer on the platform database; the pinned `PayModule` is still mounted on the Provider until P12-16 PR-4 owner composition is live) | Provider admin route `POST /api/v1/admin/payments/fraud/{id}/review` and the local-finalisation `afterFinal` hook write it | `src/pay/pay-unified.service.ts`: `prisma.payFraudAssessment.upsert` (`:188`), `.updateMany` (`:194`) — 2 statements | P12-16 PR-4 owner composition is live, **or** the writer-proof scan returns 0 writer statements for this table, whichever is MEASURED first |
| `PayKillSwitch` | same | Provider emergency-stop admin routes `POST /api/v1/admin/payments/control-plane/kill-switches`, `/{id}/request-lift`, `/{id}/lift` write it | `src/pay/orchestration/pay-control-plane.service.ts`: `prisma.payKillSwitch.create` (`:122`), `.updateMany` (`:127`), `.update` (`:137`) — 3 statements | same |
| `PayMatchSignal` | same | Provider admin routes `POST /api/v1/admin/payments/matching/ipn`, `/matching/{id}/confirm`, `/matching/{id}/reject` write it | `src/pay/pay-unified.service.ts`: `prisma.payMatchSignal.create` (`:65`), `.updateMany` (`:79`, `:85`, `:88`) — 4 statements | same |
| `PayOrgProviderPref` | same | Provider admin route `PUT /api/v1/admin/payments/organisations/{id}/provider-preference` writes it | `src/pay/pay-unified.service.ts`: `prisma.payOrgProviderPref.upsert` (`:152`) — 1 statement | same |
| `PspSetting` | same | Provider admin route `PUT /api/v1/admin/payments/settings/{psp}` writes it; the Provider integration test `pay-real-psp.int.spec.ts` asserts that route (200 + audit row) | `src/pay/psp-config.service.ts`: `tx.pspSetting.upsert` (`:93`) — 1 statement | same |

Total: **11 delegate write statements across 3 files** for the 5 exclusions (line numbers at the pinned ref; the test matches files and statements, not line numbers, so a pin bump that moves lines keeps passing and a pin bump that changes the writer map fails until reviewed).

**Expiry procedure (measured, no waiting for a date).** When either condition is MEASURED for a table:

1. P12-16 PR-4 owner composition goes live (the 9 admin write endpoints are served by the owner port or denied in REMOTE mode), or
2. the writer-proof scan returns 0 writer statements for that table,

then in one change: delete that row from the register JSON and from this doc, add its guard trigger in a **new** additive migration (the same one-statement pattern as `20271228900001`), update the expected numbers in the spec (guarded grows, exclusions shrink, the 20-table universe stays), and move its `EXPECTED_LIBRARY_WRITERS` entry into the guarded review. A stale exclusion fails the writer proof (0 writers is asserted as expiry, not silently accepted). The register may not be widened by editing the JSON: adding a table to the exclusions while it still has a live writer is a new decision, not a config edit.

## 4. The writer proof (required test of this PR)

Static, offline, runs in the existing `unit` job (`npm run test:unit`, required through `ci-required`): [`apps/api/src/pay-ledger-guard-writer-proof.unit.spec.ts`](../apps/api/src/pay-ledger-guard-writer-proof.unit.spec.ts). Live half, runs in `integration`: the "writer proof (live)" test in [`apps/api/test/pay-ledger-guard.int.spec.ts`](../apps/api/test/pay-ledger-guard.int.spec.ts).

| Claim | Evidence | Result |
|---|---|---|
| Every excluded table has a legitimate writer in the pinned library | delegate write scan of `vendor/kiorly-platform/src` (non-spec) for the 20 tables; files and statements above | 5 of 5 exclusions have writers: `PspSetting` <- `PspConfigService`, `PayKillSwitch` <- `PayControlPlaneService`, `PayMatchSignal`/`PayOrgProviderPref`/`PayFraudAssessment` <- `PayUnifiedService` |
| Those writers are live Provider code paths | `apps/api/src/app.module.ts` imports and includes `PayModule`; `provider-bootstrap.ts` boots `AppModule`; `pay.module.ts` is `@Global()` and registers the three services and the three controllers | asserted in the proof |
| The exclusions are not just theory: they still write under `kiorly.pay_ledger_guard=deny` | live test in the guard spec: `PspConfigService.update` writes `PspSetting`; `PayControlPlaneService.killSwitchOn` writes `PayKillSwitch`; `PayUnifiedService.setOrgPreference` / `reject` / `reviewFraud` write `PayOrgProviderPref` / `PayMatchSignal` / `PayFraudAssessment` | 5 of 5 written under deny, in the Provider's own Nest context |
| `RefundDestinationChoice` has no legitimate Provider writer, so it can be guarded | delegate write scan of Provider runtime source and pinned library: 0 statements; library mentions are reads/types/ownership (`pay.service.ts` reads it through `zoneReads`; `owner-port-catalogue.ts` says MARKETPLACE; `zone-reads.ts` type rows); its only writer is the Marketplace owner (`rewards-port.service.ts:25` in `kiorly-marketplace`) | 0 writers, guarded as the 15th |
| The Provider service itself writes none of the 20 money tables | delegate + raw SQL scan of `apps/api/src` (non-spec, generated Prisma client excluded), `apps/api/prisma` (non-migration), `apps/api/scripts`, `scripts` | runtime: 0. Only `apps/api/prisma/demo/seed-deployed.ts` (non-runtime demo seed, `DEMO_SEED_ALLOWED=true`, never runs as the service) writes 4 already-guarded tables (`PaymentIntent`, `Refund`, `Payout`, `LedgerTx`), as today under the 14-table guard |
| T-B2b: fails if any other money table gains a Provider writer | the reviewed library writer map (13 files -> tables) is pinned in the spec; a new writer file, a new table written by an existing file, a guarded table gaining a direct writer, or an exclusion losing its writers all fail the deep equality | asserted (9 unit tests) |
| No dormant SQL caller appears | scan of Provider production source + scripts for `growth_erase_subject` / `growth_purge_expired_v2` | 0 callers |

## 5. T-B2 — guard coverage on the database (15 of 15 plus 5 exclusions)

The guard spec [`apps/api/test/pay-ledger-guard.int.spec.ts`](../apps/api/test/pay-ledger-guard.int.spec.ts) was extended red-first (before the migration: **5 failed, 50 passed**, all five on the missing `RefundDestinationChoice` trigger; after the migration: **55 passed**). It now asserts:

- Pool really carries `kiorly.pay_ledger_guard=deny`; a deposit checkout is a typed 503 `PAY_LEDGER_NOT_OWNED_HERE` and writes no money row (counts across the 15).
- Exactly one guard trigger per guarded table, with row/before/insert/delete/update bits and function `kiorly_pay_ledger_write_guard`, for all **15** tables including `RefundDestinationChoice`.
- The trigger set in the database equals the register: 15 guarded tables carry `pay_ledger_guard_%`, the **5 recorded exclusions carry none**, and all 20 tables exist.
- **INSERT** refused with the typed `PAY_LEDGER_NOT_OWNED_HERE` error on all 15 (`INSERT ... DEFAULT VALUES`; the BEFORE ROW trigger fires before constraints).
- **UPDATE and DELETE** refused on a real synthetic row per table, seeded inside a transaction that locally sets `allow` and then attempted on the `deny` session: 13 tables raise `PAY_LEDGER_NOT_OWNED_HERE`. `LedgerTx` and `LedgerEntry` are refused with `LEDGER_APPEND_ONLY` because their pre-existing append-only trigger sorts alphabetically before the guard trigger; the guard trigger is attached to both events (asserted above) and both statements are refused, with the row left intact. This is the exact behaviour of the database; T-B2's "each insert, update, delete refused" holds for all 15, and the typed guard error is the one raised for every INSERT and for UPDATE/DELETE on 13 of 15.
- Raw SQL insert into `LedgerTx` and `RefundDestinationChoice` refused with the typed error; `LedgerTx` nested entries refused with nothing left behind; `WebhookReceipt` still writable; a booking webhook and non-money writes still work; the OFF path (setting unset) still writes `PaymentIntent` (backward compatible).
- Live writer proof under deny (section 4): the 5 exclusions stay writable through the Provider-mounted services; `RefundDestinationChoice` count stays 0.

[`apps/api/test/pay-owner-port.int.spec.ts`](../apps/api/test/pay-owner-port.int.spec.ts) now reads its money-table list from the same register (15), so the owner-port zero-money-row assertions cover the 15th table too.

Local evidence at the delivered head (PostgreSQL 18, throwaway database, synthetic rows only):

| Run | Command | Result |
|---|---|---|
| Red first (no 15th-trigger migration) | `npx jest --selectProjects integration --runTestsByPath test/pay-ledger-guard.int.spec.ts` | 5 failed, 50 passed (all 5 on `RefundDestinationChoice`) |
| Green (with migration `20271228900001`) | same command | **55 passed**, 55 total |
| Writer proof (static) | `npx jest --selectProjects unit --runTestsByPath src/pay-ledger-guard-writer-proof.unit.spec.ts` | **9 passed**, 9 total |
| pay-owner-port companion (reads the same 15-table register) | `npx jest --selectProjects integration --runTestsByPath test/pay-owner-port.int.spec.ts` | **5 passed** on re-run (the first local run hit one pre-existing flaky 400 on booking create, before any money assertion; unrelated to the guard) |

## 6. Residuals and non-claims

- The 5 recorded exclusions stay writable on the Provider database by this decision (they are operator configuration and signal tables, not ledger state; the 14 ledger/double-entry tables plus `RefundDestinationChoice` are guarded). This is Option B as ruled, not a hidden gap: the register records owner, reason and measurable expiry, and the proof test fails if the writer map drifts.
- Read-only check required before merge: does the Pay owner read the 5 tables from the Provider database? Reported separately in the mailbox ANSWER for this PR (CODE-READ only; deployed topology and TEST remain UNVERIFIED here). If the owner does not read them from the Provider database, `PayKillSwitch` becomes the first slice of Option A in a separate PR per the ruling.
- Not done here: no deploy, no TEST/LIVE contact, no pin bump, no Marketplace guard test change (the same list in the Marketplace guard is a separate repo), no AH-C2 criterion status changed. T-B2 is a design test, restated by the class A ruling; criterion 9's founder-set "14" text is unchanged.
- Rollback: `DROP TRIGGER pay_ledger_guard_refunddestinationchoice ON "RefundDestinationChoice";` (one statement, no data change), or `ALTER DATABASE <db> RESET kiorly.pay_ledger_guard` for the whole guard (new sessions).
