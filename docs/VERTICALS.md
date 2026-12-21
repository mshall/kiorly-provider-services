# Phase 2/3 verticals and records — design notes

Launch-locked flags (`kiorly.pharmacy_orders`, `kiorly.lab_bookings`, `kiorly.telemedicine`) ship **ON** but are effective only after a human records gate evidence in the super admin (ADR-024). Application code never records a gate; dev seed and the test harness insert clearly labelled DEV rows only for `market.eg.live`. Take rates are NEEDS_HUMAN config (0 while unset): `PHARMACY_TAKE_RATE_BPS`, `LAB_TAKE_RATE_BPS`, `TELE_CONSULT_FEE_MINOR`.

OFF semantics (ADR-023): new actions answer `403 FEATURE_DISABLED {key, scope}`; the patient's existing orders/bookings/sessions stay readable, cancellable and (for telemedicine) joinable. Emergency routing is a safety control, never a flag.

## Kiorly Pharmacy (real service; contract kiorly-contracts 1.4.1 `kiorly-pharmacy.v1.openapi.json`)

Client: `src/pharmacy/pharmacy.client.ts`; connection from the `PartnerRegistry` (table `PartnerRegistration`, ops-editable at `/admin/partners`; env fallback `KIORLY_PHARMACY_BASE_URL` = HOST only, default `http://localhost:3100`, `KIORLY_PHARMACY_CLIENT_KEY/SECRET`, `KIORLY_PHARMACY_WEBHOOK_SECRET`). Path prefix `/marketplace/v1`; the client key addresses the pharmacy tenant (no org header). See workspace INTEGRATION.md.

| Call | Purpose (KX-06) |
|---|---|
| `GET /pharmacies` | Branches that opted into Kiorly orders, delivery options and fee (KPMKT01) |
| `GET /catalogue?q&pharmacyId` | Items with availability-to-promise (KPINV07). Controlled medicines are never returned (KPRX05); Kiorly also filters defensively |
| `POST /catalogue/quote` | Authoritative price/availability/delivery fee for a cart; Kiorly never trusts client prices |
| `POST /orders` (Idempotency-Key = Kiorly order id) | Created **after** payment capture; body `{orderRef, pharmacyId, patientRef, items[{sku,qty}], delivery, prescription?{recordRef, verificationToken}, payment{reference,totalMinor}}`; answer `ACCEPTED \| PENDING_VALIDATION \| REJECTED` |
| `POST /prescriptions/validate` | Rx validation request (KPMKT04) with the QR token; answer `VALID \| INVALID \| PENDING`. The pharmacy verifies the token with `GET /rx/verify?t=` |
| `POST /orders/{id}/cancel` | Patient cancel before preparation |

Events to `POST /webhooks/pharmacy` (same signature scheme as Kiorly Clinic, eventId de-dup): `OrderReady`, `DispenseCompleted` (pharmacist sign-off mandatory, `partial` => `PARTIAL_REVIEW`, no auto-release), `OrderRejected` (full automatic refund).

Flow: cart (`PUT /pharmacy/cart`, one pharmacy per cart) -> delivery choice (`PUT /pharmacy/cart/delivery`) -> `POST /pharmacy/orders` (order intent + Kiorly Pay checkout) -> PSP capture -> outbox `pay.order_captured` -> `POST /orders` (+ Rx validation) -> `OrderReady` -> `DispenseCompleted`. Partner outage after payment: order stays `PAID`; the outbox retries with the same Idempotency-Key; `POST /admin/pharmacy/orders/{id}/resubmit` after DEAD.

## Kiorly Lab (real service; contract `kiorly-lab.v1.openapi.json`)

Client: `src/lab/lab.client.ts`; registry as above (env fallback `KIORLY_LAB_BASE_URL` host only, default `http://localhost:3200`; dev key id as in `apps/api/.env.example`), path prefix `/api/v1/integration/v1`; the order is idempotent on `sourceRef` = booking id and cancel is `POST /orders/{sourceRef}/cancel`. Calls: `GET /tests`, `POST /tests/quote`, `GET /labs/{id}/slots?collectionType=HOME|WALK_IN`, `POST /orders` (Idempotency-Key = booking id), `POST /orders/{id}/cancel`. Result: `LabResultReleased` to `POST /webhooks/lab` -> vault `LAB_RESULT` (signed secure link only, never values, KLCRIT03) when the report channels include `KIORLY_VAULT` and the patient has not revoked `LAB_RESULTS`; funds release on result release.

### Nurse-collected samples (KNLAB01 / KLORD05, contracts 1.6.0) - Kiorly is the relay

Kiorly Nurse is an EDITION of Kiorly Clinic (ADR-031), so there is no new product or webhook endpoint: the clinic's `LabOrderPlaced` with `originEdition: "NURSE"` arrives at `POST /webhooks/kiorly` (global HMAC secret, de-duplicated on `eventId`). `src/lab/nurse-lab-relay.service.ts`:
- **Relay**: validates what the lab insists on (consent token, >= 2 identifier kinds, `nurseCollection` with tube labels, demographics, lab catalogue codes) and sends `POST /orders` through `NurseLabClient` with a SECOND lab registration of kind `LAB_NURSE` (the `KIORLY_NURSE` client source; env fallback `KIORLY_LAB_NURSE_CLIENT_KEY` / `_SECRET`, dev `kl_dev_nurse`; ops register it at `POST /admin/partners/lab_nurse`, no webhook secret needed because the lab signs every webhook with its KIORLY_BOOKING client). Idempotent on `sourceRef` = the clinic order id (`NurseLabRelay.id`). A Clinic-edition `LabOrderPlaced` is acknowledged and ignored (no Lab consumer, NH-026).
- **Failures**: a definitive refusal (our validation, a lab 4xx, `CONSENT_REVOKED` when the linked patient revoked LAB_RESULTS sharing in Kiorly) is stored and relayed to the clinic as `REJECTED_BY_LAB` + `rejectionCode`, never retried; a transient failure answers 5xx so the clinic outbox redelivers the same event (same Idempotency-Key at the lab); a lab 401/403 surfaces as 5xx too.
- **Back to the clinic**: `LabOrderStatusChanged` (COLLECTED, IN_LAB, ..., CANCELLED) and `LabResultReleased` (report id + secure link, versions re-pushed) are enqueued on the Kiorly outbox (`nurse_lab.status_push`, dedupe per order+status[+version], backoff, DEAD after 8) and pushed to the Kiorly marketplace API `POST /lab-orders/{orderId}/status` together with the SANITIZED custody the lab serves at `GET /orders/{sourceRef}/custody` (type, time, temperature, NURSE|LAB, tube label; no names, no PHI). A clinic 404/409/422 is permanent (dropped), anything else retried.
- **Patient**: when the patient is linked in Kiorly (`KiorlyPatientLink`) and has not revoked LAB_RESULTS, the relay adds `KIORLY_VAULT` to the consent channels, so the released report lands in the vault as a secure link (existing `LabResultReleased` path, never values).
- **Privacy**: demographics, identifiers, tube labels and the consent token are relayed, never stored: `NurseLabRelay` keeps ids and statuses only and the webhook receipt is redacted (`RecordsService.redactEnvelope`). Test: `test/nurse-lab.int.spec.ts` (the fake lab validates every body against the ratified strict `InboundLabOrder` schema from the contracts package).

## Money (Kiorly Pay ledger; three ledgers never commingled)

Vertical payments are `PaymentIntent.purpose = PHARMACY | LAB` with `orderRef`; they never call Kiorly clinic `deposit-paid` and never enter clinic payouts. Accounts: capture `PSP_CLEARING -> HELD:ph:<id>|lab:<id>`; fulfilment `HELD -> PAYABLE:<partner>` minus the take into `MARKETPLACE_FEES`; refund `HELD -> REFUND_PAYABLE -> PSP_CLEARING`. Idempotency keys: `capture:`, `release-order:`, `refund-order:`. Own fee statement: `GET /admin/fee-statements` (VAT is a config line, `FEE_STATEMENT_VAT_BPS`). **No tax-authority reporting of any kind** (`no-tax-authority.unit.spec.ts` guards the source).

## Telemedicine

Matching (`GET /telemedicine/providers`) + **Clinic-owned video visits**: the Clinic hosts the peer-to-peer call (no media or vendor in Kiorly); a booking whose confirmation or event carries a `telehealth` block (`sessionId`, patient `joinUrl` = Clinic `/v/<token>`, join window) is stored on the booking, exposed as `booking.telehealth` and `GET /telemedicine/visits`, and shown as "Join video visit" (web: new tab; mobile: in-app WebView with camera + microphone). Clinic `telehealth.session.*` events update the state (LIVE / ENDED / MISSED / CANCELLED / IN_PERSON); unknown subtypes are ignored. Dev/mock path (`VIDEO_MODE=mock`): `POST /telemedicine/sessions` for a CONFIRMED booking creates a Kiorly-owned fake session (join window opens 15 min before; patient `join`; Kiorly Clinic `POST /telemedicine/clinician/bookings/{bookingId}/token|end` with product-key HMAC); in `VIDEO_MODE=clinic-p2p` that path answers `409 CLINIC_OWNS_CALL`. Only session metadata is stored; the clinical record stays in Kiorly Clinic.

## Records & continuity (KXM-RC-01..03)

Kiorly -> Kiorly events (KX-11): `VISIT_SUMMARY_SHARED` (HMAC `KIORLY_RECORD_SHARE_HMAC_SECRET` over `JSON.stringify(summary)` verified), `PRESCRIPTION_SHARED`, `RECORD_SHARE_REVOKED` (delete copies), `LabResultReleased`. Clinical content is AES-GCM encrypted at rest, stripped from webhook receipts, never logged or sent to analytics. Patient consent per scope: `PUT /me/record-sharing/{scope}` (grant needs `kiorly.record_vault` + `clinic.record_share_patient_app`; revoke always works, deletes Kiorly copies and mirrors to Kiorly via outbox `POST /patients/{id}/consents`). Prescription QR: opaque HMAC token (`kxrx1.<recordId>.<mac>`), public `GET /rx/verify?t=` returns validity + clinic id + signed date only.

## Waitlist (BK-12) and WhatsApp (BK-11)

See NEEDS_HUMAN #19/#20: Kiorly-side waitlist (slots API + `SLOTS_CHANGED`, honours `clinic.waitlist_autofill`) and a WhatsApp conversation state machine (`IDLE -> CHOOSE_SPECIALTY -> CHOOSE_DOCTOR -> CHOOSE_SLOT -> CONFIRM`, waitlist offer when no slots) over the same BookingService. Emergency language interrupts any step with the 123 guidance.


## Home care: doctors, physiotherapy, home nursing (Rev 2.3, KXMHV01-10, KXMPAY07, KXMOP12)

Kiorly owns search, address, intent, deposit, timeline and family sharing; Kiorly Clinic/Nurse own scheduling, zones, dispatch, visit record and the safety timer. Contracts: kiorly-contracts 1.5.0 (events HOME_VISIT_ASSIGNED / _EN_ROUTE / _ABORTED_UNSAFE, SAFETY_ALERT_RAISED, CARE_PLAN_*; `serviceLocation`/`district` on slots, `visitAddress` on holds, 422 OUT_OF_COVERAGE).

- **Flags** (15 new keys): `kiorly.home_visits` (GHV1+GHV2, money-path => two-person OFF, depends on `clinic.home_visits`), `kiorly.category.physiotherapy` (GPR1), `kiorly.category.nursing`, `kiorly.visit_tracking`, `nurse.*` (served in the kiorly-clinic snapshot), `nurse.care_plans` (GKN1). Safety timer, SOS, unsafe-abort and address masking are never flags (ADR-025).
- **Projections**: `Provider.profession/careType/serviceLocations/coverageDistricts/assignsClinician/homeSurchargeMinor`; coverage is DISTRICT level only, no provider address (KXMDS05). Care types: DOCTORS, PHYSIOTHERAPY, HOME_NURSING (`GET /care-types`, `careType` filter).
- **Address book** (`/me/addresses`): doorstep lines AES-GCM encrypted, one confirmation with the OTP-verified phone before the first home booking. A booking keeps an encrypted snapshot (`BookingVisitAddress`) that is masked 24 h after the visit (`ADDRESS_MASK_HOURS`). Addresses never appear in logs, analytics, receipts, audit rows or the provider projection (leak test in `test/home-visits.int.spec.ts`).
- **State machine**: KX-03 §05 statuses plus home sub-state ASSIGNED < EN_ROUTE < ARRIVED; ABORTED_UNSAFE => CANCELLED (never a no-show, no counter). `kiorly.visit_tracking` OFF suppresses on-the-way updates.
- **Money**: home surcharge is provider revenue on its own line (never S or C). Unsafe abort moves the captured deposit HELD -> `REVIEW_HOLD:<clinic>` (ledger key `hold-review:<payment>`); only an ops decision releases it to the provider payable or refunds it (`/admin/payments/{id}/review/release|refund`, reason + audit). Reconciliation flags a held deposit without its ledger row.
- **Safety console** (`/admin/safety/*`): feed with `slo {seconds, deadlineAt, deliveryLagSeconds, met, breached}`, acknowledge / escalate / resolve, summary, escalation log, unsafe aborts; unacknowledged for 10 min => auto-escalation by the sweep (`SAFETY_ACK_ESCALATE_MINUTES`). Delivery adapter `SAFETY_DELIVERY_MODE=mock|real`.
- **Family share**: up to 3 contacts, WhatsApp (mock adapter), needs the patient's `VISIT_STATUS_SHARING` consent + attestation; public link shows status only; contact can STOP.
- **Care plans (P3 draft)**: `/care-plans`, behind `nurse.care_plans` (GKN1); each visit is a normal booking with `carePlanId`.
- **Ops**: complaints about home visits have a 1 h SLA (KXMOP05); liquidity adds care-type/location events, home-enabled providers per district and safety alerts (KXMOP06); `GET /admin/home-visits/gate-metric` shows >=50 home-enabled providers per cluster.
