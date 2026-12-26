# Provider service image. Build: docker build -t kiorly-provider-services .   (needs network for the pinned library builds)
#   targets: build (has the Prisma CLI: run `npx prisma7 migrate deploy` from it as the migration job), run (default, API only)
FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS build
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# Dependency layer: only the manifests, the bootstrap and the schema (the service Prisma client), so a source change does not rebuild the libraries.
COPY package.json package-lock.json libs.lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/widget/package.json apps/widget/package.json
COPY scripts/bootstrap.mjs scripts/bootstrap.mjs
COPY scripts/platform-artifact-install.mjs scripts/platform-artifact-install.mjs
COPY scripts/schema-source-install.mjs scripts/schema-source-install.mjs
COPY apps/api/prisma/schema.prisma apps/api/prisma/schema.prisma
RUN node scripts/bootstrap.mjs && npm ci --no-audit --no-fund && node scripts/bootstrap.mjs --prisma-client
COPY . .
RUN npm run build -w apps/api

# One-shot Provider schema migration job (W189, AH-C2 R3): `docker build --target migrate`. Dry-run by default; `--apply` writes. TEST only (KX_ENV=test), idempotent, additive-only,
# shared-ledger aware (see scripts/provider-migrate.mjs). Not the default target: `run` stays the last stage.
FROM build AS migrate
USER node
WORKDIR /app
CMD ["node", "scripts/provider-migrate.mjs"]

FROM build AS prune
RUN npm prune --omit=dev

# W445: the run stage is Debian 13 (trixie). The bookworm packages that the image scan flagged (krb5, sqlite3, tesseract, libxml2, glib, pango, openjpeg2) have no fixed version in bookworm
# (measured: apt upgrade on the latest bookworm base changes nothing); trixie ships fixed krb5 and a newer tesseract. Both bases are pinned by digest (multi-arch index, 19 Dec 2026 tags).
FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS run
ENV NODE_ENV=production PORT=4020
WORKDIR /app
# W346 document intelligence: the LOCAL reading engine (Tesseract with the Arabic, English, French and Spanish packs, and poppler for PDFs) runs inside this image, so applicant documents are read in
# the service's own host and never sent anywhere. Open-source, no licence fee. Without these packages the engine reports itself unavailable and the API answers 409 DOC_INTEL_UNAVAILABLE.
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-ara tesseract-ocr-eng tesseract-ocr-fra tesseract-ocr-spa poppler-utils && rm -rf /var/lib/apt/lists/*
COPY --from=prune /app/package.json ./package.json
COPY --from=prune /app/node_modules ./node_modules
COPY --from=prune /app/vendor ./vendor
COPY --from=prune /app/apps/api/package.json ./apps/api/package.json
COPY --from=prune /app/apps/api/dist ./apps/api/dist
COPY --from=prune /app/apps/api/prisma ./apps/api/prisma
COPY --from=prune /app/apps/api/boundaries/generated ./apps/api/boundaries/generated
LABEL org.opencontainers.image.title="kiorly-provider-services" org.kiorly.build-purpose="provider-service-run-image"
USER node
EXPOSE 4020
HEALTHCHECK --interval=15s --timeout=3s --start-period=40s --retries=5 CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/v1/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
WORKDIR /app/apps/api
CMD ["node", "dist/main.js"]
