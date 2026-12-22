# Provider-unreachable marketplace handles (2026-12-22)

**Status:** docs only, **BUILT (docs; static source inspection)**. No provider code was changed, no tests were run and no TEST deploy was performed; runtime configuration on TEST is **UNVERIFIED** from this worktree.

**Scope / sources read statically:**

- Provider branch `deepseek/search-port` at `f436ff2` (`origin/main`): `apps/api/src/marketplace-bridge/{marketplace-handles.ts,marketplace-bridge.module.ts,degraded-handle.ts}`, `apps/api/src/catalog/catalog.service.ts`, `apps/api/src/booking/booking.service.ts`, `apps/api/src/provider-ports/provider-port-handlers.ts`, `apps/api/src/provider-runtime/provider-health.ts`, `docs/BRIDGE_REGISTER.md`.
- Platform pinned by `libs.lock.json` at `4de0287241638098c18d5e157e6b5563bb1abf7e` (`@kiorly/platform`): `src/service-ports/owner-port-catalogue.ts` (`SERVICE_HANDLE_EXPOSURE`, `MARKETPLACE_LOCAL_ONLY_HANDLES`, `ZONE_READ_OWNER`), `owner-clients.module.ts`, `owner-port-handlers.ts`, `port-config.ts`, `owner-port-clients.ts`, `src/common/ports/owner-reads.port.ts`, `src/prisma/zone-reads.ts`.
- Marketplace `origin/pr465` at `7f073ed2` (read-only via `git show`): `apps/api/src/served-handles/marketplace-served-handles.module.ts`, `apps/api/src/availability/availability.module.ts`.
- Coordinator correction 2026-12-22 (relayed by the lead): **DEFECT-23 is a TEST env wiring gap, not a missing marketplace handle**; the earlier request to add a new handle is withdrawn. No new handle was added and no provider PR for a new handle is opened.

## 1. Row A: why public search answered 503, and what turns it on

`GET /api/v1/search/providers` (and `POST /api/v1/search/providers/query`) calls `CatalogService.search()`
(`apps/api/src/catalog/catalog.service.ts:370`):

```ts
const availability = await this.availability?.publicDecision(wanted, { district: ... });
```

`this.availability` is `@Optional() @Inject(SVC.availability)` (`catalog.service.ts:83`).

- While `SEPARATION_PORT_SERVICE_HANDLE_MARKETPLACE_REMOTE` is unset/false (and the global transport switch is not `http`), `isPortRemote('service-handle-marketplace')` is false at module import time. `MarketplaceBridgeModule` therefore provides the degraded `SVC.availability` handle (`marketplace-bridge.module.ts:33-35,42`, `degraded-handle.ts:20`). Its `publicDecision` rejects with `PortError(503, MARKETPLACE_HANDLE_UNAVAILABLE, 'availability.publicDecision is owned by the marketplace and not reachable from the provider service')` — the observed response.
- With `SEPARATION_PORT_SERVICE_HANDLE_MARKETPLACE_REMOTE=true` at provider boot, `OwnerClientsModule.register()` binds `SVC.availability` (and every other `SERVICE_HANDLE_EXPOSURE` key whose zone is `MARKETPLACE`) to the signed-port remote client; the bridge skips its degraded provider for exposed keys. The remote call is `service-handle-marketplace.read { key: 'availability', method: 'publicDecision', args: [...] }`.
- The marketplace **already serves** `SVC.availability` and `AVAILABILITY_DECISIONS`: its `AvailabilityModule` binds both tokens to `AvailabilityService` (`apps/api/src/availability/availability.module.ts`), and the platform catalogue exposes `availability` with reads `publicDecision`, `assertBookingOpen` and `availabilityDecisions` with read `publicDecision`. (`MarketplaceServedHandlesModule` on `origin/pr465` exports `SVC.providerCredentials` and `SVC.marketState`; it is not the missing piece for availability.)
- Therefore the row A fix is the **workspace compose/env change** enabling the already-wired marketplace handle port in the provider process. No provider code or handle change is needed.

Flags / switches involved (env deployment config, evaluated at boot; values come from the secret store, never from a repo):

| Switch | Effect |
|---|---|
| `SEPARATION_PORT_SERVICE_HANDLE_MARKETPLACE_REMOTE=true` | Enables `service-handle-marketplace` client bindings for all 22 marketplace-zone `SERVICE_HANDLE_EXPOSURE` keys; `MarketplaceBridgeModule` stops binding degraded stand-ins for the exposed bridged keys. Requires `SEPARATION_PEER_MARKETPLACE_URL` and the pair secret (`assertPortTransportConfig()` fails closed otherwise). |
| `SEPARATION_PORT_OWNER_READ_MARKETPLACE_REMOTE=true` | Enables the `owner-read-marketplace` remote bindings: `MARKETPLACE_OWNED_READS` / `MARKETPLACE_OWNED_ACCESS` and the remote `ZoneReads` resolver for marketplace-owned read models. |
| `KIORLY_PORT_TRANSPORT=http` (with `KIORLY_SERVICE_ROLE=provider`) | Makes every port whose callee is not the provider and that this process does not serve remote, unless a per-port `SEPARATION_PORT_<NAME>_REMOTE` explicitly overrides it. |

`SEPARATION_PORT_SERVICE_HANDLE_MARKETPLACE_REMOTE` is not a control-plane flag catalogue entry; it is deployment config in `libs.lock.json`'s pinned platform `port-config.ts` semantics. No flag definition was added in this delivery.

## 2. Legend

Behaviour of a degraded stand-in from `apps/api/src/marketplace-bridge/degraded-handle.ts` when the relevant `*_MARKETPLACE_REMOTE` switch is off:

| Mode | Answer |
|---|---|
| `deny` | Rejects `PortError` **503 `MARKETPLACE_HANDLE_UNAVAILABLE`** (fail closed). |
| `ignore` | Resolves `undefined` (registration/telemetry no-op). |
| `empty` | Resolves `{}` (optional enrichment absent). |

`OwnerClientsModule` binds a remote client only for keys exposed in `SERVICE_HANDLE_EXPOSURE` whose zone port is remote at boot. Keys not exposed are never bound remotely. `MARKETPLACE_LOCAL_ONLY_HANDLES` lists keys that intentionally never cross the wire.

## 3. SVC handles with degraded stand-ins — `BRIDGED_HANDLES` (7 entries)

Source: `apps/api/src/marketplace-bridge/marketplace-handles.ts:46-54` and the `BRIDGED_HANDLES` loop in `marketplace-bridge.module.ts:33-35`.

| Handle (token) | Methods and provider call sites | While `service-handle-marketplace` REMOTE is off | `SERVICE_HANDLE_EXPOSURE` at platform `4de02872` | When the flag is on |
|---|---|---|---|---|
| `availability` (`SVC.availability`) | `publicDecision` (`catalog.service.ts:370`, `provider-port-handlers.ts:49` availabilitySummary); `assertBookingOpen` (`booking.service.ts:241,369`) | `deny` both → 503 `MARKETPLACE_HANDLE_UNAVAILABLE` (row A: public search) | `read: [publicDecision, assertBookingOpen]` | Remote reads; marketplace `AvailabilityService` answers (`publicDecision`/`assertBookingOpen`). **Available when on.** |
| `passportLaunch` (`SVC.passportLaunch`) | `assertAllowed` (`booking.service.ts:239`, when launch gate is on or handles remote) | `deny` → 503 | `read: [assertAllowed]` | Remote read. **Available when on.** |
| `trust` (`SVC.trust`) | `complain` (`homecare.controller.ts:100`); `onInvitationEligible` (`review-invite.service.ts:29`) | `deny` both → 503 | `command: [complain, onInvitationEligible]` (keyed) | Remote keyed commands. **Available when on.** |
| `feedback` (`SVC.feedback`) | `registerGuard` (`professional/review-guard.service.ts:12`); `receivedFor` (`professional/professional.controller.ts:130`); `replyFor` (`professional.controller.ts:133`) | `registerGuard` `ignore` (no-op); `receivedFor`/`replyFor` `deny` → 503 | `read: [receivedFor]`, `command: [replyFor]`, `localNoop: [registerGuard]` | `receivedFor`/`replyFor` remote. `registerGuard` stays a local no-op by contract (`localNoop`); it never crosses the wire even when on. |
| `surgicalCare` (`SVC.surgicalCare`) | `registerSchedule` (`professional/surgical-calendar.service.ts:16`) | `ignore` (no-op) | **Not exposed**; in `MARKETPLACE_LOCAL_ONLY_HANDLES` | **Still local no-op — never reachable over the signed port.** |
| `records` (`SVC.records`) | `upload` (`provider-site-lab/marketplace-lab-backend.ts:98`) | `deny` → 503 | `command: [upload]` (keyed) | Remote keyed command. **Available when on.** |
| `configReaders` (`SVC.configReaders`) | `record` (`widget/widget-policy.service.ts:28`) | `ignore` (no-op) | `command: [record]`, `bestEffort: [record]` | Remote keyed command, best effort: failure logs and resolves `undefined`, never breaks the caller. **Attempted when on.** |

## 4. Port-token / family bindings in `MarketplaceBridgeModule` (not in `BRIDGED_HANDLES`)

Source: `apps/api/src/marketplace-bridge/marketplace-bridge.module.ts:36-45`. These are provided under the platform token (or `SVC.policyNow`), not the SVC handle loop.

| Binding / app key | Methods and provider/shared call sites | While `service-handle-marketplace` REMOTE is off | `SERVICE_HANDLE_EXPOSURE` at platform `4de02872` | When the flag is on |
|---|---|---|---|---|
| `AVAILABILITY_DECISIONS` (`availabilityDecisions`) | `publicDecision`; no direct call in `apps/api/src` outside the bridge (shared platform consumers inject the token when loaded; same marketplace `AvailabilityService.publicDecision`) | `deny` → 503 | `availabilityDecisions`, token `AVAILABILITY_DECISIONS`, `read: [publicDecision]` | Remote read. **Available when on.** |
| `VERSIONED_CONFIG` (`versionedConfig`; token `SVC.versionedConfig`) | `resolve`, `get`, `createDraft`, `submit`, `approve`, `reject` → deny; `activateDue` → ignore. Shared platform consumers loaded by the provider (`PayControlPlaneService`, `CommissionPolicyService`) inject it. | Exposed methods `deny` → 503; `activateDue` no-op (`ignore`) | `read: [resolve, get]`; `command: [createDraft, submit, approve, reject]`. **`activateDue` is not exposed** (marketplace-only job). | Exposed methods remote (reads; keyed maker-checker commands). `activateDue` is not remotely reachable: the remote proxy answers **501 `SERVICE_HANDLE_METHOD_NOT_EXPOSED`**. |
| `BOOKING_GROWTH` (`bookingGrowth`) | `onIntent`, `decide`, `forConfirm`, `fact`, `onCompleted` (`booking.service.ts:145-147,287,301,388`) | `onIntent`/`fact`/`onCompleted` `ignore`; `decide`/`forConfirm` `empty` (`{}`) | `read: [forConfirm]`; `command: [onIntent, decide, fact, onCompleted]`; `soft` maps the same defaults | Remote handle with soft fallback: real decision when reachable; unreachable still returns the soft default (`ignore`→`undefined`, `empty`→`{}`). |
| `GROWTH_REVENUE` (`growthRevenue`) | `recordFromEvent`; shared platform `commission-webhook.routes.ts` injects it when loaded | `ignore` (no-op) | `growthRevenue`, token `GROWTH_REVENUE`, `command: [recordFromEvent]` (no `soft`) | Remote keyed command; failure throws rather than silently ignoring (unlike the degraded no-op). |
| `RECORDS_RELAY` (`recordsRelay`) | `prescriptionForOrder` (`pharmacy.service.ts:128,178,264`); `storeLabResult` (`lab.service.ts:276`); injected into `provider-site-lab.module.ts:29` | `deny` both → 503 | `read: [prescriptionForOrder]`; `command: [storeLabResult]` | Remote read / keyed command. **Available when on.** |
| `OPS_TRUST` (`opsTrust`) | `queue`, `resolve`, `complaints`, `resolveComplaint`; provider app does not load the ops control-centre controller | `deny` all → 503 (always) | **Not exposed**; in `MARKETPLACE_LOCAL_ONLY_HANDLES` | **Still `deny` — never reachable.** |
| `SVC.policyNow` | Plain function returning `undefined` (`marketplace-bridge.module.ts:37`); shared `PayUnifiedService` falls back to documented defaults | Always returns `undefined` | **Not in `SERVICE_HANDLE_EXPOSURE`**; in `MARKETPLACE_LOCAL_ONLY_HANDLES` (`policyNow` is a callback/plain function) | **Still local `() => undefined` — never reachable.** |

## 5. Other marketplace-zone `SERVICE_HANDLE_EXPOSURE` keys (no degraded stand-in in the bridge)

These 11 keys are exposed by the platform catalogue but `MarketplaceBridgeModule` binds **no** local/degraded provider for them. They become available only when `SEPARATION_PORT_SERVICE_HANDLE_MARKETPLACE_REMOTE=true` at boot, where `OwnerClientsModule` binds the remote client. While the flag is off they are **unbound** in the provider process: optional injections resolve `undefined`, and required injections have no binding. Owner of every key below: **MARKETPLACE**.

| Key (token) | Exposed methods | Provider call site / effect while flag is off | When flag is on |
|---|---|---|---|
| `providerCredentials` (`SVC.providerCredentials`) | `read: [blockingReasonsFor, assertCredentialsAllow]` | No direct provider call site found at `f436ff2` (only a comment in `provider-owned-handles.module.ts`); no degraded stand-in. Marketplace serves `ProviderCredentialsHandle` via `MarketplaceServedHandlesModule` on `origin/pr465`. | Remote read client bound; 2 read methods. |
| `marketState` (`SVC.marketState`) | `read: [known, isLive, liveMarkets, list, assertLive]` | Not bound; platform `MarketService` `@Optional()` `remoteState` is `undefined`, so it falls back to local flag tables/ZoneReads until the port is remote (per `market.service.ts:22-25`, a process booted without it keeps local wiring). Marketplace serves `MarketStateHandle` via `MarketplaceServedHandlesModule`. | Remote read client bound; `MarketService.remote()` uses it because `isPortRemote('service-handle-marketplace')` is true. |
| `sponsoredDiscount` (`SPONSORED_DISCOUNT_PORT`) | `command: [reserveForConfirm, onClinicAnswer, releaseForBooking]` (keyed) | Unbound; `booking.service.ts:79` `@Optional()` `sponsored` is `undefined` → sponsored reservation/answer/release calls skipped (`:399,403,411`). | Remote keyed commands. |
| `sponsoredPay` (`SPONSORED_PAY_PORT`) | `read: [lineForDeposit, payoutHoldMinor]` | Unbound; platform `PayService` `@Optional()` skips line read (`line = null`) and uses its local payout-hold fallback. | Remote reads. |
| `rewards` (`REWARDS_PORT`) | `read: [refundCreditAvailable, postToPayLedger]`; `command: [reserveForDeposit, releaseForBooking, redeemOnCapture, onRefundCreated, issueRefundCredit]` | Unbound; `booking.service.ts:77` `@Optional()` `rewards` is `undefined` (refund-credit availability check `:501` fails closed as unavailable); platform `PayService`/refund-destination also see `undefined` and skip reward logic. | Remote handle; keyed commands (some `tx` methods run in the owner's own transaction). |
| `corporateBenefit` (`CORPORATE_BENEFIT_PORT`) | `read: [quote, bookingUse]`; `command: [reserve, redeem, release, reverse]` | Unbound; platform `PayService`/`PayReconcileService` `@Optional()` corporate is `undefined` → no corporate reserve/quote/reconcile. | Remote reads/keyed commands. |
| `paymentSignals` (`PAYMENT_SIGNALS_PORT`) | `command: [recordCardFingerprint, onPaymentDispute]` | Unbound; platform `PayService` `@Optional()` signals is `undefined` → card fingerprint and dispute callbacks skipped. | Remote keyed commands. |
| `productGrowth` (`PRODUCT_GROWTH`) | `command: [decide, acquisitionBlock]`; `soft: { decide: 'ignore', acquisitionBlock: 'ignore' }` | Unbound; provider `homecare/care-plan.service.ts:24,81-82`, `pharmacy/pharmacy.service.ts:49,191,276`, `lab/lab.service.ts:47,129,189` inject it `@Optional()` and skip when `undefined`. | Remote keyed commands, soft: real decision when reachable, `undefined` when unreachable/refused. |
| `growthFacts` (`GROWTH_FACTS`) | `command: [recordFact]` (keyed) | Unbound; platform `PatientService` `@Optional()` skips patient-growth fact calls. | Remote keyed command (caller catches). |
| `crossProductEvents` (`CROSS_PRODUCT_EVENTS`) | `command: [onKiorlyEvent]` (keyed) | Unbound; platform `WebhooksService` `@Optional()` skips cross-product event forwarding. | Remote keyed command (caller catches). |
| `opsStaff` (`SVC.opsStaff`) | `command: [register]`; `soft: { register: 'ignore' }` | Unbound; `ops-staff/ops-staff-registration.interceptor.ts:18` `@Optional()` `staff` is `undefined` → console-user registration no-op. | Remote keyed command, soft/best-effort (`undefined` on failure). |

## 6. Never reachable over the signed port, even with every `*_MARKETPLACE_REMOTE=true`

`MARKETPLACE_LOCAL_ONLY_HANDLES` at platform `4de02872` is exactly `['surgicalCare', 'policyNow', 'fraudScorer', 'opsTrust']`: callbacks/plain functions or optional telemetry that intentionally do not cross the wire.

| Handle | Provider binding / injection | What happens in every mode |
|---|---|---|
| `surgicalCare` (`SVC.surgicalCare`) | `BRIDGED_HANDLES` → degraded `{ registerSchedule: 'ignore' }` | `registerSchedule` is a local no-op; not in `SERVICE_HANDLE_EXPOSURE`. |
| `policyNow` (`SVC.policyNow`) | Provider in `MarketplaceBridgeModule`: `useValue: () => undefined` | Plain local function always returning `undefined`; callers use documented defaults. |
| `fraudScorer` (`SVC.fraudScorer`) | Declared in `marketplace-handles.ts` interface; **no provider in the bridge**; `widget/widget.guard.ts:45` injects it `@Optional()` | `undefined` in the provider → optional fraud scoring/throttling skipped. Never bound remotely. |
| `opsTrust` (`OPS_TRUST`) | `MarketplaceBridgeModule` degraded `deny` for `queue`, `resolve`, `complaints`, `resolveComplaint` | Always 503 `MARKETPLACE_HANDLE_UNAVAILABLE`; not in `SERVICE_HANDLE_EXPOSURE`; ops controller not loaded in the provider app. |

Method-level exception on an otherwise exposed handle: `versionedConfig.activateDue` — degraded `ignore` while off, and absent from `SERVICE_HANDLE_EXPOSURE` so remote proxy answers 501 when on (see §4).

## 7. Read-model families in the same bridge (not SVC handles): `owner-read-marketplace`

These are gated by **`SEPARATION_PORT_OWNER_READ_MARKETPLACE_REMOTE`** (the `owner-read-marketplace` port), not by `service-handle-marketplace`.

| Family | Source | While `owner-read-marketplace` REMOTE is off | When it is on |
|---|---|---|---|
| `MARKETPLACE_OWNED_READS` and `MARKETPLACE_OWNED_ACCESS` | `marketplace-bridge.module.ts:24-26,46-48` (`deniedTables('marketplaceReads')` / `deniedTables('marketplaceAccess')`) | Every table operation rejected with **503 `MARKETPLACE_HANDLE_UNAVAILABLE`** (proxy denies all ops). Owner: MARKETPLACE. Size in platform pin: `MARKETPLACE_OWNED_DELEGATES` lists 17 read delegates; `MARKETPLACE_OWNED_ACCESS_OPS` lists 11 access delegates (`analyticsEvent`, `partnerIntakeNonce`, `verticalBooking`, `surgicalCase`, `sharedRecord`, `growthConfigVersion`, `partnerRegistration`, `recordAccessEvent`, `customerSuccessAccount`, `workflowOpsTask`, `growthJobRun`). Provider consumers include widget, pharmacy, professional, partner-onboarding, provider-registry, provider-site-dental/clinic modules. | `OwnerClientsModule` binds `remoteOwnedReads` / `remoteAccess` for the marketplace zone over the signed port. |
| Zone read `MarketOnboardingPlan` | `marketplace-bridge.module.ts:51-65` (`NO_ROWS`: `findUnique`/`findFirst` → `null`, `findMany` → `[]`, `count`/`aggregate`/`groupBy` → `0`) | Bridge answers "no plan" while off. Documented reader default: no published plan means the market's default specialty list; catalogue search keeps working (`MarketService.enabledSpecialties`). | Local `NO_ROWS` registration is skipped; `ZoneReads` resolves the marketplace-owned model over the remote reader. |
| Other marketplace-owned `ZoneReads` models (27 besides `MarketOnboardingPlan`) | `ZONE_READ_OWNER` at platform pin: 28 `MARKETPLACE` entries (e.g. `GrowthConfigVersion`, `SeoSettingVersion`, `OpsStaffContact`, `SharedRecord`, `FollowUpReminder`, `PatientInsuranceMembership`, `SurgicalCase`, `PartnerRegistration`, `RewardLedgerEntry`, `RefundDestinationChoice`, `Lead`, `GrowthCampaign`, ...) | No local reader is registered in the provider for these marketplace-owned models and the remote resolver is absent, so `ZoneReads.of(model)` throws **503 `ZONE_READ_UNAVAILABLE`**. Notable provider-loaded consumer: `MarketProfileService.refresh()` calls `zoneReads.of('GrowthConfigVersion').findMany(...)` for `MARKET_PROFILE` versions; on failure it logs once and keeps the last-known/empty snapshot, so market-profile reads stay on their code fallback until the port is remote. `ContentI18nService` reads `SeoSettingVersion`; control-plane `actor-directory` reads `OpsStaffContact`. | `OwnerClientsModule` installs `zoneReads.useRemote` for models whose `ZONE_READ_OWNER` is `MARKETPLACE`; reads are served by the marketplace over the signed port. |

## 8. Counts reconciliation (platform `4de02872`)

- `SERVICE_HANDLE_EXPOSURE` entries with `zone: 'MARKETPLACE'`: **22** = 11 with degraded stand-ins in the provider bridge (`availability`, `passportLaunch`, `trust`, `feedback`, `records`, `configReaders`, `availabilityDecisions`, `recordsRelay`, `bookingGrowth`, `growthRevenue`, `versionedConfig`) + 11 with no degraded stand-in (table in §5, bound only when remote is on).
- `BRIDGED_HANDLES`: **7** entries = 6 exposed keys above + `surgicalCare` (local-only).
- `MarketplaceBridgeModule` token providers: **5 exposed keys** (`VERSIONED_CONFIG`/`versionedConfig`, `BOOKING_GROWTH`/`bookingGrowth`, `GROWTH_REVENUE`/`growthRevenue`, `AVAILABILITY_DECISIONS`/`availabilityDecisions`, `RECORDS_RELAY`/`recordsRelay`) + **2 local-only** (`OPS_TRUST`/`opsTrust`, `SVC.policyNow`/`policyNow`).
- `MARKETPLACE_LOCAL_ONLY_HANDLES`: **4** (`surgicalCare`, `policyNow`, `fraudScorer`, `opsTrust`). `fraudScorer` has no provider in the bridge; the other three are bound (`surgicalCare` ignore, `policyNow` returns undefined, `opsTrust` deny).
- `ZONE_READ_OWNER` marketplace models: **28** (1 with `NO_ROWS` fallback, 27 with 503 `ZONE_READ_UNAVAILABLE` while `owner-read-marketplace` is off); `MARKETPLACE_OWNED_READS`/`ACCESS`: 17 read delegates / 11 access delegates in the platform pin.

**Not part of the `*_MARKETPLACE_REMOTE` gap:** `ProductPlansClient` (`@kiorly/platform/product-plans`, used by `site-plans`) is shared code that calls the Pharmacy/Lab/Dental product plan APIs through `KIORLY_PLANS_ADMIN_*` credentials; it is not a marketplace service handle and is not switched by either marketplace port flag. `SVC.productPlans` is bound locally by `ProductPlansModule`.

## 9. Evidence and limits

- Static reading of provider `f436ff2`, platform pin `4de02872` and marketplace `origin/pr465` `7f073ed2`; **BUILT (docs)** only.
- No live TEST request was re-run from this worktree; the observed 503 (`MARKETPLACE_HANDLE_UNAVAILABLE`, message naming `availability.publicDecision`) and the env-wiring cause are as reported by the coordinator/lead. Whether enabling the flag yields 200 on TEST is **UNVERIFIED** here (the workspace compose lane owns the deploy and its verification).
- No provider code, flags, schema, migrations or tests were changed; this file is the only change.
