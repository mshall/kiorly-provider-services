# Onboarding funnel KPIs (OB-19) and provider success after activation (OB-36)

Status: BUILT, FIXTURE_TESTED, LOCAL_E2E_TESTED (private stack). Not deployed. Reminders are launch-locked.

## OB-19: onboarding funnel KPIs (mandate section 34)

Module `apps/api/src/onboarding-kpis/`. The pure core is in `onboarding-kpis-core.ts`. Inputs:
- the OB-09 provider applications, using the engine record and its history;
- the partner connection each application is linked to;
- the organisation's first confirmed booking (Kiorly `BookingIntent` by tenant, or `VerticalBooking` by organisation).

| KPI | Definition |
|---|---|
| Started / submitted / activated / rejected | Applications created in the window; those that reached SUBMITTED, ACTIVATED or REJECTED. |
| Abandoned | WITHDRAWN or EXPIRED, or waiting on the provider (DRAFT, AWAITING_SUBMISSION, AWAITING_DOCUMENTS, AWAITING_PROVIDER_ACTION, AWAITING_AGREEMENT, AWAITING_PAYMENT) with no activity for `ONBOARDING_ABANDON_DAYS` (default 14). |
| Drop-off by step | The step an abandoned application stopped at, or the step it left for WITHDRAWN or EXPIRED. |
| Time to submit, verify and activate | Created to first SUBMITTED; SUBMITTED to the last mandatory task VERIFIED by a person; created to first ACTIVATED. Reported as median and p90, in hours. |
| Straight-through rate | Activated without ever entering AWAITING_MANUAL_REVIEW or AWAITING_PROVIDER_ACTION. |
| Manual intervention rate and manual minutes | Submitted applications that entered manual review. Manual minutes are **queue time** in AWAITING_MANUAL_REVIEW from the history, not effort; human task decisions are counted separately. |
| Verification failures | Task transitions to REJECTED, UNVERIFIED or INCONCLUSIVE, also broken down by requirement. |
| Provisioning success | Entered PROVISIONING and moved on to configuration, readiness or activation. A fallback to manual review is a failure; runs still in flight are left out. |
| Marketplace conversion | Activated applications in marketplace mode whose linked connection is LIVE, or that are marketplace-eligible. |
| Time to first value | Activation to the organisation's first confirmed booking. |
| Renewal completion | Credentials that lapsed (EXPIRED or REVOKED) and were verified again. |
| Staff activation | **Not available.** Staff invitations are accepted inside each product (Clinic ON-06), and no event reaches Kiorly yet. |

- **Segments:** country, vertical (a multi-vertical application counts in each of its verticals), organisation type, operating mode, channel, workflow version and verification mode.
  - Channel is PARTNER_CONNECT, SELF_SERVICE or OPS_ASSISTED.
  - Verification mode is FIXTURE or PRODUCTION, so fixture and production counts stay apart.
- **Filters:** any segment value, plus the time window.
- **Privacy:** organisations, never people. The output carries no organisation, application or connection reference. A segment cell, a drop-off step or a duration measured on fewer than `ONBOARDING_KPI_MIN_CELL` applications (default 5) is suppressed.

Routes:

| Route | Access | Purpose |
|---|---|---|
| `GET /api/v1/admin/onboarding-kpis?from&to&country&vertical&…` | ops | The funnel report |
| `GET /api/v1/admin/onboarding-kpis/live` | ops | Live gauges |
| `GET /api/v1/onboarding/metrics.prom` | machine scrape, `Authorization: Bearer <ONBOARDING_METRICS_TOKEN>` | Prometheus gauges |

The scrape is 404 while the token is unset and 401 on a wrong token, and it is rate-limited like the Kiorly Pay scrape.

**Alarms:** `ONBOARDING_ALARMS` is written to `cloudwatch-alarms.json`, which a test keeps equal to the code. The workspace reads it in `infra/tofu/modules/onboarding_alarms` and the host timer `infra/tofu/deploy/onboarding-metrics`.

**Flag:** `kiorly.onboarding_kpis` (Module, ON). When it is OFF, the dashboard answers 403 and the alarm scrape keeps working.

**Ops page:** `/onboarding-kpis`, in Arabic and English.

## OB-36: provider success after activation (mandate section 28)

Module `apps/api/src/provider-success/`. The pure core is in `provider-success-core.ts`.

### Signals

Signals carry counts and step keys only.

| Signal | Source |
|---|---|
| ABANDONED_ONBOARDING | The application waits on the provider and has been silent for 7 days; or a connection in CHANGES_REQUESTED has been silent for 7 days |
| INCOMPLETE_SETUP | The application is activated but has restricted capabilities, or no workspace was provisioned |
| SUBSCRIPTION_ISSUE | An activated application with `subscriptionReady=false`, or the `entitlement` / `subscription` / `plan` readiness step is open |
| UNACCEPTED_INVITES | The `invite_receptionist` / `invite_staff` / `staff` / `team` step is open, or `readiness.counts.invitesPending > 0` |
| MISSING_CATALOGUE | `fees`, `appointment_types`, `nurse_services`, `nurse_prices`, `services`, `catalogue`, `prices`, `tests` or `price_list` is open; or a LIVE listing has no fees |
| MISSING_AVAILABILITY | `availability`, `doctor_availability`, `nurse_availability`, `schedule`, `hours` or `slots` is open; or a LIVE listing has no next slot |
| INACTIVE_LISTING | A PAUSED connection or listing |

Readiness steps are judged only for APPROVED and LIVE connections.

### Evaluation

The evaluation runs daily, and ops can also start it from the page or with `POST /admin/provider-success/evaluate`. Each run:
- opens one signal per (organisation, signal, source), guarded by a partial unique index;
- refreshes `lastSeenAt` on signals that are still present;
- resolves signals that disappeared;
- writes an audit row.

**Activation health score:** 100 minus a weight for each open signal kind, never below 0.

### Reminders

- **Channel:** the single communication layer (CommsService, then MessagingHub). Purpose MARKETING with basis OPTED_IN: opt-in only, no channel fallback, quiet hours and the unsubscribe link honoured.
- **Address:** the WhatsApp opt-in recorded on the partner connection (OB-13: number, evidence, who recorded it). Nothing is sent to an address without a recorded opt-in.
- **Order of checks:** holdout (never reminded), then opt-out, then consent (recorded, with its source), then contact, then one reminder per signal every 7 days, then at most 3 per organisation in 30 days. Every decision is logged in `ProviderSuccessNudge`; skips are logged once per signal and reason.
- **Templates:** `kiorly.provider_success_<signal>`, in Arabic and English. They are hub templates registered by ops: `POST /admin/provider-success/templates/propose` (super admin), and a **different** super admin approves them on the comms page. Until they are approved, the hub answers TEMPLATE_UNKNOWN and nothing is sent.
- **Flags:** `kiorly.provider_success` (Module, ON) covers detection and the dashboard. `kiorly.provider_success_nudges` (launch-locked, gate GPS1, depends on `kiorly.comms_ingress`) covers sending.
- **Consent:** ops record it with its source (`PUT /admin/provider-success/preferences/:orgRef`). The organisation can also opt in or out itself through a signed product call (`POST /vertical/provider-success/preferences`).

### Do reminders help?

A deterministic holdout (10 %, from a hash of the organisation and the signal) is never reminded. `GET /admin/provider-success/effectiveness` compares the share of signals resolved within 14 days for reminded signals and for the holdout, overall and per signal, with the uplift in points. Cells smaller than 5 are suppressed.

**Ops page:** `/provider-success`, in Arabic and English.

## Tests (4 Dec 2026)

| Suite | Result |
|---|---|
| Unit: `onboarding-kpis-core.unit.spec.ts` and `provider-success-core.unit.spec.ts` | 13 and 9 tests |
| Integration, private DB: `test/onboarding-kpis.int.spec.ts` and `test/provider-success.int.spec.ts` | 4 and 4 tests |
| Flag-OFF contract | Covers the three new flags |
| Browser, private stack (`apps/ops/e2e/onboarding-success/`) | 4 tests: EN and AR (RTL), 1280 and 390 px, dark, axe serious and critical = 0, no horizontal overflow |

## NEEDS_HUMAN

- **GPS1, founder:** approve the reminder wording (AR/EN), the consent wording and the caps: one reminder per signal per 7 days, three per organisation per 30 days, and a 10 % holdout. A second super admin then approves the templates.
- **Founder or ops:** confirm the abandonment windows (14 days for the funnel, 7 days for reminders) and the minimum cell size of 5.
- **Alarms:** confirm the thresholds, create `ONBOARDING_METRICS_TOKEN` in the platform secret bag, install the host timer, apply `onboarding_alarms`, and choose the SNS recipients.
- **Products:** to measure staff activation, Clinic (ON-06) and the other products need to emit an event when an invitation is accepted. To tell more setup steps apart, products should send readiness `steps` (the Clinic already does) or `counts.invitesPending`.
