# Provider sites: patient status view and portal handoff (V6 B04)

A patient who sent a request from a provider website can link it to their Kiorly account while the original tab is open, then see its status from the Kiorly portal at any later time.
Switches: `PROVIDER_SITES_ENABLED` **and** `PROVIDER_SITE_PORTAL_LINK_ENABLED` (both default OFF). Evidence: FIXTURE_TESTED; not verified on a hosted environment.

## Reused (no new table, no migration)

| Existing | Used for |
|---|---|
| V5-F handoff (`provider-site-booking`, table `ProviderSiteHandoff`) | the ticket: 128 random bits, hash only, 5 minutes, single use, on `PROVIDER_SITE_PLATFORM_ORIGIN` as `/h/<ref>`; request reference kept server-side in the return path |
| B01 guest session and journey service | proof that the caller made the request |
| Clinic and Lab `claimGuest` (V6-E, V6-G) | the claim rule: Passport account whose verified phone equals the phone on the request; it moves ownership in the product system |
| Adapter gateway `STATUS` | the only source of status |
| Passport access token (`phone_number`, `phone_number_verified`) | the verified phone |

## Threat cases and acceptance criteria (written before the code)

| # | Threat | Acceptance criterion |
|---|---|---|
| P1 | Surface open while off | Either switch off: 403 `FEATURE_DISABLED`, nothing read or written |
| P2 | Takeover with a request id alone | No route takes a request id from a signed-in caller. A ticket is issued only to the guest session that made that request on that site |
| P3 | Takeover with a phone number alone | No search, claim or list by phone. A verified phone never reveals or links anything without a ticket |
| P4 | Takeover with a leaked link | The ticket is not enough: the account's **verified** phone must equal the phone given on the request. A mismatch answers like an unknown ticket and burns it |
| P5 | Unverified or absent phone claim | 403 `PHONE_VERIFICATION_REQUIRED`, decided before the ticket is looked at (the ticket is not burned) |
| P6 | Replay, race, guessing | Single use by compare-and-set; expired tickets refused; rate limited per address and per account |
| P7 | Re-linking to a second account | After a claim the request is no longer the guest's: no new ticket; an older unused ticket cannot move it |
| P8 | Enumeration | Unknown, expired, used, wrong phone, already claimed: one 404 `LINK_NOT_AVAILABLE`. Unknown, other guest, other site: one 404 `REQUEST_NOT_FOUND` |
| P9 | Cross-tenant read | Site, organisation and branch are server-side values; the client never names them. The list is filtered by the caller's own account only |
| P10 | Secrets or personal data in URLs and logs | The URL holds only the opaque reference (the V5-F design). Nothing from a body or token is logged |
| P11 | Passing a founder gate | Dental, radiology and nursing are refused: their Passport portal flags are founder-gated |
| P12 | Read-only portal | The portal has no cancel, payment, document or result operation. Status returns a fixed field list |
| P13 | Non-patient tokens | A token without a verified phone (service or staff client) can link nothing and lists only what its own account owns |

## Routes

Base `/api/v1/public/provider-sites` (already routed to provider-services; no ingress change). `:product` is `clinic` or `lab`.

| Method and path | Caller | Answer |
|---|---|---|
| `POST journey/:product/requests/:requestId/portal-link` | guest session (`x-kiorly-guest-session`), signed edge headers | `{url, expiresAt}` |
| `POST portal/links` body `{ticket}` | signed-in patient (bearer) | `{linked: true}` |
| `GET portal/requests` | signed-in patient (bearer) | `{items:[{product, reference, site, createdAt, available, request?, payment?, fulfillment?, release?, updatedAt?, startsAt?, endsAt?}]}`, newest 20 per product |

## On the provider page (`apps/site-renderer`)

| Rule | Behaviour |
|---|---|
| Offered only when it can complete | `GET journey` names `accountLink` only with the switch on and a controlled https `PROVIDER_SITE_PLATFORM_ORIGIN`; the page shows the button only for a product named there, after a request and on its status view |
| The link | followed at once with `location.assign`, only if it has the `/h/ho_...` https shape; never shown, stored or logged. The page does not know the platform origin, so the host is trusted from provider-services |
| Phone entry | international form (`+` or `00`); Arabic digits and separators are normalised. `(0)`, a national number, or `+200...` is refused |
| One certain conversion | an Egyptian mobile (`01[0125]` and 8 digits) on a site of the `EG` market is rewritten to `+20...`; the patient sees it and must send again. No other market is converted |

## Limits and not built

- Pharmacy is not linkable: its receipt claim is by possession of a code only, so a leaked link would be enough. It needs a phone-matched rule first.
- The API compares phone numbers exactly and guesses no country. A request sent with a national form cannot be linked (fail closed); the page collects international form.
- A patient who closed the tab **without** linking cannot recover the request online. Recovery by verified phone alone would let a recycled or shared number read another person's request; it needs a founder decision.
- After a claim the original tab no longer shows the request (existing rule): the portal does.
- A claim moves every request of that guest session on that site and product (existing `claimGuest` rule).
- No message (SMS, WhatsApp, email) carries a return link: real channels are not live.
