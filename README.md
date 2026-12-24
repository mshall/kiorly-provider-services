# kiorly-provider-services

Kiorly provider services: provider onboarding and provisioning, provider sites and domains, booking coordination,
the embeddable booking widget and the vertical backends (lab, imaging, pharmacy, dental, homecare, telemedicine).

This is an independent service: it boots on its own, with its own database, configuration, health endpoints and rollback.
It talks to the marketplace only through signed HTTP service ports; while the marketplace is down or has not exposed a
port, the handles it needs answer `503 MARKETPLACE_HANDLE_UNAVAILABLE` (fail closed) and the provider's own routes keep serving.
History in this repository starts at a single snapshot of the provider-owned source of the marketplace API.

## Shared code: one copy, in a package

Nothing of the shared platform layer is copied here. It lives once in
[`@kiorly/platform`](https://github.com/mshall/kiorly-backend-components) (identity, Pay, comms, flags, control plane, service ports,
test kit) and is built from the commit pinned in `libs.lock.json` into the gitignored `vendor/` folder, together with the other
pinned `@kiorly/*` libraries. The build tooling is also shipped once, by that package: `scripts/bootstrap.mjs` fetches the package
at the pin and runs its `tools/libs.mjs`. The service's own Prisma client is generated from `apps/api/prisma/schema.prisma`
(`@kiorly/prisma-client`), so one copy of the platform code serves every service.

```
npm run setup          # bootstrap (libs + platform package), npm install, generate the Prisma client
npm run typecheck
npm run test:unit
npm run build
```

Integration suites need Postgres 18 (the newest engine RDS offers): `TEST_DATABASE_URL=postgresql://.../<empty database> npm run test:integration -w apps/api`
(or a Postgres at `127.0.0.1:5433`, one private database per run). The marketplace is replaced by test doubles
(`apps/api/test/fake-marketplace.ts`); the harness itself comes from `@kiorly/platform/test-kit`.
`npm run test:integration` waits for Postgres to answer (`scripts/pg-ready.cjs`, bounded, prints the target and every distinct error), then runs the files in path order as `INTEGRATION_SHARDS`
(default 4) sequential jest processes so one process never carries ~107 files' worth of heap (`apps/api/scripts/test-integration.mjs`); `-- --shard=2/4` runs one shard; `INTEGRATION_SHARDS=1` is the old single process.
The admin URL and the test kit's database address must agree: the kit connects the tests to `127.0.0.1:5433` unless `TEST_DATABASE_URL` is set, and the runner refuses a mismatch with a message.

Guards (CI): `scripts/duplicate-guard.mjs` (no file byte-identical to a marketplace file, no allowlist), `scripts/derive-schema.mjs --check`
(the schema is exactly the one derived from the marketplace schema at the commit the package was extracted from), `scripts/tree-gate.mjs`
(retired brand word and forbidden file kinds), gitleaks. Boot proof: `scripts/smoke.mjs`.

## Layout

- `apps/api/src/<module>/` provider modules (one directory per module, with unit specs)
- `apps/api/src/marketplace-bridge/` degraded handles for marketplace-owned services (see `docs/SEPARATION_BRIDGE.md`)
- `apps/api/prisma/` derived schema subset and migrations (baseline, supplement, additive after)
- `apps/api/test/` provider integration suites (need Postgres) and the test doubles of the marketplace
- `apps/widget/` embeddable booking widget
- `docs/` provider contract documents
- `scripts/` bootstrap, schema derivation, smoke test, guards

## Rules

Public repository: no secrets, no real credentials or patient data, no security findings. Kiorly names only.
Secret scanning: `.gitleaks.toml` and `.github/workflows/gitleaks.yml`.
