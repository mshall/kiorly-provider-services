# Deployed-environment demo seed (provider-services home)

`apps/api/prisma/demo/seed-deployed.ts` and `apps/api/src/common/demo-deployed-dataset.unit.spec.ts` are the provider-services home of the
trimmed demo seed for deployed, non-production environments. They were restored from `kiorly-marketplace` commit `78a453b4`
(`apps/api/prisma/demo/seed-deployed.ts`, `apps/api/src/common/demo-deployed-dataset.unit.spec.ts`), which the provider split removed.
This is the additive item 4 of the #465 split. The follow-up for PR #47 adds the `DemoMarker` model/migration and the `demo-data:remove` CLI
that the seed's final `markDemoRows` call needs.

## Run it

Prerequisites: the normal provider setup (`npm run setup`, which builds `vendor/` and the provider Prisma client), a `DATABASE_URL` pointing at
the provider database for a deployed non-production environment, and `DEMO_SEED_ALLOWED=true`.

From the repository root:

```bash
DEMO_SEED_ALLOWED=true KIORLY_ENV=test npm run db:seed:demo:deployed -w apps/api
```

The equivalent direct invocation from `apps/api` (no npm workspace indirection):

```bash
cd apps/api
DEMO_SEED_ALLOWED=true KIORLY_ENV=test npm exec -- ts-node --transpile-only prisma/demo/seed-deployed.ts
```

`KIORLY_ENV` (or `ENV_TAG`) must name one of `test`, `testing`, `staging`, `stage`, `qa`, `demo`, `sandbox`, `preview`. The guard refuses
`DEMO_SEED_ALLOWED` missing, `prod`/`production`/`live`/`prd`, `local`/`dev`/`development`, an undeclared environment, a production-looking
database name, and `SEED_DEV_GATES=true`. A container running with `NODE_ENV=production` is accepted when `KIORLY_ENV` is declared non-production.
The seed is idempotent (deterministic ids, skip-if-exists; commission claims are never replayed). Synthetic data only: no real people, secrets,
dev gate evidence, dev product keys or localhost URLs.

## Provider-services adaptations

- Imports that already existed unchanged: `../../src/app.module`, `../../src/pharmacy/pharmacy.client`, `../../src/lab/lab.client`,
  `../../src/catalog/provider-mapper`, and the pinned `@kiorly/platform` package bindings (`common/demo-deployed-dataset`,
  `common/demo-data`, `common/demo-seed-guard`, `commissions/commission-claims.service`, `commissions/commission-tender`,
  `safety/safety-public`, `pay/ledger`, `prisma/prisma.service`). The unit test sits at `src/common/demo-deployed-dataset.unit.spec.ts`
  and imports the provider mapper at `../catalog/provider-mapper`.
- `PharmacyClient` and `LabClient` in this repository keep the marketplace `{ status, data }` response shape (`partnerRequest` returns
  `{ status, data }`), so the seed's `.data` extraction is unchanged.
- `src/growth/seo/seo-public` (`SlugBootstrapService`) does not exist in provider-services. GrowthSlug is marketplace-owned here (the widget reads it
  through the marketplace-owned handle), while provider public sites are `ProviderSite` rows managed by `ProviderDomainsService` /
  `ProviderSiteSeoModule` (legacy redirects included). That registry is not a drop-in for demo provider rows and needs real site provisioning, so
  the seed no longer runs a slug bootstrap. The provider directory rows it writes need no GrowthSlug job. If demo public sites are wanted later,
  provision them through `ProviderDomainsService` in a separate step.
- The legacy brand word was replaced to pass `scripts/tree-gate.mjs`: demo patient e-mails use `@demo.kiorly.test`, and the unit test's
  production-looking database sample is `kiorly_prod`.

## Verify

```bash
npm run typecheck -w apps/api
npm run test:unit -w apps/api -- demo-deployed-dataset
```

`apps/api/tsconfig.json` includes `src/**/*` (so the unit spec is typechecked) and `prisma/seed.ts` only; the seed script itself is run through
`ts-node --transpile-only`, as it was in the marketplace (`tsconfig.seed.json` is not part of provider-services).

## Remove the demo data

The provider schema now carries the `DemoMarker` side table (`apps/api/prisma/schema.prisma`, additive migration
`apps/api/prisma/migrations/00000000000003_demo_marker`). Apply migrations as usual (`npx prisma7 migrate deploy` from `apps/api`), then use the
CLI wired to the pinned `@kiorly/platform/common/demo-data` helpers:

```bash
npm run demo-data:remove -- --dry-run     # default: counts the marked rows per table, writes nothing
npm run demo-data:remove -- --confirm     # deletes exactly the marked rows (and their dependent children) in one transaction
npm run demo-data:remove -- --mark        # one-time backfill for a database seeded before the marker table existed
```

The seed's closing `markDemoRows(prisma, { batch: 'seed-deployed' })` registers the rows it created (idempotent, `ON CONFLICT DO NOTHING`).
Removal reads the marker table only (never id patterns, dates or tenants); `--mark` is the only mode that evaluates the seed's id conventions.
Run `--dry-run` first; `--dry-run` and `--confirm` cannot be combined and unknown flags are refused.

## Known gaps in provider-services

- **Ownership:** the seed writes kernel and marketplace-shaped tables (`PatientProfile`, `ConsentRecord`, `BookingIntent`, `PaymentIntent`, etc.)
  directly into the provider database, as the marketplace seed did. `scripts/data-ownership-check.mjs` scans `apps/api/src` only and does not scan
  `apps/api/prisma/demo/`, so the static guard neither covers nor flags this operator script.
