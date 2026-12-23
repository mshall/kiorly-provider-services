# Provider sites: multi-product routes, discovery and measurement (V6-J)

Behind `PROVIDER_SITES_ENABLED` (default OFF). No tables, no migration. Evidence: FIXTURE_TESTED; not verified on a hosted environment.

## Routes
- One page per live product (`/clinics`, `/dental`, `/lab`, `/radiology`, `/pharmacy`, `/nursing`), composed from the live revision. `/doctors` and `/branches` appear only when the owner selected eligible entries.
- Each product page names the seller (verified organisation profile) and lists only that product's selected, still eligible offerings.
- `/patient` redirects to `PROVIDER_SITE_PATIENT_URL` (https, no query) when portal handoff is on; otherwise not found.
- The sitemap and the page renderer read the same composed view.

## API (site members only)
- `GET provider/my-website/sites/:siteId/links` page, QR, social, print, WhatsApp-share and website-button links on the canonical host.
- `GET provider/my-website/sites/:siteId/measurement?from&to` and `GET provider/my-website/measurement?organizationId&from&to`.

## Measurement rules
Window in UTC, at most 92 days, `to` exclusive. A request counts in the window it was created in; its outcome is its current state. Each metric carries its denominator and definition.
Rows marked in `DemoMarker` are excluded; outside `SITE_ENVIRONMENT=production` the report says it is not commercial. Breakdown cells under 5 are suppressed.
Rendered views are origin renders only (a lower bound). Branch selection and action start are `NOT_MEASURED`: the public page captures neither. No phone or message click is counted.

## Not built here
- Per-product publishing rights and organisation-default / branch-override policy (need their own storage).
- Booking or order actions on the public page; product bindings that return offerings.
- A web screen for these two APIs, and cost tracking.
