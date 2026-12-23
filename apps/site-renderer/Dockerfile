# Provider-site renderer image. Build from the REPOSITORY ROOT (the shared-library pin lives in libs.lock.json):
#   docker build -f apps/site-renderer/Dockerfile -t kiorly-provider-site-renderer .
# The runtime image holds one self-contained file (dist/server.cjs, React and the shared stylesheets bundled in): no node_modules, no package manager, no source,
# no secrets, no signing key. Non-root, read-only-root-filesystem friendly (it writes nothing), multi-arch (pure JavaScript; built for linux/arm64 on the TEST hosts).
# Configuration is environment only: PROVIDER_SITES_ENABLED (default off), PROVIDER_API_ORIGIN, PORT, UPSTREAM_TIMEOUT_MS. See docs/PROVIDER_SITE_RENDERER_RUNTIME.md.
FROM node:26-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /repo
# the one shared library (@kiorly/ui-components), built at the commit pinned in libs.lock.json; cached until the pin changes
COPY libs.lock.json ./libs.lock.json
COPY apps/site-renderer/scripts/fetch-ui.mjs apps/site-renderer/scripts/fetch-ui.mjs
RUN cd apps/site-renderer && node scripts/fetch-ui.mjs
COPY apps/site-renderer/package.json apps/site-renderer/package-lock.json apps/site-renderer/
RUN cd apps/site-renderer && npm ci --no-audit --no-fund
COPY apps/site-renderer/tsconfig.json apps/site-renderer/vite.config.ts apps/site-renderer/
COPY apps/site-renderer/src apps/site-renderer/src
COPY apps/site-renderer/test apps/site-renderer/test
RUN cd apps/site-renderer && npm run typecheck && npm test && npm run build

FROM node:26-bookworm-slim AS run
ENV NODE_ENV=production PORT=4310 PROVIDER_SITES_ENABLED=false
WORKDIR /app
COPY --from=build /repo/apps/site-renderer/dist/server.cjs ./server.cjs
USER node
EXPOSE 4310
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server.cjs"]
