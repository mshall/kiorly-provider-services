# Provider subdomain lifecycle (V7 sections 07-12), contract v1

Status: BUILT, FIXTURE_TESTED (unit and private-database integration). Not deployed until the TEST deploy line at the bottom is filled. Code: `apps/api/src/provider-domains/subdomains/`. Sits on the V5-A registry (`PROVIDER_DOMAINS_REGISTRY_CONTRACT.md`); reuses its tables, host rules, audit and cache purge. Same switch: `PROVIDER_DOMAINS_ENABLED` (code default OFF). Synthetic data only; TEST only.

## What V5-A already gave, and the delta
Reused unchanged: slug syntax (`validateSlug`), `RESERVED_SLUGS`, global-unique `ProviderSite.slug`, atomic `hostKey`, one primary, 90-day slug quarantine, `renameSlug`, alias redirect, audit, purge tags. Delta: availability states and suggestions, reservations, a durable name state machine, verified rename with a separate redirect period, release and reuse, stable QR redirect ids, centralised policy (reserved categories, confusables, review). Edits to V5-A files are small and additive: `ProviderSlugQuarantine.redirectUntil` (nullable column), `slugRedirectDays` config, the resolver redirects a renamed slug only until `redirectUntil`, and the repo token is wrapped by `ReservationAwareRegistry` so a live reservation looks like a hold to every existing V5-A path.

## 07 Availability (`GET provider/website/subdomains/check?siteId&slug&seq`)
Read-only, `Cache-Control: no-store`, never reserves. `state`: `AVAILABLE | INVALID | RESERVED_NAME | TAKEN | TEMPORARILY_HELD | YOURS | HELD_BY_YOU | REVIEW_REQUIRED | RATE_LIMITED`. Answers carry `seq` (echo, so a debounced UI drops late replies), `debounceMs`, `retryAfterMs`, `suggestions` (deterministic, no model, only free and policy-clean names). A taken name never reveals the holder, the reason category of a reserved name, or whether it is a reservation or a live site. Per-actor limit (default 60/min, process-local backstop). Another tenant's `siteId` answers like a missing one.

## 08 Reservations (`.../sites/:siteId/reservations`)
Default 24 h (`PROVIDER_SITE_RESERVATION_TTL_HOURS`, 1-72), extend twice, never past 72 h from creation. One ACTIVE per slug (unique `slugKey`) and per site and purpose (`INITIAL` while unpublished, `RENAME`); choosing another name releases the previous one. Create is idempotent (`idempotencyKey`, or the same name again); release is idempotent. Expiry is decided by the server clock: lazy (any reserve/check/commit treats an expired hold as dead and ends it) plus `sweep` (expire, reminder `SUBDOMAIN_RESERVATION_EXPIRING` 3 h before, sent once). Organisation limit 10 creations per day. Every step is audited in `ProviderDomainAudit`.

## 09 Name state machine
`AVAILABLE -> RESERVED -> ACTIVE -> REDIRECTING -> QUARANTINED -> AVAILABLE`, plus `REVIEW_REQUIRED`. Derived from registry facts (site, binding, quarantine, reservation, review) so it cannot drift; transition table in `slug-state-core.ts`. The website keeps its `siteId` through every rename.

## 10 Rename without downtime (`POST .../sites/:siteId/rename {reservationId}`)
Order: reservation live on the server clock; new host verified (`HostVerifier`; default checks that this zone has its own certificate reference, never assumes a parent wildcard) while the old name still serves; one switch (V5-A rename: new host first, primary moved, old detached last, rolled back on failure); re-check of expiry after verification. Any earlier failure leaves the old name and the reservation untouched. Old name redirects (302) for `PROVIDER_SITE_SLUG_REDIRECT_DAYS` (default 30), stays quarantined 90 days for the previous holder only.

## 11 Release, reuse, QR ids
`releaseSite`: site withdrawn, included bindings detached, names quarantined 90 days with NO redirect, site slug tombstoned (so the global-unique column is free), QR ids revoked, reservations ended. After quarantine the name is AVAILABLE and the new owner gets a new site id. QR ids (`GET /site-redirects/:id`, public, 302) resolve by site id to the current primary host; never by name, so a reused name never receives old traffic.

## 12 Policy (`slug-policy.ts`)
Syntax (V5-A), reserved registry by category (platform, product, security, authority, infrastructure, financial; extend with `PROVIDER_SITE_EXTRA_RESERVED_SLUGS`, `name` or `CATEGORY:name`), then skeleton checks (digit-for-letter, `rn/vv/cl`, hyphen and repeat folding). Platform look-alikes are refused; look-alikes or embeds of protected words and near-misses (one edit or swap) become `REVIEW_REQUIRED` and wait for a platform decision (`admin/provider-subdomains/reviews`).

## Limits (honest)
Hosted DNS/TLS probes of a new included host are UNVERIFIED until a dedicated ingress exists (the default verifier checks configuration only). The per-actor check limiter is per process. Expired quarantine rows are cleaned lazily, not by a background job.
