# Provider sites: site model, publishing engine and vertical adapter contract (V6-B, contract v1)

Status: BUILT and FIXTURE_TESTED in `apps/api/src/provider-sites/` (unit specs for model, journey, adapter gateway and engine; a real-database integration suite `apps/api/test/provider-sites.int.spec.ts`). Switch `PROVIDER_SITES_ENABLED` (code default OFF). **No HTTP surface in v1**: the service is a library for lanes V6-C (My Website), V5-B (renderer), V6-E..I and V6-L (per-product adapters), V6-J (measurement). Not a launch-locked flag; it never bypasses one.

Consumers (lane letters as on the progress board): V6-C (My Website, quick launch), V6-D (patient experience, safe handoff), V6-E Clinic, V6-F Pharmacy, V6-G Lab, V6-H Dental, V6-I Radiology, V6-L Nursing, V6-J (multi-product organisations, discovery, measurement), V5-B (rendering, SEO), V5-C (domains UI).

## 1. Layers and who owns what

| Concern | Owner | Where |
|---|---|---|
| host to site, domain state, `publication`, `publicationVersion`, cache purge tags | V5-A registry (`provider-domains/`) | authoritative; the engine only calls it through `RegistryGateway` |
| site content: pages, sections, theme, product activation, module references | **V6-B site model** | `ProviderSiteRevision.model` |
| which revision is public | **V6-B live pointer** | `ProviderSiteLive` (one row per site) |
| live prices, stock, availability, eligibility, orders, appointments, results, balances | product systems | reached only through a `VerticalAdapter` at request time |
| roles, entitlements, media rights, profile verification | product lanes | `AccessPort`, `ContextPort` (bound per product; defaults deny everything) |

The model carries opaque ids (services, practitioners, branches, media) and never names, prices, stock or patient data. Keys that look like money, stock, diagnosis, secrets or credentials are refused (`FORBIDDEN_FIELD`), unknown keys are refused (`UNKNOWN_FIELD`), text with markup or script-like content is refused (`UNSAFE_MARKUP`), links must be https without credentials.

## 2. Site model v1 (`site-model.ts`)

`SiteModel { schemaVersion: 1, identity{organizationId, facilityId?, branchId?}, defaultLocale, locales[ar,en,fr,es], products[], theme, pages[], contact, seo, fieldVisibility }`.

- **identity** must equal the registry site (`IDENTITY_MISMATCH` otherwise). One site is per organisation, or per branch when `branchId` is set.
- **products[]**: `{ product, enabled, visibility PUBLIC|HIDDEN, routePrefix, moduleRefs[] }`. Six products: CLINIC, PHARMACY, LAB, DENTAL, RADIOLOGY, NURSING. Default prefixes `/clinics /pharmacy /lab /dental /radiology /nursing`; `/doctors` and `/branches` are also allowed prefixes; `/patient` is the trusted-auth handoff and is never content.
- **Reserved paths** live in one list, `RESERVED_PATH_SEGMENTS` (legacy `/p /b /s /q /r /f /pay /check-in /form /rx /lab-order`, platform paths, product prefixes). A page slug equal to one is refused. Lanes that add routes extend this list, not their own copy (V6A-P05).
- **Modules** are registered in `MODULE_REGISTRY` (`clinic.booking`, `pharmacy.storefront`, `pharmacy.prescription_request`, `lab.booking`, `dental.request`, `radiology.request`, `nursing.visit_request`, `platform.portal_handoff`, ...). An unregistered module is a validation error; a module of another product is `MODULE_WRONG_PRODUCT`. New modules: add the registry row in the lane PR.
- **Sections** (closed set): HERO, TEXT, SERVICES, TEAM, BRANCHES, HOURS, CONTACT, FAQ, GALLERY, CTA, MODULE. No raw HTML, no scripts, no custom code.
- **Media** needs `consentRef` and alt text per locale. Rights are re-checked at publish, rollback and every render.
- **theme**: template id, four hex colours (text on surface must reach 4.5:1), font pair id, radius.
- **fieldVisibility**: owner decision per JSON path, `HIDE` keeps content in the draft and out of the public projection. Being able to see a record never publishes it.
- `presetModel(product, seed)` builds the quick-launch starting model (valid for all six products).
- `contentHash`, `diffModels` (change comparison by id), `validateSiteModel`, `checkPublishContext`, `projectPublic`.

### Public projection
`projectPublic` returns the allowlisted subset: visible pages, sections whose module is entitled now, media with current consent, products that still have a live module of their own, contact fields not hidden, `portalHandoff {route:'/patient', enabled}`. It re-evaluates entitlements and consent at render time, so a lapse removes content without a republish. It carries no identity, author or draft data. Cache key for the renderer stays the V5-A one (`host + site + publicationVersion + locale + path`).

## 3. Revisions and publishing (`revision-core.ts`, `provider-sites.service.ts`)

States: `DRAFT -> IN_REVIEW -> APPROVED -> PUBLISHED -> SUPERSEDED | WITHDRAWN`, plus `REJECTED`, `DISCARDED`. At most **one open revision** (DRAFT, IN_REVIEW, APPROVED) per site (unique index), per-site serial `number`, immutable once published. Rollback creates a **new** revision (`kind ROLLBACK`, `rollbackOfNumber`), never edits history.

| Method | Role needed | Notes |
|---|---|---|
| `openDraft(actor, siteId, {preset?})` | EDIT | idempotent; starts from live model or a preset |
| `saveDraft` | EDIT | optimistic `expectedVersion`; two editors on the same base: one wins, the other gets `VERSION_CONFLICT`; editing voids an approval |
| `submitForReview`, `review(APPROVE|REJECT)` | SUBMIT, REVIEW | policy `separationOfDuties` (default false = small practice: one person may do all); true = approver differs from author and publish needs an approved, hash-equal revision |
| `readiness` | VIEW | exact blockers with `fixLink` keys, no writes |
| `compare` | VIEW | path-level diff against live or a chosen revision number |
| `issuePreview`, `previewProjection` | PREVIEW | HMAC token bound to site, revision, one viewer sub and an expiry (max 1 h); the renderer must also require the viewer to be signed in as that sub |
| `publish(actor, siteId, {revisionId, publishKey})` | PUBLISH | idempotent per `publishKey` (replay returns the same result); see section 4 |
| `rollback({toNumber, publishKey})` | ROLLBACK | new revision, full publish checks with **current** entitlements, licences, media consent; refused while another draft is open (`OPEN_DRAFT_EXISTS`); presentation only |
| `unpublish` | UNPUBLISH | clears the live pointer first, then registry `UNPUBLISHED` (bumps version, purges tags); existing records and obligations are untouched |
| `history`, `publicProjection(siteId)` | VIEW / renderer | |
| `reconcile()` | system | finishes registry steps left pending (below) |

Roles: OWNER, AUTHOR, REVIEWER, PUBLISHER, BRANCH_MANAGER (only on a site of one of their `branchIds`), BILLING (domains and plan only, never content). Platform `ops` may VIEW and PREVIEW, never edit or publish tenant content. Roles are fetched fresh from `AccessPort.currentRoles` at the start and again right before the commit. A tenant other than the owner gets `SITE_NOT_FOUND` (no existence oracle).

`capabilities.scheduledPublish = unsupported` in v1 (declared, not faked).

## 4. Publish transaction and failure handling

1. Role check (fresh), site check (not `SUSPENDED`), policy check, hash equals stored hash, model valid, identity equals site.
2. `ContextPort.publishContext(site, model)` returns server-side entitlements, current media consents and profile prerequisites. Any blocker (`MODULE_NOT_ENTITLED`, `MODULE_NOT_ACTIVATED`, `MEDIA_CONSENT_NOT_CURRENT`, prerequisite codes, `NO_ENABLED_PRODUCT`) aborts with `PUBLISH_BLOCKED {blockers[] with fixLink}`.
3. Role re-check immediately before the commit: a permission revoked while validating stops the publish with nothing written (`PERMISSION_REVOKED`).
4. `commitPublish` is one atomic transaction: revision to PUBLISHED, previous live to SUPERSEDED, live pointer upsert, guarded by the revision version and the live pointer version (a racing publisher loses with `VERSION_CONFLICT`) and by a per-site unique `publishKey`.
5. Registry step: first publish calls `setPublication(PUBLISHED)`, later publishes call the additive `ProviderDomainsService.bumpPublicationVersion` (bumps `publicationVersion`, purges tags, audits). If this step fails the revision stays committed with `appliedPublicationVersion = null`; the site is **not served** (registry still says unpublished) or keeps the previous cache generation, and `reconcile()` completes it exactly once. Result field `registryApplied` tells the caller.

## 5. Vertical adapter contract (`adapter-contract.ts`, version `v1`)

One interface per product; the shared engine and renderer reach products only through `AdapterGateway.call(scope, operation, ctx, input)`. Operations (11): `PUBLIC_CATALOG, SERVICE_DETAIL, AVAILABLE_RESOURCES, QUOTE, REQUEST, CONFIRM, STATUS, CANCEL, FULFILLMENT, PAYMENT_REFERENCE, PORTAL_HANDOFF`. Each adapter declares every operation as `SUPPORTED`, `UNSUPPORTED {reason}` or `NOT_YET {reason, lane}`; `checkAdapterDeclaration` fails registration for undeclared, declared-but-missing, implemented-but-undeclared, reason-less, or REQUEST without QUOTE.

Gateway rules (enforced centrally, adapters cannot skip them):
- Scope (`siteId`, `organizationId`, `branchId`, `product`, `source`) comes from the verified site and ingress resolution, never the client body. `source` is `DIRECT` for provider sites (Marketplace traffic keeps its own origin; the gateway never rewrites it).
- Not-SUPPORTED operations answer `UNSUPPORTED`/`NOT_YET` with the declared reason. No fake success.
- **Client money is rejected** at any depth (`price, amount, total, fee, cost, discount, tax, currency, ...`): the client sends a `quoteId`; the adapter prices on the server. A quote must carry `quoteId`, `total`, `validUntil`, with mandatory fees included in `total` and listed.
- Mutating operations (`REQUEST, CONFIRM, CANCEL, FULFILLMENT, PAYMENT_REFERENCE`) need an idempotency key. Same key and same input returns the first stored result; same key with different input is `IDEMPOTENCY_MISMATCH`. Scope is `site + operation + key`. A failed call is not stored. Production needs a durable `IdempotencyStore` (the memory one is for tests); the product lanes bind it when they own a worklist table.
- Every call has a `correlationId` (generated when absent) that must travel through web, app, staff worklist, payment callback and notification.
- Result shape checks: request acks carry a typed state `RECEIVED | UNDER_REVIEW | CONFIRMED` and a correlation id (the engine never upgrades the product's state); a portal handoff must be https with expiry and audience (site, branch), single use, on a trusted Kiorly origin.

Conformance for a lane: `fakeAdapter` and `FixtureWorld` in `testkit.ts` show the shape; a lane's own adapter must pass `checkAdapterDeclaration` and the gateway tests style (unsupported, price rejection, idempotent replay, scope binding) against its real system.

## 6. Journey states (`journey-core.ts`)

Independent forward-only axes, so labels never blur: **request** `RECEIVED, UNDER_REVIEW, CONFIRMED, DECLINED, EXPIRED, CANCELLED`; **payment** `NOT_REQUIRED, PENDING, AUTHORIZED, PAID, FAILED, REFUND_PENDING, REFUNDED`; **fulfillment** `NOT_STARTED, IN_PROGRESS, PREPARED, HANDED_OVER, COMPLETED, FAILED`; **release** `NOT_RELEASED, RELEASED, WITHDRAWN`. `applyEvent` is pure: duplicates by `eventId` are ignored, a lower or equal per-axis `seq` is `STALE`, an illegal jump is `ILLEGAL`, a wrong `correlationId` is refused. Cross-axis conflicts emit each compensation once: `REFUND_REQUIRED` (payment PAID while the request is DECLINED, EXPIRED or CANCELLED, including a late callback after expiry), `RELEASE_RESERVATION`, `WITHDRAW_RELEASE`. `expireIfDue` expires an unconfirmed request whose reservation lapsed. The owning product executes compensations idempotently; the engine only names them.

## 7. Data and migration

Migration `20271221100000_provider_sites_v6b`: additive, three new tables `ProviderSiteRevision` (unique `openKey` = one open revision per site, unique `(siteId, number)`, unique `(siteId, publishKey)`), `ProviderSiteLive`, `ProviderSiteEvent` (append-only audit). No change to existing tables. Rollback of the release: leave `PROVIDER_SITES_ENABLED` unset (the module has no routes and no jobs); tables stay unused.

## 8. What lanes V6-C..I must do

- **V6-C (My Website)**: build the HTTP routes and navigation entry per product on `ProviderSitesService`; map the access token to `SiteActor` (roles from the product's permission system); bind `AccessPort`/`ContextPort` per product via `SitesAccessToken`/`SitesContextToken` (today they deny everything, so nothing can publish by accident); use `readiness` blockers and `fixLink` keys for the quick launch; classify new admin routes if any.
- **V6-E..I and V6-L** (the six product lanes): implement `VerticalAdapter` for the product, register it on `AdapterGateway`, add module rows to `MODULE_REGISTRY`, bind a durable `IdempotencyStore`, persist journey state with `applyEvent`, wire staff worklist and patient status to the same correlation id, execute compensations.
- **V5-B (renderer)**: call `publicProjection(siteId)` after `ProviderDomainsService.resolve`; answer every `null` with the generic not-found; honour `indexable` from the resolver; use `previewProjection` only with a signed-in viewer.
- Do not store prices, stock or patient data in the model; do not bypass the gateway; do not add reserved paths outside `RESERVED_PATH_SEGMENTS`.

## 9. Extension points for lane N (builder, templates, scheduling) and the V8 addendum

Compatible by design, nothing here needs a breaking change:
- **Version classes**: published = the live pointer's revision; draft = the single open revision; historical = SUPERSEDED/WITHDRAWN; **scheduled** = state `SCHEDULED` is reserved (APPROVED -> SCHEDULED -> PUBLISHED). Lane N adds a `scheduledFor` column (additive migration), a durable job that calls the same `doPublish` path with a publish key derived from the revision, and flips `capabilities.scheduledPublish`. Optimistic concurrency is already per revision (`version`) and per live pointer.
- **Immutable snapshots**: a revision in `PUBLISHED, SUPERSEDED, WITHDRAWN, SCHEDULED, REJECTED, DISCARDED` refuses model or hash edits at repository level (`immutable`), tested on memory and SQL stores.
- **Presentation-only rollback**: already the only rollback; it copies a model into a new revision and has no handle on bookings, orders, payments, grants or records.
- **Template switching with a recoverable section library**: `theme.templateId` is just an id and pages/sections are template independent. A switch is an ordinary draft save. Lane N bumps the model to `schemaVersion 2` (additive, `sectionLibrary?: Section[]`: sections a new template cannot place, kept, not rendered and not projected, restorable) and registers templates; v1 documents stay readable. A switch is allowed on a draft only; a published revision can never be switched in place.
- **Editing a published site**: `openDraft` already starts from the live model; the live site keeps serving until the draft publishes.
- **Auto draft per organisation (section 05)**: call `openDraft(..., {preset})` from an idempotent backfill with the verified profile as seed; it creates a DRAFT only and never publishes. Publishing still needs the explicit publish call and the context blockers.
- **Domain reservations and state machine (v8-a-reservations)**: the engine does not touch reservation files. It only calls `RegistryGateway.setPublication` and `bumpPublicationVersion`; any new domain state is invisible to it as long as the registry keeps `publication` and `publicationVersion` semantics.
- **Builder UI and section catalogue**: add section types to `SECTION_TYPES` and a validator branch in `validateSiteModel`; add modules to `MODULE_REGISTRY`.

## 10. Not in v1 (declared)

Scheduled publish; HTTP routes and editor UI (V6-C); per-product adapters and worklists (the six product lanes); durable idempotency store and journey table; entitlement, licence and consent providers (product lanes bind them); sitemap and SEO output (V5-B); measurement (V6-J); hosted verification (TEST deploy is flags OFF, tables only). Evidence label for all of the above: UNVERIFIED until built.

## V6-C: My Website workspace (binding contract for the product lanes V6-E to V6-L)

HTTP surface `provider/my-website/*` (switch `PROVIDER_SITES_ENABLED`, code default OFF). Code: `apps/api/src/provider-sites/my-website/`.

- **Bind your product** in `onModuleInit`: `ProductBindingRegistry.register({ product, entitledModules(site), offerings(site) })` (exported from `provider-sites-public`). `entitledModules` is the server-side truth of what the organisation may publish RIGHT NOW; `offerings` lists the items eligible for public display (opaque ids plus labels, never prices or stock). Without a binding a product has no entitled module, so it cannot publish and the quick launch stops at "no eligible offering".
- **Media consent**: provide your own `MediaConsentPort` under `MediaConsentToken`; the default consents to nothing, so any model that carries a photo is blocked until a real consent source exists.
- **Roles**: organisation managers (platform `MANAGE_STAFF`) are OWNER of the site. Other staff get AUTHOR, REVIEWER, PUBLISHER, BRANCH_MANAGER or BILLING through grants (table `ProviderSiteRoleGrant`) made by an owner to an organisation member. Roles are read fresh per request, again before a protected write, and once more right before a publish commits. Reading a record never grants a website role.
- **Policy**: `ProviderSiteSetting.separationOfDuties` defaults to false (small practice: one person may write, approve, publish). When true the approver must differ from the author and only an approved revision publishes.
- **Controls**: optional `controls` in the site model (per product: accept mode, lead time, advance days, pickup, delivery, opaque refs for areas, payment methods, cancellation rule, promotions). No amounts, capacity or stock; the product system still enforces everything server-side.
- **Appearance**: templates, palettes and font pairs come from the closed catalogue in `appearance-catalog.ts` (component kit licence `kiorly-premium-components`); an unapproved component is both an editor error and a publish blocker.
- **Scheduled publish**: declared UNSUPPORTED (`capabilities.scheduledPublish`), endpoint answers 422 UNSUPPORTED. The SCHEDULED state stays reserved.
- **Quick launch timing**: table `ProviderSiteLaunchRun`; the server stamps every event; idle gaps over 60 s are not active time; runs carry a cohort (AUTOMATION, STAFF_FIRST_TIME, STAFF) and automation is never reported as human usability evidence. Domain propagation and external approval are excluded from the five minutes and measured separately.

## Offerings per binding (V6-B08)

A binding's offering is `{ ref, product, label }` only: no price, deposit, availability, code or product id. Labels are the source's own text; nothing is translated or copied between languages, so an enabled language the source did not write blocks publishing with `TRANSLATION_MISSING`. For Clinic, Lab, Dental, Pharmacy and Nursing, `ref` is an opaque stable digest (`cl-`, `lb-`, `dn-`, `ph-`, `nu-`) that fits the site model's id rule; it is not the adapter's journey ref.

| Product | Source | Listed | Not available yet |
|---|---|---|---|
| Clinic | Published listings (`Provider`, status `LIVE`, site market) inside the organisation or branch, listing not paused | In-clinic visit types, practitioners with one, their clinics | French and Spanish labels |
| Lab | Connected lab's catalogue, only while booking is active | Tests, approved panels, branches | Arabic branch names; French and Spanish labels |
| Pharmacy | Branches of the live pharmacy partner inside the site | Branches | Items are not listed |
| Nursing | Published `LIVE` home-nursing providers in the organisation or branch and market | Providers with a home visit | French and Spanish labels |
| Dental | Practice public facts, only with the Dental flags on | Public, online-bookable, unpaused services; verified and consenting practitioners; branches | Everything until `DENTAL_SITE_API_BASE_URL`, `DENTAL_SITE_CLIENT_KEY` and `DENTAL_SITE_CLIENT_SECRET` are set and the practice publishes its website profile in Kiorly Dental (`dental.passport_portal`, launch-locked, on); deposits, plan decisions, consents, images and delegations stay `NOT_WIRED` |

`kind` (`SERVICE`, `PRACTITIONER`, `BRANCH`; absent = `SERVICE`) decides where quick launch files a chosen ref: the home page's `SERVICES`, `TEAM` or `BRANCHES` section. `/doctors` and `/branches` are composed from the last two.

Page items are labels only; no offering ref reaches the visitor's browser, and the patient journey picks from the adapter's own catalogue, so no ref mapping exists or is needed today. Making a page item start a journey would need: the page contract to carry the offering ref per item, and each adapter to resolve that ref against its current catalogue (recompute the digest and match).

## Publishing rights and practitioner affiliation (V6 B14, B15)

Code: `apps/api/src/provider-sites/governance/`. Routes under `provider/my-website/sites/:siteId`: `publishing-rights`, `practitioners`, `practitioners/request`, `practitioners/decide`. Same switch as the rest (`PROVIDER_SITES_ENABLED`, default off). Storage is `KvState`; no migration.

**Publishing rights.** The `PUBLISHER` role says whether someone may publish; a rule narrows which products. Most specific wins: branch + member, branch, organisation + member, organisation. No rule = the role covers every product. An empty list means none. Owners are never narrowed. Only owners write rules. Publish, rollback and unpublish need the right for every product enabled in the revision and in the live revision, read again right before the write (`FORBIDDEN`, `action: PUBLISH_PRODUCT`).

**Practitioner affiliation.** Deny by default. A practitioner is public only while the organisation (or branch) record is `APPROVED`. A branch record replaces the organisation record for that branch; an organisation-wide revocation also revokes branch records. Anyone who may edit can ask; only an owner approves, rejects or revokes, under an optimistic version. Enforced in the public projection (`TEAM` sections, and practitioner refs elsewhere; an emptied `TEAM` section is dropped whole), at publish (`PRACTITIONER_NOT_APPROVED`), and in the Clinic and Dental adapters (lists, detail, times, booking; a Dental open time stays bookable without naming the clinician). Existing requests stay visible to their patient. A decision bumps the publication version of the organisation's published sites.

Limits: names or photos an owner types into free text or other sections are not detected. The practitioner's own consent is not recorded here (Dental already requires it from the practice system).
