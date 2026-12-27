# AH-C2 findings F1, F2 and F3: closure (W540, 25 Dec 2026)

Source: `_docs/separation/AH_C2_PROVIDER_DB_REHEARSAL_2026-12-25.md` (Clinic repo, W538). Labels: FIXTURE_TESTED (private PostgreSQL 18, synthetic data), CODE-READ, UNVERIFIED. Nothing here is deployed, nothing touched TEST or LIVE data. Every change is additive and has a rollback that needs no data rewrite.

| Finding | Silent change on the Provider's own database | Fix | Switch and rollback |
|---|---|---|---|
| F1 | The in-process Pay library wrote PaymentIntent, LedgerTx, LedgerEntry, Refund, Payout into the Provider database: money state split from the Pay owner | **Hard-disable until routed.** Migration `20271225900001_pay_ledger_write_guard`: row triggers on the 14 money tables raise `PAY_LEDGER_NOT_OWNED_HERE` when the session setting `kiorly.pay_ledger_guard` is `deny`. `provider-migrate --apply` on an EMPTY own database sets that as the database default. HTTP answers a typed 503 `PAY_LEDGER_NOT_OWNED_HERE` (static message). Covers raw SQL and every library, not only the Pay service | `ALTER DATABASE <db> RESET kiorly.pay_ledger_guard` (new sessions), or `PROVIDER_PAY_LEDGER_GUARD=allow` at creation. Unset or not `deny` = today's behaviour; the shared database never gets the migration (the Provider ledger is skipped there) |
| F2 | `booking.service.ts` skipped the cross-market guard when the patient profile was absent, and the auth layer then creates a profile with market EG | `createIntent` resolves the patient market from the owner value (new optional 4th argument, filled only by the signed port handler `booking.hold` from `patientMarket`; the HTTP body can never supply it) then the local profile; unknown (or not a two-letter upper-case code) is refused `403 CROSS_MARKET_BOOKING` with `reason: PATIENT_MARKET_UNKNOWN` | `PROVIDER_PATIENT_MARKET_STRICT=false` restores the old fail-open guard |
| F3 | Operator OFF values of ordinary flags (`FlagValue`) are not on the new database, so those flags evaluated ON | Platform 0.30.0: `KIORLY_FLAGS_SNAPSHOT_MODE=and` makes the effective decision `local AND signed snapshot` (the Provider's own consumer, already wired as `FLAG_DECISION_OVERLAY`). Last known values on STALE/EXPIRED, launch-locked stay OFF, never enables, cold or unmanaged follows `KIORLY_FLAGS_SNAPSHOT_COLD_POLICY` (default closed) | Unset the mode variable |

## Pins
`libs.lock.json` `platform` is the merged squash `951b2147` (0.31.0 = 0.30.0 flag mode `and` from `79e71e8e` plus the three `ProviderAvailability*` tables declared PROVIDER in the model database map, F7).

## What the cutover must set (names only, values only from the secret store)
The Provider service reads `/opt/kx/env/platform.env` and, when the cutover creates it, the optional `/opt/kx/env/provider-database.env` (compose, workspace `infra/tofu/deploy/compose/docker-compose.yml`). The snapshot variables appear nowhere under workspace `infra/` today (CODE-READ), so the cutover file must carry, besides `DATABASE_URL`:

| Variable | Needed for | Note |
|---|---|---|
| `KIORLY_CONTROL_PLANE_URL` | F3 | the Marketplace service that serves `/api/v1/control/v1/flags/snapshot` (peer URL `SEPARATION_PEER_MARKETPLACE_URL`, in-network) |
| `KIORLY_FLAGS_SECRET`, `KIORLY_FLAGS_PRODUCT`, `KIORLY_FLAGS_PRODUCT_KEY` | F3 | the product registration and its secret live in the Marketplace database (`ProductRegistration`): UNVERIFIED that the `kiorly` product row exists on TEST |
| `KIORLY_FLAGS_SNAPSHOT_MODE=and` | F3 | the switch |
| `KIORLY_FLAGS_CACHE_FILE` | F3 | a path on a persistent volume, so a restart keeps the last known value |
| `PROVIDER_PATIENT_MARKET_STRICT` | F2 | default true, leave unset |
| `PROVIDER_PATIENT_MARKET_OWNER_READ` | F2 follow-up W573 | default true, leave unset; `false` switches off only the owner lookup below (the F2 refusal stays) |
| (nothing) | F1 | the database default is set by `provider-migrate --apply` on the new database |

Precondition before the switch: `GET /api/v1/health/service` reports `flagSnapshot.cacheState` `FRESH` (otherwise `closed` policy turns every flag OFF, which is the intended fail-safe).

## Residual risks (honest)
- F2: a local profile that the auth layer created lazily still carries the default market EG. Until the identity owner states the market over the signed port (`booking.hold` input `patientMarket`, Marketplace change, REQUEST sent), a non-EG patient with such a profile is judged EG. The fix closes the absent-profile hole, not the defaulted-profile one.
- F2: a patient without any local profile is now refused until the profile exists (the app opens `/me/profile` first; the widget tests had to create it). Rollback switch above.
- F1: with the guard on, deposits and every Pay flow answer 503 on the Provider's database. That is the intended hard-disable; routing Pay to the single owner (port) is the lift and is not built here.
- F3: `closed` cold policy makes every flag OFF while no snapshot exists; the cache file keeps the last known value across restarts.

## W573: first-time patient on a split deployment (F2 follow-up)
Decision (class A/B, routine reversible, W573): `POST /bookings` is served by the Provider directly (route map `unresolved`), so the Marketplace never sees it and the HTTP route cannot carry the market. When the signed port gave no market AND there is no local profile row, `createIntent` now asks the identity owner over the EXISTING signed read `patient-identity.resolveSubject` (callee SHARED, `SEPARATION_PORT_PATIENT_IDENTITY_REMOTE=true`, no new port, no schema change) and uses the `market` the owner states. Order is unchanged otherwise: signed port input, then local profile, then owner lookup, then unknown (403 `CROSS_MARKET_BOOKING` / `PATIENT_MARKET_UNKNOWN`).
- Guard intact: a different owner market is still refused; the body never supplies it; a value that is not exactly two upper-case letters, an unknown subject, an owner that states nothing (older Marketplace) or an answer about another subject is unknown. Nothing is written on the Provider (stateless, so a retry is the same answer and creates one booking).
- Owner unreachable (timeout, network, open circuit): typed retryable 503, not a 403. Marketplace side: PR in `kiorly-marketplace` adds `market` to the `resolveSubject` answer (additive; since W577 the field is stated by the shared handler in `@kiorly/platform` 0.33.0, backend-components PR 179, and the Marketplace wrapper is deleted, marketplace PR 586). This repo keeps its own strict `asMarketCode` (exact two-letter upper-case, no repair) on purpose: the provider fails closed on whatever the owner sends, and `patient-market.ts` stays a leaf file without platform imports, so no repin is needed here.
- Rollback: `PROVIDER_PATIENT_MARKET_OWNER_READ=false` (lookup off, F2 behaviour) or `PROVIDER_PATIENT_MARKET_STRICT=false` (old fail-open, do not use as the fix).
- Residual: the owner's market is the owner's profile market (default EG until the patient sets it, as in the monolith); a patient with no Marketplace profile yet is refused until the first profile call.
