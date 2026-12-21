# Provider sites: rendering and SEO contract (V5-B, contract v1)

Status: BUILT and FIXTURE_TESTED in `apps/api/src/provider-site-seo/` (unit 49 tests). Not deployed with the flag ON. Consumers: V6-B (shared site renderer), V5-C (preview and link UI), V5-F (booking handoff). Builds on `PROVIDER_DOMAINS_REGISTRY_CONTRACT.md` (host resolver and signed ingress). No tables, no migration.

## 1. Rules (V5 section 08)

| Signal | Rule |
|---|---|
| Canonical | `https://<canonicalHost>/<locale><path>`; `canonicalHost` is the registry primary, never the request host. No country segment (the host fixes the market). |
| hreflang | Only languages that are indexable in the deployment AND have the page; the page's own language always lists itself; `x-default` is the site's default language; all hrefs on the canonical host. |
| fr / es | Served but noindex until signed off (`SITE_INDEXABLE_LOCALES`), same switches as the public site. |
| noindex | TEST (any `SITE_ENVIRONMENT` other than `production`), alias host, degraded host, `noindex` page, private path, non-indexable locale, unpublished. Sent as meta robots AND `X-Robots-Tag`. |
| robots.txt | Production canonical host only allows crawling and names its own sitemap; every other case is `Disallow: /`. |
| sitemap.xml | Canonical host only (alias: 404). TEST and degraded: valid empty urlset. Lists only indexable pages in indexable locales, each with its hreflang set. |
| Structured data | schema.org from an allowlisted projection only (name, description, https logo/image, telephone, address, geo, opening hours, https sameAs, price range). Type per vertical: Physician, MedicalClinic, Dentist, Pharmacy, DiagnosticLab, MedicalBusiness. WebSite on home, BreadcrumbList inside. No ratings or reviews. |
| Social preview | Open Graph and Twitter card from the same projection; image must be https. |
| Marketplace | The Marketplace profile keeps its own canonical on its own host; the direct site never lists it as an alternate and vice versa (`marketplaceIndependent`). Publishing a direct site never publishes the profile. |

## 2. Redirects

One hop only. `planDirectRedirect` computes the final URL (canonical host, normal-form lower-case path, served language) and returns it directly, so alias + messy path + missing language is a single redirect and the target always plans to `NONE` (no loops).

- Alias host or renamed slug to canonical: **302** (a customer domain can expire; never permanent, `Cache-Control: no-store`).
- Same host, path normalisation only: **301** (`max-age=300`).
- No language segment: **302** to the site's default language.
- Query goes through the registry's `safeRedirectQuery` (claim, payment, session, medical and credential-like parameters dropped). Attribution parameters such as `utm_*` pass; commercial attribution is recorded server side from the trusted channel, never from the query.
- Destination host comes from the registry only. Paths with `//`, backslashes, encoded separators, dot segments, a scheme or control characters are refused (404), never repaired.
- Transactional private paths (`/checkout`, `/pay`, `/handoff`, `/claim`, `/account`, ...) are never moved across hosts: on an alias they answer 404, on the canonical host they pass through as `PRIVATE` with `noindex` and `private, no-store`.
- Legacy product links `/p/:slug`, `/b/:slug`, `/s/:slug` (optionally language-prefixed) map by slug to the registry site and its current primary ACTIVE host: **302**, keeps the language and one public sub-page (`services, team, locations, contact, insurance, hours, prices`), drops tokens. Token paths (`/q /r /pay /f ...`) never move. Mode `PROVIDER_SITE_LEGACY_REDIRECTS` is `OFF` by default (the product apps keep serving the page); `REDIRECT` turns the temporary redirect on. UNVERIFIED: that a product portal slug equals the registry slug (the registry maps by site id; the portal-to-site link is the V5-C provisioning step).

## 3. Edge and renderer contract

All routes are `@Public()` (no user session) and trust only the signed `x-kiorly-edge-*` headers of ingress v1; without them they answer 421. Env `PROVIDER_SITE_SEO_ENABLED` (code default OFF) gates every route.

| Route | Purpose |
|---|---|
| `GET /api/v1/public/provider-sites/seo?path=<path>&<query>` | Decision JSON: `NOT_SERVED`, `NOT_FOUND`, `REDIRECT` (headers carry `Location`), `PRIVATE`, or `RENDER` with the full SEO model (canonical, alternates, robots, title, description, Open Graph, JSON-LD, `cacheKey`, tenant ids). |
| `GET /api/v1/public/provider-sites/robots.txt` | Edge rewrites a provider host's `/robots.txt` here. |
| `GET /api/v1/public/provider-sites/sitemap.xml` | Edge rewrites `/sitemap.xml` here. |
| `GET /api/v1/public/provider-sites/legacy?path=` | Target of a legacy product link, or `NONE`. |

Every `RENDER`, robots and sitemap response carries `Cache-Tag: site:<id>,host:<host>` and rendered pages carry `X-Kiorly-Cache-Key` (host + site + publication version + locale + path hash). Every cache layer must key on it; a purge by `site:<id>` invalidates every alias. Not-served, not-found, private and redirect answers are `no-store` (301 normalisation aside). Edge caches must not serve a page under a different host's key.

The renderer (V6-B) binds `SiteProjectionPort.get(site)` (allowlisted public projection: pages per locale, per-locale profile). Until then `MinimalProjectionPort` gives a home page per served language with the slug as name (fixture only).

## 4. Evidence map (V5 section 08)

| Id | Where | Label |
|---|---|---|
| D01 correct tenant and brand per host, alias, legacy | `provider-site-seo.service.unit.spec.ts` (tenant alternation, alias, legacy) | FIXTURE_TESTED |
| D05 shared cache, zero wrong content or metadata | same, "tenant content, metadata and cache keys never cross" (6 alternating requests, 2 keys, publication version changes the key) | FIXTURE_TESTED; hosted CDN UNVERIFIED |
| D06 rename, primary switch, legacy link keep context, no token leak | same, rename and primary-switch cases, `seo-core.unit.spec.ts` redirect and legacy suites | FIXTURE_TESTED; printed QR and signed handoff belong to V5-F, UNVERIFIED |
| D10 canonical, sitemap, noindex | `seo-core.unit.spec.ts` (indexability, hreflang, robots, sitemap, structured data) | FIXTURE_TESTED; accessibility, guides, monitoring, cost reconciliation, traffic rehearsal NOT in this lane |
| D03/D04 | resolver and TLS are V5-A and V5-D | out of lane |
| D02, D07, D08, D09, D11 | registry, booking and rollback lanes | out of lane |

## 5. Limits

Hosted DNS, TLS and browser paths are BLOCKED until the V5-D test zone and edge exist (founder apply). Six-vertical and four-locale browser runs need the V6-B renderer. fr and es hreflang appear only once they are indexable. Structured data is never promised as rich results.
