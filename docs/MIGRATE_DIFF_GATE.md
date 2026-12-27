# `migrate diff` gate (AH-C2 criterion 7, Option B strict)

Decision: coordinator, class A, risk 3, reversible (28 Dec 2026). Evidence label: FIXTURE_TESTED. Criterion 7 stays NOT MET until this gate is merged, two non-author reviewers approve it and the scratch rehearsal is re-run on it.

## What it checks
`scripts/migrate-diff-gate.mjs` runs `prisma7 migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` (in `apps/api`, against a database with the migration ledger applied) and passes only when the reported differences are EXACTLY the list in `scripts/ratchet/migrate-diff-exceptions.json`:

| Group | Count | Content |
|---|---|---|
| Tables (DROP TABLE) | 15 | the ledger-only tables owned by other zones: `CmsPublishRun`, `CmsPublishStaging`, `CorporateLeadHistory`, `GrowthAttributionDecision`, `GrowthCampaignBudgetDaily`, `GrowthCampaignCreative`, `GrowthCampaignStatusHistory`, `GrowthProviderProspectHistory`, `LeadEnrolmentReveal`, `LeadEvent`, `LeadOnboardingRequest`, `PartnershipCode`, `PartnershipCodeRedemption`, `PartnershipProgram`, `RewardLot` |
| Foreign keys (DROP CONSTRAINT) | 15 | one per table above except `RewardLot`, plus `RewardLedgerEntry_lotId_fkey` |
| Indexes (DROP INDEX) | 3 | raw-SQL supplement objects not expressible in `schema.prisma`: `Provider_searchText_trgm`, `PaymentIntent_status_createdAt_idx`, `NurseLabRelay_registrationId_idx` |
| Columns (DROP COLUMN) | 1 | `LabSiteOrder.holdsRequest` (supplement) |

The list was measured on a migrated scratch Postgres 18 (`migrate deploy`, 7 migrations) and equals the saved fixture `scripts/fixtures/migrate-diff-expected.sql` (34 statements).

## Rules the gate enforces
- Exact identifiers only (`[A-Za-z0-9_]`): no wildcard, no pattern, no ignore flag; unknown keys in the file are refused.
- Count assertion per group and in total, and hard ceilings in the script (15 / 15 / 3 / 1): the list can only shrink. Raising a number needs an edit of the script, which is CODEOWNERS protected.
- Every statement must be one of four fixed forms; anything else (CREATE, ADD CONSTRAINT, multi-action ALTER, an unlisted drop, a duplicate) fails.
- A stale entry (listed but no longer reported) fails: the list shrinks when a table is modelled or dropped.
- `expires` = 2027-03-31 and an `owner` are required; after the expiry the gate fails even if the diff matches. The expiry is the removal condition for Option C (dropping the 15 tables), which stays a founder decision (class G) and is NOT decided here.
- Not covered: row counts of the 15 tables (the zero-reader and zero-row proof belongs to Option C).

## Where it runs
- CI: one step in the existing required job `build-and-boot-smoke` (it already has the Postgres 18 service container and applies `migrate deploy`), so it is inside `ci-required` through that job's `needs`. No new job, no new required check name.
- Offline tests: `node --test scripts/migrate-diff-gate.test.mjs` (step in the `no-copies` job).
- Local: `npm run setup`, start a throwaway Postgres, `cd apps/api && DATABASE_URL=... npx prisma7 migrate deploy`, then `DATABASE_URL=... node scripts/migrate-diff-gate.mjs` from the repo root.
- Closure-plan wording: criterion 7 "exit 0" is restated as "exit 0 after the documented exceptions, which stay listed in the evidence".
