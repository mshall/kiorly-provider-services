# Provider service in a two-service CI job (start, environment, seeding, peer URL)

Evidence: the boot path below is `scripts/smoke.mjs` (CI job `build-and-boot-smoke`), FIXTURE_TESTED on every provider run. The two-service wiring (marketplace calling this service over signed ports) is not yet exercised in this repository's CI: UNVERIFIED until the marketplace two-service job runs.

## Build, migrate, start

```
npm ci && npm run setup          # pinned libraries into vendor/ (gitignored), then the provider Prisma client
npm run build                    # nest build (apps/api/dist/main.js)
cd apps/api && npx prisma migrate deploy   # DATABASE_URL must point at an EMPTY database of its own (never the marketplace one)
node apps/api/dist/main.js       # from the repository root; listens on PORT
```

Health: `GET /api/v1/health/live`, `/health/ready` (database reachable), `/health/service` (the service reports itself independent; marketplace handles degraded fail-closed).

## Environment (names only; every value below is a throwaway test value, real values come from the secret store)

| Variable | Value for a CI job | Why |
|---|---|---|
| `DATABASE_URL` | `postgresql://postgres:postgres@127.0.0.1:5433/provider_ci?schema=public` | the provider's OWN database (private Postgres 16 service container) |
| `PORT` | e.g. `4021` | HTTP port |
| `JOBS_ENABLED` | `false` | no background jobs in CI |
| `PSP_MODE` | `sandbox-fake` | providers stay mock |
| `OIDC_ISSUER` / `OIDC_AUDIENCE` | the issuer of the job's identity stub (it serves `${issuer}/jwks`) / `kiorly-api` | bearer-token verification; tokens need `aud=kiorly-api` |
| `SEPARATION_PORT_SECRET` | a 32+ character random string, the SAME value the marketplace uses | pair secret for signed port requests (`SEPARATION_PORT_SECRET_PREVIOUS` is also accepted when verifying) |
| `SEPARATION_PORT_CALLER` | `provider` | this service's name in the signature key id |
| `KIORLY_SERVICE_ROLE` | `provider` | own zone, so the service never treats its own ports as remote |
| `SEPARATION_PORT_<NAME>_SERVE` | `true` for each port this service answers | callee side, default OFF |
| `SEPARATION_PORT_<NAME>_REMOTE` + `SEPARATION_PEER_MARKETPLACE_URL` | `true` + the marketplace base URL, only for ports the marketplace owns | caller side, default OFF; without it the marketplace handles are degraded stand-ins that answer 503 `MARKETPLACE_HANDLE_UNAVAILABLE` |

Ports this service answers (set `..._SERVE=true`; name upper-cased, `-` becomes `_`): `provider-directory`, `booking`, `owner-booking-event-reads`, `owner-booking-intent-reads`, `owner-booking-intent-tx`, `owner-provider-directory-reads`, `owner-provider-index-writes`, plus `service-handle-provider` (the handle port: reads and keyed commands over the exposed handle methods) and the owner read/write ports of the provider zone (`owner-read-provider`, `owner-write-provider`). Endpoint: `POST /api/v1/internal/ports/:port/:op`, HMAC-signed with the pair secret (`signPortRequest` in `@kiorly/platform/service-ports/service-ports-public`); state changes need an `Idempotency-Key`.

## Database layout

Own DATABASE on the shared test Postgres server (simplest, matches TEST): `CREATE DATABASE provider_two_service`, then `prisma migrate deploy` against it. The provider has no schema-per-service mode; `?schema=public` inside its own database. The marketplace uses a different database on the same server.

## Auth in CI

No bypass: bearer tokens are verified against `${OIDC_ISSUER}/jwks`. `scripts/smoke.mjs` shows the stub: a tiny HTTP server that serves one RS256 public key at `/jwks`, and tokens signed with it (`iss` = the stub URL, `aud` = `kiorly-api`, `kx_roles` e.g. `["ops_admin"]`, `sub`, `exp`). Signed port calls (`/internal/ports/...`) do not use bearer tokens, only the pair secret; the caller name is free (`svc:<caller>` key id, any name accepted when the secret verifies).

## Seeding provider-owned fixtures (UNVERIFIED for two-service use)

There is NO seed script in this repository today. Existing entry points:
1. Provider admin API with an `ops_admin` stub token: create an application with an `Idempotency-Key` (see `scripts/smoke.mjs`, POST of a provider application, then read back) and the onboarding routes `admin/onboarding/*`.
2. Rows written by the provider itself through its keyed commands over `service-handle-provider` (signed port; state changes need an `Idempotency-Key`).
3. Catalogue providers normally arrive through the catalogue sync from the Kiorly Clinic (a fake Clinic in the integration harness, `apps/api/test/fake-kiorly.ts`); there is no Clinic in a two-service job, so providers, registry rows, pharmacies, labs and partner registrations need an explicit seed. I will build `scripts/two-service-seed.mjs` (run against the provider database through the provider's own Prisma client, one exported function per entity, e.g. `seedProvider({ id?, specialty?, market? })`) as soon as the two-service specs list which entities and fields they need; until then do not assume one exists.

## Peer URL (marketplace listener)

`SEPARATION_PEER_MARKETPLACE_URL` is read from the process environment (per call, but a running process cannot change its own environment), so it must be fixed when the provider is spawned. The remote clients are lazy: nothing connects at boot, the first connection happens on the first port call. So the marketplace listener may start AFTER the provider boots, but on a KNOWN port: use a fixed port for the jest listener (for example `4390`, `SEPARATION_PEER_MARKETPLACE_URL=http://127.0.0.1:4390`), chosen in the job env and passed to both processes. An ephemeral port would need a provider restart.

## What a two-service job must do

1. Start a Postgres 16 service container; give the provider and the marketplace each their own database.
2. Provider: build, `prisma migrate deploy` on its database, start with the table above; wait for `/api/v1/health/live`.
3. Marketplace: same pair secret, `SEPARATION_PEER_PROVIDER_URL=http://127.0.0.1:<provider port>`, `SEPARATION_PORT_<NAME>_REMOTE=true` for the provider-owned ports (or `KIORLY_PORT_TRANSPORT=http`).
4. A wrong secret must be refused with 401 and a replayed nonce with 409 (asserted by `scripts/smoke.mjs`).

Never use a real credential, never point the provider at the shared or live database, and keep flags default OFF except the ones the job exercises.
