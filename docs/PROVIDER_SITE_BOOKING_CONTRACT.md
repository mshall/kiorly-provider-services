# Provider sites: booking, attribution, privacy and payment handling (V5-F, contract v1)

Status: BUILT and FIXTURE_TESTED in `apps/api/src/provider-site-booking/` (32 unit tests, plus a database integration suite for the unique-index guarantees). Service only: no HTTP route in this lane, no flag to enable. Consumers: V5-B (renderer), V5-C (Website & Domains UI), V5-E (entitlements), V6-B.

## Channel and commission
- The channel comes only from how the request entered, as the server established it (`TrustedEntry`): verified site host (V5-A resolver; included subdomain or customer domain), legacy `/p/:slug` link, or the Marketplace app with an active listing.
- `DIRECT_SUBDOMAIN`, `DIRECT_CUSTOM_DOMAIN`, `DIRECT_LEGACY_LINK` all carry commercial source `KIORLY_DIRECT`: 0 commission unless a direct agreement is explicitly contracted (bps bounded 0..10000, applied only on `COMPLETED_PAID`). `MARKETPLACE` follows the commission rule set and needs an active listing and an agreement version.
- Query strings, referrers and body fields never change channel, source or commission. They may add a campaign tag: only `utm_source|utm_medium|utm_campaign|utm_content|qr`, plain tokens up to 64 characters.
- Recorded at booking, once and never rewritten: channel, site, branch, host used, campaign, agreement version. A domain change, rename, primary switch or refund does not move an existing booking. `ledgerFee` reads the stored attribution.
- Direct operation does not depend on Marketplace: a paused or withdrawn listing only blocks the `MARKETPLACE` entry.

## Last slot
`recordBooking` claims the slot first (`ProviderSlotClaim.slotKey` unique across every entry point), then writes attribution. The loser gets `SLOT_TAKEN` and leaves no attribution. Idempotent per booking id. `releaseBooking` frees the slot (cancel, expiry, rollback) and keeps the old attribution.

## Handoff to controlled Kiorly origins
Authentication, Passport, health files, payment and authenticated patient operations stay on the controlled origin (`PROVIDER_SITE_PLATFORM_ORIGIN`, https). The site sends the person there with `https://<origin>/h/<ref>`: one random reference, nothing else in the URL. Server side: intent (`BOOK|SIGN_IN|PAY|PORTAL`), site, return path, bound patient (hash only). 5 minute lifetime, single use (compare-and-set), `PAY` and `PORTAL` bound to the signed-in patient. The return path is path-only, sanitised (no scheme, host, `//`, backslash, traversal, sensitive parameters) and rebuilt on the site's CURRENT canonical host at redeem. Commit revalidates price, availability and eligibility (`revalidateCommit`).

## Origin policy
Host-only `__Host-` session cookies (no Domain attribute, Secure, HttpOnly); no tenant scripts and no third-party tags (CSP `script-src 'self'`); private pages cannot be framed and send no referrer; widget origins are exact https matches of the site's own active hosts or platform origins; OAuth redirect and PSP webhook allowlists accept only controlled Kiorly callbacks, never a customer hostname (`isEligibleCallback`).

## Not in this lane
HTTP routes and the renderer that call the service (V5-B/C), plan matrix (V5-E), hosted DNS/TLS (V5-D, blocked on the founder apply). Hosted browser journeys across entry points are UNVERIFIED.
