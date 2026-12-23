# Provider route scan against a stub marketplace peer (DEFECT-08)

Evidence label: FIXTURE_TESTED (local boot, stub peer, not the two-service CI).

Method: boot `apps/api/dist/main.js` with `SEPARATION_PORT_{OWNER_READ,OWNER_WRITE,SERVICE_HANDLE}_MARKETPLACE_REMOTE=true`, `SEPARATION_PEER_MARKETPLACE_URL` pointing at a stub that answers `{result:{}}`, then call every one of the 797 mapped routes once with a signed token (wildcard governance assignment, fresh MFA).

Result: 0 responses of 501, 0 of `503 MARKETPLACE_HANDLE_UNAVAILABLE`, 0 network failures. The remaining 500s (11) are the stub returning `{}` where a list is expected (`rows is not iterable`), not a missing binding. Remaining 4xx are validation, feature flags, roles and market scope.

Stand-ins: `AVAILABILITY_DECISIONS`, `RECORDS_RELAY`, `BOOKING_GROWTH` (soft: unreachable marketplace never blocks a booking), `GROWTH_REVENUE` and `VERSIONED_CONFIG` (reads and the maker-checker commands) go over the signed port when `service-handle-marketplace` is remote. `OPS_TRUST` is injected only by the ops control-centre controller, which the provider does not load (local-only, test in `marketplace-handles-catalogue.int.spec.ts`). `SVC.policyNow`, `surgicalCare`, `fraudScorer` stay local stand-ins (callbacks or optional telemetry).
