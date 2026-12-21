# Provider domains: registry, resolver and ingress contract (V5-A, contract v1)

Status: BUILT and FIXTURE_TESTED in `apps/api/src/provider-domains/` (unit 75 tests, plus a database integration suite for the unique-index guarantees). Not deployed. Consumers: V5-B (rendering, SEO), V5-C (Website & Domains UI), V5-E (entitlements), V5-F (booking and attribution), V5-D (TLS, CDN, cost), V6-B. This document is the stable surface; everything not listed here is internal and may change.

## 1. What the registry is

One authoritative table set that maps a **host** to a **site**. It stores minimum routing metadata only: never clinical records, never key material. Four things are independent columns and never edit each other: **domain binding state**, **publication**, **entitlement**, **Marketplace eligibility**.

| Table | Purpose |
|---|---|
| `ProviderSite` | one per provider site: `organizationId`, `market`, optional `branchId`, global-unique `slug`, `publication`, `publicationVersion`, entitlement columns, `marketplace`. |
| `ProviderDomainBinding` | one per hostname the site holds. `hostKey` (unique, null once DETACHED) makes the hostname claim atomic across tenants; `primaryKey` (unique) allows at most one primary per site. |
| `ProviderDomainAudit` | append-only transitions and decisions. |
| `ProviderSlugQuarantine` | renamed or released slugs, reserved 90 days for the previous holder. |

Migration `20271220500000_provider_domains_v5a`: additive only, new tables.

## 2. Binding lifecycle

`REQUESTED -> PENDING_PROOF -> PENDING_ROUTING -> TLS_PENDING -> READY -> ACTIVE`, plus `DEGRADED` (DNS drift, still served and flagged), `SUSPENDED`, `DETACHED` (releases the hostname), `QUARANTINED` (keeps it held). One transition table (`TRANSITIONS` in `registry-core.ts`); anything else is refused. `RESUME` goes back to `REQUESTED`: a suspended or stale host is never re-pointed without fresh proof.

Only `ACTIVE` and `DEGRADED` serve. `ACTIVE` is reached only by the explicit `activate` call, which checks: proof younger than 24 h, certificate issued and unexpired, HTTPS probe passed, entitlement, custom-host limit. Included Kiorly subdomains are created `ACTIVE` (wildcard coverage; reference from `PROVIDER_SITE_WILDCARD_CERT_REF`).

Ownership proof: TXT at `_kiorly-challenge.<host>` with value `kiorly-verify=<HMAC>` over tenant, site, exact host, operation (`CONNECT`, `REACTIVATE`, `TRANSFER`, `RECHECK`), environment, nonce and expiry. 72 h expiry. Routing alone never proves ownership.

## 3. Host rules

- Canonical spelling: lower case, no trailing dot, punycode. `normalizeCustomHost` (providers' names) and `normalizeIngressHost` (what arrives from the edge) are the only normalisers; every lookup uses their output.
- Custom hosts refuse: wildcards, schemes, paths, ports, IP literals, single labels, numeric TLDs, reserved TLDs (`.test` and `.example` only in local/test), anything equal to or under a platform zone, public-suffix-only names, and mixed-script labels (homographs). Public-suffix handling is a short built-in list of multi-label suffixes (`com.eg` etc.), not the full Public Suffix List: unknown suffixes count as one label. Apex vs `www` vs subdomain is derived from it.
- Included subdomain: single label under the environment's included zone, ASCII only, 3 to 40 characters, no leading/trailing/double hyphen, not digits only, not in `RESERVED_SLUGS`, never containing the platform name. Collisions return deterministic alternates (`-<market>`, `-2`, `-3`).
- All zones, routing targets and reserved hosts come from environment variables (`PROVIDER_SITE_*`, see `provider-domains.config.ts`), never code literals. With no zones configured the feature has nothing to serve.

## 4. Ingress contract (v1)

Only the platform edge may tell the renderer which host was requested. The edge sends:

| Header | Meaning |
|---|---|
| `x-kiorly-edge-host` | original host (any case, optional port, optional trailing dot) |
| `x-kiorly-edge-id` | opaque edge identity (audit) |
| `x-kiorly-edge-ts` | unix seconds when signed (accepted skew 120 s) |
| `x-kiorly-edge-sig` | base64url HMAC-SHA256(secret, `v1|<host as sent>|<edge-id>|<ts>`) |

`Host`, `X-Forwarded-Host` and `Forwarded` are never read. Secrets are a list (current first, previous kept during rotation) from `PROVIDER_SITE_INGRESS_SECRETS`. Duplicated headers, missing headers, bad signatures and stale timestamps resolve to `NOT_SERVED / UNTRUSTED_INGRESS` (421).

## 5. Resolver output

`ProviderDomainsService.resolve(headers)` (or `resolveTrustedHost(host)` when the caller already verified the edge) returns:

```
{ kind: 'SERVE', host, canonicalHost, isCanonical, action: 'RENDER' | 'REDIRECT_TEMPORARY',
  siteId, organizationId, market, branchId, publicationVersion, bindingId, degraded, indexable }
{ kind: 'NOT_SERVED', reason, host, httpStatus: 404 | 421 | 503 }
```

Reasons: `UNTRUSTED_INGRESS, UNKNOWN_HOST, RESERVED_HOST, BINDING_NOT_ACTIVE, SITE_UNPUBLISHED, SITE_SUSPENDED, ENTITLEMENT_LAPSED, AMBIGUOUS_HOST`. The renderer answers every `NOT_SERVED` with a generic not-found page; the reason is for logs and the Control Center only. **There is no default tenant**: unknown, pending, suspended, draft, lapsed and ambiguous hosts never render anything.

Rules the renderer must follow:
- Aliases (`action: REDIRECT_TEMPORARY`) get a 302 to `canonicalHost`, same path, query passed through `safeRedirectQuery` (drops claim, payment, session, medical and credential-like parameters). Never a permanent redirect to a customer domain.
- A renamed included slug resolves to a temporary redirect to the current primary while the old slug is quarantined.
- `indexable` is true only for the canonical host of a published site, not degraded, and only in production. TEST is always noindex.
- Cache key: `cacheKey(resolution, path, locale)` = host + site + `publicationVersion` + locale + path hash. Every cache layer (CDN, SSR, app, media) must include all of them. Purge by tags from `purgeTags(siteId, bindings)`: `site:<id>` and `host:<h>` for every alias. The service calls the injected `CachePurger` on publish, withdrawal, suspension, rename, primary switch, activation, detach, quarantine and entitlement loss; `publicationVersion` is bumped on those site-level changes.

## 6. Service API (for UI, entitlements, TLS and engine lanes)

Authorisation is by `Actor { sub, organizationIds, ops }`. A tenant actor reaches only its own sites; another tenant's id answers exactly like "does not exist". Mapping from the access token to `Actor` belongs to the calling lane.

| Method | Who | Notes |
|---|---|---|
| `provisionSite` | tenant or ops | unpublished site plus included subdomain, idempotent per organisation+slug |
| `renameSlug`, `alternates` | tenant | new host primary, old slug quarantined 90 days |
| `setPublication` | tenant (publish/unpublish/withdraw), ops (suspend, release a suspension) | bumps `publicationVersion`, purges |
| `setMarketplace` | tenant or ops | never touches routing |
| `applyEntitlement` | ops/system only (V5-E calls this) | losing custom domain suspends custom bindings with grace (default 14 days) and notifies the owner; `sweep` detaches after grace and restores the included primary |
| `connectHost` -> `ConnectInstructions` | tenant | exact hostnames, TXT record, routing record, "do not touch MX/SPF/DKIM/DMARC" |
| `instructionsFor`, `checkProof`, `checkRouting` | tenant | expected vs observed routing issues, bounded retry (cap 1 h, 12 attempts) |
| `recordTlsIssued`, `recordProbe`, `recordTlsFailure` | ops/system (V5-D) | opaque `certRef`, expiry, probe result; no key material |
| `activate`, `setPrimary`, `detach`, `resume` | tenant | explicit activation; resume restarts proof |
| `suspend`, `quarantine`, `releaseQuarantine`, `approveTransfer` | ops | transfer detaches the old binding and issues a fresh `TRANSFER` challenge to the new site; the old site keeps its included subdomain |
| `recheckActive`, `sweep` | system | DNS drift to `DEGRADED`, recovery, grace expiry |

Ports to bind: `DnsProbe` (default `NodeDnsProbe`), `CachePurger` and `OwnerNotifier` (no-op defaults; V5-D and V5-E bind real ones).

HTTP: platform staff only, `admin/provider-domains/*` (classified BUSINESS workspace), behind env switch `PROVIDER_DOMAINS_ENABLED` (code default OFF). The provider self-service routes are the Website & Domains lane.

## 7. Not in this contract (other lanes)

Certificate issuance and renewal, CDN and cost (V5-D); site rendering, SEO, sitemaps (V5-B); Website & Domains UI (V5-C); plan matrix and prices (V5-E); booking attribution (V5-F). Known limits of V5-A: DNS lookups through the OS resolver (no DoH), public-suffix list is a heuristic, hosted validation of real DNS and TLS is BLOCKED until a dedicated test zone and ingress exist.

## 8. Provider self-service surface and Website & Domains screen (V5-C)

Status: BUILT and FIXTURE_TESTED (api unit + web UI tests). Not deployed. Same switch as section 6 (`PROVIDER_DOMAINS_ENABLED`, OFF): while it is off every route answers 403 `FEATURE_DISABLED` and the screen shows that the feature is not switched on. No registry flag was added.

HTTP `provider/website/*` (apps/api `provider-domains-self.controller.ts`): `GET sites?organizationId`, `POST sites`, `GET sites/:id`, `GET sites/:id/audit`, `GET sites/:id/alternates?slug`, `POST sites/:id/slug|publication|domains|primary|transfer-requests`, `GET domains/:id/instructions`, `POST domains/:id/check-proof|check-routing|activate|detach|resume`. Every call is authorised for one organisation with the `MANAGE_STAFF` permission read now from the relationship registry and then calls the service with a tenant `Actor`. Another organisation, a revoked member and an unknown id all answer the same 404. Responses use projections (`bindingView`, `siteView`): no challenge nonce, no certificate reference, no version tokens. Tenants may publish, unpublish or withdraw; suspension, TLS recording, probes, quarantine and transfer approval stay platform-only. A transfer request only writes a `TRANSFER_REQUESTED` audit row; the move itself is the staff `approveTransfer` of section 6.

Screen: web route `/pro/website` (`features/website-domains/`, namespace `sd`, ar/en/fr/es, fr and es are MACHINE_DRAFT like the rest). Included address with copy, rename with alternatives, publish/unpublish, desktop/mobile frame preview (frame only until the renderer lane ships), printable QR for the primary address, domains list with state, certificate, last check and next retry, a six-step connect wizard whose position comes from the binding state, expected-versus-observed routing with a corrective sentence per finding, explicit activation, primary switch, transfer request, audit list, and the guide (registrar ownership, domain renewal versus automatic certificate renewal, no nameserver transfer, never touch MX/SPF/DKIM/DMARC, propagation, what happens if a domain is lost). Cost: the screen states the entitlement (none, add-on, included, host limit) and never shows a price; prices belong to V5-E.
