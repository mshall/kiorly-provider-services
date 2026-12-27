# `migrate diff` gate (AH-C2 criterion 7, Option B strict)

Decision: coordinator, class A, risk 3, reversible (28 Dec 2026). Evidence label: FIXTURE_TESTED. Criterion 7 stays NOT MET until this gate is merged, two non-author reviewers approve it and the scratch rehearsal is re-run on it.

## What it checks
`scripts/migrate-diff-gate.mjs` runs `prisma7 migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` over the FULL derived schema (all models of `apps/api/prisma/schema.prisma`; it is not filtered to Provider-owned models) against a database with the migration ledger applied, and passes only when the reported differences are EXACTLY the list in `scripts/ratchet/migrate-diff-exceptions.json`:

| Group | Count | Content | Removal |
|---|---|---|---|
| Carried tables (DROP TABLE) | 15 | owned by other zones (`PLATFORM`: `CmsPublishRun`, `CmsPublishStaging`; `MARKETPLACE`: `CorporateLeadHistory`, `GrowthAttributionDecision`, `GrowthCampaignBudgetDaily`, `GrowthCampaignCreative`, `GrowthCampaignStatusHistory`, `GrowthProviderProspectHistory`, `LeadEnrolmentReveal`, `LeadEvent`, `LeadOnboardingRequest`, `PartnershipCode`, `PartnershipCodeRedemption`, `PartnershipProgram`, `RewardLot`) | Option C (founder, class G) or modelling |
| Their foreign keys (DROP CONSTRAINT) | 14 + 1 | one per carried table except `RewardLot`, plus `RewardLedgerEntry_lotId_fkey` (modelled table, FK to `RewardLot`); each names its table in `companionOf` | with the table |
| Supplement indexes (DROP INDEX) | 3 | `Provider_searchText_trgm`, `PaymentIntent_status_createdAt_idx`, `NurseLabRelay_registrationId_idx` | upstream platform schema models them |
| Supplement column (DROP COLUMN) | 1 | `LabSiteOrder.holdsRequest` | upstream platform schema models it |

Measured on a migrated scratch Postgres 18 (7 migrations); equals `scripts/fixtures/migrate-diff-expected.sql` (34 statements).

### The 4 supplement entries (own removal path, not Option C)
They are real drift on MODELLED tables created by migration `00000000000001_baseline_supplement`. Checked whether the drift can be removed at source additively in this repository: it cannot. `schema.prisma` is derived from `@kiorly/platform` (`scripts/derive-schema.mjs`); provider-only fragments can only append new models, not add an index or column to an existing one. Removing the objects from the supplement would drop live behaviour (the trigram search index, the status index, the relay index, and `holdsRequest`, which the partial unique index `LabSiteOrder_serviceRequestId_open_key` depends on) and the supplement is a committed, applied migration. So they stay as entries with their own owner, reason, removal condition (the platform schema models the object, then the schema is regenerated and the entry deleted) and expiry. Option C does not remove them.

## Rules the gate enforces
- Every entry has `owner`, `reason`, `removal` and `expires`; a missing or empty field fails (tested for every group and field). An entry expiry later than the list expiry, or in the past, fails.
- Exact identifiers only (`[A-Za-z0-9_]`): no wildcard, no pattern, no ignore flag; unknown keys (top level or per entry) are refused.
- Count assertion per group and in total, hard ceilings (15 / 15 / 3 / 1) and a pinned SHA-256 of the sorted statement keys in the script: the list can only shrink, and a same-size name swap fails. Changing either needs an edit of the script, which is CODEOWNERS protected.
- Every statement must be one of four fixed forms; anything else (CREATE, ADD CONSTRAINT, multi-action ALTER, an unlisted drop, a duplicate) fails. A stale entry (listed but no longer reported) fails.
- Ownership: each carried table must be absent from `schema.prisma` and owned by the zone named in its entry in the pinned ownership map (`@kiorly/platform/model-databases.json`); `PROVIDER` or `ALL` ownership, a model block, or a zone mismatch fails.
- Rows: when run against a database (not `--diff-file`), each carried table is counted and any row fails; a table that cannot be counted fails closed. Zero by construction on the fresh CI database. This is the companion assertion; the zero-reader and zero-row proof on TEST and LIVE still belongs to Option C.
- `expires` 2027-03-31 and an `owner` are required at list level; after the expiry the gate fails even if the diff matches.

## Where it runs
- CI: one step in the existing required job `build-and-boot-smoke` (Postgres 18 service container, after `migrate deploy`), inside `ci-required` through that job's `needs`. No new job, no new required check name.
- Offline tests: `node --test scripts/migrate-diff-gate.test.mjs` (step in the `no-copies` job); it includes a wiring test that fails when the gate step leaves `build-and-boot-smoke`, follows a soft-fail, or when the test step leaves `no-copies`. CODEOWNERS works on paths, so `.github/workflows/ci.yml` is not owned as a whole file; the wiring test is the protection for the step and is itself CODEOWNERS protected.
- Local: `npm run setup`, start a throwaway Postgres, `cd apps/api && DATABASE_URL=... npx prisma7 migrate deploy`, then `DATABASE_URL=... node scripts/migrate-diff-gate.mjs` from the repo root.
- Closure-plan wording: criterion 7 "exit 0" is restated as "exit 0 after the documented exceptions, which stay listed in the evidence".
