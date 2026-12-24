# Bridge register (V20.1 section 06)

Generated from `docs/BRIDGE_REGISTER.json` by `node scripts/bridge-register.mjs --write`. Dates are the date this register was recorded, not the date the bridge was created. The expiry 2027-01-31 was CONFIRMED by the coordinator on 2026-12-21 (relayed in the session; record the confirmation in the V20.1 evidence ledger).

Evidence: BUILT (register and drift check); every row's runtime behaviour is FIXTURE_TESTED only where the Tests column says so.

- Owner (all rows): provider-services agent (this repo) with the marketplace separation agent
- Recorded: 2026-12-21
- Monitoring (all rows): degradedCalls() counter and the provider health route (apps/api/src/provider-runtime/provider-health.ts); a non-zero count with the owner port remote is a defect
- Tests (all rows): apps/api/src/marketplace-bridge/port-error.filter.unit.spec.ts; integration suites use apps/api/test/fake-marketplace.ts as the marketplace stand-in

| Bridge | Behaviour while the owner port is not remote | Reason | Removal condition | Expiry | Cleanup task |
|---|---|---|---|---|---|
| `handle.availability` | publicDecision, assertBookingOpen (deny) | market availability decisions are marketplace-owned | marketplace serves the availability handle over service-handle-marketplace and this repo's OwnerClientsModule binds the remote client in every environment | 2027-01-31 (confirmed by the coordinator, 2026-12-21) | delete the availability entry from BRIDGED_HANDLES |
| `handle.passportLaunch` | assertAllowed (deny) | Passport launch gate is marketplace-owned | marketplace exposes it over a signed port | 2027-01-31 (confirmed by the coordinator, 2026-12-21) | delete the passportLaunch entry from BRIDGED_HANDLES |
| `handle.trust` | complain (deny) | complaints and moderation are marketplace-owned | marketplace exposes it over a signed port | 2027-01-31 (confirmed by the coordinator, 2026-12-21) | delete the trust entry from BRIDGED_HANDLES |
| `handle.feedback` | registerGuard (ignore); receivedFor, replyFor (deny) | feedback and reviews are marketplace-owned | marketplace exposes it over a signed port | 2027-01-31 (confirmed by the coordinator, 2026-12-21) | delete the feedback entry from BRIDGED_HANDLES |
| `handle.surgicalCare` | registerSchedule (ignore) | surgical care is out of the active programme track and marketplace-owned | marketplace exposes it, or the registration hook is removed from the provider caller | 2027-01-31 (confirmed by the coordinator, 2026-12-21) | delete the surgicalCare entry from BRIDGED_HANDLES |
| `handle.records` | upload (deny) | the patient record vault is marketplace-owned | marketplace exposes it over a signed port | 2027-01-31 (confirmed by the coordinator, 2026-12-21) | delete the records entry from BRIDGED_HANDLES |
| `handle.configReaders` | record (ignore) | telemetry of config reads is marketplace-owned and optional | marketplace exposes it or the telemetry call is dropped | 2027-01-31 (confirmed by the coordinator, 2026-12-21) | delete the configReaders entry from BRIDGED_HANDLES |
| `token.VERSIONED_CONFIG` | resolve, createDraft, submit, approve, reject, get (deny); activateDue (ignore) | versioned policy config with maker-checker is marketplace-owned | marketplace exposes a versioned-config port | 2027-01-31 (confirmed by the coordinator, 2026-12-21) | remove the VERSIONED_CONFIG provider from marketplace-bridge.module.ts |
| `token.SVC.policyNow` | a reader that answers nothing | live policy reader of the marketplace; callers fall back to their documented defaults | marketplace exposes a policy-now port | 2027-01-31 (confirmed by the coordinator, 2026-12-21) | remove the SVC.policyNow provider |
| `token.BOOKING_GROWTH` | onIntent, fact, onCompleted (ignore); decide, forConfirm (empty) | growth attribution is marketplace code; the booking proceeds without it (enrichment, never a gate) | marketplace exposes growth attribution over a signed port or the booking stops calling the hook | 2027-01-31 (confirmed by the coordinator, 2026-12-21) | remove the BOOKING_GROWTH provider |
| `token.GROWTH_REVENUE` | recordFromEvent (ignore) | growth revenue recording is marketplace-owned | marketplace exposes it over a signed port | 2027-01-31 (confirmed by the coordinator, 2026-12-21) | remove the GROWTH_REVENUE provider |
| `token.AVAILABILITY_DECISIONS` | publicDecision (deny) | availability decision engine is marketplace-owned | same condition as handle.availability | 2027-01-31 (confirmed by the coordinator, 2026-12-21) | remove the AVAILABILITY_DECISIONS provider |
| `token.RECORDS_RELAY` | prescriptionForOrder, storeLabResult (deny) | prescriptions and lab result storage are marketplace-owned | marketplace exposes a records relay port | 2027-01-31 (confirmed by the coordinator, 2026-12-21) | remove the RECORDS_RELAY provider |
| `token.OPS_TRUST` | queue, resolve, complaints, resolveComplaint (deny) | trust moderation queue is marketplace-owned | ops control centre moves to the marketplace with the trust module | 2027-01-31 (confirmed by the coordinator, 2026-12-21) | remove the OPS_TRUST provider |
| `read.MARKETPLACE_OWNED_READS_ACCESS` | every table operation refused (503) while the owner-read-marketplace port is not remote | marketplace-owned tables are not in this database | owner-read-marketplace port is remote in every environment | 2027-01-31 (confirmed by the coordinator, 2026-12-21) | remove deniedTables and the two providers |
| `read.MarketOnboardingPlan` | answers 'no plan' while the port is not remote | the reader's own documented default is the market's default specialties | owner-read-marketplace port is remote in every environment | 2027-01-31 (confirmed by the coordinator, 2026-12-21) | remove NO_ROWS and the onModuleInit registration |
| `handle.growthOwner` | slugSnapshot, widgetPolicy (deny) | growth slug projections and the widget policy are marketplace-owned (growthOwner handle, D09 wave 1) | marketplace serves the growthOwner handle over service-handle-marketplace and this repo's OwnerClientsModule binds the remote client | 2027-01-31 (confirmed by the coordinator, 2026-12-21) | delete the growthOwner entry from BRIDGED_HANDLES |

Drift guard: `node scripts/bridge-register.mjs` fails when a bridge in `marketplace-handles.ts` or `marketplace-bridge.module.ts` is missing here, or a row has no bridge in the code.
