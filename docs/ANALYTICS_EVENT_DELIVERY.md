# Analytics event delivery (provider side), design note

Status: built (W418, 25 Dec 2026), FIXTURE_TESTED. Full design: marketplace `Docs/ANALYTICS_EVENT_DELIVERY.md`. Contract: `analytics.event.v1` (`@kiorly/contracts` 2.3.0), write half.

- `CatalogService.track` writes one outbox row `analytics.event.recorded.v1` per tracked action (`dedupeKey` = `eventKey`, derived once per action).
- `AnalyticsDeliveryService` (`apps/api/src/catalog/analytics-delivery.service.ts`) is the relay handler. It validates the payload against the contract schema (closed key set, closed action list, bounded tokens), then calls `SVC.analyticsRecorder.record` on the marketplace over the existing signed `service-handle-marketplace` port (platform 0.14.0 and later). The marketplace stores one row per `eventKey`, so a retry, a replay or two relays count once.
- Failure is the outbox's own behaviour: any throw (marketplace down, typed 503, 401 signature failure, 409 tenant mismatch, a payload the contract refuses) keeps the row FAILED with backoff and DEAD after 8 attempts, visible to ops and replayable. The error text never repeats a payload value. An absent handle (port not remote) retries the same way, so no new bridge stand-in is registered.
- Closed set (G01 S12 R006): counts and ids only, no patient or account reference, no free text. This is a data event, not a message to a person: the single communication layer is untouched.
- Kill switch: the marketplace flag `kiorly.analytics_event_delivery` (default ON); OFF acknowledges and stores nothing. No provider flag is needed.
- Rollout: deploy after the marketplace serves the handle; rows written earlier wait in the outbox. Rollback: previous image or the kill switch.
- Tests: `apps/api/src/catalog/analytics-delivery.unit.spec.ts` (real `OutboxService` relay against an in-memory outbox table and a marketplace double with the owner's rule).
