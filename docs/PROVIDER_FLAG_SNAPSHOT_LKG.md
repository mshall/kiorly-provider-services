# Provider-side signed flag snapshot consumer with persisted LKG cache

**Evidence: FIXTURE_TESTED (offline unit tests) only.** Not deployed, not exercised on TEST, no drill run, no flag read or
flipped. This closes the provider-side code gap for plan row 3 / G12 prerequisite (P2); it is not G12 gate evidence.

## What was added (leaf module, additive)

Location: `apps/api/src/provider-flag-snapshot/` (provider API).

| File | Role |
|---|---|
| `flag-snapshot.ts` | Snapshot contract types + structural validation (static error codes only). Signing, canonical JSON and flag evaluation are reused from `@kiorly/contracts` (shared code, one copy). |
| `flag-snapshot-store.ts` | `FlagSnapshotStore` interface, atomic mode-0600 JSON `FileFlagSnapshotStore` (`KIORLY_FLAGS_CACHE_FILE`, default `<cwd>/.cache/provider-flag-snapshot.json`) and `MemoryFlagSnapshotStore`. |
| `flag-snapshot-consumer.ts` | `FlagSnapshotConsumer`: poll, ETag/304, circuit breaker, `cacheState`, staleness bounds, tamper rejection, launch-locked hold-off, `evaluate()`, `meta()`, `metrics()`, state-transition logs. No Nest/Prisma imports. |
| `provider-flag-snapshot.module.ts` | Nest leaf module: boots `loadPersisted()` + polling (not under `NODE_ENV=test`, no-op without a control plane URL), exports `FLAG_SNAPSHOT_CONSUMER` for `ProviderHealthModule`. |
| `provider-flag-snapshot.unit.spec.ts` | Offline tests: cold start, stale, expired, tampered cache/response, recovery, poll breaker, signing, PHI-free meta/logs, file store. |

`AppModule` imports the module directly from its leaf path; nothing re-exports it through a ports/config barrel and it
imports no provider module, so it cannot form the DEFECT-05 port-config barrel cycle.

## Behaviour

| cacheState | Meaning | Ordinary flags | Launch-locked flags |
|---|---|---|---|
| `UNMANAGED` | no control plane configured and no snapshot | no authority (`enforced:false`); existing local flag path applies | same |
| `COLD` | managed, no verified snapshot/cache | fail closed (`cold_no_snapshot`) | fail closed + held OFF |
| `FRESH` | verified snapshot age <= stale alert (default 10 min) | snapshot evaluation (any-OFF-wins, gate, dependencies, entitlement) | snapshot `launchLocked` + `gateSatisfied` |
| `STALE` | age > stale alert, still <= max staleness | snapshot last-known values | snapshot value (still within bound) |
| `EXPIRED` | age > `KIORLY_FLAGS_MAX_STALE_MS` (default 24 h; `0` = unbounded) | snapshot last-known values | forced OFF (`launch_locked_held_off`) |

- **Poll:** `GET {KIORLY_CONTROL_PLANE_URL|KIORLY_FLAGS_URL}/api/v1/control/v1/flags/snapshot?product=<KIORLY_FLAGS_PRODUCT>`
  every `KIORLY_FLAGS_POLL_MS` (default 30 s, 8 s timeout), HMAC product-key request signed via `@kiorly/contracts`
  `signControlPlaneRequest` (secret never sent), conditional `If-None-Match` after a first `ETag`.
- **Tamper ignore:** only snapshots whose shape validates and whose HMAC verifies are installed or persisted. A persisted
  cache that fails verification is ignored (`COLD`, launch-locked held OFF); a bad poll response keeps the last-known
  snapshot and increments `refreshFailed`/`consecutiveFailures`.
- **Persisted LKG:** verified snapshot + etag + `fetchedAt` + sanitized `lastError`; written atomically (temp file +
  rename) only after verification; re-verified on every boot. Only the signature-verified payload and `fetchedAt` are
  trusted from disk; cached diagnostics/etag are not loaded into `meta().lastError` or requests. Provider Prisma schema
  is generated from the marketplace schema, so no table/migration was added.
- **Circuit breaker:** 3 consecutive failures open it; `tick()` skips the network call until `nextProbeAt`
  (last failure + 5 min) and probes once at the deadline. Any success (probe or `refresh('manual')`) resets
  `consecutiveFailures` and closes it.
- **Recovery:** a verified 200 (or 304) installs/refreshes the snapshot, resets failures and logs one
  `EXPIRED/STALE/COLD -> FRESH` transition.

## Configuration (names only; values from the secret store)

| Variable | Default | Notes |
|---|---|---|
| `KIORLY_CONTROL_PLANE_URL` / `KIORLY_FLAGS_URL` | unset | control plane base URL; unset + no cache = `UNMANAGED` |
| `KIORLY_FLAGS_SECRET` | required | shared product secret for request signing + snapshot verification; never defaulted or logged |
| `KIORLY_FLAGS_PRODUCT` | `kiorly` | snapshot product; override when a dedicated provider registration exists |
| `KIORLY_FLAGS_PRODUCT_KEY` | `ff_<product>_dev` | `X-Kiorly-Product-Key` id |
| `KIORLY_FLAGS_POLL_MS` | `30000` | poll cadence (min 1000) |
| `KIORLY_FLAGS_STALE_ALERT_MS` | `600000` | age beyond which state is `STALE` |
| `KIORLY_FLAGS_MAX_STALE_MS` | `86400000` | bounded staleness for launch-locked flags; `0` disables the bound |
| `KIORLY_FLAGS_TIMEOUT_MS` | `8000` | per-request timeout |
| `KIORLY_FLAGS_CACHE_FILE` | `<cwd>/.cache/provider-flag-snapshot.json` | mount a persistent provider-owned path in TEST |

## Observability (PHI-free)

- `meta()` and `metrics()` carry state, versions, timestamps (`fetchedAt`, `ageSeconds`) and counts: `refreshOk`,
  `refreshFailed`, `consecutiveFailures`, `servedStaleReads`, `launchLockedHeldOffReads`, `launchLockedHeldOff`,
  `breakerOpen`, `maxStaleSeconds`. No payloads, flag values, request headers, secrets or identifiers.
- The existing public read-only `GET /api/v1/health/service` response now carries `flagSnapshot: meta()` (informational,
  same trust level as `degradedHandles`; `null` only if the consumer is not wired). No new route/OpenAPI operation was added.
- Logs: one line per cache-state transition (`flag cache state <prev> -> <state> version=<n> failures=<n>`) and one
  warn per failed refresh (`Flag snapshot refresh (<source>) failed, keeping last-known: <static reason>`). Reasons are
  static text or an HTTP status; untrusted response bodies and error messages are never echoed.

## Tests

`npm run test:unit -w apps/api -- provider-flag-snapshot` (offline; injected fetch/clock/nonce/log, synthetic values).
Covers UNMANAGED, managed cold start (fail closed, held off), stale serving, expired hold-off with last-known ordinary
values, configurable bound, tampered persisted cache, tampered/invalid poll responses keeping LKG, recovery and
re-persistence, 304 anchoring, breaker open/probe/close, manual bypass, request signing, PHI-free meta/logs, atomic file
store.

## Limits / next step (honest)

- Provider call sites still evaluate through `@kiorly/platform` `FlagsService` (local `FlagDefinition`/`FlagValue`
  tables). This delivery provides the consumer, boot wiring and observability; routing provider flag reads through
  `FlagSnapshotConsumer.evaluate()` (or an LKG overlay in the shared control-plane module) is the remaining provider /
  package-lane wiring before G12 runtime behaviour exists on TEST. No existing evaluation path was changed here.
- G12 cannot pass from this evidence: it needs the merged/deployed build, approved window, signed snapshot served for
  the configured product/key, observability and the REAL_TEST drill per the G12 runbook.
