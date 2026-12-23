# Provider direct-site page read (V5-R)

`GET /api/v1/public/provider-sites/page?path=/ar` feeds the public page renderer (marketplace `apps/web/src/provider-site`).

- Switch: `PROVIDER_SITES_ENABLED` (code default OFF). Off: `403 FEATURE_DISABLED`, no content.
- Trust: only the signed `x-kiorly-edge-*` headers of the ingress contract. `Host` and `X-Forwarded-Host` are never read.
- Body: the SEO decision (`NOT_SERVED`, `NOT_FOUND`, `REDIRECT`, `PRIVATE`, `RENDER`). Only `RENDER` carries `content`, built from the live published revision with an explicit allowlist (no ids, refs, media or consent references).
- A `REDIRECT` decision is answered as HTTP 200; the renderer performs the redirect.
- Not covered: media (no public media URL exists yet), product modules (booking, storefront), branch and hour data.
