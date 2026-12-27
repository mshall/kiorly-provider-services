# Provider sites: public patient journey API (V6 B01)

The HTTP surface over `AdapterGateway`: catalog, availability, quote, request, status, cancel. Behind `PROVIDER_SITES_ENABLED` (default OFF). No tables, no migration.
Evidence: FIXTURE_TESTED. Not verified on a hosted environment.

## Design rules (fail closed)

| # | Threat case | Rule (acceptance criterion) |
|---|---|---|
| T1 | Surface open while the feature is off | Every route answers 403 `FEATURE_DISABLED` and calls nothing |
| T2 | Forged, missing or stale edge headers; `Host` spoofing | Tenant, site, organisation and branch come only from the verified `x-kiorly-edge-*` resolution. `Host` is never read. Unresolved, unpublished, suspended or alias host: `SITE_NOT_AVAILABLE`, nothing called |
| T3 | Client chooses the tenant, branch, actor, price or channel | Request bodies are strict allowlists per operation and product; any other field is 400. Scope, actor, source and correlation id are set by the server |
| T4 | Reading a product the owner did not publish, or a locked or unentitled module | New flows need the product's module in the LIVE published projection, re-evaluated per call; otherwise `PRODUCT_NOT_AVAILABLE` |
| T5 | Reading or cancelling another guest's or another site's request; enumeration | Guest session is server-issued, random, signed, site-bound and expiring. Unknown id, other guest, other site and other product all answer the same `REQUEST_NOT_FOUND`. There is no list route |
| T6 | Replaying another guest's idempotency key to receive their acknowledgement | The key is namespaced by site and session before it reaches the gateway or an adapter |
| T7 | Double submit, concurrent retry, changed payload | `Idempotency-Key` required on request and cancel; same key and input returns the first answer; different input is refused; a concurrent duplicate answers `IN_PROGRESS` |
| T8 | Flooding, slot hoarding, session farming | Shared rate limits per client address, per site, per session and per contact phone; a limiter failure refuses the call |
| T9 | Oversized or hostile input | 32 KiB body cap; length, type and pattern checks; NUL rejected |
| T10 | Payment capture | No payment, checkout, confirm, fulfilment or portal route exists here |
| T11 | Health data collection or leakage | Only name, phone and consent (plus the minimum a product needs to schedule). No documents, prescriptions, addresses, insurance or screening answers. Search terms travel in POST bodies. Nothing from a body is logged. Status returns a fixed field list. `cache-control: no-store` |
| T12 | Internal errors leaking through adapter messages | Only a stable code leaves the API; adapter messages and details are dropped |
| T13 | Unwired or unsupported adapter looks like success or empty supply | 503 with `closed: true` |

## Contract for the web page (B02)

Base `/api/v1/public/provider-sites/journey`. The page calls it through the same ingress as the page render, which adds the signed edge headers.
`:product` is `clinic`, `pharmacy`, `lab`, `dental`, `radiology` or `nursing`.

| Method and path | Headers | Body |
|---|---|---|
| `GET /` | | none. Answers `{defaultLocale, locales, market, accountLink?, products:[{product, open}]}`; `accountLink` lists the products whose request can be saved to an account now |
| `POST /session` | | none. Answers `{guestSession, expiresAt}` |
| `POST /:product/catalog` | | `{locale?, search?, category?, cursor?}` |
| `POST /:product/service` | | `{locale?, ref}` |
| `POST /:product/availability` | | `{locale?, serviceRef, from, to}`; nursing adds `district`; radiology may add `branchId` |
| `POST /:product/quote` | session | `{locale?, serviceRefs, resourceRef?}`; pharmacy may use `lines:[{ref,qty}]`, `scheduledFor`; nursing `district, visits?, perWeek?, durationMinutes?`; radiology `branchId?` |
| `POST /:product/requests` | session, `Idempotency-Key` | `{locale?, quoteId, consent: true, contact:{name, phone}}`; radiology adds `slotRef, startsAt`; nursing adds `careNeed, preferredFrom, preferredTo` |
| `GET /:product/requests/:requestId` | session | none |
| `POST /:product/requests/:requestId/portal-link` | session | none. Answers `{url, expiresAt}`; see PROVIDER_SITE_PATIENT_VIEW.md |
| `POST /:product/requests/:requestId/cancel` | session, `Idempotency-Key` | `{locale?, reason?}` with `reason` in `CHANGED_PLANS`, `BOOKED_ELSEWHERE`, `OTHER` |

- Session header: `x-kiorly-guest-session`. Keep it in page memory or session storage, never in a URL. Valid 7 days, for this site only.
- `Idempotency-Key`: 8 to 128 of `A-Z a-z 0-9 _ -`. One key per patient action; reuse it on retry.
- Request answer: `{requestId, correlationId, state, expectedResponse, paymentRequired, reservationExpiresAt}`. `state` is `RECEIVED`, `UNDER_REVIEW` or `CONFIRMED`; never show "confirmed" otherwise.
- Status and cancel answer: `{requestId, request, payment, fulfillment, release, updatedAt, startsAt?, endsAt?}`.
- `paymentRequired: true`: this API takes no payment. Say so, and show when the reservation lapses.
- Errors: `{code, message, closed?}`. Show the page's own localised text per `code`.

| Status | Codes | Page state |
|---|---|---|
| 400 | `INPUT_INVALID`, `*_REQUIRED`, `*_INVALID` | validation |
| 401 | `GUEST_SESSION_INVALID` | get a new session |
| 403 | `FEATURE_DISABLED` | closed |
| 404 | `SITE_NOT_AVAILABLE`, `PRODUCT_NOT_AVAILABLE`, `*_NOT_FOUND` | not found |
| 409 | `IN_PROGRESS`, `IDEMPOTENCY_MISMATCH`, `SLOT_*`, `QUOTE_*`, other business codes | recover and retry |
| 429 | `GROWTH_RATE_LIMITED` (`retryAfterSec`) | slow down |
| 503 | `OPERATION_UNAVAILABLE`, `TEMPORARILY_UNAVAILABLE`, not-connected codes, with `closed: true` | paused or closed |

## Not built here

Signed-in (Passport) or family requests, claim of a guest request, payment, home delivery and home collection addresses, document or prescription upload, portal handoff for products other than Clinic and Lab (see PROVIDER_SITE_PATIENT_VIEW.md), web UI (B02), staff worklist (B03).

## Configuration

Rate ceilings: `PSJ_RATE_*` (see `journey-limits.ts`). Behind an ingress set `TRUSTED_PROXY_HOPS` so the per-address limits see the client address.
