# Provider site Clinic adapter (V6-E)

Addendum to `PROVIDER_SITES_ENGINE_CONTRACT.md`. Code: `apps/api/src/provider-site-clinic/`. No HTTP route; callers use `AdapterGateway` (product `CLINIC`, contract v1).

## Operations (all declared SUPPORTED)
PUBLIC_CATALOG (practitioners, specialties, branches, services, insurance), SERVICE_DETAIL, AVAILABLE_RESOURCES (doctor-first or earliest slot by specialty, branch, duration), QUOTE, REQUEST, CONFIRM, STATUS, CANCEL, FULFILLMENT (steps CHECK_IN arrival notice, RESCHEDULE, TRANSFER), PAYMENT_REFERENCE, PORTAL_HANDOFF.

## Rules
- One booking system: holds, confirmation, cancel, reschedule and deposits go through `BookingService` / `PayService` with channel `CLINIC_LINK` (direct, never commissioned, visible to reception). Its gates (including the marketplace flag) are not bypassed.
- Prices, deposit and free follow-up are decided on the server at quote time and decided again at request time. The client sends only a quote id.
- Slot claim is shared with reception and the other channels; a collision returns `SLOT_UNAVAILABLE` with alternatives and leaves no hold, claim or record.
- A late deposit for an expired or cancelled booking is refunded once (same idempotency key as `onDepositCaptured`).
- Guests book under a derived `guest:<hash>` subject with name and phone only; a verified Passport phone matching the booking claims it. Documents are listed only for the signed-in owner and only when released.
- Branch transfer: new reservation first, then the old one is cancelled (`BRANCH_TRANSFER`); same correlation and attribution.
- Scope: site to Clinic ids via `IdentityMapping` (ORGANIZATION / KIORLY_CLINIC, or BRANCH/FACILITY for a branch site). No mapping means no access.

## Tables (additive, migration 20271222400000)
`ClinicSiteQuote`, `ClinicSiteBooking` (journey axes, owner, correlation, salted phone hash only).

## Open items
Patient self check-in needs a Clinic marketplace endpoint (today an arrival notice); `followUpWindowDays` must be published on the fee projection; reception display of source and payment state is unverified on hosted TEST.
