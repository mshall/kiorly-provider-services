# Provider-site renderer: runtime, image and ingress (W98, gap G2)

Scope: the standalone public renderer of provider sites (`apps/site-renderer`). Status labels: **BUILT** (image, CI, smoke), **FIXTURE_TESTED** (renderer tests and the container smoke use a stand-in provider API), **NOT DEPLOYED**, **UNVERIFIED** (anything on TEST). Nothing here enables a flag, deploys or changes DNS, certificates or AWS.

## 1. Origin and placement

The renderer is the code of `kiorly-marketplace` `apps/web/src/provider-site` (verified at marketplace `main` 925dac24: `server.ts`, `handler.ts`, `contract.ts`, `document.tsx`, `ProviderSitePage.tsx`, `strings.ts`, `site.css`, the handler tests, `vite.provider-site.config.ts`). It had no image, no CI build and no deployment. This workspace is a **port**: logic unchanged, each file carries a provenance line (so the duplicate guard sees a ported, not a copied, file), and the Marketplace copy is deleted in the follow-up PR (S3, copy-then-remove). Only genuinely new code: `config.ts` (validated environment, fail closed), the `server.ts` health paths, the smoke script and the container. The workspace is self-contained (not a root workspace, own `package.json` and lockfile, one shared library) so it moves to the planned `kiorly-provider-sites` repository with `git filter-repo` unchanged.

The patient journey (marketplace PR #499, V6-B12R) was ported afterwards: `src/journey/`, the page button, the inline script allowed by CSP hash and the same-origin proxy. This workspace is the only copy of the renderer.

## 2. What it needs at runtime

| Need | Detail |
|---|---|
| Content source | None of its own. For each request it calls ONE upstream: `GET <PROVIDER_API_ORIGIN>/api/v1/public/provider-sites/page?path=<raw path>` on provider-services (`docs/PROVIDER_SITE_PAGE_CONTRACT.md`). The answer is built there from the live **published revision**; the renderer holds no database, no object store, no cache of its own (caching headers are passed through for the edge). |
| Marketplace | Not required, no origin configured, no import. Smoke proves it: the process boots with no Marketplace setting and answers 503 (no content) when provider-services is down, with health still 200. |
| Journey calls | `/api/v1/public/provider-sites/journey...` is proxied to the same upstream: only the routes of `docs/PROVIDER_SITE_JOURNEY_API.md` (including `portal-link`, see `docs/PROVIDER_SITE_PATIENT_VIEW.md`), the four signed headers, `x-kiorly-guest-session`, `idempotency-key`, JSON bodies up to 32 KiB. No cookie, `Authorization` or `Host` is passed; no upstream header comes back; nothing is cached. |
| Client address | The ingress MUST write the visitor address as the last `X-Forwarded-For` entry. The renderer sends upstream exactly that one address (else its peer), so provider-services keeps `TRUSTED_PROXY_HOPS=1`. |
| Signer | The renderer holds **no key**. The ingress signs the visitor host: headers `x-kiorly-edge-host`, `x-kiorly-edge-id`, `x-kiorly-edge-ts`, `x-kiorly-edge-sig` = base64url HMAC-SHA256 over `v1|<host as sent>|<edge-id>|<ts>`, skew 120 s. The renderer forwards those four headers only and never reads `Host`, `X-Forwarded-Host` or `Forwarded`. Provider-services verifies with `PROVIDER_SITE_INGRESS_SECRETS` (comma list, current first). Missing header: 421. |
| Environment | `PROVIDER_SITES_ENABLED` (exactly `true` to serve; default off: every site request is an empty 404, no upstream call), `PROVIDER_API_ORIGIN` (bare origin, e.g. the provider service on the compose network; required when enabled, validated at start), `PORT` (default 4310), `UPSTREAM_TIMEOUT_MS` (default 5000), `READYZ_CHECK_UPSTREAM` (exactly `true` to make `/readyz` probe the provider API readiness; default off). No secret in any of them. |
| Host routing | Custom domains and Kiorly subdomains are decided by provider-services from the signed host (`provider-domains` registry: only `ACTIVE`/`DEGRADED` serve; subdomains are created `ACTIVE` under the wildcard certificate `PROVIDER_SITE_WILDCARD_CERT_REF`). The renderer does no host routing itself. |
| Health | `GET /healthz` (liveness), `GET /readyz` (configuration valid; no upstream call by default. With `READYZ_CHECK_UPSTREAM=true` and sites enabled it calls the provider's own `GET /api/v1/health/ready` once per request, with `UPSTREAM_TIMEOUT_MS`, and answers 503 `not ready (upstream)` on any non-2xx, error or timeout; sites disabled never probes; AH-C2.b G2). Both answer only requests WITHOUT `x-kiorly-edge-host`, so a provider path `/healthz` is never shadowed. |
| Failure | Upstream error, timeout, unexpected shape: 503, `no-store`, empty page. 403 upstream (switch off there): 404. `PRIVATE` answers are never served from a provider host. |

## 3. Image and CI

- `apps/site-renderer/Dockerfile` (build from the repository root): multi-stage; the one shared library `@kiorly/ui-components` is built at the commit pinned in `libs.lock.json` (single source of the pin); typecheck, renderer tests and the server-only build run inside the build stage; the runtime stage holds **one file** (`server.cjs`, 1.3 MB with React and the stylesheets bundled), `USER node`, `HEALTHCHECK` on `/healthz`, no secret, no package manager at runtime, works with a read-only root filesystem. Base image `node:26-bookworm-slim` (same as the provider image); pure JavaScript, so it is multi-arch.
- Measured locally (arm64, Docker 29): build 46 s cold; image 377 MB uncompressed (about 84 MB compressed, almost all the Node base layer); bundle 1.3 MB; container healthy, uid 1000, read-only root and all capabilities dropped.
- `.github/workflows/site-renderer.yml`: path-filtered, builds natively on arm64, runs the container checks and `scripts/smoke.mjs` against the bundle taken from the built image. Not part of `ci-required` (separate workflow, runs only when the renderer changes); wiring it into the aggregate is a follow-up for whoever owns `ci.yml`.
- `.github/workflows/deploy-kx-test-sites.yml`: manual, **default off**. Default is build only (no AWS access); `push=true` pushes `<sha>-sites` to the existing TEST registry repository. It has no release job.

## 4. Flag

`PROVIDER_SITES_ENABLED` is off in the image (`ENV PROVIDER_SITES_ENABLED=false`) and stays off. Turning it on is a separate, founder-gated step on both sides (renderer and provider-services; the TEST page endpoint answers `403 FEATURE_DISABLED` until its own switch is on).

## 5. Ingress patch (NOT applied; infra repository `kiorly-workspace`, `infra/tofu/deploy/compose`)

Compose service, profile `sites` so it never starts by default (add to `docker-compose.yml`; the tag variable follows the existing `PLATFORM_PROVIDER_TAG` pattern and needs a `--tag platform-sites=<tag>` key in the release script):

```yaml
  platform-sites:
    profiles: [sites]
    image: ${KX_REGISTRY}/platform:${PLATFORM_SITES_TAG:-unset}
    restart: unless-stopped
    environment: { NODE_ENV: production, PORT: "4310", PROVIDER_SITES_ENABLED: "${PROVIDER_SITES_ENABLED:-false}", PROVIDER_API_ORIGIN: "http://platform-provider:4020" }
    read_only: true
    cap_drop: [ALL]
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:4310/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 30s
      timeout: 5s
      start_period: 10s
      retries: 3
    mem_limit: 128m
```

Caddy: a block that proxies a dedicated service id (for example `X-Kx-Service kiorly.sites`) to `platform-sites:4310`, gated like `KX_PROVIDER_SPLIT` by a `KX_SITES_ROUTE` flag defaulting off. **Caddy cannot compute the HMAC**, so the signer cannot be Caddy alone.

Founder / infra steps that are NOT done and not possible from this repository (decision V5-D, signer):

1. A signer at the CDN edge (edge function) or a small signing proxy in front of the renderer, holding `PROVIDER_SITE_INGRESS_SECRETS` from the secret store, adding the four headers from the viewer host.
2. A wildcard DNS name and certificate for the Kiorly subdomain zone on TEST (no such record exists today, MEASURED by a DNS lookup of a sample name), and a CDN behaviour that sends the new service id; custom domains additionally need per-domain certificates (registry contract).
3. The `sites` compose profile, the release tag key and the Caddy block above, then a TEST drill with the flag still off (expect 404 from the renderer, 403 upstream), then the founder gate to switch on.
